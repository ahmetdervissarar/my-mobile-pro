import AsyncStorage from '@react-native-async-storage/async-storage';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { PropsWithChildren, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { markLegalNoticeSeen, useHasSeenLegalNotice, useIsLegalNoticeHydrated } from '../../state/legalNoticeStore';
import { LegalNoticeModal } from '../../ui/LegalNoticeModal';
import { ProfileState, readProfileState } from '../../userProfile/userProfileStorage';
import { ProfileSetup } from './ProfileSetup';
import { RafiFlight } from './RafiMotion';
import { RafiScene } from './RafiScene';
import { buttonMotion, flightDuration, labelHold, walkDuration } from './motion';

const muteKey = 'rafskoru:launchMuted';
const duration = 4600 + labelHold;
const shortStart = 3210 + labelHold;
type Settings = { profile: ProfileState; reduced: boolean; muted: boolean };
type Phase = 'intro' | 'welcome' | 'jump' | 'form';

export function RafiLaunch({ children }: PropsWithChildren) {
  const [settings, setSettings] = useState<Settings>();
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([
      readProfileState(),
      AccessibilityInfo.isReduceMotionEnabled().catch(() => true),
      AsyncStorage.getItem(muteKey).catch(() => '1'),
    ]).then(([profile, reduced, muted]) => {
      if (live) setSettings({ profile, reduced, muted: muted === '1' });
    });
    return () => { live = false; };
  }, []);

  // Mount the router immediately so native splash dismissal and deep links still work.
  return (
    <View style={s.fill}>
      <View style={s.fill} pointerEvents={done ? 'auto' : 'none'}
        accessibilityElementsHidden={!done} importantForAccessibility={done ? 'auto' : 'no-hide-descendants'}>
        {children}
      </View>
      {!done && (
        <SafeAreaView style={s.overlay} accessibilityViewIsModal>
          {settings && <LaunchScreen settings={settings} onDone={() => setDone(true)} />}
        </SafeAreaView>
      )}
    </View>
  );
}

