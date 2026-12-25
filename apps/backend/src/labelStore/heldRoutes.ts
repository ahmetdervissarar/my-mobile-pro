/**
 * RafSkoru — Bekleyen ürünler uç noktaları (ADR-012)
 * apps/backend/src/labelStore/heldRoutes.ts
 *
 * /api/label-review/held altında çalışır; yönetici anahtarı ve depo denetimi üst
 * router'dadır (reviewRoutes.ts). Onay yalnız insanın isteğiyle verilir.
 * Yüklenen fotoğrafın türü ilk baytlarından anlaşılır, üst verisi (konum, cihaz)
 * silinir, adı sunucuda üretilir. Günlüğe alan değeri ya da barkod yazılmaz.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import express, { Router, type Response } from 'express';

import { getCatalog } from '../catalog/catalog.js';
import { MAX_PHOTO_BYTES, validatePhotoUpload } from '../intake/photoValidation.js';
import { isValidGtin } from '../tools/offTurkey/normalize.js';
import {
  approveHeldProduct,
  closeHeldProduct,
  createHeldProduct,
  getCurrentVerified,
  getHeldProduct,
  HeldProductNotFoundError,
  LabelStoreValidationError,
  listCandidatesForBarcode,
  listHeldProducts,
  reopenHeldProduct,
  updateHeldProduct,
} from './db.js';
import { applyPhotoSlots, HELD_MAX_PHOTOS, heldConfirmations, parseCloseRequest, parseHeldApproval, parseHeldDraft, parseTakenOn } from './held.js';
import { stripImageMetadata } from './imageMetadata.js';
import type { HeldProduct, HeldProductStatus, LabelPhotoSlot, LabelFields } from './types.js';

const PHOTO_ERRORS: Record<string, string> = {
  empty_file: 'Fotoğraf boş geldi.',
  file_too_large: `Fotoğraf çok büyük (en fazla ${MAX_PHOTO_BYTES / 1024 / 1024} MB).`,
  invalid_file_type: 'Yalnız JPEG ya da PNG fotoğraf eklenebilir.',
};

export interface HeldRouterOptions {
  photoRootDir: string;
  sendPhoto: (res: Response, ref: string) => void;
  sendError: (res: Response, err: unknown) => void;
}

function requireHeldById(id: unknown): HeldProduct {
  const held = getHeldProduct(String(id));
  if (!held) throw new HeldProductNotFoundError('Bekleyen ürün bulunamadı.');
  return held;
}

function storeState(barcode: string): { verifiedVersion: number | null; verifiedFields: LabelFields | null; pendingCandidates: number } {
  const verified = getCurrentVerified(barcode);
  return {
    verifiedVersion: verified?.version ?? null,
    verifiedFields: verified?.fields ?? null,
    pendingCandidates: listCandidatesForBarcode(barcode).filter((candidate) => candidate.status === 'agreed' || candidate.status === 'disagreed').length,
  };
}

function detail(held: HeldProduct) {
  const { photos, ...rest } = held;
  return {
    ok: true,
    // Dosya yolu istemciye verilmez; fotoğraf kimliğiyle istenir.
    held: { ...rest, photos: photos.map(({ ref: _ref, ...photo }) => photo) },
    store: storeState(held.barcode),
    offCatalog: getCatalog().byId.has(held.barcode),
  };
}

export function createHeldRouter({ photoRootDir, sendPhoto, sendError }: HeldRouterOptions): Router {
  const router = Router();
  const handle = (work: (req: express.Request, res: Response) => void) => (req: express.Request, res: Response) => {
    try {
      work(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

  router.get('/', handle((req, res) => {
    const status = String(req.query.status ?? 'open') as HeldProductStatus;
    if (!['open', 'approved', 'closed'].includes(status)) throw new LabelStoreValidationError('Liste türü geçersiz.');
    res.json({
      ok: true,
      held: listHeldProducts(status).map((held) => ({
        id: held.id,
        barcode: held.barcode,
        title: held.draft?.text.productName || held.title || held.firstRead?.fields.productName || held.secondRead?.fields.productName || null,
        batch: held.batch,
        kind: held.kind,
        reason: held.reason,
        needed: held.needed,
        photoCount: held.photos.length,
        hasDraft: held.draft !== null,
        decidedAt: held.decidedAt,
        closeReason: held.closeReason,
      })),
    });
  }));

  // Listede olmayan ürün: önce barkodla açılır, fotoğraflar ve bilgiler sonra eklenir.
  router.post('/', handle((req, res) => {
    const barcode = String(req.body?.barcode ?? '').trim();
    if (!isValidGtin(barcode)) throw new LabelStoreValidationError('Barkod geçerli değil; bir rakam yanlış olabilir.');
    const open = listHeldProducts('open').find((held) => held.barcode === barcode);
    if (open) {
      res.json({ ...detail(open), existing: true });
      return;
    }
    const { held } = createHeldProduct({
      sourceKey: `elle/${randomUUID()}`,
      barcode,
      batch: 'elle',
      title: null,
      kind: 'new',
      reason: 'Elle eklenen yeni ürün.',
      needed: 'ön yüz, içindekiler ve besin tablosu fotoğrafı',
      photoSource: 'intake',
      photos: [],
      declaredProductKind: null,
      barcodeEvidence: null,
      firstRead: null,
      secondRead: null,
    });
    res.status(201).json({ ...detail(held), existing: false });
  }));

  router.get('/:id', handle((req, res) => {
    res.json(detail(requireHeldById(req.params.id)));
  }));

  router.get('/:id/photos/:photoId', handle((req, res) => {
    const photo = requireHeldById(req.params.id).photos.find((item) => item.id === req.params.photoId);
    if (!photo) {
      res.status(404).json({ ok: false, error: 'photo_not_found' });
      return;
    }
    sendPhoto(res, photo.ref);
  }));

  router.post('/:id/photos', express.raw({ type: () => true, limit: '8mb' }), handle((req, res) => {
    const held = requireHeldById(req.params.id);
    if (held.photos.length >= HELD_MAX_PHOTOS) throw new LabelStoreValidationError(`Bir ürüne en fazla ${HELD_MAX_PHOTOS} fotoğraf eklenebilir.`);
    const takenAt = parseTakenOn(req.query.takenOn);
    const slot = String(req.query.slot ?? '') as LabelPhotoSlot;
    const id = randomUUID();
    // Tür denetimi dosya yazılmadan önce yapılır.
    applyPhotoSlots([{ id, slot: null, ref: '-', attribution: null, takenAt, origin: 'uploaded' }], { [id]: slot });
    if (!Buffer.isBuffer(req.body)) throw new LabelStoreValidationError(PHOTO_ERRORS.invalid_file_type!);
    const check = validatePhotoUpload(req.body);
    if (!check.ok) throw new LabelStoreValidationError(PHOTO_ERRORS[check.error]!);
    const clean = stripImageMetadata(req.body, check.type);
    if (!clean) throw new LabelStoreValidationError('Fotoğraf dosyası bozuk görünüyor; yeniden kaydedip deneyin.');
    if (held.status !== 'open') updateHeldProduct(held.id, {}); // karar verilmişse hata verir, dosya yazılmaz

    const ref = `label-store/elle/${held.id}/${id}.${check.type === 'jpeg' ? 'jpg' : 'png'}`;
    mkdirSync(join(photoRootDir, 'label-store', 'elle', held.id), { recursive: true });
    writeFileSync(join(photoRootDir, ref), clean);
    const updated = updateHeldProduct(held.id, {
      photos: [...held.photos, { id, slot, ref, attribution: null, takenAt, origin: 'uploaded' }],
    });
    res.status(201).json({ ...detail(updated), photoId: id });
  }));

  router.post('/:id/draft', handle((req, res) => {
    const held = requireHeldById(req.params.id);
    const draft = parseHeldDraft(req.body?.draft);
    const updated = updateHeldProduct(held.id, { draft, photos: applyPhotoSlots(held.photos, req.body?.photoSlots) });
    res.json(detail(updated));
  }));

  router.post('/:id/approve', handle((req, res) => {
    const held = requireHeldById(req.params.id);
    const { confirmed, photos, ...input } = parseHeldApproval(req.body, held);
    const missing = heldConfirmations(held, { ...input, photos }, storeState(input.barcode)).filter((item) => !confirmed.has(item.code));
    if (missing.length > 0) {
      res.status(409).json({ ok: false, error: 'confirmation_needed', confirmations: missing });
      return;
    }
    updateHeldProduct(held.id, { photos });
    const { verified } = approveHeldProduct(held.id, input);
    console.log(`[label-review] bekleyen ürün onaylandı sürüm=${verified.version} elle=${verified.manualFields?.length ?? 0}`);
    res.json({ ok: true, verified });
  }));

  router.post('/:id/close', handle((req, res) => {
    res.json(detail(closeHeldProduct(String(req.params.id), parseCloseRequest(req.body))));
  }));

  router.post('/:id/reopen', handle((req, res) => {
    res.json(detail(reopenHeldProduct(String(req.params.id))));
  }));

  return router;
}
