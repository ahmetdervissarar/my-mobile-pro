/**
 * RafSkoru — Intake gönüllü kimlik deposu
 * apps/backend/src/intake/volunteers.ts
 *
 * Kod+şifre çiftleri ORTAK bir anahtar DEĞİL, gönüllü başınadır (bkz.
 * görev onayı, madde 3) — tek bir kişinin erişimi, kod çalıştırmadan,
 * yalnızca listeden satırını silerek kapatılabilir.
 *
 * Kaynak (öncelik sırasıyla):
 *   1. INTAKE_VOLUNTEERS_JSON ortam değişkeni (satır içi JSON — konteyner
 *      dağıtımları için). Bu kurulumda kayıtlar SALT OKUNURDUR.
 *   2. apps/backend/data/intake/volunteers.json dosyası (repoya girmez,
 *      bkz. .gitignore).
 * Her istekte dosya yeniden okunur — bir satırı silip kaydetmek, süreci
 * yeniden başlatmadan erişimi hemen kapatır. Önbellek yalnız JSON
 * çözümlemesini atlar ve dosyanın İÇERİĞİNE göre karar verir; değişiklik
 * saatine (mtime) göre DEĞİL.
 *
 * Şifreler/anahtarlar HİÇBİR ZAMAN loglanmaz; doğrulama başarısız olsa bile
 * yalnızca kod loglanır.
 *
 * Kayıt biçimi (hepsi okunur):
 *   - eski:   {"MRS-01": "anahtar"}                       (düz metin; env'de de)
 *   - eski2:  {"RS-001": {"key": "anahtar", "reyonlar": [...], "olusturuldu": "<ISO>"}}
 *   - güncel: {"RS-001": {"hash": "scrypt$...", "reyonlar": [...], "olusturuldu": "<ISO>",
 *              "mustChange": true, "sifreGuncellendi": "<ISO>"}}
 * Dosyaya düz metin şifre/anahtar YAZILMAZ: scrypt özeti (node:crypto, yeni paket yok).
 * Dosyadaki eski düz metin anahtar, ilk başarılı girişte özete çevrilir. Gönüllü kendi
 * şifresini belirler (changeVolunteerPassword); koordinatör geçici anahtarla sıfırlar
 * (resetVolunteerPassword). Reyon yalnız yönlendirme içindir: gönüllü başka reyondan
 * ürün de gönderebilir, engellenmez.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { isKnownCategory } from './constants.js';

export interface VolunteerRecord {
  /** Eski düz metin anahtar (yalnız env ya da henüz dönüştürülmemiş dosya kaydı). */
  key: string | null;
  /** scrypt özeti: "scrypt$N$r$p$tuz$özet" (base64url). */
  hash: string | null;
  reyonlar: string[];
  olusturuldu: string | null;
  /** Koordinatörün verdiği geçici anahtarla giriliyor; gönüllü kendi şifresini belirlemeli. */
  mustChange: boolean;
  sifreGuncellendi: string | null;
}

export interface VolunteerSummary {
  code: string;
  reyonlar: string[];
  olusturuldu: string | null;
  mustChange: boolean;
}

/** INTAKE_VOLUNTEERS_JSON ile yönetilen kurulumda panelden gönüllü eklenemez/değiştirilemez. */
export class VolunteersManagedByEnvError extends Error {
  constructor() {
    super('Gönüllüler INTAKE_VOLUNTEERS_JSON ile yönetiliyor; panelden değiştirilemez.');
  }
}

export class InvalidReyonError extends Error {
  constructor() {
    super('En az bir geçerli reyon seçilmeli.');
  }
}

export class VolunteerNotFoundError extends Error {
  constructor() {
    super('Gönüllü bulunamadı.');
  }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('Mevcut şifre hatalı.');
  }
}

export type WeakPasswordReason = 'too_short' | 'too_long' | 'same_as_current' | 'contains_code';

