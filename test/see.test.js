import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import minecraftData from 'minecraft-data';
import { makeScene } from '../src/scene.js';
import { createEyes } from '../src/see/index.js';
import { decodePng, encodePng, resize } from '../src/see/png.js';
import { JavaRandom, pickVariant, plantOffset } from '../src/see/javarandom.js';
import { stateProperties } from '../src/see/blocks.js';
import { Models } from '../src/see/models.js';
import { Textures } from '../src/see/textures.js';
import { lightmap, celestialAngle, LIGHT_STEPS } from '../src/see/env.js';
import { defaultSkin } from '../src/see/creatures.js';
import { openZip } from '../scripts/assets.js';

const mcData = minecraftData('1.21.11');

/** The state id of a block with the given properties (the rest as in its default state). */
function state(name, wanted = {}) {
  const block = mcData.blocksByName[name];
  const base = stateProperties(block, block.defaultState);
  for (let id = block.minStateId; id <= block.maxStateId; id++) {
    const p = stateProperties(block, id);
    if (Object.keys(p).every((k) => p[k] === String(wanted[k] ?? base[k]))) return id;
  }
  throw new Error(`no such state of ${name}`);
}

// Every test draws without the game's assets, whether or not this checkout has them extracted.
const eyes = await createEyes({ version: '1.21.11', assetsDir: join(tmpdir(), 'no-such-assets') });
const small = { width: 160, height: 90, fov: 70, samples: 1 };
const toward = (from, to) => {
  const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(...d);
  return d.map((v) => v / length);
};
const pixel = (shot, x, y) => {
  const image = decodePng(shot.png);
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
};

/** A stone floor at y 63 with whatever `extra(x, y, z)` adds on top. */
function room(extra, view) {
  return makeScene({
    from: [-8, 60, -8], to: [8, 70, 8],
    blockAt: (x, y, z) => extra(x, y, z) ?? (y === 63 ? state('stone') : 0),
    ...view,
  });
}

