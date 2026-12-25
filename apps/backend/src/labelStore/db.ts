/**
 * RafSkoru — Etiket okuma deposu (ADR-009)
 * apps/backend/src/labelStore/db.ts
 *
 * İki tablo tutar:
 *   - label_candidates: bir barkod için etiket fotoğraflarından yapılan
 *     okumalar (çıkarım + bağımsız doğrulama) ve insan kararı. ADAY kayıttır;
 *     hiçbir alerjen/uygunluk kararına girmez (ADR-009 §4, §5).
 *   - verified_label_products: insan onaylı etiket kayıtları, sürümlü. Eski
 *     sürüm silinmez (ADR-009 §7).
 *
 * Bu modül henüz hiçbir uç noktaya veya çözümleme yoluna BAĞLI DEĞİLDİR
 * (index.ts'te başlatılmaz). Bağlantı ayrı işlerdir (Faz 1, İş 1.2–1.5).
 *
 * TÜM SQL erişimi bu dosyada toplanır (intake/db.ts ile aynı kural). Yeni
 * npm paketi yoktur: node:sqlite Node'a yerleşiktir (>= 22.5.0).
 *
 * Girdi doğrulaması bilerek katıdır: okumalar bir modelden veya içe aktarılan
 * bir dosyadan gelir, yani güvenilmeyen girdidir. Boş metin kabul edilmez —
 * "okunamadı" yalnız null ile ifade edilir; bilinmeyen anahtarlar atılır.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { INTAKE_MIN_NODE_VERSION, isVersionAtLeast } from '../intake/db.js';
import { compareLabelReads } from './compareReads.js';
import { isValidGtin } from '../tools/offTurkey/normalize.js';
import type {
  LabelBarcodeEvidence,
  ApproveCandidateInput,
  ApproveHeldInput,
  CreateCandidateInput,
  CreateHeldProductInput,
  HeldDraft,
  HeldPhoto,
  HeldProduct,
  HeldProductStatus,
  LabelCandidate,
  LabelCandidateStatus,
  LabelFields,
  LabelNutritionPer100,
  LabelPhotoRef,
  LabelPhotoSlot,
  LabelPhotoSource,
  LabelProductKind,
  LabelProductKindSource,
  LabelRead,
  LabelReaderKind,
  RejectCandidateInput,
  VerifiedLabelProduct,
} from './types.js';

export class LabelStoreUnsupportedNodeError extends Error {}

/** Girdi kurala uymuyor (geçersiz barkod, boş metin, eksik kanıt vb.). */
export class LabelStoreValidationError extends Error {}

/** İstenen geçiş adayın bulunduğu durumdan yapılamaz. */
export class LabelStoreStateError extends Error {
  constructor(
    public readonly candidateId: string,
    public readonly currentStatus: LabelCandidateStatus,
    public readonly attempted: string,
  ) {
    super(`Aday ${candidateId} '${currentStatus}' durumunda; '${attempted}' yapılamaz.`);
  }
}

export class LabelCandidateNotFoundError extends Error {
  constructor(public readonly candidateId: string) {
    super(`Aday bulunamadı: ${candidateId}`);
  }
}

const PHOTO_SOURCES: readonly LabelPhotoSource[] = ['off_photo', 'intake', 'user_app', 'manufacturer_catalog', 'retailer_listing'];
const PHOTO_SLOTS: readonly LabelPhotoSlot[] = ['front', 'ingredients', 'nutrition', 'barcode'];
const PHOTO_SOURCE_SQL_LIST = PHOTO_SOURCES.map((source) => `'${source}'`).join(', ');
const READER_KINDS: readonly LabelReaderKind[] = ['desktop_session', 'api', 'pdf_text', 'listing_text'];
const PRODUCT_KINDS: readonly LabelProductKind[] = [
  'general',
  'beverage',
  'water',
  'cheese',
  'fat_oil_nuts_seeds',
  'red_meat',
  'not_applicable',
  'alcoholic_beverage',
  'non_food',
];

const HELD_KINDS = ['decision', 'missing', 'barcode', 'new'] as const;

export const LABEL_TEXT_FIELD_KEYS = [
  'productName',
  'brand',
  'quantityText',
  'ingredientsText',
  'ingredientsLang',
  'allergenStatementText',
  'traceStatementText',
] as const;

export const LABEL_NUTRIENT_KEYS = [
  'energyKcal',
  'fat',
  'saturatedFat',
  'carbohydrates',
  'sugars',
  'fiber',
  'protein',
  'salt',
] as const;

let db: DatabaseSync | null = null;

/**
 * Onaylı kayıt kümesi her değiştiğinde (açılış, onay) artar. Onaylı kayıtları
 * önbelleğe alan katmanlar (catalog/effectiveCatalog.ts, liste puanları) bu
 * sayı değişince önbelleklerini yeniler.
 */
let verifiedRevision = 0;

// ── Doğrulama yardımcıları ───────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertIsoTimestamp(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new LabelStoreValidationError(`${fieldName} ISO tarih-saat olmalı.`);
  }
  return value;
}

function assertNonEmptyText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new LabelStoreValidationError(`${fieldName} boş olamaz.`);
  }
  return value.trim();
}

function sanitizeProductKind(input: unknown, fieldName: string): LabelProductKind | null {
  if (input === null || input === undefined) return null;
  if (!PRODUCT_KINDS.includes(input as LabelProductKind)) {
    throw new LabelStoreValidationError(`${fieldName} geçersiz.`);
  }
  return input as LabelProductKind;
}

