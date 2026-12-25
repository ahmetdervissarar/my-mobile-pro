// RafSkoru — Emin olunamayan ürünleri "Bekleyenler" ekranına alır (ADR-012).
//
// Depoya aday olarak GİRMEMİŞ parti ürünlerini, bekleme nedeniyle birlikte held_products tablosuna
// yazar. Bu kayıtlar uygulamada görünmez; proje sahibi yönetici panelinde tamamlayıp onaylar.
// Tekrar çalıştırılabilir: var olan kayda (taslağına, fotoğrafına, kararına) dokunmaz. Barkodu
// sonradan yeni bir partiyle depoya giren, taslağı olmayan kayıt listeden çıkarılır (geri alınabilir).
//
// Kaynaklar:
//   - gonullu/ ve telefon/ partileri: manifest'te olup depoda olmayan ürünler. Aktarımı henüz
//     yapılmamış parti (imports/ klasörü yok) atlanır.
//   - nedenler: teyit-listesi.md (son satır) ve masaüstündeki LISTE.md'nin "Gereken" sütunu.
//   - --barkodsuz=<klasör>: "barkod-okunamadi <barkod> <ad>" klasörleri (barkodu yalnız gözle okunmuş).
//
// Kullanım (apps/backend içinden), emin-olunamayan.mts ve listelerden SONRA:
//   npx tsx scripts/label-pipeline/bekleyenleri-ice-al.mts [--listeler=<klasör>] [--barkodsuz=<klasör>] [--kuru]
//   --depo=<dosya>: başka bir veritabanı (yalnız deneme kopyası için).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const b = process.cwd();
const db = await import(pathToFileURL(join(b, 'src/labelStore/db.ts')).href);
const cfg = await import(pathToFileURL(join(b, 'src/labelStore/config.ts')).href);
const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const dry = args.includes('--kuru');
const store = join(b, 'data', 'label-store');
const listsDir = resolve(flag('listeler') ?? join(homedir(), 'Desktop', 'ürün fotolar', 'emin-olunamayanlar'));

db.initLabelStoreDb(flag('depo') ?? cfg.getLabelStoreDbPath());
const inStore = (bc: string): boolean => db.listCandidatesForBarcode(bc).length > 0;
/** Reddedilmiş aday, bekleyen kaydı kapatmaz. */
const activeInStore = (bc: string): boolean => db.listCandidatesForBarcode(bc).some((c: any) => c.status !== 'rejected');
/** Barkodun bütün neden satırları: "başka ürünün fotoğrafı" notu eski bir satırda kalmış olabilir. */
const allReasons = new Map<string, string[]>();
const remember = (bc: string, ...parts: (string | null | undefined)[]) => allReasons.set(bc, [...(allReasons.get(bc) ?? []), parts.filter(Boolean).join(' ')]);

// ── Nedenler ──────────────────────────────────────────────────────────────
type Why = { reason: string; needed: string | null };
const cellsOf = (line: string) => line.split('|').slice(1, -1).map((c) => c.trim());
const teyit = new Map<string, Why & { title: string | null }>();
for (const line of readFileSync(join(store, 'teyit-listesi.md'), 'utf8').split(/\r?\n/)) {
  if (!line.startsWith('| ☐')) continue;
  const c = cellsOf(line);
  if (!/^\d{8,14}$/.test(c[1] ?? '') || c.length < 4) continue;
  remember(c[1]!, c[c.length - 2], c[c.length - 1]);
  teyit.set(c[1]!, { title: c.length >= 5 ? c[2]! : null, reason: c[c.length - 2]!, needed: c[c.length - 1]! });
}
const lists = new Map<string, Why & { title: string | null }>();
for (const dir of existsSync(listsDir) ? readdirSync(listsDir).sort() : []) {
  const file = join(listsDir, dir, 'LISTE.md');
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const c = line.startsWith('|') ? cellsOf(line) : [];
    if (!/^\d{8,14}$/.test(c[0] ?? '') || c.length < 3) continue;
    remember(c[0]!, c[2], c[3]);
    lists.set(c[0]!, { title: c[1] || null, reason: c[2]!, needed: c[3] || null });
  }
}
/** Makinenin yazdığı kısa nedenler ("iki okuma ayrışıyor: nutritionPer100.salt") okunur cümleye tercih edilmez. */
const TECHNICAL = /nutritionPer100|ingredientsText|StatementText|parti oturumu teyidi|foto–barkod denetimi|okuma [12] notu/;
function whyFor(bc: string) {
  const l = lists.get(bc);
  const t = teyit.get(bc);
  const reason = [l?.reason, t?.reason].filter((r): r is string => !!r).sort((x, y) => Number(TECHNICAL.test(x)) - Number(TECHNICAL.test(y)))[0];
  const needed = l?.needed || t?.needed || null;
  const all = `${reason ?? ''} ${needed ?? ''}`.toLocaleLowerCase('tr-TR');
  const kind = /barkod[^,.;]*(farklı|yeniden okut|okunmuyor|görünmüyor|kesik|yok|çözülemedi)|başka barkod|gönderilen numara/.test(all)
    ? 'barcode'
    : /^karar/i.test(needed ?? '') ? 'decision' : 'missing';
  return { title: t?.title ?? l?.title ?? null, reason: reason ?? 'Nedeni yazılmamış; fotoğrafları baştan sona kontrol edin.', needed, kind };
}

