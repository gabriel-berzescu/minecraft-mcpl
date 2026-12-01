// Building from a plan: a list of shapes becomes a set of cells, each with the
// exact item it wants, and the body lays them bottom layer first.
//
// The rules it keeps:
// - Exact materials. If anything is missing, nothing is placed at all.
// - Nothing that is in the way is broken, except natural terrain when
//   `replace` is set (a floor set into the ground).
// - The body never stands in the cell it is filling, and prefers not to stand
//   where the finished walls would close it in.
// - What is too high to reach from the ground is reached from a pillar of the
//   body's own dirt or cobblestone, and every pillar block is taken down
//   again. Only blocks this module placed itself count as scaffolding.
//
// The first half of the file is pure (plan to cells, ring, order, where to
// stand) and is what test/build.test.js covers. The second half is the hands.

import { goals, Vec3, NATURAL, REPLACEABLE, SCAFFOLD } from './body.js';
import { xyz } from './look.js';

export const MAX_CELLS = 800;
const EYE = 1.62;
const REACH = 4.5; // from the eyes to the middle of the cell
const PLAN_REACH = 4.3; // the same with a margin, for choosing where to stand
const PILLAR_SPAN = 3.7; // how far sideways one pillar serves
const MAX_PILLAR = 24;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const INTERACTIVE = /chest$|^barrel$|shulker_box$|furnace$|^smoker$|_table$|^crafter$|anvil$|_door$|_gate$|_button$|^lever$|_bed$|^hopper$|^dropper$|^dispenser$|^loom$|^stonecutter$|^grindstone$|^lectern$|^beacon$|_sign$|^note_block$|^repeater$|^comparator$|^bell$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (x, y, z) => `${x},${y},${z}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ------------------------------------------------------------------ the plan

function triple(v, what) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`${what} must be [x, y, z].`);
  }
  return v.map(Math.floor);
}

function span(a, b) {
  return [Math.min(a, b), Math.max(a, b)];
}

/** The outline of a disc of this radius, as [dx, dz] offsets. Radius 2 is a 5x5 square without its corners and its inside. */
export function ringOffsets(radius) {
  const r = Math.floor(radius);
  if (!(r >= 1 && r <= 32)) throw new Error('A ring needs a radius from 1 to 32.');
  const limit = (r + 0.5) ** 2;
  const inside = (dx, dz) => dx * dx + dz * dz <= limit;
  const out = [];
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if (!inside(dx, dz)) continue;
      if (!inside(dx + 1, dz) || !inside(dx - 1, dz) || !inside(dx, dz + 1) || !inside(dx, dz - 1)) out.push([dx, dz]);
    }
  }
  return out;
}

/** The cells of a straight line between two cells, both ends included. */
export function lineCells(from, to) {
  const n = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), Math.abs(to[2] - from[2]));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = n ? i / n : 0;
    out.push([0, 1, 2].map((k) => Math.round(from[k] + (to[k] - from[k]) * t)));
  }
  return out;
}

/**
 * A plan (list of shapes) as cells {x, y, z, item}. Later shapes override
 * earlier ones for the same cell, and `clear` takes cells out again.
 */
export function planCells(plan, limit = MAX_CELLS) {
  if (!Array.isArray(plan) || !plan.length) throw new Error('The plan is empty: give a list of shapes.');
  const cells = new Map();
  plan.forEach((s, i) => {
    const at = `plan[${i}]`;
    if (!s || typeof s !== 'object') throw new Error(`${at} is not a shape.`);
    const shape = String(s.shape ?? '').toLowerCase();
    let item = null;
    if (shape !== 'clear') {
      item = String(s.item ?? '').toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
      if (!item) throw new Error(`${at} (${shape || 'no shape'}) names no item.`);
    }
    let budget = limit * 25;
    const set = (x, y, z) => {
      if (--budget < 0) throw new Error(`${at} alone is far more than the limit of ${limit} cells.`);
      const k = key(x, y, z);
      cells.delete(k);
      if (item) cells.set(k, { x, y, z, item });
    };
    const corners = () => {
      const a = triple(s.from, `${at}.from`);
      const b = triple(s.to, `${at}.to`);
      return [span(a[0], b[0]), span(a[1], b[1]), span(a[2], b[2])];
    };
    const fill = ([[x1, x2], [y1, y2], [z1, z2]], keep = () => true) => {
      if ((x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1) > limit * 25) throw new Error(`${at} alone is far more than the limit of ${limit} cells.`);
      for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) if (keep(x, z)) set(x, y, z);
    };
    if (shape === 'floor') {
      const c = corners();
      if (c[1][0] !== c[1][1]) throw new Error(`${at}: a floor lies at one height (from and to have different y). Use box for a block of cells.`);
      fill(c);
    } else if (shape === 'box') {
      fill(corners());
    } else if (shape === 'walls') {
      const c = corners();
      fill(c, (x, z) => x === c[0][0] || x === c[0][1] || z === c[2][0] || z === c[2][1]);
    } else if (shape === 'ring') {
      const [cx, cy, cz] = triple(s.centre ?? s.center, `${at}.centre`);
      const height = Math.floor(s.height ?? 1);
      if (!(height >= 1 && height <= 64)) throw new Error(`${at}: a ring's height is from 1 to 64.`);
      const offsets = ringOffsets(s.radius);
      for (let h = 0; h < height; h++) for (const [dx, dz] of offsets) set(cx + dx, cy + h, cz + dz);
    } else if (shape === 'line') {
      for (const [x, y, z] of lineCells(triple(s.from, `${at}.from`), triple(s.to, `${at}.to`))) set(x, y, z);
    } else if (shape === 'blocks' || (shape === 'clear' && s.at)) {
      const list = Array.isArray(s.at) && typeof s.at[0] === 'number' ? [s.at] : s.at;
      if (!Array.isArray(list) || !list.length) throw new Error(`${at}.at must be a list of [x, y, z].`);
      list.forEach((p, j) => set(...triple(p, `${at}.at[${j}]`)));
    } else if (shape === 'clear') {
      fill(corners());
    } else {
      throw new Error(`${at}: I know no shape called "${s.shape}". Shapes: floor, walls, box, ring, line, blocks, clear.`);
    }
  });
  if (cells.size > limit) throw new Error(`The plan has ${cells.size} cells; the limit is ${limit}. Build it in parts.`);
  return [...cells.values()];
}

export function bounds(cells) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const c of cells) {
    b.x0 = Math.min(b.x0, c.x); b.x1 = Math.max(b.x1, c.x);
    b.y0 = Math.min(b.y0, c.y); b.y1 = Math.max(b.y1, c.y);
    b.z0 = Math.min(b.z0, c.z); b.z1 = Math.max(b.z1, c.z);
  }
  return b;
}

// --------------------------------------------------------------------- order

/** What a block in this cell could be placed against: 'below', 'side', 'above' or null. firm(x, y, z) says what is solid. */
export function supportOf(cell, firm) {
  if (firm(cell.x, cell.y - 1, cell.z)) return 'below';
  for (const [dx, dz] of SIDES) if (firm(cell.x + dx, cell.y, cell.z + dz)) return 'side';
  if (firm(cell.x, cell.y + 1, cell.z)) return 'above';
  return null;
}