function sanitizeBarcodeEvidence(input: unknown, photoSource: LabelPhotoSource): LabelBarcodeEvidence | null {
  if (input === null || input === undefined) return null;
  if (input !== 'volunteer_entry' || photoSource !== 'intake') {
    throw new LabelStoreValidationError('barcodeEvidence geçersiz (yalnız gönüllü kaydında "volunteer_entry").');
  }
  return input;
}

function sanitizePhotos(input: unknown): LabelPhotoRef[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new LabelStoreValidationError('En az bir etiket fotoğrafı gerekli (kanıtsız kayıt açılmaz).');
  }

  return input.map((item, index) => {
    if (!isPlainObject(item)) throw new LabelStoreValidationError(`photos[${index}] nesne olmalı.`);
    if (!PHOTO_SLOTS.includes(item.slot as LabelPhotoSlot)) {
      throw new LabelStoreValidationError(`photos[${index}].slot geçersiz.`);
    }
    const attribution = item.attribution ?? null;
    if (attribution !== null && (typeof attribution !== 'string' || attribution.trim().length === 0)) {
      throw new LabelStoreValidationError(`photos[${index}].attribution metin veya null olmalı.`);
    }
    return {
      slot: item.slot as LabelPhotoSlot,
      ref: assertNonEmptyText(item.ref, `photos[${index}].ref`),
      attribution: attribution === null ? null : (attribution as string).trim(),
    };
  });
}

function sanitizeNutrition(input: unknown): LabelNutritionPer100 | null {
  if (input === null || input === undefined) return null;
  if (!isPlainObject(input)) throw new LabelStoreValidationError('nutritionPer100 nesne veya null olmalı.');

  const basis = input.basis ?? null;
  if (basis !== null && basis !== '100g' && basis !== '100ml') {
    throw new LabelStoreValidationError("nutritionPer100.basis '100g', '100ml' veya null olmalı.");
  }

  const nutrition: LabelNutritionPer100 = {
    basis,
    energyKcal: null,
    fat: null,
    saturatedFat: null,
    carbohydrates: null,
    sugars: null,
    fiber: null,
    protein: null,
    salt: null,
  };

  for (const key of LABEL_NUTRIENT_KEYS) {
    const value = input[key] ?? null;
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      throw new LabelStoreValidationError(`nutritionPer100.${key} negatif olmayan sayı veya null olmalı.`);
    }
    nutrition[key] = value;
  }

  return nutrition;
}

/** Bilinmeyen anahtarları atar; boş metni reddeder ("okunamadı" yalnız null'dır). */
function sanitizeFields(input: unknown): LabelFields {
  if (!isPlainObject(input)) throw new LabelStoreValidationError('fields nesne olmalı.');

  const text = {} as Record<(typeof LABEL_TEXT_FIELD_KEYS)[number], string | null>;
  for (const key of LABEL_TEXT_FIELD_KEYS) {
    const value = input[key] ?? null;
    if (value !== null && (typeof value !== 'string' || value.trim().length === 0)) {
      throw new LabelStoreValidationError(`fields.${key} dolu metin veya null olmalı (boş metin kabul edilmez).`);
    }
    text[key] = value;
  }

  const origin = input.ingredientsOrigin ?? null;
  if (origin !== null && origin !== 'food_name') throw new LabelStoreValidationError('fields.ingredientsOrigin geçersiz.');
  if (origin === 'food_name' && text.ingredientsText === null) {
    throw new LabelStoreValidationError('fields.ingredientsOrigin içindekiler metni olmadan verilemez.');
  }

  return {
    ...text,
    ...(origin === 'food_name' ? { ingredientsOrigin: origin } : {}),
    nutritionPer100: sanitizeNutrition(input.nutritionPer100),
  };
}

/** READER_KINDS yalnız makine okumalarıdır; elle giriş (ADR-012) okuma yerine geçemez. */
function sanitizeRead(input: unknown, humanEntry = false): LabelRead {
  if (!isPlainObject(input)) throw new LabelStoreValidationError('Okuma nesne olmalı.');
  if (humanEntry ? input.reader !== 'human_entry' : !READER_KINDS.includes(input.reader as LabelReaderKind)) {
    throw new LabelStoreValidationError('Okuma: reader geçersiz.');
  }

  // Okuma yalnız görüneni aktarır; addan doldurma onay adımına aittir (ADR-011).
  if (!humanEntry && isPlainObject(input.fields) && (input.fields.ingredientsOrigin ?? null) !== null) {
    throw new LabelStoreValidationError('Okuma: ingredientsOrigin okumada bulunamaz.');
  }

  const model = input.model ?? null;
  if (model !== null && (typeof model !== 'string' || model.trim().length === 0)) {
    throw new LabelStoreValidationError('Okuma: model metin veya null olmalı.');
  }

  return {
    reader: input.reader as LabelReaderKind,
    model,
    readAt: assertIsoTimestamp(input.readAt, 'Okuma: readAt'),
    fields: sanitizeFields(input.fields),
    unreadableFields: sanitizeStringList(input.unreadableFields, 'Okuma: unreadableFields'),
    notes: sanitizeReadNotes(input.notes),
  };
}

/** Okuyucu notu üst sınırı; not yalnız gösterim içindir. */
export const LABEL_READ_NOTES_MAX_LENGTH = 4000;

/** Okuyucu notu: boş veya yoksa null; çok uzunsa reddedilir (kesilmez). */
function sanitizeReadNotes(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'string') throw new LabelStoreValidationError('Okuma: notes metin veya null olmalı.');
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > LABEL_READ_NOTES_MAX_LENGTH) {
    throw new LabelStoreValidationError(`Okuma: notes en fazla ${LABEL_READ_NOTES_MAX_LENGTH} karakter olabilir.`);
  }
  return trimmed;
}

