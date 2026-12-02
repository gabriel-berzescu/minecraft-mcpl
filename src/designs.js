// Designs: my sketchbook, and the camera that walks around a sketch.
//
// A design is a file in designs/ that draws a building as a blueprint:
//
//   export const about = 'One line about it.';
//   export default function cottage({ width = 7, ...options } = {}) { ...; return blueprint; }
//
// It is ordinary code using src/shapes.js and src/architecture.js, so a design can be as clever
// as it needs to be, and I can change it and look again without touching the world. Loading
// settles it (stair corners, fence arms, door tops), so what I see is what would stand.

import { readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { Blueprint } from './blueprint.js';
import { settle } from './architecture.js';

const DESIGNS = fileURLToPath(new URL('../designs', import.meta.url));

export function designNames() {
  if (!existsSync(DESIGNS)) return [];
  return readdirSync(DESIGNS).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();
}

/**
 * Draw a design. The file is read afresh when it has changed, so an edit shows at the next look.
 * @param turn  quarter turns clockwise seen from above, for a front that should face another way
 * @returns { name, about, plan } with the plan settled and its lowest corner at 0 0 0
 */
export async function loadDesign(name, options = {}, { turn = 0 } = {}) {
  const clean = String(name ?? '').trim().toLowerCase().replace(/\.js$/, '');
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(clean)) throw new Error('A design is named by a plain word, like cottage.');
  const file = join(DESIGNS, `${clean}.js`);
  if (!existsSync(file)) throw new Error(`I have no design called "${clean}". I have: ${designNames().join(', ') || 'none yet'}.`);
  const module = await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`);
  if (typeof module.default !== 'function') throw new Error(`designs/${clean}.js must export a default function that returns a blueprint.`);
  const drawn = await module.default(options ?? {});
  if (!(drawn instanceof Blueprint) || !drawn.size) throw new Error(`designs/${clean}.js did not return a blueprint with anything in it.`);
  const quarters = Math.round(Number(turn) || 0);
  const turned = quarters ? drawn.turned(quarters) : drawn;
  const b = turned.bounds();
  const plan = settle(turned.moved(-b.min[0], -b.min[1], -b.min[2]));
  // A design may also draw its stage: what it should be shown standing in (water, a rock), in the
  // same coordinates as the plan. A stage is for pictures only; it is never built.
  let stage = null;
  if (typeof module.stage === 'function') {
    const set = await module.stage(options ?? {});
    if (set instanceof Blueprint && set.size) stage = settle((quarters ? set.turned(quarters) : set).moved(-b.min[0], -b.min[1], -b.min[2]));
  }
  return { name: clean, about: module.about ?? '', plan, stage };
}

// --- the camera -------------------------------------------------------------------------------------

// Where the camera stands, as seen from the building: "SE" is south-east of it, looking north-west.
const COMPASS = { n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0], nw: [-1, -1] };

/**
 * A camera that shows a whole plan: standing off to one side of it, raised, looking at its middle.
 * @param plan       the blueprint, in its own coordinates
 * @param o          { from: 'SE' | 'N' | ... | 'top', elevation: degrees above the horizon, fov, aspect, at: [x, y, z] of the plan's 0 0 0, zoom: > 1 comes closer }
 * @returns          { eye, dir }
 */
export function orbit(plan, { from = 'SE', elevation = 22, fov = 70, aspect = 16 / 9, at = [0, 0, 0], zoom = 1 } = {}) {
  const b = plan.bounds();
  const centre = [0, 1, 2].map((i) => at[i] + (b.min[i] + b.max[i] + 1) / 2);
  const radius = Math.hypot(...b.size) / 2;
  // Far enough that the ball around the plan fits the narrower of the two fields of view. A
  // building is far from filling its ball, so that distance is taken a little short.
  const half = (fov * Math.PI / 180) / 2;
  const narrow = Math.min(half, Math.atan(Math.tan(half) * aspect));
  const distance = (radius / Math.sin(narrow)) * 0.85 / zoom;
  const side = String(from).toLowerCase();
  if (side === 'top') {
    // Not quite straight down, so north stays up in the picture and walls show a sliver of face.
    const dir = normal([0, -1, -0.12]);
    return { eye: centre.map((n, i) => n - dir[i] * distance), dir };
  }
  const flat = COMPASS[side];
  if (!flat) throw new Error(`I can stand N, NE, E, SE, S, SW, W or NW of a design, or look from the top; not "${from}".`);
  const tilt = Math.min(85, Math.max(-10, elevation)) * Math.PI / 180;
  const [fx, fz] = normal(flat);
  const away = [fx * Math.cos(tilt), Math.sin(tilt), fz * Math.cos(tilt)];
  return { eye: centre.map((n, i) => n + away[i] * distance), dir: away.map((n) => -n) };
}

function normal(v) {
  const length = Math.hypot(...v);
  return v.map((n) => n / length);
}

// --- in words -----------------------------------------------------------------------------------------

/** A design in a few lines: its size, what it is made of, what I would need to carry. */
export function describePlan(plan) {
  const b = plan.bounds();
  const list = (o) => Object.entries(o).sort((a, c) => c[1] - a[1]).map(([n, c]) => `${n} ${c}`).join(', ');
  const materials = plan.materials();
  const total = Object.values(materials).reduce((a, n) => a + n, 0);
  return `${b.size[0]} wide (x), ${b.size[1]} high, ${b.size[2]} deep (z); ${plan.size} cells.\nMaterials (${total} items): ${list(materials)}.`;
}

/** One layer as text, north up: a letter per kind of block, with the key beneath. For when there are no eyes. */
export function layerText(plan, y) {
  const b = plan.bounds();
  const letters = new Map();
  const letterFor = (spec) => {
    const name = spec.includes('[') ? spec.slice(0, spec.indexOf('[')) : spec;
    if (name === 'air') return ' ';
    if (!letters.has(name)) letters.set(name, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[letters.size] ?? '?');
    return letters.get(name);
  };
  const rows = [];
  for (let z = b.min[2]; z <= b.max[2]; z++) {
    let row = '';
    for (let x = b.min[0]; x <= b.max[0]; x++) {
      const spec = plan.get(x, y, z);
      row += spec === undefined ? '.' : letterFor(spec);
    }
    rows.push(row);
  }
  return `${rows.join('\n')}\n${[...letters].map(([name, l]) => `${l} ${name}`).join(', ')}`;
}
