// Box models: what the game draws creatures, beds and chests with. A model is boxes cut from one
// texture sheet, each hanging from a pivot that can be turned. This follows the game's own
// conventions (units of 1/16 block, the sheet layout of a box, the order of turns) so that part
// lists can be written down the way the game defines them.

import { CUT, BLEND } from './raster.js';
import { TRANSLUCENT } from './textures.js';

/** A stack of transforms; each new one applies to the model before the ones already there. */
export class Pose {
  constructor() {
    this.m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    this.saved = [];
  }

  push() { this.saved.push(this.m.slice()); return this; }
  pop() { this.m = this.saved.pop(); return this; }

  #multiply(b) {
    const a = this.m, out = new Array(12);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
      }
    }
    this.m = out;
    return this;
  }

  translate(x, y, z) { return this.#multiply([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z]); }
  scale(x, y = x, z = x) { return this.#multiply([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0]); }
  rotateX(a) { const c = Math.cos(a), s = Math.sin(a); return a ? this.#multiply([1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0]) : this; }
  rotateY(a) { const c = Math.cos(a), s = Math.sin(a); return a ? this.#multiply([c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0]) : this; }
  rotateZ(a) { const c = Math.cos(a), s = Math.sin(a); return a ? this.#multiply([c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]) : this; }

  apply(x, y, z) {
    const m = this.m;
    return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
  }
}

// The two lamps the game lights every creature with, whatever the hour.
const LAMP_A = [0.2 / 1.2369, 1 / 1.2369, -0.7 / 1.2369], LAMP_B = [-0.2 / 1.2369, 1 / 1.2369, 0.7 / 1.2369];

export class BoxDrawer {
  constructor(raster) {
    this.raster = raster;
    this.texture = null;
    this.light = [1, 1, 1];
    this.tint = [1, 1, 1];
    this.shaded = true;
  }

  /** Choose the sheet, the light (a light map colour) and an optional tint for the boxes that follow. */
  use(texture, light, tint = [1, 1, 1]) {
    this.texture = texture;
    this.light = light;
    this.tint = tint;
    return this;
  }

  /** One flat quad from three of its corners (where the sheet's u1v1, u1v2 and u2v1 land), lit by its facing. */
  quad(p, down, across, u1, v1, u2, v2, outward) {
    const raster = this.raster, q = raster.q, texture = this.texture;
    const e1 = [down[0] - p[0], down[1] - p[1], down[2] - p[2]], e2 = [across[0] - p[0], across[1] - p[1], across[2] - p[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length === 0) return;
    n = n.map((v) => v / length);
    if (outward && n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2] < 0) n = n.map((v) => -v);
    if (outward && p[0] * n[0] + p[1] * n[1] + p[2] * n[2] >= 0) return;
    const lamps = Math.max(0, n[0] * LAMP_A[0] + n[1] * LAMP_A[1] + n[2] * LAMP_A[2]) + Math.max(0, n[0] * LAMP_B[0] + n[1] * LAMP_B[1] + n[2] * LAMP_B[2]);
    const shade = this.shaded ? Math.min(1, lamps * 0.6 + 0.4) : 1;
    q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
    q[3] = e1[0]; q[4] = e1[1]; q[5] = e1[2];
    q[6] = e2[0]; q[7] = e2[1]; q[8] = e2[2];
    q[9] = u1 / texture.w; q[10] = v1 / texture.h;
    q[11] = u1 / texture.w; q[12] = v2 / texture.h;
    q[13] = u2 / texture.w; q[14] = v1 / texture.h;
    q[15] = this.light[0] * this.tint[0] * shade;
    q[16] = this.light[1] * this.tint[1] * shade;
    q[17] = this.light[2] * this.tint[2] * shade;
    q[27] = 255;
    raster.quad(texture, texture.kind === TRANSLUCENT ? BLEND : CUT, 0);
  }

  /**
   * A box as the game's models give it: sheet offset (u, v), the corner (x, y, z) and the size,
   * all in 1/16 block; `grow` fattens it without moving its texture; `mirror` flips it left to right.
   */
  box(pose, u, v, x, y, z, w, h, d, grow = 0, mirror = false) {
    let x1 = (x - grow) / 16, x2 = (x + w + grow) / 16;
    const y1 = (y - grow) / 16, y2 = (y + h + grow) / 16, z1 = (z - grow) / 16, z2 = (z + d + grow) / 16;
    if (mirror) [x1, x2] = [x2, x1];
    const c = [
      pose.apply(x1, y1, z1), pose.apply(x2, y1, z1), pose.apply(x2, y2, z1), pose.apply(x1, y2, z1),
      pose.apply(x1, y1, z2), pose.apply(x2, y1, z2), pose.apply(x2, y2, z2), pose.apply(x1, y2, z2),
    ];
    const middle = pose.apply((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
    const u0 = u, u1 = u + d, u2 = u + d + w, u3 = u + d + w + w, u4 = u + d + w + d, u5 = u + d + w + d + w;
    const v0 = v, v1 = v + d, v2 = v + d + h;
    // Each face: its four corners in the game's order, then the sheet rectangle (u1, v1, u2, v2);
    // corner 0 shows (u2, v1), corner 1 (u1, v1), corner 2 (u1, v2).
    const faces = [
      [5, 4, 0, 1, u1, v0, u2, v1],
      [2, 3, 7, 6, u2, v1, u3, v0],
      [0, 4, 7, 3, u0, v1, u1, v2],
      [1, 0, 3, 2, u1, v1, u2, v2],
      [5, 1, 2, 6, u2, v1, u4, v2],
      [4, 5, 6, 7, u4, v1, u5, v2],
    ];
    for (const [a, b, e, , fu1, fv1, fu2, fv2] of faces) {
      const p = c[b], down = c[e], across = c[a];
      const center = [(across[0] + down[0]) / 2, (across[1] + down[1]) / 2, (across[2] + down[2]) / 2];
      this.quad(p, down, across, fu1, fv1, fu2, fv2, [center[0] - middle[0], center[1] - middle[1], center[2] - middle[2]]);
    }
  }

  /**
   * Draw a tree of parts: { at: [x, y, z], turn: [x, y, z], boxes: [[u, v, x, y, z, w, h, d, grow, mirror]], parts: [...] }.
   */
  parts(pose, list) {
    for (const part of list) {
      if (!part) continue;
      pose.push();
      if (part.at) pose.translate(part.at[0] / 16, part.at[1] / 16, part.at[2] / 16);
      if (part.turn) pose.rotateZ(part.turn[2]).rotateY(part.turn[1]).rotateX(part.turn[0]);
      for (const b of part.boxes ?? []) this.box(pose, ...b);
      if (part.parts) this.parts(pose, part.parts);
      pose.pop();
    }
  }
}
