/**
 * RafSkoru — Üretici kataloğu için market numune listesi (ayrı modül)
 * apps/backend/scripts/label-pipeline/katalog-numune.mts
 *
 * Proje sahibi kararı (2026-12-21): katalogdan alınan ürünler gönüllüden yeniden
 * istenmez. Bunun yerine her markanın emin olunan ürünlerinin ~%10'u kadar numune
 * seçilir; proje sahibi bunların ambalajını marketten fotoğraflar. Numune sonucu
 * (birim, içindekiler, değerler aynı mı) aynı katalogdaki diğer ürünlere uygulanır.
 *
 * Seçim kuralı (tahmin yok, her çalıştırmada aynı sonuç):
 *   - yalnız emin olunan ürünler (katalog-pdf.mts urunler.json, problems boş)
 *   - markette bulunabilir boylar öncelikli (≤ 1 kg / 1 L); yetmezse diğerleri
 *   - aynı tarifin farklı boyları (aynı içindekiler + besin değerleri) tek sayılır
 *   - kalan tarifler katalog sırasına göre eşit aralıkla seçilir (her reyondan)
 *   - hem sıvı (100 ml) hem katı (100 g) üründen en az biri bulunur
 *
 * Kullanım (apps/backend içinden):
 *   npx tsx scripts/label-pipeline/katalog-numune.mts --klasor=<ad> --hedef=<klasör> [--oran=10]
 *
 * Çıktı: data/label-store/katalog/<ad>/numune.json ve <hedef>/NUMUNE-LISTESI.md.
 * Depoya ve ağa dokunmaz.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.join('=') || 'true'] as const;
  }),
);
const folderName = args.get('klasor');
const targetDir = args.get('hedef');
const ratio = Number(args.get('oran') ?? 10);
if (!folderName || !/^[a-z0-9-]+$/.test(folderName) || !targetDir || !(ratio > 0 && ratio <= 100)) {
  console.error('Kullanım: katalog-numune.mts --klasor=<ad> --hedef=<klasör> [--oran=10]');
  process.exit(2);
}

const catalogDir = join(resolve(import.meta.dirname, '../..'), 'data', 'label-store', 'katalog', folderName);
const listPath = join(catalogDir, 'urunler.json');
if (!existsSync(listPath)) {
  console.error(`DUR: ${listPath} yok; önce katalog-pdf.mts çalıştırılmalı.`);
  process.exit(1);
}

interface Product {
  page: number;
  barcode: string;
  catalogName: string;
  productName: string | null;
  quantityText: string | null;
  basis: '100g' | '100ml' | null;
  /** Yok ise (eski urunler.json, Yörsan) birim ürün miktarından alınmış sayılır. */
  basisFromQuantity?: boolean;
  energyKcal: number | null;
  fat: number | null;
  saturatedFat: number | null;
  sugars: number | null;
  protein: number | null;
  salt: number | null;
  carbohydrates: number | null;
  ingredientsText: string | null;
  problems: string[];
}
const data = JSON.parse(readFileSync(listPath, 'utf8')) as { katalog: string; urunler: Product[] };

function brandOf(product: Product): string {
  const importPath = join(catalogDir, 'imports', `${product.barcode}.json`);
  try {
    return JSON.parse(readFileSync(importPath, 'utf8')).extractRead.fields.brand ?? 'Marka yok';
  } catch {
    return 'Marka yok';
  }
}
function grams(product: Product): number | null {
  const m = product.quantityText?.match(/^(\d+(?:[.,]\d+)?) (KG|G|L|ML)$/);
  if (!m) return null;
  const amount = Number(m[1].replace(',', '.'));
  return m[2] === 'KG' || m[2] === 'L' ? amount * 1000 : amount;
}
function recipeKey(product: Product): string {
  return JSON.stringify([
    product.basis, product.energyKcal, product.fat, product.saturatedFat, product.carbohydrates,
    product.sugars, product.protein, product.salt, (product.ingredientsText ?? '').toLocaleLowerCase('tr').replace(/\s+/g, ''),
  ]);
}
/** Tarifin markette en kolay bulunacak boyu: ≤ 1 kg/L olanların en büyüğü, yoksa en küçüğü. */
function representative(group: Product[]): Product {
  const retail = group.filter((p) => (grams(p) ?? Infinity) <= 1000).sort((a, b) => (grams(b) ?? 0) - (grams(a) ?? 0));
  if (retail.length) return retail[0];
  return [...group].sort((a, b) => (grams(a) ?? Infinity) - (grams(b) ?? Infinity))[0];
}
function evenlySpaced<T>(items: T[], count: number): T[] {
  if (count >= items.length) return [...items];
  return Array.from({ length: count }, (_, i) => items[Math.floor(((i + 0.5) * items.length) / count)]);
}

const accepted = data.urunler.filter((p) => p.problems.length === 0);
const byBrand = new Map<string, Product[]>();
for (const product of accepted) byBrand.set(brandOf(product), [...(byBrand.get(brandOf(product)) ?? []), product]);

