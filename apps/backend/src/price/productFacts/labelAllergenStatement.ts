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
 *     çıkarım yapılmaz. Alan, etiketin alerjen beyanı alanıdır. Tek istisna
 *     ADR-011: etikette liste yoksa insan onaylı gıda adı (verifiedLabelFacts).
 *   - Proje sahibi kararı (2026-12-22): beyan esnek okunur. Sözlük öğesi sözcük
 *     başında aranır, ek serbesttir ("sütü", "susam ürünleri"); fiilsiz listeler
 *     ("Süt ve süt ürünleri", "Pastörize inek sütü", "Laktoz") "içerir" sayılır.
 *     Tanınmayan sözcükler beyanı geçersiz kılmaz: kutu tanınanları listeler ve
 *     beyanın kendisini aynen gösterir (mobil AllergenDetailSheet), metin de
 *     alerjen kontrolüne gider (statementText). Ama anlamı bilinmeyen sözcük
 *     kalırsa allergenInfo.partial işaretlenir: uygulama "beyan tam okunamadı"
 *     der ve "alerjen bilgisi eksik" uyarısı kalır (alerjen incelemesi B1).
 *   - "içerebilir", "eser / iz miktarda", "aynı tesiste…" geçen parça iz sayılır;
 *     "X içerir, Y içerebilir" parçalara ayrılır.
 *   - Olumsuzluk ("içermez", "bulunmaz", "glutensiz", "laktozsuz") varsa beyan
 *     'present' ÜRETMEZ: kutu "doğrulanmadı" kalır, metin yine taranır.
 *   - Beyan yoksa sonuç null'dur: "belirtilmemiş", asla "alerjen yok" değil.
 *   - 'present' yalnız "içerir" tarafında en az bir alerjen tanındığında üretilir.
 *     Yalnız iz okunmuşsa "içerir" kısmının etikette olmadığı mı, okunmadığı mı
 *     bilinmez; kutu "Beyan edilen: yok" diyemez (alerjen incelemesi O2, 2026-12-22).
 *   - Sözlükteki her öğe mobil risk motorunca da eşleşmelidir; mobil
 *     labelStatementAllergen.smoke.ts bunu bu dosyayı okuyarak denetler.
 *     "Laktoz" süt alerjenidir (TGK: süt ve süt ürünleri, laktoz dâhil).
 */
import type { ProductFactsAllergenInfo } from './types.js';

/** Beyandaki öğe (küçük harf, Türkçe) → OFF alerjen etiketi. */
const STATEMENT_TERMS: Record<string, string> = {
  gluten: 'en:gluten',
  glüten: 'en:gluten',
  'glutenli tahıllar': 'en:gluten',
  'gluten içeren tahıllar': 'en:gluten',
  buğday: 'en:gluten',
  'buğday gluteni': 'en:gluten',
  arpa: 'en:gluten',
  'arpa ürünü': 'en:gluten',
  çavdar: 'en:gluten',
  yulaf: 'en:gluten',
  siyez: 'en:gluten',
  bulgur: 'en:gluten',
  irmik: 'en:gluten',
  kamut: 'en:gluten',
  spelt: 'en:gluten',
  süt: 'en:milk',
  // Türkçe karakter kaybı ("Sut urunleri", OCR/market kartı): temkinli yönde süt sayılır.
  sut: 'en:milk',
  'süt tozu': 'en:milk',
  'süt ürünleri': 'en:milk',
  'süt ürünü': 'en:milk',
  süttozu: 'en:milk',
  peynir: 'en:milk',
  'süt ve süt ürünleri': 'en:milk',
  laktoz: 'en:milk',
  tereyağ: 'en:milk',
  yoğurt: 'en:milk',
  kaymak: 'en:milk',
  kefir: 'en:milk',
  'süt proteini': 'en:milk',
  'peynir altı suyu': 'en:milk',
  'peynir altı suyu tozu': 'en:milk',
  yumurta: 'en:eggs',
  'yumurta ürünleri': 'en:eggs',
  'yumurta ürünü': 'en:eggs',
  susam: 'en:sesame-seeds',
  'susam tohumu': 'en:sesame-seeds',
  'susam ürünü': 'en:sesame-seeds',
  tahin: 'en:sesame-seeds',
  soya: 'en:soybeans',
  'soya fasulyesi': 'en:soybeans',
  'soya ürünü': 'en:soybeans',
  'soya ürünleri': 'en:soybeans',
  'soya lesitini': 'en:soybeans',
  'yer fıstığı': 'en:peanuts',
  'yerfıstığı': 'en:peanuts',
  fındık: 'en:nuts',
  // Ünsüz yumuşaması: "fındığı", "balığı" (alerjen incelemesi B1).
  fındığ: 'en:nuts',
  ceviz: 'en:nuts',
  badem: 'en:nuts',
  kaju: 'en:nuts',
  'antep fıstığı': 'en:nuts',
  'kaju fıstığı': 'en:nuts',
  'makadamya fıstığı': 'en:nuts',
  'brezilya fıstığı': 'en:nuts',
  'pekan cevizi': 'en:nuts',
  'sert kabuklu meyve': 'en:nuts',
  'sert kabuklu meyveler': 'en:nuts',
  'kabuklu yemişler': 'en:nuts',
  balık: 'en:fish',
  balığ: 'en:fish',
  'kabuklu deniz ürünleri': 'en:crustaceans',
  'kabuklu deniz hayvanları': 'en:crustaceans',
  kabuklular: 'en:crustaceans',
  karides: 'en:crustaceans',
  yumuşakça: 'en:molluscs',
  hardal: 'en:mustard',
  kereviz: 'en:celery',
  'acı bakla': 'en:lupin',
  lupin: 'en:lupin',
  sülfit: 'en:sulphur-dioxide-and-sulphites',
  sülfitler: 'en:sulphur-dioxide-and-sulphites',
  'kükürt dioksit': 'en:sulphur-dioxide-and-sulphites',
  kükürtdioksit: 'en:sulphur-dioxide-and-sulphites',
};

