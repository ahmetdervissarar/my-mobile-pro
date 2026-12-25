/**
 * RafSkoru — Bekleyen ürünler sözleşmesi (ADR-012)
 * apps/backend/src/labelStore/heldRoutes.smoke.ts
 *
 * Korunan kurallar:
 *   - yönetici anahtarı olmadan hiçbir uç çalışmaz; dosya yolu istemciye verilmez
 *   - taslak hiçbir onaylı kayda dönüşmez; okumalar değişmez
 *   - fotoğrafı olmayan bölüm, işaretsiz onay ve geçersiz barkod reddedilir
 *   - okumada görülen alerjen son metinden düşerse AYRICA onay istenir
 *   - aday + onaylı sürüm + kapanış tek işlemdedir
 *   - yüklenen dosyanın türü baytlarından anlaşılır, üst verisi silinir
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import express from 'express';

import { ADMIN_KEY_HEADER } from '../intake/auth.js';
import { productFactsFromVerifiedLabel } from '../price/productFacts/verifiedLabelFacts.js';
import {
  __resetLabelStoreDbForTesting,
  approveHeldProduct,
  createCandidate,
  createHeldProduct,
  getCandidate,
  getCurrentVerified,
  getHeldProduct,
  getVerifiedRevision,
  listCandidatesForBarcode,
  recordExtraction,
} from './db.js';
import { parseTakenOn } from './held.js';
import { stripImageMetadata } from './imageMetadata.js';
import { createLabelReviewRouter } from './reviewRoutes.js';
import type { CreateHeldProductInput, HeldPhoto, LabelFields, LabelPhotoSlot, LabelRead } from './types.js';

__resetLabelStoreDbForTesting(':memory:');
const fixtureDir = mkdtempSync(join(tmpdir(), 'rafskoru-held-'));
const photoRoot = join(fixtureDir, 'data');
mkdirSync(join(photoRoot, 'label-store', 'batch'), { recursive: true });

const segment = (marker: number, payload: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};
const scan = Buffer.concat([segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56])]);
const jpegHead = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0xxxxxxxxx'))]);
const EOI = Buffer.from([0xff, 0xd9]);
const JPEG = Buffer.concat([jpegHead, segment(0xe1, Buffer.from('Exif\0\0GPS-KONUM')), segment(0xfe, Buffer.from('YORUM')), segment(0xdb, Buffer.alloc(65, 1)), scan, EOI, Buffer.from('GIZLI-IKINCI-RESIM'), EOI]);
writeFileSync(join(photoRoot, 'label-store', 'batch', 'a.jpg'), JPEG);

// ── Üst veri silme ───────────────────────────────────────────────────────
{
  const clean = stripImageMetadata(JPEG, 'jpeg')!;
  assert.deepEqual(clean, Buffer.concat([jpegHead, segment(0xdb, Buffer.alloc(65, 1)), scan, EOI]), 'yalnız görüntü bölümleri kalır');
  assert.equal(stripImageMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x00]), 'jpeg'), null, 'bozuk dosya reddedilir');
  const chunk = (type: string, data: string) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), Buffer.from(data), Buffer.alloc(4)]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = Buffer.concat([sig, chunk('IHDR', 'x'), chunk('eXIf', 'GPS'), chunk('tEXt', 'ad'), chunk('IDAT', 'y'), chunk('IEND', '')]);
  assert.deepEqual(stripImageMetadata(png, 'png'), Buffer.concat([sig, chunk('IHDR', 'x'), chunk('IDAT', 'y'), chunk('IEND', '')]));
}

// ── Çekim günü ───────────────────────────────────────────────────────────
{
  const now = new Date('2026-12-23T06:00:00.000Z');
  assert.equal(parseTakenOn('2026-12-20', now), '2026-12-20T12:00:00.000Z');
  assert.equal(parseTakenOn('2026-12-23', now), now.toISOString(), 'bugün: gözlem zamanı gelecekte olamaz');
  for (const bad of ['2026-12-25', '2026-02-31', '20.12.2026', undefined, '1999-01-01']) assert.throws(() => parseTakenOn(bad, now));
}

const empty: LabelFields = {
  productName: null, brand: null, quantityText: null, ingredientsText: null, ingredientsLang: null,
  allergenStatementText: null, traceStatementText: null, nutritionPer100: null,
};
const nutrition = { basis: '100g' as const, energyKcal: 480, fat: 20, saturatedFat: 9, carbohydrates: 65, sugars: 4, fiber: null, protein: 8, salt: 1.2 };
const wafer: LabelFields = {
  ...empty, productName: 'Gofret', brand: 'Marka', ingredientsText: 'Buğday unu, şeker, fındık', ingredientsLang: 'tr',
  allergenStatementText: 'Gluten ve fındık içerir.', traceStatementText: 'Süt içerebilir.', nutritionPer100: nutrition,
};
const read = (fields: LabelFields): LabelRead => ({ reader: 'desktop_session', model: 'okuyucu', readAt: '2026-12-20T10:00:00.000Z', fields, unreadableFields: [], notes: null });
const photo = (id: string, slot: LabelPhotoSlot | null, takenAt = '2026-12-10T09:00:00.000Z'): HeldPhoto => ({ id, slot, ref: 'label-store/batch/a.jpg', attribution: null, takenAt, origin: 'batch' });
let counter = 0;
const hold = (barcode: string, extra: Partial<CreateHeldProductInput> = {}) =>
  createHeldProduct({
    sourceKey: `parti/${barcode}/${counter++}`, barcode, batch: 'parti', title: null, kind: 'missing', reason: 'parlama', needed: null, photoSource: 'intake',
    photos: [photo('on', 'front'), photo('arka', 'ingredients')], declaredProductKind: null, barcodeEvidence: null, firstRead: null, secondRead: null, ...extra,
  }).held;

const KEY = 'test-admin-key';
process.env.INTAKE_ADMIN_KEY = KEY;
const app = express();
app.use('/api/label-review', createLabelReviewRouter({ photoRootDir: photoRoot }));
const server = app.listen(0);
await new Promise((done) => server.once('listening', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/label-review/held`;
const call = async (path: string, init: RequestInit = {}, key = KEY) => {
  const response = await fetch(base + path, { ...init, headers: { ...(init.headers as Record<string, string>), [ADMIN_KEY_HEADER]: key } });
  return { status: response.status, body: (await response.json().catch(() => null)) as any };
};
const post = (path: string, body: unknown) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const approval = (fields: Partial<LabelFields>, extra: Record<string, unknown> = {}) => ({
  approvedBy: 'proje-sahibi', barcode: '8690000000012', fields: { ...wafer, ...fields }, productKind: 'general',
  barcodeChecked: true, reasonChecked: true, ingredientsChecked: true, ...extra,
});
/** Sunucunun istediği ek onaylar: tokens isteğe aynen geri gider, codes özetsiz hâlidir. */
const tokens = (result: { body: any }): string[] => (result.body.confirmations ?? []).map((item: { code: string }) => item.code);
const codes = (result: { body: any }) => tokens(result).map((token) => token.split('#')[0]!).sort();

