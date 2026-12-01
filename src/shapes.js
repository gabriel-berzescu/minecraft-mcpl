// Shapes: the geometry a building is made of, as blueprints.
//
// Every function here returns a new Blueprint whose lowest corner is at 0 0 0 (x east, y up,
// z south), made of one block unless said otherwise. Nothing knows about the world. Round things
// are measured by their diameter in blocks, because that is what one counts when building: a
// tower "7 across" has a centre block, a tower "8 across" has a centre crossing.

import { Blueprint, AIR, SIDES, OFFSET, parseBlock, writeBlock } from './blueprint.js';

// --- boxes ----------------------------------------------------------------------------------------

/** A solid box, w wide (x), h high (y), d deep (z). */
export function box(w, h, d, block) {
  return new Blueprint('box').fill([0, 0, 0], [w - 1, h - 1, d - 1], block);
}

/** A floor: one layer. */
export function floor(w, d, block) {
  return box(w, 1, d, block);
}

/** Four walls around an empty middle, no floor and no ceiling. */
export function walls(w, h, d, block) {
  const out = new Blueprint('walls');
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) { out.set(x, y, 0, block); out.set(x, y, d - 1, block); }
    for (let z = 0; z < d; z++) { out.set(0, y, z, block); out.set(w - 1, y, z, block); }
  }
  return out;
}

/** A closed box with nothing inside: walls, floor and ceiling. */
export function shell(w, h, d, block) {
  return walls(w, h, d, block).add(floor(w, d, block)).add(floor(w, d, block), [0, h - 1, 0]);
}

// --- round things ---------------------------------------------------------------------------------

/** Is the cell (i, j) of a d-by-d square inside the circle that fills the square? */
const inCircle = (i, j, d) => {
  const r = d / 2;
  const dx = i + 0.5 - r, dz = j + 0.5 - r;
  return dx * dx + dz * dz <= r * r;
};

/** A filled circle lying flat, d across. */
export function disc(d, block) {
  const out = new Blueprint('disc');
  for (let x = 0; x < d; x++) for (let z = 0; z < d; z++) if (inCircle(x, z, d)) out.set(x, 0, z, block);
  return out;
}

/**
 * The rim of that circle: cells of the disc with open ground beside them. A plain rim steps
 * diagonally where the circle curves, which is right for a wall of blocks. With `joined`, the
 * corners of those steps are filled too, so every cell touches the next by a face: what a
 * railing of fences or a window of panes needs, because those only join face to face.
 */
export function ring(d, block, { joined = false } = {}) {
  const out = new Blueprint('ring');
  const inside = (x, z) => x >= 0 && z >= 0 && x < d && z < d && inCircle(x, z, d);
  for (let x = 0; x < d; x++) {
    for (let z = 0; z < d; z++) {
      if (!inside(x, z)) continue;
      const faces = inside(x - 1, z) && inside(x + 1, z) && inside(x, z - 1) && inside(x, z + 1);
      const corners = inside(x - 1, z - 1) && inside(x + 1, z - 1) && inside(x - 1, z + 1) && inside(x + 1, z + 1);
      if (!faces || (joined && !corners)) out.set(x, 0, z, block);
    }
  }
  return out;
}

/**
 * The band between two circles with the same centre: every cell of the disc `outer` across that
 * is not in the disc `inner` across. Unlike a ring it leaves no diagonal gaps against a round
 * wall of diameter `inner`, so it is what a ledge, a shoulder or a gallery floor is made of.
 * Both diameters must be odd, or both even.
 */
export function annulus(outer, inner, block) {
  if ((outer - inner) % 2) throw new Error('The two circles of an annulus must share a centre: both odd or both even across.');
  const out = new Blueprint('annulus');
  const inset = (outer - inner) / 2;
  for (let x = 0; x < outer; x++) {
    for (let z = 0; z < outer; z++) {
      if (!inCircle(x, z, outer)) continue;
      const ix = x - inset, iz = z - inset;
      if (ix >= 0 && iz >= 0 && ix < inner && iz < inner && inCircle(ix, iz, inner)) continue;
      out.set(x, 0, z, block);
    }
  }
  return out;
}