function sanitizeStringList(input: unknown, fieldName: string): string[] {
  if (!Array.isArray(input) || input.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    throw new LabelStoreValidationError(`${fieldName} dolu metinlerden oluşan bir liste olmalı.`);
  }
  return [...new Set(input as string[])];
}

/** En az bir alan dolu mu? Tamamen boş bir kayıt onaylanamaz. */
export function labelFieldsHaveContent(fields: LabelFields): boolean {
  if (LABEL_TEXT_FIELD_KEYS.some((key) => fields[key] !== null)) return true;
  const nutrition = fields.nutritionPer100;
  return nutrition !== null && LABEL_NUTRIENT_KEYS.some((key) => nutrition[key] !== null);
}

// ── Başlatma ─────────────────────────────────────────────────────────────

/** Testler için :memory: ile de çağrılır. Henüz index.ts'ten çağrılmaz. */
export function initLabelStoreDb(path: string): void {
  if (!isVersionAtLeast(process.versions.node, INTAKE_MIN_NODE_VERSION)) {
    throw new LabelStoreUnsupportedNodeError(
      `Etiket deposu node:sqlite gerektirir (Node >= ${INTAKE_MIN_NODE_VERSION}). ` +
        `Çalışan Node sürümü: ${process.versions.node}.`,
    );
  }

  if (path !== ':memory:') {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }

  let instance: DatabaseSync;
  try {
    instance = new DatabaseSync(path);
  } catch (err) {
    throw new LabelStoreUnsupportedNodeError(
      `node:sqlite bu Node çalışma zamanında açılamadı (${(err as Error).message}).`,
    );
  }

  instance.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS label_candidates (
      id TEXT PRIMARY KEY,
      barcode TEXT NOT NULL,
      photo_source TEXT NOT NULL CHECK (photo_source IN (${PHOTO_SOURCE_SQL_LIST})),
      photos TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('awaiting_read', 'read', 'agreed', 'disagreed', 'approved', 'rejected')),
      extract_read TEXT,
      verify_read TEXT,
      differing_fields TEXT,
      decided_by TEXT,
      decided_at TEXT,
      rejection_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_label_candidates_barcode ON label_candidates(barcode);
    CREATE INDEX IF NOT EXISTS idx_label_candidates_status ON label_candidates(status);

    CREATE TABLE IF NOT EXISTS verified_label_products (
      barcode TEXT NOT NULL,
      version INTEGER NOT NULL,
      fields TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      photos TEXT NOT NULL,
      photo_source TEXT NOT NULL,
      candidate_id TEXT NOT NULL UNIQUE REFERENCES label_candidates(id),
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      superseded_at TEXT,
      PRIMARY KEY (barcode, version)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_label_current
      ON verified_label_products(barcode) WHERE superseded_at IS NULL;

    CREATE TABLE IF NOT EXISTS held_products (
      id TEXT PRIMARY KEY,
      source_key TEXT NOT NULL UNIQUE,
      barcode TEXT NOT NULL,
      batch TEXT NOT NULL,
      title TEXT,
      kind TEXT NOT NULL,
      reason TEXT NOT NULL,
      needed TEXT,
      photo_source TEXT NOT NULL,
      photos TEXT NOT NULL,
      declared_product_kind TEXT,
      barcode_evidence TEXT,
      first_read TEXT,
      second_read TEXT,
      draft TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'closed')),
      decided_by TEXT,
      decided_at TEXT,
      close_reason TEXT,
      candidate_id TEXT REFERENCES label_candidates(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_held_products_status ON held_products(status);
    CREATE INDEX IF NOT EXISTS idx_held_products_barcode ON held_products(barcode);
  `);

  // Hafif şema göçü (İş 1.3c): ürün türü sütunları sonradan eklendi. CREATE
  // TABLE IF NOT EXISTS mevcut tabloya sütun eklemez; eksikse ALTER TABLE ile
  // eklenir. Eski satırlarda değer NULL kalır (tür bilinmiyor).
  addColumnIfMissing(instance, 'label_candidates', 'declared_product_kind');
  addColumnIfMissing(instance, 'label_candidates', 'barcode_evidence');
  addColumnIfMissing(instance, 'verified_label_products', 'product_kind');
  addColumnIfMissing(instance, 'verified_label_products', 'product_kind_source');
  widenPhotoSourceCheckIfNeeded(instance);
  // Elle giriş (ADR-012). Tablo yeniden kurulumundan SONRA eklenir; eski satırlarda NULL kalır.
  addColumnIfMissing(instance, 'label_candidates', 'human_entry');
  addColumnIfMissing(instance, 'verified_label_products', 'manual_fields');

  db = instance;
  verifiedRevision += 1;
}

/**
 * Şema göçü (üretici kataloğu kaynağı, 2026-12-21): eski depolarda
 * label_candidates.photo_source CHECK kısıtı yeni kaynağı tanımaz. SQLite
 * CHECK kısıtını değiştiremediği için tablo resmî 12 adımlı yöntemle yeniden
 * kurulur: yeni tablo → satırları aynen kopyala → eskiyi sil → yeni adı ver →
 * dizinler. Hepsi tek işlemdedir; hata olursa hiçbir şey değişmez. Satırlar,
 * kimlikler ve onaylı kayıtların candidate_id bağları korunur.
 */
function widenPhotoSourceCheckIfNeeded(instance: DatabaseSync): void {
  const row = instance
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'label_candidates'`)
    .get() as { sql: string } | undefined;
  if (!row || PHOTO_SOURCES.every((source) => row.sql.includes(`'${source}'`))) return;

  const columns = (instance.prepare('PRAGMA table_info(label_candidates)').all() as { name: string }[]).map(
    (column) => column.name,
  );
  const columnList = columns.join(', ');
  instance.exec('PRAGMA foreign_keys = OFF');
  try {
    inTransaction(instance, () => {
      instance.exec(`
        CREATE TABLE label_candidates_new (
          id TEXT PRIMARY KEY,
          barcode TEXT NOT NULL,
          photo_source TEXT NOT NULL CHECK (photo_source IN (${PHOTO_SOURCE_SQL_LIST})),
          photos TEXT NOT NULL,
          observed_at TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('awaiting_read', 'read', 'agreed', 'disagreed', 'approved', 'rejected')),
          extract_read TEXT,
          verify_read TEXT,
          differing_fields TEXT,
          decided_by TEXT,
          decided_at TEXT,
          rejection_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          declared_product_kind TEXT,
          barcode_evidence TEXT,
          human_entry TEXT
        );
        INSERT INTO label_candidates_new (${columnList}) SELECT ${columnList} FROM label_candidates;
        DROP TABLE label_candidates;
        ALTER TABLE label_candidates_new RENAME TO label_candidates;
        CREATE INDEX IF NOT EXISTS idx_label_candidates_barcode ON label_candidates(barcode);
        CREATE INDEX IF NOT EXISTS idx_label_candidates_status ON label_candidates(status);
      `);
      const broken = instance.prepare('PRAGMA foreign_key_check').all();
      if (broken.length > 0) throw new Error('Şema göçü: onaylı kayıtların aday bağı bozuldu; geri alındı.');
    });
  } finally {
    instance.exec('PRAGMA foreign_keys = ON');
  }
}

