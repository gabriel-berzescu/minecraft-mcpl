// From sections of block state ids to lit quads on the canvas.
//
// Sections are walked nearest first. Each gets a copy of itself with one cell of its neighbours
// around it (states, flags and light), so that hidden faces, corner shadows and smooth light need
// no lookups across sections. A section whose whole box is already behind what has been drawn is
// skipped: that is what keeps the caves under a landscape from costing anything.

import { AIR, OCCLUDES, DARKENS, SAME, WATER, LAVA, SOLID, UNLOADED } from './blocks.js';
import { OPAQUE, CUT, BLEND, SMOOTH, TRIANGLE, Q_SIZE } from './raster.js';
import { TRANSLUCENT, SOLID as TEXTURE_SOLID } from './textures.js';
import { LIGHT_STEPS } from './env.js';
import { pickVariant, plantOffset } from './javarandom.js';

const P = 18, PP = 18 * 18, CELLS = 18 * 18 * 18;
const STEP = [-PP, PP, -P, P, -1, 1];                 // one cell toward down, up, north, south, west, east
const ACROSS = [1, 1, 1, 1, P, P];                     // the two axes across a face: a ...
const ALONG = [P, P, PP, PP, PP, PP];                  // ... and b
const SHADE = [0.5, 1, 0.8, 0.8, 0.6, 0.6];
const UNLOADED_STATE = 0xffff;

export class Mesher {
  constructor(blocks, raster) {
    this.blocks = blocks;
    this.raster = raster;
    this.states = new Uint16Array(CELLS);
    this.flags = new Uint8Array(CELLS);
    this.light = new Uint8Array(CELLS);
    this.translucent = [];
    this.specials = [];
    this.corner = new Float64Array(12);   // per face corner: shade, block light, sky light
    this.stats = { sections: 0, hidden: 0, quads: 0 };
  }

