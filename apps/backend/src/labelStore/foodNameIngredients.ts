/**
 * RafSkoru — Etiketinde içindekiler listesi olmayan tek maddeli gıdalar (ADR-011)
 * apps/backend/src/labelStore/foodNameIngredients.ts
 *
 * Proje sahibi kararı (2026-12-23): yumurta, pirinç, mercimek, su gibi ürünlerin
 * etiketinde içindekiler listesi basılmaz; gıdanın adı zaten bileşenin kendisidir.
 * Bu ürünlerde içindekiler alanı etikette BASILI gıda adından doldurulur ki
 * yumurta alerjisi olan biri yumurta okuttuğunda uyarı alsın.
 *
 * Sınırlar (fail-closed):
 *   - Sabit sözlük: adda sözlükte olmayan TEK bir sözcük kalırsa ("aromalı",
 *     "soslu", "tuzlu", "glutensiz") öneri üretilmez. Model/LLM çıkarımı yoktur.
 *   - İki bağımsız okuma da listeyi görmemiş ve aynı gıdayı okumuş olmalı; liste,
 *     alerjen ya da eser cümlesi "okunamadı" işaretliyse öneri üretilmez.
 *   - Ön yüz ve etiket yüzü fotoğrafı şarttır; katalog/market kaydına uygulanmaz.
 *   - Okumalar DEĞİŞTİRİLMEZ. Öneri onay ekranında dolu gelir; insan "etiketin
 *     bütün yüzlerine baktım, liste yok" demeden kayda geçmez ve kayıtta
 *     ingredientsOrigin: 'food_name' ile işaretlenir.
 *   - Sonuç yalnız uyarı EKLER; "alerjen yok" anlamı taşımaz.
 */
import { allergenInfoFromLabelStatement } from '../price/productFacts/labelAllergenStatement.js';
import { isPublishedListingSource, type LabelFields, type LabelPhotoRef, type LabelPhotoSource, type LabelRead } from './types.js';

interface SimpleFood {
  /** İçindekiler alanına yazılan ad. */
  text: string;
  /** Tanımlayıcılar çıkarıldıktan sonra kalması gereken ad (küçük harf). */
  names: string[];
  /** Bu gıdada içeriği değiştirmeyen ek tanımlayıcılar. */
  descriptors?: string[];
}

const SIMPLE_FOODS: SimpleFood[] = [
  { text: 'Yumurta', names: ['yumurta', 'yumurtası'], descriptors: ['tavuk', 'köy', 'gezen', 'serbest', 'dolaşan', 'boy', 'büyük', 'orta', 'küçük', 'taze', 'sofralık', 'kahverengi', 'beyaz'] },
  { text: 'Pirinç', names: ['pirinç', 'pirinci'], descriptors: ['baldo', 'osmancık', 'pilavlık', 'dolmalık', 'kırık', 'cammeo', 'luna', 'yasemin', 'basmati', 'gönen', 'ithal', 'uzun', 'taneli'] },
  { text: 'Bulgur', names: ['bulgur', 'bulguru'], descriptors: ['pilavlık', 'köftelik', 'çiğ', 'kısırlık', 'başbaşı', 'iri', 'ince', 'esmer'] },
  { text: 'İrmik (buğday)', names: ['irmik', 'buğday irmiği', 'durum buğdayı irmiği'] },
  { text: 'Buğday', names: ['buğday', 'aşurelik buğday'] },
  { text: 'Kırmızı mercimek', names: ['kırmızı mercimek'], descriptors: ['iç', 'futbol', 'yaprak'] },
  { text: 'Yeşil mercimek', names: ['yeşil mercimek'], descriptors: ['iri', 'küçük'] },
  { text: 'Sarı mercimek', names: ['sarı mercimek'], descriptors: ['iç'] },
  { text: 'Mercimek', names: ['mercimek'] },
  { text: 'Nohut', names: ['nohut'], descriptors: ['koçbaşı', 'iri', 'beyaz', 'ispanyol'] },
  { text: 'Kuru fasulye', names: ['fasulye', 'şeker fasulye', 'dermason fasulye'], descriptors: ['kuru', 'beyaz', 'iri', 'ispir'] },
  { text: 'Barbunya', names: ['barbunya'], descriptors: ['kuru'] },
  { text: 'Börülce', names: ['börülce'], descriptors: ['kuru'] },
  { text: 'Mısır', names: ['mısır', 'cin mısır', 'cin mısırı', 'patlatmalık mısır', 'patlamalık mısır'] },
  { text: 'Buğday nişastası', names: ['buğday nişastası'] },
  { text: 'Mısır nişastası', names: ['mısır nişastası'] },
  { text: 'Şeker', names: ['şeker', 'şekeri', 'pancar şekeri', 'şekeridir', 'pancar şekeridir'], descriptors: ['küp', 'toz', 'kristal', 'beyaz'] },
  { text: 'Bal', names: ['bal', 'balı'], descriptors: ['süzme', 'çiçek', 'çam', 'kestane', 'yayla', 'petek'] },
  { text: 'Kahve', names: ['kahve', 'kahvesi'], descriptors: ['türk', 'orta', 'açık', 'koyu', 'kavrulmuş', 'öğütülmüş', 'arabica', 'çekirdek', 'filtre'] },
  { text: 'Su', names: ['su', 'suyu', 'içme suyu', 'kaynak suyu'] },
  { text: 'Doğal mineralli su', names: ['mineralli su', 'maden suyu'], descriptors: ['zengin'] },
  { text: 'Süt', names: ['süt', 'sütü', 'içme sütü', 'inek sütü'], descriptors: ['uht', 'pastörize', 'günlük', 'yağlı', 'tam', 'yarım', 'az', 'yağsız'] },
  { text: 'Ceviz', names: ['ceviz', 'ceviz içi'], descriptors: ['çiğ', 'kelebek', 'kırık', 'iri'] },
  { text: 'Fındık', names: ['fındık', 'fındık içi'], descriptors: ['çiğ', 'iç'] },
  { text: 'Badem', names: ['badem', 'badem içi'], descriptors: ['çiğ', 'iç'] },
];

