// PNG in and out, with node:zlib only. In: the game's textures (every colour type and bit depth
// they use, no interlacing). Out: the picture, as 8-bit RGB.

import { inflateSync, deflate } from 'node:zlib';
import { promisify } from 'node:util';

const deflateAsync = promisify(deflate);
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c;
}

function crc32(...parts) {
  let c = -1;
  for (const part of parts) for (let i = 0; i < part.length; i++) c = CRC[(c ^ part[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode a PNG file to { width, height, data: Uint8Array of RGBA }. */
export function decodePng(buffer) {
  if (buffer.length < 8 || buffer.compare(SIGNATURE, 0, 8, 0, 8) !== 0) throw new Error('not a PNG');
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  let palette = null, transparency = null;
  const idat = [];
  for (let at = 8; at + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const name = buffer.toString('latin1', at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      interlace = body[12];
    } else if (name === 'PLTE') palette = body;
    else if (name === 'tRNS') transparency = body;
    else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    at += 12 + length;
  }
  if (interlace) throw new Error('interlaced PNG is not supported');
  const channels = CHANNELS[type];
  if (!channels) throw new Error(`PNG colour type ${type}`);
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((width * channels * depth) / 8);
  const lines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? lines[dst + i - bpp] : 0;
      const b = y > 0 ? lines[dst + i - stride] : 0;
      const c = i >= bpp && y > 0 ? lines[dst + i - stride - bpp] : 0;
      let v = raw[src + i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      lines[dst + i] = v;
    }
  }

  const data = new Uint8Array(width * height * 4);
  const maxSample = (1 << depth) - 1;
  // One sample of the line, whatever the bit depth; 16-bit samples keep their high byte.
  const sample = (line, index) => {
    if (depth === 8) return lines[line + index];
    if (depth === 16) return lines[line + index * 2];
    const bit = index * depth;
    return (lines[line + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxSample;
  };
  const scale = depth < 8 ? 255 / maxSample : 1;
  // A tRNS chunk for grey and RGB names one colour that is fully transparent.
  const keyOf = (offset) => (depth === 16 ? transparency[offset] : transparency[offset + 1] * scale);
  for (let y = 0; y < height; y++) {
    const line = y * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (type === 3) {
        const p = sample(line, x);
        data[o] = palette[p * 3];
        data[o + 1] = palette[p * 3 + 1];
        data[o + 2] = palette[p * 3 + 2];
        data[o + 3] = transparency && p < transparency.length ? transparency[p] : 255;
      } else if (type === 0 || type === 4) {
        const g = Math.round(sample(line, x * channels) * scale);
        data[o] = data[o + 1] = data[o + 2] = g;
        data[o + 3] = type === 4 ? sample(line, x * 2 + 1) : transparency && g === keyOf(0) ? 0 : 255;
      } else {
        const r = sample(line, x * channels), g = sample(line, x * channels + 1), b = sample(line, x * channels + 2);
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = type === 6 ? sample(line, x * 4 + 3) : transparency && r === keyOf(0) && g === keyOf(2) && b === keyOf(4) ? 0 : 255;
      }
    }
  }
  return { width, height, data };
}

function chunk(name, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(name, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(head.subarray(4), body), 0);
  return Buffer.concat([head, body, tail]);
}

/**
 * Encode RGBA pixels as an 8-bit RGB PNG (alpha is dropped: a picture of the world has none).
 * Every line uses the "up" filter, which is what flat sky and repeated texture rows compress best
 * with among the cheap choices. The deflate runs off the event loop.
 */
export async function encodePng(width, height, rgba) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    let o = y * (stride + 1);
    raw[o++] = y === 0 ? 0 : 2;
    let i = y * width * 4;
    const up = i - width * 4;
    if (y === 0) {
      for (let x = 0; x < width; x++, i += 4) {
        raw[o++] = rgba[i];
        raw[o++] = rgba[i + 1];
        raw[o++] = rgba[i + 2];
      }
    } else {
      for (let x = 0, j = up; x < width; x++, i += 4, j += 4) {
        raw[o++] = rgba[i] - rgba[j];
        raw[o++] = rgba[i + 1] - rgba[j + 1];
        raw[o++] = rgba[i + 2] - rgba[j + 2];
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const body = await deflateAsync(raw, { level: 6 });
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', body), chunk('IEND', Buffer.alloc(0))]);
}

/** Box-filter an RGBA picture down (or nearest-neighbour up) to a new size. For comparisons. */
export function resize(image, width, height) {
  const out = new Uint8Array(width * height * 4);
  const sx = image.width / width, sy = image.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let v = y0; v < y1 && v < image.height; v++) {
        for (let u = x0; u < x1 && u < image.width; u++) {
          const i = (v * image.width + u) * 4;
          r += image.data[i];
          g += image.data[i + 1];
          b += image.data[i + 2];
          a += image.data[i + 3];
          n++;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = a / n;
    }
  }
  return { width, height, data: out };
}
