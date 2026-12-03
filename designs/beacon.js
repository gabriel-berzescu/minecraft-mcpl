// The Beacon: a great lighthouse standing in the sea on a round bastion, made to carry a road
// through its foot.
//
// From the water up: a dark bastion with a skirt, its top a terrace ringed by a parapet and
// lanterns. On it the foot of the tower, in the grey stone of the bridge, with a gabled portal to
// the east and one to the west and a vaulted passage between them. Over the passage the keeper's
// hall; over the hall the white shaft, open inside from the hall's floor to the watch room, with a
// stair that winds up the wall. Then the corbelled gallery, the lamp room with its beacon, and a
// steep dark spire with a core of purple glass for the beam to leave by.
//
// The axis of the tower is x = 0, z = 0 while drawing; the road runs along x. y = 0 is the sea
// bed course, as for the bridge, and `deck` is the course the road lies in.

import { Blueprint, AIR } from '../src/blueprint.js';
import { disc, ring, annulus, smoothArch, helix, helixAngle, inArc, centred, towardCentre, stairs, slab } from '../src/shapes.js';
import { dress } from '../src/materials.js';
import { palette as bridgePalette } from './bridge.js';

export const about = 'A great lighthouse on a round sea bastion: a road passes through its foot between two gabled portals; inside, a keeper\'s hall, an open shaft with a winding stair, a watch room, a gallery and a lamp room with a real beacon under a spire with a glass core. Options: deck (14: the course of the road), foot (3: courses under water).';

export function palette(levels = {}) {
  return {
    ...bridgePalette(levels),
    shaft: 'calcite',
    band: 'amethyst_block',
    trim: 'polished_diorite',
    roof: 'deepslate_tiles',
    glass: 'glass_pane',
    stained: 'purple_stained_glass_pane',
    floor: 'spruce_planks',
    step: 'spruce_planks',
    deck: 'polished_andesite',
    rail: 'iron_bars',
    dark: 'polished_deepslate',
    door: 'spruce_door',
    core: 'purple_stained_glass',
  };
}

// The measures of the tower, in courses above the road (dy) and in blocks across.
export const M = {
  bastion: 23, // across; its skirt and its parapet are 25
  foot: 15, footTop: 13, // the grey foot: dy 1..13
  hall: 8, // the hall's floor course
  lower: 13, lowerTop: 27, // the lower white shaft: dy 14..27
  upper: 11, upperTop: 39, // the upper shaft: dy 28..39
  watch: 34, // the watch room's floor course
  gallery: 40, galleryAcross: 15,
  lamp: 9, lampTop: 46,
  spire: 11,
  bands: [15, 21, 27, 34],
};

