// A sea mark: a slender light tower standing in open water, one of a line of them that shows
// the way between two shores. Each has a colour of its own: the glass of its lantern, the beam of
// its beacon, a band under its gallery and the bed in its refuge.
//
// From the sea bed up: a round pier with a collar of steps at the water line and lamps under the
// surface that make the sea glow round it; a landing stone for a boat on the east; four stepped
// buttresses with lanterns; a refuge at the foot (a bed, a chest); a white shaft with a ladder up
// its well; a corbelled gallery with a watch cell; over it the lantern, glazed in the mark's
// colour round a real beacon; a steep dark spire with a core of the same glass for the beam to
// leave by, and a copper rod on its tip.
//
// The axis is x = 0, z = 0 while drawing. y = 0 is the sea bed course; `foot` courses lie under
// the first dry one, as for the bridge and the beacon.

import { Blueprint, AIR } from '../src/blueprint.js';
import { disc, ring, annulus, centred, towardCentre, stairs, slab } from '../src/shapes.js';
import { dress } from '../src/materials.js';
import { palette as bridgePalette } from './bridge.js';

export const about = 'A sea mark: a slender light tower in open water with a landing stone, a refuge at its foot, a ladder up its well, a gallery, and a lantern in its own colour round a real beacon. Options: color (orange: any dye colour), foot (3: courses under water).';

export function palette({ water = 2, color = 'orange' } = {}) {
  return {
    ...bridgePalette({ water, deck: water + 12 }),
    shaft: 'calcite',
    band: 'amethyst_block',
    hue: `${color}_terracotta`,
    trim: 'polished_diorite',
    roof: 'deepslate_tiles',
    dark: 'polished_deepslate',
    deck: 'polished_andesite',
    rail: 'iron_bars',
    glass: 'glass_pane',
    stained: `${color}_stained_glass_pane`,
    core: `${color}_stained_glass`,
    bed: `${color}_bed`,
    floor: 'spruce_planks',
    door: 'spruce_door',
  };
}

// The measures, in courses above the water (dy: the water's own course is 0) and blocks across.
export const M = {
  collar: 9, drum: 7, shaft: 5,
  ledge: 2, // the drum's top course: the floor of the refuge
  grey: 7, // the shaft is grey stone up to here, white above
  band: 12, hue: 18,
  gallery: 21, galleryAcross: 9, // the gallery's deck course
  lamp: 25, lampTop: 27, // the lantern's glass
};