/**
 * The cells (as keys) that will have something to hold on to when their turn
 * comes: those next to something firm, and those that reach such a cell
 * through their neighbours. The others float, whatever the order.
 */
export function anchored(cells, firm) {
  const byKey = new Map(cells.map((c) => [key(c.x, c.y, c.z), c]));
  const out = new Set();
  const queue = [];
  for (const [k, c] of byKey) if (supportOf(c, firm)) { out.add(k); queue.push(c); }
  while (queue.length) {
    const c = queue.pop();
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const k = key(c.x + dx, c.y + dy, c.z + dz);
      if (byKey.has(k) && !out.has(k)) { out.add(k); queue.push(byKey.get(k)); }
    }
  }
  return out;
}

/**
 * The next cell to fill: the lowest layer first, and in it the cell nearest to
 * `from` (where the last block went) that has something to be placed against.
 * Null when no remaining cell has.
 */
export function pickNext(pending, firm, from, inReach = null) {
  let best = null;
  for (const c of pending) {
    if (best && c.y > best.cell.y) continue;
    const against = supportOf(c, firm);
    if (!against) continue;
    // What can be done without a step comes before what needs a walk.
    const walk = inReach && !inReach(c) ? 1 : 0;
    const d = (c.x - from.x) ** 2 + (c.z - from.z) ** 2;
    const better = !best || c.y < best.cell.y || walk < best.walk || (walk === best.walk && (d < best.d
      || (d === best.d && (c.z < best.cell.z || (c.z === best.cell.z && c.x < best.cell.x)))));
    if (better) best = { cell: c, against, d, walk };
  }
  return best ? { cell: best.cell, against: best.against } : null;
}

/**
 * Of the places to stand for one cell, those from which the most cells of
 * the same layer can be done (within a quarter of the best), so that one walk
 * serves many blocks.
 */
export function bestSpots(spots, cell, layer, reach = PLAN_REACH) {
  let most = 0;
  const scored = spots.map((s) => {
    let n = 0;
    for (const c of layer) {
      if (c.y !== cell.y) continue;
      if (c.x === s.x && c.z === s.z && c.y >= s.y - 1 && c.y <= s.y + 1) continue;
      if (eyeDistance(s, c) <= reach) n++;
    }
    if (n > most) most = n;
    return { s, n };
  });
  return scored.filter((x) => x.n >= most * 0.75).map((x) => x.s);
}

/** The whole order, as if every placement succeeds. Cells that never get anything to be placed against come last, with against null. */
export function buildOrder(cells, firm, from) {
  const pending = new Map(cells.map((c) => [key(c.x, c.y, c.z), c]));
  const placed = new Set();
  const solid = (x, y, z) => placed.has(key(x, y, z)) || firm(x, y, z);
  const out = [];
  let cursor = from;
  for (;;) {
    const pick = pickNext(pending.values(), solid, cursor);
    if (!pick) break;
    const k = key(pick.cell.x, pick.cell.y, pick.cell.z);
    pending.delete(k);
    placed.add(k);
    out.push({ ...pick.cell, against: pick.against });
    cursor = pick.cell;
  }
  for (const c of [...pending.values()].sort((a, b) => a.y - b.y)) out.push({ ...c, against: null });
  return out;
}

// ------------------------------------------------------------ where to stand

/** Distance from the eyes of a body standing in the middle of node (feet) to the middle of the cell. */
export function eyeDistance(node, cell) {
  return Math.hypot(cell.x - node.x, cell.y + 0.5 - (node.y + EYE), cell.z - node.z);
}

/**
 * Places to stand to work on a cell: the block under the feet is solid, feet
 * and head are free, the cell is in reach, and the body is neither in the
 * cell nor on top of it. `world` gives solid(x, y, z) and name(x, y, z).
 */
export function standSpots(cell, world, reach = PLAN_REACH) {
  const out = [];
  const r = Math.ceil(reach);
  for (let y = cell.y - r - 1; y <= cell.y + r - 1; y++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx === 0 && dz === 0 && cell.y >= y - 1 && cell.y <= y + 1) continue;
        const x = cell.x + dx;
        const z = cell.z + dz;
        if (eyeDistance({ x, y, z }, cell) > reach) continue;
        if (!world.solid(x, y - 1, z) || world.solid(x, y, z) || world.solid(x, y + 1, z)) continue;
        if (/^(water|lava)$/.test(world.name(x, y, z) ?? '')) continue;
        out.push({ x, y, z });
      }
    }
  }
  return out;
}

/**
 * Where a body gets on foot from the given spots, as keys: steps of one up
 * and up to three down, inside the box { x0, x1, y0, y1, z0, z1 }. A guess at
 * what the pathfinder will find, good enough to tell the top of a tower from
 * the ground around it.
 */
export function walkable(starts, world, box) {
  const stands = (x, y, z) => world.solid(x, y - 1, z) && !world.solid(x, y, z) && !world.solid(x, y + 1, z);
  const seen = new Set();
  const queue = [];
  const visit = (x, y, z) => {
    if (x < box.x0 || x > box.x1 || z < box.z0 || z > box.z1 || y < box.y0 || y > box.y1) return;
    const k = key(x, y, z);
    if (seen.has(k) || !stands(x, y, z)) return;
    seen.add(k);
    queue.push([x, y, z]);
  };
  for (const s of starts) visit(s.x, s.y, s.z);
  while (queue.length) {
    const [x, y, z] = queue.pop();
    for (const [dx, dz] of SIDES) {
      const nx = x + dx;
      const nz = z + dz;
      if (!world.solid(x, y + 2, z) && stands(nx, y + 1, nz)) { visit(nx, y + 1, nz); continue; }
      if (world.solid(nx, y, nz) || world.solid(nx, y + 1, nz)) continue;
      for (let down = 0; down <= 3; down++) {
        if (stands(nx, y - down, nz)) { visit(nx, y - down, nz); break; }
        if (world.solid(nx, y - down - 1, nz)) break;
      }
    }
  }
  return seen;
}

/**
 * Columns "x,z" at one standing level from which a body cannot walk out of
 * the box: free cells (feet and head) that a flood from the rim of the box
 * never reaches. blocked(x, y, z) says what is or will be solid.
 */
export function enclosedColumns(level, blocked, box) {
  const free = (x, z) => !blocked(x, level, z) && !blocked(x, level + 1, z);
  const inBox = (x, z) => x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1;
  const seen = new Set();
  const queue = [];
  const visit = (x, z) => {
    const k = `${x},${z}`;
    if (!inBox(x, z) || seen.has(k) || !free(x, z)) return;
    seen.add(k);
    queue.push([x, z]);
  };
  for (let x = box.x0; x <= box.x1; x++) { visit(x, box.z0); visit(x, box.z1); }
  for (let z = box.z0; z <= box.z1; z++) { visit(box.x0, z); visit(box.x1, z); }
  while (queue.length) {
    const [x, z] = queue.pop();
    for (const [dx, dz] of SIDES) visit(x + dx, z + dz);
  }
  const out = new Set();
  for (let x = box.x0; x <= box.x1; x++) {
    for (let z = box.z0; z <= box.z1; z++) {
      if (free(x, z) && !seen.has(`${x},${z}`)) out.add(`${x},${z}`);
    }
  }
  return out;
}

