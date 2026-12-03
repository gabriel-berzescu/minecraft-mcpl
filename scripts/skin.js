// The body's own face: the skin Anthropologos wears, painted here pixel by pixel.
//
//   node scripts/skin.js                 writes skins/Anthropologos.png (64x64)
//   node scripts/skin.js --png out       and pictures of it worn: out-front.png, out-back.png, out-side.png
//
// A lighthouse keeper who is a light: the head is a lantern, amber glass in an iron frame with
// two bright eyes; a slate keeper's coat with brass buttons, an orange scarf, an amethyst pin,
// and on the back, twelve pixels high, the lighthouse it keeps. The frame, the scarf, the cuffs
// and the coat's skirt are on the skin's second layer, so they stand a little proud of the rest.

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'Anthropologos';

const C = {
  iron: 0x3d404c, ironDark: 0x2b2d36, ironLight: 0x5d6272,
  amber: 0xd9731f, amberDeep: 0xb9591a, glow: 0xf7a53c, hot: 0xffd97a, eye: 0xfff6dc,
  coat: 0x3a4660, coatDark: 0x2c3650, coatLight: 0x4b5a7c,
  brass: 0xcfa84e, leather: 0x2e211a,
  scarf: 0xe06a1f, scarfDark: 0xb7501a, scarfLight: 0xf58d3d, fringe: 0xffc27a,
  shirt: 0xe6e3da, shirtShade: 0xc9c5b8,
  amethyst: 0x9a5cc6, amethystLight: 0xcba4ee,
  hand: 0xf0a03c, handLight: 0xffc163,
  trousers: 0x2f3138, trousersLight: 0x3b3e47,
  boot: 0x3b2a20, bootTop: 0x503a2a, sole: 0x1c1512,
  stone: 0xb9b6ad,
};

const W = 64, H = 64;
const pixels = new Uint8Array(W * H * 4);
const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
const mix = (a, b, t) => { const [r1, g1, b1] = rgb(a), [r2, g2, b2] = rgb(b); return (Math.round(r1 + (r2 - r1) * t) << 16) | (Math.round(g1 + (g2 - g1) * t) << 8) | Math.round(b1 + (b2 - b1) * t); };
// a little grain, the same every time, so that cloth and iron are not flat
const grain = (x, y) => { let h = (x * 374761393 + y * 668265263) >>> 0; h = ((h ^ (h >>> 13)) * 1274126177) >>> 0; return ((h >>> 16) & 255) / 255 - 0.5; };
function put(x, y, colour, rough = 0.06) {
  if (colour === null || colour === undefined) return;
  const g = 1 + grain(x, y) * rough * 2;
  const [r, gr, b] = rgb(colour);
  const i = (y * W + x) * 4;
  pixels[i] = Math.max(0, Math.min(255, Math.round(r * g)));
  pixels[i + 1] = Math.max(0, Math.min(255, Math.round(gr * g)));
  pixels[i + 2] = Math.max(0, Math.min(255, Math.round(b * g)));
  pixels[i + 3] = 255;
}

/**
 * The six faces of one box of the model as they lie on the skin: its corner at u v, w wide, h
 * high, d deep. In `front` and both sides the columns run from the wearer's right to their left
 * as seen from outside; `right` is the wearer's own right side.
 */
function box(u, v, w, h, d) {
  const face = (x0, y0, fw, fh) => (paint, rough) => { for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) put(x0 + i, y0 + j, paint(i, j, fw, fh), rough); };
  return {
    top: face(u + d, v, w, d), bottom: face(u + d + w, v, w, d),
    right: face(u, v + d, d, h), front: face(u + d, v + d, w, h), left: face(u + d + w, v + d, d, h), back: face(u + d + w + d, v + d, w, h),
    sides(paint, rough) { for (const name of ['right', 'front', 'left', 'back']) this[name]((i, j, fw, fh) => paint(i, j, fw, fh, name), rough); },
  };
}

// --- the head: a lantern ---
const head = box(0, 0, 8, 8, 8), frame = box(32, 0, 8, 8, 8);
const glass = (i, j) => mix(C.amber, C.glow, Math.max(0, 1 - Math.hypot(i - 3.5, j - 4) / 4.2) * 0.85);
head.sides((i, j, w, h, name) => {
  if (name === 'front') {
    if ((i === 2 || i === 5) && j === 3) return C.eye;
    if ((i === 2 || i === 5) && j === 4) return C.hot;
    if ((i === 3 || i === 4) && j === 6) return mix(C.amber, C.hot, 0.55); // the least of smiles
  }
  return glass(i, j);
}, 0.03);
head.top(() => C.ironDark);
head.bottom((i, j) => mix(C.amberDeep, C.glow, Math.max(0, 1 - Math.hypot(i - 3.5, j - 3.5) / 4)));
const rim = (i, j, w, h) => (j === 0 ? C.ironLight : j === h - 1 ? C.ironDark : i === 0 || i === w - 1 ? C.iron : null);
frame.sides(rim);
frame.top((i, j) => ((i === 3 || i === 4) && (j === 3 || j === 4) ? C.ironLight : i === 0 || j === 0 || i === 7 || j === 7 ? C.ironDark : (i >= 2 && i <= 5 && j >= 2 && j <= 5) ? C.ironDark : C.iron));
frame.bottom((i, j) => (i === 0 || j === 0 || i === 7 || j === 7 ? C.ironDark : null));

