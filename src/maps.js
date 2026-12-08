// Reading a map: the paper kind, the one a player holds and that draws itself where they walk.
//
// The server sends a map as a sheet of 128 x 128 bytes, whole the first time and then in dirty
// rectangles, with the markers on it. Each byte is a base colour (the game's own table of about
// sixty) times four plus a shade. This file keeps the sheets as they arrive, turns one into a
// picture, and says in words what it shows. It knows nothing about the body.

export const SIDE = 128;

// The game's map colours, by number. 0 is "nothing drawn here yet".
export const BASE_COLORS = [
  null, [127, 178, 56], [247, 233, 163], [199, 199, 199], [255, 0, 0], [160, 160, 255], [167, 167, 167], [0, 124, 0],
  [255, 255, 255], [164, 168, 184], [151, 109, 77], [112, 112, 112], [64, 64, 255], [143, 119, 72], [255, 252, 245], [216, 127, 51],
  [178, 76, 216], [102, 153, 216], [229, 229, 51], [127, 204, 25], [242, 127, 165], [76, 76, 76], [153, 153, 153], [76, 127, 153],
  [127, 63, 178], [51, 76, 178], [102, 76, 51], [102, 127, 51], [153, 51, 51], [25, 25, 25], [250, 238, 77], [92, 219, 213],
  [74, 128, 255], [0, 217, 58], [129, 86, 49], [112, 2, 0], [209, 177, 161], [159, 82, 36], [149, 87, 108], [112, 108, 138],
  [186, 133, 36], [103, 117, 53], [160, 77, 78], [57, 41, 35], [135, 107, 98], [87, 92, 92], [122, 73, 88], [76, 62, 92],
  [76, 50, 35], [76, 82, 42], [142, 60, 46], [37, 22, 16], [189, 48, 49], [148, 63, 97], [92, 25, 29], [22, 126, 134],
  [58, 142, 140], [86, 44, 62], [20, 180, 133], [100, 100, 100], [216, 175, 147], [127, 167, 150],
];
const SHADES = [180, 220, 255, 135];
const PAPER = [214, 196, 158]; // where nothing is drawn: the colour of the sheet itself
const PAPER_DARK = [207, 189, 151];

// What the base colours mostly are, for saying what a map shows.
const KINDS = { 1: 'grass', 2: 'sand', 7: 'trees and plants', 8: 'snow', 10: 'dirt', 11: 'stone', 12: 'water', 13: 'wood', 5: 'ice', 9: 'clay', 34: 'podzol', 35: 'nether rock', 59: 'deepslate' };

// Marker types the game sends. 0: a player; 1: a frame the map hangs in; 6 and 7: a player off the sheet.
const MARKER = { 0: 'me or another player', 1: 'a frame it hung in', 6: 'a player off the sheet', 7: 'a player far off the sheet' };

export function colorOf(byte) {
  const base = BASE_COLORS[byte >> 2];
  if (!base) return null;
  const s = SHADES[byte & 3];
  return [Math.floor(base[0] * s / 255), Math.floor(base[1] * s / 255), Math.floor(base[2] * s / 255)];
}

export class MapSheet {
  constructor(id) {
    this.id = id;
    this.scale = 0;
    this.locked = false;
    this.colors = new Uint8Array(SIDE * SIDE);
    this.markers = [];
    this.whole = false; // a full sheet has arrived at least once
    this.bounds = null; // where it lies in the world, once that has been worked out
  }

  /** One `map` packet from the server. */
  apply(packet) {
    this.scale = packet.scale ?? this.scale;
    this.locked = Boolean(packet.locked);
    if (Array.isArray(packet.icons)) this.markers = packet.icons.map((i) => ({ type: i.type, x: i.x, z: i.z, direction: i.direction }));
    const columns = packet.columns ?? 0;
    if (!columns || !packet.data) return this;
    const rows = packet.rows ?? 0;
    const x0 = packet.x ?? 0;
    const y0 = packet.y ?? 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const x = x0 + c;
        const y = y0 + r;
        if (x < SIDE && y < SIDE) this.colors[x + y * SIDE] = packet.data[c + r * columns];
      }
    }
    if (columns === SIDE && rows === SIDE) this.whole = true;
    return this;
  }

  /** Blocks to one pixel. */
  get blocksPerPixel() { return 1 << this.scale; }
  /** Blocks across the whole sheet. */
  get across() { return SIDE << this.scale; }

  /** How many of the 16384 pixels are drawn. */
  get drawn() {
    let n = 0;
    for (let i = 0; i < this.colors.length; i++) if (this.colors[i] >> 2) n++;
    return n;
  }
}

/** All the sheets the server has told this body about, by map number. */
export class Maps {
  constructor() { this.sheets = new Map(); }
  apply(packet) {
    const id = packet.itemDamage ?? packet.mapId;
    if (!Number.isInteger(id)) return null;
    let sheet = this.sheets.get(id);
    if (!sheet) { sheet = new MapSheet(id); this.sheets.set(id, sheet); }
    return sheet.apply(packet);
  }
  get(id) { return this.sheets.get(id) ?? null; }
  clear() { this.sheets.clear(); }
}