/**
 * A pointed round roof of stairs: ring inside ring, each one block in and one block up, every
 * stair climbing toward the middle, closed with a slab or a block at the top. d across at the eaves.
 */
export function spire(d, stairsBlock, cap) {
  const out = new Blueprint('spire');
  const c = (d - 1) / 2;
  let y = 0;
  for (let across = d; across >= 1; across -= 2, y++) {
    const inset = (d - across) / 2;
    if (across <= 2) { out.add(disc(across, cap), [inset, y, inset]); break; }
    for (const [x, , z] of ring(across, 'x')) {
      const dx = x + inset - c, dz = z + inset - c;
      const facing = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'west' : 'east') : (dz > 0 ? 'north' : 'south');
      out.set(x + inset, y, z + inset, stairs(stairsBlock, facing));
    }
  }
  return out;
}

/** A round tower wall (hollow) or a solid column, d across and h high. */
export function cylinder(d, h, block, { hollow = true } = {}) {
  const layer = hollow ? ring(d, block) : disc(d, block);
  const out = new Blueprint('cylinder');
  for (let y = 0; y < h; y++) out.add(layer, [0, y, 0]);
  return out;
}

/** A ball d across; hollow by default (a shell one block thick). */
export function sphere(d, block, { hollow = true } = {}) {
  const r = d / 2;
  const inside = (x, y, z) => {
    if (x < 0 || y < 0 || z < 0 || x >= d || y >= d || z >= d) return false;
    const dx = x + 0.5 - r, dy = y + 0.5 - r, dz = z + 0.5 - r;
    return dx * dx + dy * dy + dz * dz <= r * r;
  };
  const out = new Blueprint('sphere');
  for (let x = 0; x < d; x++) for (let y = 0; y < d; y++) for (let z = 0; z < d; z++) {
    if (!inside(x, y, z)) continue;
    if (hollow && inside(x - 1, y, z) && inside(x + 1, y, z) && inside(x, y - 1, z) && inside(x, y + 1, z) && inside(x, y, z - 1) && inside(x, y, z + 1)) continue;
    out.set(x, y, z, block);
  }
  return out;
}

/** The upper half of a sphere, standing on its rim: a dome d across and about d / 2 high. */
export function dome(d, block, { hollow = true } = {}) {
  const half = Math.floor(d / 2);
  return sphere(d, block, { hollow }).map((x, y, z, spec) => (y >= half ? [x, y - half, z, spec] : null), 'dome');
}

/** A cone d across at the foot and h high: discs that shrink evenly. Hollow keeps only the rims. */
export function cone(d, h, block, { hollow = true } = {}) {
  const out = new Blueprint('cone');
  for (let y = 0; y < h; y++) {
    // keep the parity of d so every layer stays centred on the same axis
    let across = Math.round(d * (1 - y / h));
    if ((across - d) % 2) across -= 1;
    if (across < 1) across = d % 2 ? 1 : 2;
    const layer = hollow && y < h - 1 ? ring(across, block) : disc(across, block);
    const inset = (d - across) / 2;
    out.add(layer, [inset, y, inset]);
  }
  return out;
}

/** A stepped pyramid over a w-by-d rectangle, one block in from every side per layer. */
export function pyramid(w, d, block, { hollow = false } = {}) {
  const out = new Blueprint('pyramid');
  for (let y = 0; w - 2 * y > 0 && d - 2 * y > 0; y++) {
    const lw = w - 2 * y, ld = d - 2 * y;
    out.add(hollow && lw > 2 && ld > 2 ? walls(lw, 1, ld, block) : floor(lw, ld, block), [y, y, y]);
  }
  return out;
}

// --- lines and curves ---------------------------------------------------------------------------

/** A straight run of blocks from one cell to another, through the air if need be. */
export function line([x1, y1, z1], [x2, y2, z2], block) {
  const out = new Blueprint('line');
  const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), Math.abs(z2 - z1));
  for (let i = 0; i <= steps; i++) {
    const t = steps ? i / steps : 0;
    out.set(Math.round(x1 + (x2 - x1) * t), Math.round(y1 + (y2 - y1) * t), Math.round(z1 + (z2 - z1) * t), block);
  }
  return out;
}

