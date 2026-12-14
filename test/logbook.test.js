import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logbook, Trace, attach, carried, clip, parse, redact, select, span, timeline } from '../src/logbook.js';

const DAY = Date.parse('2026-06-10T12:00:00.000Z');
const tmp = () => mkdtempSync(join(tmpdir(), 'logbook-'));
const lines = (dir, name, day) => parse(readFileSync(join(dir, name, `${day}.jsonl`), 'utf8'));

test('the logbook writes a line a thing, into a file a day for each name', () => {
  const dir = tmp();
  let now = DAY;
  const book = new Logbook({ dir, name: 'Alex', now: () => now, flushMs: 0 });
  book.write('opened', { name: 'Alex' });
  book.write('at', { p: [1, 64, 2] });
  now += 86_400_000;
  book.write('at', { p: [3, 64, 4] });
  book.close();
  const first = lines(dir, 'Alex', '2026-06-10');
  assert.deepEqual(first.map((r) => r.k), ['opened', 'at']);
  assert.equal(first[0].t, '2026-06-10T12:00:00.000Z');
  assert.deepEqual(lines(dir, 'Alex', '2026-06-11').map((r) => r.p), [[3, 64, 4]]);
  rmSync(dir, { recursive: true, force: true });
});

test('a death is on disk at once; an ordinary line waits for the next flush', () => {
  const dir = tmp();
  const book = new Logbook({ dir, name: 'Alex', now: () => DAY, flushMs: 0 });
  book.write('opened');
  book.write('at', { p: [0, 0, 0] });
  assert.deepEqual(lines(dir, 'Alex', '2026-06-10').map((r) => r.k), ['opened']);
  book.write('death', { p: [0, -13, 0] });
  assert.deepEqual(lines(dir, 'Alex', '2026-06-10').map((r) => r.k), ['opened', 'at', 'death']);
  rmSync(dir, { recursive: true, force: true });
});

test('days older than the days kept are removed when the book is opened; other files are left', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'Alex'));
  for (const name of ['2026-05-20.jsonl', '2026-05-27.jsonl', '2026-06-09.jsonl', 'notes.txt']) writeFileSync(join(dir, 'Alex', name), '{}\n');
  const book = new Logbook({ dir, name: 'Alex', keepDays: 14, now: () => DAY });
  assert.deepEqual(readdirSync(join(dir, 'Alex')).sort(), ['2026-05-27.jsonl', '2026-06-09.jsonl', 'notes.txt']);
  assert.equal(book.on, true);
  rmSync(dir, { recursive: true, force: true });
});

test('with no folder there is no logbook, and writing costs nothing', () => {
  const book = new Logbook({ dir: null });
  assert.equal(book.on, false);
  book.write('at', { p: [0, 0, 0] });
  book.close();
  assert.equal(book.fileAt(), null);
});

test('a name cannot leave its folder', () => {
  const dir = tmp();
  const book = new Logbook({ dir, name: '../../elsewhere', now: () => DAY });
  assert.equal(book.dir.startsWith(dir), true);
  rmSync(dir, { recursive: true, force: true });
});

test('arguments are kept without passwords and without long text', () => {
  assert.deepEqual(redact({ text: '/login hunter2' }), { text: '/login ***' });
  assert.deepEqual(redact({ text: 'register hunter2 hunter2' }), { text: 'register ***' });
  assert.deepEqual(redact({ password: 'hunter2', x: 3, dig: true }), { password: '***', x: 3, dig: true });
  assert.deepEqual(redact({ text: 'I will log in a moment' }), { text: 'I will log in a moment' });
  assert.equal(redact({ code: 'x'.repeat(5000) }).code.length < 4100, true);
  assert.equal(redact({ text: 'y'.repeat(900) }).text.startsWith(`${'y'.repeat(500)}... (900`), true);
  assert.deepEqual(redact(undefined), {});
  assert.equal(clip('short', 10), 'short');
});

