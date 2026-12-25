/**
 * RafSkoru — Intake barkod lookup kararı
 * apps/backend/src/intake/lookup.ts
 *
 * "Anında cevap" kararının SAF mantığı (bkz. görev planı, gönüllü akışı
 * madde 4) — GTIN doğrulama ve katalog erişimi MEVCUT modüllerden yeniden
 * kullanılır, kopyalanmaz:
 *   - isValidGtin: ../tools/offTurkey/normalize.ts (checksum)
 *   - getCatalog(): ../catalog/catalog.ts (mevcut/eksik alan)
 *   - findSubmissionByBarcode: ./db.ts (bu araçla zaten toplanmış mı)
 */
import { getCatalog } from '../catalog/catalog.js';
import { getCurrentVerified, isLabelStoreDbReady } from '../labelStore/db.js';
import type { VerifiedLabelProduct } from '../labelStore/types.js';
import { isValidGtin } from '../tools/offTurkey/normalize.js';

import { findUnverifiedBarcodeName } from './barcodeNames.js';
import { findCollectionNeed } from './collectionNeeds.js';
import { getIntakeBarcodeNamesFilePath, getIntakeCollectionNeedsFilePath } from './config.js';
import { abandonSubmission, findSubmissionByBarcode, INTAKE_REOPEN_AFTER_MS } from './db.js';

export type IntakePhotoSlot = 'front' | 'ingredients' | 'nutrition';

/**
 * pending_review: etiketi okunmuş, insan onayı bekliyor — fotoğraf istenmez
 * (toplama ihtiyaç listesi, collectionNeeds.ts). "complete" DEĞİLDİR: veri
 * henüz doğrulanmış sayılmaz, yalnız yeniden fotoğraf gerekmez.
 */
export type IntakeLookupStatus = 'invalid_gtin' | 'duplicate' | 'complete' | 'pending_review' | 'missing_fields' | 'new';

export interface IntakeLookupResult {
  status: IntakeLookupStatus;
  neededSlots: IntakePhotoSlot[];
  productName?: string | null;
  /**
   * Katalogdaki ya da onaylı kayıttaki marka; bilinmiyorsa null. Yalnız gönüllünün
   * elindeki ürünle karşılaştırması için gösterilir (yanlış barkod uyarısı); hiçbir
   * karar bu alana dayanmaz.
   */
  brand?: string | null;
  /**
   * Ad ve marka katalogdan ya da onaylı kayıttan değil, proje sahibinin getirdiği
   * veri paketlerinden geliyor (barcodeNames.ts): yalnız karşılaştırma içindir,
   * doğrulanmamıştır. Katalog/onaylı kayıt adında alan hiç yoktur.
   */
  nameUnverified?: true;
  collectedAt?: string;
  volunteerCode?: string;
  /** Teyit listesinden gelen istekte 'teyit'; diğer durumlarda yok. */
  needReason?: 'teyit';
  /** Teyit isteğinde gönüllüye gösterilecek kısa not; yoksa null. */
  note?: string | null;
}

export interface EvaluateBarcodeLookupOptions {
  /** Yalnız testler için — production'da config.ts'in gerçek yolu kullanılır. */
  collectionNeedsFilePath?: string;
  /** Yalnız testler için — production'da config.ts'in gerçek yolu kullanılır. */
  barcodeNamesFilePath?: string;
}

/** catalog.ts'in CompletenessResult.missingFields'ından "besin tablosu fotoğrafı" ile giderilebilecek alanlar. */
const NUTRITION_MISSING_FIELDS = new Set([
  'nutriscore',
  'nova',
  'nutrition.energyKcal',
  'nutrition.sugars',
  'nutrition.saturatedFat',
  'nutrition.salt',
]);

const ALL_SLOTS: readonly IntakePhotoSlot[] = ['front', 'ingredients', 'nutrition'];

/**
 * Bir yüz bile gerekiyorsa üçü birden istenir (proje sahibi kararı 2026-12-23): ürün ancak
 * aynı çekimde ön yüz, içindekiler ve besin tablosu varsa depoya alınabiliyor. Yalnız
 * eksik yüzü istemek kullanılamayan kayıt üretiyordu (18 üründen 0'ı alınabildi).
 */
