// A stone bridge of round arches.
//
// It runs from west to east (along x). Each pier stands in the water on a pointed foot that parts
// the current on both sides, and carries a flat buttress up to a small balcony at road level,
// where two lanterns stand. The arches are cut to the half block and ringed with pale stone, each
// with one amethyst keystone. A cornice of pale stairs carries the parapet.
//
// y = 0 is the lowest course of the piers, `foot` blocks under the water line. The stone is
// drawn as roles and dressed at the end: dark where it stands in the sea, mossy just above it,
// clean higher up.

import { Blueprint } from '../src/blueprint.js';
import { smoothArch, stairs, slab } from '../src/shapes.js';
import { dress, blend, strata, patches, drift } from '../src/materials.js';

export const about = 'A stone bridge of round arches on pointed piers, with pale arch rings, amethyst keystones, balconies over the piers and lanterns. Options: spans (4), span (15, odd), pier (5, odd), width (7, odd: the road between the parapets), foot (3: courses under water), approach ("both", "west", "east" or "none": the stairs down to the banks).';

/** The numbers everything else is measured from. */
export function layout({ spans = 4, span = 15, pier = 5, width = 7, foot = 3, approach = 'both', centre = 0 } = {}) {
  const S = Math.max(7, span | 1);
  const T = Math.max(3, pier | 1);
  const D = Math.max(5, width | 1);
  const count = Math.max(1, Math.round(spans));
  const rise = S / 2;
  const spring = foot + 2; // the arches start two courses above the water
  const deck = spring + Math.ceil(rise) + 1; // the course one walks on
  // The piers, west to east: { x: its west edge, w: its thickness }. With `centre`, the middle
  // one is that wide and left empty, for whatever stands there to be built by someone else.
  const piers = [];
  let x = 0;
  for (let i = 0; i <= count; i++) {
    const big = centre > 0 && count % 2 === 0 && i === count / 2;
    piers.push({ x, w: big ? centre : T, big });
    x += (big ? centre : T) + S;
  }
  return { S, T, D, foot, rise, spring, deck, piers, water: foot - 1, length: x - S, flight: deck - foot - 1, approach };
}

/** The palette: what each role is made of, for a bridge whose water line is at `water`. */
export function palette({ water = 2, deck = 14 } = {}) {
  const stone = blend({ stone_bricks: 14, cracked_stone_bricks: 1, andesite: 2, cobblestone: 1 }, 11);
  const moss = blend({ mossy_stone_bricks: 3, mossy_cobblestone: 1, stone_bricks: 1 }, 12);
  const dark = blend({ deepslate_bricks: 6, cobbled_deepslate: 2, cracked_deepslate_bricks: 1, polished_deepslate: 1 }, 13);
  // Moss grows where the spray reaches and thins out with height.
  const damp = (x, y) => Math.max(0, 1 - (y - water) / (deck - water));
  const weathered = patches(stone, moss, { share: 0.5, scale: 5, seed: 14, where: damp });
  return {
    pier: strata([[-64, dark], [water + 2, weathered]], { fray: 1.2, seed: 15 }),
    wall: weathered,
    vault: stone,
    ring: 'polished_diorite',
    key: 'amethyst_block',
    cornice: 'polished_diorite',
    parapet: blend({ stone_bricks: 5, mossy_stone_bricks: 1 }, 16),
    post: 'stone_bricks',
    cap: 'polished_diorite',
    road: blend({ stone_bricks: 6, andesite: 3, cobblestone: 2, cracked_stone_bricks: 1 }, 17),
    curb: 'polished_andesite',
    lamp: 'lantern',
  };
}

