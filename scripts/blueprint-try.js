// Trying the blueprint builder in a world, with the test player:
//
//   $env:MINECRAFT_MCPL_CONFIG = "local-server\testbot.config.json"
//   node scripts/blueprint-try.js <scenario> [json arguments] [--stop-after=seconds]
//
// It starts the server over stdio like scripts/try.js, joins, hands the
// scenario (scripts/blueprint-scenarios.js) to run_js, and waits until the
// build job ends. With --stop-after the job is stopped after that many
// seconds, to try picking up an interrupted build.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(process.execPath, [join(ROOT, 'src', 'index.js'), '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
const quiet = !process.argv.includes('--log');
child.stderr.on('data', (d) => { if (!quiet || /build \+|uncaught|rejection/.test(String(d))) process.stderr.write(`  | ${String(d).trimEnd().replace(/\n/g, '\n  | ')}\n`); });

let nextId = 1;
const pending = new Map();
const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  send({ jsonrpc: '2.0', id, method, params });
});

createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method && msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: { accepted: true } });
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
  else p.resolve(msg.result);
});

async function call(name, args = {}) {
  const res = await request('tools/call', { name, arguments: args });
  return res.content.map((c) => c.text ?? '').join('\n');
}

const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
const [scenario, json] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const stopAfter = Number(flags.find((f) => f.startsWith('--stop-after='))?.split('=')[1] ?? 0);
if (!scenario) { console.log('usage: node scripts/blueprint-try.js <scenario> [json arguments] [--stop-after=seconds] [--log]'); process.exit(1); }

await request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'blueprint-try.js', version: '0' }, capabilities: { experimental: { mcpl: { version: '0.5' } } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
await request('featureSets/update', { effectiveCapabilities: ['tools', 'pushEvents'] });

const joined = await call('join');
console.log(joined.split('\n')[0]);
if (!/I am in the world/.test(joined)) { console.log(joined); child.stdin.end(); process.exit(1); }

const module = pathToFileURL(join(ROOT, 'scripts', 'blueprint-scenarios.js')).href;
const code = `const m = await import(${JSON.stringify(module)}); return m.start({ bot, body, goals, Vec3, sleep, log }, ${JSON.stringify(scenario)}, ${json ?? '{}'});`;
const t0 = Date.now();
const first = await call('run_js', { code, seconds: 100 });
console.log(first);

const ended = /Done: blueprint|Could not finish: blueprint|Stopped: blueprint|Not in the world/;
if (/started job/.test(first)) {
  let stopped = false;
  // A job with nothing to do has ended before its start was even reported.
  while (!ended.test(first)) {
    if (stopAfter && !stopped && Date.now() - t0 > stopAfter * 1000) {
      console.log(`\n--- stopping after ${stopAfter} s ---\n${await call('stop')}`);
      stopped = true;
    }
    const text = await call('wait', { seconds: stopAfter && !stopped ? 5 : 30 });
    if (!/^Nothing happened/.test(text)) console.log(text);
    if (ended.test(text) || stopped) break;
    if (Date.now() - t0 > 3_600_000) { console.log('--- an hour has passed; giving up waiting ---'); break; }
  }
  console.log(`\n(${Math.round((Date.now() - t0) / 1000)} s in all)`);
  console.log(await call('run_js', { code: `const m = await import(${JSON.stringify(module)}); return m.after({ bot, body, goals, Vec3, sleep, log }, ${JSON.stringify(scenario)});`, seconds: 60 }));
}

// --see={"toward":"x y z"} --out=file.png: a picture through the body's eyes at the end, to look at what was built.
const see = flags.find((f) => f.startsWith('--see='))?.slice(6);
const out = flags.find((f) => f.startsWith('--out='))?.slice(6);
if (see && out) {
  const res = await request('tools/call', { name: 'see', arguments: JSON.parse(see) });
  for (const c of res.content) {
    if (c.type === 'image') { writeFileSync(out, Buffer.from(c.data, 'base64')); console.log(`picture written to ${out}`); } else if (c.text) console.log(c.text);
  }
}

console.log(await call('leave'));
child.stdin.end();
setTimeout(() => process.exit(0), 1500);
