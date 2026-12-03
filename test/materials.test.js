import test from 'node:test';
import assert from 'node:assert/strict';
import { Blueprint, AIR, stateIdOf, parseBlock } from '../src/blueprint.js';
import { chance, drift, blend, strata, patches, shapeOf, dress } from '../src/materials.js';
import { stairs, slab, smoothArch, archCurve, helix, helixAngle, inArc, towardCentre, annulus, centred, cylinder } from '../src/shapes.js';
import { loadDesign } from '../src/designs.js';
import { pointedRoof, settle } from '../src/architecture.js';
import { standing, standingText } from '../src/standing.js';

test('chance is steady: the same cell always gets the same number, and the numbers spread evenly', () => {
  assert.equal(chance(3, 70, -12, 5), chance(3, 70, -12, 5));
  assert.notEqual(chance(3, 70, -12, 5), chance(3, 70, -12, 6));
  let sum = 0, low = 0;
  for (let x = 0; x < 40; x++) for (let z = 0; z < 40; z++) { const c = chance(x, 3, z); assert.ok(c >= 0 && c < 1); sum += c; if (c < 0.25) low++; }
  assert.ok(Math.abs(sum / 1600 - 0.5) < 0.03);
  assert.ok(Math.abs(low / 1600 - 0.25) < 0.04);
  // drift changes little from one cell to the next
  let jump = 0;
  for (let x = 0; x < 200; x++) jump = Math.max(jump, Math.abs(drift(x + 1, 0, 0, 8) - drift(x, 0, 0, 8)));
  assert.ok(jump < 0.25);
});

test('blend mixes by weight, strata change with height, patches come in clumps', () => {
  const mix = blend({ stone_bricks: 3, andesite: 1 });
  const count = {};
  for (let x = 0; x < 60; x++) for (let y = 0; y < 30; y++) { const b = mix(x, y, 0); count[b] = (count[b] ?? 0) + 1; }
  assert.deepEqual(Object.keys(count).sort(), ['andesite', 'stone_bricks']);
  assert.ok(Math.abs(count.andesite / 1800 - 0.25) < 0.04);

  const layers = strata([[0, 'deepslate_bricks'], [10, 'stone_bricks'], [20, 'calcite']], { fray: 1 });
  assert.equal(layers(4, 2, 4), 'deepslate_bricks');
  assert.equal(layers(4, 15, 4), 'stone_bricks');
  assert.equal(layers(4, 40, 4), 'calcite');
  assert.equal(layers(0, -5, 0), 'deepslate_bricks', 'below the lowest layer it is still the lowest');

  const mossy = patches('stone_bricks', 'mossy_stone_bricks', { share: 0.3, scale: 5 });
  let moss = 0, sameAsNext = 0;
  for (let x = 0; x < 80; x++) for (let y = 0; y < 40; y++) {
    if (mossy(x, y, 0) === 'mossy_stone_bricks') moss++;
    if (mossy(x, y, 0) === mossy(x + 1, y, 0)) sameAsNext++;
  }
  assert.ok(moss / 3200 > 0.12 && moss / 3200 < 0.5, `about a third is moss (${moss / 3200})`);
  assert.ok(sameAsNext / 3200 > 0.8, 'neighbours mostly agree: clumps, not salt and pepper');
  const dry = patches('stone_bricks', 'mossy_stone_bricks', { share: 0.5, where: () => 0 });
  for (let x = 0; x < 50; x++) assert.equal(dry(x, 0, 0), 'stone_bricks');
});

test('every stone has its stairs, its slab and its wall, its own or a relation\'s', () => {
  assert.equal(shapeOf('stone_bricks', 'stairs'), 'stone_brick_stairs');
  assert.equal(shapeOf('deepslate_tiles', 'slab'), 'deepslate_tile_slab');
  assert.equal(shapeOf('oak_planks', 'fence'), 'oak_fence');
  assert.equal(shapeOf('cracked_stone_bricks', 'wall'), 'stone_brick_wall');
  assert.equal(shapeOf('calcite', 'stairs'), 'diorite_stairs');
  assert.equal(shapeOf('polished_diorite', 'wall'), 'diorite_wall');
  assert.equal(shapeOf('calcite', 'stairs', { relations: { calcite: 'smooth_quartz' } }), 'smooth_quartz_stairs');
  assert.throws(() => shapeOf('amethyst_block', 'stairs'), /no stairs that goes with amethyst_block/);
});