/** The bridge in roles, not yet dressed, so that something larger can build it into itself. */
export function draw(options = {}) {
  const L = layout(options);
  const { S, T, D, foot, rise, spring, deck, piers, length, flight, approach } = L;
  const plan = new Blueprint('bridge');
  // The two faces of the bridge: z of the k-th row out from the face, and which way is "in".
  const sides = [
    { z: (k) => -k, toward: 'south' },
    { z: (k) => D - 1 + k, toward: 'north' },
  ];

  // --- piers ---
  for (const { x: px, big } of piers) {
    if (big) continue;
    plan.fill([px, 0, 0], [px + T - 1, spring - 1, D - 1], '#pier');
    plan.fill([px, spring, 0], [px + T - 1, deck - 1, D - 1], '#wall');
    for (const side of sides) {
      // the buttress, flat against the face from the sea bed to the road
      plan.fill([px, 0, side.z(1)], [px + T - 1, spring - 1, side.z(1)], '#pier');
      plan.fill([px, spring, side.z(1)], [px + T - 1, deck - 1, side.z(1)], '#wall');
      // the pointed foot: two rows at each width, every row a course lower than the last, each
      // with a sloping cap, so the whole thing runs down into the sea like the bow of a boat
      for (let k = 2, top = spring + 2; ; k++, top--) {
        const w = T - 2 * Math.floor((k - 2) / 2);
        if (w < 1) break;
        const a = px + (T - w) / 2;
        plan.fill([a, 0, side.z(k)], [a + w - 1, top, side.z(k)], '#pier');
        for (let x = a; x < a + w; x++) plan.set(x, top + 1, side.z(k), stairs('#pier:stairs', side.toward));
      }
    }
  }

  // --- arches ---
  const high = deck - spring;
  const face = smoothArch(S, rise, { height: high, fill: '#wall', ring: '#ring', ringStairs: '#ring:stairs', ringSlab: '#ring:slab' });
  const barrel = smoothArch(S, rise, { height: high, fill: '#wall', ring: '#vault', ringStairs: '#vault:stairs', ringSlab: '#vault:slab', depth: D - 2 });
  for (let i = 0; i < piers.length - 1; i++) {
    const x0 = piers[i].x + piers[i].w;
    plan.add(barrel, [x0, spring, 1]);
    plan.add(face, [x0, spring, 0]);
    plan.add(face, [x0, spring, D - 1]);
    // the keystone, standing a little proud of the face, under the cornice
    const mid = x0 + (S - 1) / 2;
    for (const side of sides) {
      plan.set(mid, deck - 1, side.z(0), '#key');
      plan.set(mid, deck - 1, side.z(1), '#key');
    }
  }

  // --- the road, the cornice, the parapet ---
  for (let x = 0; x < length; x++) {
    const over = piers.find((p) => x >= p.x && x < p.x + p.w);
    if (over?.big) continue;
    for (let z = 0; z < D; z++) plan.set(x, deck, z, z === 0 || z === D - 1 ? '#curb' : '#road');
    const px = over?.x;
    const middle = piers.some((p) => x === p.x + p.w + (S - 1) / 2);
    for (const side of sides) {
      if (px === undefined) {
        plan.set(x, deck, side.z(1), stairs('#cornice:stairs', side.toward, { top: true }));
        if (middle) {
          plan.set(x, deck + 1, side.z(1), '#post');
          plan.set(x, deck + 2, side.z(1), slab('#cap:slab'));
        } else plan.set(x, deck + 1, side.z(1), '#parapet:wall');
        continue;
      }
      // over a pier: a balcony one step out, between four posts, the outer two carrying lanterns
      const corner = x === px || x === px + T - 1;
      plan.set(x, deck, side.z(1), '#curb');
      plan.set(x, deck, side.z(2), stairs('#cornice:stairs', side.toward, { top: true }));
      if (corner) {
        plan.set(x, deck + 1, side.z(1), '#post');
        plan.set(x, deck + 2, side.z(1), slab('#cap:slab'));
        plan.set(x, deck + 1, side.z(2), '#post');
        plan.set(x, deck + 2, side.z(2), '#post:wall');
        plan.set(x, deck + 3, side.z(2), '#lamp');
      } else plan.set(x, deck + 1, side.z(2), '#parapet:wall');
    }
  }

  // --- the stairs down to the banks ---
  const flights = [];
  if (approach === 'both' || approach === 'west') flights.push({ x: (k) => -k, up: 'east' });
  if (approach === 'both' || approach === 'east') flights.push({ x: (k) => length - 1 + k, up: 'west' });
  for (const f of flights) {
    for (let k = 1; k <= flight; k++) {
      const x = f.x(k), y = deck - k;
      plan.fill([x, 0, -1], [x, y - 1, D], '#wall');
      for (let z = 0; z < D; z++) plan.set(x, y, z, stairs(z === 0 || z === D - 1 ? '#curb:stairs' : '#road:stairs', f.up));
      for (const z of [-1, D]) {
        plan.set(x, y, z, '#wall');
        plan.set(x, y + 1, z, stairs('#cornice:stairs', f.up));
      }
    }
    // two newel posts at the foot, with lanterns
    for (const z of [-1, D]) {
      const x = f.x(flight + 1);
      plan.fill([x, 0, z], [x, foot + 1, z], '#post');
      plan.set(x, foot + 2, z, '#post:wall');
      plan.set(x, foot + 3, z, '#lamp');
    }
  }
  return plan;
}

export default function bridge(options = {}) {
  const L = layout(options);
  return dress(draw(options), { ...palette(L), ...(options.palette ?? {}) });
}

/** For pictures: the water it crosses, and a bank at each end. */
export function stage(options = {}) {
  const { D, foot, water, length, flight } = layout(options);
  const set = new Blueprint('stage');
  const reach = 30, beside = 34;
  for (let z = -beside; z <= D - 1 + beside; z++) {
    const wobble = Math.round((drift(0, 0, z, 9, 3) - 0.5) * 8);
    const west = -flight + 2 + wobble, east = length - 1 + flight - 2 - Math.round((drift(40, 0, z, 9, 4) - 0.5) * 8);
    for (let x = -flight - reach; x <= length - 1 + flight + reach; x++) {
      const inland = Math.max(west - x, x - east); // > 0 on land
      if (inland <= 0) {
        set.set(x, -1, z, 'sand');
        for (let y = 0; y <= water; y++) set.set(x, y, z, 'water');
      } else {
        const top = inland <= 2 ? water : foot; // a strip of beach at the water's level, then the bank
        for (let y = -1; y < top; y++) set.set(x, y, z, inland <= 4 ? 'sand' : 'dirt');
        set.set(x, top, z, inland <= 4 ? 'sand' : 'grass_block');
      }
    }
  }
  return set;
}
