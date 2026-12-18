// Sprite offsets in source pixels. All motion times are milliseconds from the tap.
export const labelHold = 900;
export const walkDuration = 640;
export const flightDuration = 2470 + walkDuration;
export const avatarSize = 94;
export const headerLeft = 18;
export const headerTop = 4;
export const pressDepth = 6;

export const sheets = {
  front: { width: 1536, height: 1024, cell: 512 },
  walk: { width: 1774, height: 887, cell: 438 },
  leap: { width: 1448, height: 1086, cell: 352 },
  face: { width: 1254, height: 1254, cell: 418 },
};

export type Sheet = keyof typeof sheets;

export function tile(sheet: Sheet, frame: number) {
  if (sheet === 'walk') {
    return { x: [2, 441, 878, 1317][frame % 4], y: frame < 4 ? 0 : 444 };
  }
  if (sheet === 'leap') {
    // The artist left uneven gutters between the four columns.
    return { x: [3, 356, 710, 1069][frame % 4], y: [0, 351, 718][Math.floor(frame / 4)] };
  }
  const cell = sheets[sheet].cell;
  return { x: frame % 3 * cell, y: Math.floor(frame / 3) * cell };
}

export function gazeAt(x: number, y: number, width: number, height: number) {
  const column = x < width * 0.4 ? 0 : x > width * 0.6 ? 2 : 1;
  return (y < height * 0.31 ? 0 : 3) + column;
}

export const buttonMotion = [
  [0, 0], [419, 0], [475, 3], [565, 0],
  [798, 0], [848, pressDepth], [923, pressDepth], [987, 0],
  [1210 + walkDuration, 0], [1310 + walkDuration, 4], [1380 + walkDuration, 0],
];

// Each key describes the centre of a square drawing. Only the trajectory is
// interpolated. The drawings change discretely, like a hand-drawn flipbook.
export type Pose = {
  ms: number; sheet: Sheet; frame: number;
  x: number; y: number; size: number; angle: number;
};

export function choreography(width: number, height: number, buttonY: number): Pose[] {
  const unit = Math.min(width / 390, height / 760, 1.22);
  const start = width * 0.5;
  const pad = Math.min(width * 0.68, width - 98 * unit);
  const stride = 94 * unit;
  const end = headerLeft + avatarSize / 2;
  const shelf = headerTop + avatarSize - 4;
  const poses: Pose[] = [];

  function key(ms: number, sheet: Sheet, frame: number, x: number, y: number, size: number, angle = 0) {
    poses.push({ ms, sheet, frame, x, y, size, angle });
  }

  // Rafi leans out of the medallion, pounces down and lands on the button.
  const drop = buttonY - height * 0.43;
  key(100, 'front', 0, start, buttonY - drop, 260 * unit);
  key(180, 'front', 1, start + (pad - start) * 0.21, buttonY - drop * 0.96, 232 * unit);
  key(305, 'front', 1, start + (pad - start) * 0.57, buttonY - drop * 0.71, 188 * unit);
  key(420, 'front', 2, pad, buttonY - 80 * unit, 160 * unit);
  key(475, 'front', 3, pad, buttonY + 3 - 68 * unit, 156 * unit);

  // Press the button, then take two steps along its top edge.
  let groundX = pad;
  let delay = 0;
  function plant(ms: number, frame: number, size: number, feet: number, sink = 0) {
    key(ms + delay, 'leap', frame, groundX, buttonY + sink - (feet / 352 - 0.5) * size * unit, size * unit);
  }
  plant(565, 0, 166, 310);
  plant(795, 1, 166, 310);
  plant(848, 1, 166, 310, pressDepth);
  plant(923, 1, 166, 310, pressDepth);
  const walkSize = 157 * unit;
  for (let i = 0; i < 8; i++) {
    const x = pad - stride * i / 8;
    const feet = i < 4 ? 399 : 397;
    key(987 + i * walkDuration / 8, 'walk', i, x,
      buttonY - (feet / sheets.walk.cell - 0.5) * walkSize, walkSize);
  }
  groundX = pad - stride;
  delay = walkDuration;
  plant(987, 2, 166, 310);
  plant(1120, 3, 166, 310);
  plant(1210, 3, 166, 310);
  plant(1260, 4, 166, 325, 2);
  plant(1310, 5, 166, 328, 4);
  plant(1360, 5, 166, 328);

  // Constant horizontal velocity, gravity on the vertical axis. The apex
  // precedes forepaw contact. Hold the head below the safe area at the apex.
  const takeoff = poses[poses.length - 1];
  const apex = shelf - 39;
  const contactX = end + 22;
  const contactY = shelf - 33;
  const descent = Math.sqrt((contactY - apex) / (takeoff.y - apex));
  const peakTime = 620 / (1 + descent);
  function air(ms: number, frame: number, size: number, angle: number) {
    const t = ms + walkDuration - takeoff.ms;
    const y = apex + (takeoff.y - apex) * (1 - t / peakTime) ** 2;
    key(ms + walkDuration, 'leap', frame, takeoff.x + (contactX - takeoff.x) * t / 620, y, size, angle);
  }
  air(1400, 6, 168 * unit, 18);
  air(1470, 6, 160 * unit, 20);
  air(1550, 6, 149 * unit, 16);
  air(1640, 7, 142 * unit, 23);
  air(1730, 7, 128 * unit, 12);
  air(1810, 8, 114, 5);
  air(1890, 8, 108, 0);
  air(1940, 9, 102, 0);
  air(1980, 9, 102, 0);

  // Forepaws touch first. Hind feet follow, chest lowers, chin rests on paws.
  key(2020 + walkDuration, 'leap', 10, end + 17, shelf - 41, 99);
  key(2090 + walkDuration, 'leap', 11, end + 4, shelf - 41, 100);
  key(2170 + walkDuration, 'front', 4, end, shelf - 45, 96);
  key(2250 + walkDuration, 'front', 5, end, shelf - 45, 96);
  key(2330 + walkDuration, 'face', 6, end, headerTop + avatarSize / 2, avatarSize);
  key(2410 + walkDuration, 'face', 1, end, headerTop + avatarSize / 2, avatarSize);
  return poses;
}
