/**
 * RafSkoru — Etiket onay ekranı uç noktaları sözleşmesi (İş 1.5a)
 * apps/backend/src/labelStore/reviewRoutes.smoke.ts
 *
 * Korunan kurallar:
 *   - yönetici anahtarı olmadan hiçbir uç nokta çalışmaz
 *   - fotoğraf yalnız adayın kendi listesinden ve kök dizin içinden sunulur
 *   - onayda alanlar ve ürün türü açıkça gönderilir; içindekiler doluysa
 *     "fotoğrafla karşılaştırdım" işareti şarttır; fotoğrafsız bölümden alan yok
 *   - ret sabit bir nedenle yapılır; "başka bir neden" açıklama ister
 *   - uyarılar adayın verisinden çıkar ve veriyi değiştirmez
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import express from 'express';

import { ADMIN_KEY_HEADER } from '../intake/auth.js';
import {
  __resetLabelStoreDbForTesting,
  createCandidate,
  getCandidate,
  getCurrentVerified,
  recordExtraction,
  recordVerification,
} from './db.js';
import { foodNameIngredientsFor, ingredientsFromFoodName } from './foodNameIngredients.js';
import { labelReviewFlags } from './review.js';
import { createLabelReviewRouter } from './reviewRoutes.js';
import type { CreateCandidateInput, LabelFields, LabelRead } from './types.js';

__resetLabelStoreDbForTesting(':memory:');

const fixtureDir = mkdtempSync(join(tmpdir(), 'rafskoru-label-review-'));
const photoRoot = join(fixtureDir, 'data');
mkdirSync(join(photoRoot, 'label-store', 'batch'), { recursive: true });
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
writeFileSync(join(photoRoot, 'label-store', 'batch', 'ingredients.jpg'), JPEG_BYTES);
writeFileSync(join(fixtureDir, 'secret.jpg'), JPEG_BYTES);

const ADMIN_KEY = 'test-admin-key';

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

const crackerFields: LabelFields = {
  ...emptyFields,
  productName: 'Kraker',
  ingredientsText: 'Buğday unu, bitkisel yağ, tuz,',
  ingredientsLang: 'tr',
  allergenStatementText: 'Gluten içerir. Laktoz içermez.',
  nutritionPer100: {
    basis: '100g',
    energyKcal: 480,
    fat: 20,
    saturatedFat: 9,
    carbohydrates: 65,
    sugars: 4,
    fiber: null,
    protein: 8,
    salt: 1.2,
  },
};

function read(fields: LabelFields, notes: string | null = null): LabelRead {
  return { reader: 'desktop_session', model: 'label-reader', readAt: '2026-11-18T10:00:00.000Z', fields, unreadableFields: [], notes };
}

function makeCandidate(input: Partial<CreateCandidateInput> & { barcode: string }, first: LabelRead, second: LabelRead, differing: string[] = []) {
  const created = createCandidate({
    photoSource: 'off_photo',
    photos: [{ slot: 'ingredients', ref: 'label-store/batch/ingredients.jpg', attribution: 'OFF — CC BY-SA' }],
    observedAt: '2026-11-10T09:30:00.000Z',
    ...input,
  });
  recordExtraction(created.id, first);
  return recordVerification(created.id, second, differing);
}

const cracker = makeCandidate({ barcode: '8690000000012' }, read(crackerFields, 'değerler kaymış'), read(crackerFields));
const tracesOnly = makeCandidate(
  { barcode: '8690000000029' },
  read({ ...emptyFields, productName: 'Cips', traceStatementText: 'Soya içerebilir.' }),
  read({ ...emptyFields, productName: 'Cips', traceStatementText: 'Soya içerebilir.' }),
);
const frontOnly = makeCandidate(
  { barcode: '8690000000036', photos: [{ slot: 'front', ref: 'label-store/batch/ingredients.jpg', attribution: null }] },
  read({ ...emptyFields, productName: 'Islak Havlu' }),
  read({ ...emptyFields, productName: 'Islak Mendil' }),
  ['productName'],
);
const escaping = makeCandidate(
  { barcode: '8690000000043', photos: [{ slot: 'ingredients', ref: '../secret.jpg', attribution: null }, { slot: 'nutrition', ref: 'label-store/batch/notes.txt', attribution: null }] },
  read({ ...emptyFields, productName: 'Kaçış' }),
  read({ ...emptyFields, productName: 'Kaçış' }),
);

// ── Uyarılar (saf) ───────────────────────────────────────────────────────
{
  const codes = labelReviewFlags(cracker).map((flag) => flag.code);
  assert.deepEqual(
    codes.sort(),
    ['ingredients_may_be_incomplete', 'manufacturer_free_from_claim', 'nutrition_without_nutrition_photo', 'reader_notes'].sort(),
  );
  assert.deepEqual(labelReviewFlags(tracesOnly).map((flag) => flag.code), ['statements_without_ingredients']);
  assert.deepEqual(labelReviewFlags(frontOnly).map((flag) => flag.code), ['reads_differ']);
  // Üretici kataloğu kaydı: onaylayana kaynağın ambalaj olmadığı ve iki okumanın bağımsız olmadığı söylenir.
  const catalogFlags = labelReviewFlags({ ...frontOnly, photoSource: 'manufacturer_catalog' });
  assert.equal(catalogFlags[0].code, 'manufacturer_catalog_source');
  assert.match(catalogFlags[0].message, /bağımsız değildir/);
  // Beyanı ve birimi olmayan katalog kaydı (Yörsan düzeni): "belirtilmemiş" ve "birim miktardan alındı" söylenir.
  const bare = { ...frontOnly, photoSource: 'manufacturer_catalog' as const,
    extractRead: read({ ...emptyFields, productName: 'Süt' }, 'Katalog tablosunda birim yazmıyor; birim ürün miktarından alındı (1 L → 100 ml).') };
  const bareMessage = labelReviewFlags(bare)[0].message;
  assert.match(bareMessage, /alerjen ve "içerebilir" bilgisi yoktur/);
  assert.match(bareMessage, /ürün miktarından alındı/);
  // Beyanı ve birimi yazılı katalog kaydı (Sinangil düzeni): "bilgi yoktur" ya da "birim çıkarıldı" denmez.
  const declared = { ...frontOnly, photoSource: 'manufacturer_catalog' as const,
    extractRead: read({ ...emptyFields, productName: 'Un', allergenStatementText: 'Gluten içerir.' }),
    verifyRead: read({ ...emptyFields, productName: 'Un', allergenStatementText: 'Gluten içerir.' }) };
  const declaredMessage = labelReviewFlags(declared)[0].message;
  assert.match(declaredMessage, /Alerjen Bildirimi/);
  assert.doesNotMatch(declaredMessage, /bilgisi yoktur|miktarından alındı/);
  // Market sitesi kartı: ambalaj olmadığı ve okumaların bağımsız olmadığı söylenir.
  const listingFlags = labelReviewFlags({ ...frontOnly, photoSource: 'retailer_listing' });
  assert.equal(listingFlags[0].code, 'retailer_listing_source');
  assert.match(listingFlags[0].message, /market sitesi/);
  assert.match(listingFlags[0].message, /bağımsız değildir/);
  // Barkodu fotoğrafta görülmeyen gönüllü kaydı: numarayla birlikte uyarı çıkar; diğerlerinde çıkmaz.
  const scannedFlag = labelReviewFlags({ ...cracker, photoSource: 'intake', barcodeEvidence: 'volunteer_entry' }).find((flag) => flag.code === 'barcode_not_in_photo');
  assert.ok(scannedFlag?.message.includes(cracker.barcode));
  assert.ok(!labelReviewFlags(cracker).some((flag) => flag.code === 'barcode_not_in_photo'));
  // OFF'tan eklenmiş yüz: gönüllü kaydında tarihiyle uyarı çıkar; tümü OFF olan adayda çıkmaz.
  const offPhotos = [{ slot: 'ingredients' as const, ref: 'x.jpg', attribution: 'Open Food Facts katkıcıları — CC BY-SA — https://world.openfoodfacts.org/product/1 — fotoğraf tarihi 2024-03-01' }];
  const mixedFlag = labelReviewFlags({ ...cracker, photoSource: 'intake', photos: offPhotos }).find((flag) => flag.code === 'photo_from_off');
  assert.ok(mixedFlag?.message.includes('içindekiler (2024-03-01)'));
  assert.ok(!labelReviewFlags({ ...cracker, photoSource: 'off_photo', photos: offPhotos }).some((flag) => flag.code === 'photo_from_off'));
  assert.equal(getCandidate(cracker.id)!.status, 'agreed', 'uyarı hesabı adayı değiştirmemeli');
}

async function withServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use('/api/label-review', createLabelReviewRouter({ photoRootDir: photoRoot }));
  const server = app.listen(0);
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server address not available.');
    return await run(`http://127.0.0.1:${address.port}/api/label-review`);
  } finally {
    await new Promise<void>((resolvePromise, reject) => server.close((err) => (err ? reject(err) : resolvePromise())));
  }
}

const auth = { [ADMIN_KEY_HEADER]: ADMIN_KEY };
const jsonAuth = { ...auth, 'Content-Type': 'application/json' };

await withServer(async (base) => {
  // ── Kimlik doğrulama ───────────────────────────────────────────────────
  delete process.env.INTAKE_ADMIN_KEY;
  assert.equal((await fetch(`${base}/candidates`, { headers: auth })).status, 503, 'anahtar tanımlı değilse kapalı');
  process.env.INTAKE_ADMIN_KEY = ADMIN_KEY;
  assert.equal((await fetch(`${base}/candidates`)).status, 401);
  assert.equal((await fetch(`${base}/candidates`, { headers: { [ADMIN_KEY_HEADER]: 'wrong-key' } })).status, 401);
  assert.equal((await fetch(`${base}/candidates/${cracker.id}/photos/0`)).status, 401, 'fotoğraf da anahtar ister');

  // ── Liste ve ayrıntı ───────────────────────────────────────────────────
  const meta = await (await fetch(`${base}/meta`, { headers: auth })).json();
  assert.ok(meta.productKinds.some((kind: { key: string | null }) => kind.key === 'alcoholic_beverage'));
  assert.ok(meta.productKinds.some((kind: { key: string | null }) => kind.key === 'non_food'), 'gıda dışı ürün seçeneği olmalı');
  assert.ok(meta.productKinds.some((kind: { key: string | null }) => kind.key === null), '"Bilinmiyor" seçeneği olmalı');

  const list = await (await fetch(`${base}/candidates`, { headers: auth })).json();
  assert.deepEqual(
    list.candidates.map((item: { id: string }) => item.id),
    [cracker.id, tracesOnly.id, frontOnly.id, escaping.id],
  );
  assert.equal((await fetch(`${base}/candidates?status=bilinmeyen`, { headers: auth })).status, 400);

  const detail = await (await fetch(`${base}/candidates/${cracker.id}`, { headers: auth })).json();
  assert.equal(detail.candidate.extractRead.notes, 'değerler kaymış');
  assert.equal(detail.offCatalog, null);
  assert.equal(detail.currentVerified, null);
  assert.deepEqual(detail.photos, [{ index: 0, slot: 'ingredients', attribution: 'OFF — CC BY-SA' }]);
  assert.equal((await fetch(`${base}/candidates/olmayan`, { headers: auth })).status, 404);

  // ── Fotoğraf ───────────────────────────────────────────────────────────
  const photo = await fetch(`${base}/candidates/${cracker.id}/photos/0`, { headers: auth });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), JPEG_BYTES);
  assert.equal((await fetch(`${base}/candidates/${cracker.id}/photos/1`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${base}/candidates/${cracker.id}/photos/x`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${base}/candidates/${escaping.id}/photos/0`, { headers: auth })).status, 400, 'kök dışına çıkılmamalı');
  assert.equal((await fetch(`${base}/candidates/${escaping.id}/photos/1`, { headers: auth })).status, 400, 'yalnız resim dosyası');

  // ── Onay ───────────────────────────────────────────────────────────────
  const approve = (id: string, body: unknown) =>
    fetch(`${base}/candidates/${id}/approve`, { method: 'POST', headers: jsonAuth, body: JSON.stringify(body) });

  const missingKind = await approve(cracker.id, { approvedBy: 'proje-sahibi', fields: crackerFields, ingredientsChecked: true });
  assert.equal(missingKind.status, 400, 'ürün türü açıkça seçilmeli');
  assert.equal(
    (await approve(cracker.id, { approvedBy: 'proje-sahibi', fields: crackerFields, productKind: 'general' })).status,
    400,
    'içindekiler fotoğrafla karşılaştırılmadan onay yok',
  );
  assert.equal(
    (await approve(cracker.id, { approvedBy: 'proje-sahibi', fields: crackerFields, productKind: 'yemek', ingredientsChecked: true })).status,
    400,
  );
  assert.equal((await approve(cracker.id, { approvedBy: '  ', fields: crackerFields, productKind: 'general', ingredientsChecked: true })).status, 400);
  assert.equal((await approve(cracker.id, { approvedBy: 'proje-sahibi', productKind: 'general' })).status, 400, 'alanlar gönderilmeli');
  assert.equal(
    (await approve(frontOnly.id, { approvedBy: 'proje-sahibi', fields: { ...emptyFields, productName: 'Islak Havlu', nutritionPer100: crackerFields.nutritionPer100 }, productKind: null })).status,
    400,
    'fotoğrafı olmayan bölümden alan onaylanmamalı',
  );
  assert.equal(getCurrentVerified(cracker.barcode), null, 'hatalı isteklerden kayıt oluşmamalı');

  const approved = await approve(cracker.id, {
    approvedBy: 'proje-sahibi',
    fields: crackerFields,
    productKind: 'general',
    ingredientsChecked: true,
  });
  assert.equal(approved.status, 200);
  const verified = getCurrentVerified(cracker.barcode)!;
  assert.equal(verified.approvedBy, 'proje-sahibi');
  assert.equal(verified.productKind, 'general');
  assert.equal(verified.productKindSource, 'approver');
  assert.equal((await approve(cracker.id, { approvedBy: 'proje-sahibi', fields: crackerFields, productKind: 'general', ingredientsChecked: true })).status, 409);

  const unknownKind = await approve(tracesOnly.id, {
    approvedBy: 'proje-sahibi',
    fields: { ...emptyFields, productName: 'Cips', traceStatementText: 'Soya içerebilir.' },
    productKind: null,
  });
  assert.equal(unknownKind.status, 200, 'içindekiler boşsa karşılaştırma işareti gerekmez; tür "bilinmiyor" olabilir');
  assert.equal(getCurrentVerified(tracesOnly.barcode)!.productKind, null);

  // ── Ret ────────────────────────────────────────────────────────────────
  const reject = (id: string, body: unknown) =>
    fetch(`${base}/candidates/${id}/reject`, { method: 'POST', headers: jsonAuth, body: JSON.stringify(body) });
  assert.equal((await reject(frontOnly.id, { rejectedBy: 'proje-sahibi' })).status, 400, 'neden seçilmeli');
  assert.equal((await reject(frontOnly.id, { rejectedBy: 'proje-sahibi', reasonCode: 'other' })).status, 400, 'açıklama gerekli');
  const rejected = await reject(frontOnly.id, { rejectedBy: 'proje-sahibi', reasonCode: 'not_food', note: 'ıslak havlu' });
  assert.equal(rejected.status, 200);
  assert.equal(getCandidate(frontOnly.id)!.rejectionReason, 'not_food: Gıda değil — ıslak havlu');
  assert.equal(getCurrentVerified(frontOnly.barcode), null, 'ret kayıt üretmemeli');
  assert.equal((await reject(frontOnly.id, { rejectedBy: 'proje-sahibi', reasonCode: 'not_food' })).status, 409);

  const rejectedList = await (await fetch(`${base}/candidates?status=rejected`, { headers: auth })).json();
  assert.deepEqual(rejectedList.candidates.map((item: { id: string }) => item.id), [frontOnly.id]);
});

// ── Etiketinde liste olmayan tek maddeli gıdalar (ADR-011) ────────────────
{
  const yes: [string, string | null, string][] = [
    ['ORTA BOY YUMURTA', 'Bili bili', 'Yumurta'],
    ["Gezen Tavuk Yumurtası 30'lu", null, 'Yumurta'],
    ['Pilavlık İthal Pirinç', 'EFSANE', 'Pirinç'],
    ['EFSANE Yerli Osmancık Pirinç 2500 g', 'Efsane', 'Pirinç'],
    ['YEŞİL MERCİMEK', 'tat', 'Yeşil mercimek'],
    ['BEYAZ NOHUT', 'tat', 'Nohut'],
    ['DOĞAL KAYNAK SUYU', 'ayran Su', 'Su'],
    ['Doğal Mineralli Su', 'Mercan su', 'Doğal mineralli su'],
    ['SÜZME ÇİÇEK BALI', 'Anavarza Bal', 'Bal'],
    ['TÜRK orta kavrulmuş KAHVESİ', 'KAHVE DÜNYASI', 'Kahve'],
    ['Buğday Nişastası', 'Dr. Oetker', 'Buğday nişastası'],
    ['Pilavlık Bulgur', null, 'Bulgur'],
    ['İRMİK', null, 'İrmik (buğday)'],
    ['% 100 pancar şekeridir', null, 'Şeker'],
  ];
  for (const [name, brand, expected] of yes) assert.equal(ingredientsFromFoodName(name, brand), expected, name);
  // Marka sözcüğü adın içinden silinip başka gıda üretilemez (alerjen incelemesi, bulgu 1).
  for (const [name, brand] of [
    ['Soya Sütü', 'Alpro Soya'], ['Yulaf Sütü', 'Yulaf'], ['Yulaf Sütü', 'Fomilk Yulaf'], ['Elma Suyu', 'Elma'], ['Elma Suyu', 'Elma Bahçesi'],
    ['Badem Sütü', 'Badem'], ['Susamlı Yumurta', 'Susamlı Köy'],
  ] as const) assert.equal(ingredientsFromFoodName(name, brand), null, `${brand}: ${name}`);
  // Sözlük dışı tek sözcük bile öneriyi düşürür: birleşik ya da işlenmiş ürün adından içerik yazılmaz.
  for (const name of [
    'Yumurtalı Erişte', 'Yumurta Akı Tozu', 'Pirinç Patlağı', 'Pirinç Unu', 'Karpuz-Çilek Aromalı Doğal Zengin Mineralli Gazlı İçecek',
    'Domates Suyu', 'Elma Suyu', 'Damla Sakızlı Türk Kahvesi', 'Laktozsuz Süt', 'Sütlü Nuriye', 'Çikolatalı Süt', 'Kavrulmuş Tuzlu Fındık',
    '%100 KARIŞIK', 'Pudra Şekeri', 'Vanilinli Şeker', 'Mısır Cipsi', 'Mısır İrmiği', 'Sade Kesme Makarna', 'Bıldırcın Yumurtası', 'Fat Milk',
    'Mercimek Çorbası', 'Pirinç Bulgur', 'Glutensiz Pirinç', 'Yağlı', '', null,
  ]) assert.equal(ingredientsFromFoodName(name, null), null, String(name));

  const eggFields: LabelFields = { ...emptyFields, productName: 'ORTA BOY YUMURTA', brand: 'Bili bili' };
  const photos = (['front', 'ingredients', 'nutrition'] as const).map((slot) => ({ slot, ref: `label-store/batch/${slot}.jpg`, attribution: null }));
  const base = { photoSource: 'intake' as const, photos, extractRead: read(eggFields), verifyRead: read({ ...eggFields, productName: 'YUMURTA' }) };
  assert.equal(foodNameIngredientsFor(base), 'Yumurta', 'ad yazımı farklı olsa da aynı gıda');
  const blocked: [string, Parameters<typeof foodNameIngredientsFor>[0]][] = [
    ['ön yüz yok', { ...base, photos: photos.slice(1) }],
    ['etiket yüzü yok', { ...base, photos: [photos[0]!, photos[2]!] }],
    ['katalog kaydı', { ...base, photoSource: 'manufacturer_catalog' }],
    ['liste okunamadı', { ...base, verifyRead: { ...read(eggFields), unreadableFields: ['ingredientsText'] } }],
    ['eser cümlesi okunamadı', { ...base, extractRead: { ...read(eggFields), unreadableFields: ['traceStatementText'] } }],
    ['bir okuma listeyi gördü', { ...base, verifyRead: read({ ...eggFields, ingredientsText: 'Yumurta, tuz' }) }],
    ['adlar farklı gıda', { ...base, verifyRead: read({ ...eggFields, productName: 'Pirinç' }) }],
    ['basılı cümle başka alerjen söylüyor', { ...base, extractRead: read({ ...eggFields, allergenStatementText: 'Süt içerir.' }) }],
    ['ad bir okumada yok', { ...base, verifyRead: read({ ...eggFields, productName: null }) }],
  ];
  for (const [why, input] of blocked) assert.equal(foodNameIngredientsFor(input), null, why);
}

await withServer(async (base) => {
  const eggFields: LabelFields = { ...emptyFields, productName: 'Yumurta' };
  const make = (barcode: string, fields: LabelFields) => {
    const created = createCandidate({
      barcode, photoSource: 'intake', observedAt: '2026-12-20T10:00:00.000Z',
      photos: [{ slot: 'front', ref: `label-store/batch/${barcode}-f.jpg`, attribution: null }, { slot: 'ingredients', ref: `label-store/batch/${barcode}-i.jpg`, attribution: null }],
    });
    recordExtraction(created.id, read(fields));
    return recordVerification(created.id, read(fields), []);
  };
  const post = (id: string, body: unknown) =>
    fetch(`${base}/candidates/${id}/approve`, {
      method: 'POST', headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'proje-sahibi', productKind: 'general', ...(body as object) }),
    });
  const egg = make('8695077068422', eggFields);
  assert.ok(labelReviewFlags(egg).some((flag) => flag.code === 'ingredients_from_food_name'));
  const detail = await (await fetch(`${base}/candidates/${egg.id}`, { headers: { [ADMIN_KEY_HEADER]: ADMIN_KEY } })).json();
  assert.equal(detail.foodNameIngredients, 'Yumurta');
  assert.equal(detail.candidate.extractRead.fields.ingredientsText, null, 'okuma değişmeden kalmalı');

  const filled = { ...eggFields, ingredientsText: 'Yumurta', ingredientsLang: 'tr', ingredientsOrigin: 'food_name' };
  assert.equal((await post(egg.id, { fields: filled })).status, 400, 'liste yok işareti olmadan onaylanamaz');
  assert.equal((await post(egg.id, { fields: filled, ingredientsChecked: true })).status, 400, 'karşılaştırma işareti yerine geçmez');
  assert.equal((await post(egg.id, { fields: { ...filled, ingredientsText: 'Pirinç' }, noIngredientsListChecked: true })).status, 400, 'öneriden farklı metin');
  assert.equal((await post(egg.id, { fields: { ...filled, ingredientsOrigin: 'tahmin' }, ingredientsChecked: true })).status, 400, 'geçersiz köken');
  assert.equal((await post(egg.id, { fields: { ...filled, productName: 'Yumurtalı Erişte' }, noIngredientsListChecked: true })).status, 400, 'ad düzeltilince öneri düşer');
  assert.equal((await post(egg.id, { fields: { ...filled, allergenStatementText: 'Gluten içerir.' }, noIngredientsListChecked: true })).status, 400, 'cümle başka alerjen söylüyor');
  for (const typed of ['yumurta', 'Tavuk Yumurtası', 'Yumurta']) {
    assert.equal((await post(egg.id, { fields: { ...eggFields, ingredientsText: typed }, ingredientsChecked: true })).status, 400, 'ad, basılı liste diye geçemez');
  }
  assert.equal((await post(egg.id, { fields: filled, noIngredientsListChecked: true })).status, 200);
  assert.equal(getCurrentVerified('8695077068422')!.fields.ingredientsOrigin, 'food_name');

  const cracker = make('8695077000644', { ...emptyFields, productName: 'Yumurtalı Kraker' });
  assert.equal((await post(cracker.id, { fields: { ...cracker.extractRead!.fields, ingredientsText: 'Yumurta', ingredientsOrigin: 'food_name' }, noIngredientsListChecked: true })).status, 400);
  assert.throws(() => {
    const created = createCandidate({ barcode: '8695077048516', photoSource: 'intake', observedAt: '2026-12-20T10:00:00.000Z', photos: [{ slot: 'ingredients', ref: 'label-store/batch/x.jpg', attribution: null }] });
    recordExtraction(created.id, read({ ...eggFields, ingredientsText: 'Yumurta', ingredientsOrigin: 'food_name' }));
  }, /okumada bulunamaz/);
});

rmSync(fixtureDir, { recursive: true, force: true });
console.log('LABEL_REVIEW_ROUTES_SMOKE_OK');
