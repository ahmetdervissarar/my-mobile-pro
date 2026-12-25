/**
 * RafSkoru — Onaylı etiket → ProductFacts sözleşmesi (ADR-009 §4, §7a)
 * apps/backend/src/price/productFacts/verifiedLabelFacts.smoke.ts
 *
 * Korunan kurallar:
 *   - onaylı kayıt alerjen alanı ÜRETMEZ; birleştirme tabandaki alerjen
 *     alanlarına DOKUNMAZ
 *   - onaylı kayıttaki boş alan tabandaki değeri silmez
 *   - içindekiler çelişkisinde daha yeni tarihli onaylı kayıt geçerlidir ve
 *     çelişki döner
 *   - başka kaynaktan gelen her alan fieldSources içinde anılır
 *   - girdi nesneleri değiştirilmez; farklı barkodlar birleştirilmez
 *   - Nutri-Score yalnız ürün türü, birim ve zorunlu besinler biliniyorsa
 *     hesaplanır; aksi hâlde not üretilmez (tahmin yok)
 *   - etiketten hesaplanan not tabandaki notun yerine geçmez
 */
import assert from 'node:assert/strict';

import type { CatalogAllergenData } from '../../catalog/catalog.js';
import type {
  LabelFields,
  LabelNutritionPer100,
  LabelProductKind,
  LabelProductKindSource,
  VerifiedLabelProduct,
} from '../../labelStore/types.js';
import { productFactsToContentScoreInput } from './adapters.js';
import type { ProductFacts } from './types.js';
import {
  deriveNutriScoreFromLabel,
  ingredientsMentionNonNutritiveSweetener,
  mergeVerifiedLabelIntoFacts,
  productFactsFromVerifiedLabel,
} from './verifiedLabelFacts.js';

const BARCODE = '8691004000022';

const emptyFields: LabelFields = {
  productName: null,
  brand: null,
  quantityText: null,
  ingredientsText: null,
  ingredientsLang: null,
  allergenStatementText: null,
  traceStatementText: null,
  nutritionPer100: null,
};

function verified(
  fields: Partial<LabelFields>,
  extra: { observedAt?: string; kind?: LabelProductKind | null; kindSource?: LabelProductKindSource | null } = {},
): VerifiedLabelProduct {
  const kind = extra.kind ?? null;
  return {
    barcode: BARCODE,
    version: 1,
    fields: { ...emptyFields, ...fields },
    observedAt: extra.observedAt ?? '2026-11-10T09:30:00.000Z',
    photos: [{ slot: 'ingredients', ref: 'photos/x.jpg', attribution: null }],
    photoSource: 'intake',
    candidateId: 'aday-1',
    productKind: kind,
    productKindSource: kind === null ? null : (extra.kindSource ?? 'approver'),
    manualFields: null,
    approvedBy: 'proje-sahibi',
    approvedAt: '2026-11-14T12:00:00.000Z',
    supersededAt: null,
  };
}

/** Bisküvi benzeri katı gıda: genel gıda kurallarıyla E çıkar (olumsuz puan 25). */
const biscuitPer100g: LabelNutritionPer100 = {
  basis: '100g',
  energyKcal: 480,
  fat: 22,
  saturatedFat: 12,
  carbohydrates: 62,
  sugars: 25,
  fiber: null,
  protein: 6,
  salt: 0.8,
};

/** Şekersiz gazlı içecek: tatlandırıcı varsa C, yoksa B. */
const dietDrinkPer100ml: LabelNutritionPer100 = {
  basis: '100ml',
  energyKcal: 1,
  fat: 0,
  saturatedFat: 0,
  carbohydrates: 0,
  sugars: 0,
  fiber: null,
  protein: 0,
  salt: 0.02,
};

const catalogAllergenData: CatalogAllergenData = {
  declared: ['milk'],
  traces: ['tree_nuts'],
  recognizedUnmodeled: [],
  rawUnmapped: [],
  dataStatus: 'present',
  ingredientsEvidence: { text: null, lang: null, source: 'off' },
};

/**
 * İçindekiler onaylı kayıttan alındığında alerjen SINIFLANDIRMASI (beyan, iz,
 * durum) değişmemeli; yalnız kanıt metni onaylı içindekilerle aynı olmalı.
 */
function assertOnlyEvidenceTextChanged(
  facts: ProductFacts,
  base: ProductFacts,
  expectedText: string,
  expectedSource: 'rafskoru_verified' | 'off_and_rafskoru_verified' = 'rafskoru_verified',
): void {
  const before = base.catalogAllergenData!;
  const after = facts.catalogAllergenData!;
  assert.deepEqual(after.declared, before.declared, 'beyan listesi değişmemeli');
  assert.deepEqual(after.traces, before.traces, 'iz listesi değişmemeli');
  assert.deepEqual(after.recognizedUnmodeled, before.recognizedUnmodeled);
  assert.deepEqual(after.rawUnmapped, before.rawUnmapped);
  assert.equal(after.dataStatus, before.dataStatus, 'alerjen veri durumu değişmemeli');
  assert.equal(after.ingredientsEvidence.text, expectedText, 'kanıt metni beklenen metin olmalı');
  assert.equal(after.ingredientsEvidence.source, expectedSource);
}

