import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, Image, Pressable, StyleSheet, View } from 'react-native';

import { avatarSize, choreography, gazeAt, Sheet, sheets, tile } from './motion';

const images = {
  front: require('../../../assets/rafi/rafi-inis.png'),
  walk: require('../../../assets/rafi/rafi-adim.png'),
  leap: require('../../../assets/rafi/rafi-atlayis.png'),
  face: require('../../../assets/rafi/rafi-bakis.png'),
};

const boxSize = 180;
type FlightProps = { time: Animated.Value; width: number; height: number; buttonY: number };

export function RafiFlight({ time, width, height, buttonY }: FlightProps) {
  const keys = choreography(width, height, buttonY);
  const times = keys.map(k => k.ms);
  const path = (field: 'x' | 'y' | 'size', factor = 1) => time.interpolate({
    inputRange: times,
    outputRange: keys.map(k => k[field] * factor),
    extrapolate: 'clamp',
  });
  // One native clock drives the arc and all the sprite offsets. Do not
  // advance frames via JS timers, or dropped frames can leave the face behind.
  const step = (values: number[]) => {
    const inputRange = [0];
    const outputRange = [0];
    values.forEach((value, i) => {
      if (value === outputRange[outputRange.length - 1]) return;
      inputRange.push(keys[i].ms - 0.001, keys[i].ms);
      outputRange.push(outputRange[outputRange.length - 1], value);
    });
    return time.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
  };
  return (
    <Animated.View pointerEvents="none" accessible={false} style={[s.flight, {
      transform: [
        { translateX: path('x') }, { translateY: path('y') },
        { scale: path('size', 1 / boxSize) },
        { rotate: time.interpolate({
          inputRange: times, outputRange: keys.map(k => k.angle + 'deg'), extrapolate: 'clamp',
        }) },
      ],
    }]}>
      {(Object.keys(sheets) as Sheet[]).map(sheet => {
        const atlas = sheets[sheet];
        const ratio = boxSize / atlas.cell;
        const offsets = keys.map(k => k.sheet === sheet ? tile(sheet, k.frame) : null);
        return (
          <Animated.Image key={sheet} source={images[sheet]} fadeDuration={0}
            resizeMode="stretch" style={{
              position: 'absolute', left: 0, top: 0,
              width: atlas.width * ratio, height: atlas.height * ratio,
              opacity: step(offsets.map(point => point ? 1 : 0)),
              transform: [
                { translateX: step(offsets.map(point => -(point?.x ?? 0) * ratio)) },
                { translateY: step(offsets.map(point => -(point?.y ?? 0) * ratio)) },
              ],
            }} />
        );
      })}
    </Animated.View>
  );
}

export interface Watcher {
  look: (x: number, y: number, width: number, height: number) => void;
}

export const WatchingRafi = forwardRef<Watcher, { reduced: boolean }>(function WatchingRafi({ reduced }, ref) {
  const [frame, setFrame] = useState(1);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  function cancel() {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }
  useEffect(() => cancel, []);
  function react(target: number) {
    cancel();
    if (reduced) {
      setFrame(target);
      return;
    }
    setFrame(target === 8 ? 7 : 6);
    timers.current = [
      setTimeout(() => setFrame(target), 65),
      setTimeout(() => setFrame(1), 1120),
    ];
  }
  useImperativeHandle(ref, () => ({
    look: (x, y, width, height) => react(gazeAt(x, y, width, height)),
  }));
  const { x, y } = tile('face', frame);
  const ratio = avatarSize / sheets.face.cell;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Rafi’ye selam ver"
      onPress={() => react(8)} style={s.watcher}>
      <View pointerEvents="none">
        <Image source={images.face} fadeDuration={0} resizeMode="stretch" style={{
          width: avatarSize * 3, height: avatarSize * 3, left: -x * ratio, top: -y * ratio,
        }} />
      </View>
    </Pressable>
  );
});

const s = StyleSheet.create({
  flight: {
    position: 'absolute', top: -boxSize / 2, left: -boxSize / 2,
    width: boxSize, height: boxSize, overflow: 'hidden',
  },
  watcher: { width: avatarSize, height: avatarSize, overflow: 'hidden' },
});