test('dress turns roles into blocks and keeps how each was turned', () => {
  const plan = new Blueprint()
    .set(0, 0, 0, '#wall')
    .set(1, 0, 0, stairs('#wall:stairs', 'east', { top: true }))
    .set(2, 0, 0, slab('#roof:slab'))
    .set(3, 0, 0, '#post:wall')
    .set(4, 0, 0, '#door[facing=north,half=lower]')
    .set(5, 0, 0, 'lantern')
    .set(6, 0, 0, AIR);
  const dressed = dress(plan, { wall: 'stone_bricks', roof: () => 'deepslate_tiles', post: 'polished_diorite', door: 'spruce_door' });
  assert.equal(dressed.get(0, 0, 0), 'stone_bricks');
  assert.equal(dressed.get(1, 0, 0), 'stone_brick_stairs[facing=east,half=top]');
  assert.equal(dressed.get(2, 0, 0), 'deepslate_tile_slab[type=bottom]');
  assert.equal(dressed.get(3, 0, 0), 'diorite_wall');
  assert.equal(dressed.get(4, 0, 0), 'spruce_door[facing=north,half=lower]');
  assert.equal(dressed.get(5, 0, 0), 'lantern');
  assert.equal(dressed.get(6, 0, 0), AIR);
  assert.throws(() => dress(plan, { wall: 'stone_bricks' }), /role "roof"/);
});

test('a smooth arch is cut to the half block and ringed with its own stones', () => {
  const curve = archCurve(15, 7.5);
  assert.ok(curve(7.5, 7.4) < 0 && curve(7.5, 7.6) > 0, 'the crown of a round arch is half the span up');
  assert.ok(curve(0.2, 5) > 0, 'near the leg, high up, is stone');
  const a = smoothArch(15, 7.5, { height: 9, fill: 'stone', ring: 'calcite', ringStairs: 'diorite_stairs', ringSlab: 'diorite_slab' });
  // symmetric left to right, with the stairs mirrored
  for (const [x, y, , spec] of a) {
    const other = a.get(14 - x, y, 0);
    assert.ok(other, `${x} ${y} has its mirror`);
    assert.equal(other.replace('facing=east', 'facing=WEST').replace('facing=west', 'facing=east').replace('WEST', 'west'), spec);
  }
  assert.equal(a.get(7, 6, 0), undefined, 'under the crown is open, and nothing is written there');
  assert.equal(a.get(7, 7, 0), 'diorite_slab[type=top]', 'the crown is a slab in the upper half');
  assert.equal(a.get(7, 8, 0), 'calcite', 'with a ring stone over it');
  assert.ok(a.get(-1, 0, 0) === 'calcite' && a.get(15, 0, 0) === 'calcite', 'the ring starts on the legs');
  assert.ok([...a].some(([, , , spec]) => spec.startsWith('diorite_stairs') && spec.includes('half=top')), 'the haunches are upside-down stairs');
  assert.ok([...a].some(([, , , spec]) => spec === 'stone'), 'and plain wall above the ring');
  const cut = smoothArch(5, 2.5, { height: 4, fill: 'stone', open: AIR });
  assert.equal(cut.get(2, 0, 0), AIR, 'with open: AIR the passage is cut');
  const pointed = archCurve(6, 6);
  assert.ok(pointed(3, 5.9) < 0 && pointed(1, 5) > 0, 'a rise above half the span makes a pointed arch');
});

test('a helix climbs half a block at a time round its centre, and says where it ends', () => {
  const flight = { height: 6, perTurn: 12, from: 0 };
  const h = helix(11, 7, { ...flight, slabBlock: 'oak_slab' });
  const steps = [...h].map(([x, y, z, spec]) => ({ dx: x - 5, dz: z - 5, top: y + (parseBlock(spec).props.type === 'top' ? 1 : 0.5) }));
  assert.ok(steps.every((s) => s.top > 0 && s.top <= 6));
  assert.ok(steps.some((s) => s.top === 6), 'the last step reaches the full height');
  // along the outer edge, from east clockwise, no step rises more than half a block
  const outer = steps.filter((s) => Math.hypot(s.dx, s.dz) > 4.4).sort((a, b) => a.top - b.top);
  for (let i = 1; i < outer.length; i++) assert.ok(outer[i].top - outer[i - 1].top <= 0.5);
  assert.ok(steps.filter((s) => s.top <= 1).every((s) => s.dx > 0), 'it starts on the east side');
  assert.equal(helixAngle(flight, 6), 0.5, 'six blocks at twelve a turn end half a turn on, in the west');
  assert.ok(inArc(-5, 0.1, 0.45, 0.1) && !inArc(5, 0, 0.45, 0.1));
  assert.equal(towardCentre(4, 1), 'west');
  assert.equal(towardCentre(-1, -4), 'south');
  assert.deepEqual(centred(annulus(5, 3, 'x'), 5).filter(([dx, dz]) => dx === 0 && dz === 0), [], 'the middle of an annulus is empty');
});