const still = { p: [10, 64, 10], ground: true, water: false, lava: false, health: 20, air: 20, vy: 0, job: null, riding: null, asleep: false };

test('the trace writes when the body moves a step, leaves the ground, is hurt, or changes what it does', () => {
  const trace = new Trace();
  const first = trace.step(still, 0);
  assert.deepEqual(first, { p: [10, 64, 10], on: 'ground', vy: 0, h: 20, a: 20, job: null, riding: null });
  assert.equal(trace.step(still, 250), null);
  assert.equal(trace.step({ ...still, p: [10.9, 64, 10] }, 500), null, 'less than a step');
  assert.deepEqual(trace.step({ ...still, p: [11.6, 64, 10] }, 750)?.p, [11.6, 64, 10]);
  const jump = trace.step({ ...still, p: [11.6, 64.4, 10], ground: false, vy: 0.33 }, 1000);
  assert.equal(jump.on, 'air');
  assert.equal(jump.vy, 0.33);
  assert.equal('job' in jump, false, 'the job is said only when it changes');
  assert.equal(trace.step({ ...still, p: [11.6, 64.6, 10], ground: false, vy: 0.2 }, 1250), null);
  assert.deepEqual(trace.step({ ...still, p: [11.6, 64.6, 10], ground: false, vy: 0.2, job: 'go to 1 2 3' }, 1500)?.job, 'go to 1 2 3');
  assert.equal(trace.step({ ...still, p: [11.6, 64.6, 10], ground: false, vy: 0.2, job: 'go to 1 2 3', health: 14 }, 1750)?.h, 14);
  assert.equal(trace.step({ ...still, p: [11.6, 64.6, 10], ground: false, vy: 0.2, job: 'go to 1 2 3', health: 14, water: true }, 2000)?.on, 'water');
});

test('a body that stands still is written once in ten seconds', () => {
  const trace = new Trace();
  trace.step(still, 0);
  assert.equal(trace.step(still, 9_750), null);
  assert.deepEqual(trace.step(still, 10_000)?.p, [10, 64, 10]);
});

test('a fall of twenty blocks leaves a line for every sample of it', () => {
  const trace = new Trace();
  trace.step({ ...still, p: [0, 10, 0] }, 0);
  let written = 0;
  // Falling: a block in the first quarter second, then faster.
  for (const [i, y] of [9.2, 6.9, 3.2, -1.7, -7.6, -13].entries()) if (trace.step({ ...still, p: [0, y, 0], ground: i === 5, vy: -0.4 * (i + 1) }, 250 * (i + 1))) written++;
  assert.equal(written, 6);
});

/** A stand-in for a mineflayer bot: the fields and calls the logbook reads, and nothing else. */
function fakeBot() {
  const bot = new EventEmitter();
  bot.entity = { position: { x: 5.5, y: 70, z: -3.5 }, velocity: { x: 0, y: 0, z: 0 }, onGround: true, isInWater: false, isInLava: false };
  bot.health = 20;
  bot.oxygenLevel = 20;
  bot.game = { dimension: 'overworld' };
  bot.heldItem = { name: 'cobblestone', count: 12 };
  bot.inventory = {
    slots: Object.assign([], { 5: { name: 'iron_helmet', count: 1 }, 45: { name: 'shield', count: 1 } }),
    items: () => [{ name: 'cobblestone', count: 12 }, { name: 'bread', count: 3 }, { name: 'cobblestone', count: 64 }],
  };
  bot.dig = async (block) => { if (block.name === 'bedrock') throw new Error('it does not break'); return 'dug'; };
  bot._genericPlace = async (ref) => { if (ref.name === 'water') throw new Error('nothing to place against'); return 'placed'; };
  return bot;
}

