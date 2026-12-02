// The Crossing: a stone bridge of two great arches with the Beacon standing between them, the
// road running through the lighthouse's foot, and a bridgehead tower on each shore.
//
// The bridge leaves its middle pier out and the Beacon's bastion takes its place; the arches on
// either side spring from the bastion's flat faces. Under the lighthouse a boat can pass the
// other way, through the harbour inside the bastion: the two ways cross there.

import { dress } from '../src/materials.js';
import * as bridge from './bridge.js';
import * as beacon from './beacon.js';

export const about = 'The Crossing: two great arches, a lighthouse in the sea between them with the road through its foot and a harbour under it, and a bridgehead tower on each shore. Options: spans (2, even), span (21), foot (3: courses under water; make it the depth of the sea), approach ("towers", or "both" for stairs), pier, width.';

const settings = (options = {}) => ({ spans: 2, span: 21, approach: 'towers', ...options, centre: beacon.M.bastion });

export default function crossing(options = {}) {
  const o = settings(options);
  const L = bridge.layout(o);
  const plan = bridge.draw(o);
  const mid = L.piers.find((p) => p.kind === 'centre');
  if (!mid) throw new Error('The Crossing needs an even number of spans, so that the lighthouse has a middle to stand in.');
  plan.add(beacon.draw({ deck: L.deck, foot: L.foot }), [mid.x + (mid.w - 1) / 2, 0, (L.D - 1) / 2]);
  plan.name = 'crossing';
  return dress(plan, { ...beacon.palette({ water: L.water, deck: L.deck }), ...(options.palette ?? {}) });
}

export function stage(options = {}) {
  return bridge.stage(settings(options));
}