test('standing: what can be laid by hand block on block, and what would need a temporary block', async () => {
  // a row of stairs in the air beside a wall, each a course above and a block inside the last: they touch by edges only
  const thin = new Blueprint().fill([0, 0, 0], [0, 2, 0], 'stone').set(1, 3, 0, stairs('stone_stairs', 'east')).set(2, 4, 0, stairs('stone_stairs', 'east'));
  const a = standing(settle(thin));
  assert.deepEqual(a.loose.map((c) => [c.x, c.y, c.z]), [[1, 3, 0], [2, 4, 0]]);
  assert.match(standingText(a), /2 blocks have no neighbour.*stone_stairs 2/);
  // the same roof with a course under each ring stands
  const lined = thin.set(1, 2, 0, 'stone').set(2, 3, 0, 'stone');
  assert.equal(standing(settle(lined)).loose.length, 0);
  // a hanging lantern wants the block above it, and nothing else will do
  const lamp = new Blueprint().set(0, 0, 0, 'stone').set(0, 1, 0, 'lantern[hanging=true]');
  assert.equal(standing(lamp).loose.length, 1);
  assert.equal(standing(lamp.set(0, 2, 0, 'stone').set(1, 2, 0, 'stone').set(1, 1, 0, 'stone').set(1, 0, 0, 'stone')).loose.length, 0);
  // a stair of slabs: a low step cannot be placed against the high step beside it
  // (two wide, up the inside of a round wall: the outer treads lean on the wall, the inner ones on nothing)
  const tower = () => cylinder(13, 9, 'stone').moved(0, -1, 0);
  const treads = tower().add(helix(11, 7, { height: 7, perTurn: 12, slabBlock: 'oak_slab' }), [1, 0, 1]);
  assert.ok(standing(treads).loose.length > 0, 'floating treads do not all stand');
  const masonry = tower().add(helix(11, 7, { height: 7, perTurn: 12, slabBlock: 'stone_brick_slab', solid: 'stone_bricks' }), [1, 0, 1]);
  assert.equal(standing(masonry).loose.length, 0, 'a solid stair does');
  // and the Crossing was drawn so that it needs nothing temporary anywhere
  const { plan } = await loadDesign('crossing');
  const whole = standing(plan);
  assert.equal(whole.impossible.length, 0);
  assert.deepEqual(whole.loose.slice(0, 5), []);
  assert.match(standingText(whole), /nothing temporary/);
});

test('a pointed roof grows steeper toward its tip and ends in one block', () => {
  const roof = pointedRoof({ width: 9, depth: 9, stairsBlock: 'deepslate_tile_stairs', block: 'deepslate_tiles' });
  const b = roof.bounds();
  assert.deepEqual([b.min[0], b.min[1], b.min[2]], [-1, -1, -1], 'the eaves hang one out and one down');
  assert.deepEqual([b.size[0], b.size[2]], [11, 11]);
  assert.ok(b.size[1] > 6, 'taller than a hip roof over the same square, which is 6');
  const top = [...roof].filter(([, y]) => y === b.max[1]);
  assert.deepEqual(top.map(([x, , z, spec]) => [x, z, spec]), [[4, 4, 'deepslate_tiles']]);
  assert.equal(roof.get(-1, -1, 3), 'deepslate_tile_stairs[facing=east,half=bottom]', 'the west eave climbs east');
  // every ring is closed: no cell of the footprint is open to the sky
  for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) assert.ok([...roof].some(([rx, , rz]) => rx === x && rz === z), `${x} ${z} is covered`);
});

