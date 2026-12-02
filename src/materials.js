// Materials: what a wall is made of, decided after its shape.
//
// A big building drawn in one block looks like a model of itself. Stone that was really laid has
// grain: most of it one kind, some of it cracked, moss where the water reaches, darker courses at
// the foot and lighter ones near the sky. So a design can be drawn in ROLES instead of blocks:
//
//   '#wall'                         a whole block of whatever the wall is made of here
//   '#wall:stairs[facing=east]'     the stairs that go with it (also :slab, :wall, :fence)
//
// and `dress(plan, palette)` turns every role into a real block, cell by cell. A palette gives
// each role a block, or a function of the place (x, y, z) that chooses one: `blend` mixes kinds
// by weight, `strata` changes the mix with height, `patches` grows one kind in clumps.
//
// Everything is decided by a hash of the cell's place, so the same design is the same building
// every time it is drawn: nothing here rolls dice.

import minecraftData from 'minecraft-data';
import { parseBlock, writeBlock } from './blueprint.js';

// --- a steady kind of chance ------------------------------------------------------------------------

/** A number from 0 up to (not including) 1 that depends only on the cell and the seed. */
export function chance(x, y, z, seed = 0) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x9e3779b1) ^ Math.imul((seed | 0) + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** The same, but changing smoothly from cell to cell: hills and hollows `scale` cells across. */
export function drift(x, y, z, scale = 6, seed = 0) {
  const fx = x / scale, fy = y / scale, fz = z / scale;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const ease = (t) => t * t * (3 - 2 * t);
  const tx = ease(fx - x0), ty = ease(fy - y0), tz = ease(fz - z0);
  const at = (i, j, k) => chance(x0 + i, y0 + j, z0 + k, seed + 7919);
  const mix = (a, b, t) => a + (b - a) * t;
  return mix(
    mix(mix(at(0, 0, 0), at(1, 0, 0), tx), mix(at(0, 0, 1), at(1, 0, 1), tx), tz),
    mix(mix(at(0, 1, 0), at(1, 1, 0), tx), mix(at(0, 1, 1), at(1, 1, 1), tx), tz),
    ty,
  );
}

// --- ways of choosing -------------------------------------------------------------------------------

const choose = (entry, x, y, z) => (typeof entry === 'function' ? entry(x, y, z) : entry);

/**
 * A mix by weight: blend({ stone_bricks: 8, cracked_stone_bricks: 1, andesite: 1 }). Each cell
 * takes one of them, the same one every time. The things mixed may be choosers themselves.
 */
export function blend(weights, seed = 0) {
  const entries = weights instanceof Map ? [...weights] : Object.entries(weights);
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  return (x, y, z) => {
    let at = chance(x, y, z, seed) * total;
    for (const [entry, w] of entries) {
      if ((at -= w) < 0) return choose(entry, x, y, z);
    }
    return choose(entries[entries.length - 1][0], x, y, z);
  };
}

/**
 * Layers by height: strata([[0, dark], [6, mid], [14, light]]) uses `dark` from y = 0, `mid` from
 * y = 6 and so on. The borders are frayed over `fray` blocks so one course does not end on a ruler.
 */
export function strata(layers, { fray = 2, seed = 0 } = {}) {
  const sorted = [...layers].sort((a, b) => a[0] - b[0]);
  return (x, y, z) => {
    const level = y + (chance(x, y, z, seed + 31) - 0.5) * 2 * fray;
    let pick = sorted[0][1];
    for (const [from, entry] of sorted) if (level >= from) pick = entry;
    return choose(pick, x, y, z);
  };
}

/**
 * Clumps: patches(base, other, { share: 0.25, scale: 5 }) gives `other` in soft-edged patches
 * about `scale` blocks across that cover about `share` of the whole, and `base` elsewhere.
 * `where` can keep the patches to a part of the building: where(x, y, z) from 0 (never) to 1.
 */
export function patches(base, other, { share = 0.25, scale = 5, seed = 0, where } = {}) {
  return (x, y, z) => {
    const local = where ? share * where(x, y, z) : share;
    if (local <= 0) return choose(base, x, y, z);
    // a soft-edged field, a little roughened so the patches do not end on a smooth line
    const n = drift(x, y, z, scale, seed) + (chance(x, y, z, seed + 5) - 0.5) * 0.12;
    return choose(n > levelAbove(local) ? other : base, x, y, z);
  };
}

// The field is bell-shaped around a half, so "the highest third of it" is not "above two thirds".
// Measured once: the level that a given share of cells lies above.
let measured = null;
function levelAbove(share) {
  if (!measured) {
    measured = [];
    for (let i = 0; i < 8000; i++) measured.push(drift(i * 3.7, i * 1.3, i * 2.9, 1, 99) + (chance(i, 0, 0, 98) - 0.5) * 0.12);
    measured.sort((a, b) => a - b);
  }
  return measured[Math.min(measured.length - 1, Math.max(0, Math.floor((1 - share) * measured.length)))];
}

// --- families ---------------------------------------------------------------------------------------

// Blocks with no stairs, slabs or walls of their own borrow them from a near relation.
const RELATIONS = {
  calcite: 'diorite',
  polished_diorite: 'diorite',
  polished_andesite: 'andesite',
  polished_granite: 'granite',
  polished_deepslate: 'cobbled_deepslate',
  smooth_stone: 'stone',
  cracked_stone_bricks: 'stone_bricks',
  chiseled_stone_bricks: 'stone_bricks',
  cracked_deepslate_bricks: 'deepslate_bricks',
  cracked_deepslate_tiles: 'deepslate_tiles',
  chiseled_deepslate: 'polished_deepslate',
  chiseled_tuff: 'tuff',
  chiseled_tuff_bricks: 'tuff_bricks',
  cracked_polished_blackstone_bricks: 'polished_blackstone_bricks',
  gravel: 'cobblestone',
  white_concrete: 'smooth_quartz',
  quartz_bricks: 'quartz_block',
  quartz_pillar: 'quartz_block',
};

const registries = new Map();
const registryFor = (version) => {
  if (!registries.has(version)) registries.set(version, { names: minecraftData(version).blocksByName, found: new Map() });
  return registries.get(version);
};

/**
 * The stairs, slab, wall or fence that goes with a block: shapeOf('stone_bricks', 'stairs') is
 * 'stone_brick_stairs', shapeOf('oak_planks', 'fence') is 'oak_fence'. A block with no such
 * shape borrows a relation's (calcite takes diorite's); `relations` adds to or overrides those.
 */
export function shapeOf(block, shape, { version = '1.21.11', relations = {} } = {}) {
  const { names, found } = registryFor(version);
  const { name, props } = parseBlock(block);
  const key = `${name}|${shape}|${relations[name] ?? ''}`;
  if (!found.has(key)) {
    let base = name;
    let hit = null;
    for (let hops = 0; hops < 4 && !hit; hops++) {
      const stems = [base];
      if (base.endsWith('s')) stems.push(base.slice(0, -1)); // bricks, tiles
      if (base.endsWith('_planks')) stems.push(base.slice(0, -7));
      if (base.endsWith('_block')) stems.push(base.slice(0, -6));
      if (base.startsWith('waxed_') || base.includes('copper')) stems.push(base.replace(/copper_block$/, 'cut_copper').replace(/(^|_)copper$/, '$1cut_copper'));
      hit = stems.map((s) => `${s}_${shape}`).find((n) => names[n]) ?? null;
      const next = relations[base] ?? RELATIONS[base];
      if (!hit && !next) break;
      base = next;
    }
    found.set(key, hit);
  }
  const hit = found.get(key);
  if (!hit) throw new Error(`There is no ${shape} that goes with ${name}; give the palette a relation for it.`);
  return Object.keys(props).length ? writeBlock(hit, props) : hit;
}

// --- dressing ---------------------------------------------------------------------------------------

/**
 * Turn the roles of a plan into blocks. Cells not written as roles are left as they are.
 * @param palette  { wall: 'stone_bricks', roof: (x, y, z) => ..., ... }
 * @param o        { version, relations }
 */
export function dress(plan, palette, { version = '1.21.11', relations = {} } = {}) {
  return plan.map((x, y, z, spec) => {
    if (spec[0] !== '#') return [x, y, z, spec];
    const { name, props } = parseBlock(spec);
    const [role, shape] = name.slice(1).split(':');
    if (!(role in palette)) throw new Error(`The plan uses the role "${role}" and the palette has no such thing (it has: ${Object.keys(palette).join(', ')}).`);
    const chosen = parseBlock(choose(palette[role], x, y, z));
    const block = shape ? shapeOf(chosen.name, shape, { version, relations }) : chosen.name;
    return [x, y, z, writeBlock(block, { ...(shape ? {} : chosen.props), ...props })];
  });
}
