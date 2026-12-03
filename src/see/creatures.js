// Creatures and other entities, as the game's box models with the game's textures: players,
// sheep, pigs, cows, chickens, boats, dropped items. Everything else is a plain box of its size,
// so that at least something stands where it stands.

import { createHash } from 'node:crypto';
import { Pose } from './boxes.js';
import { CUT, OPAQUE, BLEND } from './raster.js';
import { SOLID as TEXTURE_SOLID } from './textures.js';

const HALF = Math.PI / 2;

const DYES = {
  white: 0xf9fffe, orange: 0xf9801d, magenta: 0xc74ebd, light_blue: 0x3ab3da, yellow: 0xfed83d, lime: 0x80c71f,
  pink: 0xf38baa, gray: 0x474f52, light_gray: 0x9d9d97, cyan: 0x169c9c, purple: 0x8932b8, blue: 0x3c44aa,
  brown: 0x835432, green: 0x5e7c16, red: 0xb02e26, black: 0x1d1d21,
};

// Stand-in colours for creatures without a model here.
const PLAIN = {
  horse: 0x7a5230, donkey: 0x8a7560, mule: 0x5a3c28, cod: 0xb59a78, salmon: 0xa8483c, squid: 0x2f4558, glow_squid: 0x2f8f8a,
  bat: 0x4a3a2c, dolphin: 0x8a9aa8, nautilus: 0xb9785a, bee: 0xe8b830, zombie: 0x4a7a4a, skeleton: 0xbdbdbd, creeper: 0x4fa84a,
  spider: 0x3a302a, villager: 0x8a6a50, wolf: 0xd8d4d0, cat: 0xd89a50, fox: 0xd87a28, rabbit: 0xa88a68, turtle: 0x4a9a4a,
};

const SKINS = ['alex', 'ari', 'efe', 'kai', 'makena', 'noor', 'steve', 'sunny', 'zuri'];

/**
 * The default skin the game gives a player without one of their own, from the player's UUID. A
 * server in offline mode derives that UUID from the name, so the name is enough.
 */
export function defaultSkin(username) {
  const md5 = createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  // Java's UUID.hashCode: the four 32-bit words folded together.
  const hash = md5.readInt32BE(0) ^ md5.readInt32BE(4) ^ md5.readInt32BE(8) ^ md5.readInt32BE(12);
  const index = ((hash % 18) + 18) % 18;
  return { name: SKINS[index % 9], slim: index < 9 };
}

function player(slim, look) {
  const arm = slim ? 3 : 4;
  const sitting = look.sitting;
  const limb = (at, turn, u, v, x, overlayU, overlayV, w) => ({ at, turn, boxes: [[u, v, x, at[1] === 12 ? 0 : -2, -2, w, 12, 4], [overlayU, overlayV, x, at[1] === 12 ? 0 : -2, -2, w, 12, 4, 0.25]] });
  return [
    { at: [0, 0, 0], turn: [look.headPitch, 0, 0], boxes: [[0, 0, -4, -8, -4, 8, 8, 8], [32, 0, -4, -8, -4, 8, 8, 8, 0.5]] },
    { at: [0, 0, 0], boxes: [[16, 16, -4, 0, -2, 8, 12, 4], [16, 32, -4, 0, -2, 8, 12, 4, 0.25]] },
    limb([-5, slim ? 2.5 : 2, 0], [sitting ? -Math.PI / 5 : 0, 0, 0.06], 40, 16, slim ? -2 : -3, 40, 32, arm),
    limb([5, slim ? 2.5 : 2, 0], [sitting ? -Math.PI / 5 : 0, 0, -0.06], 32, 48, -1, 48, 48, arm),
    limb([-1.9, 12, 0], sitting ? [-1.4137, Math.PI / 10, 0.0785] : [0, 0, 0], 0, 16, -2, 0, 32, 4),
    limb([1.9, 12, 0], sitting ? [-1.4137, -Math.PI / 10, -0.0785] : [0, 0, 0], 16, 48, -2, 0, 48, 4),
  ];
}

