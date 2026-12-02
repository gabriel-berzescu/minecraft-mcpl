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
// A blueprint (src/blueprint.js) is built the same way, with this more:
// - Its cells are written blocks, orientation included. In the game the
//   orientation is not chosen, it follows from how the block is placed: which
//   neighbour is clicked, where on its face, and where the player looks. So
//   every written block is turned into the ways of placing it that give that
//   state (`placing`), and a cell waits until one of them is open.
// - A block that this run placed itself and that came out turned another way
//   may be taken back and placed again. One that stood there before is
//   somebody's, and counts as occupied.
// - A cell that will never have a neighbour to click (a roof row over an
//   empty attic, a beam with nothing at either end) gets one temporary block
//   of scaffolding, which is taken away again as soon as the cell is filled.
//   A door that its neighbours would hang on the wrong side gets the same.
// - Cells written as air must be empty: natural terrain in them is dug out
//   with `replace`, anything else is left and reported.
// - Doors go in last, so that the doorway stays a way in and out while the
//   inside is built.
// At the end every cell is read back and compared with what the plan says.
//
// The first half of the file is pure (plan to cells, ring, how a block is
// placed, order, where to stand) and is what test/build.test.js covers. The
// second half is the hands.

import minecraftData from 'minecraft-data';
import { goals, Vec3, NATURAL, REPLACEABLE, SCAFFOLD } from './body.js';
import { xyz } from './look.js';
import { Blueprint, AIR, parseBlock, writeBlock, stateIdOf, blockOfState, itemOf } from './blueprint.js';
import { settle as settlePlan } from './architecture.js';

export const MAX_CELLS = 800;
export const MAX_BLUEPRINT_CELLS = 20_000;
const VERSION = '1.21.11';
const EYE = 1.62;
const REACH = 4.5; // from the eyes to the middle of the cell
const PLAN_REACH = 4.3; // the same with a margin, for choosing where to stand
const PILLAR_SPAN = 3.7; // how far sideways one pillar serves
const MAX_PILLAR = 24;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SIX = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]; // below first, above last
export const INTERACTIVE = /chest$|^barrel$|shulker_box$|furnace$|^smoker$|_table$|^crafter$|anvil$|_door$|_gate$|_button$|^lever$|_bed$|^hopper$|^dropper$|^dispenser$|^loom$|^stonecutter$|^grindstone$|^lectern$|^beacon$|_sign$|^note_block$|^repeater$|^comparator$|^bell$|trapdoor$|^flower_pot$|^brewing_stand$|^daylight_detector$|^jukebox$|^cake$/;
export const AIRLIKE = /^(air|cave_air|void_air)$/;
// Wild plants count as terrain too: a meadow is not somebody's garden, and
// without this every flower under a floor would be "occupied".
const WILD = /^(dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|bush|firefly_bush|leaf_litter|wildflowers|pink_petals|short_dry_grass|tall_dry_grass|brown_mushroom|red_mushroom|sweet_berry_bush)$|_tulip$/;
export const natural = (name) => NATURAL.test(name) || WILD.test(name);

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

// ------------------------------------------------------ how a block is placed
//
// The game's own rules, read from how it behaves: each kind was placed in a
// world in every direction and read back (scripts/blueprint-try.js kinds).
// - stairs, doors, beds, fence gates and campfires face the way the player looks;
// - chests, furnaces and most other things with a front turn it to the player;
// - stairs and slabs are the upper kind when placed against a ceiling or
//   against the upper half of a side face; a trapdoor likewise, and it hangs
//   on the side face that was clicked;
// - logs and other pillars take the axis of the face they are placed against;
// - wall torches and ladders hang on the block the player looks at, a lantern
//   hangs when the player looks up at a ceiling, and a torch stands when the
//   player looks down;
// - a door's hinge follows the full blocks and doors beside it, and only
//   when those leave it open, the half of the floor block that was clicked.

const SIDE = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const CLOCKWISE = { north: 'east', east: 'south', south: 'west', west: 'north' };
const COUNTER = { north: 'west', west: 'south', south: 'east', east: 'north' };
/** mineflayer's yaw for looking each way: 0 is north, and it grows turning left. */
export const YAW = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };
const STEEP = 1.5; // looking almost straight up or down: the vertical direction is the nearest one
const TILTED = 1.2; // looking down or up enough for that, with the yaw still saying which way I face
const BELOW = SIX[0];
const ABOVE = SIX[5];

// Never about the build: what a block does, not how it was put there.
const IGNORED = new Set(['waterlogged', 'powered', 'open', 'occupied', 'lit', 'distance', 'persistent', 'triggered', 'enabled', 'extended',
  'locked', 'attached', 'disarmed', 'signal_fire', 'has_book', 'has_record', 'snowy', 'power', 'age', 'stage', 'moisture', 'in_wall',
  'unstable', 'eye', 'bottom', 'drag', 'tilt', 'honey_level', 'charges', 'bloom', 'can_summon', 'shrieking', 'sculk_sensor_phase']);
export const OPENED_BY_HAND = /^(?!iron_).*(trapdoor|_fence_gate|_door)$/; // a click opens them; the iron ones want redstone
const NOT_BY_HAND =/^(water|lava|fire|soul_fire|powder_snow|farmland|dirt_path|nether_portal|end_portal|end_gateway|bubble_column|piston_head|moving_piston|frosted_ice)$|^potted_|_cauldron$/;
const ON_WALL = /wall_torch$|^ladder$|_wall_sign$|_wall_banner$|_wall_head$|_wall_skull$|_wall_fan$|^tripwire_hook$/;
const ON_FLOOR = /_carpet$|_pressure_plate$|^snow$|candle$|^flower_pot$|^repeater$|^comparator$|^cake$|rail$/;
const FROM_CEILING = /^(hanging_roots|spore_blossom|weeping_vines|cave_vines|pale_hanging_moss)$/;
const ANYWHERE = /^(vine|glow_lichen|sculk_vein|cobweb|light|structure_void|tripwire)$/;
const ON_FACE = /^end_rod$|lightning_rod$|shulker_box$|_cluster$|_amethyst_bud$/; // they point away from the face that was clicked
const LOOKS_MY_WAY = /_stairs$|_door$|_bed$|_fence_gate$|campfire$|^observer$/; // their facing is where the player looks
const TWO_HIGH = /_door$|^tall_|^large_fern$|^sunflower$|^lilac$|^rose_bush$|^peony$/;

const registries = new Map();
function dataFor(version) {
  if (!registries.has(version)) {
    const data = minecraftData(version);
    registries.set(version, { data, states: new Map(), hows: new Map() });
  }
  return registries.get(version);
}

/**
 * A state of the game as { name, props, full, solid }: full when its collision
 * box is the whole cell (what a torch can hang on, what pushes a door's hinge).
 */
export function describeState(stateId, version = VERSION) {
  const { data, states } = dataFor(version);
  if (!states.has(stateId)) {
    const block = data.blocksByStateId[stateId];
    let out = null;
    if (block) {
      const ref = data.blockCollisionShapes?.blocks?.[block.name];
      const boxes = data.blockCollisionShapes?.shapes?.[Array.isArray(ref) ? ref[stateId - block.minStateId] : ref];
      const { name, props } = parseBlock(blockOfState(stateId, version));
      out = { name, props, full: boxes?.length === 1 && boxes[0].join() === '0,0,0,1,1,1', solid: block.boundingBox === 'block' };
    }
    states.set(stateId, out);
  }
  return states.get(stateId);
}

/** One way of placing: the neighbour to click (as an offset), where on its face, and where to look (null: anywhere). */
function way(ref, { cx, cy, cz, yaw = null, pitch = null, full = false } = {}) {
  const delta = [0.5 - ref[0] * 0.5, 0.5 - ref[1] * 0.5, 0.5 - ref[2] * 0.5];
  if (cx !== undefined) delta[0] = cx;
  if (cy !== undefined && ref[1] === 0) delta[1] = cy;
  if (cz !== undefined) delta[2] = cz;
  return { ref, delta, yaw, pitch: pitch ?? (yaw === null ? null : 0), full };
}

/** Where to look so that the nearest of the six directions is this one. */
function lookAlong(side) {
  if (side === 'up') return { pitch: STEEP };
  if (side === 'down') return { pitch: -STEEP };
  return { yaw: YAW[side] };
}

