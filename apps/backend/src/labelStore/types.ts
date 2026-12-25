/**
 * RafSkoru — Etiket okuma deposu tipleri (ADR-009)
 * apps/backend/src/labelStore/types.ts
 *
 * Bu tipler yalnız depo katmanına aittir. ProductFacts sözleşmesine
 * (price/productFacts/types.ts) bağlanmaları AYRI bir iştir (Faz 1, İş 1.2)
 * ve sözleşme incelemesi gerektirir — burada o sözleşmeye dokunulmaz.
 *
 * Temel kural (ADR-009 §3): alanlar etikette GÖRÜNEN metnin aktarımıdır.
 * Okunamayan alan null kalır ve unreadableFields içinde adıyla anılır;
 * hiçbir katman null bir alanı varsayılan bir değerle doldurmaz.
 */

/**
 * Kanıtın nereden geldiği (ADR-009 §8 — izinli kaynaklar).
 *
 * 'manufacturer_catalog': üreticinin yayımladığı ürün kataloğu (ör. PDF).
 * Ambalaj fotoğrafı DEĞİLDİR; "kanıt" kataloğun sayfa görüntüsüdür. Raftaki
 * ambalajla doğrulanmamış sayılır: ürün verisine 'manufacturer_catalog'
 * kaynağıyla girer (asla 'rafskoru_verified' olarak gösterilmez) ve OFF
 * verisiyle birleştirilmez. Gönüllüden yeniden istenmez; ambalaj doğrulaması
 * ~%10'luk numuneyle yapılır (scripts/label-pipeline/katalog-numune.mts).
 */
/*
 * 'retailer_listing': bir market sitesindeki ürün kartından derlenmiş kayıt
 * (proje sahibi kararı 2026-12-22; ilk paket: Sarıyer Market). Ambalaj değildir;
 * kural ve gösterim 'manufacturer_catalog' ile aynıdır: kendi kaynağıyla görünür,
 * OFF verisiyle birleştirilmez, ambalaj doğrulaması ~%10 numuneyle yapılır.
 * RafSkoru bu siteden kendisi veri toplamaz (CLAUDE.md: izinsiz scraping yasak).
 */
export type LabelPhotoSource = 'off_photo' | 'intake' | 'user_app' | 'manufacturer_catalog' | 'retailer_listing';

/** Ambalaj fotoğrafı olmayan, yayımlanmış kaynak (katalog / market sitesi). */
export function isPublishedListingSource(source: LabelPhotoSource): source is 'manufacturer_catalog' | 'retailer_listing' {
  return source === 'manufacturer_catalog' || source === 'retailer_listing';
}

/**
 * Okumayı hangi çalıştırma biçiminin yaptığı (ADR-009 §9).
 * 'pdf_text': değerler katalog PDF'inin metin katmanından makineyle ayrıştırıldı
 * (görsel okuma yok). Böyle iki okuma birbirinden bağımsız değildir.
 * 'listing_text': değerler market sitesi ürün kartının metninden alındı (görsel
 * okuma yok); iki okuma aynı metindir, bağımsız değildir.
 * 'human_entry': bekleyenler ekranında insanın yazdığı değerler (ADR-012). Makine
 * okuması DEĞİLDİR: extractRead/verifyRead içinde bulunamaz, yalnız humanEntry'de durur.
 */
export type LabelReaderKind = 'desktop_session' | 'api' | 'pdf_text' | 'listing_text' | 'human_entry';

/** 'barcode': gönüllünün barkod fotoğrafı; yalnız aidiyet kanıtıdır, hiçbir alanı desteklemez. */
export type LabelPhotoSlot = 'front' | 'ingredients' | 'nutrition' | 'barcode';

/**
 * Barkod–ürün bağının kanıtı. 'volunteer_entry': barkod hiçbir fotoğrafta görülmedi;
 * yalnız gönüllünün telefonda okuttuğu/yazdığı numaraya dayanır (proje sahibi kararı
 * 2026-12-23). Onay ekranında uyarı olarak gösterilir. null: özel bir durum bildirilmedi.
 */
export type LabelBarcodeEvidence = 'volunteer_entry';

/**
 * Nutri-Score hesabının gerektirdiği ürün türü (İş 1.3c). Etiketten OKUNAN bir
 * alan değildir: kullanıcı fotoğraf çekerken beyan eder veya onaylayan belirler.
 * Tür bilinmiyorsa null kalır; ürün adından veya görselden tahmin edilmez.
 */
