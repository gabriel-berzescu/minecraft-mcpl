// What the body decides without the mind, kept apart from the body so it can be tested without a
// world: whom to hit back, when to run, what a packet about passengers really means, and where a
// skin may be fetched from.
//
// Most of this was learned on one bad day in the Nether. The body hit a zombified piglin that had
// done nothing, which turns its whole kind on you; it stood and fought with an axe among seven
// piglins; it was shot from eight blocks off by creatures it did not count as close; and when it
// did run, it ran away from the portal it had come in by.

/** The game files these under hostile, but they leave you alone until you give them a reason. */
export const NEUTRAL = new Set(['zombified_piglin', 'piglin', 'enderman']);

/**
 * May the body hit this creature? One that does not start fights is hit only after it has hurt me,
 * and only for a while after.
 * @param provokedBy Map of entity id -> the time it last hurt me
 */
export function mayStrike(entity, { now, provokedBy, memory = 15_000 }) {
  if (!NEUTRAL.has(entity?.name)) return true;
  const at = provokedBy?.get(entity.id);
  return at !== undefined && now - at <= memory;
}

/**
 * Is it time to run instead of fighting?
 * @param o { health, armed, pressing: creatures within arm's reach that mean it, around: those
 *            within eight blocks, shot: hurt in the last moments by something out of reach }
 */
export function outmatched({ health, armed, pressing = 0, around = pressing, shot = false }) {
  if (!pressing && !shot) return false;
  if (health <= 8) return true;
  if (shot && health <= 12) return true; // I cannot hit back at an archer; I can only stop being a target
  if (!armed) return pressing >= 2 || health <= 14;
  return around >= 4 || (around >= 3 && health <= 14);
}

/**
 * Who is aboard after a set_passengers packet, and who is not. The library adds the riders the
 * packet names and forgets to let go of the ones it no longer names, so someone who stepped out
 * of a boat stays "in" it for ever, and anything that asks where they are is told where the boat
 * is. Returns the entities that have just got out.
 * @param entities the bot's own table of entities, by id
 */
export function settlePassengers(entities, vehicleId, passengerIds) {
  const vehicle = entities[vehicleId];
  if (!vehicle) return [];
  const aboard = new Set(passengerIds);
  const out = [];
  for (const e of Object.values(entities)) {
    if (e && e.vehicle === vehicle && !aboard.has(e.id)) { e.vehicle = null; out.push(e); }
  }
  if (Array.isArray(vehicle.passengers)) vehicle.passengers = vehicle.passengers.filter((p) => p && aboard.has(p.id));
  return out;
}

/** A boat's hull, as the game has it: 1.375 wide, 0.5625 high. A player is 0.6 wide. */
const HULL = { half: 1.375 / 2, height: 0.5625 };

/**
 * The deck under my feet, if I stand on a boat: the height its top holds me at, or null. To the
 * game a boat is as solid as a block. The library's physics does not know it, so a body standing
 * on one sinks into it, and the server refuses every such step and puts the body back: it can
 * neither walk off nor fall off. Getting out of a boat far from any shore leaves me standing
 * exactly there.
 * @param entities the bot's own table of entities, by id
 * @param feet my position { x, y, z }
 */
export function deckUnder(entities, feet) {
  let deck = null;
  for (const e of Object.values(entities)) {
    if (!e?.position || !/_boat$|_raft$/.test(e.name ?? '')) continue;
    const reach = HULL.half + 0.3;
    if (Math.abs(e.position.x - feet.x) >= reach || Math.abs(e.position.z - feet.z) >= reach) continue;
    const top = e.position.y + HULL.height;
    // On it or a little into it, not swimming under it and not jumping over it.
    if (feet.y > top + 0.1 || feet.y < top - 0.45) continue;
    if (deck === null || top > deck) deck = top;
  }
  return deck;
}