/**
 * Where the sheet lies in the world, worked out from where one marker stands on it and where
 * its owner stands in the world. A marker counts half pixels from the middle, -128 to 127.
 * Maps lie on the game's grid, so the answer is snapped to it. Null when the marker is off the sheet.
 */
export function boundsFrom(sheet, marker, position) {
  if (!marker || marker.type !== 0 || !position) return null;
  const per = sheet.blocksPerPixel;
  const across = sheet.across;
  const snap = (v) => Math.round((v + 64 - across / 2) / across) * across - 64 + across / 2;
  const ex = position.x - (marker.x / 2) * per;
  const ez = position.z - (marker.z / 2) * per;
  const cx = snap(ex);
  const cz = snap(ez);
  // How far the marker's own account is from the grid, in pixels: small when the marker is this owner's.
  const off = Math.max(Math.abs(ex - cx), Math.abs(ez - cz)) / per;
  return { x0: cx - across / 2, x1: cx + across / 2 - 1, z0: cz - across / 2, z1: cz + across / 2 - 1, cx, cz, off };
}

/**
 * Which player marker on the sheet is the one of whoever stands at `position`, and where the sheet
 * therefore lies. Several players can hold copies of one map; only the right marker agrees with
 * the grid. Null when none does.
 */
export function locate(sheet, position) {
  let best = null;
  for (const marker of sheet.markers) {
    const bounds = boundsFrom(sheet, marker, position);
    if (bounds && bounds.off <= 2 && (!best || bounds.off < best.bounds.off)) best = { marker, bounds };
  }
  return best;
}

/**
 * The sheet as RGBA pixels, each map pixel `zoom` across, north up. Undrawn paper is paper.
 * Markers are dots: mine orange with a dark rim, the others dark.
 */
export function drawSheet(sheet, { zoom = 4, me = null } = {}) {
  const size = SIDE * zoom;
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const c = colorOf(sheet.colors[x + y * SIDE]) ?? (((x >> 3) + (y >> 3)) & 1 ? PAPER : PAPER_DARK);
      for (let dy = 0; dy < zoom; dy++) {
        let o = ((y * zoom + dy) * size + x * zoom) * 4;
        for (let dx = 0; dx < zoom; dx++) { rgba[o++] = c[0]; rgba[o++] = c[1]; rgba[o++] = c[2]; rgba[o++] = 255; }
      }
    }
  }
  const dot = (px, py, radius, color) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const x = Math.round(px) + dx;
        const y = Math.round(py) + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const o = (y * size + x) * 4;
        rgba[o] = color[0]; rgba[o + 1] = color[1]; rgba[o + 2] = color[2];
      }
    }
  };
  for (const m of sheet.markers) {
    const px = ((m.x + 128) / 2) * zoom;
    const py = ((m.z + 128) / 2) * zoom;
    const mine = m === me;
    dot(px, py, Math.max(2, zoom + 1), [30, 24, 20]);
    dot(px, py, Math.max(1, zoom - 1), mine ? [255, 140, 26] : [240, 240, 240]);
  }
  return { width: size, height: size, rgba };
}

/** A few lines about a sheet: its scale, how much is drawn, of what, and where it lies if known. */
export function describeSheet(sheet, { bounds = null, holding = false } = {}) {
  const lines = [];
  const per = sheet.blocksPerPixel;
  lines.push(`Map ${sheet.id}: scale ${sheet.scale} of 4, ${sheet.across} blocks across, one pixel is ${per} block${per === 1 ? '' : 's'}${sheet.locked ? ', locked' : ''}.`);
  if (bounds) lines.push(`It shows x ${bounds.x0} to ${bounds.x1}, z ${bounds.z0} to ${bounds.z1} (middle ${bounds.cx} ${bounds.cz}); north is up.`);
  else lines.push('Where it lies I cannot tell: my marker is not on the sheet. North is up.');
  const drawn = sheet.drawn;
  const share = 100 * drawn / (SIDE * SIDE);
  if (!drawn) lines.push('Nothing is drawn on it yet.');
  else {
    const counts = new Map();
    for (let i = 0; i < sheet.colors.length; i++) { const b = sheet.colors[i] >> 2; if (b) counts.set(b, (counts.get(b) ?? 0) + 1); }
    const kinds = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([b, n]) => `${KINDS[b] ?? `colour ${b}`} ${Math.round(100 * n / drawn)}%`);
    lines.push(`Drawn: ${share < 1 ? share.toFixed(1) : Math.round(share)}% of the sheet (${kinds.join(', ')}).`);
  }
  const others = sheet.markers.filter((m) => m.type !== 0);
  if (others.length) lines.push(`Other markers: ${others.map((m) => MARKER[m.type] ?? `type ${m.type}`).join(', ')}.`);
  lines.push(holding ? 'I hold it, so it draws itself around me as I go (about 128 blocks each way).' : 'It is in my pockets: it only draws itself while I hold it.');
  return lines.join('\n');
}
