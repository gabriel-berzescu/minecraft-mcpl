// A blueprint: a building that exists only as a thought.
//
// It is a set of cells, each holding a block written the way the game writes it:
// "oak_stairs[facing=east,half=top]". Nothing here touches the world or the body. A blueprint can
// be turned, mirrored and joined to others, counted into a list of materials, laid over a scene
// so my eyes can draw it before a single block is placed (asScene, overlay), and later handed to
// the hands to be built.
//
// Coordinates are whole numbers: x east, y up, z south, like the world. A blueprint has no place
// until it is given one, so its own coordinates usually start near 0 0 0.

import minecraftData from 'minecraft-data';
import { makeScene, sectionKey } from './scene.js';

/** A cell that must be empty: a doorway, a window opening, the inside of a room. */
export const AIR = 'air';

const SIDES = ['north', 'east', 'south', 'west']; // clockwise seen from above
const OFFSET = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };

// --- writing and reading a block ------------------------------------------------------------------

/** "oak_stairs[facing=east,half=top]" -> { name: 'oak_stairs', props: { facing: 'east', half: 'top' } } */
export function parseBlock(spec) {
  const text = String(spec).trim().replace(/^minecraft:/, '');
  const open = text.indexOf('[');
  if (open < 0) return { name: text, props: {} };
  if (!text.endsWith(']')) throw new Error(`"${spec}" has an opening [ and no closing ]`);
  const props = {};
  for (const pair of text.slice(open + 1, -1).split(',')) {
    if (!pair.trim()) continue;
    const [key, value] = pair.split('=').map((s) => s.trim());
    if (!key || value === undefined) throw new Error(`"${spec}": I cannot read "${pair}"`);
    props[key] = value;
  }
  return { name: text.slice(0, open), props };
}

/** The other way. Properties are written in alphabetical order, so equal blocks are equal strings. */
export function writeBlock(name, props = {}) {
  const keys = Object.keys(props).sort();
  return keys.length ? `${name}[${keys.map((k) => `${k}=${props[k]}`).join(',')}]` : name;
}

const registries = new Map();
function registryFor(version) {
  if (!registries.has(version)) registries.set(version, minecraftData(version));
  return registries.get(version);
}

const valuesOf = (state) => state.values ?? (state.type === 'bool' ? ['true', 'false'] : Array.from({ length: state.num_values }, (_, i) => String(i)));

/** The properties of a block's default state, as the game data has them. */
function defaultProps(block) {
  const props = {};
  let rest = block.defaultState - block.minStateId;
  for (let i = block.states.length - 1; i >= 0; i--) {
    const values = valuesOf(block.states[i]);
    props[block.states[i].name] = values[rest % values.length];
    rest = Math.floor(rest / values.length);
  }
  return props;
}

/**
 * The state id of a written block, for the scene and for checking the world against a plan.
 * Properties left out take the block's defaults. Throws on a block or a value the game lacks.
 */
export function stateIdOf(spec, version = '1.21.11') {
  const registry = registryFor(version);
  const cache = (registry.blueprintStateIds ??= new Map());
  if (cache.has(spec)) return cache.get(spec);
  const { name, props } = parseBlock(spec);
  if (name === 'air') return 0;
  const block = registry.blocksByName[name];
  if (!block) throw new Error(`There is no block called "${name}" in ${version}.`);
  const known = new Set(block.states.map((s) => s.name));
  for (const key of Object.keys(props)) if (!known.has(key)) throw new Error(`${name} has no property "${key}" (it has: ${[...known].join(', ') || 'none'}).`);
  const all = { ...defaultProps(block), ...props };
  let id = 0;
  for (const state of block.states) {
    const values = valuesOf(state);
    const at = values.indexOf(String(all[state.name]));
    if (at < 0) throw new Error(`${name}: ${state.name} cannot be "${all[state.name]}" (it can be: ${values.join(', ')}).`);
    id = id * values.length + at;
  }
  cache.set(spec, block.minStateId + id);
  return block.minStateId + id;
}

