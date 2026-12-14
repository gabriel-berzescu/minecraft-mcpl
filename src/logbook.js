// The body's logbook: what it did and what happened to it, second by second, kept on disk so that
// afterwards I can read how a thing came about. The mind hears events and tool results; neither
// says where the feet were a moment before a fall, which block the walk had just set down, or what
// the planner had decided. On 2026-12-14 the body fell to its death in a cavern and nothing it had
// written said how. This is the record that would have.
//
// One file a day for each player name, one JSON object a line: { t, k, ... } with t the time and
// k the kind. scripts/logbook.js prints a stretch of it as a timeline.

import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const cell = (p) => [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];

export function clip(text, n) {
  const s = String(text ?? '');
  return s.length > n ? `${s.slice(0, n)}... (${s.length} characters in all)` : s;
}

const SECRET_KEY = /pass(word)?|secret|token/i;
const SECRET_COMMAND = /^\s*\/?(login|l|register|reg|changepassword|changepass|unregister)\b/i;

/** A tool's arguments as the logbook keeps them: long text cut, and nothing that is a password. */
export function redact(args) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(args)) {
    if (SECRET_KEY.test(key)) out[key] = '***';
    else if (typeof value === 'string') {
      const said = SECRET_COMMAND.exec(value);
      out[key] = said ? `${said[0].trim()} ***` : clip(value, key === 'code' ? 4000 : 500);
    } else out[key] = value;
  }
  return out;
}

/** Kinds that are written to disk at once: what comes after them may be the end of the process. */
const AT_ONCE = new Set(['death', 'left', 'kicked', 'error', 'opened']);

export class Logbook {
  /**
   * @param {object} o
   * @param {string|null} o.dir   the folder of logbooks; null keeps no logbook at all
   * @param {string} [o.name]     the player's name: each has a folder of its own
   * @param {number} [o.keepDays] days kept; older files are removed when the book is opened
   */
  constructor({ dir, name = 'body', keepDays = 14, now = () => Date.now(), flushMs = 1000 } = {}) {
    this.dir = dir ? join(dir, String(name).replace(/[^\w.-]/g, '_')) : null;
    this.keepDays = keepDays;
    this.now = now;
    this.flushMs = flushMs;
    this.lines = [];
    this.timer = null;
    this.broken = null;
    if (this.dir) {
      try { mkdirSync(this.dir, { recursive: true }); this.prune(); } catch (e) { this.broken = e.message; }
    }
  }

  get on() { return !!this.dir && !this.broken; }

  /** The file a line written now goes to. */
  fileAt(t = this.now()) { return this.dir ? join(this.dir, `${new Date(t).toISOString().slice(0, 10)}.jsonl`) : null; }

  write(kind, data = {}) {
    if (!this.on) return;
    const t = this.now();
    let line;
    try { line = JSON.stringify({ t: new Date(t).toISOString(), k: kind, ...data }); } catch { line = JSON.stringify({ t: new Date(t).toISOString(), k: kind, unwritable: true }); }
    this.lines.push([t, line]);
    if (AT_ONCE.has(kind) || this.lines.length >= 200) this.flush();
    else if (!this.timer && this.flushMs > 0) {
      this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.flushMs);
      this.timer.unref?.();
    }
  }

  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.on || !this.lines.length) return;
    const byFile = new Map();
    for (const [t, line] of this.lines) {
      const file = this.fileAt(t);
      byFile.set(file, `${byFile.get(file) ?? ''}${line}\n`);
    }
    this.lines = [];
    try { for (const [file, text] of byFile) appendFileSync(file, text); } catch (e) { this.broken = e.message; }
  }

  /** Removes the days older than keepDays. */
  prune() {
    if (!this.dir) return [];
    const oldest = new Date(this.now() - this.keepDays * 86_400_000).toISOString().slice(0, 10);
    const gone = [];
    for (const name of readdirSync(this.dir)) {
      const day = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1];
      if (day && day < oldest) { unlinkSync(join(this.dir, name)); gone.push(name); }
    }
    return gone;
  }

  close() { this.flush(); }
}

/**
 * Which of the body's moments are worth a line. Sampled four times a second, a walk would fill a
 * page a minute with nothing in it; a fall is over in a second and a half. So: a line when the
 * body has moved a step, risen or dropped, left or met the ground or the water, been hurt or
 * short of air, or changed what it is doing; and one every ten seconds regardless.
 */
export class Trace {
  constructor({ far = 1.5, high = 0.75, every = 10_000 } = {}) {
    this.far = far;
    this.high = high;
    this.every = every;
    this.last = null;
    this.lastAt = 0;
  }