export class WeakPasswordError extends Error {
  constructor(public readonly reason: WeakPasswordReason) {
    super(`Şifre kurala uymuyor: ${reason}`);
  }
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
const MAX_SECRET_LENGTH = 256;

// ── scrypt özeti ─────────────────────────────────────────────────────────
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(secret, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function verifyHash(secret: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![n, r, p].every((v) => Number.isInteger(v) && v > 0) || n > 1 << 20) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length === 0 || expected.length === 0) return false;
  const derived = scryptSync(secret, salt, expected.length, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 });
  return timingSafeEqual(derived, expected);
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Başarılı doğrulama önbelleği: her istek kimlik taşıdığı için her seferinde scrypt
 * çalıştırmamak üzere. Anahtar: kod + kayıtlı özet; değer: şifrenin SHA-256'sı. Özet
 * değişince (şifre değişti/sıfırlandı) eski giriş kendiliğinden geçersizleşir.
 */
const verifiedCache = new Map<string, string>();

let cachedPath: string | null = null;
let cachedRaw: string | null = null;
let cachedVolunteers: Record<string, unknown> = {};
let warnedEmpty = false;

function toRecord(value: unknown): VolunteerRecord | null {
  if (typeof value === 'string') {
    return value
      ? { key: value, hash: null, reyonlar: [], olusturuldu: null, mustChange: false, sifreGuncellendi: null }
      : null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const key = typeof raw.key === 'string' && raw.key ? raw.key : null;
  const hash = typeof raw.hash === 'string' && raw.hash.startsWith('scrypt$') ? raw.hash : null;
  if (!key && !hash) return null;
  const reyonlar = Array.isArray(raw.reyonlar)
    ? raw.reyonlar.filter((r): r is string => typeof r === 'string' && isKnownCategory(r))
    : [];
  const olusturuldu = typeof raw.olusturuldu === 'string' ? raw.olusturuldu : null;
  const sifreGuncellendi = typeof raw.sifreGuncellendi === 'string' ? raw.sifreGuncellendi : null;
  return { key, hash, reyonlar, olusturuldu, mustChange: raw.mustChange === true, sifreGuncellendi };
}

/** Dosyaya yazılacak biçim: düz metin şifre/anahtar ASLA yazılmaz. */
function toStored(record: VolunteerRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { hash: record.hash, reyonlar: record.reyonlar, olusturuldu: record.olusturuldu };
  if (record.mustChange) out.mustChange = true;
  if (record.sifreGuncellendi) out.sifreGuncellendi = record.sifreGuncellendi;
  return out;
}

function loadFromEnv(): Record<string, unknown> | null {
  const raw = process.env.INTAKE_VOLUNTEERS_JSON?.trim();
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    console.warn('[intake] INTAKE_VOLUNTEERS_JSON geçerli bir { kod: anahtar } nesnesi değil; yok sayılıyor.');
  } catch {
    console.warn('[intake] INTAKE_VOLUNTEERS_JSON çözümlenemedi (geçersiz JSON); yok sayılıyor.');
  }
  return null;
}

function loadFromFile(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};

  try {
    const raw = readFileSync(path, 'utf8');
    if (path === cachedPath && raw === cachedRaw) {
      return cachedVolunteers;
    }

    const parsed = JSON.parse(raw) as unknown;
    const volunteers =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};

    cachedPath = path;
    cachedRaw = raw;
    cachedVolunteers = volunteers;
    return volunteers;
  } catch (err) {
    console.warn(`[intake] volunteers.json okunamadı/çözümlenemedi: ${(err as Error).message}`);
    return {};
  }
}

/** volunteers.json'un beklenen yolu — index.ts açılışta ve auth.ts her istekte bunu kullanır. */
export function getVolunteersFilePath(dataDir: string): string {
  return `${dataDir}/volunteers.json`;
}

/** Kod → kayıt. Bozuk satırlar (şifresiz) atlanır. */
export function loadVolunteers(volunteersFilePath: string): Record<string, VolunteerRecord> {
  const fromEnv = loadFromEnv();
  const raw = fromEnv ?? loadFromFile(volunteersFilePath);
  const volunteers: Record<string, VolunteerRecord> = {};
  for (const [code, value] of Object.entries(raw)) {
    const record = toRecord(value);
    if (record) volunteers[code] = record;
  }

  if (Object.keys(volunteers).length === 0 && !warnedEmpty) {
    warnedEmpty = true;
    console.warn(
      '[intake] Hiç gönüllü kod/şifre çifti tanımlı değil — INTAKE_VOLUNTEERS_JSON veya ' +
        `${volunteersFilePath} ayarlanana kadar hiçbir gönüllü giriş yapamaz.`,
    );
  }

  return volunteers;
}

