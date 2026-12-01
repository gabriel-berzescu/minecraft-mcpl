// Blocks the game does not draw from block models but as box models with their own texture
// sheets: beds and chests. (Signs, banners, skulls and their kind are not drawn yet.)

import { Pose } from './boxes.js';

const HALF = Math.PI / 2;
// The game's "y rotation" of a facing, in degrees.
const TURN = { south: 0, west: 90, north: 180, east: 270 };

const BED = {
  head: [
    { boxes: [[0, 0, 0, 0, 0, 16, 16, 6]] },
    { turn: [HALF, 0, HALF], boxes: [[50, 6, 0, 6, 0, 3, 3, 3]] },
    { turn: [HALF, 0, Math.PI], boxes: [[50, 18, -16, 6, 0, 3, 3, 3]] },
  ],
  foot: [
    { boxes: [[0, 22, 0, 0, 0, 16, 16, 6]] },
    { turn: [HALF, 0, 0], boxes: [[50, 0, 0, 6, -16, 3, 3, 3]] },
    { turn: [HALF, 0, 3 * HALF], boxes: [[50, 12, -16, 6, -16, 3, 3, 3]] },
  ],
};

const CHEST = {
  single: [
    { boxes: [[0, 19, 1, 0, 1, 14, 10, 14]] },
    { at: [0, 9, 1], boxes: [[0, 0, 1, 0, 0, 14, 5, 14], [0, 0, 7, -2, 14, 2, 4, 1]] },
  ],
  right: [
    { boxes: [[0, 19, 1, 0, 1, 15, 10, 14]] },
    { at: [0, 9, 1], boxes: [[0, 0, 1, 0, 0, 15, 5, 14], [0, 0, 15, -2, 14, 1, 4, 1]] },
  ],
  left: [
    { boxes: [[0, 19, 0, 0, 1, 15, 10, 14]] },
    { at: [0, 9, 1], boxes: [[0, 0, 0, 0, 0, 15, 5, 14], [0, 0, 0, -2, 14, 1, 4, 1]] },
  ],
};

function chestSheet(name, type) {
  const copper = /^(?:waxed_)?(?:(exposed|weathered|oxidized)_)?copper_chest$/.exec(name);
  const base = copper ? (copper[1] ? `copper_${copper[1]}` : 'copper') : name === 'trapped_chest' ? 'trapped' : name === 'ender_chest' ? 'ender' : 'normal';
  return `entity/chest/${base}${type === 'single' || base === 'ender' ? '' : `_${type}`}`;
}

/**
 * Draw one such block. `special` is what Blocks found in the state; x, y, z the block's corner
 * relative to the eye; `light` a light map colour.
 */
export function drawFurniture(drawer, textures, special, x, y, z, light) {
  const pose = new Pose().translate(x, y, z);
  drawer.shaded = true;
  if (special.kind === 'flame') {
    // The game keeps a flame particle burning on every torch: a small picture that always faces
    // the viewer, at full brightness. On a wall torch it sits out from the wall, a little higher.
    const texture = textures.get(special.sheet);
    if (!texture) return;
    const out = { north: [0, 1], south: [0, -1], west: [1, 0], east: [-1, 0] }[special.facing];
    const at = [x + 0.5 + (out ? out[0] * 0.27 : 0), y + 0.7 + (out ? 0.22 : 0), z + 0.5 + (out ? out[1] * 0.27 : 0)];
    const { right, up } = drawer.raster, half = 0.1;
    const corner = (a, b) => [at[0] + right[0] * a * half + up[0] * b * half, at[1] + right[1] * a * half + up[1] * b * half, at[2] + right[2] * a * half + up[2] * b * half];
    drawer.shaded = false;
    drawer.use(texture, [1, 1, 1]);
    drawer.quad(corner(-1, 1), corner(-1, -1), corner(1, 1), 0, 0, texture.w, texture.h, null);
    drawer.shaded = true;
    return;
  }
  if (special.kind === 'bed') {
    const texture = textures.get(`entity/bed/${special.color}`);
    if (!texture) return;
    drawer.use(texture, light);
    pose.translate(0, 0.5625, 0).rotateX(HALF).translate(0.5, 0.5, 0.5).rotateZ(((180 + (TURN[special.facing] ?? 0)) * Math.PI) / 180).translate(-0.5, -0.5, -0.5);
    drawer.parts(pose, special.head ? BED.head : BED.foot);
  } else if (special.kind === 'chest') {
    const type = special.name === 'ender_chest' ? 'single' : special.type;
    const texture = textures.get(chestSheet(special.name, type));
    if (!texture) return;
    drawer.use(texture, light);
    pose.translate(0.5, 0.5, 0.5).rotateY((-(TURN[special.facing] ?? 0) * Math.PI) / 180).translate(-0.5, -0.5, -0.5);
    drawer.parts(pose, CHEST[type] ?? CHEST.single);
  }
}
