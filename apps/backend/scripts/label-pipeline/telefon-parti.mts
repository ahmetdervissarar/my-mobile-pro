// RafSkoru — Koordinatörün telefon fotoğraflarından etiket okuma partisi (yerel).
//
// Girdi, ana oturumda gözle kontrol edilmiş bir grup dosyasıdır (TELEFON-PARTI.md): her ürün için
// fotoğraftaki barkoddan makineyle okunmuş barkod ve o ürünün fotoğrafları ("front" = ön yüz,
// "label" = etiket yüzü). Bu araç fotoğrafları gönüllü partileriyle aynı biçimde bir parti
// klasörüne KOPYALAR; sonrası bilinen düzendir: küçük kopyalar → Codex okur → Claude okur →
// collect-reads → label:import → onay ekranı.
//
// Kullanım (apps/backend içinden):
//   npx tsx scripts/label-pipeline/telefon-parti.mts --gruplar=<dosya> [--adet=50] [--kuru]
//   --kuru: hiçbir şey yazmaz, yalnız neyin aktarılacağını gösterir.
//
// Köken: depoya "intake" (sahada çekilmiş fotoğraf) olarak yazılır; "koordinatör telefonu"
// bilgisi parti klasöründeki manifest'te (collectedBy) ve durum.json'da kalır.
// Etiket yüzleri "etiket-1.jpg, etiket-2.jpg …" adıyla, çekim sırasıyla kopyalanır; hangi
// fotoğrafta hangi bölümün olduğu belirtilmez (okuyucu kuralı 3b). Depoda bu fotoğrafların
// slotu "ingredients"tır (etiket yüzü); ön yüz fotoğrafları "front".
//
// Seçim: daha önce aktarılmamış, depoda adayı ya da onaylı kaydı olmayan ürünler (dosya
// sırasıyla). Aktarılan barkodlar data/label-store/telefon/aktarilan.json'a yazılır; aynı
// barkod iki kez aktarılmaz. Kaynak klasördeki fotoğraflara dokunulmaz.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const b = process.cwd();
const catalogMod = await import(pathToFileURL(join(b, 'src/catalog/catalog.ts')).href);

const dry = process.argv.includes('--kuru');
const adet = Math.min(Math.max(Number(process.argv.find((a) => a.startsWith('--adet='))?.slice(7) ?? 50) || 50, 1), 200);
const gruplarArg = process.argv.find((a) => a.startsWith('--gruplar='))?.slice(10);
if (!gruplarArg) {
  console.error('DUR: --gruplar=<kontrol edilmiş grup dosyası> gerekli (TELEFON-PARTI.md).');
  process.exit(1);
}

type Photo = { file: string; slot: 'front' | 'label'; takenAt: string };
type Product = { barcode: string; photos: Photo[] };
const gruplar = JSON.parse(readFileSync(resolve(gruplarArg), 'utf8'));
const sourceRoot: string = gruplar.klasor;
if (gruplar.kaynak !== 'koordinator_telefonu' || typeof sourceRoot !== 'string' || !Array.isArray(gruplar.urunler)) {
  console.error('DUR: grup dosyası beklenen biçimde değil (kaynak, klasor, urunler).');
  process.exit(1);
}

const isValidGtin = (code: string): boolean => {
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(code)) return false;
  const d = code.padStart(13, '0').split('').map(Number);
  const sum = d.slice(0, 12).reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === d[12];
};

// ── Doğrulama: bir hata varsa hiçbir şey yazılmaz ──────────────────────────
const problems: string[] = [];
const seen = new Set<string>();
for (const p of gruplar.urunler as Product[]) {
  if (!isValidGtin(p.barcode)) problems.push(`${p.barcode}: geçerli bir barkod değil`);
  if (seen.has(p.barcode)) problems.push(`${p.barcode}: iki kez geçiyor`);
  seen.add(p.barcode);
  if (!p.photos?.length) problems.push(`${p.barcode}: fotoğraf yok`);
  if (!p.photos?.some((x) => x.slot === 'label')) problems.push(`${p.barcode}: etiket yüzü fotoğrafı yok`);
  for (const x of p.photos ?? []) {
    if (x.slot !== 'front' && x.slot !== 'label') problems.push(`${p.barcode}: bilinmeyen yüz "${x.slot}"`);
    if (isAbsolute(x.file) || x.file.split(/[\\/]/).includes('..')) problems.push(`${p.barcode}: klasör dışı yol ${x.file}`);
    else if (!existsSync(join(sourceRoot, x.file))) problems.push(`${p.barcode}: dosya yok ${x.file}`);
    if (!/\.(jpe?g)$/i.test(x.file)) problems.push(`${p.barcode}: JPEG değil ${x.file}`);
    if (!Number.isFinite(Date.parse(x.takenAt))) problems.push(`${p.barcode}: çekim zamanı yok ${x.file}`);
  }
}
if (problems.length) {
  console.error(`DUR: grup dosyasında ${problems.length} sorun:\n  ${problems.slice(0, 20).join('\n  ')}`);
  process.exit(1);
}