// ── Partiler ──────────────────────────────────────────────────────────────
const readJson = (path: string) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
/**
 * Fotoğrafı başka ürüne ait çıkan kayıtta okumalar ekrana taşınmaz: yanlış ürünün değerleri forma
 * dolu gelmemeli. Okumalar parti klasöründe durur.
 */
const WRONG_PHOTO = /başka (bir )?ürün|başka çeşit|farklı ürün|ürününe ait|ait (değil|olabilir)|karışmış/i;
/** Tek okuması olan üründe (ikinci okumaya girmemiş) Codex'in okuması gösterilir. */
function singleRead(batchDir: string, bc: string) {
  const path = join(batchDir, 'reads-codex', `${bc}-2.json`);
  const raw = readJson(path);
  if (!raw?.fields) return null;
  try {
    return db.validateLabelRead({
      reader: 'desktop_session', model: `codex (${raw._model ?? 'bilinmiyor'})`, readAt: statSync(path).mtime.toISOString(),
      fields: raw.fields, unreadableFields: raw.unreadableFields ?? [], notes: raw.notes ?? null,
    });
  } catch {
    return null; // biçimi bozuk okuma gösterilmez; alanlar boş gelir
  }
}

const inputs = new Map<string, any>();
const skipped: string[] = [];
const wrong: string[] = [];
const observed = new Map<string, number>();
for (const group of ['gonullu', 'telefon']) {
  for (const batch of readdirSync(join(store, group)).sort()) {
    const dir = join(store, group, batch);
    const manifest: any[] | null = readJson(join(dir, 'manifest.json'));
    if (!manifest) continue;
    if (!existsSync(join(dir, 'imports'))) { skipped.push(`${group}/${batch}`); continue; }
    for (const e of manifest) {
      if (inStore(e.barcode)) continue;
      const imp = readJson(join(dir, 'imports-bekletilen', `${e.barcode}.json`)) ?? readJson(join(dir, 'imports', `${e.barcode}.json`));
      const taken = new Map((e.photos ?? []).map((p: any) => [p.ref, p.takenAt]));
      const photos = (imp?.photos ?? e.photos ?? []).map((p: any, i: number) => {
        // OFF fotoğrafının kendi tarihi atıfta yazar; gönüllünün çekim anıyla karıştırılmaz.
        const offDay = /fotoğraf tarihi (\d{4}-\d{2}-\d{2})/.exec(p.attribution ?? '')?.[1];
        const at = offDay ? `${offDay}T12:00:00.000Z` : taken.get(p.ref) ?? e.observedAt;
        return { id: `p${i + 1}`, slot: p.slot, ref: p.ref, attribution: p.attribution ?? null, takenAt: new Date(at as string).toISOString(), origin: 'batch' };
      }).filter((p: any) => existsSync(join(b, 'data', p.ref)));
      const why = whyFor(e.barcode);
      const wrongPhoto = WRONG_PHOTO.test((allReasons.get(e.barcode) ?? []).join(' '));
      // Hangi yüzün bu ürüne ait olduğu belirsiz: türleri insan seçer.
      if (wrongPhoto) for (const p of photos) p.slot = null;
      if (wrongPhoto) wrong.push(`${e.barcode} ${why.title}: ${why.reason}`);
      // Aynı barkod birden çok partideyse en yeni çekilen kalır.
      const seen = observed.get(e.barcode);
      if (seen !== undefined && seen >= Date.parse(e.observedAt)) continue;
      observed.set(e.barcode, Date.parse(e.observedAt));
      inputs.set(e.barcode, {
        sourceKey: `${group}/${batch}/${e.barcode}`, barcode: e.barcode, batch: `${group}/${batch}`,
        title: why.title ?? e.productName ?? null, kind: why.kind, reason: why.reason, needed: why.needed,
        photoSource: 'intake', photos, declaredProductKind: imp?.declaredProductKind ?? null, barcodeEvidence: imp?.barcodeEvidence ?? null,
        firstRead: wrongPhoto ? null : imp?.extractRead ?? null,
        secondRead: wrongPhoto ? null : imp?.verifyRead ?? singleRead(dir, e.barcode),
      });
    }
  }
}

