/**
 * RafSkoru — Üretici kataloğu PDF'inden etiket depo adayı hazırlama
 * apps/backend/scripts/label-pipeline/katalog-pdf.mts
 *
 * Proje sahibi kararı (2026-12-21): üreticinin internette yayımladığı ürün
 * kataloğu, ciddi tutarsızlık yoksa kaynak olarak alınır; birkaç ürün sonra
 * markette ambalajla karşılaştırılır.
 *
 * Ne yapar (ağ kullanmaz, depoya YAZMAZ):
 *   1. PDF'in metin katmanını okur (yazı tiplerinin Türkçe harf tabloları
 *      çözülür). Görsel okuma (OCR / yapay zekâ) yoktur.
 *   2. Her ürün bloğundan ad, barkod, besin tablosu ve içindekiler çıkarır.
 *   3. Tutarlılık denetimleri yapar. Takılan ürün "emin olunamayan" olur ve
 *      depoya hiç girmez (proje sahibi kuralı 2026-12-20).
 *   4. Ürün bulunan sayfaların görüntüsünü Windows'un kendi PDF aracıyla
 *      (Windows.Data.Pdf) çıkarır; bunlar onay ekranındaki kanıttır.
 *   5. Kalan ürünler için label:import dosyaları yazar (photoSource
 *      'manufacturer_catalog', okuyucu 'pdf_text'). İki okuma aynı PDF
 *      metnidir; bağımsız değildir ve onay ekranı bunu açıkça söyler.
 *
 * Kullanım (apps/backend içinden):
 *   npx tsx scripts/label-pipeline/katalog-pdf.mts --pdf=<dosya.pdf> --klasor=<ad>
 *       --katalog="Yörsan ürün kataloğu 2025" --marka-oneki=YÖRSAN --marka=Yörsan
 *       --hedef=<emin olunamayanlar klasörü> [--kuru]
 *
 *   Çıktı: data/label-store/katalog/<ad>/ (kaynak.pdf, sayfa-NN.jpg,
 *   urunler.json, imports/<barkod>.json). --kuru yalnız özet yazar.
 *
 * Bu ayrıştırıcı Yörsan kataloğunun tablo düzenine göre yazıldı (ÜRÜN BARKODU →
 * Enerji → Yağ → Doymuş Yağ → Şekerler → Protein → Tuz → Karbonhidrat →
 * İçindekiler). Başka bir katalogda bu düzen yoksa ürünler eşleşmez ve araç
 * hiçbir şey yazmadan durur; düzen tahmin edilmez.
 */
import { resolve } from 'node:path';

import { checkProducts, loadPdf, positionAt, squash, type Basis, type CatalogProduct, writeCatalogOutputs } from './katalog-ortak.mts';

// ── Argümanlar ───────────────────────────────────────────────────────────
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
const catalogTitle = need('katalog');
const brandPrefix = need('marka-oneki');
const brandName = need('marka');
const uncertainDir = need('hedef');
const dryRun = args.get('kuru') === 'true';
if (!/^[a-z0-9-]+$/.test(folderName)) {
  console.error('DUR: --klasor yalnız küçük harf, rakam ve tire içerebilir.');
  process.exit(2);
}


// ── PDF metin katmanı (katalog-ortak.mts) ─────────────────────────────────
const { pages, observedAt } = loadPdf(pdfPath);
const debugPage = Number(args.get('hata-ayikla') ?? 0);
if (pages.length === 0) {
  console.error('DUR: PDF sayfaları okunamadı.');
  process.exit(1);
}

// ── Ürünlerin ayrıştırılması ─────────────────────────────────────────────
type ParsedProduct = CatalogProduct;

const NUM = String.raw`([<>]?\s*\d+(?:[.,]\d+)?)`;
const PRODUCT_RE = new RegExp(
  String.raw`ÜRÜN\s+BARKODU\s*(\d{13})\s*Enerji\s*\(kJ/kcal\)\s*(\S+)\s*Yağ\s*\(g\)\s*${NUM}\s*Doymuş\s*Yağ\s*\(g\)\s*${NUM}` +
    String.raw`\s*Şekerler\s*\(g\)\s*${NUM}\s*Protein\s*\(g\)\s*${NUM}\s*Tuz\s*\(g\)\s*${NUM}\s*Karbonhidrat\s*\(g\)\s*${NUM}`,
  'g',
);
const ANCHOR_RE = /ÜRÜN\s+BARKODU\s*\d{13}\s*Enerji/g;

