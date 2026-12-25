/**
 * RafSkoru — Intake barkod lookup sözleşmesi
 * apps/backend/src/intake/lookup.smoke.ts
 *
 * GTIN doğrulama ve katalog erişimi MEVCUT modüllerden (normalize.ts,
 * catalog.ts) gerçek biçimde çağrılır — sahte/kopya bir uygulama yazılmaz.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadCatalog } from '../catalog/catalog.js';
import {
  __resetLabelStoreDbForTesting,
  approveCandidate,
  createCandidate,
  recordExtraction,
  recordVerification,
} from '../labelStore/db.js';
import type { LabelFields, LabelRead } from '../labelStore/types.js';
import type { OffImportRecord } from '../tools/offTurkey/normalize.js';

import { __resetUnverifiedBarcodeNamesCacheForTesting } from './barcodeNames.js';

import { createSubmission, markSlotReceived, __resetIntakeDbForTesting } from './db.js';
import { evaluateBarcodeLookup } from './lookup.js';

const BASE_PROVENANCE: OffImportRecord['provenance'] = {
  source: 'off',
  license: 'ODbL-1.0',
  url: 'https://world.openfoodfacts.org/product/0000000000000',
  observedAt: '2026-09-01T00:00:00.000Z',
  fetchedAt: '2026-09-21T00:00:00.000Z',
};

function makeRecord(overrides: Partial<OffImportRecord>): OffImportRecord {
  return {
    gtin: '8690504000013',
    name: 'Test Ürünü',
    brand: 'Test Marka',
    quantity: null,
    categories: [],
    imageUrl: null,
    ingredientsText: null,
    ingredientsLang: null,
    allergens: { declared: [], traces: [], rawDeclared: [], rawTraces: [], dataStatus: 'unknown_or_unverified' },
    nutriscoreGrade: null,
    offGradeRaw: null,
    novaGroup: null,
    nutrition100g: {
      energyKcal: null,
      fat: null,
      saturatedFat: null,
      carbohydrates: null,
      sugars: null,
      fiber: null,
      proteins: null,
      salt: null,
    },
    additives: [],
    provenance: BASE_PROVENANCE,
    missingFields: [],
    completeness: 'insufficient',
    ...overrides,
  };
}

const COMPLETE_GTIN = '8690504000013';
const MISSING_FIELDS_GTIN = '8690504000020';
const NOT_IN_CATALOG_GTIN = '8690504000037';
const DUPLICATE_GTIN = '8690504000044';
const INVALID_GTIN = '1234567890123';

const completeRecord = makeRecord({
  gtin: COMPLETE_GTIN,
  imageUrl: 'https://example.com/front.jpg',
  ingredientsText: 'Süt, şeker.',
  allergens: { declared: ['milk'], traces: [], rawDeclared: ['en:milk'], rawTraces: [], dataStatus: 'present' },
  nutriscoreGrade: 'c',
  novaGroup: 2,
  nutrition100g: {
    energyKcal: 250,
    fat: 5,
    saturatedFat: 3,
    carbohydrates: 20,
    sugars: 15,
    fiber: 0,
    proteins: 6,
    salt: 0.2,
  },
});

const missingFieldsRecord = makeRecord({
  gtin: MISSING_FIELDS_GTIN,
  imageUrl: 'https://example.com/front.jpg', // 'front' eksik DEĞİL
  ingredientsText: null, // 'ingredients' eksik
  nutriscoreGrade: null,
  novaGroup: null, // 'nutrition' eksik (nutriscore/nova/çekirdek besinler)
});

const fixtureDir = mkdtempSync(join(tmpdir(), 'rafskoru-intake-lookup-'));
const catalogPath = join(fixtureDir, 'products.jsonl');
writeFileSync(catalogPath, `${JSON.stringify(completeRecord)}\n${JSON.stringify(missingFieldsRecord)}\n`);
loadCatalog(catalogPath);

__resetIntakeDbForTesting(':memory:');

// ── Geçersiz GTIN (checksum başarısız) ────────────────────────────────────
{
  const result = evaluateBarcodeLookup(INVALID_GTIN, 'MRS-01');
  assert.equal(result.status, 'invalid_gtin');
  assert.deepEqual(result.neededSlots, []);
}

// ── Katalogda var, verisi tam → foto istenmez ────────────────────────────
{
  const result = evaluateBarcodeLookup(COMPLETE_GTIN, 'MRS-01');
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.neededSlots, []);
  assert.equal(result.productName, 'Test Ürünü');
  assert.equal(result.brand, 'Test Marka', 'gönüllü elindeki ürünle karşılaştırsın diye marka da dönmeli');
}

// ── Katalogda var ama eksik: içindekiler + besin değerleri ───────────────
{
  const result = evaluateBarcodeLookup(MISSING_FIELDS_GTIN, 'MRS-01');
  assert.equal(result.status, 'missing_fields');
  assert.deepEqual(result.neededSlots, ['front', 'ingredients', 'nutrition'], 'bir yüz eksikse üçü birden istenmeli');
}

// ── Katalogda hiç yok → yeni ürün, 3 fotoğraf ────────────────────────────
{
  const result = evaluateBarcodeLookup(NOT_IN_CATALOG_GTIN, 'MRS-01');
  assert.equal(result.status, 'new');
  assert.deepEqual(result.neededSlots, ['front', 'ingredients', 'nutrition']);
  // Ad uydurulmaz: katalogda yoksa ad ve marka açıkça bilinmiyor (null) döner.
  assert.equal(result.productName, null);
  assert.equal(result.brand, null);
}

// ── Bu araçla zaten toplanmış (BAŞKA gönüllü, taze kayıt) → mükerrer ─────
{
  createSubmission({
    barcode: DUPLICATE_GTIN,
    volunteerCode: 'MRS-01',
    marketChain: 'migros',
    city: 'istanbul',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front', 'ingredients', 'nutrition'],
    clientCreatedAt: new Date().toISOString(),
  });

  const result = evaluateBarcodeLookup(DUPLICATE_GTIN, 'MRS-02');
  assert.equal(result.status, 'duplicate');
  assert.deepEqual(result.neededSlots, []);
  assert.equal(result.volunteerCode, 'MRS-01');
  assert.ok(result.collectedAt);
  assert.equal(result.productName, null, 'katalogda olmayan mükerrer barkodda ad uydurulmamalı');

  // Mükerrer kontrolü katalogdan ÖNCE gelir: bu barkod katalogda olsa bile
  // (burada değil ama prensipte) yine "duplicate" dönmeli — zaten dönüyor
  // çünkü findSubmissionByBarcode katalog kontrolünden önce çağrılıyor.
}

// ── Tüm slotları gelmiş (tamamlanmış) kayıt → aynı gönüllü de olsa kilitli
// kalır (bkz. görev onayı, madde 4b: yalnız YARIM KALAN kayıtlar yeniden açılır) ─
const COMPLETED_SUBMISSION_GTIN = '8690504000068';
{
  const submission = createSubmission({
    barcode: COMPLETED_SUBMISSION_GTIN,
    volunteerCode: 'MRS-01',
    marketChain: 'migros',
    city: 'istanbul',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front'],
    clientCreatedAt: new Date().toISOString(),
  });
  markSlotReceived(submission.id, 'front');

  const resultSameVolunteer = evaluateBarcodeLookup(COMPLETED_SUBMISSION_GTIN, 'MRS-01');
  assert.equal(resultSameVolunteer.status, 'duplicate', 'tamamlanmış kayıt aynı gönüllü için de kilitli kalmalı');
}

// ── Yarım kalan kayıt + AYNI gönüllü tekrar dener → barkod hemen yeniden
// açılır, eski kayıt silinmez ("terk edilmiş" işaretlenir) ───────────────
const SAME_VOLUNTEER_RETRY_GTIN = '8690504000075';
{
  const firstAttempt = createSubmission({
    barcode: SAME_VOLUNTEER_RETRY_GTIN,
    volunteerCode: 'MRS-01',
    marketChain: 'migros',
    city: 'istanbul',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front', 'ingredients', 'nutrition'],
    clientCreatedAt: new Date().toISOString(),
  });
  markSlotReceived(firstAttempt.id, 'front'); // yarım kalmış — ingredients/nutrition eksik

  const retryResult = evaluateBarcodeLookup(SAME_VOLUNTEER_RETRY_GTIN, 'MRS-01');
  assert.equal(retryResult.status, 'new', "aynı gönüllü tekrar denediğinde barkod 'yeni' gibi yeniden açılmalı");
  assert.deepEqual(retryResult.neededSlots, ['front', 'ingredients', 'nutrition']);

  // Başka bir gönüllü hâlâ kilitli görür — eski kayıt "terk edilmiş" olsa da
  // bu, SADECE aynı gönüllünün erişimini açar.
  const otherVolunteerResult = evaluateBarcodeLookup(SAME_VOLUNTEER_RETRY_GTIN, 'MRS-02');
  assert.equal(otherVolunteerResult.status, 'new', 'eski kayıt terk edildiği için barkod artık serbest');
}

// ── Yarım kalan kayıt + 2 SAAT geçmiş (FARKLI gönüllü) → barkod yeniden
// açılır — gerçek saat beklemek yerine Date.now() ileri sarılır ─────────
const STALE_GTIN = '8690504000082';
{
  const submission = createSubmission({
    barcode: STALE_GTIN,
    volunteerCode: 'MRS-01',
    marketChain: 'migros',
    city: 'istanbul',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front'],
    clientCreatedAt: new Date().toISOString(),
  });
  assert.ok(submission.id);

  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 60 * 60 * 1000 + 1_000;
  try {
    const result = evaluateBarcodeLookup(STALE_GTIN, 'MRS-02');
    assert.equal(result.status, 'new', '2 saat geçtikten sonra FARKLI bir gönüllü de barkodu yeniden açabilmeli');
    assert.deepEqual(result.neededSlots, ['front', 'ingredients', 'nutrition']);
  } finally {
    Date.now = realNow;
  }
}

rmSync(fixtureDir, { recursive: true, force: true });
// ── Onaylı etiket kaydı karşıladığı fotoğrafları istemez (İş 1.5d) ───────
{
  __resetLabelStoreDbForTesting(':memory:');
  const VERIFIED_ONLY_GTIN = '8690504000099';
  const CANDIDATE_ONLY_GTIN = '8690504000105';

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
  const approveWith = (barcode: string, fields: LabelFields, approve = true, withFront = false) => {
    const candidate = createCandidate({
      barcode,
      photoSource: 'intake',
      photos: [
        { slot: 'ingredients', ref: `intake/photos/${barcode}-ingredients.jpg`, attribution: null },
        ...(withFront ? [{ slot: 'front' as const, ref: `intake/photos/${barcode}-front.jpg`, attribution: null }] : []),
      ],
      observedAt: '2026-11-10T09:30:00.000Z',
    });
    const read: LabelRead = { reader: 'desktop_session', model: null, readAt: '2026-11-14T12:00:00.000Z', fields, unreadableFields: [] };
    recordExtraction(candidate.id, read);
    recordVerification(candidate.id, read, []);
    if (approve) approveCandidate(candidate.id, { approvedBy: 'proje-sahibi', productKind: null });
  };

  // Katalogda eksik ürün: onaylı içindekiler var, besin tablosu yok → üç yüz birden istenir.
  approveWith(MISSING_FIELDS_GTIN, { ...emptyFields, ingredientsText: 'Süt, şeker.' });
  const partial = evaluateBarcodeLookup(MISSING_FIELDS_GTIN, 'MRS-01');
  assert.equal(partial.status, 'missing_fields');
  assert.deepEqual(partial.neededSlots, ['front', 'ingredients', 'nutrition']);

  // Katalogda yok, onaylı kayıt tam ama ön yüz fotoğrafı yok → üç yüz birden istenir
  // (ürün adı fotoğraf kanıtının yerine geçmez).
  const fullFields: LabelFields = {
    ...emptyFields,
    productName: 'Fıstık Ezmesi',
    ingredientsText: 'Yer fıstığı',
    nutritionPer100: { basis: '100g', energyKcal: 638, fat: 54, saturatedFat: 7.6, carbohydrates: 7.6, sugars: 4, fiber: null, protein: 25, salt: 0 },
  };
  approveWith(VERIFIED_ONLY_GTIN, fullFields);
  const noFront = evaluateBarcodeLookup(VERIFIED_ONLY_GTIN, 'MRS-01');
  assert.equal(noFront.status, 'missing_fields');
  assert.deepEqual(noFront.neededSlots, ['front', 'ingredients', 'nutrition']);
  assert.equal(noFront.productName, 'Fıstık Ezmesi');

  // Ön yüz fotoğrafıyla onaylanmış yeni sürüm → fotoğraf istenmez.
  approveWith(VERIFIED_ONLY_GTIN, fullFields, true, true);
  const full = evaluateBarcodeLookup(VERIFIED_ONLY_GTIN, 'MRS-01');
  assert.equal(full.status, 'complete');
  assert.deepEqual(full.neededSlots, []);

  // Üretici kataloğundan onaylı kayıt bilgiyi karşılar: gönüllüden fotoğraf
  // istenmez (numune doğrulaması ayrıdır); ad gösterilir.
  {
    const CATALOG_GTIN = '8690504000198';
    const pages = ['front', 'ingredients', 'nutrition'] as const;
    const candidate = createCandidate({
      barcode: CATALOG_GTIN,
      photoSource: 'manufacturer_catalog',
      photos: pages.map((slot) => ({ slot, ref: 'label-store/katalog/ornek/sayfa-05.jpg', attribution: 'Örnek katalog, s. 5' })),
      observedAt: '2025-03-01T00:00:00.000Z',
    });
    const catalogRead: LabelRead = { reader: 'pdf_text', model: null, readAt: '2026-12-21T12:00:00.000Z', fields: fullFields, unreadableFields: [] };
    recordExtraction(candidate.id, catalogRead);
    recordVerification(candidate.id, catalogRead, []);
    approveCandidate(candidate.id, { approvedBy: 'proje-sahibi', productKind: null });
    const fromCatalog = evaluateBarcodeLookup(CATALOG_GTIN, 'MRS-01');
    assert.equal(fromCatalog.status, 'complete', 'onaylı katalog kaydı fotoğraf istetmemeli');
    assert.deepEqual(fromCatalog.neededSlots, []);
    assert.equal(fromCatalog.productName, 'Fıstık Ezmesi');
  }

  // Yalnız ADAY kayıt fotoğrafı gereksiz yapmaz.
  approveWith(CANDIDATE_ONLY_GTIN, { ...emptyFields, productName: 'Aday', ingredientsText: 'Un' }, false);
  const candidateOnly = evaluateBarcodeLookup(CANDIDATE_ONLY_GTIN, 'MRS-01');
  assert.equal(candidateOnly.status, 'new');
  assert.deepEqual(candidateOnly.neededSlots, ['front', 'ingredients', 'nutrition']);
}

// ── Yeniden çekim: gönüllü fotoğrafı okunmuş ama yetmemiş (teyit, retakeAfter) ─────────────
// Kayıt yeniden çekim isteğinden ÖNCE gönderildiyse "zaten toplandı" denmez, istenen yüzler
// sorulur; eski kayıt silinmez (terk edilmiş olur). Yeni kayıt sonradan geldiği için döngü yok.
{
  const RETAKE_GTIN = '8690504000112';
  const dir = mkdtempSync(join(tmpdir(), 'rafskoru-intake-retake-'));
  const needsPath = join(dir, 'toplama-ihtiyac.json');
  const old = createSubmission({
    barcode: RETAKE_GTIN,
    volunteerCode: 'MRS-02',
    marketChain: 'a101',
    marketChainOther: null,
    city: 'adana',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front'],
    clientCreatedAt: new Date().toISOString(),
  });
  markSlotReceived(old.id, 'front');

  // Yeniden çekim zamanı kayıttan ÖNCE → hâlâ "zaten toplandı".
  const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  writeFileSync(needsPath, JSON.stringify({ products: { [RETAKE_GTIN]: { status: 'teyit', neededSlots: ['ingredients'], retakeAfter: before } } }));
  assert.equal(evaluateBarcodeLookup(RETAKE_GTIN, 'MRS-01', { collectionNeedsFilePath: needsPath }).status, 'duplicate');

  // Yeniden çekim zamanı kayıttan SONRA → ürün yeniden, üç yüzüyle istenir.
  const after = new Date(Date.now() + 60 * 1000).toISOString();
  writeFileSync(needsPath, JSON.stringify({ products: { [RETAKE_GTIN]: { status: 'teyit', neededSlots: ['ingredients'], retakeAfter: after, note: 'Liste kıvrımda kesik' } } }));
  const retake = evaluateBarcodeLookup(RETAKE_GTIN, 'MRS-01', { collectionNeedsFilePath: needsPath });
  assert.equal(retake.status, 'missing_fields');
  assert.deepEqual(retake.neededSlots, ['front', 'ingredients', 'nutrition'], 'yeniden çekimde üç yüz birden istenmeli');
  assert.equal(retake.needReason, 'teyit');

  // retakeAfter yoksa eski davranış: tamamlanmış kayıt "zaten toplandı".
  const other = createSubmission({
    barcode: '8690504000129',
    volunteerCode: 'MRS-02',
    marketChain: 'a101',
    marketChainOther: null,
    city: 'adana',
    category: 'atistirmalik',
    status: 'new',
    requestedSlots: ['front'],
    clientCreatedAt: new Date().toISOString(),
  });
  markSlotReceived(other.id, 'front');
  writeFileSync(needsPath, JSON.stringify({ products: { '8690504000129': { status: 'teyit', neededSlots: ['ingredients'] } } }));
  assert.equal(evaluateBarcodeLookup('8690504000129', 'MRS-01', { collectionNeedsFilePath: needsPath }).status, 'duplicate');
  rmSync(dir, { recursive: true, force: true });
}

// Doğrulanmamış barkod–ad listesi (2026-12-22): yalnız katalogda/onaylı kayıtta ad yoksa
// gösterilir, nameUnverified işaretlenir; fotoğraf kararı değişmez.
{
  const dir = mkdtempSync(join(tmpdir(), 'rafskoru-names-'));
  const namesPath = join(dir, 'barkod-adlari.json');
  const emptyNeeds = join(dir, 'yok.json');
  const LISTED_GTIN = '8690504000501';
  const UNLISTED_GTIN = '8690504000518';
  writeFileSync(
    namesPath,
    JSON.stringify({
      products: {
        [LISTED_GTIN]: { name: 'Listeden Ürün 500 g', brand: 'Liste Marka' },
        [COMPLETE_GTIN]: { name: 'Yanlış Ad', brand: 'Yanlış Marka' },
        '123': { name: 'geçersiz barkod' },
        [UNLISTED_GTIN.replace(/8$/, '9')]: { name: '   ' },
      },
    }),
  );
  __resetUnverifiedBarcodeNamesCacheForTesting();
  const opts = { collectionNeedsFilePath: emptyNeeds, barcodeNamesFilePath: namesPath };

  const listed = evaluateBarcodeLookup(LISTED_GTIN, 'MRS-01', opts);
  assert.equal(listed.status, 'new');
  assert.deepEqual(listed.neededSlots, ['front', 'ingredients', 'nutrition'], 'ad listesi fotoğraf isteğini değiştirmemeli');
  assert.equal(listed.productName, 'Listeden Ürün 500 g');
  assert.equal(listed.brand, 'Liste Marka');
  assert.equal(listed.nameUnverified, true);

  const catalogFirst = evaluateBarcodeLookup(COMPLETE_GTIN, 'MRS-01', opts);
  assert.notEqual(catalogFirst.productName, 'Yanlış Ad', 'katalog adı listeden önce gelmeli');
  assert.equal(catalogFirst.nameUnverified, undefined);

  const unlisted = evaluateBarcodeLookup(UNLISTED_GTIN, 'MRS-01', opts);
  assert.equal(unlisted.productName, null);
  assert.equal(unlisted.nameUnverified, undefined);

  writeFileSync(namesPath, '{bozuk');
  const broken = evaluateBarcodeLookup(LISTED_GTIN, 'MRS-01', opts);
  assert.equal(broken.productName, null, 'bozuk dosyada ad uydurulmamalı');
  assert.equal(broken.status, 'new');

  __resetUnverifiedBarcodeNamesCacheForTesting();
  rmSync(dir, { recursive: true, force: true });
}

console.log('INTAKE_LOOKUP_SMOKE_OK');
