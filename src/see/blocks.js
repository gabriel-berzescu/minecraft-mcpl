// What a block state id means for drawing: its quads, whether it hides its neighbours' faces,
// whether it holds water, which of its faces take a biome colour. Worked out once per state id
// and kept.

import { makeQuad } from './models.js';

export const AIR = 1;       // nothing to draw
export const OCCLUDES = 2;  // a full opaque cube: hides faces behind it and blocks light
export const DARKENS = 4;   // casts the soft shadow into corners (ambient occlusion)
export const SAME = 8;      // glass and its kind: faces between two of the same block are not drawn
export const WATER = 16;
export const LAVA = 32;
export const SOLID = 64;    // a fluid surface does not sag toward it
export const UNLOADED = 128;

const UNKNOWN = 255;
const NOTHING = /^(air|cave_air|void_air|barrier|light|structure_void|moving_piston)$/;
const ALWAYS_WET = /^(seagrass|tall_seagrass|kelp|kelp_plant|bubble_column)$/;
const GLASSY = /glass$|^ice$|^frosted_ice$|^slime_block$|^honey_block$|copper_grate$/;
const FULL_THOUGH_SOFT = /^(soul_sand|mud)$/;

const GRASS_TINTED = /^(grass_block|short_grass|tall_grass|fern|large_fern|potted_fern|sugar_cane|bush)$/;
const FOLIAGE_TINTED = /^(oak_leaves|jungle_leaves|acacia_leaves|dark_oak_leaves|vine)$/;
const STEM_TINTED = /^(pink_petals|wildflowers)$/;
const WATER_TINTED = /^(water|bubble_column|water_cauldron)$/;
const CONSTANT_TINTS = { mangrove_leaves: 0x92c648, leaf_litter: 0x7b5334 };

// Plants the game nudges off the middle of their block, by a hash of where they stand.
const OFFSET_XYZ = /^(short_grass|fern|small_dripleaf|short_dry_grass|tall_dry_grass)$/;
const OFFSET_XZ = /^(tall_grass|large_fern|dandelion|poppy|blue_orchid|allium|azure_bluet|(red|orange|white|pink)_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|(open|closed)_eyeblossom|sunflower|lilac|rose_bush|peony|pitcher_plant|bamboo|bamboo_sapling|mangrove_propagule|crimson_roots|warped_roots|nether_sprouts|hanging_roots|pointed_dripstone|bush|firefly_bush)$/;

const BED = /^(\w+)_bed$/;
const CHEST = /^(trapped_chest|ender_chest|chest|(?:waxed_)?(?:(exposed|weathered|oxidized)_)?copper_chest)$/;
const TORCH = /^(soul_)?(wall_)?torch$/;

/** The properties of a state id as strings, the way block state files spell them. */
export function stateProperties(block, stateId) {
  const out = {};
  let n = stateId - block.minStateId;
  for (let i = (block.states?.length ?? 0) - 1; i >= 0; i--) {
    const s = block.states[i];
    const v = n % s.num_values;
    n = (n - v) / s.num_values;
    out[s.name] = s.type === 'bool' ? String(v === 0) : s.values ? String(s.values[v]) : String(v);
  }
  return out;
}

/**
 * Six faces of a box (block units): for the world without assets, and for the few blocks drawn
 * by hand. `turn` (degrees, clockwise seen from above) turns the box around the block's middle.
 */
function boxQuads([x0, y0, z0, x1, y1, z1], top, side, turn = 0) {
  const quads = [];
  const faces = [
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    [[x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0]],
    [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]],
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
    [[x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0]],
  ];
  // The texture is laid by position, so a narrow box shows a narrow strip of it.
  const laid = [(p) => [p[0], 1 - p[2]], (p) => [p[0], p[2]], (p) => [1 - p[0], 1 - p[1]], (p) => [p[0], 1 - p[1]], (p) => [p[2], 1 - p[1]], (p) => [1 - p[2], 1 - p[1]]];
  const onEdge = [y0 <= 0, y1 >= 1, z0 <= 0, z1 >= 1, x0 <= 0, x1 >= 1];
  const a = (-turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const spin = (p) => [0.5 + (p[0] - 0.5) * c + (p[2] - 0.5) * s, p[1], 0.5 - (p[0] - 0.5) * s + (p[2] - 0.5) * c];
  for (let d = 0; d < 6; d++) {
    const uvs = faces[d].map((p) => laid[d](p).map((v) => Math.min(1, Math.max(0, v))));
    if (turn) quads.push(makeQuad(faces[d].map(spin), uvs, d === 1 ? top : side, { ao: false }));
    else quads.push(makeQuad(faces[d], uvs, d === 1 ? top : side, { dir: d, cull: onEdge[d] ? d : -1, ao: true }));
  }
  return quads;
}

