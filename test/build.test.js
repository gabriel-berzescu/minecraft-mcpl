import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planCells, ringOffsets, lineCells, bounds, supportOf, anchored, pickNext, buildOrder,
  standSpots, bestSpots, walkable, eyeDistance, enclosedColumns, pillarSites, pillarHeight, isRight, account, MAX_CELLS,
  placing, openWays, forcedHinge, hingeHelp, sameAsPlaced, difference, blueprintCells, expectations, propSpot, supportPlan,
  describeState, YAW, MAX_BLUEPRINT_CELLS,
} from '../src/build.js';
import { Blueprint, AIR, stateIdOf } from '../src/blueprint.js';
import { gableRoof, hipRoof } from '../src/architecture.js';
import { walls, floor } from '../src/shapes.js';

const keys = (cells) => new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
/** Flat ground: everything below y = 64 is solid. */
const ground = (x, y) => y < 64;
const flatWorld = { solid: (x, y) => y < 64, name: (x, y) => (y < 64 ? 'stone' : 'air') };

test('floor: the filled rectangle at one height, corners in any order', () => {
  const cells = planCells([{ shape: 'floor', from: [4, 63, 9], to: [0, 63, 5], item: 'oak_planks' }]);
  assert.equal(cells.length, 25);
  assert.ok(cells.every((c) => c.y === 63 && c.item === 'oak_planks'));
  assert.deepEqual(bounds(cells), { x0: 0, x1: 4, y0: 63, y1: 63, z0: 5, z1: 9 });
  assert.throws(() => planCells([{ shape: 'floor', from: [0, 63, 0], to: [4, 64, 4], item: 'oak_planks' }]), /one height/);
});

test('walls: the perimeter on every level, hollow inside', () => {
  const cells = planCells([{ shape: 'walls', from: [0, 64, 0], to: [4, 66, 4], item: 'cobblestone' }]);
  assert.equal(cells.length, 16 * 3);
  const k = keys(cells);
  assert.ok(k.has('0,64,0') && k.has('4,66,4') && k.has('2,65,0'));
  assert.ok(!k.has('2,64,2') && !k.has('1,65,3'));
});

test('box: every cell', () => {
  assert.equal(planCells([{ shape: 'box', from: [0, 64, 0], to: [2, 66, 1], item: 'dirt' }]).length, 18);
});

test('ring: radius 2 is the 5x5 square without its corners and without its inside', () => {
  const offsets = ringOffsets(2);
  assert.equal(offsets.length, 12);
  const k = new Set(offsets.map(([dx, dz]) => `${dx},${dz}`));
  for (const corner of ['2,2', '-2,2', '2,-2', '-2,-2']) assert.ok(!k.has(corner));
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) assert.ok(!k.has(`${dx},${dz}`));
  for (const [dx, dz] of offsets) assert.equal(Math.max(Math.abs(dx), Math.abs(dz)), 2);
  const cells = planCells([{ shape: 'ring', centre: [10, 64, 10], radius: 2, height: 8, item: 'cobblestone' }]);
  assert.equal(cells.length, 96);
  assert.deepEqual(bounds(cells), { x0: 8, x1: 12, y0: 64, y1: 71, z0: 8, z1: 12 });
});

test('ring: larger radii are a closed, thin, symmetric circle outline', () => {
  for (const r of [1, 3, 4, 5, 8, 12]) {
    const offsets = ringOffsets(r);
    const k = new Set(offsets.map(([dx, dz]) => `${dx},${dz}`));
    for (const [dx, dz] of offsets) {
      // symmetric in both axes and in the diagonal
      assert.ok(k.has(`${-dx},${dz}`) && k.has(`${dx},${-dz}`) && k.has(`${dz},${dx}`), `radius ${r} is symmetric`);
      // about the right distance from the middle
      const d = Math.hypot(dx, dz);
      assert.ok(d > r - 1 && d <= r + 0.5, `radius ${r}: ${dx},${dz} is on the circle`);
      // closed: every cell touches two others, corners included
      let touching = 0;
      for (let ax = -1; ax <= 1; ax++) for (let az = -1; az <= 1; az++) if ((ax || az) && k.has(`${dx + ax},${dz + az}`)) touching++;
      assert.ok(touching >= 2, `radius ${r} is closed at ${dx},${dz}`);
    }
    assert.ok(k.has(`${r},0`) && k.has(`0,${-r}`));
    if (r > 1) assert.ok(!k.has('0,0') && !k.has(`${r - 1},0`), `radius ${r} is one cell thick on the axis`);
  }
  assert.equal(ringOffsets(3).length, 16);
  assert.throws(() => ringOffsets(0), /radius/);
});

test('line: straight, both ends included, also slanted and upright', () => {
  assert.deepEqual(lineCells([0, 64, 0], [3, 64, 0]), [[0, 64, 0], [1, 64, 0], [2, 64, 0], [3, 64, 0]]);
  assert.deepEqual(lineCells([0, 64, 0], [0, 67, 0]).length, 4);
  const slant = lineCells([0, 64, 0], [4, 66, -4]);
  assert.equal(slant.length, 5);
  assert.deepEqual(slant[0], [0, 64, 0]);
  assert.deepEqual(slant[4], [4, 66, -4]);
  assert.deepEqual(lineCells([5, 5, 5], [5, 5, 5]), [[5, 5, 5]]);
});

test('blocks: explicit cells; a later shape overrides an earlier one', () => {
  const cells = planCells([
    { shape: 'floor', from: [0, 63, 0], to: [2, 63, 2], item: 'oak_planks' },
    { shape: 'blocks', at: [[1, 63, 1], [9, 70, 9]], item: 'Minecraft:Glass' },
  ]);
  assert.equal(cells.length, 10);
  assert.equal(cells.find((c) => c.x === 1 && c.z === 1).item, 'glass');
  assert.equal(cells.filter((c) => c.item === 'oak_planks').length, 8);
});

test('clear: takes cells out of the plan (a door gap), and what comes later can fill them again', () => {
  const walls = { shape: 'walls', from: [0, 64, 0], to: [4, 66, 4], item: 'cobblestone' };
  const door = { shape: 'clear', from: [2, 64, 0], to: [2, 65, 0] };
  const cells = planCells([walls, door]);
  assert.equal(cells.length, 46);
  const k = keys(cells);
  assert.ok(!k.has('2,64,0') && !k.has('2,65,0') && k.has('2,66,0'));
  const again = planCells([walls, door, { shape: 'blocks', at: [[2, 65, 0]], item: 'glass' }]);
  assert.equal(again.length, 47);
  assert.equal(planCells([walls, { shape: 'clear', at: [[0, 64, 0]] }]).length, 47);
});

test('plan errors are said plainly', () => {
  assert.throws(() => planCells([]), /empty/);
  assert.throws(() => planCells([{ shape: 'pyramid', from: [0, 0, 0], to: [1, 1, 1], item: 'dirt' }]), /no shape called "pyramid"/);
  assert.throws(() => planCells([{ shape: 'box', from: [0, 0, 0], to: [1, 1, 1] }]), /names no item/);
  assert.throws(() => planCells([{ shape: 'box', from: [0, 0], to: [1, 1, 1], item: 'dirt' }]), /plan\[0\]\.from must be \[x, y, z\]/);
  assert.throws(() => planCells([{ shape: 'ring', centre: [0, 0, 0], radius: 2, height: 0, item: 'dirt' }]), /height/);
});