function offFacts(overrides: Partial<ProductFacts> = {}): ProductFacts {
  return {
    barcode: BARCODE,
    productName: 'Süt',
    imageUrl: null,
    nutriScoreGrade: 'B',
    novaGroup: 1,
    trafficLight: null,
    ingredientsText: null,
    allergens: ['milk'],
    traceAllergens: ['tree_nuts'],
    allergenInfo: { dataStatus: 'present', declaredAllergens: ['milk'], traceAllergens: ['tree_nuts'], source: 'off_structured' },
    catalogAllergenData,
    dataSource: 'off',
    isComplete: false,
    missingFields: ['imageUrl', 'ingredientsText'],
    confidence: 'medium',
    sourceUrl: 'https://world.openfoodfacts.org/product/8691004000022',
    observedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

// ── Yalnız onaylı kayıt: alerjen alanı üretilmez ─────────────────────────
{
  const { facts, nutriScore } = productFactsFromVerifiedLabel(
    verified({
      productName: 'Tam Yağlı Süt',
      ingredientsText: 'Pastörize inek sütü',
      allergenStatementText: 'Gluten içermez.',
      traceStatementText: 'Eser miktarda fındık içerebilir.',
    }),
  );

  assert.equal(facts.dataSource, 'rafskoru_verified');
  assert.equal(facts.barcode, BARCODE);
  assert.equal(facts.productName, 'Tam Yağlı Süt');
  assert.equal(facts.ingredientsText, 'Pastörize inek sütü');
  assert.equal(facts.observedAt, '2026-11-10T09:30:00.000Z', 'etiketin gözlem zamanı taşınmalı');
  assert.equal(facts.verifiedAt, '2026-11-14T12:00:00.000Z');
  assert.equal(facts.fieldSources, undefined, 'tek kaynaklı veride fieldSources olmamalı');

  // Olumsuzluk ("içermez") varsa beyan kesin değildir: alerjen durumu "bilinmiyor"
  // kalır; metin yine de alerjen kontrolüne gider (2026-12-22 esnek okuma).
  assert.deepEqual(facts.allergenInfo, { dataStatus: 'unknown', declaredAllergens: [], traceAllergens: [], source: 'none' });
  assert.equal(facts.allergenStatementText, 'Gluten içermez. Eser miktarda fındık içerebilir.');
  assert.equal(facts.allergens, undefined);
  assert.equal(facts.traceAllergens, undefined);
  assert.equal(facts.catalogAllergenData, undefined);
  assert.ok(facts.missingFields!.includes('allergens'), 'alerjen verisi eksik olarak işaretlenmeli');

  assert.equal(facts.additives, undefined, 'boş katkı listesi "katkısız" anlamına gelirdi; alan hiç olmamalı');
  assert.deepEqual(nutriScore, { status: 'skipped', reason: 'unknown_product_kind' });
  assert.equal(facts.nutriScoreGrade, null, 'ürün türü bilinmeden Nutri-Score üretilmemeli');
  assert.ok(facts.missingFields!.includes('nutriScoreGrade'));
  assert.ok(facts.missingFields!.includes('nutrition'));
  assert.equal(facts.novaGroup, null);
  assert.equal(facts.isComplete, false);
  assert.equal(facts.confidence, 'low', 'besin verisi kullanılamadığında güven düşük kalmalı');
  assert.ok(!facts.missingFields!.includes('ingredientsText'));
  assert.ok(!facts.missingFields!.includes('productName'));
}

// ── Yalnız onaylı kayıt: okunamayan alan eksik kalır ─────────────────────
{
  const { facts } = productFactsFromVerifiedLabel(verified({ productName: 'Tam Yağlı Süt' }));
  assert.equal(facts.ingredientsText, null);
  assert.ok(facts.missingFields!.includes('ingredientsText'));
  assert.equal(facts.confidence, 'low');
}

// ── Nutri-Score: tür + birim + zorunlu besinler tamsa hesaplanır ─────────
{
  const { facts, nutriScore } = productFactsFromVerifiedLabel(
    verified({ productName: 'Bisküvi', ingredientsText: 'Buğday unu, şeker, palm yağı', nutritionPer100: biscuitPer100g }, { kind: 'general' }),
  );

  assert.equal(nutriScore.status, 'derived');
  assert.equal(facts.nutriScoreGrade, 'E');
  if (nutriScore.status === 'derived') {
    assert.equal(nutriScore.derivation.category, 'general');
    assert.equal(nutriScore.derivation.categorySource, 'approver');
    assert.ok(nutriScore.derivation.assumptions.includes('fvl_assumed_0'), 'varsayım görünür kalmalı');
    assert.ok(nutriScore.derivation.assumptions.includes('fiber_assumed_0'), 'okunmayan lif varsayım olarak işaretlenmeli');
  }
  assert.ok(!facts.missingFields!.includes('nutriScoreGrade'));
  assert.ok(!facts.missingFields!.includes('nutrition'));
  assert.ok(facts.missingFields!.includes('novaGroup'), 'NOVA etiketten üretilmez');
  assert.ok(facts.missingFields!.includes('allergens'));
  assert.equal(facts.confidence, 'medium');
  assert.equal(facts.isComplete, false);
}

// ── Nutri-Score: koşul eksikse not üretilmez, neden döner ────────────────
{
  const general = { category: 'general', source: 'approver' } as const;
  const beverage = { category: 'beverage', source: 'approver' } as const;
  const withNutrition = (nutritionPer100: LabelNutritionPer100 | null, ingredientsText: string | null = 'Su') => ({
    ...emptyFields,
    ingredientsText,
    nutritionPer100,
  });

  assert.deepEqual(deriveNutriScoreFromLabel(withNutrition(biscuitPer100g), null), { status: 'skipped', reason: 'unknown_product_kind' });
  assert.deepEqual(deriveNutriScoreFromLabel(withNutrition(null), general), { status: 'skipped', reason: 'no_nutrition' });
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition({ ...biscuitPer100g, basis: null }), general),
    { status: 'skipped', reason: 'basis_unknown' },
    'birimi okunamayan tablo kullanılmamalı',
  );
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition({ ...biscuitPer100g, basis: '100ml' }), general),
    { status: 'skipped', reason: 'basis_mismatch' },
    '100 ml değerleri 100 g gibi puanlanmamalı',
  );
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition({ ...dietDrinkPer100ml, basis: '100g' }), beverage),
    { status: 'skipped', reason: 'basis_mismatch' },
  );
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition({ ...biscuitPer100g, protein: null }), general),
    { status: 'skipped', reason: 'insufficient_nutrients', missing: ['proteins'] },
    'okunamayan zorunlu besin 0 sayılmamalı',
  );
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition(biscuitPer100g), { category: 'not_applicable', source: 'approver' }),
    { status: 'skipped', reason: 'not_applicable' },
  );
  assert.deepEqual(
    deriveNutriScoreFromLabel(withNutrition(dietDrinkPer100ml, null), beverage),
    { status: 'skipped', reason: 'beverage_sweeteners_unknown' },
    'içindekiler okunmadan içecekte tatlandırıcı "yok" varsayılmamalı',
  );
}

