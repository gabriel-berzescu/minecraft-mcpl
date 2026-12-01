// The sky behind everything, and the fog in front of it: the dome fading to the fog colour at the
// horizon, the orange of sunrise and sunset, sun, moon and stars, and the haze over what is far.

import { ADD, Q_SIZE } from './raster.js';
import { JavaRandom } from './javarandom.js';

let starCache = null;

/** The game's 1500 stars (fewer survive its own filter), each [x, y, z, size] on the unit sphere. */
function stars() {
  if (starCache) return starCache;
  const random = new JavaRandom(0, 10842);
  starCache = [];
  for (let i = 0; i < 1500; i++) {
    const x = random.nextFloat() * 2 - 1, y = random.nextFloat() * 2 - 1, z = random.nextFloat() * 2 - 1;
    const size = 0.15 + random.nextFloat() * 0.1;
    const d = x * x + y * y + z * z;
    if (d <= 0.010000001 || d >= 1) continue;
    const length = Math.sqrt(d);
    starCache.push([x / length, y / length, z / length, size]);
    random.nextDouble();   // the star's own turn, which a dot this small does not show
  }
  return starCache;
}

/** Fill the whole canvas with sky: call before anything else is drawn. */
export async function drawSky(raster, env, view, textures, pause) {
  const { width, height, color } = raster;
  const { skyColor, fogColor, sunrise } = env;
  const east = env.sunDir[0] > 0 ? 1 : -1;
  const { right: R, up: U, forward: F } = raster;
  const invF = 1 / raster.focal;
  const d = [0, 0, 0];
  for (let py = 0; py < height; py++) {
    if ((py & 63) === 63) await pause();
    const v = -(py + 0.5 - raster.cy) * invF;
    for (let px = 0; px < width; px++) {
      const u = (px + 0.5 - raster.cx) * invF;
      d[0] = R[0] * u + U[0] * v + F[0];
      d[1] = R[1] * u + U[1] * v + F[1];
      d[2] = R[2] * u + U[2] * v + F[2];
      const length = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
      const dy = d[1] / length;
      // The dome is a flat disc 16 blocks overhead, fogged like everything else: so the zenith
      // keeps the sky colour and the horizon takes the fog colour.
      const haze = dy <= 0 ? 1 : Math.min(1, 16 / (dy * view.skyEnd));
      let r = skyColor[0] + (fogColor[0] - skyColor[0]) * haze;
      let g = skyColor[1] + (fogColor[1] - skyColor[1]) * haze;
      let b = skyColor[2] + (fogColor[2] - skyColor[2]) * haze;
      if (sunrise) {
        // The game draws a fan from the point on the horizon under the sun to a tilted circle
        // around the viewer. Where a ray meets that fan has a closed form.
        const a = sunrise.alpha;
        const dx = (d[0] / length) * east, dz = d[2] / length;
        const m = Math.hypot(dy / (40 * a), dz / 120);
        const denominator = dx - (3 * dy) / a + 100 * m;
        if (denominator > 0) {
          const t = (100 / denominator) * m;
          if (t < 1) {
            const glow = a * (1 - t);
            r += (sunrise.color[0] - r) * glow;
            g += (sunrise.color[1] - g) * glow;
            b += (sunrise.color[2] - b) * glow;
          }
        }
      }
      color[py * width + px] = ((r * 255) | 0) | (((g * 255) | 0) << 8) | (((b * 255) | 0) << 16) | 0xff000000;
    }
  }

  // Sun, moon and stars turn together around the north-south axis.
  const sun = env.sunDir;
  const across = [0, 0, 1], along = [-sun[1], sun[0], 0];
  const disc = (texture, sign, half) => {
    if (!texture || env.celestial <= 0) return;
    const q = raster.q;
    q.fill(0, 0, Q_SIZE);
    for (let k = 0; k < 3; k++) {
      q[k] = sign * 100 * sun[k] - half * across[k] - half * along[k];
      q[3 + k] = 2 * half * along[k];
      q[6 + k] = 2 * half * across[k];
    }
    q[12] = 1;
    q[13] = 1;
    q[15] = q[16] = q[17] = env.celestial;
    q[27] = 255;
    raster.quad(texture, ADD, 0);
  };
  disc(textures.sun, 1, 30);
  disc(textures.moon, -1, 20);

  if (env.stars > 0) {
    const level = env.stars * 255;
    for (const [x, y, z, size] of stars()) {
      const wx = y * sun[0] + z * along[0], wy = y * sun[1] + z * along[1], wz = x;
      const p = raster.project(wx, wy, wz);
      if (!p) continue;
      // A star is a square a pixel or two wide: spread its light over the pixels it touches.
      const half = (size / 100) * raster.focal;
      const x0 = p[0] - half, x1 = p[0] + half, y0 = p[1] - half, y1 = p[1] + half;
      for (let py = Math.max(0, Math.floor(y0)); py <= Math.min(height - 1, Math.floor(y1)); py++) {
        const cy = Math.min(py + 1, y1) - Math.max(py, y0);
        for (let px = Math.max(0, Math.floor(x0)); px <= Math.min(width - 1, Math.floor(x1)); px++) {
          const cover = cy * (Math.min(px + 1, x1) - Math.max(px, x0));
          if (cover <= 0) continue;
          const i = py * width + px, old = color[i], add = level * cover;
          const r = Math.min(255, (old & 255) + add), g = Math.min(255, ((old >> 8) & 255) + add), b = Math.min(255, ((old >> 16) & 255) + add);
          color[i] = (r | 0) | ((g | 0) << 8) | ((b | 0) << 16) | 0xff000000;
        }
      }
    }
  }
}