function waysFor(name, props, data) {
  const f = props.facing;
  const sides = (o) => SIDES.map(([dx, dz]) => way([dx, 0, dz], o));
  const anySide = (o) => SIX.map((r) => way(r, o));
  if (name.endsWith('_stairs')) {
    const o = { yaw: YAW[f] };
    return props.half === 'top'
      ? { kind: 'stairs', prop: true, ways: [way(ABOVE, o), ...sides({ ...o, cy: 0.75 })] }
      : { kind: 'stairs', prop: true, ways: [way(BELOW, o), ...sides({ ...o, cy: 0.25 })] };
  }
  if (name.endsWith('_slab')) {
    if (props.type === 'top') return { kind: 'slab', prop: true, ways: [way(ABOVE), ...sides({ cy: 0.75 })] };
    // A double slab is two clicks on the same neighbour: the second fills the cell.
    if (props.type === 'double') return { kind: 'slab', prop: true, clicks: 2, ways: [way(BELOW), ...sides({ cy: 0.25 }), way(ABOVE)] };
    return { kind: 'slab', prop: true, ways: [way(BELOW), ...sides({ cy: 0.25 })] };
  }
  if (name.endsWith('_door')) {
    const right = props.hinge === 'right';
    const click = { north: { cx: right ? 0.75 : 0.25 }, south: { cx: right ? 0.25 : 0.75 }, east: { cz: right ? 0.75 : 0.25 }, west: { cz: right ? 0.25 : 0.75 } }[f];
    return { kind: 'door', late: true, extra: [ABOVE], ways: [way(BELOW, { yaw: YAW[f], full: true, ...click })] };
  }
  if (name.endsWith('_bed')) return { kind: 'bed', prop: true, extra: [SIDE[f]], ways: anySide({ yaw: YAW[f] }) };
  if (name.endsWith('_trapdoor')) {
    const top = props.half === 'top';
    return { kind: 'trapdoor', prop: true, ways: [way(SIDE[OPPOSITE[f]], { cy: top ? 0.75 : 0.25 }), way(top ? ABOVE : BELOW, { yaw: YAW[OPPOSITE[f]] })] };
  }
  if (ON_WALL.test(name)) return { kind: 'on_wall', ways: [way(SIDE[OPPOSITE[f]], { yaw: YAW[OPPOSITE[f]], full: true })] };
  if (/(^|_)torch$/.test(name)) return { kind: 'torch', ways: [way(BELOW, { pitch: -STEEP })] };
  if ('hanging' in props && name.endsWith('lantern')) {
    return { kind: 'lantern', ways: [props.hanging === 'true' ? way(ABOVE, { pitch: STEEP }) : way(BELOW, { pitch: -STEEP })] };
  }
  if ('face' in props && f) { // buttons, levers, grindstones
    if (props.face === 'wall') return { kind: 'face', ways: [way(SIDE[OPPOSITE[f]], { yaw: YAW[OPPOSITE[f]], full: true })] };
    return { kind: 'face', ways: [way(props.face === 'floor' ? BELOW : ABOVE, { yaw: YAW[f], pitch: props.face === 'floor' ? -TILTED : TILTED, full: true })] };
  }
  if ('rotation' in props) {
    // Sixteenths of a turn, read from where the player looks; a head looks back at the player, a sign and a banner away.
    const turn = Number(props.rotation) * Math.PI / 8;
    return { kind: 'rotation', ways: [way(BELOW, { yaw: /_head$|_skull$/.test(name) ? Math.PI - turn : -turn, pitch: -TILTED })] };
  }
  if ('axis' in props && name !== 'nether_portal') {
    return { kind: 'pillar', prop: true, ways: (props.axis === 'x' ? [SIDE.east, SIDE.west] : props.axis === 'z' ? [SIDE.south, SIDE.north] : [BELOW, ABOVE]).map((r) => way(r)) };
  }
  const collides = data.blocksByName[name]?.boundingBox === 'block';
  const refs = FROM_CEILING.test(name) ? [ABOVE] : ON_FLOOR.test(name) || (!collides && !ANYWHERE.test(name)) ? [BELOW] : SIX;
  const extra = props.half === 'lower' && TWO_HIGH.test(name) ? [ABOVE] : undefined;
  const prop = collides && !ON_FLOOR.test(name);
  if (f) {
    if (name === 'hopper') return { kind: 'into', prop, ways: [way(SIDE[f])] };
    if (ON_FACE.test(name)) return { kind: 'on_face', prop, ways: [way(SIDE[OPPOSITE[f]])] };
    const look = lookAlong(LOOKS_MY_WAY.test(name) ? f : name.endsWith('anvil') ? COUNTER[f] : OPPOSITE[f]);
    // A single chest next to another would join it, unless the player sneaks.
    return { kind: 'facing', prop, sneak: /chest$/.test(name) && props.type === 'single', ways: refs.map((r) => way(r, look)) };
  }
  return { kind: 'plain', prop, extra, ways: refs.map((r) => way(r)) };
}

// What the server works out by itself after placing. It is compared at the end, not while placing.
function settledProps(name) {
  if (name.endsWith('_stairs')) return ['shape'];
  if (name.endsWith('_wall')) return ['north', 'east', 'south', 'west', 'up'];
  if (/_fence$|glass_pane$|_bars$|^redstone_wire$|^tripwire$/.test(name)) return ['north', 'east', 'south', 'west'];
  if (/chest$/.test(name)) return ['type'];
  if (/rail$/.test(name)) return ['shape'];
  return [];
}

/**
 * How a written block gets there by hand:
 * { spec, name, props (all of them, defaults filled in), item, count, kind, ways, extra, clicks, late, prop, sneak,
 *   settled, as, partOf, reason }.
 * `ways` are the placements that give this state, best first. `extra` are the other cells it fills (a door's upper
 * half), `partOf` the offset to the cell this one comes with, `reason` why it cannot be placed by hand at all.
 * `prop` says a temporary block may serve as the neighbour (the block stays when that is taken away again), `late`
 * that it goes in after everything else, `as` what it is for its neighbours once it stands (null: nothing to click).
 */
export function placing(spec, version = VERSION) {
  const { data, hows } = dataFor(version);
  if (hows.has(spec)) return hows.get(spec);
  const state = describeState(stateIdOf(spec, version), version);
  const { name, props } = state;
  const how = { spec, name, props, item: null, count: 1, kind: 'plain', ways: [], extra: [], clicks: 1, late: false, prop: false, sneak: false,
    settled: new Set(settledProps(name)), as: state.solid && !REPLACEABLE.test(name) ? state : null, partOf: null, reason: null };
  // The blueprint knows which item makes which block.
  const cost = itemOf(spec);
  if (!cost) {
    if (props.half === 'upper') how.partOf = BELOW;
    else if (props.part === 'head') how.partOf = SIDE[OPPOSITE[props.facing]];
    else how.reason = `I do not know what item makes ${name}`;
  } else {
    how.item = cost.item;
    how.count = cost.count;
    if (NOT_BY_HAND.test(name)) how.reason = `${name} is not something I can place by hand`;
    else if (!data.itemsByName[how.item]) how.reason = `there is no item called ${how.item} to make ${name} from`;
    else Object.assign(how, waysFor(name, props, data));
    how.extra ??= [];
  }
  hows.set(spec, how);
  return how;
}

/** Clicking this neighbour with this slab in hand would fill the neighbour up instead of the cell. */
function merges(neighbour, how, w) {
  if (how.kind !== 'slab' || neighbour.name !== how.name || !neighbour.props || neighbour.props.type === 'double') return false;
  if (w.ref[1] !== 0) return neighbour.props.type === (w.ref[1] < 0 ? 'bottom' : 'top');
  return neighbour.props.type === 'bottom' ? w.delta[1] > 0.5 : w.delta[1] <= 0.5;
}

const PLAIN = SIX.map((r) => way(r));

/**
 * The ways of placing a cell that are open now, best first. at(x, y, z) says
 * what could be clicked there: nothing (falsy), something (true), or what
 * exactly ({ name, props, full }). A cell without `how` is a plain block.
 */
export function openWays(cell, at) {
  const how = cell.how;
  const out = [];
  for (const w of how ? how.ways : PLAIN) {
    const there = at(cell.x + w.ref[0], cell.y + w.ref[1], cell.z + w.ref[2]);
    if (!there) continue;
    if (there !== true && ((w.full && !there.full) || (how && merges(there, how, w)))) continue;
    out.push(w);
  }
  return out;
}

/**
 * The hinge the game will give a door placed here whatever is clicked, or
 * null when the click decides. at(dx, dy, dz) is the block at that offset
 * from the door's lower half, as { name, props, full }, or nothing.
 */
export function forcedHinge(name, facing, at) {
  const left = SIDE[COUNTER[facing]];
  const right = SIDE[CLOCKWISE[facing]];
  const full = (o, dy) => (at(o[0], dy, o[2])?.full ? 1 : 0);
  const door = (o) => { const b = at(o[0], 0, o[2]); return !!b && b.name === name && b.props?.half === 'lower'; };
  const pull = full(right, 0) + full(right, 1) - full(left, 0) - full(left, 1);
  if ((door(left) && !door(right)) || pull > 0) return 'right';
  if ((door(right) && !door(left)) || pull < 0) return 'left';
  return null;
}

/**
 * What it takes to hang a door as planned when its neighbours would hang it
 * the other way: null when nothing is needed, { spots } for the cells beside
 * it (offsets from its lower half) where a temporary full block evens the
 * neighbours out so that the click decides, or { why } when nothing will.
 * free(dx, dy, dz) says a temporary block could stand there.
 */
export function hingeHelp(name, facing, hinge, at, free = () => true) {
  const forced = forcedHinge(name, facing, at);
  if (!forced || forced === hinge) return null;
  const side = (h) => SIDE[h === 'left' ? COUNTER[facing] : CLOCKWISE[facing]];
  const [mine, theirs] = [side(hinge), side(forced)];
  const isFull = (o, dy) => !!at(o[0], dy, o[2])?.full;
  const b = at(mine[0], 0, mine[2]);
  // (forcedHinge puts the hinge away from a door on one side: the two make a pair.)
  if (b && b.name === name && b.props?.half === 'lower') return { why: `the door beside it makes the two a pair, with this one's hinge on the ${forced}` };
  const pull = isFull(theirs, 0) + isFull(theirs, 1) - isFull(mine, 0) - isFull(mine, 1);
  const spots = [0, 1].filter((dy) => !isFull(mine, dy) && !at(mine[0], dy, mine[2]) && free(mine[0], dy, mine[2])).map((dy) => [mine[0], dy, mine[2]]).slice(0, pull);
  if (spots.length < pull) return { why: `the blocks beside it put its hinge on the ${forced}, and the plan has it on the ${hinge}` };
  return { spots };
}