test('the limit on plan size', () => {
  assert.equal(MAX_CELLS, 800);
  assert.equal(planCells([{ shape: 'box', from: [0, 0, 0], to: [9, 7, 9], item: 'dirt' }]).length, 800);
  assert.throws(() => planCells([{ shape: 'box', from: [0, 0, 0], to: [9, 8, 9], item: 'dirt' }]), /900 cells; the limit is 800/);
  assert.throws(() => planCells([{ shape: 'box', from: [0, 0, 0], to: [999, 99, 999], item: 'dirt' }]), /far more than the limit/);
  // a big shape with most of it cleared again is fine
  assert.equal(planCells([{ shape: 'box', from: [0, 0, 0], to: [9, 9, 9], item: 'dirt' }, { shape: 'clear', from: [0, 1, 0], to: [9, 9, 9] }]).length, 100);
});

test('supportOf: below first, then a side, then above', () => {
  const cell = { x: 0, y: 64, z: 0 };
  assert.equal(supportOf(cell, ground), 'below');
  assert.equal(supportOf({ x: 0, y: 65, z: 0 }, (x, y, z) => x === 1 && y === 65 && z === 0), 'side');
  assert.equal(supportOf({ x: 0, y: 65, z: 0 }, (x, y) => y === 66), 'above');
  assert.equal(supportOf({ x: 0, y: 70, z: 0 }, ground), null);
});

test('order: bottom layer first, and every block has something to be placed against at its turn', () => {
  const cells = planCells([
    { shape: 'walls', from: [0, 64, 0], to: [4, 66, 4], item: 'cobblestone' },
    { shape: 'clear', from: [2, 64, 0], to: [2, 65, 0] },
    { shape: 'floor', from: [0, 67, 0], to: [4, 67, 4], item: 'oak_planks' },
  ]);
  const order = buildOrder(cells, ground, { x: 7, y: 64, z: 7 });
  assert.equal(order.length, cells.length);
  assert.deepEqual(keys(order), keys(cells));
  for (let i = 1; i < order.length; i++) assert.ok(order[i].y >= order[i - 1].y, 'layers go up');
  const placed = new Set();
  const solid = (x, y, z) => ground(x, y, z) || placed.has(`${x},${y},${z}`);
  for (const c of order) {
    assert.ok(c.against, `${c.x},${c.y},${c.z} has support`);
    assert.equal(supportOf(c, solid), c.against);
    placed.add(`${c.x},${c.y},${c.z}`);
  }
  // the lintel over the door gap hangs on its neighbours; the middle of the roof on the roof's rim
  assert.equal(order.find((c) => c.x === 2 && c.y === 66 && c.z === 0).against, 'side');
  assert.equal(order.find((c) => c.x === 2 && c.y === 67 && c.z === 2).against, 'side');
  assert.equal(order.find((c) => c.x === 0 && c.y === 67 && c.z === 0).against, 'below');
});

test('order: within a layer the next block is next to the last one, starting nearest to the body', () => {
  const cells = planCells([{ shape: 'floor', from: [0, 64, 0], to: [4, 64, 4], item: 'oak_planks' }]);
  const order = buildOrder(cells, ground, { x: -1, y: 64, z: 0 });
  assert.deepEqual([order[0].x, order[0].z], [0, 0]);
  let walked = 0;
  for (let i = 1; i < order.length; i++) {
    const step = Math.abs(order[i].x - order[i - 1].x) + Math.abs(order[i].z - order[i - 1].z);
    assert.ok(step <= 2, `step ${i} is short (${step})`);
    walked += step;
  }
  assert.ok(walked <= 30, `the whole floor in ${walked} steps`);
});

test('order: a cell with nothing to hold on to comes last and says so', () => {
  const order = buildOrder([{ x: 0, y: 70, z: 0, item: 'dirt' }, { x: 0, y: 64, z: 0, item: 'dirt' }], ground, { x: 0, y: 64, z: 0 });
  assert.deepEqual(order.map((c) => c.against), ['below', null]);
  // and a hanging cell is not picked before something lower that can be placed
  const pick = pickNext([{ x: 5, y: 66, z: 5 }, { x: 0, y: 65, z: 0 }, { x: 9, y: 64, z: 9 }], ground, { x: 0, y: 64, z: 0 });
  assert.deepEqual(pick, { cell: { x: 9, y: 64, z: 9 }, against: 'below' });
  assert.equal(pickNext([{ x: 0, y: 70, z: 0 }], ground, { x: 0, y: 64, z: 0 }), null);
});

test('anchored: cells that reach the ground through their neighbours hold, a cell alone in the air floats', () => {
  const cells = [
    ...planCells([{ shape: 'ring', centre: [0, 64, 0], radius: 2, height: 3, item: 'cobblestone' }]),
    { x: 0, y: 66, z: 0, item: 'cobblestone' }, // in the middle of the ring, touching nothing
    { x: 9, y: 70, z: 9, item: 'cobblestone' }, // far away in the air
    { x: 9, y: 71, z: 9, item: 'cobblestone' }, // on top of that one: floats with it
  ];
  const hold = anchored(cells, ground);
  assert.equal(hold.size, 36);
  assert.ok(hold.has('2,66,0') && !hold.has('0,66,0') && !hold.has('9,70,9') && !hold.has('9,71,9'));
  // a roof hangs on the walls through its rim
  const house = planCells([
    { shape: 'walls', from: [0, 64, 0], to: [4, 66, 4], item: 'cobblestone' },
    { shape: 'floor', from: [0, 67, 0], to: [4, 67, 4], item: 'oak_planks' },
  ]);
  assert.equal(anchored(house, ground).size, house.length);
});

test('order: what is in reach without a step comes before what needs a walk, but never before a lower layer', () => {
  const near = { x: 0, y: 64, z: 0 };
  const farther = { x: 3, y: 64, z: 0 };
  const firm = (x, y, z) => y < 64 || (x === 0 && y === 64 && z === 0);
  const from = { x: 0, y: 64, z: 0 };
  assert.equal(pickNext([near, farther], firm, from).cell, near);
  assert.equal(pickNext([near, farther], firm, from, (c) => c === farther).cell, farther);
  const upper = { x: 0, y: 65, z: 0 };
  assert.equal(pickNext([upper, farther], firm, from, (c) => c === upper).cell, farther);
});

test('bestSpots: stand where one walk serves the most cells of the layer', () => {
  const layer = planCells([{ shape: 'line', from: [0, 64, 0], to: [8, 64, 0], item: 'cobblestone' }]);
  const cell = layer[0];
  const spots = standSpots(cell, flatWorld);
  const best = bestSpots(spots, cell, layer);
  assert.ok(best.length > 0 && best.length < spots.length);
  const served = (s) => layer.filter((c) => eyeDistance(s, c) <= 4.3 && !(c.x === s.x && c.z === s.z)).length;
  const most = Math.max(...spots.map(served));
  for (const s of best) {
    assert.ok(eyeDistance(s, cell) <= 4.3, 'still in reach of the cell itself');
    assert.ok(served(s) >= most * 0.75);
    assert.ok(s.x >= 0, 'on the side where the rest of the line is');
  }
  // cells of other layers do not count
  assert.equal(bestSpots(spots, cell, [cell, { x: 3, y: 65, z: 0 }]).length, spots.length);
});

