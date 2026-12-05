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
