/**
 * RafSkoru — Üretici kataloğu araçlarının ortak parçaları
 * apps/backend/scripts/label-pipeline/katalog-ortak.mts
 *
 * Her katalog kendi sayfa düzenine göre ayrı bir ayrıştırıcıyla okunur
 * (katalog-pdf.mts: Yörsan düzeni, katalog-sinangil.mts: Sinangil düzeni).
 * Bu dosya düzenden bağımsız kısımları taşır:
 *   - PDF'in metin katmanı (yazı tiplerinin Türkçe harf tabloları, her yazı
 *     parçasının sayfadaki konumu). Görsel okuma (OCR / yapay zekâ) yoktur.
 *   - Tutarlılık denetimleri (takılan ürün "emin olunamayan" olur, depoya
 *     girmez — proje sahibi kuralı 2026-12-20).
 *   - Sayfa görüntüleri (Windows.Data.Pdf), label:import dosyaları,
 *     urunler.json ve emin olunamayanlar klasörü.
 * Ağ kullanmaz, depoya yazmaz.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { inflateSync, constants as zlibConstants } from 'node:zlib';

import { isValidGtin } from '../../src/tools/offTurkey/normalize.js';

// ── PDF metin katmanı ────────────────────────────────────────────────────
export interface PageText {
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

const GLYPHS: Record<string, string> = {
  Idotaccent: 'İ', idotaccent: 'i', dotlessi: 'ı', gbreve: 'ğ', Gbreve: 'Ğ', scedilla: 'ş', Scedilla: 'Ş',
  'fi.locl': 'fi', 'fl.locl': 'fl', fi: 'fi', fl: 'fl',
  // Bitişik harfler (ligatür): tanınmazsa harfler sessizce kaybolur ("teff" → "te").
  f_f: 'ff', ff: 'ff', f_i: 'fi', f_l: 'fl', f_f_i: 'ffi', f_f_l: 'ffl', ffi: 'ffi', ffl: 'ffl',
  ccedilla: 'ç', Ccedilla: 'Ç', odieresis: 'ö', Odieresis: 'Ö', udieresis: 'ü', Udieresis: 'Ü',
};
const cp1252 = new TextDecoder('windows-1252');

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

export interface LoadedPdf {
  pages: PageText[];
  /** PDF'in kendi tarihi (ModDate, yoksa CreationDate); yoksa null — uydurulmaz. */
  observedAt: string | null;
}

export function loadPdf(pdfPath: string): LoadedPdf {
  const pdf = readFileSync(pdfPath).toString('latin1');
  const objects = new Map<number, string>();
  for (const match of pdf.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g)) objects.set(Number(match[1]), match[2]);

  const streamOf = (body: string): string => {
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
  };

  const fontMap = (ref: number): string[] => {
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
  };

  const pageText = (body: string): PageText => {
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
  };

  // Sayfa sırası: /Pages ağacındaki /Kids sırası.
  const catalogObj = [...objects.values()].find((body) => /\/Type\s*\/Catalog/.test(body));
  const rootRef = catalogObj?.match(/\/Pages\s+(\d+) 0 R/);
  const bodies: string[] = [];
  const walk = (ref: number) => {
    const body = objects.get(ref) ?? '';
    if (/\/Type\s*\/Pages/.test(body)) {
      const kids = body.match(/\/Kids\s*\[([^\]]*)\]/)?.[1] ?? '';
      for (const [, kid] of kids.matchAll(/(\d+) 0 R/g)) walk(Number(kid));
    } else if (/\/Type\s*\/Page\b/.test(body)) bodies.push(body);
  };
  if (rootRef) walk(Number(rootRef[1]));

  const m = pdf.match(/\/ModDate\s*\(D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/) ??
    pdf.match(/\/CreationDate\s*\(D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/);
  const observedAt = m
    ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))).toISOString()
    : null;

  return { pages: bodies.map(pageText), observedAt };
}

export function positionAt(page: PageText, offset: number): { x: number; y: number } | null {
  // Baştaki boşluklar (satır/konum değişimi) atlanır: konum ilk görünen harfin konumudur.
  while (offset < page.text.length && /\s/.test(page.text[offset])) offset += 1;
  let found: { x: number; y: number } | null = null;
  for (const mark of page.marks) {
    if (mark.offset > offset) break;
    found = mark;
  }
  return found;
}

export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// ── Ürün kaydı ve denetimler ─────────────────────────────────────────────
export type Basis = '100g' | '100ml' | null;
export interface CatalogProduct {
  page: number;
  barcode: string;
  catalogName: string;
  productName: string | null;
  quantityText: string | null;
  basis: Basis;
  /** true: birim katalogda yazmıyor, ürün miktarından alındı (onay ekranı uyarır). */
  basisFromQuantity: boolean;
  energyKj: number | null;
  energyKcal: number | null;
  fat: number | null;
  saturatedFat: number | null;
  sugars: number | null;
  fiber: number | null;
  protein: number | null;
  salt: number | null;
  carbohydrates: number | null;
  ingredientsText: string | null;
  /** Katalogdaki alerjen beyanı ("Gluten içerir."); yoksa null = belirtilmemiş. */
  allergenStatementText: string | null;
  /** Katalogdaki "içerebilir" beyanı; yoksa null = belirtilmemiş. */
  traceStatementText: string | null;
  problems: string[];
  notes: string[];
}