test('standSpots: in reach, on solid ground, never in the cell or on top of it', () => {
  const cell = { x: 0, y: 64, z: 0 };
  const spots = standSpots(cell, flatWorld);
  assert.ok(spots.length > 20);
  for (const s of spots) {
    assert.equal(s.y, 64, 'on the ground');
    assert.ok(s.x !== 0 || s.z !== 0, 'not in the cell');
    assert.ok(eyeDistance(s, cell) <= 4.3);
  }
  // a cell of the ground itself (a floor set into it): stand next to it, not on it
  const sunk = standSpots({ x: 0, y: 63, z: 0 }, flatWorld);
  assert.ok(sunk.length > 0 && sunk.every((s) => s.x !== 0 || s.z !== 0));
  // five up is the last layer in reach from the ground; six up is not
  assert.ok(standSpots({ x: 0, y: 69, z: 0 }, flatWorld).length > 0);
  assert.equal(standSpots({ x: 0, y: 70, z: 0 }, flatWorld).length, 0);
  // right overhead is fine two up
  assert.ok(standSpots({ x: 0, y: 66, z: 0 }, flatWorld).some((s) => s.x === 0 && s.z === 0));
  // water is no place to stand
  const pond = { solid: flatWorld.solid, name: (x, y) => (y < 64 ? 'stone' : 'water') };
  assert.equal(standSpots(cell, pond).length, 0);
});

test('walkable: the ground and a stair, but not the top of a tower', () => {
  // flat ground, a tower 5 high at 5,5 and a stair of three steps going up along z = 0
  const blocks = new Set();
  for (let y = 64; y <= 68; y++) blocks.add(`5,${y},5`);
  for (let i = 0; i < 3; i++) for (let y = 64; y <= 64 + i; y++) blocks.add(`${i + 1},${y},0`);
  const world = { solid: (x, y, z) => y < 64 || blocks.has(`${x},${y},${z}`), name: () => 'air' };
  const box = { x0: -2, x1: 8, y0: 60, y1: 72, z0: -2, z1: 8 };
  const on = walkable([{ x: 0, y: 64, z: 0 }], world, box);
  assert.ok(on.has('0,64,0') && on.has('8,64,8') && on.has('-2,64,-2'));
  assert.ok(on.has('1,65,0') && on.has('2,66,0') && on.has('3,67,0'), 'up the stair, one step at a time');
  assert.ok(!on.has('5,69,5'), 'no walk leads to the top of the tower');
  assert.ok(!on.has('9,64,0'), 'not outside the box');
  // from the top of the tower there is no way down either (five is too far to drop)
  assert.equal(walkable([{ x: 5, y: 69, z: 5 }], world, box).size, 1);
  // a start that is no place to stand gives nothing
  assert.equal(walkable([{ x: 0, y: 70, z: 0 }], world, box).size, 0);
});

test('enclosedColumns: inside closed walls, but not when there is a door gap two high', () => {
  const box = { x0: -2, x1: 6, z0: -2, z1: 6 };
  const blockedBy = (plan) => {
    const k = keys(planCells(plan));
    return (x, y, z) => y < 64 || k.has(`${x},${y},${z}`);
  };
  const walls = { shape: 'walls', from: [0, 64, 0], to: [4, 66, 4], item: 'cobblestone' };
  const closed = enclosedColumns(64, blockedBy([walls]), box);
  assert.equal(closed.size, 9);
  assert.ok(closed.has('2,2') && !closed.has('5,5') && !closed.has('0,0'));
  const door = enclosedColumns(64, blockedBy([walls, { shape: 'clear', from: [2, 64, 0], to: [2, 65, 0] }]), box);
  assert.equal(door.size, 0);
  const window = enclosedColumns(64, blockedBy([walls, { shape: 'clear', from: [2, 65, 0], to: [2, 65, 0] }]), box);
  assert.equal(window.size, 9, 'a window is no way out');
  const ring = enclosedColumns(64, blockedBy([{ shape: 'ring', centre: [2, 64, 2], radius: 2, height: 8, item: 'cobblestone' }]), box);
  assert.equal(ring.size, 9);
  // above the walls nothing is closed in
  assert.equal(enclosedColumns(67, blockedBy([walls]), box).size, 0);
});

test('pillarSites: outside the ring, never in a column of the plan, the most cells first', () => {
  const plan = planCells([{ shape: 'ring', centre: [0, 64, 0], radius: 2, height: 8, item: 'cobblestone' }]);
  const columns = new Set(plan.map((c) => `${c.x},${c.z}`));
  const high = plan.filter((c) => c.y >= 70);
  assert.equal(high.length, 24);
  const blocked = (x, y, z) => y < 64 || columns.has(`${x},${z}`);
  const inside = enclosedColumns(64, blocked, { x0: -4, x1: 4, z0: -4, z1: 4 });
  const sites = pillarSites(high, flatWorld, {
    isPlanColumn: (x, z) => columns.has(`${x},${z}`),
    enclosed: (x, y, z) => inside.has(`${x},${z}`),
    from: { x: 6, y: 64, z: 0 },
  });
  assert.ok(sites.length > 0);
  for (const s of sites) {
    assert.ok(!columns.has(`${s.x},${s.z}`));
    assert.equal(s.base, 64);
  }
  const first = sites[0];
  assert.equal(first.inside, false);
  assert.deepEqual([first.x, first.z], [3, 0], 'the nearest of the four best');
  assert.equal(first.serves.length, 14);
  // inside sites exist, serve more, and still come after every outside one
  const firstInside = sites.findIndex((s) => s.inside);
  assert.ok(firstInside > 0);
  assert.ok(sites.slice(firstInside).every((s) => s.inside));
  assert.equal(sites.find((s) => s.x === 0 && s.z === 0).serves.length, 24);
  // two pillars on opposite sides serve all of it
  const rest = high.filter((c) => !first.serves.includes(c));
  const second = pillarSites(rest, flatWorld, { isPlanColumn: (x, z) => columns.has(`${x},${z}`), enclosed: (x, y, z) => inside.has(`${x},${z}`), from: first })[0];
  assert.equal(second.serves.length, rest.length);
  // sites the caller has given up on are skipped
  const skipped = pillarSites(high, flatWorld, { isPlanColumn: (x, z) => columns.has(`${x},${z}`), skip: (x, z) => x === 3 && z === 0, from: { x: 6, y: 64, z: 0 } });
  assert.ok(!skipped.some((s) => s.x === 3 && s.z === 0));
});

test('pillarHeight: how many blocks to climb', () => {
  assert.equal(pillarHeight(71, 64), 4);
  assert.equal(pillarHeight(70, 64), 3);
  assert.equal(pillarHeight(66, 64), 0);
});

test('isRight: the block an item becomes, wall forms included', () => {
  assert.ok(isRight('oak_planks', 'oak_planks'));
  assert.ok(isRight('wall_torch', 'torch'));
  assert.ok(isRight('soul_wall_torch', 'soul_torch'));
  assert.ok(!isRight('birch_planks', 'oak_planks'));
  assert.ok(!isRight(null, 'oak_planks'));
});

