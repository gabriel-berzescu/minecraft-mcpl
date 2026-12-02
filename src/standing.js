// Can a design be laid by hand, block on block, with nothing temporary?
//
// In the game a block is placed against a neighbour, and which neighbours will do depends on the
// block: a stair wants the block under it or the lower half of a side, a hanging lantern only the
// block above, a low step in a stair of slabs cannot be placed against the high step beside it.
// A drawing does not care, so a drawing can ask for the impossible: a roof one stone thick whose
// rings touch only by their edges, a winding stair of treads that touch nothing but each other.
// The hands can get round that with a temporary block, but slowly, and a design that needs none
// is also one that looks carried.
//
// `standing` grows the plan from the ground the way it would be built: a cell stands once one of
// the neighbours it may be placed against stands. What never stands is reported.

import { blueprintCells, openWays, describeState } from './build.js';
import { stateIdOf } from './blueprint.js';

/**
 * @param plan    a settled blueprint (as loadDesign gives it)
 * @param ground  (x, y, z) -> true where the world would give a block to place against; by
 *                default everything under the plan's lowest course
 * @returns { cells, rounds, loose: [{ x, y, z, spec }], impossible: [{ x, y, z, spec, reason }] }
 *          loose: no neighbour to be placed against, ever; impossible: not placed by hand at all
 */
export function standing(plan, { ground, version = '1.21.11' } = {}) {
  const cells = blueprintCells(plan, [0, 0, 0], Infinity, version);
  const lowest = plan.bounds().min[1];
  const onGround = ground ?? ((x, y) => y < lowest);
  const key = (x, y, z) => `${x},${y},${z}`;
  const byKey = new Map(cells.filter((c) => !c.air).map((c) => [key(c.x, c.y, c.z), c]));
  const stands = new Set();
  const at = (x, y, z) => {
    if (onGround(x, y, z)) return true;
    const c = byKey.get(key(x, y, z));
    if (!c || !stands.has(c)) return null;
    const state = describeState(stateIdOf(c.spec, version), version);
    return state?.solid ? state : null;
  };
  const impossible = cells.filter((c) => !c.air && c.how?.reason).map((c) => ({ x: c.x, y: c.y, z: c.z, spec: c.spec, reason: c.how.reason }));
  let waiting = cells.filter((c) => !c.air && !c.how?.partOf && !c.how?.reason);
  let rounds = 0;
  for (;;) {
    const still = [];
    for (const c of waiting) {
      if (openWays(c, at).length) stands.add(c); else still.push(c);
    }
    const grew = still.length < waiting.length;
    waiting = still;
    if (!grew) break;
    rounds++;
  }
  return { cells: cells.length, rounds, loose: waiting.map((c) => ({ x: c.x, y: c.y, z: c.z, spec: c.spec })), impossible };
}

/** The same in a sentence or two, for a report on a design. */
export function standingText(result) {
  const lines = [];
  if (!result.loose.length && !result.impossible.length) return 'Every block has something to be placed against: it can be laid by hand with nothing temporary.';
  if (result.loose.length) {
    const kinds = {};
    for (const c of result.loose) { const name = c.spec.split('[')[0]; kinds[name] = (kinds[name] ?? 0) + 1; }
    const first = result.loose[0];
    lines.push(`${result.loose.length} blocks have no neighbour to be placed against and would each need a temporary block: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join(', ')} (the first at ${first.x} ${first.y} ${first.z}).`);
  }
  if (result.impossible.length) lines.push(`${result.impossible.length} cannot be placed by hand: ${[...new Set(result.impossible.map((c) => c.reason))].join('; ')}.`);
  return lines.join(' ');
}
