// Wings: building a blueprint while flying, in creative mode.
//
// The hands in src/build.js walk, climb their own scaffolding and carry every
// item: that is how a survival player builds, and it is hopeless for a tower
// seventy blocks high standing in the sea. A creative player hovers, takes
// blocks out of the air and lays a layer in seconds. This is that player.
//
// What it shares with the walking hands is everything about the block
// itself: which neighbour to click, where on the face and where to look so
// that a stair comes out facing east (`placing`, `openWays`, `wayFor`), how a
// door gets its hinge, and the reading back at the end (`checkBlueprint`).
// What differs is how the body gets within reach, and what it may assume:
//
// - It hovers. The body's own physics is switched off for the flight and the
//   body moves by saying where it is, a few blocks at a time. The server
//   takes that from a creative player as long as each place it arrives at is
//   free; it does not ask what lies between two places. So a room that the
//   finished walls have closed can still be worked in: one step takes the
//   body through the wall.
// - The server checks reach, not line of sight. So the body hovers above the
//   layer it is laying and clicks faces it could not see, bottom layer
//   first, in a sweep of tiles so that it flies little.
// - Items come from the creative inventory, into the hotbar, as needed.
// - A cell with no neighbour to click yet waits. Most get one from the next
//   layer (a lantern under a ceiling, a chain from the link above it); what
//   is still waiting when the top is laid is done then, from wherever it can
//   be reached. When nothing else is left, a cell that may have one gets a
//   temporary block, which is taken away again at once. Doors go in last.
// - A creature in a cell (the sea is full of fish) is waited for, a few
//   seconds. A cell it will not leave is reported with its name.
//
// In the sea:
// - A cell that lies in water is placed; the block takes the water's place.
//   Water is never something to dig. Kelp is broken first, because the game
//   will not place a block into it.
// - A cell that is buried (natural ground there, and natural ground above it
//   too) is skipped and counted: a pier drawn down to the deepest part of the
//   sea bed is not dug into the shore where the bed is higher. On a later
//   run the pier's own stone above it counts like the ground that was there.
// - A cell at the surface of natural ground is replaced only with `replace`.
// - Cells the plan leaves out are never touched.
//
// It breaks nothing but natural terrain, its own temporary blocks, and blocks
// this same run placed and got wrong.
//
// The first part of the file is pure (the buried rule, the order of work,
// where to hover) and is what test/wings.test.js covers. The rest flies.

import makeItem from 'prismarine-item';
import { Vec3, NATURAL, REPLACEABLE, SCAFFOLD } from './body.js';
import { xyz } from './look.js';
import {
  blueprintCells, openWays, propSpot, supportPlan, hingeHelp, checkBlueprint, checkText, cellList, bounds, eyeDistance,
  natural, AIRLIKE, INTERACTIVE, OPENED_BY_HAND, cellRight, written, extrasOf, liveSupport, besideAt, wayFor, lacks, occupantOf,
} from './build.js';

/**
 * How far the hands reach in flight, from the eyes to the middle of the cell.
 * The server lets a creative player click a block whose nearest point is
 * within 6 of the eyes (measured on Paper 1.21.11: 5.6 works, 6.1 does not),
 * and the block that gets clicked is a neighbour of the cell, so at most half
 * a block further than the cell's middle.
 */
