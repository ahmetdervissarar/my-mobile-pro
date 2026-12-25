import type {
  CatalogAllergenData,
  CatalogCompleteness,
  CatalogNova,
  CatalogNutriScore,
} from '../api/catalogTypes';

export type PriceSource =
  | 'manual_beta'
  | 'beta_reference'
  | 'last_known'
  | 'retailer_scraper'
  | 'online_test_seed';

export type PriceStatus =
  | 'live'
  | 'manual_beta'
  | 'beta_reference'
  | 'last_known'
  | 'internal_test'
  | 'unavailable';
export type PriceConfidenceStatus =
  | 'live'
  | 'recent'
  | 'beta_reference'
  | 'not_found';

export type PriceConfidenceSource =
  | 'live_api'
  | 'seed'
  | 'manual_beta'
  | 'last_known'
  | null;

export interface PriceConfidence {
  status: PriceConfidenceStatus;
  source: PriceConfidenceSource;
  observedAt: string | null;
  isSynthetic: boolean;
}

export type MarketChainCode =
  | 'BIM'
  | 'A101'
  | 'SOK'
  | 'MIGROS'
  | 'CARREFOURSA'
  | 'BIZIM_TOPTAN'
  | 'UNKNOWN';

export type PriceScoreStatus = 'ready' | 'partial' | 'unavailable';

export type PriceScoreConfidence = 'low' | 'medium' | 'high';

export interface PriceScoreResult {
  score: number | null;
  status: PriceScoreStatus;
  confidence: PriceScoreConfidence;
  label: string;
  explanations: string[];
  reference: {
    productPrice: number | null;
    referencePrice: number | null;
    lowestPrice: number | null;
    highestPrice: number | null;
    offerCount: number;
  };
  disclaimer: string;
}

export type HealthScoreStatus = 'ready' | 'partial' | 'unavailable';

export type HealthScoreConfidence = 'low' | 'medium' | 'high';

export type HealthScoreGrade = 'A' | 'B' | 'C' | 'D' | 'E';

export interface HealthScoreResult {
  score: number | null;
  status: HealthScoreStatus;
  confidence: HealthScoreConfidence;
  label: string;
  grade: HealthScoreGrade | null;
  factors: {
    nutriScore: number;
    nova: number;
    trafficLight: number;
    category: number;
  };
  explanations: string[];
  disclaimer: string;
}

export type ContentScoreStatus = 'ready' | 'partial' | 'unavailable';

export type ContentScoreConfidence = 'low' | 'medium' | 'high';

export interface ContentScoreResult {
  score: number | null;
  status: ContentScoreStatus;
  confidence: ContentScoreConfidence;
  label: string;
  factors: {
    ingredientClarity: number;
    additiveRisk: number;
    allergenTransparency: number;
    processingHint: number;
    palmOil: number;
  };
  explanations: string[];
  disclaimer: string;
}

export type SustainabilityCategoryKey =
  | 'plant_based'
  | 'staple_food'
  | 'beverages'
  | 'breakfast'
  | 'baby_food'
  | 'dairy'
  | 'sauces_condiments'
  | 'snacks'
  | 'sweets_chocolate'
  | 'frozen_ready'
  | 'meat'
  | 'unknown';

export type SustainabilityGrade = 'A' | 'B' | 'C' | 'D' | 'E';

export type SustainabilityConfidence = 'low' | 'medium' | 'high';

export interface SustainabilityResult {
  score: number;
  grade: SustainabilityGrade;
  label: string;
  confidence: SustainabilityConfidence;
  categoryKey: SustainabilityCategoryKey;
  categoryBaseScore: number;
  factors: {
    packaging: number;
    processing: number;
    origin: number;
    ecoScoreReference: number;
  };
  explanations: string[];
  disclaimer: string;
}

export type RafScoreComponentKey =
  | 'price'
  | 'health'
  | 'content'
  | 'sustainability';

export type RafScoreConfidence = 'low' | 'medium' | 'high';

export type RafScoreStatus = 'ready' | 'partial' | 'unavailable';

export type RafScoreReasonSeverity =
  | 'positive'
  | 'neutral'
  | 'warning'
  | 'negative';

export type RafScoreReasonCategory =
  | 'price'
  | 'health'
  | 'content'
  | 'allergen'
  | 'sustainability'
  | 'data_quality';

export interface RafScoreReason {
  code: string;
  category: RafScoreReasonCategory;
  severity: RafScoreReasonSeverity;
  params?: Record<string, string | number | boolean | null>;
  message?: string;
}

export interface RafScoreWeights {
  price: number;
  health: number;
  content: number;
  sustainability: number;
}

