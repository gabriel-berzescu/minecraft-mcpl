import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, copyFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { NEUTRAL, mayStrike, outmatched, settlePassengers, skinSource, deckUnder, staleAfterClose, endEveryTick, entityClick, raining, fallCost, chooseLeap, nearGoal, notPastGoal, keepOwnAir, lavaCost, LAVA_TOUCH, LAVA_SHORE,askingHand, ghostSuspects, PutBacks, giftReport, tossRange, tossPitch } from '../src/reflexes.js';
import { Textures } from '../src/see/textures.js';

test('the body does not start a fight with what leaves it alone', () => {
  const now = 100_000;
  const none = new Map();
  assert.ok(mayStrike({ id: 1, name: 'zombie' }, { now, provokedBy: none }), 'a zombie is always meant');
  for (const name of NEUTRAL) assert.equal(mayStrike({ id: 2, name }, { now, provokedBy: none }), false, `${name} has done nothing`);
  // the one that hit me, and only that one, and not for ever
  const provokedBy = new Map([[7, now - 3_000]]);
  assert.ok(mayStrike({ id: 7, name: 'piglin' }, { now, provokedBy }));
  assert.equal(mayStrike({ id: 8, name: 'piglin' }, { now, provokedBy }), false, 'its neighbour did not');
  assert.equal(mayStrike({ id: 7, name: 'piglin' }, { now: now + 60_000, provokedBy }), false, 'a minute later it is forgiven');
});

test('when to run: outnumbered, low, or shot at from out of reach', () => {
  assert.equal(outmatched({ health: 20, armed: true, pressing: 0 }), false, 'nothing near, nothing to run from');
  assert.equal(outmatched({ health: 20, armed: true, pressing: 1, around: 1 }), false, 'one zombie and an axe: fight');
  assert.equal(outmatched({ health: 20, armed: false, pressing: 2, around: 2 }), true, 'two, and bare hands');
  assert.equal(outmatched({ health: 8, armed: true, pressing: 1, around: 1 }), true, 'low is low, armed or not');
  // the Nether, as it went: an axe, seven piglins about, arrows from eight blocks
  assert.equal(outmatched({ health: 20, armed: true, pressing: 1, around: 7 }), true, 'an axe is not an answer to seven');
  assert.equal(outmatched({ health: 12, armed: true, pressing: 0, around: 1, shot: true }), true, 'an archer cannot be hit back at');
  assert.equal(outmatched({ health: 18, armed: true, pressing: 0, around: 1, shot: true }), false, 'one arrow is not yet a reason');
});

test('whoever got out of a boat is let go of, and the boat forgets them', () => {
  const boat = { id: 14, name: 'birch_boat', passengers: [] };
  const alex = { id: 30, username: 'Alex', vehicle: boat };
  const sam = { id: 31, username: 'Sam', vehicle: boat };
  boat.passengers.push(alex, sam);
  const other = { id: 15, name: 'oak_boat', passengers: [] };
  const mate = { id: 32, username: 'Mate', vehicle: other };
  other.passengers.push(mate);
  const entities = { 14: boat, 15: other, 30: alex, 31: sam, 32: mate };
  // Sam steps out
  assert.deepEqual(settlePassengers(entities, 14, [30]).map((e) => e.username), ['Sam']);
  assert.equal(sam.vehicle, null);
  assert.equal(alex.vehicle, boat);
  assert.deepEqual(boat.passengers, [alex]);
  assert.equal(mate.vehicle, other, 'another boat is not touched');
  // everyone out
  assert.deepEqual(settlePassengers(entities, 14, []).map((e) => e.username), ['Alex']);
  assert.deepEqual(boat.passengers, []);
  assert.deepEqual(settlePassengers(entities, 99, []), [], 'a boat I do not know of');
});