function managedByEnv(): boolean {
  return Boolean(process.env.INTAKE_VOLUNTEERS_JSON?.trim());
}

function checkSecret(code: string, record: VolunteerRecord, secret: string): boolean {
  if (record.hash) {
    const cacheKey = `${code}\u0000${record.hash}`;
    const digest = createHash('sha256').update(secret, 'utf8').digest('hex');
    const cached = verifiedCache.get(cacheKey);
    if (cached && sameText(cached, digest)) return true;
    if (!verifyHash(secret, record.hash)) return false;
    if (verifiedCache.size > 1000) verifiedCache.clear();
    verifiedCache.set(cacheKey, digest);
    return true;
  }
  return record.key !== null && sameText(record.key, secret);
}

export function verifyVolunteer(volunteersFilePath: string, code: string, key: string): boolean {
  if (!code || !key || key.length > MAX_SECRET_LENGTH) return false;
  const volunteers = loadVolunteers(volunteersFilePath);
  if (!Object.prototype.hasOwnProperty.call(volunteers, code)) return false;
  const record = volunteers[code];
  if (!checkSecret(code, record, key)) return false;

  // Dosyadaki eski düz metin anahtarı ilk başarılı girişte özete çevir (env salt okunur).
  if (!record.hash && !managedByEnv()) {
    try {
      const data = rawFileForWrite(volunteersFilePath);
      const current = Object.prototype.hasOwnProperty.call(data, code) ? toRecord(data[code]) : null;
      if (current && !current.hash && current.key !== null && sameText(current.key, key)) {
        // Panelden eklenmiş (olusturuldu dolu) eski kayıttaki anahtar koordinatörün verdiği
        // geçici anahtardır: gönüllüden kendi şifresini belirlemesi istenir.
        const fromPanel = current.olusturuldu !== null;
        data[code] = toStored({ ...current, key: null, hash: hashSecret(key), mustChange: fromPanel || current.mustChange });
        writeVolunteersFile(volunteersFilePath, data);
      }
    } catch (err) {
      console.warn(`[intake] eski anahtar özete çevrilemedi (kod: ${code}): ${(err as Error).message}`);
    }
  }
  return true;
}

/** Gönüllü geçici anahtarla mı giriyor (kendi şifresini belirlemeli mi)? */
export function getVolunteerMustChange(volunteersFilePath: string, code: string): boolean {
  const volunteers = loadVolunteers(volunteersFilePath);
  return Object.prototype.hasOwnProperty.call(volunteers, code) ? volunteers[code].mustChange : false;
}

/** Gönüllünün atanmış reyonları (yoksa boş). */
export function getVolunteerReyonlar(volunteersFilePath: string, code: string): string[] {
  const volunteers = loadVolunteers(volunteersFilePath);
  return Object.prototype.hasOwnProperty.call(volunteers, code) ? volunteers[code].reyonlar : [];
}

/** Panel listesi: şifre/özet ASLA dönmez. */
export function listVolunteers(volunteersFilePath: string): VolunteerSummary[] {
  return Object.entries(loadVolunteers(volunteersFilePath))
    .map(([code, record]) => ({
      code,
      reyonlar: record.reyonlar,
      olusturuldu: record.olusturuldu,
      mustChange: record.mustChange,
    }))
    .sort((a, b) => a.code.localeCompare(b.code, 'tr'));
}

function normalizeReyonlar(reyonlar: unknown): string[] {
  const list = Array.isArray(reyonlar) ? reyonlar.filter((r): r is string => typeof r === 'string') : [];
  const unique = [...new Set(list.map((r) => r.trim()))];
  if (unique.length === 0 || !unique.every((r) => isKnownCategory(r))) throw new InvalidReyonError();
  return unique;
}

function writeVolunteersFile(volunteersFilePath: string, data: Record<string, unknown>): void {
  const tmp = `${volunteersFilePath}.incoming`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, volunteersFilePath);
}

function rawFileForWrite(volunteersFilePath: string): Record<string, unknown> {
  if (managedByEnv()) throw new VolunteersManagedByEnvError();
  return { ...loadFromFile(volunteersFilePath) };
}