/** The block that is there is the block that was written, as far as placing decides it (the corner a stair takes, the arms of a fence are the server's). */
export function sameAsPlaced(got, how) {
  if (!got || got.name !== how.name) return false;
  for (const [k, v] of Object.entries(how.props)) if (!IGNORED.has(k) && !how.settled.has(k) && got.props[k] !== v) return false;
  return true;
}

/**
 * How what is there differs from what was planned, both as written blocks:
 * null, or { kind, props, text }. kind 'block' is another block altogether,
 * 'placed' an orientation the hands are answerable for, 'settled' only what
 * the server worked out from the neighbours.
 */
export function difference(want, got, version = VERSION) {
  const g = parseBlock(got);
  if (want === AIR) return AIRLIKE.test(g.name) ? null : { kind: 'block', props: [], text: `planned empty, there is ${g.name}` };
  const how = placing(want, version);
  if (g.name !== how.name) return { kind: 'block', props: [], text: `planned ${how.name}, there is ${AIRLIKE.test(g.name) ? 'nothing' : g.name}` };
  const full = describeState(stateIdOf(got, version), version);
  // Whether a shutter, a gate or a door stands open is part of how a building looks, so for
  // those `open` is compared after all.
  const counts = (k) => !IGNORED.has(k) || (k === 'open' && OPENED_BY_HAND.test(how.name));
  const off = Object.keys(how.props).filter((k) => counts(k) && full.props[k] !== how.props[k]);
  if (!off.length) return null;
  return {
    kind: off.every((k) => how.settled.has(k)) ? 'settled' : 'placed',
    props: off,
    text: `${how.name} ${off.map((k) => `${k}: planned ${how.props[k]}, is ${full.props[k]}`).join(', ')}`,
  };
}

/**
 * A blueprint as cells in the world, its 0 0 0 at `at`: { x, y, z, spec, item, how } for a block, { x, y, z, air }
 * for a cell that must be empty. The plan is settled first, and the other half of a door or a bed is written in
 * where the plan left it out or left it as air, since the game puts it there whatever the plan says.
 */
export function blueprintCells(plan, at = [0, 0, 0], limit = MAX_BLUEPRINT_CELLS, version = VERSION) {
  if (!plan || typeof plan[Symbol.iterator] !== 'function' || typeof plan.materials !== 'function') throw new Error('That is not a blueprint.');
  if (!plan.size) throw new Error('The blueprint is empty.');
  if (plan.size > limit) throw new Error(`The blueprint has ${plan.size} cells; the limit is ${limit}. Build it in parts.`);
  const [ax, ay, az] = triple(at, 'The place of the blueprint');
  const cells = new Map();
  for (const [x, y, z, spec] of settlePlan(plan, { version })) {
    const c = { x: x + ax, y: y + ay, z: z + az, spec };
    if (spec === AIR) c.air = true;
    else { c.how = placing(spec, version); c.item = c.how.item; }
    cells.set(key(c.x, c.y, c.z), c);
  }
  for (const c of [...cells.values()]) {
    if (!c.how || c.how.partOf) continue;
    for (const [dx, dy, dz] of c.how.extra) {
      const k = key(c.x + dx, c.y + dy, c.z + dz);
      const other = cells.get(k);
      if (other?.how?.partOf && other.how.name === c.how.name) continue;
      if (other && !other.air) {
        // Each cell gets its own descriptor here, so that this one's trouble is not every such door's.
        c.how = { ...c.how, reason: `its other half would be where the plan has ${other.how.name}` };
        continue;
      }
      const spec = writeBlock(c.how.name, c.how.kind === 'bed' ? { ...c.how.props, part: 'head' } : { ...c.how.props, half: 'upper' });
      cells.set(k, { x: c.x + dx, y: c.y + dy, z: c.z + dz, spec, how: placing(spec, version), item: null, implied: true });
    }
  }
  for (const c of cells.values()) {
    if (!c.how?.partOf) continue;
    const main = cells.get(key(c.x + c.how.partOf[0], c.y + c.how.partOf[1], c.z + c.how.partOf[2]));
    if (!main?.how || main.how.name !== c.how.name || main.how.partOf) c.how = { ...c.how, reason: `the other half of this ${c.how.name} is not in the plan` };
  }
  return [...cells.values()];
}

/**
 * What every cell of a plan should hold once built: [{ x, y, z, want }] in world coordinates. `around(x, y, z)`
 * gives the written block the world has at a place outside the plan (or nothing), so that a fence at the edge of
 * the plan is expected to reach for the wall that already stands next to it.
 */
export function expectations(plan, at = [0, 0, 0], around = () => null, version = VERSION) {
  const [ax, ay, az] = triple(at, 'The place of the blueprint');
  const padded = new Blueprint(plan.name).add(plan);
  for (const [x, y, z, spec] of plan) {
    if (spec === AIR || !placing(spec, version).settled.size) continue;
    for (const [dx, dy, dz] of SIX) {
      if (plan.has(x + dx, y + dy, z + dz)) continue;
      const there = around(x + dx + ax, y + dy + ay, z + dz + az);
      if (there && !AIRLIKE.test(parseBlock(there).name)) padded.set(x + dx, y + dy, z + dz, there);
    }
  }
  const settled = settlePlan(padded, { version });
  return blueprintCells(plan, at, Infinity, version).map((c) => ({
    x: c.x, y: c.y, z: c.z,
    want: c.implied ? c.spec : settled.get(c.x - ax, c.y - ay, c.z - az),
  }));
}

// --------------------------------------------------------------------- order

/** What a block in this cell could be placed against: 'below', 'side', 'above' or null. firm(x, y, z) says what is solid (or what exactly is there, see openWays). */
export function supportOf(cell, firm) {
  const w = openWays(cell, firm)[0];
  if (!w) return null;
  return w.ref[1] < 0 ? 'below' : w.ref[1] > 0 ? 'above' : 'side';
}

/**
 * Where one temporary block would give a cell something to be placed
 * against: { x, y, z, way }, or null. The spot must be empty (nothing at(),
 * and free() agrees) and must itself touch something other than the cell.
 */
export function propSpot(cell, at, free = () => true) {
  if (cell.how && !cell.how.prop) return null;
  for (const w of cell.how ? cell.how.ways : PLAIN) {
    const [x, y, z] = [cell.x + w.ref[0], cell.y + w.ref[1], cell.z + w.ref[2]];
    if (at(x, y, z) || !free(x, y, z)) continue;
    for (const [dx, dy, dz] of SIX) {
      if (x + dx === cell.x && y + dy === cell.y && z + dz === cell.z) continue;
      if (at(x + dx, y + dy, z + dz)) return { x, y, z, way: w };
    }
  }
  return null;
}

/**
 * How the cells of a plan come to have something to be placed against:
 * `held` (keys) get it from what is firm or from each other, in some order;
 * `propped` are the cells that need one temporary block first (after which
 * their neighbours hold on to them); `adrift` will never have anything.
 */
export function supportPlan(cells, firm, free = () => true) {
  const byKey = new Map(cells.map((c) => [key(c.x, c.y, c.z), c]));
  const held = new Set();
  // A cell that has its hold is, from then on, something for its neighbours to hold on to.
  const at = (x, y, z) => {
    const k = key(x, y, z);
    if (!held.has(k)) return firm(x, y, z);
    const c = byKey.get(k);
    return c.how ? c.how.as : true;
  };
  const spread = (queue) => {
    while (queue.length) {
      const c = queue.pop();
      for (const [dx, dy, dz] of SIX) {
        const k = key(c.x + dx, c.y + dy, c.z + dz);
        const n = byKey.get(k);
        if (n && !held.has(k) && supportOf(n, at)) { held.add(k); queue.push(n); }
      }
    }
  };
  const first = [...byKey].filter(([, c]) => supportOf(c, firm));
  for (const [k] of first) held.add(k);
  spread(first.map(([, c]) => c));
  const rest = () => [...byKey].filter(([k]) => !held.has(k)).map(([, c]) => c).sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  const propped = [];
  // (The temporary block may stand in a cell of the plan whose own turn has not come: it is gone again by then.)
  for (;;) {
    const next = rest().find((c) => propSpot(c, at, free));
    if (!next) break;
    propped.push(next);
    held.add(key(next.x, next.y, next.z));
    spread([next]);
  }
  return { held, propped, adrift: rest() };
}

/**
 * The cells (as keys) that will have something to hold on to when their turn
 * comes: those next to something firm, and those that reach such a cell
 * through their neighbours. The others float, whatever the order.
 */
export function anchored(cells, firm) {
  return supportPlan(cells, firm, () => false).held;
}

/**
 * The next cell to fill: the lowest layer first, and in it the cell nearest to
 * `from` (where the last block went) that has something to be placed against.
 * Null when no remaining cell has.
 */