/**
 * An arch in the x-y plane: an opening `span` wide and `rise` high at its crown, with the masonry
 * around it. The result is span + 2 wide and rise + 1 high: two legs and a curve over the opening.
 * `depth` repeats it along z (a tunnel, a bridge arch). The opening itself is AIR, so laying the
 * arch into a wall cuts the passage.
 */
export function arch(span, rise, block, { depth = 1, pointed = false } = {}) {
  const out = new Blueprint('arch');
  const half = span / 2;
  const open = (x, y) => {
    // x measured from the left edge of the opening, in cell centres
    const dx = Math.abs(x + 0.5 - half) / half; // 0 at the middle, 1 at the legs
    if (dx > 1) return false;
    const top = pointed ? rise * (1 - dx ** 1.6) : rise * Math.sqrt(Math.max(0, 1 - dx * dx));
    return y + 0.5 <= Math.max(top, 1);
  };
  for (let z = 0; z < depth; z++) {
    for (let x = -1; x <= span; x++) {
      for (let y = 0; y <= rise; y++) {
        if (x >= 0 && x < span && open(x, y)) out.set(x + 1, y, z, AIR);
        else if ((x < 0 || x >= span) || y === rise || !open(x, y)) {
          // masonry only where it touches the opening: legs, and the cells just above the curve
          const touches = (x >= 0 && x < span && y > 0 && open(x, y - 1)) || (x - 1 >= 0 && x - 1 < span && open(x - 1, y)) || (x + 1 >= 0 && x + 1 < span && open(x + 1, y));
          if (touches) out.set(x + 1, y, z, block);
        }
      }
    }
  }
  return out;
}

// --- stairs -----------------------------------------------------------------------------------------

/** The side to the left of someone facing `side`, and to the right. */
export const leftOf = (side) => SIDES[(SIDES.indexOf(side) + 3) % 4];
export const rightOf = (side) => SIDES[(SIDES.indexOf(side) + 1) % 4];
export const opposite = (side) => SIDES[(SIDES.indexOf(side) + 2) % 4];

/** Stairs written with a facing: stairs "face" the way one climbs them. */
export function stairs(block, facing, { top = false } = {}) {
  const { name, props } = parseBlock(block);
  return writeBlock(name, { ...props, facing, half: top ? 'top' : 'bottom' });
}

/** A slab written as the lower or the upper half of its cell. */
export function slab(block, { top = false, double = false } = {}) {
  const { name, props } = parseBlock(block);
  return writeBlock(name, { ...props, type: double ? 'double' : top ? 'top' : 'bottom' });
}

/** A straight flight: n steps climbing toward `facing`, each one block further and one higher, `width` wide. */
export function flight(n, facing, stairsBlock, { width = 1 } = {}) {
  const out = new Blueprint('flight');
  const [dx, , dz] = OFFSET[facing];
  const [sx, , sz] = OFFSET[rightOf(facing)];
  for (let i = 0; i < n; i++) for (let w = 0; w < width; w++) out.set(dx * i + sx * w, i, dz * i + sz * w, stairs(stairsBlock, facing));
  return out.anchored();
}

/**
 * A spiral stair in a square well 3 across, around a post: it climbs `height` blocks, turning
 * clockwise seen from above unless told otherwise. Every step is half a block: a low slab, then a
 * high slab, so one walks up it without jumping, and a full turn climbs four blocks, which leaves
 * headroom under the turn above.
 */
export function spiral(height, { slabBlock = 'oak_slab', post = 'oak_log', clockwise = true } = {}) {
  const out = new Blueprint('spiral');
  // The eight cells around the post, in walking order (clockwise from the north-west corner).
  const around = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]];
  const walk = clockwise ? around : [around[0], ...around.slice(1).reverse()];
  for (let y = 0; y < height; y++) out.set(1, y, 1, post);
  for (let step = 0; step < height * 2; step++) {
    const [x, z] = walk[step % walk.length];
    out.set(x, Math.floor(step / 2), z, slab(slabBlock, { top: step % 2 === 1 }));
  }
  return out;
}
