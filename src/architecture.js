// Architecture: the parts of a building that are more than geometry.
//
// Roofs made of stairs, and `settle`, which finishes a plan the way the game finishes a build:
// in the game, stairs turn their corners, fences and panes reach for their neighbours and a door
// grows its upper half by themselves when placed. A plan drawn before it is built has to work
// those out itself, or the picture of it would show gaps where the real thing has none.

import minecraftData from 'minecraft-data';
import { Blueprint, AIR, OFFSET, SIDES, parseBlock, writeBlock, stateIdOf } from './blueprint.js';
import { stairs, slab, leftOf, rightOf, opposite } from './shapes.js';

// --- settle -----------------------------------------------------------------------------------------

const registries = new Map();
function registryFor(version) {
  if (!registries.has(version)) {
    const registry = minecraftData(version);
    const shapes = registry.blockCollisionShapes;
    const boxes = new Map();
    /** The collision boxes of a written block, for that exact state (a double slab is whole, a single one is not). */
    const boxesOf = (spec) => {
      if (!boxes.has(spec)) {
        const { name } = parseBlock(spec);
        const ref = shapes?.blocks?.[name];
        let id = ref;
        if (Array.isArray(ref)) {
          let index = 0;
          try { index = stateIdOf(spec, version) - registry.blocksByName[name].minStateId; } catch { /* a word the game lacks: its first state will do */ }
          id = ref[index] ?? ref[0];
        }
        boxes.set(spec, shapes?.shapes?.[id] ?? []);
      }
      return boxes.get(spec);
    };
    const faces = new Map();
    /** Where a written block touches the floor of its cell, as a 16x16 grid: what a wall under it feels. */
    const bottomFace = (spec) => {
      if (!faces.has(spec)) {
        const grid = new Uint8Array(256);
        for (const [x1, y1, z1, x2, , z2] of boxesOf(spec)) {
          if (y1 > 1e-6) continue;
          for (let x = Math.round(x1 * 16); x < Math.round(x2 * 16); x++) for (let z = Math.round(z1 * 16); z < Math.round(z2 * 16); z++) grid[z * 16 + x] = 1;
        }
        faces.set(spec, grid);
      }
      return faces.get(spec);
    };
    registries.set(version, { registry, boxesOf, bottomFace });
  }
  return registries.get(version);
}

// Whole blocks that nothing joins to all the same: the game's own list.
const ALOOF = /leaves$|^barrier$|^(carved_)?pumpkin$|^jack_o_lantern$|^melon$|shulker_box$/;
// Standing on a wall, these get a post under them even in the middle of a straight run.
const WANTS_POST = /^(soul_|redstone_|copper_)?torch$|^tripwire$|^cactus_flower$|_sign$|_banner$|_pressure_plate$/;
// The parts of a wall's top that the block above must cover, in sixteenths [x1, z1, x2, z2]:
// the post in the middle, and the strip toward each side.
const POST = [7, 7, 9, 9];
const STRIP = { north: [7, 0, 9, 9], south: [7, 7, 9, 16], west: [0, 7, 9, 9], east: [7, 7, 16, 9] };
const NOTHING = new Uint8Array(256);
const covered = (face, [x1, z1, x2, z2]) => {
  for (let x = x1; x < x2; x++) for (let z = z1; z < z2; z++) if (!face[z * 16 + x]) return false;
  return true;
};

const kindOf = (name) => {
  if (name.endsWith('_stairs')) return 'stairs';
  if (name.endsWith('_fence')) return name === 'nether_brick_fence' ? 'nether_fence' : 'fence';
  if (name.endsWith('_fence_gate')) return 'gate';
  if (name.endsWith('glass_pane') || name === 'iron_bars' || name.endsWith('copper_bars')) return 'pane';
  if (name.endsWith('_wall')) return 'wall';
  if (name.endsWith('_door')) return 'door';
  if (name.endsWith('_bed')) return 'bed';
  return 'other';
};

/** The corner a stair takes from its neighbours. This is the game's own rule. */
function stairShape(at, props, read) {
  const facing = props.facing ?? 'north';
  const half = props.half ?? 'bottom';
  const stairAt = (side) => {
    const [dx, , dz] = OFFSET[side];
    const other = read(at[0] + dx, at[1], at[2] + dz);
    return other && kindOf(other.name) === 'stairs' && (other.props.half ?? 'bottom') === half ? other.props.facing ?? 'north' : null;
  };
  const crosses = (a, b) => (a === 'north' || a === 'south') !== (b === 'north' || b === 'south');
  // A stair facing the same way on that side keeps this one straight.
  const free = (side) => stairAt(side) !== facing;
  const back = stairAt(facing);
  if (back && crosses(back, facing) && free(opposite(back))) return back === leftOf(facing) ? 'outer_left' : 'outer_right';
  const front = stairAt(opposite(facing));
  if (front && crosses(front, facing) && free(front)) return front === leftOf(facing) ? 'inner_left' : 'inner_right';
  return 'straight';
}

