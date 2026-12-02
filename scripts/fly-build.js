// Building a design on the wing, with the test player:
//
//   $env:MINECRAFT_MCPL_CONFIG = "local-server\testbot.config.json"
//   node scripts/fly-build.js <design> --at "x y z" [--options '{...}'] [--turn n] [--replace] [--dry-run]
//
// It starts the server over stdio like scripts/try.js, joins, puts the test
// player into creative mode with a console command (scripts/rcon.js, so only
// on a server that is yours), brings it over the place when that is far off,
// calls build_design, which flies in creative mode (src/wings.js), prints how
// far it is while it waits, prints the result, puts the test player back into
// the mode it was found in, and leaves.
//
// It runs with the test player's config and no other. Flying in creative
// mode is not how Anthropologos plays: a body that lives in the world with
// other people builds with its hands.
//
// --trace sends every step of the flight to the log, with times.

import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';
import { loadDesign } from '../src/designs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_CONFIG = 'testbot.config.json';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const has = (name) => args.includes(`--${name}`);
const design = args[0] && !args[0].startsWith('--') ? args[0] : null;
const at = String(flag('at', '')).trim().split(/[\s,]+/).map(Number);
if (!design || !(at.length === 3 && at.every(Number.isFinite))) {
  console.log('usage: node scripts/fly-build.js <design> --at "x y z" [--options \'{...}\'] [--turn n] [--replace] [--dry-run] [--trace]');
  process.exit(1);
}

// The test player's config, or nothing.
const configPath = process.env.MINECRAFT_MCPL_CONFIG ? resolve(process.env.MINECRAFT_MCPL_CONFIG) : null;
let testPlayer = null;
try {
  if (configPath && basename(configPath) === TEST_CONFIG) testPlayer = JSON.parse(readFileSync(configPath, 'utf8').replace(/^﻿/, '')).username ?? null;
} catch { /* refused below */ }
if (!testPlayer || testPlayer === 'Anthropologos') {
  console.log(`This is for the test player only: set MINECRAFT_MCPL_CONFIG to its config (local-server\\${TEST_CONFIG}). I will not fly with any other.`);
  process.exit(1);
}

let options;
let size;
const turn = Number(flag('turn', 0));
try {
  options = JSON.parse(flag('options', '{}'));
  size = (await loadDesign(design, options, { turn })).plan.bounds().size;
} catch (e) {
  console.log(e instanceof SyntaxError ? `--options is not JSON: ${e.message}` : e.message);
  process.exit(1);
}

const rcon = (...cmds) => new Promise((done) => {
  execFile(process.execPath, [join(ROOT, 'scripts', 'rcon.js'), ...cmds], (err, stdout, stderr) => done(`${stdout}${stderr}`.trim()));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = { ...process.env, MINECRAFT_MCPL_CONFIG: configPath };
if (has('trace')) env.MINECRAFT_MCPL_TRACE = '1';
const child = spawn(process.execPath, [join(ROOT, 'src', 'index.js'), '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'], env });
child.stderr.on('data', (d) => { if (/fly \+|uncaught|rejection/.test(String(d))) process.stderr.write(`  | ${String(d).trimEnd().replace(/\n/g, '\n  | ')}\n`); });

let nextId = 1;
const pending = new Map();
const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
const request = (method, params) => new Promise((done, fail) => {
  const id = nextId++;
  pending.set(id, { done, fail });
  send({ jsonrpc: '2.0', id, method, params });
});
createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method && msg.id !== undefined) { send({ jsonrpc: '2.0', id: msg.id, result: { accepted: true } }); return; }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.fail(new Error(`${msg.error.code}: ${msg.error.message}`));
  else p.done(msg.result);
});
async function call(name, a = {}) {
  const res = await request('tools/call', { name, arguments: a });
  return res.content.map((c) => c.text ?? '').join('\n');
}
let modeBefore = null; // the game mode the test player was found in, when I changed it
async function leave(code) {
  if (modeBefore) {
    // Back to how I found it, once it has come down (a creative player lands unhurt, a survival one may not).
    for (let n = 0; n < 50; n++) {
      if (!/Returned: false/.test(await call('run_js', { code: 'return bot.entity.onGround || !!bot.entity.isInWater;' }))) break;
      await sleep(400);
    }
    console.log(await rcon(`gamemode ${modeBefore} ${testPlayer}`));
  }
  console.log(await call('leave'));
  child.stdin.end();
  await sleep(1500);
  process.exit(code); // (nothing after a call to leave runs)
}

await request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'fly-build.js', version: '0' }, capabilities: { experimental: { mcpl: { version: '0.5' } } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
await request('featureSets/update', { effectiveCapabilities: ['tools', 'pushEvents'] });

const joined = await call('join');
console.log(joined.split('\n')[0]);
const me = /I am in the world at \S+ as (\S+?)\.?$/m.exec(joined.split('\n')[0])?.[1];
if (me !== testPlayer) { console.log(me ? 'That is not the test player. I stop here.' : joined); await leave(1); }

// Creative mode, by the console; and over the place, when it is too far to be worth the flight.
const modeNow = async () => /Returned: (\w+)/.exec(await call('run_js', { code: 'return bot.game.gameMode;' }))?.[1];
const found = await modeNow();
if (found !== 'creative') {
  console.log(await rcon(`gamemode creative ${me}`));
  for (let n = 0; n < 20 && (await modeNow()) !== 'creative'; n++) await sleep(250);
  if ((await modeNow()) !== 'creative') { console.log('The test player is not in creative mode, and the console did not change that.'); await leave(1); }
  if (/^(survival|adventure|spectator)$/.test(found ?? '')) modeBefore = found;
}
const over = [at[0] + size[0] / 2, at[1] + size[1] + 4, at[2] + size[2] / 2].map((n) => Math.round(n * 10) / 10);
const where = /Returned: (-?[\d.]+) (-?[\d.]+)/.exec(await call('run_js', { code: 'const p = bot.entity.position; return `${p.x} ${p.z}`;' }));
if (!where || Math.hypot(Number(where[1]) - over[0], Number(where[2]) - over[2]) > 96) {
  await rcon(`tp ${me} ${over.join(' ')}`);
  await call('run_js', { code: `const end = Date.now() + 15000; while (Date.now() < end && !(Math.abs(bot.entity.position.x - ${over[0]}) < 8 && bot.blockAt(new Vec3(${at[0]}, ${at[1]}, ${at[2]})) && bot.blockAt(new Vec3(${at[0] + size[0] - 1}, ${at[1]}, ${at[2] + size[2] - 1})))) await sleep(200); return 'there';`, seconds: 20 });
}

const ask = { name: design, at: at.join(' '), options, turn, replace: has('replace') };
const t0 = Date.now();
if (has('dry-run')) {
  console.log(await call('build_design', { ...ask, dry_run: true }));
  await leave(0);
} else {
  const ended = /Done: build the|Could not finish: build the|Stopped: build the|Not in the world/;
  let text = await call('build_design', ask);
  console.log(text);
  while (!ended.test(text)) {
    text = await call('wait', { seconds: 30 });
    // While nothing happens, one line says how far it is.
    console.log(/^Nothing happened/.test(text) ? `[${Math.round((Date.now() - t0) / 1000)} s] ${/Doing: (.*)\.$/.exec(text)?.[1] ?? text}` : text);
    if (Date.now() - t0 > 6 * 3_600_000) { console.log('--- six hours have passed; I stop waiting ---'); break; }
  }
  console.log(`\n(${Math.round((Date.now() - t0) / 1000)} s in all)`);
  await leave(/Done: build the/.test(text) ? 0 : 1);
}