// ── Nutri-Score: içecekte tatlandırıcı içindekiler metninden okunur ──────
{
  const beverage = { category: 'beverage', source: 'user_declared' } as const;
  const grade = (ingredientsText: string) => {
    const outcome = deriveNutriScoreFromLabel({ ...emptyFields, ingredientsText, nutritionPer100: dietDrinkPer100ml }, beverage);
    assert.equal(outcome.status, 'derived');
    return outcome.status === 'derived' ? outcome.derivation : null;
  };

  assert.equal(grade('Su, karbondioksit, aroma verici')!.grade, 'B');
  assert.equal(grade('Su, karbondioksit, tatlandırıcılar (aspartam, asesülfam K)')!.grade, 'C');
  assert.equal(grade('Su, karbondioksit, tatlandırıcı (E 955)')!.grade, 'C');
  assert.ok(
    !grade('Su, karbondioksit, aroma verici')!.assumptions.includes('sweeteners_assumed_absent'),
    'tatlandırıcı metinden okunduğunda "yok varsayıldı" işareti olmamalı',
  );
  assert.equal(grade('Su')!.categorySource, 'user_declared');

  for (const text of ['E950', 'e-951', 'E 952', 'SAKARİN', 'sukraloz', 'steviol glikozitler', 'Asesülfam K']) {
    assert.equal(ingredientsMentionNonNutritiveSweetener(text), true, `tatlandırıcı tanınmalı: ${text}`);
  }
  for (const text of ['şeker, sitrik asit (E330)', 'E9500', 'glikoz şurubu', 'tuz']) {
    assert.equal(ingredientsMentionNonNutritiveSweetener(text), false, `tatlandırıcı sanılmamalı: ${text}`);
  }
}

// ── Nutri-Score: su besin tablosu olmadan sınıflanır ─────────────────────
{
  const outcome = deriveNutriScoreFromLabel(emptyFields, { category: 'water', source: 'approver' });
  assert.equal(outcome.status, 'derived');
  assert.equal(outcome.status === 'derived' ? outcome.derivation.grade : null, 'A');
}

// ── Birleştirme: eksik içindekiler tamamlanır, alerjen alanları aynen kalır
{
  const base = offFacts();
  const snapshot = structuredClone(base);
  const { facts, conflicts, nutriScore } = mergeVerifiedLabelIntoFacts(
    base,
    verified({ productName: 'Tam Yağlı Süt 1 L', ingredientsText: 'Pastörize inek sütü' }),
  );

  assert.deepEqual(base, snapshot, 'taban nesnesi değiştirilmemeli');
  assert.deepEqual(conflicts, []);
  assert.equal(nutriScore.status, 'skipped');
  assert.equal(facts.dataSource, 'off', 'taban kaynağı korunmalı');
  assert.equal(facts.ingredientsText, 'Pastörize inek sütü');
  assert.deepEqual(facts.fieldSources, {
    ingredientsText: { source: 'rafskoru_verified', observedAt: '2026-11-10T09:30:00.000Z' },
  });
  assert.equal(facts.productName, 'Süt', 'taban adı varken onaylı ad onun yerine geçmemeli');
  assert.deepEqual(facts.missingFields, ['imageUrl']);
  assert.equal(facts.verifiedAt, '2026-11-14T12:00:00.000Z');
  assert.equal(facts.observedAt, '2026-06-01T00:00:00.000Z', 'tabanın gözlem zamanı korunmalı');

  assert.deepEqual(facts.allergenInfo, base.allergenInfo, 'allergenInfo değişmemeli');
  assert.deepEqual(facts.allergens, base.allergens);
  assert.deepEqual(facts.traceAllergens, base.traceAllergens);
  assertOnlyEvidenceTextChanged(facts, base, 'Pastörize inek sütü');
  assert.equal(facts.catalogAllergenData!.ingredientsEvidence.lang, null, 'dili okunmayan metnin dili uydurulmamalı');
  assert.equal(facts.nutriScoreGrade, 'B');
  assert.equal(facts.novaGroup, 1);
  assert.equal(facts.confidence, 'medium', 'güven birleştirmeyle yükseltilmemeli');
  assert.equal(facts.isComplete, false);
}

// ── Birleştirme: eksik ad tamamlanır ─────────────────────────────────────
{
  const { facts } = mergeVerifiedLabelIntoFacts(
    offFacts({ productName: null, missingFields: ['productName', 'imageUrl', 'ingredientsText'] }),
    verified({ productName: 'Tam Yağlı Süt' }),
  );
  assert.equal(facts.productName, 'Tam Yağlı Süt');
  assert.deepEqual(facts.fieldSources, { productName: { source: 'rafskoru_verified', observedAt: '2026-11-10T09:30:00.000Z' } });
  assert.deepEqual(facts.missingFields, ['imageUrl', 'ingredientsText'], 'onaylı kayıtta olmayan alan eksik kalmalı');
}

