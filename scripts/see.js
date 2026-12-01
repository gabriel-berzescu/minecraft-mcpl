// Draw a saved scene to a PNG.
//
//   node scripts/see.js <file.scene> <out.png> [--width 960 --height 540 --fov 70]
//                       [--samples 2]         draw that many times larger each way and average down
//                       [--brightness 0]      the game's brightness slider, 0 (moody) to 1 (bright)
//                       [--beside real.png]   put a real screenshot to the right, for comparing
//                       [--crop x,y,w,h]      keep only that part of the frame (fractions of it)
//                       [--flat]              ignore the extracted assets, draw in flat colours
//                       [--eye x,y,z --dir x,y,z]   look from somewhere else in the scene

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadScene } from '../src/scene.js';
import { createEyes } from '../src/see/index.js';
import { decodePng, encodePng, resize } from '../src/see/png.js';

const args = process.argv.slice(2);
const files = [];
const options = { width: 960, height: 540, fov: 70 };
let beside = null, flat = false, crop = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--width' || a === '--height' || a === '--fov' || a === '--samples' || a === '--brightness') options[a.slice(2)] = Number(args[++i]);
  else if (a === '--eye' || a === '--dir') options[a.slice(2)] = args[++i].split(',').map(Number);
  else if (a === '--crop') crop = args[++i].split(',').map(Number);
  else if (a === '--beside') beside = args[++i];
  else if (a === '--flat') flat = true;
  else files.push(a);
}
if (files.length < 2) {
  console.error('usage: node scripts/see.js <file.scene> <out.png> [--width 960 --height 540 --fov 70] [--beside real.png] [--flat]');
  process.exit(1);
}

const scene = loadScene(files[0]);
const eyes = await createEyes({ version: scene.version, assetsDir: flat ? 'no-assets' : undefined });
const shot = await eyes.render(scene, options);
let png = shot.png;
if (beside || crop) {
  // Both halves at the render's size, the real one on the right; `crop` keeps the same part of each.
  const mine = decodePng(shot.png);
  const real = beside ? resize(decodePng(readFileSync(beside)), shot.width, shot.height) : null;
  const [fx, fy, fw, fh] = crop ?? [0, 0, 1, 1];
  const x0 = Math.round(fx * shot.width), y0 = Math.round(fy * shot.height);
  const w = Math.min(shot.width - x0, Math.round(fw * shot.width)), h = Math.min(shot.height - y0, Math.round(fh * shot.height));
  const across = real ? w * 2 : w;
  const data = new Uint8Array(across * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * shot.width + x0) * 4;
    data.set(mine.data.subarray(from, from + w * 4), y * across * 4);
    if (real) data.set(real.data.subarray(from, from + w * 4), (y * across + w) * 4);
  }
  png = await encodePng(across, h, data);
}
mkdirSync(dirname(files[1]), { recursive: true });
writeFileSync(files[1], png);
const c = shot.center;
console.log(`${files[1]}: ${shot.width}x${shot.height} in ${shot.ms} ms, ${shot.textures ? 'textured' : 'flat colours'}; centre: ${c.kind} ${c.name}${c.distance === null ? '' : ` at ${c.x} ${c.y} ${c.z}, ${c.distance} away`}`);
