import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { Vec3 } from 'vec3';
import { gatherScene, makeScene, saveScene, loadScene, lookVector, yawPitch } from '../src/scene.js';

const index = (x, y, z) => ((y & 15) << 8) | ((z & 15) << 4) | (x & 15);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('yaw 0 looks north, a quarter turn looks west, pitch is upward', () => {
  const north = lookVector(0, 0);
  near(north[0], 0); near(north[1], 0); near(north[2], -1);
  const west = lookVector(Math.PI / 2, 0);
  near(west[0], -1); near(west[2], 0);
  near(lookVector(1.2, Math.PI / 2)[1], 1);
  const back = yawPitch(lookVector(-2.1, 0.4));
  near(back.yaw, -2.1); near(back.pitch, 0.4);
});

test('a scene made by hand puts a block in the right section and cell, also below zero', () => {
  const scene = makeScene({ eye: [0, 70, 0], dir: [0, 0, -1], from: [-20, 60, -20], to: [20, 70, 20], blockAt: (x, y, z) => (x === -17 && y === 63 && z === -1 ? 9 : 0) });
  const section = scene.section(-17 >> 4, 63 >> 4, -1 >> 4);
  assert.equal(section[index(-17, 63, -1)], 9);
  assert.equal(section.filter((v) => v !== 0).length, 1);
  assert.equal(scene.section(0, 4, 0), 0, 'a section with nothing in it is the number 0');
  assert.equal(scene.section(0, 40, 0), 0, 'above the world is air');
});

// A stand-in for the library's chunk column. Its light arrays answer the way the real ones do:
// with the pairs of every row of sixteen mirrored.
function fakeBot({ states, sky, block }) {
  const mirrored = (i) => (i & ~15) | ((7 - ((i & 15) >> 1)) << 1) | (i & 1);
  const sections = Array.from({ length: 24 }, (_, n) => (n === 8 ? { data: { get: (i) => states(i) } } : { data: { value: 0 } }));
  const light = (truth) => Array.from({ length: 26 }, (_, n) => (n === 9 ? { get: (i) => truth(mirrored(i)) } : null));
  const column = { sections, skyLightSections: light(sky), blockLightSections: light(block) };
  const me = { id: 1, type: 'player', name: 'player', position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, height: 1.8, width: 0.6, metadata: [] };
  const boat = { id: 2, type: 'other', name: 'oak_boat', position: new Vec3(30, 63, 0), yaw: 0, height: 0.56, width: 1.4, metadata: [] };
  const sheep = { id: 3, type: 'animal', name: 'sheep', position: new Vec3(5, 64, 5), yaw: 1, height: 1.3, width: 0.9, metadata: Object.assign([], { 17: 1 | 16 }) };
  const rider = { id: 4, type: 'player', name: 'player', username: 'Alex', position: new Vec3(3, 64, 0), yaw: 0, height: 1.8, width: 0.6, metadata: [], vehicle: boat };
  return {
    version: '1.21.11',
    username: 'Anthropologos',
    entity: me,
    entities: { 1: me, 2: boat, 3: sheep, 4: rider },
    game: { minY: -64, height: 384 },
    time: { timeOfDay: 1000, moonPhase: 0 },
    isRaining: false,
    registry: { items: {} },
    inventory: { slots: [] },
    world: { getColumn: (cx, cz) => (cx === 0 && cz === 0 ? column : undefined) },
    blockAt: () => null,
  };
}

test('gathering from the body: states, light put right, and what is not loaded', () => {
  const bot = fakeBot({
    states: (i) => ((i >> 8) === 0 ? 1 : 0), // one floor of stone at y 64
    sky: (i) => i & 15, // the true light: sky grows with x,
    block: (i) => (i >> 4) & 15, // block light grows with z
  });
  const scene = gatherScene(bot);
  const states = scene.section(0, 4, 0);
  assert.equal(states[index(3, 64, 9)], 1);
  assert.equal(states[index(3, 65, 9)], 0);
  assert.equal(scene.section(0, 5, 0), 0, 'an all-air section collapses to a number');
  assert.equal(scene.section(1, 4, 0), undefined, 'a column the server never sent');

  const light = scene.light(0, 4, 0);
  for (const [x, z] of [[0, 0], [1, 5], [6, 2], [15, 15], [8, 9]]) {
    assert.equal(light[index(x, 70, z)], (x << 4) | z, `light at x ${x}, z ${z}`);
  }
  assert.equal(scene.light(0, 6, 0), 0xf0, 'open sky above the highest block, where no light was sent');
  assert.equal(scene.light(1, 4, 0), undefined);

  assert.deepEqual(scene.eye, [0.5, 65.62, 0.5]);
  assert.deepEqual(scene.dir, [0, 0, -1]);
  assert.equal(scene.me.username, 'Anthropologos');
  const sheep = scene.entities.find((e) => e.name === 'sheep');
  assert.deepEqual(sheep.info, { color: 'orange', sheared: true });
  const rider = scene.entities.find((e) => e.username === 'Alex');
  assert.equal(rider.info.riding, undefined, 'a vehicle 27 blocks away is a stale memory, not a ride');
});

