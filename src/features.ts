import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style } from './style.ts';

type Traits = {
  Footprint: string;
  Symmetry: string;
  Density: string;
  Ink: string;
  Corners: string;
  Weaves: number;
};

const symmetryPoints: Record<string, number> = { None: 0, Mirror: 2, Threefold: 2, Sixfold: 3 };

function rarityScore(traits: Traits, inkPoints: number): number {
  return symmetryPoints[traits.Symmetry] + inkPoints
    + (traits.Corners === 'Round' ? 2 : 0)
    + (traits.Density === 'Dense' ? 2 : 0)
    + Math.min(traits.Weaves, 5) + (traits.Weaves >= 3 ? 1 : 0);
}

export type Features = Traits & { Rarity: 'Common' | 'Uncommon' | 'Rare' | 'Legendary' };

export function hiveFeatures(hive: Hive, style: Style, measure = measureHive(hive.tiles)): Features {
  const traits: Traits = {
    Footprint: hive.footprint,
    Symmetry: measure.symmetry,
    Density: hive.density,
    Ink: style.ink.name,
    Corners: style.corners,
    Weaves: hive.tiles.filter(tile => tile.layers.length > 1).length,
  };
  const score = rarityScore(traits, style.ink.rarityPoints);
  const legendary = score >= 12 && traits.Weaves >= 2;
  const Rarity = legendary ? 'Legendary' : score >= 10 ? 'Rare' : score >= 6 ? 'Uncommon' : 'Common';
  return { ...traits, Rarity };
}
