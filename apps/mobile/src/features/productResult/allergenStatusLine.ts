/**
 * RafSkoru — Alerjen Durumu Tek Satır (saf mantık)
 * src/features/productResult/allergenStatusLine.ts
 *
 * Katmanlı sadeleştirme (onaylı plan, madde 2): ürün sayfasındaki eski
 * çok satırlı AllergenBanner yerine TEK satır + ›. Üç durum:
 *   - Profil çakışması varsa kırmızı: "Profilinle çakışıyor: Süt"
 *   - Profil yok/çakışma yok ama beyan varsa nötr: "Beyanda: Süt, Yumurta"
 *   - Veri yoksa sarı: "Alerjen verisi yok — etiketi kontrol edin"
 * Yeni bir alerjen KARARI üretmez — yalnız AllergenBannerData'dan (zaten
 * hesaplanmış) tek satırlık özet metni türetir. Güvenlik sınırı: bu satır
 * HER ZAMAN görünür (katlanmaz); yalnız ayrıntı paneli (AllergenDetailSheet)
 * dokununca açılır.
 */
import type { AllergenBannerData } from './helpers';

export type AllergenStatusTone = 'danger' | 'neutral' | 'caution';

export interface AllergenStatusLine {
  tone: AllergenStatusTone;
  text: string;
}

export function getAllergenStatusLine(data: AllergenBannerData): AllergenStatusLine {
  const hasConflict = data.criticalMatches.length > 0 || (data.displayInfo?.isConflict ?? false);

  // Beyan tam okunamadıysa liste eksik olabilir: bunu satırda açıkça söyle (alerjen incelemesi B1).
  const partialSuffix = data.statementPartial ? ' — beyan tam okunamadı, etiketi kontrol edin' : '';

  if (hasConflict) {
    const names = data.declaredList.length > 0 ? data.declaredList : data.traceList;
    return {
      tone: 'danger',
      text: (names.length > 0 ? `Profilinle çakışıyor: ${names.join(', ')}` : 'Profilinle çakışan alerjen uyarısı') + partialSuffix,
    };
  }

  if (data.declaredList.length > 0) {
    // Etikette liste ve cümle yoksa alerjen ürünün adından gelir (ADR-011); "beyanda" denmez.
    const lead = data.declaredFromFoodName ? 'Etiketteki ada göre' : 'Beyanda';
    return data.statementPartial
      ? { tone: 'caution', text: `${lead}: ${data.declaredList.join(', ')}${partialSuffix}` }
      : { tone: 'neutral', text: `${lead}: ${data.declaredList.join(', ')}` };
  }

  if (data.traceList.length > 0) {
    return data.statementPartial
      ? { tone: 'caution', text: `Eser miktarda içerebilir: ${data.traceList.join(', ')}${partialSuffix}` }
      : { tone: 'neutral', text: `Eser miktarda içerebilir: ${data.traceList.join(', ')}` };
  }

  if (data.status === 'not_listed_in_available_data') {
    return { tone: 'neutral', text: 'Veri kaydında belirtilmemiş' };
  }

  return { tone: 'caution', text: 'Alerjen verisi yok — etiketi kontrol edin' };
}
