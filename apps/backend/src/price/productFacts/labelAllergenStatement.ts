/**
 * RafSkoru — Onaylı etiketteki alerjen beyanından yapılandırılmış alerjen bilgisi
 * apps/backend/src/price/productFacts/labelAllergenStatement.ts
 *
 * Proje sahibi kararı (2026-12-21): insan onaylı etiket (ya da üretici kataloğu)
 * kaydındaki "Gluten içerir." / "İz miktarda susam içerebilir." beyanı
 * uygulamaya taşınır.
 *
 * Kurallar (fail-closed, tahmin yok):
 *   - Yalnız sabit sözlük kullanılır; ürün adı, kategori veya içindekilerden
 *     çıkarım yapılmaz.
 *   - "içerebilir" geçen cümle iz, "içerir" geçen cümle beyandır. Bir cümlede
 *     ikisi birden, "içermez" ya da fiilsiz cümle varsa beyan TANINMAMIŞ sayılır.
 *   - Beyandaki her öğe sözlükte birebir bulunmazsa tanınmamış sayılır. Tanınmayan
 *     beyan dataStatus 'present' ÜRETMEZ (kısmi liste kullanıcıya eksik güven
 *     verebilirdi); metin yine de alerjen kontrolüne gider (statementText).
 *   - Beyan yoksa sonuç null'dur: "belirtilmemiş", asla "alerjen yok" değil.
 *   - 'present' yalnız "içerir" alanı (allergenStatementText) tanındığında üretilir.
 *     Yalnız iz alanı okunmuşsa "içerir" alanının etikette olmadığı mı, okunmadığı
 *     mı bilinmez; kutu "Beyan edilen: yok" diyemez (alerjen incelemesi O2, 2026-12-22).
 *   - Sözlükteki her öğe mobil risk motorunca da eşleşmelidir; mobil
 *     labelStatementAllergen.smoke.ts bunu bu dosyayı okuyarak denetler. "Laktoz"
 *     bilerek yoktur: süt alerjisi anahtarları laktozu kapsamaz.
 */
import type { ProductFactsAllergenInfo } from './types.js';

/** Beyandaki öğe (küçük harf, Türkçe) → OFF alerjen etiketi. */
const STATEMENT_TERMS: Record<string, string> = {
  gluten: 'en:gluten',
  'glutenli tahıllar': 'en:gluten',
  'gluten içeren tahıllar': 'en:gluten',
  buğday: 'en:gluten',
  'buğday gluteni': 'en:gluten',
  arpa: 'en:gluten',
  'arpa ürünü': 'en:gluten',
  çavdar: 'en:gluten',
  yulaf: 'en:gluten',
  siyez: 'en:gluten',
  kamut: 'en:gluten',
  spelt: 'en:gluten',
  süt: 'en:milk',
  'süt tozu': 'en:milk',
  'süt ürünleri': 'en:milk',
  'süt ürünü': 'en:milk',
  süttozu: 'en:milk',
  peynir: 'en:milk',
  'süt ve süt ürünleri': 'en:milk',
  'süt proteini': 'en:milk',
  'peynir altı suyu': 'en:milk',
  'peynir altı suyu tozu': 'en:milk',
  yumurta: 'en:eggs',
  'yumurta ürünleri': 'en:eggs',
  'yumurta ürünü': 'en:eggs',
  susam: 'en:sesame-seeds',
  'susam tohumu': 'en:sesame-seeds',
  'susam ürünü': 'en:sesame-seeds',
  soya: 'en:soybeans',
  'soya fasulyesi': 'en:soybeans',
  'soya ürünü': 'en:soybeans',
  'soya ürünleri': 'en:soybeans',
  'soya lesitini': 'en:soybeans',
  'yer fıstığı': 'en:peanuts',
  'yerfıstığı': 'en:peanuts',
  fındık: 'en:nuts',
  ceviz: 'en:nuts',
  badem: 'en:nuts',
  kaju: 'en:nuts',
  'antep fıstığı': 'en:nuts',
  'sert kabuklu meyve': 'en:nuts',
  'sert kabuklu meyveler': 'en:nuts',
  'kabuklu yemişler': 'en:nuts',
  balık: 'en:fish',
  'kabuklu deniz ürünleri': 'en:crustaceans',
  karides: 'en:crustaceans',
  yumuşakçalar: 'en:molluscs',
  hardal: 'en:mustard',
  kereviz: 'en:celery',
  'acı bakla': 'en:lupin',
  lupin: 'en:lupin',
  sülfit: 'en:sulphur-dioxide-and-sulphites',
  sülfitler: 'en:sulphur-dioxide-and-sulphites',
  'kükürt dioksit': 'en:sulphur-dioxide-and-sulphites',
};