/**
 * Columns where a pillar could stand to reach cells that are too high: not a
 * column of the plan, open from the ground up, with the ground level (base,
 * where the feet start) and the cells it would serve. Best first: outside the
 * walls before inside, then the most cells served, then the nearest.
 */
export function pillarSites(cells, world, { isPlanColumn, skip = () => false, enclosed = () => false, from = null, depth = 12 } = {}) {
  const columns = new Map();
  for (const c of cells) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (Math.hypot(dx, dz) > PILLAR_SPAN) continue;
        const k = `${c.x + dx},${c.z + dz}`;
        if (!columns.has(k)) columns.set(k, { x: c.x + dx, z: c.z + dz, near: [] });
        columns.get(k).near.push(c);
      }
    }
  }
  const sites = [];
  for (const col of columns.values()) {
    if (isPlanColumn(col.x, col.z) || skip(col.x, col.z)) continue;
    const top = Math.max(...col.near.map((c) => c.y)) + 2;
    const low = Math.min(...col.near.map((c) => c.y)) - depth;
    let base = null;
    for (let y = top; y >= low; y--) {
      if (world.solid(col.x, y, col.z)) { base = y + 1; break; }
    }
    if (base === null || base + 1 > top) continue;
    if (/^(water|lava)$/.test(world.name(col.x, base, col.z) ?? '')) continue;
    const serves = col.near.filter((c) => c.y >= base - 1 && c.y - base <= MAX_PILLAR + 3);
    if (!serves.length) continue;
    sites.push({
      x: col.x, z: col.z, base, serves,
      inside: !!enclosed(col.x, base, col.z),
      far: from ? Math.hypot(col.x - from.x, col.z - from.z) : 0,
    });
  }
  return sites.sort((a, b) => (a.inside - b.inside) || (b.serves.length - a.serves.length) || (a.far - b.far) || (a.z - b.z) || (a.x - b.x));
}

/** Pillar blocks needed to bring a cell at this height into reach from a pillar that starts at base. */
export function pillarHeight(cellY, base) {
  return Math.max(0, cellY - 3 - base);
}

/** A block of this name is what the item becomes when placed (torches and signs turn into wall_ forms on a side). */
export function isRight(blockName, item) {
  if (!blockName) return false;
  return blockName === item || blockName.replace('wall_', '') === item;
}

function tally(names) {
  const m = new Map();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return [...m.entries()].map(([n, c]) => `${n} x${c}`).join(', ');
}

/** Cells with reasons, the first dozen, cells that share a reason told together: "1 64 2, 1 64 3 (occupied by chest)". */
export function cellList(list, most = 12) {
  const groups = new Map();
  for (const f of list.slice(0, most)) {
    if (!groups.has(f.reason)) groups.set(f.reason, []);
    groups.get(f.reason).push(`${f.x} ${f.y} ${f.z}`);
  }
  const shown = [...groups.entries()].map(([reason, cells]) => `${cells.join(', ')} (${reason})`).join('; ');
  return `${shown}${list.length > most ? `; and ${list.length - most} more` : ''}`;
}

/** The honest account at the end, from the counts. */
export function account(s) {
  const parts = [];
  const placed = s.placed.length;
  parts.push(`Placed ${placed} of ${s.toPlace}${placed ? ` (${tally(s.placed)})` : ''}${s.dug ? `, after digging out ${plural(s.dug, 'natural block')}` : ''}.`);
  parts.push(`Already right: ${s.already}.`);
  if (s.failed.length) {
    parts.push(`Failed ${s.failed.length}: ${cellList(s.failed)}.`);
  } else {
    parts.push('Failed: none.');
  }
  if (s.scaffoldPlaced || s.scaffoldLeft.length || s.scaffoldBefore) {
    const left = s.scaffoldLeft.length
      ? `${s.scaffoldLeft.length} still ${s.scaffoldLeft.length === 1 ? 'stands' : 'stand'} at ${s.scaffoldLeft.slice(0, 12).map((p) => `${p.x} ${p.y} ${p.z}`).join('; ')}${s.scaffoldLeft.length > 12 ? '; ...' : ''}`
      : 'none is left';
    const before = s.scaffoldBefore ? `, found ${s.scaffoldBefore} of mine from a build that was cut short,` : '';
    parts.push(`Scaffolding: I climbed on ${plural(s.scaffoldPlaced, `${s.scaffold} block`)}${before} and removed ${s.scaffoldRemoved}; ${left}.`);
  } else {
    parts.push('No scaffolding was needed.');
  }
  if (s.stand) parts.push(`I stand at ${s.stand}${s.inside ? ', inside what I built, with no way out on foot' : ''}.`);
  return parts.join(' ');
}

// ------------------------------------------------------------------ the hands

async function until(condition, ms) {
  const end = Date.now() + ms;
  for (;;) {
    if (condition()) return true;
    if (Date.now() >= end) return false;
    await sleep(50);
  }
}

/** A promise that gives up after ms (the work behind it is not stopped, only no longer waited for). */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** True when a body at p overlaps the cell (so a block cannot appear there). */
function touches(p, c, margin = 0.03) {
  return p.x + 0.3 + margin > c.x && p.x - 0.3 - margin < c.x + 1
    && p.z + 0.3 + margin > c.z && p.z - 0.3 - margin < c.z + 1
    && p.y + 1.8 > c.y && p.y < c.y + 1;
}

function standsOn(p, c) {
  return Math.floor(p.x) === c.x && Math.floor(p.z) === c.z && Math.floor(p.y - 0.001) === c.y;
}

/** The world as the bot has it, read once per step. */
class World {
  constructor(bot) {
    this.bot = bot;
    this.cache = new Map();
  }

  clear() { this.cache.clear(); }

  forget(x, y, z) { this.cache.delete(key(x, y, z)); }

  at(x, y, z) {
    const k = key(x, y, z);
    let v = this.cache.get(k);
    if (!v) {
      const b = this.bot.blockAt(new Vec3(x, y, z), false);
      v = b ? { name: b.name, solid: b.boundingBox === 'block' } : { name: null, solid: false };
      this.cache.set(k, v);
    }
    return v;
  }

  name(x, y, z) { return this.at(x, y, z).name; }

  solid(x, y, z) { return this.at(x, y, z).solid; }

  /** Solid enough to place a block against. */
  firm(x, y, z) {
    const v = this.at(x, y, z);
    return v.solid && !REPLACEABLE.test(v.name);
  }
}

/** Stand anywhere in a set of spots; the pathfinder picks the one it reaches first. */
class SpotGoal {
  constructor(spots) {
    this.spots = spots.slice(0, 80);
    this.set = new Set(spots.map((s) => key(s.x, s.y, s.z)));
  }

  heuristic(node) {
    let best = Infinity;
    for (const s of this.spots) {
      const d = Math.hypot(s.x - node.x, s.z - node.z) + Math.abs(s.y - node.y);
      if (d < best) best = d;
    }
    return best;
  }

  isEnd(node) { return this.set.has(key(node.x, node.y, node.z)); }

  hasChanged() { return false; }

  isValid() { return true; }
}