export type LabelProductKind =
  | 'general'
  | 'beverage'
  | 'water'
  | 'cheese'
  | 'fat_oil_nuts_seeds'
  | 'red_meat'
  | 'not_applicable'
  /** Alkollü içecek: Nutri-Score uygulanmaz ve RafSkoru puanı verilmez (ADR-009 §11). */
  | 'alcoholic_beverage'
  /** Gıda dışı ürün (kozmetik, temizlik vb.): puan ve Nutri-Score verilmez (ADR-009 §14). */
  | 'non_food';

/** Türü kimin belirlediği: fotoğrafı çeken kullanıcı mı, onaylayan mı. */
export type LabelProductKindSource = 'user_declared' | 'approver';

/**
 * Aday kaydın yaşam döngüsü (ADR-009 §3):
 *   awaiting_read → read → agreed | disagreed → approved | rejected
 * approved ve rejected son durumlardır.
 */
export type LabelCandidateStatus = 'awaiting_read' | 'read' | 'agreed' | 'disagreed' | 'approved' | 'rejected';

export interface LabelPhotoRef {
  slot: LabelPhotoSlot;
  /** Dosya yolu veya adres. Depo içeriğe bakmaz; yalnız kanıt göstergesidir. */
  ref: string;
  /** Kaynağın istediği atıf metni (ör. OFF fotoğrafları için CC-BY-SA atfı). */
  attribution: string | null;
}

export interface LabelNutritionPer100 {
  /** Tablonun hangi birime göre yazıldığı; okunamadıysa null. */
  basis: '100g' | '100ml' | null;
  energyKcal: number | null;
  fat: number | null;
  saturatedFat: number | null;
  carbohydrates: number | null;
  sugars: number | null;
  fiber: number | null;
  protein: number | null;
  salt: number | null;
}

export interface LabelFields {
  productName: string | null;
  brand: string | null;
  /** Etikette yazdığı gibi net miktar (ör. "1 L", "500 g"). */
  quantityText: string | null;
  /** İçindekiler listesi, etikette yazdığı gibi (tek istisna: ingredientsOrigin). */
  ingredientsText: string | null;
  /**
   * 'food_name': etikette içindekiler listesi YOK; ingredientsText etikette basılı
   * gıda adından dolduruldu ve onaylayan listenin olmadığını işaretledi (ADR-011).
   * Okumalarda bulunmaz, yalnız onaylı kayıtta olur. Yoksa metin basılı listedir.
   */
  ingredientsOrigin?: 'food_name';
  ingredientsLang: string | null;
  /** Etiketteki alerjen beyanı ifadesi, olduğu gibi (ör. "Süt ürünü içerir."). */
  allergenStatementText: string | null;
  /** Etiketteki eser/çapraz bulaşma ifadesi, olduğu gibi (ör. "Eser miktarda fındık içerebilir."). */
  traceStatementText: string | null;
  nutritionPer100: LabelNutritionPer100 | null;
}

export interface LabelRead {
  reader: LabelReaderKind;
  /** Okumayı yapan model kimliği; bilinmiyorsa null. */
  model: string | null;
  readAt: string;
  fields: LabelFields;
  /** Fotoğrafta bulunup okunamayan alanların adları. */
  unreadableFields: string[];
  /**
   * Okuyucunun onaylayana notu (ör. "değerler bir satır kaymış", "fotoğraf bir
   * web sayfası"). Yalnız onay ekranında gösterilir; hiçbir alana, puana veya
   * alerjen değerlendirmesine girmez. Not yoksa null.
   */
  notes?: string | null;
}