const dataDir = join(b, 'data');
const rootDir = join(dataDir, 'label-store', 'telefon');
const statePath = join(rootDir, 'aktarilan.json');
const exported = new Set<string>(existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')).barcodes ?? []) : []);

// Depoda zaten adayı ya da onaylı kaydı olan ürün bu yoldan yeniden okunmaz (listelenir).
const inStore = new Map<string, string>();
const storePath = join(dataDir, 'label-store', 'label-store.db');
if (existsSync(storePath)) {
  const db = new DatabaseSync(storePath, { readOnly: true });
  for (const r of db.prepare('SELECT barcode FROM verified_label_products').all() as { barcode: string }[]) inStore.set(r.barcode, 'onaylı');
  for (const r of db.prepare('SELECT barcode, status FROM label_candidates').all() as { barcode: string; status: string }[]) {
    if (!inStore.has(r.barcode)) inStore.set(r.barcode, `aday (${r.status})`);
  }
  db.close();
}

const all = gruplar.urunler as Product[];
const already = all.filter((p) => inStore.has(p.barcode));
const fresh = all.filter((p) => !exported.has(p.barcode) && !inStore.has(p.barcode));
const selected = fresh.slice(0, adet);
console.log(`Grup dosyasında ürün: ${all.length} | daha önce aktarılmış: ${all.filter((p) => exported.has(p.barcode)).length} | depoda zaten var: ${already.length} | bu partiye: ${selected.length} | sonraya kalan: ${fresh.length - selected.length}`);
if (already.length) console.log(`NOT: depoda zaten olan (aktarılmadı): ${already.map((p) => `${p.barcode} ${inStore.get(p.barcode)}`).join(', ')}`);
if (selected.length === 0) {
  console.log('DUR: aktarılacak yeni ürün yok.');
  process.exit(0);
}
if (dry) {
  for (const p of selected) console.log(`  ${p.barcode}  ön yüz ${p.photos.filter((x) => x.slot === 'front').length}, etiket ${p.photos.filter((x) => x.slot === 'label').length}`);
  console.log('Kuru çalıştırma: hiçbir şey yazılmadı.');
  process.exit(0);
}

catalogMod.loadCatalog?.(join(dataDir, 'off-tr', 'products.jsonl'));
const catalog = catalogMod.getCatalog();

mkdirSync(rootDir, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const n = readdirSync(rootDir).filter((d) => new RegExp(`^${today}-t\\d+$`).test(d)).length + 1;
const batchDir = join(rootDir, `${today}-t${n}`);
mkdirSync(batchDir, { recursive: true });

const manifest: unknown[] = [];
for (const p of selected) {
  const productDir = join(batchDir, p.barcode);
  mkdirSync(productDir, { recursive: true });
  const photos: unknown[] = [];
  const counters = { front: 0, label: 0 };
  for (const x of p.photos) {
    counters[x.slot] += 1;
    const k = counters[x.slot];
    const name = x.slot === 'front' ? (k === 1 ? 'front.jpg' : `front-${k}.jpg`) : `etiket-${k}.jpg`;
    const localPath = join(productDir, name);
    copyFileSync(join(sourceRoot, x.file), localPath);
    photos.push({
      slot: x.slot === 'front' ? 'front' : 'ingredients',
      part: k,
      ref: relative(dataDir, localPath).split('\\').join('/'),
      attribution: null,
      sourceUrl: null,
      localPath,
      takenAt: x.takenAt,
    });
  }
  // Ürünün gözlem anı: ilk fotoğrafının çekim zamanı.
  const observedAt = new Date(Math.min(...p.photos.map((x) => Date.parse(x.takenAt)))).toISOString();
  manifest.push({
    barcode: p.barcode,
    productName: catalog.byId.get(p.barcode)?.name ?? null,
    brands: null,
    sourceUrl: null,
    observedAt,
    photoSource: 'intake',
    collectedBy: 'koordinator_telefonu',
    photoLayout: 'telefon',
    photos,
  });
}

writeFileSync(join(batchDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
writeFileSync(join(batchDir, 'durum.json'), JSON.stringify({ kaynak: 'telefon', toplayan: 'koordinator_telefonu', grupDosyasi: relative(b, resolve(gruplarArg)).split('\\').join('/'), olusturuldu: new Date().toISOString(), urun: manifest.length }, null, 2) + '\n', 'utf8');

for (const p of selected) exported.add(p.barcode);
const tmp = `${statePath}.incoming`;
writeFileSync(tmp, JSON.stringify({ guncellendi: new Date().toISOString(), barcodes: [...exported] }, null, 2) + '\n', 'utf8');
renameSync(tmp, statePath);

console.log(`HAZIR: ${batchDir} — ${manifest.length} ürün.`);
console.log('Sonraki adım: shrink-photos.ps1 → make-jobs.mjs codex → Codex okuması (TELEFON-PARTI.md).');