/** Cümle içinde anlamı değiştirmeyen sözcükler; öğe sayılmaz. */
const FILLER = /\b(?:iz|eser|miktarda|miktar|da|de|diğer)\b/g;

export interface LabelAllergenStatementResult {
  /** Alerjen kontrolüne giden beyan metni (beyan + iz, olduğu gibi). */
  statementText: string;
  /** Yalnız beyanın tamamı tanındıysa ve en az bir öğe varsa doludur. */
  allergenInfo: ProductFactsAllergenInfo | null;
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

type Sentence = { kind: 'declared' | 'trace'; tags: string[] } | null;

function parseSentence(sentence: string): Sentence {
  const lower = sentence.toLocaleLowerCase('tr-TR').replace(/[.!]+$/g, '').trim();
  if (!lower) return { kind: 'declared', tags: [] };
  if (/içermez|bulunmaz|içermemektedir|bulunmamaktadır/.test(lower)) return null;
  const trace = /içerebilir/.test(lower);
  const declared = /içerir\b|içermektedir/.test(lower);
  if (trace === declared) return null; // fiil yok ya da ikisi birden: ayrım kesin değil
  const body = lower
    // "Buğday(Gluten)" → iki öğe; "süt & soya" → "ve" (2026-12-22).
    .replace(/[()]/g, ',')
    .replace(/&/g, ' ve ')
    .replace(/içerebilir|içermektedir|içerir/g, ' ')
    .replace(FILLER, ' ');
  const items = body
    .split(/,|\bve\b|\bveya\b|\bile\b/)
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  const tags: string[] = [];
  for (const item of items) {
    const tag = STATEMENT_TERMS[item];
    if (!tag) return null;
    tags.push(tag);
  }
  return { kind: trace ? 'trace' : 'declared', tags };
}

/**
 * Onaylı etiket alanlarından alerjen bilgisi. Beyan alanlarının ikisi de boşsa null.
 * Alanlar ayrı ayrı da yorumlanır: iz alanındaki cümle "içerir" diyorsa (ya da tersi)
 * tutarsızlık sayılır ve allergenInfo üretilmez.
 */
export function allergenInfoFromLabelStatement(
  allergenStatementText: string | null | undefined,
  traceStatementText: string | null | undefined,
): LabelAllergenStatementResult | null {
  const texts = [allergenStatementText, traceStatementText].filter(hasText).map((t) => t.trim());
  if (texts.length === 0) return null;
  const statementText = texts.join(' ');

  const declared = new Set<string>();
  const traces = new Set<string>();
  let recognized = true;
  const fields: [string | null | undefined, 'declared' | 'trace'][] = [
    [allergenStatementText, 'declared'],
    [traceStatementText, 'trace'],
  ];
  for (const [text, expected] of fields) {
    if (!hasText(text)) continue;
    // Nokta sonrası boşluk unutulmuş olabilir ("içerir.Eser miktarda…", 2026-12-22).
    for (const sentence of text.split(/(?<=[.!])\s*(?=\p{L})/u)) {
      const parsed = parseSentence(sentence);
      if (!parsed || parsed.kind !== expected) {
        recognized = false;
        continue;
      }
      for (const tag of parsed.tags) (parsed.kind === 'declared' ? declared : traces).add(tag);
    }
  }
  for (const tag of declared) traces.delete(tag);

  const allergenInfo: ProductFactsAllergenInfo | null =
    recognized && hasText(allergenStatementText) && declared.size > 0
      ? { dataStatus: 'present', declaredAllergens: [...declared], traceAllergens: [...traces], source: 'label_statement' }
      : null;
  return { statementText, allergenInfo };
}