export interface LabelCandidate {
  id: string;
  barcode: string;
  photoSource: LabelPhotoSource;
  photos: LabelPhotoRef[];
  /** Etiketin görüldüğü/fotoğraflandığı an (ISO). Kayıt yazım zamanı DEĞİL. */
  observedAt: string;
  /** Fotoğrafı gönderenin beyan ettiği ürün türü; beyan edilmediyse null. */
  declaredProductKind: LabelProductKind | null;
  /** Barkod fotoğrafta görülmediyse 'volunteer_entry'; yoksa null. */
  barcodeEvidence: LabelBarcodeEvidence | null;
  status: LabelCandidateStatus;
  extractRead: LabelRead | null;
  verifyRead: LabelRead | null;
  /** İki okumanın ayrıştığı alan adları; doğrulama yapılmadıysa null. */
  differingFields: string[] | null;
  /** Bekleyenler ekranında onaylanan elle giriş (reader: 'human_entry', ADR-012); yoksa null. */
  humanEntry: LabelRead | null;
  decidedBy: string | null;
  decidedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * İnsan onaylı etiket kaydı. "Doğrulama kaydı tam" sayılması için gereken üç
 * öğeyi her zaman taşır (ADR-009 §4): observedAt + etiket fotoğrafı + onaylayan.
 */
export interface VerifiedLabelProduct {
  barcode: string;
  /** Barkod başına 1'den başlar; her yeni onay yeni sürümdür. */
  version: number;
  fields: LabelFields;
  observedAt: string;
  photos: LabelPhotoRef[];
  photoSource: LabelPhotoSource;
  candidateId: string;
  /** Nutri-Score için ürün türü; bilinmiyorsa null (o zaman not hesaplanmaz). */
  productKind: LabelProductKind | null;
  productKindSource: LabelProductKindSource | null;
  /**
   * Bekleyenler ekranından onaylanan kayıtta, değeri hiçbir makine okumasında bulunmayan
   * (insanın yazdığı) alanlar (ADR-012). Öbür onaylarda null: kaydedilmedi.
   */
  manualFields: string[] | null;
  approvedBy: string;
  approvedAt: string;
  /** Yerine yeni sürüm geldiyse o an; güncel sürümde null. Eski sürüm silinmez. */
  supersededAt: string | null;
}

export interface CreateCandidateInput {
  barcode: string;
  photoSource: LabelPhotoSource;
  photos: LabelPhotoRef[];
  observedAt: string;
  /** Fotoğrafı gönderenin beyan ettiği ürün türü (isteğe bağlı). */
  declaredProductKind?: LabelProductKind | null;
  barcodeEvidence?: LabelBarcodeEvidence | null;
}

export interface ApproveCandidateInput {
  approvedBy: string;
  /**
   * Onaylayanın düzelttiği alanlar. Verilmezse çıkarım okumasının alanları
   * kullanılır. Çıkarım okuması aday kayıtta değişmeden kalır.
   */
  fields?: LabelFields;
  /**
   * Onaylayanın belirlediği ürün türü. Verilirse kaynağı 'approver' olur
   * (null vermek "bilinmiyor" demektir). Hiç verilmezse adayın beyan ettiği
   * tür 'user_declared' kaynağıyla taşınır.
   */
  productKind?: LabelProductKind | null;
}

export interface RejectCandidateInput {
  rejectedBy: string;
  reason: string;
}

// ── Bekleyen ürünler (ADR-012) ───────────────────────────────────────────

/** Bekleme nedeninin türü; yalnız listede süzmek içindir. */
export type HeldProductKind = 'decision' | 'missing' | 'barcode' | 'new';
export type HeldProductStatus = 'open' | 'approved' | 'closed';

export interface HeldPhoto {
  /** Kalıcı kimlik; fotoğraf bu kimlikle sunulur, istemciden dosya yolu alınmaz. */
  id: string;
  /** null: bu fotoğraf kullanılmaz (türü seçilmemiş ya da başka ürüne ait). */
  slot: LabelPhotoSlot | null;
  ref: string;
  attribution: string | null;
  /** Fotoğrafın çekildiği an (ISO); eklenen fotoğrafta kullanıcının bildirdiği gün. */
  takenAt: string;
  origin: 'batch' | 'uploaded';
}

/** Yarım kalan form, ekrandaki hâliyle (ham metin). Hiçbir değerlendirmeye girmez. */
export interface HeldDraft {
  barcode: string;
  text: Partial<Record<string, string>>;
  nutrition: Partial<Record<string, string>>;
  basis: '' | '100g' | '100ml';
  noNutrition: boolean;
  noIngredientsList: boolean;
  productKind: string;
}

export interface HeldProduct {
  id: string;
  /** İçe alınan kaydın değişmez anahtarı: "<parti>/<barkod>"; elle eklenende "elle/<id>". */
  sourceKey: string;
  /** Gelen numara; onayda düzeltilirse bile burada değişmeden kalır. */
  barcode: string;
  batch: string;
  title: string | null;
  kind: HeldProductKind;
  reason: string;
  needed: string | null;
  photoSource: LabelPhotoSource;
  photos: HeldPhoto[];
  declaredProductKind: LabelProductKind | null;
  barcodeEvidence: LabelBarcodeEvidence | null;
  firstRead: LabelRead | null;
  secondRead: LabelRead | null;
  draft: HeldDraft | null;
  status: HeldProductStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  closeReason: string | null;
  candidateId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CreateHeldProductInput = Pick<
  HeldProduct,
  'sourceKey' | 'barcode' | 'batch' | 'title' | 'kind' | 'reason' | 'needed' | 'photoSource' | 'photos' |
  'declaredProductKind' | 'barcodeEvidence' | 'firstRead' | 'secondRead'
>;

export interface ApproveHeldInput {
  /** Onaylanan (gerekirse düzeltilmiş) barkod. */
  barcode: string;
  approvedBy: string;
  fields: LabelFields;
  productKind: LabelProductKind | null;
}
