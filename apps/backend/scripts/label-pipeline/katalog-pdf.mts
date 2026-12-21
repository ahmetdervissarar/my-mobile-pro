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
 * Bu ayrıştırıcı kataloğun tablo düzenine göre yazıldı (ÜRÜN BARKODU →
 * Enerji → Yağ → Doymuş Yağ → Şekerler → Protein → Tuz → Karbonhidrat →
 * İçindekiler). Başka bir katalogda bu düzen yoksa ürünler eşleşmez ve araç
 * hiçbir şey yazmadan durur; düzen tahmin edilmez.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { inflateSync, constants as zlibConstants } from 'node:zlib';

import { isValidGtin } from '../../src/tools/offTurkey/normalize.js';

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

const backendDir = resolve(import.meta.dirname, '../..');
const outDir = join(backendDir, 'data', 'label-store', 'katalog', folderName);
const refPrefix = `label-store/katalog/${folderName}`;

// ── PDF metin katmanı ────────────────────────────────────────────────────
const raw = readFileSync(pdfPath);
const pdf = raw.toString('latin1');

const objects = new Map<number, string>();
for (const match of pdf.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g)) objects.set(Number(match[1]), match[2]);

function streamOf(body: string): string {
  const start = body.indexOf('stream');
  const end = body.lastIndexOf('endstream');
  if (start < 0 || end < 0) return '';
  let from = start + 6;
  if (body[from] === '\r') from += 1;
  if (body[from] === '\n') from += 1;
  try {
    return inflateSync(Buffer.from(body.slice(from, end), 'latin1'), { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString('latin1');
  } catch {
    return '';
  }
}

const GLYPHS: Record<string, string> = {
  Idotaccent: 'İ', idotaccent: 'i', dotlessi: 'ı', gbreve: 'ğ', Gbreve: 'Ğ', scedilla: 'ş', Scedilla: 'Ş',
  'fi.locl': 'fi', 'fl.locl': 'fl', fi: 'fi', fl: 'fl',
};
const cp1252 = new TextDecoder('windows-1252');

function fontMap(ref: number): string[] {
  const body = objects.get(ref) ?? '';
  const map = Array.from({ length: 256 }, (_, code) => cp1252.decode(Uint8Array.of(code)));
  const encRef = body.match(/\/Encoding\s+(\d+) 0 R/);
  const enc = encRef ? (objects.get(Number(encRef[1])) ?? '') : body;
  const diff = enc.match(/\/Differences\s*\[([\s\S]*?)\]/);
  if (diff) {
    let code: number | null = null;
    for (const token of diff[1].match(/\d+|\/[^\s/[\]]+/g) ?? []) {
      if (token.startsWith('/')) {
        if (code !== null) {
          const glyph = GLYPHS[token.slice(1)];
          if (glyph) map[code] = glyph;
          code += 1;
        }
      } else code = Number(token);
    }
  }
  return map;
}

function unescapePdf(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '\\') {
      out.push(ch.charCodeAt(0) & 255);
      continue;
    }
    const next = text[i + 1];
    const octal = text.slice(i + 1).match(/^[0-7]{1,3}/);
    if (octal) {
      out.push(parseInt(octal[0], 8) & 255);
      i += octal[0].length;
      continue;
    }
    const simple: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    out.push(simple[next] ?? next.charCodeAt(0) & 255);
    i += 1;
  }
  return out;
}

