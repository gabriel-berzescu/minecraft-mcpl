// The bell: wait until the body has something to say to a mind that is away,
// print it, and exit.
//
// Run it as a background command before ending a turn:
//   node scripts/bell.js            (waits up to 60 minutes)
//   node scripts/bell.js 15         (waits up to 15 minutes)
// A host that tells its agent when a background command finishes (Claude Code
// does) is woken by the exit, and the printed lines say why. It needs no
// protocol support: the body appends a line to bell.local.jsonl whenever a
// waking event has gone unread for a few seconds, and empties the file
// whenever the mind reads. So a line in the file is something unread: this
// script rings for what is there when it starts, or else waits for the next
// line.

import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const path = process.env.MINECRAFT_MCPL_BELL ?? join(ROOT, 'bell.local.jsonl');
const minutes = Number(process.argv[2] ?? 60);
const deadline = Date.now() + (Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60_000;
const size = () => (existsSync(path) ? statSync(path).size : 0);

let from = 0;
const timer = setInterval(() => {
  const now = size();
  if (now < from) from = 0; // the file was cleared: start over
  if (now > from) {
    const buf = Buffer.alloc(now - from);
    const fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    if (!lines.length) { from = now; return; }
    clearInterval(timer);
    for (const line of lines) {
      try {
        const { tag, text } = JSON.parse(line);
        console.log(`[the bell rang: ${tag}]\n${text}`);
      } catch {
        console.log(line);
      }
    }
    process.exit(0);
  }
  if (Date.now() > deadline) {
    clearInterval(timer);
    console.log(`[the bell did not ring in ${minutes} minutes]`);
    process.exit(0);
  }
}, 400);