/**
 * Finish a plan as the game would: stair corners, the arms of fences, panes and walls, the upper
 * half of doors, the head of beds. Returns a new blueprint; what was written explicitly about a
 * door's or a bed's other half is kept.
 */
export function settle(plan, { version = '1.21.11' } = {}) {
  const { boxesOf, bottomFace } = registryFor(version);
  const parsed = new Map();
  const parse = (spec) => {
    if (!parsed.has(spec)) parsed.set(spec, parseBlock(spec));
    return parsed.get(spec);
  };
  const read = (x, y, z) => {
    const spec = plan.get(x, y, z);
    return spec === undefined || spec === AIR ? null : parse(spec);
  };
  // A block others can lean on: its collision box is the whole cell, and the game does not shun it.
  const whole = (x, y, z) => {
    const spec = plan.get(x, y, z);
    if (spec === undefined || spec === AIR || ALOOF.test(parse(spec).name)) return false;
    const boxes = boxesOf(spec);
    return boxes.length === 1 && boxes[0].join() === '0,0,0,1,1,1';
  };
  /** Does a fence, pane or wall at x y z reach out toward `side`? */
  const joins = (kind, x, y, z, side) => {
    const [dx, , dz] = OFFSET[side];
    const other = read(x + dx, y, z + dz);
    if (!other) return false;
    const otherKind = kindOf(other.name);
    return whole(x + dx, y, z + dz)
      || otherKind === kind
      || ((kind === 'pane' || kind === 'wall') && (otherKind === 'pane' || otherKind === 'wall'))
      || (otherKind === 'gate' && kind !== 'pane' && [leftOf(side), rightOf(side)].includes(other.props.facing ?? 'north'))
      // the tall back of a stair is a whole face; it is on the side the stair faces
      || (otherKind === 'stairs' && (other.props.facing ?? 'north') === opposite(side));
  };

  const out = new Blueprint(plan.name);
  const halves = []; // the other half of doors and beds, written in after everything else
  const wallCells = [];
  for (const [x, y, z, spec] of plan) {
    if (spec === AIR) { out.set(x, y, z, spec); continue; }
    const { name, props } = read(x, y, z);
    const kind = kindOf(name);
    if (kind === 'stairs') {
      out.set(x, y, z, writeBlock(name, { ...props, shape: stairShape([x, y, z], props, read) }));
    } else if (kind === 'fence' || kind === 'nether_fence' || kind === 'pane') {
      const arms = {};
      for (const side of SIDES) arms[side] = String(joins(kind, x, y, z, side));
      out.set(x, y, z, writeBlock(name, { ...props, ...arms }));
    } else {
      out.set(x, y, z, spec);
      if (kind === 'wall') wallCells.push([x, y, z, name, props]);
    }
    // The game puts the other half there whatever the plan says, so air written there gives way.
    if (kind === 'door' && (props.half ?? 'lower') === 'lower') halves.push([x, y + 1, z, writeBlock(name, { ...props, half: 'upper' })]);
    if (kind === 'bed' && (props.part ?? 'foot') === 'foot') {
      const [dx, , dz] = OFFSET[props.facing ?? 'north'];
      halves.push([x + dx, y, z + dz, writeBlock(name, { ...props, part: 'head' })]);
    }
  }
  for (const [x, y, z, spec] of halves) {
    const there = plan.get(x, y, z);
    if (there === undefined || there === AIR) out.set(x, y, z, spec);
  }

  // Walls, from the top down, since a wall takes its shape from what stands on it. The rule is
  // the game's: an arm is tall when the block above covers it; the post stands unless the wall
  // runs straight through (or crosses) with nothing above that calls for one.
  wallCells.sort((a, b) => b[1] - a[1]);
  for (const [x, y, z, name, props] of wallCells) {
    const above = out.get(x, y + 1, z);
    const over = above === undefined || above === AIR ? null : parse(above);
    const face = over ? bottomFace(above) : NOTHING;
    const arms = {};
    for (const side of SIDES) arms[side] = !joins('wall', x, y, z, side) ? 'none' : covered(face, STRIP[side]) ? 'tall' : 'low';
    const none = (side) => arms[side] === 'none';
    let up;
    if (over && kindOf(over.name) === 'wall' && over.props.up === 'true') up = true;
    else if ((none('north') && none('south') && none('east') && none('west')) || none('north') !== none('south') || none('east') !== none('west')) up = true;
    else if ((arms.north === 'tall' && arms.south === 'tall') || (arms.east === 'tall' && arms.west === 'tall')) up = false;
    else up = Boolean(over && WANTS_POST.test(over.name)) || covered(face, POST);
    out.set(x, y, z, writeBlock(name, { ...props, ...arms, up: String(up) }));
  }
  return out;
}

// --- roofs ------------------------------------------------------------------------------------------
//
// A roof is written over the footprint of the building it covers: x from 0 to width - 1, z from 0
// to depth - 1, and y = 0 is the first layer ABOVE the top of the walls. With an overhang the eaves
// reach outside the footprint and hang below y = 0, beside the top course of the wall, as built
// roofs do. So a house is: house.add(roof, [0, wallHeight, 0]).