try {
  const other = { ...wafer, allergenStatementText: null, nutritionPer100: { ...nutrition, sugars: 14 } };
  const held = hold('8690000000012', { firstRead: read(wafer), secondRead: read(other) });

  assert.equal((await call('', {}, 'yanlis')).status, 401, 'anahtarsız liste yok');
  assert.equal((await call(`/${held.id}/approve`, { method: 'POST' }, 'yanlis')).status, 401);
  assert.equal((await call('/yok')).status, 404);

  const detail = await call(`/${held.id}`);
  assert.equal(detail.body.held.photos.length, 2);
  assert.ok(!JSON.stringify(detail.body).includes('a.jpg'), 'dosya yolu istemciye verilmez');
  assert.equal((await call(`/${held.id}/photos/on`)).status, 200);
  assert.equal((await call(`/${held.id}/photos/baska`)).status, 404);

  // Yeniden içe alma aynı kaydı çoğaltmaz.
  assert.equal(createHeldProduct({ ...held, firstRead: null, secondRead: null }).created, false);
  // Elle giriş makine okuması yerine geçemez.
  const human = { ...read(wafer), reader: 'human_entry' as const };
  assert.throws(() => hold('8690000000098', { firstRead: human }));
  const bare = createCandidate({ barcode: '8690000000098', photoSource: 'intake', photos: [{ slot: 'front', ref: 'x', attribution: null }], observedAt: '2026-12-10T09:00:00.000Z' });
  assert.throws(() => recordExtraction(bare.id, human));

  // ── Taslak ───────────────────────────────────────────────────────────
  const revision = getVerifiedRevision();
  const draft = { barcode: '86900', text: { productName: 'Yarım', bilinmeyen: 'x' }, nutrition: { fat: '<0,5' }, basis: '100g', noNutrition: false, noIngredientsList: false, productKind: 'general' };
  const saved = await post(`/${held.id}/draft`, { draft, photoSlots: { on: null } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.held.draft.nutrition.fat, '<0,5', 'taslak yazıldığı gibi durur');
  assert.ok(!('bilinmeyen' in saved.body.held.draft.text));
  assert.equal(saved.body.held.photos[0].slot, null);
  assert.equal(getCurrentVerified('8690000000012'), null, 'taslak yayına çıkmaz');
  assert.equal(listCandidatesForBarcode('8690000000012').length, 0);
  assert.equal(getVerifiedRevision(), revision);
  assert.equal((await post(`/${held.id}/draft`, { draft, photoSlots: { yok: 'front' } })).status, 400);
  await post(`/${held.id}/draft`, { draft, photoSlots: { on: 'front' } });

  // ── Zorunlu koşullar ─────────────────────────────────────────────────
  const refused: [string, Record<string, unknown>][] = [
    ['barkod işareti', { barcodeChecked: false }],
    ['neden işareti', { reasonChecked: false }],
    ['karşılaştırma işareti', { ingredientsChecked: false }],
    ['geçersiz barkod', { barcode: '8690000000013' }],
    ['onaylayan', { approvedBy: ' ' }],
    ['ürün türü', { productKind: 'uydurma' }],
    ['adsız ürün', { fields: { ...wafer, productName: null } }],
    ['içindekiler fotoğrafı yok', { photoSlots: { arka: null } }],
    ['yalnız barkod fotoğrafı', { photoSlots: { arka: null, on: 'barcode' } }],
    ['hiç fotoğraf seçilmemiş', { photoSlots: { arka: null, on: null } }],
    ['liste görülmüş ürün addan doldurulamaz', { noIngredientsList: true }],
  ];
  for (const [label, extra] of refused) assert.equal((await post(`/${held.id}/approve`, approval({}, extra))).status, 400, label);
  const { productKind: _kind, ...noKind } = approval({});
  assert.equal((await post(`/${held.id}/approve`, noKind)).status, 400, 'tür açıkça seçilir');

  // ── Ek onaylar ───────────────────────────────────────────────────────
  const lossy = await post(`/${held.id}/approve`, approval({
    ingredientsText: 'Buğday unu, şeker', allergenStatementText: null, traceStatementText: null, nutritionPer100: { ...nutrition, energyKcal: 100, sugars: null, saturatedFat: 30 },
  }));
  assert.equal(lossy.status, 409);
  assert.deepEqual(codes(lossy), ['allergenStatementText_blank', 'allergens_dropped', 'energy_mismatch', 'nutrients_blank', 'nutrition_impossible', 'traceStatementText_blank']);
  const droppedMessage = lossy.body.confirmations.find((item: any) => item.code.startsWith('allergens_dropped#')).message;
  assert.match(droppedMessage, /süt/);
  assert.match(droppedMessage, /sert kabuklu yemiş/);
  assert.equal(getHeldProduct(held.id)!.status, 'open', 'onaylatılmadan kayıt olmaz');
  assert.deepEqual(codes(await post(`/${held.id}/approve`, approval({ ingredientsText: null }))), ['ingredients_blank']);

  // ── Onay ─────────────────────────────────────────────────────────────
  const typed = { ingredientsOrigin: 'food_name' as const, nutritionPer100: { ...nutrition, sugars: 24 } };
  const done = await post(`/${held.id}/approve`, approval(typed));
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const verified = getCurrentVerified('8690000000012')!;
  assert.equal(verified.fields.ingredientsOrigin, undefined, 'köken işaretini istemci veremez');
  assert.deepEqual(verified.manualFields, ['nutritionPer100.sugars'], 'yalnız insanın yazdığı alan işaretlenir');
  assert.equal(getVerifiedRevision(), revision + 1);
  const candidate = getCandidate(verified.candidateId)!;
  assert.equal(candidate.status, 'approved');
  assert.deepEqual(candidate.extractRead!.fields, wafer, 'makine okuması değişmez');
  assert.equal(candidate.humanEntry!.reader, 'human_entry');
  assert.equal(candidate.humanEntry!.fields.nutritionPer100!.sugars, 24);
  assert.equal(getHeldProduct(held.id)!.candidateId, candidate.id);
  assert.equal((await post(`/${held.id}/approve`, approval(typed))).status, 409, 'ikinci onay olmaz');
  assert.equal(listCandidatesForBarcode('8690000000012').length, 1);
  assert.equal((await post(`/${held.id}/draft`, { draft })).status, 409);
  // Elle girilen beyan mevcut alerjen yoluna aynen gider.
  const facts = productFactsFromVerifiedLabel(verified).facts;
  assert.equal(facts.allergenStatementText?.includes('Gluten ve fındık içerir.'), true);

  // ── Var olan onaylı kaydın yerine geçme + barkod düzeltme ────────────
  const again = hold('8690000000029', { firstRead: read(wafer), secondRead: read(wafer), barcodeEvidence: 'volunteer_entry' });
  const replace = await post(`/${again.id}/approve`, approval({}));
  assert.deepEqual(codes(replace), ['barcode_changed', 'replaces_verified']);
  assert.equal((await post(`/${again.id}/approve`, approval({}, { confirmed: tokens(replace) }))).status, 200);
  assert.equal(getCurrentVerified('8690000000012')!.version, 2);
  assert.deepEqual(getCurrentVerified('8690000000012')!.manualFields, []);
  assert.equal(getHeldProduct(again.id)!.barcode, '8690000000029', 'gelen numara kayıtta kalır');
  assert.equal(getCandidate(getCurrentVerified('8690000000012')!.candidateId)!.barcodeEvidence, null);

  // Fotoğrafta görülmeyen barkod ve OFF'tan alınmış yüz ayrıca onaylatılır.
  const off = { ...photo('off', 'front', '2025-03-01T12:00:00.000Z'), attribution: 'Open Food Facts katkıcıları — CC BY-SA — x — fotoğraf tarihi 2025-03-01' };
  const borrowed = hold('8690000000074', { barcodeEvidence: 'volunteer_entry', photos: [off, photo('arka', 'ingredients')] });
  const borrowedReply = await post(`/${borrowed.id}/approve`, approval({}, { barcode: '8690000000074' }));
  assert.deepEqual(codes(borrowedReply), ['barcode_not_in_photo', 'photo_from_off']);
  assert.match(JSON.stringify(borrowedReply.body), /2025-03-01/);

  // Bekleyen aday varsa bildirilir.
  createCandidate({ barcode: '8690000000036', photoSource: 'intake', photos: [{ slot: 'front', ref: 'x', attribution: null }], observedAt: '2026-12-10T09:00:00.000Z' });

  // ── Etikette listesi olmayan ürün (ADR-011) ──────────────────────────
  const egg = hold('8690000000043');
  const eggFields = { ...empty, productName: 'Yumurta 10 lu', brand: 'Çiftlik' };
  const eggBody = (fields: LabelFields, extra = {}) => ({ ...approval({}, { barcode: '8690000000043', noIngredientsList: true, ...extra }), fields });
  assert.equal((await post(`/${egg.id}/approve`, eggBody({ ...eggFields, productName: 'Yumurtalı erişte' }))).status, 400, 'tek maddeli olmayan ad');
  assert.equal((await post(`/${egg.id}/approve`, eggBody(eggFields, { photoSlots: { arka: 'nutrition' } }))).status, 400, 'arka yüz şart');
  const eggReply = await post(`/${egg.id}/approve`, eggBody(eggFields));
  assert.deepEqual(codes(eggReply), ['ingredients_from_name', 'no_machine_reads'], 'okuması olmayan üründe addan yazma ve boş beyan ayrıca onaylanır');
  assert.equal((await post(`/${egg.id}/approve`, eggBody(eggFields, { confirmed: tokens(eggReply) }))).status, 200);
  // Okuyucu listeyi görüp okuyamadıysa "liste yok" ancak yeni bir arka yüz fotoğrafıyla denebilir.
  const unread = { ...read({ ...empty, productName: 'Yumurta' }), unreadableFields: ['ingredientsText', 'traceStatementText'] };
  const hidden = hold('8690000000081', { secondRead: unread });
  const hiddenBody = { ...eggBody(eggFields), barcode: '8690000000081' };
  assert.equal((await post(`/${hidden.id}/approve`, hiddenBody)).status, 400);
  const newPhoto = hold('8690000000104', { secondRead: unread, photos: [photo('on', 'front'), { ...photo('yeni', 'ingredients'), origin: 'uploaded' }] });
  assert.deepEqual(codes(await post(`/${newPhoto.id}/approve`, { ...hiddenBody, barcode: '8690000000104' })), ['ingredients_from_name', 'traceStatementText_unreadable']);

  // ── Alerjen kaybı hatırlatmaları (inceleme bulguları) ────────────────
  const check = async (barcode: string, before: Partial<LabelFields>, after: Partial<LabelFields>) => {
    const item = hold(barcode, { firstRead: read({ ...wafer, allergenStatementText: null, traceStatementText: null, ...before }) });
    return post(`/${item.id}/approve`, approval({ allergenStatementText: null, traceStatementText: null, ...after }, { barcode }));
  };
  // Olumsuz sözcük geçen parçadaki öbür alerjenler de hatırlatılır.
  const negated = await check('8690000000111', { ingredientsText: 'Laktozsuz süt, yumurta.' }, { ingredientsText: 'Şeker.' });
  assert.deepEqual(codes(negated), ['allergens_dropped']);
  assert.match(negated.body.confirmations[0].message, /yumurta/);
  // "İçerir" diyen okumaya karşı "içermez" yazmak da düşme sayılır; aynı olumsuz cümle sayılmaz.
  assert.ok(codes(await check('8690000000128', { allergenStatementText: 'Susam içerir.' }, { allergenStatementText: 'Susam içermez.' })).includes('allergens_dropped'));
  assert.equal((await check('8690000000135', { traceStatementText: 'Susam içermez.' }, { traceStatementText: 'Susam içermez.' })).status, 200);
  // İçindekilerde kalsa bile beyandan düşen ya da "içerebilir"e inen alerjen sorulur.
  assert.deepEqual(codes(await check('8690000000142', { allergenStatementText: 'Süt ve fındık içerir.' }, { ingredientsText: 'Buğday unu, süt, fındık', allergenStatementText: 'Süt içerir.' })), ['statement_weakened']);
  assert.deepEqual(codes(await check('8690000000159', { allergenStatementText: 'Fındık içerir.' }, { traceStatementText: 'Fındık içerebilir.' })), ['allergenStatementText_blank', 'statement_weakened']);
  // Onaylı kaydın beyanı yeni kayıtta kayboluyorsa cümlesiyle birlikte sorulur.
  const bareRecord = hold('8690000000012', { firstRead: null });
  const lost = await post(`/${bareRecord.id}/approve`, approval({ allergenStatementText: null, traceStatementText: null }));
  assert.ok(codes(lost).includes('allergenStatementText_blank') && codes(lost).includes('no_machine_reads'));
  assert.match(JSON.stringify(lost.body), /Gluten ve fındık içerir/);
  // Değer değişince eski onay geçmez.
  const shifting = hold('8690000000166', { firstRead: read(wafer) });
  const first = await post(`/${shifting.id}/approve`, approval({ nutritionPer100: { ...nutrition, energyKcal: 100 } }, { barcode: '8690000000166' }));
  assert.equal((await post(`/${shifting.id}/approve`, approval({ nutritionPer100: { ...nutrition, energyKcal: 50 } }, { barcode: '8690000000166', confirmed: tokens(first) }))).status, 409);
  assert.equal((await post(`/${shifting.id}/approve`, approval({ nutritionPer100: { ...nutrition, energyKcal: 100 } }, { barcode: '8690000000166', confirmed: tokens(first) }))).status, 200);
  const eggRecord = getCurrentVerified('8690000000043')!;
  assert.equal(eggRecord.fields.ingredientsText, 'Yumurta');
  assert.equal(eggRecord.fields.ingredientsOrigin, 'food_name');
  assert.ok(eggRecord.manualFields!.includes('productName') && !eggRecord.manualFields!.includes('ingredientsText'));
  assert.equal(getCandidate(eggRecord.candidateId)!.extractRead, null, 'okuma yoksa uydurulmaz');
  assert.equal(productFactsFromVerifiedLabel(eggRecord).facts.allergenInfo?.source, 'label_food_name');

  // ── Yeni ürün + fotoğraf yükleme ─────────────────────────────────────
  assert.equal((await post('', { barcode: '123' })).status, 400);
  const created = await post('', { barcode: '8690000000050' });
  assert.equal(created.status, 201);
  assert.equal((await post('', { barcode: '8690000000050' })).body.existing, true, 'aynı barkod ikinci kez açılmaz');
  const id = created.body.held.id as string;
  assert.equal((await post(`/${id}/approve`, approval({}, { barcode: '8690000000050' }))).status, 400, 'fotoğrafsız ürün onaylanmaz');
  const upload = (query: string, body: Buffer, type = 'image/jpeg') => call(`/${id}/photos?${query}`, { method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(body) });
  assert.equal((await upload('slot=ingredients&takenOn=2026-12-22', Buffer.from('<html>'))).status, 400, 'resim olmayan dosya');
  assert.equal((await upload('slot=../x&takenOn=2026-12-22', JPEG)).status, 400);
  assert.equal((await upload('slot=ingredients&takenOn=2999-01-01', JPEG)).status, 400);
  assert.ok(!existsSync(join(photoRoot, 'label-store', 'elle', id)), 'reddedilen dosya yazılmaz');
  assert.equal((await upload('slot=front&takenOn=2026-12-22', JPEG)).status, 201);
  assert.equal((await upload('slot=ingredients&takenOn=2026-12-19', JPEG, 'text/html')).status, 201, 'tür başlıktan değil baytlardan anlaşılır');
  const files = readdirSync(join(photoRoot, 'label-store', 'elle', id));
  assert.equal(files.length, 2);
  for (const file of files) assert.ok(!/GPS|YORUM|GIZLI/.test(readFileSync(join(photoRoot, 'label-store', 'elle', id, file), 'latin1')), 'üst veri diske yazılmaz');
  assert.equal((await post(`/${id}/approve`, approval({}, { barcode: '8690000000050' }))).status, 200);
  assert.equal(getCurrentVerified('8690000000050')!.observedAt, '2026-12-19T12:00:00.000Z', 'gözlem zamanı en eski fotoğraf');
  assert.equal((await upload('slot=front&takenOn=2026-12-22', JPEG)).status, 409);
  assert.equal(readdirSync(join(photoRoot, 'label-store', 'elle', id)).length, 2);

  // ── Tek işlem: yarıda hata olursa hiçbir şey yazılmaz ────────────────
  const broken = hold('8690000000067', { firstRead: read(wafer), secondRead: read(wafer) });
  assert.throws(() => approveHeldProduct(broken.id, { barcode: '8690000000068', approvedBy: 'x', fields: wafer, productKind: 'general' }));
  assert.equal(listCandidatesForBarcode('8690000000068').length, 0);
  assert.equal(getHeldProduct(broken.id)!.status, 'open');

  // ── Listeden çıkarma ve geri alma ────────────────────────────────────
  assert.equal((await post(`/${broken.id}/close`, { closedBy: 'x', reason: '' })).status, 400);
  assert.equal((await post(`/${broken.id}/close`, { closedBy: 'x', reason: 'satılmıyor' })).body.held.status, 'closed');
  assert.equal((await call('?status=closed')).body.held.length, 1);
  assert.equal((await post(`/${broken.id}/reopen`, {})).body.held.status, 'open');
  assert.equal((await post(`/${egg.id}/reopen`, {})).status, 409, 'onaylanmış kayıt geri açılamaz');
  assert.equal((await call('?status=uydurma')).status, 400);

  console.log('LABEL_HELD_ROUTES_SMOKE_OK');
} finally {
  server.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
