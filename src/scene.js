// A scene: everything my eyes need to draw one picture, cut loose from the live world.
//
// The renderer (src/see/) never touches mineflayer. It gets a scene: where the eye is and where it
// looks, the sky, the creatures, and the blocks as 16x16x16 sections of block state ids. A scene can
// be gathered from the live body (gatherScene), saved to a file and loaded again (saveScene,
// loadScene), or made by hand in a test (makeScene).
//
// Shape of a scene:
//   version     '1.21.11'            the game version the state ids belong to
//   minY, maxY  -64, 320             world floor (inclusive) and ceiling (exclusive)
//   eye         [x, y, z]            camera position
//   dir         [dx, dy, dz]         unit vector the camera looks along
//   time        { timeOfDay, rain, thunder, moonPhase }   timeOfDay 0..23999, 0 = sunrise, 6000 = noon
//   biome       'beach'              biome name at the eye, or null
//   biomeAt(x, y, z)   -> a biome name or null; only on a scene gathered from the live body
//   me          { username, x, y, z, yaw, forward: [fx, fz], width, height, held, offhand, pose }
//   entities    [{ id, type, name, username, x, y, z, yaw, forward: [fx, fz], width, height, info }]
//   section(cx, sy, cz)   -> Uint16Array(4096) of state ids | a number (the whole section is that
//                            state, 0 = air) | undefined (not loaded). cx, cz are chunk coordinates
//                            (x >> 4, z >> 4), sy is the section's height index (y >> 4, so -4..19).
//                            Index inside a section: ((y & 15) << 8) | ((z & 15) << 4) | (x & 15).
//   light(cx, sy, cz)     -> Uint8Array(4096), (sky << 4) | block, each 0..15 | a number (uniform)
//                            | undefined (the server sent none). Same indexing.
//
// Angles follow mineflayer: yaw 0 looks north (-z), yaw pi/2 looks west (-x); pitch is positive
// upward. `forward` is given beside every yaw so nobody has to remember that.

import minecraftData from 'minecraft-data';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { raining } from './reflexes.js';

const SECTION = 4096;

export const sectionKey = (cx, sy, cz) => ((cx + 2097152) * 4194304 + (cz + 2097152)) * 64 + (sy + 16);

/** Unit vector for a mineflayer yaw and pitch. */
export function lookVector(yaw, pitch = 0) {
  const c = Math.cos(pitch);
  return [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
}

/** Mineflayer yaw and pitch for a direction. */
export function yawPitch([dx, dy, dz]) {
  const flat = Math.hypot(dx, dz);
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, flat) };
}

const round = (n, places = 3) => Math.round(n * 10 ** places) / 10 ** places + 0; // + 0: no negative zero

// --- from the live body -------------------------------------------------------------------------

function expandStates(section) {
  const data = section?.data;
  if (!data) return 0;
  if (typeof data.value === 'number' && !data.data) return data.value;
  const out = new Uint16Array(SECTION);
  let first = -1;
  let same = true;
  for (let i = 0; i < SECTION; i++) {
    const v = data.get(i);
    out[i] = v;
    if (first < 0) first = v;
    else if (v !== first) same = false;
  }
  return same ? first : out;
}

const mirrored = (i) => (i & ~15) | ((7 - ((i & 15) >> 1)) << 1) | (i & 1);

function expandLight(column, index) {
  // Light sections have one extra below and one above the block sections.
  const sky = column.skyLightSections?.[index + 1];
  const block = column.blockLightSections?.[index + 1];
  if (!sky && !block) {
    // No light sent. Above the highest block the sky is simply open.
    for (let i = index; i < column.sections.length; i++) {
      const d = column.sections[i]?.data;
      const empty = !d || (typeof d.value === 'number' && !d.data && d.value === 0);
      if (!empty) return undefined;
    }
    return 0xf0;
  }
  // The library reads each light array in groups of eight bytes back to front, so inside every row
  // of sixteen cells the pairs come out mirrored. Reading through `mirrored` puts them right
  // (checked in the world: open sky reads 15 and solid blocks read 0 only this way).
  const out = new Uint8Array(SECTION);
  let first = -1;
  let same = true;
  for (let i = 0; i < SECTION; i++) {
    const j = mirrored(i);
    const v = ((sky ? sky.get(j) : 0) << 4) | (block ? block.get(j) : 0);
    out[i] = v;
    if (first < 0) first = v;
    else if (v !== first) same = false;
  }
  return same ? first : out;
}

const DYES = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];