test('a boat holds whoever stands on it', () => {
  // the numbers of the day it was learned: a boat afloat, and the body left standing on it
  const entities = { 14: { id: 14, name: 'birch_boat', position: { x: -41.71, y: 62.523, z: -272.22 } }, 5: { id: 5, name: 'squid', position: { x: -41.7, y: 62.5, z: -272.2 } } };
  const top = 62.523 + 0.5625;
  assert.equal(deckUnder(entities, { x: -41.71, y: 63.123, z: -272.22 }), top, 'set down a little above the deck');
  assert.equal(deckUnder(entities, { x: -41.46, y: 63.04, z: -272.12 }), top, 'sunk a little into it');
  assert.equal(deckUnder(entities, { x: -40.9, y: 63.09, z: -272.9 }), top, 'at the gunwale, half a foot still on it');
  assert.equal(deckUnder(entities, { x: -40.6, y: 63.09, z: -272.22 }), null, 'stepped off the side');
  assert.equal(deckUnder(entities, { x: -41.71, y: 64.3, z: -272.22 }), null, 'in the air over it');
  assert.equal(deckUnder(entities, { x: -41.71, y: 62.0, z: -272.22 }), null, 'swimming under it');
  assert.equal(deckUnder({ 5: entities[5] }, { x: -41.7, y: 63.09, z: -272.2 }), null, 'a squid is no deck');
});

test('a skin is fetched from the game\'s texture store and from nowhere else', () => {
  const hash = '5237c0e37c192e18110b6a6d621938705ff4dfdbea001aa0c0b69caaec4cb847';
  assert.deepEqual(skinSource({ url: `http://textures.minecraft.net/texture/${hash}` }), { url: `https://textures.minecraft.net/texture/${hash}`, hash, slim: false });
  assert.equal(skinSource({ url: `http://textures.minecraft.net/texture/${hash}`, model: 'slim' }).slim, true);
  assert.equal(skinSource({ url: `http://example.com/texture/${hash}` }), null, 'another host');
  assert.equal(skinSource({ url: `http://textures.minecraft.net.example.com/texture/${hash}` }), null, 'a host that only looks like it');
  assert.equal(skinSource({ url: 'http://textures.minecraft.net/texture/../../etc/passwd' }), null, 'not a texture');
  assert.equal(skinSource({ url: 'file:///C:/Windows/win.ini' }), null);
  assert.equal(skinSource({ url: 'not an address' }), null);
  assert.equal(skinSource(null), null);
});

test('the eyes find a skin that arrives late, and read it again when it changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skins-'));
  try {
    const textures = new Textures(null);
    assert.equal(textures.skin('Alex', [dir]), null, 'not there yet');
    const mine = fileURLToPath(new URL('../skins/Anthropologos.png', import.meta.url));
    copyFileSync(mine, join(dir, 'Alex.slim.png'));
    const first = textures.skin('Alex', [dir]);
    assert.ok(first && first.slim === true, 'found once the file is there, with the narrow arms its name says');
    assert.equal(textures.skin('Alex', [dir]), first, 'the same file is not read twice');
    utimesSync(join(dir, 'Alex.slim.png'), new Date(), new Date(Date.now() + 5000));
    assert.notEqual(textures.skin('Alex', [dir]), first, 'a newer file is read again');
    writeFileSync(join(dir, 'Sam.png'), 'not a picture');
    assert.equal(textures.skin('Sam', [dir]), null, 'a file that is not a skin is no skin');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a map with a new number is a new item, though the library cannot tell', () => {
  const map = (id, extra = {}) => ({ type: 1104, count: 1, name: 'filled_map', components: [{ type: 'map_id', data: id }], ...extra });
  const paper = (count) => ({ type: 900, count, name: 'paper', components: [] });
  // A window with three slots of its own (a cartography table), then the pockets: 3..38.
  const window = { inventoryStart: 3, inventoryEnd: 39, slots: new Array(39).fill(null) };
  const inventory = { inventoryStart: 9, slots: new Array(46).fill(null) };
  // Pocket slot 36 is window slot 30. The table gave back map 5 where map 3 had been.
  window.slots[30] = map(5);
  inventory.slots[36] = map(3);
  // Paper went from 3 to 1: the library sees a count, so that one is not mine to mend.
  window.slots[31] = paper(1);
  inventory.slots[37] = paper(3);
  // Something that did not change at all.
  window.slots[32] = map(9);
  inventory.slots[38] = map(9);
  // A slot the library fills or empties by itself.
  window.slots[33] = map(7);
  const stale = staleAfterClose(window, inventory);
  assert.deepEqual(stale.map((s) => [s.slot, s.item.components[0].data]), [[36, 5]]);
  assert.deepEqual(staleAfterClose({ inventoryStart: 3, inventoryEnd: 39, slots: new Array(39).fill(null) }, inventory), []);
});

