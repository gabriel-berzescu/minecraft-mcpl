// A stand-in host for trying the server without Claude Code: spawns it over
// stdio, does the MCPL handshake, runs the tool calls given on the command
// line, and prints results and pushes.
//
//   node scripts/try.js join "look {\"map\":true}" "say {\"text\":\"hi\"}" "wait {\"seconds\":5}" leave
//
// Each argument is a tool name, optionally followed by a JSON object.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(process.execPath, [join(ROOT, 'src', 'index.js'), '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'] });
child.stderr.on('data', (d) => process.stderr.write(`  | ${String(d).trimEnd().replace(/\n/g, '\n  | ')}\n`));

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
  try { msg = JSON.parse(line); } catch { console.log('NOT JSON ON STDOUT:', line); return; }
  if (msg.method && msg.id !== undefined) {
    if (msg.method === 'push/event') {
      console.log(`\n<<< PUSH ${JSON.stringify(msg.params.tags)}\n${msg.params.payload.content.map((c) => c.text).join('\n')}\n`);
      send({ jsonrpc: '2.0', id: msg.id, result: { accepted: true } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by try.js' } });
    }
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
  else p.resolve(msg.result);
});

const plain = process.argv.includes('--plain-mcp');
const calls = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const init = await request('initialize', {
  protocolVersion: '2024-11-05',
  clientInfo: { name: 'try.js', version: '0' },
  capabilities: plain ? {} : { experimental: { mcpl: { version: '0.5' } } },
});
console.log('initialize:', JSON.stringify(init.capabilities));
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
if (!plain) {
  const receipt = await request('featureSets/update', { effectiveCapabilities: ['tools', 'pushEvents'] });
  console.log('policy receipt:', JSON.stringify(receipt));
}
const list = await request('tools/list', {});
console.log(`tools (${list.tools.length}): ${list.tools.map((t) => t.name).join(', ')}`);

for (const call of calls) {
  const space = call.indexOf(' ');
  const name = space < 0 ? call : call.slice(0, space);
  let args = {};
  if (space >= 0) {
    try { args = JSON.parse(call.slice(space + 1)); } catch (e) { console.log(`bad JSON for ${name}: ${e.message}`); continue; }
  }
  if (name === 'pause') { await new Promise((r) => setTimeout(r, (args.seconds ?? 1) * 1000)); continue; }
  const started = Date.now();
  try {
    const res = await request('tools/call', { name, arguments: args });
    console.log(`\n>>> ${name} ${JSON.stringify(args)}  (${Date.now() - started} ms)${res.isError ? '  ERROR' : ''}`);
    console.log(res.content.map((c) => c.text).join('\n'));
  } catch (e) {
    console.log(`\n>>> ${name} failed at the protocol level: ${e.message}`);
  }
}

child.stdin.end();
setTimeout(() => process.exit(0), 1500);
