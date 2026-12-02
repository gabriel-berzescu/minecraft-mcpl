// The Crossing: the stone bridge with the Beacon standing in the middle of it, the road running
// through the lighthouse's foot.
//
// The bridge leaves its middle pier out and the Beacon's bastion takes its place; the arches on
// either side spring from the bastion's flat faces.

import { dress } from '../src/materials.js';
import * as bridge from './bridge.js';
import * as beacon from './beacon.js';

export const about = 'The stone bridge with the great lighthouse in the middle of it: the road passes through the lighthouse. Options: spans (4, even), span, pier, width, foot, approach.';

const settings = (options = {}) => ({ spans: 4, ...options, centre: beacon.M.bastion });

export default function crossing(options = {}) {
  const o = settings(options);
  const L = bridge.layout(o);
  const plan = bridge.draw(o);
  const mid = L.piers.find((p) => p.big);
  if (!mid) throw new Error('The Crossing needs an even number of spans, so that the lighthouse has a middle to stand in.');
  plan.add(beacon.draw({ deck: L.deck, foot: L.foot }), [mid.x + (mid.w - 1) / 2, 0, (L.D - 1) / 2]);
  plan.name = 'crossing';
  return dress(plan, { ...beacon.palette({ water: L.water, deck: L.deck }), ...(options.palette ?? {}) });
}

export function stage(options = {}) {
  return bridge.stage(settings(options));
}