test('a tick ends before every move that follows another, and nothing else changes', () => {
  const sent = [];
  const client = { state: 'play', write(name) { sent.push(name); } };
  let asked = 0;
  endEveryTick(client, () => { asked++; return true; });
  client.write('teleport_confirm', {});
  client.write('position_look', {}); // the first move after joining: nothing before it
  client.write('chat_message', {});
  client.write('position', {});
  client.write('look', {});
  client.write('vehicle_move', {});
  assert.deepEqual(sent, ['teleport_confirm', 'position_look', 'chat_message', 'tick_end', 'position', 'tick_end', 'look', 'tick_end', 'vehicle_move']);
  assert.equal(asked, 1, 'the version is asked once');
  // A version without the packet, and moves before the world (configuration): left as they were.
  const old = [];
  const oldClient = { state: 'play', write(name) { old.push(name); } };
  endEveryTick(oldClient, () => false);
  oldClient.write('position', {});
  oldClient.write('position', {});
  assert.deepEqual(old, ['position', 'position']);
  const early = [];
  const earlyClient = { state: 'configuration', write(name) { early.push(name); } };
  endEveryTick(earlyClient, () => true);
  earlyClient.write('flying', {});
  earlyClient.write('flying', {});
  assert.deepEqual(early, ['flying', 'flying']);
});

test('a right-click on an entity is "interact at" and then "interact" where the old packet is spoken', () => {
  const old = ['target', 'mouse', 'x', 'y', 'z', 'hand', 'sneaking']; // up to 1.21.11
  const clicks = entityClick(old, 42, { x: 0, y: 0.3, z: 0 });
  assert.deepEqual(clicks.map(([, p]) => p.mouse), [2, 0], 'where on it first, as the game\'s own client');
  assert.deepEqual(clicks[0], ['use_entity', { target: 42, mouse: 2, x: 0, y: 0.3, z: 0, hand: 0, sneaking: false }]);
  assert.deepEqual(clicks[1], ['use_entity', { target: 42, mouse: 0, hand: 0, sneaking: false }]);
  // 26.1 and later: one packet with the place in it, which the library's own already is.
  assert.equal(entityClick(['target', 'hand', 'location', 'sneaking'], 42, { x: 0, y: 0, z: 0 }), null);
});

test('rain is the rain level, not the flag', () => {
  // As measured on Paper 26.4 through ViaBackwards: clear, raining, cleared.
  assert.equal(raining({ isRaining: true, rainState: 0 }), false, 'the flag said rain under a clear sky');
  assert.equal(raining({ isRaining: false, rainState: 1 }), true, 'and no rain in the rain');
  assert.equal(raining({ isRaining: false, rainState: 0 }), false);
  assert.equal(raining({ isRaining: true, rainState: 0.01 }), true, 'the first tick of rain beginning');
  assert.equal(raining({}), false);
  assert.equal(raining(null), false);
});

