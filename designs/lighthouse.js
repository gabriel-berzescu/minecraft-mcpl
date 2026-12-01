// A lighthouse: a round tower on a plinth that narrows half way up, banded with amethyst, with
// a corbelled gallery, a glazed lamp room and a pointed roof. Inside, a spiral stair climbs from
// the door to the lamp room and steps out onto the gallery.
//
// The door faces south. y = 0 is the plinth (one block above the ground), which is also the floor.

import { Blueprint, AIR } from '../src/blueprint.js';
import { disc, ring, annulus, spire, spiral, stairs, slab } from '../src/shapes.js';

export const about = 'A round lighthouse with amethyst bands, a gallery, a glazed lamp room and a spiral stair inside. Options: diameter (odd, 9+), height (of the tower body; rounded so the stair ends at the gallery door), palette.';

const PALETTE = {
  plinth: 'stone_bricks',
  body: 'calcite',
  band: 'amethyst_block',
  shoulder: 'stone_brick_stairs',
  corbel: 'stone_brick_stairs',
  deck: 'stone_brick_slab',
  rail: 'cobblestone_wall',
  glass: 'glass_pane',
  roof: 'cobbled_deepslate',
  roofStairs: 'cobbled_deepslate_stairs',
  finial: 'amethyst_cluster[facing=up]',
  door: 'oak_door',
  step: 'oak_slab',
  post: 'oak_log',
  lamp: 'lantern',
  window: 'glass_pane',
};

/** The side of the centre a ring cell lies on, as the direction from the cell toward the centre. */
const inward = (x, z, c) => {
  const dx = x - c, dz = z - c;
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? 'west' : 'east';
  return dz > 0 ? 'north' : 'south';
};

export default function lighthouse({ diameter = 9, height = 15, palette = {} } = {}) {
  const p = { ...PALETTE, ...palette };
  const D = Math.max(9, diameter | 1);
  // The stair takes eight steps a turn and must end at the south, where the gallery door is.
  const H = Math.max(11, Math.round((height - 3) / 4) * 4 + 3);
  const P = D + 2; // the plinth and the gallery are one wider all round
  const c = (P - 1) / 2; // the centre, in cells
  const G = H + 1; // the gallery's level
  const waist = Math.round(H / 2); // the last layer of the wide lower half
  const plan = new Blueprint('lighthouse');
  const centred = (shape, y) => { const b = shape.bounds(); plan.add(shape, [(P - b.size[0]) / 2, y, (P - b.size[2]) / 2]); };

  centred(disc(P, p.plinth), 0);

  // The tower: wide below the waist, narrower above, a band of amethyst every fifth layer.
  for (let y = 1; y <= H; y++) centred(ring(y <= waist ? D : D - 2, y % 5 === 4 ? p.band : p.body), y);
  // A sloping shoulder where it narrows.
  for (const [x, , z] of annulus(D, D - 2, 'x')) plan.set(x + 1, waist + 1, z + 1, stairs(p.shoulder, inward(x + 1, z + 1, c)));

  // The door at the south, and small windows climbing round the tower.
  const south = (d) => c + (d - 1) / 2; // the z of the southern cell of a centred ring of diameter d
  plan.set(c, 1, south(D), `${p.door}[facing=north,half=lower,hinge=left]`);
  plan.set(c, 2, south(D), `${p.door}[facing=north,half=upper,hinge=left]`);
  const sides = [[1, 0], [0, -1], [-1, 0], [0, 1]]; // east, north, west, south
  for (let y = 5, n = 0; y < H - 1; y += 3, n++) {
    if (y % 5 === 4 || y === waist + 1) y++;
    const r = ((y <= waist ? D : D - 2) - 1) / 2;
    const [sx, sz] = sides[n % 4];
    plan.set(c + sx * r, y, c + sz * r, p.window);
  }

  // The stair, from the floor to the lamp room.
  plan.add(spiral(H, { slabBlock: p.step, post: p.post }), [c - 1, 1, c - 1]);

  // The gallery: corbels under it, a deck of slabs, a rail around it.
  for (const [x, , z] of annulus(D, D - 2, 'x')) plan.set(x + 1, H, z + 1, stairs(p.corbel, inward(x + 1, z + 1, c), { top: true }));
  const well = disc(D - 4, 'x'); // the lamp room's footprint
  for (const [x, , z] of disc(P, 'x')) {
    const wx = x - (P - (D - 4)) / 2, wz = z - (P - (D - 4)) / 2;
    if (!well.has(wx, 0, wz)) plan.set(x, G, z, slab(p.deck));
  }
  centred(ring(P, p.rail, { joined: true }), G + 1);

  // The lamp room: a low wall, three layers of glass, a door to the gallery, the lamp over the stair post.
  centred(ring(D - 4, p.body, { joined: true }), G);
  for (let y = G + 1; y <= G + 3; y++) centred(ring(D - 4, p.glass, { joined: true }), y);
  plan.fill([c, G, south(D - 4)], [c, G + 2, south(D - 4)], AIR);
  plan.set(c, G, c, p.band);

  // The roof: a ceiling over the lamp room with the lamp hanging from it, then a spire of stairs
  // one wider than the room, and the finial.
  centred(disc(D - 4, p.roof), G + 4);
  plan.set(c, G + 3, c, `${p.lamp}[hanging=true]`);
  const roof = spire(D - 2, p.roofStairs, p.roof);
  centred(roof, G + 4);
  plan.set(c, G + 4 + roof.bounds().size[1], c, p.finial);
  return plan;
}