/** The written block for a state id: what the world holds, in the words a blueprint uses. */
export function blockOfState(stateId, version = '1.21.11') {
  const registry = registryFor(version);
  const block = registry.blocksByStateId[stateId];
  if (!block) return AIR;
  const props = {};
  let rest = stateId - block.minStateId;
  for (let i = block.states.length - 1; i >= 0; i--) {
    const values = valuesOf(block.states[i]);
    props[block.states[i].name] = values[rest % values.length];
    rest = Math.floor(rest / values.length);
  }
  return writeBlock(block.name, props);
}

// --- turning and mirroring one block ----------------------------------------------------------------

const turnSide = (side, quarters) => SIDES[(SIDES.indexOf(side) + quarters + 4) % 4];
const MIRROR_X = { east: 'west', west: 'east' }; // flipping the x axis swaps east and west
const MIRROR_Z = { north: 'south', south: 'north' };

function turnProps(props, quarters) {
  if (!quarters) return props;
  const out = {};
  for (const [key, value] of Object.entries(props)) {
    if (SIDES.includes(key)) out[turnSide(key, quarters)] = value; // fences, panes, walls: one property per side
    else if (key === 'facing' && SIDES.includes(value)) out.facing = turnSide(value, quarters);
    else if (key === 'axis' && quarters % 2 && value !== 'y') out.axis = value === 'x' ? 'z' : 'x';
    else if (key === 'rotation') out.rotation = String((Number(value) + quarters * 4 + 16) % 16); // signs and banners: sixteenths
    else out[key] = value;
  }
  return out;
}

function mirrorProps(props, table) {
  const out = {};
  for (const [key, value] of Object.entries(props)) {
    if (key in table) out[table[key]] = value;
    else if (key === 'facing' && value in table) out.facing = table[value];
    else if (key === 'hinge') out.hinge = value === 'left' ? 'right' : 'left'; // a mirrored door hangs on the other side
    else if (key === 'shape' && /left|right/.test(value)) out.shape = value.replace(/left|right/, (s) => (s === 'left' ? 'right' : 'left'));
    else if (key === 'type' && (value === 'left' || value === 'right')) out.type = value === 'left' ? 'right' : 'left'; // double chests
    else if (key === 'rotation') out.rotation = String((16 - Number(value) + (table === MIRROR_X ? 0 : 8)) % 16);
    else out[key] = value;
  }
  return out;
}

const change = (spec, fn) => {
  if (!spec.includes('[')) return spec;
  const { name, props } = parseBlock(spec);
  return writeBlock(name, fn(props));
};

// --- the blueprint ----------------------------------------------------------------------------------

const OFF = 1 << 20; // room for coordinates from about -1,000,000 to 1,000,000
const keyOf = (x, y, z) => ((x + OFF) * 2097152 + (z + OFF)) * 1024 + (y + 256);
const fromKey = (key) => {
  const y = (key % 1024) - 256;
  const rest = Math.floor(key / 1024);
  return [Math.floor(rest / 2097152) - OFF, y, (rest % 2097152) - OFF];
};

export class Blueprint {
  constructor(name = 'blueprint') {
    this.name = name;
    this.cells = new Map();
  }

  get size() { return this.cells.size; }

  /** Put a block (or AIR for "keep this empty"); null or undefined takes the cell out of the plan. */
  set(x, y, z, spec) {
    const key = keyOf(Math.round(x), Math.round(y), Math.round(z));
    if (spec === null || spec === undefined) this.cells.delete(key);
    else this.cells.set(key, spec);
    return this;
  }

  get(x, y, z) { return this.cells.get(keyOf(x, y, z)); }
  has(x, y, z) { return this.cells.has(keyOf(x, y, z)); }

