/**
 * RafSkoru — Bekleyen ürünler ekranının kuralları (ADR-012)
 * apps/backend/src/labelStore/held.ts
 *
 * Saf kurallardır; veritabanına ve ağa dokunmaz (bkz. heldRoutes.ts, db.ts).
 * Hiçbir alanı değiştirmez ya da tamamlamaz: insanın yazdığını denetler, veri
 * kaybı ya da çelişki görürse AÇIKÇA onaylatır.
 *
 * Tek istisna ADR-011'dir: insan "etikette içindekiler listesi yok" derse metin
 * sabit sözlükten, etikette basılı gıda adından yazılır ve kökeni işaretlenir.
 */
import { createHash } from 'node:crypto';

import { mentionedAllergenTags } from '../price/productFacts/labelAllergenStatement.js';
import { isValidGtin } from '../tools/offTurkey/normalize.js';
import { LABEL_NUTRIENT_KEYS, LABEL_TEXT_FIELD_KEYS, LabelStoreValidationError } from './db.js';
import { foodNameFromFields } from './foodNameIngredients.js';
import { assertFieldsBackedByPhotos } from './importReads.js';
import { LABEL_REVIEW_PRODUCT_KINDS, parsePerson } from './review.js';
import {
  isPublishedListingSource,
  type HeldDraft,
  type HeldPhoto,
  type HeldProduct,
  type LabelFields,
  type LabelPhotoSlot,
  type LabelProductKind,
  type LabelRead,
} from './types.js';

export const HELD_MAX_PHOTOS = 20;
const HELD_TEXT_MAX_LENGTH = 6000;
const HELD_REASON_MAX_LENGTH = 500;
const PHOTO_SLOTS: readonly LabelPhotoSlot[] = ['front', 'ingredients', 'nutrition', 'barcode'];

const ALLERGEN_LABELS: Record<string, string> = {
  'en:gluten': 'gluten',
  'en:milk': 'süt',
  'en:eggs': 'yumurta',
  'en:sesame-seeds': 'susam',
  'en:soybeans': 'soya',
  'en:peanuts': 'yer fıstığı',
  'en:nuts': 'sert kabuklu yemiş',
  'en:fish': 'balık',
  'en:crustaceans': 'kabuklu deniz ürünü',
  'en:molluscs': 'yumuşakça',
  'en:mustard': 'hardal',
  'en:celery': 'kereviz',
  'en:lupin': 'acı bakla',
  'en:sulphur-dioxide-and-sulphites': 'sülfit',
};

const NUTRIENT_LABELS: Record<(typeof LABEL_NUTRIENT_KEYS)[number], string> = {
  energyKcal: 'enerji',
  fat: 'yağ',
  saturatedFat: 'doymuş yağ',
  carbohydrates: 'karbonhidrat',
  sugars: 'şeker',
  fiber: 'lif',
  protein: 'protein',
  salt: 'tuz',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function shortText(value: unknown, fieldName: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new LabelStoreValidationError(`${fieldName} metin olmalı.`);
  if (value.length > HELD_TEXT_MAX_LENGTH) throw new LabelStoreValidationError(`${fieldName} çok uzun.`);
  return value;
}

/** Taslak yalnız saklanır; bilinmeyen anahtarlar atılır, değerler yorumlanmaz. */
export function parseHeldDraft(input: unknown): HeldDraft {
  if (!isPlainObject(input)) throw new LabelStoreValidationError('Taslak nesne olmalı.');
  const text = isPlainObject(input.text) ? input.text : {};
  const nutrition = isPlainObject(input.nutrition) ? input.nutrition : {};
  const pick = (from: Record<string, unknown>, keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, shortText(from[key], key)]));
  return {
    barcode: shortText(input.barcode, 'barcode').trim().slice(0, 20),
    text: pick(text, LABEL_TEXT_FIELD_KEYS),
    nutrition: pick(nutrition, LABEL_NUTRIENT_KEYS),
    basis: input.basis === '100g' || input.basis === '100ml' ? input.basis : '',
    noNutrition: input.noNutrition === true,
    noIngredientsList: input.noIngredientsList === true,
    productKind: shortText(input.productKind, 'productKind').slice(0, 40),
  };
}