const CLOUD_CELL = 12, CLOUD_THICK = 4, CLOUD_BASE = 192.33, CLOUD_REACH = 72, CLOUD_ALPHA = 0.8;

/**
 * The cloud layer: the game's cloud map, each of its pixels a slab 12 blocks wide and 4 thick,
 * drifting west. It is drawn into buffers of its own and then laid over the picture once, so a
 * cloud's side does not show through its own underside.
 * @param map    the texture 'environment/clouds', or null for no clouds
 * @param white  a one-pixel white texture
 * @param drift  how far the layer has drifted, in ticks. The game counts these from when its own
 *               window opened, so no two players see the clouds in the same place.
 */
export async function drawClouds(raster, env, eye, map, white, drift, pause) {
  if (!map) return;
  const { width, height } = raster;
  const size = width * height;
  if (!raster.cloudColor || raster.cloudColor.length !== size) {
    raster.cloudColor = new Uint32Array(size);
    raster.cloudDepth = new Float32Array(size);
  }
  const mainColor = raster.color, mainDepth = raster.depth, pick = raster.pick, pickDepth = raster.pickDepth;
  raster.color = raster.cloudColor;
  raster.depth = raster.cloudDepth;
  raster.color.fill(0);
  raster.depth.fill(0);

  const level = map.levels[0], cells = level.data, mw = level.w, mh = level.h;
  const filled = (i, j) => (cells[(((j % mh) + mh) % mh) * mw + (((i % mw) + mw) % mw)] >>> 24) > 10;
  const ox = eye[0] + drift * 0.03, oz = eye[2] + 3.96;
  const ci = Math.floor(ox / CLOUD_CELL), cj = Math.floor(oz / CLOUD_CELL);
  const y0 = CLOUD_BASE - eye[1], y1 = y0 + CLOUD_THICK;
  const q = raster.q, c = env.cloudColor;
  const face = (px, py, pz, ax, ay, az, bx, by, bz, shade) => {
    q[0] = px; q[1] = py; q[2] = pz;
    q[3] = ax; q[4] = ay; q[5] = az;
    q[6] = bx; q[7] = by; q[8] = bz;
    q[9] = q[10] = q[11] = q[12] = q[13] = q[14] = 0;
    q[15] = c[0] * shade; q[16] = c[1] * shade; q[17] = c[2] * shade;
    q[27] = 255;
    raster.quad(white, 0, 0);
  };
  for (let dj = -CLOUD_REACH; dj <= CLOUD_REACH; dj++) {
    for (let di = -CLOUD_REACH; di <= CLOUD_REACH; di++) {
      if (di * di + dj * dj > CLOUD_REACH * CLOUD_REACH || !filled(ci + di, cj + dj)) continue;
      // The cell's corner relative to the eye.
      const x0 = (ci + di) * CLOUD_CELL - ox, z0 = (cj + dj) * CLOUD_CELL - oz;
      const x1 = x0 + CLOUD_CELL, z1 = z0 + CLOUD_CELL;
      if (y0 > 0) face(x0, y0, z0, 0, 0, CLOUD_CELL, CLOUD_CELL, 0, 0, 0.7);
      if (y1 < 0) face(x0, y1, z0, 0, 0, CLOUD_CELL, CLOUD_CELL, 0, 0, 1);
      if (x0 > 0 && !filled(ci + di - 1, cj + dj)) face(x0, y0, z0, 0, CLOUD_THICK, 0, 0, 0, CLOUD_CELL, 0.9);
      if (x1 < 0 && !filled(ci + di + 1, cj + dj)) face(x1, y0, z0, 0, CLOUD_THICK, 0, 0, 0, CLOUD_CELL, 0.9);
      if (z0 > 0 && !filled(ci + di, cj + dj - 1)) face(x0, y0, z0, 0, CLOUD_THICK, 0, CLOUD_CELL, 0, 0, 0.8);
      if (z1 < 0 && !filled(ci + di, cj + dj + 1)) face(x0, y0, z1, 0, CLOUD_THICK, 0, CLOUD_CELL, 0, 0, 0.8);
    }
  }

  raster.color = mainColor;
  raster.depth = mainDepth;
  raster.pick = pick;
  raster.pickDepth = pickDepth;
  const cloud = raster.cloudColor, cloudDepth = raster.cloudDepth;
  const invF = 1 / raster.focal, cxh = raster.cx - 0.5, cyh = raster.cy - 0.5;
  const far = CLOUD_REACH * CLOUD_CELL;
  for (let py = 0; py < height; py++) {
    if ((py & 63) === 63) await pause();
    const dy = (py - cyh) * invF;
    for (let px = 0, i = py * width; px < width; px++, i++) {
      const d = cloudDepth[i];
      if (d === 0 || d < mainDepth[i]) continue;
      const dx = (px - cxh) * invF;
      // Far clouds thin out into the sky instead of ending at an edge.
      const reach = Math.sqrt(dx * dx + dy * dy + 1) / d / far;
      const a = CLOUD_ALPHA * (reach < 0.35 ? 1 : reach > 1 ? 0 : 1 - (reach - 0.35) / 0.65);
      const p = cloud[i], old = mainColor[i];
      const r = (old & 255) + ((p & 255) - (old & 255)) * a, g = ((old >> 8) & 255) + (((p >> 8) & 255) - ((old >> 8) & 255)) * a, b = ((old >> 16) & 255) + (((p >> 16) & 255) - ((old >> 16) & 255)) * a;
      mainColor[i] = (r | 0) | ((g | 0) << 8) | ((b | 0) << 16) | 0xff000000;
    }
  }
}

/** Blend everything drawn so far toward the fog colour by its distance. Sky pixels are left alone. */
export async function applyFog(raster, fogColor, fogOf, pause) {
  const { width, height, color, depth } = raster;
  const fr = fogColor[0] * 255, fg = fogColor[1] * 255, fb = fogColor[2] * 255;
  const invF = 1 / raster.focal, cxh = raster.cx - 0.5, cyh = raster.cy - 0.5;
  for (let py = 0; py < height; py++) {
    if ((py & 63) === 63) await pause();
    const dy = (py - cyh) * invF;
    for (let px = 0, i = py * width; px < width; px++, i++) {
      const d = depth[i];
      if (d === 0) continue;
      const dx = (px - cxh) * invF;
      const f = fogOf(Math.sqrt(dx * dx + dy * dy + 1) / d);
      if (f <= 0) continue;
      const old = color[i];
      const r = (old & 255) + (fr - (old & 255)) * f, g = ((old >> 8) & 255) + (fg - ((old >> 8) & 255)) * f, b = ((old >> 16) & 255) + (fb - ((old >> 16) & 255)) * f;
      color[i] = (r | 0) | ((g | 0) << 8) | ((b | 0) << 16) | 0xff000000;
    }
  }
}