export const FLY_REACH = 5;
/** A layer is laid in square tiles this wide: all of one is in reach from a hover over its middle. */
export const TILE = 7;
// How far the body moves in one step. The server takes up to 10 blocks from one position to the
// next, but it adds up the steps that reach it within one of its ticks and allows them the root
// of 100 times their number: two steps of 8 are "moved too quickly", any number of steps of 5 is not.
const HOP = 5;
// Paper drops clicks that come too fast: the first of a burst and 8 more within 300 ms are taken
// (spam-limiter.incoming-packet-threshold), the rest are lost without a word. So: 9, then the
// rest of the 300 ms and a little more, since my clock and the server's do not start together.
const CLICKS = 9;
const WINDOW = 335;
const TRIES = 3; // clicks on one cell that came to nothing, before it is left for the end
const LAST_TRIES = 6; // and at the end
const MAX_DIGS = LAST_TRIES + 4; // digs at one cell (the ground once, then my own block each time it came out wrong) before I say it will not go
const PATIENCE = 8; // looks at a cell with a fish in it, for every try it would get: a few seconds of waiting for it to swim on
const LINGER = 350; // between two such looks
const CAN_DO = new Set(['ready', 'dig', 'blocked']); // states of a cell that are worth flying to it for
const SIX = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
// What the sea is made of. A block placed there takes its place.
const SEA = /^(water|bubble_column|seagrass|tall_seagrass|kelp|kelp_plant)$/;
// Of that, what a click cannot replace: it is broken first.
const SEA_PLANT = /^(kelp|kelp_plant)$/;
// And what is never broken at all.
const WATER = /^(water|bubble_column)$/;
// Natural, and solid, and still not ground one could be buried in.
const NOT_GROUND = /_leaves$|^(snow|ice|vine)$/;
// Their collision box is a block and a half high: a body hovering right above one is in its way.
const TALL = /_wall$|_fence$|_fence_gate$/;
// A temporary block is one of these, the first the plan itself does not use.
const TEMPORARY = [...SCAFFOLD, 'netherrack', 'oak_planks', 'glass'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (x, y, z) => `${x},${y},${z}`;
const keyOf = (c) => key(c.x, c.y, c.z);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ------------------------------------------------------------ the buried rule

/** Natural ground: earth, stone, sand. `v` is what the world has in a cell, as { name, solid }. */
export function isGround(v) {
  return !!v && !!v.solid && NATURAL.test(v.name ?? '') && !NOT_GROUND.test(v.name);
}

/**
 * A cell is buried when it holds natural ground and so does the cell above
 * it. `abovePlanned` says the cell above already holds what the plan wants
 * there, which counts the same: the pier that was built over this cell an
 * hour ago stands where the sea bed's top was, and must not make the next
 * run dig one deeper.
 */
export function buried(here, above, abovePlanned = false) {
  return isGround(here) && (abovePlanned || isGround(above));
}

/**
 * Under the ground: somewhere straight above the cell there is natural
 * ground. That is the roof of a cave. A pier drawn down to the deepest sea
 * bed passes through caves under a shore; nobody can see into one and nobody
 * can get to it without digging, so its air, its water and its floor are
 * left like the ground around them. (The first real build found one under an
 * island, and spent its time looking for a way in until the server gave up
 * on it.) `column(dy)` gives what the world has dy cells above, as
 * { name, solid }. Whoever asks must leave the plan's own blocks out of it:
 * a wall of andesite over a doorway is not the ground.
 */
export function underGround(column, reach = 48) {
  for (let dy = 1; dy <= reach; dy++) {
    const v = column(dy);
    if (!v || v.name === null || v.name === undefined) return false;
    if (isGround(v)) return true;
  }
  return false;
}

/**
 * What becomes of one cell of the plan, given the world as it is:
 *   { is: 'right' }                      it already holds what the plan wants
 *   { is: 'place', dig, half }           to be placed; `dig`: after breaking natural ground or kelp; `half`: one slab of two is there
 *   { is: 'buried' }                     in the ground, and left
 *   { is: 'empty' } / { is: 'clear' }    a cell the plan wants empty: it is, or natural ground is dug out of it
 *   { is: 'part' }                       the other half of a door or a bed: it comes with the first
 *   { is: 'occupied', reason }           something is in the way and stays
 *   { is: 'unseen' }                     not loaded
 * world(x, y, z) gives { name, solid } (name null: not loaded). right(cell, there) says a cell holds what is
 * planned, planned(x, y, z) that the plan's cell at a place does.
 */
export function fate(cell, world, { replace = false, right = () => false, planned = () => false } = {}) {
  const here = world(cell.x, cell.y, cell.z);
  if (!here || here.name === null || here.name === undefined) return { is: 'unseen' };
  const name = here.name;
  const hint = natural(name) && !replace ? ', natural terrain: replace would dig it out' : '';
  if (cell.air) {
    if (AIRLIKE.test(name)) return { is: 'empty' };
    if (SEA.test(name)) return { is: 'occupied', reason: `the plan wants it empty, and it lies in the water (${name}): I do not bail the sea out` };
    if (replace && natural(name)) return { is: 'clear' };
    return { is: 'occupied', reason: `the plan wants it empty, and ${name} is there${hint}` };
  }
  if (cell.how?.reason) return { is: 'occupied', reason: cell.how.reason };
  if (cell.how?.partOf) return { is: 'part' };
  if (right(cell, here)) return { is: 'right' };
  // One slab of a double is no obstacle: the second completes it.
  const half = cell.how?.clicks === 2 && name === cell.how.name;
  let dig = false;
  // Is there a roof of natural ground over this cell? (What the plan itself has built above it is not ground.)
  const roofed = () => underGround((dy) => (planned(cell.x, cell.y + dy, cell.z) ? { name: 'of the plan', solid: true } : world(cell.x, cell.y + dy, cell.z)));
  if (!here.solid && roofed()) return { is: 'buried' };
  if (!REPLACEABLE.test(name) && !half) {
    if (SEA_PLANT.test(name)) dig = true;
    else if (natural(name)) {
      if (buried(here, world(cell.x, cell.y + 1, cell.z), planned(cell.x, cell.y + 1, cell.z)) || (isGround(here) && roofed())) return { is: 'buried' };
      if (!replace) return { is: 'occupied', reason: `occupied by ${name}${hint}` };
      dig = true;
    } else {
      return { is: 'occupied', reason: name === cell.how?.name ? `occupied by ${here.spec ?? name}, which is turned another way and was not placed by this build` : `occupied by ${name}` };
    }
  }
  for (const [dx, dy, dz] of cell.how?.extra ?? []) {
    const other = world(cell.x + dx, cell.y + dy, cell.z + dz);
    const there = other?.name ?? null;
    if (there === null || (!REPLACEABLE.test(there) && !SEA_PLANT.test(there) && !(replace && natural(there)))) {
      return { is: 'occupied', reason: `its other half at ${cell.x + dx} ${cell.y + dy} ${cell.z + dz} is occupied by ${there ?? 'what I cannot see'}${there && natural(there) && !replace ? ', natural terrain: replace would dig it out' : ''}` };
    }
  }
  return { is: 'place', dig, half };
}

// -------------------------------------------------------------- order of work

/**
 * The cells of one layer in the order of a sweep: tile by tile, the rows of
 * tiles walked back and forth, so that the next tile is always next door.
 */
export function sweep(cells, tile = TILE) {
  const t = (n) => Math.floor(n / tile);
  return [...cells].sort((a, b) => {
    const za = t(a.z), zb = t(b.z);
    if (za !== zb) return za - zb;
    const xa = t(a.x), xb = t(b.x);
    if (xa !== xb) return ((za % 2) + 2) % 2 === 0 ? xa - xb : xb - xa;
    return a.z - b.z || a.x - b.x;
  });
}

/** The same sweep, cut into its tiles: [[cell, ...], ...]. */
export function tiles(cells, tile = TILE) {
  const out = [];
  let last = null;
  for (const c of sweep(cells, tile)) {
    const id = `${Math.floor(c.x / tile)},${Math.floor(c.z / tile)}`;
    if (id !== last) { out.push([]); last = id; }
    out[out.length - 1].push(c);
  }
  return out;
}

/**
 * The whole order, as if every placement succeeds: the lowest layer first,
 * each layer in a sweep that starts at whichever of its ends is nearer to
 * where the last one stopped, and what goes in late (doors) after all the rest.
 */
export function workOrder(cells, tile = TILE) {
  const out = [];
  const lay = (set) => {
    for (const y of [...new Set(set.map((c) => c.y))].sort((a, b) => a - b)) {
      const layer = sweep(set.filter((c) => c.y === y), tile);
      const from = out[out.length - 1];
      const far = (c) => Math.hypot(c.x - from.x, c.z - from.z);
      if (from && far(layer[layer.length - 1]) < far(layer[0])) layer.reverse();
      out.push(...layer);
    }
  };
  lay(cells.filter((c) => !c.how?.late));
  lay(cells.filter((c) => c.how?.late));
  return out;
}

// ------------------------------------------------------------- where to hover

/**
 * The body hovering upright in the middle of `spot` (the cell of its feet)
 * is where a block for this cell would have to appear: it fills its own cell
 * and the one above, and stands in the upper half of a fence or a wall
 * placed right under it.
 */
export function inTheWay(spot, cell) {
  if (cell.x !== spot.x || cell.z !== spot.z) return false;
  const low = TALL.test(cell.how?.name ?? cell.item ?? '') ? spot.y - 1 : spot.y;
  return cell.y >= low && cell.y <= spot.y + 1;
}

/**
 * Where to hover to place `seed`: the cell of the feet, { x, y, z }, or null.
 * Of the free places within reach of the seed, the one from which the most
 * of `cells` can be done as well; then the lowest that is allowed, then the
 * nearest to `from`. free(x, y, z) says a body can be there. With `minY` the
 * feet are at that height or up to two above it (over the layer being laid);
 * without, anywhere around the seed, under it too.
 */
export function hoverSpot(seed, cells, free, { reach = FLY_REACH, minY = null, from = null, span = 4 } = {}) {
  const lo = minY ?? seed.y - 4;
  const hi = minY === null ? seed.y + 3 : minY + 2;
  const wish = minY ?? seed.y + 1;
  let best = null;
  for (let y = lo; y <= hi; y++) {
    for (let x = seed.x - span; x <= seed.x + span; x++) {
      for (let z = seed.z - span; z <= seed.z + span; z++) {
        const s = { x, y, z };
        if (eyeDistance(s, seed) > reach || inTheWay(s, seed) || !free(x, y, z)) continue;
        let n = 0;
        for (const c of cells) if (eyeDistance(s, c) <= reach && !inTheWay(s, c)) n++;
        const off = Math.abs(y - wish);
        const far = from ? Math.hypot(x - from.x, y - from.y, z - from.z) : 0;
        if (!best || n > best.n || (n === best.n && (off < best.off || (off === best.off && far < best.far)))) best = { s, n, off, far };
      }
    }
  }
  return best ? best.s : null;
}

/**
 * A way from one cell to another in steps: [{ x, y, z }, ...], each the cell
 * of the feet, the last one the goal; null when there is none, undefined
 * when the box to look in ({ x0, x1, y0, y1, z0, z1 }) is too big to work it
 * out step by step. A step goes along one axis, at most `hop` cells, and ends
 * where a body can be (free(x, y, z)). What lies between its two ends does
 * not matter: the server asks of a creative player only that it arrives
 * somewhere free (tried on Paper 1.21.11: through a wall, through a floor).
 * So a room that the finished walls have closed is still a place to work
 * in. The fewest steps win.
 */
export function steps(from, goal, free, within, hop = HOP) {
  const { x0, x1, y0, y1, z0, z1 } = within;
  const [nx, ny, nz] = [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1];
  if (nx * ny * nz > 4e6) return undefined;
  const inside = (c) => c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1 && c.z >= z0 && c.z <= z1;
  if (!inside(from) || !inside(goal)) return null;
  const index = (x, y, z) => ((y - y0) * nz + (z - z0)) * nx + (x - x0);
  const cell = (i) => ({ x: i % nx + x0, y: Math.floor(i / (nx * nz)) + y0, z: Math.floor(i / nx) % nz + z0 });
  const known = new Int8Array(nx * ny * nz); // 0: not looked at, 1: a body can be there, 2: not
  const prev = new Int32Array(nx * ny * nz).fill(-1);
  const queue = new Int32Array(nx * ny * nz);
  const start = index(from.x, from.y, from.z);
  const end = index(goal.x, goal.y, goal.z);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail && prev[end] === -1) {
    const cur = queue[head++];
    const c = cell(cur);
    for (const [dx, dy, dz] of SIX) {
      for (let s = 1; s <= hop; s++) {
        const [x, y, z] = [c.x + dx * s, c.y + dy * s, c.z + dz * s];
        if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) break;
        const i = index(x, y, z);
        if (prev[i] !== -1) continue;
        if (!known[i]) known[i] = free(x, y, z) ? 1 : 2;
        if (known[i] !== 1) continue;
        prev[i] = cur;
        queue[tail++] = i;
      }
    }
  }
  if (prev[end] === -1) return null;
  const path = [];
  for (let i = end; i !== start; i = prev[i]) path.push(cell(i));
  return path.reverse();
}

