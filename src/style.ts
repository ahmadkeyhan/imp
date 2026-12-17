import { createInk } from './ink.ts';
import type { Ink } from './ink.ts';

export type VoidCount = 0 | 1 | 2;

export type Style = {
  void: VoidCount;
  ink: Ink;
  viewFromBelow: boolean;
  /** Elbows only. Joints of three or more stay sharp boxes. */
  corners: 'Sharp' | 'Round';
};

// The four shader stages each expand their own seed, so tuning one leaves the others stable.
export function pickStyle(rnd: () => number): Style {
  // Keep corners, camera side and ink parameters on their original seed draws.
  const voidRoll = rnd();
  const corners = rnd() < 0.78 ? 'Sharp' : 'Round';
  const pointSeed = rnd();
  const strokeSeed = rnd();
  const viewFromBelow = rnd() < 0.5;
  const ink = createInk(pointSeed, strokeSeed, rnd(), rnd());
  const voidCount = voidRoll < 0.10 ? 1 : voidRoll < 0.12 ? 2 : 0;
  return { ink, corners, viewFromBelow, void: voidCount };
}