function allSlotsIfAnyNeeded(slots: IntakePhotoSlot[]): IntakePhotoSlot[] {
  return slots.length === 0 ? [] : [...ALL_SLOTS];
}

function neededSlotsFromMissingFields(missingFields: string[]): IntakePhotoSlot[] {
  const slots: IntakePhotoSlot[] = [];
  if (missingFields.includes('image')) slots.push('front');
  if (missingFields.includes('ingredients')) slots.push('ingredients');
  if (missingFields.some((field) => NUTRITION_MISSING_FIELDS.has(field))) slots.push('nutrition');
  return slots;
}

/**
 * volunteerCode: "aynı gönüllü tekrar denediğinde yeniden açılsın" kuralı
 * için gerekli — hangi gönüllünün lookup yaptığını bilmeden bu karar
 * verilemez (bkz. görev onayı, madde 4b).
 */
export function evaluateBarcodeLookup(
  barcode: string,
  volunteerCode: string,
  options: EvaluateBarcodeLookupOptions = {},
): IntakeLookupResult {
  if (!isValidGtin(barcode)) {
    return { status: 'invalid_gtin', neededSlots: [] };
  }

  const needsFilePath = options.collectionNeedsFilePath ?? getIntakeCollectionNeedsFilePath();
  const namesFilePath = options.barcodeNamesFilePath ?? getIntakeBarcodeNamesFilePath();
  const existingSubmission = findSubmissionByBarcode(barcode);
  if (existingSubmission) {
    const isSubmissionComplete = existingSubmission.requestedSlots.every((slot) =>
      existingSubmission.receivedSlots.includes(slot),
    );
    const ageMs = Date.now() - new Date(existingSubmission.createdAt).getTime();
    const sameVolunteer = existingSubmission.volunteerCode === volunteerCode;
    // Yeniden çekim: bu kaydın fotoğrafları okunmuş ama yetmemiş (teyit listesi). Kayıt,
    // yeniden çekim isteğinden ÖNCE gönderildiyse "zaten toplandı" denmez; eski kayıt terk
    // edilmiş işaretlenir (silinmez) ve yeni fotoğraf istenir. Yeni kayıt bu andan SONRA
    // oluşacağı için döngü olmaz.
    const retakeNeed = findCollectionNeed(needsFilePath, barcode);
    const retakeRequested =
      retakeNeed?.status === 'teyit' &&
      retakeNeed.retakeAfter !== null &&
      new Date(existingSubmission.createdAt).getTime() < new Date(retakeNeed.retakeAfter).getTime();
    const reopenEligible =
      retakeRequested || (!isSubmissionComplete && (sameVolunteer || ageMs >= INTAKE_REOPEN_AFTER_MS));

    if (!reopenEligible) {
      return {
        status: 'duplicate',
        neededSlots: [],
        ...productIdentity(barcode, namesFilePath),
        collectedAt: existingSubmission.createdAt,
        volunteerCode: existingSubmission.volunteerCode,
      };
    }

    // Yarım kalan kayıt 2 saati geçmiş YA DA aynı gönüllü tekrar deniyor —
    // barkod kilidi kalıcı olmasın (bkz. görev onayı, madde 4b). Eski kayıt
    // SİLİNMEZ: "terk edilmiş" işaretlenir, fotoğrafları ve admin panelindeki
    // görünürlüğü korunur; aşağıda yeni bir kayıt için yol açılır.
    abandonSubmission(existingSubmission.id);
  }

  const catalogProduct = getCatalog().byId.get(barcode);
  const verified = currentVerifiedOrNull(barcode);

  // Etiket hattındaki durum (toplama ihtiyaç listesi). Onaylı kayıt varsa
  // bu liste kullanılmaz: onaylı kaydın karşıladığı yüzler aşağıda zaten
  // düşülür ve onay her zaman daha güncel bilgidir.
  if (!verified) {
    const need = findCollectionNeed(needsFilePath, barcode);
    if (need?.status === 'onay_bekliyor') {
      return { status: 'pending_review', neededSlots: [], ...productIdentity(barcode, namesFilePath) };
    }
    if (need?.status === 'teyit') {
      return {
        status: 'missing_fields',
        neededSlots: allSlotsIfAnyNeeded(need.neededSlots),
        ...productIdentity(barcode, namesFilePath),
        needReason: 'teyit',
        note: need.note,
      };
    }
  }

  if (catalogProduct) {
    const neededSlots = allSlotsIfAnyNeeded(
      withoutSlotsCoveredByVerified(neededSlotsFromMissingFields(catalogProduct.missingFields), verified),
    );
    return {
      status: neededSlots.length === 0 ? 'complete' : 'missing_fields',
      neededSlots,
      ...productIdentity(barcode, namesFilePath),
    };
  }

  // OFF'ta yok ama insan onaylı etiket kaydı var (İş 1.5d): yalnız kaydın
  // karşılamadığı bir yüz varsa fotoğraf istenir.
  if (verified) {
    const neededSlots = allSlotsIfAnyNeeded(withoutSlotsCoveredByVerified([...ALL_SLOTS], verified));
    return {
      status: neededSlots.length === 0 ? 'complete' : 'missing_fields',
      neededSlots,
      ...productIdentity(barcode, namesFilePath),
    };
  }

  return { status: 'new', neededSlots: ['front', 'ingredients', 'nutrition'], ...productIdentity(barcode, namesFilePath) };
}

