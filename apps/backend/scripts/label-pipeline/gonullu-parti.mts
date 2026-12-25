// RafSkoru — Gönüllü fotoğraflarından etiket okuma partisi (yerel).
//
// Gönüllü aracında (data/intake) TAMAMLANMIŞ kayıtların fotoğraflarını, OFF partileriyle aynı
// biçimde bir parti klasörüne kopyalar; sonrası bilinen düzendir: küçük kopyalar → Codex okur →
// Claude okur → collect-reads → label:import → onay ekranı. Fotoğraf kaynağı depoya "intake"
// olarak yazılır (collect-reads manifest'teki photoSource'u taşır).
//
// Kullanım (apps/backend içinden):
//   npx tsx scripts/label-pipeline/gonullu-parti.mts [--adet=50] [--kuru] [--kaynak=sunucu]
//   --kuru: hiçbir şey yazmaz, yalnız neyin aktarılacağını gösterir.
//   --kaynak=sunucu: gönüllü sunucusundan çekilen kopyayı kullanır (önce sunucudan-cek.mts).
//
// Seçim: terk edilmemiş, istenen bütün fotoğrafları gelmiş, daha önce aktarılmamış kayıtlar
// (en eskiden yeniye). Aktarılan kayıt kimlikleri data/label-store/gonullu/aktarilan.json'a
// yazılır; aynı kayıt iki kez aktarılmaz.
//
// Gizlilik: manifest'e gönüllü kodu, market ya da şehir YAZILMAZ; yalnız kayıt kimliği
// (submissionId) yazılır. Kim çektiği bilgisi yalnız gönüllü aracının kendi veritabanında kalır.
// Gönüllü aracının veritabanına yazmaz; etiket deposuna yazmaz.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const b = process.cwd();
const intakeDb = await import(pathToFileURL(join(b, 'src/intake/db.ts')).href);
const intakeCfg = await import(pathToFileURL(join(b, 'src/intake/config.ts')).href);
const catalogMod = await import(pathToFileURL(join(b, 'src/catalog/catalog.ts')).href);

const dry = process.argv.includes('--kuru');
const adet = Math.min(Math.max(Number(process.argv.find((a) => a.startsWith('--adet='))?.slice(7) ?? 50) || 50, 1), 200);
// --kaynak=sunucu: sunucudan-cek.mts ile çekilen kopya (data/intake-sunucu/); varsayılan yerel data/intake/.
const kaynak = process.argv.find((a) => a.startsWith('--kaynak='))?.slice(9) ?? 'yerel';
if (kaynak !== 'yerel' && kaynak !== 'sunucu') {
  console.error('DUR: --kaynak yalnız "yerel" ya da "sunucu" olabilir.');
  process.exit(1);
}
const dataDir = join(b, 'data');
const serverCopyDir = join(dataDir, 'intake-sunucu');
if (kaynak === 'sunucu' && !existsSync(join(serverCopyDir, 'intake.db'))) {
  console.error('DUR: sunucu kopyası yok. Önce: npx tsx scripts/label-pipeline/sunucudan-cek.mts');
  process.exit(1);
}

intakeDb.initIntakeDb(kaynak === 'sunucu' ? join(serverCopyDir, 'intake.db') : intakeCfg.getIntakeDbPath());
const photosDir: string = kaynak === 'sunucu' ? join(serverCopyDir, 'photos') : intakeCfg.getIntakePhotosDir();
console.log(`Kaynak: ${kaynak === 'sunucu' ? 'sunucu kopyası (data/intake-sunucu)' : 'yerel (data/intake)'}`);
const rootDir = join(dataDir, 'label-store', 'gonullu');
const statePath = join(rootDir, 'aktarilan.json');

const exported = new Set<string>(
  existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')).submissionIds ?? []) : [],
);

type Row = { id: string; barcode: string; requestedSlots: string[]; receivedSlots: string[]; createdAt: string; clientCreatedAt: string; abandonedAt: string | null; photoWarnings?: Record<string, string[]> };
const all: Row[] = intakeDb.getAllSubmissionsForExport();
const complete = all.filter((r) => !r.abandonedAt && r.requestedSlots.length > 0 && r.requestedSlots.every((s) => r.receivedSlots.includes(s)));
const waiting = complete.filter((r) => !exported.has(r.id)).sort((x, y) => x.createdAt.localeCompare(y.createdAt));
// İçindekiler fotoğrafı istenmemiş eski kayıtlar depoya alınamaz (2026-12-23'te ölçüldü: 18'de 0);
// partiye konmaz, aktarılmış da sayılmaz. Yeniden çekim için teyit listesine yazılır.
const fresh = waiting.filter((r) => r.requestedSlots.includes('ingredients'));
const withoutIngredients = waiting.filter((r) => !r.requestedSlots.includes('ingredients'));
// Aynı barkodun birden çok tamamlanmış kaydı varsa partiye en yenisi girer; eskiler de aktarılmış sayılır.
const latestByBarcode = new Map<string, Row>();
for (const r of fresh) latestByBarcode.set(r.barcode, r);
const selected = [...latestByBarcode.values()].slice(0, adet);

