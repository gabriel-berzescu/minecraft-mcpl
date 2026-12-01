// Console commands for the local rehearsal server only (a server that is yours):
//   node scripts/rcon.js "whitelist add Anthropologos" "time set day"
// Reads the port's password from local-server/rcon-password.txt.

import net from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const password = readFileSync(join(ROOT, 'local-server', 'rcon-password.txt'), 'utf8').trim();
const port = Number(process.env.RCON_PORT ?? 25575);

function packet(id, type, body) {
  const b = Buffer.from(body, 'utf8');
  const buf = Buffer.alloc(14 + b.length);
  buf.writeInt32LE(10 + b.length, 0);
  buf.writeInt32LE(id, 4);
  buf.writeInt32LE(type, 8);
  b.copy(buf, 12);
  return buf;
}

const sock = net.connect(port, '127.0.0.1');
let buffer = Buffer.alloc(0);
const waiting = [];
sock.on('data', (d) => {
  buffer = Buffer.concat([buffer, d]);
  while (buffer.length >= 4) {
    const len = buffer.readInt32LE(0);
    if (buffer.length < 4 + len) break;
    const id = buffer.readInt32LE(4);
    const body = buffer.toString('utf8', 12, 4 + len - 2);
    buffer = buffer.subarray(4 + len);
    waiting.shift()?.({ id, body });
  }
});
sock.on('error', (e) => { console.error(`rcon: ${e.message} (is the local server running?)`); process.exit(1); });
const exchange = (id, type, body) => new Promise((resolve) => { waiting.push(resolve); sock.write(packet(id, type, body)); });

await new Promise((r) => sock.once('connect', r));
const auth = await exchange(1, 3, password);
if (auth.id === -1) { console.error('rcon: wrong password'); process.exit(1); }
let id = 2;
for (const cmd of process.argv.slice(2)) {
  const res = await exchange(id++, 2, cmd);
  console.log(`> ${cmd}\n${res.body.replace(/§./g, '') || '(no output)'}`);
}
sock.end();