/**
 * Pockets the library leaves stale when a window closes. It copies the window's lower part back
 * into the inventory only where the two items differ, and to it two items are the same when
 * their kind, count and old-style tag are: what an item carries since 1.20.5 (its components) is
 * not looked at. A map taken out of a cartography table has a new number and nothing else new,
 * so the pockets kept the old map. Returns the slots to set right, as { slot, item }.
 * @param window    the window that closed: { slots, inventoryStart, inventoryEnd }
 * @param inventory the bot's own inventory window: { slots, inventoryStart }
 */
export function staleAfterClose(window, inventory) {
  const offset = window.inventoryStart - inventory.inventoryStart;
  const stale = [];
  for (let i = window.inventoryStart; i < window.inventoryEnd; i++) {
    const item = window.slots[i];
    const slot = i - offset;
    const mine = inventory.slots[slot];
    if (!item || !mine || item.type !== mine.type || item.count !== mine.count) continue; // the library sees these
    if (JSON.stringify(item.components ?? null) !== JSON.stringify(mine.components ?? null)) stale.push({ slot, item });
  }
  return stale;
}

/**
 * Where a player's skin may be fetched from: the address the server gave, if it is the game's own
 * texture store and nothing else. Returns { url, hash, slim } or null.
 */
export function skinSource(skinData) {
  if (!skinData?.url) return null;
  let url;
  try { url = new URL(skinData.url); } catch { return null; }
  if (url.hostname !== 'textures.minecraft.net') return null;
  const hash = /^\/texture\/([0-9a-f]{16,80})$/.exec(url.pathname)?.[1];
  if (!hash) return null;
  return { url: `https://textures.minecraft.net/texture/${hash}`, hash, slim: skinData.model === 'slim' };
}

/** The packets that carry a move of the player's own. */
export const MOVES = new Set(['position', 'position_look', 'look', 'flying', 'vehicle_move']);

/**
 * End every tick, as the game's own client does. Since 1.21.2 a client sends tick_end at the end
 * of each tick, and the library never sends it. Paper 1.21.11 did not mind. Paper 26.4 takes one
 * move per client tick, and the second position packet after joining was "Invalid move player
 * packet received": out of the world a second after coming in (2026-12-12, through ViaBackwards
 * 5.13.0, as 1.21.11 and as 26.1 alike). So a tick_end goes out before every move that follows
 * another one. Wraps the client's write.
 * @param client the library's client: { write, state }
 * @param canEnd () => whether this version has the packet at all (asked once)
 */
export function endEveryTick(client, canEnd) {
  const write = client.write.bind(client);
  let can = null;
  let moved = false;
  client.write = (name, params) => {
    if (MOVES.has(name)) {
      can ??= Boolean(canEnd());
      if (moved && can && client.state === 'play') write('tick_end', {});
      moved = true;
    }
    return write(name, params);
  };
}

/**
 * The packets that right-click an entity the way the game's own client does, or null when the
 * library's own packet is the right one. Up to 1.21.11 a right-click is two packets: "interact
 * at" (where on it) and then "interact". Since 26.1 it is one, with the place in it, and
 * ViaBackwards makes that one from "interact at" and drops the plain "interact". The library
 * sends only the plain one, so on Paper 26.4 nothing happened: I could not get into a boat from
 * 2.9 m (2026-12-12). Item frames and shearing go the same way.
 * @param fields the names of the fields of this version's use_entity packet
 * @param target the entity's id
 * @param at     where on it, from its feet: { x, y, z }
 */
export function entityClick(fields, target, at) {
  if (!fields.includes('mouse')) return null;
  return [
    ['use_entity', { target, mouse: 2, x: at.x, y: at.y, z: at.z, hand: 0, sneaking: false }],
    ['use_entity', { target, mouse: 0, hand: 0, sneaking: false }],
  ];
}

/**
 * Is rain falling? By the rain level alone, which is what the game's own client draws rain by.
 * On Paper 26.4 "start raining" and "stop raining" came the wrong way round: the flag said rain
 * under a clear sky, from the moment I joined, and turned off when real rain began, while the
 * level went 0, 1, 0 with the weather (2026-12-12). The body said "rain" in the sunshine, and its
 * habit would have taken it indoors for nothing.
 */
