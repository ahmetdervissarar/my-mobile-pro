/**
 * RafSkoru — Risk Motoru
 * apps/mobile/src/riskEngine/riskEngine.ts
 *
 * Sorumluluk: Ürün bilgilerine göre risk seviyesi ve uyarı listesi üretmek.
 * Bu dosya saf bir hesaplama katmanıdır — UI'a, API'ye ve fiyat sistemine dokunmaz.
 */

import type { TrafficLightNutrition } from "../types/product";
import type { UserSensitivityProfile } from "../userProfile/userProfileTypes";

// ─── Tipler ───────────────────────────────────────────────────────────────────

/** Desteklenen risk seviyeleri */
export type RiskLevel = "low" | "medium" | "high" | "unknown";

/** Tek bir risk uyarısı */
export interface RiskWarning {
  /** Makine tarafından okunabilir tanımlayıcı */
  code: string;
  /** Kullanıcıya gösterilecek kısa başlık */
  title: string;
  /** Kullanıcıya gösterilecek açıklama metni */
  message: string;
  /** Bu uyarının kendi risk ağırlığı */
  level: RiskLevel;
}

/** evaluateProductRisks fonksiyonunun dönüş değeri */
export interface ProductRiskResult {
  /** Tüm uyarılar birlikte değerlendirilerek hesaplanan genel risk seviyesi */
  overallRisk: RiskLevel;
  /** Tespit edilen uyarıların listesi */
  warnings: RiskWarning[];
  /** Değerlendirme yapılabilmesi için yeterli bilgi var mıydı? */
  isEvaluated: boolean;
}

/**
 * evaluateProductRisks'e aktarılan ürün verisi.
 * Tüm alanlar opsiyoneldir — motor eksik alanlara göre uyarı üretir.
 * Eski çağrılarla geriye dönük uyumludur.
 */
export interface ProductRiskInput {
  /** Ürün adı — grup bazlı ihtiyat kuralları için kullanılır */
  name?: string | null;
  /** Ürünün içindekiler listesi (ham metin) */
  ingredients?: string | null;
  /** Alerjen bilgisi metni (ham string form) */
  allergenInfo?: string | null;
  /** Alerjen listesi (dizi form — product-result ekranından gelir) */
  allergens?: string[];
  /**
   * Yalnız alerjen EŞLEŞMESİ için taranan metin (ör. tanınmayan ya da yalnız
   * "içerebilir" diyen etiket beyanı). Veri varlığı SAYILMAZ: "içindekiler/alerjen
   * bilgisi eksik" uyarılarını kaldırmaz (proje sahibi kararı 2026-12-22: iz, eser,
   * içerir, içerebilir — beyanda geçen her alerjen uyarı üretmeli).
   */
  allergenScanText?: string | null;
  /** Katkı maddesi içerip içermediğini belirten bayrak */
  hasAdditives?: boolean | null;
  /** Katkı maddesi listesi (dizi form — product-result ekranından gelir) */
  additives?: string[];
  /** NOVA grubu (1–4) — gıda işleme düzeyi sınıflandırması */
  novaGroup?: number | null;
  /** Traffic Light besin etiketi — yağ, doymuş yağ, şeker ve tuz düzeyleri */
  trafficLight?: TrafficLightNutrition | null;
  /**
   * Nutri-Score kategorisi (A–E).
   * Kaynak: Hercberg S. et al. (2017). The Nutri-Score: A Five-Colour Nutrition Label.
   * European Journal of Public Health. doi:10.1093/eurpub/ckx028
   * Büyük/küçük harf duyarsız değerlendirilir; null/undefined ise kural çalışmaz.
   */
  nutriScore?: string | null;
  /** Kullanıcı hassasiyet profili — profil bazlı uyarılar için opsiyonel */
  userProfile?: UserSensitivityProfile;
}

/**
 * D5 (device test 30 Eylül): uyarı rengi artık `level`'dan değil, uyarının
 * TÜRÜNDEN gelir — kırmızı yalnız profil çakışmasına ayrılır:
 * - profile_conflict: kullanıcının PROFİLİNDEKİ bir alerjenle gerçek eşleşme
 *   (PROFILE_*_ALLERGEN_MATCH) → kırmızı.
 * - missing_allergen_data: alerjen verisi YOK (fail-closed ilkesi gereği
 *   `level` hâlâ "high" kalır, ama bu bir profil çakışması değildir) → sarı.
 * - general: geri kalan tüm uyarılar (NOVA, Nutri-Score, katkı maddesi,
 *   ürün grubu ihtiyat kuralları, sağlık tercihi notları vb.) → turuncu/nötr,
 *   mevcut `level` (medium/low/unknown) rengiyle.
 */
export type WarningColorKind = "profile_conflict" | "missing_allergen_data" | "general";

const MISSING_ALLERGEN_DATA_CODES = new Set(["MISSING_ALLERGEN_INFO", "PROFILE_ALLERGEN_INFO_MISSING"]);

export function getWarningColorKind(code: string): WarningColorKind {
  if (code.startsWith("PROFILE_") && code.endsWith("_ALLERGEN_MATCH")) {
    return "profile_conflict";
  }
  if (MISSING_ALLERGEN_DATA_CODES.has(code)) {
    return "missing_allergen_data";
  }
  return "general";
}

// ─── Sabitler ─────────────────────────────────────────────────────────────────

