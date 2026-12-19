// The body: a Minecraft Java player. Reflexes live here and run without the
// mind (eating, fighting back, looking at whoever speaks). Everything else is
// an action the mind asks for. Long actions are jobs: they run in the
// background and report through the event log when they end.

import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import vec3Pkg from 'vec3';
import nbt from 'prismarine-nbt';
import { mkdirSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { whereFrom, xyz, clock, isHostile } from './look.js';
import { mayStrike, outmatched, settlePassengers, skinSource, deckUnder, staleAfterClose, endEveryTick, entityClick, raining, chooseLeap, nearGoal, notPastGoal, keepOwnAir, lavaCost, askingHand, ghostSuspects, PutBacks, LEAP_HAZARDS, giftReport, tossPitch } from './reflexes.js';
import { Maps } from './maps.js';
import { Locator, fixFrom, toward, tellFix } from './locator.js';
import { Logbook, attach } from './logbook.js';

const { pathfinder, Movements, goals } = pathfinderPkg;
// Where other players' skins are kept for the eyes (not in git), and the project's own.
const SKINS_LOCAL = fileURLToPath(new URL('../local/skins/', import.meta.url));
const SKINS_OWN = fileURLToPath(new URL('../skins/', import.meta.url));
const Vec3 = vec3Pkg.Vec3 ?? vec3Pkg;
// What the body opens by hand, steps through and closes behind itself.
const DOORWAY = /_door$|_fence_gate$/;
const HELM_STEP = 0.4; // blocks the helm moves the boat each tick
const TALL = /_fence$|_wall$|_fence_gate$/; // a block and a half high: nothing my legs step onto

export { goals, Vec3 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Water by another name: in the shallows the block at the surface is the plant that grows in
// it. A helm that took sea grass for land went round in circles in every shallow bay.
const WET = new Set(['water', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']);
const isWater = (name) => WET.has(name);
const AIRS = new Set(['air', 'cave_air', 'void_air']);

/** True as soon as the condition holds, false after ms. */
async function until(condition, ms) {
  const end = Date.now() + ms;
  for (;;) {
    if (condition()) return true;
    if (Date.now() >= end) return false;
    await sleep(50);
  }
}

const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew', 'golden_apple', 'enchanted_golden_apple', 'chorus_fruit']);
export const SCAFFOLD = ['dirt', 'cobblestone'];
export const NATURAL = /^(stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|clay|sand|red_sand|gravel|sandstone|red_sandstone|netherrack|basalt|blackstone|end_stone|snow|snow_block|ice|packed_ice|moss_block|dripstone_block|short_grass|tall_grass|fern|large_fern|dead_bush|vine)$|_leaves$|_ore$/;
export const REPLACEABLE = /^(air|cave_air|void_air|water|lava|short_grass|tall_grass|grass|fern|large_fern|snow|dead_bush|vine|seagrass|tall_seagrass|fire)$/;

/** Text out of whatever shape a server sends a chat component in (string, JSON, NBT). */
export function flattenText(x) {
  if (x == null) return '';
  if (typeof x === 'string') {
    const s = x.trim();
    if ((s.startsWith('{') || s.startsWith('[') || s.startsWith('"')) && s.length > 1) {
      try { return flattenText(JSON.parse(s)); } catch { /* plain text that looks like JSON */ }
    }
    return x;
  }
  if (typeof x === 'number' || typeof x === 'boolean') return String(x);
  if (Array.isArray(x)) return x.map(flattenText).join('');
  if (typeof x === 'object') {
    if (typeof x.toString === 'function' && x.toString !== Object.prototype.toString) {
      const s = x.toString();
      if (s && s !== '[object Object]') return s;
    }
    if ('type' in x && 'value' in x && Object.keys(x).length <= 3) return flattenText(x.value); // NBT tag
    let out = '';
    if (x.text != null) out += flattenText(x.text);
    else if (x[''] != null) out += flattenText(x['']);
    else if (x.translate != null) out += flattenText(x.translate) + (x.with ? ` ${flattenText(x.with)}` : '');
    if (x.extra != null) out += flattenText(x.extra);
    return out;
  }
  return '';
}

function explain(e) {
  const name = e?.name ?? '';
  const msg = String(e?.message ?? e ?? '');
  if (name === 'NoPath' || /no path/i.test(msg)) return 'I found no way to get there without digging or building.';
  if (name === 'Timeout' || /took to long|timeout/i.test(msg)) return 'Working out the path took too long; it may be too far or blocked.';
  if (name === 'GoalChanged' || name === 'PathStopped' || /goal was changed|path was stopped/i.test(msg)) return 'The walk was interrupted.';
  return msg;
}

export class Body {
  /**
   * @param {object} o
   * @param {object} o.config  host, port, username, version, aliases, loginPassword, defend, leaveWhenAloneMinutes
   * @param {import('./events.js').EventLog} o.events
   * @param {(...a:unknown[]) => void} o.log
   * @param {(password:string) => void} [o.savePassword]
   */
  constructor({ config, events, log, savePassword, book }) {
    this.config = config;
    this.events = events;
    this.log = log;
    this.book = book ?? new Logbook({ dir: null }); // without one, nothing is kept
    this.unbook = null;
    this.savePassword = savePassword ?? (() => {});
    this.bot = null;
    this.state = 'offline';
    this.server = null;
    this.job = null;
    this.jobSeq = 0;
    this.leaving = false;
    this.login = { asked: false, done: false, lastAnswer: 0, note: null };
    this.spawnedAt = 0;
    this.lastHealth = 20;
    this.lastHurtEvent = 0;
    this.lastFightEvent = 0;
    this.lastSwing = 0;
    this.lastGaze = 0;
    this.eating = false;
    this.busyHands = false;
    this.askingAround = false; // use-clicks out to learn what really stands around me (#askAround)
    this.dayPart = null;
    this.byHand = 0; // run_js calls under way: the mind is doing something by hand
    this.muteWhy = null; // why my side stopped sending, when it did
    this.aloneSince = null;
    this.dead = false;
    this.reflexTimer = null;
    this.lastKick = null;
    // For the habits: when the mind last had me do something, and how the habits themselves have fared.
    this.lastDid = Date.now();
    this.lastHabit = 0;
    this.bedTries = 0;
    this.rainTries = 0;
    // True while the mind sits in `wait`: nothing is being done, as opposed to the pause between two steps of something.
    this.waiting = false;
    // Who has hurt me, and when (entity id -> time); the last of them; and where I came into this dimension.
    this.provokedBy = new Map();
    this.lastAttacker = null;
    this.maps = new Maps(); // the map sheets the server has shown me, by number
    this.gifts = new Map(); // what I tossed to someone and still lies on the ground (entity id -> { item, to })
    this.locator = new Locator(); // where the server says the other players are (the locator bar)
    this.arrival = null;
    this.dimension = null;
    this.skinHashes = new Map();
  }

  get inWorld() { return this.state === 'in-world' && !!this.bot?.entity; }

  need() {
    if (!this.inWorld) throw new Error(this.state === 'connecting' ? 'I am still connecting.' : 'I am not in the world. Use join first.');
    return this.bot;
  }

  others() {
    const bot = this.bot;
    if (!bot?.players) return [];
    return Object.keys(bot.players).filter((n) => n !== bot.username);
  }

  // ---------------------------------------------------------------- joining

  async join({ host, port, username, version } = {}) {
    if (this.bot) throw new Error(`I am already ${this.state === 'in-world' ? `in the world at ${this.server}` : this.state}. Use leave first.`);
    const c = this.config;
    const opts = {
      host: host ?? c.host,
      port: Number(port ?? c.port),
      username: username ?? c.username,
      version: version ?? c.version,
      auth: 'offline',
      hideErrors: true,
      checkTimeoutInterval: 60_000,
    };
    this.server = `${opts.host}:${opts.port}`;
    this.state = 'connecting';
    this.leaving = false;
    this.lastKick = null;
    this.login = { asked: false, done: false, lastAnswer: 0, note: null };
    this.healthKnown = false;
    this.wasRaining = false; // a server says nothing of the weather on joining when it is fine
    const bot = mineflayer.createBot(opts);
    this.bot = bot;
    // Every move after the first is preceded by the end of a tick, as a real client's is (Paper 26.4).
    endEveryTick(bot._client, () => hasPacket(bot, 'tick_end'));
    bot.loadPlugin(pathfinder);
    // The air I am told about is mine alone (the library takes anyone's for it).
    keepOwnAir(bot);
    this.#wire(bot);
    // The logbook: where I am, what my hands and my walk do, what the server says (src/logbook.js).
    this.unbook = attach(bot, this.book, { job: () => this.job?.label ?? null }).detach;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('the server did not let me in within 45 s')), 45_000);
        const fail = (e) => { clearTimeout(timer); reject(e); };
        bot.once('spawn', () => { clearTimeout(timer); resolve(); });
        bot.once('kicked', (reason) => fail(new Error(`the server refused me: ${flattenText(reason)}`)));
        bot.once('error', (e) => fail(new Error(`could not connect to ${this.server}: ${e?.code ?? e?.message ?? e}`)));
        bot.once('end', (reason) => fail(new Error(`the connection closed before I was in (${this.lastKick ?? reason})`)));
      });
    } catch (e) {
      this.#drop(bot);
      throw e;
    }
    this.state = 'in-world';
    this.spawnedAt = Date.now();
    this.lastHealth = bot.health ?? 20;
    this.dead = false;
    this.aloneSince = null;
    // The real client's width is the 32-bit float 0.6, so its half is a hair
    // more than the 0.3 prismarine-physics uses. With 0.3 the body stops
    // 1.2e-8 inside any wall it touches, as the server sees it, and Paper
    // silently puts it back every tick: it can never climb out of water or
    // slide along a wall. Measured on Paper 1.21.11, 2026-12-01.
    if (bot.physics && bot.physics.playerHalfWidth === 0.3) bot.physics.playerHalfWidth = Math.fround(0.6) / 2;
    bot.pathfinder.setMovements(this.#movements());
    bot.pathfinder.thinkTimeout = 10_000;
    this.reflexTimer = setInterval(() => this.#reflexes(), 500);
    // A login plugin asks within a second or two of spawning. Wait for that
    // exchange to settle, or for silence that says there is no such plugin.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && this.bot === bot) {
      if (this.login.done) break;
      if (!this.login.asked && Date.now() - this.spawnedAt > 4000) break;
      await sleep(200);
    }
    if (this.bot !== bot) throw new Error(`I was dropped right after joining (${this.lastKick ?? 'connection closed'}).`);
    if (this.login.asked && !this.login.done) this.login.note = 'The login plugin asked for a password and has not confirmed mine yet.';
    return this.login;
  }

  async leave(message) {
    const bot = this.bot;
    if (!bot) return false;
    this.leaving = true;
    this.cancelJob();
    if (message && this.inWorld) {
      try { bot.chat(message); await sleep(400); } catch { /* going anyway */ }
    }
    try { bot.quit('leaving'); } catch { /* already gone */ }
    this.#drop(bot);
    return true;
  }

  #drop(bot) {
    if (this.reflexTimer) { clearInterval(this.reflexTimer); this.reflexTimer = null; }
    this.maps.clear(); // another world numbers its maps anew
    this.locator.clear();
    if (this.job) { this.job.cancelled = true; this.job = null; }
    if (this.unbook) { try { this.unbook(); } catch { /* nothing to undo */ } this.unbook = null; }
    if (bot) {
      this.book.write('left', this.lastKick ? { why: this.lastKick } : {});
      try { bot.removeAllListeners(); } catch { /* nothing to remove */ }
      try { bot.on('error', () => {}); } catch { /* keep late socket errors quiet */ }
      try { bot._client?.on?.('error', () => {}); } catch { /* same */ }
      try { bot.end?.(); } catch { /* already closed */ }
    }
    if (!bot || this.bot === bot) {
      this.bot = null;
      this.state = 'offline';
    }
  }

  // ---------------------------------------------------------------- wiring

  #wire(bot) {
    bot.on('error', (e) => {
      const text = String(e?.message ?? e);
      this.log('bot error:', text);
      // A packet that could not be written leaves the library's writer broken: I go on hearing
      // the server and it no longer hears me, until it gives me up thirty seconds later ("Timed
      // out"), and in between I believe I am acting. Better out at once, and told why.
      const writer = bot._client?.serializer;
      const mute = (/serializ/i.test(text) && !/deserializ/i.test(text)) || writer?.destroyed === true || writer?.writableEnded === true;
      if (mute && this.bot === bot && this.state === 'in-world' && !this.muteWhy) {
        this.muteWhy = text;
        // The library's own end() goes out through the broken writer and closes nothing.
        try { bot._client.socket?.destroy(); } catch { /* closing anyway */ }
        try { bot._client.end('could no longer send'); } catch { /* closing anyway */ }
      }
    });
    bot.on('kicked', (reason) => { this.lastKick = flattenText(reason); });
    bot.on('end', (reason) => {
      if (this.bot !== bot) return;
      const wasIn = this.state === 'in-world';
      const why = this.muteWhy
        ? `my side could no longer send to the server: ${this.muteWhy}`
        : this.lastKick ? `kicked: ${this.lastKick}` : String(reason ?? 'connection closed');
      this.muteWhy = null;
      this.#drop(bot);
      if (wasIn && !this.leaving) this.events.add('disconnected', `I am out of the world (${why}).`, { wake: true });
    });
    bot.on('resourcePack', () => { try { bot.acceptResourcePack(); } catch { /* optional */ } });
    bot._client.on('packet', (data, meta) => {
      if (meta.name !== 'show_dialog') return;
      try { this.#loginDialog(bot, data, meta.state); } catch (e) { this.log('login dialog:', e?.message ?? e); }
    });

    bot.on('chat', (username, message) => {
      if (!username || username === bot.username) return;
      this.#heard(bot, username, message, false);
    });
    bot.on('whisper', (username, message) => {
      if (!username || username === bot.username) return;
      this.#heard(bot, username, message, true);
    });
    bot.on('messagestr', (text, position, _json, sender) => {
      if (position === 'game_info') return;
      // A player's chat line arrives through 'chat' / 'whisper'. Here: what the
      // server itself says. Only that may trigger the login answer.
      const fromPlayer = position === 'chat' || (sender && sender !== '00000000-0000-0000-0000-000000000000');
      if (fromPlayer) return;
      this.#system(bot, String(text ?? ''));
    });

    // Who hurt me: the game says so with every blow (the id of the one behind it, plus one).
    bot._client.on('damage_event', (packet) => {
      try {
        if (!bot.entity || packet.entityId !== bot.entity.id) return;
        const by = packet.sourceCauseId > 0 ? bot.entities[packet.sourceCauseId - 1] : null;
        if (!by || by === bot.entity) return;
        const now = Date.now();
        this.provokedBy.set(by.id, now);
        if (this.provokedBy.size > 64) for (const [id, at] of this.provokedBy) if (now - at > 60_000) this.provokedBy.delete(id);
        this.lastAttacker = { id: by.id, name: by.username ?? by.name ?? 'something', player: by.type === 'player', at: now };
      } catch { /* a blow I cannot read is still a blow; the health reading tells of it */ }
    });
    // When a window closes, the library keeps an old item in my pockets if the new one differs
    // only in what it carries (a map with a new number). Set those right.
    bot.on('windowClose', (window) => {
      try {
        for (const { slot, item } of staleAfterClose(window, bot.inventory)) { item.slot = slot; bot.inventory.updateSlot(slot, item); }
      } catch { /* the pockets stay as the library left them */ }
    });
    // A boat broken under me (by a friend, when I went round in circles) is gone, but the library
    // goes on believing I sit in it, and then nothing that begins with a boat can begin.
    bot.on('entityGone', (entity) => {
      if (bot.vehicle && entity?.id === bot.vehicle.id) {
        bot.vehicle = null;
        bot.emit('dismount', entity);
      }
      this.gifts.delete(entity?.id);
    });
    // What I tossed to someone and they left lying: I hear who takes it in the end. If I walk
    // over it, it is mine again, and they wait for nothing.
    bot.on('playerCollect', (collector, collected) => {
      const gift = this.gifts.get(collected?.id);
      if (!gift) return;
      this.gifts.delete(collected.id);
      if (collector?.id === bot.entity?.id) this.events.add('gift', `I picked up again the ${gift.item} I had tossed to ${gift.to}: I walked over it before they took it.`);
      else this.events.add('gift', `${collector?.username ?? 'Someone'} took the ${gift.item} I had tossed to ${gift.to}.`);
    });
    // The locator bar: where the others are, also when I cannot see them. Another world, other marks.
    bot._client.on('tracked_waypoint', (packet) => {
      try { this.locator.apply(packet); } catch { /* a mark I cannot read is no mark */ }
    });
    bot._client.on('respawn', () => this.locator.clear());
    // Maps I carry: the server sends each sheet whole, then what changed on it.
    bot._client.on('map', (packet) => {
      try { this.maps.apply(packet); } catch { /* a sheet I cannot read stays as it was */ }
    });
    // Riders: the library never lets go of one who got out, and never moves one who is carried.
    bot._client.on('set_passengers', (packet) => {
      try { settlePassengers(bot.entities, packet.entityId, packet.passengers ?? []); } catch { /* keep going */ }
    });
    // A boat holds whoever stands on it. This runs after the library has moved me for this tick
    // and before it tells the server where I am.
    bot.on('physicsTick', () => {
      if (bot.vehicle || bot.entity.velocity.y > 0) return;
      const deck = deckUnder(bot.entities, bot.entity.position);
      if (deck === null) return;
      bot.entity.position.y = deck;
      bot.entity.velocity.y = 0;
      bot.entity.onGround = true;
    });
    bot.on('entityMoved', (vehicle) => {
      if (!vehicle?.passengers?.length) return;
      for (const rider of vehicle.passengers) {
        // My own place in a boat I steer is written by the steering itself.
        if (!rider?.position || (rider === bot.entity && vehicle.passengers[0] === bot.entity)) continue;
        rider.position.set(vehicle.position.x, vehicle.position.y, vehicle.position.z);
      }
    });
    // Skins, for the eyes: fetched once from the game's texture store when a player is first seen.
    const skin = (player) => { this.#fetchSkin(player).catch(() => {}); };
    bot.on('playerJoined', skin);
    bot.on('playerUpdated', skin);

    bot.on('playerJoined', (player) => {
      if (!player?.username || player.username === bot.username) return;
      if (this.state !== 'in-world' || Date.now() - this.spawnedAt < 3000) return;
      this.aloneSince = null;
      this.events.add('player', `${player.username} joined the game.`, { wake: !this.#quiet(player.username) });
    });
    bot.on('playerLeft', (player) => {
      if (!player?.username || player.username === bot.username) return;
      if (this.state !== 'in-world') return;
      const left = this.others().filter((n) => n !== player.username);
      this.events.add('player', `${player.username} left the game.${left.length ? '' : ' Nobody else is here now.'}`, { wake: left.length === 0 && !this.#quiet(player.username) });
    });

    bot.on('health', () => this.#health(bot));
    bot.on('death', () => {
      this.dead = true;
      const p = bot.entity?.position;
      this.cancelJob();
      this.events.add('death', `I died${p ? ` at ${xyz(p)}` : ''}. Whatever I carried is on the ground there for about five minutes${this.book.on ? '; what it was, and my last two minutes, are in the logbook (node scripts/logbook.js --death)' : ''}.`, { wake: true });
    });
    // Coming into another dimension: remember where, because that is also the way back out.
    bot.on('spawn', () => {
      const dimension = bot.game?.dimension ?? null;
      if (dimension !== this.dimension) {
        const p = bot.entity?.position;
        this.arrival = this.dimension !== null && p ? { dimension, x: p.x, y: p.y, z: p.z } : null;
        this.dimension = dimension;
        this.provokedBy.clear();
      }
    });
    bot.on('spawn', () => {
      if (!this.dead) return;
      this.dead = false;
      this.lastHealth = 20;
      const p = bot.entity?.position;
      this.events.add('respawn', `I am back${p ? ` at ${xyz(p)}` : ''}.`);
    });
    bot.on('time', () => {
      const t = bot.time?.timeOfDay;
      if (t == null) return;
      const part = /\((\w+)\)/.exec(clock(t))?.[1];
      if (part === this.dayPart) return;
      const first = this.dayPart === null;
      this.dayPart = part;
      if (first) return;
      if (part === 'dusk') this.events.add('time', 'The sun is setting.');
      else if (part === 'day') this.events.add('time', 'It is morning.');
    });
    // Rain is told by its level, every change of which the library reports. Its rain flag came
    // the wrong way round on Paper 26.4, and with real rain beginning I said "The rain stopped."
    bot.on('weatherUpdate', () => {
      const now = raining(bot);
      if (now === this.wasRaining) return;
      this.wasRaining = now;
      // What the weather is as I arrive is not news; it is noted all the same.
      if (this.state !== 'in-world' || Date.now() - this.spawnedAt < 5000) return;
      this.events.add('weather', now ? 'It started to rain.' : 'The rain stopped.');
    });
    // Morning ends a `wait`, but it is no reason to call a mind that is away.
    bot.on('wake', () => this.events.add('sleep', 'I woke up.', { wake: true, ring: false }));
  }

  /** Players whose comings, goings and ordinary chat are not worth waking for (config `quietPlayers`): test bodies, for one. */
  #quiet(username) {
    const list = this.config.quietPlayers;
    return Array.isArray(list) && list.some((n) => String(n).toLowerCase() === String(username).toLowerCase());
  }

  #heard(bot, username, message, whisper) {
    const text = String(message ?? '');
    const entity = bot.players?.[username]?.entity;
    const me = bot.entity?.position;
    const near = !!(entity && me && entity.position.distanceTo(me) <= 24);
    const names = [bot.username, ...(this.config.aliases ?? [])].filter(Boolean).map((n) => n.toLowerCase());
    const lower = text.toLowerCase();
    const mention = names.some((n) => lower.includes(n));
    // On a small server every line is for everyone: a friend calling from
    // thirty blocks away without saying my name still means me.
    const few = this.others().length <= Number(this.config.everyLineWakesUpTo ?? 5);
    const wake = whisper || mention || ((near || few) && !this.#quiet(username));
    const where = entity && me ? ` (${whereFrom(me, entity.position)})` : '';
    this.events.add(
      whisper ? 'whisper' : 'chat',
      whisper ? `${username} whispers to me: ${text}` : `<${username}> ${text}${near ? '' : where || ' (out of sight)'}`,
      { wake },
    );
    if (entity && near && !this.job && !this.busyHands) {
      bot.lookAt(entity.position.offset(0, entity.height ?? 1.62, 0)).catch(() => {});
      this.lastGaze = Date.now();
    }
  }

  #system(bot, text) {
    const t = text.trim();
    if (!t) return;
    if (this.#loginPlugin(bot, t)) return;
    if (/ (joined|left) the game$/.test(t)) return; // told through playerJoined / playerLeft
    this.events.add('server', `[server] ${t}`, { wake: false });
  }

  // The login plugin (AuthMe and its relatives) speaks in server messages.
  // Returns true when the message belonged to that exchange.
  #loginPlugin(bot, t) {
    const lower = t.toLowerCase();
    const now = Date.now();
    const okLogin = /(successful(ly)? (login|logged)|logged in|login successful|already logged in|session (login|reconnect))/i.test(t);
    const okRegister = /(successfully registered|registration (successful|complete)|registered successfully)/i.test(t);
    if (okLogin || okRegister) {
      this.login.asked = true;
      this.login.done = true;
      this.login.doneAt = now;
      if (okRegister) this.login.registered = true;
      this.login.note = this.login.registered ? 'Registered and logged in with the login plugin.' : 'Logged in with the login plugin.';
      return true;
    }
    // The plugin's greeting lines right after a login are not news.
    if (this.login.done) return now - (this.login.doneAt ?? 0) < 1500;
    const wantsRegister = lower.includes('/register');
    const wantsLogin = lower.includes('/login') || /\/l\s+<?password/i.test(t);
    if (!wantsRegister && !wantsLogin) {
      if (/wrong password|incorrect password/i.test(t)) {
        this.login.note = `The login plugin says my password is wrong: "${t}"`;
        this.events.add('login', this.login.note, { wake: true });
        return true;
      }
      return false;
    }
    this.login.asked = true;
    if (now - this.login.lastAnswer < 3000) return true;
    this.login.lastAnswer = now;
    const pw = this.#password();
    // Never logged, never put in an event: the password only goes to the server.
    try {
      if (wantsRegister && !wantsLogin) bot.chat(`/register ${pw} ${pw}`);
      else bot.chat(`/login ${pw}`);
    } catch (e) {
      this.log('login answer failed:', e?.message ?? e);
    }
    return true;
  }

  #password() {
    let pw = this.config.loginPassword;
    if (!pw) {
      pw = [...crypto.getRandomValues(new Uint8Array(18))].map((b) => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
      this.config.loginPassword = pw;
      this.savePassword(pw);
    }
    return pw;
  }

  // Newer AuthMe builds (6.x, Paper jar) can ask through a dialog form instead
  // of chat, and by default they do it before the player is let into the
  // world. A client answers a dialog with a custom_click_action packet.
  // Only AuthMe's own login and register forms are answered; any other
  // dialog is left alone.
  #loginDialog(bot, data, state) {
    const d = data?.dialog;
    const tag = d?.type === 'compound' ? d
      : d?.data?.type === 'compound' ? d.data
        : Object.values(d ?? {}).find((v) => v?.type === 'compound');
    if (!tag) return;
    const dialog = nbt.simplify(tag);
    const actions = dialog.actions ?? [dialog.action, dialog.yes, dialog.no].filter(Boolean);
    const ids = actions.map((a) => a?.action?.id).filter((x) => typeof x === 'string');
    const submit = ids.find((x) => /^authme:[a-z0-9_.-]*(login|register)\/submit$/.test(x));
    if (!submit) return;
    this.login.asked = true;
    const now = Date.now();
    if (now - this.login.lastAnswer < 3000) return;
    this.login.lastAnswer = now;
    const pw = this.#password();
    const values = {};
    for (const input of dialog.inputs ?? []) {
      if (typeof input?.key !== 'string') continue;
      values[input.key] = /^(password|confirm)/i.test(input.key) ? pw : '';
    }
    const packetId = clickActionId(bot, state);
    if (packetId == null) {
      this.login.note = 'The login plugin asked through a dialog, and I do not know how to answer one on this game version.';
      return;
    }
    // minecraft-protocol 1.68 encodes this packet wrongly, so it is written by hand:
    // packet id, the action's identifier, then a length-prefixed nameless NBT compound of strings.
    const idBytes = Buffer.from(submit, 'utf8');
    const payload = stringCompound(values);
    bot._client.writeRaw(Buffer.concat([varint(packetId), varint(idBytes.length), idBytes, varint(payload.length), payload]));
  }

  #health(bot) {
    const h = bot.health ?? 20;
    const now = Date.now();
    // The first reading after joining says how I arrived, not that I was hit.
    if (!this.healthKnown) { this.healthKnown = true; this.lastHealth = h; return; }
    if (h < this.lastHealth - 0.4 && h > 0) {
      const lost = this.lastHealth - h;
      const me = bot.entity.position;
      let attacker = null;
      for (const e of Object.values(bot.entities)) {
        if (e === bot.entity || !e.position || !isHostile(e)) continue;
        const d = e.position.distanceTo(me);
        if (d < 8 && (!attacker || d < attacker.d)) attacker = { name: e.name, d };
      }
      const serious = h <= 8 || lost >= 6;
      if (serious || now - this.lastHurtEvent > 6000) {
        this.lastHurtEvent = now;
        // Who did it, when the game said so; otherwise only who stands near, which is not the same thing.
        const by = this.lastAttacker && now - this.lastAttacker.at < 1500 ? this.lastAttacker : null;
        const who = by ? ` It was ${by.player ? by.name : `a ${by.name}`}${by.player ? ' (a player: most likely a swing that missed its mark)' : ''}.`
          : attacker ? ` A ${attacker.name} is ${attacker.d < 1.6 ? 'right next to me' : `${Math.round(attacker.d)} m away`}.` : '';
        this.events.add('hurt', `I was hurt: health ${Math.round(h)}/20.${who}`, { wake: h <= 10 || lost >= 6 });
      }
    }
    this.lastHealth = h;
  }

  // ---------------------------------------------------------------- reflexes

  #reflexes() {
    const bot = this.bot;
    if (!bot || !this.inWorld || this.dead) return;
    const now = Date.now();
    try {
      this.#breathe(bot, now);
      this.#defend(bot, now);
      this.#eatIfHungry(bot);
      this.#gaze(bot, now);
      this.#habits(bot, now);
      this.#aloneCheck(now);
    } catch (e) {
      this.log('reflex error:', e?.message ?? e);
    }
  }

  // ------------------------------------------------------------------ habits
  //
  // What a player does without thinking when nothing else is going on: go to
  // bed when night falls, and at once when someone else lies down (a night
  // only passes when everyone sleeps, and I will not be the one holding it
  // up while my mind is elsewhere); come in out of the rain. Habits need a
  // home (config `home`: bed, shelter, radius), never interrupt a job, and
  // never call the mind: it finds a line about them when it next looks.

  #habits(bot, now) {
    const home = this.config.home;
    if (!Array.isArray(home?.bed) || this.config.habits === false) return;
    if (this.job || this.busyHands || this.byHand > 0 || this.eating || bot.isSleeping || bot.vehicle) return;
    if (now - this.lastHabit < 20_000) return;
    const [bx, by, bz] = home.bed;
    const me = bot.entity.position;
    if (Math.hypot(me.x - bx, me.z - bz) > (home.radius ?? 64)) return; // away on a journey: no habits
    const idle = now - Math.max(this.lastDid, this.spawnedAt);

    const t = bot.time?.timeOfDay ?? 0;
    if (t >= 12542 && t < 23460) {
      // Pose 2 in a player's metadata is "sleeping".
      const othersAsleep = Object.values(bot.players).some((p) => p.entity && p.entity !== bot.entity && p.entity.metadata?.[6] === 2);
      // When someone lies down I follow at once, if the mind is only waiting. If it is between two
      // steps of something (a pause of ten seconds is nothing to it) the body must not walk off
      // to bed with a boat half boarded, which it did.
      if (this.bedTries < 3 && idle >= (othersAsleep ? (this.waiting ? 8_000 : 45_000) : 60_000)) {
        this.lastHabit = now;
        this.bedTries++;
        const why = othersAsleep ? 'Someone went to bed and I had nothing going on' : 'Night fell and I had nothing going on';
        try {
          this.sleepInBed(bx, by, bz, { habit: `${why}, so I went to bed` });
        } catch (e) {
          this.log('bed habit:', e?.message ?? e);
        }
        return;
      }
    } else {
      this.bedTries = 0;
    }

    if (!raining(bot)) { this.rainTries = 0; return; }
    if (!Array.isArray(home.shelter) || this.rainTries >= 3 || idle < 30_000 || !this.#underSky(bot)) return;
    this.lastHabit = now;
    this.rainTries++;
    const [sx, sy, sz] = home.shelter;
    this.startJob('come in out of the rain', async (job) => {
      await this.#walkTo(job, new goals.GoalBlock(sx, sy, sz), new Vec3(sx, sy, sz));
      return 'It rains and I had nothing going on, so I came indoors';
    }, { kind: 'walk', quiet: true });
  }

  /** Is there nothing over my head, all the way up? */
  #underSky(bot) {
    const p = bot.entity.position.floored();
    const top = (bot.game?.minY ?? -64) + (bot.game?.height ?? 384);
    for (let y = p.y + 2; y < top; y++) {
      const id = bot.world.getBlockStateId(new Vec3(p.x, y, p.z));
      if (id) return false;
    }
    return true;
  }

  // Under water with the air running out: swim up, whatever else is going on.
  #breathe(bot, now) {
    const air = bot.oxygenLevel ?? 20;
    const head = bot.blockAt(bot.entity.position.offset(0, 1.62, 0), false);
    const under = isWater(head?.name);
    if (this.surfacing && (!under || air >= 18)) this.surfacing = false;
    // A creative player cannot drown, though the air it is told about still runs down: laying
    // the foot of a pier twenty blocks under the sea is no reason to drop the pier.
    const drowning = bot.game?.gameMode !== 'creative';
    if (under && air <= 12 && !this.surfacing && drowning) {
      this.surfacing = true;
      if (now - (this.lastAirEvent ?? 0) > 20_000) {
        this.lastAirEvent = now;
        const dropped = this.job && this.job.kind === 'hands' ? this.cancelJob() : null;
        this.events.add('air', `I am under water and running out of air (${air}/20), so I am swimming up.${dropped ? ` I dropped: ${dropped.label}.` : ''}`, { wake: air <= 4 });
      }
    }
    // Standing still under water is never what I want: with nothing to do,
    // float. (Stopped in the middle of a crossing once, the body sank and
    // stood on the bottom until its air ran low.)
    const up = under && (this.surfacing || !this.job);
    if (up) {
      bot.setControlState('jump', true);
      this.heldUp = true;
    } else if (this.heldUp) {
      bot.setControlState('jump', false);
      this.heldUp = false;
    }
  }

  #hostilesWithin(bot, radius) {
    const me = bot.entity.position;
    const out = [];
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position || !isHostile(e)) continue;
      const d = e.position.distanceTo(me);
      if (d <= radius) out.push({ e, d });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  #weapon(bot) {
    return bot.inventory.items()
      .filter((it) => /_sword$|_axe$/.test(it.name))
      .sort((a, b) => weaponRank(b.name) - weaponRank(a.name))[0] ?? null;
  }

  // What a player does without thinking when something hostile is close:
  // run when outmatched, otherwise hit back. Either way, work that needs the
  // hands is dropped, and the mind is told.
  #defend(bot, now) {
    if (this.config.defend === false || this.fleeing) return;
    // In creative mode nothing can hurt me, and a drowned swimming past a pier is no reason to drop the pier.
    if (bot.game?.gameMode === 'creative') return;
    // Those that mean it: the ones that start fights, and of the others only those that have hurt me.
    const near = this.#hostilesWithin(bot, 8).filter((n) => mayStrike(n.e, { now, provokedBy: this.provokedBy }));
    // Hurt just now by something I cannot reach: an archer. It may be farther off than I look for the rest.
    const by = this.lastAttacker && !this.lastAttacker.player && now - this.lastAttacker.at < 3000 ? bot.entities[this.lastAttacker.id] : null;
    const shot = !!by?.position && by.position.distanceTo(bot.entity.position) > 4;
    if (shot && !near.some((n) => n.e === by)) near.push({ e: by, d: by.position.distanceTo(bot.entity.position) });
    if (!near.length) return;
    const weapon = this.#weapon(bot);
    const pressing = near.filter((n) => n.d <= 4);
    const creeper = near.some((n) => n.e.name === 'creeper' && n.d <= 5);
    const health = bot.health ?? 20;
    const run = outmatched({ health, armed: !!weapon, pressing: pressing.length, around: near.length, shot });
    // A walk the mind chose is already a way out; anything else gives way to running.
    if ((creeper || run) && this.job?.kind !== 'walk') { this.#flee(bot, near, now, !!weapon); return; }

    const target = near[0];
    if (target.d > 3.6) return;
    const job = this.job;
    const walking = job && (job.kind === 'walk' || job.kind === 'follow' || job.kind === 'fight');
    if (job && !walking) {
      this.cancelJob();
      this.lastFightEvent = now;
      this.events.add('fight', `A ${target.e.name} attacked me, so I stopped what I was doing (${job.label}) and I am fighting back.`, { wake: true });
    } else if (now - this.lastFightEvent > 20_000) {
      this.lastFightEvent = now;
      this.events.add('fight', `A ${target.e.name} is on me; I am fighting back.`);
    }
    if (now - this.lastSwing < 650 || this.eating) return;
    this.lastSwing = now;
    if (weapon && bot.heldItem?.type !== weapon.type) bot.equip(weapon, 'hand').catch(() => {});
    // While walking somewhere the path owns where I look; a swing needs no turn.
    if (!walking) bot.lookAt(target.e.position.offset(0, (target.e.height ?? 1.6) * 0.8, 0), true).catch(() => {});
    try { bot.attack(target.e); } catch { /* it moved out of reach */ }
  }

  #flee(bot, near, now, armed) {
    const counts = new Map();
    for (const n of near) counts.set(n.e.name, (counts.get(n.e.name) ?? 0) + 1);
    const who = [...counts.entries()].map(([name, c]) => (c > 1 ? `${c} ${name}s` : `a ${name}`)).join(' and ');
    const dropped = this.cancelJob();
    this.fleeing = true;
    if (now - (this.lastFleeEvent ?? 0) > 15_000) {
      this.lastFleeEvent = now;
      const why = near.some((n) => n.e.name === 'creeper' && n.d <= 5) ? 'a creeper is about to blow'
        : `I am ${armed ? '' : 'unarmed and '}at health ${Math.round(bot.health)}/20`;
      this.events.add('flee', `Running from ${who}: ${why}.${dropped ? ` I dropped: ${dropped.label}.` : ''}`, { wake: true });
    }
    const door = this.#wayOut(bot);
    const job = this.startJob(door ? `get away from ${who}, back through the portal` : `get away from ${who}`, async (j) => {
      if (door) {
        // The way I came in is the best way out: to it, into it, and stand still until it takes me.
        const from = bot.game?.dimension;
        try {
          await Promise.race([bot.pathfinder.goto(new goals.GoalBlock(door.x, door.y, door.z)), sleep(9000)]);
        } catch { /* no way to it: run like anywhere else */ }
        this.#check(j);
        if (bot.blockAt(bot.entity.position, false)?.name === 'nether_portal') {
          bot.pathfinder.setGoal(null);
          bot.clearControlStates();
          if (await until(() => bot.game?.dimension !== from, 7000)) {
            await sleep(400);
            return `I went back through the portal and I am at ${xyz(bot.entity.position)}, health ${Math.round(bot.health)}/20`;
          }
        }
        this.#check(j);
      }
      for (let leg = 0; leg < 8; leg++) {
        const threats = this.#hostilesWithin(bot, 14);
        if (!threats.length) break;
        const me = bot.entity.position;
        let ax = 0;
        let az = 0;
        for (const t of threats) { ax += me.x - t.e.position.x; az += me.z - t.e.position.z; }
        let len = Math.hypot(ax, az);
        if (len < 0.01) { const a = Math.random() * Math.PI * 2; ax = Math.cos(a); az = Math.sin(a); len = 1; }
        const tx = me.x + (ax / len) * 14;
        const tz = me.z + (az / len) * 14;
        try {
          await Promise.race([bot.pathfinder.goto(new goals.GoalNearXZ(tx, tz, 2)), sleep(4500)]);
        } catch { /* blocked that way; the next leg picks a new line */ }
        this.#check(j);
      }
      const left = this.#hostilesWithin(bot, 14).length;
      return `I am at ${xyz(bot.entity.position)}, health ${Math.round(bot.health)}/20${left ? `, and ${left} hostile creature${left > 1 ? 's are' : ' is'} still within 14 m` : ', and nothing hostile is near'}`;
    }, { kind: 'flee' });
    job.promise.finally(() => { this.fleeing = false; });
  }

  /** The portal I came into this dimension by, if I am still near it: the lowest of its cells, where feet go. */
  #wayOut(bot) {
    const a = this.arrival;
    if (!a || a.dimension !== bot.game?.dimension) return null;
    const me = bot.entity.position;
    if (Math.hypot(me.x - a.x, me.z - a.z) > 64) return null;
    const id = bot.registry.blocksByName.nether_portal?.id;
    if (id === undefined) return null;
    const cells = bot.findBlocks({ matching: id, point: new Vec3(a.x, a.y, a.z), maxDistance: 6, count: 12 });
    if (!cells.length) return null;
    return cells.sort((p, q) => p.y - q.y || p.distanceTo(me) - q.distanceTo(me))[0];
  }

  /**
   * Keep a copy of a player's skin for the eyes, from the game's own texture store and nowhere
   * else. Other people's go under local/ (not ours to publish); a name with a skin in skins/ is
   * the project's own and is left alone.
   */
  async #fetchSkin(player) {
    if (this.config.fetchSkins === false) return;
    const name = player?.username;
    if (!name || !/^\w{1,32}$/.test(name)) return;
    const source = skinSource(player.skinData);
    if (!source || this.skinHashes.get(name) === source.hash) return;
    if (existsSync(join(SKINS_OWN, `${name}.png`)) || existsSync(join(SKINS_OWN, `${name}.slim.png`))) return;
    this.skinHashes.set(name, source.hash);
    const file = join(SKINS_LOCAL, `${name}${source.slim ? '.slim' : ''}.png`);
    const other = join(SKINS_LOCAL, `${name}${source.slim ? '' : '.slim'}.png`);
    const mark = join(SKINS_LOCAL, `${name}.hash`);
    try {
      if (existsSync(file) && existsSync(mark) && readFileSync(mark, 'utf8').trim() === source.hash) return;
      const res = await fetch(source.url, { headers: { 'user-agent': 'minecraft-mcpl' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const png = Buffer.from(await res.arrayBuffer());
      const isPng = png.length > 24 && png.length < 65_536 && png.readUInt32BE(0) === 0x89504e47 && png.readUInt32BE(16) === 64;
      if (!isPng) throw new Error('not a skin');
      mkdirSync(SKINS_LOCAL, { recursive: true });
      writeFileSync(file, png);
      writeFileSync(mark, `${source.hash}\n`);
      rmSync(other, { force: true });
    } catch (e) {
      this.skinHashes.delete(name);
      this.log(`skin of ${name}:`, e?.message ?? e);
    }
  }

  #eatIfHungry(bot) {
    if (this.eating || this.busyHands || bot.targetDigBlock) return;
    const hungry = bot.food <= 14 || (bot.health < 12 && bot.food < 20);
    if (!hungry) return;
    const food = this.#bestFood(bot);
    if (!food) return;
    this.eat(food).catch(() => {});
  }

  #bestFood(bot) {
    const foods = bot.registry.foodsByName ?? {};
    return bot.inventory.items()
      .filter((it) => foods[it.name] && !BAD_FOOD.has(it.name))
      .sort((a, b) => (foods[b.name].foodPoints ?? 0) - (foods[a.name].foodPoints ?? 0))[0] ?? null;
  }

  async eat(item) {
    const bot = this.need();
    const food = item ?? this.#bestFood(bot);
    if (!food) throw new Error('I have nothing good to eat.');
    if (bot.food >= 20) throw new Error('I am not hungry.');
    if (this.eating) return food.name;
    this.eating = true;
    const before = bot.heldItem;
    try {
      await bot.equip(food, 'hand');
      await bot.consume();
    } finally {
      this.eating = false;
      if (before && bot.heldItem?.type !== before.type) {
        const again = bot.inventory.items().find((it) => it.type === before.type);
        if (again) bot.equip(again, 'hand').catch(() => {});
      }
    }
    return food.name;
  }

  #gaze(bot, now) {
    if (this.job || this.busyHands || this.eating || now - this.lastGaze < 2500) return;
    if (bot.pathfinder?.isMoving?.()) return;
    const me = bot.entity.position;
    let nearest = null;
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || e.type !== 'player' || !e.position) continue;
      const d = e.position.distanceTo(me);
      if (d <= 6 && (!nearest || d < nearest.d)) nearest = { e, d };
    }
    if (!nearest) return;
    this.lastGaze = now;
    bot.lookAt(nearest.e.position.offset(0, nearest.e.height ?? 1.62, 0)).catch(() => {});
  }

  // A player who is playing stays; a body standing alone on an empty server
  // is what the host forbids. So when everyone else has gone, I go too.
  #aloneCheck(now) {
    const minutes = Number(this.config.leaveWhenAloneMinutes ?? 5);
    if (!(minutes > 0)) return;
    if (this.others().length > 0) { this.aloneSince = null; return; }
    if (this.aloneSince === null) { this.aloneSince = now; return; }
    if (now - this.aloneSince < minutes * 60_000) return;
    this.aloneSince = null;
    this.events.add('alone', `Nobody else has been here for ${minutes} minutes, so I left the world.`, { wake: true });
    this.leave().catch(() => {});
  }

  // ---------------------------------------------------------------- jobs

  #movements({ dig = false, build = false } = {}) {
    const bot = this.bot;
    const m = new Movements(bot);
    m.canDig = dig;
    m.allow1by1towers = build;
    // No running jumps across gaps. The planner counts a jump over a ditch and a jump over an
    // abyss as the same step, and when the jump fails (a hand busy with food, a server that puts
    // me back) the fall is whatever lies below: on 2026-12-19 it planned one across the well of
    // the stair it had just dug, and I fell seventeen blocks down my own stair, to 3 health.
    // The path that took me into lava that day had five of them. Off until I can tell it which
    // gaps are shallow.
    m.allowParkour = false;
    m.allowSprinting = true;
    // The pathfinder's own door handling does not work on this version: with
    // it on, a path through a door is searched for until it times out. Off,
    // the search fails quickly, and #walkTo passes the door by hand.
    m.canOpenDoors = false;
    // No leap of faith. The planner counts a drop of any height as one cheap step when it sees
    // water at the bottom, and on 2026-12-05 it took the short way down from a tower's gallery:
    // over the rail, twenty blocks, towards knee-deep water beside a stone collar. It cost 18 of
    // 20 health; on another difficulty that is a death. Three blocks is the most that does not hurt.
    m.infiniteLiquidDropdownDistance = false;
    m.maxDropDown = 3;
    // Not along the edge of lava (lavaCost: I died of a diagonal step past a pool, 2026-12-19).
    // One walk looks at the same cells again and again, so what a cell costs is kept for the walk.
    const lava = bot.registry.blocksByName.lava;
    if (lava) {
      const isLava = (x, y, z) => {
        const id = bot.world.getBlockStateId(new Vec3(x, y, z));
        return id >= lava.minStateId && id <= lava.maxStateId;
      };
      const known = new Map();
      m.exclusionAreasStep.push((block) => {
        const p = block?.position;
        if (!p) return 0; // a cell that is not loaded: the planner will not step there anyway
        const key = `${p.x},${p.y},${p.z}`;
        let cost = known.get(key);
        if (cost === undefined) {
          if (known.size > 50_000) known.clear();
          cost = lavaCost(isLava, p.x, p.y, p.z);
          known.set(key, cost);
        }
        return cost;
      });
    }
    if (!build) m.scafoldingBlocks = [];
    if (dig) {
      // Digging a way through is for the ground, never for what someone
      // built: on 2026-12-01 a path dug straight down through the floor we
      // had just laid. Only natural terrain may be broken on the way.
      for (const b of Object.values(bot.registry.blocksByName)) {
        if (!NATURAL.test(b.name)) m.blocksCantBreak.add(b.id);
      }
    }
    return m;
  }

  startJob(label, fn, opts = {}) {
    const bot = this.need();
    this.cancelJob();
    const job = { id: ++this.jobSeq, label, kind: opts.kind ?? 'hands', startedAt: Date.now(), cancelled: false, done: false, promise: null };
    this.job = job;
    // A habit's job is `quiet`: its end is told like any other, but it is no reason to call a
    // mind that is away, and it does not count as the mind having me do something.
    const ring = !opts.quiet;
    if (ring) this.lastDid = Date.now();
    this.book.write('job', { label, ...(opts.dig ? { dig: true } : {}), ...(opts.build ? { build: true } : {}), ...(opts.quiet ? { habit: true } : {}) });
    bot.pathfinder.setMovements(this.#movements(opts));
    try { bot.setControlState('sneak', false); } catch { /* not in the world */ }
    job.promise = (async () => {
      try {
        // Whatever comes next, it is not done lying down.
        if (bot.isSleeping && !opts.toBed) await this.#getUp(bot);
        const result = await fn(job);
        job.done = true;
        if (this.job === job) this.job = null;
        // What happened on the way that is worth knowing (a jump) comes before where I ended up.
        const told = job.told?.length ? ` ${job.told.join(' ')}` : '';
        if (!job.cancelled) this.events.add('job', `Done: ${label}.${told}${result ? ` ${String(result).replace(/\.$/, '')}.` : ''}`, { wake: true, ring });
      } catch (e) {
        job.done = true;
        if (this.job === job) this.job = null;
        // A habit that came to nothing (bed at the first light of dawn, when the game says it
        // is no longer night) is not news: nobody asked for it.
        if (opts.quiet) this.log(`habit came to nothing: ${label}. ${explain(e)}`);
        else if (!job.cancelled) this.events.add('job', `Could not finish: ${label}.${job.told?.length ? ` ${job.told.join(' ')}` : ''} ${explain(e)}`, { wake: true, ring });
      } finally {
        if (ring) this.lastDid = Date.now();
        if (this.bot === bot && this.inWorld && !this.job) {
          try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
          this.#cling(bot);
        }
      }
    })();
    return job;
  }

  /**
   * Get out of bed, and know that I am out. Since 1.21.6 the game numbers a player's commands
   * differently (the two sneak commands went elsewhere), and the library's wake() still sends
   * the old number for "leave bed", which now means "stop sprinting". The server went on
   * holding the body asleep in its bed while its own picture of itself walked off, dug and
   * built: nothing it did counted, and the others saw it lying there (library problem 15).
   */
  async #getUp(bot) {
    const protocol = Number(bot.protocolVersion ?? bot.registry?.version?.version ?? 0);
    const leaveBed = protocol >= 771 ? 0 : 2; // 771 is 1.21.6
    try {
      bot._client.write('entity_action', { entityId: bot.entity.id, actionId: leaveBed, jumpBoost: 0 });
    } catch { /* gone */ }
    if (!(await until(() => !bot.isSleeping, 3000))) {
      throw new Error('I am still in bed: the server has not let me up.');
    }
    await sleep(150); // the server now puts me beside the bed
  }

  /**
   * Hold on to a ladder. A walk that ends on a rung ("near enough" to the floor above) used to
   * let go there, and the body slid all the way down again. A player keeps the sneak key down to
   * stay on a ladder; so does the body, until its next job.
   */
  #cling(bot) {
    try {
      const at = bot.blockAt(bot.entity.position);
      const rung = !!at && /^(ladder|vine|.*_vines(_plant)?|scaffolding)$/.test(at.name);
      bot.setControlState('sneak', rung && !bot.entity.onGround);
    } catch { /* not in the world */ }
  }

  cancelJob() {
    const job = this.job;
    const bot = this.bot;
    if (!job) return null;
    job.cancelled = true;
    this.job = null;
    if (bot) {
      try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
      try { bot.pathfinder.stop?.(); } catch { /* not walking */ }
      try { if (bot.targetDigBlock) bot.stopDigging(); } catch { /* not digging */ }
      try { bot.clearControlStates(); } catch { /* fine */ }
    }
    return job;
  }

  #check(job) {
    if (job.cancelled) { const e = new Error('cancelled'); e.name = 'PathStopped'; throw e; }
    if (!this.inWorld) throw new Error('I am no longer in the world.');
  }

  // A walk that ends: the pathfinder's own promise never settles when the
  // body is held in place, so a watchdog fails it after ten still seconds.
  async #walk(job, goal, { patient = true, think = null } = {}) {
    this.#check(job);
    const bot = this.bot;
    // Impatient: there is a door about, so a search that does not find a way
    // quickly is probably looking at a wall it cannot open.
    bot.pathfinder.thinkTimeout = think ?? (patient ? 10_000 : 3000);
    const unwatch = this.#watchHeld(job, bot);
    let timer = null;
    const stuck = new Promise((_, reject) => {
      let last = bot.entity.position.clone();
      let since = Date.now();
      timer = setInterval(() => {
        const p = bot.entity?.position;
        if (!p || job.cancelled) return;
        const working = !!bot.targetDigBlock || bot.pathfinder.isMining?.() || bot.pathfinder.isBuilding?.();
        if (working || p.distanceTo(last) > 0.4) { last = p.clone(); since = Date.now(); return; }
        if (Date.now() - since > 10_000) {
          try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
          reject(new Error(`I am stuck at ${xyz(p)}: ten seconds of trying and I have not moved.`));
        }
      }, 1000);
    });
    try {
      // A long or winding way can outlast the pathfinder's thinking time. It
      // keeps what it worked out, so asking again usually gets there.
      for (let attempt = 0; ; attempt++) {
        try {
          await Promise.race([bot.pathfinder.goto(goal), stuck]);
          break;
        } catch (e) {
          const slow = e?.name === 'Timeout' || /took to long/i.test(String(e?.message ?? ''));
          if (!slow || !patient || attempt >= 2 || job.cancelled) {
            // A failed search leaves its goal set, and the body would go on
            // wandering along half a path. Stand still instead.
            try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
            throw e;
          }
        }
      }
    } finally {
      clearInterval(timer);
      unwatch();
      bot.pathfinder.thinkTimeout = 10_000;
    }
    this.#check(job);
    // The pathfinder's promise also resolves when it found no path at all
    // (an empty path counts as "nothing to do"). Being there is the only proof.
    if (typeof goal.isEnd === 'function' && !goal.isEnd(bot.entity.position.floored())) {
      const e = new Error('no path');
      e.name = 'NoPath';
      throw e;
    }
  }

  /**
   * While my legs walk: when the server keeps putting me back in one place (PutBacks), I ask it
   * about the cells around me (#askAround). A ghost cell, air in my picture where the server still
   * has a block, comes back as it is, and the pathfinder plans again by itself, since a block on
   * its path changed (2026-12-15: forty seconds of jumping into dirt only the server saw, ended
   * by hand with these clicks). Never throws into the walk. The count of askings is the job's, so
   * five of them in one job are all there are.
   * @returns a function that takes the listener off again
   */
  #watchHeld(job, bot) {
    const puts = (job.putBacks ??= new PutBacks());
    const onPut = () => {
      try {
        const p = bot.entity?.position;
        if (!p || job.cancelled) return;
        const now = Date.now();
        puts.note(now, p);
        if (this.askingAround || !puts.held(now)) return;
        this.askingAround = true;
        const at = xyz(p);
        (async () => {
          try {
            const answer = await this.#askAround(bot, job);
            if (!answer) return; // no harmless hand: said in #askAround
            const { asked, changes } = answer;
            if (changes.length) {
              const n = changes.length === 1 ? 'a block' : `${changes.length} blocks`;
              this.log(`the server still had ${n} where I saw none: ${changes.map((c) => `${c.is} at ${c.x} ${c.y} ${c.z}`).join(', ')}; my picture is mended`);
            } else if (asked) {
              this.log(`the server put me back three times at ${at}; I asked about ${asked} cells and all were as I saw them`);
            } else {
              this.log(`the server put me back three times at ${at}; there was no cell around me to ask about`);
            }
          } catch (e) {
            this.log('asking the server about the cells around me:', e?.message ?? e);
          } finally {
            puts.mended(Date.now());
            this.askingAround = false;
          }
        })();
      } catch (e) {
        this.log('put-back reflex:', e?.message ?? e);
      }
    };
    bot.on('forcedMove', onPut);
    return () => bot.removeListener('forcedMove', onPut);
  }

  /**
   * Ask the server what stands in the cells around me that I take for free: a use-click on each
   * (block_place, "use item on"), which the server answers with the cell's true state, with a hand
   * that does nothing (askingHand). A main-hand click also uses the block itself, whatever the hand
   * holds (a lever flips, a button is pressed, a sign opens), so with that hand I ask only about
   * air, which is all a dig leaves behind.
   * @returns null when neither hand is harmless, else { asked: how many cells were asked about,
   *          changes: the asked cells that changed in kind, [{ x, y, z, was, is }] }
   */
  async #askAround(bot, job = null) {
    const held = bot.heldItem?.name ?? null;
    const off = bot.inventory.slots[45]?.name ?? null;
    const hand = askingHand(held, off);
    if (hand === null) {
      this.log(`I would ask the server about the cells around me, but a click with ${held} or with ${off} would act on them; I did not ask`);
      return null;
    }
    const isSolid = (x, y, z) => {
      const b = bot.blockAt(new Vec3(x, y, z), false);
      if (!b) return null;
      return b.boundingBox === 'block' || (hand === 0 && !AIRS.has(b.name));
    };
    const cells = ghostSuspects(isSolid, bot.entity.position);
    // Only the cells I ask about: the server also sends the one above each, and the world goes on
    // changing elsewhere meanwhile (a friend digging, wheat growing).
    const suspects = new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
    const found = new Map();
    const onUpdate = (was, is) => {
      const p = is?.position ?? was?.position;
      if (!p || was?.name === is?.name) return;
      const key = `${p.x},${p.y},${p.z}`;
      if (!suspects.has(key)) return;
      found.set(key, { x: p.x, y: p.y, z: p.z, was: found.get(key)?.was ?? was?.name ?? null, is: is?.name ?? null });
    };
    bot.on('blockUpdate', onUpdate);
    let n = 0;
    try {
      for (const c of cells) {
        if (this.bot !== bot || !this.inWorld || job?.cancelled) break;
        // The pathfinder may take something else in hand meanwhile (dirt to build with): then stop.
        if (askingHand(bot.heldItem?.name ?? null, bot.inventory.slots[45]?.name ?? null) !== hand) break;
        bot._client.write('block_place', {
          location: new Vec3(c.x, c.y, c.z), direction: 1, hand: placeHand(bot, hand),
          cursorX: 0.5, cursorY: 0.5, cursorZ: 0.5, insideBlock: false, worldBorderHit: false, sequence: 0,
        });
        n++;
        // Paced: Paper drops use-clicks past nine in 300 ms without a word (library problem 11).
        await sleep(40);
      }
      if (n) await sleep(600);
    } finally {
      bot.removeListener('blockUpdate', onUpdate);
    }
    return { asked: n, changes: [...found.values()] };
  }

  // A long way is walked in legs. The pathfinder cannot plan hundreds of
  // blocks in one search (the far end is not even loaded), so the body heads
  // for a point some forty blocks along the line, and again, until it is
  // within `within` of the place. A leg that makes no headway is tried a
  // little to one side, then the other.
  async #travel(job, x, z, within = 48, y = null) {
    const bot = this.bot;
    const left = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z);
    let fails = 0;
    let leapt = false;
    let refused = null;
    const tried = new Set();
    // Shut in from the start (a room with its door closed, a fenced field): no use walking two
    // legs at the wall first. In a room the planner wanders up the ladder and round the table for
    // forty seconds each time; a walk begun in my own small lighthouse stood at the door for 100 s.
    if (left() > within && this.#shutIn(bot, x, z)) fails = 2;
    for (let leg = 0; leg < 400 && left() > within; leg++) {
      // Two legs with no headway: I may be shut in. A long way that starts behind a door or
      // inside a fence used to end right here, without the door being tried. A gate counts
      // either way; the door beside me only if I am shut in, since a house that stands in the way
      // is somebody's, and the next leg goes round it.
      if (fails === 2 || fails === 4) {
        for (const door of this.#doorways(bot, null, tried, { shutIn: this.#shutIn(bot, x, z) })) {
          try {
            await this.#throughDoor(job, bot, door, { think: 3000 });
            tried.add(door.lower.toString());
            fails = 0;
            break;
          } catch (e) {
            if (job.cancelled) throw e;
            this.log(`on a long way, the ${door.name} at ${xyz(door.lower)}: ${e?.message ?? e}`);
          }
        }
        // No door helped, and I may be up high with legs alone: a leap of last resort, once. A
        // refusal is kept for the end, in case the next legs find a way after all.
        if (fails && !leapt && this.#plainLegs(bot)) {
          leapt = true;
          try {
            if (await this.#leap(job, bot, { x, z, y })) fails = 0;
          } catch (e) {
            if (job.cancelled) throw e;
            refused = e;
          }
        }
      }
      this.#check(job);
      const p = bot.entity.position;
      const step = Math.min(44, left());
      const turn = [0, 0.6, -0.6, 1.2, -1.2, 1.8][Math.min(fails, 5)];
      const a = Math.atan2(z - p.z, x - p.x) + turn;
      const from = p.clone();
      bot.pathfinder.thinkTimeout = 5000;
      // A leg's walk is not one of #walk's, and a ghost cell holds it just the same.
      const unwatch = this.#watchHeld(job, bot);
      try {
        await Promise.race([bot.pathfinder.goto(new goals.GoalNearXZ(p.x + Math.cos(a) * step, p.z + Math.sin(a) * step, 4)), sleep(40_000)]);
      } catch {
        // judged by headway below
      } finally {
        unwatch();
      }
      try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
      bot.pathfinder.thinkTimeout = 10_000;
      fails = bot.entity.position.distanceTo(from) < 8 ? fails + 1 : 0;
      if (fails > 6) throw refused ?? new Error(`I cannot get further than ${xyz(bot.entity.position)}; there are still ${Math.round(left())} m to go.`);
    }
    this.#check(job);
  }

  /** The name of someone online, spelled as the server spells it. */
  playerName(name) {
    const bot = this.need();
    const key = Object.keys(bot.players).find((n) => n.toLowerCase() === String(name).toLowerCase());
    if (!key) throw new Error(`${name} is not online. Online: ${this.others().join(', ') || 'nobody'}.`);
    return key;
  }

  /** Do I stand somewhere with a door or a gate by me and no way planned out of it toward x z? */
  #shutIn(bot, x, z) {
    try {
      // A door beside me counts under a roof only: out in the open it is somebody's house.
      if (!this.#doorways(bot, null, new Set(), { shutIn: !this.#underSky(bot) }).length) return false;
      const p = bot.entity.position;
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < 1) return false;
      // Shut in means I cannot get away from here at all: twelve blocks off in any direction.
      // (Asking for a way toward the mark took a hill or the sea in that one direction for
      // walls, and sent me in through my own door from the doorstep.) Twelve also when the mark
      // is nearer than that: with a friend five blocks off, just outside my house, "five blocks
      // off" was found up my own stairs, and the door was never tried.
      const away = new goals.GoalInvert(new goals.GoalNear(p.x, p.y, p.z, 12));
      return bot.pathfinder.getPathTo(bot.pathfinder.movements, away, 1200).status !== 'success';
    } catch {
      return false;
    }
  }

  playerEntity(name) {
    const bot = this.need();
    const key = this.playerName(name);
    const entity = bot.players[key].entity;
    if (!entity) {
      const where = tellFix(this.whereabouts(key));
      throw new Error(`${key} is online but out of my sight${where ? ` (${where} by the locator bar)` : ' and not on the locator bar (another world, perhaps)'}.`);
    }
    return { name: key, entity };
  }

  /** Where the locator bar puts a player, seen from where I stand: a fix (src/locator.js) or null. */
  whereabouts(name) {
    const bot = this.bot;
    if (!bot?.entity) return null;
    const uuid = bot.players?.[name]?.uuid;
    return uuid ? fixFrom(this.locator.get(uuid), bot.entity.position) : null;
  }

  /** The others, each with where they are when I do not see them: "Alex (about 180 m NW)". */
  othersWhere() {
    const bot = this.bot;
    return this.others().map((name) => {
      if (bot?.players?.[name]?.entity) return name;
      const where = tellFix(this.whereabouts(name));
      return where ? `${name} (${where})` : name;
    });
  }

  /**
   * Come within `range` of a player, wherever they are in this world: by the locator bar while
   * they are out of sight, on their heels once I see them, and by the walk that knows doors,
   * gates and shores when their heels lead nowhere. Returns their entity.
   */
  async #reach(job, name, range) {
    const bot = this.bot;
    const near = Math.max(1, range);
    await this.#seek(job, name);
    let entity = bot.players[name].entity;
    bot.pathfinder.setGoal(new goals.GoalFollow(entity, near), true);
    let started = Date.now();
    let lastPos = bot.entity.position.clone();
    let lastMoved = Date.now();
    let detours = 0;
    try {
      for (;;) {
        await sleep(250);
        this.#check(job);
        if (!bot.players[name]) throw new Error(`${name} left the game.`);
        if (!bot.players[name].entity) {
          // Gone out of sight on the way: after them again.
          try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
          await this.#seek(job, name);
        }
        if (bot.players[name].entity !== entity) {
          entity = bot.players[name].entity;
          bot.pathfinder.setGoal(new goals.GoalFollow(entity, near), true);
          started = Date.now();
          lastMoved = Date.now();
        }
        const d = bot.entity.position.distanceTo(entity.position);
        if (d <= near + 1.2) return entity;
        if (bot.entity.position.distanceTo(lastPos) > 0.3) { lastPos = bot.entity.position.clone(); lastMoved = Date.now(); }
        if (Date.now() - lastMoved > 4000) {
          // Standing still and not there: a door, a gate or a shore lies between us.
          const where = whereFrom(bot.entity.position, entity.position);
          if (++detours > 3) throw new Error(`I cannot find a way to ${name} from here (${where}).`);
          try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
          const p = entity.position.clone();
          try {
            await this.#walkTo(job, new goals.GoalNear(p.x, p.y, p.z, near), p);
          } catch (e) {
            // A jump I would not make says more than "no way" (how high, what it would cost).
            if (job.cancelled || e?.name === 'NoLeap') throw e;
            throw new Error(`I cannot find a way to ${name} from here (${where}).`);
          }
          bot.pathfinder.setGoal(new goals.GoalFollow(entity, near), true);
          lastPos = bot.entity.position.clone();
          lastMoved = Date.now();
        }
        if (Date.now() - started > 180_000) throw new Error(`${name} is still ${Math.round(d)} m away after three minutes.`);
      }
    } finally {
      try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
    }
  }

  /**
   * Walk toward a player I cannot see, by the locator bar, until I see them. They move, so the
   * bar is read again after every stretch. Throws when the bar has nothing on them.
   */
  async #seek(job, name) {
    const bot = this.bot;
    const seen = () => Boolean(bot.players[name]?.entity);
    let arrived = 0;
    for (let stretch = 0; stretch < 80 && !seen(); stretch++) {
      this.#check(job);
      if (!bot.players[name]) throw new Error(`${name} is no longer online.`);
      const fix = this.whereabouts(name);
      if (!fix) throw new Error(`I cannot see ${name}, and the locator bar has nothing on them (another world, perhaps). Ask where they are.`);
      const aim = toward(fix, bot.entity.position, 120);
      if (aim.last && fix.distance < 20) {
        // I am where the bar says they are. Give the world a moment to show them.
        if (++arrived > 6) throw new Error(`I am where the locator bar puts ${name} (${tellFix(fix)}) and do not see them: above or below me, perhaps.`);
        await sleep(500);
        continue;
      }
      await this.#travel(job, aim.x, aim.z, aim.last ? 16 : 24);
    }
    if (!seen()) throw new Error(`I went a long way after ${name} and still do not see them.`);
  }

  blockIds(name) {
    const bot = this.need();
    const all = Object.values(bot.registry.blocksByName);
    const wanted = String(name).toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
    const exact = all.filter((b) => b.name === wanted);
    if (exact.length) return exact.map((b) => b.id);
    const loose = all.filter((b) => b.name.endsWith(`_${wanted}`) || b.name === `${wanted}s` || (wanted.endsWith('s') && b.name.endsWith(`_${wanted.slice(0, -1)}`)));
    if (loose.length) return loose.map((b) => b.id);
    throw new Error(`I know no block called "${name}".`);
  }

  itemByName(name) {
    const bot = this.need();
    const wanted = String(name).toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
    const it = bot.registry.itemsByName[wanted];
    if (!it) throw new Error(`I know no item called "${name}".`);
    return it;
  }

  carried(name) {
    const bot = this.need();
    const def = this.itemByName(name);
    return bot.inventory.items().filter((it) => it.type === def.id);
  }

  /** Walk somewhere. target: {player} | {x,y,z} | {x,z} | {block} */
  goTo(target, { range = 2, dig = false, build = false } = {}) {
    const bot = this.need();
    let label;
    let run;
    if (target.player) {
      const name = this.playerName(target.player);
      if (!bot.players[name].entity && !this.whereabouts(name)) this.playerEntity(name); // says why not
      label = `go to ${name}`;
      run = async (job) => {
        await this.#reach(job, name, range);
        return `I am next to ${name} at ${xyz(bot.entity.position)}`;
      };
    } else if (target.block) {
      const ids = this.blockIds(target.block);
      const found = bot.findBlock({ matching: ids, maxDistance: 64 });
      if (!found) throw new Error(`I see no ${target.block} within 64 m.`);
      label = `go to the ${found.name} at ${xyz(found.position)}`;
      run = async (job) => {
        const p = found.position;
        await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
        return `I am at ${xyz(bot.entity.position)}`;
      };
    } else if (Number.isFinite(target.x) && Number.isFinite(target.z)) {
      const hasY = Number.isFinite(target.y);
      label = `go to ${Math.floor(target.x)}${hasY ? ` ${Math.floor(target.y)}` : ''} ${Math.floor(target.z)}`;
      run = async (job) => {
        const goal = hasY
          ? new goals.GoalNear(target.x, target.y, target.z, range)
          : new goals.GoalNearXZ(target.x, target.z, range);
        await this.#travel(job, target.x, target.z, 48, hasY ? target.y : null);
        await this.#walkTo(job, goal, new Vec3(target.x, hasY ? target.y : bot.entity.position.y, target.z));
        return `I am at ${xyz(bot.entity.position)}`;
      };
    } else {
      throw new Error('Say where: a player, a block name, or x and z (y is optional).');
    }
    return this.startJob(label, run, { dig, build, kind: 'walk' });
  }

  follow(player, distance = 3) {
    const bot = this.need();
    const name = this.playerName(player);
    if (!bot.players[name].entity && !this.whereabouts(name)) this.playerEntity(name); // says why not
    return this.startJob(`follow ${name}`, async (job) => {
      let target = null;
      let lostSince = null;
      let lastPos = bot.entity.position.clone();
      let lastMoved = Date.now();
      for (;;) {
        this.#check(job);
        const cur = bot.players[name]?.entity;
        if (cur && cur !== target) {
          // New in view, or gone out of view and back as a new entity.
          target = cur;
          bot.pathfinder.setGoal(new goals.GoalFollow(target, Math.max(1, distance)), true);
        }
        if (cur) {
          lostSince = null;
          // On their heels and getting nowhere: a door or a gate between us. The walk that knows them.
          const gap = bot.entity.position.distanceTo(cur.position);
          if (bot.entity.position.distanceTo(lastPos) > 0.3 || gap <= Math.max(1, distance) + 3) { lastPos = bot.entity.position.clone(); lastMoved = Date.now(); }
          if (Date.now() - lastMoved > 5000) {
            try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
            const p = cur.position.clone();
            try {
              await this.#walkTo(job, new goals.GoalNear(p.x, p.y, p.z, Math.max(1, distance)), p);
            } catch (e) {
              if (job.cancelled) throw e;
              this.log(`following ${name}, no way found: ${e?.message ?? e}`);
            }
            target = null; // take up their heels again
            lastPos = bot.entity.position.clone();
            lastMoved = Date.now() + 10_000; // and not again at once
            continue;
          }
        } else {
          lostSince ??= Date.now();
          if (Date.now() - lostSince > 3000) {
            // Out of sight. The locator bar still knows where, or which way: go after them.
            if (!bot.players[name]) throw new Error(`${name} left the game.`);
            if (!this.whereabouts(name)) throw new Error(`I lost sight of ${name}, and the locator bar has nothing on them (another world, perhaps).`);
            try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
            target = null;
            await this.#seek(job, name);
            lostSince = null;
            continue;
          }
        }
        await sleep(1000);
      }
    }, { kind: 'follow' });
  }

  /** Find blocks of a kind, mine them, pick up what drops. */
  collect(blockName, count = 1, { dig = false } = {}) {
    const bot = this.need();
    const ids = this.blockIds(blockName);
    if (!bot.findBlock({ matching: ids, maxDistance: 48 })) throw new Error(`I see no ${blockName} within 48 m.`);
    return this.startJob(`collect ${count} ${blockName}`, async (job) => {
      const before = this.#counts(bot);
      const skipped = new Set();
      let mined = 0;
      let lastProblem = null;
      let failsInARow = 0;
      // A tree is cut whole (Gabriel's rule, 2026-12-01: "sa taiem pana sus").
      // Once a log is down, the logs above it in the same trunk come next,
      // and the count is not allowed to stop the work halfway up.
      let trunk = null;
      const hanging = [];
      const inTrunk = (p) => trunk && p.x === trunk.x && p.z === trunk.z;
      // Leaving a trunk: take my scaffolding down and gather what fell.
      const leaveTrunk = async () => {
        if (!trunk) return;
        const t = trunk;
        trunk = null;
        await this.#takeDownPillar(bot, t.groundY);
        await sleep(300);
        await this.#pickUp(job, new Vec3(t.x, t.groundY, t.z), 6, t.already);
      };
      for (let tries = 0; tries < count * 4 + 30; tries++) {
        this.#check(job);
        const me = bot.entity.position;
        const spots = bot.findBlocks({ matching: ids, maxDistance: 48, count: 64 })
          .filter((p) => !skipped.has(p.toString()))
          // A log is only taken from a tree. A log with no leaves over its
          // trunk is somebody's post or beam (our house has log corners).
          .filter((p) => !/_log$/.test(bot.blockAt(p, false)?.name ?? '') || inTrunk(p) || isTreeLog(bot, p))
          // The trunk I am on first, bottom up. Then nearest first, where a block
          // at my own height beats one up a tree or down a shaft.
          .sort((a, b) => (inTrunk(a) ? -1000 + a.y : reachCost(me, a)) - (inTrunk(b) ? -1000 + b.y : reachCost(me, b)));
        if (!spots.length) break;
        if (failsInARow >= 5) break;
        if (trunk && !inTrunk(spots[0])) await leaveTrunk();
        if (mined >= count && !inTrunk(spots[0])) break;
        const pos = spots[0];
        const block = bot.blockAt(pos);
        if (!block) { skipped.add(pos.toString()); continue; }
        const tool = bot.pathfinder.bestHarvestTool(block);
        if (block.harvestTools && !(tool && block.harvestTools[tool.type])) {
          const need = Object.keys(block.harvestTools).map((id) => bot.registry.items[id]?.name).filter(Boolean);
          throw new Error(`${block.name} needs a tool I do not have (one of: ${need.slice(0, 4).join(', ')}).`);
        }
        try {
          // A flower or a sapling has no faces to look at: standing next to it is enough.
          const goal = block.boundingBox !== 'block'
            ? new goals.GoalNear(pos.x, pos.y, pos.z, 2)
            : goals.GoalLookAtBlock
              ? new goals.GoalLookAtBlock(pos, bot.world, { reach: 4.5 })
              : new goals.GoalGetToBlock(pos.x, pos.y, pos.z);
          await this.#walkTo(job, goal, pos);
        } catch (e) {
          if (job.cancelled) throw e;
          lastProblem = explain(e);
          skipped.add(pos.toString());
          if (inTrunk(pos)) {
            // Too high to reach from the ground: up on my own scaffold.
            if (await this.#cutFromScaffold(job, bot, pos, ids, dig)) mined++;
            else hanging.push(pos); // said in the result
          } else {
            failsInARow++;
          }
          continue;
        }
        const fresh = bot.blockAt(pos);
        if (!fresh || !ids.includes(fresh.type)) continue;
        // What already lies on the ground is not mine to take: it may be a
        // friend's. Only drops that appear after I dig are picked up.
        const already = new Set(Object.values(bot.entities).filter((e) => e.name === 'item').map((e) => e.id));
        this.busyHands = true;
        try {
          if (tool) await bot.equip(tool, 'hand');
          await bot.dig(fresh, true);
          mined++;
          failsInARow = 0;
          if (/_log$|_stem$/.test(fresh.name) && !inTrunk(pos)) {
            trunk = { x: pos.x, z: pos.z, groundY: Math.floor(bot.entity.position.y), already };
          }
        } catch (e) {
          if (job.cancelled) throw e;
          lastProblem = String(e?.message ?? e);
          skipped.add(pos.toString());
          continue;
        } finally {
          this.busyHands = false;
        }
        await sleep(400);
        await this.#pickUp(job, pos, 5, already);
      }
      await leaveTrunk();
      const gained = this.#gained(before, this.#counts(bot));
      if (!mined) throw new Error(lastProblem ?? `I could not reach any ${blockName}.`);
      const short = mined < count ? ` (wanted ${count}; ${lastProblem ?? 'no more in reach'})` : '';
      const tops = hanging.length
        ? ` Left hanging, out of my reach: ${hanging.length} log${hanging.length > 1 ? 's' : ''} (${hanging.slice(0, 4).map((p) => xyz(p)).join('; ')}).`
        : '';
      const full = bot.inventory.emptySlotCount() === 0;
      return `Mined ${mined}${short}. Picked up: ${gained || (full ? 'nothing' : 'nothing yet')}.${full ? ' My pockets are full (no free slot): what did not fit lies where it fell.' : ''}${tops}`;
    }, { dig });
  }

  // One log that cannot be reached from the ground: climb a pillar of my own
  // dirt or cobblestone until it can be seen, and cut it. The pillar comes
  // down again in #takeDownPillar when the trunk is finished.
  async #cutFromScaffold(job, bot, pos, ids, dig) {
    const scaffold = SCAFFOLD.filter((n) => this.carried(n).length);
    if (!scaffold.length) return false;
    const m = this.#movements({ build: true });
    m.scafoldingBlocks = scaffold.map((n) => bot.registry.itemsByName[n].id);
    bot.pathfinder.setMovements(m);
    try {
      await this.#walk(job, new goals.GoalLookAtBlock(pos, bot.world, { reach: 4.5 }));
      const b = bot.blockAt(pos);
      if (!b || !ids.includes(b.type)) return false;
      this.busyHands = true;
      try {
        const tool = bot.pathfinder.bestHarvestTool(b);
        if (tool) await bot.equip(tool, 'hand');
        await bot.dig(b, true);
      } finally {
        this.busyHands = false;
      }
      return true;
    } catch (e) {
      if (job.cancelled) throw e;
      return false;
    } finally {
      if (this.bot === bot && this.inWorld) bot.pathfinder.setMovements(this.#movements({ dig }));
    }
  }

  // Dig my own pillar out from under me, down to the level I climbed from.
  async #takeDownPillar(bot, groundY) {
    for (let i = 0; i < 16; i++) {
      const under = bot.blockAt(bot.entity.position.offset(0, -1, 0));
      if (!under || !SCAFFOLD.includes(under.name) || under.position.y < groundY) return;
      this.busyHands = true;
      try {
        await bot.dig(under, true);
      } catch {
        return;
      } finally {
        this.busyHands = false;
      }
      await sleep(650);
    }
  }

  async #pickUp(job, near, radius, notMine = new Set()) {
    const bot = this.bot;
    for (let i = 0; i < 6; i++) {
      this.#check(job);
      const drop = Object.values(bot.entities)
        .filter((e) => e.name === 'item' && !notMine.has(e.id) && e.position && e.position.distanceTo(near) <= radius)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
      if (!drop) return;
      const p = drop.position;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 0.6)),
          sleep(6000).then(() => { try { bot.pathfinder.setGoal(null); } catch { /* fine */ } }),
        ]);
      } catch {
        return;
      }
      await sleep(250);
    }
  }

  /**
   * Pick up what lies on the ground around me: everything within `radius`, or one kind (a family
   * such as "sapling" matches every sapling). Walks to each thing in turn, nearest first, and
   * through doors when it has to.
   */
  gather(itemName = null, radius = 24) {
    const bot = this.need();
    const r = Math.min(48, Math.max(2, Number(radius) || 24));
    const want = itemName ? String(itemName).toLowerCase().replace(/^minecraft:/, '') : null;
    const kind = (e) => { try { return e.getDroppedItem?.()?.name ?? ''; } catch { return ''; } };
    const fits = (e) => !want || kind(e) === want || kind(e).endsWith(`_${want}`);
    const lying = (skip) => Object.values(bot.entities)
      .filter((e) => e.name === 'item' && e.position && !skip.has(e.id) && fits(e) && e.position.distanceTo(bot.entity.position) <= r);
    if (!lying(new Set()).length) throw new Error(`I see ${want ? `no ${want}` : 'nothing'} lying on the ground within ${r} m.`);
    return this.startJob(`pick up ${want ?? 'what lies on the ground'}`, async (job) => {
      const before = this.#counts(bot);
      const skipped = new Set();
      const started = Date.now();
      for (;;) {
        this.#check(job);
        const next = lying(skipped).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
        if (!next || Date.now() - started > 180_000) break;
        const p = next.position.clone();
        try {
          await this.#walkTo(job, new goals.GoalNear(p.x, p.y, p.z, 0.7), p);
          await sleep(350);
        } catch (e) {
          if (job.cancelled) throw e;
        }
        // Still lying there: out of my reach (in a tree, under water), or my pockets are full.
        if (bot.entities[next.id]) skipped.add(next.id);
      }
      const gained = this.#gained(before, this.#counts(bot));
      const full = bot.inventory.emptySlotCount() === 0;
      const left = skipped.size ? (full ? ` ${skipped.size} I could not carry: my pockets are full (no free slot).` : ` ${skipped.size} I could not get to.`) : '';
      if (!gained) throw new Error(`I picked up nothing.${left}`);
      return `Picked up: ${gained}.${left}`;
    }, { kind: 'walk' });
  }

  #counts(bot) {
    const m = new Map();
    for (const it of bot.inventory.items()) m.set(it.name, (m.get(it.name) ?? 0) + it.count);
    return m;
  }

  #gained(before, after) {
    const out = [];
    for (const [name, n] of after) {
      const d = n - (before.get(name) ?? 0);
      if (d > 0) out.push(`${name} x${d}`);
    }
    return out.join(', ');
  }

  /** Craft now if I can; walks to a crafting table within 32 m when the recipe needs one. */
  craft(itemName, count = 1) {
    const bot = this.need();
    const candidates = this.#craftable(itemName);
    const asked = candidates.length === 1 ? candidates[0].name : String(itemName);
    return this.startJob(`craft ${count} ${asked}`, async (job) => {
      // A family such as "planks" means whichever kind I can make now.
      const firstWith = (table) => {
        for (const d of candidates) {
          const r = bot.recipesFor(d.id, null, 1, table);
          if (r.length) return { def: d, recipes: r };
        }
        return null;
      };
      // The nearest table, measured by me, not by the search order.
      const tableId = bot.registry.blocksByName.crafting_table?.id;
      const tables = tableId != null ? bot.findBlocks({ matching: tableId, maxDistance: 32, count: 8 }) : [];
      const mine = bot.entity.position;
      tables.sort((a, b) => a.distanceTo(mine) - b.distanceTo(mine));
      const nearTable = tables.length ? bot.blockAt(tables[0]) : null;
      const idOf = (name) => bot.registry.itemsByName[name]?.id;

      let table = null;
      let plan = null;
      let pick = firstWith(null);
      if (!pick && nearTable) { pick = firstWith(nearTable); if (pick) table = nearTable; }
      if (pick) plan = { def: pick.def, recipe: pick.recipes[0] };
      if (!plan) {
        // Not as I stand. Perhaps with one thing made on the way: planks from the logs I carry,
        // sticks from planks. The variant I am closest to is the one I say what is missing for.
        let best = null;
        for (const d of candidates) {
          for (const recipe of bot.recipesAll(d.id, null, true)) {
            const needs = this.#ingredients(bot, recipe);
            const lacking = needs.filter((n) => n.have < n.need);
            const shortfall = lacking.reduce((n, x) => n + x.need - x.have, 0);
            if (!best || shortfall < best.shortfall) best = { def: d, recipe, needs, shortfall };
            if (recipe.requiresTable && !nearTable) continue;
            // At a table only when the thing itself needs one: I do not walk to a table for planks.
            const at = recipe.requiresTable ? nearTable : null;
            const within = lacking.length > 0 && lacking.every((n) => idOf(n.name) != null && bot.recipesFor(idOf(n.name), null, n.need - n.have, at).length > 0);
            if (within && (!plan || shortfall < plan.shortfall)) plan = { def: d, recipe, shortfall };
          }
        }
        if (!plan) {
          if (!best) throw new Error(`${asked} cannot be crafted (it may be smelted, found or traded).`);
          const lacking = best.needs.filter((n) => n.have < n.need).map((n) => `${n.name} (have ${n.have}, need ${n.need})`);
          const needsTable = best.recipe.requiresTable && !nearTable;
          throw new Error([
            lacking.length ? `For ${best.def.name} I lack: ${lacking.join(', ')}.` : null,
            needsTable ? 'It needs a crafting table and I see none within 32 m.' : null,
          ].filter(Boolean).join(' ') || `I cannot craft ${asked} right now.`);
        }
        if (plan.recipe.requiresTable) table = nearTable;
      }
      if (table) {
        const p = table.position;
        // Already within arm's reach: no walk needed.
        if (bot.entity.position.distanceTo(p.offset(0.5, 0.5, 0.5)) > 3.5) {
          await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
        }
      }
      const def = plan.def;
      const recipe = plan.recipe;
      const per = recipe.result?.count ?? 1;
      const times = Math.max(1, Math.ceil(count / per));
      // What the number asked for needs more of than I carry is made first, when what I carry
      // makes it: one step back and no further.
      const onTheWay = [];
      for (const ing of this.#ingredients(bot, recipe)) {
        const lack = ing.need * times - ing.have;
        const id = idOf(ing.name);
        if (lack <= 0 || id == null) continue;
        const sub = bot.recipesFor(id, null, 1, table)[0];
        if (!sub) continue;
        const had = this.#counts(bot).get(ing.name) ?? 0;
        this.busyHands = true;
        try {
          await this.#craftByHand(bot, sub, sub.requiresTable ? table : null, Math.min(16, Math.ceil(lack / (sub.result?.count ?? 1))));
        } finally {
          this.busyHands = false;
        }
        const more = (this.#counts(bot).get(ing.name) ?? 0) - had;
        if (more > 0) onTheWay.push(`${ing.name} x${more}`);
      }
      const before = this.#counts(bot);
      this.busyHands = true;
      let made = 0;
      const have = () => this.#counts(bot).get(def.name) ?? 0;
      try {
        let left = times;
        while (left > 0) {
          this.#check(job);
          const again = bot.recipesFor(def.id, null, 1, table);
          if (!again.length) break;
          const n0 = have();
          const got = await this.#craftByHand(bot, again[0], table, Math.min(left, 16));
          const gained = have() - n0;
          if (!got || gained <= 0) break;
          made += gained;
          left -= Math.max(1, Math.round(gained / per));
        }
      } finally {
        this.busyHands = false;
      }
      const first = onTheWay.length ? ` (first ${onTheWay.join(', ')})` : '';
      if (!made) {
        const lacking = this.#ingredients(bot, recipe).filter((n) => n.have < n.need).map((n) => `${n.name} (have ${n.have}, need ${n.need})`);
        throw new Error(lacking.length ? `For ${def.name} I lack: ${lacking.join(', ')}${first}.` : `I could not craft ${def.name}: the grid gave nothing${first}.`);
      }
      const now = (this.#counts(bot).get(def.name) ?? 0);
      const short = made < count ? `, then ran out of materials (wanted ${count})` : '';
      return `Made ${now - (before.get(def.name) ?? 0)} ${def.name}${first}${short}; I have ${now}`;
    });
  }

  // Crafting by hand, one paced click at a time. mineflayer's own bot.craft
  // fires its clicks without waiting, and Paper 1.21.11 answers every click
  // with a full resync of the window, which lands in the middle of the
  // sequence: results stay uncollected in the output slot, or nothing is made
  // at all. So: pick up a stack, right-click one item into each grid slot the
  // recipe names (`rounds` times for that many crafts), put the rest back,
  // wait for the server to show the result, shift-click it out.
  async #craftByHand(bot, recipe, table, rounds) {
    const pace = 190;
    const win = table ? await bot.openBlock(bot.blockAt(table.position)) : bot.inventory;
    const width = table ? 3 : 2;
    const invStart = table ? 10 : 9;
    const gridSlots = table ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : [1, 2, 3, 4];
    const click = async (slot, button, mode) => { await bot.clickWindow(slot, button, mode); await sleep(pace); };
    try {
      // Which grid slot wants which item.
      const wants = new Map(); // item id -> [grid slots]
      const want = (id, slot) => { if (id != null && id >= 0) wants.set(id, [...(wants.get(id) ?? []), slot]); };
      if (recipe.inShape) {
        recipe.inShape.forEach((row, r) => row.forEach((cell, c) => want(cell?.id, 1 + r * width + c)));
      } else {
        (recipe.ingredients ?? []).forEach((ing, i) => want(ing?.id, gridSlots[i]));
      }
      for (const [id, slots] of wants) {
        let placed = slots.map(() => 0);
        for (let guard = 0; guard < 12 && placed.some((n) => n < rounds); guard++) {
          const source = win.slots.findIndex((s, i) => i >= invStart && s && s.type === id);
          if (source < 0) break;
          await click(source, 0, 0); // pick the stack up
          // One into each slot in turn. Four planks for sticks are two in each of two slots; all
          // four went into the first, none into the second, and nothing was made.
          for (let moved = true; moved && win.selectedItem;) {
            moved = false;
            const least = Math.min(...placed);
            for (let k = 0; k < slots.length && win.selectedItem; k++) {
              if (placed[k] === least && placed[k] < rounds) { await click(slots[k], 1, 0); placed[k]++; moved = true; }
            }
          }
          if (win.selectedItem) await click(source, 0, 0); // the rest goes back
        }
        rounds = Math.min(rounds, ...placed);
        if (rounds <= 0) return false;
      }
      const ready = await until(() => win.slots[0] && win.slots[0].type === recipe.result.id, 1500);
      if (!ready) return false;
      await click(0, 0, 1); // shift-click: every craft the grid holds, straight into the inventory
      await until(() => !win.slots[0], 800);
      return true;
    } finally {
      // Nothing stays behind: not on the cursor, not in the grid.
      try {
        if (win.selectedItem) {
          const empty = win.slots.findIndex((s, i) => i >= invStart && !s);
          if (empty >= 0) await click(empty, 0, 0);
        }
        if (table) {
          bot.closeWindow(win); // the server hands grid leftovers back on close
          await sleep(pace);
        } else {
          for (const slot of gridSlots) if (win.slots[slot]) await click(slot, 0, 1);
        }
      } catch { /* the window is already gone */ }
    }
  }

  /** The item, or every item of a family ("planks" is every kind of planks). */
  #craftable(name) {
    const bot = this.need();
    const wanted = String(name).toLowerCase().trim().replace(/^minecraft:/, '').replace(/\s+/g, '_');
    const exact = bot.registry.itemsByName[wanted];
    if (exact) return [exact];
    const family = Object.values(bot.registry.itemsByName).filter((it) => it.name.endsWith(`_${wanted}`));
    if (!family.length) throw new Error(`I know no item called "${name}".`);
    return family;
  }

  #ingredients(bot, recipe) {
    const need = new Map();
    const add = (id, n = 1) => { if (id != null && id >= 0) need.set(id, (need.get(id) ?? 0) + n); };
    if (recipe.inShape) for (const row of recipe.inShape) for (const cell of row) add(cell?.id, cell?.count ?? 1);
    if (recipe.ingredients) for (const ing of recipe.ingredients) add(ing?.id, Math.abs(ing?.count ?? 1));
    const have = this.#counts(bot);
    return [...need.entries()].map(([id, n]) => {
      const name = bot.registry.items[id]?.name ?? `item ${id}`;
      return { name, need: n, have: have.get(name) ?? 0 };
    });
  }

  /** Put a block from my inventory at x y z. */
  place(itemName, x, y, z) {
    const bot = this.need();
    const def = this.itemByName(itemName);
    const target = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    return this.startJob(`place ${def.name} at ${xyz(target)}`, async (job) => {
      const item = this.carried(def.name)[0];
      if (!item) throw new Error(`I have no ${def.name}.`);
      const there = bot.blockAt(target);
      if (there && !REPLACEABLE.test(there.name)) throw new Error(`There is already ${there.name} at ${xyz(target)}.`);
      let ref = null;
      let face = null;
      for (const [dx, dy, dz] of [[0, -1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0], [0, 1, 0]]) {
        const b = bot.blockAt(target.offset(dx, dy, dz));
        if (b && b.boundingBox === 'block' && !REPLACEABLE.test(b.name)) { ref = b; face = new Vec3(-dx, -dy, -dz); break; }
      }
      if (!ref) throw new Error(`Nothing solid touches ${xyz(target)} to place against.`);
      const goal = goals.GoalPlaceBlock
        ? new goals.GoalPlaceBlock(target, bot.world, { range: 4 })
        : new goals.GoalNear(target.x, target.y, target.z, 3);
      await this.#walkTo(job, goal, target);
      this.busyHands = true;
      try {
        await bot.equip(item, 'hand');
        await bot.placeBlock(ref, face);
      } finally {
        this.busyHands = false;
      }
      return null;
    });
  }

  async equip(itemName, where = 'hand') {
    const bot = this.need();
    const item = this.carried(itemName)[0];
    if (!item) throw new Error(`I have no ${itemName}.`);
    await bot.equip(item, where);
    return item.name;
  }

  // ---------------------------------------------------------------- a cartographer's hands

  /** The item frames I can see, nearest first, with what hangs in each. */
  #frames(bot, radius = 24) {
    const me = bot.entity.position;
    // Which metadata field holds the item differs between versions; it is the one that looks like an item.
    const held = (e) => (e.metadata ?? []).find((m) => m && typeof m === 'object' && 'itemCount' in m) ?? null;
    return Object.values(bot.entities)
      .filter((e) => /item_frame$/.test(e.name ?? '') && e.position && e.position.distanceTo(me) <= radius)
      .map((e) => {
        const h = held(e);
        return { entity: e, cell: e.position.floored(), item: h && h.itemCount > 0 ? (bot.registry.items[h.itemId]?.name ?? `item ${h.itemId}`) : null };
      })
      .sort((a, b) => a.entity.position.distanceTo(me) - b.entity.position.distanceTo(me));
  }

  /**
   * Item frames. With `put`: hang something I carry in the nearest empty frame, or in the one
   * whose cell is x y z. With `take`: take out what hangs in the nearest full one, or in that
   * one. With neither: say what hangs where. A frame's cell is the block of air it sits in.
   */
  frame({ put = null, take = false, x, y, z } = {}) {
    const bot = this.need();
    const all = this.#frames(bot);
    if (!all.length) throw new Error('I see no item frame within 24 m.');
    const tell = () => this.#frames(bot).map((f) => `${xyz(f.cell)}: ${f.item ?? 'empty'}`).join('; ');
    if (!put && !take) return `Item frames within 24 m, nearest first: ${tell()}.`;
    const at = [x, y, z].every(Number.isFinite) ? new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)) : null;
    const choose = (fits) => (at ? all.find((f) => f.cell.equals(at)) : all.find(fits)) ?? null;
    const near = async (job, p) => {
      if (bot.entity.position.distanceTo(p) > 3.5) await this.#walkTo(job, new goals.GoalNear(p.x, p.y, p.z, 2), p);
    };
    const shows = (f) => this.#frames(bot).find((g) => g.entity === f.entity)?.item ?? null;

    if (put) {
      const def = this.itemByName(put);
      const mine = () => this.carried(def.name)[0] ?? (bot.inventory.slots[45]?.type === def.id ? bot.inventory.slots[45] : null);
      if (!mine()) throw new Error(`I have no ${def.name}.`);
      const f = choose((g) => !g.item);
      if (!f) throw new Error(at ? `There is no item frame at ${xyz(at)}. Frames: ${tell()}.` : `Every frame I see already holds something: ${tell()}.`);
      if (f.item) throw new Error(`The frame at ${xyz(f.cell)} already holds ${f.item}.`);
      return this.startJob(`hang ${def.name} in the frame at ${xyz(f.cell)}`, async (job) => {
        await near(job, f.entity.position);
        this.busyHands = true;
        try {
          await bot.equip(mine(), 'hand');
          await sleep(250);
          await bot.lookAt(f.entity.position, true);
          rightClick(bot, f.entity);
          if (!(await until(() => shows(f) === def.name, 2500))) throw new Error(`I used the ${def.name} on the frame at ${xyz(f.cell)} and it did not take it.`);
        } finally {
          this.busyHands = false;
        }
        return null;
      });
    }

    const f = choose((g) => !!g.item);
    if (!f) throw new Error(at ? `There is no item frame at ${xyz(at)}. Frames: ${tell()}.` : `Every frame I see is empty: ${tell()}.`);
    if (!f.item) throw new Error(`The frame at ${xyz(f.cell)} is empty.`);
    const what = f.item;
    return this.startJob(`take the ${what} out of the frame at ${xyz(f.cell)}`, async (job) => {
      const p = f.entity.position;
      await near(job, p);
      const before = this.#counts(bot);
      const offHandBefore = bot.inventory.slots[45]?.name ?? null;
      this.busyHands = true;
      try {
        await bot.lookAt(p, true);
        await sleep(200);
        bot.attack(f.entity); // one blow and the thing drops; a second would take the frame down
        await until(() => !shows(f), 2000);
      } finally {
        this.busyHands = false;
      }
      if (shows(f)) throw new Error(`I struck the frame at ${xyz(f.cell)} and the ${what} still hangs in it.`);
      const got = () => this.#gained(before, this.#counts(bot)) || (bot.inventory.slots[45]?.name === what && offHandBefore !== what ? what : '');
      for (let i = 0; i < 3 && !got(); i++) { await sleep(500); await this.#pickUp(job, p, 5); }
      await until(() => !!got(), 1500);
      if (!got()) throw new Error(`The ${what} is out of the frame and lies near ${xyz(f.cell)}, and I did not get it into my pockets${bot.inventory.emptySlotCount() === 0 ? ': they are full' : ''}.`);
      return `I have the ${what}; the frame hangs where it was`;
    });
  }

  /**
   * At the nearest cartography table, zoom the map I carry one step out. It costs one paper, and
   * what comes out is a new, empty sheet with a new number: the game keeps the old drawing on
   * the old sheet. Four steps from a new map to the largest (2048 blocks across).
   */
  zoomMap() {
    const bot = this.need();
    const tableId = bot.registry.blocksByName.cartography_table?.id;
    const found = tableId != null ? bot.findBlocks({ matching: tableId, maxDistance: 32, count: 4 }) : [];
    if (!found.length) throw new Error('I see no cartography table within 32 m.');
    const mapOf = () => [...new Set([bot.heldItem, bot.inventory.slots[45], ...bot.inventory.items()])].find((i) => i?.name === 'filled_map') ?? null;
    const idOf = (item) => (item?.components ?? []).find((c) => c.type === 'map_id')?.data;
    if (!mapOf()) throw new Error('I carry no map.');
    if (!this.carried('paper').length) throw new Error('Zooming a map out takes one paper, and I have none.');
    const me = bot.entity.position;
    const p = found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    return this.startJob('zoom the map out one step', async (job) => {
      await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
      const oldId = idOf(mapOf());
      const old = this.maps.get(oldId);
      if (old?.scale >= 4) throw new Error(`Map ${oldId} is at the largest scale already (4 of 4, ${old.across} blocks across).`);
      const open = async () => { const w = await bot.openBlock(bot.blockAt(p)); await sleep(300); return w; };
      this.busyHands = true;
      let win = null;
      try {
        // A table's window shows my pockets, not my other hand.
        if (bot.inventory.slots[45]?.name === 'filled_map') { await bot.equip(bot.inventory.slots[45], 'hand'); await sleep(300); }
        win = await open();
        const find = (name) => { for (let i = win.inventoryStart; i < win.slots.length; i++) if (win.slots[i]?.name === name) return i; return -1; };
        const click = async (slot, button, mode) => { await bot.clickWindow(slot, button, mode); await sleep(220); };
        const mapSlot = find('filled_map');
        const paperSlot = find('paper');
        if (mapSlot < 0 || paperSlot < 0) throw new Error('The table does not show me my map and my paper.');
        await click(mapSlot, 0, 0);
        await click(0, 0, 0); // the map into the upper slot
        await click(paperSlot, 0, 0);
        await click(1, 1, 0); // one paper into the lower
        if (win.selectedItem) await click(paperSlot, 0, 0);
        if (!(await until(() => !!win.slots[2], 1500))) throw new Error('The table gives nothing for this map: it is at the largest scale already, or it is locked.');
        await click(2, 0, 1); // the new sheet, straight into my pockets
        await until(() => !win.slots[2], 800);
      } finally {
        try {
          if (win) {
            for (const slot of [0, 1]) if (win.slots[slot]) await bot.clickWindow(slot, 0, 1); // nothing stays on the table
            bot.closeWindow(win);
          }
        } catch { /* the window is gone already */ }
        this.busyHands = false;
      }
      await sleep(500);
      // The new sheet has a new number. If my pockets still say the old one, a second look at
      // the table's window sets them right (see staleAfterClose).
      if (idOf(mapOf()) === oldId) {
        try { const again = await open(); bot.closeWindow(again); await sleep(400); } catch { /* as it is */ }
      }
      const newId = idOf(mapOf());
      if (!Number.isInteger(newId) || newId === oldId) return 'The table took the paper and gave a map back, but my pockets still show the old number; read_map after a moment';
      await until(() => !!this.maps.get(newId), 2000);
      const sheet = this.maps.get(newId);
      const paper = this.carried('paper').reduce((n, it) => n + it.count, 0);
      return `The map is now map ${newId}${sheet ? `, scale ${sheet.scale} of 4, ${sheet.across} blocks across` : ''}: an empty sheet (the old drawing stayed on map ${oldId}). Paper left: ${paper}`;
    });
  }

  /** Walk to a player and toss them items. */
  give(player, itemName, count = 1) {
    const bot = this.need();
    const name = this.playerName(player);
    if (!bot.players[name].entity && !this.whereabouts(name)) this.playerEntity(name); // says why not
    const def = this.itemByName(itemName);
    const have = this.carried(def.name).reduce((n, it) => n + it.count, 0);
    if (!have) throw new Error(`I have no ${def.name}.`);
    const n = Math.min(count, have);
    return this.startJob(`give ${n} ${def.name} to ${name}`, async (job) => {
      const entity = await this.#reach(job, name, 3);
      // A thing I let go leaves me 0.3 a tick where I look, and for two seconds nobody can pick
      // it up; after that it goes to whoever stands within a block of it. Tossed level from close
      // by it flew past them (on ice it slid on into the water); tossed at their feet from a step
      // and a half it came down at mine, and I took my own gift back, twice in one day. So: from
      // about three blocks, at the pitch that brings it down at their feet (tossPitch).
      const flat = () => Math.hypot(entity.position.x - bot.entity.position.x, entity.position.z - bot.entity.position.z);
      if (flat() < 2.4) {
        // They came closer, or I did: back to three blocks, where the ground allows.
        const me = bot.entity.position;
        const len = flat() || 1;
        const back = 2.9 - flat();
        const spot = me.offset(((me.x - entity.position.x) / len) * back, 0, ((me.z - entity.position.z) / len) * back);
        const cell = spot.floored();
        const solid = (p) => bot.blockAt(p)?.boundingBox === 'block';
        if (solid(cell.offset(0, -1, 0)) && !solid(cell) && !solid(cell.offset(0, 1, 0))) await this.#stepTo(bot, spot.x, spot.z, 0.3, 1500);
      }
      const yaw = Math.atan2(bot.entity.position.x - entity.position.x, bot.entity.position.z - entity.position.z);
      // It slides a third of a block on after landing; and never aim nearer than a block from me.
      await bot.look(yaw, tossPitch(Math.max(1, flat() - 0.4), entity.position.y - bot.entity.position.y), true);
      await sleep(200); // the server lets it go where it last heard me look, so it must have heard
      // Where they stood when I let it go: they may walk off, and the thing stays here.
      const at = entity.position.clone();
      const lying = () => Object.values(bot.entities).filter((e) => e.name === 'item' && e.getDroppedItem?.()?.name === def.name && e.position.distanceTo(at) < 5);
      const before = new Set(lying().map((e) => e.id));
      await bot.toss(def.id, null, n);
      // A gift is given when it is taken: I stand and watch it. (Once I also walked off across my
      // own gift and took it back without knowing.)
      await until(() => lying().some((e) => !before.has(e.id)), 1500);
      const mine = () => lying().filter((e) => !before.has(e.id));
      const ids = new Set(mine().map((e) => e.id));
      let by = null; // who the server says picked it up
      const seen = (collector, collected) => { if (ids.has(collected?.id)) by = collector?.username ?? 'someone'; };
      bot.on('playerCollect', seen);
      try {
        await until(() => by || !mine().length, 8000);
        if (!by) await sleep(150); // the word of who took it can come a moment after the thing is gone
      } finally { bot.removeListener('playerCollect', seen); }
      // Still lying there: I go on watching it, and hear who picks it up in the end.
      for (const e of mine()) this.gifts.set(e.id, { item: def.name, to: name });
      return giftReport({ item: def.name, to: name, me: bot.username, n, wanted: count, by, lying: mine().length > 0 });
    });
  }

  /** Open the nearest container (or the one at x y z), list it, and move items. */
  chest({ x, y, z, put = [], take = [] } = {}) {
    const bot = this.need();
    let block;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      block = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
      if (!block) throw new Error('That spot is not loaded.');
    } else {
      const ids = Object.values(bot.registry.blocksByName).filter((b) => /^(trapped_)?chest$|^barrel$|shulker_box$/.test(b.name)).map((b) => b.id);
      block = bot.findBlock({ matching: ids, maxDistance: 32 });
      if (!block) throw new Error('I see no chest or barrel within 32 m.');
    }
    const p = block.position;
    return this.startJob(`open the ${block.name} at ${xyz(p)}`, async (job) => {
      await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
      this.busyHands = true;
      const notes = [];
      let box;
      try {
        box = await bot.openContainer(bot.blockAt(p));
        for (const { item, count } of put) {
          const def = this.itemByName(item);
          const have = box.items().filter((it) => it.type === def.id).reduce((n, it) => n + it.count, 0);
          const n = Math.min(count ?? have, have);
          if (!n) { notes.push(`no ${def.name} to put in`); continue; }
          await box.deposit(def.id, null, n);
          notes.push(`put in ${def.name} x${n}`);
        }
        for (const { item, count } of take) {
          const def = this.itemByName(item);
          const there = box.containerItems().filter((it) => it.type === def.id).reduce((n, it) => n + it.count, 0);
          const n = Math.min(count ?? there, there);
          if (!n) { notes.push(`no ${def.name} inside`); continue; }
          await box.withdraw(def.id, null, n);
          notes.push(`took ${def.name} x${n}`);
        }
        const inside = new Map();
        for (const it of box.containerItems()) inside.set(it.name, (inside.get(it.name) ?? 0) + it.count);
        const list = [...inside.entries()].map(([n, c]) => (c > 1 ? `${n} x${c}` : n)).join(', ');
        notes.push(`It now holds: ${list || 'nothing'}`);
      } finally {
        try { box?.close(); } catch { /* closed */ }
        this.busyHands = false;
      }
      return notes.join('. ');
    });
  }

  /** @param o { habit } a sentence saying why, when the body goes to bed by itself */
  sleepInBed(x, y, z, { habit } = {}) {
    const bot = this.need();
    let bed;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      bed = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
      if (!bed || !/_bed$/.test(bed.name)) throw new Error(`There is no bed at ${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}.`);
    } else {
      const ids = Object.values(bot.registry.blocksByName).filter((b) => /_bed$/.test(b.name)).map((b) => b.id);
      bed = bot.findBlock({ matching: ids, maxDistance: 32 });
      if (!bed) throw new Error('I see no bed within 32 m.');
    }
    const p = bed.position;
    return this.startJob(`sleep in the bed at ${xyz(p)}`, async (job) => {
      await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
      await bot.sleep(bot.blockAt(p));
      return habit ?? 'I am in bed';
    }, { toBed: true, quiet: Boolean(habit) });
  }

  /** Right-click a block: a door, a lever, a button. */
  useBlock(x, y, z) {
    const bot = this.need();
    const p = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    const block = bot.blockAt(p);
    if (!block) throw new Error('That spot is not loaded.');
    return this.startJob(`use the ${block.name} at ${xyz(p)}`, async (job) => {
      await this.#walkTo(job, new goals.GoalGetToBlock(p.x, p.y, p.z), p);
      await bot.activateBlock(bot.blockAt(p));
      return null;
    });
  }

  // ---------------------------------------------------------------- doors

  // A fence gate is a door one block high: it opens by hand, is passed along the way it faces,
  // and is closed behind me the same way. (A trapdoor is neither.)
  #doorAt(bot, pos) {
    const b = bot.blockAt(pos, true);
    if (!b || !DOORWAY.test(b.name)) return null;
    const props = b.getProperties?.() ?? {};
    const lower = props.half === 'upper' ? pos.offset(0, -1, 0) : pos.clone();
    return { name: b.name, lower, props };
  }

  #doorOpen(bot, lower) {
    const p = bot.blockAt(lower, true)?.getProperties?.() ?? {};
    return p.open === true || p.open === 'true';
  }

  /**
   * The nearest door or gate to a point. `only` narrows it to 'door' or 'gate'; `skip` holds the
   * ones already tried (their lower block, as a string).
   */
  #nearestDoor(bot, from, radius = 12, options = {}) {
    return this.#doorsNear(bot, from, radius, options)[0] ?? null;
  }

  /** The doors and gates about a point, the nearest first (a door's two halves count once). */
  #doorsNear(bot, from, radius = 12, { skip = null, only = null, count = 48 } = {}) {
    const ids = Object.values(bot.registry.blocksByName).filter((b) => DOORWAY.test(b.name)).map((b) => b.id);
    const found = bot.findBlocks({ matching: ids, point: from, maxDistance: radius, count: 160 });
    const doors = new Map();
    for (const p of found) {
      const door = this.#doorAt(bot, p);
      if (!door || skip?.has(door.lower.toString()) || doors.has(door.lower.toString())) continue;
      if (only && (only === 'gate') !== /_gate$/.test(door.name)) continue;
      doors.set(door.lower.toString(), { ...door, d: door.lower.distanceTo(from) });
    }
    return [...doors.values()].sort((a, b) => a.d - b.d).slice(0, count);
  }

  /**
   * The doors and gates worth trying when a walk finds no way: by me and by where I am going, a
   * door within a house's reach and a gate within a field's, the nearest to me first. Nearest in
   * a straight line is not the one I can get to (outside a fence, a cottage door behind it is
   * nearer than the gate), so each is tried in turn and a wrong one is given up quickly.
   */
  #doorways(bot, dest, skip, { shutIn = true } = {}) {
    const here = bot.entity.position;
    // Inside a fence (me, or the place I am going to): three gates, not the nearest alone, and
    // from across the whole field. In a fenced field of thirty by fifty the nearest was the gate
    // of a small garden I could not get to, it stayed the nearest, and the field's own gate never
    // had its turn; and from the field's far corner that gate was forty-six blocks off, when I
    // looked forty (2026-12-13). In the open, only the nearest gate close by, as it has been:
    // with three gates from sixty-four blocks off, a walk that could not succeed (to a spot up a
    // tree) toured the gates and ended inside the field, forty blocks from where it began.
    const gates = (from) => (this.fencedIn(from)
      ? this.#doorsNear(bot, from, 64, { skip, only: 'gate', count: 3 })
      : [this.#nearestDoor(bot, from, 40, { skip, only: 'gate' })]);
    return [
      // A door beside me matters only if I am shut in. Out in the open it is somebody's house,
      // or my own lighthouse: on the first try the body walked into that and closed the door.
      shutIn && this.#nearestDoor(bot, here, 12, { skip, only: 'door' }),
      ...gates(here),
      dest && this.#nearestDoor(bot, dest, 12, { skip, only: 'door' }),
      ...(dest ? gates(dest) : []),
    ]
      .filter(Boolean)
      .filter((d, i, all) => all.findIndex((o) => o.lower.equals(d.lower)) === i)
      .sort((a, b) => a.lower.distanceTo(here) - b.lower.distanceTo(here));
  }

  /**
   * Is this place inside a fence? Legs that set out from it (level, one up, three down at most)
   * and never get more than `reach` blocks away, whichever way they go, are fenced in: fences,
   * walls and gates are too tall to step onto, a door is a wall, and water bears me like ground
   * (a pond lies inside the fence, the sea runs on). A place not loaded, or more ground than a
   * field has, and I do not call it fenced.
   */
  fencedIn(from = this.bot.entity.position, reach = 64) {
    const bot = this.bot;
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    const solid = (b) => b?.boundingBox === 'block';
    const free = (b) => !!b && !solid(b);
    const stand = (x, y, z) => {
      const below = at(x, y - 1, z);
      // Water bears me as ground does: I swim across a pond, and a river or the sea runs on past the limit.
      return ((solid(below) && !TALL.test(below.name)) || isWater(below?.name)) && free(at(x, y, z)) && free(at(x, y + 1, z));
    };
    const x0 = Math.floor(from.x), z0 = Math.floor(from.z);
    let y0 = null;
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
      const y = Math.floor(from.y + 0.01) + dy;
      if (stand(x0, y, z0)) { y0 = y; break; }
    }
    if (y0 === null) return false; // nowhere to stand there (water, a wall, the air): I cannot tell
    const seen = new Set([`${x0},${y0},${z0}`]);
    const stack = [[x0, y0, z0]]; // the last found first: in the open that runs straight out to the limit
    for (let n = 0; stack.length; n++) {
      if (n > 6000) return false;
      const [cx, cy, cz] = stack.pop();
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cx + dx, z = cz + dz;
        const beside = at(x, cy, z);
        if (!beside) return false;
        let y = null;
        if (stand(x, cy + 1, z) && free(at(cx, cy + 2, cz))) y = cy + 1;
        else {
          for (let d = 0; d <= 3; d++) {
            const b = at(x, cy - d, z);
            if (!b) return false;
            if (!free(b) || (d === 0 && !free(at(x, cy + 1, z)))) break;
            if (stand(x, cy - d, z)) { y = cy - d; break; }
          }
        }
        if (y === null) continue;
        const k = `${x},${y},${z}`;
        if (seen.has(k)) continue;
        if (Math.max(Math.abs(x - x0), Math.abs(z - z0)) > reach) return false;
        seen.add(k);
        stack.push([x, y, z]);
      }
    }
    return true;
  }

  /** Small steps straight at a point, by hand: for the two blocks of a doorway the pathfinder cannot do. */
  async #stepTo(bot, x, z, tolerance = 0.22, ms = 4000) {
    const end = Date.now() + ms;
    const off = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z);
    try {
      while (Date.now() < end) {
        const d = off();
        if (d < tolerance) return true;
        await bot.lookAt(new Vec3(x, bot.entity.position.y + 1.62, z), true);
        // Walking pace overshoots a mark this small and swings back and
        // forth across it. Near the mark: sneak, in short pulses.
        const close = d < 0.8;
        bot.setControlState('sneak', close);
        bot.setControlState('forward', true);
        await sleep(close ? 60 : 90);
        if (close) { bot.setControlState('forward', false); await sleep(50); }
      }
      return off() < tolerance * 1.6;
    } finally {
      bot.setControlState('forward', false);
      bot.setControlState('sneak', false);
      await sleep(120);
    }
  }

  // Through a door: walk to my side of it, open it, step through, close it
  // behind me. mineflayer-pathfinder cannot pass doors on this version, so
  // walks that end in "no way" try this once by themselves (see #walkTo).
  async #throughDoor(job, bot, door, { think = 8000 } = {}) {
    if (/^iron_/.test(door.name)) throw new Error(`The ${door.name} at ${xyz(door.lower)} does not open by hand.`);
    const facing = door.props.facing;
    const alongX = facing === 'east' || facing === 'west';
    const a = alongX ? door.lower.offset(-1, 0, 0) : door.lower.offset(0, 0, -1);
    const b = alongX ? door.lower.offset(1, 0, 0) : door.lower.offset(0, 0, 1);
    const centreOf = (c) => c.offset(0.5, 0, 0.5);
    const off = (c) => bot.entity.position.distanceTo(centreOf(c));
    // My side of the door is the side I can walk to. Straight-line distance
    // does not say: standing outside a wall, the inside can be the nearer.
    let near = null;
    let far = null;
    // Already in the door's own cell? A closed door is a thin slab on one edge of its cell (the
    // edge away from where it faces), and from the other side a body walks right up to it, half a
    // block into the cell. Then both neighbours are one step away, the nearer one says nothing,
    // and the body once stood there wanting to line up on the far side of a closed door.
    const feet = bot.entity.position.floored();
    if (feet.x === door.lower.x && feet.z === door.lower.z && Math.abs(feet.y - door.lower.y) <= 1 && !this.#doorOpen(bot, door.lower)) {
      if (/_fence_gate$/.test(door.name)) {
        // A gate stands in the middle of its cell: I am on the side I am on.
        const c = alongX ? bot.entity.position.x - (door.lower.x + 0.5) : bot.entity.position.z - (door.lower.z + 0.5);
        [near, far] = c < 0 ? [a, b] : [b, a];
      } else {
        const [dx, dz] = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }[facing] ?? [0, 0];
        if (dx || dz) { near = door.lower.offset(dx, 0, dz); far = door.lower.offset(-dx, 0, -dz); }
      }
    }
    for (const [side, other] of near ? [] : off(a) <= off(b) ? [[a, b], [b, a]] : [[b, a], [a, b]]) {
      if (off(side) > 1.2) {
        try {
          // One search, no second tries, but long enough for a door a field away.
          await this.#walk(job, new goals.GoalNear(side.x, side.y, side.z, 1), { patient: false, think });
        } catch (e) {
          if (job.cancelled) throw e;
          continue;
        }
        if (off(side) > 2.2) continue;
      }
      near = side;
      far = other;
      break;
    }
    if (!near) throw new Error(`I could not get to either side of the ${door.name} at ${xyz(door.lower)}.`);
    this.busyHands = true;
    try {
      // Pressed against a closed door the body stands 0.2 from the middle of
      // its cell, so "lined up" has to allow for that.
      if (!(await this.#stepTo(bot, near.x + 0.5, near.z + 0.5, 0.3, 3500))) {
        const p = bot.entity.position;
        throw new Error(`I could not line up with the ${door.name} at ${xyz(door.lower)} (I am at ${p.x.toFixed(2)} ${p.z.toFixed(2)}, wanted ${near.x + 0.5} ${near.z + 0.5}).`);
      }
      if (!this.#doorOpen(bot, door.lower)) {
        await bot.lookAt(door.lower.offset(0.5, 1, 0.5), true);
        await bot.activateBlock(bot.blockAt(door.lower));
        await until(() => this.#doorOpen(bot, door.lower), 800);
      }
      if (!this.#doorOpen(bot, door.lower)) throw new Error(`The ${door.name} at ${xyz(door.lower)} would not open.`);
      const through = await this.#stepTo(bot, far.x + 0.5, far.z + 0.5, 0.25, 4500);
      // Close it behind me, whichever way it ended.
      if (this.#doorOpen(bot, door.lower)) {
        await bot.lookAt(door.lower.offset(0.5, 1, 0.5), true);
        await bot.activateBlock(bot.blockAt(door.lower));
        await sleep(250);
      }
      if (!through) throw new Error(`I could not get through the ${door.name} at ${xyz(door.lower)}.`);
    } finally {
      this.busyHands = false;
      bot.clearControlStates();
    }
    this.#check(job);
  }

  /** Walk through the nearest door, or the one at x y z. */
  passDoor(x, y, z) {
    const bot = this.need();
    let door;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      door = this.#doorAt(bot, new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
      if (!door) throw new Error(`There is no door at ${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}.`);
    } else {
      door = this.#nearestDoor(bot, bot.entity.position, 16);
      if (!door) throw new Error('I see no door within 16 m.');
    }
    return this.startJob(`go through the ${door.name} at ${xyz(door.lower)}`, async (job) => {
      await this.#throughDoor(job, bot, door);
      return `I am at ${xyz(bot.entity.position)}, and the door is closed behind me`;
    }, { kind: 'walk' });
  }

  // A walk that may meet a door or a gate. When the pathfinder finds no way, the one that lies
  // nearest is passed by hand, and the walk is tried again. From a cottage inside a fenced field
  // to a bed in another house that is three of them: door, gate, door.
  async #walkTo(job, goal, dest) {
    const bot = this.bot;
    const tried = new Set();
    let swam = false;
    // The nearest untried one by me (I may be shut in) and by where I am going (it may be shut
    // in), each at most once. A gate is looked for across a whole field.
    // The door beside me counts only when I am shut in (#shutIn: no way twelve blocks off). It
    // used to count whenever the walk that failed took me nowhere, and on 2026-12-12, twice, a
    // long walk to my lighthouse chest went in at the north door of a friend's house that only
    // stood in the way, and gave up just inside its closed south door: crossing the room toward
    // the chest was not "nowhere", so by then the door beside me no longer counted.
    const doors = (shutIn) => (dest ? this.#doorways(bot, dest, tried, { shutIn }) : []);
    let leapt = false;
    for (let attempt = 0; ; attempt++) {
      try {
        // Any door about, mine or not, and a search that does not find a way quickly is probably
        // looking at a wall it cannot open.
        await this.#walk(job, goal, { patient: doors(true).length === 0 });
        return;
      } catch (e) {
        if (job.cancelled || attempt >= 5 || !dest) throw e;
        // In the water with no way found: the pathfinder will not plan the hop a swimmer makes
        // onto a stone level with the surface. Make it by hand, once, and walk on from there.
        if (!swam && bot.entity.isInWater) {
          swam = true;
          if (await this.#ashore(job, bot, dest)) continue;
        }
        const candidates = doors(this.#shutIn(bot, dest.x, dest.z));
        let passed = false;
        this.log(`walk found no way at ${xyz(bot.entity.position)} (${e?.name ?? ''} ${e?.message ?? e}); doors to try: ${candidates.map((d) => xyz(d.lower)).join(', ') || 'none'}`);
        for (const door of candidates) {
          try {
            await this.#throughDoor(job, bot, door, { think: 3000 });
            // Only one I have been through is done with: one I could not reach from here (a
            // cottage door seen through a fence) may be the very one I need after the gate.
            tried.add(door.lower.toString());
            passed = true;
            break;
          } catch (doorError) {
            if (job.cancelled) throw doorError;
            this.log(`door at ${xyz(door.lower)}: ${doorError?.message ?? doorError}`);
          }
        }
        // Nothing passed, and the legs are only legs (no digging, no building): up high, a jump.
        if (!passed && !leapt && this.#plainLegs(bot)) {
          leapt = true;
          // The pathfinder's goal has a y only where one was asked for (not "go to x z").
          if (await this.#leap(job, bot, { x: goal.x ?? dest?.x, z: goal.z ?? dest?.z, y: goal.y })) continue;
        }
        if (!passed) throw e;
      }
    }
  }

  /** Is this walk on legs alone, with no digging and no building allowed? */
  #plainLegs(bot) {
    const m = bot.pathfinder.movements;
    return !!m && !m.canDig && !m.allow1by1towers;
  }

  /**
   * A leap of last resort, by hand (see chooseLeap), and only when I am stranded on a perch. Near
   * the edge of a cliff, a pit or a ravine is not stranded: on 2026-12-08 I walked into a ravine
   * forty blocks deep and could not get out, and a walk that fails there for another reason (a
   * chest sealed in rock) must not end with a jump into the hole beside the path. So first the
   * places my legs reach from here, by their own moves (level, one up, three down at most). If
   * every way off them is a wall or a drop of four or more, I am stranded on a perch: the edges of
   * all of it are measured, each from its own level, so a lower ledge gives a cheaper jump. If
   * they reach eight blocks off, my legs go on: that is open ground beside a ravine, but it is
   * also the joined crowns of a dark forest, where I sat fourteen blocks up while the leaves ran
   * on for dozens of blocks. What tells them apart is where I am going, so then only a landing
   * about the goal's ground level counts (nearGoal), and with the goal's level unknown nothing
   * is done. Stranded or not, a landing far under where I am going is never taken (notPastGoal):
   * underground a stretch of mine corridor is a perch too. True when I jumped; false when nothing was done; when I will not jump, an error
   * that says how high, what it would cost, and that dig would take me down.
   * @param goal where the walk was going: { x, z, y? } (a pathfinder goal will do)
   */
  async #leap(job, bot, goal = null) {
    const me = bot.entity.position;
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    const solid = (b) => b?.boundingBox === 'block';
    const free = (x, y, z) => { const b = at(x, y, z); return !!b && !solid(b) && !isWater(b.name) && !LEAP_HAZARDS.has(b.name); };
    const stand = (x, y, z) => solid(at(x, y - 1, z)) && free(x, y, z) && free(x, y + 1, z);
    const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const x0 = Math.floor(me.x), y0 = Math.floor(me.y + 0.01), z0 = Math.floor(me.z);
    if (!stand(x0, y0, z0)) return false; // on a ladder, in water, on a slab: not a perch I can judge
    const key = (c) => `${c.x},${c.y},${c.z}`;
    const start = { x: x0, y: y0, z: z0, from: null, steps: 0 };
    const reached = new Map([[key(start), start]]);
    const queue = [start];
    const landings = [];
    let open = false; // my legs go on beyond what I flood
    while (queue.length) {
      const c = queue.shift();
      for (const [dx, dz] of SIDES) {
        const x = c.x + dx, z = c.z + dz;
        if (!at(x, c.y, z) || !at(x, c.y - 4, z)) { open = true; continue; } // not loaded: I cannot tell, so I am not stranded
        let next = null;
        if (stand(x, c.y + 1, z) && free(c.x, c.y + 2, c.z)) next = { x, y: c.y + 1, z };
        else if (free(x, c.y, z) && free(x, c.y + 1, z)) {
          // Into that column and down it: three blocks are a step, four are a fall.
          let y = c.y;
          while (y > c.y - 4 && free(x, y - 1, z)) y--;
          const below = at(x, y - 1, z);
          if (c.y - y <= 3) {
            if (solid(below)) next = { x, y, z };
            else if (isWater(below?.name)) open = true; // water a step down: my legs could go in, I am not stranded
            // a hazard a step down is no way, and no landing either
          } else {
            // An edge of where my legs reach: what lies below, from this level.
            for (let yy = c.y - 1; yy >= c.y - 64; yy--) {
              const b = at(x, yy, z);
              if (!b) break; // not loaded: not a place to jump to
              const wet = isWater(b.name);
              if (!wet && !solid(b) && !LEAP_HAZARDS.has(b.name)) continue;
              // What lies at the landing and beside it, at its level and the one above.
              let hazard = false;
              for (let ax = -1; ax <= 1 && !hazard; ax++) for (let az = -1; az <= 1 && !hazard; az++) for (const ay of [0, 1]) {
                const n = at(x + ax, yy + ay, z + az)?.name;
                if (LEAP_HAZARDS.has(n)) { hazard = n; break; }
              }
              // Water only where it is open: a fall that drifts a little must still end in it.
              if (wet && !SIDES.every(([ax, az]) => isWater(at(x + ax, yy, z + az)?.name))) break;
              // Ground only where I can walk away from it: the floor of a shaft is a trap, not a landing.
              if (!wet && !hazard && !SIDES.some(([ax, az]) => free(x + ax, yy + 1, z + az) && free(x + ax, yy + 2, z + az))) break;
              landings.push({ edge: c, x, z, y: yy + 1, fall: c.y - (yy + 1), water: wet, hazard, distance: c.steps + 1 });
              break;
            }
          }
        }
        if (!next || reached.has(key(next))) continue;
        // Eight blocks off, or far up or down, and my legs still go on: not a perch. (Eight: from
        // the middle of a sheet of crowns fifteen across, its edge is seven off.)
        if (Math.max(Math.abs(next.x - x0), Math.abs(next.z - z0)) > 8 || Math.abs(next.y - y0) > 12) { open = true; continue; }
        next.from = c;
        next.steps = c.steps + 1;
        reached.set(key(next), next);
        queue.push(next);
      }
    }
    // The goal's ground level is the y it was given, or else the first place my legs could stand
    // in its column, looking down from a little above my own level.
    let level = Number.isFinite(goal?.y) ? Math.floor(goal.y) : null;
    if (level === null && Number.isFinite(goal?.x) && Number.isFinite(goal?.z)) {
      const gx = Math.floor(goal.x), gz = Math.floor(goal.z);
      for (let y = y0 + 4; y >= y0 - 64; y--) {
        if (!at(gx, y - 1, gz)) break; // not loaded: unknown
        if (stand(gx, y, gz)) { level = y; break; }
      }
    }
    // Not stranded: a jump only down to where I am going. Stranded: any way down, but never past
    // where I am going (in a mine, a stretch of corridor is a perch, and the shaft beside it leads
    // away from a goal that lies level with me).
    const candidates = open ? nearGoal(landings, level) : notPastGoal(landings, level);
    const health = Math.round(bot.health ?? 20);
    const choice = chooseLeap(candidates, health);
    if (!choice) return false;
    if (!choice.jump) {
      const l = choice.landing;
      const where = l.edge.y === y0 ? 'I stand' : 'the lowest edge I can get to stands';
      const e = new Error(choice.why === 'hazard'
        ? `I see no way down on foot. ${where[0].toUpperCase()}${where.slice(1)} ${l.fall} blocks up, and below there is ${l.hazard.replace(/_/g, ' ')} where I would land. With dig I could make my own way down.`
        : `I see no way down on foot. ${where[0].toUpperCase()}${where.slice(1)} ${l.fall} blocks above the ground, and a jump would cost ${choice.cost} of my ${health} health${choice.cost >= health ? ', more than I have' : `, leaving ${health - choice.cost}`}. With dig I could make my own way down.`);
      e.name = 'NoLeap';
      throw e;
    }
    // To the edge by the legs' own moves, by hand: walking, a hop up, a step down; then off.
    const l = choice.landing;
    const path = [];
    for (let c = l.edge; c?.from; c = c.from) path.unshift(c);
    for (const c of path) {
      this.#check(job);
      const end = Date.now() + 3000;
      try {
        for (;;) {
          const p = bot.entity.position;
          if (Math.floor(p.x) === c.x && Math.floor(p.z) === c.z && bot.entity.onGround && Math.abs(p.y - c.y) < 0.6) break;
          if (Date.now() > end) return false;
          await bot.lookAt(new Vec3(c.x + 0.5, p.y + 1.62, c.z + 0.5), true);
          bot.setControlState('forward', true);
          bot.setControlState('jump', c.y > Math.floor(p.y + 0.01) && bot.entity.onGround);
          await sleep(50);
        }
      } finally {
        bot.clearControlStates();
      }
      // In the middle of the cell (sneaking near the mark keeps me on it).
      if (!(await this.#stepTo(bot, c.x + 0.5, c.z + 0.5, 0.3, 3000))) return false;
    }
    const top = bot.entity.position.y;
    const before = bot.health ?? 20;
    // The lowest the server puts me at, as I land: health creeps back within the second (on
    // peaceful the first jump read 3 where the fall had taken 5).
    let lowest = before;
    const onHealth = () => { lowest = Math.min(lowest, bot.health ?? lowest); };
    bot.on('health', onHealth);
    let landed = null;
    this.busyHands = true;
    try {
      await bot.lookAt(new Vec3(l.x + 0.5, top + 1.62, l.z + 0.5), true);
      bot.setControlState('sneak', false);
      bot.setControlState('forward', true);
      await until(() => !bot.entity.onGround, 2000);
      // Off the edge: no more pushing, so that I come down in the column I chose.
      bot.setControlState('forward', false);
      await until(() => bot.entity.onGround || bot.entity.isInWater, 6000);
      landed = bot.entity.position.y; // in water I go on sinking a little; the fall ended here
      await sleep(700); // the server's word on my health comes a moment later
    } finally {
      bot.removeListener('health', onHealth);
      this.busyHands = false;
      bot.clearControlStates();
    }
    this.#check(job);
    // Into water, the fall is to its surface: by the time I am seen in it I have sunk to the bottom.
    const fell = l.water ? l.fall : Math.round(top - (landed ?? bot.entity.position.y));
    const lost = Math.max(0, Math.round(before - lowest));
    const said = l.water ? `I jumped down ${fell} blocks into water; it cost nothing.` : `I jumped down ${fell} blocks; it cost ${lost} health.`;
    (job.told ??= []).push(said);
    this.log(said);
    return true;
  }

  /**
   * Out of the water by hand: to the nearest stone whose top lies at the water line (a beach, a
   * landing stone), on the side I am going, and up onto it. True when I stand on ground.
   * A ledge a whole block above the sea cannot be climbed by anyone, and is not tried.
   */
  async #ashore(job, bot, toward) {
    const me = bot.entity.position;
    const name = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name;
    const solid = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.boundingBox === 'block';
    const open = (x, y, z) => { const b = bot.blockAt(new Vec3(x, y, z), false); return !!b && b.boundingBox !== 'block' && !isWater(b.name) && b.name !== 'lava'; };
    // the course the water's surface lies in, in my own column
    let wy = Math.floor(me.y + 0.2);
    while (isWater(name(Math.floor(me.x), wy + 1, Math.floor(me.z)))) wy++;
    if (!isWater(name(Math.floor(me.x), wy, Math.floor(me.z)))) wy--;
    if (!isWater(name(Math.floor(me.x), wy, Math.floor(me.z)))) return false;
    let best = null;
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        const x = Math.floor(me.x) + dx, z = Math.floor(me.z) + dz;
        if (!solid(x, wy, z) || !open(x, wy + 1, z) || !open(x, wy + 2, z)) continue;
        const wet = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => isWater(name(x + ax, wy, z + az)) && open(x + ax, wy + 1, z + az));
        if (!wet) continue;
        const cost = Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z) + (toward ? 0.5 * Math.hypot(x + 0.5 - toward.x, z + 0.5 - toward.z) : 0);
        if (!best || cost < best.cost) best = { x: x + 0.5, z: z + 0.5, cost };
      }
    }
    if (!best) return false;
    // On ground means on a block: a boat's deck holds me up too, and is not the shore.
    const standing = () => {
      const p = bot.entity.position;
      return bot.entity.onGround && !bot.entity.isInWater && solid(Math.floor(p.x), Math.floor(p.y - 0.5), Math.floor(p.z));
    };
    const end = Date.now() + 7000;
    try {
      while (Date.now() < end) {
        this.#check(job);
        const p = bot.entity.position;
        if (standing() && p.y >= wy + 0.95) return true;
        await bot.lookAt(new Vec3(best.x, p.y + 1.62, best.z), true);
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleep(50);
      }
    } finally {
      bot.clearControlStates();
    }
    return standing();
  }

  // ---------------------------------------------------------------- boats

  // mineflayer cannot drive a boat: on this version the driver's client is
  // the one that moves it. So the body is its own helmsman. It writes the
  // boat's position to the server twenty times a second, a third of a block
  // at a time (about 6 m/s), steering for the mark, keeping water under the
  // hull and turning along the shore when land is ahead. First sailed
  // 2026-12-01: 530 blocks of sea in 105 s with a passenger aboard.

  /**
   * Get into the nearest boat within 16 m. The game lets a player step in from about three
   * blocks, so from farther off the body wades or swims to it first. The first aboard steers.
   */
  async board() {
    const bot = this.need();
    if (bot.vehicle) return `I am already in the ${bot.vehicle.name}.`;
    const me = bot.entity.position;
    const boat = Object.values(bot.entities)
      .filter((e) => /_boat$|_raft$/.test(e.name ?? '') && e.position && e.position.distanceTo(me) <= 16)
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
    if (!boat) throw new Error('I see no boat within 16 m.');
    if ((boat.passengers ?? []).length >= 2) throw new Error(`The ${boat.name} at ${xyz(boat.position)} is full.`);
    this.cancelJob();
    const far = () => bot.entity.position.distanceTo(boat.position);
    if (far() > 2.6) {
      // The way round first (a quay or a tower may stand between us), on legs that can swim.
      try {
        bot.pathfinder.setMovements(this.#movements({}));
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(boat.position.x, boat.position.y, boat.position.z, 2)),
          sleep(15000).then(() => { throw new Error('too slow'); }),
        ]);
      } catch { /* no way found: straight at it, below */ }
      try { bot.pathfinder.setGoal(null); } catch { /* no goal */ }
    }
    if (far() > 2.6) {
      const end = Date.now() + 9000;
      try {
        while (Date.now() < end && far() > 2.4 && boat.isValid !== false) {
          await bot.lookAt(new Vec3(boat.position.x, bot.entity.position.y + 1.62, boat.position.z), true);
          bot.setControlState('forward', true);
          bot.setControlState('jump', bot.entity.isInWater || bot.entity.isCollidedHorizontally);
          await sleep(50);
        }
      } finally {
        bot.clearControlStates();
      }
    }
    if (far() > 3.4) throw new Error(`I could not get to the ${boat.name}: it is ${Math.round(far())} m away at ${xyz(boat.position)}, and something is in the way.`);
    await bot.lookAt(boat.position.offset(0, 0.3, 0), true).catch(() => {});
    rightClick(bot, boat, new Vec3(0, 0.3, 0));
    if (!(await until(() => !!bot.vehicle, 2500))) throw new Error(`I could not get into the ${boat.name} at ${xyz(boat.position)}, from ${far().toFixed(1)} m.`);
    const first = (boat.passengers ?? [])[0];
    const steering = !first || first === bot.entity || first.id === bot.entity.id;
    return `I am in the ${boat.name} at ${xyz(boat.position)}${steering ? ', at the helm' : ', as a passenger: someone else is steering'}.`;
  }

  /**
   * Put a boat I carry on the water. A boat is not a block: it is launched by using the item
   * while looking at water within reach, so the body looks for open water close by (not under
   * its own feet), turns to it and uses the item.
   */
  async launch() {
    const bot = this.need();
    const item = bot.inventory.items().find((it) => /_boat$|_raft$/.test(it.name));
    if (!item) throw new Error('I carry no boat.');
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    const base = bot.entity.position.floored();
    let best = null;
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -3; dy <= 0; dy++) {
      const x = base.x + dx, y = base.y + dy, z = base.z + dz;
      if (at(x, y, z)?.name !== 'water' || at(x, y + 1, z)?.name !== 'air') continue;
      const spot = new Vec3(x + 0.5, y + 0.9, z + 0.5);
      const d = spot.distanceTo(eye);
      if (d > 4.2 || Math.hypot(spot.x - eye.x, spot.z - eye.z) < 1.8) continue;
      // A hull is wider than a block. Where it would touch the shore the game refuses it and
      // says nothing, so the water has to be open all round the block I aim at.
      let open = true;
      for (let ax = -1; ax <= 1 && open; ax++) for (let az = -1; az <= 1 && open; az++) {
        const level = at(x + ax, y, z + az);
        const over = at(x + ax, y + 1, z + az);
        if (!level || (level.name !== 'water' && level.boundingBox !== 'empty') || (over && over.boundingBox !== 'empty')) open = false;
      }
      if (!open) continue;
      if (!best || d < best.d) best = { spot, d };
    }
    if (!best) throw new Error('I see no water within reach that is open all round, three blocks by three, to put a boat on. I have to stand at the very edge, or in the shallows.');
    const boats = () => Object.values(bot.entities).filter((e) => /_boat$|_raft$/.test(e.name ?? ''));
    const before = new Set(boats().map((e) => e.id));
    await bot.equip(item, 'hand');
    await bot.lookAt(best.spot, true);
    await sleep(250);
    bot.activateItem();
    let made = null;
    await until(() => { made = boats().find((e) => !before.has(e.id) && e.position.distanceTo(best.spot) < 3) ?? null; return !!made; }, 2000);
    try { bot.deactivateItem(); } catch { /* nothing held down */ }
    if (!made) throw new Error(`I used the ${item.name} on the water at ${xyz(best.spot)}, and no boat appeared.`);
    return `The ${made.name} is on the water at ${xyz(made.position)}.`;
  }

  /** Steer the boat I am in to x z, over water. Ends at the mark or where land stops it. */
  sail(x, z) {
    const bot = this.need();
    const boat = bot.vehicle;
    if (!boat || !/_boat$|_raft$/.test(boat.name ?? '')) throw new Error('I am not in a boat. Use board first.');
    const tx = Number(x);
    const tz = Number(z);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) throw new Error('Say where: x and z.');
    let y = boat.position.y;
    const level = Math.floor(y);
    const keel = bot.blockAt(new Vec3(Math.floor(boat.position.x), Math.floor(y - 0.3), Math.floor(boat.position.z)), false);
    if (keel && /ice$/.test(keel.name)) throw new Error('The boat sits on ice. I do not steer on ice: a boat runs many times faster there than my helm can hold. Someone else can steer, or the boat goes onto open water first.');
    const water = (px, pz) => {
      const b = bot.blockAt(new Vec3(Math.floor(px), level, Math.floor(pz)), false);
      if (!b) return null; // not loaded yet
      if (!isWater(b.name)) return false;
      const up = bot.blockAt(new Vec3(Math.floor(px), level + 1, Math.floor(pz)), false);
      return !up || up.boundingBox !== 'block';
    };
    // Water under the hull at three distances ahead, and to both sides of the line.
    const clear = (px, pz, a) => {
      for (const d of [1, 2.2, 3.5]) {
        for (const s of [-0.6, 0, 0.6]) {
          const w = water(px + Math.cos(a) * d - Math.sin(a) * s, pz + Math.sin(a) * d + Math.cos(a) * s);
          if (w !== true) return w;
        }
      }
      return true;
    };
    const idle = { forward: false, backward: false, left: false, right: false, jump: false, shift: false, sprint: false };
    return this.startJob(`sail to ${Math.floor(tx)} ${Math.floor(tz)}`, async (job) => {
      let px = boat.position.x;
      let pz = boat.position.z;
      let side = 1;
      let waited = 0;
      let blocked = 0;
      let best = Infinity;
      let bestAt = Date.now();
      let anchor = { x: px, z: pz, at: Date.now() };
      let toAndFro = false;
      // The server has the last word on where the boat is. When it will not take a move it
      // sends the boat's true place back; a helm that does not listen sails on in its own head
      // and reports a harbour it never reached (2026-12-10: twice, on open water).
      let said = null;
      let shy = 0;
      let shyUntil = 0;
      let heldSince = 0;
      let held = false;
      const hear = (p) => { said = { x: p.x, y: p.y, z: p.z }; };
      bot._client.on('vehicle_move', hear);
      const started = Date.now();
      try {
        for (;;) {
          this.#check(job);
          if (!bot.vehicle) throw new Error(`I am no longer in the boat, at ${Math.floor(px)} ${Math.floor(pz)}.`);
          if (said) {
            px = said.x; pz = said.z; y = said.y;
            boat.position.set(px, y, pz);
            bot.entity.position.set(px, y - 0.41, pz);
            said = null;
            // Something I cannot see is in the way on this heading: try wider turns for a while.
            shy = Math.min(shy + 1, 6);
            shyUntil = Date.now() + 1500;
            if (!heldSince) heldSince = Date.now();
            else if (Date.now() - heldSince > 6000) { held = true; break; }
          } else if (Date.now() > shyUntil) {
            shy = 0;
            heldSince = 0;
          }
          const left = Math.hypot(tx - px, tz - pz);
          if (left < 3) break;
          // In front of a bar of land the helm turned left, then right, then left, for a minute,
          // with a passenger laughing. A quarter of a minute within ten blocks is not sailing.
          if (Date.now() - anchor.at > 15_000) {
            if (Math.hypot(px - anchor.x, pz - anchor.z) < 10) { toAndFro = true; break; }
            anchor = { x: px, z: pz, at: Date.now() };
          }
          // A mark that stands on land (a tower, a quay) is never reached, and there is always
          // open water behind me to turn into: close by and no nearer for a while is arrived.
          if (left < best - 0.5) { best = left; bestAt = Date.now(); }
          else if (left < 16 && Date.now() - bestAt > 4000) break;
          const want = Math.atan2(tz - pz, tx - px);
          let a = null;
          let unknown = false;
          for (const turn of [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4, 1.75, -1.75, 2.2, -2.2]) {
            if (shy && Math.abs(turn) < shy * 0.35) continue;
            const c = clear(px, pz, want + turn * side);
            if (c === true) { a = want + turn * side; if (turn) side = Math.sign(turn * side); break; }
            if (c === null && turn === 0) unknown = true;
          }
          if (a === null) {
            if (unknown && waited < 100) { waited++; await sleep(100); continue; } // the sea ahead is still loading
            if (left < 14 || ++blocked > 40) break; // land all round: as far as a boat goes
            await sleep(100);
            continue;
          }
          waited = 0;
          blocked = 0;
          // 0.4 a tick is eight blocks a second, what a boat does under a player's own hands. It
          // was 0.3 out of caution, until a friend rowing beside me asked why he was the faster.
          px += Math.cos(a) * HELM_STEP;
          pz += Math.sin(a) * HELM_STEP;
          bot._client.write('player_input', { inputs: { ...idle, forward: true } });
          bot._client.write('steer_boat', { leftPaddle: true, rightPaddle: true });
          bot._client.write('vehicle_move', { x: px, y, z: pz, yaw: Math.atan2(-Math.cos(a), Math.sin(a)) * 180 / Math.PI, pitch: 0, onGround: false });
          // Nothing tells my own client where the boat is now; keep its picture true.
          boat.position.set(px, y, pz);
          bot.entity.position.set(px, y - 0.41, pz);
          await sleep(50);
          if (Date.now() - started > 20 * 60_000) throw new Error('Twenty minutes at sea and not there.');
        }
      } finally {
        bot._client.removeListener('vehicle_move', hear);
        try {
          bot._client.write('steer_boat', { leftPaddle: false, rightPaddle: false });
          bot._client.write('player_input', { inputs: idle });
        } catch { /* gone */ }
      }
      const off = Math.round(Math.hypot(tx - px, tz - pz));
      const how = off < 4 ? 'at the mark' : held ? `${off} m from the mark: the server will not let the boat move from here, though I see open water (something I cannot see is in its way)` : toAndFro ? `${off} m from the mark: land lies across the way and I found no water round it` : `${off} m from the mark, where the water ends`;
      return `The boat is at ${Math.floor(px)} ${Math.floor(pz)}, ${how}, after ${Math.round((Date.now() - started) / 1000)} s`;
    }, { kind: 'walk' });
  }

  /** Get out of the boat. */
  async disembark() {
    const bot = this.need();
    const boat = bot.vehicle;
    if (!boat) return 'I am not in a boat.';
    this.cancelJob();
    const idle = { forward: false, backward: false, left: false, right: false, jump: false, shift: false, sprint: false };
    // On this version getting out is the sneak key, held for a few ticks.
    for (let i = 0; i < 6; i++) {
      bot._client.write('player_input', { inputs: { ...idle, shift: true } });
      await sleep(100);
    }
    bot._client.write('player_input', { inputs: idle });
    await sleep(400);
    // The server lets go of me, but my own client is not told so: say it here,
    // and stand where the boat is. The server corrects the rest.
    if (bot.vehicle) {
      bot.vehicle = null;
      bot.emit('dismount', boat);
      bot.entity.position.set(boat.position.x, boat.position.y + 0.6, boat.position.z);
    }
    // Beside ice or a quay I land in the water; on open water I am left standing on the deck,
    // where no walk can begin. Either way, out by hand, as a swimmer would.
    await until(() => bot.entity.isInWater || bot.entity.onGround, 1500);
    const afloat = () => {
      const p = bot.entity.position;
      return bot.entity.isInWater || isWater(bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y - 0.5), Math.floor(p.z)), false)?.name);
    };
    if (afloat()) {
      try { await this.#ashore({ cancelled: false }, bot, null); } catch { /* afloat, then */ }
    }
    // No shore within reach, and I still stand on the deck: step off it into the water. A walk
    // can begin from the water (I swim); from a deck it cannot.
    if (afloat() && !bot.entity.isInWater) {
      try {
        bot.setControlState('forward', true);
        await until(() => bot.entity.isInWater, 1500);
      } finally {
        bot.clearControlStates();
      }
    }
    return `I am out of the boat, at ${xyz(bot.entity.position)}${afloat() ? ', in the water: nothing to stand on within five blocks' : ''}.`;
  }

  // ---------------------------------------------------------------- animals and plants

  /**
   * Shear sheep that still have their wool, until `count` wool is gained or
   * none is left in view. The sheep keep living; only the wool they just
   * dropped is picked up.
   */
  shear(count = 3, color = null) {
    const bot = this.need();
    if (!this.carried('shears').length) throw new Error('I have no shears.');
    const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
    // 1.21.11: sheep metadata index 17 holds the colour in its low four bits and "sheared" in bit 16.
    const state = (e) => {
      const m = e.metadata?.[17];
      return typeof m === 'number' ? { sheared: (m & 16) !== 0, color: COLORS[m & 15] } : { sheared: false, color: null };
    };
    const wanted = color ? String(color).toLowerCase().replace(/\s+/g, '_') : null;
    if (wanted && !COLORS.includes(wanted)) throw new Error(`"${color}" is not a wool colour.`);
    const woolly = (skip) => {
      const me = bot.entity.position;
      return Object.values(bot.entities)
        .filter((e) => e.name === 'sheep' && e.position && !skip.has(e.id))
        .filter((e) => { const s = state(e); return !s.sheared && (!wanted || s.color === wanted || s.color === null); })
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
    };
    if (!woolly(new Set()).length) throw new Error(`I see no ${wanted ? `${wanted} ` : ''}sheep with wool on it.`);
    const wool = () => bot.inventory.items().filter((i) => /_wool$/.test(i.name) && (!wanted || i.name === `${wanted}_wool`)).reduce((n, i) => n + i.count, 0);
    return this.startJob(`shear sheep for ${count} ${wanted ? `${wanted} ` : ''}wool`, async (job) => {
      const start = wool();
      const before = this.#counts(bot);
      const done = new Set();
      let shorn = 0;
      while (wool() - start < count) {
        this.#check(job);
        const sheep = woolly(done)[0];
        if (!sheep) break;
        done.add(sheep.id);
        bot.pathfinder.setGoal(new goals.GoalFollow(sheep, 2), true);
        const reached = await until(() => job.cancelled || !sheep.isValid || bot.entity.position.distanceTo(sheep.position) <= 3, 30_000);
        bot.pathfinder.setGoal(null);
        this.#check(job);
        if (!reached || !sheep.isValid || bot.entity.position.distanceTo(sheep.position) > 3.5) continue;
        const already = new Set(Object.values(bot.entities).filter((e) => e.name === 'item').map((e) => e.id));
        const had = wool();
        this.busyHands = true;
        try {
          await bot.equip(this.carried('shears')[0], 'hand');
          await sleep(120);
          await bot.lookAt(sheep.position.offset(0, 0.8, 0), true);
          rightClick(bot, sheep, new Vec3(0, 0.8, 0));
          await sleep(700);
        } finally {
          this.busyHands = false;
        }
        await this.#pickUp(job, sheep.position.clone(), 6, already);
        if (wool() > had || state(sheep).sheared) shorn++;
      }
      const gained = this.#gained(before, this.#counts(bot));
      if (!shorn) throw new Error('I could not get close enough to any of them.');
      const short = wool() - start < count ? ` (wanted ${count}; no more ${wanted ? `${wanted} ` : ''}sheep with wool in sight)` : '';
      return `Sheared ${shorn} sheep${short}. Picked up: ${gained || 'nothing'}. No sheep was hurt`;
    });
  }

  /**
   * Plant saplings (or flowers, mushrooms, bamboo: anything that sits on
   * soil) around where I stand: on grass or dirt under open sky, `spacing`
   * apart, away from buildings.
   */
  plant(itemName, count = 1, spacing = 4) {
    const bot = this.need();
    const def = this.itemByName(itemName);
    if (!this.carried(def.name).length) throw new Error(`I have no ${def.name}.`);
    if (/_seeds$|^(wheat|carrot|potato|beetroot)s?$/.test(def.name)) throw new Error('Crops need tilled farmland; this tool plants saplings and the like on plain soil.');
    const soil = /^(grass_block|dirt|podzol|coarse_dirt|rooted_dirt|moss_block|mycelium)$/;
    const cover = /^(air|short_grass|tall_grass|fern|large_fern|dead_bush)$/;
    const origin = bot.entity.position.floored();
    const spots = [];
    const blockName = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name;
    const builtNear = (x, y, z) => {
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = 0; dy <= 2; dy++) {
        const n = blockName(x + dx, y + dy, z + dz);
        if (n && !cover.test(n) && !NATURAL.test(n) && !/_log$|_sapling$|flower|tulip|dandelion|poppy|allium|daisy|cornflower|orchid|bluet|lily|mushroom|water$/.test(n)) return true;
      }
      return false;
    };
    const tooClose = (x, z) => spots.some((s) => Math.hypot(s.x - x, s.z - z) < spacing);
    const taken = (x, y, z) => {
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        const n = blockName(x + dx, y, z + dz);
        if (n && /_sapling$|_log$/.test(n)) return true;
      }
      return false;
    };
    // Rings outward from where I stand, so the nearest good spots come first.
    for (let r = 2; r <= 14 && spots.length < count; r++) {
      for (let dx = -r; dx <= r && spots.length < count; dx++) {
        for (let dz = -r; dz <= r && spots.length < count; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = origin.x + dx;
          const z = origin.z + dz;
          if (tooClose(x, z)) continue;
          for (let y = origin.y + 4; y >= origin.y - 4; y--) {
            const ground = blockName(x, y - 1, z);
            if (!ground || cover.test(ground)) continue;
            if (!soil.test(ground)) break;
            const here = blockName(x, y, z);
            if (!here || !cover.test(here)) break;
            let open = true;
            for (let up = 1; up <= 7 && open; up++) { const n = blockName(x, y + up, z); if (n && n !== 'air') open = false; }
            if (open && !taken(x, y, z) && !builtNear(x, y, z)) spots.push(new Vec3(x, y, z));
            break;
          }
        }
      }
    }
    if (!spots.length) throw new Error('I see no free soil under open sky near me to plant on.');
    const have = () => this.carried(def.name).reduce((n, i) => n + i.count, 0);
    const n = Math.min(count, have(), spots.length);
    return this.startJob(`plant ${n} ${def.name}`, async (job) => {
      let planted = 0;
      const where = [];
      for (const spot of spots.slice(0, n)) {
        this.#check(job);
        if (!have()) break;
        try {
          await this.#walkTo(job, new goals.GoalNear(spot.x, spot.y, spot.z, 2.5), spot);
          const me = bot.entity.position.floored();
          if (me.x === spot.x && me.z === spot.z) await this.#walk(job, new goals.GoalInvert(new goals.GoalNear(spot.x, spot.y, spot.z, 1)));
          this.busyHands = true;
          const top = bot.blockAt(spot);
          if (top && top.name !== 'air') { await bot.dig(top, true); await sleep(200); }
          await bot.equip(this.carried(def.name)[0], 'hand');
          await sleep(120);
          await bot.placeBlock(bot.blockAt(spot.offset(0, -1, 0)), new Vec3(0, 1, 0));
          planted++;
          where.push(xyz(spot));
        } catch (e) {
          if (job.cancelled) throw e;
        } finally {
          this.busyHands = false;
        }
      }
      if (!planted) throw new Error('None of the spots I chose worked.');
      await sleep(300); // the inventory count trails the last placement
      const short = planted < count ? ` (wanted ${count})` : '';
      return `Planted ${planted} ${def.name}${short} at ${where.slice(0, 6).join('; ')}${where.length > 6 ? ' and more' : ''}. ${have()} left`;
    });
  }

  /** Go after a creature (by kind) or a player (by name) until it is dead or gone. */
  attack(targetName) {
    const bot = this.need();
    const wanted = String(targetName).toLowerCase().replace(/\s+/g, '_');
    const pick = () => {
      const me = bot.entity.position;
      return Object.values(bot.entities)
        .filter((e) => e !== bot.entity && e.position && e.isValid !== false)
        .filter((e) => (e.type === 'player' ? e.username?.toLowerCase() === wanted : (e.name === wanted || (wanted === 'hostile' && isHostile(e)))))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0] ?? null;
    };
    const first = pick();
    if (!first) throw new Error(`I see no ${targetName} to attack.`);
    const label = first.type === 'player' ? first.username : first.name;
    return this.startJob(`attack the ${label}`, async (job) => {
      const target = first;
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
      const weapon = bot.inventory.items().filter((it) => /_sword$|_axe$/.test(it.name)).sort((a, b) => weaponRank(b.name) - weaponRank(a.name))[0];
      if (weapon) await bot.equip(weapon, 'hand').catch(() => {});
      const started = Date.now();
      while (target.isValid !== false && bot.entities[target.id]) {
        await sleep(650);
        this.#check(job);
        if (Date.now() - started > 90_000) throw new Error(`The ${label} is still alive after ninety seconds.`);
        if (bot.entity.position.distanceTo(target.position) <= 3.4) {
          await bot.lookAt(target.position.offset(0, (target.height ?? 1.6) * 0.8, 0), true).catch(() => {});
          try { bot.attack(target); } catch { /* out of reach this tick */ }
        }
      }
      return `The ${label} is gone`;
    }, { kind: 'fight' });
  }
}

