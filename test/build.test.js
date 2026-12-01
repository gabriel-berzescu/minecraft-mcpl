import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planCells, ringOffsets, lineCells, bounds, supportOf, anchored, pickNext, buildOrder,
  standSpots, bestSpots, walkable, eyeDistance, enclosedColumns, pillarSites, pillarHeight, isRight, account, MAX_CELLS,
} from '../src/build.js';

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
});
