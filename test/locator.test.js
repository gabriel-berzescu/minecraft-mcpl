import test from 'node:test';
import assert from 'node:assert/strict';
import { Locator, fixFrom, toward, tellFix, FAR } from '../src/locator.js';

const ALEX = '11111111-2222-3333-4444-555555555555';
const SAM = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const icon = { style: 'minecraft:default' };
const me = { x: 0.5, y: 64, z: 0.5 };

test('the locator keeps what the server says about each player, and forgets on its word', () => {
  const bar = new Locator();
  assert.equal(bar.get(ALEX), null);
  bar.apply({ operation: 'track', waypoint: { hasUUID: true, uuid: ALEX, icon, type: 'vec3i', data: { x: 10, y: 70, z: -20 } } });
  assert.deepEqual(bar.get(ALEX), { kind: 'block', x: 10, y: 70, z: -20 });
  // The same player, further off: now only the chunk, then only the direction.
  bar.apply({ operation: 'update', waypoint: { hasUUID: true, uuid: ALEX, icon, type: 'chunk', data: { chunkX: 12, chunkZ: -3 } } });
  assert.deepEqual(bar.get(ALEX), { kind: 'chunk', chunkX: 12, chunkZ: -3 });
  bar.apply({ operation: 'update', waypoint: { hasUUID: true, uuid: ALEX, icon, type: 'azimuth', data: 1.5 } });
  assert.deepEqual(bar.get(ALEX), { kind: 'azimuth', azimuth: 1.5 });
  // Letters in a uuid may come in either case.
  bar.apply({ operation: 'track', waypoint: { hasUUID: true, uuid: SAM, icon, type: 'vec3i', data: [1, 2, 3] } });
  assert.deepEqual(bar.get(SAM.toLowerCase()), { kind: 'block', x: 1, y: 2, z: 3 });
  // A mark with a name instead of a uuid is kept by that name.
  bar.apply({ operation: 'track', waypoint: { hasUUID: false, id: 'Some_Mark', icon, type: 'empty' } });
  assert.deepEqual(bar.get('some_mark'), { kind: 'empty' });

  bar.apply({ operation: 'untrack', waypoint: { hasUUID: true, uuid: ALEX, icon, type: 'empty' } });
  assert.equal(bar.get(ALEX), null);
  bar.apply({}); // nothing to read: nothing happens
  bar.clear();
  assert.equal(bar.get(SAM), null);
});

test('a mark becomes a place or a direction, seen from where I stand', () => {
  // A block: exact. 300 east and 400 north of me is 500 away.
  const exact = fixFrom({ kind: 'block', x: 300, y: 70, z: -400 }, me);
  assert.equal(exact.precision, 'block');
  assert.equal(Math.round(exact.distance), 500);
  assert.equal(exact.y, 70);
  assert.ok(Math.abs(exact.bearing - 36.87) < 0.1, 'north-east by north');
  assert.equal(tellFix(exact), '500 m NE');

  // A chunk: its middle, and said as "about".
  const chunk = fixFrom({ kind: 'chunk', chunkX: -11, chunkZ: 0 }, me);
  assert.equal(chunk.precision, 'chunk');
  assert.equal(chunk.x, -168);
  assert.equal(chunk.z, 8);
  assert.ok(Math.abs(chunk.bearing - 270) < 3, 'west');
  assert.equal(tellFix(chunk), 'about 170 m W');
  assert.equal(tellFix(fixFrom({ kind: 'chunk', chunkX: 0, chunkZ: 0 }, me)), 'in this chunk');

  // A direction only. The game's angle is a yaw: 0 is south, a quarter turn is west, half a turn
  // north, a negative quarter turn east.
  for (const [angle, word] of [[0, 'S'], [Math.PI / 2, 'W'], [Math.PI, 'N'], [-Math.PI / 2, 'E'], [Math.PI / 4, 'SW'], [-3 * Math.PI / 4, 'NE']]) {
    const far = fixFrom({ kind: 'azimuth', azimuth: angle }, me);
    assert.equal(far.precision, 'direction');
    assert.equal(far.distance, undefined);
    assert.equal(tellFix(far), `far off to the ${word} (${FAR} m or more)`);
  }

  assert.equal(fixFrom({ kind: 'empty' }, me), null);
  assert.equal(fixFrom(null, me), null);
  assert.equal(tellFix(null), '');
  assert.equal(tellFix(fixFrom({ kind: 'block', x: 0, y: 64, z: 0 }, me)), 'right here');
});

test('going after someone: a stretch at a time toward the mark, the mark itself at the end', () => {
  // 500 away: a first stretch of 120 along the line.
  const exact = fixFrom({ kind: 'block', x: 300, y: 70, z: -400 }, me);
  const first = toward(exact, me, 120);
  assert.equal(first.last, false);
  assert.ok(Math.abs(Math.hypot(first.x - me.x, first.z - me.z) - 120) < 0.01);
  assert.ok(Math.abs((first.x - me.x) / (first.z - me.z) - 300 / -400) < 0.01, 'on the line to the mark');
  // Nearer than a stretch: the mark itself.
  const near = fixFrom({ kind: 'block', x: 30, y: 70, z: 40 }, me);
  assert.deepEqual(toward(near, me, 120), { x: 30.5, z: 40.5, last: true });
  // A direction has no end: always one more stretch that way. East here.
  const east = toward(fixFrom({ kind: 'azimuth', azimuth: -Math.PI / 2 }, me), me, 120);
  assert.equal(east.last, false);
  assert.ok(Math.abs(east.x - 120.5) < 0.01 && Math.abs(east.z - 0.5) < 0.01);
});
