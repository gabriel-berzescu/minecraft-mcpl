// Block models, the way the game builds them: a block state file picks models and turns them, a
// model file inherits from its parents and lists boxes with a texture per face. What comes out is
// a flat list of quads per block state, in block units (0..1), ready to be lit and drawn.
//
// A quad: { p: [x,y,z], e1: [..], e2: [..] } is the corner that shows the texture's top left, the
// edge down the texture and the edge across it; `uv` holds the texture coordinates (0..1) at p,
// p+e1 and p+e2; `n` the unit normal; `dir` the nearest of the six directions (0 down, 1 up,
// 2 north, 3 south, 4 west, 5 east); `cull` the side whose covering neighbour hides the quad, or
// -1; `ab` where its four corners sit across the block face, for interpolating light.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const DIRECTIONS = ['down', 'up', 'north', 'south', 'west', 'east'];
export const NORMALS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];

const strip = (name) => (name.startsWith('minecraft:') ? name.slice(10) : name);

/** The four corners of a box face seen from outside: top left, bottom left, bottom right, top right. */
function faceCorners(dir, [x0, y0, z0], [x1, y1, z1]) {
  switch (dir) {
    case 0: return [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]];
    case 1: return [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]];
    case 2: return [[x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0]];
    case 3: return [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]];
    case 4: return [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]];
    default: return [[x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0]];
  }
}

/** Texture coordinates (0..16) a point of a face has when the texture is laid by position. */
function uvByPosition(dir, [x, y, z]) {
  switch (dir) {
    case 0: return [x, 16 - z];
    case 1: return [x, z];
    case 2: return [16 - x, 16 - y];
    case 3: return [x, 16 - y];
    case 4: return [z, 16 - y];
    default: return [16 - z, 16 - y];
  }
}

