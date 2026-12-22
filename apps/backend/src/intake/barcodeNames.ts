/**
 * RafSkoru — Gönüllü aracı için barkod → ürün adı listesi (doğrulanmamış)
 * apps/backend/src/intake/barcodeNames.ts
 *
 * Proje sahibi kararı (2026-12-22): katalogda (OFF) ve etiket deposunda adı
 * olmayan barkodlarda gönüllü aracı "Ürün adı bilinmiyor" diyordu; yanlış barkod
 * ancak numaradan anlaşılabiliyordu. Proje sahibinin getirdiği veri paketlerindeki
 * barkod–ad eşleşmeleri bu boşluğu doldurur. Dosya bilgisayarda
 * scripts/label-pipeline/barkod-adlari.mts ile üretilir, sunucuya yalnız bu dosya
 * gider (sunucudan-cek.mts --ihtiyac-gonder).
 *
 * Bu liste YALNIZ gösterim içindir: gönüllü elindeki ürünle karşılaştırır. Hiçbir
 * fotoğraf, alerjen ya da ürün verisi kararına girmez; ad "doğrulanmamış" diye
 * işaretlenir. Katalog ya da onaylı kayıt adı varsa bu liste hiç kullanılmaz.
 *
 * Dosya her sorguda yeniden okunur; önbellek dosyanın İÇERİĞİNE göre karar verir
 * (collectionNeeds.ts ile aynı kural). Dosya yoksa ya da bozuksa boş liste döner.
 */
import { existsSync, readFileSync } from 'node:fs';

export interface UnverifiedBarcodeName {
  name: string;
  brand: string | null;
}

const MAX_TEXT_LENGTH = 160;

let cachedPath: string | null = null;
let cachedRaw: string | null = null;
let cachedNames = new Map<string, UnverifiedBarcodeName>();
let warnedInvalid = false;

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Denetim karakterleri atılır; metin yalnız textContent ile gösterilir.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, MAX_TEXT_LENGTH) : null;
}

/** Dosyayı okur; yoksa/bozuksa boş liste döner. */
export function loadUnverifiedBarcodeNames(filePath: string): Map<string, UnverifiedBarcodeName> {
  if (!existsSync(filePath)) return new Map();

  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    console.warn(`[intake] barkod–ad listesi okunamadı: ${(err as Error).message}`);
    return new Map();
  }
  if (filePath === cachedPath && raw === cachedRaw) return cachedNames;

  const names = new Map<string, UnverifiedBarcodeName>();
  try {
    const parsed = JSON.parse(raw) as unknown;
    const products =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).products
        : null;
    if (products && typeof products === 'object' && !Array.isArray(products)) {
      for (const [barcode, value] of Object.entries(products as Record<string, unknown>)) {
        if (!/^[0-9]{8,14}$/.test(barcode) || !value || typeof value !== 'object') continue;
        const record = value as Record<string, unknown>;
        const name = cleanText(record.name);
        if (!name) continue;
        names.set(barcode, { name, brand: cleanText(record.brand) });
      }
    } else if (!warnedInvalid) {
      warnedInvalid = true;
      console.warn('[intake] barkod–ad listesinde "products" nesnesi yok; yok sayılıyor.');
    }
  } catch {
    if (!warnedInvalid) {
      warnedInvalid = true;
      console.warn('[intake] barkod–ad listesi çözümlenemedi (geçersiz JSON); yok sayılıyor.');
    }
  }

  cachedPath = filePath;
  cachedRaw = raw;
  cachedNames = names;
  return names;
}

export function findUnverifiedBarcodeName(filePath: string, barcode: string): UnverifiedBarcodeName | null {
  return loadUnverifiedBarcodeNames(filePath).get(barcode) ?? null;
}

/** Yalnız testler için — içerik önbelleğini sıfırlar. */
export function __resetUnverifiedBarcodeNamesCacheForTesting(): void {
  cachedPath = null;
  cachedRaw = null;
  cachedNames = new Map();
  warnedInvalid = false;
}
