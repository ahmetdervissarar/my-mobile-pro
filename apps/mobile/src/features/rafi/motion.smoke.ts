import assert from 'node:assert/strict';
import {
  avatarSize, buttonMotion, choreography, flightDuration, gazeAt, headerLeft, headerTop, sheets, tile,
} from './motion';

for (const [width, height] of [[320, 530], [390, 760], [430, 860], [768, 940]]) {
  const buttonY = height - 112;
  const keys = choreography(width, height, buttonY);
  for (const [i, pose] of keys.entries()) {
    assert.ok(pose.ms < flightDuration && (!i || pose.ms > keys[i - 1].ms));
    const atlas = sheets[pose.sheet];
    const { x, y } = tile(pose.sheet, pose.frame);
    assert.ok(x >= 0 && x + atlas.cell <= atlas.width);
    assert.ok(y >= 0 && y + atlas.cell <= atlas.height);
    assert.ok(pose.x >= pose.size / 2 && pose.x + pose.size / 2 <= width);
    assert.ok(pose.y >= pose.size / 2 && pose.y + pose.size / 2 <= height);
  }
  const tap = keys.find(k => k.sheet === 'leap' && k.ms === 848)!;
  const buttonOffset = buttonMotion.find(([ms]) => ms === tap.ms)![1];
  const pawY = tap.y + tap.size * (310 / sheets.leap.cell - 0.5);
  assert.ok(Math.abs(pawY - buttonY - buttonOffset) < 1);
  const walk = keys.filter(k => k.sheet === 'walk');
  assert.equal(walk.length, 8);
  const takeoff = keys.find(k => k.sheet === 'leap' && k.frame === 5)!;
  for (const i of [0, 4]) {
    const contact = walk[i + 1];
    assert.ok(Math.abs(contact.y + contact.size * (0.91 - 0.5) - buttonY) < 1);
    assert.ok(walk[i].x - (walk[i + 4] ?? takeoff).x > 0.22 * walk[i].size);
  }
  assert.ok(walk.every((pose, i) => pose.x > (walk[i + 1] ?? takeoff).x));
  const last = keys[keys.length - 1];
  assert.equal(last.sheet, 'face');
  assert.equal(last.frame, 1);
  assert.equal(last.x - last.size / 2, headerLeft);
  assert.equal(last.y - last.size / 2, headerTop);
  assert.equal(last.size, avatarSize);

  for (const [col, x] of [0.2, 0.5, 0.8].entries()) {
    assert.equal(gazeAt(width * x, height * 0.2, width, height), col);
    assert.equal(gazeAt(width * x, height * 0.7, width, height), col + 3);
  }
}

console.log('RAFI_MOTION_OK');