/** Fotoğraf türleri: gönderilen her kimlik kayıtta bulunmalı; gönderilmeyen fotoğraf olduğu gibi kalır. */
export function applyPhotoSlots(photos: HeldPhoto[], input: unknown): HeldPhoto[] {
  if (input === undefined) return photos;
  if (!isPlainObject(input)) throw new LabelStoreValidationError('Fotoğraf türleri nesne olmalı.');
  for (const [id, slot] of Object.entries(input)) {
    if (!photos.some((photo) => photo.id === id)) throw new LabelStoreValidationError('Fotoğraf bu üründe yok.');
    if (slot !== null && !PHOTO_SLOTS.includes(slot as LabelPhotoSlot)) throw new LabelStoreValidationError('Fotoğraf türü geçersiz.');
  }
  return photos.map((photo) => (Object.hasOwn(input, photo.id) ? { ...photo, slot: input[photo.id] as LabelPhotoSlot | null } : photo));
}

/** Eklenen fotoğrafın çekildiği gün (YYYY-AA-GG) → gün ortası; bugünse en geç şu an. */
export function parseTakenOn(value: unknown, now = new Date()): string {
  const noon = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00.000Z`) : null;
  if (!noon || Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== value) {
    throw new LabelStoreValidationError('Fotoğrafın çekildiği gün geçersiz.');
  }
  // Türkiye saati UTC'den 3 saat ileridedir; yerel "bugün" UTC'de yarın olabilir.
  if (noon.getTime() > now.getTime() + 15 * 3600_000) throw new LabelStoreValidationError('Fotoğrafın çekildiği gün gelecekte olamaz.');
  if (noon.getUTCFullYear() < 2020) throw new LabelStoreValidationError('Fotoğraf çok eski görünüyor; tarihi kontrol edin.');
  return new Date(Math.min(noon.getTime(), now.getTime())).toISOString();
}

const SLOT_LABELS: Record<LabelPhotoSlot, string> = { front: 'ön yüz', ingredients: 'içindekiler', nutrition: 'besin tablosu', barcode: 'barkod' };

export interface HeldConfirmation {
  code: string;
  message: string;
}

function machineReads(held: HeldProduct): LabelRead[] {
  return [held.firstRead, held.secondRead].filter((read): read is LabelRead => read !== null);
}

interface AllergenMentions {
  /** Bütün metinlerde adı geçen (olumsuz cümledekiler dahil). */
  named: Set<string>;
  /** Olumsuz olmayan parçalarda geçen. */
  stated: Set<string>;
  /** Yalnız alerjen/iz cümlelerinde geçen ve bunların "içerir" diyeni. */
  inStatements: Set<string>;
  declared: Set<string>;
}

/** Metinlerde sabit sözlükle tanınan alerjenler. Yalnız "önce vardı, son metinde yok" karşılaştırması içindir. */
function mentionedAllergens(fieldsList: LabelFields[]): AllergenMentions {
  const result: AllergenMentions = { named: new Set(), stated: new Set(), inStatements: new Set(), declared: new Set() };
  for (const fields of fieldsList) {
    for (const key of ['ingredientsText', 'allergenStatementText', 'traceStatementText'] as const) {
      const text = fields[key];
      if (!hasText(text)) continue;
      const found = mentionedAllergenTags(text, key === 'traceStatementText' ? 'trace' : 'declared');
      for (const tag of found.named) result.named.add(tag);
      for (const tag of found.stated) result.stated.add(tag);
      if (key === 'ingredientsText') continue;
      for (const tag of found.stated) result.inStatements.add(tag);
      for (const tag of found.declared) result.declared.add(tag);
    }
  }
  return result;
}

const missingFrom = (before: Set<string>, after: Set<string>): string[] => [...before].filter((tag) => !after.has(tag));
const allergenNames = (tags: string[]): string => tags.map((tag) => ALLERGEN_LABELS[tag] ?? tag).join(', ');

/**
 * Onaydan önce insanın AYRICA doğrulaması gereken noktalar. Hiçbiri değeri
 * değiştirmez; onaylatılmadan kayıt yapılmaz (her kod istekte geri gelmelidir).
 * Kod, mesajın özetini de taşır: değer sonradan değişirse eski onay geçmez.
 */
export function heldConfirmations(
  held: HeldProduct,
  input: { barcode: string; fields: LabelFields; productKind: LabelProductKind | null; photos: HeldPhoto[] },
  store: { verifiedVersion: number | null; verifiedFields: LabelFields | null; pendingCandidates: number },
): HeldConfirmation[] {
  const list: HeldConfirmation[] = [];
  const add = (code: string, message: string) =>
    list.push({ code: `${code}#${createHash('sha256').update(message).digest('hex').slice(0, 12)}`, message });
  const { fields } = input;
  const reads = machineReads(held);
  // Onaylı kaydın yerine geçiliyorsa onun metinleri de karşılaştırmaya girer.
  const before = [...reads.map((read) => read.fields), ...(store.verifiedFields ? [store.verifiedFields] : [])];

  if (input.barcode !== held.barcode) add('barcode_changed', `Barkod ${held.barcode} yerine ${input.barcode} olarak kaydedilecek.`);
  if (held.barcodeEvidence === 'volunteer_entry' && input.barcode === held.barcode && !input.photos.some((photo) => photo.slot === 'barcode')) {
    add('barcode_not_in_photo', `Barkod hiçbir fotoğrafta görülmedi; ${held.barcode} numarasını gönüllü okuttu ya da elle yazdı. Numaranın bu ürüne ait olduğundan emin değilseniz onaylamayın.`);
  }
  const borrowed = input.photos.filter((photo) => photo.slot !== null && photo.attribution?.startsWith('Open Food Facts'));
  if (borrowed.length > 0) {
    const names = borrowed.map((photo) => `${SLOT_LABELS[photo.slot!]} (${/fotoğraf tarihi (\S+)/.exec(photo.attribution!)?.[1] ?? 'tarih bilinmiyor'})`);
    add('photo_from_off', `Şu fotoğraf Open Food Facts'ten alındı: ${names.join(', ')}. Ambalaj ya da içerik o tarihten sonra değişmiş olabilir; öbür fotoğraflarla aynı ürün ve aynı çeşit olduğunu kontrol edin.`);
  }
  if (store.verifiedVersion !== null) {
    add('replaces_verified', `Bu barkodun onaylı kaydı var (sürüm ${store.verifiedVersion}). Yeni kayıt onun yerine geçecek; eskisi silinmez.`);
  }
  if (store.pendingCandidates > 0) {
    add('pending_candidate', 'Bu barkodun "Etiket onayı" listesinde de bekleyen kaydı var. Aynı ürünse onu orada reddedin.');
  }

  if (!hasText(fields.ingredientsText) && input.productKind !== 'non_food') {
    add('ingredients_blank', 'İçindekiler boş kalacak. Uygulama bu üründe "bilgi eksik" der ve alerjen değerlendirmesi eksik kalır.');
  }
  for (const [key, label] of [['allergenStatementText', 'Alerjen cümlesi'], ['traceStatementText', '"İçerebilir" cümlesi']] as const) {
    if (hasText(fields[key])) continue;
    const seen = [...new Set(before.map((item) => item[key]).filter(hasText))];
    if (seen.length > 0) add(`${key}_blank`, `${label} boş kalacak, ama okumada ya da onaylı kayıtta şu cümle var: ${seen.map((text) => `“${text}”`).join(' / ')}`);
    else if (reads.some((read) => read.unreadableFields.includes(key))) add(`${key}_unreadable`, `${label} boş kalacak, ama okuyucu pakette bu cümleyi gördü ve okuyamadı. Fotoğrafa ya da pakete yeniden bakın.`);
  }
  if (reads.length === 0 && input.productKind !== 'non_food' && !hasText(fields.allergenStatementText) && !hasText(fields.traceStatementText)) {
    add('no_machine_reads', 'Bu ürünün karşılaştırılacak okuması yok ve alerjen cümleleri boş. Paketin bütün yüzlerinde alerjen ya da "içerebilir" cümlesi olmadığına baktığınızı doğrulayın.');
  }
  const earlier = mentionedAllergens(before);
  const final = mentionedAllergens([fields]);
  const dropped = [...new Set([...missingFrom(earlier.named, final.named), ...missingFrom(earlier.stated, final.stated)])];
  if (dropped.length > 0) {
    add('allergens_dropped', `Okumada ya da onaylı kayıtta geçen şu alerjenler son metinde yok: ${allergenNames(dropped)}. Fotoğrafa yeniden bakın.`);
  }
  if (hasText(fields.allergenStatementText) || hasText(fields.traceStatementText)) {
    const weakened = [...new Set([...missingFrom(earlier.inStatements, final.inStatements), ...missingFrom(earlier.declared, final.declared)])].filter((tag) => !dropped.includes(tag));
    if (weakened.length > 0) {
      add('statement_weakened', `Şu alerjenler önce alerjen cümlesinde "içerir" ya da "içerebilir" diye geçiyordu; son cümlede yok ya da daha hafif yazılmış: ${allergenNames(weakened)}. Cümleyi paketle karşılaştırın.`);
    }
  }
  if (fields.ingredientsOrigin === 'food_name') {
    const names = [...new Set(reads.map((read) => read.fields.productName).filter(hasText))];
    add('ingredients_from_name', `Etikette içindekiler listesi yok dediniz; ürün adından “${fields.ingredientsText}” yazılacak.${names.length ? ` Okumadaki ad: ${names.join(' / ')}.` : ' Bu ürünün okuması yok; adı paketten kontrol edin.'}`);
  }

  if (!input.photos.some((photo) => photo.slot === 'front')) {
    add('front_photo_missing', 'Ön yüz fotoğrafı yok. Ürün adını ve çeşidini paketten kontrol ettiğinizden emin olun.');
  }

  const n = fields.nutritionPer100;
  const lost = LABEL_NUTRIENT_KEYS.filter((key) => (n?.[key] ?? null) === null && reads.some((read) => (read.fields.nutritionPer100?.[key] ?? null) !== null));
  if (lost.length > 0) {
    add('nutrients_blank', `Şu değerler boş kalacak, ama en az bir okumada görüldü: ${lost.map((key) => NUTRIENT_LABELS[key]).join(', ')}.`);
  }
  if (n) {
    if (n.energyKcal !== null && n.fat !== null && n.carbohydrates !== null && n.protein !== null) {
      const expected = 9 * n.fat + 4 * n.carbohydrates + 4 * n.protein + 2 * (n.fiber ?? 0);
      if (Math.abs(expected - n.energyKcal) > Math.max(25, 0.15 * Math.max(expected, n.energyKcal))) {
        add('energy_mismatch', `Enerji ${n.energyKcal} kcal yazılmış; yağ, karbonhidrat ve proteinden yaklaşık ${Math.round(expected)} kcal çıkıyor. Pakette böyle yazıyorsa bırakın; değeri hesaplayıp düzeltmeyin.`);
      }
    }
    const over = (part: number | null, whole: number | null) => part !== null && whole !== null && part > whole;
    const sum = (n.fat ?? 0) + (n.carbohydrates ?? 0) + (n.protein ?? 0) + (n.salt ?? 0);
    if (over(n.saturatedFat, n.fat) || over(n.sugars, n.carbohydrates) || (n.basis === '100g' && sum > 101)) {
      add('nutrition_impossible', 'Besin değerleri birbirini tutmuyor (doymuş yağ yağdan, şeker karbonhidrattan ya da toplam 100 gramdan fazla). Satırları yeniden kontrol edin.');
    }
    if (n.basis === null) add('basis_blank', 'Tablonun 100 g için mi 100 ml için mi olduğu boş kalacak; bu üründe Nutri-Score hesaplanmaz.');
  }
  return list;
}