const legs = (u, v, h, x, y, front, back, grow = 0) => [
  { at: [-x, y, back], boxes: [[u, v, -2, 0, -2, 4, h, 4, grow]] },
  { at: [x, y, back], boxes: [[u, v, -2, 0, -2, 4, h, 4, grow, true]] },
  { at: [-x, y, front], boxes: [[u, v, -2, 0, -2, 4, h, 4, grow]] },
  { at: [x, y, front], boxes: [[u, v, -2, 0, -2, 4, h, 4, grow, true]] },
];

const MODELS = {
  cow: () => [
    { at: [0, 4, -8], boxes: [[0, 0, -4, -4, -6, 8, 8, 6], [1, 33, -3, 1, -7, 6, 3, 1], [22, 0, -5, -5, -5, 1, 3, 1], [22, 0, 4, -5, -5, 1, 3, 1]] },
    { at: [0, 5, 2], turn: [HALF, 0, 0], boxes: [[18, 4, -6, -10, -7, 12, 18, 10], [52, 0, -2, 2, -8, 4, 6, 1]] },
    ...legs(0, 16, 12, 4, 12, -5, 7),
  ],
  pig: () => [
    { at: [0, 12, -6], boxes: [[0, 0, -4, -4, -8, 8, 8, 8], [16, 16, -2, 0, -9, 4, 3, 1]] },
    { at: [0, 11, 2], turn: [HALF, 0, 0], boxes: [[28, 8, -5, -10, -7, 10, 16, 8]] },
    ...legs(0, 16, 6, 3, 18, -5, 7),
  ],
  sheep: () => [
    { at: [0, 6, -8], boxes: [[0, 0, -3, -4, -6, 6, 6, 8]] },
    { at: [0, 5, 2], turn: [HALF, 0, 0], boxes: [[28, 8, -4, -10, -7, 8, 16, 6]] },
    ...legs(0, 16, 12, 3, 12, -5, 7),
  ],
  wool: () => [
    { at: [0, 6, -8], boxes: [[0, 0, -3, -4, -4, 6, 6, 6, 0.6]] },
    { at: [0, 5, 2], turn: [HALF, 0, 0], boxes: [[28, 8, -4, -10, -7, 8, 16, 6, 1.75]] },
    ...legs(0, 16, 6, 3, 12, -5, 7, 0.5),
  ],
  chicken: () => [
    { at: [0, 15, -4], boxes: [[0, 0, -2, -6, -2, 4, 6, 3], [14, 0, -2, -4, -4, 4, 2, 2], [14, 4, -1, -2, -3, 2, 2, 2]] },
    { at: [0, 16, 0], turn: [HALF, 0, 0], boxes: [[0, 9, -3, -4, -3, 6, 8, 6]] },
    { at: [-2, 19, 1], boxes: [[26, 0, -1, 0, -3, 3, 5, 3]] },
    { at: [1, 19, 1], boxes: [[26, 0, -1, 0, -3, 3, 5, 3]] },
    { at: [-4, 13, 0], boxes: [[24, 13, 0, 0, -3, 1, 4, 6]] },
    { at: [4, 13, 0], boxes: [[24, 13, -1, 0, -3, 1, 4, 6]] },
  ],
  boat: () => [
    { at: [0, 3, 1], turn: [HALF, 0, 0], boxes: [[0, 0, -14, -9, -3, 28, 16, 3]] },
    { at: [-15, 4, 4], turn: [0, 3 * HALF, 0], boxes: [[0, 19, -13, -7, -1, 18, 6, 2]] },
    { at: [15, 4, 0], turn: [0, HALF, 0], boxes: [[0, 27, -8, -7, -1, 16, 6, 2]] },
    { at: [0, 4, -9], turn: [0, Math.PI, 0], boxes: [[0, 35, -14, -7, -1, 28, 6, 2]] },
    { at: [0, 4, 9], boxes: [[0, 43, -14, -7, -1, 28, 6, 2]] },
    // The paddles, at rest.
    { at: [3, -5, 9], turn: [-0.654, 0.66, Math.PI / 16], boxes: [[62, 0, -1, 0, -5, 2, 2, 18], [62, 0, -1.001, -3, 8, 1, 6, 7]] },
    { at: [3, -5, -9], turn: [-0.654, Math.PI - 0.66, Math.PI / 16], boxes: [[62, 20, -1, 0, -5, 2, 2, 18], [62, 20, 0.001, -3, 8, 1, 6, 7]] },
  ],
};

