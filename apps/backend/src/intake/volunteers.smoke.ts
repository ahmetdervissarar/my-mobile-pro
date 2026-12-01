/**
 * RafSkoru — Intake gönüllü anahtar deposu sözleşmesi
 * apps/backend/src/intake/volunteers.smoke.ts
 *
 * Kanıtlamak istediği: gönüllü başına anahtar (ortak anahtar DEĞİL),
 * dosyayı değiştirip yeniden başlatmadan tek kişinin erişiminin
 * kapatılabilmesi (önbellek bunu engellemiyor — dosya aynı anda art arda
 * değişse ve boyutu aynı kalsa bile), ve INTAKE_VOLUNTEERS_JSON
 * verildiğinde dosyanın yok sayılması.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  __resetVolunteersCacheForTesting,
  createVolunteer,
  getVolunteerReyonlar,
  InvalidReyonError,
  listVolunteers,
  updateVolunteerReyonlar,
  verifyVolunteer,
  VolunteerNotFoundError,
  VolunteersManagedByEnvError,
} from './volunteers.js';

const fixtureDir = mkdtempSync(join(tmpdir(), 'rafskoru-intake-volunteers-'));
const volunteersPath = join(fixtureDir, 'volunteers.json');

function writeVolunteers(map: Record<string, string>): void {
  writeFileSync(volunteersPath, JSON.stringify(map));
}

// ── Doğru kod+anahtar → true; yanlış anahtar veya bilinmeyen kod → false ─
{
  __resetVolunteersCacheForTesting();
  writeVolunteers({ 'MRS-01': 'key-1', 'MRS-02': 'key-2' });

  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true);
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'yanlis-anahtar'), false);
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-99', 'key-1'), false, 'tanımsız kod reddedilmeli');
  assert.equal(verifyVolunteer(volunteersPath, '', ''), false, 'boş kod/anahtar reddedilmeli');
}

// ── Dosyadan bir satır silinince o kişi HEMEN kapanmalı ──────────────────
// (süreç yeniden başlatılmadan — bkz. görev onayı, madde 3 "tek kişinin
// erişimi kapatılabilsin"). Bu yazım bir öncekiyle aynı saat diliminde
// gerçekleşebilir (aynı mtime); karar dosyanın içeriğine göre verilmelidir.
{
  writeVolunteers({ 'MRS-01': 'key-1' }); // MRS-02 satırı silindi

  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true, 'kalan gönüllü çalışmaya devam etmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-02', 'key-2'), false, 'silinen gönüllü hemen reddedilmeli');
}

// ── Anahtar aynı uzunlukta bir değerle değişince eski anahtar HEMEN kapanmalı
// (dosya boyutu ve büyük olasılıkla mtime aynı kalır — yalnız içerik farklıdır).
{
  writeVolunteers({ 'MRS-01': 'key-9' });

  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), false, 'değiştirilen eski anahtar hemen reddedilmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-9'), true, 'yeni anahtar hemen kabul edilmeli');

  // Sonraki blok dosyada MRS-01/key-1 bulunmasına dayanır; geri yazılır.
  writeVolunteers({ 'MRS-01': 'key-1' });
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true, 'geri yazılan anahtar hemen kabul edilmeli');
}

// ── INTAKE_VOLUNTEERS_JSON ayarlıysa dosya tamamen yok sayılır ───────────
{
  __resetVolunteersCacheForTesting();
  process.env.INTAKE_VOLUNTEERS_JSON = JSON.stringify({ 'ENV-01': 'env-key' });

  assert.equal(verifyVolunteer(volunteersPath, 'ENV-01', 'env-key'), true, 'env değişkenindeki gönüllü kabul edilmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), false, 'env ayarlıyken dosyadaki gönüllü görülmemeli');

  delete process.env.INTAKE_VOLUNTEERS_JSON;
}

// ── Yeni biçim: {key, reyonlar} — eski "kod: anahtar" satırıyla birlikte çalışır ─
{
  __resetVolunteersCacheForTesting();
  writeFileSync(
    volunteersPath,
    JSON.stringify({
      'MRS-01': 'key-1',
      'RS-001': { key: 'yeni-anahtar', reyonlar: ['atistirmalik', 'bilinmeyen-reyon'], olusturuldu: '2026-12-01T10:00:00.000Z' },
      'RS-BOZUK': { reyonlar: ['icecek'] },
    }),
  );

  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true, 'eski biçim çalışmaya devam etmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'RS-001', 'yeni-anahtar'), true, 'yeni biçim kabul edilmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'RS-BOZUK', ''), false, 'anahtarsız kayıt asla kabul edilmemeli');
  assert.equal(verifyVolunteer(volunteersPath, '__proto__', 'x'), false, 'nesne özelliği adları kod sayılmamalı');
  assert.deepEqual(getVolunteerReyonlar(volunteersPath, 'RS-001'), ['atistirmalik'], 'bilinmeyen reyon atlanmalı');
  assert.deepEqual(getVolunteerReyonlar(volunteersPath, 'MRS-01'), [], 'eski biçimde reyon yok');

  const list = listVolunteers(volunteersPath);
  assert.deepEqual(list.map((v) => v.code), ['MRS-01', 'RS-001'], 'bozuk kayıt listelenmemeli');
  assert.ok(!JSON.stringify(list).includes('yeni-anahtar'), 'liste anahtar içermemeli');
}

// ── Panelden gönüllü ekleme ve reyon güncelleme ──────────────────────────
{
  const created = createVolunteer(volunteersPath, ['icecek', 'icecek']);
  assert.equal(created.code, 'RS-002', 'kod sıradaki RS numarası olmalı');
  assert.ok(created.key.length >= 12, 'anahtar yeterince uzun olmalı');
  assert.equal(verifyVolunteer(volunteersPath, 'RS-002', created.key), true, 'yeni gönüllü hemen giriş yapabilmeli');
  assert.deepEqual(getVolunteerReyonlar(volunteersPath, 'RS-002'), ['icecek'], 'tekrarlanan reyon tekilleşmeli');
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true, 'ekleme eski kayıtları bozmamalı');

  assert.throws(() => createVolunteer(volunteersPath, []), InvalidReyonError, 'reyonsuz gönüllü eklenmemeli');
  assert.throws(() => createVolunteer(volunteersPath, ['uydurma']), InvalidReyonError, 'bilinmeyen reyon reddedilmeli');

  const updated = updateVolunteerReyonlar(volunteersPath, 'MRS-01', ['sut_urunleri']);
  assert.deepEqual(updated.reyonlar, ['sut_urunleri']);
  assert.equal(verifyVolunteer(volunteersPath, 'MRS-01', 'key-1'), true, 'reyon güncellemesi anahtarı korumalı');
  assert.throws(() => updateVolunteerReyonlar(volunteersPath, 'RS-999', ['icecek']), VolunteerNotFoundError);

  process.env.INTAKE_VOLUNTEERS_JSON = JSON.stringify({ 'ENV-01': 'env-key' });
  assert.throws(() => createVolunteer(volunteersPath, ['icecek']), VolunteersManagedByEnvError, 'env yönetiminde panelden ekleme yok');
  delete process.env.INTAKE_VOLUNTEERS_JSON;
}

rmSync(fixtureDir, { recursive: true, force: true });
console.log('INTAKE_VOLUNTEERS_SMOKE_OK');
