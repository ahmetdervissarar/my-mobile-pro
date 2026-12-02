/**
 * RafSkoru — Intake kimlik doğrulama
 * apps/backend/src/intake/auth.ts
 *
 * İki ayrı anahtar sınıfı (bkz. görev onayı, madde 3):
 *   - Gönüllü: kod + gönüllü başına anahtar (volunteers.ts, tek kişi
 *     kapatılabilir).
 *   - Yönetici: tek INTAKE_ADMIN_KEY ortam değişkeni, gönüllülerden ayrı.
 * Her iki yol da yalnızca özel HTTP başlıklarını okur (gövdeyi değil) —
 * böylece GET uç noktaları (lookup, progress) da kimlik doğrulayabilir ve
 * hiçbir yerde req.body/headers toptan loglanmaz. Başarısız denemelerde
 * DENENEN anahtar asla loglanmaz, yalnızca kod (gönüllü) veya "admin"
 * etiketi.
 */
import { timingSafeEqual } from 'node:crypto';

import type { NextFunction, Request, Response } from 'express';

import { verifyVolunteer } from './volunteers.js';

/**
 * Yönetici anahtarına kaba kuvvet koruması: aynı istemci adresinden
 * ADMIN_FAIL_WINDOW_MS içinde ADMIN_FAIL_MAX yanlış denemeden sonra pencere
 * bitene kadar HER istek (doğru anahtarla gelse bile) 429 alır. Başarılı
 * giriş sayacı sıfırlar. Bellekte tutulur; süreç yeniden başlayınca sıfırlanır.
 * Üretimde 'trust proxy' açık olduğu için req.ip gerçek istemci adresidir
 * (bkz. index.ts).
 */
const ADMIN_FAIL_WINDOW_MS = 15 * 60_000;
const ADMIN_FAIL_MAX = 10;
const adminFailures = new Map<string, { count: number; firstAt: number }>();

function adminClientKey(req: Request): string {
  return req.ip ?? 'unknown';
}

function isAdminBlocked(key: string, now: number): boolean {
  const entry = adminFailures.get(key);
  if (!entry) return false;
  if (now - entry.firstAt >= ADMIN_FAIL_WINDOW_MS) {
    adminFailures.delete(key);
    return false;
  }
  return entry.count >= ADMIN_FAIL_MAX;
}

function recordAdminFailure(key: string, now: number): void {
  const entry = adminFailures.get(key);
  if (!entry || now - entry.firstAt >= ADMIN_FAIL_WINDOW_MS) {
    adminFailures.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

/** Sabit süreli karşılaştırma: anahtarın ne kadarının doğru olduğu yanıt süresinden çıkarılamaz. */
function sameSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Yalnız testler için — yanlış deneme sayaçlarını sıfırlar. */
export function __resetAdminAuthFailuresForTesting(): void {
  adminFailures.clear();
}

export const VOLUNTEER_CODE_HEADER = 'x-intake-volunteer-code';
export const VOLUNTEER_KEY_HEADER = 'x-intake-volunteer-key';
export const ADMIN_KEY_HEADER = 'x-intake-admin-key';

export interface IntakeAuthContext {
  volunteersFilePath: string;
}

function headerValue(req: Request, name: string): string {
  const value = req.header(name);
  return typeof value === 'string' ? value.trim() : '';
}

export function requireVolunteerAuth(context: IntakeAuthContext) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const code = headerValue(req, VOLUNTEER_CODE_HEADER);
    const key = headerValue(req, VOLUNTEER_KEY_HEADER);

    if (!verifyVolunteer(context.volunteersFilePath, code, key)) {
      console.warn(`[intake] gönüllü kimlik doğrulama reddedildi (kod: ${code || '(boş)'})`);
      res.status(401).json({ ok: false, error: 'invalid_volunteer_credentials' });
      return;
    }

    req.intakeVolunteerCode = code;
    next();
  };
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const provided = headerValue(req, ADMIN_KEY_HEADER);
  const expected = process.env.INTAKE_ADMIN_KEY?.trim();

  if (!expected) {
    console.warn('[intake] INTAKE_ADMIN_KEY tanımlı değil — panel uç noktaları kapalı.');
    res.status(503).json({ ok: false, error: 'admin_key_not_configured' });
    return;
  }

  const clientKey = adminClientKey(req);
  const now = Date.now();
  if (isAdminBlocked(clientKey, now)) {
    console.warn('[intake] yönetici girişi geçici olarak engellendi (çok sayıda yanlış deneme)');
    res.status(429).json({ ok: false, error: 'too_many_admin_attempts' });
    return;
  }

  if (!provided || !sameSecret(provided, expected)) {
    recordAdminFailure(clientKey, now);
    console.warn('[intake] yönetici kimlik doğrulama reddedildi');
    res.status(401).json({ ok: false, error: 'invalid_admin_key' });
    return;
  }

  adminFailures.delete(clientKey);
  next();
}

declare global {
  namespace Express {
    interface Request {
      intakeVolunteerCode?: string;
    }
  }
}
