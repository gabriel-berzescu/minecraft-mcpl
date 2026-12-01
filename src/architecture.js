// Architecture: the parts of a building that are more than geometry.
//
// Roofs made of stairs, and `settle`, which finishes a plan the way the game finishes a build:
// in the game, stairs turn their corners, fences and panes reach for their neighbours and a door
// grows its upper half by themselves when placed. A plan drawn before it is built has to work
// those out itself, or the picture of it would show gaps where the real thing has none.

import minecraftData from 'minecraft-data';
import { Blueprint, AIR, OFFSET, SIDES, parseBlock, writeBlock } from './blueprint.js';
import { stairs, slab, leftOf, rightOf, opposite } from './shapes.js';

// --- settle -----------------------------------------------------------------------------------------

const registries = new Map();
function registryFor(version) {
  if (!registries.has(version)) {
    const registry = minecraftData(version);
    const shapes = registry.blockCollisionShapes;
    // A block others can lean on from every side: its collision box is the whole cell.
    const full = new Set();
    for (const block of registry.blocksArray) {
      const ref = shapes?.blocks?.[block.name];
      const ids = Array.isArray(ref) ? ref : [ref];
      const whole = ids.every((id) => {
        const boxes = shapes?.shapes?.[id];
        return boxes?.length === 1 && boxes[0].join() === '0,0,0,1,1,1';
      });
      if (whole && !/leaves$|^barrier$|shulker_box$|^(moving_)?piston|^ice$/.test(block.name)) full.add(block.name);
    }
    registries.set(version, { registry, full });
  }
  return registries.get(version);
}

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
  const { full } = registryFor(version);
  const parsed = new Map();
  const read = (x, y, z) => {
    const spec = plan.get(x, y, z);
    if (spec === undefined || spec === AIR) return null;
    if (!parsed.has(spec)) parsed.set(spec, parseBlock(spec));
    return parsed.get(spec);
  };
  const out = new Blueprint(plan.name);
  for (const [x, y, z, spec] of plan) {
    if (spec === AIR) { out.set(x, y, z, spec); continue; }
    const { name, props } = read(x, y, z);
    const kind = kindOf(name);
    if (kind === 'stairs') {
      out.set(x, y, z, writeBlock(name, { ...props, shape: stairShape([x, y, z], props, read) }));
    } else if (kind === 'fence' || kind === 'nether_fence' || kind === 'pane' || kind === 'wall') {
      const arms = {};
      for (const side of SIDES) {
        const [dx, , dz] = OFFSET[side];
        const other = read(x + dx, y, z + dz);
        const otherKind = other ? kindOf(other.name) : null;
        const joins = other && (
          full.has(other.name)
          || otherKind === kind
          || ((kind === 'pane' || kind === 'wall') && (otherKind === 'pane' || otherKind === 'wall'))
          || (otherKind === 'gate' && (kind === 'fence' || kind === 'nether_fence' || kind === 'wall') && [leftOf(side), rightOf(side)].includes(other.props.facing ?? 'north'))
          // the tall back of a stair is a whole face; it is on the side the stair faces
          || (otherKind === 'stairs' && (other.props.facing ?? 'north') === opposite(side))
        );
        arms[side] = kind === 'wall' ? (joins ? 'low' : 'none') : String(Boolean(joins));
      }
      if (kind === 'wall') {
        const straight = (arms.north !== 'none' && arms.south !== 'none' && arms.east === 'none' && arms.west === 'none')
          || (arms.east !== 'none' && arms.west !== 'none' && arms.north === 'none' && arms.south === 'none');
        const above = read(x, y + 1, z);
        // A wall under something rises to meet it, and a straight run needs no post.
        if (above) for (const side of SIDES) if (arms[side] === 'low' && (full.has(above.name) || kindOf(above.name) === 'wall')) arms[side] = 'tall';
        arms.up = String(!straight || Boolean(above && !full.has(above.name) && kindOf(above.name) !== 'wall'));
      }
      out.set(x, y, z, writeBlock(name, { ...props, ...arms }));
    } else {
      out.set(x, y, z, spec);
    }
    if (kind === 'door' && (props.half ?? 'lower') === 'lower' && !plan.has(x, y + 1, z)) {
      out.set(x, y + 1, z, writeBlock(name, { ...props, half: 'upper' }));
    }
    if (kind === 'bed' && (props.part ?? 'foot') === 'foot') {
      const [dx, , dz] = OFFSET[props.facing ?? 'north'];
      if (!plan.has(x + dx, y, z + dz)) out.set(x + dx, y, z + dz, writeBlock(name, { ...props, part: 'head' }));
    }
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