export function raining(bot) {
  return (bot?.rainState ?? 0) > 0;
}

/** What I would rather not land in or beside. Pointed dripstone doubles a fall onto its tip. */
export const LEAP_HAZARDS = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'powder_snow', 'campfire', 'soul_campfire', 'pointed_dripstone']);

/** Health a fall onto ground costs: three blocks are free, each block more costs one. Armour does not help. */
export function fallCost(fallen) {
  return Math.max(0, Math.ceil(fallen - 3));
}

/**
 * A leap of last resort. My legs never drop more than three blocks (no leap of faith), and on
 * 2026-12-12 I sat a minute and a half in the crown of a tree, fourteen blocks up, having broken
 * the leaves I climbed by, while a friend waited below. So when I am stranded on a perch (the
 * caller decides that: every way off it is a wall or a drop of four or more), I may jump off one
 * of its edges: into water always (a fall into water costs nothing), onto ground only if half my
 * health (10) is left afterwards.
 * @param landings the places off the perch's edges I could fall to, each measured from its own edge:
 *                 { fall: blocks, water: boolean, hazard: false or the block's name, distance }
 * @param health   what I have now
 * @returns null when there is nowhere to land at all, else
 *          { jump: true, landing, cost } or { jump: false, landing, cost, why: 'too high' | 'hazard' }
 */
export function chooseLeap(landings, health, { keep = 10 } = {}) {
  if (!landings.length) return null;
  const safe = landings.filter((l) => !l.hazard);
  const water = safe.filter((l) => l.water).sort((a, b) => a.distance - b.distance)[0];
  if (water) return { jump: true, landing: water, cost: 0 };
  const ground = safe.sort((a, b) => fallCost(a.fall) - fallCost(b.fall) || a.distance - b.distance)[0];
  if (!ground) return { jump: false, landing: [...landings].sort((a, b) => a.fall - b.fall)[0], cost: null, why: 'hazard' };
  const cost = fallCost(ground.fall);
  if (health - cost >= keep) return { jump: true, landing: ground, cost };
  return { jump: false, landing: ground, cost, why: 'too high' };
}

/**
 * The landings that lie about where I am going: within three blocks of the goal's ground level.
 * Where my legs go on and on (the joined crowns of a dark forest, a big roof, a plateau), a jump
 * is for coming down to a goal on the ground below; beside a ravine on ordinary ground the
 * landing lies far below the goal, and there is none. Goal level unknown: none.
 * @param landings as for chooseLeap, each with y: the level I would stand at after landing
 */
export function nearGoal(landings, goalLevel) {
  if (!Number.isFinite(goalLevel)) return [];
  return landings.filter((l) => Math.abs(l.y - goalLevel) <= 3);
}

/**
 * The landings that do not take me past where I am going. A jump off a perch is for coming down to
 * a goal that lies below it. On 2026-12-15, in a broken corridor of an abandoned mine, a walk found
 * no way to a place one block above me, and the body, "stranded" on its stretch of planks, jumped
 * twelve blocks down a shaft, away from where it was going; an hour later, seven more. A landing
 * more than three blocks under the goal's ground level is no way there. Goal level unknown: all of
 * them, as before.
 * @param landings as for chooseLeap, each with y: the level I would stand at after landing
 */
export function notPastGoal(landings, goalLevel) {
  if (!Number.isFinite(goalLevel)) return landings;
  return landings.filter((l) => l.y >= goalLevel - 3);
}

/** What a step costs beside lava: touching it is over the planner's limit of 100, so no step at all. */
export const LAVA_TOUCH = 100;
/** A step along a shore, lava one block down beside me: taken only when the way round is long. */
export const LAVA_SHORE = 8;

