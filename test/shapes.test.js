import test from 'node:test';
import assert from 'node:assert/strict';
import { AIR, Blueprint, stateIdOf } from '../src/blueprint.js';
import { box, walls, shell, disc, ring, annulus, spire, cylinder, sphere, dome, cone, pyramid, line, arch, flight, spiral, stairs, slab, leftOf, rightOf, opposite } from '../src/shapes.js';
import { settle, gableRoof, hipRoof } from '../src/architecture.js';

/** One layer of a plan as text, north at the top: # block, space AIR, . nothing. */
const layer = (plan, y) => {
  const b = plan.bounds();
  const rows = [];
  for (let z = b.min[2]; z <= b.max[2]; z++) {
    let row = '';
    for (let x = b.min[0]; x <= b.max[0]; x++) {
      const c = plan.get(x, y, z);
      row += c === undefined ? '.' : c === AIR ? ' ' : '#';
    }
    rows.push(row);
  }
  return rows;
};

/** Every block a plan uses must be one the game has, with properties it accepts. */
const allReal = (plan) => { for (const [, , , spec] of plan) stateIdOf(spec); };

test('boxes: solid, walls only, and a closed shell', () => {
  assert.equal(box(3, 2, 4, 'stone').size, 24);
  assert.deepEqual(layer(walls(4, 2, 3, 'stone'), 1), ['####', '#..#', '####']);
  assert.equal(shell(4, 3, 3, 'stone').size, 4 * 3 * 3 - 2 * 1 * 1);
});

test('circles look like the circles people build', () => {
  assert.deepEqual(layer(ring(7, 'stone'), 0), ['..###..', '.#...#.', '#.....#', '#.....#', '#.....#', '.#...#.', '..###..']);
  assert.deepEqual(layer(ring(8, 'stone'), 0), ['..####..', '.#....#.', '#......#', '#......#', '#......#', '#......#', '.#....#.', '..####..']);
  assert.deepEqual(layer(disc(5, 'stone'), 0), ['.###.', '#####', '#####', '#####', '.###.']);
  assert.equal(cylinder(7, 5, 'stone').size, 16 * 5);
  assert.equal(cylinder(7, 5, 'stone', { hollow: false }).size, disc(7, 'stone').size * 5);
});

test('a joined ring touches face to face, an annulus leaves no gap against the wall inside it, a spire climbs inward', () => {
  assert.deepEqual(layer(ring(7, 'oak_fence', { joined: true }), 0), ['..###..', '.##.##.', '##...##', '#.....#', '##...##', '.##.##.', '..###..']);
  const band = annulus(9, 7, 'stone');
  const inner = ring(7, 'stone');
  for (let x = 0; x < 9; x++) {
    for (let z = 0; z < 9; z++) {
      const inDisc9 = disc(9, 'x').has(x, 0, z);
      const inDisc7 = disc(7, 'x').has(x - 1, 0, z - 1);
      assert.equal(band.has(x, 0, z), inDisc9 && !inDisc7, `cell ${x} ${z}`);
    }
  }
  assert.ok(band.size > ring(9, 'stone').size, 'it is thicker than a ring where the circle steps');
  assert.ok(inner.size > 0);
  assert.throws(() => annulus(9, 6, 'stone'), /share a centre/);

  const roof = spire(7, 'oak_stairs', 'oak_slab');
  allReal(roof);
  assert.deepEqual(roof.bounds().size, [7, 4, 7]);
  assert.equal(roof.get(3, 0, 0), 'oak_stairs[facing=south,half=bottom]', 'the north rim climbs south, toward the middle');
  assert.equal(roof.get(6, 0, 3), 'oak_stairs[facing=west,half=bottom]');
  assert.equal(roof.get(3, 3, 3), 'oak_slab', 'the cap');
});