  /**
   * @param {{p:number[], ground:boolean, water:boolean, lava:boolean, health:number, air:number, vy:number, job:string|null, riding:string|null, asleep:boolean}} s
   * @returns {object|null} what to write, or null when this moment says nothing new
   */
  step(s, now) {
    const l = this.last;
    const moved = !l || Math.hypot(s.p[0] - l.p[0], s.p[2] - l.p[2]) >= this.far || Math.abs(s.p[1] - l.p[1]) >= this.high;
    const turned = !l || s.ground !== l.ground || s.water !== l.water || s.lava !== l.lava || s.health !== l.health || s.air !== l.air
      || s.job !== l.job || s.riding !== l.riding || s.asleep !== l.asleep;
    if (!moved && !turned && now - this.lastAt < this.every) return null;
    const out = { p: s.p.map(r1), on: s.lava ? 'lava' : s.water ? 'water' : s.ground ? 'ground' : 'air', vy: r2(s.vy), h: r1(s.health), a: s.air };
    if (!l || s.job !== l.job) out.job = s.job;
    if (!l || s.riding !== l.riding) out.riding = s.riding;
    if (s.asleep) out.asleep = true;
    this.last = s;
    this.lastAt = now;
    return out;
  }
}

/** What the body carries, as one short line: pockets, what it wears, and the off hand. */
export function carried(bot) {
  const count = new Map();
  const slots = bot.inventory?.slots ?? [];
  const worn = [5, 6, 7, 8, 45].map((i) => slots[i]).filter(Boolean);
  for (const item of [...(bot.inventory?.items?.() ?? []), ...worn]) count.set(item.name, (count.get(item.name) ?? 0) + item.count);
  return [...count].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(', ');
}

function goalText(goal) {
  if (!goal) return 'none';
  const at = ['x', 'y', 'z'].filter((k) => typeof goal[k] === 'number').map((k) => Math.round(goal[k])).join(' ');
  const who = goal.entity?.username ?? goal.entity?.name;
  return [goal.constructor?.name ?? 'goal', at, who ? `(${who})` : ''].filter(Boolean).join(' ');
}

/** A planned path in a line: how long, how much it builds and breaks, how high and low it goes. */
function pathText(r) {
  const path = r.path ?? [];
  const ys = path.map((n) => n.y);
  return {
    status: r.status,
    steps: path.length,
    place: path.reduce((n, m) => n + (m.toPlace?.length ?? 0), 0),
    dig: path.reduce((n, m) => n + (m.toBreak?.length ?? 0), 0),
    leaps: path.filter((m) => m.parkour).length,
    ...(ys.length ? { y: [Math.min(...ys), Math.max(...ys)] } : {}),
    thought: Math.round(r.time ?? 0),
  };
}

/**
 * Keeps the logbook of one bot: where it is, what it digs and sets down, what its walk plans,
 * what the server says, and at a death what it carried. Returns { sample, detach }.
 * @param {object} bot   a mineflayer bot
 * @param {Logbook} book
 * @param {{ job?: () => string|null, every?: number }} [o]  every: milliseconds between samples; 0 leaves the sampling to the caller
 */
