/**
 * RafSkoru — Sinangil ürün kataloğundan etiket depo adayı hazırlama
 * apps/backend/scripts/label-pipeline/katalog-sinangil.mts
 *
 * Proje sahibi kararı (2026-12-21): üreticinin kendi yayımladığı katalogdaki
 * ürünler, bilgisi tam ise (besin tablosu + içindekiler) kaynak olarak alınır;
 * ~%10'u markette ambalajla doğrulanır (katalog-numune.mts).
 *
 * Sinangil düzeni Yörsan'dan farklıdır:
 *   - Ürün barkodu yazı değil çizgi resmidir; ürün adları süs yazı tipindedir ve
 *     metin katmanından çözülemez. Bu yüzden her ürün bloğu, sayfadaki
 *     "ÜRÜN BARKODU" yazısının konumuyla katalog-eslesme/sinangil.json
 *     dosyasındaki barkoda ve ada bağlanır (orada her barkodun nasıl okunduğu
 *     yazılıdır). Eşleme dosyasında olmayan bir blok varsa araç durur; hiçbir
 *     blok sessizce atlanmaz.
 *   - İçindekiler, alerjen beyanı ("Alerjen Bildirimi"), besin tablosu
 *     ("100 g için" — birim katalogda yazılı) ve birim ağırlık PDF metninden
 *     makineyle alınır.
 *   - Tablo başlığı "Enerji (Kcal/Kj)" der ama sayılar kJ/kcal sırasındadır;
 *     büyük sayı kJ alınır ve oran (4,184) denetlenir.
 *
 * Kullanım (apps/backend içinden):
 *   npx tsx scripts/label-pipeline/katalog-sinangil.mts --pdf=<dosya.pdf> --klasor=sinangil
 *       --hedef=<emin olunamayanlar klasörü> [--kuru]
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { checkProducts, type CatalogProduct, loadPdf, positionAt, squash, writeCatalogOutputs } from './katalog-ortak.mts';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.join('=') || 'true'] as const;
  }),
);
function need(key: string): string {
  const value = args.get(key);
  if (!value || value === 'true') {
    console.error(`DUR: --${key} gerekli.`);
    process.exit(2);
  }
  return value;
}
const pdfPath = resolve(need('pdf'));
const folderName = need('klasor');
const uncertainDir = need('hedef');
const dryRun = args.get('kuru') === 'true';
if (!/^[a-z0-9-]+$/.test(folderName)) {
  console.error('DUR: --klasor yalnız küçük harf, rakam ve tire içerebilir.');
  process.exit(2);
}

interface MappingRow {
  sayfa: number;
  etiketX: number;
  barkod: string;
  ad: string;
  miktar: string;
  okuma: string[];
  sorun?: string;
}
interface Mapping {
  katalog: string;
  urunler: MappingRow[];
  eslesmeyen: { sayfa: number; etiketX: number; ad: string; neden: string }[];
}
const mapping = JSON.parse(readFileSync(join(import.meta.dirname, 'katalog-eslesme', 'sinangil.json'), 'utf8')) as Mapping;
const BRAND = 'Sinangil';
const X_TOLERANCE = 6;

const { pages, observedAt } = loadPdf(pdfPath);
if (!observedAt) {
  console.error('DUR: PDF\'te tarih (ModDate/CreationDate) yok; gözlem zamanı uydurulmaz.');
  process.exit(1);
}

// ── Bloklar: her "İçindekiler" (ya da iki bileşenli ürün başlığı) bir ürün bloğu başlatır.
interface Block {
  page: number;
  start: number;
  end: number;
  flat: string;
  labels: { x: number; text: string }[];
}
const blocks: Block[] = [];
const allLabels: { page: number; x: number; text: string }[] = [];
pages.forEach((page, index) => {
  const pageNo = index + 1;
  const text = page.text;
  const labels = [...text.matchAll(/ÜRÜN BARKODU(-[0-9]+ ?K?G)?/g)].map((m) => ({
    offset: m.index!, x: positionAt(page, m.index!)?.x ?? -1, text: m[0],
  }));
  allLabels.push(...labels.map((l) => ({ page: pageNo, x: l.x, text: l.text })));
  const starts = [...text.matchAll(/İçindekiler|Profiterol topları|Tartolet hamurları/g)].map((m) => m.index!);
  starts.forEach((start, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : text.length;
    blocks.push({
      page: pageNo, start, end, flat: squash(text.slice(start, end)),
      labels: labels.filter((l) => l.offset > start && l.offset < end).map((l) => ({ x: l.x, text: l.text })),
    });
  });
});

const near = (a: number, b: number) => Math.abs(a - b) < X_TOLERANCE;

// Her "ÜRÜN BARKODU" yazısı eşleme dosyasında bir ürüne ya da "eşleşmeyen" listesine düşmeli.
const uncovered = allLabels.filter(
  (l) => !mapping.urunler.some((r) => r.sayfa === l.page && near(r.etiketX, l.x)) &&
    !mapping.eslesmeyen.some((e) => e.sayfa === l.page && near(e.etiketX, l.x)),
);
if (uncovered.length) {
  console.error(`DUR: eşleme dosyasında olmayan ürün barkodu yazısı var: ${uncovered.map((l) => `s.${l.page} x=${Math.round(l.x)}`).join(', ')}`);
  process.exit(1);
}

// ── Alanlar ──────────────────────────────────────────────────────────────
const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const RA = String.raw`%\s*[\d,]+`;
const TABLE_ROWS = String.raw`Enerji \(Kcal/Kj\)\s+(\d+)/(\d+)\s+${RA}\s+Yağ \(g\)\s+${NUM}\s+${RA}\s+-Doymuş Yağ \(g\)\s+${NUM}\s+${RA}\s+` +
  String.raw`Karbonhidrat \(g\)\s+${NUM}\s+${RA}\s+-Şekerler \(g\)\s+${NUM}\s+${RA}\s+Lif \(g\)\s+${NUM}\s+${RA}\s+` +
  String.raw`Protein ?\(g\)\s+${NUM}\s+${RA}\s+Tuz \(g\)\s+${NUM}\s+${RA}`;
const TABLE_COLUMNS = String.raw`Enerji \(Kcal/Kj\)\s+Yağ \(g\)\s+-Doymuş Yağ \(g\)\s+Karbonhidrat \(g\)\s+-Şekerler \(g\)\s+Lif \(g\)\s+` +
  String.raw`Protein ?\(g\)\s+Tuz \(g\)\s+(?:\*[^%]*?)?100 g için\s+(\d+)/(\d+)\s+${NUM}\s+${NUM}\s+${NUM}\s+${NUM}\s+${NUM}\s+${NUM}\s+${NUM}\s+%RA`;
const num = (text: string) => Number(text.replace(',', '.'));
const normQty = (text: string) => text.replace(/\.$/, '').replace(/(\d)\s*(KG|G)\b/gi, '$1 $2').toUpperCase().trim();

function fieldsFromBlock(block: Block, product: CatalogProduct): void {
  const { flat } = block;
  const p = product.problems;

  const ingredients = flat.match(/^İçindekiler:?\s*(.*?)\s*(?=Kül Miktarı|Protein Miktarı|Alerjen Bildirimi|Besin Öğeleri|$)/)?.[1]?.trim();
  if (ingredients) product.ingredientsText = ingredients;
  else p.push('içindekiler okunamadı');

  const allergen = flat.match(/Alerjen Bildirimi:?\s*(.*?)\s*(?=Besin Öğeleri|$)/)?.[1];
  if (allergen) {
    // Süs yazı tipinden gelen artıklar atılır: beyan son noktada biter.
    const lastDot = allergen.lastIndexOf('.');
    if (lastDot < 0) p.push('alerjen beyanı nokta ile bitmiyor; metin kesin değil');
    else {
      const sentences = allergen.slice(0, lastDot + 1).split(/(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
      const lower = (s: string) => s.toLocaleLowerCase('tr-TR');
      const isTrace = (s: string) => lower(s).includes('içerebilir');
      // Bir cümlede hem "içerir" hem "içerebilir" varsa iz/içerir ayrımı kesin değildir; "içermez" bir
      // beyan değil, üretici iddiasıdır. İkisi de tahminle bölünmez: ürün emin olunamayan olur.
      if (sentences.some((s) => isTrace(s) && /içerir/.test(lower(s)))) p.push('alerjen beyanında aynı cümlede hem "içerir" hem "içerebilir" var');
      if (sentences.some((s) => /içermez|bulunmaz/.test(lower(s)))) p.push('alerjen beyanında "içermez" ifadesi var');
      const traces = sentences.filter(isTrace);
      const declared = sentences.filter((s) => !isTrace(s));
      product.allergenStatementText = declared.length ? declared.join(' ') : null;
      product.traceStatementText = traces.length ? traces.join(' ') : null;
      if (allergen.slice(lastDot + 1).trim()) product.notes.push('Alerjen beyanının ardındaki süs yazı tipi artıkları atıldı.');
    }
  } else if (/alerjen/i.test(flat)) {
    // Satır var ama okunamadı: sessizce "belirtilmemiş" sayılmaz.
    p.push('alerjen satırı var ama beyan okunamadı');
  }

  if (/hazırlanmış/i.test(flat)) p.push('besin tablosu hazırlanmış ürün sütunları içeriyor');
  if (!/100 g için/.test(flat)) p.push('besin tablosunun birimi (100 g için) yazmıyor');
  else product.basis = '100g';

  const m = flat.match(new RegExp(TABLE_ROWS)) ?? flat.match(new RegExp(TABLE_COLUMNS));
  if (!m) p.push('besin tablosu beklenen düzende değil');
  else {
    const a = num(m[1]);
    const b = num(m[2]);
    product.energyKj = Math.max(a, b);
    product.energyKcal = Math.min(a, b);
    [product.fat, product.saturatedFat, product.carbohydrates, product.sugars, product.fiber, product.protein, product.salt] =
      [m[3], m[4], m[5], m[6], m[7], m[8], m[9]].map(num);
    product.notes.push('Tablo başlığı "Enerji (Kcal/Kj)" yazıyor ama sayılar kJ/kcal sırasında; büyük sayı kJ alındı, oran denetlendi.');
  }
  const ra = [...flat.matchAll(/%\s*(\d+)/g)].map((x) => Number(x[1]));
  if (ra.some((v) => v >= 300)) p.push('besin tablosunda olağan dışı %RA değeri var');

  // Birim ağırlık tablosu (çok boylu üründe bütün boylar aynı tabloda): beklenen miktar orada geçmeli.
  const unitAt = flat.indexOf('BİRİM AĞIRLIK');
  const unitTable = unitAt < 0 ? '' : ` ${normQty(flat.slice(unitAt).replace(/\./g, ' '))} `;
  if (!unitTable.includes(` ${normQty(product.quantityText ?? '?')} `)) {
    p.push(`birim ağırlık katalogda bulunamadı (beklenen ${product.quantityText})`);
  }
}

const products: CatalogProduct[] = [];
for (const row of mapping.urunler) {
  const block = blocks.find((b) => b.page === row.sayfa && b.labels.some((l) => near(l.x, row.etiketX)));
  if (!block) {
    console.error(`DUR: s.${row.sayfa} x=${row.etiketX} (${row.ad}) için ürün bloğu bulunamadı; eşleme dosyası yanlış olabilir.`);
    process.exit(1);
  }
  if (row.okuma.length < 2) {
    row.sorun = [row.sorun, 'barkod yalnız tek kaynaktan okundu'].filter(Boolean).join('; ');
  }
  const product: CatalogProduct = {
    page: row.sayfa,
    barcode: row.barkod,
    catalogName: `${row.ad} ${row.miktar}`,
    productName: row.ad,
    quantityText: normQty(row.miktar),
    basis: null,
    basisFromQuantity: false,
    energyKj: null, energyKcal: null, fat: null, saturatedFat: null, sugars: null, fiber: null, protein: null, salt: null,
    carbohydrates: null, ingredientsText: null, allergenStatementText: null, traceStatementText: null,
    problems: row.sorun ? [row.sorun] : [],
    notes: [`Barkod okuma: ${row.okuma.join(' + ')} (scripts/label-pipeline/katalog-eslesme/sinangil.json).`],
  };
  fieldsFromBlock(block, product);
  products.push(product);
}

checkProducts(products, { ingredientsMustEndWithPeriod: false });

const ok = products.filter((p) => p.problems.length === 0);
const uncertain = products.filter((p) => p.problems.length > 0);
console.log(`Ürün bloğu: ${blocks.length} · eşlenen ürün: ${products.length} · eşleşmeyen blok: ${mapping.eslesmeyen.length}`);
console.log(`Emin olunan: ${ok.length} · emin olunamayan: ${uncertain.length + mapping.eslesmeyen.length} · katalog tarihi: ${observedAt}`);
for (const p of ok) {
  console.log(`  ✓ ${p.barcode} s.${p.page} ${p.catalogName} | ${p.energyKj}/${p.energyKcal} y${p.fat} dy${p.saturatedFat} k${p.carbohydrates} ş${p.sugars} l${p.fiber} p${p.protein} t${p.salt} | A:${p.allergenStatementText ?? '-'} İ:${p.traceStatementText ?? '-'} | ${p.ingredientsText}`);
}
for (const p of uncertain) console.log(`  ✗ ${p.barcode} s.${p.page} ${p.catalogName} → ${p.problems.join('; ')}`);
for (const e of mapping.eslesmeyen) console.log(`  ✗ — s.${e.sayfa} ${e.ad} → ${e.neden}`);
if (dryRun) {
  console.log('(--kuru: hiçbir dosya yazılmadı)');
  process.exit(0);
}

writeCatalogOutputs({
  pdfPath, folderName, catalogTitle: mapping.katalog, brandName: BRAND, uncertainDir, observedAt, products,
  unmatched: mapping.eslesmeyen.map((e) => ({ page: e.sayfa, catalogName: e.ad, problems: [e.neden] })),
});
