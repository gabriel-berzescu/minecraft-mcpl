// The locator bar: where the other players are when I cannot see them.
//
// Since 1.21.6 the server tells every player about every other player in the same world, for the
// bar of dots across the top of the screen. How much it tells depends on the distance: the exact
// block while the other stands in a chunk I have loaded, the chunk while they are nearer than 332
// blocks, and beyond that only the direction. A body without a screen was sent all of it and read
// none; it lost a friend behind a hill 130 blocks away and had to ask in chat where he was.
//
// This file keeps what the server sends and turns it into a place or a direction. It knows
// nothing about the body.

import { wind } from './look.js';

/** Beyond this the server gives a direction and nothing else. */
export const FAR = 332;

export class Locator {
  constructor() { this.marks = new Map(); }

  /** One `tracked_waypoint` packet. */
  apply(packet) {
    const w = packet?.waypoint;
    const key = String(w?.uuid ?? w?.id ?? '').toLowerCase();
    if (!key) return;
    if (packet.operation === 'untrack') { this.marks.delete(key); return; }
    const d = w.data;
    if (w.type === 'vec3i' && d) {
      const [x, y, z] = Array.isArray(d) ? d : [d.x, d.y, d.z];
      this.marks.set(key, { kind: 'block', x, y, z });
    } else if (w.type === 'chunk' && d) {
      this.marks.set(key, { kind: 'chunk', chunkX: d.chunkX, chunkZ: d.chunkZ });
    } else if (w.type === 'azimuth' && Number.isFinite(d)) {
      this.marks.set(key, { kind: 'azimuth', azimuth: d });
    } else {
      this.marks.set(key, { kind: 'empty' });
    }
  }

  get(key) { return this.marks.get(String(key ?? '').toLowerCase()) ?? null; }
  clear() { this.marks.clear(); }
}

/**
 * What a mark says, seen from where I stand: { precision: 'block' | 'chunk' | 'direction',
 * bearing (degrees clockwise from north), and for the first two x, z, distance (and y for a block) }.
 * Null for a mark that says nothing.
 */
export function fixFrom(mark, me) {
  if (!mark || !me) return null;
  if (mark.kind === 'azimuth') {
    // The game's angle is a yaw, in radians: 0 is south, a quarter turn is west, half a turn north.
    // Measured in the world: a player due east came as -pi/2, one due north as pi.
    const bearing = ((mark.azimuth * 180 / Math.PI + 180) % 360 + 360) % 360;
    return { precision: 'direction', bearing };
  }
  let x, z, y;
  if (mark.kind === 'block') { x = mark.x + 0.5; z = mark.z + 0.5; y = mark.y; }
  else if (mark.kind === 'chunk') { x = mark.chunkX * 16 + 8; z = mark.chunkZ * 16 + 8; }
  else return null;
  const dx = x - me.x, dz = z - me.z;
  const bearing = ((Math.atan2(dx, -dz) * 180 / Math.PI) % 360 + 360) % 360;
  const fix = { precision: mark.kind, x, z, distance: Math.hypot(dx, dz), bearing };
  if (y !== undefined) fix.y = y;
  return fix;
}

/** A point `step` blocks from me toward the fix, or the fix itself when it is nearer. */
export function toward(fix, me, step) {
  if (fix.precision !== 'direction' && fix.distance <= step) return { x: fix.x, z: fix.z, last: true };
  const r = fix.bearing * Math.PI / 180;
  return { x: me.x + Math.sin(r) * step, z: me.z - Math.cos(r) * step, last: false };
}

/** "184 m NW", "about 180 m NW", "far off to the NE (332 m or more)". */
export function tellFix(fix) {
  if (!fix) return '';
  const r = fix.bearing * Math.PI / 180;
  const w = wind(Math.sin(r) * 100, -Math.cos(r) * 100);
  if (fix.precision === 'direction') return `far off to the ${w} (${FAR} m or more)`;
  const d = Math.round(fix.distance);
  if (fix.precision === 'chunk') return d < 12 ? 'in this chunk' : `about ${Math.round(d / 10) * 10} m ${w}`;
  return d < 2 ? 'right here' : `${d} m ${w}`;
}