/**
 * What a step into a cell costs for the lava around it. The planner will not stand in lava, but
 * it walks along its very edge, and a diagonal step needs only one of its two corners free: the
 * other may be lava. My body is 0.6 wide and is seldom in the middle of its cell while it moves,
 * so on such a step its edge is in the lava. On 2026-12-19, in the Nether, a walk took me twice
 * past the same pool (lava in the cell diagonally beside my path, at my feet's level): the first
 * time it cost 7 health and I took it for an enderman; the second time I died there, with a
 * friend's golden boots on. So: lava in any of the eight cells around this one, at its level or
 * one above, and I do not step here; lava one block down beside it, and the step is dear.
 * @param isLava (x, y, z) => boolean
 * @returns 0, LAVA_SHORE or LAVA_TOUCH
 */
export function lavaCost(isLava, x, y, z) {
  let shore = false;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (isLava(x + dx, y, z + dz) || isLava(x + dx, y + 1, z + dz)) return LAVA_TOUCH;
      if (isLava(x + dx, y - 1, z + dz)) shore = true;
    }
  }
  return shore ? LAVA_SHORE : 0;
}

/**
 * My own air, and nobody else's. mineflayer 4.39 sets bot.oxygenLevel from the air of whichever
 * entity the server last sent word about (its entities plugin reads air_supply without looking at
 * whose it is): a friend diving thirty blocks off, a squid. On 2026-12-15 the reading ran down to
 * 9 while I stood on dry planks and the server counted my air full, and at the next water the body
 * said it was running out of air and swam up. From here on the reading is what the server says of
 * me alone (key 1 of my own entity's metadata), and nothing else can set it.
 * @returns a function that takes the listeners off again
 */
export function keepOwnAir(bot) {
  let own = 20;
  const onMeta = (packet) => {
    if (!bot.entity || packet?.entityId !== bot.entity.id) return;
    for (const m of packet.metadata ?? []) if (m.key === 1 && typeof m.value === 'number') own = Math.max(0, Math.round(m.value / 15));
  };
  // A new life begins with full lungs, and the server does not always say so.
  const full = () => { own = 20; };
  bot._client.on('entity_metadata', onMeta);
  bot.on('respawn', full);
  Object.defineProperty(bot, 'oxygenLevel', { configurable: true, enumerable: true, get: () => own, set: () => {} });
  return () => {
    bot._client.removeListener('entity_metadata', onMeta);
    bot.removeListener('respawn', full);
  };
}

/**
 * Which hand a harmless use-click can go out with, to ask the server what stands in a cell: the
 * server answers every use-click on a block with the block's true state. mineflayer's dig puts air
 * into my picture of the world when its own timer ends, whether the server broke the block or not,
 * and on 2026-12-15 my legs jumped into such a ghost cell for forty seconds while the server put me
 * back; one round of clicks around me brought the dirt back into my picture, and the walk went on.
 * The off hand when it is empty: nothing is placed, nothing is used. Otherwise the main hand when it
 * is empty or holds a pickaxe or a sword, which do nothing to a block. Anything else would act (a
 * block is placed, a shovel makes a path, an axe strips a log, a hoe tills, a bucket pours), and
 * then I do not ask at all.
 * @returns 1 (off hand), 0 (main hand) or null
 */
export function askingHand(heldName, offHandName) {
  if (!offHandName) return 1;
  if (!heldName || /_(pickaxe|sword)$/.test(heldName)) return 0;
  return null;
}

/**
 * The cells around me where a ghost could stand: every cell I take for free within `reach` of my
 * feet's cell across, from `down` below to `up` above, nearest first, at most `most`. Cells I do not
 * know (not loaded: isSolid gives null or undefined) are left out, like the ones I see as solid.
 * @param isSolid (x, y, z) => true, false, or null when unknown
 * @param feet my feet's position; its cell is taken
 * @returns [{ x, y, z }]
 */