function num(text: string): number | null {
  const clean = text.replace(/\s+/g, '');
  if (!/^\d+(?:[.,]\d+)?$/.test(clean)) return null;
  return Number(clean.replace(',', '.'));
}
function comparable(text: string): string {
  return squash(text).replace(/\s*([(),.:;%])\s*/g, '$1').toLocaleLowerCase('tr');
}

const products: ParsedProduct[] = [];
let anchorCount = 0;

pages.forEach((page, index) => {
  const text = page.text;
  const pageNo = index + 1;
  const anchors = [...text.matchAll(ANCHOR_RE)];
  anchorCount += anchors.length;
  if (anchors.length === 0) return;

  const starts = anchors.map((anchor) => {
    const lineStart = text.lastIndexOf('\n', anchor.index!) + 1;
    return { lineStart, anchor: anchor.index! };
  });
  const pageProducts: { product: ParsedProduct; segment: string; title: { x: number; y: number } | null }[] = [];

  starts.forEach(({ lineStart, anchor }, k) => {
    const segmentEnd = k + 1 < starts.length ? starts[k + 1].lineStart : text.length;
    const segment = text.slice(anchor, segmentEnd);
    const catalogName = squash(text.slice(lineStart, anchor));
    const problems: string[] = [];
    const notes: string[] = [];

    PRODUCT_RE.lastIndex = 0;
    const m = PRODUCT_RE.exec(segment);
    const barcode = segment.match(/\d{13}/)![0];
    let energyKj: number | null = null;
    let energyKcal: number | null = null;
    const values: (number | null)[] = [];
    if (!m || m.index !== 0) {
      problems.push('besin tablosu beklenen düzende değil');
    } else {
      const energy = m[2].match(/^(\d+(?:[.,]\d+)?)\/(\d+(?:[.,]\d+)?)$/);
      if (energy) {
        energyKj = num(energy[1]);
        energyKcal = num(energy[2]);
      } else problems.push(`enerji değeri "kJ/kcal" biçiminde değil (katalogda: "${m[2]}")`);
      for (let i = 3; i <= 8; i += 1) {
        const value = num(m[i]);
        if (value === null) problems.push(`sayı okunamadı: "${m[i].trim()}"`);
        values.push(value);
      }
    }
    const [fat, saturatedFat, sugars, protein, salt, carbohydrates] =
      values.length === 6 ? values : [null, null, null, null, null, null];

    // Ad: marka öneki ve sondaki miktar ayrılır; geri kalan katalogdaki gibi kalır.
    let productName: string | null = catalogName || null;
    let quantityText: string | null = null;
    let basis: Basis = null;
    if (!productName || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(productName)) {
      problems.push('ürün adı bulunamadı');
      productName = null;
    } else {
      const qty = productName.match(/\s(\d+(?:[.,]\d+)?)\s*(KG|G|GR|ML|LT|L)\.?$/i);
      if (qty) {
        quantityText = `${qty[1]} ${qty[2].toUpperCase().replace('GR', 'G').replace('LT', 'L')}`;
        productName = productName.slice(0, qty.index).trim();
        basis = /^(ML|L|LT)$/i.test(qty[2]) ? '100ml' : '100g';
      } else {
        notes.push('Ürün adında miktar yok; besin tablosunun birimi (100 g / 100 ml) belirlenemedi.');
      }
      if (productName.toLocaleUpperCase('tr').startsWith(`${brandPrefix} `)) {
        productName = productName.slice(brandPrefix.length).trim();
      } else {
        notes.push(`Ad "${brandPrefix}" ile başlamıyor; marka katalog sahibinin markası olarak yazıldı.`);
      }
    }

    const product: ParsedProduct = {
      page: pageNo, barcode, catalogName, productName, quantityText, basis, basisFromQuantity: basis !== null,
      energyKj, energyKcal, fat, saturatedFat, sugars, fiber: null, protein, salt, carbohydrates,
      ingredientsText: null, allergenStatementText: null, traceStatementText: null, problems, notes,
    };
    pageProducts.push({ product, segment, title: positionAt(page, lineStart) });
  });

  // İçindekiler kutuları metin katmanında her zaman kendi ürününün ardından
  // gelmez. Kutu, sayfada HEMEN ÜSTÜNDEKİ ürün başlığına atanır (katalogda
  // her ürün başlık → tablo → içindekiler kutusu sırasıyla alt alta durur).
  // Ek kurallar (hiçbiri sağlanmazsa ürün emin olunamayan olur; başka ürünün
  // içindekileri asla atanmaz):
  //   - her ürüne tek bir metin düşmeli (aynı metnin tekrarı olabilir)
  //   - her kutu bir ürüne düşmeli
  //   - metin sırasıyla yapılan eşleme bir kutu gösteriyorsa aynı metin olmalı
  const blocks = [...text.matchAll(/İçindekiler:\s*([\s\S]*?)(?=İçindekiler:|\n|$)/g)]
    .map((b) => ({ text: squash(b[1]), pos: positionAt(page, b.index!) }))
    .filter((b) => b.text);
  const assigned = pageProducts.map(() => [] as string[]);
  let orphanBlocks = 0;
  for (const block of blocks) {
    let best = -1;
    pageProducts.forEach(({ title }, k) => {
      if (!title || !block.pos || title.y <= block.pos.y) return;
      if (best < 0 || title.y < pageProducts[best].title!.y) best = k;
    });
    if (best < 0) orphanBlocks += 1;
    else assigned[best].push(block.text);
  }
  const blocksInSegment = (segment: string) =>
    [...segment.matchAll(/İçindekiler:\s*([\s\S]*?)(?=İçindekiler:|\n|$)/g)].map((b) => squash(b[1])).filter(Boolean);

  pageProducts.forEach(({ product, segment }, k) => {
    const own = new Set(assigned[k].map(comparable));
    if (orphanBlocks > 0) {
      product.problems.push('sayfada hiçbir ürüne eşlenemeyen içindekiler kutusu var');
    } else if (own.size === 0) {
      product.problems.push('içindekiler kutusu bu ürüne eşlenemedi');
    } else if (own.size > 1) {
      product.problems.push('bu ürüne birbirinden farklı içindekiler kutuları düştü');
    } else {
      const byOrder = new Set(blocksInSegment(segment).map(comparable));
      if (byOrder.size === 1 && !own.has([...byOrder][0])) {
        product.problems.push('konum ve metin sırası farklı içindekiler kutusu gösteriyor');
      } else {
        product.ingredientsText = assigned[k][0];
      }
    }
  });

  if (pageNo === debugPage) {
    for (const { product, title } of pageProducts) console.log('URUN', product.barcode, product.catalogName, title);
    for (const b of text.matchAll(/İçindekiler:/g)) console.log('KUTU', positionAt(page, b.index!), text.slice(b.index! + 12, b.index! + 80).replace(/\s+/g, ' '));
  }
  products.push(...pageProducts.map(({ product }) => product));
});

