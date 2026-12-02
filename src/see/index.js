// Eyes: a scene in, a picture out.
//
//   const eyes = await createEyes({ version: '1.21.11', assetsDir });
//   const shot = await eyes.render(scene, { width: 960, height: 540, fov: 70 });
//
// Everything here is plain arithmetic on typed arrays: no browser, no GPU. With the game's
// assets extracted (scripts/assets.js) the picture uses the game's models and textures; without
// them it is drawn from collision boxes in flat colours, and says so in `textures`.
//
// Options of render:
//   width, height   the picture, in pixels (960 x 540)
//   fov             vertical field of view in degrees, as in the game's settings (70)
//   eye, dir        look from somewhere else than the scene's own eye; from outside my own body
//                   (scene.me) I am drawn like any other player
//   samples         draw this many times larger each way and average down (2; 1 is as the game)
//   brightness      the game's brightness slider, 0 moody to 1 bright (0, which is what the
//                   screenshots this was tuned on were taken with)
//
// What comes back:
//   png             the picture, a Buffer
//   width, height
//   ms              how long it took
//   center          what the middle of the picture shows: { kind: 'block' | 'entity' | 'sky',
//                   name, x, y, z, distance }; for a block its own coordinates, for an entity
//                   the entity's
//   textures        true with the game's assets, false in flat colours
//   stats           { sections, hidden, quads }: how much was drawn
//
// A scene may carry one thing scene.js does not yet give: biomeAt(x, y, z) -> a biome name. With
// it grass, leaves and water take each place's own colour instead of the one biome at the eye.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import minecraftData from 'minecraft-data';
import { Textures } from './textures.js';
import { Models } from './models.js';
import { Blocks, OCCLUDES, SOLID, WATER } from './blocks.js';
import { Raster } from './raster.js';
import { Mesher } from './mesh.js';
import { biomeTints, environment, LIGHT_STEPS } from './env.js';
import { BoxDrawer } from './boxes.js';
import { Creatures } from './creatures.js';
import { drawFurniture } from './furniture.js';
import { Labels } from './text.js';
import { drawSky, drawClouds, applyFog } from './sky.js';
import { encodePng } from './png.js';
import { FLAT_COLORS } from './colors.js';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const normalize = (v) => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * @param version   the game version the scenes' state ids belong to
 * @param assetsDir the folder scripts/assets.js filled; default local/assets/<version>
 */