function entityInfo(bot, e) {
  const info = {};
  const meta = e.metadata ?? [];
  if (e.name === 'sheep' && typeof meta[17] === 'number') {
    info.color = DYES[meta[17] & 15];
    info.sheared = (meta[17] & 16) !== 0;
  }
  if (e.name === 'item') {
    const stack = meta.find((m) => m && typeof m === 'object' && 'itemId' in m);
    const item = stack && bot.registry.items[stack.itemId];
    if (item) info.item = item.name;
  }
  const held = e.equipment?.[0]?.name ?? e.heldItem?.name;
  if (held) info.held = held;
  if (e.equipment?.[1]?.name) info.offhand = e.equipment[1].name;
  const pose = meta[6];
  if (typeof pose === 'number') info.pose = ['standing', 'fall_flying', 'sleeping', 'swimming', 'spin_attack', 'sneaking'][pose] ?? String(pose);
  // The library forgets to clear `vehicle` when someone steps out, so believe it only up close.
  if (e.vehicle?.position && e.position && e.vehicle.position.distanceTo(e.position) < 1.5) info.riding = e.vehicle.id;
  return info;
}

function describeEntity(bot, e) {
  const [fx, , fz] = lookVector(e.yaw ?? 0, 0);
  return {
    id: e.id,
    type: e.type,
    name: e.name ?? e.type,
    username: e.username ?? null,
    x: round(e.position.x), y: round(e.position.y), z: round(e.position.z),
    yaw: round(e.yaw ?? 0, 4),
    pitch: round(e.pitch ?? 0, 4),
    forward: [round(fx, 4), round(fz, 4)],
    width: e.width ?? 0.6,
    height: e.height ?? 1.8,
    info: entityInfo(bot, e),
  };
}

/**
 * Gather a scene from the live bot. Sections are expanded only when the renderer asks for them.
 * @param bot  the mineflayer bot
 * @param view { eye?: [x,y,z], dir?: [dx,dy,dz], radius?: number } defaults: my eyes, where my head points, 128
 */
export function gatherScene(bot, { eye, dir, radius = 128 } = {}) {
  const me = bot.entity;
  const eyeHeight = me.eyeHeight ?? 1.62;
  const from = eye ?? [me.position.x, me.position.y + eyeHeight, me.position.z];
  const toward = dir ?? lookVector(me.yaw, me.pitch);
  const minY = bot.game?.minY ?? -64;
  const maxY = minY + (bot.game?.height ?? 384);

  const states = new Map();
  const lights = new Map();
  const column = (cx, cz) => bot.world.getColumn(cx, cz);

  const scene = {
    version: bot.version,
    minY,
    maxY,
    eye: from.map((n) => round(n, 4)),
    dir: toward.map((n) => round(n, 6)),
    radius,
    time: {
      timeOfDay: bot.time?.timeOfDay ?? 6000,
      rain: raining(bot),
      thunder: raining(bot) && (bot.thunderState ?? 0) > 0,
      moonPhase: bot.time?.moonPhase ?? 0,
    },
    biome: null,
    // The name of the biome at a place, for the green of its grass and the blue of its water.
    // (A block's own `biome.name` is empty on this version; the registry knows the names by id.)
    biomeAt(x, y, z) {
      const col = column(x >> 4, z >> 4);
      if (!col) return null;
      try {
        return bot.registry.biomes?.[col.getBiome({ x: x & 15, y, z: z & 15 })]?.name ?? null;
      } catch {
        return null;
      }
    },
    me: {
      ...describeEntity(bot, me),
      username: bot.username,
      info: { ...entityInfo(bot, me), held: bot.heldItem?.name, offhand: bot.inventory?.slots?.[45]?.name, pose: bot.isSleeping ? 'sleeping' : undefined },
    },
    entities: Object.values(bot.entities)
      .filter((e) => e !== me && e.position && Math.hypot(e.position.x - from[0], e.position.z - from[2]) <= radius)
      .map((e) => describeEntity(bot, e)),
    section(cx, sy, cz) {
      const key = sectionKey(cx, sy, cz);
      if (states.has(key)) return states.get(key);
      const col = column(cx, cz);
      const index = sy - (minY >> 4);
      const value = !col || index < 0 || index >= col.sections.length ? (col ? 0 : undefined) : expandStates(col.sections[index]);
      states.set(key, value);
      return value;
    },
    light(cx, sy, cz) {
      const key = sectionKey(cx, sy, cz);
      if (lights.has(key)) return lights.get(key);
      const col = column(cx, cz);
      const index = sy - (minY >> 4);
      const value = !col || index < 0 || index >= col.sections.length ? (col ? 0xf0 : undefined) : expandLight(col, index);
      lights.set(key, value);
      return value;
    },
  };
  scene.biome = scene.biomeAt(Math.floor(from[0]), Math.floor(from[1]), Math.floor(from[2]));
  return scene;
}

