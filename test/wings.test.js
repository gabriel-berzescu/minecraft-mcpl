import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGround, buried, underGround, fate, sweep, tiles, workOrder, hoverSpot, inTheWay, steps, account, FLY_REACH, TILE } from '../src/wings.js';
import { blueprintCells, eyeDistance } from '../src/build.js';
import { Blueprint, AIR } from '../src/blueprint.js';

const SOLID = /^(stone|sand|dirt|gravel|grass_block|andesite|stone_bricks|oak_planks|oak_leaves|oak_log|kelp_never)$/;
const block = (name) => ({ name, solid: SOLID.test(name) });
/** A sea: water down to a bed whose top is at bedTop(x, z), sand over stone, air above the surface at y 62. */
const sea = (bedTop) => (x, y, z) => {
  const top = typeof bedTop === 'function' ? bedTop(x, z) : bedTop;
  if (y > 62) return block('air');
  if (y > top) return block('water');
  return block(y > top - 2 ? 'sand' : 'stone');
};
const cellsOf = (plan, at = [0, 0, 0]) => blueprintCells(plan, at, Infinity);
const one = (spec, at = [0, 0, 0]) => cellsOf(new Blueprint('t').set(0, 0, 0, spec), at)[0];
const at = (cells, x, y, z) => cells.find((c) => c.x === x && c.y === y && c.z === z);

// ------------------------------------------------------------ the buried rule

test('ground is natural and solid: sand and stone are, water, leaves and somebody\'s planks are not', () => {
  assert.equal(isGround(block('sand')), true);
  assert.equal(isGround(block('stone')), true);
  assert.equal(isGround(block('water')), false);
  assert.equal(isGround(block('oak_leaves')), false);
  assert.equal(isGround(block('oak_planks')), false);
  assert.equal(isGround({ name: 'short_grass', solid: false }), false);
  assert.equal(isGround(null), false);
});

test('buried: natural ground with natural ground above it, and nothing else', () => {
  assert.equal(buried(block('stone'), block('sand')), true);
  assert.equal(buried(block('sand'), block('water')), false, 'the top of the sea bed is at the surface');
  assert.equal(buried(block('sand'), block('air')), false);
  assert.equal(buried(block('water'), block('sand')), false, 'water under an overhang is not buried');
  assert.equal(buried(block('sand'), block('oak_planks')), false, 'under somebody\'s floor is not in the ground');
  assert.equal(buried(block('sand'), block('stone_bricks'), true), true, 'under the pier this plan put there, it is');
});

test('a cell in water is placed, and the water is not something to dig', () => {
  const f = fate(one('stone_bricks', [0, 58, 0]), sea(50));
  assert.deepEqual(f, { is: 'place', dig: false, half: false });
  const grass = fate(one('stone_bricks', [0, 58, 0]), (x, y, z) => (y === 58 ? { name: 'tall_seagrass', solid: false } : sea(50)(x, y, z)));
  assert.deepEqual(grass, { is: 'place', dig: false, half: false }, 'seagrass is placed over like water');
});

test('kelp is broken first, with or without replace: it is part of the sea, and the game will not place into it', () => {
  const world = (x, y, z) => (y === 58 ? { name: 'kelp_plant', solid: false } : sea(50)(x, y, z));
  assert.deepEqual(fate(one('stone_bricks', [0, 58, 0]), world), { is: 'place', dig: true, half: false });
});

test('the top of the sea bed is replaced only with replace; what lies under it is buried either way', () => {
  const world = sea(55);
  const surface = one('stone_bricks', [0, 55, 0]);
  const without = fate(surface, world);
  assert.equal(without.is, 'occupied');
  assert.match(without.reason, /occupied by sand, natural terrain: replace would dig it out/);
  assert.deepEqual(fate(surface, world, { replace: true }), { is: 'place', dig: true, half: false });
  for (const replace of [false, true]) {
    assert.deepEqual(fate(one('stone_bricks', [0, 54, 0]), world, { replace }), { is: 'buried' });
    assert.deepEqual(fate(one('stone_bricks', [0, 50, 0]), world, { replace }), { is: 'buried' });
  }
});

