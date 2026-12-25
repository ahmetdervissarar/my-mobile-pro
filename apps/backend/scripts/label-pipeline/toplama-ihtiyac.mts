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
type Need = { status: 'teyit' | 'onay_bekliyor'; neededSlots: Slot[]; reyon: string; note: string | null; retakeAfter?: string };
const SLOT_ORDER: Slot[] = ['front', 'ingredients', 'nutrition'];

// ── 1) Teyit listesi: işaretlenmemiş satırlar ──────────────────────────────
// Satır biçimi: | ☐ | <barkod> | ... | <çekilecek yüzler> |  (son sütun "içindekiler, besin tablosu, ön yüz, barkod")
const teyit = new Map<string, { slots: Set<Slot>; note: string; afterBatch: string | null }>();
const teyitPath = join(store, 'teyit-listesi.md');
// Satır (ya da bölüm başlığı) bir gönüllü partisini anıyorsa ("gönüllü partisi 2026-12-16-g1"), o
// partinin gönüllü fotoğrafı da yetmemiş demektir: ürün ancak DAHA YENİ bir gönüllü partisinden
// aday gelince çözülmüş sayılır.
const BATCH_RE = /gönüllü partisi (\d{4}-\d{2}-\d{2}-g\d+)/;
if (existsSync(teyitPath)) {
  let sectionBatch: string | null = null;
  for (const line of readFileSync(teyitPath, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('## ')) sectionBatch = BATCH_RE.exec(line)?.[1] ?? null;
    if (!line.startsWith('| ☐')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const bc = (cells[1] ?? '').replace(/[^\d]/g, '');
    if (!/^\d{8,14}$/.test(bc)) continue;
    const prev = teyit.get(bc) ?? { slots: new Set<Slot>(), note: '', afterBatch: null };
    const rowBatch = BATCH_RE.exec(line)?.[1] ?? sectionBatch;
    if (rowBatch && (!prev.afterBatch || compareBatch(rowBatch, prev.afterBatch) > 0)) prev.afterBatch = rowBatch;
    for (const a of (cells[cells.length - 1] ?? '').split(',').map((s) => s.trim().toLocaleLowerCase('tr-TR'))) {
      if (a.startsWith('içindekiler')) prev.slots.add('ingredients');
      else if (a.startsWith('besin')) prev.slots.add('nutrition');
      else if (a.startsWith('ön yüz')) prev.slots.add('front');
      // "barkod": gönüllü sayfası barkod fotoğrafını her üründe zaten gönderir.
      // Hangi yüz yazılırsa yazılsın araç üç yüzü birden ister (src/intake/lookup.ts).
    }
    // Not: ürün adını içermeyen "sorun" sütunu (son sütundan bir önceki).
    const problem = cells.length >= 5 ? cells[cells.length - 2] : '';
    if (problem && !prev.note) prev.note = problem;
    teyit.set(bc, prev);
  }
}

/** "2026-12-16-g2" < "2026-12-16-g10": önce tarih, sonra parti numarası. */
function compareBatch(a: string, b: string): number {
  const [da, na] = [a.slice(0, 10), Number(a.slice(12))];
  const [db2, nb] = [b.slice(0, 10), Number(b.slice(12))];
  return da === db2 ? na - nb : da < db2 ? -1 : 1;
}

/**
 * Gönüllü partisinin oluşturulma anı (durum.json). Bu andan ÖNCE gönderilmiş gönüllü kayıtları o
 * partide okunmuştur; teyit gerekiyorsa gönüllü aracı bunlar için "zaten toplandı" demez, yeniden
 * çekim ister (src/intake/lookup.ts, retakeAfter).
 */
function batchCreatedAt(batch: string): string | null {
  try {
    const durum = JSON.parse(readFileSync(join(store, 'gonullu', batch, 'durum.json'), 'utf8'));
    return typeof durum.olusturuldu === 'string' && Number.isFinite(Date.parse(durum.olusturuldu)) ? durum.olusturuldu : null;
  } catch {
    return null;
  }
}

/** Adayın fotoğraflarının geldiği gönüllü partisi (ref: "label-store/gonullu/<parti>/…"). */
function candidateBatch(c: any): string | null {
  for (const photo of c.photos ?? []) {
    const m = /gonullu\/(\d{4}-\d{2}-\d{2}-g\d+)\//.exec(String(photo.ref ?? ''));
    if (m) return m[1];
  }
  return null;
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

// "Bekleyenler" ekranı (ADR-012): onaylanan ürün yeniden istenmez. Listeden ÇIKARILAN ürün ise üç
// yüzüyle yeniden istenir (proje sahibi kararı, 2026-12-23), çıkarılmasından sonra yeni çekimi aday
// olana ya da ürün listeye geri alınana kadar.
const heldOpen = new Set<string>(db.listHeldProducts('open').map((h: any) => h.barcode));
const heldDone = new Set<string>(db.listHeldProducts('approved').map((h: any) => h.barcode).filter((bc: string) => !heldOpen.has(bc)));
const heldRetake = new Map<string, string>();
for (const h of db.listHeldProducts('closed')) {
  // Yeni partiyle aday olduğu için betiğin kapattığı kayıt aşağıdaki olağan yoldan değerlendirilir.
  if (h.decidedBy === 'parti-aktarimi' || heldOpen.has(h.barcode) || heldDone.has(h.barcode)) continue;
  const closedMs = Date.parse(h.decidedAt);
  const solved =
    (byBarcode.get(h.barcode) ?? []).some((c: any) => Date.parse(c.createdAt) > closedMs) ||
    Date.parse(db.getCurrentVerified(h.barcode)?.approvedAt ?? '') > closedMs;
  if (!solved && !(Date.parse(heldRetake.get(h.barcode) ?? '') >= closedMs)) heldRetake.set(h.barcode, h.decidedAt);
}
let settledByHand = 0;

for (const [bc, closedAt] of heldRetake) {
  products[bc] = {
    status: 'teyit',
    neededSlots: ['front', 'ingredients', 'nutrition'],
    reyon: reyonFor(bc),
    note: 'Bilgileri eksik kaldı; ürün baştan çekilecek',
    // Bu andan önceki gönderim "zaten toplandı" sayılmaz.
    retakeAfter: closedAt,
  };
}

for (const [bc, t] of teyit) {
  if (heldRetake.has(bc)) continue;
  if (heldDone.has(bc)) {
    settledByHand += 1;
    continue;
  }
  // Teyit ürününün gönüllü çekimi zaten okunup aday olduysa yeniden istenmez — teyit satırı
  // bir gönüllü partisini anıyorsa yalnız ondan daha yeni partiden gelen aday çözer.
  const resolves = (c: any) => {
    if (c.photoSource !== 'intake') return false;
    if (!t.afterBatch) return true;
    const cb = candidateBatch(c);
    return cb !== null && compareBatch(cb, t.afterBatch) > 0;
  };
  if ((byBarcode.get(bc) ?? []).some(resolves)) {
    products[bc] = { status: 'onay_bekliyor', neededSlots: [], reyon: reyonFor(bc), note: null };
    resolvedByVolunteer += 1;
    continue;
  }
  const slots = SLOT_ORDER.filter((s) => t.slots.has(s));
  products[bc] = { status: 'teyit', neededSlots: slots.length ? slots : ['front', 'ingredients', 'nutrition'], reyon: reyonFor(bc), note: t.note || null };
  const retakeAfter = t.afterBatch ? batchCreatedAt(t.afterBatch) : null;
  if (retakeAfter) products[bc].retakeAfter = retakeAfter;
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
console.log(`Ürün: ${Object.keys(products).length} | teyit: ${teyitCount} | onay bekliyor: ${pendingCount} | okundu ama içindekiler/besin yok: ${missingData} | gönüllü çekimiyle çözülmüş teyit: ${resolvedByVolunteer} | bekleyenler ekranında onaylanmış: ${settledByHand} | listeden çıkarılıp yeniden istenen: ${heldRetake.size}`);
console.log('Reyon:', Object.entries(reyonCounts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', '));