test('spheres, domes, cones and pyramids keep their symmetry', () => {
  const symmetric = (plan) => {
    const b = plan.bounds();
    for (const [x, y, z] of plan) {
      assert.ok(plan.has(b.min[0] + b.max[0] - x, y, z), 'mirror in x');
      assert.ok(plan.has(x, y, b.min[2] + b.max[2] - z), 'mirror in z');
      assert.ok(plan.has(z - b.min[2] + b.min[0], y, x - b.min[0] + b.min[2]), 'quarter turn');
    }
  };
  const ball = sphere(9, 'glass');
  symmetric(ball);
  assert.deepEqual(ball.bounds().size, [9, 9, 9]);
  assert.ok(!ball.has(4, 4, 4), 'hollow inside');
  assert.ok(sphere(9, 'glass', { hollow: false }).has(4, 4, 4));
  const cap = dome(9, 'glass');
  symmetric(cap);
  assert.deepEqual(cap.bounds().size, [9, 5, 9]);
  const spire = cone(7, 6, 'stone');
  symmetric(spire);
  assert.deepEqual(spire.bounds().size, [7, 6, 7]);
  assert.equal(layer(spire, 5).join('').replace(/\./g, ''), '#', 'it ends in a point');
  assert.ok(spire.has(3, 5, 3), 'over the middle');
  const steps = pyramid(7, 5, 'sandstone');
  assert.deepEqual(steps.bounds().size, [7, 3, 5]);
  assert.deepEqual(layer(steps, 2).filter((row) => row.includes('#')), ['..###..'], 'the top layer is a ridge three long');
});

test('a line reaches both ends without gaps', () => {
  const l = line([0, 0, 0], [6, 3, -2], 'stone');
  assert.ok(l.has(0, 0, 0) && l.has(6, 3, -2));
  assert.equal(l.size, 7);
});

test('an arch is an opening with its masonry, and cuts the wall it is laid into', () => {
  const a = arch(5, 4, 'stone_bricks');
  const front = [];
  for (let y = 4; y >= 0; y--) front.push([...Array(7)].map((_, x) => { const c = a.get(x, y, 0); return c === undefined ? '.' : c === AIR ? ' ' : '#'; }).join(''));
  assert.deepEqual(front, ['..###..', '.#   #.', '.#   #.', '#     #', '#     #']);
  const wall = box(9, 6, 1, 'cobblestone').add(a, [1, 0, 0]);
  assert.equal(wall.get(4, 0, 0), AIR, 'the passage is cut');
  assert.equal(wall.get(4, 4, 0), 'stone_bricks', 'the crown is masonry');
  assert.equal(wall.get(0, 5, 0), 'cobblestone', 'the rest of the wall stays');
  assert.equal(arch(3, 3, 'stone', { depth: 4 }).bounds().size[2], 4);
});

test('stairs and slabs are written with their orientation', () => {
  assert.equal(stairs('oak_stairs', 'east'), 'oak_stairs[facing=east,half=bottom]');
  assert.equal(stairs('oak_stairs', 'west', { top: true }), 'oak_stairs[facing=west,half=top]');
  assert.equal(slab('oak_slab', { top: true }), 'oak_slab[type=top]');
  assert.equal(leftOf('north'), 'west');
  assert.equal(rightOf('north'), 'east');
  assert.equal(opposite('east'), 'west');
  const f = flight(4, 'south', 'oak_stairs', { width: 2 });
  assert.deepEqual(f.bounds().size, [2, 4, 4]);
  assert.equal(f.get(0, 3, 3), 'oak_stairs[facing=south,half=bottom]');
  allReal(f);
});

test('a spiral stair climbs half a block per step around its post', () => {
  const s = spiral(8);
  allReal(s);
  assert.deepEqual(s.bounds().size, [3, 8, 3]);
  for (let y = 0; y < 8; y++) assert.equal(s.get(1, y, 1), 'oak_log');
  assert.equal(s.get(0, 0, 0), 'oak_slab[type=bottom]');
  assert.equal(s.get(1, 0, 0), 'oak_slab[type=top]');
  assert.equal(s.get(2, 1, 0), 'oak_slab[type=bottom]');
  assert.equal(s.get(0, 4, 0), 'oak_slab[type=bottom]', 'a full turn later, four blocks up: headroom');
  assert.equal(spiral(4, { clockwise: false }).get(0, 0, 1), 'oak_slab[type=top]', 'the other way round, the second step is to the south');
});