test('a pier drawn down to the deepest part of the bed is not dug into the shore where the bed is higher', () => {
  // The bed rises from y 50 at x 0 to y 60 at x 5. The pier is 6 wide and goes from y 50 up to 64.
  const world = sea((x) => 50 + x * 2);
  const plan = new Blueprint('pier').fill([0, 0, 0], [5, 14, 0], 'stone_bricks');
  const cells = cellsOf(plan, [0, 50, 0]);
  const count = { place: 0, dug: 0, buried: 0 };
  for (const c of cells) {
    const f = fate(c, world, { replace: true });
    if (f.is === 'buried') count.buried++;
    else { assert.equal(f.is, 'place'); count.place++; if (f.dig) count.dug++; }
  }
  // Column x: bed top at 50 + 2x. Cells below it are buried, the top one is dug and replaced, the rest stand in water or air.
  assert.equal(count.buried, 0 + 2 + 4 + 6 + 8 + 10);
  assert.equal(count.dug, 6);
  assert.equal(count.place, cells.length - count.buried);
  assert.deepEqual(fate(at(cells, 5, 59, 0), world, { replace: true }), { is: 'buried' });
  assert.deepEqual(fate(at(cells, 5, 60, 0), world, { replace: true }), { is: 'place', dig: true, half: false });
  assert.deepEqual(fate(at(cells, 5, 61, 0), world, { replace: true }), { is: 'place', dig: false, half: false });
});

test('on a second run the pier that now stands on the bed does not make the cell under it a new surface', () => {
  // The first run replaced the bed's top block at y 55 with the pier's stone.
  const built = (x, y, z) => (y === 55 ? block('stone_bricks') : sea(55)(x, y, z));
  const under = one('stone_bricks', [0, 54, 0]);
  const planned = (x, y) => y === 55; // the plan's cell above holds what the plan wants
  assert.deepEqual(fate(under, built, { replace: true, planned }), { is: 'buried' });
  // Under somebody else's block it is at the surface, as before.
  const foreign = (x, y, z) => (y === 55 ? block('oak_planks') : sea(55)(x, y, z));
  assert.deepEqual(fate(under, foreign, { replace: true }), { is: 'place', dig: true, half: false });
});

test('what is already right is right; what someone built is in the way; one slab of two is half the work', () => {
  const right = (cell, there) => there.name === cell.how.name;
  assert.deepEqual(fate(one('stone_bricks'), () => block('stone_bricks'), { right }), { is: 'right' });
  const planks = fate(one('stone_bricks'), () => block('oak_planks'), { replace: true });
  assert.equal(planks.is, 'occupied');
  assert.match(planks.reason, /occupied by oak_planks/);
  const turned = fate(one('oak_stairs[facing=east]'), () => ({ name: 'oak_stairs', solid: true, spec: 'oak_stairs[facing=west]' }));
  assert.match(turned.reason, /oak_stairs\[facing=west\], which is turned another way and was not placed by this build/);
  assert.deepEqual(fate(one('oak_slab[type=double]'), () => ({ name: 'oak_slab', solid: true })), { is: 'place', dig: false, half: true });
});

test('a cell the plan wants empty: empty is fine, earth is dug with replace, the sea is not bailed out', () => {
  assert.deepEqual(fate(one(AIR), () => block('air')), { is: 'empty' });
  assert.deepEqual(fate(one(AIR), () => block('dirt'), { replace: true }), { is: 'clear' });
  assert.match(fate(one(AIR), () => block('dirt')).reason, /wants it empty, and dirt is there, natural terrain: replace would dig it out/);
  assert.match(fate(one(AIR), () => block('oak_planks'), { replace: true }).reason, /wants it empty, and oak_planks is there/);
  const wet = fate(one(AIR), () => block('water'), { replace: true });
  assert.equal(wet.is, 'occupied');
  assert.match(wet.reason, /lies in the water/);
});

test('what is not loaded is unseen; the upper half of a door comes with the lower; a door needs room for both', () => {
  assert.deepEqual(fate(one('stone_bricks'), () => ({ name: null, solid: false })), { is: 'unseen' });
  const door = cellsOf(new Blueprint('d').set(0, 0, 0, 'oak_door[facing=north]'));
  const lower = door.find((c) => c.how.props.half === 'lower');
  const upper = door.find((c) => c.how.props.half === 'upper');
  assert.deepEqual(fate(upper, () => block('air')), { is: 'part' });
  assert.deepEqual(fate(lower, () => block('air')), { is: 'place', dig: false, half: false });
  const blocked = fate(lower, (x, y) => block(y === 1 ? 'oak_planks' : 'air'));
  assert.equal(blocked.is, 'occupied');
  assert.match(blocked.reason, /its other half at 0 1 0 is occupied by oak_planks/);
  assert.match(fate(one('water'), () => block('air')).reason, /not something I can place by hand/);
});

// -------------------------------------------------------------- order of work

const grid = (w, d, y = 0, extra = {}) => {
  const out = [];
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) out.push({ x, y, z, ...extra });
  return out;
};