function addColumnIfMissing(instance: DatabaseSync, table: string, column: string): void {
  const columns = instance.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((existing) => existing.name === column)) {
    instance.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}

/** Yalnız testler için — depoyu kapatıp verilen yoldan yeniden başlatır. */
export function __resetLabelStoreDbForTesting(path: string): void {
  if (db) {
    db.close();
    db = null;
  }
  initLabelStoreDb(path);
}

export function isLabelStoreDbReady(): boolean {
  return db !== null;
}

function requireDb(): DatabaseSync {
  if (!db) throw new Error('Etiket deposu henüz başlatılmadı (initLabelStoreDb çağrılmalı).');
  return db;
}

function inTransaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Birden çok depo işlemini tek işlem (transaction) içinde çalıştırır; biri
 * hata verirse hepsi geri alınır. İçe aktarma (importReads.ts) yarım kalmış
 * aday bırakmamak için kullanır. İç içe çağrılmamalıdır (approveCandidate
 * gibi kendi işlemini açan fonksiyonlarla birlikte kullanılmaz).
 */
/**
 * Bir okumayı depoya yazmadan aynı kurallarla denetler ve temizlenmiş hâlini
 * döndürür (bilinmeyen anahtarlar atılır; boş metin reddedilir).
 */
export function validateLabelRead(read: unknown): LabelRead {
  return sanitizeRead(read);
}

export function runInLabelStoreTransaction<T>(work: () => T): T {
  return inTransaction(requireDb(), work);
}

// ── Satır dönüşümleri ────────────────────────────────────────────────────

function parseJsonOrNull<T>(value: unknown): T | null {
  return typeof value === 'string' ? (JSON.parse(value) as T) : null;
}

