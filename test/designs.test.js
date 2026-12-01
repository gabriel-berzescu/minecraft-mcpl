import test from 'node:test';
import assert from 'node:assert/strict';
import { stateIdOf, AIR, Blueprint } from '../src/blueprint.js';
import { designNames, loadDesign, orbit, describePlan, layerText } from '../src/designs.js';
import { box } from '../src/shapes.js';

test('every design in the sketchbook draws, with blocks the game has and its lowest corner at 0 0 0', async () => {
  const names = designNames();
  assert.ok(names.includes('cottage') && names.includes('lighthouse'));
  for (const name of names) {
    const { plan, about } = await loadDesign(name);
    assert.ok(about.length > 10, `${name} says what it is`);
    assert.ok(plan.size > 50, `${name} has substance`);
    assert.deepEqual(plan.bounds().min, [0, 0, 0]);
    for (const [, , , spec] of plan) if (spec !== AIR) stateIdOf(spec);
    assert.ok(Object.keys(plan.materials()).length > 3);
  }
});

test('a design takes options, and a wrong name is answered with the names there are', async () => {
  const small = await loadDesign('cottage');
  const large = await loadDesign('cottage', { width: 11, depth: 13 });
  assert.ok(large.plan.size > small.plan.size);
  assert.ok(large.plan.bounds().size[0] > small.plan.bounds().size[0]);
  await assert.rejects(loadDesign('castle_in_the_air'), /I have: .*cottage/);
  await assert.rejects(loadDesign('../src/body'), /plain word/);
});

test('settling is part of loading: the cottage door has both halves and its roof corners are computed', async () => {
  const { plan } = await loadDesign('cottage');
  const doors = [...plan].filter(([, , , spec]) => spec.startsWith('oak_door'));
  assert.equal(doors.length, 2);
  const roof = [...plan].filter(([, , , spec]) => spec.includes('_stairs'));
  assert.ok(roof.every(([, , , spec]) => spec.includes('shape=')), 'every stair knows its shape');
});

test('the camera stands off to the named side, looks at the middle, and backs off enough to fit', () => {
  const plan = box(10, 6, 4, 'stone');
  const se = orbit(plan, { from: 'SE', elevation: 20 });
  assert.ok(se.eye[0] > 10 && se.eye[2] > 4 && se.eye[1] > 3, 'south-east and above');
  assert.ok(se.dir[0] < 0 && se.dir[2] < 0 && se.dir[1] < 0, 'looking north-west and down');
  assert.ok(Math.abs(Math.hypot(...se.dir) - 1) < 1e-9);
  const centre = [5, 3, 2];
  const t = centre.map((n, i) => (n - se.eye[i]) / se.dir[i]);
  assert.ok(Math.abs(t[0] - t[1]) < 1e-6 && Math.abs(t[1] - t[2]) < 1e-6, 'the middle of the plan is on the line of sight');
  assert.ok(t[0] > Math.hypot(10, 6, 4) / 2, 'outside the plan');
  const closer = orbit(plan, { from: 'SE', elevation: 20, zoom: 2 });
  assert.ok(Math.hypot(...closer.eye.map((n, i) => n - centre[i])) < Math.hypot(...se.eye.map((n, i) => n - centre[i])));
  const moved = orbit(plan, { from: 'N', at: [100, 64, -200] });
  assert.ok(moved.eye[2] < -200 && Math.abs(moved.eye[0] - 105) < 1e-6);
  const top = orbit(plan, { from: 'top' });
  assert.ok(top.dir[1] < -0.9);
  assert.throws(() => orbit(plan, { from: 'sideways' }), /N, NE/);
});

test('a plan in words: its size, its materials, a layer as text', () => {
  const plan = new Blueprint().fill([0, 0, 0], [2, 0, 1], 'oak_planks').set(1, 0, 0, 'oak_door[half=lower]').set(1, 1, 0, 'oak_door[half=upper]').set(0, 0, 0, AIR);
  assert.match(describePlan(plan), /3 wide \(x\), 2 high, 2 deep \(z\); 7 cells/);
  assert.match(describePlan(plan), /oak_planks 4, oak_door 1/);
  assert.equal(layerText(plan, 0), ' AB\nBBB\nA oak_door, B oak_planks', 'north up; a space is a cell kept empty');
});