test('a sweep goes tile by tile, back and forth, so the next tile is always next door', () => {
  const order = tiles(grid(30, 20));
  assert.equal(order.length, Math.ceil(30 / TILE) * Math.ceil(20 / TILE));
  for (const t of order) {
    const tx = Math.floor(t[0].x / TILE), tz = Math.floor(t[0].z / TILE);
    assert.ok(t.every((c) => Math.floor(c.x / TILE) === tx && Math.floor(c.z / TILE) === tz), 'a tile holds only its own cells');
  }
  for (let i = 1; i < order.length; i++) {
    const a = order[i - 1][0], b = order[i][0];
    const step = Math.abs(Math.floor(a.x / TILE) - Math.floor(b.x / TILE)) + Math.abs(Math.floor(a.z / TILE) - Math.floor(b.z / TILE));
    assert.equal(step, 1, `tile ${i} is next to tile ${i - 1}`);
  }
  assert.equal(sweep(grid(30, 20)).length, 600);
  // Negative coordinates sweep the same way.
  const west = tiles(grid(20, 20).map((c) => ({ ...c, x: c.x - 30, z: c.z - 30 })));
  for (let i = 1; i < west.length; i++) {
    const a = west[i - 1][0], b = west[i][0];
    assert.equal(Math.abs(Math.floor(a.x / TILE) - Math.floor(b.x / TILE)) + Math.abs(Math.floor(a.z / TILE) - Math.floor(b.z / TILE)), 1);
  }
});

test('all of a tile is in reach from a hover one above its middle', () => {
  const middle = { x: 3, y: 1, z: 3 };
  for (const c of grid(TILE, TILE)) assert.ok(eyeDistance(middle, c) <= FLY_REACH, `${c.x} ${c.z}`);
});

test('the order of work: the bottom layer first, each layer where the last one ended, doors after everything', () => {
  const door = { how: { late: true } };
  const cells = [...grid(20, 10, 2), ...grid(20, 10, 0), { x: 3, y: 0, z: 3, ...door, id: 'door' }, ...grid(20, 10, 1)].filter((c) => !(c.x === 3 && c.z === 3 && c.y === 0 && !c.id));
  const order = workOrder(cells);
  assert.equal(order.length, cells.length);
  assert.equal(order[order.length - 1].id, 'door', 'the door is last, though it is in the bottom layer');
  const ys = order.slice(0, -1).map((c) => c.y);
  assert.deepEqual([...new Set(ys)], [0, 1, 2]);
  assert.ok(ys.every((y, i) => i === 0 || y >= ys[i - 1]), 'never back down a layer');
  // Each layer starts near where the one below it ended: the body flies little.
  const lastOf = (y) => order.filter((c) => c.y === y && !c.id).at(-1);
  const firstOf = (y) => order.find((c) => c.y === y && !c.id);
  for (const y of [1, 2]) {
    const a = lastOf(y - 1), b = firstOf(y);
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) <= TILE * 1.5, `layer ${y} starts ${Math.hypot(a.x - b.x, a.z - b.z)} from where layer ${y - 1} ended`);
  }
});

// ------------------------------------------------------------- where to hover

test('the body is in the way of its own cell and the one above, and of a fence right under its feet', () => {
  const spot = { x: 5, y: 10, z: 5 };
  assert.equal(inTheWay(spot, { x: 5, y: 10, z: 5 }), true);
  assert.equal(inTheWay(spot, { x: 5, y: 11, z: 5 }), true);
  assert.equal(inTheWay(spot, { x: 5, y: 12, z: 5 }), false);
  assert.equal(inTheWay(spot, { x: 5, y: 9, z: 5 }), false, 'a block right under the feet is stood on, not stood in');
  assert.equal(inTheWay(spot, { x: 5, y: 9, z: 5, how: { name: 'oak_fence' } }), true, 'a fence is a block and a half high');
  assert.equal(inTheWay(spot, { x: 5, y: 9, z: 5, how: { name: 'stone_brick_wall' } }), true);
  assert.equal(inTheWay(spot, { x: 6, y: 10, z: 5 }), false);
});

test('over a layer the body hovers one above it, where it reaches the most cells', () => {
  const layer = grid(7, 7, 20);
  const spot = hoverSpot(layer[0], layer, () => true, { minY: 21 });
  assert.equal(spot.y, 21);
  assert.deepEqual([spot.x, spot.z], [3, 3], 'over the middle of the tile, from where all 49 are in reach');
  assert.ok(layer.every((c) => eyeDistance(spot, c) <= FLY_REACH && !inTheWay(spot, c)));
});

