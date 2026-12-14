// Reads the body's logbook (src/logbook.js) as a timeline.
//
//   node scripts/logbook.js                 the last two minutes that were written
//   node scripts/logbook.js --last 10m      the last ten minutes (90s, 5m, 2h)
//   node scripts/logbook.js --death         the two minutes before my latest death, and what I carried
//   node scripts/logbook.js --death 2       the death before that one
//   node scripts/logbook.js --from 17:20 --to 17:22:30     between two times of day (this computer's clock)
//   node scripts/logbook.js --only at,placed,dug           only these kinds of line
//   node scripts/logbook.js --without at                   everything but where I was
//   node scripts/logbook.js --name Alex     another player's logbook (default: the name in the config)
//   node scripts/logbook.js --day 2026-12-14               that day's file (default: the newest, and the one before it)
//   node scripts/logbook.js --raw           the JSON lines as they are
//   node scripts/logbook.js --where         only say where the files are

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parse, select, span, timeline } from '../src/logbook.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => { const i = argv.indexOf(`--${name}`); const v = i >= 0 ? argv[i + 1] : undefined; return v && !v.startsWith('--') ? v : undefined; };

function configuredName() {
  const path = process.env.MINECRAFT_MCPL_CONFIG ?? join(ROOT, 'config.local.json');
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')).username ?? 'Anthropologos'; } catch { return 'Anthropologos'; }
}

const base = process.env.MINECRAFT_MCPL_LOGBOOK ?? join(ROOT, 'local', 'logbook');
const dir = join(base, String(value('name') ?? configuredName()).replace(/[^\w.-]/g, '_'));
if (!existsSync(dir)) { console.log(`No logbook yet at ${dir}.`); process.exit(0); }
const days = readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
if (flag('where')) { console.log(`${dir}\n${days.join('\n')}`); process.exit(0); }
if (!days.length) { console.log(`The logbook at ${dir} has no pages yet.`); process.exit(0); }

const day = value('day');
const files = day ? days.filter((n) => n.startsWith(day)) : days.slice(-2);
const records = files.flatMap((n) => parse(readFileSync(join(dir, n), 'utf8')));
if (!records.length) { console.log('Nothing is written there.'); process.exit(0); }

/** A time of day on the last written day, by this computer's clock. */
function timeOfDay(text) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text ?? '');
  if (!m) return undefined;
  const d = new Date(records[records.length - 1].ms);
  d.setHours(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), 0);
  return d.getTime();
}

const list = (name) => value(name)?.split(',').map((s) => s.trim().replace(/_/g, ' ')).filter(Boolean);
const from = timeOfDay(value('from'));
const to = timeOfDay(value('to'));
const chosen = select(records, {
  ...(flag('death') ? { death: Number(value('death') ?? 1) } : from != null || to != null ? { from, to: to != null ? to + 999 : undefined } : { last: span(value('last') ?? '2m') ?? 120_000 }),
  kinds: list('only'),
  without: list('without'),
});
if (!chosen.length) { console.log(flag('death') ? 'No such death in the logbook.' : 'Nothing in that stretch.'); process.exit(0); }
console.log(flag('raw') ? chosen.map(({ ms: _ms, ...r }) => JSON.stringify(r)).join('\n') : timeline(chosen));
