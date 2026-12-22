/**
 * RafSkoru — Market sitesi ürün kartı paketinden etiket deposu adayı
 * apps/backend/scripts/label-pipeline/market-paket.mts
 *
 * Proje sahibi kararı (2026-12-22): "RafSkoru_Tam_Urunler" paketi (Sarıyer Market
 * ürün kartlarından derlenmiş; içindekilerin tam metni, alerjen beyanı ve 100 g/ml
 * besin tablosu) havuza 'retailer_listing' kaynağıyla alınır. RafSkoru bu siteden
 * kendisi veri toplamaz; yalnız proje sahibinin verdiği paket işlenir.
 *
 * Kurallar:
 *   - OFF'ta ya da depoda zaten olan barkod alınmaz (market kartı OFF verisiyle
 *     birleştirilmez; mükerrer aday üretilmez).
 *   - Her kayıt sınanır: GTIN kontrol basamağı, kartta okunan barkod, görsel
 *     bütünlüğü (sha256), birim (100 g / 100 ml), kJ↔kcal, doymuş yağ ≤ yağ,
 *     şeker ≤ karbonhidrat, enerji ≈ 9·yağ + 4·protein + 4·karbonhidrat (+2·lif),
 *     içindekiler dolu. Bir kontrol bile tutmazsa ürün depoya GİRMEZ; görseli ve
 *     kart metni "emin olunamayanlar" klasörüne kopyalanır.
 *   - Alerjen beyanı cümlelere ayrılır: "içerebilir" geçen cümle iz alanına, diğerleri
 *     "içerir" alanına gider. Yorum backend sözlüğündedir (labelAllergenStatement.ts).
 *   - Kanıt: ön yüz görseli + kart metninin PNG görüntüsü (içindekiler ve besin
 *     tablosu yuvaları). Kart metni görüntüsü ambalaj fotoğrafı değildir; onay
 *     ekranı bunu ayrıca söyler (review.ts 'retailer_listing_source').
 *   - ~%10 doğrulama havuzu: marka başına bir yeni ürün + OFF ile en çok çelişen
 *     ürünler (kaynağın güvenilirliğini ölçmek için) → NUMUNE-LISTESI.md.
 *
 * Kullanım (apps/backend içinden):
 *   npx tsx scripts/label-pipeline/market-paket.mts --paket=<açılmış paket klasörü>
 *     [--klasor=sariyer-2026-12-21] [--kuru]
 *   Sonra: npm run label:import -- data/label-store/market/<klasör>/imports
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidGtin } from '../../src/tools/offTurkey/normalize.js';
import { allergenInfoFromLabelStatement } from '../../src/price/productFacts/labelAllergenStatement.js';

interface PackageRow {
  gtin: string;
  brand: string;
  name: string;
  quantity: string;
  basis: string;
  ingredientsVerbatim: string;
  allergenStatement: string | null;
  energyKcal: number;
  energyKj: number;
  fat: number;
  saturatedFat: number;
  carbohydrates: number;
  sugars: number;
  proteins: number;
  salt: number;
  fiber?: number | null;
  nutritionText: string;
  sourceUrl: string;
  sourceName: string;
  checkedAt: string;
  sourceGtin: string;
  imagePath: string;
  imageSha256: string;
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.join('=') || 'true'] as const;
  }),
);
const packageDir = args.get('paket');
if (!packageDir) throw new Error('--paket=<açılmış paket klasörü> gerekli');
const folderName = args.get('klasor') ?? 'sariyer-2026-12-21';
const dryRun = args.has('kuru');

const backendDir = join(import.meta.dirname, '..', '..');
const outDir = join(backendDir, 'data', 'label-store', 'market', folderName);
const refPrefix = `label-store/market/${folderName}`;
const desktop = join(homedir(), 'Desktop', 'ürün fotolar');
const uncertainDir = join(desktop, 'emin-olunamayanlar', `market-${folderName}`);
const sampleDir = join(desktop, `market-numune-${folderName}`);

const rows: PackageRow[] = readFileSync(join(packageDir, 'products.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

// OFF kataloğu ve depo: zaten olan barkod alınmaz.
const offNutrition = new Map<string, Record<string, number | null> | null>();
for (const line of readFileSync(join(backendDir, 'data', 'off-tr', 'products.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const record = JSON.parse(line);
  if (record.gtin) offNutrition.set(record.gtin, record.nutrition100g ?? null);
}
const db = new DatabaseSync(join(backendDir, 'data', 'label-store', 'label-store.db'), { readOnly: true });
const inStore = new Set((db.prepare('SELECT DISTINCT barcode FROM label_candidates').all() as { barcode: string }[]).map((r) => r.barcode));
db.close();

function splitStatement(statement: string | null): { declared: string | null; trace: string | null } {
  if (!statement?.trim()) return { declared: null, trace: null };
  const sentences = statement.split(/(?<=[.!])\s*(?=\p{L})/u).map((s) => s.trim()).filter(Boolean);
  const isTrace = (s: string) => /içerebilir/.test(s.toLocaleLowerCase('tr-TR'));
  return {
    declared: sentences.filter((s) => !isTrace(s)).join(' ') || null,
    trace: sentences.filter(isTrace).join(' ') || null,
  };
}

function problemsOf(row: PackageRow): string[] {
  const problems: string[] = [];
  if (!isValidGtin(row.gtin)) problems.push('barkod kontrol basamağı tutmuyor');
  if (row.sourceGtin !== row.gtin) problems.push(`kartta okunan barkod farklı (${row.sourceGtin})`);
  if (!['100 g', '100 ml'].includes(row.basis)) problems.push(`besin tablosu birimi belirsiz (${row.basis})`);
  const nums = ['energyKcal', 'energyKj', 'fat', 'saturatedFat', 'carbohydrates', 'sugars', 'proteins', 'salt'] as const;
  for (const key of nums) if (typeof row[key] !== 'number' || !Number.isFinite(row[key])) problems.push(`${key} eksik`);
  if (problems.length) return problems;
  if (Math.abs(row.energyKj / 4.184 - row.energyKcal) > Math.max(2, row.energyKcal * 0.03)) problems.push(`kJ/kcal tutmuyor (${row.energyKj}/${row.energyKcal})`);
  if (row.saturatedFat > row.fat) problems.push('doymuş yağ toplam yağdan büyük');
  if (row.sugars > row.carbohydrates) problems.push('şeker karbonhidrattan büyük');
  const calc = 9 * row.fat + 4 * row.proteins + 4 * row.carbohydrates + 2 * (row.fiber ?? 0);
  if (Math.abs(calc - row.energyKcal) > Math.max(20, row.energyKcal * 0.15)) problems.push(`enerji besin öğeleriyle tutmuyor (${row.energyKcal} kcal, hesap ~${Math.round(calc)})`);
  if (!row.ingredientsVerbatim?.trim() || row.ingredientsVerbatim.trim().length < 5) problems.push('içindekiler boş');
  const imageFile = join(packageDir!, row.imagePath);
  if (!existsSync(imageFile)) problems.push('görsel dosyası yok');
  else if (createHash('sha256').update(readFileSync(imageFile)).digest('hex') !== row.imageSha256) problems.push('görsel bütünlüğü tutmuyor');
  return problems;
}

/** OFF ile en büyük göreli fark (ikisinde de olan değerler). */
function offConflict(row: PackageRow): { score: number; text: string } | null {
  const off = offNutrition.get(row.gtin);
  if (!off || off.energyKcal == null) return null;
  const pairs: [string, number, number | null | undefined][] = [
    ['enerji', row.energyKcal, off.energyKcal],
    ['yağ', row.fat, off.fat],
    ['doymuş yağ', row.saturatedFat, off.saturatedFat],
    ['karbonhidrat', row.carbohydrates, off.carbohydrates],
    ['şeker', row.sugars, off.sugars],
    ['protein', row.proteins, off.proteins],
    ['tuz', row.salt, off.salt],
  ];
  let score = 0;
  const parts: string[] = [];
  for (const [label, a, b] of pairs) {
    if (b == null) continue;
    if (Math.abs(a - b) <= Math.max(0.15, 0.05 * Math.max(a, b))) continue;
    score = Math.max(score, Math.abs(a - b) / Math.max(a, b, 0.01));
    parts.push(`${label} ${a} / OFF ${Number(b.toFixed(3))}`);
  }
  return parts.length ? { score, text: parts.join(', ') } : null;
}

