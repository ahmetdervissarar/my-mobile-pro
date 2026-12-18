import assert from 'node:assert/strict';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  clearUserSensitivityProfile,
  loadUserSensitivityProfile,
  readProfileState,
  saveUserSensitivityProfile,
  subscribeToUserSensitivityProfileChanges,
} from '../../userProfile/userProfileStorage';
import { emptyUserSensitivityProfile, UserSensitivityProfile } from '../../userProfile/userProfileTypes';

async function main() {
  const storage = new Map<string, string>();
  const original = { getItem: AsyncStorage.getItem, setItem: AsyncStorage.setItem, removeItem: AsyncStorage.removeItem };
  const changes: UserSensitivityProfile[] = [];
  const unsubscribe = subscribeToUserSensitivityProfileChanges(p => changes.push(p));
  try {
    AsyncStorage.getItem = async key => storage.get(key) ?? null;
    AsyncStorage.setItem = async (key, value) => { storage.set(key, value); };
    AsyncStorage.removeItem = async key => { storage.delete(key); };

    assert.equal(await readProfileState(), 'new');
    const profile: UserSensitivityProfile = {
      allergens: ['egg', 'gluten_wheat'],
      chronicSensitivities: ['blood_sugar_diabetes'],
      healthPreferences: ['less_sugar'],
    };
    assert.equal(await saveUserSensitivityProfile(profile), true);
    assert.deepEqual(changes, [profile]);
    assert.equal(await readProfileState(), 'saved');
    assert.deepEqual(await loadUserSensitivityProfile(), profile);

    // A record made before Rafi was introduced needs no separate completion flag.
    assert.equal(storage.size, 1);
    const key = 'rafskoru:userSensitivityProfile';
    storage.set(key, JSON.stringify(emptyUserSensitivityProfile));
    assert.equal(await readProfileState(), 'saved');
    await clearUserSensitivityProfile();
    assert.equal(await readProfileState(), 'new');

    AsyncStorage.setItem = async () => { throw new Error('Simulated disk error'); };
    assert.equal(await saveUserSensitivityProfile(profile), false);
    assert.equal(changes.length, 2);
    assert.equal(await readProfileState(), 'new');

    for (const bad of ['{', 'null', '{}']) {
      storage.set(key, bad);
      assert.equal(await readProfileState(), 'unavailable');
    }
    AsyncStorage.getItem = async () => { throw new Error('Simulated read error'); };
    assert.equal(await readProfileState(), 'unavailable');
    console.log('RAFI_PROFILE_PERSISTENCE_OK');
  } finally {
    unsubscribe();
    Object.assign(AsyncStorage, original);
  }
}

void main();
