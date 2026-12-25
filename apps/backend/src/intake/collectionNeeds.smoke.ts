/**
 * RafSkoru — Gönüllü toplama ihtiyaç listesi sözleşmesi
 * apps/backend/src/intake/collectionNeeds.smoke.ts
 *
 * Doğrulananlar:
 *   - dosya yok / bozuk → boş liste, lookup eski davranışını sürdürür
 *   - geçersiz kayıtlar (yüzsüz teyit, bilinmeyen durum, bozuk barkod) atlanır
 *   - onay_bekliyor → lookup "pending_review", fotoğraf istenmez ("complete" DEĞİL)
 *   - teyit → yalnız listedeki yüzler + not istenir
 *   - dosya değişince sunucu yeniden başlatılmadan yeni içerik kullanılır
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadCatalog } from '../catalog/catalog.js';

import {
  __resetCollectionNeedsCacheForTesting,
  findCollectionNeed,
  loadCollectionNeeds,
} from './collectionNeeds.js';
import { __resetIntakeDbForTesting } from './db.js';
import { evaluateBarcodeLookup } from './lookup.js';

const PENDING_GTIN = '8690504000105';
const TEYIT_GTIN = '8690504000112';
const UNLISTED_GTIN = '8690504000129';

const fixtureDir = mkdtempSync(join(tmpdir(), 'rafskoru-intake-needs-'));
const needsPath = join(fixtureDir, 'toplama-ihtiyac.json');
const catalogPath = join(fixtureDir, 'products.jsonl');
writeFileSync(catalogPath, '');
loadCatalog(catalogPath);
__resetIntakeDbForTesting(':memory:');

try {
  // ── Dosya yok → boş liste, lookup eski davranış ───────────────────────────
  {
    __resetCollectionNeedsCacheForTesting();
    assert.equal(loadCollectionNeeds(join(fixtureDir, 'yok.json')).size, 0);
    const result = evaluateBarcodeLookup(PENDING_GTIN, 'RS-001', { collectionNeedsFilePath: join(fixtureDir, 'yok.json') });
    assert.equal(result.status, 'new');
    assert.deepEqual(result.neededSlots, ['front', 'ingredients', 'nutrition']);
  }

  // ── Bozuk JSON → boş liste ─────────────────────────────────────────────────
  {
    __resetCollectionNeedsCacheForTesting();
    writeFileSync(needsPath, '{bozuk');
    assert.equal(loadCollectionNeeds(needsPath).size, 0);
  }

  // ── Geçerli dosya: geçersiz kayıtlar atlanır ──────────────────────────────
  writeFileSync(
    needsPath,
    JSON.stringify({
      products: {
        [PENDING_GTIN]: { status: 'onay_bekliyor', neededSlots: ['ingredients'], reyon: 'sut_urunleri', note: null },
        [TEYIT_GTIN]: { status: 'teyit', neededSlots: ['nutrition', 'ingredients'], reyon: 'atistirmalik', note: 'Kapak bandı listeyi örtüyor' },
        '8690504000136': { status: 'teyit', neededSlots: [], reyon: 'diger', note: null },
        '8690504000143': { status: 'bilinmeyen', neededSlots: ['front'] },
        'abc': { status: 'onay_bekliyor', neededSlots: [] },
      },
    }),
  );
  __resetCollectionNeedsCacheForTesting();
  const needs = loadCollectionNeeds(needsPath);
  assert.equal(needs.size, 2, 'yalnız iki geçerli kayıt okunmalı');
  assert.deepEqual(findCollectionNeed(needsPath, PENDING_GTIN)?.neededSlots, [], 'onay_bekliyor hiçbir yüz istemez');
  assert.deepEqual(findCollectionNeed(needsPath, TEYIT_GTIN)?.neededSlots, ['ingredients', 'nutrition'], 'yüzler sabit sırada');
  assert.equal(findCollectionNeed(needsPath, '8690504000136'), null, 'yüzsüz teyit kaydı geçersiz');

  // ── Lookup: onay bekliyor → pending_review, fotoğraf yok ───────────────────
  {
    const result = evaluateBarcodeLookup(PENDING_GTIN, 'RS-001', { collectionNeedsFilePath: needsPath });
    assert.equal(result.status, 'pending_review');
    assert.notEqual(result.status, 'complete', 'onay bekleyen ürün "verisi tam" sayılmaz');
    assert.deepEqual(result.neededSlots, []);
  }

  // ── Lookup: teyit → üç yüz birden + not ────────────────────────────
  {
    const result = evaluateBarcodeLookup(TEYIT_GTIN, 'RS-001', { collectionNeedsFilePath: needsPath });
    assert.equal(result.status, 'missing_fields');
    assert.equal(result.needReason, 'teyit');
    assert.deepEqual(result.neededSlots, ['front', 'ingredients', 'nutrition']);
    assert.equal(result.note, 'Kapak bandı listeyi örtüyor');
  }

  // ── Listede olmayan barkod → eski davranış ────────────────────────────────
  {
    const result = evaluateBarcodeLookup(UNLISTED_GTIN, 'RS-001', { collectionNeedsFilePath: needsPath });
    assert.equal(result.status, 'new');
    assert.equal(result.needReason, undefined);
  }

  // ── Dosya değişince yeniden başlatmadan yeni içerik ───────────────────────
  {
    writeFileSync(needsPath, JSON.stringify({ products: {} }));
    const result = evaluateBarcodeLookup(PENDING_GTIN, 'RS-001', { collectionNeedsFilePath: needsPath });
    assert.equal(result.status, 'new', 'kayıt listeden çıkınca eski davranışa dönmeli');
  }

  console.log('INTAKE_COLLECTION_NEEDS_SMOKE_OK');
} finally {
  rmSync(fixtureDir, { recursive: true, force: true });
}