/** What the plan asks of the world as it is now: what is right, what to place, what is in the way, what it costs. */
function survey(body, cells, replace) {
  const bot = body.need();
  const world = new World(bot);
  const s = { cells, right: [], toPlace: [], dig: 0, occupied: [], need: new Map(), lacking: [], high: [], adrift: [], scaffold: null, scaffoldNeed: 0, scaffoldHave: 0, noPillar: 0 };
  for (const item of new Set(cells.map((c) => c.item))) {
    if (!bot.registry.itemsByName[item]) throw new Error(`I know no item called "${item}".`);
    if (!bot.registry.blocksByName[item]) throw new Error(`${item} is not a block I can place from a plan.`);
  }
  for (const c of cells) {
    const name = world.name(c.x, c.y, c.z);
    if (name === null) {
      const far = Math.round(bot.entity.position.distanceTo(new Vec3(c.x, c.y, c.z)));
      throw new Error(`I cannot see ${c.x} ${c.y} ${c.z} from here (${far} m away). Walk closer first.`);
    }
    if (isRight(name, c.item)) s.right.push(c);
    else if (REPLACEABLE.test(name)) s.toPlace.push(c);
    else if (replace && NATURAL.test(name)) { s.toPlace.push(c); s.dig++; }
    else s.occupied.push({ ...c, reason: `occupied by ${name}${NATURAL.test(name) ? ', natural terrain: replace would dig it out' : ''}` });
  }
  for (const c of s.toPlace) s.need.set(c.item, (s.need.get(c.item) ?? 0) + 1);
  const have = (name) => body.carried(name).reduce((n, it) => n + it.count, 0);
  for (const [item, n] of s.need) {
    const h = have(item);
    if (h < n) s.lacking.push(`${item} x${n - h} (need ${n}, have ${h})`);
  }
  // A cell that touches nothing, even when the rest is built, cannot be placed at all.
  const hold = anchored(s.toPlace, (x, y, z) => world.firm(x, y, z));
  s.adrift = s.toPlace.filter((c) => !hold.has(key(c.x, c.y, c.z)));
  // What cannot be reached from anywhere the body can walk to today needs a
  // pillar. (The top of a tower half built is a place to stand, but no walk leads there.)
  const b = bounds(cells);
  const box = { x0: b.x0 - 6, x1: b.x1 + 6, y0: b.y0 - 8, y1: b.y1 + 4, z0: b.z0 - 6, z1: b.z1 + 6 };
  const me = bot.entity.position.floored();
  const away = Math.max(box.x0 - me.x, me.x - box.x1, box.z0 - me.z, me.z - box.z1, box.y0 - me.y, me.y - box.y1, 0);
  let starts;
  if (away <= 40) {
    // From where I stand, with the box stretched to take me in.
    box.x0 = Math.min(box.x0, me.x - 1); box.x1 = Math.max(box.x1, me.x + 1);
    box.y0 = Math.min(box.y0, me.y - 1); box.y1 = Math.max(box.y1, me.y + 2);
    box.z0 = Math.min(box.z0, me.z - 1); box.z1 = Math.max(box.z1, me.z + 1);
    starts = [me, me.offset(0, 1, 0)];
  } else {
    // Too far to follow the whole way: assume I can get to the rim of the box, on top of whatever is there.
    starts = [];
    const top = (x, z) => { for (let y = box.y1; y >= box.y0; y--) if (world.solid(x, y - 1, z)) { starts.push({ x, y, z }); return; } };
    for (let x = box.x0; x <= box.x1; x++) { top(x, box.z0); top(x, box.z1); }
    for (let z = box.z0; z <= box.z1; z++) { top(box.x0, z); top(box.x1, z); }
  }
  const onFoot = walkable(starts, world, box);
  s.high = s.toPlace.filter((c) => hold.has(key(c.x, c.y, c.z)) && !standSpots(c, world).some((p) => onFoot.has(key(p.x, p.y, p.z))));
  // Scaffolding is something I carry that the plan does not use: dirt first, then cobblestone.
  const used = new Set(cells.map((c) => c.item));
  const free = SCAFFOLD.filter((n) => !used.has(n));
  s.scaffold = free.find((n) => have(n) > 0) ?? null;
  s.scaffoldHave = s.scaffold ? have(s.scaffold) : 0;
  if (s.high.length) {
    const planColumns = new Set(cells.map((c) => `${c.x},${c.z}`));
    const sites = pillarSites(s.high, world, { isPlanColumn: (x, z) => planColumns.has(`${x},${z}`) });
    const best = new Map();
    for (const site of sites) {
      for (const c of site.serves) {
        const k = key(c.x, c.y, c.z);
        const h = pillarHeight(c.y, site.base);
        if (!best.has(k) || h < best.get(k)) best.set(k, h);
      }
    }
    s.noPillar = s.high.filter((c) => !best.has(key(c.x, c.y, c.z))).length;
    s.scaffoldNeed = Math.max(1, ...best.values());
    if (!s.scaffold) {
      s.lacking.push(free.length
        ? `something to climb on for ${plural(s.high.length, 'cell')} out of reach (about ${s.scaffoldNeed} ${free.join(' or ')}, have none)`
        : `something to climb on for ${plural(s.high.length, 'cell')} out of reach (the plan itself uses ${SCAFFOLD.join(' and ')}, which is all I climb on)`);
    } else if (s.scaffoldHave < s.scaffoldNeed) {
      s.lacking.push(`${s.scaffold} to climb on x${s.scaffoldNeed - s.scaffoldHave} (need about ${s.scaffoldNeed}, have ${s.scaffoldHave})`);
    }
  }
  return s;
}

function surveyText(s) {
  const b = bounds(s.cells);
  const lines = [];
  lines.push(`Plan: ${plural(s.cells.length, 'cell')}, x ${b.x0} to ${b.x1}, y ${b.y0} to ${b.y1}, z ${b.z0} to ${b.z1}.`);
  lines.push(`Already right: ${s.right.length}. To place: ${s.toPlace.length}${s.dig ? `, of which ${s.dig} after digging out natural terrain` : ''}.`);
  if (s.need.size) lines.push(`Cost: ${[...s.need.entries()].map(([n, c]) => `${n} x${c}`).join(', ')}.`);
  if (s.occupied.length) {
    lines.push(`In the way and left alone: ${s.occupied.length}: ${cellList(s.occupied)}.`);
  }
  if (s.high.length) {
    lines.push(`Out of reach from the ground: ${plural(s.high.length, 'cell')}${s.scaffold ? `; I would climb on about ${s.scaffoldNeed} ${s.scaffold} (have ${s.scaffoldHave}) and take it down again` : ''}${s.noPillar ? `; for ${s.noPillar} of them I see no place for a pillar` : ''}.`);
  }
  if (s.adrift.length) {
    lines.push(`Nothing to hold on to: ${plural(s.adrift.length, 'cell')} would float even with the rest built, and will fail (${s.adrift.slice(0, 6).map((c) => `${c.x} ${c.y} ${c.z}`).join('; ')}${s.adrift.length > 6 ? '; ...' : ''}).`);
  }
  lines.push(s.lacking.length ? `I lack: ${s.lacking.join('; ')}.` : 'I have everything it needs.');
  return lines.join('\n');
}