export interface LabelAllergenStatementResult {
  /** Alerjen kontrolüne giden beyan metni (beyan + iz, olduğu gibi). */
  statementText: string;
  /** Beyanda en az bir alerjen tanındıysa ve olumsuzluk yoksa doludur. */
  allergenInfo: ProductFactsAllergenInfo | null;
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Sözlük öğeleri uzundan kısaya: "süt ve süt ürünleri" önce, "süt" sonra denenir. */
const TERMS_LONGEST_FIRST = Object.keys(STATEMENT_TERMS).sort((a, b) => b.length - a.length);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Öğe sözcük başında aranır, ek serbesttir: "sütü", "susamlı", "susam ürünleri",
 * "Buğday(Gluten)" hepsi yakalanır. Fazla yakalama temkinli yöndedir.
 */
const TERM_PATTERNS = TERMS_LONGEST_FIRST.map((term) => ({
  tag: STATEMENT_TERMS[term]!,
  pattern: new RegExp(`(?<!\\p{L})${escapeRegExp(term)}\\p{L}*`, 'gu'),
}));

/** "içermez", "bulunmaz", "glutensiz", "laktozsuz": olumsuzluk varsa beyan kesin değildir. */
const NEGATION_VERBS = /içermez|içermemektedir|içermeyen|içermediği|içermemesi|bulunmaz|bulunmamaktadır|yoktur|\bfree\b/;
const NEGATED_TERM = new RegExp(
  `(?<!\\p{L})(?:${TERMS_LONGEST_FIRST.map(escapeRegExp).join('|')})\\p{L}*?(?:suz|süz|sız|siz)`,
  'u',
);

/**
 * Listeye çevrilmeyen ama anlamı değiştirmeyen sözcükler. Bunların dışında bir
 * sözcük kalırsa beyan "kısmi" sayılır (allergenInfo.partial): "un", "vb.",
 * "çeşitleri" ya da sözlükte olmayan bir alerjen adı listeyi eksik bırakabilir.
 */
const NEUTRAL_WORDS = new Set([
  'içerir', 'içerebilir', 'içermektedir', 'içeren', 'eser', 'iz', 'miktarda', 'miktar', 've', 'veya', 'ile',
  'da', 'de', 'ya', 'diğer', 'ayrıca', 'bu', 'ürün', 'ürünü', 'ürünler', 'ürünleri', 'ürünüdür', 'tozu', 'toz',
  'proteini', 'protein', 'pastörize', 'inek', 'keçi', 'koyun', 'manda', 'çiğ', 'tam', 'yarım', 'yağlı', 'taze',
  // "tahıl" bilerek yok: glutenli mi belirsiz ("gluten içeren tahıllar" sözlükte bütün öğedir).
  'organik', 'tohumu', 'tohumları', 'türevleri', 'türevi', 'olarak', 'kaynaklı',
  'aynı', 'tesiste', 'tesislerde', 'hatta', 'hatlarında', 'üretim', 'üretilmektedir', 'üretildiği',
  'işlenmektedir', 'işlendiği', 'işleyen', 'alerjen', 'alerjenler', 'uyarısı', 'bilgisi',
  'az', 'dahil', 'dâhil', 'unu', 'ürünlerini', 'imal', 'edilmiştir', 'için', 'urunleri', 'urunu',
]);

function hasUnexplainedWords(lower: string): boolean {
  let rest = lower;
  for (const { pattern } of TERM_PATTERNS) {
    pattern.lastIndex = 0;
    rest = rest.replace(pattern, (match: string) => ' '.repeat(match.length));
  }
  // Öğe ekiyle birlikte silinir ("sütü", "susamlı" bütün olarak; bkz. TERM_PATTERNS).
  // İki harfli sözcükler de sayılır: tek başına "un" türü belirsizdir (kısmi).
  const words = rest.split(/[^\p{L}]+/u).filter((word) => word.length >= 2);
  return words.some((word) => !NEUTRAL_WORDS.has(word));
}

/** İz / çapraz bulaşma cümlesi. */
const TRACE_WORDS =
  /içerebilir|içermektedir olabilir|eser miktar|iz miktar|bulaşabilir|bulunabilir|aynı (?:tesiste|hatta|üretim)|tesiste (?:üretil|işlen)|hatlarında (?:üretil|işlen)/;

type Piece = { kind: 'declared' | 'trace'; tags: string[]; negated: boolean; partial: boolean };

/** Tanınan alerjenler, beyandaki ilk geçiş sırasıyla. */
function findTags(lower: string): string[] {
  // Eşleşen yer aynı uzunlukta boşlukla silinir: uzun öğe ("süt ve süt ürünleri")
  // kısa öğeye ("süt") ikinci kez sayılmaz, konumlar da kaymaz.
  let rest = lower;
  const found: { tag: string; at: number }[] = [];
  for (const { tag, pattern } of TERM_PATTERNS) {
    pattern.lastIndex = 0;
    rest = rest.replace(pattern, (match: string, offset: number) => {
      found.push({ tag, at: offset });
      return ' '.repeat(match.length);
    });
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => f.tag))];
}