// ── Barkodu yalnız gözle okunmuş ürünler ──────────────────────────────────
const copies: [string, string][] = [];
const noBarcodeDir = flag('barkodsuz');
for (const name of noBarcodeDir ? readdirSync(resolve(noBarcodeDir)) : []) {
  const m = /^barkod-okunamadi (\d{8,14}) (.+)$/.exec(name);
  if (!m || inStore(m[1]!) || inputs.has(m[1]!)) continue;
  const [, bc, title] = m;
  const photos = readdirSync(join(resolve(noBarcodeDir!), name)).filter((f) => /\.jpe?g$/i.test(f)).sort().map((f, i) => {
    const ref = `label-store/elle/barkodsuz/${bc}/${f}`;
    copies.push([join(resolve(noBarcodeDir!), name, f), join(b, 'data', ref)]);
    const d = /IMG_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(f);
    const at = d ? `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}+03:00` : statSync(join(resolve(noBarcodeDir!), name, f)).mtime;
    // Hangi yüz olduğu bilinmiyor; ekranda insan seçer.
    return { id: `p${i + 1}`, slot: null, ref, attribution: null, takenAt: new Date(at).toISOString(), origin: 'batch' };
  });
  inputs.set(bc!, {
    sourceKey: `barkodsuz/${bc}`, barcode: bc, batch: 'telefon/barkodsuz', title, kind: 'barcode',
    reason: 'Barkod yalnız gözle okundu, okuyucu doğrulayamadı. Ürün bilgileri hiç okunmadı.',
    needed: 'barkodu telefonla okutup karşılaştırın; bilgileri fotoğraftan yazın', photoSource: 'intake', photos,
    declaredProductKind: null, barcodeEvidence: null, firstRead: null, secondRead: null,
  });
}

// ── Yazma ─────────────────────────────────────────────────────────────────
const open: any[] = db.listHeldProducts('open');
const known = new Set(db.listHeldProducts().map((h: any) => h.sourceKey));
const openBarcodes = new Set(open.map((h) => h.barcode));
const fresh = [...inputs.values()].filter((i) => !known.has(i.sourceKey) && !openBarcodes.has(i.barcode));
const resolved = open.filter((h) => !h.sourceKey.startsWith('elle/') && !h.draft && !h.photos.some((p: any) => p.origin === 'uploaded') && activeInStore(h.barcode));
const tally = (pick: (i: any) => string) => JSON.stringify(fresh.reduce((acc, i) => ({ ...acc, [pick(i)]: (acc[pick(i)] ?? 0) + 1 }), {} as Record<string, number>));
console.log(`Eklenecek: ${fresh.length} | zaten kayıtlı: ${inputs.size - fresh.length} | depoya girdiği için kapanacak: ${resolved.length}`);
console.log(`Tür: ${tally((i) => i.kind)}\nParti: ${tally((i) => i.batch)}\nFotoğraf yok: ${fresh.filter((i) => i.photos.length === 0).length} | iki okumalı: ${fresh.filter((i) => i.firstRead && i.secondRead).length} | tek okumalı: ${fresh.filter((i) => !i.firstRead && i.secondRead).length} | nedeni yazılmamış: ${fresh.filter((i) => i.reason.startsWith('Nedeni yazılmamış')).map((i) => i.barcode).join(', ') || 0}`);
const newer = [...inputs.values()].filter((i) => !known.has(i.sourceKey) && openBarcodes.has(i.barcode));
if (newer.length) console.log(`Listede eski kaydı açık, yeni parti fotoğrafı ALINMADI (elle bakın): ${newer.map((i) => i.sourceKey).join(', ')}`);
if (wrong.length) console.log(`Fotoğrafı başka ürüne ait olabilir, okumaları taşınmadı: ${wrong.length}\n  ${wrong.join('\n  ')}`);
if (skipped.length) console.log(`Aktarımı bitmemiş, atlanan parti: ${skipped.join(', ')}`);
if (dry) {
  for (const i of fresh.filter((_, n) => n % 12 === 0)) console.log(`  ${i.barcode} [${i.kind}] ${i.title} — ${i.reason} → ${i.needed}`);
  console.log('Kuru çalıştırma: ürün eklenmedi.');
  process.exit(0);
}
for (const [from, to] of copies) {
  if (existsSync(to)) continue;
  mkdirSync(resolve(to, '..'), { recursive: true });
  copyFileSync(from, to);
}
db.runInLabelStoreTransaction(() => {
  for (const input of fresh) db.createHeldProduct(input);
  for (const h of resolved) db.closeHeldProduct(h.id, { closedBy: 'parti-aktarimi', reason: 'Yeni fotoğraflarla etiket onayı listesine girdi.' });
});
console.log(`TAMAM: ${fresh.length} ürün eklendi, ${resolved.length} kapandı.`);