export function checkProducts(products: CatalogProduct[], options: { ingredientsMustEndWithPeriod: boolean }): void {
  const byBarcode = new Map<string, CatalogProduct[]>();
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
    if (options.ingredientsMustEndWithPeriod && product.ingredientsText && !/[.)]$/.test(product.ingredientsText)) {
      p.push('içindekiler metni nokta ile bitmiyor; eksik veya fazla metin olabilir');
    }
  }
}

// ── Çıktılar ─────────────────────────────────────────────────────────────
export interface CatalogOutputOptions {
  pdfPath: string;
  folderName: string;
  catalogTitle: string;
  brandName: string;
  uncertainDir: string;
  observedAt: string;
  products: CatalogProduct[];
  /** Emin olunamayan ama barkodu bile kesin olmayan bloklar (listede gösterilir, dosya yazılmaz). */
  unmatched?: { page: number; catalogName: string; problems: string[] }[];
}

const pageFile = (page: number) => `sayfa-${String(page).padStart(2, '0')}.jpg`;

export function renderPages(pdfPath: string, outDir: string, pages: number[]): void {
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
    env: { ...process.env, RS_PDF: pdfPath, RS_OUT: outDir, RS_PAGES: pages.join(',') },
    encoding: 'utf8',
  });
  const missing = pages.filter((page) => !existsSync(join(outDir, pageFile(page))));
  if (!rendered.includes('TAMAM') || missing.length > 0) {
    throw new Error(`sayfa görüntüleri çıkarılamadı (eksik: ${missing.join(', ')})`);
  }
}

export function writeCatalogOutputs(options: CatalogOutputOptions): void {
  const { pdfPath, folderName, catalogTitle, brandName, uncertainDir, observedAt, products } = options;
  const outDir = join(import.meta.dirname, '..', '..', 'data', 'label-store', 'katalog', folderName);
  const refPrefix = `label-store/katalog/${folderName}`;
  const ok = products.filter((product) => product.problems.length === 0);
  const uncertain = products.filter((product) => product.problems.length > 0);
  const unmatched = options.unmatched ?? [];
  const pages = [...new Set([...products.map((product) => product.page), ...unmatched.map((u) => u.page)])].sort((a, b) => a - b);

  mkdirSync(join(outDir, 'imports'), { recursive: true });
  copyFileSync(pdfPath, join(outDir, 'kaynak.pdf'));
  renderPages(join(outDir, 'kaynak.pdf'), outDir, pages);

  const readAt = new Date().toISOString();
  for (const product of ok) {
    const notes = [
      `Kaynak: ${catalogTitle} (${basename(pdfPath)}), sayfa ${product.page}. Değerler PDF'in metin katmanından makineyle ` +
        'ayrıştırıldı; iki okuma aynı metindir, bağımsız değildir.',
      product.allergenStatementText || product.traceStatementText
        ? 'Alerjen ve "içerebilir" beyanı katalogdaki "Alerjen Bildirimi" satırından alındı.'
        : 'Katalogda bu ürün için alerjen ve "içerebilir" ifadesi yoktur.',
      ...product.notes,
    ];
    if (product.basisFromQuantity && product.basis) {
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
        allergenStatementText: product.allergenStatementText,
        traceStatementText: product.traceStatementText,
        nutritionPer100: {
          basis: product.basis,
          energyKcal: product.energyKcal,
          fat: product.fat,
          saturatedFat: product.saturatedFat,
          carbohydrates: product.carbohydrates,
          sugars: product.sugars,
          fiber: product.fiber,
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
    JSON.stringify({ katalog: catalogTitle, kaynakDosya: basename(pdfPath), observedAt, olusturuldu: readAt, urunler: products, eslesmeyen: unmatched }, null, 2) + '\n',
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
  for (const item of unmatched) {
    listLines.push(`| — | ${item.catalogName} | ${item.page} | ${item.problems.join('; ')} |`);
    copyFileSync(join(outDir, pageFile(item.page)), join(uncertainDir, `barkodsuz ${pageFile(item.page)}`));
  }
  writeFileSync(join(uncertainDir, 'LISTE.md'), listLines.join('\n') + '\n');

  console.log(`Yazıldı: ${outDir} (${ok.length} içe aktarma dosyası, ${pages.length} sayfa görüntüsü)`);
  console.log(`Emin olunamayanlar: ${uncertainDir}`);
}