interface PageText {
  text: string;
  /** Her yazı parçasının metindeki başlangıcı ve sayfadaki konumu (PDF birimi; y yukarı doğru artar). */
  marks: { offset: number; x: number; y: number }[];
}
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function pageText(body: string): PageText {
  const resRef = body.match(/\/Resources\s+(\d+) 0 R/);
  const res = resRef ? (objects.get(Number(resRef[1])) ?? '') : body;
  let fontDict = res.match(/\/Font\s*<<([\s\S]*?)>>/)?.[1];
  if (!fontDict) {
    const fontRef = res.match(/\/Font\s+(\d+) 0 R/);
    fontDict = fontRef ? (objects.get(Number(fontRef[1])) ?? '').match(/<<([\s\S]*?)>>/)?.[1] : undefined;
  }
  const fonts = new Map<string, string[]>();
  for (const [, name, ref] of (fontDict ?? '').matchAll(/\/(\S+?)\s+(\d+) 0 R/g)) fonts.set(name, fontMap(Number(ref)));

  let content = '';
  for (const [, refs] of body.matchAll(/\/Contents\s*\[?\s*((?:\d+ 0 R\s*)+)/g)) {
    for (const [, ref] of refs.matchAll(/(\d+) 0 R/g)) content += streamOf(objects.get(Number(ref)) ?? '') + '\n';
  }

  const identity = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code));
  let font: string[] | null = null;
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;
  let leading = 0;
  let text = '';
  const marks: PageText['marks'] = [];
  let operands: string[] = [];
  let array: string[] | null = null;

  const decodeString = (token: string): string => {
    const bytes = token.startsWith('(') ? unescapePdf(token.slice(1, -1)) : [...Buffer.from(token.slice(1, -1).replace(/\s+/g, ''), 'hex')];
    return bytes.map((b) => (font ?? identity)[b]).join('');
  };
  const show = (pieces: string[]) => {
    const device = multiply(tm, ctm);
    marks.push({ offset: text.length, x: device[4], y: device[5] });
    for (const piece of pieces) {
      if (piece.startsWith('(') || piece.startsWith('<')) text += decodeString(piece);
      else if (Number(piece) < -200) text += ' ';
    }
  };
  const moveLine = (tx: number, ty: number) => {
    tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
    text += ' ';
  };

  const tokenRe = /\((?:\\.|[^\\)])*\)|<<|>>|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s\/\[\]()<>{}]+|[+-]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*][A-Za-z0-9*'"]*/g;
  for (const [token] of content.matchAll(tokenRe)) {
    if (token === '[') { array = []; continue; }
    if (token === ']') { operands.push(JSON.stringify(array)); array = null; continue; }
    if (array) { array.push(token); continue; }
    if (/^[A-Za-z'"*]/.test(token) && !/^(true|false|null)$/.test(token)) {
      const n = operands.map(Number);
      switch (token) {
        case 'q': stack.push(ctm); break;
        case 'Q': ctm = stack.pop() ?? IDENTITY; break;
        case 'cm': if (n.length >= 6) ctm = multiply(n.slice(-6) as Matrix, ctm); break;
        case 'BT': tm = tlm = IDENTITY; break;
        case 'ET': text += '\n'; break;
        case 'Tf': font = fonts.get((operands[operands.length - 2] ?? '').slice(1)) ?? null; break;
        case 'TL': leading = n[n.length - 1] ?? 0; break;
        case 'Td': moveLine(n[n.length - 2], n[n.length - 1]); break;
        case 'TD': leading = -n[n.length - 1]; moveLine(n[n.length - 2], n[n.length - 1]); break;
        case 'Tm': tlm = tm = n.slice(-6) as Matrix; text += ' '; break;
        case 'T*': moveLine(0, -leading); break;
        case 'Tj': show([operands[operands.length - 1] ?? '']); break;
        case "'": moveLine(0, -leading); show([operands[operands.length - 1] ?? '']); break;
        case '"': moveLine(0, -leading); show([operands[operands.length - 1] ?? '']); break;
        case 'TJ': show(JSON.parse(operands[operands.length - 1] ?? '[]') as string[]); break;
        default: break;
      }
      operands = [];
    } else {
      operands.push(token);
    }
  }
  return { text, marks };
}

function positionAt(page: PageText, offset: number): { x: number; y: number } | null {
  // Baştaki boşluklar (satır/konum değişimi) atlanır: konum ilk görünen harfin konumudur.
  while (offset < page.text.length && /\s/.test(page.text[offset])) offset += 1;
  let found: { x: number; y: number } | null = null;
  for (const mark of page.marks) {
    if (mark.offset > offset) break;
    found = mark;
  }
  return found;
}

// Sayfa sırası: /Pages ağacındaki /Kids sırası.
function orderedPages(): string[] {
  const catalogObj = [...objects.values()].find((body) => /\/Type\s*\/Catalog/.test(body));
  const rootRef = catalogObj?.match(/\/Pages\s+(\d+) 0 R/);
  const result: string[] = [];
  const walk = (ref: number) => {
    const body = objects.get(ref) ?? '';
    if (/\/Type\s*\/Pages/.test(body)) {
      const kids = body.match(/\/Kids\s*\[([^\]]*)\]/)?.[1] ?? '';
      for (const [, kid] of kids.matchAll(/(\d+) 0 R/g)) walk(Number(kid));
    } else if (/\/Type\s*\/Page\b/.test(body)) result.push(body);
  };
  if (rootRef) walk(Number(rootRef[1]));
  return result;
}

const pages = orderedPages().map(pageText);
const debugPage = Number(args.get('hata-ayikla') ?? 0);
if (pages.length === 0) {
  console.error('DUR: PDF sayfaları okunamadı.');
  process.exit(1);
}