export interface RafScoreComponent {
  key: RafScoreComponentKey;
  label: string;
  score: number | null;
  weight: number;
  isAvailable: boolean;
}

export interface RafScoreResult {
  score: number | null;
  status: RafScoreStatus;
  confidence: RafScoreConfidence;
  weights: RafScoreWeights;
  components: RafScoreComponent[];
  explanations: string[];
  reasons?: RafScoreReason[];
  disclaimer: string;
}

export interface MarketPriceOption {
  id?: string;
  productName?: string;
  marketName: string;
  price: number;
  currency: string;
  imageUrl?: string | null;
  location?: string;
  sourceUrl?: string;
  updatedAt?: string;
}

export interface Store {
  chainCode: MarketChainCode;
  displayName: string;
  branchName?: string;
  latitude: number;
  longitude: number;
  address?: string;
}

export interface StoreDistance {
  distanceMeters: number;
  distanceText: string;
}

export type PriceFreshnessLabel = 'live' | 'recent' | 'stale' | 'reference';

export type PriceAvailability = 'in_stock' | 'out_of_stock' | 'unknown';

export type PriceMatchType =
  | 'barcode'
  | 'provider_product_id'
  | 'exact_name'
  | 'fuzzy_name'
  | 'category_reference';

export interface EnrichedMarketOffer {
  source?: string;
  marketName?: string;
  chainCode: MarketChainCode;
  displayName: string;
  price: number;
  currency: string;
  unitPrice?: number;
  unit?: string;
  productName?: string;
  barcode?: string;
  productUrl?: string;
  imageUrl?: string | null;
  availability?: PriceAvailability;
  observedAt?: string;
  freshnessLabel?: PriceFreshnessLabel;
  store?: Store;
  distance?: StoreDistance;
  distanceMeters?: number;
  distanceText?: string;
  confidence?: number;
  matchType?: PriceMatchType;
  note?: string;
}

/**
 * Ürün verisinin kaynak sınıfı (ADR-009 §4). Backend kopyası:
 * apps/backend/src/price/productFacts/types.ts — ikisi AYNI değişiklikte
 * güncellenir. Kullanıcıya görünen ad: productFactsSourceLabel.ts.
 * 'manufacturer_catalog': üretici kataloğundan alınmış, ambalajla doğrulanmamış kayıt.
 * 'retailer_listing': market sitesindeki ürün kartından alınmış, ambalajla doğrulanmamış kayıt.
 */
export type ProductFactsSource =
  | 'off'
  | 'rafskoru_verified'
  | 'label_unverified'
  | 'beta_inference'
  | 'manufacturer_catalog'
  | 'retailer_listing';

export type ProductFactsNutriScoreGrade = 'A' | 'B' | 'C' | 'D' | 'E';

export type ProductFactsNovaGroup = 1 | 2 | 3 | 4;

export type ProductFactsTrafficLightValue = 'low' | 'medium' | 'high';

export type ProductFactsMissingField =
  | 'productName'
  | 'imageUrl'
  | 'ingredientsText'
  | 'allergens'
  | 'nutrition'
  | 'nutriScoreGrade'
  | 'novaGroup'
  | 'trafficLight';

export type ProductFactsConfidence = 'low' | 'medium' | 'high';

export type ProductFactsAllergenDataStatus = 'present' | 'unknown';

/** label_statement: insan onaylı etiket / üretici kataloğu kaydındaki alerjen beyanı (backend labelAllergenStatement.ts). */
/** label_food_name: etikette liste yok; alerjen etikette basılı gıda adının kendisi (ör. yumurta), insan onaylı (ADR-011). */
export type ProductFactsAllergenInfoSource = 'off_structured' | 'label_statement' | 'label_food_name' | 'none';

export interface ProductFactsAllergenInfo {
  dataStatus: ProductFactsAllergenDataStatus;
  declaredAllergens: string[];
  traceAllergens: string[];
  source: ProductFactsAllergenInfoSource;
  /**
   * Yalnız etiket beyanında (source 'label_statement'): beyanda listeye
   * çevrilemeyen sözcük kaldı ("un", "vb. çeşitleri", bilinmeyen alerjen adı).
   * Liste eksik olabilir; uygulama "beyan tam okunamadı" der ve "alerjen bilgisi
   * eksik" uyarısını kaldırmaz (alerjen incelemesi B1, 2026-12-22).
   */
  partial?: true;
}

/** Kaynağı alan bazında izlenebilen alanlar (ADR-009 §4, §7a). Backend ile aynı. */
export type ProductFactsFieldKey =
  | 'productName'
  | 'imageUrl'
  | 'ingredientsText'
  | 'allergens'
  | 'nutriScoreGrade'
  | 'novaGroup';