/**
 * A gable roof: two slopes of stairs meeting at a ridge, and the two triangular gable walls
 * closed with `gable`. The ridge runs along z unless `ridge` is 'x'.
 * @param o { width, depth, stairsBlock, slabBlock, gable, overhang = 1, ridge = 'z', trimStairs, trimSlab }
 *          trim*: other blocks for the outermost row at each gable end (a darker verge board).
 */
export function gableRoof({ width, depth, stairsBlock, slabBlock, gable, overhang = 1, ridge = 'z', trimStairs, trimSlab }) {
  if (ridge === 'x') {
    // Build it with the ridge along z over a turned footprint, then turn it back.
    const turned = gableRoof({ width: depth, depth: width, stairsBlock, slabBlock, gable, overhang, trimStairs, trimSlab });
    return turned.turned(1).moved(width - 1, 0, 0);
  }
  const out = new Blueprint('gable roof');
  const span = width + 2 * overhang;
  for (let z = -overhang; z <= depth - 1 + overhang; z++) {
    const verge = z === -overhang || z === depth - 1 + overhang;
    const st = verge && trimStairs ? trimStairs : stairsBlock;
    const sl = verge && trimSlab ? trimSlab : slabBlock;
    for (let k = 0; k * 2 < span; k++) {
      const west = -overhang + k;
      const east = width - 1 + overhang - k;
      const y = k - overhang;
      if (west === east) out.set(west, y, z, slab(sl)); // an odd span: a row of slabs caps the ridge
      else {
        out.set(west, y, z, stairs(st, 'east'));
        out.set(east, y, z, stairs(st, 'west'));
      }
    }
  }
  if (gable) {
    for (const z of [0, depth - 1]) {
      for (let x = 0; x < width; x++) for (let y = 0; y < Math.min(x, width - 1 - x); y++) out.set(x, y, z, gable);
    }
  }
  return out;
}

/**
 * A pointed roof over a rectangle that grows steeper as it rises: like a hip roof, ring inside
 * ring, but a ring may stand on whole courses of `block` before its sloping course of stairs.
 * `courses(k)` says how many, for the k-th ring counted from the eaves (0); the default is flat
 * at the eaves and steeper toward the tip. It ends in a block. Run it through `settle`.
 *
 * A roof one stone thick cannot be laid by hand without help: each ring stands above and inside
 * the last, touching it only by an edge. With `lined`, every ring gets a hidden course under it,
 * inside the roof, which leans on the ring below and carries the ring above.
 * @param o { width, depth, stairsBlock, block, overhang = 1, courses, lined = false }
 */
export function pointedRoof({ width, depth, stairsBlock, block, overhang = 1, courses = (k) => (k < 2 ? 0 : k < 4 ? 1 : 2), lined = false }) {
  const out = new Blueprint('pointed roof');
  let y = -overhang;
  for (let k = 0; ; k++) {
    const x1 = -overhang + k, x2 = width - 1 + overhang - k;
    const z1 = -overhang + k, z2 = depth - 1 + overhang - k;
    if (x1 > x2 || z1 > z2) break;
    const last = x1 === x2 || z1 === z2;
    const ring = (fn) => { for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) if (x === x1 || x === x2 || z === z1 || z === z2) fn(x, z); };
    if (lined && k > 0) ring((x, z) => out.set(x, y - 1, z, block));
    for (let i = k === 0 ? 0 : courses(k); i > 0; i--, y++) ring((x, z) => out.set(x, y, z, block));
    if (last) { ring((x, z) => out.set(x, y, z, block)); break; }
    ring((x, z) => out.set(x, y, z, stairs(stairsBlock, z === z1 ? 'south' : z === z2 ? 'north' : x === x1 ? 'east' : 'west')));
    y++;
  }
  return out;
}

/**
 * A hip roof: stairs sloping in from all four sides, ring inside ring, capped with slabs where
 * the rings run out. Run it through `settle` so the corners turn.
 * @param o { width, depth, stairsBlock, slabBlock, overhang = 1 }
 */
export function hipRoof({ width, depth, stairsBlock, slabBlock, overhang = 1 }) {
  const out = new Blueprint('hip roof');
  for (let k = 0; ; k++) {
    const x1 = -overhang + k, x2 = width - 1 + overhang - k;
    const z1 = -overhang + k, z2 = depth - 1 + overhang - k;
    const y = k - overhang;
    if (x1 > x2 || z1 > z2) break;
    if (x1 === x2 || z1 === z2) { out.fill([x1, y, z1], [x2, y, z2], slab(slabBlock)); break; } // one row left: the cap
    for (let x = x1; x <= x2; x++) { out.set(x, y, z1, stairs(stairsBlock, 'south')); out.set(x, y, z2, stairs(stairsBlock, 'north')); }
    for (let z = z1 + 1; z < z2; z++) { out.set(x1, y, z, stairs(stairsBlock, 'east')); out.set(x2, y, z, stairs(stairsBlock, 'west')); }
  }
  return out;
}