/** One build, from the first block to the account. */
class Builder {
  constructor({ body, job, cells, replace, plan, left = [] }) {
    this.body = body;
    this.bot = body.need();
    this.job = job;
    this.replace = replace;
    this.world = new World(this.bot);
    this.planKeys = new Set(cells.map((c) => key(c.x, c.y, c.z)));
    this.planColumns = new Set(cells.map((c) => `${c.x},${c.z}`));
    const b = bounds(cells);
    this.box = { x0: b.x0 - 2, x1: b.x1 + 2, z0: b.z0 - 2, z1: b.z1 + 2 };
    this.pending = new Map(plan.toPlace.map((c) => [key(c.x, c.y, c.z), c]));
    this.scaffold = plan.scaffold;
    // Scaffold blocks I placed, by key, each { x, y, z, name }. It starts with
    // what an earlier build that was cut short left standing.
    this.mine = new Map(left);
    this.inside = new Map(); // standing level -> columns closed in by the finished plan
    this.loose = 0; // walks in a row that found no way to a better spot
    this.skipGood = 0;
    this.noWay = new Set(); // spots a walk could not reach, for the layer in noWayLayer
    this.noWayLayer = null;
    this.note = null; // what cut the work short, if anything did
    this.stats = {
      toPlace: plan.toPlace.length, placed: [], already: plan.right.length, dug: 0,
      failed: plan.occupied.map((o) => ({ x: o.x, y: o.y, z: o.z, reason: o.reason })),
      scaffold: plan.scaffold ?? this.mine.values().next().value?.name ?? 'scaffold',
      scaffoldPlaced: 0, scaffoldBefore: this.mine.size, scaffoldRemoved: 0, scaffoldLeft: [], stand: null, inside: false,
    };
  }

  /** With MINECRAFT_MCPL_TRACE set, the steps go to the log with their times. */
  trace(text) {
    if (process.env.MINECRAFT_MCPL_TRACE) this.body.log(`build +${((Date.now() - this.job.startedAt) / 1000).toFixed(1)}s ${text}`);
  }

  check() {
    if (this.job.cancelled) { const e = new Error('cancelled'); e.name = 'PathStopped'; throw e; }
    if (!this.body.inWorld || this.body.bot !== this.bot) throw new Error('I am no longer in the world.');
  }

  block(c) { return this.bot.blockAt(new Vec3(c.x, c.y, c.z), false); }

  insideAt(x, level, z) {
    if (!this.inside.has(level)) {
      const blocked = (bx, by, bz) => this.planKeys.has(key(bx, by, bz)) || this.world.solid(bx, by, bz);
      this.inside.set(level, enclosedColumns(level, blocked, this.box));
    }
    return this.inside.get(level).has(`${x},${z}`);
  }

  canWork(cell, digging) {
    const p = this.bot.entity.position;
    if (Math.hypot(cell.x + 0.5 - p.x, cell.y + 0.5 - (p.y + EYE), cell.z + 0.5 - p.z) > REACH) return false;
    if (touches(p, cell)) return false;
    return !(digging && standsOn(p, cell));
  }

  // -------------------------------------------------------------- moving