export interface ProductFactsFieldSource {
  source: ProductFactsSource;
  /** O alanın kaynağının gözlem zamanı (ISO); bilinmiyorsa null. */
  observedAt: string | null;
}

export interface ProductFactsTrafficLight {
  sugar?: ProductFactsTrafficLightValue | null;
  salt?: ProductFactsTrafficLightValue | null;
  saturatedFat?: ProductFactsTrafficLightValue | null;
  fat?: ProductFactsTrafficLightValue | null;
}

export interface ProductFacts {
  barcode?: string | null;
  productName?: string | null;
  imageUrl?: string | null;
  nutriScoreGrade?: ProductFactsNutriScoreGrade | null;
  novaGroup?: ProductFactsNovaGroup | null;
  trafficLight?: ProductFactsTrafficLight | null;
  ingredientsText?: string | null;
  /**
   * 'food_name': etikette içindekiler listesi yok; ingredientsText etiketteki gıda
   * adından yazıldı (ADR-011). Ekran bunu açıkça söyler; puana girmez. Yoksa
   * metin basılı bir listeden gelir. Mobil ve backend aynı sözleşme.
   */
  ingredientsOrigin?: 'food_name';
  /**
   * Alerjen kontrolünün taraması gereken içindekiler metni (ADR-009 §12).
   * Yalnız OFF ile insan onaylı etiketin içindekiler metinleri farklıysa
   * doludur ve ikisini birlikte taşır; EKRANDA GÖSTERİLMEZ (ekran
   * ingredientsText'i gösterir). Doluysa risk motoruna bu verilir.
   */
  allergenCheckIngredientsText?: string | null;
  /**
   * Onaylı etiketteki alerjen ve "içerebilir" beyanı, olduğu gibi (backend
   * ile aynı sözleşme). Ekranda gösterilmez; riskInputTextsFromFacts ile
   * alerjen kontrolüne girer.
   */
  allergenStatementText?: string | null;
  additives?: string[];
  allergens?: string[];
  traceAllergens?: string[];
  allergenInfo?: ProductFactsAllergenInfo;
  /**
   * Yerel OFF-TR katalogdan geldiyse zaten sınıflandırılmış (AllergenKey[])
   * alerjen verisi — doluysa ürün sayfası bunu arama/sepetle AYNI
   * birleştirme fonksiyonuyla (evaluateCatalogAllergenDataForProfile)
   * değerlendirir; boşsa eski allergenInfo tabanlı yola düşer.
   */
  catalogAllergenData?: CatalogAllergenData;
  dataSource: ProductFactsSource;
  /**
   * Yalnız kaynağı `dataSource`tan FARKLI olan alanlar için doludur (karışık
   * kaynak). Yoksa bütün alanlar `dataSource`tan gelir.
   */
  fieldSources?: Partial<Record<ProductFactsFieldKey, ProductFactsFieldSource>>;
  /**
   * Ürün puan kapsamı dışındaysa nedeni (ADR-009 §11 alkollü içecek, §14 gıda
   * dışı ürün); yoksa kapsam içi.
   * Yalnız yapılandırılmış veriden gelir (OFF kategorisi veya onaylayanın
   * seçtiği ürün türü); ürün adından çıkarılmaz. Alerjen değerlendirmesini
   * ETKİLEMEZ.
   */
  scoreScopeExclusion?: 'alcoholic_beverage' | 'non_food' | null;
  isComplete: boolean;
  missingFields?: ProductFactsMissingField[];
  verificationNeeded?: boolean;
  verificationReason?: string;
  confidence?: ProductFactsConfidence;
  sourceUrl?: string | null;
  observedAt?: string | null;
  verifiedAt?: string | null;
}

export type ProductPackageUnit = 'ml' | 'l' | 'g' | 'kg' | 'unit';

export type NormalizedPackageUnit = 'ml' | 'g' | 'unit';

export interface ProductPackageSize {
  value: number;
  unit: ProductPackageUnit;
  normalizedValue: number;
  normalizedUnit: NormalizedPackageUnit;
  text?: string;
}

export type ProductGroupConfidence = 'exact' | 'strong' | 'assisted' | 'unknown';

export type ProductGroupSource = 'barcode' | 'name_rule' | 'off_assisted' | 'provider_hint' | 'none';

export interface PriceResult {
  productName: string;
  barcode?: string;
  /**
   * Legacy alternative key. Keep semantics frozen during migration.
   * Examples: milk_1l, kefir_1l, chips_100g.
   */
  productGroupKey?: string;

  /**
   * Canonical product group metadata for the new resolver.
   * Examples: milk, kefir, chips.
   */
  resolvedProductGroupKey?: string | null;
  coarseGroup?: string | null;
  groupConfidence?: ProductGroupConfidence;
  groupSource?: ProductGroupSource;
  packageSize?: ProductPackageSize | null;
  alternativesEligible?: boolean;

