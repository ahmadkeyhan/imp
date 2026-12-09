import { createInk } from './ink.ts';
import type { Ink } from './ink.ts';

export type Style = {
  ink: Ink;
  viewFromBelow: boolean;
  /** Elbows only. Joints of three or more stay sharp boxes. */
  corners: 'Sharp' | 'Round';
};

// Keep the existing seed assignments for corners, camera side and Midnight rarity.
// The four shader stages each expand their own seed, so tuning one leaves the others stable.
export function pickStyle(rnd: () => number): Style {
  const midnight = (rnd() * 5) % 1 >= 0.90;
  const corners = rnd() < 0.75 ? 'Sharp' : 'Round';
  const pointSeed = rnd();
  const strokeSeed = rnd();
  const viewFromBelow = rnd() < 0.5;
  const ink = createInk(midnight, pointSeed, strokeSeed, rnd(), rnd());
  return { ink, corners, viewFromBelow };
}