function wrap(text: string, width = 95): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if ((line + ' ' + word).trim().length > width) {
        lines.push(line);
        line = word;
      } else line = (line + ' ' + word).trim();
    }
    if (line) lines.push(line);
  }
  return lines;
}

function cardLines(row: PackageRow): string[] {
  const basis = row.basis === '100 ml' ? '100 ml' : '100 g';
  return [
    `MARKET SİTESİ ÜRÜN KARTI METNİ — ambalaj fotoğrafı değildir`,
    `${row.sourceName} · alındığı tarih ${row.checkedAt}`,
    ...wrap(row.sourceUrl, 110),
    '',
    ...wrap(`${row.name} — ${row.quantity} — barkod ${row.gtin}`),
    '',
    'İçindekiler:',
    ...wrap(row.ingredientsVerbatim),
    '',
    'Alerjen beyanı:',
    ...wrap(row.allergenStatement ?? '(kartta yok)'),
    '',
    `Besin değerleri (${basis}):`,
    `Enerji ${row.energyKj} kJ / ${row.energyKcal} kcal · Yağ ${row.fat} g · Doymuş yağ ${row.saturatedFat} g`,
    `Karbonhidrat ${row.carbohydrates} g · Şeker ${row.sugars} g · Lif ${row.fiber ?? '—'} g · Protein ${row.proteins} g · Tuz ${row.salt} g`,
    '',
    'Kart tablosu metni:',
    ...wrap(row.nutritionText),
  ];
}