function rowToCandidate(row: Record<string, unknown>): LabelCandidate {
  return {
    id: row.id as string,
    barcode: row.barcode as string,
    photoSource: row.photo_source as LabelPhotoSource,
    photos: JSON.parse(row.photos as string) as LabelPhotoRef[],
    observedAt: row.observed_at as string,
    declaredProductKind: (row.declared_product_kind as LabelProductKind | null) ?? null,
    barcodeEvidence: (row.barcode_evidence as LabelBarcodeEvidence | null) ?? null,
    status: row.status as LabelCandidateStatus,
    extractRead: parseJsonOrNull<LabelRead>(row.extract_read),
    verifyRead: parseJsonOrNull<LabelRead>(row.verify_read),
    differingFields: parseJsonOrNull<string[]>(row.differing_fields),
    humanEntry: parseJsonOrNull<LabelRead>(row.human_entry),
    decidedBy: (row.decided_by as string | null) ?? null,
    decidedAt: (row.decided_at as string | null) ?? null,
    rejectionReason: (row.rejection_reason as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function rowToVerified(row: Record<string, unknown>): VerifiedLabelProduct {
  return {
    barcode: row.barcode as string,
    version: row.version as number,
    fields: JSON.parse(row.fields as string) as LabelFields,
    observedAt: row.observed_at as string,
    photos: JSON.parse(row.photos as string) as LabelPhotoRef[],
    photoSource: row.photo_source as LabelPhotoSource,
    candidateId: row.candidate_id as string,
    productKind: (row.product_kind as LabelProductKind | null) ?? null,
    productKindSource: (row.product_kind_source as LabelProductKindSource | null) ?? null,
    manualFields: parseJsonOrNull<string[]>(row.manual_fields),
    approvedBy: row.approved_by as string,
    approvedAt: row.approved_at as string,
    supersededAt: (row.superseded_at as string | null) ?? null,
  };
}

// ── Aday kayıtlar ────────────────────────────────────────────────────────

/** Kanıtsız aday açılmaz: geçerli barkod + en az bir fotoğraf + gözlem zamanı şarttır. */
export function createCandidate(input: CreateCandidateInput): LabelCandidate {
  if (typeof input.barcode !== 'string' || !isValidGtin(input.barcode)) {
    throw new LabelStoreValidationError('Barkod geçerli bir GTIN değil.');
  }
  if (!PHOTO_SOURCES.includes(input.photoSource)) {
    throw new LabelStoreValidationError('photoSource geçersiz.');
  }
  const photos = sanitizePhotos(input.photos);
  const observedAt = assertIsoTimestamp(input.observedAt, 'observedAt');
  const declaredProductKind = sanitizeProductKind(input.declaredProductKind, 'declaredProductKind');
  const barcodeEvidence = sanitizeBarcodeEvidence(input.barcodeEvidence, input.photoSource);

  const id = randomUUID();
  const now = new Date().toISOString();

  requireDb()
    .prepare(
      `INSERT INTO label_candidates
         (id, barcode, photo_source, photos, observed_at, declared_product_kind, barcode_evidence, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'awaiting_read', ?, ?)`,
    )
    .run(id, input.barcode, input.photoSource, JSON.stringify(photos), observedAt, declaredProductKind, barcodeEvidence, now, now);

  return getCandidate(id)!;
}

export function getCandidate(id: string): LabelCandidate | null {
  const row = requireDb().prepare('SELECT * FROM label_candidates WHERE id = ?').get(id);
  return row ? rowToCandidate(row as Record<string, unknown>) : null;
}

function requireCandidate(id: string): LabelCandidate {
  const candidate = getCandidate(id);
  if (!candidate) throw new LabelCandidateNotFoundError(id);
  return candidate;
}

export function listCandidatesByStatus(status: LabelCandidateStatus, limit = 100): LabelCandidate[] {
  const rows = requireDb()
    .prepare('SELECT * FROM label_candidates WHERE status = ? ORDER BY created_at ASC, id ASC LIMIT ?')
    .all(status, limit);
  return rows.map((row) => rowToCandidate(row as Record<string, unknown>));
}

export function listCandidatesForBarcode(barcode: string): LabelCandidate[] {
  const rows = requireDb()
    .prepare('SELECT * FROM label_candidates WHERE barcode = ? ORDER BY created_at ASC, id ASC')
    .all(barcode);
  return rows.map((row) => rowToCandidate(row as Record<string, unknown>));
}

/** Çıkarım okuması: awaiting_read → read. */
export function recordExtraction(id: string, read: LabelRead): LabelCandidate {
  const clean = sanitizeRead(read);
  const candidate = requireCandidate(id);
  if (candidate.status !== 'awaiting_read') {
    throw new LabelStoreStateError(id, candidate.status, 'recordExtraction');
  }

  requireDb()
    .prepare(`UPDATE label_candidates SET extract_read = ?, status = 'read', updated_at = ? WHERE id = ?`)
    .run(JSON.stringify(clean), new Date().toISOString(), id);

  return getCandidate(id)!;
}

/**
 * Bağımsız doğrulama okuması: read → agreed | disagreed.
 * Karşılaştırmayı çağıran taraf yapar (İş 1.4); depo yalnız sonucu saklar.
 * Ayrışan alan yoksa 'agreed', varsa 'disagreed'.
 */
export function recordVerification(id: string, read: LabelRead, differingFields: string[]): LabelCandidate {
  const clean = sanitizeRead(read);
  const differing = sanitizeStringList(differingFields, 'differingFields');
  const candidate = requireCandidate(id);
  if (candidate.status !== 'read') {
    throw new LabelStoreStateError(id, candidate.status, 'recordVerification');
  }

  requireDb()
    .prepare(
      `UPDATE label_candidates SET verify_read = ?, differing_fields = ?, status = ?, updated_at = ? WHERE id = ?`,
    )
    .run(
      JSON.stringify(clean),
      JSON.stringify(differing),
      differing.length === 0 ? 'agreed' : 'disagreed',
      new Date().toISOString(),
      id,
    );

  return getCandidate(id)!;
}

/**
 * Notu olmayan okumalara okuyucu notunu sonradan ekler (İş 1.5a: notlar
 * içe aktarmada önce saklanmıyordu). Yalnız notu boş olan okumaya yazar;
 * okunan alanlara, duruma ve ayrışan alanlara DOKUNMAZ. Son durumdaki
 * (onaylı/reddedilmiş) adaylar değiştirilmez. Yazılan okuma sayısını döndürür.
 */
export function attachReadNotes(
  id: string,
  notes: { extract?: string | null; verify?: string | null },
): number {
  const candidate = requireCandidate(id);
  if (candidate.status === 'approved' || candidate.status === 'rejected') {
    throw new LabelStoreStateError(id, candidate.status, 'attachReadNotes');
  }

  const next = (read: LabelRead | null, note: string | null | undefined): LabelRead | null => {
    const clean = sanitizeReadNotes(note);
    if (!read || clean === null || (read.notes ?? null) !== null) return null;
    return { ...read, notes: clean };
  };
  const extract = next(candidate.extractRead, notes.extract);
  const verify = next(candidate.verifyRead, notes.verify);
  if (!extract && !verify) return 0;

  requireDb()
    .prepare('UPDATE label_candidates SET extract_read = ?, verify_read = ?, updated_at = ? WHERE id = ?')
    .run(
      JSON.stringify(extract ?? candidate.extractRead),
      JSON.stringify(verify ?? candidate.verifyRead),
      new Date().toISOString(),
      id,
    );
  return (extract ? 1 : 0) + (verify ? 1 : 0);
}

/**
 * İnsan onayı: agreed | disagreed → approved, ve yeni bir doğrulanmış sürüm.
 *
 * - İki okuma da yapılmadan onay verilemez (ADR-009 §3).
 * - Okumalar ayrıştıysa ('disagreed') onaylayan alanları AÇIKÇA vermelidir;
 *   çıkarım okuması sessizce seçilmez.
 * - Tamamen boş bir kayıt onaylanamaz.
 * - Aynı barkodun önceki güncel sürümü silinmez, superseded_at ile işaretlenir.
 */
export function approveCandidate(id: string, input: ApproveCandidateInput): VerifiedLabelProduct {
  const approvedBy = assertNonEmptyText(input.approvedBy, 'approvedBy');
  const candidate = requireCandidate(id);

  if (candidate.status !== 'agreed' && candidate.status !== 'disagreed') {
    throw new LabelStoreStateError(id, candidate.status, 'approveCandidate');
  }
  if (candidate.status === 'disagreed' && input.fields === undefined) {
    throw new LabelStoreValidationError(
      'Okumalar ayrıştı; onaylayan alanları açıkça vermelidir (fields).',
    );
  }

  const fields = input.fields === undefined ? candidate.extractRead!.fields : sanitizeFields(input.fields);
  if (!labelFieldsHaveContent(fields)) {
    throw new LabelStoreValidationError('Hiçbir alanı dolu olmayan kayıt onaylanamaz.');
  }

  // Onaylayan tür verdiyse (null dâhil) o geçerlidir; hiç vermediyse adayın
  // beyanı kaynağı belirtilerek taşınır. Tür bilinmiyorsa kaynak da null kalır.
  const approverSetKind = input.productKind !== undefined;
  const productKind = approverSetKind
    ? sanitizeProductKind(input.productKind, 'productKind')
    : candidate.declaredProductKind;
  const productKindSource: LabelProductKindSource | null =
    productKind === null ? null : approverSetKind ? 'approver' : 'user_declared';

  return inTransaction(requireDb(), () => writeVerified(candidate, { fields, productKind, productKindSource, approvedBy, manualFields: null }));
}

/** Yeni onaylı sürümü yazar ve adayı kapatır. Yalnız açık bir işlem (transaction) içinde çağrılır. */
function writeVerified(
  candidate: LabelCandidate,
  input: Pick<VerifiedLabelProduct, 'fields' | 'productKind' | 'productKindSource' | 'approvedBy' | 'manualFields'>,
): VerifiedLabelProduct {
  const database = requireDb();
  const now = new Date().toISOString();
  database
    .prepare('UPDATE verified_label_products SET superseded_at = ? WHERE barcode = ? AND superseded_at IS NULL')
    .run(now, candidate.barcode);

  const versionRow = database
    .prepare('SELECT COALESCE(MAX(version), 0) + 1 AS next FROM verified_label_products WHERE barcode = ?')
    .get(candidate.barcode) as { next: number };

  database
    .prepare(
      `INSERT INTO verified_label_products
         (barcode, version, fields, observed_at, photos, photo_source, candidate_id,
          product_kind, product_kind_source, manual_fields, approved_by, approved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      candidate.barcode,
      versionRow.next,
      JSON.stringify(input.fields),
      candidate.observedAt,
      JSON.stringify(candidate.photos),
      candidate.photoSource,
      candidate.id,
      input.productKind,
      input.productKindSource,
      input.manualFields === null ? null : JSON.stringify(input.manualFields),
      input.approvedBy,
      now,
    );

  database
    .prepare(
      `UPDATE label_candidates SET status = 'approved', decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`,
    )
    .run(input.approvedBy, now, now, candidate.id);

  verifiedRevision += 1;
  return getCurrentVerified(candidate.barcode)!;
}

/** İnsan reddi: son durumda olmayan her aday reddedilebilir. Doğrulanmış kayıt oluşmaz. */
export function rejectCandidate(id: string, input: RejectCandidateInput): LabelCandidate {
  const rejectedBy = assertNonEmptyText(input.rejectedBy, 'rejectedBy');
  const reason = assertNonEmptyText(input.reason, 'reason');
  const candidate = requireCandidate(id);

  if (candidate.status === 'approved' || candidate.status === 'rejected') {
    throw new LabelStoreStateError(id, candidate.status, 'rejectCandidate');
  }

  const now = new Date().toISOString();
  requireDb()
    .prepare(
      `UPDATE label_candidates
         SET status = 'rejected', decided_by = ?, decided_at = ?, rejection_reason = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(rejectedBy, now, reason, now, id);

  return getCandidate(id)!;
}

// ── Doğrulanmış kayıtlar ─────────────────────────────────────────────────

/** Barkodun güncel insan onaylı kaydı; yoksa null. Aday kayıtlar buradan ASLA dönmez. */
export function getCurrentVerified(barcode: string): VerifiedLabelProduct | null {
  const row = requireDb()
    .prepare('SELECT * FROM verified_label_products WHERE barcode = ? AND superseded_at IS NULL')
    .get(barcode);
  return row ? rowToVerified(row as Record<string, unknown>) : null;
}

/** Bütün barkodların güncel insan onaylı kayıtları. Aday kayıtlar dönmez. */
export function listCurrentVerified(): VerifiedLabelProduct[] {
  const rows = requireDb()
    .prepare('SELECT * FROM verified_label_products WHERE superseded_at IS NULL ORDER BY barcode ASC')
    .all();
  return rows.map((row) => rowToVerified(row as Record<string, unknown>));
}

/** Onaylı kayıt kümesinin sürüm sayacı (bkz. verifiedRevision). Depo hazır değilse 0. */
export function getVerifiedRevision(): number {
  return db ? verifiedRevision : 0;
}

/** Barkodun tüm sürümleri, eskiden yeniye. */
export function getVerifiedHistory(barcode: string): VerifiedLabelProduct[] {
  const rows = requireDb()
    .prepare('SELECT * FROM verified_label_products WHERE barcode = ? ORDER BY version ASC')
    .all(barcode);
  return rows.map((row) => rowToVerified(row as Record<string, unknown>));
}

// ── Bekleyen ürünler (ADR-012) ───────────────────────────────────────────
// Depoya aday olarak alınmamış, insanın tamamlayacağı kayıtlar. Hiçbir ekran,
// puan ya da alerjen değerlendirmesi bu tabloyu okumaz; yalnız onayla çıkar.

export class HeldProductNotFoundError extends Error {}
export class HeldProductStateError extends Error {}

function rowToHeld(row: Record<string, unknown>): HeldProduct {
  return {
    id: row.id as string,
    sourceKey: row.source_key as string,
    barcode: row.barcode as string,
    batch: row.batch as string,
    title: (row.title as string | null) ?? null,
    kind: row.kind as HeldProduct['kind'],
    reason: row.reason as string,
    needed: (row.needed as string | null) ?? null,
    photoSource: row.photo_source as LabelPhotoSource,
    photos: JSON.parse(row.photos as string) as HeldPhoto[],
    declaredProductKind: (row.declared_product_kind as LabelProductKind | null) ?? null,
    barcodeEvidence: (row.barcode_evidence as LabelBarcodeEvidence | null) ?? null,
    firstRead: parseJsonOrNull<LabelRead>(row.first_read),
    secondRead: parseJsonOrNull<LabelRead>(row.second_read),
    draft: parseJsonOrNull<HeldDraft>(row.draft),
    status: row.status as HeldProductStatus,
    decidedBy: (row.decided_by as string | null) ?? null,
    decidedAt: (row.decided_at as string | null) ?? null,
    closeReason: (row.close_reason as string | null) ?? null,
    candidateId: (row.candidate_id as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function sanitizeHeldPhotos(photos: HeldPhoto[]): HeldPhoto[] {
  const ids = new Set<string>();
  return photos.map((photo, index) => {
    if (photo.slot !== null && !PHOTO_SLOTS.includes(photo.slot)) throw new LabelStoreValidationError(`photos[${index}].slot geçersiz.`);
    if (ids.has(photo.id)) throw new LabelStoreValidationError('Fotoğraf kimliği yineleniyor.');
    ids.add(assertNonEmptyText(photo.id, `photos[${index}].id`));
    return {
      id: photo.id,
      slot: photo.slot,
      ref: assertNonEmptyText(photo.ref, `photos[${index}].ref`),
      attribution: photo.attribution,
      takenAt: assertIsoTimestamp(photo.takenAt, `photos[${index}].takenAt`),
      origin: photo.origin,
    };
  });
}

/** Aynı sourceKey ikinci kez eklenmez; var olan kayıt değişmeden döner. */
export function createHeldProduct(input: CreateHeldProductInput): { created: boolean; held: HeldProduct } {
  const existing = requireDb().prepare('SELECT * FROM held_products WHERE source_key = ?').get(input.sourceKey);
  if (existing) return { created: false, held: rowToHeld(existing as Record<string, unknown>) };
  // Barkod burada yalnız biçimce denetlenir: bekleme nedeni numaranın kendisi olabilir. Onayda tam denetlenir.
  if (!/^\d{8,14}$/.test(input.barcode)) throw new LabelStoreValidationError('Barkod 8–14 rakam olmalı.');
  if (!PHOTO_SOURCES.includes(input.photoSource)) throw new LabelStoreValidationError('photoSource geçersiz.');
  if (!HELD_KINDS.includes(input.kind)) throw new LabelStoreValidationError('Bekleme türü geçersiz.');

  const id = randomUUID();
  const now = new Date().toISOString();
  requireDb()
    .prepare(
      `INSERT INTO held_products
         (id, source_key, barcode, batch, title, kind, reason, needed, photo_source, photos,
          declared_product_kind, barcode_evidence, first_read, second_read, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    )
    .run(
      id,
      assertNonEmptyText(input.sourceKey, 'sourceKey'),
      input.barcode,
      assertNonEmptyText(input.batch, 'batch'),
      input.title,
      input.kind,
      assertNonEmptyText(input.reason, 'reason'),
      input.needed,
      input.photoSource,
      JSON.stringify(sanitizeHeldPhotos(input.photos)),
      sanitizeProductKind(input.declaredProductKind, 'declaredProductKind'),
      sanitizeBarcodeEvidence(input.barcodeEvidence, input.photoSource),
      input.firstRead === null ? null : JSON.stringify(sanitizeRead(input.firstRead)),
      input.secondRead === null ? null : JSON.stringify(sanitizeRead(input.secondRead)),
      now,
      now,
    );
  return { created: true, held: requireHeld(id) };
}

export function getHeldProduct(id: string): HeldProduct | null {
  const row = requireDb().prepare('SELECT * FROM held_products WHERE id = ?').get(id);
  return row ? rowToHeld(row as Record<string, unknown>) : null;
}

function requireHeld(id: string): HeldProduct {
  const held = getHeldProduct(id);
  if (!held) throw new HeldProductNotFoundError('Bekleyen ürün bulunamadı.');
  return held;
}

function requireOpenHeld(id: string): HeldProduct {
  const held = requireHeld(id);
  if (held.status !== 'open') throw new HeldProductStateError('Bu ürün için karar verilmiş; değiştirilemez.');
  return held;
}

export function listHeldProducts(status?: HeldProductStatus): HeldProduct[] {
  const rows = status
    ? requireDb().prepare('SELECT * FROM held_products WHERE status = ? ORDER BY created_at ASC, source_key ASC').all(status)
    : requireDb().prepare('SELECT * FROM held_products ORDER BY created_at ASC, source_key ASC').all();
  return rows.map((row) => rowToHeld(row as Record<string, unknown>));
}

/** Açık kaydın taslağını ve/veya fotoğraf listesini yazar; okumalar ve gelen barkod değişmez. */
export function updateHeldProduct(id: string, input: { draft?: HeldDraft; photos?: HeldPhoto[] }): HeldProduct {
  const held = requireOpenHeld(id);
  requireDb()
    .prepare('UPDATE held_products SET draft = ?, photos = ?, updated_at = ? WHERE id = ?')
    .run(
      JSON.stringify(input.draft ?? held.draft),
      JSON.stringify(sanitizeHeldPhotos(input.photos ?? held.photos)),
      new Date().toISOString(),
      id,
    );
  return requireHeld(id);
}

export function closeHeldProduct(id: string, input: { closedBy: string; reason: string }): HeldProduct {
  requireOpenHeld(id);
  const now = new Date().toISOString();
  requireDb()
    .prepare(`UPDATE held_products SET status = 'closed', decided_by = ?, decided_at = ?, close_reason = ?, updated_at = ? WHERE id = ?`)
    .run(assertNonEmptyText(input.closedBy, 'closedBy'), now, assertNonEmptyText(input.reason, 'reason'), now, id);
  return requireHeld(id);
}

/** Yanlışlıkla listeden çıkarılan kaydı geri açar. Onaylanmış kayıt geri açılamaz. */
export function reopenHeldProduct(id: string): HeldProduct {
  if (requireHeld(id).status !== 'closed') throw new HeldProductStateError('Yalnız listeden çıkarılmış ürün geri alınabilir.');
  requireDb()
    .prepare(`UPDATE held_products SET status = 'open', decided_by = NULL, decided_at = NULL, close_reason = NULL, updated_at = ? WHERE id = ?`)
    .run(new Date().toISOString(), id);
  return requireHeld(id);
}

/** Değeri iki makine okumasının ikisinden de farklı olan dolu alanlar: insanın yazdıkları. */
function manualFieldNames(entry: LabelRead, reads: (LabelRead | null)[]): string[] {
  const differs = reads.map((read) => new Set(read ? compareLabelReads(entry, read) : null));
  const names: string[] = LABEL_TEXT_FIELD_KEYS.filter((key) => entry.fields[key] !== null);
  const nutrition = entry.fields.nutritionPer100;
  if (nutrition) {
    if (nutrition.basis !== null) names.push('nutritionPer100.basis');
    names.push(...LABEL_NUTRIENT_KEYS.filter((key) => nutrition[key] !== null).map((key) => `nutritionPer100.${key}`));
  }
  return names.filter(
    (name) =>
      !(name === 'ingredientsText' && entry.fields.ingredientsOrigin === 'food_name') &&
      reads.every((read, index) => {
        if (read === null) return true;
        if (name.startsWith('nutritionPer100.') && differs[index]!.has('nutritionPer100')) return true;
        return differs[index]!.has(name);
      }),
  );
}

/**
 * Bekleyen ürünün onayı (ADR-012): aday + onaylı sürüm + kapanış TEK işlemde yazılır.
 * Makine okumaları adayda değişmeden kalır; onaylanan değerler ayrıca humanEntry'dedir.
 * Gözlem zamanı kullanılan en eski fotoğrafın tarihidir (güncellik abartılmaz).
 * Ekrana ait koşullar (işaretler, fotoğraf desteği) held.ts'te denetlenir.
 */
export function approveHeldProduct(id: string, input: ApproveHeldInput): { held: HeldProduct; verified: VerifiedLabelProduct } {
  const approvedBy = assertNonEmptyText(input.approvedBy, 'approvedBy');
  const productKind = sanitizeProductKind(input.productKind, 'productKind');
  const now = new Date().toISOString();
  const entry = sanitizeRead({ reader: 'human_entry', model: null, readAt: now, fields: input.fields, unreadableFields: [] }, true);
  if (!labelFieldsHaveContent(entry.fields)) throw new LabelStoreValidationError('Hiçbir alanı dolu olmayan kayıt onaylanamaz.');

  return inTransaction(requireDb(), () => {
    const held = requireOpenHeld(id);
    const used = held.photos.filter((photo) => photo.slot !== null);
    if (used.length === 0) throw new LabelStoreValidationError('Türü seçilmiş en az bir etiket fotoğrafı gerekli.');
    const created = createCandidate({
      barcode: input.barcode,
      photoSource: held.photoSource,
      photos: used.map(({ slot, ref, attribution }) => ({ slot: slot!, ref, attribution })),
      observedAt: used.map((photo) => photo.takenAt).sort((a, b) => Date.parse(a) - Date.parse(b))[0]!,
      declaredProductKind: held.declaredProductKind,
      barcodeEvidence: input.barcode === held.barcode ? held.barcodeEvidence : null,
    });
    if (held.firstRead && held.secondRead) {
      recordExtraction(created.id, held.firstRead);
      recordVerification(created.id, held.secondRead, compareLabelReads(held.firstRead, held.secondRead));
    }
    requireDb().prepare('UPDATE label_candidates SET human_entry = ? WHERE id = ?').run(JSON.stringify(entry), created.id);
    const verified = writeVerified(requireCandidate(created.id), {
      fields: entry.fields,
      productKind,
      productKindSource: productKind === null ? null : 'approver',
      approvedBy,
      manualFields: manualFieldNames(entry, [held.firstRead, held.secondRead]),
    });
    requireDb()
      .prepare(`UPDATE held_products SET status = 'approved', decided_by = ?, decided_at = ?, candidate_id = ?, updated_at = ? WHERE id = ?`)
      .run(approvedBy, now, created.id, now, id);
    return { held: requireHeld(id), verified };
  });
}
