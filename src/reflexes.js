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