if (products.length === 0) {
  console.error('DUR: PDF metninde beklenen ürün düzeni bulunamadı; hiçbir şey yazılmadı.');
  process.exit(1);
}

// ── Tutarlılık denetimleri (katalog-ortak.mts) ───────────────────────────
checkProducts(products, { ingredientsMustEndWithPeriod: true });

const ok = products.filter((product) => product.problems.length === 0);
const uncertain = products.filter((product) => product.problems.length > 0);

console.log(`Sayfa: ${pages.length} · ürün bloğu: ${anchorCount} · ayrıştırılan: ${products.length}`);
console.log(`Emin olunan: ${ok.length} · emin olunamayan: ${uncertain.length} · katalog tarihi: ${observedAt ?? 'YOK'}`);
for (const product of uncertain) {
  console.log(`  ${product.barcode}  s.${product.page}  ${product.catalogName}  →  ${product.problems.join('; ')}`);
}
if (!observedAt) {
  console.error('DUR: PDF\'te tarih (ModDate/CreationDate) yok; gözlem zamanı uydurulmaz.');
  process.exit(1);
}
if (anchorCount !== products.length) {
  console.error('DUR: bazı ürün blokları ayrıştırılamadı; hiçbir şey yazılmadı.');
  process.exit(1);
}
if (dryRun) {
  console.log('(--kuru: hiçbir dosya yazılmadı)');
  process.exit(0);
}

writeCatalogOutputs({
  pdfPath, folderName, catalogTitle, brandName, uncertainDir, observedAt, products,
});
