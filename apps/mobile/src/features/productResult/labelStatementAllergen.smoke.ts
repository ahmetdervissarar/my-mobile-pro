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
import { allergenInfoFromLabelStatement } from '../../../../backend/src/price/productFacts/labelAllergenStatement';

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
    allergenScanText: texts.allergenScanText,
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

// 2c. İçindekiler yok + tanınmayan beyan: beyan yalnız taranır (2026-12-22: beyanda geçen her
// alerjen uyarı üretir); "içindekiler eksik" ve "alerjen bilgisi eksik" uyarıları olduğu gibi kalır.
{
  const facts = labelFacts({ allergenStatementText: 'Süt içermez.' });
  assert.deepEqual(riskInputTextsFromFacts(facts), { ingredients: null, allergenInfo: null, allergenScanText: 'Süt içermez.' });
  const { codes } = page(facts, profile(['milk']));
  const { codes: withoutStatement } = page(labelFacts({}), profile(['milk']));
  assert.ok(codes.includes('PROFILE_MILK_ALLERGEN_MATCH'), '"içermez" beyanı güvence sayılmaz; süt geçtiği için uyarı çıkar');
  for (const code of withoutStatement) assert.ok(codes.includes(code), `beyan "eksik" uyarısını kaldırmamalı: ${code}`);
  assert.ok(codes.includes('MISSING_INGREDIENTS'));
}