/** The account at the end, from the counts. */
export function account(s) {
  const parts = [];
  const placed = s.placed.length;
  const kinds = new Map();
  for (const n of s.placed) kinds.set(n, (kinds.get(n) ?? 0) + 1);
  const most = [...kinds.entries()].sort((a, b) => b[1] - a[1]);
  const tally = most.slice(0, 8).map(([n, c]) => `${n} x${c}`).join(', ') + (most.length > 8 ? `, and ${most.length - 8} other kinds` : '');
  const rate = s.seconds > 0 && placed ? `, flying, in ${Math.round(s.seconds)} s: ${(placed / s.seconds).toFixed(1)} blocks a second` : '';
  parts.push(`Placed ${placed} of ${s.toPlace}${placed ? ` (${tally})${rate}` : ''}${s.dug ? `, after digging out ${plural(s.dug, 'block')} of natural ground and kelp` : ''}.`);
  if (s.redone) parts.push(`${s.redone === 1 ? 'Once' : `${s.redone} times`} a block of mine came out another way than planned; I took it back and tried again.`);
  if (s.cleared) parts.push(`Dug out ${plural(s.cleared, 'cell')} that the plan wants empty.`);
  parts.push(`Already right: ${s.already}.`);
  if (s.buried) parts.push(`In the ground: ${s.buried} (natural ground with natural ground over it; left as it is).`);
  parts.push(s.failed.length ? `Failed ${s.failed.length}: ${cellList(s.failed)}.` : 'Failed: none.');
  if (s.propped || s.propsLeft.length) {
    const left = s.propsLeft.length ? `${s.propsLeft.length} still ${s.propsLeft.length === 1 ? 'stands' : 'stand'} at ${s.propsLeft.slice(0, 12).map((p) => `${p.x} ${p.y} ${p.z}`).join('; ')}` : 'none is left';
    parts.push(`Temporary blocks (${s.temp}): set ${s.propped}, removed ${s.propsRemoved}; ${left}.`);
  }
  if (s.stand) parts.push(`I am at ${s.stand}.`);
  return parts.join(' ');
}

// ------------------------------------------------------------------ the flight

async function until(condition, ms) {
  const end = Date.now() + ms;
  for (;;) {
    if (condition()) return true;
    if (Date.now() >= end) return false;
    await sleep(25);
  }
}

/** A promise that gives up after ms (the work behind it is not stopped, only no longer waited for). */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Temporary blocks of mine that a flight which was cut short left standing, per body. The next flight takes them down.
const leftBehind = new WeakMap();

/** One build, from take-off to the account. */
class Flight {
  constructor({ body, job, cells, replace }) {
    this.body = body;
    this.bot = body.need();
    this.job = job;
    this.replace = replace;
    this.cells = cells;
    this.byKey = new Map(cells.map((c) => [keyOf(c), c]));
    this.box = bounds(cells);
    this.Item = makeItem(this.bot.registry);
    this.pending = new Map(); // to be placed, doors too: key -> cell
    this.toClear = new Map(); // cells the plan wants empty that hold natural ground
    this.unseen = new Map(); // not loaded when last looked at
    this.buriedKeys = new Set();
    this.need = new Map(); // item -> how many cells want it
    this.tries = new Map(); // key -> clicks that came to nothing
    this.blocked = new Map(); // key -> times a creature was found in the cell
    this.digs = new Map(); // key -> times dug at
    this.dugOut = new Map(); // where natural ground or kelp was broken: key -> what it was
    this.why = new Map(); // key -> why the last try came to nothing
    this.mine = new Map(); // key -> the block my click put there (what I may take back)
    this.clicked = new Set();
    this.toOpen = [];
    this.props = new Map(leftBehind.get(body) ?? []); // temporary blocks standing: key -> { x, y, z, name }
    // The hotbar: when each slot was last used. Empty ones go first, then the one used longest ago.
    this.used = Array.from({ length: 9 }, (_, i) => (this.bot.inventory.slots[36 + i] ? 1 : 0));
    this.clock = 1;
    this.burst = { start: 0, n: 0 };
    this.setbacks = 0;
    this.flying = false;
    this.note = null;
    this.startedAt = Date.now();
    const used = new Set(cells.map((c) => c.how?.name ?? c.item));
    this.temp = TEMPORARY.find((n) => !used.has(n)) ?? null;
    this.stats = {
      toPlace: 0, toDig: 0, placed: [], already: 0, buried: 0, empty: 0, dug: 0, cleared: 0, redone: 0, failed: [],
      temp: this.temp ?? 'none', propped: 0, propsRemoved: 0, propsLeft: [], stand: null, seconds: 0,
    };
  }

  /** With MINECRAFT_MCPL_TRACE set, the steps go to the log with their times. */
  trace(text) {
    if (process.env.MINECRAFT_MCPL_TRACE) this.body.log(`fly +${((Date.now() - this.startedAt) / 1000).toFixed(1)}s ${text}`);
  }

  check() {
    if (this.job.cancelled) { const e = new Error('cancelled'); e.name = 'PathStopped'; throw e; }
    if (!this.body.inWorld || this.body.bot !== this.bot) throw new Error('I am no longer in the world.');
    if (this.bot.game?.gameMode !== 'creative') throw new Error('I am no longer in creative mode, and without it I cannot fly.');
  }

  block(c) { return this.bot.blockAt(new Vec3(c.x, c.y, c.z), false); }

  /** The world in a cell as { name, solid, id, spec }; name null where nothing is loaded. */
  read(x, y, z) {
    const b = this.bot.blockAt(new Vec3(x, y, z), false);
    if (!b) return { name: null, solid: false, id: 0 };
    const version = this.bot.version;
    return { name: b.name, solid: b.boundingBox === 'block', id: b.stateId, get spec() { return written(b, version); } };
  }

  right(block, cell) { return cellRight(block, cell, this.bot.version); }

  // ------------------------------------------------------------- the survey

  /** What is to become of a cell, as the world is this instant. */
  fateOf(cell) {
    return fate(cell, (x, y, z) => this.read(x, y, z), {
      replace: this.replace,
      right: (c, there) => this.right({ name: there.name, stateId: there.id }, c),
      planned: (x, y, z) => {
        const p = this.byKey.get(key(x, y, z));
        if (!p || p.air || !p.item) return false;
        const there = this.read(x, y, z);
        return there.name !== null && this.right({ name: there.name, stateId: there.id }, p);
      },
    });
  }

  /** Sort one cell by what is to become of it. */
  sort(cell) {
    const k = keyOf(cell);
    const f = this.fateOf(cell);
    this.unseen.delete(k);
    if (f.is === 'unseen') this.unseen.set(k, cell);
    else if (f.is === 'right') this.stats.already++;
    else if (f.is === 'empty') this.stats.empty++;
    else if (f.is === 'clear') this.toClear.set(k, cell);
    else if (f.is === 'buried') { this.stats.buried++; this.buriedKeys.add(k); } else if (f.is === 'occupied') this.stats.failed.push({ x: cell.x, y: cell.y, z: cell.z, reason: f.reason });
    else if (f.is === 'place') {
      this.pending.set(k, cell);
      this.stats.toPlace++;
      if (f.dig) this.stats.toDig++;
      this.need.set(cell.item, (this.need.get(cell.item) ?? 0) + (f.half ? 1 : cell.how?.count ?? 1));
    }
    return f.is;
  }

  survey() {
    for (const c of this.cells) this.sort(c);
  }

  /** Look again at what was not loaded the first time. */
  lookAgain(cells = [...this.unseen.values()]) {
    for (const c of cells) if (this.unseen.has(keyOf(c))) this.sort(c);
  }

  surveyText() {
    const b = this.box;
    const s = this.stats;
    const lines = [];
    lines.push(`Plan: ${plural(this.cells.length, 'cell')}, x ${b.x0} to ${b.x1}, y ${b.y0} to ${b.y1}, z ${b.z0} to ${b.z1}.`);
    lines.push(`Already right: ${s.already}. To place: ${s.toPlace}${s.toDig ? `, of which ${s.toDig} after digging out natural ground or kelp` : ''}.`);
    if (s.buried) lines.push(`In the ground: ${s.buried} (natural ground with natural ground over it; I would leave them).`);
    const air = this.cells.filter((c) => c.air).length;
    if (air) lines.push(`Cells the plan wants empty: ${air}, of which ${s.empty} are${this.toClear.size ? `, and ${this.toClear.size} I would dig out` : ''}.`);
    if (this.need.size) {
      const most = [...this.need.entries()].sort((x, y) => y[1] - x[1]);
      lines.push(`It takes ${most.slice(0, 12).map(([n, c]) => `${n} x${c}`).join(', ')}${most.length > 12 ? `, and ${most.length - 12} other kinds` : ''}; in creative mode I take them out of the air.`);
    }
    if (s.failed.length) lines.push(`In the way and left alone: ${s.failed.length}: ${cellList(s.failed)}.`);
    if (this.unseen.size) lines.push(`Not in sight from here: ${plural(this.unseen.size, 'cell')}; I see them when I fly there.`);
    // What will have nothing to be placed against, even with the rest built.
    const support = supportPlan([...this.pending.values()], (x, y, z) => liveSupport(this.bot, x, y, z), (x, y, z) => REPLACEABLE.test(this.read(x, y, z).name ?? ''));
    const spots = (list) => `${list.slice(0, 6).map((c) => `${c.x} ${c.y} ${c.z}`).join('; ')}${list.length > 6 ? '; ...' : ''}`;
    if (support.propped.length) lines.push(`Nothing to be placed against: ${plural(support.propped.length, 'cell')} (${spots(support.propped)}); for each I would set one temporary block and take it away again.`);
    if (support.adrift.length) lines.push(`Nothing to hold on to: ${plural(support.adrift.length, 'cell')} cannot be placed as written even with the rest built, and will fail (${spots(support.adrift)}).`);
    return lines.join('\n');
  }