export function attach(bot, book, { job = () => null, every = 250 } = {}) {
  if (!book?.on) return { sample() {}, detach() {} };
  const trace = new Trace();
  let pockets = '';
  let pocketsAt = 0;
  let lastPath = { status: null, at: 0 };
  const off = [];
  const listen = (name, fn) => {
    const safe = (...a) => { try { fn(...a); } catch { /* the logbook never gets in the body's way */ } };
    bot.on(name, safe);
    off.push(() => bot.removeListener(name, safe));
  };

  const sample = (now = Date.now()) => {
    const e = bot.entity;
    if (!e?.position) return;
    const alive = (bot.health ?? 20) > 0;
    if (alive && now - pocketsAt >= 5000) { pockets = carried(bot); pocketsAt = now; }
    const riding = bot.vehicle ? (bot.vehicle.name ?? 'vehicle') : null;
    const out = trace.step({
      p: [e.position.x, e.position.y, e.position.z],
      ground: !!e.onGround, water: !!e.isInWater, lava: !!e.isInLava,
      health: bot.health ?? 20, air: bot.oxygenLevel ?? 20, vy: e.velocity?.y ?? 0,
      job: job(), riding, asleep: !!bot.isSleeping,
    }, now);
    if (out) book.write('at', out);
  };

  // What the hands do. The walk digs and builds through these same two calls, so its work is here too.
  // A bot gets its hands a moment after it is made, so this is tried now and again when it comes into the world.
  let handsOn = false;
  const hands = () => {
    if (handsOn || typeof bot.dig !== 'function' || typeof bot._genericPlace !== 'function') return;
    handsOn = true;
    const dig = bot.dig;
    bot.dig = async function (block, ...rest) {
      const what = { name: block?.name, p: block?.position ? cell(block.position) : undefined };
      try {
        const done = await dig.call(this, block, ...rest);
        book.write('dug', what);
        return done;
      } catch (err) {
        book.write('dig stopped', { ...what, why: clip(err?.message ?? err, 120) });
        throw err;
      }
    };
    // Setting a block down has two layers. placeBlock asks and then waits for the server to show the
    // block: the walk and the hands of the body go through it, and only its answer says the block is
    // there. The builder calls the layer beneath, which only sends the request, and checks the world
    // itself afterwards.
    const spot = (ref, face) => (ref?.position && face ? cell({ x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z }) : undefined);
    let asking = 0;
    const placeBlock = bot.placeBlock;
    if (typeof placeBlock === 'function') {
      bot.placeBlock = async function (ref, face, ...rest) {
        const what = { item: bot.heldItem?.name, p: spot(ref, face) };
        asking++;
        try {
          const done = await placeBlock.call(this, ref, face, ...rest);
          book.write('placed', what);
          return done;
        } catch (err) {
          book.write('place failed', { ...what, why: clip(err?.message ?? err, 120) });
          throw err;
        } finally {
          asking--;
        }
      };
    }
    const place = bot._genericPlace;
    bot._genericPlace = async function (ref, face, ...rest) {
      if (asking) return place.call(this, ref, face, ...rest);
      const what = { item: bot.heldItem?.name, p: spot(ref, face), sent: true };
      try {
        const done = await place.call(this, ref, face, ...rest);
        book.write('placed', what);
        return done;
      } catch (err) {
        book.write('place failed', { ...what, why: clip(err?.message ?? err, 120) });
        throw err;
      }
    };
    off.push(() => { bot.dig = dig; bot._genericPlace = place; if (typeof placeBlock === 'function') bot.placeBlock = placeBlock; });
  };
  hands();
  listen('spawn', hands);
  listen('login', hands);

  // What the walk decides.
  listen('goal_updated', (goal) => book.write('goal', { goal: goalText(goal) }));
  listen('path_update', (r) => {
    const now = Date.now();
    // While it thinks, the planner reports the same unfinished path many times a second.
    if (r.status === lastPath.status && now - lastPath.at < 2000) return;
    lastPath = { status: r.status, at: now };
    book.write('path', pathText(r));
  });
  let lastReset = { why: null, at: 0, more: 0 };
  listen('path_reset', (why) => {
    const now = Date.now();
    // A block that will not go down resets the path many times a second: once, and then how many more.
    if (String(why) === lastReset.why && now - lastReset.at < 2000) { lastReset.more++; return; }
    book.write('path reset', { why: String(why), ...(String(why) === lastReset.why && lastReset.more ? { more: lastReset.more } : {}) });
    lastReset = { why: String(why), at: now, more: 0 };
  });
  listen('goal_reached', () => book.write('goal reached'));

  // What happens to the body.
  listen('forcedMove', () => { const p = bot.entity?.position; if (p) book.write('put', { p: [p.x, p.y, p.z].map(r1) }); });
  let held;
  listen('heldItemChanged', (item) => {
    const name = item?.name ?? null;
    if (name === held) return;
    held = name;
    book.write('held', { item: name });
  });
  listen('messagestr', (text) => book.write('heard', { text: clip(text, 300) }));
  listen('spawn', () => { const p = bot.entity?.position; book.write('spawn', { ...(p ? { p: [p.x, p.y, p.z].map(r1) } : {}), in: bot.game?.dimension }); });
  listen('death', () => {
    const p = bot.entity?.position;
    book.write('death', { ...(p ? { p: [p.x, p.y, p.z].map(r1) } : {}), job: job(), carried: pockets });
  });
  listen('kicked', (reason) => book.write('kicked', { why: clip(typeof reason === 'string' ? reason : JSON.stringify(reason), 300) }));

  const timer = every > 0 ? setInterval(() => { try { sample(); } catch { /* not in the world */ } }, every) : null;
  timer?.unref?.();
  return {
    sample,
    detach() {
      if (timer) clearInterval(timer);
      for (const undo of off.splice(0)) { try { undo(); } catch { /* the bot is gone */ } }
    },
  };
}

// ---------------------------------------------------------------- reading