/**
 * Ürünün adı ve markası: katalog, yoksa onaylı kayıt, yoksa doğrulanmamış barkod–ad
 * listesi (nameUnverified). Yalnız gösterim içindir; hiçbir karar bu alanlara dayanmaz.
 */
function productIdentity(
  barcode: string,
  namesFilePath: string,
): { productName: string | null; brand: string | null; nameUnverified?: true } {
  const catalogProduct = getCatalog().byId.get(barcode);
  if (catalogProduct?.name || catalogProduct?.brand) return { productName: catalogProduct.name, brand: catalogProduct.brand };
  const verified = currentVerifiedOrNull(barcode);
  if (verified?.fields.productName || verified?.fields.brand) {
    return { productName: verified.fields.productName, brand: verified.fields.brand };
  }
  const listed = findUnverifiedBarcodeName(namesFilePath, barcode);
  if (listed) return { productName: listed.name, brand: listed.brand, nameUnverified: true };
  return { productName: catalogProduct?.name ?? null, brand: catalogProduct?.brand ?? null };
}

/** Güncel insan onaylı kayıt; depo hazır değilse veya okunamazsa null (lookup düşmez). */
function currentVerifiedOrNull(barcode: string): VerifiedLabelProduct | null {
  if (!isLabelStoreDbReady()) return null;
  try {
    return getCurrentVerified(barcode);
  } catch {
    return null;
  }
}

function hasText(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Onaylı kaydın zaten karşıladığı fotoğraf bölümlerini listeden çıkarır.
 * Yalnız ONAYLI kayda bakılır; aday kayıtlar hiçbir fotoğrafı "gereksiz" yapmaz.
 *   - içindekiler: onaylı içindekiler metni varsa
 *   - besin tablosu: birimi ve Nutri-Score'un zorunlu değerleri (enerji,
 *     şeker, doymuş yağ, tuz) okunmuşsa
 *   - ön yüz: onaylı kayıtta ön yüz FOTOĞRAFI varsa (ürün adı tek başına
 *     fotoğraf kanıtının yerine geçmez — sözleşme incelemesi bulgusu A4)
 */
function withoutSlotsCoveredByVerified(
  slots: IntakePhotoSlot[],
  verified: VerifiedLabelProduct | null,
): IntakePhotoSlot[] {
  // Üretici kataloğundan ya da market sitesi kartından onaylı kayıt da bilgiyi
  // karşılar (proje sahibi kararları 2026-12-21 / 2026-12-22): bu ürünler
  // gönüllüden yeniden istenmez; ambalaj doğrulaması ~%10'luk numuneyle ayrıca
  // yapılır (katalog-numune.mts, market-paket.mts).
  if (!verified) return slots;
  const { fields } = verified;
  const nutrition = fields.nutritionPer100;
  const covered = new Set<IntakePhotoSlot>();

  if (hasText(fields.ingredientsText)) covered.add('ingredients');
  if (
    nutrition &&
    nutrition.basis !== null &&
    [nutrition.energyKcal, nutrition.sugars, nutrition.saturatedFat, nutrition.salt].every((value) => value !== null)
  ) {
    covered.add('nutrition');
  }
  if (verified.photos.some((photo) => photo.slot === 'front')) covered.add('front');

  return slots.filter((slot) => !covered.has(slot));
}