  // ------------------------------------------------------------------ flying

  /**
   * After the server has put a player somewhere (on joining, by a console command, or back
   * where it was), CraftBukkit swallows one of the next moves whole: the first one big enough
   * to count that follows one too small to count. It may be the step to the next hover, and
   * then the server has me five blocks from where I am until a second later, or the turn of
   * the head before a stair. So I offer it a move to swallow: a small turn, then a big one.
   */
  shrug() {
    const bot = this.bot;
    const yaw = (Math.PI - bot.entity.yaw) * 180 / Math.PI;
    const pitch = -bot.entity.pitch * 180 / Math.PI;
    const flags = { onGround: false, hasHorizontalCollision: false };
    try {
      bot._client.write('look', { yaw: Math.fround(yaw + 1), pitch: Math.fround(pitch), flags });
      bot._client.write('look', { yaw: Math.fround(yaw + 46), pitch: Math.fround(pitch), flags });
    } catch { /* gone */ }
  }

  takeOff() {
    const bot = this.bot;
    if (this.flying) return;
    this.flying = true;
    this.onForced = () => { this.setbacks++; this.shrug(); };
    bot.on('forcedMove', this.onForced);
    this.shrug();
    try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
    try { bot.clearControlStates(); } catch { /* fine */ }
    // From here on I say where I am. Left on, the body's physics would let it fall, and push it about in water.
    bot.physicsEnabled = false;
    bot.entity.velocity.set(0, 0, 0);
    bot.entity.onGround = false;
    this.body.busyHands = true;
    try { bot._client.write('abilities', { flags: 2 }); } catch { /* the server learns it from where I am */ }
  }

  land() {
    const bot = this.bot;
    if (!this.flying) return;
    this.flying = false;
    bot.removeListener('forcedMove', this.onForced);
    this.body.busyHands = false;
    if (!bot.entity) return;
    try {
      bot._client.write('abilities', { flags: 0 });
      // (The head, for the server, back where the body has it: the looks I wrote by hand went past the body's own bookkeeping.)
      this.look(bot.entity.yaw, bot.entity.pitch);
    } catch { /* gone */ }
    bot.entity.velocity.set(0, 0, 0);
    bot.physicsEnabled = true;
  }

