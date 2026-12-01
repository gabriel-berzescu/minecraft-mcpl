// The game decides some looks by arithmetic on a block's position: which of several models a
// grass block gets, how far a flower stands off the middle of its block, where the stars are.
// To land on the same answers this repeats Java's 64-bit and 48-bit integer arithmetic, on pairs
// of 32-bit halves so that no BigInt is made per block.

let outHi = 0, outLo = 0;

/** Low 64 bits of a 64-bit product, into outHi and outLo. */
function multiply(ah, al, bh, bl) {
  const a0 = al & 0xffff, a1 = al >>> 16, b0 = bl & 0xffff, b1 = bl >>> 16;
  const p00 = a0 * b0;
  const mid = a0 * b1 + a1 * b0 + (p00 >>> 16);
  outLo = (((mid % 65536) << 16) | (p00 & 0xffff)) >>> 0;
  outHi = (a1 * b1 + Math.floor(mid / 65536) + Math.imul(ah, bl) + Math.imul(al, bh)) | 0;
}

/** Mth.getSeed: the position hash, into outHi and outLo (already shifted right by 16). */
function positionSeed(x, y, z) {
  const i = Math.imul(x, 3129871);
  multiply(z >> 31, z >>> 0, 0, 116129781);
  const lh = (i >> 31) ^ outHi ^ (y >> 31), ll = (i ^ outLo ^ y) >>> 0;
  multiply(lh, ll, lh, ll);
  multiply(outHi, outLo, 0, 42317861);
  const ah = outHi, al = outLo;
  multiply(lh, ll, 0, 11);
  const lo = al + outLo;
  const hi = (ah + outHi + (lo > 0xffffffff ? 1 : 0)) | 0;
  outLo = (((lo >>> 0) >>> 16) | (hi << 16)) >>> 0;
  outHi = hi >> 16;
}

const MULTIPLIER_HI = 0x5, MULTIPLIER_LO = 0xdeece66d;

/** java.util.Random, exactly. */
export class JavaRandom {
  constructor(seedHi, seedLo) {
    this.hi = (seedHi ^ MULTIPLIER_HI) & 0xffff;
    this.lo = (seedLo ^ MULTIPLIER_LO) >>> 0;
  }

  /** The top `bits` bits of the next 48-bit state, as a non-negative number. */
  next(bits) {
    multiply(this.hi, this.lo, MULTIPLIER_HI, MULTIPLIER_LO);
    const lo = outLo + 0xb;
    this.lo = lo >>> 0;
    this.hi = (outHi + (lo > 0xffffffff ? 1 : 0)) & 0xffff;
    return Math.floor((this.hi * 4294967296 + this.lo) / 2 ** (48 - bits));
  }

  nextInt(bound) {
    if (bound === undefined) return this.next(32) | 0;
    if ((bound & -bound) === bound) return Math.floor((bound * this.next(31)) / 2147483648);
    for (;;) {
      const bits = this.next(31);
      const value = bits % bound;
      if (bits - value + (bound - 1) < 2147483648) return value;
    }
  }

  nextFloat() {
    return this.next(24) / 16777216;
  }

  nextDouble() {
    return (this.next(26) * 134217728 + this.next(27)) / 9007199254740992;
  }
}

/** Which of `count` equally likely models the block at a position gets. */
export function pickVariant(x, y, z, count) {
  positionSeed(x, y, z);
  return new JavaRandom(outHi, outLo).nextInt(count);
}

const offsets = [0, 0, 0];

/** A plant's nudge off the middle of its block: [dx, dy, dz]; dy only for the kinds that sink. The array is reused. */
export function plantOffset(x, z, vertical) {
  positionSeed(x, 0, z);
  const l = outLo;
  offsets[0] = ((l & 15) / 15 - 0.5) * 0.5;
  offsets[1] = vertical ? (((l >> 4) & 15) / 15 - 1) * 0.2 : 0;
  offsets[2] = (((l >> 8) & 15) / 15 - 0.5) * 0.5;
  return offsets;
}