export function pickNext(pending, firm, from, inReach = null) {
  let best = null;
  for (const c of pending) {
    // A door goes in after everything else: until then its doorway is the way in and out.
    const late = c.how?.late ? 1 : 0;
    if (best && (late > best.late || (late === best.late && c.y > best.cell.y))) continue;
    const against = supportOf(c, firm);
    if (!against) continue;
    // What can be done without a step comes before what needs a walk.
    const walk = inReach && !inReach(c) ? 1 : 0;
    const d = (c.x - from.x) ** 2 + (c.z - from.z) ** 2;
    const better = !best || late < best.late || c.y < best.cell.y || walk < best.walk || (walk === best.walk && (d < best.d
      || (d === best.d && (c.z < best.cell.z || (c.z === best.cell.z && c.x < best.cell.x)))));
    if (better) best = { cell: c, against, d, walk, late };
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
  const placed = new Map();
  const solid = (x, y, z) => {
    const c = placed.get(key(x, y, z));
    return c ? (c.how ? c.how.as : true) : firm(x, y, z);
  };
  const out = [];
  let cursor = from;
  for (;;) {
    const pick = pickNext(pending.values(), solid, cursor);
    if (!pick) break;
    const k = key(pick.cell.x, pick.cell.y, pick.cell.z);
    pending.delete(k);
    placed.set(k, pick.cell);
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
    // Every level of the column where a body can stand is a site: the top of
    // what is there, and also the floor under a roof that is half built.
    for (let y = top - 2; y >= low; y--) {
      if (!world.solid(col.x, y, col.z) || world.solid(col.x, y + 1, col.z) || world.solid(col.x, y + 2, col.z)) continue;
      const base = y + 1;
      if (/^(water|lava)$/.test(world.name(col.x, base, col.z) ?? '')) continue;
      // Under an eave or a ceiling the pillar ends where the head meets it, and serves only what is in reach from there.
      let roof = base + MAX_PILLAR;
      for (let h = base + 2; h <= base + MAX_PILLAR + 2; h++) if (world.solid(col.x, h, col.z)) { roof = h - 2; break; }
      const serves = col.near.filter((c) => c.y >= base - 1 && eyeDistance({ x: col.x, y: Math.max(base, Math.min(roof, c.y - 1)), z: col.z }, c) <= PLAN_REACH + 0.1);
      if (!serves.length) continue;
      sites.push({
        x: col.x, z: col.z, base, serves,
        inside: !!enclosed(col.x, base, col.z),
        far: from ? Math.hypot(col.x - from.x, col.z - from.z) : 0,
      });
    }
  }
  return sites.sort((a, b) => (a.inside - b.inside) || (b.serves.length - a.serves.length) || (a.far - b.far) || (a.z - b.z) || (a.x - b.x) || (b.base - a.base));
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
  if (s.redone) parts.push(`${s.redone === 1 ? 'Once' : `${s.redone} times`} a block of mine came out turned another way than planned; I took it back and tried again.`);
  if (s.cleared) parts.push(`Dug out ${plural(s.cleared, 'cell')} that the plan wants empty.`);
  parts.push(`Already right: ${s.already}.`);
  if (s.failed.length) {
    parts.push(`Failed ${s.failed.length}: ${cellList(s.failed)}.`);
  } else {
    parts.push('Failed: none.');
  }
  if (s.scaffoldPlaced || s.scaffoldLeft.length || s.scaffoldBefore || s.propped) {
    const left = s.scaffoldLeft.length
      ? `${s.scaffoldLeft.length} still ${s.scaffoldLeft.length === 1 ? 'stands' : 'stand'} at ${s.scaffoldLeft.slice(0, 12).map((p) => `${p.x} ${p.y} ${p.z}`).join('; ')}${s.scaffoldLeft.length > 12 ? '; ...' : ''}`
      : 'none is left';
    const did = [`I climbed on ${plural(s.scaffoldPlaced, `${s.scaffold} block`)}`];
    if (s.propped) did.push(`set ${s.propped} more as temporary ${s.propped === 1 ? 'support' : 'supports'}`);
    if (s.scaffoldBefore) did.push(`found ${s.scaffoldBefore} of mine from a build that was cut short`);
    parts.push(`Scaffolding: ${did.join(', ')}${did.length > 1 ? ',' : ''} and removed ${s.scaffoldRemoved}; ${left}.`);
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

/**
 * Where a walk from this position may start, for walkable: the cell of the feet, the one above (on a slab),
 * and the cells around, since a body on a ladder or in a doorway stands in a cell that is no place to stand.
 */
function startsAt(me) {
  const out = [];
  for (const [dx, dz] of [[0, 0], ...SIDES]) for (const dy of [0, 1, -1]) out.push({ x: me.x + dx, y: me.y + dy, z: me.z + dz });
  return out;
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
      v = b ? { name: b.name, solid: b.boundingBox === 'block', id: b.stateId } : { name: null, solid: false, id: 0 };
      this.cache.set(k, v);
    }
    return v;
  }

  name(x, y, z) { return this.at(x, y, z).name; }

  solid(x, y, z) { return this.at(x, y, z).solid; }

  /** What a block could be placed against here: nothing, or the block as { name, props, full }. */
  support(x, y, z) {
    const v = this.at(x, y, z);
    return v.solid && !REPLACEABLE.test(v.name) ? describeState(v.id, this.bot.version) : null;
  }
}

/** The same question asked of the world as it is this instant, for the moment of placing. */
export function liveSupport(bot, x, y, z) {
  const b = bot.blockAt(new Vec3(x, y, z), false);
  return b && b.boundingBox === 'block' && !REPLACEABLE.test(b.name) ? describeState(b.stateId, bot.version) : null;
}

/** Any block at a place that is more than air, as { name, props, full }. */
export function besideAt(bot, x, y, z) {
  const b = bot.blockAt(new Vec3(x, y, z), false);
  return b && !REPLACEABLE.test(b.name) ? describeState(b.stateId, bot.version) : null;
}

/** The block as the game writes it, without the properties that say nothing about how it was placed. */
export function written(block, version) {
  const d = describeState(block.stateId, version);
  if (!d) return block.name;
  return writeBlock(d.name, Object.fromEntries(Object.entries(d.props).filter(([k]) => !IGNORED.has(k))));
}

/** The cell holds what the plan wants, as far as placing decides it. */
export function cellRight(block, cell, version) {
  if (!block) return false;
  if (cell.air) return AIRLIKE.test(block.name);
  if (!cell.how) return isRight(block.name, cell.item);
  return sameAsPlaced(describeState(block.stateId, version), cell.how);
}

export const extrasOf = (cell) => (cell.how?.extra ?? []).map(([dx, dy, dz]) => ({ x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }));

/**
 * The way to place a cell now, as the world is this instant: { way },
 * { way: null } when no neighbour serves yet, or { blocked: why } when
 * waiting will not help.
 */
export function wayFor(bot, cell) {
  const how = cell.how;
  if (how?.kind === 'door') {
    // (Whoever places it has evened the neighbours out where that could be done; this is the last look before the click.)
    const forced = forcedHinge(how.name, how.props.facing, (dx, dy, dz) => besideAt(bot, cell.x + dx, cell.y + dy, cell.z + dz));
    if (forced && forced !== how.props.hinge) return { blocked: `the blocks beside it put its hinge on the ${forced}, and the plan has it on the ${how.props.hinge}` };
  }
  let first = null;
  for (const w of openWays(cell, (x, y, z) => liveSupport(bot, x, y, z))) {
    // A neighbour that opens when clicked is the second choice: it takes a sneak.
    const b = bot.blockAt(new Vec3(cell.x + w.ref[0], cell.y + w.ref[1], cell.z + w.ref[2]), false);
    if (!INTERACTIVE.test(b.name)) return { way: w };
    first ??= w;
  }
  return { way: first };
}

/** Why a cell has no way of being placed, in words that fit its kind. */
export function lacks(cell) {
  const kind = cell.how?.kind;
  if (kind === 'on_wall' || (kind === 'face' && cell.how.props.face === 'wall')) return 'the block it hangs on is not there';
  if (kind === 'lantern' && cell.how.props.hanging === 'true') return 'nothing above it to hang from';
  if (cell.how && cell.how.ways.length === 1 && cell.how.ways[0].ref[1] < 0) return 'nothing under it to stand on';
  if (cell.how && cell.how.kind !== 'plain') return `no neighbour to place it against that gives ${cell.spec}`;
  return 'nothing to place it against';
}

/** Who stands in a cell so that no block can appear there (a name or a kind of creature), or null. */
export function occupantOf(bot, cell) {
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || e.name === 'item' || e.type === 'orb') continue;
    const w = (e.width ?? 0.6) / 2;
    const p = e.position;
    if (p.x + w > cell.x && p.x - w < cell.x + 1 && p.z + w > cell.z && p.z - w < cell.z + 1 && p.y + (e.height ?? 1.8) > cell.y && p.y < cell.y + 1) {
      return e.username ?? e.name ?? 'creature';
    }
  }
  return null;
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
  const s = { cells, right: [], toPlace: [], toClear: [], empty: 0, dig: 0, occupied: [], need: new Map(), lacking: [], high: [], propped: [], adrift: [], scaffold: null, scaffoldNeed: 0, scaffoldHave: 0, noPillar: 0 };
  for (const item of new Set(cells.filter((c) => !c.how && !c.air).map((c) => c.item))) {
    if (!bot.registry.itemsByName[item]) throw new Error(`I know no item called "${item}".`);
    if (!bot.registry.blocksByName[item]) throw new Error(`${item} is not a block I can place from a plan.`);
  }
  const hint = (name) => (natural(name) && !replace ? ', natural terrain: replace would dig it out' : '');
  for (const c of cells) {
    const at = world.at(c.x, c.y, c.z);
    const name = at.name;
    if (name === null) {
      const far = Math.round(bot.entity.position.distanceTo(new Vec3(c.x, c.y, c.z)));
      throw new Error(`I cannot see ${c.x} ${c.y} ${c.z} from here (${far} m away). Walk closer first.`);
    }
    if (c.air) {
      if (AIRLIKE.test(name)) s.empty++;
      else if (replace && natural(name)) s.toClear.push(c);
      else s.occupied.push({ ...c, reason: `the plan wants it empty, and ${name} is there${hint(name)}` });
      continue;
    }
    if (c.how?.reason) { s.occupied.push({ ...c, reason: c.how.reason }); continue; }
    if (c.how?.partOf) continue; // it comes with its other half
    const there = { name, stateId: at.id };
    if (cellRight(there, c, bot.version)) { s.right.push(c); continue; }
    // One slab of a double is no obstacle: the second completes it.
    const half = c.how?.clicks === 2 && name === c.how.name;
    let why = null;
    if (!REPLACEABLE.test(name) && !half && !(replace && natural(name))) {
      why = name === c.how?.name ? `occupied by ${written(there, bot.version)}, which is turned another way and was not placed by this build` : `occupied by ${name}${hint(name)}`;
    }
    for (const e of extrasOf(c)) {
      const other = world.name(e.x, e.y, e.z);
      if (other === null || (!REPLACEABLE.test(other) && !(replace && natural(other)))) why ??= `its other half at ${e.x} ${e.y} ${e.z} is occupied by ${other ?? 'what I cannot see'}${hint(other ?? '')}`;
    }
    if (why) { s.occupied.push({ ...c, reason: why }); continue; }
    s.toPlace.push(c);
    if (!REPLACEABLE.test(name) && !half) s.dig++;
    s.need.set(c.item, (s.need.get(c.item) ?? 0) + (half ? 1 : c.how?.count ?? 1));
  }
  const have = (name) => body.carried(name).reduce((n, it) => n + it.count, 0);
  for (const [item, n] of s.need) {
    const h = have(item);
    if (h < n) s.lacking.push(`${item} x${n - h} (need ${n}, have ${h})`);
  }
  // A cell that will have nothing to be placed against, even with the rest
  // built, gets a temporary block of scaffolding if there is a place for one.
  const support = supportPlan(s.toPlace, (x, y, z) => world.support(x, y, z), (x, y, z) => REPLACEABLE.test(world.name(x, y, z) ?? ''));
  const hold = support.held;
  s.propped = support.propped;
  s.adrift = support.adrift;
  // What cannot be reached from anywhere the body can walk to today needs a
  // pillar. (The top of a tower half built is a place to stand, but no walk leads there.)
  const b = bounds(cells);
  const box = { x0: b.x0 - 6, x1: b.x1 + 6, y0: b.y0 - 8, y1: b.y1 + 4, z0: b.z0 - 6, z1: b.z1 + 6 };
  const me = bot.entity.position.floored();
  const away = Math.max(box.x0 - me.x, me.x - box.x1, box.z0 - me.z, me.z - box.z1, box.y0 - me.y, me.y - box.y1, 0);
  let starts;
  // (Just after arriving from far away, the ground under my own feet may not have been sent yet.)
  if (away <= 40 && world.name(me.x, me.y - 1, me.z) !== null) {
    // From where I stand, with the box stretched to take me in.
    box.x0 = Math.min(box.x0, me.x - 1); box.x1 = Math.max(box.x1, me.x + 1);
    box.y0 = Math.min(box.y0, me.y - 1); box.y1 = Math.max(box.y1, me.y + 2);
    box.z0 = Math.min(box.z0, me.z - 1); box.z1 = Math.max(box.z1, me.z + 1);
    starts = startsAt(me);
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
    // A pillar may stand under what is already built, but not in a column that still has a cell out of reach.
    const planColumns = new Set((cells.some((c) => c.how || c.air) ? s.high : cells).map((c) => `${c.x},${c.z}`));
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
  }
  // A door whose hinge the finished walls would put on the other side gets a block or two beside it while it is hung.
  const byKey = new Map(cells.map((c) => [key(c.x, c.y, c.z), c]));
  s.hinges = 0;
  for (const c of s.toPlace) {
    if (c.how?.kind !== 'door') continue;
    const help = hingeHelp(c.how.name, c.how.props.facing, c.how.props.hinge, (dx, dy, dz) => {
      const p = byKey.get(key(c.x + dx, c.y + dy, c.z + dz));
      if (p?.air) return null;
      if (p) return p.how ? { name: p.how.name, props: p.how.props, full: !!p.how.as?.full } : { name: p.item, props: {}, full: true };
      const v = world.at(c.x + dx, c.y + dy, c.z + dz);
      return v.name && !REPLACEABLE.test(v.name) ? describeState(v.id, bot.version) : null;
    });
    if (help?.spots) s.hinges += help.spots.length;
  }
  // A temporary block is dug away from where I stand, and falls where it stood: one each.
  s.scaffoldNeed += s.propped.length + s.hinges;
  if (s.scaffoldNeed) {
    const what = [s.high.length ? `${plural(s.high.length, 'cell')} out of reach` : '', s.propped.length ? `${plural(s.propped.length, 'cell')} with nothing to be placed against` : '',
      s.hinges ? 'a door to be hung against its neighbours' : ''].filter(Boolean).join(' and ');
    if (!s.scaffold) {
      s.lacking.push(free.length
        ? `scaffolding for ${what} (about ${s.scaffoldNeed} ${free.join(' or ')}, have none)`
        : `scaffolding for ${what} (the plan itself uses ${SCAFFOLD.join(' and ')}, which is all I use for it)`);
    } else if (s.scaffoldHave < s.scaffoldNeed) {
      s.lacking.push(`${s.scaffold} for scaffolding x${s.scaffoldNeed - s.scaffoldHave} (need about ${s.scaffoldNeed}, have ${s.scaffoldHave})`);
    }
  }
  return s;
}

