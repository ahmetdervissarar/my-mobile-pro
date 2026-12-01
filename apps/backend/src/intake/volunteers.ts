/**
 * RafSkoru — Intake gönüllü anahtar deposu
 * apps/backend/src/intake/volunteers.ts
 *
 * Kod+anahtar çiftleri ORTAK bir anahtar DEĞİL, gönüllü başınadır (bkz.
 * görev onayı, madde 3) — tek bir kişinin erişimi, kod çalıştırmadan,
 * yalnızca listeden satırını silerek kapatılabilir.
 *
 * Kaynak (öncelik sırasıyla):
 *   1. INTAKE_VOLUNTEERS_JSON ortam değişkeni (satır içi JSON — konteyner
 *      dağıtımları için).
 *   2. apps/backend/data/intake/volunteers.json dosyası (repoya girmez,
 *      bkz. .gitignore). Format: {"MRS-01": "anahtar1", "MRS-02": "anahtar2"}.
 * Her istekte dosya yeniden okunur — bir satırı silip kaydetmek, süreci
 * yeniden başlatmadan erişimi hemen kapatır. Önbellek yalnız JSON
 * çözümlemesini atlar ve dosyanın İÇERİĞİNE göre karar verir; değişiklik
 * saatine (mtime) göre DEĞİL. Aynı saat diliminde art arda yapılan iki
 * kayıt aynı mtime'ı taşıyabildiği için mtime'a güvenmek, silinen bir
 * gönüllünün kabul edilmeye devam etmesine yol açıyordu.
 *
 * Anahtarlar HİÇBİR ZAMAN loglanmaz (bkz. görev onayı, madde 3) — bu dosya
 * ve auth.ts, doğrulama başarısız olsa bile yalnızca kodu/yol bilgisini
 * loglar, asla denenen anahtarı.
 *
 * Kayıt biçimi (ikisi de geçerli):
 *   - eski:  {"MRS-01": "anahtar"}
 *   - yeni:  {"RS-001": {"key": "anahtar", "reyonlar": ["atistirmalik"], "olusturuldu": "<ISO>"}}
 * Yeni biçim, koordinatör panelinden gönüllü eklenince yazılır
 * (createVolunteer). Reyon yalnız yönlendirme içindir: gönüllü başka
 * reyondan ürün de gönderebilir, engellenmez.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { isKnownCategory } from './constants.js';

export interface VolunteerRecord {
  key: string;
  reyonlar: string[];
  olusturuldu: string | null;
}

export interface VolunteerSummary {
  code: string;
  reyonlar: string[];
  olusturuldu: string | null;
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

let cachedPath: string | null = null;
let cachedRaw: string | null = null;
let cachedVolunteers: Record<string, unknown> = {};
let warnedEmpty = false;

function toRecord(value: unknown): VolunteerRecord | null {
  if (typeof value === 'string') return value ? { key: value, reyonlar: [], olusturuldu: null } : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.key !== 'string' || !raw.key) return null;
  const reyonlar = Array.isArray(raw.reyonlar)
    ? raw.reyonlar.filter((r): r is string => typeof r === 'string' && isKnownCategory(r))
    : [];
  const olusturuldu = typeof raw.olusturuldu === 'string' ? raw.olusturuldu : null;
  return { key: raw.key, reyonlar, olusturuldu };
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

/** Kod → kayıt. Bozuk satırlar (anahtarsız) atlanır. */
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
      '[intake] Hiç gönüllü kod/anahtar çifti tanımlı değil — INTAKE_VOLUNTEERS_JSON veya ' +
        `${volunteersFilePath} ayarlanana kadar hiçbir gönüllü giriş yapamaz.`,
    );
  }

  return volunteers;
}

export function verifyVolunteer(volunteersFilePath: string, code: string, key: string): boolean {
  if (!code || !key) return false;
  const volunteers = loadVolunteers(volunteersFilePath);
  return Object.prototype.hasOwnProperty.call(volunteers, code) && volunteers[code].key === key;
}

/** Gönüllünün atanmış reyonları (yoksa boş). */
export function getVolunteerReyonlar(volunteersFilePath: string, code: string): string[] {
  const volunteers = loadVolunteers(volunteersFilePath);
  return Object.prototype.hasOwnProperty.call(volunteers, code) ? volunteers[code].reyonlar : [];
}

/** Panel listesi: anahtarlar ASLA dönmez. */
export function listVolunteers(volunteersFilePath: string): VolunteerSummary[] {
  return Object.entries(loadVolunteers(volunteersFilePath))
    .map(([code, record]) => ({ code, reyonlar: record.reyonlar, olusturuldu: record.olusturuldu }))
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
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, volunteersFilePath);
}

function rawFileForWrite(volunteersFilePath: string): Record<string, unknown> {
  if (process.env.INTAKE_VOLUNTEERS_JSON?.trim()) throw new VolunteersManagedByEnvError();
  return { ...loadFromFile(volunteersFilePath) };
}

/**
 * Yeni gönüllü: kod sıradaki "RS-###", anahtar rastgele üretilir. Anahtar
 * yalnız bu dönüşte bir kez verilir; panel listesinde görünmez.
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
  const key = randomBytes(9).toString('base64url');
  data[code] = { key, reyonlar: normalized, olusturuldu: new Date().toISOString() };
  writeVolunteersFile(volunteersFilePath, data);
  return { code, key };
}

/** Atanmış reyonları değiştirir; anahtar ve oluşturulma zamanı korunur. */
export function updateVolunteerReyonlar(volunteersFilePath: string, code: string, reyonlar: unknown): VolunteerSummary {
  const normalized = normalizeReyonlar(reyonlar);
  const data = rawFileForWrite(volunteersFilePath);
  const record = Object.prototype.hasOwnProperty.call(data, code) ? toRecord(data[code]) : null;
  if (!record) throw new VolunteerNotFoundError();
  data[code] = { key: record.key, reyonlar: normalized, olusturuldu: record.olusturuldu };
  writeVolunteersFile(volunteersFilePath, data);
  return { code, reyonlar: normalized, olusturuldu: record.olusturuldu };
}

/** Yalnız testler için — içerik önbelleğini sıfırlar. */
export function __resetVolunteersCacheForTesting(): void {
  cachedPath = null;
  cachedRaw = null;
  cachedVolunteers = {};
  warnedEmpty = false;
}