test('account: placed, already right, failed with cell and reason, scaffolding, where I stand', () => {
  const base = { toPlace: 30, placed: ['cobblestone', 'cobblestone', 'oak_planks'], already: 2, dug: 1, failed: [], scaffold: 'dirt', scaffoldPlaced: 0, scaffoldRemoved: 0, scaffoldLeft: [], stand: '1 64 2', inside: false };
  assert.equal(account(base), 'Placed 3 of 30 (cobblestone x2, oak_planks x1), after digging out 1 natural block. Already right: 2. Failed: none. No scaffolding was needed. I stand at 1 64 2.');
  const failed = Array.from({ length: 14 }, (_, i) => ({ x: i, y: 64, z: 0, reason: 'occupied by chest' }));
  const text = account({ ...base, failed, scaffoldPlaced: 4, scaffoldRemoved: 3, scaffoldLeft: [{ x: 3, y: 67, z: 0 }], inside: true });
  assert.match(text, /Failed 14: 0 64 0, 1 64 0, /);
  assert.match(text, /, 11 64 0 \(occupied by chest\); and 2 more\./);
  const mixed = account({ ...base, failed: [{ x: 1, y: 64, z: 1, reason: 'occupied by chest' }, { x: 5, y: 70, z: 5, reason: 'nothing to place it against' }] });
  assert.match(mixed, /Failed 2: 1 64 1 \(occupied by chest\); 5 70 5 \(nothing to place it against\)\./);
  assert.match(text, /I climbed on 4 dirt blocks and removed 3; 1 still stands at 3 67 0\./);
  assert.match(account({ ...base, scaffoldBefore: 5, scaffoldRemoved: 5 }), /I climbed on 0 dirt blocks, found 5 of mine from a build that was cut short, and removed 5; none is left\./);
  assert.match(text, /I stand at 1 64 2, inside what I built, with no way out on foot\./);
  assert.match(account({ ...base, scaffoldPlaced: 4, scaffoldRemoved: 4 }), /removed 4; none is left\./);
  // the body's job report rewrites messages that contain these words
  assert.doesNotMatch(text, /no path|timeout|took to long|goal was changed|path was stopped/i);
  // what a blueprint build adds: blocks taken back, cells dug empty, temporary supports
  const more = account({ ...base, redone: 2, cleared: 3, propped: 2, scaffoldRemoved: 2 });
  assert.match(more, /2 times a block of mine came out turned another way than planned; I took it back and tried again\./);
  assert.match(more, /Dug out 3 cells that the plan wants empty\./);
  assert.match(more, /I climbed on 0 dirt blocks, set 2 more as temporary supports, and removed 2; none is left\./);
  assert.match(account({ ...base, redone: 1 }), /Once a block of mine came out turned another way/);
});

// ----------------------------------------------------------------- blueprints
//
// How a written block is placed. Every rule below was first tried in a world
// (scripts/blueprint-try.js kinds) and read back; these tests keep the rules
// from drifting.

const BELOW = [0, -1, 0];
const ABOVE = [0, 1, 0];
const EAST = [1, 0, 0];
const WEST = [-1, 0, 0];
const SOUTH = [0, 0, 1];
const NORTH = [0, 0, -1];
const refs = (spec) => placing(spec).ways.map((w) => w.ref);
const wayAt = (spec, ref) => placing(spec).ways.find((w) => w.ref.join() === ref.join());
/** A cell holding a written block, as the builder has it. */
const cell = (spec, x = 0, y = 64, z = 0) => ({ x, y, z, spec, how: placing(spec), item: placing(spec).item });
/** What the game has for a written block, as a neighbour to click. */
const block = (spec) => describeState(stateIdOf(spec));
/** A world of the flat ground plus these blocks: [x, y, z, spec]. */
const worldOf = (...blocks) => (x, y, z) => {
  const b = blocks.find((p) => p[0] === x && p[1] === y && p[2] === z);
  return b ? block(b[3]) : y < 64;
};

test('yaw: 0 looks north, and it grows turning left', () => {
  assert.deepEqual(YAW, { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 });
});

test('placing stairs: they face where I look; the upper kind comes from a ceiling or the upper half of a side', () => {
  const low = placing('oak_stairs[facing=east]');
  assert.equal(low.item, 'oak_stairs');
  assert.equal(low.kind, 'stairs');
  assert.deepEqual(low.props, { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: 'false' });
  assert.deepEqual(refs('oak_stairs[facing=east]'), [BELOW, EAST, WEST, SOUTH, NORTH]);
  for (const w of low.ways) assert.deepEqual([w.yaw, w.pitch], [YAW.east, 0]);
  assert.deepEqual(wayAt('oak_stairs[facing=east]', BELOW).delta, [0.5, 1, 0.5], 'the top of the block below');
  assert.deepEqual(wayAt('oak_stairs[facing=east]', EAST).delta, [0, 0.25, 0.5], 'the lower half of the face that looks at the cell');
  assert.deepEqual(wayAt('oak_stairs[facing=east]', NORTH).delta, [0.5, 0.25, 1]);
  const top = 'oak_stairs[facing=north,half=top]';
  assert.deepEqual(refs(top), [ABOVE, EAST, WEST, SOUTH, NORTH], 'never the block below: that gives the lower kind');
  assert.deepEqual(wayAt(top, ABOVE).delta, [0.5, 0, 0.5]);
  assert.deepEqual(wayAt(top, WEST).delta, [1, 0.75, 0.5]);
  for (const w of placing(top).ways) assert.equal(w.yaw, YAW.north);
  // the corner it takes is the server's, so it is not something to place by
  assert.ok(placing(top).settled.has('shape'));
  assert.deepEqual(placing('oak_stairs[facing=east,shape=outer_left]').ways, low.ways);
});

test('placing slabs: lower, upper, and a double as two clicks', () => {
  assert.deepEqual(refs('oak_slab'), [BELOW, EAST, WEST, SOUTH, NORTH]);
  assert.equal(wayAt('oak_slab', SOUTH).delta[1], 0.25);
  assert.deepEqual(refs('oak_slab[type=top]'), [ABOVE, EAST, WEST, SOUTH, NORTH]);
  assert.equal(wayAt('oak_slab[type=top]', SOUTH).delta[1], 0.75);
  for (const w of placing('oak_slab[type=top]').ways) assert.deepEqual([w.yaw, w.pitch], [null, null], 'any look will do');
  const double = placing('oak_slab[type=double]');
  assert.deepEqual([double.clicks, double.count, double.item], [2, 2, 'oak_slab']);
  assert.equal(placing('oak_slab').clicks, 1);
});

test('placing pillars: the axis is that of the face clicked', () => {
  assert.deepEqual(refs('oak_log'), [BELOW, ABOVE]);
  assert.deepEqual(refs('oak_log[axis=x]'), [EAST, WEST]);
  assert.deepEqual(refs('oak_log[axis=z]'), [SOUTH, NORTH]);
  assert.deepEqual(refs('iron_chain[axis=x]'), [EAST, WEST]);
  assert.deepEqual(refs('hay_block[axis=z]'), [SOUTH, NORTH]);
  assert.equal(placing('oak_log[axis=x]').prop, true, 'a temporary neighbour will do');
});