test('png: what is written reads back the same', async () => {
  const data = new Uint8Array(5 * 3 * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (i * 37) & 255;
  const image = decodePng(await encodePng(5, 3, data));
  assert.equal(image.width, 5);
  assert.equal(image.height, 3);
  assert.deepEqual([...image.data], [...data]);
  const half = resize({ width: 4, height: 2, data: new Uint8Array(32).fill(100) }, 2, 1);
  assert.deepEqual([...half.data], new Array(8).fill(100));
});

test('zip: stored and deflated entries come out of a hand-made archive', () => {
  const files = [['a/stored.txt', Buffer.from('plain'), 0], ['b/packed.json', Buffer.from('{"x":[1,1,1,1,1,1,1,1,1,1]}'), 8]];
  const parts = [], directory = [];
  let offset = 0;
  for (const [name, body, method] of files) {
    const data = method === 8 ? deflateRawSync(body) : body;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    central.write(name, 46);
    parts.push(local, data);
    directory.push(central);
    offset += local.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.reduce((n, b) => n + b.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  const dir = mkdtempSync(join(tmpdir(), 'see-zip-'));
  try {
    const file = join(dir, 'test.zip');
    writeFileSync(file, Buffer.concat([...parts, ...directory, end]));
    const zip = openZip(file);
    assert.deepEqual(zip.entries.map((e) => e.name), ['a/stored.txt', 'b/packed.json']);
    assert.equal(zip.entries[0].read().toString(), 'plain');
    assert.equal(zip.entries[1].read().toString(), '{"x":[1,1,1,1,1,1,1,1,1,1]}');
    zip.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('java random: the same numbers Java gives', () => {
  assert.equal(new JavaRandom(0, 42).nextInt(), -1170105035);
  assert.equal(new JavaRandom(0, 0).nextInt(), -1155484576);
  const r = new JavaRandom(0, 42);
  r.nextInt();
  assert.equal(r.nextInt(), 234785527);
  for (let i = 0; i < 50; i++) {
    const f = r.nextFloat(), d = r.nextDouble(), n = r.nextInt(7);
    assert.ok(f >= 0 && f < 1 && d >= 0 && d < 1 && n >= 0 && n < 7);
  }
});

test('position hash: matches the 64-bit arithmetic it stands in for', () => {
  const wrap = (v) => BigInt.asIntN(64, v);
  const seed = (x, y, z) => {
    let l = wrap(BigInt(Math.imul(x, 3129871)) ^ wrap(BigInt(z) * 116129781n) ^ BigInt(y));
    l = wrap(wrap(l * l * 42317861n) + wrap(l * 11n));
    return l >> 16n;
  };
  for (const [x, y, z] of [[0, 0, 0], [1, 2, 3], [-108, 64, -224], [29999999, 319, -29999999], [-1, -64, -1], [12345, 70, -6789]]) {
    const low = Number(BigInt.asUintN(32, seed(x, 0, z)));
    const o = plantOffset(x, z, true);
    assert.ok(Math.abs(o[0] - ((low & 15) / 15 - 0.5) * 0.5) < 1e-12, `x offset at ${x} ${z}`);
    assert.ok(Math.abs(o[1] - (((low >> 4) & 15) / 15 - 1) * 0.2) < 1e-12, `y offset at ${x} ${z}`);
    assert.ok(Math.abs(o[2] - (((low >> 8) & 15) / 15 - 0.5) * 0.5) < 1e-12, `z offset at ${x} ${z}`);
    // Java's Random seeded with the hash, asked for one of four: the top two bits of its first step.
    const state48 = ((BigInt.asUintN(48, seed(x, y, z)) ^ 0x5deece66dn) * 0x5deece66dn + 0xbn) & ((1n << 48n) - 1n);
    assert.equal(pickVariant(x, y, z, 4), Number(state48 >> 46n), `variant at ${x} ${y} ${z}`);
  }
  assert.equal(plantOffset(5, 9, false)[1], 0);
});

test('block states: properties read the way block state files spell them', () => {
  const stairs = mcData.blocksByName.oak_stairs;
  assert.deepEqual(stateProperties(stairs, stairs.defaultState), { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: 'false' });
  const id = state('oak_stairs', { facing: 'east', half: 'top' });
  assert.deepEqual(stateProperties(stairs, id), { facing: 'east', half: 'top', shape: 'straight', waterlogged: 'false' });
  assert.equal(stateProperties(mcData.blocksByName.snow, state('snow', { layers: 3 })).layers, '3');
});

test('models: a block state turns its model, and the hidden side turns with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'see-assets-'));
  try {
    for (const folder of ['blockstates', 'models/block', 'textures/block']) mkdirSync(join(dir, ...folder.split('/')), { recursive: true });
    writeFileSync(join(dir, 'textures', 'block', 'white.png'), await encodePng(2, 2, new Uint8Array(16).fill(255)));
    writeFileSync(join(dir, 'models', 'block', 'plate.json'), JSON.stringify({
      textures: { all: 'minecraft:block/white' },
      elements: [{ from: [0, 0, 0], to: [3, 16, 16], faces: { west: { texture: '#all', cullface: 'west' }, east: { texture: '#all' } } }],
    }));
    writeFileSync(join(dir, 'models', 'block', 'child.json'), JSON.stringify({ parent: 'minecraft:block/plate' }));
    writeFileSync(join(dir, 'blockstates', 'thing.json'), JSON.stringify({
      variants: { 'facing=east': { model: 'minecraft:block/child' }, 'facing=south': { model: 'minecraft:block/child', y: 90 } },
    }));
    const models = new Models(dir, new Textures(dir));
    const [east] = models.forState('thing', { facing: 'east' });
    assert.equal(east.length, 2);
    const outerEast = east.find((q) => q.cull >= 0);
    assert.equal(outerEast.cull, 4);
    assert.ok(Math.abs(outerEast.p[0]) < 1e-9 && outerEast.outer);
    // Turned a quarter clockwise seen from above, the plate on the west side stands on the north side.
    const [south] = models.forState('thing', { facing: 'south' });
    const outerSouth = south.find((q) => q.cull >= 0), inner = south.find((q) => q.cull < 0);
    assert.equal(outerSouth.cull, 2);
    assert.equal(outerSouth.dir, 2);
    assert.ok(Math.abs(outerSouth.p[2]) < 1e-9);
    assert.equal(inner.dir, 3);
    assert.ok(Math.abs(inner.p[2] - 3 / 16) < 1e-9 && !inner.outer);
    assert.equal(models.forState('nothing', {}), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('light map: brighter with more light, warm from a torch, dim under a night sky', () => {
  const at = (table, block, sky) => [0, 1, 2].map((c) => table[(block * 4 * LIGHT_STEPS + sky * 4) * 3 + c]);
  const day = lightmap(1), night = lightmap(0.2);
  assert.ok(at(day, 0, 15).every((v) => v > 0.95));
  assert.ok(at(night, 0, 15)[0] < 0.2 && at(night, 0, 15)[2] > at(night, 0, 15)[0], 'night light is dim and blue');
  for (let level = 1; level <= 15; level++) {
    assert.ok(at(night, level, 0)[0] >= at(night, level - 1, 0)[0]);
    assert.ok(at(night, 0, level)[2] >= at(night, 0, level - 1)[2]);
  }
  const torch = at(night, 8, 0);
  assert.ok(torch[0] > torch[1] && torch[1] > torch[2], 'torch light is warm');
  assert.ok(at(lightmap(0.2, 1), 6, 0)[0] > at(night, 6, 0)[0], 'the brightness slider brightens');
  assert.ok(Math.abs(celestialAngle(6000)) < 1e-9);
  assert.ok(Math.abs(celestialAngle(18000) - 0.5) < 1e-9);
});

test('skins: the default skin follows the name as on an offline server', () => {
  // Checked against the game: on an offline server this name wears Steve with the narrow arms.
  assert.deepEqual(defaultSkin('Anthropologos'), { name: 'steve', slim: true });
  assert.match(defaultSkin('Alex').name, /^(alex|ari|efe|kai|makena|noor|steve|sunny|zuri)$/);
});

test('render: a block in front is in the middle of the picture, in its colour', async () => {
  const eye = [0.5, 65.62, 0.5];
  const scene = room((x, y, z) => (x === 0 && y === 64 && z === -5 ? state('red_wool') : undefined), { eye, dir: toward(eye, [0.5, 64.5, -4.5]) });
  const shot = await eyes.render(scene, small);
  assert.equal(shot.textures, false);
  assert.equal(shot.width, 160);
  assert.equal(shot.height, 90);
  assert.deepEqual({ kind: shot.center.kind, name: shot.center.name, x: shot.center.x, y: shot.center.y, z: shot.center.z }, { kind: 'block', name: 'red_wool', x: 0, y: 64, z: -5 });
  // The ray meets the block's south face nine tenths of the way to the block's middle.
  assert.ok(Math.abs(shot.center.distance - 0.9 * Math.hypot(1.12, 5)) < 0.05, `distance ${shot.center.distance}`);
  const image = decodePng(shot.png);
  assert.equal(image.width, 160);
  assert.equal(image.height, 90);
  const [r, g, b] = pixel(shot, 80, 45);
  assert.ok(r > 100 && g < 70 && b < 70, `red wool, got ${r} ${g} ${b}`);
  const [sr, sg, sb] = pixel(shot, 80, 2);
  assert.ok(sb > sr && sb > 180, `sky above, got ${sr} ${sg} ${sb}`);
});

test('render: the default size, smoothed, and a spyglass', async () => {
  const eye = [0.5, 65.62, 0.5];
  const scene = room((x, y, z) => (x === 0 && y === 64 && z === -7 ? state('red_wool') : undefined), { eye, dir: toward(eye, [0.5, 64.5, -6.5]) });
  const whole = await eyes.render(scene);
  assert.equal(whole.width, 960);
  assert.equal(whole.height, 540);
  assert.equal(whole.center.name, 'red_wool');
  const reds = (shot) => {
    const image = decodePng(shot.png);
    let n = 0;
    for (let i = 0; i < image.data.length; i += 4) if (image.data[i] > 100 && image.data[i + 1] < 70) n++;
    return n;
  };
  const wide = await eyes.render(scene, small), narrow = await eyes.render(scene, { ...small, fov: 7 });
  assert.equal(narrow.center.name, 'red_wool');
  assert.ok(reds(narrow) > 20 * reds(wide), 'a tenth of the angle shows the block far larger');
});

test('render: looking up, the middle of the picture is sky', async () => {
  const scene = room(() => undefined, { eye: [0.5, 65.62, 0.5], dir: [0, 1, 0] });
  const shot = await eyes.render(scene, small);
  assert.deepEqual(shot.center, { kind: 'sky', name: 'sky', x: null, y: null, z: null, distance: null });
});

test('render: a slab is half a block, stairs have their step', async () => {
  const wall = (x, y, z) => (z === -4 && y >= 64 && y <= 66 ? state('stone') : undefined);
  const slab = (x, y, z) => (x === 0 && y === 64 && z === -2 ? state('oak_slab', { type: 'bottom' }) : wall(x, y, z));
  const over = await eyes.render(room(slab, { eye: [0.5, 64.75, 0.5], dir: [0, 0, -1] }), small);
  assert.equal(over.center.name, 'stone');
  const into = await eyes.render(room(slab, { eye: [0.5, 64.25, 0.5], dir: [0, 0, -1] }), small);
  assert.equal(into.center.name, 'oak_slab');
  // Stairs rising toward the north: seen from the south, the upper half is a block further away.
  const stairs = (x, y, z) => (x === 0 && y === 64 && z === -2 ? state('oak_stairs', { facing: 'north' }) : wall(x, y, z));
  const low = await eyes.render(room(stairs, { eye: [0.5, 64.25, 0.5], dir: [0, 0, -1] }), small);
  const high = await eyes.render(room(stairs, { eye: [0.5, 64.75, 0.5], dir: [0, 0, -1] }), small);
  assert.equal(low.center.name, 'oak_stairs');
  assert.equal(high.center.name, 'oak_stairs');
  assert.ok(Math.abs(low.center.distance - 1.5) < 0.02 && Math.abs(high.center.distance - 2) < 0.02, `${low.center.distance} ${high.center.distance}`);
});

test('render: water is seen through', async () => {
  const eye = [0.5, 66, 0.5];
  const pool = (x, y, z) => (y === 63 ? state('water') : y === 62 ? state('red_wool') : y < 62 ? 0 : undefined);
  const shot = await eyes.render(room(pool, { eye, dir: toward(eye, [0.5, 63.9, -1.6]) }), small);
  assert.equal(shot.center.name, 'water');
  assert.equal(shot.center.y, 63);
  const [r, , b] = pixel(shot, 80, 45);
  assert.ok(b > 100 && r > 50 && r < 160, `blue over red, got ${r} ${b}`);
});

test('render: creatures are in the picture, and so am I when I look from outside', async () => {
  const me = { username: 'Anthropologos', x: 0.5, y: 64, z: 0.5, yaw: 0, forward: [0, -1], width: 0.6, height: 1.8, info: {} };
  const sheep = { id: 7, type: 'animal', name: 'sheep', username: null, x: 0.5, y: 64, z: -3.5, yaw: 0, forward: [0, -1], width: 0.9, height: 1.3, info: { color: 'white', sheared: false } };
  const mine = await eyes.render(room(() => undefined, { eye: [0.5, 65.62, 0.5], dir: toward([0.5, 65.62, 0.5], [0.5, 64.7, -3.5]), me, entities: [sheep] }), small);
  assert.deepEqual({ kind: mine.center.kind, name: mine.center.name }, { kind: 'entity', name: 'sheep' });
  // From four blocks in front of myself, looking back.
  const outside = await eyes.render(room(() => undefined, { eye: [0.5, 65, -3.5], dir: [0, 0, 1], me, entities: [] }), small);
  assert.deepEqual({ kind: outside.center.kind, name: outside.center.name }, { kind: 'entity', name: 'Anthropologos' });
  assert.ok(Math.abs(outside.center.distance - 3.7) < 0.1, `distance ${outside.center.distance}`);
  // Through my own eyes there is no body in the way.
  const inside = await eyes.render(room(() => undefined, { eye: [0.5, 65.62, 0.5], dir: [0, 0, -1], me, entities: [] }), small);
  assert.equal(inside.center.kind, 'sky');
  // The same view can be asked for without touching the scene.
  const asked = await eyes.render(room(() => undefined, { eye: [0.5, 65.62, 0.5], dir: [0, 0, -1], me, entities: [] }), { ...small, eye: [0.5, 65, -3.5], dir: [0, 0, 1] });
  assert.equal(asked.center.name, 'Anthropologos');
});

test('render: night is darker than day, and a lit room is brighter than a dark one', async () => {
  const eye = [0.5, 65.62, 0.5];
  const view = { eye, dir: toward(eye, [0.5, 63.5, -3]) };
  const brightness = async (scene) => {
    const [r, g, b] = pixel(await eyes.render(scene, small), 80, 45);
    return r + g + b;
  };
  const day = await brightness(room(() => undefined, { ...view, time: { timeOfDay: 6000 } }));
  const night = await brightness(room(() => undefined, { ...view, time: { timeOfDay: 18000 } }));
  assert.ok(day > 3 * night, `day ${day}, night ${night}`);
  // With light data the scene's own light decides: (sky << 4) | block.
  const lit = room(() => undefined, { ...view, time: { timeOfDay: 18000 } });
  lit.light = () => 0x0e;
  const dark = room(() => undefined, { ...view, time: { timeOfDay: 18000 } });
  dark.light = () => 0x00;
  assert.ok(await brightness(lit) > 5 * await brightness(dark));
});

test('render: where the world is not loaded there is no wall, only fog and sky', async () => {
  const eye = [8.5, 65.62, 8.5];
  const scene = makeScene({ from: [0, 60, 0], to: [15, 70, 15], blockAt: (x, y) => (y <= 63 ? state('stone') : 0), eye, dir: toward(eye, [40, 64.5, 8.5]) });
  const loaded = scene.section;
  scene.section = (cx, sy, cz) => (cx === 0 && cz === 0 ? loaded(cx, sy, cz) : undefined);
  const shot = await eyes.render(scene, small);
  assert.equal(shot.center.kind, 'sky');
  const below = pixel(shot, 80, 80);
  assert.ok(below[0] > 60, `the floor is there, got ${below}`);
});

test('render: each place can have its own biome colours, and a scene of another version is refused', async () => {
  // Flat colours carry no tint, so this only checks that the hook is harmless without assets.
  const eye = [0.5, 65.62, 0.5];
  const scene = makeScene({ from: [-8, 60, -8], to: [8, 70, 8], blockAt: (x, y) => (y === 63 ? state('grass_block') : 0), eye, dir: toward(eye, [0.5, 64, -4]) });
  scene.biomeAt = () => 'swamp';
  assert.equal((await eyes.render(scene, small)).center.name, 'grass_block');
  await assert.rejects(eyes.render({ ...scene, version: '1.8.9' }, small), /1\.8\.9/);
});

test('render: two pictures asked for at once both come out right', async () => {
  const eye = [0.5, 65.62, 0.5];
  const at = (name) => room((x, y, z) => (x === 0 && y === 64 && z === -5 ? state(name) : undefined), { eye, dir: toward(eye, [0.5, 64.5, -4.5]) });
  const [a, b] = await Promise.all([eyes.render(at('red_wool'), small), eyes.render(at('lime_wool'), { ...small, width: 120 })]);
  assert.equal(a.center.name, 'red_wool');
  assert.equal(b.center.name, 'lime_wool');
  assert.equal(b.width, 120);
});