export interface ParsedHeldApproval {
  approvedBy: string;
  barcode: string;
  photos: HeldPhoto[];
  fields: LabelFields;
  productKind: LabelProductKind | null;
  confirmed: Set<string>;
}

/** Onay isteğinin zorunlu koşulları. Biçim denetimi ayrıca depoda (approveHeldProduct) yapılır. */
export function parseHeldApproval(body: unknown, held: HeldProduct): ParsedHeldApproval {
  if (!isPlainObject(body)) throw new LabelStoreValidationError('İstek gövdesi nesne olmalı.');
  const approvedBy = parsePerson(body.approvedBy, 'Onaylayan');

  const barcode = typeof body.barcode === 'string' ? body.barcode.trim() : '';
  if (!isValidGtin(barcode)) throw new LabelStoreValidationError('Barkod geçerli değil; bir rakam yanlış olabilir.');
  if (body.barcodeChecked !== true) throw new LabelStoreValidationError('Barkod numarasını paketten ya da fotoğraftan kontrol ettiğinizi işaretleyin.');
  if (body.reasonChecked !== true) throw new LabelStoreValidationError('Bekleme nedenini gördüğünüzü ve giderdiğinizi işaretleyin.');

  if (!('productKind' in body) || !LABEL_REVIEW_PRODUCT_KINDS.some((kind) => kind.key === body.productKind)) {
    throw new LabelStoreValidationError('Ürün türünü seçin ("Bilinmiyor" da seçilebilir).');
  }
  const productKind = body.productKind as LabelProductKind | null;

  const photos = applyPhotoSlots(held.photos, body.photoSlots);
  const slots = new Set(photos.map((photo) => photo.slot).filter((slot): slot is LabelPhotoSlot => slot !== null));
  // Barkod fotoğrafı hiçbir alanı desteklemez (types.ts): etiketi gösteren en az bir yüz gerekir.
  if (![...slots].some((slot) => slot !== 'barcode')) throw new LabelStoreValidationError('Ürünün etiketini gösteren en az bir fotoğrafın türünü seçin (yalnız barkod yetmez).');

  if (!isPlainObject(body.fields)) throw new LabelStoreValidationError('Onaylanacak alanlar gönderilmeli.');
  // Köken işaretini istemci veremez; aşağıda sunucu belirler.
  const { ingredientsOrigin: _ignored, ...rest } = body.fields;
  let fields = rest as unknown as LabelFields;
  if (!hasText(fields.productName)) throw new LabelStoreValidationError('Ürün adı boş olamaz.');

  if (body.noIngredientsList === true) {
    fields = { ...fields, ...foodNameIngredients(held, fields, slots, photos), ingredientsLang: 'tr' };
  } else if (hasText(fields.ingredientsText) && body.ingredientsChecked !== true) {
    throw new LabelStoreValidationError('İçindekileri fotoğrafla karşılaştırdığınızı işaretleyin.');
  }
  assertFieldsBackedByPhotos(fields, slots, 'Onay');

  const confirmed = new Set(Array.isArray(body.confirmed) ? body.confirmed.filter((code): code is string => typeof code === 'string') : []);
  return { approvedBy, barcode, photos, fields, productKind, confirmed };
}