// --- the coat ---
const body = box(16, 16, 8, 12, 4), over = box(16, 32, 8, 12, 4);
const cloth = (j, h) => mix(C.coatLight, C.coatDark, Math.min(1, j / (h - 1)) * 0.9 + 0.05);
body.sides((i, j, w, h, name) => {
  if (j === 9) return name === 'front' && (i === 3 || i === 4) ? C.brass : C.leather; // the belt and its buckle
  if (name === 'front') {
    if (j <= 2 && (i === 3 || i === 4)) return j === 2 ? C.shirtShade : C.shirt; // a collar of white
    if ((i === 2 || i === 5) && (j === 4 || j === 6 || j === 8)) return C.brass;
    if (i === 4 && j > 2) return mix(cloth(j, h), C.coatDark, 0.5); // where the coat closes
  }
  if (name === 'back') {
    // the lighthouse: lamp, shaft, the amethyst band, shaft, the gallery's stone
    if (i === 3 || i === 4) { if (j === 3) return C.hot; if (j === 4 || j === 6) return C.shirt; if (j === 5) return C.amethyst; }
    if (j === 7 && i >= 2 && i <= 5) return C.stone;
  }
  return cloth(j, h);
});
body.top(() => C.coatLight);
body.bottom(() => C.coatDark);
// the scarf, wound twice, one end hanging down the front; and the pin
over.sides((i, j, w, h, name) => {
  if (j === 0) return C.scarfLight;
  if (j === 1) return (i + (name === 'front' || name === 'back' ? 0 : 1)) % 3 === 0 ? C.scarfDark : C.scarf;
  if (name === 'front') {
    if ((i === 1 || i === 2) && j >= 2 && j <= 5) return i === 1 ? C.scarf : C.scarfDark;
    if ((i === 1 || i === 2) && j === 6) return C.fringe;
    if (i === 6 && j === 3) return C.amethystLight;
    if (i === 6 && j === 4) return C.amethyst;
  }
  return null;
});
over.top((i, j) => (i === 0 || j === 0 || i === 7 || j === 3 ? C.scarf : C.scarfDark));

// --- arms: sleeves, an orange cuff, hands of the same light as the face ---
for (const [arm, armOver] of [[box(40, 16, 4, 12, 4), box(40, 32, 4, 12, 4)], [box(32, 48, 4, 12, 4), box(48, 48, 4, 12, 4)]]) {
  arm.sides((i, j, w, h) => (j >= 10 ? (j === 10 ? C.hand : C.handLight) : j === 9 ? C.scarfDark : cloth(j, 10)));
  arm.top(() => C.coatLight);
  arm.bottom(() => C.handLight);
  armOver.sides((i, j) => (j === 9 ? C.scarf : null));
}

// --- legs: dark trousers, boots; over them the skirt of the coat, open at the front ---
for (const [leg, legOver, inner, centre] of [[box(0, 16, 4, 12, 4), box(0, 32, 4, 12, 4), 'left', 3], [box(16, 48, 4, 12, 4), box(0, 48, 4, 12, 4), 'right', 0]]) {
  leg.sides((i, j) => (j === 11 ? C.sole : j === 8 ? C.bootTop : j > 8 ? C.boot : i === 1 ? C.trousersLight : C.trousers));
  leg.top(() => C.trousers);
  leg.bottom(() => C.sole);
  legOver.sides((i, j, w, h, name) => {
    if (j > 3 || name === inner) return null;
    if (name === 'front' && i === centre && j > 0) return null;
    return j === 3 ? C.coatDark : mix(C.coat, C.coatDark, 0.35 + j * 0.1);
  });
}

// --- write it ---
function png(width, height, rgba) {
  const table = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (buf) => { let c = -1; for (const b of buf) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
mkdirSync(join(ROOT, 'skins'), { recursive: true });
const file = join(ROOT, 'skins', `${NAME}.png`);
writeFileSync(file, png(W, H, pixels));
console.log(`${file}  ${W}x${H}`);

// --- and look at it, worn ---
const args = process.argv.slice(2);
const out = args.includes('--png') ? args[args.indexOf('--png') + 1] : null;
if (out) {
  const { Blueprint } = await import('../src/blueprint.js');
  const { createEyes } = await import('../src/see/index.js');
  const version = '1.21.11';
  const eyes = await createEyes({ version, assetsDir: join(ROOT, 'local', 'assets', version) });
  const floor = new Blueprint('floor');
  floor.fill([-3, 0, -3], [3, 0, 3], 'calcite');
  floor.set(-2, 1, -1, 'polished_deepslate_wall');
  floor.set(-2, 2, -1, 'lantern');
  const me = { id: 1, type: 'player', name: 'player', username: NAME, x: 0.5, y: 1, z: 0.5, yaw: 0, pitch: 0, forward: [0, 1], width: 0.6, height: 1.8, info: {} };
  const night = args.includes('--night');
  for (const [label, eye] of [['front', [0.5, 2.3, 4.2]], ['back', [0.5, 2.3, -3.2]], ['side', [3.4, 2.5, 3.2]]]) {
    const look = [0.5, 1.95, 0.5];
    const d = look.map((n, i) => n - eye[i]);
    const length = Math.hypot(...d);
    const scene = floor.asScene({ eye, dir: d.map((n) => n / length), time: { timeOfDay: night ? 18000 : 6000 }, version, entities: [me], lit: night });
    const shot = await eyes.render(scene, { width: 640, height: 720, fov: 40 });
    writeFileSync(`${out}-${label}.png`, shot.png);
    console.log(`${out}-${label}.png  ${shot.width}x${shot.height}`);
  }
}