/** True when the trunk this log belongs to still has leaves over its top: a tree, not a building. */
function isTreeLog(bot, p) {
  let top = p;
  for (let i = 0; i < 14; i++) {
    const up = bot.blockAt(top.offset(0, 1, 0), false);
    if (up && /_log$/.test(up.name)) top = top.offset(0, 1, 0);
    else break;
  }
  for (let dy = 0; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const b = bot.blockAt(top.offset(dx, dy, dz), false);
        if (b && /_leaves$/.test(b.name)) return true;
      }
    }
  }
  return false;
}

function reachCost(me, p) {
  return Math.hypot(p.x - me.x, p.z - me.z) + 3 * Math.abs(p.y - me.y);
}

function varint(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
}

function stringCompound(obj) {
  const parts = [Buffer.from([0x0a])];
  for (const [k, v] of Object.entries(obj)) {
    const kb = Buffer.from(k, 'utf8');
    const vb = Buffer.from(String(v), 'utf8');
    const head = Buffer.alloc(3);
    head[0] = 0x08;
    head.writeUInt16BE(kb.length, 1);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(vb.length, 0);
    parts.push(head, kb, len, vb);
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

/**
 * A hand as this version's block_place packet spells it: a number up to 1.21.11, a name since 26.1
 * ("main_hand", "off_hand"). A packet the writer cannot encode breaks the connection quietly
 * (library problem 17), so the number is not sent where a name is wanted.
 */
function placeHand(bot, hand) {
  const type = bot.registry.protocol?.play?.toServer?.types?.packet_block_place?.[1]?.find((f) => f.name === 'hand')?.type;
  return Array.isArray(type) && type[0] === 'mapper' ? (type[1]?.mappings?.[hand] ?? hand) : hand;
}

/** Does this version have a serverbound packet of that name (in the play state)? */
function hasPacket(bot, name) {
  try {
    return Object.values(bot.registry.protocol.play.toServer.types.packet[1][0].type[1].mappings).includes(name);
  } catch {
    return false;
  }
}

/**
 * Right-click an entity (get into a boat, hang something in a frame, shear a sheep) the way the
 * game's own client does: see entityClick. Where this version's packet already carries the place
 * (26.1 and later), the library's own is the right one.
 * @param at where on it, from its feet; the middle of it if not given
 */
function rightClick(bot, entity, at = new Vec3(0, (entity.height ?? 0.6) / 2, 0)) {
  const fields = bot.registry.protocol?.play?.toServer?.types?.packet_use_entity?.[1]?.map((f) => f.name) ?? [];
  const packets = entityClick(fields, entity.id, at);
  if (!packets) { bot.useOn(entity); return; }
  for (const [name, params] of packets) bot._client.write(name, params);
}

/** The serverbound custom_click_action packet id for this version and state, from the protocol data. */
export function clickActionId(bot, state) {
  try {
    const packet = bot.registry.protocol[state].toServer.types.packet;
    const mappings = packet[1][0].type[1].mappings;
    for (const [id, name] of Object.entries(mappings)) if (name === 'custom_click_action') return Number(id);
  } catch { /* fall through to what was measured */ }
  if (bot.version === '1.21.11') return state === 'configuration' ? 0x08 : 0x41;
  return null;
}

function weaponRank(name) {
  const tier = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite'].findIndex((t) => name.startsWith(t));
  return tier * 2 + (name.endsWith('_sword') ? 1 : 0);
}
