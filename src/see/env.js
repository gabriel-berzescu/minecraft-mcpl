// The hour and the weather as numbers: where the sun stands, how bright the sky's light is, the
// light map the game multiplies every texture with, and the colours of sky and fog. The formulas
// are the game's own, so a torch-lit room at night and a beach at noon come out as they do there.

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;

/** The sun's angle as a fraction of a turn: 0 at noon, 0.25 at sunset, 0.5 at midnight. */
export function celestialAngle(timeOfDay) {
  const d = ((((timeOfDay / 24000 - 0.25) % 1) + 1) % 1);
  const e = 0.5 - Math.cos(d * Math.PI) / 2;
  return (d * 2 + e) / 3;
}

// Temperature and downfall pick a biome's grass and leaf colours out of the colour maps. The
// data library has the temperature; downfall is listed here for the biomes that differ from 0.4.
const DOWNFALL = {
  desert: 0, savanna: 0, savanna_plateau: 0, windswept_savanna: 0, badlands: 0, eroded_badlands: 0, wooded_badlands: 0,
  swamp: 0.9, mangrove_swamp: 0.9, jungle: 0.9, bamboo_jungle: 0.9, sparse_jungle: 0.8, mushroom_fields: 1,
  forest: 0.8, flower_forest: 0.8, dark_forest: 0.8, pale_garden: 0.8, taiga: 0.8, old_growth_pine_taiga: 0.8, old_growth_spruce_taiga: 0.8,
  birch_forest: 0.6, old_growth_birch_forest: 0.6, meadow: 0.8, cherry_grove: 0.8, grove: 0.8,
  snowy_slopes: 0.9, frozen_peaks: 0.9, jagged_peaks: 0.9, stony_peaks: 0.3, windswept_hills: 0.3, windswept_gravelly_hills: 0.3,
  windswept_forest: 0.3, stony_shore: 0.3, snowy_beach: 0.3, snowy_plains: 0.5, ice_spikes: 0.5, frozen_river: 0.5, river: 0.5,
  ocean: 0.5, deep_ocean: 0.5, cold_ocean: 0.5, deep_cold_ocean: 0.5, lukewarm_ocean: 0.5, deep_lukewarm_ocean: 0.5, warm_ocean: 0.5,
  frozen_ocean: 0.5, deep_frozen_ocean: 0.5, lush_caves: 0.5,
};

const rgb = (n) => [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];

/**
 * The colours a biome gives to grass, leaves and water: each [r, g, b] in 0..1.
 * @param colormap (name) => a texture or null: 'colormap/grass', 'colormap/foliage'
 */
export function biomeTints(mcData, biomeName, colormap) {
  const biome = mcData.biomesByName?.[biomeName] ?? mcData.biomesByName?.plains ?? { temperature: 0.8 };
  const name = biome.name ?? 'plains';
  const fixed = (kind) => {
    for (const entry of mcData.tints?.[kind]?.data ?? []) if (entry.keys.includes(name) && (entry.color & 0xffffff) !== 0) return entry.color & 0xffffff;
    return null;
  };
  const fromMap = (kind, fallback) => {
    const map = colormap(`colormap/${kind}`);
    if (!map) return fallback;
    const temperature = clamp01(biome.temperature ?? 0.8);
    const downfall = clamp01(DOWNFALL[name] ?? 0.4) * temperature;
    const level = map.levels[0];
    const x = Math.min(level.w - 1, Math.floor((1 - temperature) * 255)), y = Math.min(level.h - 1, Math.floor((1 - downfall) * 255));
    const p = level.data[y * level.w + x];
    return ((p & 255) << 16) | (p & 0xff00) | ((p >> 16) & 255);
  };
  return {
    grass: rgb(fixed('grass') ?? fromMap('grass', 0x91bd59)),
    foliage: rgb(fixed('foliage') ?? fromMap('foliage', 0x77ab2f)),
    water: rgb(fixed('water') ?? 0x3f76e4),
    sky: rgb(biome.color ?? 0x78a7ff),
  };
}

/**
 * Everything the hour decides.
 * @param time   scene.time
 * @param sky    the biome's sky colour [r, g, b]
 * @param view   { forward: [x, y, z], distance: blocks to the edge of what is drawn }
 */
