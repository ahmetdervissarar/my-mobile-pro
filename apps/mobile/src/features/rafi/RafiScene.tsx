import { Animated, Image, StyleSheet, Text, View } from 'react-native';
import { labelHold } from './motion';

const art = {
  label: require('../../../assets/rafi/etiket-mercek.png'),
  rim: require('../../../assets/rafi/mercek-cerceve.png'),
  logo: require('../../../assets/rafi/logo.png'),
  stars: require('../../../assets/rafi/stars.png'),
  rafi: require('../../../assets/rafi/rafi.png'),
};

const foods = [
  { title: 'Buğday', image: require('../../../assets/rafi/bugday.png'), x: -126, y: 128 },
  { title: 'Yumurta', image: require('../../../assets/rafi/yumurta.png'), x: 0, y: 90 },
  { title: 'Süt', image: require('../../../assets/rafi/sut.png'), x: 126, y: 128 },
];

interface SceneProps {
  width: number;
  height: number;
  clock: Animated.Value;
  flight: Animated.Value;
}

function track(value: Animated.Value, inputRange: number[], outputRange: number[]) {
  return value.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
}

// The artwork uses a 390-point coordinate system.
export function RafiScene({ width, height, clock, flight }: SceneProps) {
  const scale = Math.min(width / 390, Math.max(0, height - 118) / 650, 1.27);
  const center = width / 2;
  const top = (height - 118 - 650 * scale) / 2;
  const frame = (x: number, y: number, w: number, h: number) => ({
    position: 'absolute' as const,
    left: center + (x - w / 2) * scale,
    top: top + y * scale,
    width: w * scale,
    height: h * scale,
  });
  const intro = (times: number[], values: number[]) => track(clock, times.map(t => t + labelHold), values);
  const labelScale = Math.min(width / 390, height / 750, 1.27);
  const labelFrame = (x: number, y: number, w: number, h: number) => ({
    position: 'absolute' as const,
    left: center + (x - w / 2) * labelScale,
    top: height / 2 + (y - 400) * labelScale,
    width: w * labelScale,
    height: h * labelScale,
  });
  // Both rows are 150 points high. Pan the larger copy in the opposite
  // direction so the glass always shows the label directly underneath.
  const zoom = 1.58;
  const travel = [0, 0.15625, 0.5, 0.84375, 1].map(f => f * 150 * labelScale);
  const pan = (factor: number) => track(clock, [1320, 1458, 1595, 1732, 1870], travel.map(y => y * factor));
  const hop = (times: number[], values: number[]) => track(flight, times, values);
  const rise = intro([2270, 2580, 2860, 3040], [0.01, 0.75, 1.035, 1]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}
      accessible accessibilityLabel="RafSkoru. Küçük yazılar. Büyük kararlar. Örnek etikette içindekiler, yumurta uyarısı, 100 gram için enerji ve besin öğeleri gösteriliyor.">
      <Animated.View style={[StyleSheet.absoluteFill, {
        opacity: track(clock, [0, 240, 2160 + labelHold, 2540 + labelHold], [0, 1, 1, 0]),
      }]}>
        <Text maxFontSizeMultiplier={1.15} style={[s.heading, labelFrame(0, 163, 370, 42), { fontSize: 26 * labelScale }]}>
          Etikette ne var?
        </Text>
        <Text maxFontSizeMultiplier={1.15} style={[s.copy, labelFrame(0, 205, 370, 34), { fontSize: 14 * labelScale }]}>
          Örnek etiket · Portakallı tahıl gevreği
        </Text>
        <Animated.View style={[StyleSheet.absoluteFill, {
          transform: [{ translateY: track(clock, [0, 400], [22 * labelScale, 0]) }],
        }]}>
          <Image source={art.label} fadeDuration={0} style={labelFrame(0, 238, 324, 324)} />
          <Animated.View style={[labelFrame(103, 285, 152, 130), {
            transform: [
              { translateY: pan(1) },
              { scale: track(clock, [130, 405, 550], [0.01, 1.05, 1]) },
            ],
          }]}>
            <View style={{
              position: 'absolute', overflow: 'hidden', borderRadius: 49 * labelScale,
              left: 11 * labelScale, top: 11 * labelScale,
              width: 98 * labelScale, height: 98 * labelScale,
            }}>
              <Animated.Image source={art.label} fadeDuration={0} style={{
                position: 'absolute', width: 324 * zoom * labelScale, height: 324 * zoom * labelScale,
                left: (49 - 249 * zoom) * labelScale, top: (49 - 107 * zoom) * labelScale,
                transform: [{ translateY: pan(-zoom) }],
              }} />
            </View>
            <Image source={art.rim} fadeDuration={0} style={s.pose} />
          </Animated.View>
        </Animated.View>
      </Animated.View>

      <Animated.View style={[StyleSheet.absoluteFill, { opacity: hop([0, 210], [1, 0]) }]}>
        <Animated.Image source={art.stars} style={[frame(0, 50, 360, 422), {
          opacity: intro([2410, 2990], [0, 1]),
        }]} />
        {foods.map(({ title, image, x, y }, i) => {
          const t = 2670 + i * 140;
          return (
            <Animated.View key={title} style={[frame(x, y - 36, 100, 98), {
              opacity: intro([t, t + 170], [0, 1]),
              transform: [
                { translateY: intro([t, t + 330], [30 * scale, 0]) },
                { scale: intro([t, t + 275, t + 455], [0.1, 1.1, 1]) },
              ],
            }]}>
              <Image source={image} style={{ width: 84 * scale, height: 76 * scale, alignSelf: 'center' }} />
              <Text style={[s.heading, { fontSize: 14 * scale, marginTop: -6 * scale }]}>{title}</Text>
            </Animated.View>
          );
        })}
        <Animated.Image source={art.logo} style={[frame(0, 480, 324, 78), {
          opacity: intro([2920, 3150], [0, 1]),
          transform: [{ scale: intro([2920, 3300, 3550], [0.5, 1.055, 1]) }, { rotate: '-1deg' }],
        }]} />
        <Animated.Text style={[s.heading, frame(0, 566, 384, 35), {
          fontSize: 20 * scale, opacity: intro([3380, 3940], [0, 1]),
        }]}>Küçük yazılar. Büyük kararlar.</Animated.Text>
        <Animated.Text style={[s.copy, frame(0, 598, 386, 44), {
          fontSize: 15 * scale, opacity: intro([3660, 4260], [0, 1]),
        }]}>Etikette senin için önemli olanı gör.</Animated.Text>
      </Animated.View>

      <Animated.View style={[frame(0, 167, 290, 300), {
        opacity: intro([2260, 2480], [0, 1]),
        transform: [{ scale: rise }],
      }]}>
        <Animated.Image source={art.rafi} style={[s.pose, { opacity: hop([30, 100], [1, 0]) }]} />
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  heading: { fontWeight: '800', color: '#143c3c', textAlign: 'center' },
  copy: { color: '#476461', textAlign: 'center' },
  pose: { position: 'absolute', width: '100%', height: '100%' },
});