test('placing what hangs on a wall, stands on a floor or hangs from a ceiling: the look decides', () => {
  const torch = placing('wall_torch[facing=south]');
  assert.equal(torch.item, 'torch');
  assert.equal(torch.ways.length, 1);
  assert.deepEqual(torch.ways[0], { ref: NORTH, delta: [0.5, 0.5, 1], yaw: YAW.north, pitch: 0, full: true }, 'looking at the wall behind it');
  assert.equal(torch.prop, false, 'it would fall with a temporary wall');
  assert.equal(torch.as, null, 'and nothing can be placed against it');
  assert.deepEqual(placing('ladder[facing=east]').ways[0], { ref: WEST, delta: [1, 0.5, 0.5], yaw: YAW.west, pitch: 0, full: true });
  // a torch on the floor: looking down, or a wall nearby would take it
  const standing = placing('torch').ways;
  assert.deepEqual(standing.map((w) => w.ref), [BELOW]);
  assert.ok(standing[0].yaw === null && standing[0].pitch < -1.4);
  const hanging = placing('lantern[hanging=true]').ways;
  assert.deepEqual(hanging.map((w) => w.ref), [ABOVE]);
  assert.ok(hanging[0].pitch > 1.4);
  assert.ok(placing('lantern').ways[0].pitch < -1.4);
  assert.deepEqual(refs('soul_lantern[hanging=true]'), [ABOVE]);
  // levers and buttons: on a wall like a torch, on a floor or ceiling facing where I look
  assert.deepEqual(placing('lever[face=wall,facing=south]').ways[0], { ref: NORTH, delta: [0.5, 0.5, 1], yaw: YAW.north, pitch: 0, full: true });
  const onFloor = placing('lever[face=floor,facing=east]').ways[0];
  assert.deepEqual([onFloor.ref, onFloor.yaw], [BELOW, YAW.east]);
  assert.ok(onFloor.pitch < -1 && onFloor.pitch > -1.4, 'down, but not so steeply that the yaw means nothing');
  const onCeiling = placing('stone_button[face=ceiling,facing=south]').ways[0];
  assert.deepEqual([onCeiling.ref, onCeiling.yaw], [ABOVE, YAW.south]);
  assert.ok(onCeiling.pitch > 1);
});

test('placing doors and beds: one item, two cells, facing where I look', () => {
  const door = placing('oak_door[facing=north]');
  assert.deepEqual([door.item, door.count, door.late, door.prop], ['oak_door', 1, true, false]);
  assert.deepEqual(door.extra, [ABOVE]);
  assert.equal(door.ways.length, 1);
  assert.deepEqual(door.ways[0], { ref: BELOW, delta: [0.25, 1, 0.5], yaw: YAW.north, pitch: 0, full: true });
  // the half of the floor block that is clicked hangs it, when the neighbours leave it open
  const click = (facing, hinge) => placing(`oak_door[facing=${facing},hinge=${hinge}]`).ways[0].delta;
  assert.deepEqual(click('north', 'right'), [0.75, 1, 0.5]);
  assert.deepEqual(click('south', 'left'), [0.75, 1, 0.5]);
  assert.deepEqual(click('south', 'right'), [0.25, 1, 0.5]);
  assert.deepEqual(click('east', 'left'), [0.5, 1, 0.25]);
  assert.deepEqual(click('east', 'right'), [0.5, 1, 0.75]);
  assert.deepEqual(click('west', 'left'), [0.5, 1, 0.75]);
  assert.deepEqual(click('west', 'right'), [0.5, 1, 0.25]);
  const upper = placing('oak_door[facing=north,half=upper]');
  assert.deepEqual([upper.item, upper.partOf, upper.ways.length], [null, BELOW, 0], 'the upper half comes with the lower');
  const bed = placing('red_bed[facing=east]');
  assert.deepEqual(bed.extra, [EAST], 'the head lies where I look');
  assert.equal(bed.ways.length, 6);
  for (const w of bed.ways) assert.equal(w.yaw, YAW.east);
  assert.deepEqual(placing('red_bed[facing=east,part=head]').partOf, WEST);
  for (const w of placing('oak_fence_gate[facing=west]').ways) assert.equal(w.yaw, YAW.west);
});

test('placing what has a front: most of it turns to face me', () => {
  const look = (spec) => { const w = placing(spec).ways[0]; return [w.yaw, w.pitch]; };
  assert.deepEqual(look('chest[facing=north]'), [YAW.south, 0]);
  assert.deepEqual(look('furnace[facing=east]'), [YAW.west, 0]);
  assert.deepEqual(look('carved_pumpkin[facing=west]'), [YAW.east, 0]);
  assert.deepEqual(look('piston[facing=south]'), [YAW.north, 0]);
  assert.equal(placing('chest[facing=north]').ways.length, 6, 'against anything');
  // a single chest beside another needs a sneak, or the two become one
  assert.equal(placing('chest[facing=north]').sneak, true);
  assert.equal(placing('chest[facing=north,type=left]').sneak, false);
  assert.ok(placing('chest').settled.has('type'));
  // up and down are a matter of pitch alone
  assert.deepEqual(look('barrel[facing=up]'), [null, -1.5]);
  assert.deepEqual(look('dispenser[facing=down]'), [null, 1.5]);
  // the exceptions: these face where I look, an anvil stands across it
  assert.deepEqual(look('campfire[facing=west]'), [YAW.west, 0]);
  assert.deepEqual(look('observer[facing=north]'), [YAW.north, 0]);
  assert.deepEqual(look('observer[facing=up]'), [null, 1.5]);
  assert.deepEqual(look('anvil[facing=east]'), [YAW.north, 0]);
  // and these go by the face that is clicked, not by the look
  assert.deepEqual(refs('hopper[facing=down]'), [BELOW]);
  assert.deepEqual(refs('hopper[facing=east]'), [EAST]);
  assert.deepEqual(refs('end_rod[facing=up]'), [BELOW]);
  assert.deepEqual(refs('end_rod[facing=west]'), [EAST]);
  // signs and banners turn their back to me, a head looks at me: sixteenths of a turn
  assert.equal(placing('oak_sign[rotation=4]').ways[0].yaw, YAW.east);
  assert.equal(placing('oak_sign[rotation=8]').ways[0].yaw, -Math.PI);
  assert.equal(placing('skeleton_skull[rotation=4]').ways[0].yaw, YAW.west);
});

test('placing trapdoors: on the side face that was clicked, or by the look from a floor or a ceiling', () => {
  const top = placing('oak_trapdoor[facing=west,half=top]').ways;
  assert.deepEqual(top[0], { ref: EAST, delta: [0, 0.75, 0.5], yaw: null, pitch: null, full: false });
  assert.deepEqual([top[1].ref, top[1].yaw], [ABOVE, YAW.east]);
  const low = placing('oak_trapdoor[facing=north]').ways;
  assert.deepEqual([low[0].ref, low[0].delta[1]], [SOUTH, 0.25]);
  assert.deepEqual([low[1].ref, low[1].yaw], [BELOW, YAW.south]);
});

test('placing: what needs a floor, what the item is, what cannot be placed by hand', () => {
  assert.deepEqual(refs('white_carpet'), [BELOW]);
  assert.deepEqual(refs('dandelion'), [BELOW]);
  assert.deepEqual(refs('rail'), [BELOW]);
  assert.equal(refs('glass').length, 6);
  assert.equal(refs('glass_pane').length, 6);
  assert.deepEqual([...placing('glass_pane').settled], ['north', 'east', 'south', 'west'], 'the arms are the server\'s');
  assert.ok(placing('cobblestone_wall').settled.has('up'));
  assert.equal(placing('redstone_wall_torch[facing=north]').item, 'redstone_torch');
  assert.match(placing('water').reason, /not something I can place by hand/);
  assert.equal(placing('water').ways.length, 0);
  assert.equal(placing('glass').reason, null);
  assert.throws(() => placing('oak_stairs[facing=up]'), /facing cannot be "up"/);
  assert.throws(() => placing('no_such_block'), /no block called/);
});

