// A stone bridge of round arches.
//
// It runs from west to east (along x). Each pier stands in the water on a pointed foot that parts
// the current on both sides, and carries a flat buttress up to a small balcony at road level,
// where two lanterns stand. The arches are cut to the half block and ringed with pale stone, each
// with one amethyst keystone. A cornice of pale stairs carries the parapet.
//
// At each end the road comes down to the bank by a flight of stairs, or, with approach "towers",
// ends in a bridgehead: a square tower with an open room at road level, a winding stair inside
// down to a door at the foot, and a pointed roof.
//
// y = 0 is the lowest course of the piers, `foot` blocks under the water line. The stone is
// drawn as roles and dressed at the end: dark where it stands in the sea, mossy just above it,
// clean higher up.

import { Blueprint, AIR } from '../src/blueprint.js';
import { smoothArch, spiral, stairs, slab } from '../src/shapes.js';
import { pointedRoof } from '../src/architecture.js';
import { dress, blend, strata, patches, drift } from '../src/materials.js';

export const about = 'A stone bridge of round arches on pointed piers, with pale arch rings, amethyst keystones, balconies over the piers and lanterns. Options: spans (4), span (15, odd), pier (5, odd), width (7, odd: the road between the parapets), foot (3: courses under water), approach ("both", "west", "east" or "none": stairs down to the banks; "towers": a bridgehead tower at each end).';

const HEAD = 9; // a bridgehead tower is this long, and as wide as the road and its parapets

/** The numbers everything else is measured from. */
export function layout({ spans = 4, span = 15, pier = 5, width = 7, foot = 3, approach = 'both', centre = 0 } = {}) {
  const S = Math.max(7, span | 1);
  const T = Math.max(3, pier | 1);
  const D = Math.max(5, width | 1);
  const count = Math.max(1, Math.round(spans));
  const rise = S / 2;
  const spring = foot + 2; // the arches start two courses above the water
  const deck = spring + Math.ceil(rise) + 1; // the course one walks on
  // The piers, west to east: { x: its west edge, w: its thickness, kind }. A 'pier' is drawn
  // here. With `centre`, the middle one is that wide and left empty ('centre'), for whatever
  // stands there to be built by someone else. With towers, the two end ones are 'head's.
  const piers = [];
  let x = 0;
  for (let i = 0; i <= count; i++) {
    const kind = centre > 0 && count % 2 === 0 && i === count / 2 ? 'centre' : approach === 'towers' && (i === 0 || i === count) ? 'head' : 'pier';
    const w = kind === 'centre' ? centre : kind === 'head' ? HEAD : T;
    piers.push({ x, w, kind, end: i === 0 ? 'west' : i === count ? 'east' : null });
    x += w + S;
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
    roof: 'deepslate_tiles',
    dark: 'polished_deepslate',
    glass: 'glass_pane',
    floor: 'spruce_planks',
    door: 'spruce_door',
  };
}

/**
 * A bridgehead tower, drawn for the west end: x from 0 (the landward face) to 8 (the face the
 * arch springs from), as wide as the road and its parapets. The east one is its mirror image.
 */