test('a fall costs one health for every block past the third', () => {
  assert.equal(fallCost(2), 0);
  assert.equal(fallCost(3), 0);
  assert.equal(fallCost(4), 1);
  assert.equal(fallCost(8), 5);
  assert.equal(fallCost(14), 11);
  assert.equal(fallCost(30), 27);
});

test('a leap of last resort: water first, ground only with half my health left, never into harm', () => {
  const ground = (fall, distance = 1, hazard = false) => ({ fall, water: false, hazard, distance });
  const water = (fall, distance = 2) => ({ fall, water: true, hazard: false, distance });
  // Nowhere to land at all (a closed room is the doors' business): nothing to choose.
  assert.equal(chooseLeap([], 20), null);
  // A two-level perch: from the lower edge the fall is cheaper, and that is the one.
  const perch = chooseLeap([ground(14, 1), ground(11, 3)], 20);
  assert.equal(perch.jump, true);
  assert.equal(perch.landing.fall, 11);
  assert.equal(perch.cost, 8);
  // Eight up at full health: it costs five, fifteen are left.
  assert.deepEqual(chooseLeap([ground(8)], 20), { jump: true, landing: ground(8), cost: 5 });
  // Fourteen up: eleven would leave nine, less than half.
  const fourteen = chooseLeap([ground(14)], 20);
  assert.equal(fourteen.jump, false);
  assert.equal(fourteen.why, 'too high');
  assert.equal(fourteen.cost, 11);
  // Half is enough, and less is not.
  assert.equal(chooseLeap([ground(8)], 15).jump, true);
  assert.equal(chooseLeap([ground(8)], 14).jump, false);
  // Thirty up: refused over ground, and taken into water, however high.
  assert.equal(chooseLeap([ground(30)], 20).jump, false);
  const pool = chooseLeap([ground(30, 1), water(30, 4)], 20);
  assert.equal(pool.jump, true);
  assert.equal(pool.landing.water, true);
  assert.equal(pool.cost, 0);
  // The lowest ground is the cheapest, and of two alike the nearer.
  assert.equal(chooseLeap([ground(9, 1), ground(6, 3), ground(6, 2)], 20).landing.distance, 2);
  // Magma or lava under every landing: refused, and said why.
  const hot = chooseLeap([ground(8, 1, 'magma_block'), ground(8, 2, 'lava')], 20);
  assert.equal(hot.jump, false);
  assert.equal(hot.why, 'hazard');
  assert.equal(hot.landing.hazard, 'magma_block');
  // A safe landing beside a hazardous one is taken.
  assert.equal(chooseLeap([ground(8, 1, 'lava'), ground(8, 3)], 20).landing.distance, 3);
});

test('where my legs go on and on, only a landing about where I am going counts', () => {
  const at = (y, fall) => ({ y, fall, water: false, hazard: false, distance: 1 });
  // In a canopy 11 up, the goal on the ground: the ground below the edge is the goal's level.
  assert.equal(nearGoal([at(-60, 11)], -60).length, 1);
  assert.equal(nearGoal([at(-60, 11)], -57).length, 1, 'three blocks off is still about there');
  // Beside a pit on ordinary ground, the goal on the ground: the pit's floor is six below it.
  assert.deepEqual(nearGoal([at(-60, 6)], -54), []);
  // A plateau with the goal up on it: the plain is eight below.
  assert.deepEqual(nearGoal([at(-60, 8)], -52), []);
  // Goal level unknown: nothing.
  assert.deepEqual(nearGoal([at(-60, 11)], null), []);
  assert.deepEqual(nearGoal([at(-60, 11)], undefined), []);
  // And what is left is chosen as ever: the canopy at 16 up still refuses.
  assert.equal(chooseLeap(nearGoal([at(-60, 16)], -60), 20).jump, false);
});

