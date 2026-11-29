import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style } from './style.ts';
import { pickWanderer } from './wanderer.ts';

export type Features = {
  Footprint: string;
  Topology: string;
  Symmetry: string;
  Density: string;
  Palette: string;
  Corners: string;
  Wanderer: 'Left' | 'Right' | 'None';
  Cells: number;
  Loops: number;
  Paradoxes: number;
};

export function hiveFeatures(hive: Hive, style: Style): Features {
  const measure = measureHive(hive.tiles);
  const wanderer = pickWanderer(hive.tiles);
  return {
    Footprint: hive.footprint,
    Topology: measure.topology,
    Symmetry: measure.symmetry,
    Density: hive.density,
    Palette: style.palette.name,
    Corners: style.corners,
    Wanderer: wanderer ? (wanderer.facing === 'left' ? 'Left' : 'Right') : 'None',
    Cells: measure.cells,
    Loops: measure.loops,
    Paradoxes: measure.paradoxes,
  };
}