  async walk(goal, far = 8) {
    this.check();
    const bot = this.bot;
    if (goal.isEnd(bot.entity.position.floored())) return true;
    // Every walk here is short. Left to itself the pathfinder searches the
    // whole loaded world for ten seconds before it admits that a spot (the
    // top of the wall I am building, say) cannot be walked to; a limit on the
    // detour makes that answer come at once.
    const pf = bot.pathfinder;
    const keep = { think: pf.thinkTimeout, radius: pf.searchRadius };
    pf.thinkTimeout = 3000;
    pf.searchRadius = 48;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), 12_000 + far * 1500); });
    try {
      const how = await Promise.race([pf.goto(goal).then(() => 'there', () => 'failed'), late]);
      if (how === 'late') { try { pf.setGoal(null); } catch { /* no goal */ } }
    } finally {
      clearTimeout(timer);
      pf.thinkTimeout = keep.think;
      pf.searchRadius = keep.radius;
    }
    this.check();
    await until(() => bot.entity.onGround, 800);
    // The pathfinder also settles when it found no way: being there is the only proof.
    return goal.isEnd(bot.entity.position.floored());
  }

  /** Step to the middle of the block I stand on, slowly, so that I overlap no neighbour. */
  async centre() {
    const bot = this.bot;
    const p = bot.entity.position;
    const tx = Math.floor(p.x) + 0.5;
    const tz = Math.floor(p.z) + 0.5;
    const off = () => Math.hypot(tx - bot.entity.position.x, tz - bot.entity.position.z);
    if (off() <= 0.12) return;
    try {
      await bot.lookAt(new Vec3(tx, p.y + EYE, tz), true);
      bot.setControlState('sneak', true);
      bot.setControlState('forward', true);
      await until(() => off() <= 0.1, 1500);
    } finally {
      bot.setControlState('forward', false);
      bot.setControlState('sneak', false);
    }
    await sleep(150);
  }

  /** Get to where the cell can be worked on. Returns null, or why not. */
  async approach(cell, digging) {
    this.world.clear();
    // Spots a walk has just failed to reach are not tried again for this layer.
    if (this.noWayLayer !== cell.y) { this.noWayLayer = cell.y; this.noWay.clear(); }
    const open = (s) => !this.noWay.has(key(s.x, s.y, s.z));
    const all = standSpots(cell, this.world);
    if (!all.length) return { code: 'nospot', reason: 'out of reach from anywhere I can stand' };
    const spots = all.filter(open);
    if (!spots.length) return { code: 'nowalk', reason: 'I could not get within reach of it' };
    const me = this.bot.entity.position;
    const near = (a, b) => Math.hypot(a.x + 0.5 - me.x, a.z + 0.5 - me.z, a.y - me.y) - Math.hypot(b.x + 0.5 - me.x, b.z + 0.5 - me.z, b.y - me.y);
    spots.sort(near);
    // Better spots first: not in a cell that still has to be filled, not where the walls will close.
    const good = spots.filter((s) => !this.pending.has(key(s.x, s.y, s.z)) && !this.pending.has(key(s.x, s.y + 1, s.z)) && !this.insideAt(s.x, s.y, s.z));
    // (After two walks in a row that found no way to a better spot, the next few cells skip that try.)
    // Of each kind, first the spots that serve the most cells of this layer.
    const layer = [...this.pending.values()];
    const tries = [];
    const add = (set, kind) => {
      const top = bestSpots(set, cell, layer);
      if (top.length < set.length) tries.push({ set: top, kind });
      tries.push({ set, kind });
    };
    if (this.skipGood > 0) this.skipGood--;
    else if (good.length) add(good, 'good');
    if (!tries.length) add(spots, 'any');
    else if (good.length < spots.length) tries.push({ set: spots, kind: 'any' });
    const far = Math.hypot(cell.x - me.x, cell.z - me.z);
    let there = false;
    for (const [i, t] of tries.entries()) {
      const t0 = Date.now();
      const set = t.set.filter(open);
      if (!set.length) continue;
      there = await this.walk(new SpotGoal(set), far);
      if (!there) for (const s of set) this.noWay.add(key(s.x, s.y, s.z));
      this.trace(`walk for ${cell.x} ${cell.y} ${cell.z}: ${set.length} ${t.kind} spots, ${there ? 'there' : 'no way'} in ${Date.now() - t0} ms, at ${xyz(this.bot.entity.position)}`);
      if (t.kind === 'good' && (there || tries[i + 1]?.kind !== 'good')) {
        this.loose = there ? 0 : this.loose + 1;
        if (this.loose >= 2) { this.loose = 0; this.skipGood = 6; }
      }
      if (there) break;
    }
    if (!there) return { code: 'nowalk', reason: 'I could not get within reach of it' };
    if (touches(this.bot.entity.position, cell, 0.12)) await this.centre();
    if (!this.canWork(cell, digging)) return { code: 'nowalk', reason: 'I could not get within reach of it' };
    return null;
  }

  // ------------------------------------------------------------- one cell

  /** The item in my hand. Returns null, or why not. */
  async hold(name) {
    const bot = this.bot;
    if (bot.heldItem?.name === name) return null;
    for (let n = 0; n < 2; n++) {
      const item = this.body.carried(name)[0];
      if (!item) return `I ran out of ${name}`;
      try {
        await bot.equip(item, 'hand');
        await sleep(120);
        if (bot.heldItem?.name === name) return null;
      } catch (e) {
        if (this.job.cancelled) this.check();
      }
      await sleep(250);
    }
    return `I could not get ${name} into my hand`;
  }

  reference(cell) {
    for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const b = this.bot.blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz));
      if (b && b.boundingBox === 'block' && !REPLACEABLE.test(b.name)) return { block: b, face: new Vec3(-dx, -dy, -dz) };
    }
    return null;
  }

  async digOut(pos, label) {
    const bot = this.bot;
    for (let n = 0; n < 4; n++) {
      this.check();
      const b = this.block(pos);
      if (!b || REPLACEABLE.test(b.name)) return null;
      this.body.busyHands = true;
      try {
        const tool = bot.pathfinder.bestHarvestTool(b);
        if (tool && bot.heldItem?.type !== tool.type) { await bot.equip(tool, 'hand'); await sleep(120); }
        await bot.dig(b, true);
      } catch (e) {
        if (this.job.cancelled) this.check();
      } finally {
        this.body.busyHands = false;
      }
      await sleep(150);
    }
    const b = this.block(pos);
    return b && !REPLACEABLE.test(b.name) ? `I could not dig out the ${label ?? b.name}` : null;
  }

  occupant(cell) {
    for (const e of Object.values(this.bot.entities)) {
      if (e === this.bot.entity || !e.position || e.name === 'item' || e.type === 'orb') continue;
      const w = (e.width ?? 0.6) / 2;
      const p = e.position;
      if (p.x + w > cell.x && p.x - w < cell.x + 1 && p.z + w > cell.z && p.z - w < cell.z + 1 && p.y + (e.height ?? 1.8) > cell.y && p.y < cell.y + 1) {
        return e.username ?? e.name ?? 'creature';
      }
    }
    return null;
  }

  /**
   * Fill one cell. Returns { done: 'placed' | 'right' }, { fail: reason } for
   * good, or { defer: { code, reason } } when it may still work later (from a
   * pillar, or once a neighbour is there).
   */
  async attempt(cell, mayWalk) {
    this.check();
    const bot = this.bot;
    const there = this.block(cell);
    if (!there) return { fail: 'that spot is no longer loaded' };
    if (isRight(there.name, cell.item)) return { done: 'right' };
    const digging = !REPLACEABLE.test(there.name);
    if (digging && !(this.replace && NATURAL.test(there.name))) return { fail: `occupied by ${there.name}` };
    if (!this.canWork(cell, digging)) {
      if (touches(bot.entity.position, cell, 0.12) && !touches({ x: Math.floor(bot.entity.position.x) + 0.5, y: bot.entity.position.y, z: Math.floor(bot.entity.position.z) + 0.5 }, cell)) await this.centre();
      if (!this.canWork(cell, digging)) {
        if (!mayWalk) return { defer: { code: 'nospot', reason: 'out of reach' } };
        const why = await this.approach(cell, digging);
        if (why) return { defer: why };
      }
    }
    let hole = '';
    if (digging) {
      const why = await this.digOut(cell, there.name);
      if (why) return { fail: why };
      this.stats.dug++;
      hole = `; the ${there.name} that was there is dug out`;
    }
    for (let n = 0; n < 3; n++) {
      this.check();
      const ref = this.reference(cell);
      if (!ref) return { defer: { code: 'nosupport', reason: `nothing to place it against${hole}` } };
      if (touches(bot.entity.position, cell)) return { defer: { code: 'nowalk', reason: `I could not get out of the cell${hole}` } };
      const empty = await this.hold(cell.item);
      if (empty) return { fail: empty };
      const sneak = INTERACTIVE.test(ref.block.name);
      this.body.busyHands = true;
      try {
        if (sneak) { bot.setControlState('sneak', true); await sleep(150); }
        await within(bot.placeBlock(ref.block, ref.face), 6000);
      } catch (e) {
        if (this.job.cancelled) this.check();
      } finally {
        if (sneak) bot.setControlState('sneak', false);
        this.body.busyHands = false;
      }
      await sleep(120);
      if (isRight(this.block(cell)?.name, cell.item)) return { done: 'placed' };
      await sleep(300);
      if (isRight(this.block(cell)?.name, cell.item)) return { done: 'placed' };
    }
    const who = this.occupant(cell);
    return { fail: `${who ? `a ${who} is standing there` : `the block did not appear (${this.block(cell)?.name ?? 'nothing'} is there)`}${hole}` };
  }

  settle(cell, r, high) {
    const k = key(cell.x, cell.y, cell.z);
    if (r.done) {
      this.pending.delete(k);
      high?.delete(k);
      if (r.done === 'placed') this.stats.placed.push(cell.item);
      else this.stats.already++;
    } else if (r.fail) {
      this.pending.delete(k);
      high?.delete(k);
      this.stats.failed.push({ x: cell.x, y: cell.y, z: cell.z, reason: r.fail });
    } else if (high) {
      high.set(k, { cell, ...r.defer });
    }
  }

  // ------------------------------------------------------------ the phases

  /** If I start where the finished plan would close me in, walk out before the first block. */
  async stepOut() {
    const f = this.bot.entity.position.floored();
    this.world.clear();
    if (!this.insideAt(f.x, f.y, f.z)) return;
    const spots = [];
    for (let x = this.box.x0; x <= this.box.x1; x++) {
      for (let z = this.box.z0; z <= this.box.z1; z++) {
        for (let y = f.y - 2; y <= f.y + 2; y++) {
          if (!this.world.solid(x, y - 1, z) || this.world.solid(x, y, z) || this.world.solid(x, y + 1, z)) continue;
          if (this.planKeys.has(key(x, y, z)) || this.planKeys.has(key(x, y + 1, z)) || this.insideAt(x, y, z)) continue;
          spots.push({ x, y, z });
        }
      }
    }
    if (!spots.length) return;
    spots.sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z));
    const out = await this.walk(new SpotGoal(spots), 8);
    this.trace(`I stood where the plan closes in; ${out ? 'walked out to' : 'found no way out from'} ${xyz(this.bot.entity.position)}`);
  }

  /** Everything that can be done standing on the ground (or on what is already built). */
  async fromTheGround(high) {
    const firm = (x, y, z) => this.world.firm(x, y, z);
    let todo = new Map(this.pending);
    let cursor = this.bot.entity.position.floored();
    for (let pass = 0; pass < 4; pass++) {
      const before = this.stats.placed.length;
      for (let n = 0; ; n++) {
        this.check();
        // Reading the world again for every block would be most of the work:
        // a full look every twentieth block and after every walk, and in
        // between only the cell that changed.
        if (n % 20 === 0) this.world.clear();
        const pick = pickNext(todo.values(), firm, cursor, (c) => this.canWork(c, false));
        if (!pick) break;
        const cell = pick.cell;
        todo.delete(key(cell.x, cell.y, cell.z));
        const r = await this.attempt(cell, true);
        this.trace(`${cell.x} ${cell.y} ${cell.z} ${cell.item}: ${r.done ?? r.fail ?? `later (${r.defer.reason})`}`);
        this.world.forget(cell.x, cell.y, cell.z);
        this.world.forget(cell.x, cell.y + 1, cell.z);
        this.settle(cell, r, high);
        if (r.done) cursor = cell;
      }
      for (const [k, cell] of todo) high.set(k, { cell, code: 'nosupport', reason: 'nothing to place it against' });
      if (this.stats.placed.length === before) break;
      // What was built may now carry me, or give a neighbour something to hold on to.
      this.world.clear();
      todo = new Map();
      for (const [k, h] of high) {
        if (h.code === 'nowalk') continue;
        if (supportOf(h.cell, firm) && standSpots(h.cell, this.world).length) todo.set(k, h.cell);
      }
      if (!todo.size) break;
      for (const k of todo.keys()) high.delete(k);
    }
  }

  /** From here, without a step: every waiting cell in reach that has something to be placed against, lowest first. */
  async fromHere(high) {
    const firm = (x, y, z) => this.world.firm(x, y, z);
    const passed = new Set();
    for (;;) {
      this.check();
      this.world.clear();
      const ready = [...high.entries()].filter(([k, h]) => !passed.has(k) && this.canWork(h.cell, false)).map(([, h]) => h.cell);
      const pick = pickNext(ready, firm, this.bot.entity.position.floored());
      if (!pick) return;
      const r = await this.attempt(pick.cell, false);
      if (r.defer) { passed.add(key(pick.cell.x, pick.cell.y, pick.cell.z)); continue; }
      this.settle(pick.cell, r, high);
    }
  }

  /** One block higher: jump, and put a scaffold block where the feet were. Returns null, or why not. */
  async pillarUp() {
    const bot = this.bot;
    for (let n = 0; n < 3; n++) {
      this.check();
      const empty = await this.hold(this.scaffold);
      if (empty) return `${empty} to climb on`;
      await this.centre();
      const p0 = bot.entity.position.clone();
      const feet = p0.floored();
      const under = bot.blockAt(feet.offset(0, -1, 0));
      if (!under || under.boundingBox !== 'block') return 'I lost my footing on the pillar';
      const over = bot.blockAt(feet.offset(0, 2, 0), false);
      if (over && over.boundingBox === 'block') return `${over.name} is over my head on the pillar`;
      this.mine.set(key(feet.x, feet.y, feet.z), { x: feet.x, y: feet.y, z: feet.z, name: this.scaffold });
      this.body.busyHands = true;
      try {
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.setControlState('jump', true);
        const rose = await until(() => bot.entity.position.y >= p0.y + 1.05, 1500);
        if (rose) await within(bot.placeBlock(under, new Vec3(0, 1, 0)), 3000);
      } catch (e) {
        if (this.job.cancelled) this.check();
      } finally {
        bot.setControlState('jump', false);
        this.body.busyHands = false;
      }
      await sleep(450);
      await until(() => bot.entity.onGround, 800);
      const now = bot.blockAt(feet, false);
      if (now?.name === this.scaffold) {
        this.stats.scaffoldPlaced++;
        if (bot.entity.position.y >= p0.y + 0.9) return null;
        return 'I fell off my pillar';
      }
      // Not there now; the spot stays on my list in case the block shows up late.
    }
    return 'the pillar block would not stay under me';
  }

  /** Dig my own pillar out from under me, down to what was there before. */
  async pillarDown() {
    const bot = this.bot;
    for (let n = 0; n < MAX_PILLAR + 4; n++) {
      this.check();
      const feet = bot.entity.position.floored();
      const k = key(feet.x, feet.y - 1, feet.z);
      if (!this.mine.has(k)) return;
      const pos = this.mine.get(k);
      if (this.block(pos)?.name !== pos.name) return; // not what I put there
      await this.centre();
      const y0 = bot.entity.position.y;
      if (await this.digOut(pos, 'pillar')) return;
      this.mine.delete(k);
      this.stats.scaffoldRemoved++;
      await until(() => bot.entity.position.y <= y0 - 0.9 && bot.entity.onGround, 1500);
      await sleep(250); // the dropped block comes back into the inventory here
    }
  }

  /** What is too high: from pillars of my own, one site after another. */
  async fromPillars(high) {
    const bot = this.bot;
    if (!high.size) return;
    if (!this.scaffold) return;
    const bad = new Set();
    const firm = (x, y, z) => this.world.firm(x, y, z);
    let barren = 0;
    for (let round = 0; round < 16 && high.size && barren < 3; round++) {
      this.check();
      this.world.clear();
      // No climbing for a cell that floats: it would have nothing to be placed against up there either.
      const hold = anchored([...this.pending.values()], firm);
      const waiting = [...high.values()].map((h) => h.cell).filter((c) => hold.has(key(c.x, c.y, c.z)));
      const sites = pillarSites(waiting, this.world, {
        isPlanColumn: (x, z) => this.planColumns.has(`${x},${z}`),
        skip: (x, z) => bad.has(`${x},${z}`),
        enclosed: (x, y, z) => this.insideAt(x, y, z),
        from: bot.entity.position,
      });
      const site = sites[0];
      if (!site) break;
      const siteKey = `${site.x},${site.z}`;
      const far = Math.hypot(site.x - bot.entity.position.x, site.z - bot.entity.position.z);
      const reached = await this.walk(new goals.GoalBlock(site.x, site.base, site.z), far);
      this.trace(`pillar at ${site.x} ${site.base} ${site.z} for ${site.serves.length} of ${high.size} cells${site.inside ? ', inside' : ''}: ${reached ? 'there' : 'no way there'}`);
      if (!reached) { bad.add(siteKey); continue; }
      const before = this.stats.placed.length;
      let why = null;
      for (let up = 0; ; up++) {
        await this.centre();
        await this.fromHere(high);
        const eyeY = bot.entity.position.y + EYE;
        const mine = [...high.values()].map((h) => h.cell).filter((c) => hold.has(key(c.x, c.y, c.z)) && Math.hypot(c.x - site.x, c.z - site.z) <= PILLAR_SPAN);
        // Higher only helps for what is above my eyes and still out of reach.
        if (!mine.some((c) => c.y + 0.5 > eyeY && !this.canWork(c, false))) break;
        if (up >= MAX_PILLAR) { why = `a pillar of ${MAX_PILLAR} was not enough`; break; }
        why = await this.pillarUp();
        if (why) break;
      }
      if (why) {
        for (const h of high.values()) if (Math.hypot(h.cell.x - site.x, h.cell.z - site.z) <= PILLAR_SPAN) h.pillar = `out of reach: ${why}`;
      }
      this.trace(`pillar: placed ${this.stats.placed.length - before} from it${why ? `, stopped (${why})` : ''}; coming down from ${xyz(bot.entity.position)}`);
      await this.pillarDown();
      this.trace(`down at ${xyz(bot.entity.position)}`);
      // A site that gave nothing is not tried again.
      if (this.stats.placed.length === before) { bad.add(siteKey); barren++; } else { barren = 0; }
    }
  }

  /** Whatever pillar block is still standing: take it down from wherever it can be reached. */
  async clearScaffold() {
    const left = [...this.mine.values()].sort((a, b) => b.y - a.y);
    for (const pos of left) {
      this.check();
      const k = key(pos.x, pos.y, pos.z);
      const b = this.block(pos);
      if (!b || b.name !== pos.name) { this.mine.delete(k); continue; }
      if (standsOn(this.bot.entity.position, pos)) { await this.pillarDown(); }
      if (!this.mine.has(k)) continue;
      if (!this.canWork(pos, true)) {
        this.world.clear();
        const spots = standSpots(pos, this.world);
        if (spots.length) await this.walk(new SpotGoal(spots), 8);
      }
      if (this.canWork(pos, true) && !(await this.digOut(pos, 'pillar'))) {
        this.mine.delete(k);
        this.stats.scaffoldRemoved++;
      }
    }
  }

  /** The scaffold blocks of mine that are still standing, read from the world. */
  standing() {
    return [...this.mine.values()].filter((p) => this.block(p)?.name === p.name);
  }

  whereIAm() {
    const p = this.bot.entity.position;
    this.stats.stand = xyz(p);
    const f = p.floored();
    this.world.clear();
    const inBox = f.x >= this.box.x0 && f.x <= this.box.x1 && f.z >= this.box.z0 && f.z <= this.box.z1;
    this.stats.inside = inBox && enclosedColumns(f.y, (x, y, z) => this.world.solid(x, y, z), this.box).has(`${f.x},${f.z}`);
  }

  /** A failure of my own must not leave a pillar standing: note it and go on to the clearing up. */
  async guarded(step) {
    try {
      await step();
    } catch (e) {
      if (this.job.cancelled || !this.body.inWorld || this.body.bot !== this.bot) throw e;
      this.note ??= String(e?.message ?? e);
    }
  }

  async run() {
    const high = new Map(); // cells waiting for a pillar or a neighbour: key -> { cell, code, reason }
    await this.guarded(async () => {
      if (this.mine.size) await this.pillarDown(); // still up on a pillar from a build that was cut short
      await this.stepOut();
      await this.fromTheGround(high);
      if (high.size) await this.fromPillars(high);
    });
    await this.guarded(() => this.clearScaffold());
    this.stats.scaffoldLeft = this.standing();
    for (const h of high.values()) {
      const reason = h.pillar ?? (h.code === 'nospot'
        ? (this.scaffold ? 'too high, and I found no place for a pillar that reaches it' : 'too high, and I carry nothing to climb on')
        : `${h.reason}${h.code === 'nowalk' && !this.scaffold ? ', and I carry nothing to climb on' : ''}`);
      this.pending.delete(key(h.cell.x, h.cell.y, h.cell.z));
      this.stats.failed.push({ x: h.cell.x, y: h.cell.y, z: h.cell.z, reason });
    }
    for (const c of this.pending.values()) this.stats.failed.push({ x: c.x, y: c.y, z: c.z, reason: 'not reached before the work broke off' });
    this.whereIAm();
    return `${this.note ? `The work broke off (${this.note}). ` : ''}${account(this.stats)}`;
  }

  /** What to say when the work was stopped from outside. */
  interrupted() {
    this.stats.scaffoldLeft = this.standing();
    const p = this.bot.entity?.position;
    this.stats.stand = p ? xyz(p) : null;
    return `${account(this.stats)} Not done: ${this.pending.size}.${this.stats.scaffoldLeft.length ? ' My next build takes that scaffolding down when it ends.' : ''}`;
  }
}