/** Kart metnini PNG'ye çizer (Windows System.Drawing; yeni paket gerekmez). */
function renderCards(jobs: { out: string; lines: string[] }[]): void {
  if (jobs.length === 0) return;
  const jobFile = join(outDir, 'kart-isleri.json');
  writeFileSync(jobFile, JSON.stringify(jobs), 'utf8');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$jobs = [System.IO.File]::ReadAllText($env:RS_JOBS, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$font = New-Object System.Drawing.Font('Segoe UI', 15)
$bold = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold)
foreach ($job in $jobs) {
  $lineH = 26
  $h = 40 + $lineH * $job.lines.Count
  $bmp = New-Object System.Drawing.Bitmap 1200, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear([System.Drawing.Color]::White)
  $y = 20
  $i = 0
  foreach ($line in $job.lines) {
    $f = if ($i -eq 0 -or $line -match ':$') { $bold } else { $font }
    $g.DrawString([string]$line, $f, [System.Drawing.Brushes]::Black, 24, $y)
    $y += $lineH; $i++
  }
  $bmp.Save($job.out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
'TAMAM'
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    env: { ...process.env, RS_JOBS: jobFile },
    encoding: 'utf8',
  });
  const missing = jobs.filter((job) => !existsSync(job.out));
  if (!result.includes('TAMAM') || missing.length) throw new Error(`kart görüntüsü çizilemedi (${missing.length} eksik)`);
}

// ── Sınıflandırma ─────────────────────────────────────────────────────────────
const seen = new Set<string>();
const toImport: PackageRow[] = [];
const uncertain: { row: PackageRow; problems: string[] }[] = [];
const skippedOff: PackageRow[] = [];
const skippedStore: PackageRow[] = [];
const conflicts: { row: PackageRow; score: number; text: string }[] = [];
for (const row of rows) {
  if (seen.has(row.gtin)) {
    uncertain.push({ row, problems: ['pakette mükerrer barkod'] });
    continue;
  }
  seen.add(row.gtin);
  const conflict = offConflict(row);
  if (conflict) conflicts.push({ row, ...conflict });
  if (offNutrition.has(row.gtin)) {
    skippedOff.push(row);
    continue;
  }
  if (inStore.has(row.gtin)) {
    skippedStore.push(row);
    continue;
  }
  const problems = problemsOf(row);
  if (problems.length) uncertain.push({ row, problems });
  else toImport.push(row);
}

console.log(`paket ${rows.length} · OFF'ta var (alınmadı) ${skippedOff.length} · depoda var (alınmadı) ${skippedStore.length}`);
console.log(`depoya aday ${toImport.length} · emin olunamayan ${uncertain.length} · OFF ile çelişen ${conflicts.length}`);
for (const { row, problems } of uncertain) console.log(`  ŞÜPHELİ ${row.gtin} ${row.name}: ${problems.join('; ')}`);
if (dryRun) process.exit(0);