export class Creatures {
  /**
   * @param raster   the canvas
   * @param drawer   a BoxDrawer on it
   * @param textures a Textures
   * @param blocks   a Blocks, for dropped blocks
   */
  constructor(raster, drawer, textures, blocks) {
    this.raster = raster;
    this.drawer = drawer;
    this.textures = textures;
    this.blocks = blocks;
  }

  /**
   * Draw one entity of a scene.
   * @param light  the light map colour where it stands
   * @param bed    for a sleeper: the way the bed points ('north' ...), or null
   * @returns the height above its feet where a name tag belongs, or null for none
   */
  draw(entity, eye, light, bed = null, grounded = false) {
    const raster = this.raster, drawer = this.drawer;
    raster.tag = { entity };
    const forward = entity.forward ?? [0, -1];
    const yaw = Math.atan2(-forward[0], -forward[1]);
    const pose = new Pose().translate(entity.x - eye[0], entity.y - eye[1], entity.z - eye[2]);
    const name = entity.name ?? entity.type;
    drawer.shaded = true;
    if (grounded && name !== 'item' && entity.info?.pose !== 'sleeping') this.#shadow(pose, Math.max(0.3, Math.min(0.9, (entity.width ?? 0.6) * 0.8)), light);

    if (entity.type === 'player' || name === 'player') {
      // Their own skin when there is a file for it, else the one the game deals out by name.
      const own = this.textures.real ? this.textures.skin(entity.username) : null;
      const skin = own ?? defaultSkin(entity.username ?? '');
      const texture = own ? own.texture : this.textures.get(`entity/player/${skin.slim ? 'slim' : 'wide'}/${skin.name}`);
      const info = entity.info ?? {};
      if (!texture) return this.#plain(pose, entity, light, 0x3a8a8a, yaw), entity.height + 0.5;
      drawer.use(texture, light);
      if (info.pose === 'sleeping') {
        // Lying on the back, head on the pillow: the game stands the model up and tips it over.
        const turn = { south: 90, west: 0, north: 270, east: 180 }[bed] ?? (yaw * 180) / Math.PI;
        const step = { south: [0, 1], west: [-1, 0], north: [0, -1], east: [1, 0] }[bed] ?? [0, 0];
        pose.translate(-step[0] * 1.52, 0, -step[1] * 1.52);
        pose.rotateY((turn * Math.PI) / 180).rotateZ(HALF).rotateY(3 * HALF);
      } else pose.rotateY(yaw);
      pose.scale(-1, -1, 1).scale(0.9375).translate(0, -1.501, 0);
      const sitting = info.riding !== undefined;
      drawer.parts(pose, player(skin.slim, { headPitch: -(entity.pitch ?? 0), sitting }));
      // What the hands hold: main hand on the right arm, the other on the left.
      for (const [item, side] of [[info.held, -1], [info.offhand, 1]]) {
        if (!item) continue;
        pose.push().translate((side * 5) / 16, (skin.slim ? 2.5 : 2) / 16, 0).rotateZ(-side * 0.06).rotateX(sitting ? -Math.PI / 5 : 0);
        this.#held(pose, item, side, light);
        pose.pop();
      }
      return info.pose === 'sleeping' ? 0.7 : entity.height + 0.5;
    }

    if (name === 'item') {
      this.#item(pose, entity, light);
      return null;
    }

    const boat = /^(\w+)_(chest_)?(boat|raft)$/.exec(name);
    if (boat) {
      const texture = this.textures.get(`entity/boat/${boat[1]}`) ?? this.textures.get('entity/boat/oak');
      if (!texture || boat[3] === 'raft') return this.#plain(pose, entity, light, 0xa08050, yaw), null;
      drawer.use(texture, light);
      pose.translate(0, 0.375, 0).rotateY(yaw).scale(-1, -1, 1).rotateY(HALF);
      drawer.parts(pose, MODELS.boat());
      return null;
    }

    const sheet = {
      cow: 'entity/cow/temperate_cow', pig: 'entity/pig/temperate_pig', sheep: 'entity/sheep/sheep', chicken: 'entity/chicken/temperate_chicken',
    }[name];
    const texture = sheet ? this.textures.get(sheet) : null;
    if (!texture) {
      this.#plain(pose, entity, light, PLAIN[name] ?? 0x8a8a8a, yaw);
      return null;
    }
    pose.rotateY(yaw).scale(-1, -1, 1).translate(0, -1.501, 0);
    drawer.use(texture, light);
    drawer.parts(pose, MODELS[name]());
    if (name === 'sheep' && !entity.info?.sheared) {
      const wool = this.textures.get('entity/sheep/sheep_wool');
      const dye = entity.info?.color ?? 'white';
      // White wool is drawn a little off white; every other dye at three quarters of its colour.
      const c = DYES[dye] ?? DYES.white;
      const tint = dye === 'white' ? [0.902, 0.902, 0.902] : [(((c >> 16) & 255) / 255) * 0.75, (((c >> 8) & 255) / 255) * 0.75, ((c & 255) / 255) * 0.75];
      if (wool) {
        drawer.use(wool, light, tint);
        drawer.parts(pose, MODELS.wool());
      }
    }
    return null;
  }