// ── Onaylı kayıttaki boş alan tabandaki değeri silmez ────────────────────
{
  const base = offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'] });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(base, verified({}));
  assert.equal(facts.ingredientsText, 'Süt');
  assert.equal(facts.productName, 'Süt');
  assert.equal(facts.nutriScoreGrade, 'B');
  assert.equal(facts.fieldSources, undefined);
  assert.equal(facts.verifiedAt, undefined, 'onaylı kayıttan alan alınmadıysa verifiedAt eklenmemeli');
  assert.deepEqual(conflicts, []);
}

// ── Kanıt metni: dil taşınır; içindekiler tabandan geldiyse dokunulmaz ───
{
  const tr = mergeVerifiedLabelIntoFacts(offFacts(), verified({ ingredientsText: 'Süt', ingredientsLang: 'tr' }));
  assert.equal(tr.facts.catalogAllergenData!.ingredientsEvidence.lang, 'tr');

  const other = mergeVerifiedLabelIntoFacts(offFacts(), verified({ ingredientsText: 'Milk', ingredientsLang: 'en' }));
  assert.equal(other.facts.catalogAllergenData!.ingredientsEvidence.lang, 'other');

  const baseHasIngredients = offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'] });
  const untouched = mergeVerifiedLabelIntoFacts(baseHasIngredients, verified({ productName: 'Başka Ad' }));
  assert.deepEqual(
    untouched.facts.catalogAllergenData,
    baseHasIngredients.catalogAllergenData,
    'içindekiler tabandan geldiyse kanıt metni değişmemeli',
  );

  const noCatalogData = offFacts({ catalogAllergenData: undefined });
  const withoutCatalog = mergeVerifiedLabelIntoFacts(noCatalogData, verified({ ingredientsText: 'Süt' }));
  assert.equal(withoutCatalog.facts.catalogAllergenData, undefined, 'tabanda yoksa alerjen verisi üretilmemeli');
  assert.equal(withoutCatalog.facts.ingredientsText, 'Süt');
}

// ── Aynı içerik (yazım/boşluk farkı) çelişki sayılmaz ────────────────────
{
  const base = offFacts({ ingredientsText: 'pastörize  İNEK sütü.', missingFields: ['imageUrl'] });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(base, verified({ ingredientsText: 'Pastörize inek sütü' }));
  assert.deepEqual(conflicts, []);
  assert.equal(facts.ingredientsText, 'pastörize  İNEK sütü.', 'eşdeğer içerikte taban değeri korunmalı');
  assert.equal(facts.fieldSources, undefined);
}

// ── Çelişki: onaylı kayıt daha yeni → onaylı kayıt geçerli, çelişki döner ─
{
  const base = offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'] });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(base, verified({ ingredientsText: 'Süt, D vitamini' }));
  assert.equal(facts.ingredientsText, 'Süt, D vitamini');
  assert.deepEqual(facts.fieldSources, {
    ingredientsText: { source: 'rafskoru_verified', observedAt: '2026-11-10T09:30:00.000Z' },
  });
  assert.deepEqual(conflicts, [
    {
      field: 'ingredientsText',
      baseValue: 'Süt',
      verifiedValue: 'Süt, D vitamini',
      baseObservedAt: '2026-06-01T00:00:00.000Z',
      verifiedObservedAt: '2026-11-10T09:30:00.000Z',
      winner: 'verified',
    },
  ]);
  // ADR-009 §12: ekranda onaylı metin, alerjen kontrolünde İKİ metin.
  assert.equal(facts.allergenCheckIngredientsText, 'Süt, D vitamini\nSüt');
  assertOnlyEvidenceTextChanged(facts, base, 'Süt, D vitamini\nSüt', 'off_and_rafskoru_verified');
}

// ── Çelişki: taban daha yeni → taban geçerli, çelişki yine döner ─────────
{
  const base = offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'], observedAt: '2026-12-01T00:00:00.000Z' });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(base, verified({ ingredientsText: 'Süt, D vitamini' }));
  assert.equal(facts.ingredientsText, 'Süt');
  assert.equal(facts.fieldSources, undefined);
  assert.equal(facts.verifiedAt, undefined);
  assert.equal(conflicts.length, 1, 'kaybeden taraf onaylı kayıt olsa da çelişki sessiz kalmamalı');
  assert.equal(conflicts[0]!.winner, 'base');
  // Kaybeden onaylı metin de alerjen kontrolünden düşmez (ADR-009 §12).
  assert.equal(facts.allergenCheckIngredientsText, 'Süt\nSüt, D vitamini');
  assertOnlyEvidenceTextChanged(facts, base, 'Süt\nSüt, D vitamini', 'off_and_rafskoru_verified');
}

// ── ADR-009 §12: onaylı metin eksik okunsa bile OFF'taki alerjen kanıttan düşmez ──
{
  const base = offFacts({ ingredientsText: 'Şeker, süt tozu, kakao', missingFields: ['imageUrl'] });
  const { facts } = mergeVerifiedLabelIntoFacts(base, verified({ ingredientsText: 'Şeker, kakao' }));
  assert.equal(facts.ingredientsText, 'Şeker, kakao', 'ekranda daha yeni onaylı metin gösterilmeli');
  assert.ok(facts.allergenCheckIngredientsText!.includes('süt tozu'), 'OFF metnindeki süt alerjen kontrolünde kalmalı');
  assert.ok(facts.catalogAllergenData!.ingredientsEvidence.text!.includes('süt tozu'), 'liste kanıtında da kalmalı');
  assert.deepEqual(facts.catalogAllergenData!.declared, base.catalogAllergenData!.declared, 'sınıflandırma değişmemeli');
  assert.equal(facts.catalogAllergenData!.dataStatus, base.catalogAllergenData!.dataStatus);
}