  /** Fill the box between two corners (both included). */
  fill([x1, y1, z1], [x2, y2, z2], spec) {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
      for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
        for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) this.set(x, y, z, spec);
      }
    }
    return this;
  }

  /** Every cell as [x, y, z, spec], bottom layer first, so a walk through it is a build order of sorts. */
  * [Symbol.iterator]() {
    const list = [...this.cells].map(([key, spec]) => [...fromKey(key), spec]);
    list.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
    yield* list;
  }

  /** { min: [x, y, z], max: [x, y, z], size: [w, h, d] }, or null for an empty plan. */
  bounds() {
    if (!this.cells.size) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const key of this.cells.keys()) {
      const p = fromKey(key);
      for (let i = 0; i < 3; i++) { if (p[i] < min[i]) min[i] = p[i]; if (p[i] > max[i]) max[i] = p[i]; }
    }
    return { min, max, size: max.map((n, i) => n - min[i] + 1) };
  }

  /** A changed copy: fn(x, y, z, spec) gives [x, y, z, spec], or null to drop the cell. */
  map(fn, name = this.name) {
    const out = new Blueprint(name);
    for (const [key, spec] of this.cells) {
      const moved = fn(...fromKey(key), spec);
      if (moved) out.set(moved[0], moved[1], moved[2], moved[3]);
    }
    return out;
  }

  /** The same plan somewhere else. */
  moved(dx, dy, dz) { return this.map((x, y, z, spec) => [x + dx, y + dy, z + dz, spec]); }

  /** Moved so that its lowest corner sits at x y z (default 0 0 0). */
  anchored(x = 0, y = 0, z = 0) {
    const b = this.bounds();
    return b ? this.moved(x - b.min[0], y - b.min[1], z - b.min[2]) : this.map((...c) => c);
  }

  /** Turned clockwise (seen from above) by quarter turns around the y axis through 0 0 0. Blocks turn with it. */
  turned(quarters = 1) {
    const q = ((quarters % 4) + 4) % 4;
    return this.map((x, y, z, spec) => {
      const [nx, nz] = q === 0 ? [x, z] : q === 1 ? [-z, x] : q === 2 ? [-x, -z] : [z, -x];
      return [nx, y, nz, change(spec, (props) => turnProps(props, q))];
    });
  }

  /** Mirrored across the plane x = 0 ('x') or z = 0 ('z'). Doors, stairs and chests are flipped to match. */
  mirrored(axis = 'x') {
    const table = axis === 'x' ? MIRROR_X : MIRROR_Z;
    return this.map((x, y, z, spec) => [axis === 'x' ? -x : x, y, axis === 'z' ? -z : z, change(spec, (props) => mirrorProps(props, table))]);
  }

  /** Lay another plan onto this one at an offset. Its cells win, its AIR included (that is how a doorway is cut). */
  add(other, [dx, dy, dz] = [0, 0, 0]) {
    for (const [key, spec] of other.cells) {
      const [x, y, z] = fromKey(key);
      this.set(x + dx, y + dy, z + dz, spec);
    }
    return this;
  }

  /** How many of each block, AIR left out: { 'oak_planks': 49, 'oak_stairs': 12 } by block name. */
  blocks() {
    const out = {};
    for (const spec of this.cells.values()) {
      if (spec === AIR) continue;
      const name = spec.includes('[') ? spec.slice(0, spec.indexOf('[')) : spec;
      out[name] = (out[name] ?? 0) + 1;
    }
    return out;
  }

  /**
   * What must be in my inventory to build it: items, not blocks. A door or a bed is two cells
   * and one item, a double slab is two slabs, a wall torch is a torch.
   */
  materials() {
    const out = {};
    for (const spec of this.cells.values()) {
      const cost = itemOf(spec);
      if (cost) out[cost.item] = (out[cost.item] ?? 0) + cost.count;
    }
    return out;
  }

  // --- for the eyes ---

  /**
   * A scene holding nothing but this plan on a flat ground, seen from where the camera is put:
   * the way to look at a design before it exists. `ground` is a block for the floor under it
   * (null for none), `margin` how far the ground reaches beyond the plan.
   */
  asScene({ eye, dir, time, ground, margin, stage = null, lit = false, version = '1.21.11', entities = [] } = {}) {
    const b = this.bounds();
    if (!b) throw new Error('An empty blueprint has nothing to show.');
    // A stage is another plan in the same coordinates that is shown and never built: the water a
    // bridge crosses, the rock a tower stands on. With one, the flat ground is not needed.
    const s = stage?.bounds() ?? null;
    const floorBlock = ground === undefined ? (s ? null : 'grass_block') : ground;
    const edge = margin ?? (s ? 0 : 24);
    const low = s ? b.min.map((n, i) => Math.min(n, s.min[i])) : b.min;
    const high = s ? b.max.map((n, i) => Math.max(n, s.max[i])) : b.max;
    const from = [low[0] - edge, low[1] - 1, low[2] - edge];
    const to = [high[0] + edge, high[1], high[2] + edge];
    const groundId = floorBlock ? stateIdOf(floorBlock, version) : 0;
    const ids = new Map();
    const idOf = (spec) => { if (!ids.has(spec)) ids.set(spec, stateIdOf(spec, version)); return ids.get(spec); };
    return makeScene({
      version, eye, dir, time, from, to, entities, lit,
      blockAt: (x, y, z) => {
        const key = keyOf(x, y, z);
        const spec = this.cells.get(key) ?? stage?.cells.get(key);
        if (spec !== undefined) return idOf(spec);
        return y === low[1] - 1 ? groundId : 0;
      },
    });
  }

  /**
   * A scene of the real world with this plan laid into it at `at`: the building in its landscape,
   * before it is built. The scene given is not changed. Light is taken from the world as it is,
   * so the new walls are lit as the open air they stand in was.
   */
  overlay(scene, at = [0, 0, 0]) {
    const version = scene.version;
    const touched = new Map(); // section key -> Map(index -> state id)
    for (const [key, spec] of this.cells) {
      const [bx, by, bz] = fromKey(key);
      const x = bx + at[0], y = by + at[1], z = bz + at[2];
      const sk = sectionKey(x >> 4, y >> 4, z >> 4);
      if (!touched.has(sk)) touched.set(sk, new Map());
      touched.get(sk).set(((y & 15) << 8) | ((z & 15) << 4) | (x & 15), stateIdOf(spec, version));
    }
    const built = new Map();
    return {
      ...scene,
      section(cx, sy, cz) {
        const sk = sectionKey(cx, sy, cz);
        const changes = touched.get(sk);
        const original = scene.section(cx, sy, cz);
        if (!changes || original === undefined) return original;
        if (!built.has(sk)) {
          const copy = typeof original === 'number' ? new Uint16Array(4096).fill(original) : Uint16Array.from(original);
          for (const [i, id] of changes) copy[i] = id;
          built.set(sk, copy);
        }
        return built.get(sk);
      },
    };
  }
}