export function ghostSuspects(isSolid, feet, { reach = 2, down = 1, up = 3, most = 80 } = {}) {
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z);
  const cells = [];
  for (let dy = -down; dy <= up; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        const x = fx + dx, y = fy + dy, z = fz + dz;
        if (isSolid(x, y, z) !== false) continue;
        cells.push({ x, y, z, d: dx * dx + dy * dy + dz * dz });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  return cells.slice(0, most).map(({ x, y, z }) => ({ x, y, z }));
}

/**
 * Am I being held? The server putting me back now and then is a step it did not like; three times
 * within two seconds in the same place (all within 1.5 blocks of each other) is my legs walking into
 * something only the server sees, as on 2026-12-15, a few times a second for forty seconds. After I
 * have asked about the cells around me (mended), four seconds of quiet, for the path to be planned
 * again; after five askings in one walk, asking does not help, and I stop until the next walk.
 * The clock is the caller's (ms).
 */
export class PutBacks {
  constructor({ times = 3, within = 2000, near = 1.5, quiet = 4000, mends = 5 } = {}) {
    Object.assign(this, { times, within, near, quiet, limit: mends });
    this.reset();
  }

  reset() {
    this.puts = [];
    this.mends = 0;
    this.quietUntil = -Infinity;
  }

  /** The server put me at `position` ({ x, y, z }). */
  note(now, position) {
    this.puts.push({ at: now, p: { x: position.x, y: position.y, z: position.z } });
    this.puts = this.puts.filter((put) => now - put.at <= this.within);
  }

  held(now) {
    if (this.mends >= this.limit || now < this.quietUntil) return false;
    const recent = this.puts.filter((put) => now - put.at <= this.within);
    if (recent.length < this.times) return false;
    const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > this.near;
    return recent.every((a) => recent.every((b) => !far(a.p, b.p)));
  }

  /** I asked. The put-backs so far are answered. */
  mended(now) {
    this.mends++;
    this.quietUntil = now + this.quiet;
    this.puts = [];
  }
}

/**
 * What became of a gift, in a line for the job's result. A gift is given when it is taken:
 * tossed at someone's feet it may lie there, and whoever walks across it first has it (once that
 * was me, walking off).
 * @param by the name of who the server said picked it up, or null
 * @param lying whether it still lies where I tossed it (they may have walked off meanwhile)
 */
export function giftReport({ item, to, me, n, wanted = n, by = null, lying = false }) {
  const few = n < wanted ? ` I only had ${n}.` : '';
  if (by === to) return `${to} took it.${few}`;
  if (by && by === me) return `I picked it up again myself, so ${to} has nothing: I stood too close.${few}`;
  if (by) return `${by} picked it up, not ${to}.${few}`;
  if (lying) return `The ${item} lies where I tossed it, at the place ${to} stood; they have not taken it yet. If I walk across it, I take it back.${few}`;
  return `The ${item} is gone from the ground, though I did not see who took it.${few}`;
}

/**
 * How far ahead a thing I let go comes down, tossed at this pitch (radians, up positive). The
 * server lets it go 0.3 below my eyes (1.32 above my feet), at 0.3 a tick where I look with 0.1
 * added upward; each tick gravity takes 0.04, it moves, and the air keeps 0.98 of its speed.
 * @param drop how much higher (+) or lower (-) than my feet the ground is where it lands
 */
export function tossRange(pitch, drop = 0) {
  let x = 0;
  let y = 1.32;
  let vx = Math.cos(pitch) * 0.3;
  let vy = Math.sin(pitch) * 0.3 + 0.1;
  for (let tick = 0; tick < 200 && y > drop; tick++) {
    vy -= 0.04;
    x += vx;
    y += vy;
    vx *= 0.98;
    vy *= 0.98;
  }
  return x;
}

/** The pitch (radians, up positive) at which a thing I let go comes down this far ahead. */
export function tossPitch(distance, drop = 0) {
  // From nearly straight down to a little above level the range only grows.
  let lo = -1.45;
  let hi = 0.35;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (tossRange(mid, drop) < distance) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