export function environment(time, sky, view, brightness = 0) {
  const angle = celestialAngle(time?.timeOfDay ?? 6000);
  // Thunder only darkens a sky that is raining. (A scene can say thunder without rain; the
  // screenshot of one such moment showed a clear evening.)
  const rain = time?.rain ? 1 : 0, thunder = time?.rain && time?.thunder ? 1 : 0;
  const height = Math.cos(angle * 2 * Math.PI);

  // How much of the sky's light is left: 1 by day, 0.2 at night.
  let darken = 1 - clamp01(1 - (height * 2 + 0.2));
  darken *= 1 - (rain * 5) / 16;
  darken *= 1 - (thunder * 5) / 16;
  darken = darken * 0.8 + 0.2;

  const bright = clamp01(height * 2 + 0.5);
  let skyColor = sky.map((c) => c * bright);
  let fogColor = [0.7529412 * (bright * 0.94 + 0.06), 0.84705883 * (bright * 0.94 + 0.06), 1 * (bright * 0.91 + 0.09)];
  let cloudColor = [bright * 0.9 + 0.1, bright * 0.9 + 0.1, bright * 0.85 + 0.15];
  if (rain) {
    const grey = (skyColor[0] * 0.3 + skyColor[1] * 0.59 + skyColor[2] * 0.11) * 0.6;
    skyColor = skyColor.map((c) => c * 0.25 + grey * 0.75);
    fogColor = [fogColor[0] * 0.5, fogColor[1] * 0.5, fogColor[2] * 0.6];
    const cloudGrey = (cloudColor[0] * 0.3 + cloudColor[1] * 0.59 + cloudColor[2] * 0.11) * 0.6;
    cloudColor = cloudColor.map((c) => c * 0.05 + cloudGrey * 0.95);
  }
  if (thunder) {
    const grey = (skyColor[0] * 0.3 + skyColor[1] * 0.59 + skyColor[2] * 0.11) * 0.2;
    skyColor = skyColor.map((c) => c * 0.25 + grey * 0.75);
    fogColor = fogColor.map((c) => c * 0.5);
  }

  // The band of orange at the horizon where the sun rises or sets.
  let sunrise = null;
  if (height >= -0.4 && height <= 0.4) {
    const h = (height / 0.4) * 0.5 + 0.5;
    const a = 1 - (1 - Math.sin(h * Math.PI)) * 0.99;
    sunrise = { color: [h * 0.3 + 0.7, h * h * 0.7 + 0.2, 0.2], alpha: a * a };
  }
  const sunDir = [-Math.sin(angle * 2 * Math.PI), height, 0];

  // Fog takes some of the sky's colour, more with a short view; looking toward a low sun it
  // takes the sunrise colour.
  const chunks = Math.max(2, view.distance / 16);
  if (sunrise) {
    const toward = view.forward[0] * (sunDir[0] > 0 ? 1 : -1);
    if (toward > 0) {
      const t = toward * sunrise.alpha;
      fogColor = fogColor.map((c, i) => mix(c, sunrise.color[i], t));
    }
  }
  const share = 1 - (0.25 + (0.75 * Math.min(32, chunks)) / 32) ** 0.25;
  fogColor = fogColor.map((c, i) => c + (skyColor[i] - c) * share);

  const starLight = clamp01(1 - (height * 2 + 0.25));
  return {
    angle,
    height,
    darken,
    skyColor,
    fogColor,
    cloudColor,
    sunrise,
    sunDir,
    stars: starLight * starLight * 0.5 * (1 - rain),
    celestial: 1 - rain,
    moonPhase: time?.moonPhase ?? 0,
    lightmap: lightmap(darken, brightness),
  };
}

export const LIGHT_STEPS = 61;

/**
 * The light map: a colour for every pair of block light and sky light. Light is averaged over
 * four cells for smooth lighting, so the table has quarter steps: index (block * 4, sky * 4),
 * three floats each.
 */
export function lightmap(darken, gamma = 0) {
  const table = new Float32Array(LIGHT_STEPS * LIGHT_STEPS * 3);
  const curve = (level) => level / (4 - 3 * level);
  // The shape is the game's: a little ambient light, the sky's light in the sky's colour, block
  // light that is warm at middle levels and white at both ends. The numbers for the night were
  // measured on screenshots of 1.21.11 (a torch-lit beach at midnight, light level by level).
  const night = 1 - (darken - 0.2) / 0.8;
  const skyFactor = darken * 0.95 + 0.05;
  const skyLight = [
    mix(darken, 1, 0.35) * skyFactor * mix(1, 0.63, night),
    mix(darken, 1, 0.35) * skyFactor * mix(1, 0.65, night),
    skyFactor * mix(1, 0.72, night),
  ];
  const ambient = 0.03;
  const warm = [1, 0.847, 0.549];
  for (let b = 0; b < LIGHT_STEPS; b++) {
    const level = b / (LIGHT_STEPS - 1);
    // The game's factor is 1.5 with a flicker around it; 1.45 sits between the measured rooms.
    const bb = curve(level) * 1.45;
    const white = 0.9 * (2 * level - 1) * (2 * level - 1);
    for (let s = 0; s < LIGHT_STEPS; s++) {
      const sb = curve(s / (LIGHT_STEPS - 1));
      const o = (b * LIGHT_STEPS + s) * 3;
      for (let c = 0; c < 3; c++) {
        const v = clamp01(ambient + skyLight[c] * sb + mix(warm[c], 1, white) * bb);
        const inverse = 1 - v;
        // The brightness slider. The screenshots this was measured on match its lowest setting.
        table[o + c] = mix(v, 1 - inverse * inverse * inverse * inverse, gamma);
      }
    }
  }
  return table;
}
