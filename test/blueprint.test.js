import test from 'node:test';
import assert from 'node:assert/strict';
import { Blueprint, AIR, parseBlock, writeBlock, stateIdOf, blockOfState } from '../src/blueprint.js';
import { makeScene } from '../src/scene.js';

const index = (x, y, z) => ((y & 15) << 8) | ((z & 15) << 4) | (x & 15);

test('a block is written the way the game writes it, and read back', () => {
  assert.deepEqual(parseBlock('oak_stairs[facing=east, half=top]'), { name: 'oak_stairs', props: { facing: 'east', half: 'top' } });
  assert.deepEqual(parseBlock('minecraft:stone'), { name: 'stone', props: {} });
  assert.equal(writeBlock('oak_stairs', { half: 'top', facing: 'east' }), 'oak_stairs[facing=east,half=top]');
  assert.throws(() => parseBlock('oak_stairs[facing'), /closing/);
});

test('state ids: defaults fill what is left out, and wrong words are refused in plain language', () => {
  assert.equal(stateIdOf('air'), 0);
  assert.equal(stateIdOf('oak_stairs'), 3717, 'the default state of oak stairs in 1.21.11');
  assert.equal(stateIdOf('oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]'), 3717);
  assert.equal(stateIdOf('oak_stairs[facing=east,half=top]'), 3706 + 3 * 20 + 1);
  assert.equal(blockOfState(3717), 'oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]');
  assert.equal(stateIdOf(blockOfState(5500)), 5500);
  assert.throws(() => stateIdOf('oak_stares'), /no block called/);
  assert.throws(() => stateIdOf('oak_stairs[facing=up]'), /facing cannot be "up"/);
  assert.throws(() => stateIdOf('oak_planks[facing=east]'), /no property "facing"/);
});

test('turning a plan turns its cells and its blocks', () => {
  const plan = new Blueprint().set(0, 0, -1, 'oak_stairs[facing=north]').set(1, 0, 0, 'oak_log[axis=x]').set(2, 0, 0, 'oak_fence[east=true,north=false]');
  const turned = plan.turned(1); // clockwise seen from above: north becomes east
  assert.equal(turned.get(1, 0, 0), 'oak_stairs[facing=east]');
  assert.equal(turned.get(0, 0, 1), 'oak_log[axis=z]');
  assert.equal(turned.get(0, 0, 2), 'oak_fence[east=false,south=true]');
  assert.deepEqual([...plan.turned(4)], [...plan], 'a full turn is no turn');
  assert.deepEqual([...plan.turned(1).turned(-1)], [...plan]);
});

test('mirroring flips doors and stairs so the mirror image is a real building', () => {
  const plan = new Blueprint()
    .set(2, 0, 0, 'oak_door[facing=east,half=lower,hinge=left]')
    .set(3, 0, 1, 'oak_stairs[facing=west,shape=inner_left]')
    .set(1, 0, 0, 'chest[facing=north,type=left]');
  const m = plan.mirrored('x');
  assert.equal(m.get(-2, 0, 0), 'oak_door[facing=west,half=lower,hinge=right]');
  assert.equal(m.get(-3, 0, 1), 'oak_stairs[facing=east,shape=inner_right]');
  assert.equal(m.get(-1, 0, 0), 'chest[facing=north,type=right]');
  assert.deepEqual([...m.mirrored('x')], [...plan]);
});

test('joining plans: the later one wins, and AIR cuts a doorway', () => {
  const wall = new Blueprint().fill([0, 0, 0], [4, 2, 0], 'cobblestone');
  const doorway = new Blueprint().fill([0, 0, 0], [0, 1, 0], AIR);
  wall.add(doorway, [2, 0, 0]);
  assert.equal(wall.get(2, 0, 0), AIR);
  assert.equal(wall.get(2, 2, 0), 'cobblestone');
  assert.deepEqual(wall.blocks(), { cobblestone: 13 });
  assert.deepEqual(wall.bounds(), { min: [0, 0, 0], max: [4, 2, 0], size: [5, 3, 1] });
  assert.deepEqual(wall.moved(10, 60, -5).anchored().bounds().min, [0, 0, 0]);
});

test('materials are items: one door for two cells, two slabs for a double, a torch for a wall torch', () => {
  const plan = new Blueprint()
    .set(0, 0, 0, 'oak_door[half=lower]').set(0, 1, 0, 'oak_door[half=upper]')
    .set(1, 0, 0, 'oak_slab[type=double]').set(2, 0, 0, 'oak_slab[type=top]')
    .set(3, 1, 0, 'wall_torch[facing=east]').set(3, 0, 0, 'torch')
    .set(4, 0, 0, 'orange_bed[part=foot]').set(5, 0, 0, 'orange_bed[part=head]')
    .set(6, 0, 0, 'oak_wall_sign[facing=north]').set(7, 0, 0, 'cobblestone_wall')
    .set(8, 0, 0, AIR);
  assert.deepEqual(plan.materials(), { oak_door: 1, oak_slab: 3, torch: 2, orange_bed: 1, oak_sign: 1, cobblestone_wall: 1 });
});

test('a plan can be shown alone on a ground, or laid into a scene of the world', () => {
  const plan = new Blueprint().fill([0, 0, 0], [2, 1, 2], 'cobblestone').set(1, 2, 1, 'oak_stairs[facing=east]');
  const alone = plan.asScene({ eye: [8, 5, 8], dir: [-0.6, -0.3, -0.7] });
  const s = alone.section(0, 0, 0);
  assert.equal(s[index(1, 2, 1)], stateIdOf('oak_stairs[facing=east]'));
  assert.equal(s[index(2, 1, 2)], stateIdOf('cobblestone'));
  assert.equal(alone.section(0, -1, 0)[index(5, -1, 5)], stateIdOf('grass_block'), 'it stands on a ground');

  const world = makeScene({ eye: [0, 70, 0], dir: [0, 0, -1], from: [-8, 60, -8], to: [8, 64, 8], blockAt: (x, y) => (y === 63 ? stateIdOf('sand') : 0) });
  const laid = plan.overlay(world, [-1, 64, -1]);
  assert.equal(laid.section(-1, 4, -1)[index(-1, 64, -1)], stateIdOf('cobblestone'));
  assert.equal(laid.section(0, 4, 0)[index(0, 66, 0)], stateIdOf('oak_stairs[facing=east]'));
  assert.equal(laid.section(0, 3, 0)[index(4, 63, 4)], stateIdOf('sand'), 'the world around it is untouched');
  assert.equal(world.section(0, 4, 0), 0, 'and the scene it was laid into is not changed');
});
