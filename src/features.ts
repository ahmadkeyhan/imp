import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style, VoidCount } from './style.ts';
import { pickCharacter } from './wanderer.ts';

type Traits = {
  Footprint: string;
  Topology: string;
  Symmetry: string;
  Density: string;
  Palette: string;
  Corners: string;
  Void: VoidCount;
  Character: 'Gazer' | 'Wanderer' | 'None';
};

const topologyPoints: Record<string, number> = {
  Lattice: 0, Loop: 1, Chain: 2, Spectacles: 2, Theta: 2, 'Figure-8': 3, Penrose: 3,
};
const symmetryPoints: Record<string, number> = { None: 0, Mirror: 1, Threefold: 2, Sixfold: 3 };

const voidPoints = [0, 1, 2] as const;

function rarityScore(traits: Traits): number {
  // Topology and symmetry describe the same geometry. Count its strongest distinction.
  const form = Math.max(topologyPoints[traits.Topology], symmetryPoints[traits.Symmetry]);
  return form + (traits.Character === 'None' ? 0 : 8) + voidPoints[traits.Void]
    + (traits.Palette === 'Midnight' ? 12 : 0) + (traits.Corners === 'Round' ? 4 : 0) + (traits.Density === 'Sparse' ? 4 : 0);
}

export type Features = Traits & { Rarity: 'Common' | 'Uncommon' | 'Rare' | 'Legendary' };

export function hiveFeatures(hive: Hive, style: Style, measure = measureHive(hive.tiles)): Features {
  const traits: Traits = {
    Footprint: hive.footprint,
    Topology: measure.topology,
    Symmetry: measure.symmetry,
    Density: hive.density,
    Palette: style.palette.name,
    Corners: style.corners,
    Void: style.void,
    Character: pickCharacter(hive.tiles)?.name ?? 'None',
  };
  const score = rarityScore(traits);
  // Midnight alone is Rare. Either character alone is Uncommon.
  const legendary = traits.Character !== 'None' && (traits.Palette === 'Midnight' || (
    traits.Corners === 'Round' && traits.Density === 'Sparse'
  ));
  const Rarity = legendary ? 'Legendary' : score >= 12 ? 'Rare' : score >= 7 ? 'Uncommon' : 'Common';
  return { ...traits, Rarity };
}