test('a jump off a perch never takes me past where I am going', () => {
  const at = (y, fall) => ({ y, fall, water: false, hazard: false, distance: 1 });
  // In the crown of a tree, the goal on the ground below: that is what the jump is for.
  assert.equal(notPastGoal([at(64, 11)], 64).length, 1);
  assert.equal(notPastGoal([at(61, 11)], 64).length, 1, 'three under is still about there');
  // On a stretch of mine corridor at 29, going to 30: the shaft floor at 13 leads away.
  assert.deepEqual(notPastGoal([at(13, 16)], 30), []);
  // On planks at 5, the planks I want at 6: seven down is not the way.
  assert.deepEqual(notPastGoal([at(-2, 7)], 6), []);
  // Of two ways down, the one that ends above the goal stays.
  assert.deepEqual(notPastGoal([at(13, 16), at(28, 5)], 20).map((l) => l.y), [28]);
  // Goal level unknown: as before, every landing counts.
  assert.equal(notPastGoal([at(13, 16)], null).length, 1);
  // And with nothing left, there is no jump at all.
  assert.equal(chooseLeap(notPastGoal([at(13, 16)], 30), 20), null);
});

test('no step where my body would touch lava', () => {
  const pool = new Set(['-223,46,96', '-224,46,96', '-225,46,97']);
  const isLava = (x, y, z) => pool.has(`${x},${y},${z}`);
  // The cell I died in: the pool lies diagonally beside it, at my feet's level.
  assert.equal(lavaCost(isLava, -222, 46, 97), LAVA_TOUCH);
  // Straight beside it, and standing a block lower with the lava at my head: the same.
  assert.equal(lavaCost(isLava, -222, 46, 96), LAVA_TOUCH);
  assert.equal(lavaCost(isLava, -222, 45, 97), LAVA_TOUCH);
  // Two cells off I do not reach it.
  assert.equal(lavaCost(isLava, -221, 46, 97), 0);
  assert.equal(lavaCost(isLava, -222, 46, 98), 0);
  // On a shore, the lava one block down beside me: dear, but a way.
  assert.equal(lavaCost(isLava, -222, 47, 97), LAVA_SHORE);
  // Two blocks above it, and with no lava about: nothing.
  assert.equal(lavaCost(isLava, -222, 48, 97), 0);
  assert.equal(lavaCost(() => false, 0, 64, 0), 0);
  // The planner gives up a step that costs more than 100: touching must be over that with the step's own cost.
  assert.ok(LAVA_TOUCH + 1 > 100);
  assert.ok(LAVA_SHORE < 100);
});

test('the air I am told about is my own', () => {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { id: 5 };
  bot.oxygenLevel = 20;
  const off = keepOwnAir(bot);
  assert.equal(bot.oxygenLevel, 20);
  // A friend dives thirty blocks off: the library would take their air for mine.
  bot._client.emit('entity_metadata', { entityId: 9, metadata: [{ key: 1, type: 'int', value: 45 }] });
  bot.oxygenLevel = 3; // what its plugin does with it
  assert.equal(bot.oxygenLevel, 20, 'someone else running out of air is not me');
  // My own, from the server: 150 ticks of 300 are ten bubbles.
  bot._client.emit('entity_metadata', { entityId: 5, metadata: [{ key: 0, type: 'byte', value: 0 }, { key: 1, type: 'int', value: 150 }] });
  assert.equal(bot.oxygenLevel, 10);
  bot._client.emit('entity_metadata', { entityId: 5, metadata: [{ key: 1, type: 'int', value: -20 }] });
  assert.equal(bot.oxygenLevel, 0, 'drowning counts below nothing; the reading does not');
  // Other keys of mine say nothing about air.
  bot._client.emit('entity_metadata', { entityId: 5, metadata: [{ key: 6, type: 'pose', value: 3 }] });
  assert.equal(bot.oxygenLevel, 0);
  // A new life begins with full lungs.
  bot.emit('respawn');
  assert.equal(bot.oxygenLevel, 20);
  off();
  bot._client.emit('entity_metadata', { entityId: 5, metadata: [{ key: 1, type: 'int', value: 30 }] });
  assert.equal(bot.oxygenLevel, 20, 'taken off, it hears nothing more');
});

