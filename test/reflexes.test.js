import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, copyFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEUTRAL, mayStrike, outmatched, settlePassengers, skinSource, deckUnder, staleAfterClose, endEveryTick, entityClick, raining } from '../src/reflexes.js';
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