// ── Çıktılar ──────────────────────────────────────────────────────────────────
mkdirSync(join(outDir, 'imports'), { recursive: true });
const readAt = new Date().toISOString();
const cardJobs: { out: string; lines: string[] }[] = [];
let recognized = 0;
for (const row of toImport) {
  const productDir = join(outDir, row.gtin);
  mkdirSync(productDir, { recursive: true });
  const ext = row.imagePath.toLowerCase().endsWith('.png') ? 'png' : 'jpg';
  copyFileSync(join(packageDir, row.imagePath), join(productDir, `on-yuz.${ext}`));
  cardJobs.push({ out: join(productDir, 'kart-metni.png'), lines: cardLines(row) });

  const { declared, trace } = splitStatement(row.allergenStatement);
  if (allergenInfoFromLabelStatement(declared, trace)?.allergenInfo) recognized++;
  const observedAt = new Date(`${row.checkedAt}T12:00:00.000Z`).toISOString();
  const read = {
    reader: 'listing_text',
    model: null,
    readAt,
    fields: {
      productName: row.name,
      brand: row.brand,
      quantityText: row.quantity,
      ingredientsText: row.ingredientsVerbatim.replace(/\s+/g, ' ').trim(),
      ingredientsLang: 'tr',
      allergenStatementText: declared,
      traceStatementText: trace,
      nutritionPer100: {
        basis: row.basis === '100 ml' ? '100ml' : '100g',
        energyKcal: row.energyKcal,
        fat: row.fat,
        saturatedFat: row.saturatedFat,
        carbohydrates: row.carbohydrates,
        sugars: row.sugars,
        fiber: row.fiber ?? null,
        protein: row.proteins,
        salt: row.salt,
      },
    },
    unreadableFields: [],
    notes:
      `Kaynak: ${row.sourceName} ürün kartı (${row.sourceUrl}), alındığı tarih ${row.checkedAt}. ` +
      'Değerler kart metninden alındı; iki okuma aynı metindir, bağımsız değildir. Ambalajla doğrulanmadı.',
  };
  const attribution = `${row.sourceName} ürün kartı — ${row.sourceUrl} — alındı ${row.checkedAt}`;
  const importFile = {
    barcode: row.gtin,
    photoSource: 'retailer_listing',
    photos: [
      { slot: 'front', ref: `${refPrefix}/${row.gtin}/on-yuz.${ext}`, attribution },
      { slot: 'ingredients', ref: `${refPrefix}/${row.gtin}/kart-metni.png`, attribution: `${attribution} (kart metni görüntüsü)` },
      { slot: 'nutrition', ref: `${refPrefix}/${row.gtin}/kart-metni.png`, attribution: `${attribution} (kart metni görüntüsü)` },
    ],
    observedAt,
    extractRead: read,
    verifyRead: read,
  };
  writeFileSync(join(outDir, 'imports', `${row.gtin}.json`), JSON.stringify(importFile, null, 2) + '\n');
}

// Emin olunamayanların kart metni de çizilir (proje sahibi bakacak).
mkdirSync(uncertainDir, { recursive: true });
for (const { row } of uncertain) {
  cardJobs.push({ out: join(uncertainDir, `${row.gtin} kart-metni.png`), lines: cardLines(row) });
  const imageFile = join(packageDir, row.imagePath);
  if (existsSync(imageFile)) copyFileSync(imageFile, join(uncertainDir, `${row.gtin} on-yuz${row.imagePath.slice(row.imagePath.lastIndexOf('.'))}`));
}
renderCards(cardJobs);

const uncertainLines = [
  `# Emin olunamayanlar — market sitesi paketi (${folderName})`,
  '',
  `_Oluşturuldu: ${readAt.slice(0, 10)}. Bu ürünler depoya alınmadı. Kart metni ve ön yüz görseli yanında._`,
  '',
  '| Barkod | Ürün | Neden |',
  '|---|---|---|',
  ...uncertain.map(({ row, problems }) => `| ${row.gtin} | ${row.name} | ${problems.join('; ')} |`),
];
if (uncertain.length === 0) uncertainLines.push('| — | — | Bütün kontroller geçti; emin olunamayan ürün yok. |');
writeFileSync(join(uncertainDir, 'LISTE.md'), uncertainLines.join('\n') + '\n', 'utf8');