// 2d. İçindekiler yok + yalnız iz beyanı: yine eşleşme var, "eksik" uyarıları kalır.
{
  const facts = labelFacts({ allergenStatementText: 'Eser miktarda fındık ve soya ürünü içerebilir.' });
  const { codes, banner } = page(facts, profile(['tree_nuts', 'soy']));
  assert.ok(codes.includes('PROFILE_TREE_NUTS_ALLERGEN_MATCH'));
  assert.ok(codes.includes('PROFILE_SOY_ALLERGEN_MATCH'));
  assert.ok(codes.includes('MISSING_INGREDIENTS'));
  assert.equal(banner.status, 'unknown_or_unverified');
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
  assert.equal(texts.ingredients, 'Şeker, kakao.');
  assert.equal(texts.allergenScanText, 'Süt tozu içerir.');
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
    'en:molluscs': 'shellfish',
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

// 8. Market sitesi paketindeki gerçek beyan biçimleri (2026-12-22, proje sahibi: "iz miktarda,
// eser miktarda, içerir, içerebilir hepsi alerjen uyarısı almalı"). Beyan backend sözlüğüyle
// yorumlanır; içindekiler olsa da olmasa da beyanda geçen her alerjen profil uyarısı üretmeli.
{
  type Key = UserSensitivityProfile['allergens'][number];
  const MENTIONS: [string, Key[]][] = [
    ['Gluten, süt ürünü içerir.Eser miktarda Susam ve Yumurta içerebilir', ['gluten_wheat', 'milk', 'sesame', 'egg']],
    ['Eser miktarda Fındık ve Soya Ürünü içerebilir.', ['tree_nuts', 'soy']],
    ['Yumurta, Buğday(Gluten), Süt, Soya içerir. Eser Miktarda Sert Kabuklu Meyveler içerebilir.', ['egg', 'gluten_wheat', 'milk', 'soy', 'tree_nuts']],
    ['Badem, süt & soya içerebilir', ['tree_nuts', 'milk', 'soy']],
    ['Un,Yumurta,Süt,Soya içerir. Eser miktarda fındık içerebilir.', ['egg', 'milk', 'soy', 'tree_nuts']],
    ['Gluten ve süt ürünü içerir. Eser miktarda yer fıstığı, fındık, antep fıstığı, badem, ceviz, soya lesitini, yumurta ve susam ürünü içerebilir.', ['gluten_wheat', 'milk', 'peanut', 'tree_nuts', 'soy', 'egg', 'sesame']],
    ['Buğday, Buğday gluteni, Arpa, Peynir, Süt, Sülfit içerir. Eser miktarda Yumurta, Susam, Soya, içerebilir.', ['gluten_wheat', 'milk', 'egg', 'sesame', 'soy']],
  ];
  const MATCH: Record<string, string> = {
    gluten_wheat: 'PROFILE_GLUTEN_ALLERGEN_MATCH', milk: 'PROFILE_MILK_ALLERGEN_MATCH', egg: 'PROFILE_EGG_ALLERGEN_MATCH',
    soy: 'PROFILE_SOY_ALLERGEN_MATCH', sesame: 'PROFILE_SESAME_ALLERGEN_MATCH', tree_nuts: 'PROFILE_TREE_NUTS_ALLERGEN_MATCH',
    peanut: 'PROFILE_PEANUT_ALLERGEN_MATCH',
  };
  const split = (statement: string) => {
    const sentences = statement.split(/(?<=[.!])\s*(?=\p{L})/u).map((x) => x.trim()).filter(Boolean);
    const isTrace = (x: string) => /içerebilir/.test(x.toLocaleLowerCase('tr-TR'));
    return { declared: sentences.filter((x) => !isTrace(x)).join(' ') || null, trace: sentences.filter(isTrace).join(' ') || null };
  };
  for (const [statement, keys] of MENTIONS) {
    const { declared, trace } = split(statement);
    const parsed = allergenInfoFromLabelStatement(declared, trace);
    for (const ingredientsText of [null, 'Şeker, kakao yağı.']) {
      const facts = labelFacts({
        ingredientsText,
        allergenStatementText: parsed?.statementText ?? statement,
        allergenInfo: parsed?.allergenInfo ?? { dataStatus: 'unknown', declaredAllergens: [], traceAllergens: [], source: 'none' },
      });
      for (const key of keys) {
        const { codes } = page(facts, profile([key]));
        assert.ok(codes.includes(MATCH[key]), `"${statement}" (içindekiler ${ingredientsText ? 'var' : 'yok'}) → ${key} uyarısı çıkmalı`);
      }
    }
  }
}

// 9. Alerjen incelemesi F1 (2026-12-22): "Peynir içerir." tanınıp "eksik" uyarısını kaldırır;
// laktoz profili yine uyarı almalı (içindekilerde süt geçmese de).
for (const declared of ['Peynir içerir.', 'Peynir altı suyu içerir.']) {
  for (const ingredientsText of [null, 'Şeker, kakao yağı.']) {
    const parsed = allergenInfoFromLabelStatement(declared, null);
    const facts = labelFacts({ ingredientsText, allergenStatementText: declared, allergenInfo: parsed?.allergenInfo ?? undefined });
    const { codes } = page(facts, profile(['lactose']));
    assert.ok(codes.includes('PROFILE_LACTOSE_ALLERGEN_MATCH'), `${declared} → laktoz uyarısı çıkmalı`);
  }
}

// 10. OFF yapılandırılmış iz etiketi (beyan metni yok) de taranır; "en:nuts" Türkçe adıyla eşleşir.
{
  const facts = labelFacts({
    dataSource: 'off',
    ingredientsText: 'Şeker, kakao yağı.',
    allergens: ['en:milk'],
    allergenInfo: { dataStatus: 'present', declaredAllergens: ['en:milk'], traceAllergens: ['en:nuts', 'en:peanuts'], source: 'off_structured' },
  });
  const nuts = page(facts, profile(['tree_nuts'])).codes;
  assert.ok(nuts.includes('PROFILE_TREE_NUTS_ALLERGEN_MATCH'), 'OFF iz etiketi en:nuts uyarı üretmeli');
  assert.ok(page(facts, profile(['peanut'])).codes.includes('PROFILE_PEANUT_ALLERGEN_MATCH'), 'OFF iz etiketi en:peanuts uyarı üretmeli');
}

console.log('LABEL_STATEMENT_ALLERGEN_MARKET_FORMS_OK');

// 11. Esnek okuma (proje sahibi kararı 2026-12-22): market/etiket alanındaki fiilsiz,
// çoğul ya da açıklamalı beyanlar tanınır; kutu "içerir" der, "eksik" uyarısı kalkar.
for (const [declared, trace, expectDeclared, expectTrace] of [
  ['Süt ve süt ürünleri', null, ['Süt'], []],
  ['Pastörize inek sütü', null, ['Süt'], []],
  ['İNEK SÜTÜ', null, ['Süt'], []],
  ['Laktoz', null, ['Süt'], []],
  ['Süt ürünü içerir.', 'Eser miktarda gluten, yer fıstığı, sert kabuklu meyveler, soya, yumurta ve susam ürünleri içerebilir.', ['Süt'],
    ['Gluten / Buğday', 'Yer fıstığı', 'Fındık / Ağaç yemişleri', 'Soya', 'Yumurta', 'Susam']],
  ['Gluten içerir, susam içerebilir.', null, ['Gluten / Buğday'], ['Susam']],
] as const) {
  const parsed = allergenInfoFromLabelStatement(declared, trace);
  assert.equal(parsed?.allergenInfo?.dataStatus, 'present', `${declared} → tanınmalı`);
  const facts = labelFacts({
    ingredientsText: null,
    allergenStatementText: parsed!.statementText,
    allergenInfo: parsed!.allergenInfo!,
    missingFields: [],
  });
  const { codes, banner } = page(facts, profile(['milk', 'lactose']));
  assert.equal(banner.status, 'declared_contains', `${declared} → kutu "içerir" demeli`);
  assert.deepEqual(banner.declaredList, [...expectDeclared], `${declared} → içerir listesi`);
  assert.deepEqual(banner.traceList, [...expectTrace], `${declared} → içerebilir listesi`);
  assert.ok(
    !codes.includes('MISSING_ALLERGEN_INFO') && !codes.includes('PROFILE_ALLERGEN_INFO_MISSING'),
    `${declared} → "alerjen bilgisi eksik" denmemeli`,
  );
  if ((expectDeclared as readonly string[]).includes('Süt')) {
    assert.ok(codes.includes('PROFILE_MILK_ALLERGEN_MATCH'), `${declared} → süt uyarısı`);
    assert.ok(codes.includes('PROFILE_LACTOSE_ALLERGEN_MATCH'), `${declared} → laktoz uyarısı`);
  }
}

// 12. Olumsuzluk varsa beyan "present" değildir (fail-closed): kutu doğrulanmadı, "eksik" uyarısı
// kalır, metin yine taranır (gluten iz eşleşmesi çıkar).
for (const declared of [
  'Laktozsuz Doğal Probiyotikli Yoğurt, iz miktarda gluten içeren tahıllar',
  'Gluten içermez.',
  'Glutensiz.',
  // Alerjen incelemesi M2: diğer olumsuzluk biçimleri.
  'Glutensizdir.',
  'Gluten içermeyen ürün.',
  'Gluten içermediği beyan edilmiştir.',
  'Gluten free.',
]) {
  const parsed = allergenInfoFromLabelStatement(declared, null);
  assert.equal(parsed?.allergenInfo ?? null, null, `${declared} → present olmamalı`);
  const facts = labelFacts({ ingredientsText: null, allergenStatementText: declared });
  const { codes, banner } = page(facts, profile(['gluten_wheat']));
  assert.equal(banner.status, 'unknown_or_unverified');
  // Profilde alerjen varken motor "eksik" uyarısını PROFILE_ALLERGEN_INFO_MISSING olarak verir.
  assert.ok(
    codes.includes('MISSING_ALLERGEN_INFO') || codes.includes('PROFILE_ALLERGEN_INFO_MISSING'),
    `${declared} → "eksik" uyarısı kalmalı`,
  );
  assert.ok(codes.includes('PROFILE_GLUTEN_ALLERGEN_MATCH'), `${declared} → metin yine taranmalı (temkinli)`);
}

// 13. Laktozsuz beyanı (2026-12-22): laktoz profiline ek bilgi notu; kırmızı eşleşme kalır
// (alerjen incelemesi B2/M1 — düşürme gıda uzmanı teyidine bağlı); süt profili kırmızı kalır.
{
  const facts = labelFacts({
    ingredientsText: 'Laktozsuz inek sütü, laktaz enzimi.',
    allergenStatementText: 'Süt içerir.',
    allergenInfo: recognized(['en:milk'], []),
    missingFields: [],
  });
  const lactose = page(facts, profile(['lactose'])).codes;
  assert.ok(lactose.includes('PROFILE_LACTOSE_FREE_CLAIM'), 'laktozsuz beyanı bilgi notu vermeli');
  assert.ok(lactose.includes('PROFILE_LACTOSE_ALLERGEN_MATCH'), 'laktoz kırmızısı kalmalı');
  assert.ok(page(facts, profile(['milk'])).codes.includes('PROFILE_MILK_ALLERGEN_MATCH'), 'süt alerjisi kırmızısı kalmalı');
}

console.log('LABEL_STATEMENT_ALLERGEN_FLEXIBLE_OK');

// 14. Alerjen incelemesi B1: sözlükte olmayan / kısmi okunan beyanda bir alerjen sessizce düşmemeli.
// Ya profil eşleşmesi çıkar ya da "beyan tam okunamadı" görünür ve "eksik" uyarısı kalır.
{
  const cases: [string, UserSensitivityProfile['allergens'][number]][] = [
    ['Süt ve kabuklu deniz hayvanları içerir.', 'shellfish'],
    ['Süt ve kabuklular içerir.', 'shellfish'],
    ['Süt ve yumuşakçalar içerir.', 'shellfish'],
    ['Süt ve fındığı içerir.', 'tree_nuts'],
    ['Süt ve balığı içerir.', 'fish'],
    ['Süt ve hamsi tozu içerir.', 'fish'],
    ['Un, süt içerir.', 'gluten_wheat'],
    ['Tahıl ve süt içerir.', 'gluten_wheat'],
  ];
  for (const [declared, key] of cases) {
    const parsed = allergenInfoFromLabelStatement(declared, null);
    const facts = labelFacts({
      ingredientsText: null,
      allergenStatementText: parsed?.statementText ?? declared,
      allergenInfo: parsed?.allergenInfo ?? undefined,
      missingFields: [],
    });
    const { codes, banner } = page(facts, profile([key]));
    const matched = codes.some((code) => code.startsWith('PROFILE_') && code.endsWith('_ALLERGEN_MATCH'));
    const visiblyPartial =
      banner.statementPartial === true &&
      (codes.includes('MISSING_ALLERGEN_INFO') || codes.includes('PROFILE_ALLERGEN_INFO_MISSING')) &&
      getAllergenStatusLine(banner).text.includes('tam okunamadı');
    assert.ok(matched || visiblyPartial, `${declared} (${key}) → eşleşme ya da görünür "tam okunamadı" olmalı`);
  }
}

// 15. Kısmi beyan: liste gösterilir ama satır "tam okunamadı" der ve "eksik" uyarısı kalır.
{
  const parsed = allergenInfoFromLabelStatement('Süt içerir. Ayrıca acılı sos içindeki şalgam suyu bileşeni kaynaklı organik bulgur (gluten) içerir.', null);
  assert.equal(parsed?.allergenInfo?.partial, true);
  assert.deepEqual(parsed?.allergenInfo?.declaredAllergens, ['en:milk', 'en:gluten']);
  const facts = labelFacts({ ingredientsText: null, allergenStatementText: parsed!.statementText, allergenInfo: parsed!.allergenInfo!, missingFields: [] });
  const { codes, banner } = page(facts, profile(['gluten_wheat']));
  assert.ok(codes.includes('PROFILE_GLUTEN_ALLERGEN_MATCH'));
  assert.ok(codes.includes('PROFILE_ALLERGEN_INFO_MISSING') || codes.includes('MISSING_ALLERGEN_INFO'), 'kısmi beyanda "eksik" uyarısı kalmalı');
  assert.equal(banner.status, 'declared_contains');
  assert.ok(getAllergenStatusLine({ ...banner, criticalMatches: [] }).text.includes('tam okunamadı'));
}

// 16. Büyük harfli birleşik cümle de parçalara ayrılır (inceleme, düşük).
{
  const parsed = allergenInfoFromLabelStatement('SÜT İÇERİR, FINDIK İÇEREBİLİR.', null);
  assert.deepEqual(parsed?.allergenInfo?.declaredAllergens, ['en:milk']);
  assert.deepEqual(parsed?.allergenInfo?.traceAllergens, ['en:nuts']);
}

console.log('LABEL_STATEMENT_ALLERGEN_REVIEW_OK');

// 17. Etikette liste yok, gıdanın adı alerjenin kendisi (ADR-011, proje sahibi kararı 2026-12-23):
// yumurta okutan yumurta alerjisi olan kullanıcı uyarı alır; "alerjen bilgisi eksik" denmez.
{
  const named = (tag: string, traces: string[] = []): ProductFacts['allergenInfo'] =>
    ({ dataStatus: 'present', declaredAllergens: [tag], traceAllergens: traces, source: 'label_food_name' });
  const foods: [string, string, UserSensitivityProfile['allergens'][number]][] = [
    ['Yumurta', 'en:eggs', 'egg'], ['Bulgur', 'en:gluten', 'gluten_wheat'], ['İrmik (buğday)', 'en:gluten', 'gluten_wheat'],
    ['Buğday nişastası', 'en:gluten', 'gluten_wheat'], ['Buğday', 'en:gluten', 'gluten_wheat'], ['Süt', 'en:milk', 'milk'], ['Süt', 'en:milk', 'lactose'],
    ['Ceviz', 'en:nuts', 'tree_nuts'], ['Fındık', 'en:nuts', 'tree_nuts'], ['Badem', 'en:nuts', 'tree_nuts'],
  ];
  for (const [text, tag, key] of foods) {
    const facts = labelFacts({ productName: text, ingredientsText: text, ingredientsOrigin: 'food_name', allergenInfo: named(tag), missingFields: [] });
    const { codes, banner } = page(facts, profile([key]));
    assert.ok(codes.some((code) => code.startsWith('PROFILE_') && code.endsWith('_ALLERGEN_MATCH')), `${text} → ${key} uyarısı çıkmalı`);
    assert.ok(!codes.some((code) => code.startsWith('MISSING_') || code === 'PROFILE_ALLERGEN_INFO_MISSING'), `${text} → "eksik" denmemeli`);
    assert.equal(banner.status, 'declared_contains');
    const { banner: noProfile } = page(facts, profile([]));
    assert.ok(getAllergenStatusLine(noProfile).text.startsWith('Etiketteki ada göre: '), 'basılı beyan gibi sunulmaz');
  }

  // Basılı iz cümlesi adla birlikte taranır.
  const traced = labelFacts({
    ingredientsText: 'Yumurta', ingredientsOrigin: 'food_name', allergenStatementText: 'İz miktarda susam içerebilir.',
    allergenInfo: named('en:eggs', ['en:sesame-seeds']), missingFields: [],
  });
  assert.ok(page(traced, profile(['sesame'])).codes.includes('PROFILE_SESAME_ALLERGEN_MATCH'));

  // Adı alerjen olmayan gıda (pirinç): "alerjen bilgisi eksik" KALIR, kutu doğrulanmadı der; hiçbir profil alerjeni eşleşmez.
  const all: UserSensitivityProfile['allergens'] = ['egg', 'milk', 'lactose', 'gluten_wheat', 'soy', 'peanut', 'tree_nuts', 'sesame', 'fish', 'shellfish'];
  for (const text of ['Pirinç', 'Kırmızı mercimek', 'Su', 'Bal', 'Kahve', 'Şeker', 'Mısır']) {
    const facts = labelFacts({ productName: text, ingredientsText: text, ingredientsOrigin: 'food_name' });
    for (const key of all) {
      const { codes, banner } = page(facts, profile([key]));
      assert.ok(codes.includes('MISSING_ALLERGEN_INFO'), `${text}/${key}: alerjen bilgisi eksik kalmalı`);
      assert.ok(!codes.some((code) => code.endsWith('_ALLERGEN_MATCH')), `${text}/${key}: yanlış eşleşme`);
      assert.equal(banner.status, 'unknown_or_unverified');
    }
  }
  console.log('LABEL_FOOD_NAME_ALLERGEN_OK');
}