/** Risk seviyelerinin sayısal ağırlıkları — genel seviye hesaplamada kullanılır */
const RISK_WEIGHT: Record<RiskLevel, number> = {
  unknown: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/** Uyarı gösterim sırası — listede bulunmayan kodlar en sona düşer */
const PRIORITY_ORDER: string[] = [
  // 1. Profil bazlı uyarılar
  "PROFILE_ALLERGEN_INFO_MISSING",
  "PROFILE_PEANUT_ALLERGEN_MATCH",
  "PROFILE_SOY_ALLERGEN_MATCH",
  "PROFILE_GLUTEN_ALLERGEN_MATCH",
  "PROFILE_MILK_ALLERGEN_MATCH",
  "PROFILE_LACTOSE_ALLERGEN_MATCH",
  "PROFILE_LACTOSE_FREE_CLAIM",
  "PROFILE_TREE_NUTS_ALLERGEN_MATCH",
  "PROFILE_SESAME_ALLERGEN_MATCH",
  "PROFILE_FISH_ALLERGEN_MATCH",
  "PROFILE_SHELLFISH_ALLERGEN_MATCH",
  "PROFILE_EGG_ALLERGEN_MATCH",
  "PROFILE_EGG_PRECAUTION",
  "PROFILE_CROSS_CONTACT_PRECAUTION",
  "PROFILE_BLOOD_SUGAR_PRECAUTION",
  "PROFILE_SODIUM_PRECAUTION",
  "PROFILE_SATURATED_FAT_SENSITIVITY",
  "PROFILE_KIDNEY_SALT_SENSITIVITY",
  "PROFILE_LESS_SUGAR_PREFERENCE",
  "PROFILE_LESS_SALT_PREFERENCE",
  "PROFILE_ULTRA_PROCESSED_PREFERENCE",
  "PROFILE_LESS_ADDITIVES_PREFERENCE",
  "PROFILE_CLEAN_LABEL_PREFERENCE",
  "PROFILE_CHILD_SAFE_SELECTION",
  "PROFILE_TRAFFIC_LIGHT_HIGH_SUGAR",
  "PROFILE_TRAFFIC_LIGHT_HIGH_SALT",

  // 2. Eksik bilgi uyarıları
  "MISSING_INGREDIENTS",
  "MISSING_ALLERGEN_INFO",

  // 3. Yüksek işlenmişlik / katkı / besin etiketi uyarıları
  "NOVA_GROUP_4",
  "NUTRI_SCORE_LOW_CATEGORY",
  "CONTAINS_ADDITIVES",
  "TRAFFIC_LIGHT_HIGH_SATURATED_FAT",

  // 4. Ürün grubu ihtiyat uyarıları
  "PROCESSED_MEAT_PRECAUTION",
  "SWEET_SNACK_ALLERGEN_PRECAUTION",
  "VEGAN_ALLERGEN_PRECAUTION",
];

// ─── Metin Normalleştirme ─────────────────────────────────────────────────────

/**
 * Alerjen içerik eşleştirmesi için metin normalleştirici.
 *
 * Adımlar:
 * 1. Türkçe dotless-ı → i  (NFD bu karakteri ayrıştırmaz; açıkça değiştirilir)
 * 2. Unicode NFD ayrıştırma — Türkçe ş, ç, ğ, ü, ö ve İ gibi karakterleri
 *    temel harf + birleştirici işaret çiftlerine böler.
 *    Örnek: ş → s + \u0327,  İ → I + \u0307,  ğ → g + \u0306
 * 3. Birleştirici işaretleri (U+0300–U+036F) kaldır → temel Latin harfleri kalır.
 * 4. Küçük harfe çevir.
 *
 * Sonuç: "Yer Fıstığı" → "yer fistigi",  "Soya Lesitini" → "soya lesitini"
 */
function normalizeText(text: string): string {
  return text
    .replace(/ı/g, "i")                       // dotless-ı: NFD ile çözülmez
    .normalize("NFD")                          // bileşik karakterleri ayır
    .replace(/[\u0300-\u036f]/g, "")           // birleştirici işaretleri sil
    .toLowerCase();
}

// ─── İçerik Eşleştirme Yardımcısı ────────────────────────────────────────────

/**
 * ingredients, allergenInfo ve allergens dizisini birleştirip
 * verilen anahtar kelimelerden herhangi birinin geçip geçmediğini kontrol eder.
 *
 * Hem kaynak metin hem anahtar kelimeler normalizeText ile işlenir;
 * Türkçe karakter ve büyük/küçük harf farkı göz ardı edilir.
 */
function productContainsAny(product: ProductRiskInput, keywords: string[]): boolean {
  const combined = normalizeText(
    [
      product.ingredients ?? "",
      product.allergenInfo ?? "",
      (product.allergens ?? []).join(" "),
      product.allergenScanText ?? "",
    ].join(" "),
  );

  return keywords.some((kw) => combined.includes(normalizeText(kw)));
}

/**
 * Ürün düzeyinde laktozsuz beyanı var mı (alerjen incelemesi B2). Temkinli:
 *  - içindekiler metni gerekir; "laktozsuz …" ifadesi virgüle kadar çıkarıldıktan
 *    sonra içindekilerde başka süt/laktoz bileşeni kalırsa beyan bileşen düzeyidir
 *    ("laktozsuz tereyağ, süt tozu") → hayır;
 *  - herhangi bir metinde "laktozsuz" dışında "laktoz" sözcüğü geçerse → hayır;
 *  - olumsuzluk ya da çapraz bulaşma bağlamı ("laktozsuz değildir", "aynı hatta") → hayır.
 */
export function hasLactoseFreeClaim(ingredients: string | null | undefined, otherTexts: (string | null | undefined)[] = []): boolean {
  const ing = normalizeText(ingredients ?? "");
  if (!ing.trim()) return false;
  const all = [ing, ...otherTexts.map((t) => normalizeText(t ?? ""))].join(" . ");
  if (!LACTOSE_FREE_CLAIMS.some((claim) => all.includes(normalizeText(claim)))) return false;
  if (LACTOSE_FREE_CANCEL.test(all)) return false;
  // "laktozsuz" / "laktoz icermez" dışındaki her "laktoz" geçişi çelişkidir.
  if (/laktoz(?!suz|\s+icermez)/.test(all) || /(?<![a-z])lactose(?![- ]free)/.test(all)) return false;
  const rest = ing.replace(/(?:laktozsuz|lactose[- ]free)[^,.;()]*/g, " ");
  return !LACTOSE_KEYWORDS.some((kw) => rest.includes(normalizeText(kw)));
}

/** Etiket metninde laktozsuz beyanı var mı (ürün adı dışarıda). */
function productHasLactoseFreeClaim(product: ProductRiskInput): boolean {
  return hasLactoseFreeClaim(product.ingredients, [product.allergenInfo, product.allergenScanText]);
}

/**
 * Yer fıstığı / peanut arama terimleri.
 *
 * "fıstık" tek başına Antep fıstığını da kapsayabilir; bu nedenle
 * "yer fıstığı", "peanut" ve "groundnut" daha güçlü sinyal kabul edilir.
 * Ancak "fıstık ezmesi" ve "fıstık" de listeye dahildir — mesaj ihtiyatlı tutulur.
 */
const PEANUT_KEYWORDS = [
  "peanut",
  "groundnut",
  "yer fıstığı",
  "yer fistigi",
  "yerfıstığı",
  "fıstık ezmesi",
  "fistik ezmesi",
  "fıstık",
  "fistik",
];

/**
 * Soya arama terimleri.
 * Uzun formlar önce aranır; "soy" kısa ama gıda içerik listesinde tekil
 * geçişi soya anlamına taşır.
 */
const SOY_KEYWORDS = [
  "soy lecithin",
  "soya lesitini",
  "soy protein",
  "soya protein",
  "soybean",
  "soya",
  "soy",
];

/**
 * Gluten / buğday arama terimleri.
 * Kaynak: Türk Gıda Kodeksi ve Avrupa Birliği alerjen listesi.
 */
const GLUTEN_KEYWORDS = [
  "buğday",
  "bugday",
  "wheat",
  "gluten",
  "barley",
  "arpa",
  "rye",
  "çavdar",
  "cavdar",
  "malt",
  "spelt",
  "kamut",
  // Yulaf AB/TGK gluten içeren tahıllar listesindedir (2026-12-21). İngilizce "oat"
  // tek başına aranmaz: "goat" (keçi) içinde geçer; yalnız tam biçimler.
  "yulaf",
  // "oats" tek başına aranmaz: "goats" (keçi) içinde geçer.
  "rolled oats",
  "whole oats",
  "oat flakes",
  "oatmeal",
  "oat flour",
  "oat bran",
  "oat fiber",
  "oat fibre",
  "khorasan",
  "siyez",
  "triticale",
  "bulgur",
  "irmik",
  "semolina",
];

/**
 * Süt alerjisi arama terimleri.
 * Laktozu kapsamaz; sadece süt proteini / süt kaynaklı bileşenler.
 */
const MILK_KEYWORDS = [
  "süt proteini",
  "sut proteini",
  "milk protein",
  "peynir altı suyu",
  "whey",
  "casein",
  "caseinate",
  "kazein",
  "dairy",
  "yoğurt",
  "yogurt",
  // Peynir, tereyağı ve kaymak süt ürünüdür (2026-12-22: "peynir" beyanı/içeriği
  // süt eşleşmesi üretmiyordu). "butter" bilerek yok: "cocoa butter" süt değildir.
  "peynir",
  "cheese",
  "tereyağ",
  "kaymak",
  "süt",
  "milk",
  // Laktoz süt alerjenidir (TGK: süt ve süt ürünleri, laktoz dâhil; 2026-12-22).
  "laktoz",
  "lactose",
  "kefir",
];

/**
 * Laktoz hassasiyeti arama terimleri.
 * Açık laktoz beyanı + genel süt/dairy bileşenleri dahildir.
 */
const LACTOSE_KEYWORDS = [
  "laktoz",
  "lactose",
  // Alerjen incelemesi F1 (2026-12-22): "Peynir içerir." beyanı tanınıp "eksik"
  // uyarısını kaldırınca laktoz profili hiç uyarı almıyordu. Temkinli yönde eklendi.
  "peynir",
  "cheese",
  "tereyağ",
  "kaymak",
  "yoğurt",
  "kefir",
  "süt",
  "milk",
  "dairy",
  "whey",
];

/**
 * Etiketteki laktozsuz beyanı (2026-12-22, proje sahibi kararı; alerjen incelemesi B2).
 * Bilgi notudur: laktoz eşleşmesi (kırmızı) KALDIRILMAZ — laktozsuzun kırmızıyı düşürmesi
 * gıda uzmanı teyidine bağlıdır. Yalnız içindekiler,
 * alerjen beyanı ve taranan beyan metninde aranır; ürün adına bakılmaz.
 * Süt alerjisini ETKİLEMEZ: laktozsuz süt yine süttür.
 */
const LACTOSE_FREE_CLAIMS = ["laktozsuz", "laktoz icermez", "lactose free", "lactose-free"];
/** Laktozsuz beyanını geçersiz kılan bağlam: olumsuzluk ya da çapraz bulaşma cümlesi. */
const LACTOSE_FREE_CANCEL = /laktozsuz (?:degil|olmayan)|(?:ayni|ortak) (?:hat|tesis|uretim)|hatlarinda|tesiste/;

/**
 * Ağaç yemişleri (tree nuts) arama terimleri.
 * Yer fıstığı (peanut/groundnut) bu listeye dahil değildir; ayrı kural kapsar.
 */
const TREE_NUTS_KEYWORDS = [
  "fındık ezmesi",
  "hazelnut butter",
  "almond butter",
  "fındık",
  // Ünsüz yumuşaması: "fındığı" (alerjen incelemesi B1, 2026-12-22).
  "fındığ",
  "hazelnut",
  "badem",
  "almond",
  "ceviz",
  "walnut",
  "kaju",
  "cashew",
  "antep fıstığı",
  "pistachio",
  "pecan",
  "macadamia",
  // Etiketlerdeki toplu adlar (2026-12-22): "sert kabuklu meyve(ler)", "kabuklu yemiş(ler)".
  "sert kabuklu",
  "kabuklu yemiş",
];

/** Susam / sesame arama terimleri. */
const SESAME_KEYWORDS = [
  "tahini",
  "tahin",
  "susam",
  "sesame",
];

/** Balık alerjisi arama terimleri. */
const FISH_KEYWORDS = [
  "ton balığı",
  "tuna",
  "somon",
  "salmon",
  "hamsi",
  "anchovy",
  "sardalya",
  "sardine",
  "levrek",
  "sea bass",
  "balık",
  // "balığı" (ünsüz yumuşaması; alerjen incelemesi B1, 2026-12-22).
  "balığ",
  "fish",
];

/**
 * Yumurta alerjisi arama terimleri.
 * Bilinen güvenli yönde yanlış pozitif riskleri: "yumurtasız" (olumsuzluk eki
 * içerir ama normalizeText alt dizeyi yine de bulur — kasıtlı olarak ihtiyat
 * yönünde tutulur, "yumurta yok" bilgisini bastırmayız); "albumin" süt
 * kaynaklı da olabilir (laktalbümin) ama biz yine de dikkat uyarısı veririz;
 * "eggplant" (patlıcan) İngilizce'de "egg" alt dizesini içerir — İngilizce
 * ürün adı/ingredients metninde nadir de olsa yanlış eşleşme riski taşır.
 * Üçü de GÜVENLİ yönde (fazladan uyarı, kaçırılan uyarı değil) olduğundan
 * listeden çıkarılmadı.
 */
const EGG_KEYWORDS = [
  "yumurta",
  "egg",
  "albümin",
  "albumin",
];

/** Kabuklu deniz ürünleri alerjisi arama terimleri. */
const SHELLFISH_KEYWORDS = [
  "kabuklu deniz ürünü",
  // Çoğul biçim ("ürünleri") tekil anahtarı alt dizge olarak içermez (2026-12-22).
  "kabuklu deniz ürün",
  // Alerjen incelemesi B1 (2026-12-22): beyanda geçen diğer biçimler. Yumuşakçalar
  // ayrı profil anahtarı olmadığından temkinli yönde kabuklu deniz ürünü sayılır.
  "kabuklu deniz hayvan",
  "kabuklular",
  "yumuşakça",
  "shellfish",
  "karides",
  "shrimp",
  "prawn",
  "yengeç",
  "crab",
  "istakoz",
  "lobster",
  "midye",
  "mussel",
  "istiridye",
  "oyster",
  "ahtapot",
  "squid",
  "kalamar",
];

// ─── Yardımcı Fonksiyonlar ────────────────────────────────────────────────────

/**
 * Profil bazlı uyarı varsa gereksiz hale gelen genel uyarıları listeden çıkarır.
 * Orijinal diziyi değiştirmez; yeni dizi döner.
 *
 * Mevcut kural:
 * - PROFILE_ALLERGEN_INFO_MISSING varsa MISSING_ALLERGEN_INFO gösterilmez.
 */
function suppressRedundantWarnings(warnings: RiskWarning[]): RiskWarning[] {
  const codes = new Set(warnings.map((w) => w.code));

  const suppress = new Set<string>();

  if (codes.has("PROFILE_ALLERGEN_INFO_MISSING")) {
    suppress.add("MISSING_ALLERGEN_INFO");
  }

  if (suppress.size === 0) return warnings;
  return warnings.filter((w) => !suppress.has(w.code));
}

/**
 * Uyarıları PRIORITY_ORDER'a göre sıralar.
 * Listede bulunmayan kodlar sıranın en sonuna eklenir.
 * Orijinal diziyi değiştirmez; yeni dizi döner.
 */
function sortWarningsByPriority(warnings: RiskWarning[]): RiskWarning[] {
  return [...warnings].sort((a, b) => {
    const indexA = PRIORITY_ORDER.indexOf(a.code);
    const indexB = PRIORITY_ORDER.indexOf(b.code);
    const rankA = indexA === -1 ? PRIORITY_ORDER.length : indexA;
    const rankB = indexB === -1 ? PRIORITY_ORDER.length : indexB;
    return rankA - rankB;
  });
}

/**
 * Uyarı listesindeki en yüksek ağırlıklı seviyeyi döndürür.
 * Hiç uyarı yoksa "low" döner.
 */
function resolveOverallRisk(warnings: RiskWarning[]): RiskLevel {
  if (warnings.length === 0) return "low";
  return warnings.reduce<RiskLevel>((highest, warning) => {
    return RISK_WEIGHT[warning.level] > RISK_WEIGHT[highest]
      ? warning.level
      : highest;
  }, "low");
}

// ─── Ana Fonksiyon ────────────────────────────────────────────────────────────

export function evaluateProductRisks(product: ProductRiskInput): ProductRiskResult {
  const warnings: RiskWarning[] = [];

  // ── Kural 1: İçindekiler bilgisi eksikse ──────────────────────────────────
  const hasIngredients =
    typeof product.ingredients === "string" &&
    product.ingredients.trim().length > 0;

  if (!hasIngredients) {
    warnings.push({
      code: "MISSING_INGREDIENTS",
      title: "İçindekiler bilgisi eksik",
      message: "İçindekiler bilgisi bulunamadı.",
      level: "medium",
    });
  }

  // ── Kural 2: Alerjen bilgisi eksikse ─────────────────────────────────────
  const hasAllergenInfo =
    (typeof product.allergenInfo === "string" && product.allergenInfo.trim().length > 0) ||
    ((product.allergens ?? []).length > 0);

  if (!hasAllergenInfo) {
    warnings.push({
      code: "MISSING_ALLERGEN_INFO",
      title: "Alerjen bilgisi eksik",
      message: "Alerjen bilgisi eksik. Ambalaj kontrol edilmeli.",
      level: "high",
    });
  }

  // ── Kural 3: Katkı maddesi varsa ─────────────────────────────────────────
  const containsAdditives =
    product.hasAdditives === true ||
    ((product.additives ?? []).length > 0);

  if (containsAdditives) {
    warnings.push({
      code: "CONTAINS_ADDITIVES",
      title: "Katkı maddesi içeriyor olabilir",
      message: "Katkı maddesi içeriyor olabilir.",
      level: "medium",
    });
  }

  // ── Kural 4: NOVA grubu 4 ise ─────────────────────────────────────────────
  // D5 (device test 30 Eylül): bu genel/profilden bağımsız uyarı "high"
  // (kırmızı) idi; kırmızı yalnız profil çakışmasına ayrılmalı. Metin
  // düzeyi "medium" olarak KALIR (severity değişmedi), yalnızca renk
  // eşlemesi warning'in TÜRÜNE göre ayrıca hesaplanır (bkz. getWarningColorKind).
  if (product.novaGroup === 4) {
    warnings.push({
      code: "NOVA_GROUP_4",
      title: "Ultra işlenmiş ürün",
      message: "Ultra işlenmiş ürün olabilir.",
      level: "medium",
    });
  }

  // ── Kural 4b: Nutri-Score D veya E ise ───────────────────────────────────
  // Kaynak: Hercberg S. et al. (2017) — D ve E kategorileri besleyici değeri
  // düşük ürünleri temsil eder. Bu uyarı tıbbi hüküm niteliği taşımaz.
  const nutriScoreNorm = (product.nutriScore ?? "").trim().toUpperCase();
  if (nutriScoreNorm === "D" || nutriScoreNorm === "E") {
    warnings.push({
      code: "NUTRI_SCORE_LOW_CATEGORY",
      title: "Nutri-Score kategorisi dikkat gerektiriyor",
      message:
        "Nutri-Score bilgisine göre bu ürün D/E kategorisinde görünüyor. " +
        "Bu sonuç tek başına sağlık kararı yerine geçmez; porsiyon, içerik ve " +
        "diğer besin etiketi bilgileriyle birlikte değerlendirilmelidir.",
      level: "medium",
    });
  }

  // ── Ürün grubu ihtiyat kuralları (ürün adına göre) ────────────────────────
  const nameLower = (product.name ?? "").toLowerCase();

  const PROCESSED_MEAT_KEYWORDS = [
    "salam", "sosis", "sucuk", "jambon",
    "füme", "pastırma", "parizer", "şarküteri",
  ];
  const SWEET_SNACK_KEYWORDS = [
    "çikolata", "cikolata", "gofret", "bisküvi",
    "biskuvi", "kek", "krema", "bar", "kakaolu",
  ];
  const VEGAN_KEYWORDS = [
    "vegan", "bitkisel", "plant-based",
    "bitkisel süt", "vegan peynir", "vegan burger",
  ];

  const isProcessedMeat = PROCESSED_MEAT_KEYWORDS.some((kw) => nameLower.includes(kw));
  const isSweetSnack = SWEET_SNACK_KEYWORDS.some((kw) => nameLower.includes(kw));
  const isVegan = VEGAN_KEYWORDS.some((kw) => nameLower.includes(kw));

  // ── Kural 5: İşlenmiş et / şarküteri ─────────────────────────────────────
  if (isProcessedMeat) {
    warnings.push({
      code: "PROCESSED_MEAT_PRECAUTION",
      title: "İşlenmiş et / şarküteri uyarısı",
      message:
        "Bu ürün işlenmiş et veya şarküteri grubunda olabilir. Alerjen, katkı maddesi ve çapraz bulaşma beyanları ambalaj üzerinden dikkatle kontrol edilmelidir.",
      level: "medium",
    });
  }

  // ── Kural 6: Tatlı / çikolatalı / kremalı ürün ───────────────────────────
  if (isSweetSnack) {
    warnings.push({
      code: "SWEET_SNACK_ALLERGEN_PRECAUTION",
      title: "Tatlı / atıştırmalık alerjen uyarısı",
      message:
        "Bu ürün süt, fındık/fıstık, soya, gluten veya benzeri alerjenlerle ilişkili olabilir. Alerjisi veya hassasiyeti olan kullanıcılar içerik ve alerjen beyanını kontrol etmelidir.",
      level: "medium",
    });
  }

  // ── Kural 7: Vegan / bitkisel alternatif ─────────────────────────────────
  if (isVegan) {
    warnings.push({
      code: "VEGAN_ALLERGEN_PRECAUTION",
      title: "Vegan / bitkisel ürün uyarısı",
      message:
        "Vegan veya bitkisel ibaresi ürünün alerjensiz olduğu anlamına gelmez. Çapraz bulaşma ve alerjen beyanları kontrol edilmelidir.",
      level: "medium",
    });
  }

  // ── Traffic Light genel besin etiketi kuralları ───────────────────────────
  if (product.trafficLight?.saturatedFat.level === "high") {
    warnings.push({
      code: "TRAFFIC_LIGHT_HIGH_SATURATED_FAT",
      title: "Doymuş yağ seviyesi yüksek",
      message:
        "Traffic Light besin etiketine göre bu üründe doymuş yağ seviyesi yüksek görünüyor. Porsiyon miktarı ve besin değerleri dikkatle kontrol edilmelidir.",
      level: "medium",
    });
  }

  // ── Profil bazlı ihtiyat kuralları ───────────────────────────────────────
  const profile = product.userProfile;

  if (profile) {
    const hasAllergenProfile = profile.allergens.length > 0;

    // ── Profil Kural A1: Alerjen profili var + içerik/alerjen bilgisi eksik ──
    if (hasAllergenProfile && !hasIngredients && !hasAllergenInfo) {
      warnings.push({
        code: "PROFILE_ALLERGEN_INFO_MISSING",
        title: "Alerjen bilgisi kontrol edilmeli",
        message:
          "Profilinizde alerjen hassasiyeti tanımlı. Bu üründe içerik veya alerjen bilgisi eksik olduğu için ambalaj üzerindeki alerjen ve çapraz bulaşma beyanları kontrol edilmelidir.",
        level: "medium",
      });
    }

    // ── Profil Kural A2: Fıstık alerjisi + içerikte fıstık/peanut beyanı ────
    // ingredients, allergenInfo ve allergens dizisi normalizeText ile birlikte taranır.
    // "fıstık" tek başına Antep fıstığını da kapsayabileceğinden mesaj ihtiyatlı tutulmuştur.
    if (
      profile.allergens.includes("peanut") &&
      productContainsAny(product, PEANUT_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_PEANUT_ALLERGEN_MATCH",
        title: "Fıstık alerjisi için yüksek dikkat",
        message:
          "Bu üründe fıstık/yer fıstığı ile ilişkili içerik veya alerjen beyanı bulunuyor. " +
          "Profilinizde fıstık alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A3: Soya alerjisi + içerikte soya beyanı ────────────────
    if (
      profile.allergens.includes("soy") &&
      productContainsAny(product, SOY_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_SOY_ALLERGEN_MATCH",
        title: "Soya alerjisi için yüksek dikkat",
        message:
          "Bu üründe soya ile ilişkili içerik veya alerjen beyanı bulunuyor. " +
          "Profilinizde soya alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A4: Gluten/buğday hassasiyeti + içerikte gluten beyanı ──
    if (
      profile.allergens.includes("gluten_wheat") &&
      productContainsAny(product, GLUTEN_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_GLUTEN_ALLERGEN_MATCH",
        title: "Gluten / buğday hassasiyeti için yüksek dikkat",
        message:
          "Bu üründe gluten veya buğday ile ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde gluten/buğday hassasiyeti tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A5: Süt alerjisi + içerikte süt/kazein/whey beyanı ──────
    if (
      profile.allergens.includes("milk") &&
      productContainsAny(product, MILK_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_MILK_ALLERGEN_MATCH",
        title: "Süt alerjisi için yüksek dikkat",
        message:
          "Bu üründe süt veya süt bileşenleriyle ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde süt alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A6: Laktoz hassasiyeti + içerikte laktoz/süt beyanı ─────
    if (
      profile.allergens.includes("lactose") &&
      productContainsAny(product, LACTOSE_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_LACTOSE_ALLERGEN_MATCH",
        title: "Laktoz hassasiyeti için dikkat",
        message:
          "Bu üründe laktoz veya süt bileşenleriyle ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde laktoz hassasiyeti tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; porsiyon ve içerik bilgisiyle birlikte değerlendirilmelidir.",
        level: "medium",
      });
      // Profil Kural A6b (2026-12-22): etiket laktozsuz beyan ediyorsa ek bilgi notu.
      // Kırmızı uyarı yerinde kalır (alerjen incelemesi B2 / M1; gıda uzmanı teyidi bekliyor).
      if (productHasLactoseFreeClaim(product)) {
        warnings.push({
          code: "PROFILE_LACTOSE_FREE_CLAIM",
          title: "Laktozsuz beyanı",
          message:
            "Ürün etiketinde laktozsuz olduğu beyan ediliyor. Laktozsuz ürünlerde de az miktarda " +
            "laktoz kalabilir; hassasiyetiniz yüksekse etiketi kontrol edin, gerekirse uzmana danışın.",
          level: "low",
        });
      }
    }

    // ── Profil Kural A7: Ağaç yemişleri hassasiyeti + içerikte fındık/nut beyanı ─
    if (
      profile.allergens.includes("tree_nuts") &&
      productContainsAny(product, TREE_NUTS_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_TREE_NUTS_ALLERGEN_MATCH",
        title: "Ağaç yemişleri hassasiyeti için yüksek dikkat",
        message:
          "Bu üründe fındık, badem, ceviz veya diğer ağaç yemişleriyle ilişkili " +
          "içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde ağaç yemişleri hassasiyeti tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A8: Susam alerjisi + içerikte susam/tahin beyanı ─────────
    if (
      profile.allergens.includes("sesame") &&
      productContainsAny(product, SESAME_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_SESAME_ALLERGEN_MATCH",
        title: "Susam alerjisi için yüksek dikkat",
        message:
          "Bu üründe susam veya susam bileşenleriyle ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde susam alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A9: Balık alerjisi + içerikte balık beyanı ──────────────
    if (
      profile.allergens.includes("fish") &&
      productContainsAny(product, FISH_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_FISH_ALLERGEN_MATCH",
        title: "Balık alerjisi için yüksek dikkat",
        message:
          "Bu üründe balık veya balık bileşenleriyle ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde balık alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A10: Kabuklu deniz ürünleri alerjisi + içerikte beyan ────
    if (
      profile.allergens.includes("shellfish") &&
      productContainsAny(product, SHELLFISH_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_SHELLFISH_ALLERGEN_MATCH",
        title: "Kabuklu deniz ürünleri alerjisi için yüksek dikkat",
        message:
          "Bu üründe karides, yengeç, midye veya diğer kabuklu deniz ürünleriyle ilişkili " +
          "içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde kabuklu deniz ürünleri alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A11: Yumurta alerjisi + içerikte yumurta beyanı ─────────
    if (
      profile.allergens.includes("egg") &&
      productContainsAny(product, EGG_KEYWORDS)
    ) {
      warnings.push({
        code: "PROFILE_EGG_ALLERGEN_MATCH",
        title: "Yumurta alerjisi için yüksek dikkat",
        message:
          "Bu üründe yumurta veya yumurta bileşenleriyle ilişkili içerik ya da alerjen beyanı bulunuyor. " +
          "Profilinizde yumurta alerjisi tanımlı olduğu için ürünü tüketmeden önce " +
          "ambalajdaki içerik ve alerjen beyanını dikkatle kontrol etmeniz önerilir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz; son karar için uzman görüşü alınmalıdır.",
        level: "high",
      });
    }

    // ── Profil Kural A4: Yumurta hassasiyeti + riskli ürün kategorisi ────────
    if (
      profile.allergens.includes("egg") &&
      (isProcessedMeat || isSweetSnack || isVegan)
    ) {
      warnings.push({
        code: "PROFILE_EGG_PRECAUTION",
        title: "Yumurta hassasiyeti için dikkat",
        message:
          "Profilinizde yumurta hassasiyeti tanımlı. Bu ürün grubunda yardımcı bileşenler, katkılar veya çapraz bulaşma ihtimali olabileceğinden ambalaj bilgileri dikkatle kontrol edilmelidir.",
        level: "medium",
      });
    }

    // ── Profil Kural A12: Alerjen profili + ultra işlenmiş ürün (NOVA 4) ─────
    // Proje sahibi kararı (2026-12-22): çok işlenmiş ürünlerde üretim hattında
    // çapraz bulaşma olabileceği GENEL bir ihtiyat notu olarak söylenir.
    // Belirli bir alerjen iddiası DEĞİLDİR ve alerjen kararına girmez: alerjen
    // kutusunu, "içerir"/"içerebilir" listelerini ve eşleşmeleri değiştirmez
    // (CLAUDE.md ilke 3: alerjen kararında tahmin yok). NOVA yalnız yapılandırılmış
    // veriden (OFF) gelir; ürün adından çıkarılan NOVA ProductFacts'a girmez.
    // Profildeki alerjenlerin HEPSİ zaten eşleştiyse gösterilmez (kırmızı uyarılar
    // onu söylüyor); eşleşmeyen en az biri varsa gösterilir (alerjen incelemesi
    // 2026-12-22: süt eşleşmesi fıstık için notu bastırmamalı).
    const MATCH_CODE_BY_PROFILE_ALLERGEN: Record<string, string> = {
      peanut: "PROFILE_PEANUT_ALLERGEN_MATCH",
      soy: "PROFILE_SOY_ALLERGEN_MATCH",
      gluten_wheat: "PROFILE_GLUTEN_ALLERGEN_MATCH",
      milk: "PROFILE_MILK_ALLERGEN_MATCH",
      lactose: "PROFILE_LACTOSE_ALLERGEN_MATCH",
      tree_nuts: "PROFILE_TREE_NUTS_ALLERGEN_MATCH",
      sesame: "PROFILE_SESAME_ALLERGEN_MATCH",
      fish: "PROFILE_FISH_ALLERGEN_MATCH",
      shellfish: "PROFILE_SHELLFISH_ALLERGEN_MATCH",
      egg: "PROFILE_EGG_ALLERGEN_MATCH",
    };
    const hasUnmatchedProfileAllergen = profile.allergens.some(
      (key) => !warnings.some((w) => w.code === MATCH_CODE_BY_PROFILE_ALLERGEN[key]),
    );
    if (hasAllergenProfile && product.novaGroup === 4 && hasUnmatchedProfileAllergen) {
      warnings.push({
        code: "PROFILE_CROSS_CONTACT_PRECAUTION",
        title: "Çapraz bulaşma ihtimali (genel not)",
        message:
          "Çok işlenmiş ürünler genellikle başka alerjenlerin de işlendiği hatlarda üretilir. " +
          "Profilinizdeki alerjenler için ambalajdaki \"içerebilir\" (iz) beyanını kontrol edin; " +
          "emin değilseniz uzmana danışın.",
        level: "medium",
      });
    }

    // ── Profil Kural B1: Kan şekeri hassasiyeti + tatlı/şekerli ürün ─────────
    if (
      profile.chronicSensitivities.includes("blood_sugar_diabetes") &&
      isSweetSnack
    ) {
      warnings.push({
        code: "PROFILE_BLOOD_SUGAR_PRECAUTION",
        title: "Kan şekeri hassasiyeti için dikkat",
        message:
          "Profilinizde kan şekeri hassasiyeti tanımlı. Bu ürün şeker içeriği açısından dikkatle değerlendirilmelidir; besin değerleri ve porsiyon bilgisi kontrol edilmelidir.",
        level: "medium",
      });
    }

    // ── Profil Kural B2: Sodyum hassasiyeti + işlenmiş et ────────────────────
    if (
      profile.chronicSensitivities.includes("hypertension_sodium") &&
      isProcessedMeat
    ) {
      warnings.push({
        code: "PROFILE_SODIUM_PRECAUTION",
        title: "Sodyum hassasiyeti için dikkat",
        message:
          "Profilinizde sodyum hassasiyeti tanımlı. Bu ürün grubunda tuz/sodyum içeriği yüksek olabileceğinden besin etiketi kontrol edilmelidir.",
        level: "medium",
      });
    }

    // ── Profil Kural B3: Kolesterol/doymuş yağ veya kalp-damar hassasiyeti ───
    if (
      (
        profile.chronicSensitivities.includes("cholesterol_saturated_fat") ||
        profile.chronicSensitivities.includes("cardiovascular")
      ) &&
      product.trafficLight?.saturatedFat.level === "high"
    ) {
      warnings.push({
        code: "PROFILE_SATURATED_FAT_SENSITIVITY",
        title: "Doymuş yağ hassasiyeti için dikkat",
        message:
          "Profilinizde kolesterol/doymuş yağ veya kalp-damar hassasiyeti tanımlı. " +
          "Traffic Light besin etiketine göre bu üründe doymuş yağ seviyesi yüksek görünüyor. " +
          "Porsiyon ve besin değerleri dikkatle kontrol edilmelidir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz.",
        level: "medium",
      });
    }

    // ── Profil Kural C1: Daha az şeker tercihi + tatlı/şekerli ürün ──────────
    if (
      profile.healthPreferences.includes("less_sugar") &&
      isSweetSnack
    ) {
      warnings.push({
        code: "PROFILE_LESS_SUGAR_PREFERENCE",
        title: "Daha az şeker tercihinize dikkat",
        message:
          "Profilinizde daha az şeker tercihi tanımlı. Bu ürünün şeker ve porsiyon bilgisi kontrol edilmelidir.",
        level: "low",
      });
    }

    // ── Profil Kural C2: Ultra işlenmiş ürün tercihi + NOVA 4 ────────────────
    if (
      profile.healthPreferences.includes("less_ultra_processed") &&
      product.novaGroup === 4
    ) {
      warnings.push({
        code: "PROFILE_ULTRA_PROCESSED_PREFERENCE",
        title: "Ultra işlenmiş ürün tercihinize dikkat",
        message:
          "Profilinizde daha az ultra işlenmiş ürün tercihi tanımlı. Bu ürün işlenmişlik düzeyi açısından dikkatle değerlendirilmelidir.",
        level: "low",
      });
    }

    // ── Profil Kural C3: Daha az katkı maddesi tercihi + katkı maddesi var ───
    if (
      profile.healthPreferences.includes("less_additives") &&
      containsAdditives
    ) {
      warnings.push({
        code: "PROFILE_LESS_ADDITIVES_PREFERENCE",
        title: "Daha az katkı maddesi tercihinize dikkat",
        message:
          "Profilinizde daha az katkı maddesi tercihi tanımlı. Bu üründe katkı maddesi beyanı " +
          "bulunduğu için içerik listesi dikkatle incelenmelidir. " +
          "Bu uyarı tek başına sağlık kararı yerine geçmez.",
        level: "low",
      });
    }

    // ── Profil Kural C4: Temiz içerik tercihi + NOVA 4 veya katkı maddesi ────
    if (
      profile.healthPreferences.includes("clean_label") &&
      (product.novaGroup === 4 || containsAdditives)
    ) {
      warnings.push({
        code: "PROFILE_CLEAN_LABEL_PREFERENCE",
        title: "Temiz içerik tercihinize dikkat",
        message:
          "Profilinizde temiz içerik tercihi tanımlı. Bu ürün işlenmişlik düzeyi veya katkı maddesi " +
          "beyanı açısından temiz içerik tercihinizle tam uyumlu olmayabilir. " +
          "İçerik listesi ve işlenmişlik bilgisi birlikte değerlendirilmelidir.",
        level: "low",
      });
    }

    // ── Profil Kural B4: Böbrek hassasiyeti + Traffic Light yüksek tuz ───────
    if (
      profile.chronicSensitivities.includes("kidney_sensitivity") &&
      product.trafficLight?.salt.level === "high"
    ) {
      warnings.push({
        code: "PROFILE_KIDNEY_SALT_SENSITIVITY",
        title: "Böbrek hassasiyeti için tuz uyarısı",
        message:
          "Profilinizde böbrek hassasiyeti tanımlı. " +
          "Traffic Light besin etiketine göre bu üründe tuz seviyesi yüksek görünüyor. " +
          "Porsiyon ve besin değerleri dikkatle kontrol edilmelidir. " +
          "Bu uyarı tıbbi hüküm niteliği taşımaz.",
        level: "medium",
      });
    }

    // ── Profil Kural C5: Daha az tuz tercihi + Traffic Light yüksek tuz ──────
    if (
      profile.healthPreferences.includes("less_salt") &&
      product.trafficLight?.salt.level === "high"
    ) {
      warnings.push({
        code: "PROFILE_LESS_SALT_PREFERENCE",
        title: "Daha az tuz tercihinize dikkat",
        message:
          "Profilinizde daha az tuz tercihi tanımlı. " +
          "Traffic Light besin etiketine göre bu üründe tuz seviyesi yüksek görünüyor. " +
          "Porsiyon ve besin değerleri dikkatle kontrol edilmelidir.",
        level: "low",
      });
    }

    // ── Profil Kural C6: Çocuklar için dikkatli seçim + risk sinyali ─────────
    if (
      profile.healthPreferences.includes("child_safe_selection") &&
      (
        product.novaGroup === 4 ||
        containsAdditives ||
        product.trafficLight?.sugars.level === "high" ||
        product.trafficLight?.salt.level === "high" ||
        product.trafficLight?.saturatedFat.level === "high"
      )
    ) {
      warnings.push({
        code: "PROFILE_CHILD_SAFE_SELECTION",
        title: "Çocuklar için dikkatli seçim uyarısı",
        message:
          "Profilinizde çocuklar için daha dikkatli seçim tercihi tanımlı. " +
          "Bu ürün işlenmişlik düzeyi, katkı maddesi beyanı veya besin etiketi değerleri " +
          "açısından çocuklar için ayrıca değerlendirilmelidir. " +
          "Bu uyarı tek başına sağlık kararı yerine geçmez.",
        level: "medium",
      });
    }

    // ── Profil Kural D1: Traffic Light yüksek şeker + şeker hassasiyeti/tercihi ─
    if (
      product.trafficLight?.sugars.level === "high" &&
      (
        profile.healthPreferences.includes("less_sugar") ||
        profile.chronicSensitivities.includes("blood_sugar_diabetes")
      )
    ) {
      warnings.push({
        code: "PROFILE_TRAFFIC_LIGHT_HIGH_SUGAR",
        title: "Traffic Light şeker seviyesi yüksek",
        message:
          "Traffic Light besin etiketine göre bu üründe şeker seviyesi yüksek görünüyor. Profilinizde şekerle ilgili tercih veya hassasiyet bulunduğu için porsiyon ve besin değerleri dikkatle kontrol edilmelidir.",
        level: "medium",
      });
    }

    // ── Profil Kural D2: Traffic Light yüksek tuz + sodyum hassasiyeti ───────
    if (
      product.trafficLight?.salt.level === "high" &&
      profile.chronicSensitivities.includes("hypertension_sodium")
    ) {
      warnings.push({
        code: "PROFILE_TRAFFIC_LIGHT_HIGH_SALT",
        title: "Traffic Light tuz seviyesi yüksek",
        message:
          "Traffic Light besin etiketine göre bu üründe tuz seviyesi yüksek görünüyor. Profilinizde sodyum hassasiyeti bulunduğu için porsiyon ve besin değerleri dikkatle kontrol edilmelidir.",
        level: "medium",
      });
    }
  }
  // ─────────────────────────────────────────────────────────────────────────

  const overallRisk = resolveOverallRisk(warnings);
  const displayWarnings = sortWarningsByPriority(suppressRedundantWarnings(warnings));

  return {
    overallRisk,
    warnings: displayWarnings,
    isEvaluated: true,
  };
}