function withBook(run) {
  const dir = tmp();
  let now = DAY;
  const book = new Logbook({ dir, name: 'Alex', now: () => now, flushMs: 0 });
  const read = () => { book.flush(); return lines(dir, 'Alex', '2026-06-10'); };
  return Promise.resolve(run({ book, read, tick: (ms) => { now += ms; return now; } })).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('what the body carries: pockets, what it wears and the off hand, each kind once', () => {
  assert.equal(carried(fakeBot()), 'cobblestone x76, bread x3, iron_helmet, shield');
});

test('the hands: a block dug or set down is written with what and where, and so is one that failed', () => withBook(async ({ book, read }) => {
  const bot = fakeBot();
  const { detach } = attach(bot, book, { every: 0 });
  assert.equal(await bot.dig({ name: 'stone', position: { x: 1, y: 62, z: 2 } }, true), 'dug');
  await assert.rejects(bot.dig({ name: 'bedrock', position: { x: 1, y: -64, z: 2 } }));
  assert.equal(await bot._genericPlace({ name: 'stone', position: { x: 1, y: 61, z: 2 } }, { x: 0, y: 1, z: 0 }, {}), 'placed');
  await assert.rejects(bot._genericPlace({ name: 'water', position: { x: 4, y: 61, z: 2 } }, { x: 1, y: 0, z: 0 }));
  assert.deepEqual(read().map(({ t: _t, ms: _ms, ...r }) => r), [
    { k: 'dug', name: 'stone', p: [1, 62, 2] },
    { k: 'dig stopped', name: 'bedrock', p: [1, -64, 2], why: 'it does not break' },
    { k: 'placed', item: 'cobblestone', p: [1, 62, 2], sent: true },
    { k: 'place failed', item: 'cobblestone', p: [5, 61, 2], sent: true, why: 'nothing to place against' },
  ]);
  const wrapped = bot.dig;
  detach();
  assert.notEqual(bot.dig, wrapped, 'the bot has its own hands back');
  assert.equal(bot.listenerCount('death'), 0);
}));

test('a death is written with where, during what, and what was carried a moment before', () => withBook(({ book, read, tick }) => {
  const bot = fakeBot();
  const { sample } = attach(bot, book, { job: () => 'go to 10 69 20', every: 0 });
  sample(tick(0));
  // The server empties the pockets as the things drop; the logbook says what was in them before.
  bot.health = 0;
  bot.inventory.items = () => [];
  bot.inventory.slots = [];
  bot.entity.position = { x: 5.5, y: -13, z: -3.5 };
  sample(tick(250));
  bot.emit('death');
  const death = read().find((r) => r.k === 'death');
  assert.deepEqual(death.p, [5.5, -13, -3.5]);
  assert.equal(death.job, 'go to 10 69 20');
  assert.equal(death.carried, 'cobblestone x76, bread x3, iron_helmet, shield');
}));

test('the walk: its goal, and each plan once while the planner repeats itself', () => withBook(({ book, read }) => {
  const bot = fakeBot();
  attach(bot, book, { every: 0 });
  class GoalNear { constructor() { this.x = 10.4; this.y = 69; this.z = 20; } }
  bot.emit('goal_updated', new GoalNear());
  const tower = { status: 'partial', time: 48.7, path: [{ y: -22, toPlace: [{}], toBreak: [] }, { y: -21, toPlace: [{}], toBreak: [{}, {}] }, { y: -20, toPlace: [], toBreak: [], parkour: true }] };
  bot.emit('path_update', tower);
  bot.emit('path_update', tower);
  bot.emit('path_update', { ...tower, status: 'success' });
  bot.emit('path_reset', 'stuck');
  assert.deepEqual(read().map(({ t: _t, ms: _ms, ...r }) => r), [
    { k: 'goal', goal: 'GoalNear 10 69 20' },
    { k: 'path', status: 'partial', steps: 3, place: 2, dig: 2, leaps: 1, y: [-22, -20], thought: 49 },
    { k: 'path', status: 'success', steps: 3, place: 2, dig: 2, leaps: 1, y: [-22, -20], thought: 49 },
    { k: 'path reset', why: 'stuck' },
  ]);
}));

test('what the server says and does to the body is written; a fault in the logbook is not the body\'s', () => withBook(({ book, read }) => {
  const bot = fakeBot();
  attach(bot, book, { every: 0 });
  bot.emit('messagestr', 'Alex fell from a high place');
  bot.emit('forcedMove');
  bot.emit('heldItemChanged', null);
  bot.emit('spawn');
  bot.entity = null;
  bot.emit('forcedMove'); // nothing to say, and nothing thrown
  assert.deepEqual(read().map(({ t: _t, ms: _ms, ...r }) => r), [
    { k: 'heard', text: 'Alex fell from a high place' },
    { k: 'put', p: [5.5, 70, -3.5] },
    { k: 'held', item: null },
    { k: 'spawn', p: [5.5, 70, -3.5], in: 'overworld' },
  ]);
}));

const at = (s, k, more = {}) => ({ t: new Date(DAY + s * 1000).toISOString(), k, ...more });
const PAGE = [
  at(0, 'call', { tool: 'go_to', args: { x: 10, y: 69, z: 20, dig: true, build: true } }),
  at(0.1, 'job', { label: 'go to 10 69 20', dig: true, build: true }),
  at(0.2, 'result', { tool: 'go_to', ms_taken: 180, text: 'On it: go to 10 69 20.' }),
  at(200, 'placed', { item: 'cobblestone', p: [5, 9, -4] }),
  at(200.5, 'at', { p: [5.5, 10, -3.5], on: 'ground', vy: 0, h: 20, a: 20, job: 'go to 10 69 20' }),
  at(201, 'at', { p: [5.5, 3.2, -3.5], on: 'air', vy: -1.2, h: 20, a: 20 }),
  at(201.7, 'at', { p: [5.5, -13, -3.5], on: 'ground', vy: -0.08, h: 0, a: 20 }),
  at(201.8, 'death', { p: [5.5, -13, -3.5], job: 'go to 10 69 20', carried: 'cobblestone x76, bread x3' }),
  at(201.9, 'event', { kind: 'death', text: 'I died at 5 -13 -4.' }),
  at(202, 'heard', { text: 'Alex fell from a high place' }),
  at(230, 'spawn', { p: [0.5, 64, 0.5], in: 'overworld' }),
];
const page = () => parse(PAGE.map((r) => JSON.stringify(r)).join('\n'));

test('reading: a stretch by its length, by a death, by times, by kinds', () => {
  const all = page();
  assert.equal(all.length, PAGE.length);
  assert.deepEqual(select(all, { last: 30_000 }).map((r) => r.k), ['placed', 'at', 'at', 'at', 'death', 'event', 'heard', 'spawn']);
  // The two minutes before the death and a quarter of a minute after: the call that began it is older, the respawn is later.
  assert.deepEqual(select(all, { death: 1 }).map((r) => r.k), ['placed', 'at', 'at', 'at', 'death', 'event', 'heard']);
  assert.deepEqual(select(all, { death: 2 }), []);
  assert.deepEqual(select(all, { death: 1, before: 300_000 }).map((r) => r.k).slice(0, 2), ['call', 'job']);
  assert.deepEqual(select(all, { from: DAY, to: DAY + 1000 }).map((r) => r.k), ['call', 'job', 'result']);
  assert.deepEqual(select(all, { kinds: ['at'] }).length, 3);
  assert.deepEqual(select(all, { last: 30_000, without: ['at', 'heard'] }).map((r) => r.k), ['placed', 'death', 'event', 'spawn']);
  assert.equal(span('90s'), 90_000);
  assert.equal(span('5m'), 300_000);
  assert.equal(span('2h'), 7_200_000);
  assert.equal(span('45'), 45_000);
  assert.equal(span('soon'), null);
});

test('reading: a torn last line is left out', () => {
  assert.equal(parse(`${JSON.stringify(PAGE[0])}\n{"t":"2026-06-10T12:00:01.000Z","k":"at","p":[1,`).length, 1);
});

test('the timeline says each thing in a line, with the time to a tenth of a second', () => {
  assert.equal(timeline(page(), { timeZone: 'UTC' }), [
    '12:00:00.0  > go_to {"x":10,"y":69,"z":20,"dig":true,"build":true}',
    '12:00:00.1  job: go to 10 69 20 (may dig) (may build)',
    '12:00:00.2  < go_to (0.2 s): On it: go to 10 69 20.',
    '12:03:20.0  placed cobblestone at 5 9 -4',
    '12:03:20.5  at 5.5 10 -3.5  ground  [go to 10 69 20]',
    '12:03:21.0  at 5.5 3.2 -3.5  air  vy -1.2',
    '12:03:21.7  at 5.5 -13 -3.5  ground  vy -0.08  health 0',
    '12:03:21.8  DEATH at 5.5 -13 -3.5 during: go to 10 69 20. Carried: cobblestone x76, bread x3',
    '12:03:21.9  ! [death] I died at 5 -13 -4.',
    '12:03:22.0  " Alex fell from a high place',
    '12:03:50.0  spawn at 0.5 64 0.5 in overworld',
  ].join('\n'));
});

test('a bot gets its hands after it is made: they are watched from the moment it is in the world', () => withBook(async ({ book, read }) => {
  const bot = fakeBot();
  const { dig, _genericPlace } = bot;
  delete bot.dig;
  delete bot._genericPlace;
  attach(bot, book, { every: 0 });
  bot.dig = dig;
  bot._genericPlace = _genericPlace;
  bot.emit('spawn');
  bot.emit('spawn'); // a second coming into the world wraps nothing twice
  await bot.dig({ name: 'dirt', position: { x: 0, y: 63, z: 0 } });
  await bot._genericPlace({ name: 'stone', position: { x: 0, y: 62, z: 0 } }, { x: 0, y: 1, z: 0 });
  assert.deepEqual(read().filter((r) => r.k === 'dug' || r.k === 'placed').map((r) => r.k), ['dug', 'placed']);
}));

test('what repeats many times a second is written once: the held item, and a path that keeps resetting', () => withBook(({ book, read }) => {
  const bot = fakeBot();
  attach(bot, book, { every: 0 });
  for (let i = 0; i < 8; i++) bot.emit('heldItemChanged', { name: 'cobblestone' });
  bot.emit('heldItemChanged', null);
  bot.emit('heldItemChanged', null);
  for (let i = 0; i < 20; i++) bot.emit('path_reset', 'place_error');
  bot.emit('path_reset', 'block_updated');
  assert.deepEqual(read().map(({ t: _t, ms: _ms, ...r }) => r), [
    { k: 'held', item: 'cobblestone' },
    { k: 'held', item: null },
    { k: 'path reset', why: 'place_error' },
    { k: 'path reset', why: 'block_updated' },
  ]);
}));

test('a block the walk sets down is written once, when the server has shown it, or as failed when it has not', () => withBook(async ({ book, read }) => {
  const bot = fakeBot();
  let shown = true;
  // As in the library: placeBlock sends the request through the layer beneath, then waits for the block to appear.
  bot.placeBlock = async function (ref, face) {
    await bot._genericPlace(ref, face, {});
    if (!shown) throw new Error('No block has been placed : the block is still air');
  };
  const { detach } = attach(bot, book, { every: 0 });
  const ref = { name: 'stone', position: { x: 7, y: 80, z: 7 } };
  await bot.placeBlock(ref, { x: 0, y: 1, z: 0 });
  shown = false;
  await assert.rejects(bot.placeBlock(ref, { x: 0, y: 1, z: 0 }));
  assert.deepEqual(read().map(({ t: _t, ms: _ms, ...r }) => r), [
    { k: 'placed', item: 'cobblestone', p: [7, 81, 7] },
    { k: 'place failed', item: 'cobblestone', p: [7, 81, 7], why: 'No block has been placed : the block is still air' },
  ]);
  assert.match(timeline(read(), { timeZone: 'UTC' }), /placed cobblestone at 7 81 7\n.*place failed: cobblestone at 7 81 7 \(No block has been placed/);
  detach();
}));