// --- by hand, for tests -------------------------------------------------------------------------

/**
 * A scene built from a function, for tests: `blockAt(x, y, z)` gives a state id (0 = air).
 * Only the box from `from` to `to` (inclusive corners) is asked about; everything else is air,
 * lit by an open sky.
 */
export function makeScene({ version = '1.21.11', eye, dir, time, from, to, blockAt, entities = [], me = null, lit = false }) {
  const states = new Map();
  const lights = lit ? lightOf({ version, from, to, blockAt }) : null;
  for (let cx = from[0] >> 4; cx <= to[0] >> 4; cx++) {
    for (let cz = from[2] >> 4; cz <= to[2] >> 4; cz++) {
      for (let sy = from[1] >> 4; sy <= to[1] >> 4; sy++) {
        const out = new Uint16Array(SECTION);
        let any = false;
        for (let i = 0; i < SECTION; i++) {
          const x = (cx << 4) | (i & 15);
          const z = (cz << 4) | ((i >> 4) & 15);
          const y = (sy << 4) | (i >> 8);
          if (x < from[0] || x > to[0] || y < from[1] || y > to[1] || z < from[2] || z > to[2]) continue;
          const v = blockAt(x, y, z) | 0;
          if (v) { out[i] = v; any = true; }
        }
        states.set(sectionKey(cx, sy, cz), any ? out : 0);
      }
    }
  }
  // The view reaches far enough that the whole scene stands in front of the fog, not in it.
  const far = eye ? Math.hypot(...[0, 2].map((i) => Math.max(Math.abs(eye[i] - from[i]), Math.abs(eye[i] - to[i])))) : 0;
  return {
    version,
    minY: -64,
    maxY: 320,
    eye,
    dir,
    radius: Math.max(128, Math.ceil(far / 0.7)),
    time: { timeOfDay: 6000, rain: false, thunder: false, moonPhase: 0, ...time },
    biome: null,
    me,
    entities,
    section: (cx, sy, cz) => (sy < -4 || sy > 19 ? 0 : states.get(sectionKey(cx, sy, cz)) ?? 0),
    // Without `lit` there is no light at all and the sky lights everything evenly. With it, light
    // is worked out as the game would: from the open sky downward and sideways, and from every
    // lamp outward. Outside the box the sky is open.
    light: lights ? (cx, sy, cz) => lights.get(sectionKey(cx, sy, cz)) ?? 0xf0 : () => undefined,
  };
}

/**
 * Sky light and block light for a box of blocks, the way the game spreads them: full sky light
 * falls straight down through whatever lets it, and both kinds lose one level (or more, in water
 * and leaves) with every step sideways. Returns a Map of section key -> Uint8Array(4096), each
 * byte (sky << 4) | block.
 */