test('the Crossing: a lighthouse between two arches, a tower on each shore, every part where it should be', async () => {
  const { plan, stage } = await loadDesign('crossing');
  for (const [, , , spec] of plan) if (spec !== AIR) stateIdOf(spec);
  const b = plan.bounds();
  assert.ok(b.size[0] > 80 && b.size[1] > 70, 'long and tall');
  const names = plan.blocks();
  assert.equal(names.beacon, 1);
  assert.equal(names.iron_block, 9, 'the beacon stands on its nine blocks');
  assert.ok(names.amethyst_block > 100 && names.calcite > 500 && names.lantern > 40);
  assert.equal(names.orange_bed, 2, 'the keeper has a bed (two halves)');
  assert.equal(names.spruce_door, 8, 'four doors: one at the foot of each bridgehead, two in the passage');
  // the two bridgeheads are mirror images: as many blocks of every kind west of the middle as east of it
  const mid = (b.min[0] + b.max[0]) / 2;
  const ends = { west: 0, east: 0 };
  for (const [x, , , spec] of plan) if (spec.startsWith('deepslate_tile') && Math.abs(x - mid) > 30) ends[x < mid ? 'west' : 'east']++;
  assert.ok(ends.west > 100 && ends.west === ends.east, `the two pointed roofs match (${ends.west}, ${ends.east})`);
  assert.ok(![...plan].some(([, , , spec]) => spec.startsWith('#')), 'no role is left undressed');
  // the beam's way out: nothing but glass above the beacon
  const [bx, by, bz] = [...plan].find(([, , , spec]) => spec === 'beacon');
  for (let y = by + 1; y <= b.max[1]; y++) assert.ok([undefined, AIR, 'purple_stained_glass'].includes(plan.get(bx, y, bz)), `above the beacon at ${y}: ${plan.get(bx, y, bz)}`);
  assert.ok(stage && [...stage].some(([, , , spec]) => spec === 'water'), 'it is shown standing in water');
  assert.ok(![...plan].some(([, , , spec]) => spec === 'water'), 'and the water is not part of what is built');
});

test('a sea mark: one colour in its glass, its band and its bed, a beam that gets out, a landing feet can use', async () => {
  const { plan, stage } = await loadDesign('seamark', { foot: 12, color: 'pink' });
  for (const [, , , spec] of plan) if (spec !== AIR) stateIdOf(spec);
  assert.ok(![...plan].some(([, , , spec]) => spec.startsWith('#')), 'no role is left undressed');
  const names = plan.blocks();
  assert.equal(names.beacon, 1);
  assert.equal(names.iron_block, 9, 'the beacon stands on its nine blocks');
  assert.equal(names.pink_bed, 2, 'a bed in the refuge (two halves)');
  assert.equal(names.pink_terracotta, 12, 'one band in its colour');
  assert.ok(names.pink_stained_glass_pane >= 24 && names.sea_lantern === 8 && names.amethyst_block === 12);
  // the beam's way out: the mark's own glass, then the rod, nothing that stops light
  const b = plan.bounds();
  const [bx, by, bz] = [...plan].find(([, , , spec]) => spec === 'beacon');
  for (let y = by + 1; y <= b.max[1]; y++) assert.match(plan.get(bx, y, bz) ?? '', /^(pink_stained_glass|lightning_rod)\b/, `above the beacon at ${y}`);
  // The way in, from the east: a stone whose top is the water line (the water's own course is
  // foot - 1), open above; the collar's step; a step cut into the drum; the door.
  const water = 11, z = bz;
  const landing = plan.get(bx + 5, water, z);
  assert.ok(landing && !/stairs|slab|wall/.test(landing), `a whole stone at the water line: ${landing}`);
  assert.equal(plan.get(bx + 5, water + 1, z), undefined, 'nothing over it');
  assert.match(plan.get(bx + 4, water + 1, z), /_stairs\[facing=west/);
  assert.match(plan.get(bx + 3, water + 2, z), /_stairs\[facing=west/);
  assert.match(plan.get(bx + 2, water + 3, z), /^spruce_door\[.*half=lower/);
  // the ladder runs from the refuge's floor to the watch cell's, and the cell above its top is open
  const rungs = [...plan].filter(([, , , spec]) => spec.startsWith('ladder'));
  assert.equal(rungs.length, 19);
  assert.ok(rungs.every(([x, , rz]) => x === bx - 1 && rz === bz), 'one straight ladder');
  const topRung = Math.max(...rungs.map(([, y]) => y));
  assert.equal(plan.get(bx - 1, topRung + 1, bz), undefined, 'no hatch to open at the top');
  assert.match(plan.get(bx, topRung, bz), /^spruce_planks/, 'and a floor to step onto beside it');
  assert.equal(standing(plan).loose.length, 0, 'it can be laid by hand');
  assert.ok(stage && [...stage].some(([, , , spec]) => spec === 'water'));
});
