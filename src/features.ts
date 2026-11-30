import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style, VoidCount } from './style.ts';
import { pickCharacter } from './wanderer.ts';

export type Features = {
  Footprint: string;
  Topology: string;
  Symmetry: string;
  Density: string;
  Palette: string;
  Corners: string;
  Void: VoidCount;
  Character: 'Gazer' | 'Wanderer' | 'None';
};

export function hiveFeatures(hive: Hive, style: Style, measure = measureHive(hive.tiles)): Features {
  return {
    Footprint: hive.footprint,
    Topology: measure.topology,
    Symmetry: measure.symmetry,
    Density: hive.density,
    Palette: style.palette.name,
    Corners: style.corners,
    Void: style.void,
    Character: pickCharacter(hive.tiles)?.name ?? 'None',
  };
}