function pdfDate(): string | null {
  const m = pdf.match(/\/ModDate\s*\(D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/) ??
    pdf.match(/\/CreationDate\s*\(D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))).toISOString();
}

// ── Ürünlerin ayrıştırılması ─────────────────────────────────────────────
type Basis = '100g' | '100ml' | null;
interface ParsedProduct {
  page: number;
  barcode: string;
  catalogName: string;
  productName: string | null;
  quantityText: string | null;
  basis: Basis;
  energyKj: number | null;
  energyKcal: number | null;
  fat: number | null;
  saturatedFat: number | null;
  sugars: number | null;
  protein: number | null;
  salt: number | null;
  carbohydrates: number | null;
  ingredientsText: string | null;
  problems: string[];
  notes: string[];
}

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
function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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
      page: pageNo, barcode, catalogName, productName, quantityText, basis,
      energyKj, energyKcal, fat, saturatedFat, sugars, protein, salt, carbohydrates,
      ingredientsText: null, problems, notes,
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

// ── Tutarlılık denetimleri ───────────────────────────────────────────────
const byBarcode = new Map<string, ParsedProduct[]>();
for (const product of products) byBarcode.set(product.barcode, [...(byBarcode.get(product.barcode) ?? []), product]);

for (const product of products) {
  const p = product.problems;
  if (!isValidGtin(product.barcode)) p.push('barkod numarası geçersiz (kontrol hanesi tutmuyor)');
  if ((byBarcode.get(product.barcode)?.length ?? 0) > 1) p.push('aynı barkod katalogda birden çok üründe geçiyor');

  const { energyKj: kj, energyKcal: kcal, fat, saturatedFat, sugars, protein, salt, carbohydrates } = product;
  if (kj !== null && kcal !== null && Math.abs(kj / 4.184 - kcal) > Math.max(2, kcal * 0.03)) {
    p.push(`enerji kJ ile kcal tutmuyor (${kj} kJ / ${kcal} kcal)`);
  }
  if (fat !== null && saturatedFat !== null && saturatedFat > fat) p.push('doymuş yağ toplam yağdan büyük');
  if (sugars !== null && carbohydrates !== null && sugars > carbohydrates) p.push('şeker karbonhidrattan büyük');
  if (salt !== null && salt > 10) p.push(`tuz değeri olağan dışı (${salt} g)`);
  if (fat !== null && protein !== null && carbohydrates !== null && fat + protein + carbohydrates > 100) {
    p.push('yağ + protein + karbonhidrat 100 g\'ı aşıyor');
  }
  if (kcal !== null && fat !== null && protein !== null && carbohydrates !== null) {
    const calc = 9 * fat + 4 * protein + 4 * carbohydrates;
    if (Math.abs(calc - kcal) > Math.max(15, kcal * 0.2)) {
      p.push(`enerji besin değerleriyle tutmuyor (tabloda ${kcal} kcal, hesap ~${Math.round(calc)} kcal)`);
    }
  }
  const qty = product.quantityText?.match(/^(\d+(?:[.,]\d+)?) (KG|G|L|ML)$/);
  if (qty) {
    const amount = Number(qty[1].replace(',', '.'));
    const grams = qty[2] === 'KG' || qty[2] === 'L' ? amount * 1000 : amount;
    if (grams > 50000) p.push(`miktar olağan dışı (${product.quantityText}); katalogda yazım hatası olabilir`);
  }
  if (product.ingredientsText && !/[.)]$/.test(product.ingredientsText)) {
    p.push('içindekiler metni nokta ile bitmiyor; eksik veya fazla metin olabilir');
  }
}

const ok = products.filter((product) => product.problems.length === 0);
const uncertain = products.filter((product) => product.problems.length > 0);
const productPages = [...new Set(products.map((product) => product.page))].sort((a, b) => a - b);
const observedAt = pdfDate();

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

// ── Çıktılar ─────────────────────────────────────────────────────────────
mkdirSync(join(outDir, 'imports'), { recursive: true });
copyFileSync(pdfPath, join(outDir, 'kaynak.pdf'));