const SIGN = /^(\w+?)_(wall_)?sign$/;
const px = (...v) => v.map((n) => n / 16);

/** A sign as a board (and a post when it stands): the game draws these from a sheet of their own. The writing is not in a scene. */
function signQuads(textures, kind, wall, properties) {
  const hanging = /hanging$/.test(kind);
  const wood = kind.replace(/_(wall_)?hanging$/, '');
  const planks = textures.get(`block/${wood}_planks`) ?? textures.get('block/oak_planks');
  if (!planks) return null;
  // A turn of 360 is no turn, but keeps the board out of the neighbour-culling a full face gets.
  const turn = (properties.facing ? { south: 0, west: 90, north: 180, east: 270 }[properties.facing] : Number(properties.rotation ?? 0) * 22.5) || 360;
  if (hanging) return boxQuads(px(1, 0, 7, 15, 10, 9), planks, planks, turn);
  if (wall) return boxQuads(px(0, 4.5, 0, 16, 12.5, 1.33), planks, planks, turn);
  return [...boxQuads(px(7.33, 0, 7.33, 8.67, 9.33, 8.67), planks, planks, turn), ...boxQuads(px(0, 9.33, 7.33, 16, 17.33, 8.67), planks, planks, turn)];
}

export class Blocks {
  /**
   * @param mcData   minecraft-data for the scene's version
   * @param models   a Models, or null to draw from collision boxes and flat colours
   * @param textures a Textures
   * @param colors   { name: 0xRRGGBB | [top, side] } for the world without assets
   */
  constructor(mcData, models, textures, colors) {
    this.mcData = mcData;
    this.models = models;
    this.textures = textures;
    this.colors = colors;
    let max = 0;
    for (const block of mcData.blocksArray) if (block.maxStateId > max) max = block.maxStateId;
    this.flags = new Uint8Array(max + 2).fill(UNKNOWN);
    this.flags[0] = AIR;
    this.infos = new Array(max + 2);
    this.constant = {};
    for (const entry of mcData.tints?.constant?.data ?? []) for (const key of entry.keys) this.constant[key] = entry.color & 0xffffff;
    Object.assign(this.constant, CONSTANT_TINTS);
    this.redstone = (mcData.tints?.redstone?.data ?? []).map((entry) => entry.color & 0xffffff);
  }

  flagsOf(state) {
    const f = this.flags[state];
    return f === UNKNOWN ? this.info(state).flags : f;
  }