test('openWays: a cell waits until a neighbour is there that gives the written state', () => {
  // a wall torch after its wall, and only on a whole block
  const torch = cell('wall_torch[facing=south]', 0, 65, 0);
  assert.equal(supportOf(torch, worldOf()), null);
  assert.equal(supportOf(torch, worldOf([0, 65, 1, 'stone'])), null, 'the block on the wrong side does not help');
  assert.equal(supportOf(torch, worldOf([0, 65, -1, 'stone'])), 'side');
  assert.equal(supportOf(torch, worldOf([0, 65, -1, 'oak_fence'])), null);
  assert.equal(supportOf(cell('torch'), worldOf()), 'below');
  // an upper slab has no use for the floor
  const upper = cell('oak_slab[type=top]');
  assert.equal(supportOf(upper, worldOf()), null);
  assert.equal(supportOf(upper, worldOf([1, 64, 0, 'stone'])), 'side');
  assert.equal(supportOf(upper, worldOf([0, 65, 0, 'stone'])), 'above');
  assert.equal(openWays(upper, worldOf([1, 64, 0, 'stone']))[0].delta[1], 0.75);
  // a beam needs something at one of its ends
  const beam = cell('oak_log[axis=x]');
  assert.equal(supportOf(beam, worldOf()), null);
  assert.equal(supportOf(beam, worldOf([0, 64, 1, 'stone'])), null);
  assert.equal(supportOf(beam, worldOf([-1, 64, 0, 'stone'])), 'side');
  // a lantern under its ceiling, a door on a whole block
  assert.equal(supportOf(cell('lantern[hanging=true]', 0, 66, 0), worldOf()), null);
  assert.equal(supportOf(cell('lantern[hanging=true]', 0, 66, 0), worldOf([0, 67, 0, 'oak_planks'])), 'above');
  assert.equal(supportOf(cell('oak_door', 0, 65, 0), worldOf([0, 64, 0, 'oak_slab'])), null);
  assert.equal(supportOf(cell('oak_door'), worldOf()), 'below');
  // a plain yes from the world counts as a whole block
  assert.equal(supportOf(torch, (x, y, z) => z === -1), 'side');
  // a cell without `how` is a plain block, as in a plan of shapes
  assert.equal(supportOf({ x: 0, y: 64, z: 0, item: 'dirt' }, worldOf()), 'below');
});

test('openWays: a slab is never placed by clicking a slab it would fill up instead', () => {
  const lower = cell('oak_slab', 0, 65, 0);
  assert.equal(supportOf(lower, worldOf([0, 64, 0, 'oak_slab'])), null, 'on a lower slab of its own kind the click makes a double of that one');
  assert.equal(supportOf(lower, worldOf([0, 64, 0, 'spruce_slab'])), 'below');
  assert.equal(supportOf(lower, worldOf([0, 64, 0, 'oak_slab[type=double]'])), 'below');
  assert.equal(supportOf(lower, worldOf([1, 65, 0, 'oak_slab'])), 'side', 'the lower half of a lower slab beside it is safe');
  const upper = cell('oak_slab[type=top]', 0, 65, 0);
  assert.equal(supportOf(upper, worldOf([1, 65, 0, 'oak_slab'])), null, 'its upper half is not');
  assert.equal(supportOf(upper, worldOf([1, 65, 0, 'oak_slab[type=top]'])), 'side');
  assert.equal(supportOf(upper, worldOf([0, 66, 0, 'oak_slab[type=top]'])), null);
  // other blocks do not care
  assert.equal(supportOf(cell('oak_planks', 0, 65, 0), worldOf([0, 64, 0, 'oak_slab'])), 'below');
});

test('doors: the neighbours hang it before the click does', () => {
  const beside = (...blocks) => (dx, dy, dz) => { const b = blocks.find((p) => p[0] === dx && p[1] === dy && p[2] === dz); return b ? block(b[3]) : null; };
  // facing north, the left is west
  assert.equal(forcedHinge('oak_door', 'north', beside()), null);
  assert.equal(forcedHinge('oak_door', 'north', beside([1, 0, 0, 'stone'])), 'right');
  assert.equal(forcedHinge('oak_door', 'north', beside([-1, 1, 0, 'stone'])), 'left');
  assert.equal(forcedHinge('oak_door', 'north', beside([-1, 0, 0, 'stone'], [1, 0, 0, 'stone'])), null, 'a doorway in a wall: the click decides');
  assert.equal(forcedHinge('oak_door', 'north', beside([-1, 0, 0, 'stone'], [1, 0, 0, 'stone'], [1, 1, 0, 'stone'])), 'right');
  assert.equal(forcedHinge('oak_door', 'north', beside([1, 0, 0, 'glass_pane'])), null, 'only whole blocks pull');
  assert.equal(forcedHinge('oak_door', 'east', beside([0, 0, 1, 'stone'])), 'right', 'facing east, the right is south');
  // a door on one side makes a pair: hinges on the outside
  assert.equal(forcedHinge('oak_door', 'north', beside([-1, 0, 0, 'oak_door[facing=north,half=lower]'])), 'right');
  assert.equal(forcedHinge('oak_door', 'north', beside([1, 0, 0, 'oak_door[facing=north,half=lower]'], [-1, 0, 0, 'stone'])), 'left');
  assert.equal(forcedHinge('oak_door', 'north', beside([-1, 0, 0, 'spruce_door[facing=north,half=lower]'])), null, 'another kind of door is no partner');

  // hanging it against the neighbours: temporary blocks on the hinge side until the two sides are even
  assert.equal(hingeHelp('oak_door', 'north', 'left', beside()), null);
  assert.equal(hingeHelp('oak_door', 'north', 'right', beside([1, 0, 0, 'stone'])), null, 'the wall already hangs it as planned');
  assert.deepEqual(hingeHelp('oak_door', 'north', 'left', beside([1, 0, 0, 'stone'], [1, 1, 0, 'stone'])), { spots: [[-1, 0, 0], [-1, 1, 0]] });
  assert.deepEqual(hingeHelp('oak_door', 'north', 'left', beside([1, 0, 0, 'stone'], [1, 1, 0, 'stone'], [-1, 0, 0, 'stone'])), { spots: [[-1, 1, 0]] });
  assert.deepEqual(hingeHelp('oak_door', 'south', 'right', beside([-1, 0, 0, 'stone'])), null, 'facing south, the right is west');
  assert.deepEqual(hingeHelp('oak_door', 'south', 'left', beside([-1, 0, 0, 'stone'])), { spots: [[1, 0, 0]] });
  assert.match(hingeHelp('oak_door', 'north', 'left', beside([1, 0, 0, 'stone'], [1, 1, 0, 'stone'], [-1, 0, 0, 'glass_pane'])).why, /hinge on the right, and the plan has it on the left/);
  assert.match(hingeHelp('oak_door', 'north', 'left', beside([1, 0, 0, 'stone']), () => false).why, /hinge on the right/);
  assert.match(hingeHelp('oak_door', 'north', 'left', beside([-1, 0, 0, 'oak_door[facing=north,half=lower]'])).why, /a pair/);
});