const position = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };

export function makeBuildTool({ body, settle }) {
  let left = []; // my scaffold blocks that a build which was cut short left standing: [key, { x, y, z, name }]
  return {
    name: 'build',
    description: 'Build from a plan, bottom layer first, with exactly the items named. Shapes: floor, walls, box, line (from, to), ring (centre, radius, height), blocks (at), and clear (from, to), which takes cells out of the plan again for door and window gaps. Later shapes override earlier ones. If I lack any material I refuse before placing anything. What is in the way is never broken, except natural terrain with replace. For what is too high I climb on my own dirt or cobblestone and take it down afterwards.',
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'array',
          description: 'The shapes, in order.',
          items: {
            type: 'object',
            properties: {
              shape: { type: 'string', enum: ['floor', 'walls', 'box', 'ring', 'line', 'blocks', 'clear'] },
              item: { type: 'string', description: 'The block to use, for example oak_planks. Not for clear.' },
              from: { ...position, description: '[x, y, z] of one corner or end.' },
              to: { ...position, description: '[x, y, z] of the other.' },
              centre: { ...position, description: 'Ring: [x, y, z] of the middle of its lowest level.' },
              radius: { type: 'number', description: 'Ring: 2 is a 5x5 outline without corners.' },
              height: { type: 'number', description: 'Ring: levels, default 1.' },
              at: { type: 'array', items: position, description: 'Blocks: the cells, each [x, y, z].' },
            },
            required: ['shape'],
          },
        },
        replace: { type: 'boolean', description: 'Dig out natural terrain that is in a cell and put the block there (a floor set into the ground). Default false.' },
        dry_run: { type: 'boolean', description: 'Only report: cells, what is already right, the cost, what I lack.' },
      },
      required: ['plan'],
      additionalProperties: false,
    },
    async run(a) {
      body.need();
      const cells = planCells(a.plan);
      if (!cells.length) throw new Error('The plan has no cells left after clearing.');
      const replace = !!a.replace;
      const plan = survey(body, cells, replace);
      if (a.dry_run) return `${surveyText(plan)}\nDry run: nothing was placed.`;
      if (plan.lacking.length) throw new Error(`I will not start, and nothing was placed. I lack: ${plan.lacking.join('; ')}.`);
      if (!plan.toPlace.length) {
        return `Nothing to place: ${plan.right.length} of ${plural(cells.length, 'cell')} are already right${plan.occupied.length ? `, and ${plan.occupied.length} are in the way and left alone: ${cellList(plan.occupied)}` : ''}.`;
      }
      const label = `build ${plural(plan.toPlace.length, 'block')} (${[...plan.need.entries()].map(([n, c]) => `${n} x${c}`).join(', ')})`;
      const job = body.startJob(label, async (j) => {
        const builder = new Builder({ body, job: j, cells, replace, plan, left });
        let text;
        try {
          text = await builder.run();
        } catch (e) {
          // A stopped job says nothing by itself; what was done still has to be told.
          if (j.cancelled && body.inWorld) body.events.add('job', `Stopped: ${label}. ${builder.interrupted()}`);
          throw e;
        } finally {
          body.busyHands = false;
          // Scaffolding that still stands is remembered: the next build takes it down.
          left = body.inWorld && body.bot === builder.bot ? builder.standing().map((p) => [key(p.x, p.y, p.z), p]) : [...builder.mine.entries()];
        }
        // Anything short of the whole plan is told as "could not finish".
        if (builder.note || builder.stats.failed.length || builder.stats.scaffoldLeft.length) throw new Error(text);
        return text;
      }, { kind: 'hands' });
      return settle(job, 10_000);
    },
  };
}