/** The lines of a logbook file as objects, each with ms, its time as a number. A torn last line is left out. */
export function parse(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try { const rec = JSON.parse(line); rec.ms = Date.parse(rec.t); if (!Number.isNaN(rec.ms)) out.push(rec); } catch { /* torn */ }
  }
  return out;
}

/** "90s", "5m", "2h" or a bare number of seconds, as milliseconds. */
export function span(text) {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/.exec(String(text).trim());
  if (!m) return null;
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? 's'];
}

/**
 * A stretch of the logbook.
 *   last: the final so many milliseconds of what is written.
 *   death: the two minutes before the nth death from the end (1 is the latest) and a quarter of a minute after.
 *   from, to: between two times (milliseconds).
 *   kinds, without: only these kinds, or all but these.
 */
export function select(records, { last, death, from, to, kinds, without, before = 120_000, after = 15_000 } = {}) {
  let a = -Infinity;
  let b = Infinity;
  if (death) {
    const deaths = records.filter((r) => r.k === 'death');
    const one = deaths[deaths.length - death];
    if (!one) return [];
    a = one.ms - before;
    b = one.ms + after;
  } else if (from != null || to != null) {
    a = from ?? a;
    b = to ?? b;
  } else if (last != null && records.length) {
    a = records[records.length - 1].ms - last;
  }
  return records.filter((r) => r.ms >= a && r.ms <= b && (!kinds || kinds.includes(r.k)) && (!without || !without.includes(r.k)));
}

const xyz = (p) => (Array.isArray(p) ? p.join(' ') : '?');

function say(r) {
  switch (r.k) {
    case 'at': return `at ${xyz(r.p)}  ${r.on}${r.vy ? `  vy ${r.vy}` : ''}${r.h < 20 ? `  health ${r.h}` : ''}${r.a < 20 ? `  air ${r.a}` : ''}${r.riding ? `  in a ${r.riding}` : ''}${r.asleep ? '  asleep' : ''}${'job' in r ? `  [${r.job ?? 'nothing going on'}]` : ''}`;
    case 'call': return `> ${r.tool} ${JSON.stringify(r.args ?? {})}`;
    case 'result': return `< ${r.tool} (${(r.ms_taken / 1000).toFixed(1)} s)${r.error ? ' ERROR' : ''}: ${r.text}`;
    case 'job': return `job: ${r.label}${r.dig ? ' (may dig)' : ''}${r.build ? ' (may build)' : ''}${r.habit ? ' (a habit)' : ''}`;
    case 'event': return String(r.text).startsWith(`[${r.kind}]`) ? `! ${r.text}` : `! [${r.kind}] ${r.text}`;
    case 'heard': return `" ${r.text}`;
    case 'dug': return `dug ${r.name} at ${xyz(r.p)}`;
    case 'dig stopped': return `dig stopped: ${r.name} at ${xyz(r.p)} (${r.why})`;
    case 'placed': return r.sent ? `set down ${r.item ?? 'a block'} at ${xyz(r.p)} (asked of the server; the builder checks it afterwards)` : `placed ${r.item ?? 'a block'} at ${xyz(r.p)}`;
    case 'place failed': return `place failed: ${r.item ?? 'a block'} at ${xyz(r.p)} (${r.why})`;
    case 'goal': return `goal: ${r.goal}`;
    case 'goal reached': return 'goal reached';
    case 'path': return `path ${r.status}: ${r.steps} steps, ${r.place} to place, ${r.dig} to dig, ${r.leaps} leaps${r.y ? `, y ${r.y[0]}..${r.y[1]}` : ''} (thought ${r.thought} ms)`;
    case 'path reset': return `path reset: ${r.why}${r.more ? ` (${r.more} more times since the last line)` : ''}`;
    case 'put': return `the server put me at ${xyz(r.p)}`;
    case 'held': return `holding ${r.item ?? 'nothing'}`;
    case 'spawn': return `spawn at ${xyz(r.p)}${r.in ? ` in ${r.in}` : ''}`;
    case 'death': return `DEATH at ${xyz(r.p)}${r.job ? ` during: ${r.job}` : ''}. Carried: ${r.carried || 'nothing'}`;
    case 'note': return `note: ${r.text}`;
    default: {
      const { t: _t, k: _k, ms: _ms, ...rest } = r;
      const more = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : '';
      return `${r.k}${more}`;
    }
  }
}

/** Records as lines a person can read: the time of day to a tenth of a second, then what happened. */
export function timeline(records, { timeZone } = {}) {
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) });
  return records.map((r) => `${clock.format(r.ms)}.${Math.floor((r.ms % 1000) / 100)}  ${say(r)}`).join('\n');
}