export async function createEyes({ version = '1.21.11', assetsDir } = {}) {
  const mcData = minecraftData(version);
  if (!mcData) throw new Error(`minecraft-data does not know version ${version}`);
  const dir = assetsDir ?? join(ROOT, 'local', 'assets', version);
  const textures = new Textures(existsSync(join(dir, 'blockstates')) ? dir : null);
  const models = textures.real ? new Models(dir, textures) : null;
  const blocks = new Blocks(mcData, models, textures, FLAT_COLORS);
  let raster = null;
  let busy = Promise.resolve();

  // `probe` is for calibrating against real screenshots: { lightmap, plain, raw } swaps the light
  // map, leaves out sky, fog and everything translucent, and hands back the buffers.
  async function render(scene, { width: outWidth = 960, height: outHeight = 540, fov = 70, eye, dir: look, brightness = 0, samples = 2, probe = null } = {}) {
    const started = performance.now();
    if (scene.version && scene.version !== version) throw new Error(`these eyes read ${version} block states, the scene is ${scene.version}`);
    const view = { ...scene, eye: eye ?? scene.eye, dir: normalize(look ?? scene.dir) };
    // Drawn `samples` times larger each way and averaged down: the game itself does not smooth
    // its edges, but a small picture of leaves and grass reads much better smoothed.
    let scale = probe ? 1 : Math.max(1, Math.min(4, Math.round(samples)));
    // A large picture is not also drawn larger: the buffers would take hundreds of megabytes.
    while (scale > 1 && outWidth * outHeight * scale * scale > 4200000) scale--;
    const width = outWidth * scale, height = outHeight * scale;
    if (!raster || raster.width !== width || raster.height !== height) raster = new Raster(width, height);
    raster.color.fill(0);
    raster.depth.fill(0);
    raster.pick = null;
    raster.fogOf = null;

    const forward = view.dir;
    // Looking straight up or down leaves no horizon to stand on: then east is to the right.
    let right = cross(forward, [0, 1, 0]);
    right = Math.hypot(...right) < 1e-6 ? [1, 0, 0] : normalize(right);
    raster.setCamera(right, cross(right, forward), forward, fov);

    // How far the picture reaches: the scene's radius, or less where the world stops being loaded
    // before that. Fog closes at that distance, so the edge of the loaded world is never a wall.
    // Only what lies ahead counts: a camera at the edge of the loaded world, looking into it, sees
    // as far as there is world, whatever is missing behind its back.
    let distance = view.radius ?? 128;
    const ecx = Math.floor(view.eye[0]) >> 4, ecz = Math.floor(view.eye[2]) >> 4, esy = Math.floor(view.eye[1]) >> 4;
    const chunks = Math.ceil(distance / 16);
    const ahead = Math.hypot(forward[0], forward[2]);
    for (let cx = ecx - chunks; cx <= ecx + chunks; cx++) {
      for (let cz = ecz - chunks; cz <= ecz + chunks; cz++) {
        if (view.section(cx, esy, cz) !== undefined) continue;
        if (ahead > 0.3) {
          const tx = cx * 16 + 8 - view.eye[0], tz = cz * 16 + 8 - view.eye[2];
          const far = Math.hypot(tx, tz);
          if (far > 24 && (tx * forward[0] + tz * forward[2]) / (far * ahead) < 0.45) continue; // well off to the side, or behind
        }
        const dx = Math.max(cx * 16 - view.eye[0], view.eye[0] - cx * 16 - 16, 0), dz = Math.max(cz * 16 - view.eye[2], view.eye[2] - cz * 16 - 16, 0);
        distance = Math.min(distance, Math.max(16, Math.hypot(dx, dz)));
      }
    }
    const tintsOf = new Map();
    const tintsFor = (biome) => {
      let t = tintsOf.get(biome);
      if (!t) tintsOf.set(biome, t = biomeTints(mcData, biome, (name) => textures.get(name)));
      return t;
    };
    const tints = tintsFor(view.biome || null);
    const env = environment(view.time, tints.sky, { forward, distance }, brightness);
    env.tints = tints;
    env.tintsFor = typeof view.biomeAt === 'function' ? (x, y, z) => tintsFor(view.biomeAt(x, y, z) || view.biome || null) : null;
    if (probe?.lightmap) env.lightmap = probe.lightmap;
    env.fluids = textures.real
      ? { water: textures.get('block/water_still'), waterFlow: textures.get('block/water_flow'), lava: textures.get('block/lava_still'), lavaFlow: textures.get('block/lava_flow'), tinted: true }
      : { water: textures.flat(0x3f76e4, 160), waterFlow: null, lava: textures.flat(0xd45a12), lavaFlow: null, tinted: false };
    // Two fogs, as measured on screenshots: a thin haze that grows with distance, and the fog that
    // closes the last quarter of the view.
    const fogStart = distance * 0.75, fogEnd = distance;
    let fogOf = (d) => (d >= fogEnd ? 1 : Math.max(d / 700, (d - fogStart) / (fogEnd - fogStart)));
    // With the eye under water everything drowns in dark blue within a few dozen blocks.
    const eyeSection = view.section(ecx, esy, ecz);
    const eyeCell = ((Math.floor(view.eye[1]) & 15) << 8) | ((Math.floor(view.eye[2]) & 15) << 4) | (Math.floor(view.eye[0]) & 15);
    const eyeState = eyeSection === undefined ? 0 : typeof eyeSection === 'number' ? eyeSection : eyeSection[eyeCell];
    const submerged = (blocks.flagsOf(eyeState) & WATER) !== 0 && view.eye[1] - Math.floor(view.eye[1]) < 0.89;
    if (submerged) {
      env.fogColor = [0.02 * env.darken, 0.02 * env.darken, 0.2 * env.darken];
      env.skyColor = env.fogColor;
      env.sunrise = null;
      fogOf = (d) => Math.min(1, (d + 8) / 56);
    }

    // Let the rest of the process breathe: a render never holds the event loop for long.
    let last = performance.now();
    const pause = async () => {
      if (performance.now() - last < 15) return;
      await new Promise((resolve) => setImmediate(resolve));
      last = performance.now();
    };

    const moon = ['full_moon', 'waning_gibbous', 'third_quarter', 'waning_crescent', 'new_moon', 'waxing_crescent', 'first_quarter', 'waxing_gibbous'][env.moonPhase & 7];
    if (!probe?.plain) {
      await drawSky(raster, env, { skyEnd: distance }, {
        sun: textures.get('environment/celestial/sun') ?? textures.get('environment/sun'),
        moon: textures.get(`environment/celestial/moon/${moon}`),
      }, pause);
    }

    const mesher = new Mesher(blocks, raster);
    await mesher.draw(view, env, pause);

    // The light map colour for a light byte, and the light byte at a place.
    const lit = (byte) => {
      const o = ((byte & 15) * 4 * LIGHT_STEPS + (byte >> 4) * 4) * 3;
      return [env.lightmap[o], env.lightmap[o + 1], env.lightmap[o + 2]];
    };
    const cell = (x, y, z) => ((Math.floor(y) & 15) << 8) | ((Math.floor(z) & 15) << 4) | (Math.floor(x) & 15);
    const lightAt = (x, y, z) => {
      const l = view.light(Math.floor(x) >> 4, Math.floor(y) >> 4, Math.floor(z) >> 4);
      if (l === undefined) return mesher.noLight || view.section(Math.floor(x) >> 4, Math.floor(y) >> 4, Math.floor(z) >> 4) === undefined ? 0xf0 : 0;
      return typeof l === 'number' ? l : l[cell(x, y, z)];
    };
    const stateAt = (x, y, z) => {
      const s = view.section(Math.floor(x) >> 4, Math.floor(y) >> 4, Math.floor(z) >> 4);
      return s === undefined ? 0 : typeof s === 'number' ? s : s[cell(x, y, z)];
    };

    const drawer = new BoxDrawer(raster);
    const tags = [];
    if (!probe?.plain) {
      for (const s of mesher.specials) {
        raster.tag = null;
        raster.tagX = s.x;
        raster.tagY = s.y;
        raster.tagZ = s.z;
        raster.tagState = s.info.state;
        drawFurniture(drawer, textures, s.info.special, s.x - view.eye[0], s.y - view.eye[1], s.z - view.eye[2], lit(s.light));
      }
      // In first person my own body is not in the picture; seen from elsewhere it is.
      const me = view.me;
      const inside = me && Math.abs(view.eye[0] - me.x) < 0.5 && Math.abs(view.eye[2] - me.z) < 0.5 && view.eye[1] > me.y - 0.2 && view.eye[1] < me.y + (me.height ?? 1.8) + 0.3;
      const everyone = me && !inside ? [...(view.entities ?? []), { ...me, type: 'player', name: 'player' }] : view.entities ?? [];
      const creatures = new Creatures(raster, drawer, textures, blocks);
      for (const entity of everyone) {
        const dx = entity.x - view.eye[0], dy = entity.y - view.eye[1], dz = entity.z - view.eye[2];
        if (dx * dx + dz * dz > distance * distance) continue;
        // Skip what is well behind the viewer.
        if (dx * forward[0] + dy * forward[1] + dz * forward[2] < -4) continue;
        const sleeping = entity.info?.pose === 'sleeping';
        const bed = sleeping ? blocks.info(stateAt(entity.x, entity.y, entity.z)).special : null;
        const grounded = (blocks.flagsOf(stateAt(entity.x, entity.y - 0.1, entity.z)) & (OCCLUDES | SOLID)) !== 0;
        const tagHeight = creatures.draw(entity, view.eye, lit(lightAt(entity.x, entity.y + (entity.height ?? 1) * 0.85, entity.z)), bed?.kind === 'bed' ? bed.facing : null, grounded);
        // As in the game, nobody sees a name over their own head.
        if (tagHeight !== null && entity.username && entity.username !== me?.username) tags.push({ text: entity.username, x: dx, y: dy + tagHeight, z: dz });
        await pause();
      }
      raster.tag = null;

      await applyFog(raster, env.fogColor, fogOf, pause);
      if (!submerged) await drawClouds(raster, env, view.eye, textures.get('environment/clouds'), textures.flat(0xffffff), view.time?.age ?? view.time?.timeOfDay ?? 0, pause);
      raster.fogColor = env.fogColor.map((c) => c * 255);
      raster.fogOf = fogOf;
      mesher.drawTranslucent();
      if (tags.length > 0) {
        const labels = new Labels(raster, textures);
        const keep = raster.pick, keepDepth = raster.pickDepth;
        for (const tag of tags) labels.draw(tag.text, tag.x, tag.y, tag.z);
        // A name is not a thing to be looking at: the middle pixel keeps what is behind it.
        raster.pick = keep;
        raster.pickDepth = keepDepth;
      }
    }

    let center = { kind: 'sky', name: 'sky', x: null, y: null, z: null, distance: null };
    const pick = raster.pick;
    if (pick) {
      const ray = raster.ray(width >> 1, height >> 1);
      const reach = raster.pickDepth * Math.hypot(...ray);
      if (pick.entity) center = { kind: 'entity', name: pick.entity.username ?? pick.entity.name, x: pick.entity.x, y: pick.entity.y, z: pick.entity.z, distance: reach };
      else center = { kind: 'block', name: blocks.info(pick.state).name, x: pick.x, y: pick.y, z: pick.z, distance: reach };
      center.distance = Math.round(center.distance * 100) / 100;
    }
    let pixels = new Uint8Array(raster.color.buffer, raster.color.byteOffset, width * height * 4);
    if (scale > 1) {
      await pause();
      const small = new Uint8Array(outWidth * outHeight * 4), area = scale * scale;
      for (let y = 0; y < outHeight; y++) {
        if ((y & 63) === 63) await pause();
        for (let x = 0; x < outWidth; x++) {
          let r = 0, g = 0, b = 0;
          for (let v = 0; v < scale; v++) {
            for (let u = 0, i = ((y * scale + v) * width + x * scale) * 4; u < scale; u++, i += 4) {
              r += pixels[i];
              g += pixels[i + 1];
              b += pixels[i + 2];
            }
          }
          const o = (y * outWidth + x) * 4;
          small[o] = r / area;
          small[o + 1] = g / area;
          small[o + 2] = b / area;
          small[o + 3] = 255;
        }
      }
      pixels = small;
    }
    await pause();
    const png = await encodePng(outWidth, outHeight, pixels);
    const shot = { png, width: outWidth, height: outHeight, ms: Math.round(performance.now() - started), center, textures: textures.real, stats: mesher.stats };
    if (probe?.raw) shot.raw = { color: pixels.slice(), depth: raster.depth.slice() };
    return shot;
  }

  return {
    version,
    textures: textures.real,
    // One picture at a time: the buffers are shared.
    render(scene, options) {
      const result = busy.then(() => render(scene, options));
      busy = result.catch(() => {});
      return result;
    },
  };
}