function lightOf({ version, from, to, blockAt }) {
  const registry = minecraftData(version);
  const W = to[0] - from[0] + 1, H = to[1] - from[1] + 1, D = to[2] - from[2] + 1;
  const at = (x, y, z) => (y * D + z) * W + x;
  const dims = new Map(); // state id -> [how much light it stops, how much it gives]
  const stops = new Uint8Array(W * H * D), sky = new Uint8Array(W * H * D), lamp = new Uint8Array(W * H * D);
  const queues = Array.from({ length: 16 }, () => []); // cells by light level, brightest handled first
  for (let y = 0; y < H; y++) for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
    const id = blockAt(x + from[0], y + from[1], z + from[2]) | 0;
    if (!id) continue;
    let d = dims.get(id);
    if (!d) {
      const block = registry.blocksByStateId[id];
      d = [Math.min(15, block?.filterLight ?? 15), Math.min(15, block?.emitLight ?? 0)];
      dims.set(id, d);
    }
    const i = at(x, y, z);
    stops[i] = d[0];
    if (d[1]) { lamp[i] = d[1]; queues[d[1]].push(i); }
  }
  const spread = (level, start) => {
    for (let l = 15; l > 1; l--) {
      const queue = start[l];
      for (let q = 0; q < queue.length; q++) {
        const i = queue[q];
        if (level[i] !== l) continue; // it was reached more brightly since
        const x = i % W, z = Math.floor(i / W) % D, y = Math.floor(i / (W * D));
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const nx = x + dx, ny = y + dy, nz = z + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= W || ny >= H || nz >= D) continue;
          const n = at(nx, ny, nz);
          const next = l - Math.max(1, stops[n]);
          if (next > level[n]) { level[n] = next; start[next].push(n); }
        }
      }
    }
  };
  spread(lamp, queues);
  // The sky: straight down each column, then sideways from every cell it reached and from the
  // open air around the box.
  const open = Array.from({ length: 16 }, () => []);
  for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
    let l = 15;
    for (let y = H - 1; y >= 0 && l > 0; y--) {
      const i = at(x, y, z);
      l = Math.max(0, l - stops[i]);
      if (l > sky[i]) { sky[i] = l; open[l].push(i); }
    }
  }
  for (let y = 0; y < H; y++) for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
    if (x > 0 && x < W - 1 && z > 0 && z < D - 1) continue;
    const i = at(x, y, z);
    const l = 15 - Math.max(1, stops[i]);
    if (l > sky[i]) { sky[i] = l; open[l].push(i); }
  }
  spread(sky, open);

  const out = new Map();
  for (let cx = from[0] >> 4; cx <= to[0] >> 4; cx++) for (let cz = from[2] >> 4; cz <= to[2] >> 4; cz++) for (let sy = from[1] >> 4; sy <= to[1] >> 4; sy++) {
    const bytes = new Uint8Array(SECTION).fill(0xf0);
    for (let i = 0; i < SECTION; i++) {
      const x = ((cx << 4) | (i & 15)) - from[0], z = ((cz << 4) | ((i >> 4) & 15)) - from[2], y = ((sy << 4) | (i >> 8)) - from[1];
      if (x < 0 || y < 0 || z < 0 || x >= W || y >= H || z >= D) continue;
      const c = at(x, y, z);
      bytes[i] = (sky[c] << 4) | lamp[c];
    }
    out.set(sectionKey(cx, sy, cz), bytes);
  }
  return out;
}

// --- to a file and back -------------------------------------------------------------------------

/**
 * Save a scene with every loaded section within its radius, so it can be drawn later without the
 * world. One gzip file: uint32 length of the JSON, the JSON, then the section data.
 */
export function saveScene(scene, file) {
  const { section, light, biomeAt, ...meta } = scene;
  const directory = [];
  const chunks = [];
  let offset = 0;
  const put = (array) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    chunks.push(bytes);
    const at = offset;
    offset += bytes.length;
    return at;
  };
  const reach = Math.ceil(scene.radius / 16);
  const ecx = Math.floor(scene.eye[0]) >> 4;
  const ecz = Math.floor(scene.eye[2]) >> 4;
  for (let cx = ecx - reach; cx <= ecx + reach; cx++) {
    for (let cz = ecz - reach; cz <= ecz + reach; cz++) {
      for (let sy = scene.minY >> 4; sy < scene.maxY >> 4; sy++) {
        const s = section(cx, sy, cz);
        if (s === undefined) continue;
        const l = light(cx, sy, cz);
        directory.push([
          cx, sy, cz,
          typeof s === 'number' ? s : -1, typeof s === 'number' ? 0 : put(s),
          l === undefined ? -2 : typeof l === 'number' ? l : -1, l === undefined || typeof l === 'number' ? 0 : put(l),
        ]);
      }
    }
  }
  const json = Buffer.from(JSON.stringify({ ...meta, sections: directory }), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length, 0);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, gzipSync(Buffer.concat([head, json, ...chunks]), { level: 6 }));
  return { sections: directory.length, bytes: offset };
}

export function loadScene(file) {
  const raw = gunzipSync(readFileSync(file));
  const length = raw.readUInt32LE(0);
  const { sections, ...meta } = JSON.parse(raw.subarray(4, 4 + length).toString('utf8'));
  const blob = raw.subarray(4 + length);
  const states = new Map();
  const lights = new Map();
  for (const [cx, sy, cz, uniform, at, lightUniform, lightAt] of sections) {
    const key = sectionKey(cx, sy, cz);
    if (uniform >= 0) states.set(key, uniform);
    else {
      const copy = new Uint16Array(SECTION);
      Buffer.from(copy.buffer).set(blob.subarray(at, at + SECTION * 2));
      states.set(key, copy);
    }
    if (lightUniform >= 0) lights.set(key, lightUniform);
    else if (lightUniform === -1) lights.set(key, new Uint8Array(blob.subarray(lightAt, lightAt + SECTION)));
  }
  return {
    ...meta,
    section: (cx, sy, cz) => states.get(sectionKey(cx, sy, cz)),
    light: (cx, sy, cz) => lights.get(sectionKey(cx, sy, cz)),
  };
}