/** ADR-011'in bekleyen üründeki hâli: iki okumanın yerine insanın "liste yok" işareti geçer. */
function foodNameIngredients(
  held: HeldProduct,
  fields: LabelFields,
  slots: Set<LabelPhotoSlot>,
  photos: HeldPhoto[],
): Pick<LabelFields, 'ingredientsText' | 'ingredientsOrigin'> {
  if (isPublishedListingSource(held.photoSource)) throw new LabelStoreValidationError('Katalog ya da market kaydında içindekiler addan yazılamaz.');
  if (machineReads(held).some((read) => hasText(read.fields.ingredientsText))) {
    throw new LabelStoreValidationError('Bir okuma etikette içindekiler listesi görmüş; "liste yok" seçilemez. Listeyi fotoğraftan yazın.');
  }
  // Okuyucu bir liste görüp okuyamadıysa, listenin olmadığı ancak sonradan eklenen fotoğrafla gösterilebilir.
  if (
    machineReads(held).some((read) => read.unreadableFields.includes('ingredientsText')) &&
    !photos.some((photo) => photo.origin === 'uploaded' && photo.slot === 'ingredients')
  ) {
    throw new LabelStoreValidationError('Okuyucu içindekiler bölümünü okuyamamış; liste olabilir. "Liste yok" diyebilmek için etiketin arka yüzünün yeni bir fotoğrafını ekleyin.');
  }
  if (!slots.has('front') || !slots.has('ingredients')) {
    throw new LabelStoreValidationError('"Liste yok" diyebilmek için ön yüz ve etiketin arka yüzü (İçindekiler türüyle) fotoğraflanmış olmalı.');
  }
  const food = foodNameFromFields(fields);
  if (food === null) {
    throw new LabelStoreValidationError('Bu ürün adından içindekiler yazılamıyor (yalnız yumurta, pirinç, su gibi tek maddeli gıdalar). Listeyi etiketten yazın ya da boş bırakın.');
  }
  return { ingredientsText: food, ingredientsOrigin: 'food_name' };
}

export function parseCloseRequest(body: unknown): { closedBy: string; reason: string } {
  if (!isPlainObject(body)) throw new LabelStoreValidationError('İstek gövdesi nesne olmalı.');
  const closedBy = parsePerson(body.closedBy, 'Adınız');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length === 0) throw new LabelStoreValidationError('Listeden çıkarma nedenini yazın.');
  if (reason.length > HELD_REASON_MAX_LENGTH) throw new LabelStoreValidationError(`Neden en fazla ${HELD_REASON_MAX_LENGTH} karakter olabilir.`);
  return { closedBy, reason };
}