// ── ~%10 doğrulama havuzu ─────────────────────────────────────────────────────
const target = Math.max(3, Math.round(rows.length * 0.1));
const sample: { row: PackageRow; why: string }[] = [];
const conflictSorted = [...conflicts].sort((a, b) => b.score - a.score);
for (const item of conflictSorted.slice(0, Math.min(3, Math.ceil(target / 2)))) {
  sample.push({ row: item.row, why: `OFF ile çelişiyor (${item.text}); hangisinin doğru olduğunu ambalaj gösterir` });
}
const brands = [...new Set(toImport.map((row) => row.brand))].sort((a, b) => a.localeCompare(b, 'tr'));
for (const brand of brands) {
  if (sample.length >= target) break;
  const pick = toImport.filter((row) => row.brand === brand).sort((a, b) => a.name.localeCompare(b.name, 'tr'))[0];
  if (pick) sample.push({ row: pick, why: `yeni ürün (${brand}); depoya aday` });
}
for (const row of toImport) {
  if (sample.length >= target) break;
  if (!sample.some((item) => item.row.gtin === row.gtin)) sample.push({ row, why: `yeni ürün (${row.brand}); depoya aday` });
}
mkdirSync(sampleDir, { recursive: true });
const sampleLines = [
  `# Market sitesi paketi — doğrulama havuzu (~%10)`,
  '',
  `_Paket: ${rows.length} ürün (${folderName}). Oluşturuldu: ${readAt.slice(0, 10)}._`,
  '',
  'Bu ürünleri markette bulup fotoğraflayın. Ambalajdaki içindekiler, alerjen beyanı ve besin tablosu',
  'market sitesindeki kartla karşılaştırılacak. Tutarsa paketin geri kalanına güven artar; tutmazsa',
  'aynı kaynaktan gelen bütün kayıtlar yeniden gözden geçirilir.',
  '',
  '**Her ürün için:** barkod numarasıyla adlandırılmış bir klasör açın; içine barkodun, içindekiler +',
  'alerjen beyanının ve besin tablosunun fotoğrafını koyun (tablonun "100 g / 100 ml" yazısı görünsün).',
  '',
  '| # | Barkod | Ürün | Neden seçildi |',
  '|---|---|---|---|',
  ...sample.map((item, i) => `| ${i + 1} | ${item.row.gtin} | ${item.row.name} | ${item.why} |`),
  '',
  `## OFF ile çelişen bütün ürünler (${conflicts.length})`,
  '',
  'Bunlar OFF\'ta zaten olduğu için depoya alınmadı; uygulama OFF verisini göstermeye devam eder.',
  '',
  '| Barkod | Ürün | Fark (market kartı / OFF) |',
  '|---|---|---|',
  ...conflictSorted.map((item) => `| ${item.row.gtin} | ${item.row.name} | ${item.text} |`),
];
writeFileSync(join(sampleDir, 'NUMUNE-LISTESI.md'), sampleLines.join('\n') + '\n', 'utf8');

writeFileSync(
  join(outDir, 'ozet.json'),
  JSON.stringify(
    {
      paket: packageDir,
      olusturuldu: readAt,
      toplam: rows.length,
      depoyaAday: toImport.map((row) => row.gtin),
      eminOlunamayan: uncertain.map(({ row, problems }) => ({ gtin: row.gtin, problems })),
      offtaVar: skippedOff.map((row) => row.gtin),
      depodaVar: skippedStore.map((row) => row.gtin),
      alerjenBeyaniTaninan: recognized,
      numune: sample.map((item) => item.row.gtin),
    },
    null,
    2,
  ) + '\n',
);
console.log(`yazıldı: ${toImport.length} aday (alerjen beyanı tanınan ${recognized}) · numune ${sample.length} · imports: ${readdirSync(join(outDir, 'imports')).length}`);
console.log(`emin olunamayanlar: ${uncertainDir}`);
console.log(`numune listesi: ${join(sampleDir, 'NUMUNE-LISTESI.md')}`);