test('a use-click that asks goes out with a hand that does nothing', () => {
  // An empty off hand places nothing and uses nothing, whatever the main hand holds.
  assert.equal(askingHand('dirt', null), 1);
  assert.equal(askingHand('iron_shovel', undefined), 1);
  assert.equal(askingHand(null, null), 1);
  // A map in the off hand: the main hand then, if it is harmless. As on the day: a pickaxe.
  assert.equal(askingHand('iron_pickaxe', 'filled_map'), 0);
  assert.equal(askingHand('diamond_sword', 'filled_map'), 0);
  assert.equal(askingHand(null, 'shield'), 0, 'an empty main hand');
  // Both hands would act: a block would be placed, a path made, a log stripped, a field tilled, water poured.
  for (const held of ['dirt', 'iron_shovel', 'stone_axe', 'wooden_hoe', 'water_bucket', 'torch']) {
    assert.equal(askingHand(held, 'filled_map'), null, held);
  }
});

test('the cells asked about are the free ones around my feet, nearest first', () => {
  // Stone below my feet's level, air from it up; one ghost: air in my picture one up and one south.
  const solid = (x, y, z) => y < 17;
  const cells = ghostSuspects(solid, { x: 1379.5, y: 17.8, z: 825.7 }, { most: 200 });
  assert.equal(cells.length, 5 * 5 * 4, 'four levels of five by five, the one below my feet solid');
  assert.deepEqual(cells[0], { x: 1379, y: 17, z: 825 }, 'my own cell first');
  assert.ok(cells.some((c) => c.x === 1379 && c.y === 18 && c.z === 826));
  assert.ok(cells.every((c) => c.y >= 17 && c.y <= 20 && Math.abs(c.x - 1379) <= 2 && Math.abs(c.z - 825) <= 2));
  for (let i = 1; i < cells.length; i++) {
    const d = (c) => (c.x - 1379) ** 2 + (c.y - 17) ** 2 + (c.z - 825) ** 2;
    assert.ok(d(cells[i - 1]) <= d(cells[i]), 'nearer before farther');
  }
  // A cell I do not know (not loaded) is not asked about, nor one I see as solid.
  const patchy = (x, y, z) => (x === 0 ? null : x === 1 ? undefined : x === 2 ? true : false);
  const known = ghostSuspects(patchy, { x: 0.5, y: 64, z: 0.5 });
  assert.equal(known.length, 2 * 5 * 5, 'two columns of five levels by five');
  assert.ok(known.every((c) => c.x < 0));
  // At most `most`, and a smaller reach is asked about when told.
  assert.equal(ghostSuspects(() => false, { x: 0, y: 0, z: 0 }).length, 80, 'a hundred and twenty-five free cells, eighty asked');
  assert.equal(ghostSuspects(() => false, { x: 0, y: 0, z: 0 }, { reach: 1, down: 0, up: 1 }).length, 18);
  // Underground in stone with nothing dug: nothing to ask.
  assert.deepEqual(ghostSuspects(() => true, { x: 0, y: 0, z: 0 }), []);
});

test('three put-backs in two seconds in one place: I am held', () => {
  const at = { x: 1379.5, y: 17.8, z: 825.7 };
  const puts = new PutBacks();
  // As in the logbook: 32.8, 33.2, 33.6 seconds, the same place each time.
  puts.note(32_800, at);
  assert.equal(puts.held(32_800), false, 'once is a step the server did not like');
  puts.note(33_200, at);
  assert.equal(puts.held(33_200), false, 'twice is not yet');
  puts.note(33_600, { ...at, x: 1379.4 });
  assert.equal(puts.held(33_600), true);
  // Three put-backs spread over more than two seconds are not held.
  const slow = new PutBacks();
  slow.note(0, at);
  slow.note(1500, at);
  slow.note(3000, at);
  assert.equal(slow.held(3000), false);
  // Three in different places: the server put me back on a walk that went on, not held.
  const moving = new PutBacks();
  moving.note(0, at);
  moving.note(400, { ...at, x: at.x + 1 });
  moving.note(800, { ...at, x: at.x + 2 });
  assert.equal(moving.held(800), false, 'the first and the last are two blocks apart');
  // Held, and then no more put-backs: two seconds later it is over.
  assert.equal(puts.held(35_700), false);
});