function parsePiece(piece: string, field: 'declared' | 'trace'): Piece {
  const lower = piece.toLocaleLowerCase('tr-TR');
  const negated = NEGATION_VERBS.test(lower) || NEGATED_TERM.test(lower);
  const kind = TRACE_WORDS.test(lower) ? 'trace' : field;
  return { kind, tags: negated ? [] : findTags(lower), negated, partial: hasUnexplainedWords(lower) };
}

/** Cümlelere ve "X içerir, Y içerebilir" gibi birleşik cümlelerin parçalarına ayırır. */
function splitPieces(text: string): string[] {
  return text
    .toLocaleLowerCase('tr-TR') // "SÜT İÇERİR, FINDIK İÇEREBİLİR" de bölünsün (inceleme, düşük)
    // Nokta sonrası boşluk unutulmuş olabilir ("içerir.Eser miktarda…", 2026-12-22).
    .split(/(?<=[.!;])\s*(?=\p{L})/u)
    .flatMap((sentence) => sentence.split(/(?<=içerir|içermektedir)(?!\p{L})[\s,;]*/u))
    .map((piece) => piece.trim())
    .filter(Boolean);
}

/**
 * Metinde sözlükle tanınan alerjenler. Karar ÜRETMEZ: yalnız onay ekranında "okumada geçiyordu,
 * son metinde yok" hatırlatması içindir (ADR-012, labelStore/held.ts). Olumsuz parçadaki adlar
 * ("Laktozsuz süt, yumurta") atılmaz, `named` içinde kalır; `stated` yalnız olumsuz olmayanlardır.
 */
export function mentionedAllergenTags(text: string, field: 'declared' | 'trace' = 'declared'): { named: string[]; stated: string[]; declared: string[] } {
  const pieces = splitPieces(text).map((piece) => ({ ...parsePiece(piece, field), named: findTags(piece) }));
  const unique = (tags: string[]) => [...new Set(tags)];
  return {
    named: unique(pieces.flatMap((piece) => piece.named)),
    stated: unique(pieces.flatMap((piece) => piece.tags)),
    declared: unique(pieces.filter((piece) => piece.kind === 'declared').flatMap((piece) => piece.tags)),
  };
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
  let negated = false;
  let partial = false;
  const fields: [string | null | undefined, 'declared' | 'trace'][] = [
    [allergenStatementText, 'declared'],
    [traceStatementText, 'trace'],
  ];
  for (const [text, field] of fields) {
    if (!hasText(text)) continue;
    for (const piece of splitPieces(text)) {
      const parsed = parsePiece(piece, field);
      if (parsed.negated) negated = true;
      if (parsed.partial) partial = true;
      for (const tag of parsed.tags) (parsed.kind === 'declared' ? declared : traces).add(tag);
    }
  }
  for (const tag of declared) traces.delete(tag);

  const allergenInfo: ProductFactsAllergenInfo | null =
    !negated && declared.size > 0
      ? {
          dataStatus: 'present',
          declaredAllergens: [...declared],
          traceAllergens: [...traces],
          source: 'label_statement',
          ...(partial ? { partial: true as const } : {}),
        }
      : null;
  return { statementText, allergenInfo };
}