function LaunchScreen({ settings, onDone }: { settings: Settings; onDone: () => void }) {
  const [profile, setProfile] = useState(settings.profile);
  const [muted, setMuted] = useState(settings.muted);
  const [phase, setPhase] = useState<Phase>('intro');
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [buttonY, setButtonY] = useState(0);
  const [replay, setReplay] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const noticeReady = useIsLegalNoticeHydrated();
  const acknowledged = useHasSeenLegalNotice();
  const short = settings.profile === 'saved';
  const clock = useRef(new Animated.Value(short ? shortStart : 0)).current;
  const flight = useRef(new Animated.Value(0)).current;
  const melody = useAudioPlayer(short
    ? require('../../../assets/rafi/rafi-kisa.wav')
    : require('../../../assets/rafi/rafi-melodi.wav'));
  const jumpSound = useAudioPlayer(require('../../../assets/rafi/pati-atlayis.wav'));
  const ready = size.width > 0 && size.height > 118;
  const setup = phase === 'jump' || phase === 'form';

  useEffect(() => {
    melody.muted = muted;
    jumpSound.muted = muted;
  }, [melody, jumpSound, muted]);

  useEffect(() => {
    if (!ready || phase !== 'intro') return;
    if (settings.reduced && !replay) {
      clock.setValue(duration);
      setPhase('welcome');
      return;
    }
    let live = true;
    const initial = short ? shortStart : 0;
    clock.setValue(initial);
    const animation = Animated.timing(clock, {
      toValue: duration, duration: duration - initial, easing: Easing.linear, useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && live) setPhase('welcome');
    });
    // Sound must never block the launch, including on silent or unavailable output.
    void setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' })
      .then(async () => {
        if (live && replay) await melody.seekTo(0);
        if (live) melody.play();
      }).catch(() => {});
    return () => {
      live = false;
      animation.stop();
      melody.pause();
    };
  }, [clock, melody, phase, ready, replay, settings.reduced, short]);

  useEffect(() => {
    if (phase === 'welcome' && acknowledged && profile === 'saved') onDone();
  }, [acknowledged, onDone, phase, profile]);

  useEffect(() => {
    if (phase !== 'jump') return;
    try { jumpSound.play(); } catch { /* Continue the visual transition. */ }
    const animation = Animated.timing(flight, {
      toValue: flightDuration, duration: flightDuration, easing: Easing.linear, useNativeDriver: true,
    });
    animation.start(({ finished }) => { if (finished) setPhase('form'); });
    return () => animation.stop();
  }, [phase, flight, jumpSound]);

  function skipIntro() {
    clock.stopAnimation();
    clock.setValue(duration);
    setPhase('welcome');
  }

  function toggleMute() {
    setMuted(!muted);
    void AsyncStorage.setItem(muteKey, muted ? '0' : '1').catch(() => {});
  }

  return (
    <View style={s.fill} onLayout={({ nativeEvent: { layout } }) => {
      setSize({ width: layout.width, height: layout.height });
    }}>
      {ready && phase !== 'form' && <RafiScene {...size} clock={clock} flight={flight} />}
      {!setup && (
        <View style={s.controls}>
          <Pressable accessibilityRole="button" onPress={toggleMute} style={s.sound}>
            <Text style={s.secondary}>{muted ? 'Sesi aç' : 'Sesi kapat'}</Text>
          </Pressable>
          {phase === 'intro' && (
            <Pressable accessibilityRole="button" onPress={skipIntro} style={s.action}>
              <Text style={s.secondary}>Atla ↗</Text>
            </Pressable>
          )}
        </View>
      )}
      {(phase === 'welcome' || phase === 'jump') && acknowledged && profile === 'new' && (
        <Animated.View pointerEvents={setup ? 'none' : 'auto'} accessibilityElementsHidden={setup}
          importantForAccessibility={setup ? 'no-hide-descendants' : 'auto'}
          onLayout={({ nativeEvent }) => setButtonY(nativeEvent.layout.y)}
          style={[s.footer, {
            opacity: flight.interpolate({ inputRange: [1360 + walkDuration, 1570 + walkDuration], outputRange: [1, 0], extrapolate: 'clamp' }),
            transform: [{ translateY: flight.interpolate({
              inputRange: buttonMotion.map(pair => pair[0]),
              outputRange: buttonMotion.map(pair => pair[1]),
              extrapolate: 'clamp',
            }) }],
          }]}>
          <Pressable accessibilityRole="button" disabled={setup} style={s.meet}
            onPress={() => setPhase(settings.reduced ? 'form' : 'jump')}>
            <Text style={s.mainLabel}>{setup ? 'Devam et  →' : 'Rafi’yle tanış  →'}</Text>
          </Pressable>
          <View style={[s.actions, setup && { opacity: 0 }]}>
            <Pressable accessibilityRole="button" style={s.action} onPress={() => {
              setReplay(n => n + 1);
              setPhase('intro');
            }}>
              <Text style={s.secondary}>Tekrar izle</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={s.action} onPress={onDone}>
              <Text style={s.secondary}>Şimdilik geç</Text>
            </Pressable>
          </View>
        </Animated.View>
      )}
      {phase === 'welcome' && acknowledged && profile === 'unavailable' && (
        <View style={s.footer}>
          <Text style={s.secondary}>Profil okunamadı. Kişisel uyarılar eksik olabilir.</Text>
          <View style={s.actions}>
            <Pressable accessibilityRole="button" disabled={retrying} style={s.action} onPress={async () => {
              setRetrying(true);
              setProfile(await readProfileState());
              setRetrying(false);
            }}>
              <Text style={s.secondary}>{retrying ? 'Okunuyor…' : 'Yeniden dene'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={s.action} onPress={onDone}>
              <Text style={s.secondary}>Devam et</Text>
            </Pressable>
          </View>
        </View>
      )}
      {setup && (
        <Animated.View pointerEvents={phase === 'form' ? 'auto' : 'none'}
          style={[StyleSheet.absoluteFill, {
            opacity: phase === 'form' ? 1 : flight.interpolate({
              inputRange: [1760 + walkDuration, 2130 + walkDuration], outputRange: [0, 1], extrapolate: 'clamp',
            }),
          }]}>
          <ProfileSetup landing={phase === 'jump'} reduced={settings.reduced} onDone={onDone} />
        </Animated.View>
      )}
      {ready && profile === 'new' && !settings.reduced && phase !== 'form' && (
        <RafiFlight time={flight} {...size} buttonY={buttonY || size.height - 114} />
      )}
      <LegalNoticeModal
        visible={phase === 'welcome' && noticeReady && !acknowledged}
        onClose={() => void markLegalNoticeSeen()}
        requireAcknowledgement
      />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'white' },
  controls: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 10, paddingTop: 4 },
  sound: { backgroundColor: '#f1f7f5', borderRadius: 24, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
  action: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  secondary: { color: '#285954', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  footer: { position: 'absolute', bottom: 8, width: '100%', paddingHorizontal: '8%', gap: 6, backgroundColor: 'white' },
  actions: { flexDirection: 'row', justifyContent: 'center' },
  meet: { backgroundColor: '#007a69', padding: 14, borderRadius: 18, borderBottomWidth: 4, borderBottomColor: '#005449' },
  mainLabel: { fontSize: 17, textAlign: 'center', color: 'white', fontWeight: '700' },
});