  info(state) {
    return this.infos[state] ?? (this.infos[state] = this.#resolve(state));
  }

  #resolve(state) {
    const block = this.mcData.blocksByStateId[state];
    const name = block?.name ?? 'air';
    const info = { state, name, flags: AIR, properties: {}, alternatives: [[]], tints: null, offset: 0, special: null, level: 0, ao: true, emits: 0 };
    if (!block || NOTHING.test(name)) {
      if (state < this.flags.length) this.flags[state] = AIR;
      return info;
    }
    const properties = info.properties = stateProperties(block, state);
    let shapes = this.mcData.blockCollisionShapes?.blocks?.[name] ?? 0;
    if (Array.isArray(shapes)) shapes = shapes[state - block.minStateId] ?? 0;
    const boxes = this.mcData.blockCollisionShapes?.shapes?.[shapes] ?? [];
    const full = boxes.length === 1 && boxes[0].every((v, i) => v === (i < 3 ? 0 : 1));
    let flags = 0;
    if ((full && !block.transparent) || FULL_THOUGH_SOFT.test(name)) flags |= OCCLUDES | DARKENS;
    else if (full && /leaves$/.test(name)) flags |= DARKENS;
    if (block.transparent && GLASSY.test(name)) flags |= SAME;
    if (name === 'water' || properties.waterlogged === 'true' || ALWAYS_WET.test(name)) flags |= WATER;
    if (name === 'lava') flags |= LAVA;
    if (boxes.length > 0 && full) flags |= SOLID;
    info.level = name === 'water' || name === 'lava' ? Number(properties.level ?? 0) : 0;
    info.emits = block.emitLight ?? 0;

    const fluid = name === 'water' || name === 'lava' || name === 'bubble_column';
    let alternatives = fluid ? [[]] : this.models?.forState(name, properties) ?? null;
    const bed = BED.exec(name), chest = CHEST.exec(name);
    if (bed) info.special = { kind: 'bed', color: bed[1], facing: properties.facing, head: properties.part === 'head' };
    else if (chest) info.special = { kind: 'chest', name, facing: properties.facing, type: properties.type ?? 'single' };
    else if (TORCH.test(name)) info.special = { kind: 'flame', sheet: name.startsWith('soul') ? 'particle/soul_fire_flame' : 'particle/flame', facing: properties.facing ?? null };
    const sign = SIGN.exec(name);
    if (this.models && sign && (alternatives?.[0].length ?? 0) === 0) {
      const quads = signQuads(this.textures, sign[1], Boolean(sign[2]), properties);
      if (quads) alternatives = [quads];
    }
    // No model to go by (no assets, or a block the game draws some other way): its collision
    // boxes in a flat colour are better than nothing standing there.
    if (!this.models || alternatives === null || (alternatives[0].length === 0 && !fluid && !info.special && boxes.length > 0)) {
      alternatives = fluid ? [[]] : [this.#flatQuads(name, boxes)];
      // Without the game's models a bed or a chest is its collision box, which is close.
      if (!this.models) info.special = null;
    }
    info.alternatives = alternatives;
    info.ao = info.emits === 0 && alternatives[0].every((q) => q.ao !== false);

    if (this.models) {
      if (GRASS_TINTED.test(name)) info.tints = ['grass'];
      else if (FOLIAGE_TINTED.test(name)) info.tints = ['foliage'];
      else if (WATER_TINTED.test(name)) info.tints = ['water'];
      else if (STEM_TINTED.test(name)) info.tints = [null, 'grass'];
      else if (name === 'redstone_wire') info.tints = [this.redstone[Number(properties.power ?? 0)] ?? 0xff0000];
      else if (this.constant[name] !== undefined) info.tints = [this.constant[name]];
      if (OFFSET_XYZ.test(name)) info.offset = 2;
      else if (OFFSET_XZ.test(name)) info.offset = 1;
    }
    info.flags = flags;
    this.flags[state] = flags;
    return info;
  }

  #color(name) {
    const c = this.colors?.[name];
    return c === undefined ? null : c;
  }

  /** A stand-in from the collision boxes: right for cubes, slabs, stairs and fences, rough for the rest. */
  #flatQuads(name, boxes) {
    const c = this.#color(name) ?? 0x8f8f8f;
    // Glass keeps its colour but lets the world through.
    const alpha = /glass/.test(name) ? 90 : 255;
    const top = this.textures.flat(Array.isArray(c) ? c[0] : c, alpha), side = this.textures.flat(Array.isArray(c) ? c[1] : c, alpha);
    const quads = [];
    if (boxes.length > 0) {
      for (const box of boxes) for (const quad of boxQuads(box, top, side)) quads.push(quad);
      return quads;
    }
    // No collision: a plant, a torch, a rail. Two crossed planes say "something small stands here".
    const torch = /torch/.test(name);
    const tall = torch ? 0.65 : /sapling|tall_|large_|sugar_cane|bamboo|kelp|vine|rose_bush|lilac|peony|sunflower/.test(name) ? 0.9 : 0.5;
    const near = torch ? 0.43 : 0.25, far = 1 - near;
    const uvs = [[0, 0], [0, 1], [1, 1], [1, 0]];
    for (const [ax, az, bx, bz] of [[near, near, far, far], [far, far, near, near], [near, far, far, near], [far, near, near, far]]) {
      quads.push(makeQuad([[ax, tall, az], [ax, 0, az], [bx, 0, bz], [bx, tall, bz]], uvs, side, { shade: false, ao: false }));
    }
    return quads;
  }
}
