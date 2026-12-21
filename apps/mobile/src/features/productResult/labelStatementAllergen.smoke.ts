/**
 * RafSkoru — Onaylı etiketteki alerjen beyanı ürün sayfasında (2026-12-21)
 * src/features/productResult/labelStatementAllergen.smoke.ts
 *
 * Backend, onaylı etiket / üretici kataloğu kaydındaki "Gluten içerir." gibi
 * beyanı allergenStatementText ile, beyanın tamamı tanındıysa allergenInfo
 * ('present', 'label_statement') ile gönderir (labelAllergenStatement.ts).
 * Bu test ürün sayfasının yolunu sabitler: riskInputTextsFromFacts → risk
 * motoru + alerjen kutusu. Kabul koşulları:
 *   - Tanınan beyan profildeki alerjenle eşleşirse uyarı verilir; kutu beyanı gösterir.
 *   - İz beyanı "içerir" ile karışmaz.
 *   - Tanınmayan beyan eşleşme için yine taranır ama "alerjen bilgisi eksik" KALIR.
 *   - Beyan yoksa davranış değişmez: "bilgi eksik", olumlu ifade yok.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ProductFacts } from '../../price/types';
import { evaluateProductRisks } from '../../riskEngine/riskEngine';
import type { UserSensitivityProfile } from '../../userProfile/userProfileTypes';
import { getAllergenStatusLine } from './allergenStatusLine';
import { allergenTagDisplayName, formatAllergenTagList, getAllergenBannerData, riskInputTextsFromFacts } from './helpers';

const BANNED_POSITIVE = ['güvenli', 'içermez', 'garanti', 'sorun yok', 'temiz'];

function profile(allergens: UserSensitivityProfile['allergens']): UserSensitivityProfile {
  return { allergens, chronicSensitivities: [], healthPreferences: [] };
}

function labelFacts(overrides: Partial<ProductFacts>): ProductFacts {
  return {
    barcode: '8697702980468',
    productName: 'Galeta Unu',
    imageUrl: null,
    nutriScoreGrade: null,
    novaGroup: null,
    trafficLight: null,
    ingredientsText: null,
    allergenInfo: { dataStatus: 'unknown', declaredAllergens: [], traceAllergens: [], source: 'none' },
    dataSource: 'manufacturer_catalog',
    isComplete: false,
    missingFields: ['allergens'],
    confidence: 'low',
    sourceUrl: null,
    observedAt: '2022-07-28T11:44:49.000Z',
    ...overrides,
  } as ProductFacts;
}

function page(facts: ProductFacts, userProfile: UserSensitivityProfile) {
  const texts = riskInputTextsFromFacts(facts);
  const risk = evaluateProductRisks({
    name: facts.productName,
    ingredients: texts.ingredients,
    allergenInfo: texts.allergenInfo,
    allergens: facts.allergens ?? [],
    additives: [],
    novaGroup: null,
    trafficLight: null,
    nutriScore: null,
    userProfile,
  });
  const codes = risk.warnings.map((warning) => warning.code);
  const banner = getAllergenBannerData({ productFacts: facts, riskWarnings: risk.warnings });
  const line = getAllergenStatusLine(banner);
  const allText = [...risk.warnings.flatMap((w) => [w.title, w.message]), JSON.stringify(line)];
  for (const text of allText) {
    const lower = text.toLocaleLowerCase('tr-TR');
    for (const banned of BANNED_POSITIVE) assert.ok(!lower.includes(banned), `olumlu ifade çıkmamalı: "${banned}" ← ${text}`);
  }
  return { codes, banner };
}

const recognized = (declared: string[], traces: string[]) =>
  ({ dataStatus: 'present', declaredAllergens: declared, traceAllergens: traces, source: 'label_statement' }) as const;

// 1. Tanınan "içerir" beyanı: içindekilerde gluten sözcüğü olmasa da gluten uyarısı; kutu beyanı gösterir.
{
  const facts = labelFacts({
    ingredientsText: 'Mısır nişastası, şeker.',
    allergenStatementText: 'Gluten içerir.',
    allergenInfo: recognized(['en:gluten'], []),
    missingFields: [],
  });
  const { codes, banner } = page(facts, profile(['gluten_wheat']));
  assert.ok(codes.includes('PROFILE_GLUTEN_ALLERGEN_MATCH'), 'beyandaki gluten profille eşleşmeli');
  assert.ok(!codes.includes('MISSING_ALLERGEN_INFO'), 'tanınan beyan varken "alerjen bilgisi eksik" denmemeli');
  assert.equal(banner.status, 'declared_contains');
  assert.deepEqual(banner.declaredList, ['Gluten / Buğday']);
}

// 2. İçerir + iz birlikte tanındı: susam profiline uyarı; kutu "içerir" listesini gösterir.
{
  const facts = labelFacts({
    ingredientsText: 'Galeta unu, buğday unu, maya, tuz.',
    allergenStatementText: 'Gluten içerir. İz miktarda susam içerebilir.',
    allergenInfo: recognized(['en:gluten'], ['en:sesame-seeds']),
    missingFields: [],
  });
  const { codes, banner } = page(facts, profile(['sesame']));
  assert.ok(codes.includes('PROFILE_SESAME_ALLERGEN_MATCH'));
  assert.equal(banner.status, 'declared_contains');
  assert.deepEqual(banner.traceList, ['Susam']);
}

// 2b. Yalnız iz alanı okunmuş (backend 'present' üretmez): eşleşme var, "eksik" uyarısı kalır.
{
  const facts = labelFacts({ ingredientsText: '%100 Buğday nişastası', allergenStatementText: 'iz miktarda gluten içerebilir.' });
  const { codes, banner } = page(facts, profile(['gluten_wheat']));
  assert.ok(codes.includes('PROFILE_GLUTEN_ALLERGEN_MATCH'));
  assert.ok(codes.includes('MISSING_ALLERGEN_INFO'));
  assert.equal(banner.status, 'unknown_or_unverified');
}

// 2c. İçindekiler yok + tanınmayan beyan: "içindekiler eksik" ve "alerjen bilgisi eksik" ikisi de kalır.
{
  const facts = labelFacts({ allergenStatementText: 'Süt içermez.' });
  assert.deepEqual(riskInputTextsFromFacts(facts), { ingredients: null, allergenInfo: null });
  const { codes } = page(facts, profile(['milk']));
  const { codes: withoutStatement } = page(labelFacts({}), profile(['milk']));
  assert.deepEqual(codes, withoutStatement, 'beyan hiç yokmuş gibi aynı uyarılar çıkmalı');
  assert.ok(codes.includes('MISSING_INGREDIENTS'));
}

// 3. Tanınmayan beyan: fındık eşleşmesi yine aranır, ama "alerjen bilgisi eksik" kalır ve kutu doğrulanmadı der.
{
  const facts = labelFacts({
    ingredientsText: 'Buğday unu.',
    allergenStatementText: 'Gluten içerir. Aynı tesiste fındık işlenmektedir.',
  });
  const { codes, banner } = page(facts, profile(['tree_nuts']));
  assert.ok(codes.includes('PROFILE_TREE_NUTS_ALLERGEN_MATCH'), 'tanınmayan beyandaki fındık da eşleşmeli');
  assert.ok(codes.includes('MISSING_ALLERGEN_INFO'), 'tanınmayan beyan "eksik" uyarısını kaldırmamalı');
  assert.equal(banner.status, 'unknown_or_unverified');
}

// 4. Beyan yok: davranış eskisi gibi.
{
  const { codes, banner } = page(labelFacts({ ingredientsText: '%100 Mısır unu' }), profile(['gluten_wheat']));
  assert.ok(codes.includes('MISSING_ALLERGEN_INFO'));
  assert.ok(!codes.includes('PROFILE_GLUTEN_ALLERGEN_MATCH'));
  assert.equal(banner.status, 'unknown_or_unverified');
}

// 5. OFF ile birleşmiş kayıt: allergenInfo OFF'tan gelir (label_statement değil) → beyan yalnız ek eşleşme.
{
  const facts = labelFacts({
    dataSource: 'off',
    ingredientsText: 'Şeker, kakao.',
    allergenStatementText: 'Süt tozu içerir.',
    allergenInfo: { dataStatus: 'unknown', declaredAllergens: [], traceAllergens: [], source: 'none' },
  });
  const texts = riskInputTextsFromFacts(facts);
  assert.equal(texts.allergenInfo, null);
  assert.equal(texts.ingredients, 'Şeker, kakao.\nSüt tozu içerir.');
  const { codes } = page(facts, profile(['milk']));
  assert.ok(codes.includes('PROFILE_MILK_ALLERGEN_MATCH'));
  assert.ok(codes.includes('MISSING_ALLERGEN_INFO'));
}

// 6. Sözlük güvencesi (alerjen incelemesi B1, 2026-12-22): backend sözlüğünün tanıdığı her
// öğe, profil anahtarı olan alerjenlerde risk motorunca da eşleşmeli. Aksi hâlde "tanındı"
// sayılan beyan "alerjen bilgisi eksik" uyarısını kaldırır ama profil uyarısı çıkmaz.
{
  const source = readFileSync(
    join(__dirname, '..', '..', '..', '..', 'backend', 'src', 'price', 'productFacts', 'labelAllergenStatement.ts'),
    'utf8',
  );
  const start = source.indexOf('const STATEMENT_TERMS');
  const block = source.slice(start, source.indexOf('};', start));
  const pairs = [...block.matchAll(/^\s+'?([^':\n]+?)'?: '(en:[a-z-]+)',/gm)].map((m) => [m[1], m[2]] as const);
  assert.ok(pairs.length >= 20, 'sözlük okunamadı');
  const profileKey: Record<string, UserSensitivityProfile['allergens'][number]> = {
    'en:gluten': 'gluten_wheat', 'en:milk': 'milk', 'en:eggs': 'egg', 'en:sesame-seeds': 'sesame',
    'en:soybeans': 'soy', 'en:peanuts': 'peanut', 'en:nuts': 'tree_nuts', 'en:fish': 'fish', 'en:crustaceans': 'shellfish',
  };
  const misses: string[] = [];
  for (const [term, tag] of pairs) {
    const key = profileKey[tag];
    if (!key) continue; // profil anahtarı olmayan alerjen (hardal, kereviz…): eşleşme zaten aranmaz
    const facts = labelFacts({ allergenStatementText: `${term} içerir.`, allergenInfo: recognized([tag], []), missingFields: [] });
    const { codes } = page(facts, profile([key]));
    if (!codes.some((code) => code.startsWith('PROFILE_') && code.endsWith('_ALLERGEN_MATCH'))) misses.push(`${term} (${tag})`);
  }
  assert.deepEqual(misses, [], 'sözlükte olup risk motorunun yakalamadığı öğe olmamalı');
}

// 7. Türkçe adlar (2026-12-22): ön ekli ve yalın OFF etiketi aynı Türkçe adı verir; tanınmayan etiket gizlenmez.
{
  assert.equal(allergenTagDisplayName('en:milk'), 'Süt');
  assert.equal(allergenTagDisplayName('milk'), 'Süt');
  assert.equal(allergenTagDisplayName('en:nuts'), 'Fındık / Ağaç yemişleri');
  assert.equal(allergenTagDisplayName('en:crustaceans'), 'Kabuklu deniz ürünleri');
  assert.equal(allergenTagDisplayName('en:mustard'), 'Hardal');
  assert.equal(allergenTagDisplayName('en:peanuts'), 'Yer fıstığı');
  assert.equal(allergenTagDisplayName('en:molluscs'), 'Yumuşakçalar');
  assert.equal(allergenTagDisplayName('en:some-new-allergen'), 'some new allergen', 'tanınmayan etiket gösterilmeli');
  assert.equal(formatAllergenTagList(['en:gluten', ' ', 'en:sesame-seeds']), 'Gluten / Buğday, Susam');
}

console.log('LABEL_STATEMENT_ALLERGEN_SMOKE_OK');
