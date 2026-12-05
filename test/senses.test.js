import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wind, facing, whereFrom, clock, xyz } from '../src/look.js';
import { EventLog, ago, formatEvents } from '../src/events.js';
import { flattenText } from '../src/body.js';

test('wind: north is -Z and east is +X', () => {
  assert.equal(wind(0, -10), 'N');
  assert.equal(wind(10, 0), 'E');
  assert.equal(wind(0, 10), 'S');
  assert.equal(wind(-10, 0), 'W');
  assert.equal(wind(7, -7), 'NE');
  assert.equal(wind(-7, 7), 'SW');
  assert.equal(wind(0.2, 0.1), 'here');
});

test('facing: mineflayer yaw 0 is north and grows counter-clockwise', () => {
  assert.equal(facing(0), 'N');
  assert.equal(facing(Math.PI / 2), 'W');
  assert.equal(facing(Math.PI), 'S');
  assert.equal(facing(3 * Math.PI / 2), 'E');
});

test('whereFrom: distance, wind and height', () => {
  const me = { x: 0, y: 64, z: 0 };
  assert.equal(whereFrom(me, { x: 12, y: 64, z: 0 }), '12 m E');
  assert.equal(whereFrom(me, { x: 0, y: 70, z: -5 }), '5 m N, 6 up');
  assert.equal(whereFrom(me, { x: 0, y: 60, z: 0 }), 'right here, 4 down');
  assert.equal(whereFrom(me, { x: 0.2, y: 64, z: 0.1 }), 'right here');
});

test('clock: tick 0 is six in the morning', () => {
  assert.equal(clock(0), '06:00 (day)');
  assert.equal(clock(6000), '12:00 (day)');
  assert.equal(clock(12500), '18:30 (dusk)');
  assert.equal(clock(18000), '00:00 (night)');
  assert.equal(clock(23500), '05:30 (dawn)');
});

test('xyz floors toward negative infinity', () => {
  assert.equal(xyz({ x: -0.5, y: 64.9, z: 3.2 }), '-1 64 3');
});

test('event log: take marks as read; wake resolves a waiter at once', async () => {
  const log = new EventLog();
  log.add('time', 'The sun is setting.');
  assert.equal(log.hasUnseenWake(), false);
  const waiting = log.waitForWake(2000);
  assert.equal(log.waiting, true);
  log.add('chat', '<Sam> hello', { wake: true });
  assert.equal(await waiting, true);
  assert.equal(log.waiting, false);
  assert.deepEqual(log.take().map((e) => e.kind), ['time', 'chat']);
  assert.deepEqual(log.take(), []);
  assert.equal(await log.waitForWake(20), false);
});

test('event log: an unread wake answers the next wait immediately', async () => {
  const log = new EventLog();
  log.add('death', 'I died.', { wake: true });
  assert.equal(await log.waitForWake(5000), true);
});

test('event log: keeps only the newest when full', () => {
  const log = new EventLog({ max: 3 });
  for (let i = 0; i < 5; i++) log.add('n', String(i));
  assert.deepEqual(log.take().map((e) => e.text), ['2', '3', '4']);
});

test('event log: whoever keeps the bell is told when the mind has read', () => {
  const log = new EventLog();
  const read = [];
  const off = log.onTake((events) => read.push(events.map((e) => e.text)));
  log.take();
  assert.deepEqual(read, [], 'nothing unread, nothing to tell');
  log.add('player', 'Alex joined the game.', { wake: true });
  log.add('time', 'It is morning.');
  log.take();
  assert.deepEqual(read, [['Alex joined the game.', 'It is morning.']]);
  log.take();
  assert.equal(read.length, 1, 'reading again with nothing new tells nothing');
  off();
  log.add('player', 'Alex left the game.', { wake: true });
  log.take();
  assert.equal(read.length, 1, 'and it can stop listening');
});

test('ago and formatEvents', () => {
  const now = 1_000_000;
  assert.equal(ago(now - 500, now), 'just now');
  assert.equal(ago(now - 12_000, now), '12 s ago');
  assert.equal(ago(now - 300_000, now), '5 min ago');
  assert.equal(formatEvents([{ t: now - 12_000, text: 'x' }], now), '[12 s ago] x');
});

test('flattenText reads strings, JSON components and NBT-shaped ones', () => {
  assert.equal(flattenText('plain'), 'plain');
  assert.equal(flattenText('{"text":"You are not ","extra":[{"text":"whitelisted"}]}'), 'You are not whitelisted');
  assert.equal(flattenText({ type: 'compound', value: { text: { type: 'string', value: 'Kicked' } } }), 'Kicked');
  assert.equal(flattenText({ translate: 'multiplayer.disconnect.not_whitelisted' }), 'multiplayer.disconnect.not_whitelisted');
  assert.equal(flattenText(null), '');
});
