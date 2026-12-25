// RafSkoru — Gönüllüden istenmemiş yüzleri Open Food Facts fotoğrafıyla tamamlar (proje sahibi kararı, 2026-12-23).
//
// 2026-12-23'e kadar gönüllü sayfası, OFF'ta içindekiler metni olan üründe gönüllüden yalnız besin
// tablosu istiyordu. Eksik yüz OFF'taki seçili FOTOĞRAFTAN alınır; OFF'un topluluk METNİ alınmaz.
// Fotoğraf öbürleri gibi iki bağımsız okumadan geçer. Kaynak ve yüklenme tarihi her fotoğrafın
// atfında durur; onay ekranı "fotoğraf Open Food Facts'ten" uyarısı gösterir.
//
// Kullanım (apps/backend içinden):
//   npx tsx scripts/label-pipeline/off-tamamla.mts --parti --dokum=<satırlar.jsonl> [--kuru]
//     İçindekiler fotoğrafı olmayan, depoda adayı bulunmayan gönüllü kayıtlarından yeni parti kurar:
//     data/label-store/gonullu/<tarih>-o<n>/ (gönüllü fotoğrafları + OFF'un içindekiler ve eksikse ön yüz fotoğrafı).
//   npx tsx scripts/label-pipeline/off-tamamla.mts <parti-klasörü> --on-yuz=<barkod,barkod> --dokum=<satırlar.jsonl> [--kuru]
//     Okunmuş ama ön yüzü olmayan bekletilen ürünlere yalnız ön yüz ekler (barkod-kabul.mts'ten önce).
//
// <satırlar.jsonl>: OFF'un resmî toplu dökümünden süzülmüş ürün satırları. Arama servisi kullanılmaz;
// ağdan yalnız fotoğraflar, tek tek ve bekleyerek iner. Sunucu reddederse durur; zaman aşımında bir kez yeniden
// denenir, yine olmazsa ürün atlanır (art arda üç ürün atlanırsa durur). Yarım kalan parti --devam ile sürer:
//   npx tsx scripts/label-pipeline/off-tamamla.mts --parti --devam=<parti-klasörü> --dokum=<satırlar.jsonl>
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = join(backendDir, 'data');
const intakeDir = join(dataDir, 'intake-sunucu');
const rootDir = join(dataDir, 'label-store', 'gonullu');
const off = await import(pathToFileURL(join(backendDir, 'src/labelStore/offPhotos/offLabelPhotos.ts')).href);