// Sayfa görüntüleri (Windows.Data.Pdf). Yollar ortam değişkeniyle geçer.
const renderScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' } | Select-Object -First 1
$asTaskAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result }
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:RS_PDF)) ([Windows.Storage.StorageFile])
$doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
foreach ($n in ($env:RS_PAGES -split ',')) {
  $page = $doc.GetPage([int]$n - 1)
  $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $opts.DestinationWidth = 1400
  $opts.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]::JpegEncoderId
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $t = $asTaskAction.Invoke($null, @($page.RenderToStreamAsync($stream, $opts))); $t.Wait()
  $net = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream.GetInputStreamAt(0))
  $out = [System.IO.File]::Create((Join-Path $env:RS_OUT ('sayfa-{0:D2}.jpg' -f [int]$n)))
  $net.CopyTo($out); $out.Close(); $stream.Dispose(); $page.Dispose()
}
'TAMAM'
`;
const encoded = Buffer.from(renderScript, 'utf16le').toString('base64');
const rendered = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
  env: { ...process.env, RS_PDF: join(outDir, 'kaynak.pdf'), RS_OUT: outDir, RS_PAGES: productPages.join(',') },
  encoding: 'utf8',
});
const pageFile = (page: number) => `sayfa-${String(page).padStart(2, '0')}.jpg`;
const missing = productPages.filter((page) => !existsSync(join(outDir, pageFile(page))));
if (!rendered.includes('TAMAM') || missing.length > 0) {
  console.error(`DUR: sayfa görüntüleri çıkarılamadı (eksik: ${missing.join(', ')}).`);
  process.exit(1);
}

const readAt = new Date().toISOString();
const commonNote =
  `Kaynak: ${catalogTitle} (${basename(pdfPath)}), sayfa {SAYFA}. Değerler PDF'in metin katmanından makineyle ` +
  'ayrıştırıldı; iki okuma aynı metindir, bağımsız değildir. Katalogda alerjen ve "içerebilir" ifadesi yoktur.';

for (const product of ok) {
  const notes = [commonNote.replace('{SAYFA}', String(product.page)), ...product.notes];
  if (product.basis) {
    notes.push(
      `Katalog tablosunda birim yazmıyor; birim ürün miktarından alındı (${product.quantityText} → ${product.basis === '100ml' ? '100 ml' : '100 g'}).`,
    );
  }
  const read = {
    reader: 'pdf_text',
    model: null,
    readAt,
    fields: {
      productName: product.productName,
      brand: brandName,
      quantityText: product.quantityText,
      ingredientsText: product.ingredientsText,
      ingredientsLang: 'tr',
      allergenStatementText: null,
      traceStatementText: null,
      nutritionPer100: {
        basis: product.basis,
        energyKcal: product.energyKcal,
        fat: product.fat,
        saturatedFat: product.saturatedFat,
        carbohydrates: product.carbohydrates,
        sugars: product.sugars,
        fiber: null,
        protein: product.protein,
        salt: product.salt,
      },
    },
    unreadableFields: [],
    notes: notes.join(' '),
  };
  const ref = `${refPrefix}/${pageFile(product.page)}`;
  const attribution = `${catalogTitle}, s. ${product.page}`;
  const importFile = {
    barcode: product.barcode,
    photoSource: 'manufacturer_catalog',
    photos: (['front', 'ingredients', 'nutrition'] as const).map((slot) => ({ slot, ref, attribution })),
    observedAt,
    extractRead: read,
    verifyRead: read,
  };
  writeFileSync(join(outDir, 'imports', `${product.barcode}.json`), JSON.stringify(importFile, null, 2) + '\n');
}

writeFileSync(
  join(outDir, 'urunler.json'),
  JSON.stringify({ katalog: catalogTitle, kaynakDosya: basename(pdfPath), observedAt, olusturuldu: readAt, urunler: products }, null, 2) + '\n',
);

// Emin olunamayanlar: proje sahibinin bakacağı ayrı klasör (depoya girmez).
mkdirSync(uncertainDir, { recursive: true });
const listLines = [
  `# Emin olunamayanlar — ${catalogTitle}`,
  '',
  `_Oluşturuldu: ${readAt.slice(0, 10)}. Bu ürünler depoya alınmadı. Sayfa görüntüsü yanında._`,
  '',
  '| Barkod | Ürün (katalogdaki ad) | Sayfa | Neden |',
  '|---|---|---|---|',
];
for (const product of uncertain) {
  listLines.push(`| ${product.barcode} | ${product.catalogName} | ${product.page} | ${product.problems.join('; ')} |`);
  copyFileSync(join(outDir, pageFile(product.page)), join(uncertainDir, `${product.barcode} ${pageFile(product.page)}`));
}
writeFileSync(join(uncertainDir, 'LISTE.md'), listLines.join('\n') + '\n');

console.log(`Yazıldı: ${outDir} (${ok.length} içe aktarma dosyası, ${productPages.length} sayfa görüntüsü)`);
console.log(`Emin olunamayanlar: ${uncertainDir}`);
