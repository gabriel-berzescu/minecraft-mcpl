// Textures: the game's own PNGs from the extracted assets, each with its smaller copies for
// distance, or a single flat colour when there are no assets.
//
// A texture is { name, w, h, levels: [{ w, h, data }], kind, coverage, average }. `data` is a
// Uint32Array, one pixel per entry, bytes R G B A from the low end (as the file has them on a
// little-endian machine). `kind` says how its alpha has to be drawn.

import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from './png.js';

// Skins of players who have one of their own: `skins/` holds this project's (the body's own
// face), `local/skins/` whatever was fetched for other people and is not ours to publish.
// A file is <name>.png for the wide arms, <name>.slim.png for the narrow ones.
const SKIN_DIRS = ['../../skins/', '../../local/skins/'].map((dir) => fileURLToPath(new URL(dir, import.meta.url)));

export const SOLID = 0;
export const CUTOUT = 1;
export const TRANSLUCENT = 2;

function halve(level) {
  const w = level.w >> 1, h = level.h >> 1;
  const src = level.data;
  const data = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < 4; k++) {
        const p = src[(y * 2 + (k >> 1)) * level.w + x * 2 + (k & 1)];
        const alpha = p >>> 24;
        // Colour is weighted by alpha, so that the invisible pixels of a leaf do not grey it.
        r += (p & 255) * alpha;
        g += ((p >> 8) & 255) * alpha;
        b += ((p >> 16) & 255) * alpha;
        a += alpha;
      }
      if (a > 0) data[y * w + x] = (Math.round(r / a) | (Math.round(g / a) << 8) | (Math.round(b / a) << 16) | (Math.round(a / 4) << 24)) >>> 0;
    }
  }
  return { w, h, data };
}

function build(name, w, h, rgba) {
  const data = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
  let r = 0, g = 0, b = 0, sum = 0, clear = 0, partial = 0;
  for (let i = 0; i < data.length; i++) {
    const p = data[i];
    const a = p >>> 24;
    if (a === 0) clear++;
    else if (a < 255) partial++;
    r += (p & 255) * a;
    g += ((p >> 8) & 255) * a;
    b += ((p >> 16) & 255) * a;
    sum += a;
  }
  const levels = [{ w, h, data }];
  while (levels.length < 5) {
    const last = levels[levels.length - 1];
    if (last.w < 2 || last.h < 2 || (last.w & 1) || (last.h & 1)) break;
    levels.push(halve(last));
  }
  return {
    name,
    w,
    h,
    levels,
    // Mostly see-through pixels with soft alpha mean glass or water; a few soft pixels on the rim
    // of a leaf or a flower do not.
    kind: partial > data.length / 4 ? TRANSLUCENT : clear + partial > 0 ? CUTOUT : SOLID,
    coverage: sum / (255 * data.length),
    average: sum ? [r / sum, g / sum, b / sum] : [0, 0, 0],
  };
}

export class Textures {
  /** @param dir the extracted assets folder for one version, or null for flat colours only */
  constructor(dir) {
    this.dir = dir && existsSync(join(dir, 'textures', 'block')) ? dir : null;
    this.cache = new Map();
    this.flats = new Map();
  }

  get real() {
    return this.dir !== null;
  }

  /** A texture by its path under textures/, without the extension: 'block/stone'. Null if absent. */
  get(name) {
    let texture = this.cache.get(name);
    if (texture !== undefined) return texture;
    texture = null;
    if (this.dir) {
      const file = join(this.dir, 'textures', ...name.split('/')) + '.png';
      if (existsSync(file)) {
        try {
          const image = decodePng(readFileSync(file));
          // An animated block texture is its frames stacked top to bottom: keep the first.
          const height = name.startsWith('block/') && image.height > image.width && image.height % image.width === 0 ? image.width : image.height;
          texture = build(name, image.width, height, image.data.slice(0, image.width * height * 4));
        } catch { /* a texture that cannot be read is drawn as missing */ }
      }
    }
    this.cache.set(name, texture);
    return texture;
  }

  /** A player's own skin, if a file for that name is there: { texture, slim }, or null. */
  skin(username, dirs = SKIN_DIRS) {
    if (!username || !/^\w{1,32}$/.test(username)) return null;
    // A skin may arrive, or change, while the body is in the world (it is fetched when a player
    // is first seen), so the file is looked for every time and read again when it is newer.
    const key = `skin/${username}`;
    for (const dir of dirs) {
      for (const slim of [false, true]) {
        const file = join(dir, `${username}${slim ? '.slim' : ''}.png`);
        if (!existsSync(file)) continue;
        try {
          const stamp = statSync(file).mtimeMs;
          const had = this.cache.get(key);
          if (had && had.file === file && had.stamp === stamp) return had.skin;
          const image = decodePng(readFileSync(file));
          if (image.width !== 64 || image.height !== 64) continue;
          const skin = { texture: build(key, 64, 64, image.data), slim };
          this.cache.set(key, { file, stamp, skin });
          return skin;
        } catch { /* a skin that cannot be read is no skin */ }
      }
    }
    return null;
  }

  /** A one-pixel texture of a colour 0xRRGGBB, with alpha 0..255. */
  flat(rgb, alpha = 255) {
    const key = rgb + alpha * 16777216;
    let texture = this.flats.get(key);
    if (!texture) {
      const pixel = new Uint8Array([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, alpha]);
      texture = build(`flat/${rgb.toString(16)}`, 1, 1, pixel);
      this.flats.set(key, texture);
    }
    return texture;
  }
}
