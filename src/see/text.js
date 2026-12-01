// Name tags: a line of text on a dark plate, turned to face the viewer, the size the game makes
// them. The letters come from the game's own font sheet; without assets, from a small 3x5 font
// kept here.

import { CUT, BLEND, Q_SIZE } from './raster.js';

const TINY = {
  A: '25755', B: '65656', C: '34443', D: '65556', E: '74647', F: '74644', G: '34553', H: '55755', I: '72227', J: '11152',
  K: '55655', L: '44447', M: '57755', N: '65555', O: '25552', P: '65644', Q: '25563', R: '65655', S: '34216', T: '72222',
  U: '55557', V: '55552', W: '55775', X: '55255', Y: '55222', Z: '71247', 0: '75557', 1: '26227', 2: '61247', 3: '61216',
  4: '55711', 5: '74616', 6: '34652', 7: '71222', 8: '25252', 9: '25316', _: '00007', '-': '00700', '.': '00002',
};

/** A sheet laid out like the game's: 16 x 16 cells of 8 x 8 pixels, one per character code. */
function tinySheet() {
  const data = new Uint32Array(128 * 128);
  for (const [char, rows] of Object.entries(TINY)) {
    for (const code of new Set([char.charCodeAt(0), char.toLowerCase().charCodeAt(0)])) {
      const ox = (code & 15) * 8, oy = (code >> 4) * 8 + 1;
      for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if ((Number(rows[r]) >> (2 - c)) & 1) data[(oy + r) * 128 + ox + c] = 0xffffffff;
    }
  }
  return { name: 'font/tiny', w: 128, h: 128, levels: [{ w: 128, h: 128, data }], kind: 1, coverage: 0.1, average: [255, 255, 255] };
}

export class Labels {
  constructor(raster, textures) {
    this.raster = raster;
    this.font = textures.get('font/ascii') ?? tinySheet();
    this.plate = textures.flat(0x000000, 64);
    // How wide each character is: up to its last inked column, as the game measures them.
    const level = this.font.levels[0], cell = level.w / 16;
    this.cell = cell;
    this.widths = new Uint8Array(256);
    for (let code = 0; code < 256; code++) {
      let width = 0;
      for (let x = cell - 1; x >= 0 && !width; x--) {
        for (let y = 0; y < cell; y++) if (level.data[((code >> 4) * cell + y) * level.w + (code & 15) * cell + x] >>> 24) { width = x + 1; break; }
      }
      this.widths[code] = code === 32 ? 3 : width;
    }
  }

  /** Write `text` centred on a point given relative to the eye. */
  draw(text, x, y, z) {
    const raster = this.raster, q = raster.q, R = raster.right, U = raster.up, F = raster.forward;
    const cell = this.cell, unit = 0.025 * (8 / cell);
    const codes = [...text].map((c) => { const code = c.charCodeAt(0); return code < 256 ? code : 63; });
    let total = 0;
    for (const code of codes) total += this.widths[code] + 1;
    total -= 1;
    const put = (texture, mode, left, top, w, h, u0, v0, u1, v1, nearer) => {
      q.fill(0, 0, Q_SIZE);
      for (let k = 0; k < 3; k++) {
        const origin = [x, y, z][k] - F[k] * nearer;
        q[k] = origin + R[k] * left * unit + U[k] * top * unit;
        q[3 + k] = -U[k] * h * unit;
        q[6 + k] = R[k] * w * unit;
      }
      q[9] = u0; q[10] = v0; q[11] = u0; q[12] = v1; q[13] = u1; q[14] = v0;
      q[15] = q[16] = q[17] = 1;
      q[27] = 255;
      raster.quad(texture, mode, 0);
    };
    put(this.plate, BLEND, -total / 2 - 1, cell + 1, total + 2, cell + 1, 0, 0, 1, 1, 0);
    let pen = -total / 2;
    const sheet = this.font.levels[0].w;
    for (const code of codes) {
      const w = this.widths[code];
      if (w > 0 && code !== 32) {
        const u = (code & 15) * cell, v = (code >> 4) * cell;
        put(this.font, CUT, pen, cell, w, cell, u / sheet, v / sheet, (u + w) / sheet, (v + cell) / sheet, 0.02);
      }
      pen += w + 1;
    }
  }
}