function surveyText(s) {
  const b = bounds(s.cells);
  const lines = [];
  lines.push(`Plan: ${plural(s.cells.length, 'cell')}, x ${b.x0} to ${b.x1}, y ${b.y0} to ${b.y1}, z ${b.z0} to ${b.z1}.`);
  lines.push(`Already right: ${s.right.length}. To place: ${s.toPlace.length}${s.dig ? `, of which ${s.dig} after digging out natural terrain` : ''}.`);
  const air = s.cells.filter((c) => c.air).length;
  if (air) lines.push(`Cells the plan wants empty: ${air}, of which ${s.empty} are${s.toClear.length ? `, and ${s.toClear.length} I would dig out` : ''}.`);
  if (s.need.size) lines.push(`Cost: ${[...s.need.entries()].map(([n, c]) => `${n} x${c}`).join(', ')}.`);
  if (s.occupied.length) {
    lines.push(`In the way and left alone: ${s.occupied.length}: ${cellList(s.occupied)}.`);
  }
  if (s.high.length) {
    lines.push(`Out of reach from the ground: ${plural(s.high.length, 'cell')}${s.scaffold ? `; I would climb on about ${s.scaffoldNeed - s.propped.length - s.hinges} ${s.scaffold} (have ${s.scaffoldHave}) and take it down again` : ''}${s.noPillar ? `; for ${s.noPillar} of them I see no place for a pillar yet, and will look again from under what is built by then` : ''}.`);
  }
  const spots = (list) => `${list.slice(0, 6).map((c) => `${c.x} ${c.y} ${c.z}`).join('; ')}${list.length > 6 ? '; ...' : ''}`;
  if (s.propped.length) {
    lines.push(`Nothing to be placed against: ${plural(s.propped.length, 'cell')} (${spots(s.propped)}); for each I would set one temporary block and take it away again.`);
  }
  if (s.adrift.length) {
    lines.push(`Nothing to hold on to: ${plural(s.adrift.length, 'cell')} cannot be placed as written even with the rest built, and will fail (${spots(s.adrift)}).`);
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
    // What will stand in the way of walking once the plan is built (a torch or an empty cell will not).
    this.planKeys = new Set(cells.filter((c) => !c.air && (!c.how || c.how.as)).map((c) => key(c.x, c.y, c.z)));
    const b = bounds(cells);
    this.box = { x0: b.x0 - 2, x1: b.x1 + 2, z0: b.z0 - 2, z1: b.z1 + 2 };
    this.reach = { x0: b.x0 - 6, x1: b.x1 + 6, y0: b.y0 - 8, y1: b.y1 + 4, z0: b.z0 - 6, z1: b.z1 + 6 };
    this.pending = new Map(plan.toPlace.map((c) => [key(c.x, c.y, c.z), c]));
    this.toClear = plan.toClear ?? [];
    this.seeds = new Set((plan.propped ?? []).map((c) => key(c.x, c.y, c.z))); // cells the survey saw no neighbour for
    this.placedHere = new Set(); // cells this run put a block in: those it may take back when they came out wrong
    this.looked = null; // the look the server has from me, while nothing else has turned my head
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
      toPlace: plan.toPlace.length, placed: [], already: plan.right.length, dug: 0, cleared: 0, redone: 0,
      failed: plan.occupied.map((o) => ({ x: o.x, y: o.y, z: o.z, reason: o.reason })),
      scaffold: plan.scaffold ?? this.mine.values().next().value?.name ?? 'scaffold',
      scaffoldPlaced: 0, propped: 0, scaffoldBefore: this.mine.size, scaffoldRemoved: 0, scaffoldLeft: [], stand: null, inside: false,
    };
  }

  /** What could be clicked at a place, as the world is this instant. */
  live(x, y, z) { return liveSupport(this.bot, x, y, z); }

  right(block, cell) { return cellRight(block, cell, this.bot.version); }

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
    if (touches(p, cell) || extrasOf(cell).some((e) => touches(p, e))) return false;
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
    // Not where the other half of a door or a bed will be, either.
    const extras = extrasOf(cell);
    const all = standSpots(cell, this.world).filter((s) => !extras.some((e) => e.x === s.x && e.z === s.z && e.y >= s.y - 1 && e.y <= s.y + 1));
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

  /**
   * The way to place a cell now: { way }, { way: null } when no neighbour
   * serves yet, or { blocked: why } when waiting will not help.
   */
  wayFor(cell) { return wayFor(this.bot, cell); }

  /** Why a cell has no way of being placed, in words that fit its kind. */
  lacks(cell) { return lacks(cell); }

  /** Turn the head and let the server know before the click that depends on it. */
  async turn(yaw, pitch) {
    const bot = this.bot;
    const to = { yaw: yaw ?? bot.entity.yaw, pitch: pitch ?? 0 };
    // Still looking there since the last time (a walk or a dig in between would have turned the head)?
    const l = this.looked;
    if (l && l.yaw === to.yaw && l.pitch === to.pitch && l.headYaw === bot.entity.yaw && l.headPitch === bot.entity.pitch) return;
    await bot.look(to.yaw, to.pitch, true);
    // The look goes out with the next physics tick, and the click must not overtake it.
    await sleep(110);
    this.looked = { ...to, headYaw: bot.entity.yaw, headPitch: bot.entity.pitch };
  }

  /** One click of the item in my hand, as this way of placing says. Returns when the cell changed or the wait ran out. */
  async click(cell, w, sneak = false) {
    const bot = this.bot;
    const ref = bot.blockAt(new Vec3(cell.x + w.ref[0], cell.y + w.ref[1], cell.z + w.ref[2]));
    if (!ref) return;
    const before = this.block(cell)?.stateId;
    const quiet = sneak || INTERACTIVE.test(ref.name);
    this.body.busyHands = true;
    try {
      if (w.yaw === null && w.pitch === null) {
        // Any look will do, so look at what I am doing, as a player would.
        this.looked = null;
        await bot.lookAt(ref.position.offset(w.delta[0], w.delta[1], w.delta[2]), true);
      } else {
        await this.turn(w.yaw, w.pitch);
      }
      if (quiet) { bot.setControlState('sneak', true); await sleep(150); }
      await bot._genericPlace(ref, new Vec3(-w.ref[0], -w.ref[1], -w.ref[2]), { delta: new Vec3(w.delta[0], w.delta[1], w.delta[2]), forceLook: 'ignore', swingArm: 'right' });
      await until(() => this.block(cell)?.stateId !== before, 1200);
    } catch (e) {
      if (this.job.cancelled) this.check();
    } finally {
      if (quiet) bot.setControlState('sneak', false);
      this.body.busyHands = false;
    }
  }

  count(name) { return this.body.carried(name).reduce((n, it) => n + it.count, 0); }

  /**
   * Break a block of mine that came out wrong and get its item back for the
   * next try. Returns null, or why the block is still there.
   */
  async takeBack(cell, mayWalk) {
    const bot = this.bot;
    const had = this.count(cell.item);
    if (await this.digOut(cell, 'block I placed')) return 'I could not take it back';
    this.looked = null;
    if (await until(() => this.count(cell.item) > had, 700)) return null;
    if (!mayWalk) return null;
    // It lies where it fell. A few steps fetch it; if not, the next try uses another one, if I have one.
    const at = new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5);
    const drop = Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(at) < 3.5)
      .sort((a, b) => a.position.distanceTo(at) - b.position.distanceTo(at))[0];
    if (!drop) return null;
    // Right onto it: from the next block over, an item at the far edge of its own is out of my reach.
    const p = drop.position.floored();
    await this.walk(new goals.GoalBlock(p.x, p.y, p.z), 4);
    await until(() => this.count(cell.item) > had, 1500);
    return null;
  }

  async digOut(pos, label, gone = REPLACEABLE) {
    const bot = this.bot;
    for (let n = 0; n < 4; n++) {
      this.check();
      const b = this.block(pos);
      if (!b || gone.test(b.name)) return null;
      this.looked = null;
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
    return b && !gone.test(b.name) ? `I could not dig out the ${label ?? b.name}` : null;
  }

  occupant(cell) { return occupantOf(this.bot, cell); }

  /**
   * Fill one cell. Returns { done: 'placed' | 'right' }, { fail: reason } for
   * good, or { defer: { code, reason } } when it may still work later (from a
   * pillar, or once a neighbour is there).
   */
  async attempt(cell, mayWalk) {
    if (cell.how?.kind !== 'door') return this.place(cell, mayWalk);
    // A door between unequal neighbours hangs on the side with more full
    // blocks, whatever is clicked. When the plan wants it on the other side,
    // temporary blocks there even the two sides out for the moment of placing.
    const there = this.block(cell);
    if (!there || this.right(there, cell)) return this.place(cell, mayWalk);
    const temps = [];
    try {
      if (!this.canWork(cell, false) && mayWalk) await this.approach(cell, false);
      const help = hingeHelp(cell.how.name, cell.how.props.facing, cell.how.props.hinge,
        (dx, dy, dz) => this.beside(cell.x + dx, cell.y + dy, cell.z + dz),
        (dx, dy, dz) => !touches(this.bot.entity.position, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }));
      if (help?.why) return { fail: help.why };
      if (help && !this.scaffold) return { fail: `the blocks beside it put its hinge on the other side than planned, and I carry no ${SCAFFOLD.join(' or ')} to even them out for a moment` };
      for (const [dx, dy, dz] of help?.spots ?? []) {
        const prop = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
        if (!(await this.setProp(prop, cell))) return { fail: 'the blocks beside it put its hinge on the other side than planned, and I could not set a block against that' };
        temps.push(prop);
      }
      return await this.place(cell, mayWalk);
    } finally {
      for (const prop of temps.reverse()) if (!this.job.cancelled) await this.dropProp(prop);
    }
  }

  /** Any block at a place that is more than air, as { name, props, full }. */
  beside(x, y, z) { return besideAt(this.bot, x, y, z); }

  /** One temporary block of scaffolding at a place, against anything but the cell it serves. True when it stands. */
  async setProp(prop, cell) {
    const served = [cell, ...extrasOf(cell)];
    const w = openWays(prop, (x, y, z) => (served.some((c) => c.x === x && c.y === y && c.z === z) ? null : this.live(x, y, z)))[0];
    if (!w || (await this.hold(this.scaffold))) return false;
    this.mine.set(key(prop.x, prop.y, prop.z), { ...prop, name: this.scaffold });
    await this.click(prop, w);
    if (this.block(prop)?.name !== this.scaffold) await sleep(300);
    if (this.block(prop)?.name !== this.scaffold) return false; // it stays on my list in case the block shows up late
    this.stats.propped++;
    this.trace(`${cell.x} ${cell.y} ${cell.z}: temporary ${this.scaffold} at ${prop.x} ${prop.y} ${prop.z}`);
    return true;
  }

  async dropProp(prop) {
    if (await this.digOut(prop, 'temporary support')) return;
    this.mine.delete(key(prop.x, prop.y, prop.z));
    this.stats.scaffoldRemoved++;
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
      this.body.busyHands = true;
      try {
        await within(this.bot.activateBlock(b), 3000);
      } catch (e) {
        if (this.job.cancelled) this.check();
      } finally {
        this.body.busyHands = false;
      }
      await sleep(250);
    }
  }

  /** The placing itself, for attempt. */
  async place(cell, mayWalk) {
    this.check();
    const bot = this.bot;
    const k = key(cell.x, cell.y, cell.z);
    const there = this.block(cell);
    if (!there) return { fail: 'that spot is no longer loaded' };
    if (this.right(there, cell)) {
      if (this.canWork(cell, false)) await this.ajar(cell);
      return { done: 'right' };
    }
    if (this.mine.has(k) && there.name === this.mine.get(k).name) return { defer: { code: 'nosupport', reason: 'my own scaffolding stands there' } };
    const how = cell.how;
    const half = how?.clicks === 2 && there.name === how.name; // one slab of a double is there already
    const digging = !REPLACEABLE.test(there.name) && !half;
    // What this run placed itself and got wrong it may take back; anything else that is there stays.
    const mineToRedo = digging && this.placedHere.has(k);
    if (digging && !mineToRedo && !(this.replace && natural(there.name))) return { fail: `occupied by ${there.name}` };
    const extras = extrasOf(cell);
    for (const e of extras) {
      const b = this.block(e);
      if (!b || (!REPLACEABLE.test(b.name) && !(this.replace && natural(b.name)))) return { fail: `its other half at ${e.x} ${e.y} ${e.z} is occupied by ${b?.name ?? 'what I cannot see'}` };
    }
    const getThere = async () => {
      if (this.canWork(cell, digging)) return null;
      if (touches(bot.entity.position, cell, 0.12) && !touches({ x: Math.floor(bot.entity.position.x) + 0.5, y: bot.entity.position.y, z: Math.floor(bot.entity.position.z) + 0.5 }, cell)) await this.centre();
      if (this.canWork(cell, digging)) return null;
      if (!mayWalk) return { code: 'nospot', reason: 'out of reach' };
      return this.approach(cell, digging);
    };
    const far = await getThere();
    if (far) return { defer: far };
    let hole = '';
    if (mineToRedo) {
      this.stats.redone++;
      const why = await this.takeBack(cell, mayWalk);
      if (why) return { fail: `it came out as ${written(there, bot.version)}, and ${why}` };
    } else if (digging) {
      const why = await this.digOut(cell, there.name);
      if (why) return { fail: why };
      this.stats.dug++;
      hole = `; the ${there.name} that was there is dug out`;
    }
    for (const e of extras) {
      const b = this.block(e);
      if (!b || REPLACEABLE.test(b.name)) continue;
      const why = await this.digOut(e, b.name);
      if (why) return { fail: why };
      this.stats.dug++;
    }
    let wrong = null;
    for (let tries = 0, clicks = 0; tries < 3 && clicks < 8; clicks++) {
      this.check();
      const away = await getThere(); // fetching a block I took back may have led me off
      if (away) return { defer: away };
      const pick = this.wayFor(cell);
      if (pick.blocked) return { fail: `${pick.blocked}${hole}` };
      if (!pick.way) return { defer: { code: 'nosupport', reason: `${this.lacks(cell)}${hole}` } };
      if (touches(bot.entity.position, cell) || extras.some((e) => touches(bot.entity.position, e))) return { defer: { code: 'nowalk', reason: `I could not get out of the cell${hole}` } };
      const empty = await this.hold(cell.item);
      if (empty) return { fail: `${empty}${wrong ? ` (it came out as ${wrong} and I took it back)` : ''}${hole}` };
      const before = this.block(cell)?.stateId;
      await this.click(cell, pick.way, how?.sneak);
      await sleep(60);
      let now = this.block(cell);
      if (now?.stateId === before) { await sleep(300); now = this.block(cell); }
      if (!now) return { fail: 'that spot is no longer loaded' };
      if (this.right(now, cell)) { this.placedHere.add(k); await this.ajar(cell); return { done: 'placed' }; }
      if (now.stateId === before) { tries++; continue; } // nothing came of the click
      this.placedHere.add(k);
      if (how?.clicks === 2 && now.name === how.name) continue; // the first slab of two
      // It came out another way than written. It is mine, so I may take it back and try again.
      wrong = written(now, bot.version);
      this.trace(`${cell.x} ${cell.y} ${cell.z}: came out as ${wrong}, wanted ${cell.spec ?? cell.item}`);
      this.stats.redone++;
      tries++;
      const why = await this.takeBack(cell, mayWalk);
      if (why) return { fail: `it came out as ${wrong}, and ${why}` };
    }
    if (wrong) return { fail: `it came out as ${wrong} each time I tried, and I took it back${hole}` };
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

  /** The cells the plan wants empty and the survey found full of earth: dug out, the highest first, so that nothing is undermined. */
  async clearAir() {
    const todo = [...this.toClear].sort((a, b) => b.y - a.y || a.z - b.z || a.x - b.x);
    while (todo.length) {
      this.check();
      // Of the highest layer left, the nearest: one walk serves many cells.
      const me = this.bot.entity.position;
      let at = 0;
      for (let i = 1; i < todo.length && todo[i].y === todo[0].y; i++) {
        if (Math.hypot(todo[i].x - me.x, todo[i].z - me.z) < Math.hypot(todo[at].x - me.x, todo[at].z - me.z)) at = i;
      }
      const [cell] = todo.splice(at, 1);
      const there = this.block(cell);
      if (!there || AIRLIKE.test(there.name)) continue;
      const fail = (reason) => this.stats.failed.push({ x: cell.x, y: cell.y, z: cell.z, reason });
      if (!natural(there.name)) { fail(`the plan wants it empty, and ${there.name} is there`); continue; }
      if (!this.canWork(cell, true)) {
        const why = await this.approach(cell, true);
        if (why) { fail(`the plan wants it empty; ${why.reason}`); continue; }
      }
      const why = await this.digOut(cell, there.name, AIRLIKE);
      if (why) fail(why);
      else this.stats.cleared++;
      this.trace(`${cell.x} ${cell.y} ${cell.z} empty: ${why ?? 'dug out'}`);
    }
  }

  /** The waiting cells that have something to be placed against by now and somewhere to stand for them. */
  ready(high) {
    const firm = (x, y, z) => this.world.support(x, y, z);
    this.world.clear();
    const todo = new Map();
    for (const [k, h] of high) {
      if (h.code === 'nowalk' || h.cell.how?.late) continue;
      if (supportOf(h.cell, firm) && standSpots(h.cell, this.world).length) todo.set(k, h.cell);
    }
    for (const k of todo.keys()) high.delete(k);
    return todo;
  }

  /**
   * Give one cell that has nothing to be placed against a temporary block of
   * scaffolding, place the cell, and take the block away again. Returns what
   * attempt returns, or null when there is no such spot within reach.
   */
  async propUp(cell, mayWalk) {
    if (!this.scaffold) return null;
    const bot = this.bot;
    if (!this.canWork(cell, false)) {
      if (!mayWalk || (await this.approach(cell, false))) return null;
    }
    const at = (x, y, z) => this.live(x, y, z);
    const free = (x, y, z) => {
      const b = bot.blockAt(new Vec3(x, y, z), false);
      return !!b && REPLACEABLE.test(b.name) && !touches(bot.entity.position, { x, y, z });
    };
    const spot = propSpot(cell, at, free);
    if (!spot) return null;
    const prop = { x: spot.x, y: spot.y, z: spot.z };
    if (!(await this.setProp(prop, cell))) return null;
    try {
      return await this.attempt(cell, false);
    } finally {
      if (!this.job.cancelled) await this.dropProp(prop);
    }
  }

  /** A temporary support for one of the cells that wait for a neighbour that will never come, the lowest first. True when one got placed. */
  async propOne(high, mayWalk, only = () => true) {
    const firm = (x, y, z) => this.world.support(x, y, z);
    this.world.clear();
    const me = this.bot.entity.position;
    const stuck = [...high.values()].map((h) => h.cell)
      .filter((c) => !c.how?.late && only(c) && (c.how ? c.how.prop : true) && !supportOf(c, firm))
      .sort((a, b) => a.y - b.y || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    for (const cell of stuck.slice(0, 8)) {
      this.check();
      const r = await this.propUp(cell, mayWalk);
      if (!r) continue;
      this.trace(`${cell.x} ${cell.y} ${cell.z} ${cell.item} on a temporary support: ${r.done ?? r.fail ?? `later (${r.defer.reason})`}`);
      this.settle(cell, r, high);
      if (r.done) return true;
    }
    return false;
  }

  /** Everything that can be done standing on the ground (or on what is already built), of these cells. */
  async fromTheGround(high, cells) {
    const firm = (x, y, z) => this.world.support(x, y, z);
    let todo = new Map(cells);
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
      for (const [k, cell] of todo) high.set(k, { cell, code: 'nosupport', reason: this.lacks(cell) });
      if (this.stats.placed.length === before) break;
      // What was built may now carry me, or give a neighbour something to hold on to.
      todo = this.ready(high);
      if (!todo.size) break;
    }
  }

  /** From here, without a step: every waiting cell in reach that has something to be placed against, lowest first. */
  async fromHere(high) {
    const firm = (x, y, z) => this.world.support(x, y, z);
    const passed = new Set();
    for (;;) {
      this.check();
      this.world.clear();
      const ready = [...high.entries()].filter(([k, h]) => !passed.has(k) && !h.cell.how?.late && this.canWork(h.cell, false)).map(([, h]) => h.cell);
      const pick = pickNext(ready, firm, this.bot.entity.position.floored());
      if (!pick) {
        // Nothing more from here as it stands. A cell the survey found no neighbour for gets its temporary block now.
        if (await this.propOne(high, false, (c) => !passed.has(key(c.x, c.y, c.z)) && this.seeds.has(key(c.x, c.y, c.z)) && this.canWork(c, false))) continue;
        return;
      }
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
    const firm = (x, y, z) => this.world.support(x, y, z);
    let barren = 0;
    for (let round = 0; round < 24 && high.size && barren < 3; round++) {
      this.check();
      this.world.clear();
      // No climbing for a cell that floats: it would have nothing to be placed against up there either.
      const early = [...this.pending.values()].filter((c) => !c.how?.late);
      const hold = supportPlan(early, firm, (x, y, z) => REPLACEABLE.test(this.world.name(x, y, z) ?? '')).held;
      const waiting = [...high.values()].map((h) => h.cell).filter((c) => hold.has(key(c.x, c.y, c.z)));
      // A pillar never stands in a column where a block is still to come: it
      // would be in that block's way. Under what is already built it may.
      const columns = new Set([...this.pending.values()].map((c) => `${c.x},${c.z}`));
      const all = pillarSites(waiting, this.world, {
        isPlanColumn: (x, z) => columns.has(`${x},${z}`),
        enclosed: (x, y, z) => this.insideAt(x, y, z),
        from: bot.entity.position,
      }).filter((s) => !bad.has(key(s.x, s.base, s.z)));
      // Those I can probably walk to come first: the top of a wall is a place to stand, but no walk leads there.
      const me = bot.entity.position.floored();
      const b = this.reach;
      const box = { x0: Math.min(b.x0, me.x - 1), x1: Math.max(b.x1, me.x + 1), y0: Math.min(b.y0, me.y - 1), y1: Math.max(b.y1, me.y + 2), z0: Math.min(b.z0, me.z - 1), z1: Math.max(b.z1, me.z + 1) };
      const onFoot = walkable(startsAt(me), this.world, box);
      const site = all.find((s) => onFoot.has(key(s.x, s.base, s.z))) ?? all[0];
      if (!site) break;
      const siteKey = key(site.x, site.base, site.z);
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
      await this.clearAir();
      const late = [...this.pending].filter(([, c]) => c.how?.late);
      let todo = new Map([...this.pending].filter(([, c]) => !c.how?.late));
      for (let round = 0; round < 80; round++) {
        await this.fromTheGround(high, todo);
        if (high.size) await this.fromPillars(high);
        // What still waits for a neighbour will not get one: a temporary block, then on with what holds on to it.
        if (!high.size || !(await this.propOne(high, true))) break;
        todo = this.ready(high);
      }
      // The doors, now that nothing more has to be carried through their doorways: hung from outside, not from the room they close.
      if (late.length) {
        await this.stepOut();
        await this.fromTheGround(high, late);
      }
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

  /** The account of a build that found nothing to do. */
  atRest() {
    this.whereIAm();
    return account(this.stats);
  }

  /** What to say when the work was stopped from outside. */
  interrupted() {
    this.stats.scaffoldLeft = this.standing();
    const p = this.bot.entity?.position;
    this.stats.stand = p ? xyz(p) : null;
    return `${account(this.stats)} Not done: ${this.pending.size}.${this.stats.scaffoldLeft.length ? ' My next build takes that scaffolding down when it ends.' : ''}`;
  }
}

// My scaffold blocks that a build which was cut short left standing, per body: [key, { x, y, z, name }].
// The next build of either kind takes them down when it ends.
const leftBehind = new WeakMap();

/** Run one builder to its account, and remember what scaffolding it could not take down. */
async function carryOut(body, job, builder) {
  try {
    return await builder.run();
  } catch (e) {
    // A stopped job says nothing by itself; what was done still has to be told.
    if (job.cancelled && body.inWorld) body.events.add('job', `Stopped: ${job.label}. ${builder.interrupted()}`);
    throw e;
  } finally {
    body.busyHands = false;
    leftBehind.set(body, body.inWorld && body.bot === builder.bot ? builder.standing().map((p) => [key(p.x, p.y, p.z), p]) : [...builder.mine.entries()]);
  }
}

/**
 * Read a built blueprint back from the world and compare every cell with
 * what the plan, settled, says it should hold. Properties that are not about
 * the build (open, powered, waterlogged and the like) are not compared.
 * Returns { cells, right, mismatches: [{ x, y, z, kind, props, want, got, text }], unseen }:
 * kind 'block' is a missing or another block, 'placed' an orientation the
 * hands got wrong, 'settled' a corner or an arm where the server and the
 * plan's `settle` disagree.
 */
export function checkBlueprint(body, plan, at = [0, 0, 0]) {
  const bot = body.need();
  const read = (x, y, z) => {
    const b = bot.blockAt(new Vec3(x, y, z), false);
    return b ? blockOfState(b.stateId, bot.version) : null;
  };
  const out = { cells: 0, right: 0, mismatches: [], unseen: 0 };
  for (const c of expectations(plan, at, read, bot.version)) {
    out.cells++;
    const got = read(c.x, c.y, c.z);
    if (got === null) { out.unseen++; continue; }
    const d = difference(c.want, got, bot.version);
    if (!d) out.right++;
    else out.mismatches.push({ x: c.x, y: c.y, z: c.z, kind: d.kind, props: d.props, want: c.want, got, text: d.text });
  }
  return out;
}

/** The check in words: the count, then what differs, the cells this build already reported as failed left out. */
export function checkText(check, failed, cells) {
  const told = new Set(failed.map((f) => key(f.x, f.y, f.z)));
  // The upper half of a door that failed is the same failure, not a second one.
  for (const c of cells) if (told.has(key(c.x, c.y, c.z))) for (const e of extrasOf(c)) told.add(key(e.x, e.y, e.z));
  const news = check.mismatches.filter((m) => !told.has(key(m.x, m.y, m.z)));
  const parts = [`Read back: ${check.right} of ${plural(check.cells, 'cell')} are as planned.`];
  if (check.unseen) parts.push(`${check.unseen} I could not see from here.`);
  if (check.mismatches.length > news.length) parts.push(`${check.mismatches.length - news.length} of the others are the failures above.`);
  const hands = news.filter((m) => m.kind !== 'settled');
  const server = news.filter((m) => m.kind === 'settled');
  const list = (ms) => cellList(ms.map((m) => ({ x: m.x, y: m.y, z: m.z, reason: m.text })));
  if (hands.length) parts.push(`Not as planned ${hands.length}: ${list(hands)}.`);
  if (server.length) parts.push(`Joined or turned by the game another way than the plan expected ${server.length}: ${list(server)}.`);
  return parts.join(' ');
}

/**
 * Build a blueprint with its 0 0 0 at `at` ([x, y, z] in the world). The
 * rules are those of the build tool; orientation comes out as written, or
 * the cell is reported. Call it inside a job (body.startJob) and pass that
 * job; a dry run needs none. Cells that are already right are skipped, so a
 * second call after an interruption goes on where the first stopped.
 *
 * It throws when materials are lacking (nothing is placed then), when the job
 * is cancelled (after adding a "Stopped" event with the account so far) and
 * when the body leaves the world. Otherwise it returns
 * { ok, text, cells, placed, placedItems, already, dug, cleared, redone,
 *   failed: [{ x, y, z, reason }], mismatches: [...as checkBlueprint],
 *   scaffold: { item, climbed, propped, removed, left: [{ x, y, z }] },
 *   stand, inside, seconds, note }
 * with ok true only when every cell reads back as planned and no scaffolding
 * is left. A dry run returns { ok, dry: true, text, cells, toPlace, already,
 * toClear, cost, lacking, occupied }.
 */
export async function buildBlueprint(body, job, plan, at = [0, 0, 0], { replace = false, dry_run = false } = {}) {
  const bot = body.need();
  const cells = blueprintCells(plan, at, MAX_BLUEPRINT_CELLS, bot.version);
  const s = survey(body, cells, !!replace);
  if (dry_run) {
    return {
      ok: !s.lacking.length, dry: true, text: `${surveyText(s)}\nDry run: nothing was placed.`,
      cells: cells.length, toPlace: s.toPlace.length, already: s.right.length, toClear: s.toClear.length,
      cost: Object.fromEntries(s.need), lacking: s.lacking, occupied: s.occupied.map((o) => ({ x: o.x, y: o.y, z: o.z, reason: o.reason })),
    };
  }
  if (s.lacking.length) throw new Error(`I will not start, and nothing was placed. I lack: ${s.lacking.join('; ')}.`);
  if (!job) throw new Error('buildBlueprint runs inside a job: start one with body.startJob and pass it.');
  const started = Date.now();
  const builder = new Builder({ body, job, cells, replace: !!replace, plan: s, left: leftBehind.get(body) ?? [] });
  // With nothing to do, the body is not walked about either.
  const idle = !s.toPlace.length && !s.toClear.length && !builder.mine.size;
  const told = idle ? builder.atRest() : await carryOut(body, job, builder);
  const check = checkBlueprint(body, plan, at);
  const st = builder.stats;
  const placedItems = {};
  for (const item of st.placed) placedItems[item] = (placedItems[item] ?? 0) + 1;
  return {
    ok: !builder.note && !st.failed.length && !st.scaffoldLeft.length && !check.mismatches.length && !check.unseen,
    text: `${told} ${checkText(check, st.failed, cells)}`,
    cells: cells.length, placed: st.placed.length, placedItems, already: st.already, dug: st.dug, cleared: st.cleared, redone: st.redone,
    failed: st.failed, mismatches: check.mismatches,
    scaffold: { item: st.scaffold, climbed: st.scaffoldPlaced, propped: st.propped, removed: st.scaffoldRemoved, left: st.scaffoldLeft.map((p) => ({ x: p.x, y: p.y, z: p.z })) },
    stand: st.stand, inside: st.inside, seconds: Math.round((Date.now() - started) / 1000), note: builder.note,
  };
}

const position = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };

export function makeBuildTool({ body, settle }) {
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
        const builder = new Builder({ body, job: j, cells, replace, plan, left: leftBehind.get(body) ?? [] });
        const text = await carryOut(body, j, builder);
        // Anything short of the whole plan is told as "could not finish".
        if (builder.note || builder.stats.failed.length || builder.stats.scaffoldLeft.length) throw new Error(text);
        return text;
      }, { kind: 'hands' });
      return settle(job, 10_000);
    },
  };
}