  /** The soft round shadow the game puts under whatever stands on the ground. */
  #shadow(pose, radius, light) {
    if (!this.blot) {
      const size = 16, data = new Uint32Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const d = Math.hypot(x - 7.5, y - 7.5) / 8;
          // Even in the middle, soft toward the rim.
          data[y * size + x] = (Math.round(115 * Math.max(0, Math.min(1, (1 - d) / 0.45))) << 24) >>> 0;
        }
      }
      this.blot = { name: 'shadow', w: size, h: size, levels: [{ w: size, h: size, data }], kind: 2, coverage: 0.3, average: [0, 0, 0] };
    }
    const raster = this.raster, q = raster.q, tag = raster.tag;
    const p = pose.apply(-radius, 0.02, -radius);
    q.fill(0, 0, 28);
    q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
    q[5] = 2 * radius;
    q[6] = 2 * radius;
    q[12] = 1;
    q[13] = 1;
    // A shadow is only as dark as the light is bright.
    q[27] = 255 * Math.min(1, (light[0] + light[1] + light[2]) / 3 + 0.2);
    raster.tag = raster.pick;
    const depth = raster.pickDepth;
    raster.quad(this.blot, BLEND, 0);
    raster.pickDepth = depth;
    raster.tag = tag;
  }

  /** Something in a hand: a small block, or the item's picture held upright along the arm. */
  #held(pose, item, side, light) {
    const raster = this.raster, q = raster.q, drawer = this.drawer;
    const picture = this.textures.get(`item/${item}`);
    if (picture) {
      drawer.use(picture, light);
      drawer.shaded = false;
      const x = side / 16;
      drawer.quad(pose.apply(x, 3 / 16, 0), pose.apply(x, 12 / 16, 0), pose.apply(x, 3 / 16, -9 / 16), 0, 0, picture.w, picture.h, null);
      drawer.shaded = true;
      return;
    }
    const block = this.blocks.mcData.blocksByName[item];
    const quads = block ? this.blocks.info(block.defaultState).alternatives[0] : [];
    const size = 0.34, shades = [0.5, 1, 0.8, 0.8, 0.6, 0.6];
    // The block sits in front of the hand, turned an eighth as the game holds it.
    pose.push().translate(side / 16, 10 / 16, -3.5 / 16).rotateY(Math.PI / 4).scale(size, -size, size).translate(-0.5, -0.5, -0.5);
    for (const quad of quads) {
      const a = pose.apply(quad.p[0], quad.p[1], quad.p[2]);
      const b = pose.apply(quad.p[0] + quad.e1[0], quad.p[1] + quad.e1[1], quad.p[2] + quad.e1[2]);
      const c = pose.apply(quad.p[0] + quad.e2[0], quad.p[1] + quad.e2[1], quad.p[2] + quad.e2[2]);
      const shade = shades[quad.dir];
      for (let k = 0; k < 3; k++) {
        q[k] = a[k];
        q[3 + k] = b[k] - a[k];
        q[6 + k] = c[k] - a[k];
        q[15 + k] = light[k] * shade;
      }
      for (let k = 0; k < 6; k++) q[9 + k] = quad.uv[k];
      q[27] = 255;
      raster.quad(quad.texture, quad.texture.kind === TEXTURE_SOLID ? OPAQUE : CUT, 0);
    }
    pose.pop();
  }

  /** A box of the entity's size in one colour. */
  #plain(pose, entity, light, rgb, yaw) {
    const drawer = this.drawer;
    drawer.use(this.textures.flat(rgb), light);
    const w = (entity.width ?? 0.6) * 16, h = (entity.height ?? 1) * 16;
    pose.push().rotateY(yaw);
    drawer.box(pose, 0, 0, -w / 2, 0, -w / 2, w, h, w);
    pose.pop();
  }

  /** Something lying on the ground: a small block, or the item's picture standing up. */
  #item(pose, entity, light) {
    const raster = this.raster, q = raster.q, drawer = this.drawer;
    const name = entity.info?.item;
    const block = name && this.blocks.mcData.blocksByName[name];
    const picture = name ? this.textures.get(`item/${name}`) : null;
    if (picture) {
      // Facing the viewer, turned only around the upright axis.
      const right = raster.right;
      const half = 0.25;
      drawer.use(picture, light);
      drawer.shaded = false;
      const base = pose.apply(0, 0.1, 0);
      const corner = (side, up) => [base[0] + right[0] * half * side, base[1] + up, base[2] + right[2] * half * side];
      drawer.quad(corner(-1, 2 * half), corner(-1, 0), corner(1, 2 * half), 0, 0, picture.w, picture.h, null);
      drawer.shaded = true;
      return;
    }
    const quads = block ? this.blocks.info(block.defaultState).alternatives[0] : [];
    if (quads.length === 0) {
      drawer.use(this.textures.flat(0xb0b0b0), light);
      drawer.box(pose, 0, 0, -2, 1, -2, 4, 4, 4);
      return;
    }
    const size = 0.25, shades = [0.5, 1, 0.8, 0.8, 0.6, 0.6];
    const base = pose.apply(-size / 2, 0.1, -size / 2);
    for (const quad of quads) {
      const shade = shades[quad.dir];
      for (let k = 0; k < 3; k++) {
        q[k] = base[k] + quad.p[k] * size;
        q[3 + k] = quad.e1[k] * size;
        q[6 + k] = quad.e2[k] * size;
        q[15 + k] = light[k] * shade;
      }
      if (q[0] * quad.n[0] + q[1] * quad.n[1] + q[2] * quad.n[2] >= 0) continue;
      for (let k = 0; k < 6; k++) q[9 + k] = quad.uv[k];
      q[27] = 255;
      raster.quad(quad.texture, quad.texture.kind === TEXTURE_SOLID ? OPAQUE : CUT, 0);
    }
  }
}