// ── ADR-009 §12: metinler eşdeğerse veya tek kaynak varsa ek alan üretilmez ──
{
  const same = mergeVerifiedLabelIntoFacts(
    offFacts({ ingredientsText: 'Süt.', missingFields: ['imageUrl'] }),
    verified({ ingredientsText: 'süt' }),
  );
  assert.equal(same.facts.allergenCheckIngredientsText, undefined);
  const fillOnly = mergeVerifiedLabelIntoFacts(offFacts(), verified({ ingredientsText: 'Süt' }));
  assert.equal(fillOnly.facts.allergenCheckIngredientsText, undefined, 'yalnız onaylı metin varsa ek alan gerekmez');
  const verifiedEmpty = mergeVerifiedLabelIntoFacts(offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'] }), verified({}));
  assert.equal(verifiedEmpty.facts.allergenCheckIngredientsText, undefined);
}

// ── Çelişki: tabanın tarihi yok → tarihli onaylı kayıt geçerli ───────────
{
  const base = offFacts({ ingredientsText: 'Süt', missingFields: ['imageUrl'], observedAt: null });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(base, verified({ ingredientsText: 'Süt, D vitamini' }));
  assert.equal(facts.ingredientsText, 'Süt, D vitamini');
  assert.equal(conflicts[0]!.winner, 'verified');
  assert.equal(conflicts[0]!.baseObservedAt, null);
}

// ── Birleştirme: taban notu yoksa etiketten hesaplanan not tamamlar ──────
{
  const base = offFacts({
    productName: 'Bisküvi',
    nutriScoreGrade: null,
    missingFields: ['imageUrl', 'ingredientsText', 'nutrition', 'nutriScoreGrade'],
  });
  const { facts, conflicts, nutriScore } = mergeVerifiedLabelIntoFacts(
    base,
    verified({ ingredientsText: 'Buğday unu, şeker', nutritionPer100: biscuitPer100g }),
    { baseNutriScoreCategory: 'general' },
  );

  assert.deepEqual(conflicts, []);
  assert.equal(facts.nutriScoreGrade, 'E');
  assert.equal(nutriScore.status === 'derived' ? nutriScore.derivation.categorySource : null, 'off_category');
  assert.deepEqual(facts.fieldSources, {
    ingredientsText: { source: 'rafskoru_verified', observedAt: '2026-11-10T09:30:00.000Z' },
    nutriScoreGrade: { source: 'rafskoru_verified', observedAt: '2026-11-10T09:30:00.000Z' },
  });
  assert.deepEqual(facts.missingFields, ['imageUrl']);
  assertOnlyEvidenceTextChanged(facts, base, 'Buğday unu, şeker');
  assert.equal(facts.confidence, 'medium', 'güven birleştirmeyle yükseltilmemeli');
}

// ── Birleştirme: tür hiçbir yerden bilinmiyorsa not üretilmez ────────────
{
  const base = offFacts({ nutriScoreGrade: null, missingFields: ['imageUrl', 'nutriScoreGrade'] });
  const { facts, nutriScore } = mergeVerifiedLabelIntoFacts(base, verified({ nutritionPer100: biscuitPer100g }));
  assert.deepEqual(nutriScore, { status: 'skipped', reason: 'unknown_product_kind' });
  assert.equal(facts.nutriScoreGrade, null);
  assert.deepEqual(facts.missingFields, ['imageUrl', 'nutriScoreGrade']);
  assert.equal(facts.fieldSources, undefined);
}

// ── Ürün türü önceliği: onaylayan > OFF kategorisi > kullanıcı beyanı ────
{
  const base = offFacts({ nutriScoreGrade: null, missingFields: ['imageUrl', 'nutriScoreGrade'] });
  const drink = { ingredientsText: 'Su, karbondioksit', nutritionPer100: dietDrinkPer100ml };

  const approver = mergeVerifiedLabelIntoFacts(base, verified(drink, { kind: 'beverage', kindSource: 'approver' }), {
    baseNutriScoreCategory: 'general',
  });
  assert.equal(
    approver.nutriScore.status === 'derived' ? approver.nutriScore.derivation.categorySource : null,
    'approver',
    'onaylayanın belirlediği tür OFF kategorisinin önüne geçmeli',
  );
  assert.equal(approver.facts.nutriScoreGrade, 'B');

  const userDeclared = mergeVerifiedLabelIntoFacts(base, verified(drink, { kind: 'beverage', kindSource: 'user_declared' }), {
    baseNutriScoreCategory: 'general',
  });
  assert.deepEqual(
    userDeclared.nutriScore,
    { status: 'skipped', reason: 'basis_mismatch' },
    'kullanıcı beyanı OFF kategorisinin önüne geçmemeli',
  );
  assert.equal(userDeclared.facts.nutriScoreGrade, null);

  const onlyUser = mergeVerifiedLabelIntoFacts(base, verified(drink, { kind: 'beverage', kindSource: 'user_declared' }));
  assert.equal(
    onlyUser.nutriScore.status === 'derived' ? onlyUser.nutriScore.derivation.categorySource : null,
    'user_declared',
    'OFF kategorisi yoksa kullanıcı beyanı kullanılmalı',
  );
}

// ── Birleştirme: taban notu varsa korunur, fark çelişki olarak döner ─────
{
  const base = offFacts({ ingredientsText: 'Buğday unu, şeker', missingFields: ['imageUrl'] });
  const { facts, conflicts } = mergeVerifiedLabelIntoFacts(
    base,
    verified({ nutritionPer100: biscuitPer100g }, { kind: 'general' }),
  );
  assert.equal(facts.nutriScoreGrade, 'B', 'etiketten hesaplanan not tabandaki notun yerine geçmemeli');
  assert.equal(facts.fieldSources, undefined);
  assert.deepEqual(conflicts, [
    {
      field: 'nutriScoreGrade',
      baseValue: 'B',
      verifiedValue: 'E',
      baseObservedAt: '2026-06-01T00:00:00.000Z',
      verifiedObservedAt: '2026-11-10T09:30:00.000Z',
      winner: 'base',
    },
  ]);

  const same = mergeVerifiedLabelIntoFacts(
    offFacts({ nutriScoreGrade: 'E', missingFields: ['imageUrl'] }),
    verified({ nutritionPer100: biscuitPer100g }, { kind: 'general' }),
  );
  assert.deepEqual(same.conflicts, [], 'aynı not çelişki sayılmamalı');
}

// ── Koruma: farklı barkod ve OFF dışı taban birleştirilmez ───────────────
assert.throws(
  () => mergeVerifiedLabelIntoFacts(offFacts({ barcode: '8690000000012' }), verified({ ingredientsText: 'Süt' })),
  /Farklı barkodlu/,
);
for (const dataSource of ['beta_inference', 'label_unverified', 'rafskoru_verified'] as const) {
  assert.throws(
    () => mergeVerifiedLabelIntoFacts(offFacts({ dataSource }), verified({ ingredientsText: 'Süt' })),
    /yalnız OFF tabanlı/,
    `${dataSource} tabanı birleştirilmemeli`,
  );
}

// ── Gıda dışı ürün (ADR-009 §14): puan kapsamı dışı, Nutri-Score yok ─────
{
  const only = productFactsFromVerifiedLabel(
    verified({ productName: 'El Kremi', nutritionPer100: biscuitPer100g }, { kind: 'non_food' }),
  );
  assert.equal(only.facts.scoreScopeExclusion, 'non_food');
  assert.equal(only.facts.nutriScoreGrade, null);
  assert.deepEqual(only.nutriScore, { status: 'skipped', reason: 'not_applicable' });
  assert.equal(only.facts.allergenInfo?.dataStatus, 'unknown', 'alerjen durumu "bilinmiyor" kalmalı');

  const base = offFacts({ nutriScoreGrade: 'B', missingFields: ['imageUrl'] });
  const merged = mergeVerifiedLabelIntoFacts(base, verified({ productName: 'El Kremi' }, { kind: 'non_food' }));
  assert.equal(merged.facts.scoreScopeExclusion, 'non_food');
  assert.equal(merged.facts.nutriScoreGrade, null, 'katalogun önceki notu da gösterilmemeli');
  assert.deepEqual(merged.facts.catalogAllergenData, base.catalogAllergenData, 'alerjen verisi aynen kalmalı');

  // Onaylayanın seçimi (insan kararı) OFF'tan gelen kapsam nedeninin önüne geçer.
  const alcoholicBase = offFacts({ scoreScopeExclusion: 'alcoholic_beverage', missingFields: ['imageUrl'] });
  assert.equal(
    mergeVerifiedLabelIntoFacts(alcoholicBase, verified({ productName: 'Kolonya' }, { kind: 'non_food' })).facts.scoreScopeExclusion,
    'non_food',
  );
  assert.equal(
    mergeVerifiedLabelIntoFacts(alcoholicBase, verified({ productName: 'Bira' }, { kind: 'general' })).facts.scoreScopeExclusion,
    'alcoholic_beverage',
    'kapsam içi tür seçimi OFF kapsam dışı bırakmasını kaldırmamalı (yalnız daraltır)',
  );

  // Yalnız onaylayanın seçimi kapsam dışı bırakır; kullanıcı beyanı bırakamaz
  // (sözleşme incelemesi bulgusu, ADR-009 §11/§14).
  for (const kind of ['non_food', 'alcoholic_beverage'] as const) {
    const declared = verified({ productName: 'Beyan' }, { kind, kindSource: 'user_declared' });
    assert.equal(productFactsFromVerifiedLabel(declared).facts.scoreScopeExclusion, undefined, `${kind}: beyan tek başına yetmemeli`);
    assert.equal(
      mergeVerifiedLabelIntoFacts(offFacts({ missingFields: ['imageUrl'] }), declared).facts.scoreScopeExclusion,
      undefined,
      `${kind}: birleştirmede de beyan yetmemeli`,
    );
  }
}

// ── Onaylı etiketteki alerjen beyanı (2026-12-21) ────────────────────────
{
  const unknown = { dataStatus: 'unknown', declaredAllergens: [], traceAllergens: [], source: 'none' };
  const factsFor = (allergenStatementText: string | null, traceStatementText: string | null) =>
    productFactsFromVerifiedLabel(verified({ productName: 'Un', ingredientsText: 'Buğday unu', allergenStatementText, traceStatementText })).facts;

  // Tamamı tanınan beyan: içerir + içerebilir ayrı listelerde.
  const galeta = factsFor('Gluten içerir.', 'İz miktarda susam içerebilir.');
  assert.deepEqual(galeta.allergenInfo, { dataStatus: 'present', declaredAllergens: ['en:gluten'], traceAllergens: ['en:sesame-seeds'], source: 'label_statement' });
  assert.ok(!galeta.missingFields!.includes('allergens'));
  assert.equal(galeta.allergenStatementText, 'Gluten içerir. İz miktarda susam içerebilir.');

  // Büyük harf ve "ve" ile birden çok öğe.
  assert.deepEqual(factsFor('Gluten ve susam İÇERİR.', null).allergenInfo?.declaredAllergens, ['en:gluten', 'en:sesame-seeds']);
  assert.deepEqual(factsFor('Süt tozu içerir.', null).allergenInfo?.declaredAllergens, ['en:milk']);

  // Yalnız iz beyanı: "içerir" alanının yokluğu mu okunmaması mı bilinmez → "bilinmiyor" kalır,
  // metin alerjen kontrolüne gider (alerjen incelemesi O2).
  const starch = factsFor(null, 'iz miktarda gluten içerebilir.');
  assert.deepEqual(starch.allergenInfo, unknown);
  assert.equal(starch.allergenStatementText, 'iz miktarda gluten içerebilir.');
  assert.ok(starch.missingFields!.includes('allergens'));

  // Hem beyan hem iz alanında aynı alerjen: yalnız "içerir" listesinde kalır.
  assert.deepEqual(factsFor('Süt içerir.', 'Süt içerebilir.').allergenInfo?.traceAllergens, []);

  // "Laktoz" süt alerjenidir (TGK: süt ve süt ürünleri, laktoz dâhil; 2026-12-22).
  assert.deepEqual(factsFor('Laktoz içerir.', null).allergenInfo?.declaredAllergens, ['en:milk']);

  // Esnek okuma (proje sahibi kararı 2026-12-22): birleşik cümle, fiilsiz liste, tanınmayan
  // sözcük ve "aynı tesiste" cümlesi beyanı geçersiz kılmaz. Tanınmayan sözcük ("un",
  // "tohumu", "vb.") listeye girmez; beyan metni ayrıntı panelinde aynen gösterilir.
  for (const [declared, trace, d, t] of [
    ['Gluten içerir, iz miktarda susam içerebilir.', null, ['en:gluten'], ['en:sesame-seeds']],
    ['Gluten ve lupin tohumu içerir.', null, ['en:gluten', 'en:lupin'], []],
    ['Gluten.', null, ['en:gluten'], []],
    ['Gluten içerir. Aynı tesiste fındık işlenmektedir.', null, ['en:gluten'], ['en:nuts']],
    ['Süt ve süt ürünleri', null, ['en:milk'], []],
    ['Pastörize inek sütü', null, ['en:milk'], []],
    ['Un,Süt ,Yumurta ,Soya içerir.', null, ['en:milk', 'en:eggs', 'en:soybeans'], []],
    ['Fındık, antep fıstığı, badem vb. çeşitleri içerir.', null, ['en:nuts'], []],
  ] as const) {
    const facts = factsFor(declared, trace);
    assert.equal(facts.allergenInfo?.dataStatus, 'present', `tanınmalı: ${declared}`);
    assert.deepEqual(facts.allergenInfo?.declaredAllergens, [...d], `içerir: ${declared}`);
    assert.deepEqual(facts.allergenInfo?.traceAllergens, [...t], `iz: ${declared}`);
    assert.ok(!facts.missingFields!.includes('allergens'));
  }
  // Anlamı bilinmeyen sözcük kalan beyan kısmi işaretlenir (alerjen incelemesi B1).
  for (const declared of ['Un,Süt ,Yumurta ,Soya içerir.', 'Fındık, antep fıstığı, badem vb. çeşitleri içerir.']) {
    assert.equal(factsFor(declared, null).allergenInfo?.partial, true, declared);
  }
  for (const declared of ['Süt ve süt ürünleri', 'Pastörize inek sütü', 'Gluten ve lupin tohumu içerir.']) {
    assert.equal(factsFor(declared, null).allergenInfo?.partial, undefined, `kısmi olmamalı: ${declared}`);
  }

  // Tanınmayan durumlar: allergenInfo "bilinmiyor" kalır, metin kontrolde kalır, eksik alan işaretlenir.
  for (const [declared, trace] of [
    ['Bu ürün gluten içermez.', null], // olumsuzluk: beyan değil
    ['Glutensiz.', null], // olumsuzluk eki
    ['Laktozsuz yoğurt, iz miktarda gluten içeren tahıllar', null], // olumsuzluk + iz
    [null, 'Gluten içerir.'], // yalnız iz alanı: "içerir" kısmı bilinmiyor (O2)
    ['Bilgi için müşteri hizmetlerini arayın.', null], // alerjen öğesi yok
  ] as const) {
    const facts = factsFor(declared, trace);
    assert.deepEqual(facts.allergenInfo, unknown, `tanınmamalı: ${declared ?? ''} ${trace ?? ''}`);
    assert.ok(facts.missingFields!.includes('allergens'));
    assert.ok(facts.allergenStatementText, 'metin yine de alerjen kontrolüne gitmeli');
  }

  // Beyan yok: "bilinmiyor", metin alanı hiç yok (asla "alerjen yok" değil).
  const none = factsFor(null, '  ');
  assert.deepEqual(none.allergenInfo, unknown);
  assert.equal(none.allergenStatementText, undefined);

  // Üretici kataloğu: beyan aynı kuralla okunur; kaynak etiketi katalog olarak kalır.
  const catalog = productFactsFromVerifiedLabel({
    ...verified({ productName: 'Un', allergenStatementText: 'Gluten İçerir.' }),
    photoSource: 'manufacturer_catalog',
  }).facts;
  assert.equal(catalog.dataSource, 'manufacturer_catalog');
  assert.equal(catalog.allergenInfo?.source, 'label_statement');

  // Market sitesi kartı: kendi kaynağıyla görünür; OFF ile birleştirilmez.
  const listing = productFactsFromVerifiedLabel({
    ...verified({ productName: 'Kraker', allergenStatementText: 'Gluten, süt ürünü içerir.', traceStatementText: 'Eser miktarda Susam ve Yumurta içerebilir' }),
    photoSource: 'retailer_listing',
  }).facts;
  assert.equal(listing.dataSource, 'retailer_listing');
  assert.deepEqual(listing.allergenInfo?.declaredAllergens, ['en:gluten', 'en:milk']);
  assert.deepEqual(listing.allergenInfo?.traceAllergens, ['en:sesame-seeds', 'en:eggs']);
  assert.throws(() => mergeVerifiedLabelIntoFacts(offFacts(), { ...verified({}), photoSource: 'retailer_listing' }), /birleştirilmez/);

  // Paketteki beyan biçimleri (2026-12-22): boşluksuz cümle, "ürünü", parantez, "&", "diğer".
  const forms: [string | null, string | null, string[], string[]][] = [
    ['Gluten, süt ürünü içerir.', 'Eser miktarda Susam ve Yumurta içerebilir', ['en:gluten', 'en:milk'], ['en:sesame-seeds', 'en:eggs']],
    ['Yumurta, Buğday(Gluten), Süt, Soya içerir.', 'Eser Miktarda Sert Kabuklu Meyveler içerebilir.', ['en:eggs', 'en:gluten', 'en:milk', 'en:soybeans'], ['en:nuts']],
    ['Antep fıstığı, süt ürünü, fındık içerir.', 'Diğer sert kabuklu meyveler ve yer fıstığı içerebilir.', ['en:nuts', 'en:milk'], ['en:peanuts']],
    ['Buğday, Buğday gluteni, Arpa, Peynir, Süt, Sülfit içerir.', 'Eser miktarda Yumurta, Susam, Soya, içerebilir.', ['en:gluten', 'en:milk', 'en:sulphur-dioxide-and-sulphites'], ['en:eggs', 'en:sesame-seeds', 'en:soybeans']],
    ['Gluten içerir.Arpa ürünü içerir.', 'Eser miktarda Süt Ürünü ve Yumurta içerebilir.', ['en:gluten'], ['en:milk', 'en:eggs']],
  ];
  for (const [declared, trace, d, t] of forms) {
    const parsed = productFactsFromVerifiedLabel(verified({ allergenStatementText: declared, traceStatementText: trace })).facts;
    assert.deepEqual(parsed.allergenInfo?.declaredAllergens, d, `${declared}`);
    assert.deepEqual(parsed.allergenInfo?.traceAllergens, t, `${trace}`);
  }

  // OFF ile birleştirme: tabandaki alerjen bilgisi AYNEN kalır; beyan metni yalnız ek eşleşme için eklenir.
  const base = offFacts();
  const merged = mergeVerifiedLabelIntoFacts(base, verified({ allergenStatementText: 'Gluten içerir.' })).facts;
  assert.deepEqual(merged.allergenInfo, base.allergenInfo);
  assert.deepEqual(merged.allergens, base.allergens);
  assert.equal(merged.allergenStatementText, 'Gluten içerir.');
}

// ── Etikette liste yok, içindekiler gıda adından (ADR-011) ────────────────
{
  const facts = (ingredientsText: string, extra: Partial<LabelFields> = {}) =>
    productFactsFromVerifiedLabel(verified({ productName: ingredientsText, ingredientsText, ingredientsOrigin: 'food_name', ...extra })).facts;

  const egg = facts('Yumurta');
  assert.equal(egg.ingredientsOrigin, 'food_name');
  assert.deepEqual(egg.allergenInfo, { dataStatus: 'present', declaredAllergens: ['en:eggs'], traceAllergens: [], source: 'label_food_name' });
  assert.equal(egg.allergenStatementText, undefined, 'basılı olmayan cümle beyan gibi gösterilmez');
  assert.deepEqual(facts('Buğday nişastası').allergenInfo?.declaredAllergens, ['en:gluten']);
  assert.equal(facts('Buğday nişastası').allergenInfo?.partial, undefined);
  assert.deepEqual(facts('İrmik (buğday)').allergenInfo?.declaredAllergens, ['en:gluten']);
  const eggTrace = facts('Yumurta', { traceStatementText: 'İz miktarda gluten içerebilir.' });
  assert.deepEqual(eggTrace.allergenInfo?.traceAllergens, ['en:gluten']);
  assert.equal(eggTrace.allergenStatementText, 'İz miktarda gluten içerebilir.');
  assert.equal(facts('Yumurta', { allergenStatementText: 'Un içerir.' }).allergenInfo?.partial, true, 'basılı cümle tam okunamadıysa kısmi kalır');
  assert.equal(facts('Yumurta', { allergenStatementText: 'Gluten içermez.' }).allergenInfo?.dataStatus, 'unknown', 'olumsuz cümle fail-closed');

  // Adı alerjen olmayan gıda: alerjen bilgisi "bilinmiyor" kalır, "yok" denmez.
  const rice = facts('Pirinç');
  assert.equal(rice.allergenInfo?.dataStatus, 'unknown');
  assert.ok(rice.missingFields!.includes('allergens'));
  assert.equal(productFactsToContentScoreInput(rice).ingredientsText, null, 'addan yazılan metin puana girmez');

  // Basılı OFF listesi daha eski olsa da addan yazılan metinle değiştirilmez; ikisi birlikte taranır.
  const merged = mergeVerifiedLabelIntoFacts(
    offFacts({ ingredientsText: 'Yumurta, tuz', observedAt: '2020-01-01T00:00:00.000Z' }),
    verified({ ingredientsText: 'Yumurta', ingredientsOrigin: 'food_name' }),
  ).facts;
  assert.equal(merged.ingredientsText, 'Yumurta, tuz');
  assert.equal(merged.ingredientsOrigin, undefined);
  assert.equal(merged.allergenCheckIngredientsText, 'Yumurta, tuz\nYumurta');
  const filled = mergeVerifiedLabelIntoFacts(offFacts({ ingredientsText: null }), verified({ ingredientsText: 'Yumurta', ingredientsOrigin: 'food_name' })).facts;
  assert.equal(filled.ingredientsText, 'Yumurta');
  assert.equal(filled.ingredientsOrigin, 'food_name');
}

console.log('VERIFIED_LABEL_FACTS_SMOKE_OK');