  /** The next time my position goes out to the server (every tick while it changes). */
  tick() {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.bot.removeListener('move', done); resolve(); };
      const timer = setTimeout(done, 250);
      this.bot.once('move', done);
    });
  }

  /**
   * A body with its feet at this point overlaps nothing that collides, and the place is loaded.
   * (A hair wider than the body is: the server's idea of its width is the 32-bit float, and a
   * step that ends exactly beside a block ends, for the server, a hundred-millionth inside it.)
   */
  clear(x, y, z) {
    for (let cy = Math.floor(y); cy <= Math.floor(y + 1.79); cy++) {
      for (const cx of new Set([Math.floor(x - 0.31), Math.floor(x + 0.31)])) {
        for (const cz of new Set([Math.floor(z - 0.31), Math.floor(z + 0.31)])) {
          const b = this.bot.blockAt(new Vec3(cx, cy, cz), false);
          if (!b || b.boundingBox !== 'empty') return false;
        }
      }
    }
    return true;
  }

  /** A body can hover with its feet in this cell: the cell and the one above are open, and no fence or wall pokes up from below. */
  free(x, y, z) {
    if (!this.clear(x + 0.5, y, z + 0.5)) return false;
    const below = this.bot.blockAt(new Vec3(x, y - 1, z), false);
    return !!below && !TALL.test(below.name);
  }

  /** In a straight line to a point, in hops, each ending somewhere free; over what stands in the way when `lift` is set. */
  async line(tx, ty, tz, lift) {
    const bot = this.bot;
    let stuck = 0;
    for (let n = 0; n < 4000; n++) {
      this.check();
      const p = bot.entity.position;
      const d = Math.hypot(tx - p.x, ty - p.y, tz - p.z);
      if (d < 0.02) return true;
      let next = null;
      for (let step = Math.min(HOP, d); step > 0.9 && !next; step -= 1.5) {
        const f = step / d;
        const q = f >= 1 ? [tx, ty, tz] : [p.x + (tx - p.x) * f, p.y + (ty - p.y) * f, p.z + (tz - p.z) * f];
        if (this.clear(q[0], q[1], q[2])) next = q;
        // Over a hill or a wall: the same step, higher, as long as that is still one hop.
        for (let up = 1; lift && !next && up <= 8; up++) {
          const high = Math.ceil(q[1]) + up;
          if (Math.hypot(q[0] - p.x, high - p.y, q[2] - p.z) <= HOP + 1.5 && this.clear(q[0], high, q[2])) next = [q[0], high, q[2]];
        }
      }
      if (!next && d <= 0.9 && this.clear(tx, ty, tz)) next = [tx, ty, tz];
      if (!next) {
        // Something stands there: no way on this line. Or nothing is loaded there yet: the
        // chunks ahead arrive as the server hears where I am.
        const f = Math.min(1, HOP / d);
        const ahead = bot.blockAt(new Vec3(Math.floor(p.x + (tx - p.x) * f), Math.floor(p.y + (ty - p.y) * f), Math.floor(p.z + (tz - p.z) * f)), false);
        if ((ahead && !lift) || ++stuck > 20) return false;
        await sleep(250);
        continue;
      }
      const before = this.setbacks;
      bot.entity.position.set(next[0], next[1], next[2]);
      await this.tick();
      if (this.setbacks !== before) {
        // The server put me back: it did not like that step.
        this.trace(`set back to ${xyz(bot.entity.position)} on the way to ${next.map((v) => Math.round(v * 10) / 10).join(' ')}`);
        if (++stuck > 6) return false;
        await sleep(200);
      }
    }
    return false;
  }

  /** I hover in the middle of this cell (and the server has not put me somewhere else since). */
  isAt(spot) {
    const p = this.bot.entity.position;
    return Math.hypot(spot.x + 0.5 - p.x, spot.y - p.y, spot.z + 0.5 - p.z) < 0.05;
  }

  /** The way from where I am to a cell, in steps (see `steps`), around the plan; for the way there from far off, see flyTo. */
  route(goal) {
    const p = this.bot.entity.position;
    const from = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    const b = this.box;
    const within = {
      x0: Math.min(b.x0, from.x, goal.x) - 6, x1: Math.max(b.x1, from.x, goal.x) + 6,
      y0: Math.min(b.y0, from.y, goal.y) - 4, y1: Math.min(316, Math.max(b.y1, from.y, goal.y) + 6),
      z0: Math.min(b.z0, from.z, goal.z) - 6, z1: Math.max(b.z1, from.z, goal.z) + 6,
    };
    return steps(from, goal, (x, y, z) => this.free(x, y, z), within);
  }

  /**
   * Fly to hover in a cell: straight there when nothing is in the way; else by the fewest
   * steps that end somewhere free; and from far off, up, over and down. True when there.
   */
  async flyTo(spot) {
    const bot = this.bot;
    const [tx, ty, tz] = [spot.x + 0.5, spot.y, spot.z + 0.5];
    this.spot = spot; // where I mean to be, for whoever finds me put somewhere else
    if (this.isAt(spot)) return true;
    for (let round = 0; round < 2; round++) {
      if (await this.line(tx, ty, tz, false)) return true;
      let far = false;
      for (let n = 0; n < 3; n++) {
        const path = this.route(spot);
        far = path === undefined;
        if (!path) break;
        let there = true;
        for (const c of path) {
          this.check();
          const before = this.setbacks;
          bot.entity.position.set(c.x + 0.5, c.y, c.z + 0.5);
          await this.tick();
          if (this.setbacks !== before) {
            // Put back: the way is worked out again from where I am.
            this.trace(`set back to ${xyz(bot.entity.position)} on the way to ${c.x} ${c.y} ${c.z}`);
            there = false;
            await sleep(200);
            break;
          }
        }
        if (there && this.isAt(spot)) return true;
      }
      if (round || !far) break;
      // From far off: up, over whatever lies between, and then the last stretch as above.
      const here = bot.entity.position;
      const top = Math.min(310, Math.max(this.box.y1 + 3, here.y, ty) + 1);
      if (await this.line(here.x, top, here.z, false)) await this.line(tx, Math.max(top, bot.entity.position.y), tz, true);
    }
    this.spot = null;
    this.trace(`no way to hover at ${spot.x} ${spot.y} ${spot.z}; I am at ${xyz(bot.entity.position)}`);
    // Looking for a way that is not there takes a second or two of thinking with no pause in it.
    // Several of those in a row, and the server hears nothing from me for so long that it lets
    // go of the connection. So: a real pause, in which what the server sent is answered.
    await sleep(60);
    return false;
  }

  // ------------------------------------------------------------------- hands

  /** An item into my hand: from the hotbar if it is there, else out of the creative inventory into the slot I used longest ago. */
  hold(name) {
    const bot = this.bot;
    let slot = -1;
    for (let i = 0; i < 9 && slot < 0; i++) if (bot.inventory.slots[36 + i]?.name === name) slot = i;
    if (slot < 0) {
      slot = this.used.indexOf(Math.min(...this.used));
      const def = bot.registry.itemsByName[name];
      if (!def) throw new Error(`There is no item called ${name}.`);
      const item = new this.Item(def.id, 1);
      // (Written by hand: bot.creative.setInventorySlot waits 400 ms for a refusal that never comes, and
      // called without the wait it never lets go of the slot again.)
      bot._client.write('set_creative_slot', { slot: 36 + slot, item: this.Item.toNotch(item) });
      bot._setSlot(36 + slot, item);
    }
    this.used[slot] = ++this.clock;
    bot.setQuickBarSlot(slot);
  }

  /** Turn the head, and tell the server now: the click that follows must find it turned, and the body's own tick would tell it too late. */
  look(yaw, pitch) {
    const bot = this.bot;
    Promise.resolve(bot.look(yaw, pitch, true)).catch(() => {});
    bot._client.write('look', {
      yaw: Math.fround((Math.PI - yaw) * 180 / Math.PI), pitch: Math.fround(-pitch * 180 / Math.PI),
      flags: { onGround: false, hasHorizontalCollision: false },
    });
  }

  /** Wait until the server will take another click. */
  async pace() {
    const now = Date.now();
    if (now - this.burst.start >= WINDOW) { this.burst = { start: now, n: 1 }; return; }
    if (this.burst.n < CLICKS) { this.burst.n++; return; }
    await sleep(this.burst.start + WINDOW - now);
    this.burst = { start: Date.now(), n: 1 };
  }

  /** One click of an item against a neighbour, as this way of placing says. It does not wait for the block. */
  async click(cell, w, sneak = false) {
    const bot = this.bot;
    const ref = bot.blockAt(new Vec3(cell.x + w.ref[0], cell.y + w.ref[1], cell.z + w.ref[2]));
    if (!ref) return;
    await this.pace();
    this.check();
    this.hold(cell.item);
    if (w.yaw !== null || w.pitch !== null) {
      this.look(w.yaw ?? bot.entity.yaw, w.pitch ?? 0);
      // A second try goes the slow way the walking hands use: turn, let a tick pass, click.
      if (this.tries.get(keyOf(cell))) await sleep(120);
    }
    if (sneak) bot.setControlState('sneak', true);
    try {
      await bot._genericPlace(ref, new Vec3(-w.ref[0], -w.ref[1], -w.ref[2]), { delta: new Vec3(w.delta[0], w.delta[1], w.delta[2]), forceLook: 'ignore', swingArm: 'right' });
    } finally {
      if (sneak) bot.setControlState('sneak', false);
    }
    this.clicked.add(keyOf(cell));
  }

  /**
   * Break a block: in creative mode it is gone at once. The server's word on it comes a moment
   * later. What a block could simply be placed over (grass, a flower's leaves) is left, unless
   * `plants` says the cell is to be empty.
   */
  async dig(pos, plants = false) {
    const b = this.block(pos);
    if (!b || AIRLIKE.test(b.name) || WATER.test(b.name) || (!plants && REPLACEABLE.test(b.name))) return;
    const k = keyOf(pos);
    this.digs.set(k, (this.digs.get(k) ?? 0) + 1);
    try {
      await within(this.bot.dig(b, 'ignore'), 1500);
    } catch (e) {
      if (this.job.cancelled) this.check();
    }
  }

  /** The digs of one wave, and then the server's word on them, so that no click lands on a block that is on its way out. */
  async digAll(digs) {
    for (const st of digs) {
      const k = keyOf(st.pos);
      const name = this.block(st.pos)?.name;
      await this.dig(st.pos);
      if (st.back) this.stats.redone++;
      else {
        if (!this.dugOut.has(k)) this.stats.dug++;
        this.dugOut.set(k, name);
      }
    }
    await sleep(160);
  }

  bump(k) {
    const n = (this.tries.get(k) ?? 0) + 1;
    this.tries.set(k, n);
    return n;
  }

  done(cell, placed) {
    const k = keyOf(cell);
    if (!this.pending.delete(k)) return;
    if (placed) this.stats.placed.push(cell.item);
    else this.stats.already++;
    this.why.delete(k);
    if (cell.how && OPENED_BY_HAND.test(cell.how.name)) this.toOpen.push(cell);
  }

  fail(cell, reason) {
    const k = keyOf(cell);
    if (!this.pending.delete(k)) return;
    this.stats.failed.push({ x: cell.x, y: cell.y, z: cell.z, reason });
    this.trace(`${cell.x} ${cell.y} ${cell.z} ${cell.spec ?? cell.item}: failed (${reason})`);
  }

  /** A cell that was to be placed turns out to lie in the ground after all. */
  bury(cell) {
    const k = keyOf(cell);
    if (!this.pending.delete(k)) return;
    this.stats.toPlace--;
    this.stats.buried++;
    this.buriedKeys.add(k);
  }

  /** Why the game put nothing where I clicked, as far as I can tell. */
  refusal(cell, now) {
    const who = occupantOf(this.bot, cell);
    if (who) return `a ${who} is in the way`;
    if (cell.how?.kind === 'lantern' && cell.how.props.hanging === 'true') {
      const above = this.block({ x: cell.x, y: cell.y + 1, z: cell.z });
      if (above && !REPLACEABLE.test(above.name)) return `the game will not hang it from the ${written(above, this.bot.version)} above it`;
    }
    return `the block did not appear (${AIRLIKE.test(now.name) ? 'nothing' : now.name} is there)`;
  }

  /**
   * Where a waiting cell stands this instant:
   *   { is: 'done' }            it holds what the plan wants
   *   { is: 'ready', way, sneak } it can be clicked now
   *   { is: 'dig', pos, back }  something must be broken first (natural ground, kelp, or my own block that came out wrong)
   *   { is: 'wait' }            no neighbour yet, or tried too often for now
   *   { is: 'blocked', who }    a creature is in the cell
   *   { is: 'buried' }          natural ground has come to lie there, with ground over it
   *   { is: 'fail', reason }    it will not work
   */
  state(cell, limit) {
    const bot = this.bot;
    const k = keyOf(cell);
    const b = this.block(cell);
    if (!b) return { is: 'wait' };
    if (this.right(b, cell)) return { is: 'done' };
    if (this.props.has(k)) return { is: 'wait' };
    const how = cell.how;
    const half = how?.clicks === 2 && b.name === how.name;
    const mayDig = (name) => SEA_PLANT.test(name) || (this.replace && natural(name));
    if (!REPLACEABLE.test(b.name) && !half) {
      // What this run placed itself and got wrong it takes back; anything else that is there stays.
      const back = this.mine.get(k) === b.name;
      if (!back) {
        // Not what the first look saw (sand that slid in, say): the same rules, asked again.
        const f = this.fateOf(cell);
        if (f.is === 'buried') return { is: 'buried' };
        if (f.is !== 'place') return { is: 'fail', reason: f.reason ?? `occupied by ${b.name}` };
      }
      if ((this.digs.get(k) ?? 0) >= MAX_DIGS) return { is: 'fail', reason: `I could not ${back ? 'take back the block I placed' : `dig out the ${b.name}`}` };
      return { is: 'dig', pos: cell, back };
    }
    for (const e of extrasOf(cell)) {
      const o = this.block(e);
      if (!o) return { is: 'wait' };
      if (REPLACEABLE.test(o.name)) continue;
      if (!mayDig(o.name)) return { is: 'fail', reason: `its other half at ${e.x} ${e.y} ${e.z} is occupied by ${o.name}` };
      if ((this.digs.get(keyOf(e)) ?? 0) >= MAX_DIGS) return { is: 'fail', reason: `I could not dig out the ${o.name} where its other half goes` };
      return { is: 'dig', pos: e, back: false };
    }
    if ((this.tries.get(k) ?? 0) >= limit) return { is: 'wait' };
    // A fish in the cell: no block can appear there until it has swum on. Not the cell's fault, so it costs no try.
    const who = occupantOf(bot, cell) ?? extrasOf(cell).map((e) => occupantOf(bot, e)).find(Boolean);
    if (who) {
      this.why.set(k, `a ${who} is in the way`);
      return (this.blocked.get(k) ?? 0) >= limit * PATIENCE ? { is: 'wait' } : { is: 'blocked', who };
    }
    const pick = wayFor(bot, cell);
    if (pick.blocked) return { is: 'fail', reason: pick.blocked };
    if (!pick.way) return { is: 'wait' };
    const ref = bot.blockAt(new Vec3(cell.x + pick.way.ref[0], cell.y + pick.way.ref[1], cell.z + pick.way.ref[2]), false);
    return { is: 'ready', way: pick.way, sneak: !!how?.sneak || INTERACTIVE.test(ref.name) };
  }

  /** What came of a click. `fair` is false when the click cannot have been in reach: then nothing is held against the cell. */
  judge(cell, before, fair = true) {
    const k = keyOf(cell);
    const now = this.block(cell);
    if (!now) return;
    if (this.right(now, cell)) { this.mine.set(k, now.name); this.done(cell, true); return; }
    // (Water that only changed its level is still water: nothing came of the click.)
    if (now.stateId === before || REPLACEABLE.test(now.name)) {
      if (!fair) return;
      this.bump(k);
      this.why.set(k, this.refusal(cell, now));
      this.trace(`${cell.x} ${cell.y} ${cell.z} ${cell.spec ?? cell.item}: ${this.why.get(k)}`);
      return;
    }
    // The ground I dug out is back: the server did not take the dig, and the next look digs again.
    if (this.dugOut.get(k) === now.name && this.mine.get(k) !== now.name) return;
    this.mine.set(k, now.name);
    if (cell.how?.clicks === 2 && now.name === cell.how.name) return; // the first slab of two
    // It came out another way than written. It is mine, so the next look takes it back.
    const wrong = written(now, this.bot.version);
    this.bump(k);
    this.why.set(k, `it came out as ${wrong} each time I tried, and I took it back`);
    this.trace(`${cell.x} ${cell.y} ${cell.z}: came out as ${wrong}, wanted ${cell.spec ?? cell.item}`);
  }

  /** The waiting cells in reach of a hover, up to a level, the lowest first; doors are not among them. */
  near(spot, level) {
    const out = [];
    const r = Math.ceil(FLY_REACH);
    for (let y = spot.y - r - 1; y <= Math.min(level, spot.y + r); y++) {
      for (let x = spot.x - r; x <= spot.x + r; x++) {
        for (let z = spot.z - r; z <= spot.z + r; z++) {
          const c = this.pending.get(key(x, y, z));
          if (!c || c.how?.late || eyeDistance(spot, c) > FLY_REACH || inTheWay(spot, c) || extrasOf(c).some((e) => inTheWay(spot, e))) continue;
          out.push(c);
        }
      }
    }
    return out;
  }

  /**
   * From this hover: every one of these cells that can be done, in waves. A
   * wave is all the clicks that are open now, sent one after the other
   * without waiting, and then one look at what came of them. What a wave
   * placed is what the next one builds on.
   */
  async serve(cells, limit = TRIES) {
    let placed = 0;
    let deaf = 0;
    for (let wave = 0; wave < 200; wave++) {
      this.check();
      // The server's word on a step can come after the step: if it has put me back, the clicks
      // of the last wave were out of reach, and so would these be.
      if (this.spot && !this.isAt(this.spot)) {
        this.trace(`put back to ${xyz(this.bot.entity.position)}; returning to ${this.spot.x} ${this.spot.y} ${this.spot.z}`);
        if (!(await this.flyTo(this.spot))) break;
      }
      const digs = [];
      const clicks = [];
      const blocked = [];
      for (const cell of cells) {
        if (!this.pending.has(keyOf(cell))) continue;
        const st = this.state(cell, limit);
        if (st.is === 'done') { this.done(cell, this.clicked.has(keyOf(cell))); placed++; } else if (st.is === 'fail') this.fail(cell, st.reason);
        else if (st.is === 'buried') this.bury(cell);
        else if (st.is === 'dig') digs.push(st);
        else if (st.is === 'ready') clicks.push({ cell, st });
        else if (st.is === 'blocked') blocked.push(cell);
      }
      // First what has to go.
      if (digs.length) { await this.digAll(digs); continue; }
      if (!clicks.length) {
        // Nothing but cells with a creature in them: give it a moment to swim on, and look again.
        if (!blocked.length) break;
        for (const cell of blocked) this.blocked.set(keyOf(cell), (this.blocked.get(keyOf(cell)) ?? 0) + 1);
        await sleep(LINGER);
        continue;
      }
      const sent = [];
      for (const { cell, st } of clicks) {
        const before = this.block(cell)?.stateId;
        await this.click(cell, st.way, st.sneak);
        sent.push({ cell, before });
      }
      await until(() => sent.every((s) => this.block(s.cell)?.stateId !== s.before), 400);
      // Several clicks and not one block: the server was not listening (its count of my clicks and
      // mine have slipped apart, or it stood still for a moment). That is held against no cell;
      // a pause, and the same again.
      if (sent.length >= 4 && deaf < 5 && sent.every((s) => this.block(s.cell)?.stateId === s.before)) {
        deaf++;
        this.trace(`${sent.length} clicks and nothing came of any; once more after a pause`);
        await sleep(WINDOW);
        continue;
      }
      const had = this.stats.placed.length;
      // (Put back by the server meanwhile: then what did not appear was out of reach, which is no fault of the cell.)
      const fair = !this.spot || this.isAt(this.spot);
      for (const s of sent) this.judge(s.cell, s.before, fair);
      placed += this.stats.placed.length - had;
    }
    for (const cell of this.toOpen.splice(0)) await this.ajar(cell);
    return placed;
  }

  /**
   * A shutter, a gate or a door comes out of the hand shut. When the plan wrote it open (or shut,
   * and it stands open), one click sets it as written.
   */
  async ajar(cell) {
    const how = cell.how;
    if (!how || !OPENED_BY_HAND.test(how.name) || how.props.half === 'upper') return;
    for (let n = 0; n < 2; n++) {
      const b = this.block(cell);
      if (!b || b.name !== how.name) return;
      if (String(b.getProperties().open) === String(how.props.open)) return;
      await this.pace();
      try {
        await within(this.bot.activateBlock(b), 3000);
      } catch (e) {
        if (this.job.cancelled) this.check();
      }
      await sleep(250);
    }
  }

  /** The best place to hover for a cell, with what else is waiting around it in mind. */
  spotFor(seed, minY = null) {
    const level = minY === null ? Infinity : minY - 1;
    const around = [];
    for (let y = seed.y - 4; y <= Math.min(level, seed.y + 4); y++) {
      for (let x = seed.x - 8; x <= seed.x + 8; x++) {
        for (let z = seed.z - 8; z <= seed.z + 8; z++) {
          const c = this.pending.get(key(x, y, z));
          if (c && !c.how?.late) around.push(c);
        }
      }
    }
    const p = this.bot.entity.position;
    const extras = extrasOf(seed);
    const free = (x, y, z) => this.free(x, y, z) && !extras.some((e) => inTheWay({ x, y, z }, e));
    return hoverSpot(seed, around, free, { minY, from: { x: p.x - 0.5, y: p.y, z: p.z - 0.5 } });
  }

  progress(text) {
    const s = this.stats;
    const secs = (Date.now() - this.startedAt) / 1000;
    this.job.progress = `${text}; ${s.placed.length} of ${s.toPlace} placed${secs > 5 && s.placed.length ? `, ${(s.placed.length / secs).toFixed(1)} a second` : ''}`;
  }

  // -------------------------------------------------------------- the phases

  /** The cells the plan wants empty and the survey found full of earth: dug out, the highest first. */
  async clearAir() {
    const todo = [...this.toClear.values()].sort((a, b) => b.y - a.y || a.z - b.z || a.x - b.x);
    for (const cell of todo) {
      this.check();
      const k = keyOf(cell);
      if (!this.toClear.has(k)) continue;
      const fail = (reason) => { this.toClear.delete(k); this.stats.failed.push({ x: cell.x, y: cell.y, z: cell.z, reason }); };
      const spot = hoverSpot(cell, [...this.toClear.values()].filter((c) => Math.abs(c.x - cell.x) <= 6 && Math.abs(c.z - cell.z) <= 6 && Math.abs(c.y - cell.y) <= 5), (x, y, z) => this.free(x, y, z));
      if (!spot || !(await this.flyTo(spot))) { fail('the plan wants it empty, and I found nowhere to hover within reach of it'); continue; }
      // Everything in reach from here that has to go.
      const here = [...this.toClear.values()].filter((c) => eyeDistance(spot, c) <= FLY_REACH).sort((a, b) => b.y - a.y);
      for (let round = 0; round < 3; round++) {
        for (const c of here) {
          const b = this.block(c);
          if (b && natural(b.name)) await this.dig(c, true);
        }
        await sleep(160);
        if (here.every((c) => { const b = this.block(c); return !b || AIRLIKE.test(b.name) || SEA.test(b.name); })) break;
      }
      for (const c of here) {
        const b = this.block(c);
        const ck = keyOf(c);
        if (!this.toClear.delete(ck)) continue;
        if (!b || AIRLIKE.test(b.name)) this.stats.cleared++;
        else this.stats.failed.push({ x: c.x, y: c.y, z: c.z, reason: SEA.test(b.name) ? 'the plan wants it empty, and water came in where I dug' : `the plan wants it empty, and ${b.name} is there` });
      }
    }
  }

  /** Layer by layer from the bottom, hovering over each tile in turn. */
  async layers() {
    const ys = [...new Set([...this.pending.values()].filter((c) => !c.how?.late).map((c) => c.y))].sort((a, b) => a - b);
    for (const [i, y] of ys.entries()) {
      for (let pass = 0; pass < 6; pass++) {
        this.check();
        const layer = [...this.pending.values()].filter((c) => c.y === y && !c.how?.late);
        if (!layer.length) break;
        const before = this.stats.placed.length;
        const order = tiles(layer);
        // Start at the end of the sweep that is nearer to where I am.
        const p = this.bot.entity.position;
        const far = (t) => Math.hypot(t[0].x - p.x, t[0].z - p.z);
        if (order.length > 1 && far(order[order.length - 1]) < far(order[0])) order.reverse();
        for (const tile of order) {
          this.check();
          const passed = new Set();
          for (let n = 0; n < 12; n++) {
            const seed = tile.find((c) => this.pending.has(keyOf(c)) && !passed.has(keyOf(c)) && CAN_DO.has(this.state(c, TRIES).is));
            if (!seed) break;
            passed.add(keyOf(seed));
            const spot = this.spotFor(seed, y + 1);
            if (!spot || !(await this.flyTo(spot))) continue; // it gets its turn at the end, from wherever it can be reached
            await this.serve(this.near(spot, y));
          }
          this.progress(`layer ${i + 1} of ${ys.length}`);
        }
        this.trace(`layer y ${y} (${i + 1} of ${ys.length}), pass ${pass + 1}: ${this.stats.placed.length - before} placed, ${[...this.pending.values()].filter((c) => c.y === y).length} of it still waiting`);
        if (this.stats.placed.length === before) break;
      }
    }
  }

  /**
   * What is still waiting when the last layer is laid: whatever can be done
   * now, from wherever it can be reached; and when nothing more can, one
   * temporary block for a cell that has nothing to be placed against, and on.
   */
  async stragglers() {
    for (let round = 0; round < 400; round++) {
      this.check();
      const waiting = [...this.pending.values()].filter((c) => !c.how?.late).sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
      if (!waiting.length) return;
      this.progress(`${plural(waiting.length, 'cell')} left over`);
      const before = this.stats.placed.length + this.stats.failed.length;
      for (const cell of waiting) {
        const k = keyOf(cell);
        if (!this.pending.has(k) || !CAN_DO.has(this.state(cell, LAST_TRIES).is)) continue;
        // (An earlier reason stays: a cell that a fish kept me from and that is walled in by now failed because of the fish.)
        const spot = this.spotFor(cell);
        if (!spot) { if (!this.why.has(k)) this.why.set(k, 'out of reach from anywhere I can hover'); continue; }
        if (!(await this.flyTo(spot))) { if (!this.why.has(k)) this.why.set(k, 'I found no way to fly within reach of it'); continue; }
        await this.serve(this.near(spot, Infinity), LAST_TRIES);
      }
      if (this.stats.placed.length + this.stats.failed.length > before) continue;
      if (!(await this.propOne())) return;
    }
  }

  /** One temporary block at a place, against anything but the cells it serves. True when it stands. */
  async setProp(prop, served) {
    const bot = this.bot;
    if (!this.temp) return false;
    const w = openWays(prop, (x, y, z) => (served.some((c) => c.x === x && c.y === y && c.z === z) ? null : liveSupport(bot, x, y, z)))[0];
    if (!w) return false;
    const k = keyOf(prop);
    this.props.set(k, { ...prop, name: this.temp });
    await this.click({ ...prop, item: this.temp }, w);
    await until(() => this.block(prop)?.name === this.temp, 600);
    if (this.block(prop)?.name !== this.temp) return false; // it stays on my list in case the block shows up late
    this.stats.propped++;
    this.trace(`temporary ${this.temp} at ${prop.x} ${prop.y} ${prop.z}`);
    return true;
  }

  async dropProp(prop) {
    const k = keyOf(prop);
    const mine = this.props.get(k);
    if (!mine) return;
    for (let n = 0; n < 3; n++) {
      const b = this.block(prop);
      if (!b || b.name !== mine.name) break;
      try { await within(this.bot.dig(b, 'ignore'), 1500); } catch { /* looked at again below */ }
      await sleep(160);
    }
    const b = this.block(prop);
    if (b && b.name === mine.name) return;
    this.props.delete(k);
    this.stats.propsRemoved++;
  }

  /** A temporary block for one of the cells that wait for a neighbour that will never come, the lowest first. True when one got placed. */
  async propOne() {
    const bot = this.bot;
    const stuck = [...this.pending.values()]
      .filter((c) => !c.how?.late && (c.how ? c.how.prop : true) && (this.tries.get(keyOf(c)) ?? 0) < LAST_TRIES && this.state(c, LAST_TRIES).is === 'wait')
      .sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    for (const cell of stuck.slice(0, 12)) {
      this.check();
      const at = (x, y, z) => liveSupport(bot, x, y, z);
      const open = (x, y, z) => { const b = bot.blockAt(new Vec3(x, y, z), false); return !!b && REPLACEABLE.test(b.name) && !this.props.has(key(x, y, z)); };
      const where = propSpot(cell, at, open);
      if (!where) continue;
      const prop = { x: where.x, y: where.y, z: where.z };
      const served = [cell, ...extrasOf(cell)];
      // Somewhere that reaches both, and is neither.
      const p = bot.entity.position;
      const spot = hoverSpot(cell, [prop], (x, y, z) => this.free(x, y, z) && ![...served, prop].some((c) => inTheWay({ x, y, z }, c)), { from: { x: p.x - 0.5, y: p.y, z: p.z - 0.5 } });
      if (!spot || eyeDistance(spot, prop) > FLY_REACH || !(await this.flyTo(spot))) continue;
      let ok = false;
      try {
        if (await this.setProp(prop, served)) {
          await this.serve([cell], LAST_TRIES);
          ok = !this.pending.has(keyOf(cell)) && !this.stats.failed.some((f) => f.x === cell.x && f.y === cell.y && f.z === cell.z);
        }
      } finally {
        await this.dropProp(prop);
      }
      this.trace(`${cell.x} ${cell.y} ${cell.z} ${cell.item} on a temporary block: ${ok ? 'placed' : 'no'}`);
      if (ok) return true;
    }
    return false;
  }

  /** The doors, when everything else stands. */
  async doors() {
    const bot = this.bot;
    const late = [...this.pending.values()].filter((c) => c.how?.late).sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    for (const cell of late) {
      this.check();
      const k = keyOf(cell);
      this.progress(`${plural(late.length, 'door')} to hang`);
      const spot = this.spotFor(cell);
      if (!spot || !(await this.flyTo(spot))) { this.why.set(k, 'out of reach from anywhere I can hover'); continue; }
      const b = this.block(cell);
      if (b && this.right(b, cell)) { await this.serve([cell]); continue; } // it hangs already; open or shut as written
      // A door between unequal neighbours hangs on the side with more full blocks, whatever is
      // clicked. When the plan wants it on the other side, temporary blocks there even the two
      // sides out for the moment of placing.
      const how = cell.how;
      const temps = [];
      try {
        const help = how.kind === 'door' ? hingeHelp(how.name, how.props.facing, how.props.hinge,
          (dx, dy, dz) => besideAt(bot, cell.x + dx, cell.y + dy, cell.z + dz),
          (dx, dy, dz) => !inTheWay(spot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }) && eyeDistance(spot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }) <= FLY_REACH + 0.5) : null;
        if (help?.why) { this.fail(cell, help.why); continue; }
        let evened = true;
        for (const [dx, dy, dz] of help?.spots ?? []) {
          const prop = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
          if (!(await this.setProp(prop, [cell, ...extrasOf(cell)]))) { evened = false; break; }
          temps.push(prop);
        }
        if (!evened) { this.fail(cell, 'the blocks beside it put its hinge on the other side than planned, and I could not set a block against that'); continue; }
        await this.serve([cell], LAST_TRIES);
      } finally {
        for (const prop of temps.reverse()) await this.dropProp(prop);
      }
    }
  }

  /** Whatever temporary block still stands: taken down from wherever it can be reached. */
  async clearProps() {
    for (const prop of [...this.props.values()].sort((a, b) => b.y - a.y)) {
      const b = this.block(prop);
      if (b && b.name !== prop.name) { this.props.delete(keyOf(prop)); continue; }
      const spot = hoverSpot(prop, [], (x, y, z) => this.free(x, y, z));
      if (spot && (await this.flyTo(spot))) await this.dropProp(prop);
    }
  }

  standing() {
    return [...this.props.values()].filter((p) => this.block(p)?.name === p.name);
  }

  /** A failure of my own must not leave a temporary block standing: note it and go on to the clearing up. */
  async guarded(step) {
    try {
      await step();
    } catch (e) {
      if (this.job.cancelled || !this.body.inWorld || this.body.bot !== this.bot || this.bot.game?.gameMode !== 'creative') throw e;
      this.note ??= String(e?.message ?? e);
    }
  }

  /** Over the middle of the plan, as high as its top: from there most of it is in sight, for the first look and the last. */
  async overTheMiddle() {
    const b = this.box;
    const [mx, mz] = [Math.floor((b.x0 + b.x1) / 2), Math.floor((b.z0 + b.z1) / 2)];
    for (let up = 2; up <= 12; up++) {
      const spot = { x: mx, y: Math.min(312, b.y1 + up), z: mz };
      if (await this.flyTo(spot)) break;
    }
    // The chunks the plan lies in, as far as the server sends them to someone hovering here.
    const corners = [[b.x0, b.z0], [b.x1, b.z0], [b.x0, b.z1], [b.x1, b.z1]];
    await until(() => corners.every(([x, z]) => this.bot.blockAt(new Vec3(x, b.y0, z), false)), 6000);
  }

  finish() {
    // One last look at what is still waiting: some of it may have come right, or lie in the ground, without my hearing of it.
    for (const c of [...this.pending.values()]) {
      const st = this.note ? { is: 'wait' } : this.state(c, Infinity);
      if (st.is === 'done') this.done(c, this.clicked.has(keyOf(c)));
      else if (st.is === 'buried') this.bury(c);
    }
    for (const c of this.pending.values()) {
      const k = keyOf(c);
      const tried = this.tries.get(k) ?? 0;
      this.stats.failed.push({ x: c.x, y: c.y, z: c.z, reason: this.why.get(k) ?? (this.note ? 'not reached before the work broke off' : tried ? 'the block did not appear' : lacks(c)) });
    }
    for (const c of this.unseen.values()) this.stats.failed.push({ x: c.x, y: c.y, z: c.z, reason: 'it never came into sight' });
    for (const c of this.toClear.values()) this.stats.failed.push({ x: c.x, y: c.y, z: c.z, reason: 'the plan wants it empty, and I did not get to it' });
    this.pending.clear();
    this.unseen.clear();
    this.toClear.clear();
    this.stats.propsLeft = this.standing();
    this.stats.seconds = (Date.now() - this.startedAt) / 1000;
    this.stats.stand = xyz(this.bot.entity.position);
  }

  async run() {
    this.takeOff();
    try {
      await this.guarded(async () => {
        await this.overTheMiddle();
        this.lookAgain();
        await this.clearAir();
        await this.layers();
        // What was too far to see from the middle shows itself on the way; whatever of it is to be placed, is placed now.
        for (let n = 0; n < 3 && this.unseen.size; n++) {
          const first = this.unseen.values().next().value;
          await this.flyTo({ x: first.x, y: Math.min(312, this.box.y1 + 3), z: first.z });
          await until(() => this.block(first), 4000);
          this.lookAgain();
          await this.layers();
        }
        await this.stragglers();
        await this.doors();
      });
      await this.guarded(() => this.clearProps());
      await this.guarded(() => this.overTheMiddle());
      this.finish();
      return `${this.note ? `The work broke off (${this.note}). ` : ''}${account(this.stats)}`;
    } finally {
      this.land();
    }
  }

  /** What to say when the work was stopped from outside. */
  interrupted() {
    const s = this.stats;
    const left = this.pending.size;
    s.propsLeft = this.standing();
    s.seconds = (Date.now() - this.startedAt) / 1000;
    s.stand = this.bot.entity ? xyz(this.bot.entity.position) : null;
    return `${account(s)} Not done: ${left}.${s.propsLeft.length ? ' My next flight takes that temporary block down.' : ''}`;
  }
}

