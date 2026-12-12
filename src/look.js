// Senses: the world around the body, as text a mind can read quickly.

import { raining } from './reflexes.js';

const WINDS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Compass wind of a horizontal offset. North is -Z, east is +X. */
export function wind(dx, dz) {
  if (Math.abs(dx) < 0.5 && Math.abs(dz) < 0.5) return 'here';
  const deg = (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
  return WINDS[Math.round(deg / 45) % 8];
}

/** mineflayer yaw: 0 faces north, and it grows counter-clockwise (pi/2 is west). */
export function facing(yaw) {
  return wind(-Math.sin(yaw) * 10, -Math.cos(yaw) * 10);
}

/** "12 m NE, 3 up" */
export function whereFrom(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const flat = Math.round(Math.hypot(dx, dz));
  const w = wind(dx, dz);
  const vert = Math.abs(dy) < 1.5 ? '' : `, ${Math.round(Math.abs(dy))} ${dy > 0 ? 'up' : 'down'}`;
  if (w === 'here') return vert ? `right here${vert}` : 'right here';
  return `${flat} m ${w}${vert}`;
}

export function xyz(p) {
  return `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
}

/** Tick 0 is 06:00. */
export function clock(timeOfDay) {
  const t = ((timeOfDay % 24000) + 24000) % 24000;
  const minutes = Math.floor(((t + 6000) % 24000) * 0.06);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  let part = 'day';
  if (t >= 12000 && t < 13000) part = 'dusk';
  else if (t >= 13000 && t < 23000) part = 'night';
  else if (t >= 23000) part = 'dawn';
  return `${hh}:${mm} (${part})`;
}

const NOTABLE = [
  ['chest', /^(trapped_)?chest$|^barrel$|shulker_box$|^ender_chest$/],
  ['crafting table', /^crafting_table$/],
  ['furnace', /^(blast_)?furnace$|^smoker$/],
  ['bed', /_bed$/],
  ['door', /_door$/],
  ['ore', /_ore$|^ancient_debris$/],
  ['log', /_log$|_stem$/],
  ['water', /^water$/],
  ['lava', /^lava$/],
  ['crop', /^(wheat|carrots|potatoes|beetroots|melon|pumpkin|sugar_cane|sweet_berry_bush)$/],
  ['farmland', /^farmland$/],
  ['torch', /torch$|lantern$/],
  ['workstation', /^(anvil|enchanting_table|brewing_stand|smithing_table|stonecutter|loom|grindstone|cartography_table|lectern|composter)$/],
  ['portal', /portal/],
  ['spawner', /spawner$/],
  ['sign', /_sign$/],
];

const AIRY = new Set(['air', 'cave_air', 'void_air']);

export function isHostile(e) {
  return e.type === 'hostile' || e.kind === 'Hostile mobs';
}

function itemLabel(item) {
  if (!item) return 'nothing';
  return item.count > 1 ? `${item.name} x${item.count}` : item.name;
}

export function vitals(bot) {
  const parts = [`health ${Math.round(bot.health ?? 0)}/20`, `food ${Math.round(bot.food ?? 0)}/20`];
  // The air reading is only meaningful with the head under water.
  const head = bot.entity ? bot.blockAt(bot.entity.position.offset(0, 1.62, 0), false) : null;
  if (head?.name === 'water' && bot.oxygenLevel != null) parts.push(`air ${bot.oxygenLevel}/20`);
  if (bot.experience?.level) parts.push(`level ${bot.experience.level}`);
  return parts.join(', ');
}

export function inventoryText(bot) {
  const counts = new Map();
  for (const it of bot.inventory.items()) counts.set(it.name, (counts.get(it.name) ?? 0) + it.count);
  const list = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => (c > 1 ? `${n} x${c}` : n));
  const free = bot.inventory.emptySlotCount();
  const armor = [];
  for (const [slotName, label] of [['head', 'head'], ['torso', 'chest'], ['legs', 'legs'], ['feet', 'feet'], ['off-hand', 'off-hand']]) {
    try {
      const it = bot.inventory.slots[bot.getEquipmentDestSlot(slotName)];
      if (it) armor.push(`${label}: ${it.name}`);
    } catch { /* older data without that slot */ }
  }
  const lines = [
    `Holding: ${itemLabel(bot.heldItem)}`,
    `Carrying: ${list.length ? list.join(', ') : 'nothing'}`,
    `Free slots: ${free}`,
  ];
  if (armor.length) lines.push(`Wearing: ${armor.join(', ')}`);
  return lines.join('\n');
}

function biomeName(bot, block) {
  const b = block?.biome;
  if (!b) return null;
  if (b.name && b.name !== 'unknown') return b.name;
  const reg = bot.registry?.biomes?.[b.id];
  return reg?.name ?? null;
}

/** What is over my head: 'open', 'leaves' (under a tree) or 'roof'. */
function skyAbove(bot, pos) {
  const top = (bot.game?.minY ?? -64) + (bot.game?.height ?? 384);
  let leaves = false;
  for (let y = Math.floor(pos.y) + 2; y < Math.min(top, Math.floor(pos.y) + 96); y++) {
    const b = bot.blockAt(pos.offset(0, y - pos.y, 0), false);
    if (!b || AIRY.has(b.name)) continue;
    if (/leaves$/.test(b.name)) { leaves = true; continue; }
    if (b.boundingBox === 'block') return 'roof';
  }
  return leaves ? 'leaves' : 'open';
}

function lightAt(bot, block, sky) {
  if (!block || block.light == null) return null;
  const t = ((bot.time?.timeOfDay ?? 0) % 24000 + 24000) % 24000;
  const night = t >= 13000 && t < 23000;
  const fromSky = sky === 'roof' ? 0 : Math.min(block.skyLight ?? 0, night ? 4 : 15);
  return Math.max(block.light ?? 0, fromSky);
}

function peopleAndCreatures(bot, radius) {
  const me = bot.entity.position;
  const players = [];
  const groups = new Map();
  const drops = new Map();
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position) continue;
    const d = e.position.distanceTo(me);
    if (d > radius) continue;
    if (e.type === 'player') {
      const held = e.heldItem ? `, holding ${e.heldItem.name}` : '';
      players.push({ d, text: `${e.username ?? 'someone'} (${whereFrom(me, e.position)}${held})` });
    } else if (e.name === 'item') {
      let name = 'item';
      try { const it = e.getDroppedItem?.(); if (it) name = it.name; } catch { /* metadata not here yet */ }
      const g = drops.get(name) ?? { n: 0, d: Infinity, pos: null };
      g.n++; if (d < g.d) { g.d = d; g.pos = e.position; }
      drops.set(name, g);
    } else if (e.type === 'orb' || e.type === 'projectile' || e.type === 'object' || e.type === 'other') {
      continue;
    } else {
      const name = e.name ?? e.displayName ?? 'creature';
      const g = groups.get(name) ?? { n: 0, d: Infinity, pos: null, hostile: isHostile(e) };
      g.n++; if (d < g.d) { g.d = d; g.pos = e.position; }
      groups.set(name, g);
    }
  }
  players.sort((a, b) => a.d - b.d);
  const creatures = [...groups.entries()].sort((a, b) => a[1].d - b[1].d)
    .map(([name, g]) => `${g.n > 1 ? `${g.n} ` : ''}${name}${g.hostile ? ' (hostile)' : ''}, nearest ${whereFrom(me, g.pos)}`);
  const items = [...drops.entries()].sort((a, b) => a[1].d - b[1].d)
    .map(([name, g]) => `${name}${g.n > 1 ? ` (${g.n} stacks)` : ''} ${whereFrom(me, g.pos)}`);
  return { players: players.map((p) => p.text), creatures, items };
}

function notableBlocks(bot, radius) {
  const me = bot.entity.position;
  const names = Object.values(bot.registry.blocksByName);
  const lines = [];
  for (const [label, re] of NOTABLE) {
    const ids = names.filter((b) => re.test(b.name)).map((b) => b.id);
    if (!ids.length) continue;
    const found = bot.findBlocks({ matching: ids, maxDistance: radius, count: 24 });
    if (!found.length) continue;
    found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
    const nearest = found.slice(0, label === 'ore' || label === 'chest' ? 3 : 1).map((p) => {
      const b = bot.blockAt(p, false);
      const n = b && b.name !== label.replace(' ', '_') ? `${b.name} ` : '';
      return `${n}at ${xyz(p)} (${whereFrom(me, p)})`;
    });
    const more = found.length > nearest.length ? `, ${found.length >= 24 ? '24+' : found.length} in all` : '';
    lines.push(`${label}: ${nearest.join('; ')}${more}`);
  }
  return lines;
}

function composition(bot, r = 6, v = 3) {
  const me = bot.entity.position.floored();
  const counts = new Map();
  let total = 0;
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -v; dy <= v; dy++) {
    const b = bot.blockAt(me.offset(dx, dy, dz), false);
    if (!b || AIRY.has(b.name)) continue;
    counts.set(b.name, (counts.get(b.name) ?? 0) + 1);
    total++;
  }
  if (!total) return 'open air';
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7)
    .map(([n, c]) => `${n} ${Math.round(100 * c / total)}%`).join(', ');
}

/**
 * A top-down sketch, north at the top, one character per column:
 * heights are relative to the block the body stands on.
 */
export function sketch(bot, r = 8) {
  const me = bot.entity.position.floored();
  const others = new Map();
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position) continue;
    const p = e.position.floored();
    if (Math.abs(p.x - me.x) > r || Math.abs(p.z - me.z) > r || Math.abs(p.y - me.y) > 6) continue;
    const key = `${p.x},${p.z}`;
    if (e.type === 'player') others.set(key, 'P');
    else if (isHostile(e) && others.get(key) !== 'P') others.set(key, 'X');
    else if (e.type !== 'orb' && e.type !== 'projectile' && e.name !== 'item' && !others.has(key)) others.set(key, 'a');
  }
  // Under a roof, looking down from above shows only the roof. Indoors the
  // sketch is cut at head height instead: a floor plan.
  let roofed = false;
  for (let dy = 2; dy <= 6 && !roofed; dy++) {
    const b = bot.blockAt(me.offset(0, dy, 0), false);
    if (b && !AIRY.has(b.name) && b.boundingBox === 'block') roofed = true;
  }
  const from = roofed ? 1 : 6;
  const rows = [];
  for (let dz = -r; dz <= r; dz++) {
    let row = '';
    for (let dx = -r; dx <= r; dx++) {
      if (dx === 0 && dz === 0) { row += '@'; continue; }
      const key = `${me.x + dx},${me.z + dz}`;
      if (others.has(key)) { row += others.get(key); continue; }
      let ch = ' ';
      for (let dy = from; dy >= -6; dy--) {
        const b = bot.blockAt(me.offset(dx, dy, dz), false);
        if (!b || AIRY.has(b.name)) continue;
        const n = b.name;
        if (n === 'water') { ch = '~'; break; }
        if (n === 'lava') { ch = '!'; break; }
        if (b.boundingBox !== 'block' && !/leaves$/.test(n)) continue; // grass, flowers, torches
        const h = dy + 1; // height of the walkable top above my feet
        if (/_log$|leaves$|_stem$/.test(n) && h > 1) ch = 'T';
        else if (/chest$|^barrel$/.test(n)) ch = 'C';
        else if (/_door$/.test(n)) ch = 'D';
        else if (h >= 3 || (roofed && h >= 1)) ch = '#';
        else if (h >= 1) ch = '+';
        else if (h === 0) ch = '.';
        else if (h >= -2) ch = '-';
        else ch = '_';
        break;
      }
      row += ch;
    }
    rows.push(row);
  }
  return [
    ...rows,
    ...(roofed ? ['I am under a roof, so this is a floor plan cut at head height: # is anything standing in the way.'] : []),
    'N is up. @ me, P player, X hostile, a creature, . my level, + one or two up, # wall, - one or two down, _ drop, ~ water, ! lava, T tree, C chest, D door, blank = nothing within 6 below.',
  ].join('\n');
}

/** The full look. */
export function describe(bot, { radius = 24, map = false, online: onlineWhere = null } = {}) {
  const me = bot.entity.position;
  const feet = bot.blockAt(me, false);
  const under = bot.blockAt(me.offset(0, -1, 0), false);
  const lines = [];
  const biome = biomeName(bot, feet);
  const dim = String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');
  lines.push(`At ${xyz(me)} in the ${dim}${biome ? `, ${biome}` : ''}, facing ${facing(bot.entity.yaw)}.`);
  const weather = raining(bot) ? (bot.thunderState > 0 ? 'thunderstorm' : 'rain') : 'clear';
  const sky = skyAbove(bot, me);
  const light = lightAt(bot, feet, sky);
  const above = sky === 'open' ? 'Open sky above.' : sky === 'leaves' ? 'Under trees.' : 'Under a roof or underground.';
  lines.push(`Time ${clock(bot.time?.timeOfDay ?? 0)}, ${weather}. ${above}${light != null ? ` Light ${light}/15.` : ''}`);
  lines.push(`Me: ${vitals(bot)}. Holding ${itemLabel(bot.heldItem)}. Standing on ${under?.name ?? 'nothing'}${bot.entity.isInWater ? ', in water' : ''}.`);
  let cursor = null;
  try { cursor = bot.blockAtCursor(5); } catch { /* nothing loaded */ }
  if (cursor) lines.push(`Looking at: ${cursor.name} at ${xyz(cursor.position)}.`);

  const { players, creatures, items } = peopleAndCreatures(bot, Math.max(radius, 32));
  lines.push(`Players near: ${players.length ? players.join('; ') : 'none'}.`);
  // With where each one is when I do not see them, if the body knows (the locator bar).
  const online = onlineWhere ?? Object.keys(bot.players ?? {}).filter((n) => n !== bot.username);
  lines.push(`Online besides me: ${online.length ? online.join(', ') : 'nobody'}.`);
  lines.push(`Creatures: ${creatures.length ? creatures.join('; ') : 'none'}.`);
  if (items.length) lines.push(`On the ground: ${items.slice(0, 8).join('; ')}.`);
  lines.push(`Around me (13x7x13): ${composition(bot)}.`);
  const notable = notableBlocks(bot, radius);
  if (notable.length) lines.push(`Within ${radius} m:\n  ${notable.join('\n  ')}`);
  if (map) lines.push(sketch(bot));
  return lines.join('\n');
}