const args = process.argv.slice(2);
const value = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const dumpPath = value('dokum');
const dry = args.includes('--kuru');
const batchMode = args.includes('--parti');
const frontOnly = (value('on-yuz') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const batchArg = args.find((a) => !a.startsWith('--'));
if (!dumpPath || (!batchMode && (!batchArg || frontOnly.length === 0))) {
  console.error('Kullanım: off-tamamla.mts --parti | <parti-klasörü> --on-yuz=<barkodlar>  --dokum=<satırlar.jsonl> [--kuru]');
  process.exit(1);
}

type Slot = 'front' | 'ingredients';
interface OffPhoto { slot: Slot; lang: string; url: string; uploadedAt: string | null }
const products = new Map<string, Record<string, unknown>>();
for (const line of readFileSync(dumpPath, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  products.set(String(row.code), row);
}

/** OFF'ta seçili fotoğraf; Türkçe yoksa ilk dil. Tam boyu veya sürümü yoksa null (tahmin yok). */
function offPhoto(barcode: string, slot: Slot): OffPhoto | null {
  const images = off.flattenOffImages(products.get(barcode)?.images) as Record<string, any>;
  const langs = Object.keys(images).map((k) => new RegExp(`^${slot}_([a-z]{2,3})$`).exec(k)?.[1]).filter((l): l is string => !!l);
  const lang = langs.includes('tr') ? 'tr' : langs[0];
  const folder = off.offImageFolder(barcode);
  if (!lang || !folder) return null;
  const record = images[`${slot}_${lang}`];
  if (!/^[0-9]+$/.test(String(record?.rev ?? '')) || !record?.sizes?.full) return null;
  const t = Number(images[String(record.imgid)]?.uploaded_t);
  return {
    slot, lang,
    url: `https://images.openfoodfacts.org/images/products/${folder}/${slot}_${lang}.${record.rev}.full.jpg`,
    uploadedAt: Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : null,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function download(photo: OffPhoto, to: string): Promise<void> {
  if (existsSync(to)) return;
  const get = async () => {
    await sleep(1500);
    return fetch(photo.url, { headers: { 'User-Agent': 'label-photo-fetch/1.0' }, signal: AbortSignal.timeout(60_000) });
  };
  let res: Response;
  try {
    res = await get();
  } catch (err) {
    // Yalnız zaman aşımında, bekleyip bir kez daha denenir; sunucunun reddi (HTTP hatası) aşağıda durdurur.
    if ((err as Error).name !== 'TimeoutError') throw err;
    await sleep(20_000);
    res = await get();
  }
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('image/')) throw new Error(`${photo.url} → HTTP ${res.status} (${type})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new Error(`${photo.url} boş içerik döndürdü`);
  writeFileSync(to, bytes);
}
const photoEntry = (barcode: string, photo: OffPhoto, localPath: string) => ({
  slot: photo.slot,
  part: 1,
  ref: relative(dataDir, localPath).split('\\').join('/'),
  attribution: `${off.offPhotoAttribution(barcode)} — fotoğraf tarihi ${photo.uploadedAt?.slice(0, 10) ?? 'bilinmiyor'}`,
  sourceUrl: photo.url,
  localPath,
  qualityWarnings: [],
});
const writeJson = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n', 'utf8');

if (!batchMode) {
  const batchDir = resolve(batchArg!);
  const manifestPath = join(batchDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as any[];
  let timeouts = 0;
  for (const bc of frontOnly) {
    const entry = manifest.find((e) => e.barcode === bc);
    const importPath = [join(batchDir, 'imports-bekletilen', `${bc}.json`), join(batchDir, 'imports', `${bc}.json`)].find((p) => existsSync(p));
    const photo = offPhoto(bc, 'front');
    if (!entry || !importPath || !photo) { console.log(`${bc}: atlandı (${!entry ? 'partide yok' : !importPath ? 'aktarım dosyası yok' : 'OFF ön yüzü yok'})`); continue; }
    if (entry.photos.some((p: any) => p.slot === 'front')) { console.log(`${bc}: ön yüz zaten var`); continue; }
    if (dry) { console.log(`${bc}: ${photo.url} (${photo.uploadedAt?.slice(0, 10) ?? 'tarih yok'})`); continue; }
    const to = join(batchDir, bc, 'off-front.jpg');
    try {
      await download(photo, to);
      timeouts = 0;
    } catch (err) {
      // Zaman aşımında ürün atlanır, art arda üç kez olursa durur; aynı komut yeniden çalıştırılınca kalanlar denenir.
      if ((err as Error).name !== 'TimeoutError' || ++timeouts >= 3) throw err;
      console.log(`${bc}: atlandı (OFF zaman aşımı)`);
      continue;
    }
    const added = photoEntry(bc, photo, to);
    entry.photos.push(added);
    writeJson(manifestPath, manifest);
    const imp = JSON.parse(readFileSync(importPath, 'utf8'));
    imp.photos.push({ slot: added.slot, ref: added.ref, attribution: added.attribution });
    writeJson(importPath, imp);
    console.log(`${bc}: ön yüz eklendi`);
  }
  process.exit(0);
}

const store = new DatabaseSync(join(dataDir, 'label-store', 'label-store.db'), { readOnly: true });
const known = new Set(store.prepare('SELECT barcode FROM label_candidates').all().map((r: any) => r.barcode));
// Daha önceki -o partilerine girmiş ürün yeniden alınmaz.
const used = new Set<string>();
for (const dir of existsSync(rootDir) ? readdirSync(rootDir) : []) {
  const p = join(rootDir, dir, 'manifest.json');
  if (!/-o\d+$/.test(dir)) continue;
  // ayrilan.json: gözle denetimde elenenler (OFF etiketi eski ya da içindekiler değil).
  for (const f of [p, join(rootDir, dir, 'ayrilan.json')]) if (existsSync(f)) for (const e of JSON.parse(readFileSync(f, 'utf8'))) used.add(e.barcode);
}
const intake = new DatabaseSync(join(intakeDir, 'intake.db'), { readOnly: true });
const latest = new Map<string, any>();
for (const r of intake.prepare('SELECT * FROM submissions WHERE abandoned_at IS NULL ORDER BY created_at').all() as any[]) {
  const received: string[] = JSON.parse(r.received_slots);
  if (!(JSON.parse(r.requested_slots) as string[]).every((s) => received.includes(s))) continue;
  latest.set(r.barcode, { ...r, received });
}
const picked: { row: any; photos: OffPhoto[] }[] = [];
const without: string[] = [];
for (const [bc, row] of latest) {
  if (known.has(bc) || used.has(bc) || row.received.includes('ingredients')) continue;
  const ingredients = offPhoto(bc, 'ingredients');
  if (!ingredients) { without.push(bc); continue; }
  const front = row.received.includes('front') ? null : offPhoto(bc, 'front');
  picked.push({ row, photos: front ? [front, ingredients] : [ingredients] });
}
console.log(`İçindekiler fotoğrafı istenmemiş ürün: ${picked.length + without.length} | OFF'ta fotoğrafı var: ${picked.length} | yok: ${without.length}`);
if (without.length) console.log(`  OFF'ta da yok: ${without.join(' ')}`);
if (dry || picked.length === 0) { console.log('Hiçbir şey yazılmadı.'); process.exit(0); }

const today = new Date().toISOString().slice(0, 10);
const n = readdirSync(rootDir).filter((d) => new RegExp(`^${today}-o\\d+$`).test(d)).length + 1;
const resume = value('devam');
const batchDir = resume ? resolve(resume) : join(rootDir, `${today}-o${n}`);
mkdirSync(batchDir, { recursive: true });
const manifestPath = join(batchDir, 'manifest.json');
if (resume && !existsSync(manifestPath)) { console.error(`DUR: ${manifestPath} yok.`); process.exit(1); }
const manifest: unknown[] = resume ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
const statusPath = join(batchDir, 'durum.json');
const createdAt = existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, 'utf8')).olusturuldu : new Date().toISOString();
const skipped: string[] = [];
let timeoutsInRow = 0;
let stopped: string | null = null;
for (const { row, photos } of picked) {
  const dir = join(batchDir, row.barcode);
  mkdirSync(dir, { recursive: true });
  try {
    const entries: any[] = [];
    for (const photo of photos) {
      const to = join(dir, `off-${photo.slot}.jpg`);
      await download(photo, to);
      entries.push(photoEntry(row.barcode, photo, to));
    }
    const own = (row.received as string[]).filter((s) => s !== 'ingredients').sort();
    for (const slot of own) {
      const [base, part] = slot.split('_');
      const src = ['jpg', 'png'].map((ext) => join(intakeDir, 'photos', `${row.id}-${slot}.${ext}`)).find((p) => existsSync(p));
      if (!src) throw new Error(`${row.barcode}/${slot} diskte yok`);
      const to = join(dir, `${slot.replace('_', '-')}.${src.endsWith('.png') ? 'png' : 'jpg'}`);
      copyFileSync(src, to);
      entries.push({ slot: base, part: part ? Number(part) : 1, ref: relative(dataDir, to).split('\\').join('/'), attribution: null, sourceUrl: null, localPath: to, qualityWarnings: [] });
    }
    // Gözlem zamanı en ESKİ fotoğraftır: içindekiler eski bir OFF fotoğrafından geldiyse kayıt yeni görünmemeli.
    const times = [row.created_at, ...photos.filter((p) => p.slot === 'ingredients').map((p) => p.uploadedAt)].filter((t): t is string => !!t).sort();
    const product = products.get(row.barcode)!;
    manifest.push({
      barcode: row.barcode,
      productName: String(product.product_name_tr || product.product_name || '') || null,
      brands: null,
      sourceUrl: off.offProductUrl(row.barcode),
      observedAt: times[0],
      photoSource: 'intake',
      submissionId: row.id,
      photos: entries,
    });
    writeJson(manifestPath, manifest);
    timeoutsInRow = 0;
  } catch (err) {
    if ((err as Error).name === 'TimeoutError' && ++timeoutsInRow < 3) { skipped.push(row.barcode); continue; }
    stopped = (err as Error).message;
    break;
  }
}
writeJson(statusPath, { kaynak: 'gonullu+off', olusturuldu: createdAt, urun: manifest.length });
if (skipped.length) console.log(`Zaman aşımıyla atlanan: ${skipped.join(' ')}`);
if (stopped) { console.error(`DUR: ${stopped}. ${manifest.length} ürün yazıldı.`); process.exit(1); }
console.log(`HAZIR: ${batchDir} — ${manifest.length} ürün.`);
