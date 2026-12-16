/**
 * RafSkoru — Gönüllü toplama ihtiyaç listesi
 * apps/backend/src/intake/collectionNeeds.ts
 *
 * Etiket hattındaki durumu gönüllü aracına taşır: hangi barkodun etiketi
 * zaten okunup onay bekliyor (fotoğraf istenmez), hangisi teyit listesinde
 * (yalnız eksik yüz istenir). Dosya etiket deposundan ve teyit listesinden
 * scripts/label-pipeline/toplama-ihtiyac.mts ile üretilir; etiket deposu ve
 * onay bilgisayarda kalır, sunucuya yalnız bu dosya gider.
 *
 * Bu liste YALNIZ "hangi fotoğraf istensin" kararını etkiler. Alerjen ya da
 * ürün verisi kararına girmez; ürün hakkında hiçbir alan taşımaz.
 *
 * Dosya her sorguda yeniden okunur; önbellek dosyanın İÇERİĞİNE göre karar
 * verir (volunteers.ts ile aynı kural). Dosya yoksa ya da bozuksa boş liste
 * döner ve lookup eski davranışını sürdürür (hiçbir sorgu düşmez).
 */
import { existsSync, readFileSync } from 'node:fs';

export type CollectionNeedSlot = 'front' | 'ingredients' | 'nutrition';
export type CollectionNeedStatus = 'teyit' | 'onay_bekliyor';

export interface CollectionNeed {
  status: CollectionNeedStatus;
  /** 'teyit' için istenecek yüzler (sıralı); 'onay_bekliyor' için her zaman boş. */
  neededSlots: CollectionNeedSlot[];
  /** Yaklaşık reyon (intake kategori anahtarı); bilinmiyorsa null. */
  reyon: string | null;
  /** Gönüllüye gösterilecek kısa not (ör. "Kapak bandı listeyi örtüyor"); yoksa null. */
  note: string | null;
  /**
   * Yeniden çekim: gönüllü fotoğrafı okunmuş ama yetmemiş ('teyit'). Bu andan ÖNCE gönderilmiş
   * tamamlanmış kayıt "zaten toplandı" saymaz; yeni fotoğraf istenir. Yoksa null.
   */
  retakeAfter: string | null;
}

const SLOT_ORDER: CollectionNeedSlot[] = ['front', 'ingredients', 'nutrition'];
const MAX_NOTE_LENGTH = 200;

let cachedPath: string | null = null;
let cachedRaw: string | null = null;
let cachedNeeds = new Map<string, CollectionNeed>();
let warnedInvalid = false;

function parseEntry(value: unknown): CollectionNeed | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.status !== 'teyit' && record.status !== 'onay_bekliyor') return null;

  const rawSlots = Array.isArray(record.neededSlots) ? record.neededSlots : [];
  const slots = SLOT_ORDER.filter((slot) => rawSlots.includes(slot));
  // 'teyit' satırında yüz belirtilmemişse hiçbir şey varsayılmaz: kayıt geçersiz sayılır.
  if (record.status === 'teyit' && slots.length === 0) return null;

  const reyon = typeof record.reyon === 'string' && /^[a-z_]{1,40}$/.test(record.reyon) ? record.reyon : null;
  const note =
    typeof record.note === 'string' && record.note.trim() ? record.note.trim().slice(0, MAX_NOTE_LENGTH) : null;

  const retakeAfter =
    record.status === 'teyit' && typeof record.retakeAfter === 'string' && Number.isFinite(Date.parse(record.retakeAfter))
      ? new Date(record.retakeAfter).toISOString()
      : null;

  return { status: record.status, neededSlots: record.status === 'teyit' ? slots : [], reyon, note, retakeAfter };
}

/** Dosyayı okur; yoksa/bozuksa boş liste döner. */
export function loadCollectionNeeds(filePath: string): Map<string, CollectionNeed> {
  if (!existsSync(filePath)) return new Map();

  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    console.warn(`[intake] toplama ihtiyaç listesi okunamadı: ${(err as Error).message}`);
    return new Map();
  }
  if (filePath === cachedPath && raw === cachedRaw) return cachedNeeds;

  const needs = new Map<string, CollectionNeed>();
  try {
    const parsed = JSON.parse(raw) as unknown;
    const products =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).products
        : null;
    if (products && typeof products === 'object' && !Array.isArray(products)) {
      for (const [barcode, value] of Object.entries(products as Record<string, unknown>)) {
        if (!/^[0-9]{8,14}$/.test(barcode)) continue;
        const need = parseEntry(value);
        if (need) needs.set(barcode, need);
      }
    } else if (!warnedInvalid) {
      warnedInvalid = true;
      console.warn('[intake] toplama ihtiyaç listesinde "products" nesnesi yok; yok sayılıyor.');
    }
  } catch {
    if (!warnedInvalid) {
      warnedInvalid = true;
      console.warn('[intake] toplama ihtiyaç listesi çözümlenemedi (geçersiz JSON); yok sayılıyor.');
    }
  }

  cachedPath = filePath;
  cachedRaw = raw;
  cachedNeeds = needs;
  return needs;
}

export function findCollectionNeed(filePath: string, barcode: string): CollectionNeed | null {
  return loadCollectionNeeds(filePath).get(barcode) ?? null;
}

/** Yalnız testler için — içerik önbelleğini sıfırlar. */
export function __resetCollectionNeedsCacheForTesting(): void {
  cachedPath = null;
  cachedRaw = null;
  cachedNeeds = new Map();
  warnedInvalid = false;
}
