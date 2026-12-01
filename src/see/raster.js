// The canvas: a colour buffer, a depth buffer, and one routine that draws a textured flat quad
// (or triangle) in perspective.
//
// A quad is a parallelogram P0 + s1*E1 + s2*E2 with s1, s2 in 0..1. Seen from the eye, s1, s2 and
// 1/depth are each a ratio of two functions that are linear across the screen, so a quad needs no
// clipping and no triangles: every row gets its exact span from five inequalities, and every pixel
// costs one division. Depth is kept as 1/z (larger is nearer, 0 is the empty sky).

import { CUTOUT } from './textures.js';

export const OPAQUE = 0;
export const CUT = 1;
export const BLEND = 2;
export const ADD = 3;

export const SMOOTH = 1;
export const TRIANGLE = 2;

// Offsets into Raster.q, the slots a caller fills before quad().
export const Q_P = 0, Q_E1 = 3, Q_E2 = 6, Q_UV = 9, Q_C = 15, Q_ALPHA = 27, Q_SIZE = 28;

export class Raster {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.color = new Uint32Array(width * height);
    this.depth = new Float32Array(width * height);
    this.q = new Float64Array(Q_SIZE);
    this.near = 0.05;
    // What is being drawn, so the middle pixel can say what it shows: an object (a creature), or
    // null and a block's place and state in the four numbers.
    this.tag = null;
    this.tagX = 0;
    this.tagY = 0;
    this.tagZ = 0;
    this.tagState = 0;
    this.pick = null;
    this.pickDepth = 0;
    this.center = (height >> 1) * width + (width >> 1);
    // Fog for blended quads, which are drawn after the fog pass over everything solid.
    this.fogColor = [0, 0, 0];
    this.fogOf = null;
    this.setCamera([1, 0, 0], [0, 1, 0], [0, 0, -1], 70);
  }

  setCamera(right, up, forward, fovDegrees) {
    this.right = right;
    this.up = up;
    this.forward = forward;
    this.focal = this.height / 2 / Math.tan((fovDegrees * Math.PI) / 360);
    this.cx = this.width / 2;
    this.cy = this.height / 2;
  }

  /** Where a point relative to the eye lands: [x, y, z] in pixels and depth, or null behind the eye. */
  project(x, y, z) {
    const { right: r, up: u, forward: f } = this;
    const cz = x * f[0] + y * f[1] + z * f[2];
    if (cz <= this.near) return null;
    const cxx = x * r[0] + y * r[1] + z * r[2];
    const cyy = x * u[0] + y * u[1] + z * u[2];
    return [this.cx + (this.focal * cxx) / cz, this.cy - (this.focal * cyy) / cz, cz];
  }

  /** The direction through a pixel centre, relative to the eye, not normalised (forward part 1). */
  ray(px, py) {
    const { right: r, up: u, forward: f } = this;
    const dx = (px + 0.5 - this.cx) / this.focal, dy = -(py + 0.5 - this.cy) / this.focal;
    return [r[0] * dx + u[0] * dy + f[0], r[1] * dx + u[1] * dy + f[1], r[2] * dx + u[2] * dy + f[2]];
  }

  /**
   * Draw the quad in this.q with a texture. `mode` is OPAQUE, CUT (alpha test), BLEND or ADD;
   * `flags` may carry SMOOTH (the four corner colours differ) and TRIANGLE (only s1 + s2 <= 1).
   */
  quad(texture, mode, flags) {
    const q = this.q;
    const { right: R, up: U, forward: F, width: W, height: H, near } = this;
    const ax = q[0] * R[0] + q[1] * R[1] + q[2] * R[2], ay = q[0] * U[0] + q[1] * U[1] + q[2] * U[2], az = q[0] * F[0] + q[1] * F[1] + q[2] * F[2];
    const e1x = q[3] * R[0] + q[4] * R[1] + q[5] * R[2], e1y = q[3] * U[0] + q[4] * U[1] + q[5] * U[2], e1z = q[3] * F[0] + q[4] * F[1] + q[5] * F[2];
    const e2x = q[6] * R[0] + q[7] * R[1] + q[8] * R[2], e2y = q[6] * U[0] + q[7] * U[1] + q[8] * U[2], e2z = q[6] * F[0] + q[7] * F[1] + q[8] * F[2];

    const z1 = az + e1z, z2 = az + e2z, z3 = z1 + e2z;
    const triangle = (flags & TRIANGLE) !== 0;
    // Corners behind the eye: all of them and there is nothing to draw; some of them and the
    // quad's outline on the screen is not a simple box, so every row is asked instead.
    const behind = (az <= near ? 1 : 0) + (z1 <= near ? 1 : 0) + (z2 <= near ? 1 : 0) + (!triangle && z3 <= near ? 1 : 0);
    if (behind === (triangle ? 3 : 4)) return;
    const crossing = behind > 0;

    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const nn = nx * nx + ny * ny + nz * nz;
    const k = ax * nx + ay * ny + az * nz;
    // Seen edge-on, a quad covers nothing.
    if (nn === 0 || k * k < 1e-16 * nn * (ax * ax + ay * ay + az * az)) return;
    const focal = this.focal, invF = 1 / focal, cxh = this.cx - 0.5, cyh = this.cy - 0.5;

    let y0 = 0, y1 = H - 1, xlo = 0, xhi = W - 1, level = 0;
    if (!crossing) {
      const p0x = ax / az, p0y = ay / az;
      const p1x = (ax + e1x) / z1, p1y = (ay + e1y) / z1;
      const p2x = (ax + e2x) / z2, p2y = (ay + e2y) / z2;
      let minX = Math.min(p0x, p1x, p2x), maxX = Math.max(p0x, p1x, p2x);
      let minY = Math.min(p0y, p1y, p2y), maxY = Math.max(p0y, p1y, p2y);
      if (!triangle) {
        const p3x = (ax + e1x + e2x) / z3, p3y = (ay + e1y + e2y) / z3;
        if (p3x < minX) minX = p3x; else if (p3x > maxX) maxX = p3x;
        if (p3y < minY) minY = p3y; else if (p3y > maxY) maxY = p3y;
      }
      xlo = Math.ceil(this.cx + minX * focal - 1.5);
      xhi = Math.floor(this.cx + maxX * focal + 0.5);
      y0 = Math.ceil(this.cy - maxY * focal - 0.5);
      y1 = Math.floor(this.cy - minY * focal - 0.5);
      if (xlo < 0) xlo = 0;
      if (xhi > W - 1) xhi = W - 1;
      if (y0 < 0) y0 = 0;
      if (y1 > H - 1) y1 = H - 1;
      if (xlo > xhi || y0 > y1) return;
      if (texture.levels.length > 1 && !(texture.kind === CUTOUT && texture.coverage < 0.5)) {
        // The smaller copy whose texels are about a pixel wide, by the more squeezed of the two edges.
        const l1 = Math.hypot(p1x - p0x, p1y - p0y) * focal, l2 = Math.hypot(p2x - p0x, p2y - p0y) * focal;
        const t1 = Math.hypot((q[11] - q[9]) * texture.w, (q[12] - q[10]) * texture.h);
        const t2 = Math.hypot((q[13] - q[9]) * texture.w, (q[14] - q[10]) * texture.h);
        const rho = Math.max(t1 / (l1 + 1e-9), t2 / (l2 + 1e-9));
        if (rho > 1.5) level = Math.min(texture.levels.length - 1, Math.round(Math.log2(rho) - 0.25));
      }
    }

    const ik = 1 / k;
    const mx = nx * ik, my = ny * ik, mz = nz * ik;
    const inn = 1 / nn;
    // G1 is the in-plane vector with G1.E1 = 1 and G1.E2 = 0, G2 the other way round.
    const g1x = (e2y * nz - e2z * ny) * inn, g1y = (e2z * nx - e2x * nz) * inn, g1z = (e2x * ny - e2y * nx) * inn;
    const g2x = (ny * e1z - nz * e1y) * inn, g2y = (nz * e1x - nx * e1z) * inn, g2z = (nx * e1y - ny * e1x) * inn;
    const pg1 = ax * g1x + ay * g1y + az * g1z, pg2 = ax * g2x + ay * g2y + az * g2z;
    const a1x = g1x - pg1 * mx, a1y = g1y - pg1 * my, a1z = g1z - pg1 * mz;
    const a2x = g2x - pg2 * mx, a2y = g2y - pg2 * my, a2z = g2z - pg2 * mz;
    // Each of D (= 1/z), U (= s1/z) and V (= s2/z) is a*px + b*py + c over whole pixel numbers.
    const Da = mx * invF, Db = -my * invF, Dc = mz - Da * cxh - Db * cyh;
    const Ua = a1x * invF, Ub = -a1y * invF, Uc = a1z - Ua * cxh - Ub * cyh;
    const Va = a2x * invF, Vb = -a2y * invF, Vc = a2z - Va * cxh - Vb * cyh;
    // The far edges: D - U >= 0 and D - V >= 0, or for a triangle D - U - V >= 0.
    const Sa = triangle ? Da - Ua - Va : Da - Ua, Sb = triangle ? Db - Ub - Vb : Db - Ub, Sc = triangle ? Dc - Uc - Vc : Dc - Uc;
    const Ta = Da - Va, Tb = Db - Vb, Tc = Dc - Vc;
    const invNear = 1 / near;

    const tex = texture.levels[level];
    const tw = tex.w, th = tex.h, texels = tex.data;
    const tu0 = q[9] * tw, tv0 = q[10] * th;
    const tu1 = (q[11] - q[9]) * tw, tv1 = (q[12] - q[10]) * th;
    const tu2 = (q[13] - q[9]) * tw, tv2 = (q[14] - q[10]) * th;
    const twm = tw - 1, thm = th - 1;

    const smooth = (flags & SMOOTH) !== 0;
    const r00 = q[15], g00 = q[16], b00 = q[17];
    const r10 = q[18] - r00, g10 = q[19] - g00, b10 = q[20] - b00;
    const r01 = q[21] - r00, g01 = q[22] - g00, b01 = q[23] - b00;
    const r11 = q[24] - q[18] - q[21] + r00, g11 = q[25] - q[19] - q[22] + g00, b11 = q[26] - q[20] - q[23] + b00;
    const alpha = q[27] / 65025;
    const threshold = mode === CUT ? (level === 0 ? 26 : 100) : mode === OPAQUE ? -1 : 1;

    const color = this.color, depth = this.depth, center = this.center;
    const fogOf = this.fogOf, fr = this.fogColor[0], fg = this.fogColor[1], fb = this.fogColor[2];

    for (let py = y0; py <= y1; py++) {
      let lo = xlo, hi = xhi, g, t;
      g = Ub * py + Uc;
      if (Ua > 0) { t = -g / Ua; if (t > lo) lo = t; } else if (Ua < 0) { t = -g / Ua; if (t < hi) hi = t; } else if (g < 0) continue;
      g = Vb * py + Vc;
      if (Va > 0) { t = -g / Va; if (t > lo) lo = t; } else if (Va < 0) { t = -g / Va; if (t < hi) hi = t; } else if (g < 0) continue;
      g = Sb * py + Sc;
      if (Sa > 0) { t = -g / Sa; if (t > lo) lo = t; } else if (Sa < 0) { t = -g / Sa; if (t < hi) hi = t; } else if (g < 0) continue;
      if (!triangle) {
        g = Tb * py + Tc;
        if (Ta > 0) { t = -g / Ta; if (t > lo) lo = t; } else if (Ta < 0) { t = -g / Ta; if (t < hi) hi = t; } else if (g < 0) continue;
      }
      if (crossing) {
        g = invNear - Db * py - Dc;
        if (Da < 0) { t = g / Da; if (t > lo) lo = t; } else if (Da > 0) { t = g / Da; if (t < hi) hi = t; } else if (g < 0) continue;
      }
      const x0 = Math.ceil(lo), x1 = Math.floor(hi);
      if (!(x0 <= x1)) continue;
      let D = Da * x0 + Db * py + Dc, Un = Ua * x0 + Ub * py + Uc, Vn = Va * x0 + Vb * py + Vc;
      let i = py * W + x0;
      for (let px = x0; px <= x1; px++, i++, D += Da, Un += Ua, Vn += Va) {
        if (D < depth[i] || !(D > 0)) continue;
        const z = 1 / D;
        const s1 = Un * z, s2 = Vn * z;
        let tx = (tu0 + s1 * tu1 + s2 * tu2) | 0, ty = (tv0 + s1 * tv1 + s2 * tv2) | 0;
        if (tx < 0) tx = 0; else if (tx > twm) tx = twm;
        if (ty < 0) ty = 0; else if (ty > thm) ty = thm;
        const texel = texels[ty * tw + tx];
        const ta = texel >>> 24;
        if (ta < threshold) continue;
        let cr = r00, cg = g00, cb = b00;
        if (smooth) {
          const s12 = s1 * s2;
          cr += s1 * r10 + s2 * r01 + s12 * r11;
          cg += s1 * g10 + s2 * g01 + s12 * g11;
          cb += s1 * b10 + s2 * b01 + s12 * b11;
        }
        let r = (texel & 255) * cr, gg = ((texel >> 8) & 255) * cg, b = ((texel >> 16) & 255) * cb;
        if (mode >= BLEND) {
          const a = ta * alpha;
          const old = color[i];
          const or = old & 255, og = (old >> 8) & 255, ob = (old >> 16) & 255;
          if (mode === ADD) {
            r = or + r * a;
            gg = og + gg * a;
            b = ob + b * a;
            if (r > 255) r = 255;
            if (gg > 255) gg = 255;
            if (b > 255) b = 255;
            color[i] = (r | 0) | ((gg | 0) << 8) | ((b | 0) << 16) | 0xff000000;
            continue;
          }
          if (fogOf !== null) {
            const dx = (px - cxh) * invF, dy = (py - cyh) * invF;
            const f = fogOf(z * Math.sqrt(dx * dx + dy * dy + 1));
            r += (fr - r) * f;
            gg += (fg - gg) * f;
            b += (fb - b) * f;
          }
          r = or + (r - or) * a;
          gg = og + (gg - og) * a;
          b = ob + (b - ob) * a;
        }
        color[i] = (r | 0) | ((gg | 0) << 8) | ((b | 0) << 16) | 0xff000000;
        depth[i] = D;
        if (i === center) {
          this.pick = this.tag ?? { x: this.tagX, y: this.tagY, z: this.tagZ, state: this.tagState };
          this.pickDepth = z;
        }
      }
    }
  }
}