function findForWrite(data: Record<string, unknown>, code: string): VolunteerRecord {
  const record = Object.prototype.hasOwnProperty.call(data, code) ? toRecord(data[code]) : null;
  if (!record) throw new VolunteerNotFoundError();
  return record;
}

function newTemporaryKey(): string {
  return randomBytes(9).toString('base64url');
}

/**
 * Yeni gönüllü: kod sıradaki "RS-###", geçici anahtar rastgele üretilir. Anahtar
 * yalnız bu dönüşte bir kez verilir; dosyada yalnız özeti durur. Gönüllü ilk girişte
 * kendi şifresini belirler (mustChange).
 */
export function createVolunteer(volunteersFilePath: string, reyonlar: unknown): { code: string; key: string } {
  const normalized = normalizeReyonlar(reyonlar);
  const data = rawFileForWrite(volunteersFilePath);
  let max = 0;
  for (const code of Object.keys(data)) {
    const match = /^RS-(\d+)$/.exec(code);
    if (match) max = Math.max(max, Number(match[1]));
  }
  const code = `RS-${String(max + 1).padStart(3, '0')}`;
  const key = newTemporaryKey();
  data[code] = toStored({
    key: null,
    hash: hashSecret(key),
    reyonlar: normalized,
    olusturuldu: new Date().toISOString(),
    mustChange: true,
    sifreGuncellendi: null,
  });
  writeVolunteersFile(volunteersFilePath, data);
  return { code, key };
}

/** Atanmış reyonları değiştirir; şifre ve oluşturulma zamanı korunur. */
export function updateVolunteerReyonlar(volunteersFilePath: string, code: string, reyonlar: unknown): VolunteerSummary {
  const normalized = normalizeReyonlar(reyonlar);
  const data = rawFileForWrite(volunteersFilePath);
  const record = findForWrite(data, code);
  // Düz metin eski anahtar varsa bu yazımda özete çevrilir (dosyada düz metin bırakılmaz).
  const hash = record.hash ?? (record.key ? hashSecret(record.key) : null);
  data[code] = toStored({ ...record, key: null, hash, reyonlar: normalized });
  writeVolunteersFile(volunteersFilePath, data);
  return { code, reyonlar: normalized, olusturuldu: record.olusturuldu, mustChange: record.mustChange };
}

/** Koordinatör sıfırlaması: yeni geçici anahtar (bir kez döner); gönüllü ilk girişte değiştirir. */
export function resetVolunteerPassword(volunteersFilePath: string, code: string): { code: string; key: string } {
  const data = rawFileForWrite(volunteersFilePath);
  const record = findForWrite(data, code);
  const key = newTemporaryKey();
  data[code] = toStored({
    ...record,
    key: null,
    hash: hashSecret(key),
    mustChange: true,
    sifreGuncellendi: new Date().toISOString(),
  });
  writeVolunteersFile(volunteersFilePath, data);
  return { code, key };
}

export function validateNewPassword(code: string, current: string, next: string): WeakPasswordReason | null {
  if (next.length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (next.length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (next === current) return 'same_as_current';
  if (code && next.toLocaleLowerCase('tr-TR').includes(code.toLocaleLowerCase('tr-TR'))) return 'contains_code';
  return null;
}

/** Gönüllünün kendi şifresini belirlemesi. Mevcut şifre/anahtar doğrulanmadan değişmez. */
export function changeVolunteerPassword(volunteersFilePath: string, code: string, current: string, next: string): void {
  const data = rawFileForWrite(volunteersFilePath);
  const record = findForWrite(data, code);
  if (!current || current.length > MAX_SECRET_LENGTH || !checkSecret(code, record, current)) {
    throw new WrongPasswordError();
  }
  const reason = validateNewPassword(code, current, next);
  if (reason) throw new WeakPasswordError(reason);
  data[code] = toStored({
    ...record,
    key: null,
    hash: hashSecret(next),
    mustChange: false,
    sifreGuncellendi: new Date().toISOString(),
  });
  writeVolunteersFile(volunteersFilePath, data);
}

/** Yalnız testler için — içerik ve doğrulama önbelleklerini sıfırlar. */
export function __resetVolunteersCacheForTesting(): void {
  cachedPath = null;
  cachedRaw = null;
  cachedVolunteers = {};
  warnedEmpty = false;
  verifiedCache.clear();
}