test('it does not hover where something is, and goes higher when the level above the layer is taken', () => {
  const layer = grid(7, 7, 20);
  // The middle column is taken (a tree, say).
  const tree = hoverSpot(layer[24], layer, (x, y, z) => !(x === 3 && z === 3), { minY: 21 });
  assert.ok(!(tree.x === 3 && tree.z === 3));
  assert.equal(tree.y, 21);
  // Everything at y 21 is taken: one higher still reaches the seed.
  const higher = hoverSpot(layer[24], layer, (x, y) => y >= 22, { minY: 21 });
  assert.equal(higher.y, 22);
  assert.ok(eyeDistance(higher, layer[24]) <= FLY_REACH);
  // Nowhere within reach is free.
  assert.equal(hoverSpot(layer[24], layer, () => false, { minY: 21 }), null);
});

test('it never hovers in the cell it is placing, nor right on top of a wall it is placing', () => {
  const cell = { x: 0, y: 30, z: 0 };
  for (const c of [cell, { ...cell, how: { name: 'stone_brick_wall' } }]) {
    const spot = hoverSpot(c, [c], () => true);
    assert.ok(spot && !inTheWay(spot, c));
    assert.ok(eyeDistance(spot, c) <= FLY_REACH);
  }
  const wall = { ...cell, how: { name: 'stone_brick_wall' } };
  const only = hoverSpot(wall, [wall], (x, y, z) => x === 0 && z === 0 && y === 31);
  assert.equal(only, null, 'the one free place is right on top of where the wall goes');
});

test('for a cell left over it may hover anywhere around, under it too, the nearest way first', () => {
  const cell = { x: 10, y: 40, z: 10 };
  // Under a ceiling: nothing is free at the cell's height or above it.
  const under = hoverSpot(cell, [cell], (x, y) => y <= 38);
  assert.ok(under.y <= 38 && eyeDistance(under, cell) <= FLY_REACH);
  // With the choice free, just above it, and of those the nearest to where the body is.
  const near = hoverSpot(cell, [cell], () => true, { from: { x: 14, y: 41, z: 10 } });
  assert.equal(near.y, 41);
  assert.ok(near.x > 10, 'on the side the body comes from');
});

// ---------------------------------------------------------------------- the way

const room = { x0: -10, x1: 20, y0: 0, y1: 10, z0: -10, z1: 10 };

test('a way in steps: along one axis at a time, five cells at most, the fewest that will do', () => {
  const open = steps({ x: 0, y: 5, z: 0 }, { x: 12, y: 5, z: 0 }, () => true, room);
  assert.equal(open.length, 3, 'twelve cells are three steps');
  assert.deepEqual(open.at(-1), { x: 12, y: 5, z: 0 });
  assert.ok(open.every((c, i) => c.y === 5 && c.z === 0 && c.x - (i ? open[i - 1].x : 0) <= 5 && c.x > (i ? open[i - 1].x : 0)), 'straight there');
  const corner = steps({ x: 0, y: 5, z: 0 }, { x: 3, y: 7, z: -4 }, () => true, room);
  assert.equal(corner.length, 3, 'one step for each axis');
  assert.deepEqual(corner.at(-1), { x: 3, y: 7, z: -4 });
  for (const [i, c] of corner.entries()) {
    const a = i ? corner[i - 1] : { x: 0, y: 5, z: 0 };
    const d = [c.x - a.x, c.y - a.y, c.z - a.z].filter((n) => n !== 0);
    assert.equal(d.length, 1, 'a step keeps to one axis');
    assert.ok(Math.abs(d[0]) <= 5);
  }
  assert.deepEqual(steps({ x: 0, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }, () => true, room), []);
});

test('a step may pass through a wall, as long as it ends somewhere free', () => {
  // A wall across the whole box at x 3 to 5, three thick: no way round it.
  const wall = (x) => !(x >= 3 && x <= 5);
  const through = steps({ x: 0, y: 5, z: 0 }, { x: 8, y: 5, z: 0 }, wall, room);
  assert.ok(through, 'there is a way');
  assert.ok(through.every((c) => wall(c.x)), 'every step ends somewhere free');
  assert.deepEqual(through.at(-1), { x: 8, y: 5, z: 0 });
  assert.equal(through.length, 3, 'up to the wall, over it in one step, on');
  assert.ok(through.some((c, i) => i > 0 && through[i - 1].x < 3 && c.x > 5), 'one of the steps crosses the wall');
  // A floor is a wall lying down.
  const floor = (x, y) => y !== 4;
  assert.deepEqual(steps({ x: 0, y: 6, z: 0 }, { x: 0, y: 2, z: 0 }, floor, room), [{ x: 0, y: 2, z: 0 }]);
});