function rotate(point, axis, degrees, origin) {
  if (!degrees) return point;
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const x = point[0] - origin[0], y = point[1] - origin[1], z = point[2] - origin[2];
  if (axis === 'x') return [origin[0] + x, origin[1] + y * c - z * s, origin[2] + y * s + z * c];
  if (axis === 'y') return [origin[0] + x * c + z * s, origin[1] + y, origin[2] - x * s + z * c];
  return [origin[0] + x * c - y * s, origin[1] + x * s + y * c, origin[2] + z];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function nearestDirection(n) {
  let best = 0, most = -Infinity;
  for (let d = 0; d < 6; d++) {
    const dot = n[0] * NORMALS[d][0] + n[1] * NORMALS[d][1] + n[2] * NORMALS[d][2];
    if (dot > most + 1e-6) { most = dot; best = d; }
  }
  return best;
}

/** Finish a quad from its four corners (block units) and their texture coordinates (0..1). */
export function makeQuad(corners, uvs, texture, extra = {}) {
  const e1 = sub(corners[1], corners[0]), e2 = sub(corners[3], corners[0]);
  const normal = cross(e1, e2);
  const length = Math.hypot(...normal) || 1;
  const n = normal.map((v) => v / length);
  const dir = extra.dir ?? nearestDirection(n);
  // Where each corner sits across the block face it looks out of, as (a, b) in 0..1.
  const ab = [];
  let depth = 0;
  for (const c of [corners[0], corners[1], corners[3], corners[2]]) {
    const a = dir < 2 ? c[0] : dir < 4 ? c[0] : c[2];
    const b = dir < 2 ? c[2] : c[1];
    ab.push(Math.min(1, Math.max(0, a)), Math.min(1, Math.max(0, b)));
    const along = c[dir >> 1 === 0 ? 1 : dir >> 1 === 1 ? 2 : 0];
    depth += dir & 1 ? 1 - along : along;
  }
  return {
    p: corners[0],
    e1,
    e2,
    uv: [uvs[0][0], uvs[0][1], uvs[1][0], uvs[1][1], uvs[3][0], uvs[3][1]],
    texture,
    n,
    dir,
    cull: -1,
    tint: -1,
    shade: true,
    emission: 0,
    // A face that lies on the block's own boundary takes its light from the neighbour beyond it.
    outer: depth / 4 < 0.001,
    ab,
    ...extra,
  };
}

export class Models {
  /** @param dir the extracted assets folder; @param textures a Textures */
  constructor(dir, textures) {
    this.dir = dir;
    this.textures = textures;
    this.models = new Map();
    this.states = new Map();
  }

  #json(...parts) {
    const file = join(this.dir, ...parts) + '.json';
    if (!existsSync(file)) return null;
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  }

  /** A model with its parents folded in: { textures, elements, ao }. */
  #model(name) {
    name = strip(name);
    let model = this.models.get(name);
    if (model !== undefined) return model;
    const raw = this.#json('models', ...name.split('/'));
    model = null;
    if (raw) {
      const parent = raw.parent ? this.#model(raw.parent) : null;
      model = {
        textures: { ...(parent?.textures ?? {}), ...(raw.textures ?? {}) },
        elements: raw.elements ?? parent?.elements ?? [],
        ao: raw.ambientocclusion ?? parent?.ao ?? true,
      };
    }
    this.models.set(name, model);
    return model;
  }

  #texture(model, ref) {
    for (let hops = 0; hops < 8 && typeof ref === 'string' && ref.startsWith('#'); hops++) ref = model.textures[ref.slice(1)];
    if (ref && typeof ref === 'object') ref = ref.sprite;
    return typeof ref === 'string' && !ref.startsWith('#') ? this.textures.get(strip(ref)) : null;
  }

  /** The quads of one model as one block state variant places it (turned by x and y, uv locked or not). */
  #bake(variant) {
    const model = this.#model(variant.model);
    const quads = [];
    if (!model) return quads;
    const center = [8, 8, 8];
    const turnX = -(variant.x ?? 0), turnY = -(variant.y ?? 0);
    const turn = (p) => rotate(rotate(p, 'x', turnX, center), 'y', turnY, center);
    const turned = turnX !== 0 || turnY !== 0;
    for (const element of model.elements) {
      const rotation = element.rotation;
      // "rescale" stretches a turned plane so that it still reaches the block's edges.
      const stretch = rotation?.rescale ? 1 / Math.cos((Math.abs(rotation.angle) * Math.PI) / 180) : 1;
      for (const [faceName, face] of Object.entries(element.faces ?? {})) {
        const dir = DIRECTIONS.indexOf(faceName);
        const texture = this.#texture(model, face.texture);
        if (dir < 0 || !texture) continue;
        let corners = faceCorners(dir, element.from, element.to);
        const [x0, y0, z0] = element.from, [x1, y1, z1] = element.to;
        const uv = face.uv ?? [
          [x0, 16 - z1, x1, 16 - z0], [x0, z0, x1, z1], [16 - x1, 16 - y1, 16 - x0, 16 - y0],
          [x0, 16 - y1, x1, 16 - y0], [z0, 16 - y1, z1, 16 - y0], [16 - z1, 16 - y1, 16 - z0, 16 - y0],
        ][dir];
        const shift = ((face.rotation ?? 0) / 90) & 3;
        let uvs = [0, 1, 2, 3].map((i) => {
          const c = (i + shift) & 3;
          return [c === 0 || c === 1 ? uv[0] : uv[2], c === 0 || c === 3 ? uv[1] : uv[3]];
        });
        if (rotation) {
          corners = corners.map((p) => {
            const r = rotate(p, rotation.axis, rotation.angle, rotation.origin);
            if (stretch === 1) return r;
            const o = rotation.origin;
            return [
              rotation.axis === 'x' ? r[0] : o[0] + (r[0] - o[0]) * stretch,
              rotation.axis === 'y' ? r[1] : o[1] + (r[1] - o[1]) * stretch,
              rotation.axis === 'z' ? r[2] : o[2] + (r[2] - o[2]) * stretch,
            ];
          });
        }
        let cull = face.cullface ? DIRECTIONS.indexOf(face.cullface) : -1;
        if (turned) {
          corners = corners.map(turn);
          if (cull >= 0) cull = nearestDirection(sub(turn([8 + NORMALS[cull][0], 8 + NORMALS[cull][1], 8 + NORMALS[cull][2]]), center));
          if (variant.uvlock) {
            // A locked texture stays laid by position in the world while the shape turns under it.
            const facing = nearestDirection(cross(sub(corners[1], corners[0]), sub(corners[3], corners[0])));
            uvs = corners.map((p) => uvByPosition(facing, p));
          }
        }
        quads.push(makeQuad(
          corners.map((p) => [p[0] / 16, p[1] / 16, p[2] / 16]),
          uvs.map(([u, v]) => [u / 16, v / 16]),
          texture,
          {
            cull,
            tint: face.tintindex ?? -1,
            shade: element.shade !== false,
            emission: element.light_emission ?? 0,
            ao: model.ao,
          },
        ));
      }
    }
    return quads;
  }

  /**
   * The quads for a block with these properties. Returns a list of alternatives (the game picks
   * one by position where a state lists several models), each a list of quads; null when the block
   * has no state file.
   */
  forState(name, properties) {
    let file = this.states.get(name);
    if (file === undefined) {
      file = this.#json('blockstates', name);
      this.states.set(name, file);
    }
    if (!file) return null;
    const applies = [];
    if (file.variants) {
      for (const [key, variant] of Object.entries(file.variants)) {
        const matches = key === '' || key.split(',').every((pair) => {
          const [k, v] = pair.split('=');
          return properties[k] === undefined || properties[k] === v;
        });
        if (matches) { applies.push(variant); break; }
      }
    } else {
      const holds = (when) => {
        if (!when) return true;
        if (when.OR) return when.OR.some(holds);
        if (when.AND) return when.AND.every(holds);
        return Object.entries(when).every(([k, v]) => String(v).split('|').includes(properties[k]));
      };
      for (const part of file.multipart ?? []) if (holds(part.when)) applies.push(part.apply);
    }
    // Alternatives of the parts combine by index; nearly always there is one part or one choice.
    const choices = Math.max(1, ...applies.map((a) => (Array.isArray(a) ? a.length : 1)));
    const out = [];
    for (let c = 0; c < choices; c++) {
      const quads = [];
      for (const apply of applies) {
        const variant = Array.isArray(apply) ? apply[c % apply.length] : apply;
        for (const quad of this.#bake(variant)) quads.push(quad);
      }
      out.push(quads);
    }
    return out;
  }
}