test('a scene saved to a file comes back the same', () => {
  const bot = fakeBot({ states: (i) => ((i >> 8) === 0 ? 1 : (i === index(2, 66, 2) ? 77 : 0)), sky: () => 15, block: (i) => i & 15 });
  const scene = gatherScene(bot, { radius: 16 });
  const file = join(tmpdir(), `minecraft-mcpl-scene-test-${process.pid}.scene`);
  try {
    saveScene(scene, file);
    const loaded = loadScene(file);
    assert.deepEqual(loaded.eye, scene.eye);
    assert.deepEqual(loaded.time, scene.time);
    assert.equal(loaded.entities.length, scene.entities.length);
    assert.deepEqual(Array.from(loaded.section(0, 4, 0)), Array.from(scene.section(0, 4, 0)));
    assert.deepEqual(Array.from(loaded.light(0, 4, 0)), Array.from(scene.light(0, 4, 0)));
    assert.equal(loaded.section(0, 5, 0), 0);
    assert.equal(loaded.light(0, 6, 0), 0xf0);
    assert.equal(loaded.section(1, 4, 0), undefined);
  } finally {
    rmSync(file, { force: true });
  }
});

test('a lit scene works out its light: the sky falls straight down and creeps sideways, a lamp glows in a closed room', async () => {
  const { stateIdOf } = await import('../src/blueprint.js');
  const stone = stateIdOf('stone'), lantern = stateIdOf('lantern');
  // a closed stone room 5 x 5 x 5 at 2..6, a lantern on its floor; beside it a roof over open ground
  const blockAt = (x, y, z) => {
    if (y === 0) return stone; // the ground
    const inRoom = x >= 2 && x <= 6 && y >= 1 && y <= 5 && z >= 2 && z <= 6;
    if (inRoom) {
      if (x === 2 || x === 6 || y === 5 || z === 2 || z === 6) return stone;
      return x === 4 && y === 1 && z === 4 ? lantern : 0;
    }
    if (y === 4 && x >= 9 && x <= 13 && z >= 2 && z <= 6) return stone; // the roof on nothing
    return 0;
  };
  const plain = makeScene({ eye: [0, 3, 0], dir: [1, 0, 0], from: [0, 0, 0], to: [15, 8, 15], blockAt });
  assert.equal(plain.light(0, 0, 0), undefined, 'without lit there is no light at all');
  const scene = makeScene({ eye: [0, 3, 0], dir: [1, 0, 0], from: [0, 0, 0], to: [15, 8, 15], blockAt, lit: true });
  const light = scene.light(0, 0, 0);
  const sky = (x, y, z) => light[index(x, y, z)] >> 4, lamp = (x, y, z) => light[index(x, y, z)] & 15;
  assert.equal(sky(0, 3, 0), 15, 'open air is under the whole sky');
  assert.equal(sky(4, 2, 4), 0, 'no sky reaches into the closed room');
  assert.equal(lamp(4, 1, 4), 15, 'the lantern itself');
  assert.equal(lamp(4, 2, 4), 14, 'one less a step away');
  assert.equal(lamp(3, 3, 3), 15 - 4, 'and one less for every further step');
  assert.equal(lamp(0, 3, 0), 0, 'none of it gets through the walls');
  assert.equal(sky(11, 1, 4), 12, 'under the middle of the roof the sky comes in from the sides, three steps from the edge');
  assert.equal(sky(9, 1, 4), 14, 'and under its edge it is one step from the open');
  assert.equal(scene.light(5, 0, 5), 0xf0, 'outside the box the sky is open');
});

test('the body has a face of its own: a skin file by its name is found, whole and with its second layer', async () => {
  const { Textures } = await import('../src/see/textures.js');
  const { decodePng } = await import('../src/see/png.js');
  const { readFileSync } = await import('node:fs');
  const skin = new Textures(null).skin('Anthropologos');
  assert.ok(skin && skin.slim === false, 'found, with the wide arms');
  assert.equal(new Textures(null).skin('NobodyOfThatName'), null);
  assert.equal(new Textures(null).skin('../Anthropologos'), null, 'a name is a name, not a path');
  const image = decodePng(readFileSync(new URL('../skins/Anthropologos.png', import.meta.url)));
  assert.deepEqual([image.width, image.height], [64, 64]);
  const alpha = (x, y) => image.data[(y * 64 + x) * 4 + 3];
  for (let x = 8; x < 16; x++) for (let y = 8; y < 16; y++) assert.equal(alpha(x, y), 255, 'the face is whole');
  assert.equal(alpha(40, 8), 255, 'the lantern\'s frame is on the second layer');
  assert.equal(alpha(44, 12), 0, 'and the glass shows through the middle of it');
  assert.equal(alpha(60, 20), 0, 'what the model does not use is left clear');
});
