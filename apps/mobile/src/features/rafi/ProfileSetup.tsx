import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Watcher, WatchingRafi } from './RafiMotion';
import { avatarSize, headerLeft, headerTop } from './motion';
import { saveUserSensitivityProfile } from '../../userProfile/userProfileStorage';
import {
  allergenOptions,
  chronicSensitivityOptions,
  emptyUserSensitivityProfile,
  healthPreferenceOptions,
  UserSensitivityProfile,
} from '../../userProfile/userProfileTypes';

const steps = [
  {
    field: 'allergens',
    label: 'Alerjenler',
    title: 'Hangi içeriklere dikkat edelim?',
    help: 'Senin ve ailen için önemli olanları seç. Etikette bu bilgileri öne çıkarayım.',
    options: allergenOptions,
  },
  {
    field: 'chronicSensitivities',
    label: 'Hassasiyetler',
    title: 'Neleri takip ediyorsun?',
    help: 'Beslenme düzenin için önemli olan başlıkları seçebilirsin.',
    options: chronicSensitivityOptions,
  },
  {
    field: 'healthPreferences',
    label: 'Tercihler',
    title: 'Rafta önceliğin ne?',
    help: 'Kendin ve ailen için ürün seçerken nelere dikkat ettiğini belirt.',
    options: healthPreferenceOptions,
  },
] as const;

export function ProfileSetup({ landing, reduced, onDone }: {
  landing: boolean; reduced: boolean; onDone: () => void;
}) {
  const watcher = useRef<Watcher>(null);
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState<UserSensitivityProfile>(emptyUserSensitivityProfile);
  const [saving, setSaving] = useState(false);
  const step = steps[index];
  const last = index === steps.length - 1;

  function goBack() {
    if (saving || landing) return;
    if (index > 0) {
      setIndex(index - 1);
    } else if (Object.values(draft).some(items => items.length > 0)) {
      Alert.alert('Kaydetmeden çıkılsın mı?', 'Bu seçimler silinecek.', [
        { text: 'Devam et', style: 'cancel' },
        { text: 'Kaydetmeden çık', onPress: onDone, style: 'destructive' },
      ]);
    } else {
      onDone();
    }
  }

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => sub.remove();
  });

  async function advance() {
    if (saving || landing) return;
    if (!last) {
      setIndex(index + 1);
      return;
    }
    setSaving(true);
    if (await saveUserSensitivityProfile(draft)) {
      onDone();
    } else {
      setSaving(false);
      Alert.alert('Profil kaydedilemedi', 'Seçimlerin bu ekranda duruyor. Lütfen tekrar dene.');
    }
  }

  return (
    <View style={s.fill} onTouchStart={({ nativeEvent }) => {
      if (!landing) watcher.current?.look(nativeEvent.pageX, nativeEvent.pageY, width, height);
    }}>
      <View style={s.header}>
        <View style={[s.avatar, landing && s.hidden]}>
          <WatchingRafi ref={watcher} reduced={reduced} />
        </View>
        <View style={s.fill}>
          <Text style={s.hello}>{index === 0 ? 'Merhaba, ben Rafi!' : 'Profilini oluşturalım'}</Text>
          <Text style={s.copy} accessibilityLiveRegion="polite">
            {index + 1} / {steps.length}  ·  {step.label}
          </Text>
        </View>
      </View>
      <View style={s.progress}>
        {steps.map((item, i) => <View key={item.field} style={[s.bar, i <= index && s.active]} />)}
      </View>
      <ScrollView key={step.field} style={s.fill} contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>{step.title}</Text>
        <Text style={s.copy}>{step.help} Seçimler isteğe bağlı.</Text>
        <View style={s.grid}>
          {step.options.map(({ key, label }) => {
            const values: readonly string[] = draft[step.field];
            const checked = values.includes(key);
            return (
              <Pressable
                key={key}
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
                disabled={saving}
                style={[s.option, index === 0 && s.half, checked && s.selected]}
                onPress={() => setDraft({
                  ...draft,
                  [step.field]: checked ? values.filter(k => k !== key) : [...values, key],
                })}
              >
                <View style={[s.box, checked && s.active]}>
                  {checked && <Text style={s.tick}>✓</Text>}
                </View>
                <Text style={s.optionText}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
      <View style={s.footer}>
        <Text style={s.note}>Seçimlerin bu cihazda saklanır. Profilim’den değiştirebilirsin.</Text>
        <View style={s.actions}>
          <Pressable accessibilityRole="button" disabled={saving} style={s.back} onPress={goBack}>
            <Text style={s.backText}>{index === 0 ? 'Şimdilik geç' : 'Geri'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={saving} style={s.primary} onPress={advance}>
            <Text style={s.buttonText}>{saving ? 'Kaydediliyor…' : last ? 'Profili kaydet' : 'Devam et →'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const ink = '#133b3d';
const s = StyleSheet.create({
  fill: { flex: 1 },
  header: { paddingHorizontal: headerLeft, paddingTop: headerTop, flexDirection: 'row', gap: 12, alignItems: 'center' },
  avatar: { width: avatarSize, height: avatarSize },
  hidden: { opacity: 0 },
  hello: { color: ink, fontSize: 19, fontWeight: '800' },
  copy: { color: '#476461', fontSize: 15, lineHeight: 21 },
  progress: { flexDirection: 'row', gap: 6, marginHorizontal: 22, marginVertical: 10 },
  bar: { height: 5, borderRadius: 4, backgroundColor: '#e4efec', flex: 1 },
  active: { backgroundColor: '#008574', borderColor: '#008574' },
  content: { paddingHorizontal: 22, paddingVertical: 12, gap: 10 },
  title: { color: ink, fontSize: 25, fontWeight: '800', letterSpacing: -0.6 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 8 },
  option: {
    flexDirection: 'row', alignItems: 'center', width: '100%', gap: 8, minHeight: 52,
    padding: 10, borderRadius: 15, borderWidth: 1, borderColor: '#ccdfdc',
  },
  half: { flexBasis: '45%', flexGrow: 1 },
  selected: { backgroundColor: '#e4fbf4', borderColor: '#008574' },
  box: { width: 21, height: 21, borderRadius: 7, borderWidth: 1.5, borderColor: '#8faeaa', alignItems: 'center', justifyContent: 'center' },
  tick: { color: 'white', fontSize: 14, fontWeight: '800', lineHeight: 17 },
  optionText: { color: ink, flex: 1, fontSize: 15, fontWeight: '600' },
  footer: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12, borderTopWidth: 1, borderColor: '#ecf2f1', gap: 10 },
  note: { color: '#476461', fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10 },
  back: { backgroundColor: '#eef6f4', borderRadius: 15, paddingHorizontal: 12, justifyContent: 'center' },
  backText: { fontWeight: '600', color: ink },
  primary: { flex: 1, backgroundColor: '#007a69', minHeight: 52, borderRadius: 16, justifyContent: 'center', padding: 8 },
  buttonText: { fontSize: 16, fontWeight: '700', textAlign: 'center', color: 'white' },
});