/** Hiçbir gıdada içeriği değiştirmeyen sözcükler (köken, birim, paket). */
const COMMON_DESCRIPTORS = new Set([
  'yerli', 'türkiye', 'doğal', 'organik', 'seçme', 'özel', 'yöresel', 'lü', 'lu', 'li', 'lı', 'adet', 'paket',
  'g', 'gr', 'kg', 'l', 'lt', 'ml', 'cl', 's', 'm', 'xl', 've',
]);

function tokens(value: string): string[] {
  return value
    .normalize('NFC')
    .toLocaleLowerCase('tr-TR')
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
}

/**
 * Marka çıkarılınca bu gıdalar kalıyorsa öneri üretilmez: önlerindeki sözcük marka
 * değil bitki/meyve olabilir ("Yulaf" markası + "Yulaf Sütü" → süt DEĞİL).
 */
const NOT_AFTER_BRAND_REMOVAL = new Set(['Süt', 'Su']);

/** Marka yalnız adın başında ya da sonunda, bütün hâlinde geçiyorsa çıkarılır; ortadan tek sözcük silinmez. */
function withoutBrand(words: string[], brand: string[]): string[] {
  if (brand.length === 0 || brand.length >= words.length) return words;
  const same = (part: string[]) => part.join(' ') === brand.join(' ');
  if (same(words.slice(0, brand.length))) return words.slice(brand.length);
  if (same(words.slice(-brand.length))) return words.slice(0, -brand.length);
  return words;
}

function matchFood(words: string[]): string | null {
  if (words.length === 0) return null;
  const matches = new Set<string>();
  for (const food of SIMPLE_FOODS) {
    // Önce ad aynen denenir; sonra yalnız bu gıdanın tanımlayıcıları çıkarılır.
    const stripped = words.filter((word) => !food.descriptors?.includes(word));
    if (food.names.includes(words.join(' ')) || food.names.includes(stripped.join(' '))) matches.add(food.text);
  }
  return matches.size === 1 ? [...matches][0]! : null;
}

/** Etikette basılı ürün adı yalnız bir gıdayı söylüyorsa o gıda; aksi hâlde null. */
export function ingredientsFromFoodName(productName: string | null | undefined, brand: string | null | undefined): string | null {
  if (typeof productName !== 'string') return null;
  const simplify = (words: string[]) => words.filter((word) => !COMMON_DESCRIPTORS.has(word));
  const words = tokens(productName);
  const plain = matchFood(simplify(words));
  if (plain !== null) return plain;
  const unbranded = matchFood(simplify(withoutBrand(words, tokens(brand ?? ''))));
  return unbranded !== null && !NOT_AFTER_BRAND_REMOVAL.has(unbranded) ? unbranded : null;
}

/** Basılı alerjen cümlesi gıdanın kendisinden başka bir alerjen beyan ediyor mu ("Kahve" + "Süt içerir")? */
function statementAddsAllergen(food: string, fields: LabelFields): boolean {
  const own = new Set(allergenInfoFromLabelStatement(`${food} içerir.`, null)?.allergenInfo?.declaredAllergens ?? []);
  const printed = allergenInfoFromLabelStatement(fields.allergenStatementText, null)?.allergenInfo?.declaredAllergens ?? [];
  return printed.some((tag) => !own.has(tag));
}

/** Alanlardaki ürün adı ve alerjen cümlesi tek maddeli gıdayla tutarlıysa o gıda; aksi hâlde null. Onayda da aranır. */
export function foodNameFromFields(fields: LabelFields): string | null {
  const food = ingredientsFromFoodName(fields.productName, fields.brand);
  return food !== null && !statementAddsAllergen(food, fields) ? food : null;
}

export interface FoodNameIngredientsInput {
  photoSource: LabelPhotoSource;
  photos: Pick<LabelPhotoRef, 'slot'>[];
  extractRead: LabelRead | null;
  verifyRead: LabelRead | null;
}

const BLOCKING_UNREADABLE = /^(productName|ingredientsText|allergenStatementText|traceStatementText)/;

/** Adayın iki okumasından, listesi olmayan tek maddeli gıda önerisi; koşullar sağlanmazsa null. */
export function foodNameIngredientsFor(candidate: FoodNameIngredientsInput): string | null {
  if (isPublishedListingSource(candidate.photoSource)) return null;
  const slots = new Set(candidate.photos.map((photo) => photo.slot));
  if (!slots.has('front') || !slots.has('ingredients')) return null;

  const foods = [candidate.extractRead, candidate.verifyRead].map((read) => {
    if (!read || (read.fields.ingredientsText ?? '').trim()) return null;
    if (read.unreadableFields.some((field) => BLOCKING_UNREADABLE.test(field))) return null;
    return foodNameFromFields(read.fields);
  });
  return foods[0] !== null && foods[0] === foods[1] ? foods[0]! : null;
}
