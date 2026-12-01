// RafSkoru — Gönüllü toplama ihtiyaç listesi üretici (yerel, yalnız okuma).
//
// Etiket deposundaki onay bekleyen adaylardan ve teyit listesinden gönüllü aracının okuduğu
// data/intake/toplama-ihtiyac.json dosyasını üretir (src/intake/collectionNeeds.ts). Gönüllü
// barkodu okutunca araç bu listeye bakar:
//   - onay_bekliyor: etiketi okunmuş, onay bekliyor → fotoğraf istenmez
//   - teyit        : teyit listesinde ya da okumalarda içindekiler/besin tablosu hiç yok
//                    → yalnız eksik yüzler istenir
// Depoya yazmaz, onay vermez. Ürün verisi (içindekiler, alerjen) dosyaya YAZILMAZ; yalnız
// "hangi fotoğraf istensin" bilgisi ve yaklaşık reyon yazılır.
//
// Kullanım (apps/backend içinden): npx tsx scripts/label-pipeline/toplama-ihtiyac.mts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const b = process.cwd();
const db = await import(pathToFileURL(b + '/src/labelStore/db.ts').href);
const cfg = await import(pathToFileURL(b + '/src/labelStore/config.ts').href);
db.initLabelStoreDb(cfg.getLabelStoreDbPath());
const store = join(b, 'data/label-store');
const outDir = join(b, 'data/intake');
const outPath = join(outDir, 'toplama-ihtiyac.json');

type Slot = 'front' | 'ingredients' | 'nutrition';
type Need = { status: 'teyit' | 'onay_bekliyor'; neededSlots: Slot[]; reyon: string; note: string | null };
const SLOT_ORDER: Slot[] = ['front', 'ingredients', 'nutrition'];

