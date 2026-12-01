import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style, VoidCount } from './style.ts';
import { pickCharacter } from './wanderer.ts';

type Traits = {
  Footprint: string;
  Symmetry: string;
  Density: string;
  Palette: string;
  Corners: string;
  Void: VoidCount;
  Weaves: number;
  Character: 'Gazer' | 'Wanderer' | 'None';
};

const symmetryPoints: Record<string, number> = { None: 0, Mirror: 2, Threefold: 2, Sixfold: 3 };

const voidPoints = [0, 1, 1] as const;

function rarityScore(traits: Traits): number {
  return symmetryPoints[traits.Symmetry] + (traits.Character === 'None' ? 0 : 6) + voidPoints[traits.Void]
    + (traits.Palette === 'Midnight' ? 5 : 0) + (traits.Corners === 'Round' ? 2 : 0)
    + (traits.Density === 'Dense' ? 2 : 0)
    + Math.min(traits.Weaves, 5) + (traits.Weaves >= 3 ? 1 : 0);
}

export type Features = Traits & { Rarity: 'Common' | 'Uncommon' | 'Rare' | 'Legendary' };

export function hiveFeatures(hive: Hive, style: Style, measure = measureHive(hive.tiles)): Features {
  const traits: Traits = {
    Footprint: hive.footprint,
    Symmetry: measure.symmetry,
    Density: hive.density,
    Palette: style.palette.name,
    Corners: style.corners,
    Void: style.void,
    Weaves: hive.tiles.filter(tile => tile.layers.length > 1).length,
    Character: pickCharacter(hive.tiles)?.name ?? 'None',
  };
  const score = rarityScore(traits);
  const midnightCharacter = traits.Palette === 'Midnight' && traits.Character !== 'None';
  const legendary = midnightCharacter || (score >= 15 && traits.Weaves >= 2);
  const Rarity = legendary ? 'Legendary' : score >= 10 ? 'Rare' : score >= 6 ? 'Uncommon' : 'Common';
  return { ...traits, Rarity };
}
