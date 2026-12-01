// Look at a design without the game: its size and materials, its layers as text, and, when the
// eyes are in place, pictures of it from around.
//
//   node scripts/design.js                      list the designs
//   node scripts/design.js cottage              size, materials, layers as text
//   node scripts/design.js cottage --png out    out-SE.png, out-NW.png (pictures; --views SE,NW,top)
//   node scripts/design.js cottage --options '{"width":11}' --time 13000 --elevation 30 --width 1280

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { designNames, loadDesign, orbit, describePlan, layerText } from '../src/designs.js';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const name = args[0] && !args[0].startsWith('--') ? args[0] : null;

if (!name) {
  console.log(`Designs: ${designNames().join(', ') || 'none yet'}`);
  process.exit(0);
}

const { plan, about } = await loadDesign(name, JSON.parse(flag('options', '{}')));
console.log(`${name}: ${about}\n${describePlan(plan)}`);

const out = flag('png');
if (!out) {
  const b = plan.bounds();
  for (let y = b.min[1]; y <= b.max[1]; y++) console.log(`\ny = ${y}\n${layerText(plan, y)}`);
  process.exit(0);
}

const here = fileURLToPath(new URL('..', import.meta.url));
const version = flag('version', '1.21.11');
const { createEyes } = await import('../src/see/index.js');
const eyes = await createEyes({ version, assetsDir: join(here, 'local', 'assets', version) });
const width = Number(flag('width', 960));
const height = Math.round(width * 9 / 32) * 2;
const fov = Number(flag('fov', 70));
for (const from of flag('views', 'SE,NW').split(',')) {
  const camera = orbit(plan, { from, elevation: Number(flag('elevation', 22)), fov, zoom: Number(flag('zoom', 1)) });
  const scene = plan.asScene({ ...camera, time: { timeOfDay: Number(flag('time', 5000)) }, version });
  const shot = await eyes.render(scene, { width, height, fov });
  const file = `${out}-${from}.png`;
  writeFileSync(file, shot.png);
  console.log(`${file}  ${shot.width}x${shot.height}  ${Math.round(shot.ms)} ms${shot.textures === false ? '  (flat colours)' : ''}`);
}