function head({ D, foot, spring, deck, water }) {
  const p = new Blueprint('head');
  const z0 = -1, z1 = D; // the rows of the two side walls
  const last = HEAD - 1;
  const top = deck + 6; // the ceiling over the room at road level
  const mid = (D - 1) / 2;

  // The walls, from the sea bed to the eaves.
  for (let y = 0; y <= top; y++) {
    for (let x = 0; x <= last; x++) for (let z = z0; z <= z1; z++) {
      if (x === 0 || x === last || z === z0 || z === z1) p.set(x, y, z, y < spring ? '#pier' : '#wall');
    }
  }
  // A skirt where it stands in the water, on the three sides the sea is on.
  for (let x = 0; x <= last + 1; x++) for (let z = z0 - 1; z <= z1 + 1; z++) {
    if (!(x === last + 1 || z === z0 - 1 || z === z1 + 1)) continue;
    p.fill([x, 0, z], [x, water + 2, z], '#pier');
    p.set(x, water + 3, z, stairs('#pier:stairs', z < z0 ? 'south' : z > z1 ? 'north' : 'west'));
  }

  // Floors: the foot of the stair, the room at road level, and its ceiling.
  p.fill([1, foot, z0 + 1], [last - 1, foot, z1 - 1], '#road');
  for (let x = 1; x < last; x++) for (let z = z0 + 1; z < z1; z++) {
    if (x <= 3 && z <= z0 + 3) continue; // the stairwell
    p.set(x, deck, z, x === 1 || x === last - 1 || z === z0 + 1 || z === z1 - 1 ? '#curb' : '#road');
  }
  p.fill([1, top, z0 + 1], [last - 1, top, z1 - 1], '#floor');
  p.set(4, top - 1, mid, 'lantern[hanging=true]');
  p.set(5, deck - 1, mid, 'lantern[hanging=true]'); // and one over the stair

  // The stair: round a post in the corner, from the floor at the foot up to the road. It is
  // turned so that it is entered from the room at the bottom and left toward the room at the top.
  p.add(spiral(deck - foot, { slabBlock: '#vault:slab', post: '#post' }).turned(1).anchored(), [1, foot + 1, z0 + 1]);
  // A pier beside the stair's free corner: the one step in each turn that touches neither the
  // post nor a wall has it to lean on.
  p.fill([4, foot + 1, z0 + 3], [4, deck - 1, z0 + 3], '#post');

  // The door at the foot, on the landward side, a step up from the ground, between two lamp posts.
  p.set(0, foot + 1, mid, '#door[facing=east,half=lower,hinge=left]');
  p.set(0, foot + 2, mid, '#door[facing=east,half=upper,hinge=left]');
  p.set(-1, foot, mid, stairs('#wall:stairs', 'east'));
  for (const z of [mid - 1, mid + 1]) {
    p.set(-1, foot, z, '#post');
    p.set(-1, foot + 1, z, '#post:wall');
    p.set(-1, foot + 2, z, '#lamp');
  }
  // Narrow windows up the stair.
  for (const y of [foot + 5, foot + 9]) if (y + 1 < deck - 1) for (const z of [z0, z1]) p.fill([5, y, z], [5, y + 1, z], '#glass');

  // The room at road level: an arch on every side. The one toward the bridge is the way in;
  // the other three are open to the view over a low wall.
  const arch = (open) => smoothArch(5, 2.5, { height: 4, fill: '#wall', ring: '#ring', ringStairs: '#ring:stairs', ringSlab: '#ring:slab', open });
  for (const z of [z0, z1]) {
    p.add(arch(AIR), [2, deck + 3, z]);
    p.fill([2, deck + 2, z], [6, deck + 2, z], AIR);
    p.fill([2, deck + 1, z], [6, deck + 1, z], '#parapet:wall');
  }
  for (const x of [0, last]) {
    p.add(arch(AIR).turned(1), [x, deck + 3, mid - 2]);
    p.fill([x, deck + 1, mid - 2], [x, deck + 2, mid + 2], AIR);
    if (x === 0) p.fill([x, deck + 1, mid - 2], [x, deck + 1, mid + 2], '#parapet:wall');
    p.set(x === 0 ? -1 : last + 1, deck + 6, mid, '#key');
    p.set(x, deck + 6, mid, '#key');
  }

  // A string course round the tower at the level of the road: the bridge's cornice carried on.
  for (let x = -1; x <= last; x++) for (let z = z0 - 1; z <= z1 + 1; z++) {
    if (x >= 0 && z >= z0 && z <= z1) continue;
    p.set(x, deck, z, stairs('#cornice:stairs', x < 0 ? 'east' : z < z0 ? 'south' : 'north', { top: true }));
  }

  // A cornice, and a pointed roof with a lantern at its tip.
  for (let x = -1; x <= last + 1; x++) for (let z = z0 - 1; z <= z1 + 1; z++) {
    if (x >= 0 && x <= last && z >= z0 && z <= z1) continue;
    if (x === last + 1 && z === mid) continue; // the keystone stands there
    if (x === -1 && z === mid) continue;
    p.set(x, top, z, stairs('#cornice:stairs', x < 0 ? 'east' : x > last ? 'west' : z < z0 ? 'south' : 'north', { top: true }));
  }
  const roof = pointedRoof({ width: HEAD, depth: z1 - z0 + 1, stairsBlock: '#roof:stairs', block: '#roof', overhang: 1, lined: true });
  p.add(roof, [0, top + 2, z0]);
  const tip = top + 2 + roof.bounds().max[1];
  p.set(4, tip + 1, mid, '#dark:wall');
  p.set(4, tip + 2, mid, '#lamp');
  return p;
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
  for (const { x: px, kind } of piers) {
    if (kind !== 'pier') continue;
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

  // --- bridgeheads ---
  for (const { x: px, w, kind, end } of piers) {
    if (kind !== 'head') continue;
    const tower = head(L);
    plan.add(end === 'west' ? tower : tower.mirrored('x').moved(w - 1, 0, 0), [px, 0, 0]);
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
    // a lantern under the crown of the arch, hung from a boss, for whoever passes below at night
    const crown = spring + Math.floor(rise);
    plan.set(mid, crown, (D - 1) / 2, '#vault');
    plan.set(mid, crown - 1, (D - 1) / 2, 'lantern[hanging=true]');
  }

  // --- the road, the cornice, the parapet ---
  for (let x = 0; x < length; x++) {
    const over = piers.find((p) => x >= p.x && x < p.x + p.w);
    if (over && over.kind !== 'pier') continue;
    for (let z = 0; z < D; z++) plan.set(x, deck, z, z === 0 || z === D - 1 ? '#curb' : '#road');
    const px = over?.x;
    const middle = piers.some((p) => x === p.x + p.w + (S - 1) / 2);
    for (const side of sides) {
      if (px === undefined) {
        plan.set(x, deck, side.z(1), stairs('#cornice:stairs', side.toward, { top: true }));
        if (middle) {
          plan.set(x, deck + 1, side.z(1), '#post');
          plan.set(x, deck + 2, side.z(1), '#post:wall');
          plan.set(x, deck + 3, side.z(1), '#lamp');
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
  const { D, foot, water, length, flight, approach } = layout(options);
  const set = new Blueprint('stage');
  const reach = 30, beside = 34;
  // With stairs the banks begin where the flights come down; with towers, under the towers.
  const inset = approach === 'towers' ? -6 : flight - 2;
  for (let z = -beside; z <= D - 1 + beside; z++) {
    const west = -inset + Math.round((drift(0, 0, z, 9, 3) - 0.5) * 8);
    const east = length - 1 + inset - Math.round((drift(40, 0, z, 9, 4) - 0.5) * 8);
    for (let x = -flight - reach; x <= length - 1 + flight + reach; x++) {
      const inland = Math.max(west - x, x - east); // > 0 on land
      if (inland <= 0) {
        // the sea bed falls away from the banks
        const bed = Math.max(-1, water - 1 - Math.floor(-inland / 3));
        for (let y = -1; y <= bed; y++) set.set(x, y, z, y === bed ? 'sand' : 'stone');
        for (let y = bed + 1; y <= water; y++) set.set(x, y, z, 'water');
      } else {
        const top = inland <= 2 ? water : foot; // a strip of beach at the water's level, then the bank
        for (let y = -1; y < top; y++) set.set(x, y, z, inland <= 4 ? 'sand' : 'dirt');
        set.set(x, top, z, inland <= 4 ? 'sand' : 'grass_block');
      }
    }
  }
  return set;
}