const samples: { brand: string; product: Product; reason: string }[] = [];
for (const [brand, products] of byBrand) {
  const count = Math.max(1, Math.ceil((products.length * ratio) / 100));
  const recipes = new Map<string, Product[]>();
  for (const product of [...products].sort((a, b) => a.page - b.page)) {
    recipes.set(recipeKey(product), [...(recipes.get(recipeKey(product)) ?? []), product]);
  }
  const reps = [...recipes.values()].map(representative);
  const findable = reps.filter((p) => (grams(p) ?? Infinity) <= 1000);
  const pool = findable.length >= count ? findable : reps;
  let picked = evenlySpaced(pool, count);
  for (const basis of ['100ml', '100g'] as const) {
    if (!picked.some((p) => p.basis === basis)) {
      const extra = pool.find((p) => p.basis === basis && !picked.includes(p));
      if (extra) picked = [...picked.slice(0, -1), extra];
    }
  }
  picked.sort((a, b) => a.page - b.page);
  for (const product of picked) {
    const same = recipes.get(recipeKey(product))!.length;
    const reason = same > 1 ? `aynı tarif ${same} boyda; sonuç hepsine uygulanır` : 'tek boy';
    samples.push({ brand, product, reason });
  }
  console.log(`${brand}: ${products.length} ürün, ${recipes.size} farklı tarif → ${picked.length} numune`);
}

writeFileSync(
  join(catalogDir, 'numune.json'),
  JSON.stringify(
    { katalog: data.katalog, oran: ratio, olusturuldu: new Date().toISOString(), numuneler: samples.map((s) => ({ marka: s.brand, barkod: s.product.barcode, sayfa: s.product.page, ad: s.product.catalogName })) },
    null,
    2,
  ) + '\n',
);

mkdirSync(targetDir, { recursive: true });
const unitText = (basis: Product['basis']) => (basis === '100ml' ? '100 ml' : basis === '100g' ? '100 g' : 'belirlenemedi');
const liquids = samples.filter((s) => s.product.basis === '100ml').length;
const solids = samples.filter((s) => s.product.basis === '100g').length;
const derivedBasis = samples.some((s) => s.product.basisFromQuantity !== false);
const lines = [
  `# Market numune listesi — ${data.katalog}`,
  '',
  `_Hazırlandı: ${new Date().toISOString().slice(0, 10)}. Emin olunan ${accepted.length} ürünün yaklaşık %${ratio}'u._`,
  '',
  'Katalog bilgisi sisteme alındı; bu ürünler gönüllüden yeniden istenmez. Yalnız aşağıdaki numunelerin',
  'ambalajı marketten fotoğraflanır. Sonuç aynı katalogdaki diğer ürünlere uygulanır.',
  '',
  'Her ürün için bu klasörde **barkod numarasıyla adlandırılmış ayrı bir klasör** açın ve içine şunları koyun:',
  '1. barkod, 2. içindekiler listesi, 3. besin değerleri tablosu ("100 g" / "100 ml" yazısı görünsün).',
  '',
  '## Birim kontrolü',
  ...(derivedBasis
    ? [
        'Katalogdaki besin tablolarında birim yazmıyor; birim ürün miktarından alındı (litre/ml → 100 ml,',
        'gram/kg → 100 g). Her numunede ambalajdaki tablonun birimi aşağıdaki "Beklenen birim" sütunuyla aynı',
        `olmalı. Listede ${liquids} sıvı (100 ml) ve ${solids} katı (100 g) ürün var.`,
      ]
    : [
        'Bu katalogda besin tablosunun birimi yazılı ("100 g için"). Yine de ambalajdaki tablonun birimi',
        '"Beklenen birim" sütunuyla aynı olmalı.',
      ]),
  '',
  '| # | Barkod | Ürün (katalogdaki ad) | Katalog sayfası | Beklenen birim | Not |',
  '|---|---|---|---|---|---|',
  ...samples.map(
    (s, i) => `| ${i + 1} | ${s.product.barcode} | ${s.product.catalogName} | ${s.product.page} | ${unitText(s.product.basis)} | ${s.reason} |`,
  ),
  '',
  'Bulamadığınız ürün olursa aynı reyondan (aynı katalog sayfasından) başka bir boyu da olur.',
  '',
  '## Fotoğraflar gelince',
  '- Ambalajdaki içindekiler ve besin değerleri katalogla karşılaştırılır.',
  '- Hepsi aynıysa katalog olduğu gibi kalır.',
  '- Birim farklıysa (ör. "porsiyon başına" ya da sıvıda "100 g") düzeltme o birimdeki bütün katalog ürünlerine uygulanır.',
  '- Bir ürün farklıysa (katalog eski olabilir) o ürün ve aynı tarifli boyları ambalaja göre güncellenir.',
];
writeFileSync(join(targetDir, 'NUMUNE-LISTESI.md'), lines.join('\n') + '\n');
console.log(`Yazıldı: ${join(targetDir, 'NUMUNE-LISTESI.md')}`);
