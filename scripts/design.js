// Look at a design without the game: its size and materials, its layers as text, and, when the
// eyes are in place, pictures of it from around.
//
//   node scripts/design.js                      list the designs
//   node scripts/design.js cottage              size, materials, layers as text
//   node scripts/design.js cottage --png out    out-SE.png, out-NW.png (pictures; --views SE,NW,top)
//   node scripts/design.js cottage --options '{"width":11}' --time 13000 --elevation 30 --width 1280
//   node scripts/design.js bridge --png out --eye "40 14 4" --look "80 12 4" --label deck
//                                               a camera put by hand, in the plan's own coordinates:
//                                               what someone standing there would see
//   --no-stage                                  without the design's stage (its water, its rock)
//   --layers 3,4                                only these layers as text
//   --standing                                  can it be laid by hand, every block against a neighbour?
//   --lit                                       work out the light: shadow inside, lamps (always on at night: --time 18000)

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { designNames, loadDesign, orbit, describePlan, layerText } from '../src/designs.js';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const has = (name) => args.includes(`--${name}`);
const name = args[0] && !args[0].startsWith('--') ? args[0] : null;
const numbers = (text) => String(text).trim().split(/[\s,]+/).map(Number);

if (!name) {
  console.log(`Designs: ${designNames().join(', ') || 'none yet'}`);
  process.exit(0);
}

const started = Date.now();
const { plan, about, stage } = await loadDesign(name, JSON.parse(flag('options', '{}')), { turn: Number(flag('turn', 0)) });
console.log(`${name}: ${about}\n${describePlan(plan)}\nDrawn in ${Date.now() - started} ms.`);

if (has('standing')) {
  // Can it be laid by hand, block on block? (Slow for a large design, so only when asked.)
  const { standing, standingText } = await import('../src/standing.js');
  const result = standing(plan);
  console.log(standingText(result));
  for (const c of result.loose.slice(0, Number(flag('standing', 20)) || 20)) console.log(`  ${c.x} ${c.y} ${c.z}  ${c.spec}`);
  process.exit(0);
}

const out = flag('png');
if (!out) {
  const b = plan.bounds();
  const only = flag('layers') ? new Set(numbers(flag('layers'))) : null;
  for (let y = b.min[1]; y <= b.max[1]; y++) if (!only || only.has(y)) console.log(`\ny = ${y}\n${layerText(plan, y)}`);
  process.exit(0);
}

const here = fileURLToPath(new URL('..', import.meta.url));
const version = flag('version', '1.21.11');
const { createEyes } = await import('../src/see/index.js');
const eyes = await createEyes({ version, assetsDir: join(here, 'local', 'assets', version) });
const width = Number(flag('width', 960));
const height = Math.round(width * 9 / 32) * 2;
const fov = Number(flag('fov', 70));
const set = has('no-stage') ? null : stage;
const time = { timeOfDay: Number(flag('time', 5000)) };

const shots = [];
if (flag('eye')) {
  const eye = numbers(flag('eye'));
  const look = numbers(flag('look', '0 0 0'));
  const d = look.map((n, i) => n - eye[i]);
  const length = Math.hypot(...d) || 1;
  shots.push([flag('label', 'view'), { eye, dir: d.map((n) => n / length) }]);
} else {
  for (const from of flag('views', 'SE,NW').split(',')) {
    shots.push([from, orbit(plan, { from, elevation: Number(flag('elevation', 22)), fov, zoom: Number(flag('zoom', 1)) })]);
  }
}
// Light is worked out (sky, lamps, shadow) when asked for with --lit, and always at night, when
// it is the whole picture. It takes a few seconds for a large design.
const lit = has('lit') || (time.timeOfDay > 12500 && time.timeOfDay < 23500);
for (const [label, camera] of shots) {
  const scene = plan.asScene({ ...camera, time, version, stage: set, lit });
  const shot = await eyes.render(scene, { width, height, fov });
  const file = `${out}-${label}.png`;
  writeFileSync(file, shot.png);
  console.log(`${file}  ${shot.width}x${shot.height}  ${Math.round(shot.ms)} ms${shot.textures === false ? '  (flat colours)' : ''}`);
}