console.log(`Gönüllü kaydı: ${all.length} | tamamlanmış: ${complete.length} | daha önce aktarılmış: ${complete.length - waiting.length} | bu partiye: ${selected.length}`);
if (withoutIngredients.length) console.log(`İçindekiler fotoğrafı olmayan, partiye konmayan: ${withoutIngredients.length}\n  ${withoutIngredients.map((r) => r.barcode).join(' ')}`);
if (selected.length === 0) {
  console.log('DUR: aktarılacak yeni gönüllü kaydı yok.');
  process.exit(0);
}

const photoFile = (id: string, slot: string): string | null => {
  for (const ext of ['jpg', 'png']) {
    const p = join(photosDir, `${id}-${slot}.${ext}`);
    if (existsSync(p)) return p;
  }
  return null;
};
const observedAt = (r: Row): string => {
  const client = Date.parse(r.clientCreatedAt);
  const server = Date.parse(r.createdAt);
  // Telefonda çekilip sonra gönderilen kayıtta çekim anı telefonun zamanıdır; gelecekteki ya da
  // sunucu kaydından sonraki bir zaman kabul edilmez (sunucu zamanı kullanılır).
  return Number.isFinite(client) && client <= server ? new Date(client).toISOString() : r.createdAt;
};

if (dry) {
  for (const r of selected) console.log(`  ${r.barcode}  ${r.requestedSlots.join(', ')}  ${r.createdAt}`);
  console.log('Kuru çalıştırma: hiçbir şey yazılmadı.');
  process.exit(0);
}

catalogMod.loadCatalog?.(join(dataDir, 'off-tr', 'products.jsonl'));
const catalog = catalogMod.getCatalog();

mkdirSync(rootDir, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const n = readdirSync(rootDir).filter((d) => new RegExp(`^${today}-g\\d+$`).test(d)).length + 1;
const batchDir = join(rootDir, `${today}-g${n}`);
mkdirSync(batchDir, { recursive: true });

const manifest: unknown[] = [];
const missing: string[] = [];
const warnedPhotos: string[] = [];
for (const r of selected) {
  const productDir = join(batchDir, r.barcode);
  mkdirSync(productDir, { recursive: true });
  const photos: unknown[] = [];
  // Uzun etiketlerde aynı bölümün devam parçaları (ingredients_2, ingredients_3 …) temel
  // fotoğrafın hemen ardından, sırayla aktarılır: dosya adı "ingredients-2.jpg", depo slotu
  // yine "ingredients". Okuyucular aynı bölümün parçalarını tek metin olarak birleştirir.
  const slotsInOrder: string[] = [];
  for (const slot of r.requestedSlots) {
    slotsInOrder.push(slot);
    for (const part of [2, 3]) if (r.receivedSlots.includes(`${slot}_${part}`)) slotsInOrder.push(`${slot}_${part}`);
  }
  // Barkod fotoğrafı istenen yüzlerden değildir; varsa kanıt olarak en sona eklenir.
  if (r.receivedSlots.includes('barcode')) slotsInOrder.push('barcode');
  for (const slot of slotsInOrder) {
    const [base, part] = slot.split('_');
    const src = photoFile(r.id, slot);
    if (!src) { missing.push(`${r.barcode}/${slot}`); continue; }
    const fileBase = part ? `${base}-${part}` : base;
    const localPath = join(productDir, `${fileBase}.${src.endsWith('.png') ? 'png' : 'jpg'}`);
    copyFileSync(src, localPath);
    // Telefondaki ön test uyarısına rağmen gönderildiyse (bulanık/karanlık/parlama/küçük) not düşülür.
    const qualityWarnings = r.photoWarnings?.[slot] ?? [];
    if (qualityWarnings.length) warnedPhotos.push(`${r.barcode}/${fileBase} (${qualityWarnings.join(',')})`);
    photos.push({ slot: base, part: part ? Number(part) : 1, ref: relative(dataDir, localPath).split('\\').join('/'), attribution: null, sourceUrl: null, localPath, qualityWarnings });
  }
  if (photos.length === 0) continue;
  manifest.push({
    barcode: r.barcode,
    productName: catalog.byId.get(r.barcode)?.name ?? null,
    brands: null,
    sourceUrl: null,
    observedAt: observedAt(r),
    photoSource: 'intake',
    submissionId: r.id,
    photos,
  });
}

writeFileSync(join(batchDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
writeFileSync(join(batchDir, 'durum.json'), JSON.stringify({ kaynak: 'gonullu', olusturuldu: new Date().toISOString(), urun: manifest.length }, null, 2) + '\n', 'utf8');

// Seçilenler ve aynı barkodun eski tamamlanmış kayıtları aktarılmış sayılır.
const selectedBarcodes = new Set(selected.map((r) => r.barcode));
for (const r of fresh) if (selectedBarcodes.has(r.barcode)) exported.add(r.id);
const tmp = `${statePath}.incoming`;
writeFileSync(tmp, JSON.stringify({ guncellendi: new Date().toISOString(), submissionIds: [...exported] }, null, 2) + '\n', 'utf8');
renameSync(tmp, statePath);

if (missing.length) console.log(`UYARI: diskte bulunamayan fotoğraf: ${missing.join(' ')}`);
if (warnedPhotos.length) console.log(`NOT: ön test uyarısıyla gönderilmiş ${warnedPhotos.length} fotoğraf (onayda dikkat): ${warnedPhotos.join(' ')}`);
console.log(`HAZIR: ${batchDir} — ${manifest.length} ürün.`);
console.log('Sonraki adım: shrink-photos.ps1 → make-jobs.mjs codex → Codex okuması (GONULLU-PARTI.md).');
