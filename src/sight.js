// Seeing: from "look over there" to a picture in my hands.
//
// Three steps, each in its own place. Here: turn my head, decide where the camera is (my eyes, or
// a few blocks behind or in front of me like the game's third-person views), and what lens it has.
// src/scene.js: gather what the body knows about the world around that camera.
// src/see/: draw it. The drawing knows nothing about the body, and the body nothing about drawing.

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gatherScene, lookVector } from './scene.js';
import { loadDesign, orbit, describePlan } from './designs.js';
import { Vec3 } from './body.js';
import { facing, xyz, clock } from './look.js';
import { raining } from './reflexes.js';
import { locate, drawSheet, describeSheet } from './maps.js';

const HERE = fileURLToPath(new URL('..', import.meta.url));
const SHOTS = join(HERE, 'local', 'shots');

const FOV = 70; // the game's default, vertical, in degrees
const SPYGLASS = 10; // the game's spyglass narrows the view tenfold
const THIRD_PERSON = 4; // blocks between the head and the game's third-person camera

// mineflayer yaw grows counter-clockwise from north.
const YAW = { n: 0, nw: 0.25, w: 0.5, sw: 0.75, s: 1, se: -0.75, e: -0.5, ne: -0.25 };
const WORDS = { north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw', up: 'up', down: 'down' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

let eyes; // the renderer; it reads its textures once, on the first picture

async function openEyes(version) {
  if (eyes) return eyes;
  let createEyes;
  try {
    ({ createEyes } = await import('./see/index.js'));
  } catch (e) {
    throw new Error(`My eyes are not in place (src/see/): ${e?.message ?? e}`);
  }
  eyes = await createEyes({ version, assetsDir: join(HERE, 'local', 'assets', version) });
  return eyes;
}

function save(png, label = '') {
  mkdirSync(SHOTS, { recursive: true });
  // To the millisecond: two pictures in one second must not share a name.
  const file = join(SHOTS, `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)}${label ? `-${label}` : ''}.png`);
  writeFileSync(file, png);
  return file;
}

/** Turn my head toward what was named. Returns a few words about what that was, or throws. */
async function turnToward(bot, toward, pitchDegrees) {
  const pitch = pitchDegrees === undefined ? undefined : clamp(pitchDegrees, -90, 90) * Math.PI / 180;
  const wanted = String(toward ?? '').trim();
  if (!wanted) {
    if (pitch !== undefined) await bot.look(bot.entity.yaw, pitch, true);
    return '';
  }

  const numbers = wanted.split(/[\s,]+/).map(Number);
  if (numbers.length === 3 && numbers.every(Number.isFinite)) {
    await bot.lookAt(new Vec3(numbers[0] + 0.5, numbers[1] + 0.5, numbers[2] + 0.5), true);
    return `the block at ${numbers.join(' ')}`;
  }

  const word = WORDS[wanted.toLowerCase()] ?? wanted.toLowerCase();
  if (word === 'up' || word === 'down') {
    await bot.look(bot.entity.yaw, (word === 'up' ? 1 : -1) * Math.PI / 2, true);
    return `straight ${word}`;
  }
  if (word in YAW) {
    await bot.look(YAW[word] * Math.PI, pitch ?? 0, true);
    return '';
  }

  const me = bot.entity;
  const name = wanted.toLowerCase();
  const near = (a, b) => a.position.distanceTo(me.position) - b.position.distanceTo(me.position);
  const player = Object.values(bot.players).filter((p) => p.entity && p.entity !== me && p.username.toLowerCase().startsWith(name)).map((p) => p.entity).sort(near)[0];
  const creature = player ?? Object.values(bot.entities).filter((e) => e !== me && e.position && (e.name ?? '').toLowerCase() === name.replace(/ /g, '_')).sort(near)[0];
  if (creature) {
    await bot.lookAt(creature.position.offset(0, (creature.height ?? 1) * (player ? 0.9 : 0.6), 0), true);
    return player ? creature.username : `the nearest ${creature.name}`;
  }
  const kind = bot.registry.blocksByName[name.replace(/ /g, '_')];
  if (kind) {
    const block = bot.findBlock({ matching: kind.id, maxDistance: 64 });
    if (!block) throw new Error(`I know of no ${kind.name} within 64 blocks to look at.`);
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
    return `the ${kind.name} at ${xyz(block.position)}`;
  }
  throw new Error(`I do not know how to look toward "${wanted}". Give a player or creature in sight, a kind of block, x y z, or a direction (north, NE, up...).`);
}

/** How far a third-person camera can pull away from my head before it would be inside a wall. */
function cameraRoom(bot, from, along, wanted) {
  for (let d = 0.25; d <= wanted; d += 0.25) {
    const block = bot.blockAt(new Vec3(from[0] + along[0] * d, from[1] + along[1] * d, from[2] + along[2] * d));
    if (block && block.boundingBox === 'block') return Math.max(0, d - 0.35);
  }
  return wanted;
}

const TIMES = { dawn: 23300, morning: 1500, noon: 6000, afternoon: 9500, sunset: 12300, dusk: 13000, night: 18000 };

/**
 * Pictures of a design that is not built: alone on a flat ground, or laid into the world where
 * it would stand. Nothing in the world changes.
 * @param bot  the mineflayer bot, or null when I am out of the world (then it can only be shown alone)
 * @param o    { design, options, views: 'SE,NW', at: 'x y z', time, elevation, zoom, width, version }
 *             views name where the camera stands around the design (N, NE, ... or top); with `at`,
 *             'eyes' is the view from where I stand, turned toward it.
 * @returns    { text, pngs }
 */
export async function pictureDesign(bot, { design, options, turn, views, at, time, elevation = 22, zoom = 1, width = 960, version } = {}) {
  const { name, about, plan } = await loadDesign(design, options, { turn });
  const place = at === undefined || at === null || at === '' ? null : String(at).trim().split(/[\s,]+/).map(Number);
  if (place && !(place.length === 3 && place.every(Number.isFinite))) throw new Error('at is "x y z": where the design\'s lowest north-west corner would stand.');
  if (place && !bot) throw new Error('To see a design in its place I have to be in the world.');
  const wanted = String(views ?? (place ? 'eyes' : 'SE')).split(/[\s,]+/).filter(Boolean).slice(0, 4);
  const w = clamp(Math.round(width / 2) * 2, 320, 1920);
  const h = Math.round(w * 9 / 32) * 2;
  const timeOfDay = typeof time === 'number' ? time : TIMES[String(time ?? '').toLowerCase()] ?? (place ? bot.time.timeOfDay : 5000);
  const game = version ?? bot?.version ?? '1.21.11';
  const lens = await openEyes(game);

  const lines = [`${name}: ${about}`, describePlan(plan)];
  const pngs = [];
  for (const from of wanted) {
    let scene;
    if (!place) {
      scene = plan.asScene({ ...orbit(plan, { from, elevation, fov: FOV, zoom }), time: { timeOfDay }, version: game });
    } else if (from.toLowerCase() === 'eyes') {
      const b = plan.bounds();
      await bot.lookAt(new Vec3(...[0, 1, 2].map((i) => place[i] + (b.min[i] + b.max[i] + 1) / 2)), true);
      await sleep(250);
      scene = plan.overlay(gatherScene(bot, { radius: 192 }), place);
    } else {
      // A camera that stands back from a large design must also see that far, or it shows fog.
      const camera = orbit(plan, { from, elevation, fov: FOV, zoom, at: place });
      const b = plan.bounds();
      const middle = [0, 1, 2].map((i) => place[i] + (b.min[i] + b.max[i] + 1) / 2);
      const far = Math.hypot(...camera.eye.map((n, i) => n - middle[i])) + Math.hypot(...b.size) / 2;
      scene = plan.overlay(gatherScene(bot, { ...camera, radius: Math.max(192, Math.ceil(far / 0.7)) }), place);
    }
    scene.time = { ...scene.time, timeOfDay };
    const shot = await lens.render(scene, { width: w, height: h, fov: FOV });
    const file = save(shot.png, `${name}-${from}`);
    pngs.push(shot.png);
    lines.push(`${from === 'eyes' ? 'From where I stand' : from.toLowerCase() === 'top' ? 'From above' : `From the ${from.toUpperCase()}`}: ${file}${shot.textures === false ? ' (flat colours: textures not extracted)' : ''}`);
  }
  lines.push(place ? `Shown laid into the world at ${place.join(' ')}. Nothing was built.` : 'Shown alone on flat ground. Nothing was built.');
  return { text: lines.join('\n'), pngs };
}

/**
 * Take a picture.
 * @param bot  the mineflayer bot
 * @param o    { toward, pitch, view: 'eyes' | 'back' | 'front', spyglass, width }
 * @returns    { text, png, file }
 */
export async function takePicture(bot, { toward, pitch, view = 'eyes', spyglass = false, width = 960 } = {}) {
  if (!['eyes', 'back', 'front'].includes(view)) throw new Error('view is one of: eyes, back, front.');
  const lookedAt = await turnToward(bot, toward, pitch);
  if (toward || pitch !== undefined) await sleep(250); // let the server and the others see the turn

  const me = bot.entity;
  const head = [me.position.x, me.position.y + (me.eyeHeight ?? 1.62), me.position.z];
  const gaze = lookVector(me.yaw, me.pitch);
  let eye = head;
  let dir = gaze;
  if (view !== 'eyes') {
    // The game's F5: the camera sits behind my head looking where I look, or in front looking back.
    const away = view === 'back' ? gaze.map((n) => -n) : gaze;
    const room = cameraRoom(bot, head, away, THIRD_PERSON);
    eye = head.map((n, i) => n + away[i] * room);
    dir = view === 'back' ? gaze : gaze.map((n) => -n);
  }

  let fov = FOV;
  if (spyglass) {
    const hands = [bot.heldItem?.name, bot.inventory.slots[45]?.name];
    if (!hands.includes('spyglass')) throw new Error('I have no spyglass in either hand.');
    if (view !== 'eyes') throw new Error('A spyglass is looked through: it goes with view "eyes".');
    fov = FOV / SPYGLASS;
  }

  const w = clamp(Math.round(width / 2) * 2, 320, 1920);
  const h = Math.round(w * 9 / 32) * 2;
  const scene = gatherScene(bot, { eye, dir, radius: 192 });
  const shot = await (await openEyes(bot.version)).render(scene, { width: w, height: h, fov });
  const file = save(shot.png);

  const tilt = Math.round(me.pitch * 180 / Math.PI);
  const lines = [];
  const how = view === 'eyes' ? (spyglass ? 'Through the spyglass' : 'Through my eyes') : view === 'back' ? 'From behind me' : 'From in front of me, looking back at me';
  lines.push(`${how}, at ${xyz(me.position)}, facing ${facing(me.yaw)}${Math.abs(tilt) >= 5 ? `, ${Math.abs(tilt)} degrees ${tilt > 0 ? 'up' : 'down'}` : ''}${lookedAt ? ` (toward ${lookedAt})` : ''}. ${clock(bot.time.timeOfDay)}${raining(bot) ? ', rain' : ''}.`);
  const c = shot.center;
  if (c?.kind === 'block') lines.push(`In the middle: ${c.name} at ${Math.floor(c.x)} ${Math.floor(c.y)} ${Math.floor(c.z)}, ${Math.round(c.distance)} m away.`);
  else if (c?.kind === 'entity') lines.push(`In the middle: ${c.name}, ${Math.round(c.distance)} m away.`);
  else if (c?.kind === 'sky') lines.push('In the middle: sky.');
  if (shot.textures === false) lines.push('Drawn in flat colours: the game textures are not extracted yet (node scripts/assets.js, once).');
  lines.push(`${shot.width}x${shot.height}, drawn in ${Math.round(shot.ms)} ms. Saved as ${file}`);
  return { text: lines.join('\n'), png: shot.png, file };
}

/**
 * Read a map I carry: the one in my hand, else in my other hand, else the first in my pockets.
 * @param bot    the mineflayer bot
 * @param maps   the sheets the server has sent (src/maps.js)
 * @returns      { text, png, file }
 */
export async function readMap(bot, maps) {
  const offHand = bot.inventory.slots[45];
  const carried = [...new Set([bot.heldItem, offHand, ...bot.inventory.items()])].filter((i) => i?.name === 'filled_map');
  if (!carried.length) throw new Error('I carry no map. (An empty map becomes one when it is used; a map in a frame is not in my hands.)');
  const item = carried[0];
  const id = (item.components ?? []).find((c) => c.type === 'map_id')?.data;
  if (!Number.isInteger(id)) throw new Error('This map has no number I can read.');
  // The server sends a carried map's sheet within a tick or two of it entering my pockets.
  for (let i = 0; i < 20 && !maps.get(id)?.whole; i++) await sleep(100);
  const sheet = maps.get(id);
  if (!sheet) throw new Error(`The server has not shown me map ${id} yet. Holding it for a moment helps.`);

  const holding = item === bot.heldItem || item === offHand;
  const found = locate(sheet, bot.entity.position);
  // Where a sheet lies never changes: once known it is kept, for when I stand off its edge.
  if (found) sheet.bounds = found.bounds;
  const bounds = found?.bounds ?? sheet.bounds ?? null;
  const picture = drawSheet(sheet, { zoom: 4, me: found?.marker ?? null });
  const { encodePng } = await import('./see/png.js');
  const png = await encodePng(picture.width, picture.height, picture.rgba);
  const file = save(png, `map-${id}`);

  const lines = [describeSheet(sheet, { bounds, holding })];
  if (found) lines.push(`My marker is the orange dot. I am at ${xyz(bot.entity.position)}.`);
  else if (bounds) lines.push(`I am at ${xyz(bot.entity.position)}, off the sheet: my marker is not on it.`);
  if (carried.length > 1) lines.push(`I carry ${carried.length} maps; this is the one ${holding ? 'in my hand' : 'first in my pockets'}.`);
  lines.push(`${picture.width}x${picture.height}, each map pixel 4 across. Saved as ${file}`);
  return { text: lines.join('\n'), png, file };
}