/**
 * What one written block costs to place: { item, count }, or null for a cell that costs nothing
 * (AIR, and the half of a door, a tall plant or a bed that comes with the other half).
 */
export function itemOf(spec) {
  if (spec === AIR) return null;
  const { name, props } = parseBlock(spec);
  if (props.half === 'upper' && /_door$|^tall_|^large_fern$|^sunflower$|^lilac$|^rose_bush$|^peony$/.test(name)) return null;
  if (props.part === 'head' && name.endsWith('_bed')) return null;
  if (props.type === 'double' && name.endsWith('_slab')) return { item: name, count: 2 };
  return { item: ITEM_FOR[name] ?? name.replace(/^(.*)wall_(torch|sign|hanging_sign|banner|head|skull|fan)$/, '$1$2'), count: 1 };
}

// Blocks whose item has another name. Everything else is either the same word or a wall_ form.
const ITEM_FOR = {
  water: 'water_bucket', lava: 'lava_bucket', redstone_wire: 'redstone', tripwire: 'string',
  carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds', wheat: 'wheat_seeds',
  sweet_berry_bush: 'sweet_berries', cocoa: 'cocoa_beans', fire: 'flint_and_steel',
  melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds', bamboo_sapling: 'bamboo',
  kelp_plant: 'kelp', tall_seagrass: 'seagrass', powder_snow: 'powder_snow_bucket',
  wall_torch: 'torch', soul_wall_torch: 'soul_torch', redstone_wall_torch: 'redstone_torch', copper_wall_torch: 'copper_torch',
};

export { OFFSET, SIDES };