test('no way through what is thicker than a step, into what is not free, or out of the box', () => {
  const thick = (x) => !(x >= 3 && x <= 7); // five thick: the far side is six away from the near side
  assert.equal(steps({ x: 0, y: 5, z: 0 }, { x: 9, y: 5, z: 0 }, thick, room), null);
  assert.equal(steps({ x: 0, y: 5, z: 0 }, { x: 4, y: 5, z: 0 }, thick, room), null, 'the goal is inside the wall');
  assert.equal(steps({ x: 0, y: 5, z: 0 }, { x: 40, y: 5, z: 0 }, () => true, room), null);
  // With a gap in it, the way goes round by the gap.
  const gap = (x, y, z) => thick(x) || (z === 8 && y === 5);
  const round = steps({ x: 0, y: 5, z: 0 }, { x: 9, y: 5, z: 0 }, gap, room);
  assert.ok(round && round.some((c) => c.z === 8));
  assert.equal(steps({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, () => true, { x0: 0, x1: 1000, y0: 0, y1: 100, z0: 0, z1: 100 }), undefined, 'too big a box to search');
});

// ------------------------------------------------------------------ the account

test('the account tells placed, already right, in the ground, failed, and the rate', () => {
  const text = account({
    toPlace: 5, placed: ['stone_bricks', 'stone_bricks', 'andesite'], already: 2, buried: 4, dug: 1, cleared: 0, redone: 0,
    failed: [{ x: 1, y: 2, z: 3, reason: 'nothing above it to hang from' }], temp: 'dirt', propped: 1, propsRemoved: 1, propsLeft: [], stand: '1 2 3', seconds: 2,
  });
  assert.match(text, /Placed 3 of 5 \(stone_bricks x2, andesite x1\), flying, in 2 s: 1\.5 blocks a second, after digging out 1 block of natural ground and kelp\./);
  assert.match(text, /Already right: 2\./);
  assert.match(text, /In the ground: 4/);
  assert.match(text, /Failed 1: 1 2 3 \(nothing above it to hang from\)\./);
  assert.match(text, /Temporary blocks \(dirt\): set 1, removed 1; none is left\./);
});

test('under the ground: a cave under a shore is left like the ground around it, its air, its water and its floor', () => {
  // Ground from 60 down, but a cave from 44 to 47 (water in its lower half); the sea above 60.
  const world = (x, y, z) => (y > 60 ? { name: 'water', solid: false } : y >= 44 && y <= 47 ? { name: y > 45 ? 'cave_air' : 'water', solid: false } : { name: 'stone', solid: true });
  assert.equal(underGround((dy) => world(0, 46 + dy, 0)), true, 'the cave has a roof');
  assert.equal(underGround((dy) => world(0, 61 + dy, 0)), false, 'the open sea has none');
  assert.equal(underGround(() => ({ name: null })), false, 'what is not loaded is not known');
  assert.equal(underGround((dy) => (dy > 60 ? { name: 'stone', solid: true } : { name: 'air', solid: false })), false, 'a roof very far overhead does not count');
  for (const y of [44, 45, 46, 47]) assert.deepEqual(fate(one('stone_bricks', [0, y, 0]), world, { replace: true }), { is: 'buried' }, `the cave at ${y}`);
  assert.deepEqual(fate(one('stone_bricks', [0, 43, 0]), world, { replace: true }), { is: 'buried' }, 'its floor: ground with water over it, but under a roof');
  assert.deepEqual(fate(one('stone_bricks', [0, 60, 0]), world, { replace: true }), { is: 'place', dig: true, half: false }, 'the sea bed above it is still the surface');
  assert.deepEqual(fate(one('stone_bricks', [0, 62, 0]), world, { replace: true }), { is: 'place', dig: false, half: false }, 'and the sea is the sea');
});

test('what the plan itself has built overhead is not the ground: a doorway under a wall of andesite is still a doorway', () => {
  // An empty doorway at 64 and 65 with the plan's own andesite wall above it, standing on a beach.
  const world = (x, y, z) => (y >= 66 && y <= 70 ? { name: 'andesite', solid: true } : y <= 63 ? { name: 'sand', solid: true } : { name: 'air', solid: false });
  const planned = (x, y, z) => y >= 66 && y <= 70;
  assert.deepEqual(fate(one('stone_bricks', [0, 64, 0]), world, { replace: true, planned }), { is: 'place', dig: false, half: false });
  // the same andesite as a boulder that was there before is a roof
  assert.deepEqual(fate(one('stone_bricks', [0, 64, 0]), world, { replace: true }), { is: 'buried' });
});