export function draw({ deck = 14, foot = 3 } = {}) {
  const plan = new Blueprint('beacon');
  const water = foot - 1;
  const Y = (dy) => deck + dy;
  /** Lay a round shape d across with its centre on the axis. */
  const lay = (shape, d, y) => plan.add(shape, [-(d - 1) / 2, y, -(d - 1) / 2]);
  const road = (x, z) => Math.abs(z) <= 3 && Math.abs(x) >= 9; // where the road comes onto the terrace

  // --- the bastion ---
  const DB = M.bastion;
  for (let y = 0; y < deck; y++) lay(annulus(DB, DB - 4, y < foot + 2 ? '#pier' : '#wall'), DB, y);
  for (let y = 0; y <= water + 2; y++) lay(annulus(DB + 2, DB, '#pier'), DB + 2, y);
  for (const [x, z] of centred(annulus(DB + 2, DB, 'x'), DB + 2)) plan.set(x, water + 3, z, stairs('#pier:stairs', towardCentre(x, z)));

  // Twelve buttresses rise from the skirt to the cornice, one under each lamp post of the terrace,
  // and between them, just under the water line, lamps that make the sea glow round the tower.
  const skirt = centred(annulus(DB + 2, DB, 'x'), DB + 2);
  const nearest = (a, r) => (best, cell) => (Math.hypot(cell[0] - r * Math.cos(a), cell[1] - r * Math.sin(a)) < Math.hypot(best[0] - r * Math.cos(a), best[1] - r * Math.sin(a)) ? cell : best);
  for (let i = 0; i < 12; i++) {
    const a = (i + 0.5) / 12 * 2 * Math.PI;
    const [x, z] = skirt.reduce(nearest(a, 12));
    plan.fill([x, water + 3, z], [x, deck - 1, z], '#wall');
    const [lx, lz] = skirt.reduce(nearest(a + Math.PI / 12, 12));
    if (Math.abs(lx) > 4) plan.set(lx, water - 1, lz, 'sea_lantern'); // not in the mouth of a water gate
  }

  // --- the harbour inside the bastion ---
  // A water gate to the north and one to the south, so a boat can pass under the lighthouse the
  // other way from the road: an arch through the wall, lanterns beside it.
  const spring = foot + 2;
  const gate = smoothArch(7, 3.5, { height: 5, depth: 2, fill: '#wall', ring: '#ring', ringStairs: '#ring:stairs', ringSlab: '#ring:slab' });
  for (const s of [1, -1]) {
    for (let x = -3; x <= 3; x++) for (let y = 0; y <= spring + 4; y++) for (const z of [10, 11, 12]) plan.set(x, y, z * s, null);
    plan.add(gate, [-3, spring, s > 0 ? 10 : -11]);
    plan.set(0, spring + 4, 11 * s, '#key');
    plan.set(0, spring + 4, 12 * s, '#key');
    for (const x of [-5, 5]) {
      plan.set(x, water + 3, 11 * s, '#post');
      plan.set(x, water + 4, 11 * s, '#lamp');
    }
  }
  // A quay round the inside of the wall, cut by the channel; eight columns standing in the basin.
  for (const [x, z] of centred(annulus(DB - 4, DB - 8, 'x'), DB - 4)) {
    if (Math.abs(x) <= 3) continue;
    // a shelf carried by the wall, not a mass down to the sea bed: the sea may be deep here
    plan.fill([x, foot - 2, z], [x, foot - 1, z], '#pier');
    plan.set(x, foot, z, '#road');
  }
  // A landing stone by each mooring post, level with the water. The quay stands a block above
  // the sea, which neither a swimmer nor someone stepping out of a boat can climb: they need a
  // stone whose top is at the water line, and from it the quay is one step up.
  if (water >= 0) for (const sx of [1, -1]) for (const sz of [1, -1]) plan.set(5 * sx, water, 5 * sz, 'cobbled_deepslate');
  for (const [x, z] of [[6, 3], [4, 6], [-4, 6], [-6, 3], [-6, -3], [-4, -6], [4, -6], [6, -3]]) {
    plan.fill([x, 0, z], [x, foot, z], '#pier');
    plan.fill([x, foot + 1, z], [x, deck - 2, z], '#post');
    plan.set(x, deck - 1, z, '#trim');
  }
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * 2 * Math.PI;
    plan.set(Math.round(4.6 * Math.cos(a)), deck - 1, Math.round(4.6 * Math.sin(a)), 'lantern[hanging=true]');
  }
  // one great lamp on a chain over the middle of the basin
  plan.fill([0, deck - 4, 0], [0, deck - 1, 0], 'iron_chain[axis=y]');
  plan.set(0, deck - 5, 0, 'lantern[hanging=true]');
  // on the quay: posts to tie a boat to by the channel, and what a harbour collects
  for (const [x, z] of [[4, 7], [-4, 7], [4, -7], [-4, -7]]) {
    plan.set(x, foot + 1, z, '#dark:wall');
    plan.set(x, foot + 2, z, '#lamp');
  }
  plan.set(-8, foot + 1, 2, 'barrel[facing=up]');
  plan.set(-8, foot + 1, 3, 'barrel[facing=up]');
  plan.set(-8, foot + 2, 3, 'barrel[facing=east]');
  plan.set(-9, foot + 1, 1, 'chest[facing=east]');
  // The stair from the quay up to the terrace: one block wide, close along the wall. It starts
  // on the quay just east of the north channel, passes high over the south gate and comes out
  // on the terrace south of the tower.
  const harbourStair = { perTurn: 28, height: deck - foot, from: -0.18 };
  const out = helixAngle(harbourStair, harbourStair.height); // where it reaches the terrace, in turns
  const open = 3 / harbourStair.perTurn; // the part of it that needs the terrace open overhead
  const stairwell = (x, z) => Math.hypot(x, z) > 8.5 && Math.hypot(x, z) < 9.5 && inArc(x, z, out - open, open);

  // --- the terrace ---
  for (const [x, z] of centred(disc(DB, 'x'), DB)) {
    const r = Math.hypot(x, z);
    plan.set(x, deck, z, stairwell(x, z) ? AIR : r > 10.4 ? '#curb' : '#road');
  }
  lay(helix(DB - 4, DB - 6, { ...harbourStair, slabBlock: '#vault:slab', solid: '#vault' }), DB - 4, foot + 1);
  // a low wall round the stairwell: along both its sides and across the end one could fall in at
  for (const [d, inner] of [[DB - 2, DB - 4], [DB - 6, DB - 8]]) {
    for (const [x, z] of centred(annulus(d, inner, 'x'), d)) if (inArc(x, z, out - open - 0.02, open + 0.02)) plan.set(x, deck + 1, z, '#parapet:wall');
  }
  for (const [x, z] of centred(annulus(DB - 4, DB - 6, 'x'), DB - 4)) if (inArc(x, z, out - open - 0.02, 0.02)) plan.set(x, deck + 1, z, '#parapet:wall');
  for (const [x, z] of centred(annulus(DB + 2, DB, 'x'), DB + 2)) {
    if (!road(x, z)) plan.set(x, deck, z, stairs('#cornice:stairs', towardCentre(x, z), { top: true }));
  }
  // Where the rim meets the lamp posts of the portals, the inner corner of its curve would close
  // the one cell that leads from the terrace to the road: that corner is left out. (Found on the
  // first visit: the stair from the harbour came up onto a terrace with no way off it.)
  const rim = centred(ring(DB + 2, 'x', { joined: true }), DB + 2).filter(([x, z]) => !road(x, z) && !(Math.abs(x) === 10 && Math.abs(z) === 5));
  for (const [x, z] of rim) plan.set(x, deck + 1, z, '#parapet:wall');
  // twelve lamp posts round the rim, none of them in the road
  for (let i = 0; i < 12; i++) {
    const a = (i + 0.5) / 12 * 2 * Math.PI;
    const [x, z] = rim.reduce((best, cell) => (Math.hypot(cell[0] - 12 * Math.cos(a), cell[1] - 12 * Math.sin(a)) < Math.hypot(best[0] - 12 * Math.cos(a), best[1] - 12 * Math.sin(a)) ? cell : best));
    plan.set(x, deck + 1, z, '#post');
    plan.set(x, deck + 2, z, '#post:wall');
    plan.set(x, deck + 3, z, '#lamp');
  }

  // --- the foot of the tower ---
  const DF = M.foot;
  for (let dy = 1; dy <= M.footTop; dy++) lay(ring(DF, dy <= M.hall ? '#wall' : '#shaft'), DF, Y(dy));
  for (const [x, z] of centred(annulus(DF, DF - 2, 'x'), DF)) plan.set(x, Y(M.footTop + 1), z, stairs('#trim:stairs', towardCentre(x, z)));

  // the passage: two walls, a barrel vault, solid above it up to the hall's floor
  plan.fill([-6, Y(1), -3], [6, Y(7), -3], '#wall');
  plan.fill([-6, Y(1), 3], [6, Y(7), 3], '#wall');
  const vault = (depth, role) => smoothArch(5, 2.5, { height: 4, depth, fill: '#wall', ring: role, ringStairs: `${role}:stairs`, ringSlab: `${role}:slab`, open: AIR }).turned(1);
  plan.add(vault(13, '#vault'), [6, Y(4), -2]);

  // the portals: a block of wall standing out from the round foot, an arch through it, a gable over it
  for (const s of [1, -1]) {
    plan.fill([7 * s, Y(1), -4], [8 * s, Y(8), 4], '#wall');
    plan.add(vault(2, '#ring'), [s > 0 ? 8 : -7, Y(4), -2]);
    plan.fill([6 * s, Y(1), -2], [8 * s, Y(3), 2], AIR);
    plan.set(8 * s, Y(7), 0, '#key');
    plan.set(9 * s, Y(7), 0, '#key');
    for (let k = 0; k <= 5; k++) {
      for (let x = 6; x <= 9; x++) {
        for (const z of k === 5 ? [0] : [-(5 - k), 5 - k]) {
          if (x * x + z * z <= 56.25) continue; // not inside the round wall
          plan.set(x * s, Y(9 + k), z, k === 5 ? slab('#roof:slab') : stairs('#roof:stairs', z < 0 ? 'south' : 'north'));
        }
      }
      if (k < 5) plan.fill([7 * s, Y(9 + k), -(4 - k)], [8 * s, Y(9 + k), 4 - k], '#shaft');
    }
    // a window in the gable, set back in the wall, to light the hall
    plan.fill([7 * s, Y(10), 0], [7 * s, Y(11), 0], '#stained');
    plan.fill([8 * s, Y(10), 0], [8 * s, Y(11), 0], AIR);
    // the road's parapets end in a lamp post against the portal
    for (const z of [-4, 4]) {
      plan.set(9 * s, deck + 1, z, '#post');
      plan.set(9 * s, deck + 2, z, '#post:wall');
      plan.set(9 * s, deck + 3, z, '#lamp');
    }
  }
  // lanterns under the crown of the vault, hung from a boss
  for (const x of [-4, 0, 4]) {
    plan.set(x, Y(6), 0, '#vault');
    plan.set(x, Y(5), 0, 'lantern[hanging=true]');
  }

  // the north chamber: a door from the passage, and a flight up to the hall
  plan.set(-5, Y(1), -3, '#door[facing=north,half=lower,hinge=left]');
  plan.set(-5, Y(2), -3, '#door[facing=north,half=upper,hinge=left]');
  for (let i = 0; i < 7; i++) {
    if (i > 0) plan.fill([-4 + i, Y(1), -4], [-4 + i, Y(i), -4], '#wall');
    plan.set(-4 + i, Y(1 + i), -4, stairs('#wall:stairs', 'east'));
  }
  // the south chamber: a door, and the keeper's workshop
  plan.set(5, Y(1), 3, '#door[facing=south,half=lower,hinge=left]');
  plan.set(5, Y(2), 3, '#door[facing=south,half=upper,hinge=left]');
  plan.set(-4, Y(1), 4, 'crafting_table');
  plan.set(-3, Y(1), 5, 'furnace[facing=north]');
  plan.set(-2, Y(1), 6, 'barrel[facing=up]');
  plan.set(-1, Y(1), 6, 'barrel[facing=up]');
  plan.set(-1, Y(2), 6, 'barrel[facing=north]');
  plan.set(1, Y(1), 6, 'chest[facing=north]');
  plan.set(2, Y(1), 6, 'chest[facing=north]');
  plan.set(0, Y(3), 6, 'lantern');
  plan.set(0, Y(2), 6, '#wall');
  plan.set(0, Y(1), 6, '#wall');

  // --- the keeper's hall ---
  lay(disc(DF - 2, '#floor'), DF - 2, Y(M.hall));
  plan.fill([0, Y(M.hall), -4], [2, Y(M.hall), -4], AIR); // the stair comes up here
  // tall windows north and south, with a sill and a hood
  for (const z of [-7, 7]) for (const x of [-1, 0, 1]) {
    plan.fill([x, Y(10), z], [x, Y(12), z], '#glass');
    const out = z < 0 ? z - 1 : z + 1, facing = z < 0 ? 'south' : 'north';
    plan.set(x, Y(13), out, stairs('#trim:stairs', facing));
    plan.set(x, Y(9), out, stairs('#trim:stairs', facing, { top: true }));
  }
  // what the keeper lives with: a bed under the stair, books, a chest, a desk in the middle of the well
  plan.set(-5, Y(9), 2, 'orange_bed[facing=north,part=foot]');
  plan.set(-5, Y(9), 3, 'chest[facing=east]');
  for (const [x, z] of [[-3, -5], [-4, -4], [-5, -3]]) plan.fill([x, Y(9), z], [x, Y(10), z], 'bookshelf');
  plan.set(-4, Y(9), -2, 'lectern[facing=east]');
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) plan.set(x, Y(9), z, x || z ? 'orange_carpet' : 'cartography_table');
  plan.set(0, Y(10), 0, 'lantern');

  // a cornice round the foot at the level of the hall's floor, and a buttress on each diagonal
  for (const [x, z] of centred(annulus(DF + 2, DF, 'x'), DF + 2)) {
    if (Math.abs(z) <= 5 && Math.abs(x) >= 6) continue; // the portals
    plan.set(x, Y(M.hall), z, stairs('#trim:stairs', towardCentre(x, z), { top: true }));
  }
  for (const sx of [1, -1]) for (const sz of [1, -1]) {
    for (const [x, z, face] of [[6 * sx, 5 * sz, sx > 0 ? 'west' : 'east'], [5 * sx, 6 * sz, sz > 0 ? 'north' : 'south']]) {
      plan.fill([x, Y(1), z], [x, Y(M.hall - 2), z], '#wall');
      plan.set(x, Y(M.hall - 1), z, stairs('#wall:stairs', face));
    }
  }

  // --- the shaft ---
  const band = (dy) => M.bands.includes(dy);
  for (let dy = M.footTop + 1; dy <= M.lowerTop; dy++) lay(ring(M.lower, band(dy) ? '#band' : '#shaft'), M.lower, Y(dy));
  for (const [x, z] of centred(annulus(M.lower, M.upper, 'x'), M.lower)) plan.set(x, Y(M.lowerTop + 1), z, stairs('#trim:stairs', towardCentre(x, z)));
  for (let dy = M.lowerTop + 1; dy <= M.upperTop; dy++) lay(ring(M.upper, band(dy) ? '#band' : '#shaft'), M.upper, Y(dy));

  // the stair: up the wall of the lower shaft, a landing, then up the wall of the upper shaft
  const first = { from: 0, perTurn: 12, height: 17 };
  const flight = helix(M.lower - 2, M.lower - 6, { ...first, slabBlock: '#step:slab', solid: '#step' });
  lay(flight, M.lower - 2, Y(M.hall + 1));
  // In the hall the wall stands a step back from the stair, so there the stair stands on books:
  // shelves under it, from the floor up, as high as the hall is.
  for (const [x, y, z] of flight) {
    const c = (M.lower - 3) / 2;
    if (y > 3) continue; // the first third of a turn; beyond it the keeper's bed stands under the stair
    for (let below = y - 1; below >= 0; below--) {
      const at = [x - c, Y(M.hall + 1) + below, z - c];
      if (!plan.has(...at)) plan.set(...at, 'bookshelf');
    }
  }
  const turn = helixAngle(first, first.height);
  const landingY = Y(M.hall + first.height); // the course whose top the first flight reaches
  for (const [x, z] of centred(annulus(M.lower - 2, M.upper - 6, 'x'), M.lower - 2)) if (inArc(x, z, turn, 0.14)) plan.set(x, landingY, z, '#floor');
  const second = { from: turn + 0.14, perTurn: 9, height: Y(M.watch) - landingY };
  lay(helix(M.upper - 2, M.upper - 6, { ...second, slabBlock: '#step:slab', solid: '#step' }), M.upper - 2, landingY + 1);
  const arrival = helixAngle(second, second.height);

  // the watch room: a floor with the stair coming up through it, windows all round, a ladder to the gallery
  for (const [x, z] of centred(disc(M.upper - 2, 'x'), M.upper - 2)) {
    const onStair = Math.hypot(x, z) > 2.5 && inArc(x, z, arrival - 0.3, 0.3);
    // the stair's own last step lies in this course: the opening must not wipe it out
    if (onStair && plan.has(x, Y(M.watch), z)) continue;
    plan.set(x, Y(M.watch), z, onStair ? AIR : '#floor');
  }
  const r = (M.upper - 1) / 2;
  for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const side of [-1, 0, 1]) {
      if (fz === -1 && side === 0) continue; // the ladder's wall
      plan.fill([fx * r + fz * side, Y(M.watch + 2), fz * r + fx * side], [fx * r + fz * side, Y(M.watch + 3), fz * r + fx * side], '#glass');
    }
  }
  // a lamp on a long chain down the middle of the well, so the stair is not climbed in the dark
  plan.fill([0, Y(M.watch - 8), 0], [0, Y(M.watch - 1), 0], 'iron_chain[axis=y]');
  plan.set(0, Y(M.watch - 9), 0, 'lantern[hanging=true]');
  // the ladder to the lamp room climbs a pier that stands against the north wall
  for (let dy = M.watch + 1; dy < M.gallery; dy++) {
    plan.set(0, Y(dy), -(r - 1), '#shaft');
    plan.set(0, Y(dy), -(r - 2), 'ladder[facing=south]');
  }

  // windows that follow the stair up: one on each side it passes, at the height of someone climbing
  const flights = [[first, Y(M.hall + 1), M.lower, M.footTop + 2, M.lowerTop - 1], [second, landingY + 1, M.upper, M.lowerTop + 2, M.watch - 2]];
  for (const [flight, base, across, lowest, highest] of flights) {
    const face = (across - 1) / 2;
    for (let quarter = Math.ceil(flight.from * 4); quarter / 4 < helixAngle(flight, flight.height); quarter++) {
      const y = base + Math.round((quarter / 4 - flight.from) * flight.perTurn) + 1;
      if (y < Y(lowest) || y + 1 > Y(highest)) continue;
      const [fx, fz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][((quarter % 4) + 4) % 4];
      const inFacing = towardCentre(fx, fz);
      plan.fill([fx * face, y, fz * face], [fx * face, y + 1, fz * face], '#glass');
      plan.set(fx * (face + 1), y + 2, fz * (face + 1), stairs('#trim:stairs', inFacing));
      plan.set(fx * (face + 1), y - 1, fz * (face + 1), stairs('#trim:stairs', inFacing, { top: true }));
    }
  }

  // --- the gallery ---
  const DG = M.galleryAcross;
  for (const [x, z] of centred(annulus(DG - 2, M.upper, 'x'), DG - 2)) {
    plan.set(x, Y(M.gallery - 2), z, stairs('#trim:stairs', towardCentre(x, z), { top: true }));
    plan.set(x, Y(M.gallery - 1), z, '#trim');
  }
  for (const [x, z] of centred(annulus(DG, DG - 2, 'x'), DG)) plan.set(x, Y(M.gallery - 1), z, stairs('#trim:stairs', towardCentre(x, z), { top: true }));
  lay(disc(DG, '#deck'), DG, Y(M.gallery));
  const rail = centred(ring(DG, 'x', { joined: true }), DG);
  for (const [x, z] of rail) plan.set(x, Y(M.gallery + 1), z, '#rail');
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) / 8 * 2 * Math.PI;
    const [x, z] = rail.reduce((best, cell) => (Math.hypot(cell[0] - 7 * Math.cos(a), cell[1] - 7 * Math.sin(a)) < Math.hypot(best[0] - 7 * Math.cos(a), best[1] - 7 * Math.sin(a)) ? cell : best));
    plan.set(x, Y(M.gallery + 1), z, '#dark:wall');
    plan.set(x, Y(M.gallery + 2), z, '#lamp');
  }

  // --- the lamp room ---
  const DL = M.lamp;
  plan.fill([-1, Y(M.gallery), -1], [1, Y(M.gallery), 1], 'iron_block');
  plan.set(0, Y(M.gallery + 1), 0, 'beacon');
  plan.set(0, Y(M.gallery), -(r - 2), 'spruce_trapdoor[facing=south,half=top,open=false]'); // the ladder's hatch
  const glazing = centred(ring(DL, 'x', { joined: true }), DL);
  for (const [x, z] of glazing) {
    // eight posts, and glass between them
    const post = [0, 1, 2, 3, 4, 5, 6, 7].some((i) => { const a = (i + 0.5) / 8 * 2 * Math.PI; return Math.hypot(x - 4.2 * Math.cos(a), z - 4.2 * Math.sin(a)) < 0.75; });
    plan.set(x, Y(M.gallery + 1), z, '#shaft');
    for (let dy = M.gallery + 2; dy < M.lampTop; dy++) plan.set(x, Y(dy), z, post ? '#dark:wall' : '#glass');
    plan.set(x, Y(M.lampTop), z, '#dark');
  }
  plan.fill([0, Y(M.gallery + 1), (DL - 1) / 2], [0, Y(M.gallery + 2), (DL - 1) / 2], AIR); // the way out to the gallery, on the south
  for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) plan.set(x, Y(M.gallery + 1), z, 'amethyst_cluster[facing=up]');

  // --- the spire: wide and shallow at the eaves, steeper with every ring, a core of glass ---
  const top = M.lampTop + 1;
  lay(disc(DL, '#dark'), DL, Y(top));
  for (const [x, z] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) plan.set(x, Y(top - 1), z, 'lantern[hanging=true]');
  for (const [x, z] of centred(ring(M.spire, 'x', { joined: true }), M.spire)) plan.set(x, Y(top), z, stairs('#roof:stairs', towardCentre(x, z), { top: true }));
  let dy = top + 1;
  for (let d = M.spire, n = 0; d >= 3; d -= 2, n++) {
    const courses = n < 2 ? 0 : n < 4 ? 1 : 2; // whole courses under the sloping one
    // a hidden floor inside, level with the ring below, for this ring to stand on
    if (n > 0) lay(disc(d, '#roof'), d, Y(dy - 1));
    for (let i = 0; i < courses; i++) lay(ring(d, '#roof'), d, Y(dy++));
    for (const [x, z] of centred(ring(d, 'x'), d)) plan.set(x, Y(dy), z, stairs('#roof:stairs', towardCentre(x, z)));
    dy++;
  }
  plan.fill([0, Y(top), 0], [0, Y(dy + 1), 0], '#core');
  return plan;
}

export default function beacon(options = {}) {
  const levels = { water: (options.foot ?? 3) - 1, deck: options.deck ?? 14 };
  return dress(draw(options), { ...palette(levels), ...(options.palette ?? {}) });
}

/** For pictures: the sea around it. */
export function stage({ foot = 3 } = {}) {
  const set = new Blueprint('stage');
  for (let x = -44; x <= 44; x++) for (let z = -44; z <= 44; z++) {
    set.set(x, -1, z, 'sand');
    for (let y = 0; y < foot; y++) set.set(x, y, z, 'water');
  }
  return set;
}