export function draw({ foot = 3 } = {}) {
  const plan = new Blueprint('seamark');
  const water = foot - 1;
  const Y = (dy) => water + dy;
  const lay = (shape, d, y) => plan.add(shape, [-(d - 1) / 2, y, -(d - 1) / 2]);
  const cells = (shape, d) => centred(shape, d);

  // --- the pier: a drum from the sea bed, a collar of steps at the water line ---
  for (let y = 0; y <= Y(M.ledge); y++) lay(disc(M.drum, y === Y(M.ledge) ? '#road' : '#pier'), M.drum, y);
  for (let y = Math.max(0, Y(-3)); y <= Y(0); y++) lay(annulus(M.collar, M.drum, '#pier'), M.collar, y);
  for (const [x, z] of cells(annulus(M.collar, M.drum, 'x'), M.collar)) plan.set(x, Y(1), z, stairs('#pier:stairs', towardCentre(x, z)));
  // lamps just under the surface, all round
  if (water >= 1) for (const [x, z] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]]) plan.set(x, Y(-1), z, 'sea_lantern');

  // The landing, on the east: a stone level with the water to step onto from a boat or out of
  // the sea, then the collar's own step, then one cut into the drum, and the door.
  for (const z of [-1, 0, 1]) plan.fill([5, Math.max(0, Y(-2)), z], [5, Y(0), z], '#pier');
  plan.set(3, Y(M.ledge), 0, stairs('#pier:stairs', 'west'));

  // --- four stepped buttresses on the diagonals, a lantern on each ---
  for (const sx of [1, -1]) for (const sz of [1, -1]) {
    plan.fill([3 * sx, Y(1), 3 * sz], [3 * sx, Y(3), 3 * sz], '#wall');
    plan.set(3 * sx, Y(4), 3 * sz, '#dark:wall');
    plan.set(3 * sx, Y(5), 3 * sz, '#lamp');
    plan.fill([2 * sx, Y(M.ledge + 1), 2 * sz], [2 * sx, Y(M.grey), 2 * sz], '#wall');
    plan.set(2 * sx, Y(M.grey + 1), 2 * sz, slab('#trim:slab'));
  }

  // --- the shaft ---
  for (let dy = M.ledge + 1; dy <= M.lamp - 1; dy++) {
    const role = dy === M.band ? '#band' : dy === M.hue ? '#hue' : dy <= M.grey ? '#wall' : '#shaft';
    lay(ring(M.shaft, role), M.shaft, Y(dy));
  }
  // slit windows in the mark's colour: over the door, and higher up to the north and the south
  plan.fill([2, Y(9), 0], [2, Y(10), 0], '#stained');
  for (const z of [-2, 2]) plan.fill([0, Y(14), z], [0, Y(15), z], '#stained');

  // the refuge at the foot: a door on the east, a floor of planks, a bed, a chest, a light
  lay(disc(3, '#floor'), 3, Y(M.ledge));
  plan.set(2, Y(M.ledge + 1), 0, '#door[facing=west,half=lower,hinge=left]');
  plan.set(2, Y(M.ledge + 2), 0, '#door[facing=west,half=upper,hinge=left]');
  plan.set(0, Y(M.ledge + 1), -1, '#bed[facing=east,part=foot]');
  plan.set(0, Y(M.ledge + 1), 1, 'chest[facing=north]');
  plan.set(1, Y(M.ledge + 1), 1, 'lantern');

  // the ladder up the well, on the west wall, to the floor of the watch cell
  for (let dy = M.ledge + 1; dy <= M.gallery; dy++) plan.set(-1, Y(dy), 0, 'ladder[facing=east]');

  // --- the gallery ---
  const DG = M.galleryAcross;
  for (const [x, z] of cells(annulus(DG - 2, M.shaft, 'x'), DG - 2)) {
    plan.set(x, Y(M.gallery - 2), z, stairs('#trim:stairs', towardCentre(x, z), { top: true }));
    plan.set(x, Y(M.gallery - 1), z, '#trim');
  }
  for (const [x, z] of cells(annulus(DG, DG - 2, 'x'), DG)) plan.set(x, Y(M.gallery - 1), z, stairs('#trim:stairs', towardCentre(x, z), { top: true }));
  for (const [x, z] of cells(annulus(DG, M.shaft, 'x'), DG)) plan.set(x, Y(M.gallery), z, '#deck');
  const rail = cells(ring(DG, 'x', { joined: true }), DG);
  for (const [x, z] of rail) plan.set(x, Y(M.gallery + 1), z, '#rail');
  for (const sx of [1, -1]) for (const sz of [1, -1]) {
    plan.set(3 * sx, Y(M.gallery + 1), 3 * sz, '#dark:wall');
    plan.set(3 * sx, Y(M.gallery + 2), 3 * sz, '#lamp');
  }

  // the watch cell, level with the gallery: the ladder comes up through its floor, a doorway east
  for (const [x, z] of cells(disc(3, 'x'), 3)) if (!(x === -1 && z === 0)) plan.set(x, Y(M.gallery), z, '#floor');
  plan.fill([2, Y(M.gallery + 1), 0], [2, Y(M.gallery + 2), 0], AIR);
  for (const z of [-2, 2]) plan.set(0, Y(M.gallery + 2), z, '#glass');
  plan.set(0, Y(M.gallery - 1), 0, 'lantern[hanging=true]'); // under the cell's floor, so the ladder is not climbed in the dark

  // --- the lantern: a beacon on its bed of iron, glass in the mark's colour between four posts ---
  plan.fill([-1, Y(M.lamp - 1), -1], [1, Y(M.lamp - 1), 1], 'iron_block');
  plan.set(0, Y(M.lamp), 0, 'beacon');
  for (const [x, z] of cells(ring(M.shaft, 'x'), M.shaft)) {
    const post = x === 0 || z === 0;
    for (let dy = M.lamp; dy <= M.lampTop; dy++) plan.set(x, Y(dy), z, post ? '#dark:wall' : '#stained');
  }

  // --- the spire ---
  const top = M.lampTop + 1;
  lay(disc(M.shaft, '#dark'), M.shaft, Y(top));
  for (const [x, z] of cells(ring(M.shaft + 2, 'x', { joined: true }), M.shaft + 2)) plan.set(x, Y(top), z, stairs('#roof:stairs', towardCentre(x, z), { top: true }));
  // steep: under each sloping ring a whole course, and inside it a floor for the next to stand on
  lay(disc(M.shaft, '#roof'), M.shaft, Y(top + 1));
  for (const [x, z] of cells(ring(M.shaft, 'x'), M.shaft)) plan.set(x, Y(top + 2), z, stairs('#roof:stairs', towardCentre(x, z)));
  lay(disc(3, '#roof'), 3, Y(top + 2));
  lay(disc(3, '#roof'), 3, Y(top + 3));
  for (const [x, z] of cells(ring(3, 'x'), 3)) plan.set(x, Y(top + 4), z, stairs('#roof:stairs', towardCentre(x, z)));
  plan.fill([0, Y(M.lamp + 1), 0], [0, Y(top + 5), 0], '#core');
  plan.set(0, Y(top + 6), 0, 'lightning_rod[facing=up]');
  return plan;
}

export default function seamark(options = {}) {
  const foot = options.foot ?? 3;
  return dress(draw({ foot }), { ...palette({ water: foot - 1, color: options.color ?? 'orange' }), ...(options.palette ?? {}) });
}

/** For pictures: the sea around it. */
export function stage({ foot = 3 } = {}) {
  const set = new Blueprint('stage');
  for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) {
    set.set(x, -1, z, 'sand');
    for (let y = 0; y < foot; y++) set.set(x, y, z, 'water');
  }
  return set;
}
