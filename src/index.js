#!/usr/bin/env node
// minecraft-mcpl: a Minecraft Java player body for a Claude session.
import './quiet.js';
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { EventLog, formatEvents } from './events.js';
import { McplFace, stdioConnection } from './mcpl.js';
import { Body } from './body.js';
import { buildTools } from './tools.js';
import { Logbook, clip } from './logbook.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = process.env.MINECRAFT_MCPL_CONFIG ?? join(ROOT, 'config.local.json');
const BELL_PATH = process.env.MINECRAFT_MCPL_BELL ?? join(ROOT, 'bell.local.jsonl');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
// The logbook of what the body did, a file a day under local/ (never in git). MINECRAFT_MCPL_LOGBOOK names
// another folder, or "off"; so does "logbook": false in the config.
const LOGBOOK_DIR = process.env.MINECRAFT_MCPL_LOGBOOK ?? join(ROOT, 'local', 'logbook');

const DEFAULTS = {
  host: '127.0.0.1',
  port: 25566,
  username: 'Anthropologos',
  version: '1.21.11',
  aliases: ['claude'],
  defend: true,
  leaveWhenAloneMinutes: 5,
  pushAfterSeconds: 5,
  logbook: true,
  logbookDays: 14,
};

let book = null;
function log(...a) {
  console.error('[minecraft-mcpl]', ...a);
  book?.write('note', { text: clip(a.map(String).join(' '), 400) });
}

function readConfigFile() {
  if (!existsSync(CONFIG_PATH)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    log(`config at ${CONFIG_PATH} is not readable JSON (${e.message}); using defaults`);
    return {};
  }
}

const config = { ...DEFAULTS, ...readConfigFile() };

function savePassword(password) {
  try {
    const current = readConfigFile();
    writeFileSync(CONFIG_PATH, `${JSON.stringify({ ...current, loginPassword: password }, null, 2)}\n`);
    log('saved a new login password to the local config');
  } catch (e) {
    log('could not save the login password:', e.message);
  }
}

book = new Logbook({ dir: config.logbook === false || /^(off|0|false)?$/i.test(LOGBOOK_DIR) ? null : LOGBOOK_DIR, name: config.username, keepDays: config.logbookDays });
if (book.broken) console.error('[minecraft-mcpl]', 'no logbook:', book.broken);
book.write('opened', { name: config.username, server: `${config.host}:${config.port}`, version: VERSION });

const events = new EventLog();
// Everything the mind is told goes into the logbook too, at the moment it happened.
events.onEvent((ev) => book.write('event', { kind: ev.kind, text: ev.text }));
const body = new Body({ config, events, log, savePassword, book });
let face = null;
const tools = buildTools({ body, events, getFace: () => face, config, book });
face = new McplFace({ name: 'minecraft-mcpl', version: VERSION, tools: tools.definitions, onCall: tools.call, log });

// SPEC 21.7's attention tags, so a host's wake policy can tell these apart:
// alert (needs me now), turn (someone waits on me), done (an action ended).
const ALERT = new Set(['death', 'hurt', 'disconnected', 'alone', 'login']);
const TURN = new Set(['chat', 'whisper', 'player']);
function attentionTag(pending) {
  const waking = pending.filter((e) => e.wake);
  if (waking.some((e) => ALERT.has(e.kind))) return 'surface:alert';
  if (waking.some((e) => TURN.has(e.kind))) return 'surface:turn';
  if (waking.length) return 'surface:done';
  return 'surface:update';
}

// When something worth waking for happens and nobody reads it for a while,
// the mind is away: push it. A pending `wait` or the next tool result gets
// it first when the mind is present.
let pushTimer = null;
let lastPush = 0;
events.onEvent((ev) => {
  if (!ev.ring || pushTimer) return;
  const delay = Math.max(config.pushAfterSeconds * 1000, 20_000 - (Date.now() - lastPush));
  pushTimer = setTimeout(async () => {
    pushTimer = null;
    const pending = events.unseen().filter((e) => !e.pushed);
    if (!pending.some((e) => e.ring)) return;
    const text = `In Minecraft (${body.inWorld ? `I am in the world at ${body.server}` : 'I am out of the world'}):\n${formatEvents(pending)}`;
    const tag = attentionTag(pending);
    // Two ways out of the body, for a mind that is away. The bell is a line
    // in a file that scripts/bell.js waits for: a host that runs it as a
    // background command is woken when it exits, with no protocol support
    // needed. The push is MCPL's own lane, for hosts that surface it.
    const rung = ringBell(text, tag);
    const result = await face.push(text, { kind: 'world', tags: [tag] });
    lastPush = Date.now();
    if (rung || result.delivered) for (const e of pending) e.pushed = true;
    if (!result.delivered) log('not pushed:', result.reason);
  }, delay);
});

// A line in the bell's file means: this has not been read. So the file is emptied whenever the
// mind reads, and when a new body starts (the old one's unread news went with it). A bell that
// is hung up a moment after something happened then finds the line waiting and rings at once.
// Before, the bell listened only for lines written after it was hung up, and someone who came
// in during the few seconds between a reading and the hanging up was never announced.
function clearBell() {
  try {
    if (existsSync(BELL_PATH) && readFileSync(BELL_PATH, 'utf8').length) writeFileSync(BELL_PATH, '');
  } catch (e) {
    log('the bell was not cleared:', e.message);
  }
}
clearBell();
events.onTake(clearBell);

function ringBell(text, tag) {
  try {
    appendFileSync(BELL_PATH, `${JSON.stringify({ t: new Date().toISOString(), tag, text })}\n`);
    return true;
  } catch (e) {
    log('the bell did not ring:', e.message);
    return false;
  }
}

async function shutdown(why) {
  log('shutting down:', why);
  try { await body.leave(); } catch { /* already out */ }
  book.close();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => log('uncaught:', e?.stack ?? e));
process.on('unhandledRejection', (e) => log('unhandled rejection:', e?.stack ?? e));

log(`starting; server ${config.host}:${config.port}, name ${config.username}, version ${config.version}`);
await face.serve(stdioConnection());
await shutdown('the host closed the connection');
