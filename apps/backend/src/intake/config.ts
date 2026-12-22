/**
 * RafSkoru — Intake yol/ortam yapılandırması
 * apps/backend/src/intake/config.ts
 *
 * index.ts ve routes.ts'in AYNI dizin/dosya yollarını kullanmasını sağlar
 * (tek kaynak) — böylece ikisi arasında yol uyuşmazlığı riski olmaz.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** apps/backend/data/intake/ — .gitignore'da, repoya asla girmez. */
export function getIntakeDataDir(): string {
  return resolve(fileURLToPath(new URL('.', import.meta.url)), '../../data/intake');
}

export function getIntakeDbPath(): string {
  return resolve(getIntakeDataDir(), 'intake.db');
}

export function getIntakeVolunteersFilePath(): string {
  return resolve(getIntakeDataDir(), 'volunteers.json');
}

export function getIntakePhotosDir(): string {
  return resolve(getIntakeDataDir(), 'photos');
}

/**
 * Toplama ihtiyaç listesi (etiket deposu + teyit listesinden üretilir;
 * scripts/label-pipeline/toplama-ihtiyac.mts). Dosya yoksa lookup eski
 * davranışını sürdürür.
 */
export function getIntakeCollectionNeedsFilePath(): string {
  return resolve(getIntakeDataDir(), 'toplama-ihtiyac.json');
}

/** Doğrulanmamış barkod → ürün adı listesi (yalnız gösterim; bkz. barcodeNames.ts). */
export function getIntakeBarcodeNamesFilePath(): string {
  return resolve(getIntakeDataDir(), 'barkod-adlari.json');
}