test('after asking, quiet for four seconds; after five askings, quiet until the next walk', () => {
  const at = { x: 10.5, y: 64, z: 10.5 };
  const puts = new PutBacks();
  const thrice = (t) => { puts.note(t, at); puts.note(t + 300, at); puts.note(t + 600, at); return t + 600; };
  let t = thrice(0);
  assert.equal(puts.held(t), true);
  puts.mended(t);
  // The server goes on putting me back while the path is planned again: no asking yet.
  t = thrice(t + 100);
  assert.equal(puts.held(t), false, 'within four seconds of asking');
  // Still held after the quiet: asked again.
  t = thrice(t + 4000);
  assert.equal(puts.held(t), true);
  puts.mended(t);
  for (let i = 3; i <= 5; i++) {
    t = thrice(t + 4000);
    assert.equal(puts.held(t), true, `asking number ${i}`);
    puts.mended(t);
  }
  // Five askings did not help: whatever holds me, it is not a ghost.
  t = thrice(t + 4000);
  assert.equal(puts.held(t), false);
  t = thrice(t + 60_000);
  assert.equal(puts.held(t), false, 'not a minute later either');
  // A new walk begins afresh.
  puts.reset();
  t = thrice(t + 1000);
  assert.equal(puts.held(t), true);
});

test('a gift is given when it is taken', () => {
  const gift = { item: 'oak_sapling', to: 'Alex', me: 'Anthropologos', n: 2 };
  assert.equal(giftReport({ ...gift, by: 'Alex' }), 'Alex took it.');
  // Walking off across my own gift, I took it back: that must be said, not "done".
  assert.match(giftReport({ ...gift, by: 'Anthropologos' }), /^I picked it up again myself, so Alex has nothing/);
  assert.equal(giftReport({ ...gift, by: 'Sam' }), 'Sam picked it up, not Alex.');
  assert.match(giftReport({ ...gift, lying: true }), /lies where I tossed it, at the place Alex stood; they have not taken it yet/);
  assert.match(giftReport({ ...gift }), /gone from the ground, though I did not see who took it/);
  // Fewer than asked for is said whatever became of them.
  assert.equal(giftReport({ ...gift, wanted: 5, by: 'Alex' }), 'Alex took it. I only had 2.');
});

test('a toss comes down where the pitch puts it', () => {
  const deg = (d) => (d * Math.PI) / 180;
  // Level, it flies about three blocks: far past someone a step and a half away.
  assert.ok(Math.abs(tossRange(0) - 3) < 0.3);
  // At their feet from a step and a half (45 degrees down) it comes down a block ahead: at my own feet as much as theirs.
  assert.ok(tossRange(deg(-45)) < 1.4);
  // Steeper is shorter, all the way.
  for (let d = -80; d < 20; d += 10) assert.ok(tossRange(deg(d)) <= tossRange(deg(d + 10)));
  // The pitch for a distance gives that distance back, within the grain of a tick.
  for (const far of [1, 1.5, 2, 2.6, 3]) assert.ok(Math.abs(tossRange(tossPitch(far)) - far) < 0.35, `for ${far}`);
  // To someone standing higher I aim higher, to someone lower, lower.
  assert.ok(tossPitch(2.6, 1) > tossPitch(2.6, 0));
  assert.ok(tossPitch(2.6, -1) < tossPitch(2.6, 0));
});
