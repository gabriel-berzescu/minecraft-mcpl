// A cottage with its gable to the front: a stone footing, a timber frame with light infill, a
// steep dark roof with eaves, shuttered windows, a door under an awning between two lantern
// posts, and a chimney stack on the side that smokes.
//
// The front faces south. y = 0 is the floor (one block above the ground it stands on), the walls
// stand on it, the roof on the walls. Everything in the default palette can be had near a birch
// and oak forest with a mine: no spruce, no clay, no nether.

import { Blueprint, AIR } from '../src/blueprint.js';
import { floor, stairs, slab } from '../src/shapes.js';
import { gableRoof } from '../src/architecture.js';

export const about = 'A timber-framed cottage, gable to the front, with a deepslate roof, shutters, lantern posts and a smoking chimney. Options: width (odd, 7+), depth (7+), wall (4+), palette.';

const PALETTE = {
  footing: 'cobblestone',
  floor: 'oak_planks',
  post: 'oak_log',
  infill: 'birch_planks',
  roofStairs: 'cobbled_deepslate_stairs',
  roofSlab: 'cobbled_deepslate_slab',
  vergeStairs: 'polished_deepslate_stairs',
  vergeSlab: 'polished_deepslate_slab',
  pane: 'glass_pane',
  shutter: 'oak_trapdoor',
  door: 'oak_door',
  chimney: 'stone_bricks',
  chimneyStairs: 'stone_brick_stairs',
  fence: 'oak_fence',
  step: 'cobblestone_stairs',
  light: 'lantern',
};

const OUT = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };

export default function cottage({ width = 7, depth = 9, wall = 5, palette = {} } = {}) {
  const p = { ...PALETTE, ...palette };
  const w = Math.max(7, width | 1); // odd, so the door and the ridge sit in the middle
  const d = Math.max(7, depth);
  const top = Math.max(4, wall); // the y of the top course of the walls
  const mid = (w - 1) / 2;
  const plan = new Blueprint('cottage');

  plan.add(floor(w, d, p.floor));
  // The room is kept empty, so that on uneven ground whatever stands inside the walls is dug out.
  plan.fill([1, 1, 1], [w - 2, top, d - 2], AIR);

  // Walls: a stone course, light infill, a timber plate on top; posts at the corners.
  for (let y = 1; y <= top; y++) {
    for (let x = 0; x < w; x++) for (const z of [0, d - 1]) plan.set(x, y, z, y === 1 ? p.footing : y === top ? `${p.post}[axis=x]` : p.infill);
    for (let z = 0; z < d; z++) for (const x of [0, w - 1]) plan.set(x, y, z, y === 1 ? p.footing : y === top ? `${p.post}[axis=z]` : p.infill);
    for (const [x, z] of [[0, 0], [w - 1, 0], [0, d - 1], [w - 1, d - 1]]) plan.set(x, y, z, p.post);
  }

  // A window: panes in the wall, and a shutter standing open against the wall on each side of it.
  const window = (cells, ys, outward) => {
    const [ox, oz] = OUT[outward];
    const along = ox ? [0, 1] : [1, 0];
    const first = cells[0], last = cells[cells.length - 1];
    for (const y of ys) {
      for (const [x, z] of cells) plan.set(x, y, z, p.pane);
      plan.set(first[0] - along[0] + ox, y, first[1] - along[1] + oz, `${p.shutter}[facing=${outward},open=true,half=bottom]`);
      plan.set(last[0] + along[0] + ox, y, last[1] + along[1] + oz, `${p.shutter}[facing=${outward},open=true,half=bottom]`);
    }
  };
  const sill = [2, 3];
  // Side walls: a window in each third.
  const third = Math.max(2, Math.round(d / 3));
  for (const z of new Set([third - 1, d - third])) {
    window([[0, z]], sill, 'west');
    window([[w - 1, z]], sill, 'east');
  }
  // The back wall: one wide window.
  window([[mid - 1, 0], [mid, 0], [mid + 1, 0]], sill, 'north');

  // The front: the door between two posts, and a small window high in the gable.
  for (let y = 1; y < top; y++) for (const x of [mid - 1, mid + 1]) plan.set(x, y, d - 1, p.post);
  plan.set(mid, 1, d - 1, `${p.door}[facing=north,half=lower,hinge=left]`);
  plan.set(mid, 2, d - 1, `${p.door}[facing=north,half=upper,hinge=left]`);

  // The roof: ridge front to back, so the gable looks at whoever walks up; darker verges.
  plan.add(gableRoof({ width: w, depth: d, stairsBlock: p.roofStairs, slabBlock: p.roofSlab, gable: p.infill, overhang: 1, ridge: 'z', trimStairs: p.vergeStairs, trimSlab: p.vergeSlab }), [0, top + 1, 0]);
  const ridgeY = top + 1 + mid; // where the ridge slabs lie
  if (mid >= 3) {
    plan.set(mid, top + 2, d - 1, p.pane);
    plan.set(mid, top + 2, 0, p.pane);
  }

  // The chimney: a stack outside the west wall, wide at the hearth, narrowing on stairs, then
  // straight up past the ridge, with a fire on top for the smoke.
  const cz = Math.floor(d / 2);
  for (let y = 0; y <= 2; y++) for (const z of [cz - 1, cz, cz + 1]) plan.set(-1, y, z, p.chimney);
  plan.set(-1, 3, cz - 1, stairs(p.chimneyStairs, 'south'));
  plan.set(-1, 3, cz + 1, stairs(p.chimneyStairs, 'north'));
  for (let y = 3; y <= ridgeY + 1; y++) plan.set(-1, y, cz, p.chimney);
  plan.set(-1, ridgeY + 2, cz, 'campfire[lit=true]');
  // The stack stands where a shutter or an eave stair would be: it wins, and takes the window with it.
  for (const y of sill) { for (const z of [cz - 1, cz, cz + 1]) if (plan.get(0, y, z) === p.pane) plan.set(0, y, z, p.infill); }

  // The way in: a doorstep, an awning on two lantern posts, a step down to the ground.
  const fz = d; // the row in front of the wall
  plan.fill([mid - 1, 0, fz], [mid + 1, 0, fz], p.floor);
  plan.set(mid, 0, fz + 1, stairs(p.step, 'north'));
  for (const x of [mid - 1, mid + 1]) {
    plan.set(x, 1, fz, p.fence);
    plan.set(x, 2, fz, p.light);
  }
  for (let x = mid - 1; x <= mid + 1; x++) plan.set(x, 3, fz, stairs(p.roofStairs, 'north'));
  plan.fill([mid, 1, fz], [mid, 2, fz], AIR);
  return plan;
}