  /**
   * Draw every loaded section in view. Opaque and cut-out quads go straight to the canvas;
   * translucent ones and the blocks drawn as box models (beds, chests) are kept for later.
   * @param env   { lightmap, tints: { grass, foliage, water }, fluids: { water, waterFlow, lava, lavaFlow } }
   * @param pause async () => void, called now and then so the caller can let other work through
   */
  async draw(scene, env, pause) {
    const raster = this.raster;
    const eye = scene.eye;
    this.eye = eye;
    this.env = env;
    this.translucent.length = 0;
    this.specials.length = 0;
    this.stats = { sections: 0, hidden: 0, quads: 0 };
    const radius = scene.radius ?? 128;
    const reach = Math.ceil(radius / 16) + 1;
    const ecx = Math.floor(eye[0]) >> 4, ecz = Math.floor(eye[2]) >> 4;
    const minS = (scene.minY ?? -64) >> 4, maxS = ((scene.maxY ?? 320) >> 4) - 1;

    // A scene made by hand carries no light at all: then the sky lights everything.
    this.noLight = true;
    for (let sy = minS; sy <= maxS && this.noLight; sy++) if (scene.light(ecx, sy, ecz) !== undefined) this.noLight = false;

    // The four side planes of the view, as inward normals.
    const { right: R, up: U, forward: F } = raster;
    const tanH = raster.width / 2 / raster.focal, tanV = raster.height / 2 / raster.focal;
    const planes = [
      [R[0] + tanH * F[0], R[1] + tanH * F[1], R[2] + tanH * F[2]],
      [-R[0] + tanH * F[0], -R[1] + tanH * F[1], -R[2] + tanH * F[2]],
      [U[0] + tanV * F[0], U[1] + tanV * F[1], U[2] + tanV * F[2]],
      [-U[0] + tanV * F[0], -U[1] + tanV * F[1], -U[2] + tanV * F[2]],
    ];
    const list = [];
    for (let cx = ecx - reach; cx <= ecx + reach; cx++) {
      for (let cz = ecz - reach; cz <= ecz + reach; cz++) {
        const x0 = cx * 16 - eye[0], z0 = cz * 16 - eye[2];
        const nearX = x0 > 0 ? x0 : x0 + 16 < 0 ? x0 + 16 : 0, nearZ = z0 > 0 ? z0 : z0 + 16 < 0 ? z0 + 16 : 0;
        if (nearX * nearX + nearZ * nearZ > radius * radius) continue;
        for (let sy = minS; sy <= maxS; sy++) {
          const y0 = sy * 16 - eye[1];
          let outside = false;
          for (const n of planes) {
            // The corner of the box farthest along the plane's normal decides.
            if ((n[0] > 0 ? x0 + 16 : x0) * n[0] + (n[1] > 0 ? y0 + 16 : y0) * n[1] + (n[2] > 0 ? z0 + 16 : z0) * n[2] < 0) { outside = true; break; }
          }
          if (outside) continue;
          const nearY = y0 > 0 ? y0 : y0 + 16 < 0 ? y0 + 16 : 0;
          list.push({ cx, sy, cz, near: nearX * nearX + nearY * nearY + nearZ * nearZ });
        }
      }
    }
    list.sort((a, b) => a.near - b.near);

    for (const entry of list) {
      const section = scene.section(entry.cx, entry.sy, entry.cz);
      if (section === undefined || section === 0) continue;
      if (entry.near > 16 && this.#hidden(entry)) { this.stats.hidden++; continue; }
      this.#gather(scene, entry.cx, entry.sy, entry.cz);
      this.#section(entry.cx * 16, entry.sy * 16, entry.cz * 16);
      this.stats.sections++;
      await pause();
    }
  }

  /** True when every pixel the section's box could touch already holds something nearer. */
  #hidden({ cx, sy, cz }) {
    const raster = this.raster, eye = this.eye;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, nearest = Infinity;
    for (let k = 0; k < 8; k++) {
      const p = raster.project(cx * 16 + (k & 1 ? 16 : 0) - eye[0], sy * 16 + (k & 2 ? 16 : 0) - eye[1], cz * 16 + (k & 4 ? 16 : 0) - eye[2]);
      if (!p) return false;
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < nearest) nearest = p[2];
    }
    const x0 = Math.max(0, Math.floor(minX)), x1 = Math.min(raster.width - 1, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(raster.height - 1, Math.ceil(maxY));
    const limit = 1 / nearest, depth = raster.depth, width = raster.width;
    for (let y = y0; y <= y1; y++) {
      for (let i = y * width + x0, end = y * width + x1; i <= end; i++) if (depth[i] < limit) return false;
    }
    return true;
  }