/**
 * Build a blueprint with its 0 0 0 at `at`, flying. Only in creative mode:
 * it throws otherwise. Call it inside a job (body.startJob) and pass that
 * job; a dry run needs none. `job.progress` says where the work is. Cells
 * that are already right are skipped, so a second call after an interruption
 * goes on where the first stopped. There is no limit on the size of the
 * plan, and nothing has to be carried.
 *
 * It throws when the job is cancelled (after adding a "Stopped" event with
 * the account so far), and when the body leaves the world or creative mode.
 * Otherwise it returns
 * { ok, text, cells, placed, placedItems, already, buried, dug, cleared, redone,
 *   failed: [{ x, y, z, reason }], mismatches: [...as checkBlueprint],
 *   temporary: { item, set, removed, left: [{ x, y, z }] }, stand, seconds, rate, note }
 * with ok true only when every cell reads back as planned (the buried ones
 * aside) and no temporary block is left. A dry run returns { ok, dry: true,
 * text, cells, toPlace, already, buried, toClear, cost, occupied, unseen }.
 */
export async function flyBlueprint(body, job, plan, at = [0, 0, 0], { replace = false, dry_run = false } = {}) {
  const bot = body.need();
  if (bot.game?.gameMode !== 'creative') throw new Error(`I can only fly in creative mode, and I am in ${bot.game?.gameMode ?? 'another'} mode.`);
  if (bot.vehicle) throw new Error('I am sitting in something. I get out first.');
  const cells = blueprintCells(plan, at, Infinity, bot.version);
  const flight = new Flight({ body, job: job ?? { cancelled: false }, cells, replace: !!replace });
  flight.survey();
  const st = flight.stats;
  if (dry_run) {
    return {
      ok: true, dry: true, text: `${flight.surveyText()}\nDry run: nothing was placed.`,
      cells: cells.length, toPlace: st.toPlace, already: st.already, buried: st.buried, toClear: flight.toClear.size,
      cost: Object.fromEntries(flight.need), occupied: st.failed.map((o) => ({ ...o })), unseen: flight.unseen.size,
    };
  }
  if (!job) throw new Error('flyBlueprint runs inside a job: start one with body.startJob and pass it.');
  // With nothing to do, the body is not flown about either.
  const idle = !st.toPlace && !flight.toClear.size && !flight.unseen.size && !flight.props.size;
  let told;
  if (idle) {
    st.stand = xyz(bot.entity.position);
    told = account(st);
  } else {
    try {
      told = await flight.run();
    } catch (e) {
      // A stopped job says nothing by itself; what was done still has to be told.
      if (job.cancelled && body.inWorld) body.events.add('job', `Stopped: ${job.label}. ${flight.interrupted()}`);
      throw e;
    } finally {
      flight.land();
      leftBehind.set(body, body.inWorld && body.bot === bot ? flight.standing().map((p) => [keyOf(p), p]) : [...flight.props.entries()]);
    }
  }
  const check = checkBlueprint(body, plan, at);
  // A buried cell reads back as the ground it was left as. That is the plan here, not a difference.
  const inGround = check.mismatches.filter((m) => flight.buriedKeys.has(key(m.x, m.y, m.z)));
  const seen = { ...check, cells: check.cells - inGround.length, mismatches: check.mismatches.filter((m) => !flight.buriedKeys.has(key(m.x, m.y, m.z))) };
  const placedItems = {};
  for (const item of st.placed) placedItems[item] = (placedItems[item] ?? 0) + 1;
  return {
    ok: !flight.note && !st.failed.length && !st.propsLeft.length && !seen.mismatches.length && !seen.unseen,
    text: `${told} ${checkText(seen, st.failed, cells)}${inGround.length ? (inGround.length === 1 ? ' The one in the ground is not counted.' : ` The ${inGround.length} in the ground are not counted.`) : ''}`,
    cells: cells.length, placed: st.placed.length, placedItems, already: st.already, buried: st.buried, dug: st.dug, cleared: st.cleared, redone: st.redone,
    failed: st.failed, mismatches: seen.mismatches,
    temporary: { item: st.temp, set: st.propped, removed: st.propsRemoved, left: st.propsLeft.map((p) => ({ x: p.x, y: p.y, z: p.z })) },
    stand: st.stand, seconds: Math.round(st.seconds), rate: st.seconds > 0 ? Math.round((st.placed.length / st.seconds) * 10) / 10 : 0, note: flight.note,
  };
}