  marketName: string;
  price: number | null;
  currency: string;
  imageUrl?: string | null;
  source: PriceSource | null;
  status: PriceStatus;
  updatedAt: string;
  confidence: number;
    priceConfidence?: PriceConfidence;
  overallConfidence?: DataConfidenceResult;
  note?: string;
  distanceText?: string;
  marketPrices?: MarketPriceOption[];
  offers?: EnrichedMarketOffer[];
  bestOffer?: EnrichedMarketOffer;
  priceScore?: PriceScoreResult;
  healthScore?: HealthScoreResult;
  contentScore?: ContentScoreResult;
  sustainability?: SustainabilityResult;
  rafScore?: RafScoreResult;
  productFacts?: ProductFacts;
}

export interface PriceResolveResponse {
  result: PriceResult;
  disclaimer: string;
  triedProviders: string[];
}

export interface PriceQuery {
  barcode?: string;
  productName?: string;
  location?: {
    latitude: number;
    longitude: number;
    accuracyMeters?: number;
  };
}




export type DataConfidenceLevel = 'low' | 'medium' | 'high';

export interface DataConfidenceResult {
  level: DataConfidenceLevel;
  reasons: string[];
}

export type AlternativeCategoryKey =
  | 'plant_based'
  | 'staple_food'
  | 'beverages'
  | 'breakfast'
  | 'baby_food'
  | 'dairy'
  | 'sauces_condiments'
  | 'snacks'
  | 'sweets_chocolate'
  | 'frozen_ready'
  | 'meat'
  | 'unknown';

export interface AlternativeCandidateScores {
  rafScore: number;
  priceScore: number;
  healthScore: number;
  contentScore: number;
  sustainabilityScore?: number;
}

export interface AlternativeCandidateSignals {
  allergens?: string[];
  additives?: string[];
  nutriScoreGrade?: 'A' | 'B' | 'C' | 'D' | 'E';
  novaGroup?: 1 | 2 | 3 | 4;
}

export interface AlternativeCandidate {
  id: string;
  barcode?: string;
  productName: string;
  categoryKey: AlternativeCategoryKey;
  categoryText?: string;
  productGroupKey: string;
  resolvedProductGroupKey?: string | null;
  packageSizeText?: string;
  packageSize?: ProductPackageSize | null;
  marketName: string;
  chainCode: string;
  price: number;
  currency: 'TRY';
  distanceMeters?: number;
  distanceText?: string;
  scores: AlternativeCandidateScores;
  signals?: AlternativeCandidateSignals;
  overallConfidence: DataConfidenceResult;
}

export interface AlternativeRecommendation {
  candidate: AlternativeCandidate;
  rankingScore: number;
  reasonLabel: string;
  rafScoreDelta: number | null;
  priceDelta: number | null;
  priceDeltaText?: string;
  distanceText?: string;
  reasons: string[];
  confidenceLevel: DataConfidenceLevel;
}

export interface AlternativeRecommendationsResponse {
  recommendations: AlternativeRecommendation[];
}

export interface AlternativeRecommendationsQuery {
  categoryKey: AlternativeCategoryKey;
  productGroupKey?: string;
  barcode?: string;
  productName?: string;
  price?: number | null;
  rafScore?: number | null;
  healthScore?: number | null;
  contentScore?: number | null;
  sustainabilityScore?: number | null;
  limit?: number;
}

/**
 * GET /api/price/alternatives/catalog — gerçek katalogdan (11k+ ürün), aynı
 * productGroupKey içinden alternatif önerisi. Yukarıdaki AlternativeRecommendation*
 * (seed-candidates.json, fiyat odaklı) ile AYRI, bağımsız bir sözleşme —
 * bkz. görev onayı: mevcut uç noktaya dokunulmadı.
 */
export interface CatalogAlternativesQuery {
  barcode: string;
  limit?: number;
}

export interface CatalogAlternativesResponse {
  currentProduct: CatalogAlternativeCandidateDto | null;
  candidates: CatalogAlternativeCandidateDto[];
}

export interface CatalogAlternativeCandidateDto {
  productId: string;
  name: string | null;
  brand: string | null;
  quantityText: string | null;
  packageSize: { amount: number; unit: string } | null;
  productGroupKey: string;
  imageUrl: string | null;
  nutriScore: CatalogNutriScore;
  nova: CatalogNova;
  allergenData: CatalogAllergenData;
  completeness: CatalogCompleteness;
  rafScore: RafScoreResult;
  scoreCoverageKey: string;
  scoreCoverageLabel: string;
}
