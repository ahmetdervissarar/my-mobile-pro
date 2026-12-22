/**
 * RafSkoru — Veri paketlerinden barkod → ürün adı listesi ve "önce bunları çekin" listesi
 * apps/backend/scripts/label-pipeline/barkod-adlari.mts
 *
 * Proje sahibi kararı (2026-12-22):
 *  1. Gönüllü aracı, katalogda adı olmayan barkodda paketteki adı "doğrulanmamış"
 *     diye gösterir (yanlış barkod hemen fark edilsin). Çıktı:
 *     data/intake/barkod-adlari.json → sunucuya `sunucudan-cek.mts --ihtiyac-gonder`.
 *  2. OFF'ta da etiket deposunda da hiç olmayan barkodlar "önce bunları çekin"
 *     listesine girer: Masaüstü\ürün fotolar\oncelik-listesi\ONCELIK-LISTESI.md (+ .csv).
 *
 * Ad yalnız gösterim içindir: hiçbir fotoğraf, alerjen ya da ürün verisi kararına girmez.
 * Bu araç internete çıkmaz; yalnız proje sahibinin getirdiği paket dosyalarını okur.
 *
 * Kullanım (paket klasörleri; içlerindeki *.jsonl dosyaları okunur):
 *   npx tsx scripts/label-pipeline/barkod-adlari.mts --paket=<klasör> [--paket=<klasör> ...] [--kuru]
 * Kurallar:
 *   - barkodu geçersiz (kontrol basamağı) ya da adı boş satır alınmaz;
 *   - adında "Celiski" geçen dosyadaki barkodlar hiç alınmaz (paketin kendi çelişki listesi);
 *   - aynı barkod farklı paketlerde farklı MARKA ile geçiyorsa alınmaz (karışmış eşleşme);
 *   - OFF kataloğunda adı olan barkod listeye girmez (orada zaten ad var).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidGtin } from '../../src/tools/offTurkey/normalize.js';

const backendDir = join(import.meta.dirname, '..', '..');
const packageDirs = process.argv.filter((arg) => arg.startsWith('--paket=')).map((arg) => arg.slice('--paket='.length));
const dryRun = process.argv.includes('--kuru');
if (packageDirs.length === 0) {
  console.error('DUR: en az bir --paket=<klasör> gerekli.');
  process.exit(1);
}

type Entry = { name: string; brand: string | null; sources: Set<string> };

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text || null;
}

function brandKey(brand: string | null): string {
  return (brand ?? '').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]/gu, '');
}

const entries = new Map<string, Entry>();
const excluded = new Set<string>();
const brandConflict = new Set<string>();
let rowsRead = 0;
let rowsSkipped = 0;

for (const dir of packageDirs) {
  if (!existsSync(dir)) {
    console.error(`DUR: paket klasörü yok: ${dir}`);
    process.exit(1);
  }
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()) {
    const isConflictFile = /celiski/i.test(file);
    for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      rowsRead += 1;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line);
      } catch {
        rowsSkipped += 1;
        continue;
      }
      const gtin = clean(row.gtin);
      if (!gtin || !/^[0-9]{8,14}$/.test(gtin) || !isValidGtin(gtin)) {
        rowsSkipped += 1;
        continue;
      }
      if (isConflictFile) {
        excluded.add(gtin);
        continue;
      }
      const name = clean(row.name);
      if (!name) {
        rowsSkipped += 1;
        continue;
      }
      const brand = clean(row.brand);
      const existing = entries.get(gtin);
      if (!existing) {
        entries.set(gtin, { name, brand, sources: new Set([`${basename(dir)}/${file}`]) });
      } else {
        if (brandKey(existing.brand) && brandKey(brand) && brandKey(existing.brand) !== brandKey(brand)) {
          brandConflict.add(gtin);
        }
        existing.sources.add(`${basename(dir)}/${file}`);
        if (!existing.brand && brand) existing.brand = brand;
      }
    }
  }
}
for (const gtin of [...excluded, ...brandConflict]) entries.delete(gtin);

// OFF kataloğu: adı olan barkod listeye girmez.
const offNamed = new Set<string>();
const offAll = new Set<string>();
for (const line of readFileSync(join(backendDir, 'data', 'off-tr', 'products.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const record = JSON.parse(line) as { gtin?: string; name?: string | null; brand?: string | null };
  if (!record.gtin) continue;
  offAll.add(record.gtin);
  if (clean(record.name) || clean(record.brand)) offNamed.add(record.gtin);
}
const db = new DatabaseSync(join(backendDir, 'data', 'label-store', 'label-store.db'), { readOnly: true });
const inStore = new Set(
  (db.prepare('SELECT DISTINCT barcode FROM label_candidates').all() as { barcode: string }[]).map((r) => r.barcode),
);
db.close();

const names: Record<string, { name: string; brand: string | null }> = {};
const priority: { gtin: string; name: string; brand: string | null }[] = [];
for (const [gtin, entry] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
  if (!offNamed.has(gtin)) names[gtin] = { name: entry.name, brand: entry.brand };
  if (!offAll.has(gtin) && !inStore.has(gtin)) priority.push({ gtin, name: entry.name, brand: entry.brand });
}

console.log(
  `okunan satır ${rowsRead} · atlanan ${rowsSkipped} · çelişki listesinden çıkarılan ${excluded.size} · ` +
    `marka çelişkisi ${brandConflict.size} · geçerli barkod ${entries.size}`,
);
console.log(`ad listesine giren (OFF'ta adı yok): ${Object.keys(names).length}`);
console.log(`öncelik listesi (OFF'ta ve depoda yok): ${priority.length}`);
if (dryRun) process.exit(0);

const namesFile = join(backendDir, 'data', 'intake', 'barkod-adlari.json');
mkdirSync(join(backendDir, 'data', 'intake'), { recursive: true });
writeFileSync(
  namesFile,
  JSON.stringify(
    {
      note: 'Doğrulanmamış barkod–ad eşleşmeleri; yalnız gönüllü aracında karşılaştırma için gösterilir.',
      generatedAt: new Date().toISOString(),
      products: names,
    },
    null,
    1,
  ) + '\n',
);
console.log(`yazıldı: ${namesFile}`);

// Öncelik listesi: markaya göre gruplu, en kalabalık marka önce.
const byBrand = new Map<string, typeof priority>();
for (const item of priority) {
  const key = item.brand ?? 'Marka belirtilmemiş';
  byBrand.set(key, [...(byBrand.get(key) ?? []), item]);
}
const brands = [...byBrand].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'tr'));
const outDir = join(homedir(), 'Desktop', 'ürün fotolar', 'oncelik-listesi');
mkdirSync(outDir, { recursive: true });
const md: string[] = [
  '# Önce bunları çekin',
  '',
  `Hazırlanma: ${new Date().toISOString().slice(0, 10)} · ${priority.length} ürün · ${brands.length} marka`,
  '',
  'Bu ürünler ne OFF\'ta ne de bizim depomuzda var. Barkod ve ad, getirdiğiniz veri paketlerinden;',
  'ad doğrulanmamıştır, raftaki ürünle karşılaştırın. Gönüllü aracında bu barkodlar okutulunca ad',
  'görünür ve üç fotoğraf (ön yüz, içindekiler, besin tablosu) istenir.',
  '',
];
for (const [brand, items] of brands) {
  md.push(`## ${brand} (${items.length})`, '', '| Barkod | Ürün |', '|---|---|');
  for (const item of items) md.push(`| ${item.gtin} | ${item.name.replace(/\|/g, '/')} |`);
  md.push('');
}
writeFileSync(join(outDir, 'ONCELIK-LISTESI.md'), md.join('\n'));
const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;
writeFileSync(
  join(outDir, 'oncelik-listesi.csv'),
  '\uFEFF' +
    ['barkod;marka;urun', ...priority.map((i) => [i.gtin, i.brand ?? '', i.name].map(csvCell).join(';'))].join('\r\n') +
    '\r\n',
);
console.log(`yazıldı: ${join(outDir, 'ONCELIK-LISTESI.md')} (+ oncelik-listesi.csv)`);