// ── 1) Teyit listesi: işaretlenmemiş satırlar ──────────────────────────────
// Satır biçimi: | ☐ | <barkod> | ... | <çekilecek yüzler> |  (son sütun "içindekiler, besin tablosu, ön yüz, barkod")
const teyit = new Map<string, { slots: Set<Slot>; note: string }>();
const teyitPath = join(store, 'teyit-listesi.md');
if (existsSync(teyitPath)) {
  for (const line of readFileSync(teyitPath, 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('| ☐')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const bc = (cells[1] ?? '').replace(/[^\d]/g, '');
    if (!/^\d{8,14}$/.test(bc)) continue;
    const prev = teyit.get(bc) ?? { slots: new Set<Slot>(), note: '' };
    for (const a of (cells[cells.length - 1] ?? '').split(',').map((s) => s.trim().toLocaleLowerCase('tr-TR'))) {
      if (a.startsWith('içindekiler')) prev.slots.add('ingredients');
      else if (a.startsWith('besin')) prev.slots.add('nutrition');
      else if (a.startsWith('ön yüz')) prev.slots.add('front');
      // "barkod": araç barkodu zaten okuyor; ayrıca fotoğraf istenmez.
    }
    // Not: ürün adını içermeyen "sorun" sütunu (son sütundan bir önceki).
    const problem = cells.length >= 5 ? cells[cells.length - 2] : '';
    if (problem && !prev.note) prev.note = problem;
    teyit.set(bc, prev);
  }
}

// ── 2) Onay bekleyen adaylar ───────────────────────────────────────────────
const pending: any[] = [...db.listCandidatesByStatus('agreed', 100000), ...db.listCandidatesByStatus('disagreed', 100000)];
const byBarcode = new Map<string, any[]>();
for (const c of pending) byBarcode.set(c.barcode, [...(byBarcode.get(c.barcode) ?? []), c]);
const hasNutrition = (n: any) => !!n && Object.entries(n).some(([k, v]) => k !== 'basis' && typeof v === 'number');

// ── 3) Yaklaşık reyon: OFF'un yapılandırılmış kategori etiketlerinden ──────
// Yalnız gönüllü yönlendirmesi içindir (hangi reyonda aranacağı); ürün verisine girmez.
// Ad ya da marka kullanılmaz. Eşleşme yoksa "diger".
const categories = new Map<string, string[]>();
const catalogPath = join(b, 'data/off-tr/products.jsonl');
if (existsSync(catalogPath)) {
  for (const line of readFileSync(catalogPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const p = JSON.parse(line); if (Array.isArray(p.categories)) categories.set(p.gtin, p.categories); } catch {}
  }
}
const queuePath = join(store, 'off', 'kuyruk.json');
if (existsSync(queuePath)) {
  try {
    for (const p of JSON.parse(readFileSync(queuePath, 'utf8')).products ?? []) {
      if (!categories.has(p.code) && Array.isArray(p.categories_tags)) categories.set(p.code, p.categories_tags);
    }
  } catch {}
}
const REYON_RULES: [string, RegExp][] = [
  ['bebek', /baby|infant|bebek/],
  ['dondurulmus', /frozen|ice-cream|dondurma/],
  ['sicak_icecek', /\b(en:)?(teas?|coffees?|herbal-teas|instant-coffees)\b|tea-bags|cay|kahve/],
  ['makarna_eriste', /pasta|noodle|makarna|eriste/],
  ['et_sarkuteri', /meats?\b|sausage|salami|poultr|cold-cuts|sucuk|pastirma/],
  ['sut_urunleri', /dair|milks?\b|yogurt|cheese|butter|cream|kefir|ayran/],
  ['yag_sos', /oils?\b|olive-oils|sauce|condiment|ketchup|mayonnaise|mustard|vinegar|pastes?\b/],
  ['konserve_hazir', /canned|meals|soups|prepared|ready-|konserve|yemek/],
  ['unlu_mamul', /bread|bakery|pastr|cakes|viennoiserie|sandwich|ekmek/],
  ['bakliyat_tahil', /legume|pulses|rice|bulgur|flour|cereal-grains|oat|seeds/],
  ['sekerli', /chocolate|confection|candies|candy|sweets|desserts|halva|lokum|turkish-delight|çikolata|jelibon|meyve bar/],
  ['atistirmalik', /snack|chips|crisps|biscuit|cookie|cracker|nuts\b|wafer|cips|kuruyemi|ayçekirde|soslu-mısır/],
  ['kahvaltilik', /spread|jam|honey|breakfast|olives|tahini|molasses|pekmez/],
  ['icecek', /beverage|juice|soda|water|nectar|drink|iced-tea|içecek/],
];
const reyonFor = (bc: string): string => {
  const tags = (categories.get(bc) ?? []).join(' ').toLowerCase();
  if (!tags) return 'diger';
  return (REYON_RULES.find(([, re]) => re.test(tags)) ?? ['diger'])[0];
};

// ── 4) Birleştirme ─────────────────────────────────────────────────────────
const products: Record<string, Need> = {};
let teyitCount = 0;
let pendingCount = 0;
let resolvedByVolunteer = 0;
let missingData = 0;

for (const [bc, t] of teyit) {
  // Teyit ürününün gönüllü çekimi zaten okunup aday olduysa yeniden istenmez.
  if ((byBarcode.get(bc) ?? []).some((c) => c.photoSource === 'intake')) {
    products[bc] = { status: 'onay_bekliyor', neededSlots: [], reyon: reyonFor(bc), note: null };
    resolvedByVolunteer += 1;
    continue;
  }
  const slots = SLOT_ORDER.filter((s) => t.slots.has(s));
  products[bc] = { status: 'teyit', neededSlots: slots.length ? slots : ['front', 'ingredients', 'nutrition'], reyon: reyonFor(bc), note: t.note || null };
  teyitCount += 1;
}

for (const [bc, cands] of byBarcode) {
  if (products[bc]) continue;
  const reads = cands.flatMap((c) => [c.extractRead?.fields, c.verifyRead?.fields]).filter(Boolean);
  const slots: Slot[] = [];
  if (!reads.some((f: any) => typeof f.ingredientsText === 'string' && f.ingredientsText.trim())) slots.push('ingredients');
  if (!reads.some((f: any) => hasNutrition(f.nutritionPer100))) slots.push('nutrition');
  if (slots.length === 0) {
    products[bc] = { status: 'onay_bekliyor', neededSlots: [], reyon: reyonFor(bc), note: null };
    pendingCount += 1;
  } else {
    const what = slots.map((s) => (s === 'ingredients' ? 'içindekiler' : 'besin tablosu')).join(' ve ');
    products[bc] = { status: 'teyit', neededSlots: slots, reyon: reyonFor(bc), note: `Etiket okundu ama ${what} okunamadı` };
    missingData += 1;
  }
}

// ── 5) Yazma (önce geçici dosya, sonra yer değiştirme: araç yarım dosya okumaz) ──
mkdirSync(outDir, { recursive: true });
const body = {
  olusturuldu: new Date().toISOString(),
  aciklama: 'Gönüllü aracı için hangi fotoğrafın istenmesi gerektiği. Ürün verisi içermez.',
  urunSayisi: Object.keys(products).length,
  products,
};
const tmp = `${outPath}.incoming`;
writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
renameSync(tmp, outPath);

const reyonCounts: Record<string, number> = {};
for (const n of Object.values(products)) reyonCounts[n.reyon] = (reyonCounts[n.reyon] ?? 0) + 1;
console.log(`Yazıldı: ${outPath}`);
console.log(`Ürün: ${Object.keys(products).length} | teyit: ${teyitCount} | onay bekliyor: ${pendingCount} | okundu ama içindekiler/besin yok: ${missingData} | gönüllü çekimiyle çözülmüş teyit: ${resolvedByVolunteer}`);
console.log('Reyon:', Object.entries(reyonCounts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', '));