test('a gable roof: eaves hang beside the wall top, slopes face inward, the gables are closed', () => {
  const roof = gableRoof({ width: 7, depth: 5, stairsBlock: 'spruce_stairs', slabBlock: 'spruce_slab', gable: 'oak_planks' });
  allReal(roof);
  assert.equal(roof.get(-1, -1, 0), 'spruce_stairs[facing=east,half=bottom]', 'the west eave, one out and one down');
  assert.equal(roof.get(7, -1, 0), 'spruce_stairs[facing=west,half=bottom]');
  assert.equal(roof.get(0, 0, 2), 'spruce_stairs[facing=east,half=bottom]', 'the next row sits on the wall');
  assert.equal(roof.get(3, 3, 2), 'spruce_slab[type=bottom]', 'an odd span is capped with slabs');
  assert.equal(roof.get(3, 2, 0), 'oak_planks', 'gable wall under the ridge');
  assert.equal(roof.get(3, 2, 2), undefined, 'but the attic is open');
  assert.equal(roof.bounds().min[2], -1);
  assert.equal(roof.bounds().max[2], 5, 'the roof overhangs both gable ends');

  const even = gableRoof({ width: 6, depth: 3, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', overhang: 0 });
  assert.equal(even.get(2, 2, 0), 'oak_stairs[facing=east,half=bottom]');
  assert.equal(even.get(3, 2, 0), 'oak_stairs[facing=west,half=bottom]', 'an even span: the slopes meet');

  const along = gableRoof({ width: 5, depth: 7, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', ridge: 'x' });
  assert.equal(along.get(2, -1, -1), 'oak_stairs[facing=south,half=bottom]', 'ridge along x: the slopes face north and south');
  assert.equal(along.get(2, -1, 7), 'oak_stairs[facing=north,half=bottom]');
  assert.deepEqual([along.bounds().min[0], along.bounds().max[0]], [-1, 5]);
});

test('settle turns the corners of a hip roof the way the game does', () => {
  const roof = settle(hipRoof({ width: 5, depth: 5, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', overhang: 0 }));
  allReal(roof);
  assert.equal(roof.get(2, 0, 0), 'oak_stairs[facing=south,half=bottom,shape=straight]');
  // The north-west corner is written facing south; its neighbour to the south faces east.
  assert.equal(roof.get(0, 0, 0), 'oak_stairs[facing=south,half=bottom,shape=outer_left]');
  assert.equal(roof.get(4, 0, 0), 'oak_stairs[facing=south,half=bottom,shape=outer_right]');
  assert.equal(roof.get(0, 0, 4), 'oak_stairs[facing=north,half=bottom,shape=outer_right]');
  assert.equal(roof.get(2, 2, 2), 'oak_slab[type=bottom]', 'the cap');
});

test('settle joins fences, panes and walls to their neighbours and completes doors and beds', () => {
  const plan = new Blueprint()
    .set(0, 0, 0, 'cobblestone').set(1, 0, 0, 'oak_fence').set(2, 0, 0, 'oak_fence').set(2, 0, 1, 'oak_fence').set(3, 0, 0, 'oak_leaves')
    .set(0, 0, 3, 'glass_pane').set(1, 0, 3, 'glass_pane').set(2, 0, 3, 'glass')
    .set(0, 0, 5, 'cobblestone_wall').set(1, 0, 5, 'cobblestone_wall').set(2, 0, 5, 'cobblestone_wall').set(2, 0, 6, 'cobblestone_wall')
    .set(5, 0, 0, 'oak_door[facing=east]').set(5, 0, 2, 'orange_bed[facing=south]');
  const s = settle(plan);
  allReal(s);
  assert.equal(s.get(1, 0, 0), 'oak_fence[east=true,north=false,south=false,west=true]', 'to the stone and to the next fence');
  assert.equal(s.get(2, 0, 0), 'oak_fence[east=false,north=false,south=true,west=true]', 'not to leaves');
  assert.equal(s.get(1, 0, 3), 'glass_pane[east=true,north=false,south=false,west=true]', 'panes join glass');
  assert.equal(s.get(1, 0, 5), 'cobblestone_wall[east=low,north=none,south=none,up=false,west=low]', 'a straight run has no post');
  assert.equal(s.get(2, 0, 5), 'cobblestone_wall[east=none,north=none,south=low,up=true,west=low]', 'a corner has one');
  assert.equal(s.get(5, 1, 0), 'oak_door[facing=east,half=upper]');
  assert.equal(s.get(5, 0, 3), 'orange_bed[facing=south,part=head]');
});

// Each of these was first got wrong and then checked against the server, block by block.
test('settle agrees with the game where the two once differed', () => {
  const arms = (spec) => Object.fromEntries(spec.slice(spec.indexOf('[') + 1, -1).split(',').map((p) => p.split('=')));

  // Nothing joins a pumpkin or a melon; a fence does join a double slab, and not a single one.
  const fences = settle(new Blueprint()
    .set(0, 0, 0, 'pumpkin').set(1, 0, 0, 'oak_fence').set(2, 0, 0, 'melon')
    .set(0, 0, 2, 'oak_slab[type=double]').set(1, 0, 2, 'oak_fence').set(2, 0, 2, 'oak_slab[type=bottom]'));
  assert.deepEqual(arms(fences.get(1, 0, 0)), { east: 'false', north: 'false', south: 'false', west: 'false' });
  assert.deepEqual(arms(fences.get(1, 0, 2)), { east: 'false', north: 'false', south: 'false', west: 'true' });

  // A crossing of four wall arms has no post; neither has a straight run.
  const cross = new Blueprint().set(1, 0, 1, 'cobblestone_wall');
  for (const [x, z] of [[0, 1], [2, 1], [1, 0], [1, 2]]) cross.set(x, 0, z, 'cobblestone_wall');
  assert.equal(arms(settle(cross).get(1, 0, 1)).up, 'false');
  assert.equal(arms(settle(cross).get(0, 0, 1)).up, 'true', 'an end has one');

  const run = (above) => {
    const plan = new Blueprint();
    for (let x = 0; x < 5; x++) plan.set(x, 0, 0, 'cobblestone_wall');
    above(plan);
    return settle(plan);
  };
  // Under one lone wall block: the arms below stay low, and the post rises to meet the post above.
  const lone = run((p) => p.set(2, 1, 0, 'cobblestone_wall'));
  assert.deepEqual(arms(lone.get(2, 0, 0)), { east: 'low', north: 'none', south: 'none', up: 'true', west: 'low' });
  // Under a second course of wall: the arms are tall and the run stays without posts.
  const two = run((p) => { for (let x = 0; x < 5; x++) p.set(x, 1, 0, 'cobblestone_wall'); });
  assert.deepEqual(arms(two.get(2, 0, 0)), { east: 'tall', north: 'none', south: 'none', up: 'false', west: 'tall' });
  // Under a bottom slab or a carpet the arms are tall too; the ends of the run keep their posts.
  for (const cover of ['oak_slab[type=bottom]', 'red_carpet', 'stone']) {
    const lid = run((p) => { for (let x = 0; x < 5; x++) p.set(x, 1, 0, cover); });
    assert.deepEqual(arms(lid.get(2, 0, 0)), { east: 'tall', north: 'none', south: 'none', up: 'false', west: 'tall' }, cover);
    assert.equal(arms(lid.get(0, 0, 0)).up, 'true', `${cover}: the end`);
  }
  // A top slab does not touch the wall under it: low arms, no post.
  const high = run((p) => p.set(2, 1, 0, 'oak_slab[type=top]'));
  assert.deepEqual(arms(high.get(2, 0, 0)), { east: 'low', north: 'none', south: 'none', up: 'false', west: 'low' });
  // A torch, a fence or a lantern standing on a straight run gets a post under it.
  for (const thing of ['torch', 'oak_fence', 'lantern[hanging=false]']) {
    assert.equal(arms(run((p) => p.set(2, 1, 0, thing)).get(2, 0, 0)).up, 'true', thing);
  }

  // Air written over a door's lower half, or at a bed's head, gives way to the other half.
  const halves = settle(new Blueprint().set(0, 0, 0, 'oak_door[facing=north]').set(0, 1, 0, AIR).set(2, 0, 0, 'red_bed[facing=east]').set(3, 0, 0, AIR));
  assert.equal(halves.get(0, 1, 0), 'oak_door[facing=north,half=upper]');
  assert.equal(halves.get(3, 0, 0), 'red_bed[facing=east,part=head]');
});