test('sameAsPlaced and difference: what the hands answer for, what the server settles, what is nobody\'s business', () => {
  const how = placing('oak_stairs[facing=east]');
  assert.ok(sameAsPlaced(block('oak_stairs[facing=east,shape=outer_left,waterlogged=true]'), how), 'the corner and the water are not the hands\'');
  assert.ok(!sameAsPlaced(block('oak_stairs[facing=west]'), how));
  assert.ok(!sameAsPlaced(block('oak_stairs[facing=east,half=top]'), how));
  assert.ok(!sameAsPlaced(block('spruce_stairs[facing=east]'), how));
  assert.ok(sameAsPlaced(block('oak_door[facing=north,open=true,powered=true]'), placing('oak_door[facing=north]')));
  assert.ok(sameAsPlaced(block('oak_fence[east=true]'), placing('oak_fence')));
  assert.ok(!sameAsPlaced(block('oak_slab'), placing('oak_slab[type=double]')));

  assert.equal(difference('oak_stairs[facing=east]', 'oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=true]'), null);
  assert.deepEqual(difference('oak_stairs[facing=east,shape=straight]', 'oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]'),
    { kind: 'settled', props: ['shape'], text: 'oak_stairs shape: planned straight, is outer_left' });
  assert.equal(difference('oak_stairs[facing=east]', 'oak_stairs[facing=west,half=bottom,shape=inner_left,waterlogged=false]').kind, 'placed', 'a wrong facing is not excused by a wrong corner');
  assert.deepEqual(difference('oak_planks', 'air'), { kind: 'block', props: [], text: 'planned oak_planks, there is nothing' });
  assert.equal(difference('oak_planks', 'spruce_planks').text, 'planned oak_planks, there is spruce_planks');
  assert.equal(difference(AIR, 'cave_air'), null);
  assert.equal(difference(AIR, 'short_grass').text, 'planned empty, there is short_grass');
  // whether a door, a gate or a shutter stands open is part of the look, and the hands' to set; what powers it is not
  assert.deepEqual(difference('oak_door[facing=north,open=true]', 'oak_door[facing=north,half=lower,hinge=left,open=false,powered=false]'),
    { kind: 'placed', props: ['open'], text: 'oak_door open: planned true, is false' });
  assert.equal(difference('oak_trapdoor[facing=west,open=true]', 'oak_trapdoor[facing=west,half=bottom,open=true,powered=true,waterlogged=false]'), null);
  assert.equal(difference('iron_door[facing=north]', 'iron_door[facing=north,half=lower,hinge=left,open=true,powered=true]'), null, 'an iron door opens by redstone, not by hand');
  assert.equal(difference('oak_fence_gate[facing=east]', 'oak_fence_gate[facing=east,in_wall=true,open=false,powered=false]'), null);
  assert.equal(difference('chest[type=left]', 'chest[facing=north,type=right,waterlogged=false]').kind, 'settled');
});

