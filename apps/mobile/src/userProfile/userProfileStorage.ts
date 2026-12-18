/**
 * RafSkoru — Kullanıcı Profili Saklama Servisi
 * src/userProfile/userProfileStorage.ts
 *
 * Sorumluluk: UserSensitivityProfile verisini AsyncStorage'a yaz ve oku.
 * Bu servis saf bir I/O katmanıdır — UI'a ve risk motoruna bağımlılığı yoktur.
 *
 * Gereksinim: @react-native-async-storage/async-storage
 * Kurulum:    npx expo install @react-native-async-storage/async-storage
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  emptyUserSensitivityProfile,
  UserSensitivityProfile,
} from './userProfileTypes';

const STORAGE_KEY = 'rafskoru:userSensitivityProfile';

// Boş seçimlerle kaydedilmiş bir profil de tamamlanmıştır. Okuma hatasını
// yeni kullanıcı saymak mevcut tercihlerin üzerine yazılmasına yol açabilir.
export type ProfileState = 'new' | 'saved' | 'unavailable';

export async function readProfileState(): Promise<ProfileState> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw === null) return 'new';
    const profile = JSON.parse(raw);
    return Array.isArray(profile?.allergens) &&
      Array.isArray(profile?.chronicSensitivities) &&
      Array.isArray(profile?.healthPreferences)
      ? 'saved'
      : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Cihaz testi (feat/catalog-alternatives): profil yalnız ekrana dönüşte
 * (useFocusEffect) değil, ekran AÇIKKEN de güncellensin — save/clear çağıran
 * taraf dinleyicileri senkron uyarır. Profil hâlâ cihazdan çıkmaz; bu yalnız
 * aynı cihazdaki zaten-mount'lu ekranlar arası bildirimdir.
 */
type UserSensitivityProfileListener = (profile: UserSensitivityProfile) => void;
const listeners = new Set<UserSensitivityProfileListener>();

export function subscribeToUserSensitivityProfileChanges(
  listener: UserSensitivityProfileListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyUserSensitivityProfileChanged(profile: UserSensitivityProfile): void {
  for (const listener of listeners) listener(profile);
}

/**
 * Kaydedilmiş profili okur.
 * Kayıt yoksa ya da ayrıştırma başarısız olursa emptyUserSensitivityProfile döner.
 */
export async function loadUserSensitivityProfile(): Promise<UserSensitivityProfile> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...emptyUserSensitivityProfile };
    return JSON.parse(raw) as UserSensitivityProfile;
  } catch {
    return { ...emptyUserSensitivityProfile };
  }
}

/**
 * Profili AsyncStorage'a kaydeder.
 * Mevcut kaydın üzerine yazar.
 */
export async function saveUserSensitivityProfile(
  profile: UserSensitivityProfile,
): Promise<boolean> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    return false;
  }
  notifyUserSensitivityProfileChanged(profile);
  return true;
}

/**
 * Kaydedilmiş profili siler ve boş profile sıfırlar.
 */
export async function clearUserSensitivityProfile(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
    notifyUserSensitivityProfileChanged({ ...emptyUserSensitivityProfile });
  } catch {
    // Silme başarısız olursa sessizce geç.
  }
}