  /** Copy a section and the shell of cells around it into the padded arrays. */
  #gather(scene, cx, sy, cz) {
    const states = this.states, flags = this.flags, light = this.light, blocks = this.blocks, known = blocks.flags;
    const dark = this.noLight ? 0xf0 : 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let oz = -1; oz <= 1; oz++) {
        for (let ox = -1; ox <= 1; ox++) {
          const s = scene.section(cx + ox, sy + oy, cz + oz);
          let l = s === undefined ? 0xf0 : scene.light(cx + ox, sy + oy, cz + oz);
          if (l === undefined) l = dark;
          const uniform = typeof s !== 'object', uniformLight = typeof l !== 'object';
          let state = s === undefined ? UNLOADED_STATE : uniform ? s : 0;
          let flag = s === undefined ? UNLOADED | OCCLUDES | SOLID : uniform ? blocks.flagsOf(s) : 0;
          const xa = ox < 0 ? 15 : 0, xb = ox > 0 ? 0 : 15;
          const ya = oy < 0 ? 15 : 0, yb = oy > 0 ? 0 : 15;
          const za = oz < 0 ? 15 : 0, zb = oz > 0 ? 0 : 15;
          for (let y = ya; y <= yb; y++) {
            for (let z = za; z <= zb; z++) {
              let src = (y << 8) | (z << 4) | xa;
              let dst = ((y + oy * 16 + 1) * P + (z + oz * 16 + 1)) * P + xa + ox * 16 + 1;
              for (let x = xa; x <= xb; x++, src++, dst++) {
                if (!uniform) {
                  state = s[src];
                  flag = known[state];
                  if (flag === 255) flag = blocks.flagsOf(state);
                }
                states[dst] = state;
                flags[dst] = flag;
                light[dst] = uniformLight ? l : l[src];
              }
            }
          }
        }
      }
    }
  }

  #section(baseX, baseY, baseZ) {
    const flags = this.flags, states = this.states, blocks = this.blocks;
    for (let y = 0; y < 16; y++) {
      for (let z = 0; z < 16; z++) {
        let i = (y + 1) * PP + (z + 1) * P + 1;
        for (let x = 0; x < 16; x++, i++) {
          const f = flags[i];
          if (f & AIR) continue;
          if ((f & OCCLUDES) && (flags[i + 1] & flags[i - 1] & flags[i + P] & flags[i - P] & flags[i + PP] & flags[i - PP] & OCCLUDES)) continue;
          this.#block(blocks.info(states[i]), f, i, baseX + x, baseY + y, baseZ + z);
        }
      }
    }
  }

  #block(info, f, i, wx, wy, wz) {
    const raster = this.raster, q = raster.q, eye = this.eye, flags = this.flags, env = this.env;
    let rx = wx - eye[0], ry = wy - eye[1], rz = wz - eye[2];
    raster.tag = null;
    raster.tagX = wx;
    raster.tagY = wy;
    raster.tagZ = wz;
    raster.tagState = info.state;
    if (info.special) this.specials.push({ info, x: wx, y: wy, z: wz, light: this.light[i] });
    const alternatives = info.alternatives;
    const quads = alternatives.length > 1 ? alternatives[pickVariant(wx, wy, wz, alternatives.length)] : alternatives[0];
    if (info.offset) {
      const o = plantOffset(wx, wz, info.offset === 2);
      rx += o[0];
      ry += o[1];
      rz += o[2];
    }
    for (let n = 0; n < quads.length; n++) {
      const quad = quads[n];
      if (quad.cull >= 0) {
        const j = i + STEP[quad.cull];
        if (flags[j] & OCCLUDES) continue;
        if ((f & SAME) && this.states[j] === info.state) continue;
      }
      const p = quad.p, normal = quad.n;
      const px = rx + p[0], py = ry + p[1], pz = rz + p[2];
      if (px * normal[0] + py * normal[1] + pz * normal[2] >= 0) continue;
      q[0] = px; q[1] = py; q[2] = pz;
      const e1 = quad.e1, e2 = quad.e2, uv = quad.uv;
      q[3] = e1[0]; q[4] = e1[1]; q[5] = e1[2];
      q[6] = e2[0]; q[7] = e2[1]; q[8] = e2[2];
      q[9] = uv[0]; q[10] = uv[1]; q[11] = uv[2]; q[12] = uv[3]; q[13] = uv[4]; q[14] = uv[5];
      let tint = null;
      if (quad.tint >= 0 && info.tints) {
        tint = info.tints[quad.tint] ?? null;
        if (typeof tint === 'string') tint = (env.tintsFor ? env.tintsFor(wx, wy, wz) : env.tints)[tint];
        else if (typeof tint === 'number') tint = [((tint >> 16) & 255) / 255, ((tint >> 8) & 255) / 255, (tint & 255) / 255];
      }
      const smooth = this.#lightQuad(quad, i, info.ao && quad.ao !== false, tint);
      const texture = quad.texture;
      this.stats.quads++;
      if (texture.kind === TRANSLUCENT) {
        q[27] = 255;
        this.#keep(texture, smooth);
      } else raster.quad(texture, texture.kind === TEXTURE_SOLID ? OPAQUE : CUT, smooth);
    }
    if (f & (WATER | LAVA)) this.#fluid(info, f, i, wx - eye[0], wy - eye[1], wz - eye[2]);
  }

  /** Fill the quad's four corner colours from the light around it. Returns SMOOTH or 0. */
  #lightQuad(quad, i, soft, tint) {
    const q = this.raster.q, light = this.light, flags = this.flags, map = this.env.lightmap;
    const dir = quad.dir;
    const j = quad.outer ? i + STEP[dir] : i;
    const shade = quad.shade ? SHADE[dir] : 1;
    const tr = tint ? tint[0] : 1, tg = tint ? tint[1] : 1, tb = tint ? tint[2] : 1;
    const here = light[j];
    if (!soft) {
      const block = Math.max(here & 15, quad.emission), sky = here >> 4;
      const o = (block * 4 * LIGHT_STEPS + sky * 4) * 3;
      const r = map[o] * shade * tr, g = map[o + 1] * shade * tg, b = map[o + 2] * shade * tb;
      q[15] = r; q[16] = g; q[17] = b;
      return 0;
    }
    // The four corners of the block face: each averages the cell in front of the face with its
    // two neighbours along the edges and the one diagonally across.
    const a = ACROSS[dir], b = ALONG[dir], corner = this.corner;
    const hereBlock = here & 15, hereSky = here >> 4, hereShade = flags[j] & DARKENS ? 0.2 : 1;
    for (let c = 0; c < 4; c++) {
      const ja = j + (c & 1 ? a : -a), jb = j + (c & 2 ? b : -b);
      const fa = flags[ja], fb = flags[jb];
      const jc = (fa & OCCLUDES) && (fb & OCCLUDES) ? ja : ja + (c & 2 ? b : -b);
      const fc = flags[jc];
      let la = light[ja], lb = light[jb], lc = light[jc];
      if (la === 0) la = here;
      if (lb === 0) lb = here;
      if (lc === 0) lc = here;
      corner[c * 3] = ((fa & DARKENS ? 0.2 : 1) + (fb & DARKENS ? 0.2 : 1) + (fc & DARKENS ? 0.2 : 1) + hereShade) * 0.25;
      corner[c * 3 + 1] = (la & 15) + (lb & 15) + (lc & 15) + hereBlock;
      corner[c * 3 + 2] = (la >> 4) + (lb >> 4) + (lc >> 4) + hereSky;
    }
    const ab = quad.ab, emission = quad.emission * 4;
    let same = true;
    for (let v = 0; v < 4; v++) {
      const u = ab[v * 2], w = ab[v * 2 + 1];
      const w00 = (1 - u) * (1 - w), w10 = u * (1 - w), w01 = (1 - u) * w, w11 = u * w;
      const ao = corner[0] * w00 + corner[3] * w10 + corner[6] * w01 + corner[9] * w11;
      let block = Math.round(corner[1] * w00 + corner[4] * w10 + corner[7] * w01 + corner[10] * w11);
      const sky = Math.round(corner[2] * w00 + corner[5] * w10 + corner[8] * w01 + corner[11] * w11);
      if (block < emission) block = emission;
      const o = (block * LIGHT_STEPS + sky) * 3;
      const k = ao * shade;
      const r = map[o] * k * tr, g = map[o + 1] * k * tg, bl = map[o + 2] * k * tb;
      const at = 15 + v * 3;
      q[at] = r; q[at + 1] = g; q[at + 2] = bl;
      if (v > 0 && (r !== q[15] || g !== q[16] || bl !== q[17])) same = false;
    }
    return same ? 0 : SMOOTH;
  }

  /** Remember the quad in the raster's slots for the translucent pass, far ones first. */
  #keep(texture, flags) {
    const q = this.raster.q;
    const cx = q[0] + (q[3] + q[6]) / 2, cy = q[1] + (q[4] + q[7]) / 2, cz = q[2] + (q[5] + q[8]) / 2;
    const raster = this.raster;
    this.translucent.push({ q: q.slice(0, Q_SIZE), texture, flags, far: cx * cx + cy * cy + cz * cz, x: raster.tagX, y: raster.tagY, z: raster.tagZ, state: raster.tagState });
  }

  /** How high a fluid stands in a cell, as its neighbours see it: -1 for a wall, 0 for air. */
  #height(j, kind) {
    const f = this.flags[j];
    if (f & kind) {
      if (this.flags[j + PP] & kind) return 1;
      const level = this.blocks.info(this.states[j]).level;
      return level >= 8 || level === 0 ? 8 / 9 : (8 - level) / 9;
    }
    return f & SOLID ? -1 : 0;
  }

  #cornerHeight(own, h1, h2, diagonal, kind) {
    if (h1 >= 1 || h2 >= 1) return 1;
    let sum = 0, weight = 0;
    const add = (h) => {
      if (h >= 0.8) { sum += h * 10; weight += 10; } else if (h >= 0) { sum += h; weight += 1; }
    };
    if (h1 > 0 || h2 > 0) {
      const h = this.#height(diagonal, kind);
      if (h >= 1) return 1;
      add(h);
    }
    add(own);
    add(h1);
    add(h2);
    return sum / weight;
  }

  /** Water or lava in a cell: a sagging top, and sides where it borders something else. */
  #fluid(info, f, i, rx, ry, rz) {
    const kind = f & WATER ? WATER : LAVA;
    const flags = this.flags, light = this.light, env = this.env, q = this.raster.q;
    const still = kind === WATER ? env.fluids.water : env.fluids.lava;
    const flow = kind === WATER ? env.fluids.waterFlow : env.fluids.lavaFlow;
    if (!still) return;
    const eye = this.eye;
    const tint = kind === WATER && env.fluids.tinted
      ? (env.tintsFor ? env.tintsFor(Math.round(rx + eye[0]), Math.round(ry + eye[1]), Math.round(rz + eye[2])) : env.tints).water
      : [1, 1, 1];
    const above = light[i + PP], here = light[i];
    const block = kind === LAVA ? 15 : Math.max(here & 15, above & 15), sky = Math.max(here >> 4, above >> 4);
    const o = (block * 4 * LIGHT_STEPS + sky * 4) * 3;
    const map = env.lightmap;
    const lr = map[o] * tint[0], lg = map[o + 1] * tint[1], lb = map[o + 2] * tint[2];
    const mode = still.kind === TRANSLUCENT ? BLEND : OPAQUE;
    const emit = (shade, texture, flag) => {
      q[15] = lr * shade; q[16] = lg * shade; q[17] = lb * shade;
      q[27] = 255;
      this.stats.quads++;
      if (mode === BLEND) this.#keep(texture, flag);
      else this.raster.quad(texture, OPAQUE, flag);
    };

    const own = this.#height(i, kind);
    let h00 = 1, h01 = 1, h10 = 1, h11 = 1;   // corners named x then z
    if (own < 1) {
      const n = this.#height(i - P, kind), s = this.#height(i + P, kind), w = this.#height(i - 1, kind), e = this.#height(i + 1, kind);
      h00 = this.#cornerHeight(own, n, w, i - P - 1, kind);
      h10 = this.#cornerHeight(own, n, e, i - P + 1, kind);
      h01 = this.#cornerHeight(own, s, w, i + P - 1, kind);
      h11 = this.#cornerHeight(own, s, e, i + P + 1, kind);
    }
    const sag = 0.001;
    const fa = flags[i + PP];
    if (!(fa & kind) && !((fa & OCCLUDES) && h00 >= 1 && h01 >= 1 && h10 >= 1 && h11 >= 1)) {
      // The top, as two triangles because its corners need not lie in one plane. Seen from
      // above or, under water, from below.
      q[0] = rx; q[1] = ry + h00 - sag; q[2] = rz;
      q[3] = 0; q[4] = h01 - h00; q[5] = 1;
      q[6] = 1; q[7] = h10 - h00; q[8] = 0;
      q[9] = 0; q[10] = 0; q[11] = 0; q[12] = 1; q[13] = 1; q[14] = 0;
      if (Math.abs(h00 + h11 - h01 - h10) < 1e-6) emit(1, still, 0);
      else {
        emit(1, still, TRIANGLE);
        q[0] = rx + 1; q[1] = ry + h11 - sag; q[2] = rz + 1;
        q[3] = 0; q[4] = h10 - h11; q[5] = -1;
        q[6] = -1; q[7] = h01 - h11; q[8] = 0;
        q[9] = 1; q[10] = 1; q[11] = 1; q[12] = 0; q[13] = 0; q[14] = 1;
        emit(1, still, TRIANGLE);
      }
    }
    const fb = flags[i - PP];
    if (!(fb & kind) && !(fb & OCCLUDES) && ry > 0) {
      q[0] = rx; q[1] = ry + sag; q[2] = rz;
      q[3] = 0; q[4] = 0; q[5] = 1;
      q[6] = 1; q[7] = 0; q[8] = 0;
      q[9] = 0; q[10] = 0; q[11] = 0; q[12] = 1; q[13] = 1; q[14] = 0;
      emit(0.5, still, 0);
    }
    // Sides: [neighbour step, corner a (x, z, height), corner b, shade].
    const sides = [
      [-P, 0, 0, h00, 1, 0, h10, 0.8],
      [P, 1, 1, h11, 0, 1, h01, 0.8],
      [-1, 0, 1, h01, 0, 0, h00, 0.6],
      [1, 1, 0, h10, 1, 1, h11, 0.6],
    ];
    for (const [step, ax, az, ah, bx, bz, bh, shade] of sides) {
      const fn = flags[i + step];
      if (fn & (kind | OCCLUDES)) continue;
      const inX = step === -1 ? sag : step === 1 ? -sag : 0, inZ = step === -P ? sag : step === P ? -sag : 0;
      // The flowing texture is twice the size of a block face; the game shows its top left quarter.
      q[0] = rx + ax + inX; q[1] = ry + ah; q[2] = rz + az + inZ;
      q[3] = 0; q[4] = -ah; q[5] = 0;
      q[6] = bx - ax; q[7] = bh - ah; q[8] = bz - az;
      q[9] = 0; q[10] = (1 - ah) * 0.5; q[11] = 0; q[12] = 0.5; q[13] = 0.5; q[14] = (1 - bh) * 0.5;
      if (Math.abs(ah - bh) < 1e-6) emit(shade, flow ?? still, 0);
      else {
        emit(shade, flow ?? still, TRIANGLE);
        q[0] = rx + bx + inX; q[1] = ry; q[2] = rz + bz + inZ;
        q[3] = 0; q[4] = bh; q[5] = 0;
        q[6] = ax - bx; q[7] = 0; q[8] = az - bz;
        q[9] = 0.5; q[10] = 0.5; q[11] = 0.5; q[12] = (1 - bh) * 0.5; q[13] = 0; q[14] = 0.5;
        emit(shade, flow ?? still, TRIANGLE);
      }
    }
  }

  /** Draw what was kept, far to near, blended over what is there. */
  drawTranslucent() {
    const raster = this.raster;
    this.translucent.sort((a, b) => b.far - a.far);
    for (const item of this.translucent) {
      raster.q.set(item.q);
      raster.tag = null;
      raster.tagX = item.x;
      raster.tagY = item.y;
      raster.tagZ = item.z;
      raster.tagState = item.state;
      raster.quad(item.texture, BLEND, item.flags);
    }
  }
}