test('blueprintCells: world coordinates, cells that must be empty, and the other half of a door wherever the plan left it out', () => {
  const plan = new Blueprint('doorway').fill([0, 0, 0], [2, 2, 0], 'stone_bricks').fill([1, 0, 0], [1, 1, 0], AIR).set(1, 0, 0, 'oak_door[facing=north]');
  plan.set(0, 0, 1, AIR);
  const cells = blueprintCells(plan, [10, 64, 20]);
  assert.equal(cells.length, 10);
  const at = (x, y, z) => cells.find((c) => c.x === x && c.y === y && c.z === z);
  assert.deepEqual([at(10, 64, 20).spec, at(10, 64, 20).item, at(10, 64, 20).how.kind], ['stone_bricks', 'stone_bricks', 'plain']);
  assert.equal(at(10, 64, 21).air, true);
  assert.equal(at(11, 64, 20).how.kind, 'door');
  // the plan cut the doorway two high with air; the game will put the door's upper half there all the same
  const upper = at(11, 65, 20);
  assert.ok(!upper.air);
  assert.equal(upper.how.props.half, 'upper');
  assert.deepEqual(upper.how.partOf, BELOW);
  // a bed's head is written in by settle
  const bed = blueprintCells(new Blueprint().set(0, 0, 0, 'red_bed[facing=east]'));
  assert.deepEqual(bed.map((c) => [c.x, c.how.props.part]), [[0, 'foot'], [1, 'head']]);
  // halves that do not fit are told, not built
  const alone = blueprintCells(new Blueprint().set(0, 0, 0, 'oak_door[half=upper]'));
  assert.match(alone[0].how.reason, /other half of this oak_door is not in the plan/);
  const blocked = blueprintCells(new Blueprint().set(0, 0, 0, 'oak_door').set(0, 1, 0, 'stone'));
  assert.match(blocked.find((c) => c.y === 0).how.reason, /its other half would be where the plan has stone/);
  assert.equal(placing('oak_door').reason, null, 'and that is said of the one door only');
  // stairs come settled, and are placed the same whatever their corner
  const roof = blueprintCells(hipRoof({ width: 3, depth: 3, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', overhang: 0 }));
  assert.ok(roof.some((c) => /shape=outer/.test(c.spec)));
  // errors
  assert.throws(() => blueprintCells([{ shape: 'box' }]), /not a blueprint/);
  assert.throws(() => blueprintCells(new Blueprint()), /empty/);
  assert.throws(() => blueprintCells(new Blueprint().set(0, 0, 0, 'no_such_block')), /no block called/);
  assert.throws(() => blueprintCells(plan, [0, 0]), /must be \[x, y, z\]/);
  assert.equal(MAX_BLUEPRINT_CELLS, 20_000);
  assert.throws(() => blueprintCells(plan, [0, 0, 0], 5), /has 10 cells; the limit is 5/);
});

test('expectations: the plan settled, with the world around it in view', () => {
  const plan = new Blueprint().set(0, 0, 0, 'oak_fence').set(1, 0, 0, 'oak_fence').set(3, 0, 0, 'oak_door[facing=north]').set(3, 1, 0, AIR);
  const alone = expectations(plan, [10, 64, 10]);
  assert.deepEqual(alone.map((e) => [e.x, e.y, e.z]), [[10, 64, 10], [11, 64, 10], [13, 64, 10], [13, 65, 10]]);
  assert.equal(alone[0].want, 'oak_fence[east=true,north=false,south=false,west=false]');
  assert.match(alone[3].want, /^oak_door\[.*half=upper/, 'the upper half, not the air the plan wrote');
  // a wall of somebody else's stands west of the first post: the fence will reach for it
  const beside = expectations(plan, [10, 64, 10], (x, y, z) => (x === 9 && y === 64 && z === 10 ? 'stone' : 'air'));
  assert.equal(beside[0].want, 'oak_fence[east=true,north=false,south=false,west=true]');
  assert.equal(beside.length, 4, 'and the wall itself is not part of the plan');
});

test('supportPlan: what holds on to what, and where one temporary block is needed', () => {
  // two rows of a roof over an empty attic: the lower row stands on the wall, the upper touches nothing
  const wall = [0, 1, 2, 3].map((z) => [0, 64, z, 'stone']);
  const lower = [0, 1, 2, 3].map((z) => cell('oak_stairs[facing=east]', 0, 65, z));
  const upperRow = [0, 1, 2, 3].map((z) => cell('oak_stairs[facing=east]', 1, 66, z));
  const world = worldOf(...wall);
  assert.equal(supportOf(upperRow[0], worldOf(...wall, ...lower.map((c) => [c.x, c.y, c.z, c.spec]))), null, 'a stair one down and one over is no neighbour');
  const s = supportPlan([...lower, ...upperRow], world);
  assert.deepEqual(s.propped.map((c) => [c.x, c.y, c.z]), [[1, 66, 0]], 'one block under the first of the row');
  assert.equal(s.held.size, 8, 'and the rest of the row holds on to the first');
  assert.deepEqual(s.adrift, []);
  assert.deepEqual(propSpot(upperRow[0], worldOf(...wall, ...lower.map((c) => [c.x, c.y, c.z, c.spec]))), { x: 1, y: 65, z: 0, way: placing('oak_stairs[facing=east]').ways[0] });
  // with gables the row starts on them and needs nothing
  const gable = cell('oak_planks', 1, 65, 0);
  assert.deepEqual(supportPlan([...lower, ...upperRow, gable], world).propped, []);
  // nowhere to put the temporary block: the row will fail
  const none = supportPlan([...lower, ...upperRow], world, () => false);
  assert.deepEqual([none.propped.length, none.adrift.length, none.held.size], [0, 4, 4]);
  assert.equal(anchored([...lower, ...upperRow], world).size, 4, 'anchored counts no temporary help');
  // a beam with nothing at its ends gets one at an end; a wall torch without its wall gets nothing
  const beam = cell('oak_log[axis=x]');
  assert.deepEqual(propSpot(beam, worldOf()), { x: 1, y: 64, z: 0, way: placing('oak_log[axis=x]').ways[0] });
  const torch = cell('wall_torch[facing=south]', 5, 65, 5);
  assert.equal(propSpot(torch, worldOf()), null);
  const t = supportPlan([beam, torch], worldOf());
  assert.deepEqual([t.propped, t.adrift], [[beam], [torch]]);
  // a plain block one above the ground can be propped, one far up cannot
  assert.deepEqual(propSpot({ x: 0, y: 65, z: 0, item: 'glass' }, worldOf()), { x: 0, y: 64, z: 0, way: openWays({ x: 0, y: 65, z: 0 }, () => true)[0] });
  assert.equal(propSpot({ x: 0, y: 67, z: 0, item: 'glass' }, worldOf()), null);
  // a torch that stands gives its neighbours nothing to hold on to
  const lamp = cell('torch');
  const shelf = cell('oak_planks', 1, 65, 0);
  assert.ok(!supportPlan([lamp, shelf], worldOf(), () => false).held.has('1,65,0'));
});

test('order of a blueprint: supports first, the door last, and every block has its way open at its turn', () => {
  const hut = new Blueprint('hut');
  hut.add(floor(5, 5, 'oak_planks'));
  hut.add(walls(5, 3, 5, 'oak_planks'), [0, 1, 0]);
  hut.add(floor(5, 5, 'oak_planks'), [0, 4, 0]);
  hut.set(2, 1, 4, 'oak_door[facing=north]').set(2, 2, 4, AIR);
  hut.set(1, 2, 1, 'wall_torch[facing=east]');
  hut.set(2, 3, 2, 'lantern[hanging=true]');
  hut.set(2, 2, 0, 'glass_pane');
  hut.add(gableRoof({ width: 5, depth: 5, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', gable: 'oak_planks', overhang: 1 }), [0, 5, 0]);
  const cells = blueprintCells(hut, [0, 63, 0]).filter((c) => !c.air && !c.how.partOf);
  const order = buildOrder(cells, ground, { x: -3, y: 64, z: 2 });
  assert.equal(order.length, cells.length);
  const placed = new Map();
  const world = (x, y, z) => { const c = placed.get(`${x},${y},${z}`); return c ? c.how.as : ground(x, y, z); };
  for (const c of order) {
    assert.ok(c.against, `${c.spec} at ${c.x} ${c.y} ${c.z} has a neighbour to be placed against`);
    assert.ok(openWays(c, world).length > 0, `${c.spec} at ${c.x} ${c.y} ${c.z} has a way open at its turn`);
    placed.set(`${c.x},${c.y},${c.z}`, c);
  }
  const turn = (x, y, z) => order.findIndex((c) => c.x === x && c.y === y + 63 && c.z === z);
  assert.equal(turn(2, 1, 4), order.length - 1, 'the door goes in last');
  assert.ok(turn(1, 2, 1) > turn(0, 2, 1), 'the torch after the wall it hangs on');
  assert.ok(turn(2, 3, 2) > turn(2, 4, 2), 'the lantern after the ceiling, though it is lower');
  assert.equal(supportPlan(cells, ground).propped.length, 0, 'the gables carry every row of the roof');
  // without gables each row above the walls needs a start
  const open = new Blueprint().add(walls(5, 2, 5, 'oak_planks')).add(gableRoof({ width: 5, depth: 5, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', overhang: 0 }), [0, 2, 0]);
  const bare = supportPlan(blueprintCells(open, [0, 64, 0]), ground);
  assert.equal(bare.adrift.length, 0);
  assert.deepEqual(bare.propped.map((c) => c.y).sort(), [67, 67, 68], 'a start for each slope of the second row, and one for the ridge');
  // a ceiling of upper slabs cannot start from the top of the wall: that click gives a lower slab
  const lid = new Blueprint().add(walls(3, 1, 3, 'oak_planks')).add(floor(3, 3, 'oak_slab[type=top]'), [0, 1, 0]);
  const lidded = supportPlan(blueprintCells(lid, [0, 64, 0]), ground);
  assert.deepEqual([lidded.propped.length, lidded.adrift.length, lidded.held.size], [1, 0, 17]);
});

test('pickNext: a door waits for everything else that can be placed, even what is higher', () => {
  const door = cell('oak_door', 0, 64, 0);
  const plank = cell('oak_planks', 3, 64, 0);
  const upper = cell('oak_planks', 3, 65, 0);
  assert.equal(pickNext([door, plank, upper], ground, { x: 0, y: 64, z: 0 }).cell, plank);
  const firm = (x, y, z) => ground(x, y, z) || (x === 3 && y === 64 && z === 0);
  assert.equal(pickNext([door, upper], firm, { x: 0, y: 64, z: 0 }).cell, upper);
  assert.equal(pickNext([door], firm, { x: 0, y: 64, z: 0 }).cell, door);
});

test('pillarSites: also under what is built, and not where an eave leaves no room to climb', () => {
  // a roof at y 68 over x and z from 0 to 6, with one hole in the middle still to be filled
  const hole = { x: 3, y: 68, z: 3 };
  const roofed = { solid: (x, y, z) => y < 64 || (y === 68 && x >= 0 && x <= 6 && z >= 0 && z <= 6 && !(x === 3 && z === 3)), name: () => 'air' };
  const sites = pillarSites([hole], roofed, { isPlanColumn: (x, z) => x === 3 && z === 3 });
  assert.ok(!sites.some((s) => s.x === 3 && s.z === 3));
  const under = sites.find((s) => s.x === 2 && s.z === 3 && s.base === 64);
  assert.ok(under, 'from the floor under the roof');
  assert.deepEqual(under.serves, [hole]);
  assert.ok(sites.some((s) => s.x === 2 && s.z === 3 && s.base === 69), 'and from on top of it, if a walk leads there');
  // a ledge two over the ground: no climbing under it, so nothing far above is served from there
  const far = { x: 12, y: 70, z: 10 };
  const ledge = { solid: (x, y, z) => y < 64 || (x === 10 && y === 66 && z === 10), name: () => 'air' };
  const around = pillarSites([far], ledge, { isPlanColumn: () => false });
  assert.ok(!around.some((s) => s.x === 10 && s.z === 10 && s.base === 64));
  assert.ok(around.some((s) => s.x === 10 && s.z === 10 && s.base === 67));
  assert.ok(around.some((s) => s.x === 11 && s.z === 10 && s.base === 64));
});
