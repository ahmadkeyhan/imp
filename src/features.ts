import { measureHive } from './hive.ts';
import type { Hive } from './hive.ts';
import type { Style } from './style.ts';

type Traits = {
  Footprint: string;
  Symmetry: string;
  Density: string;
  Ink: string;
  Sites: number;
  Pattern: 'Veins' | 'Pools';
  Hatching: 'Fine' | 'Medium' | 'Coarse';
  'Stroke breakup': 'Light' | 'Moderate' | 'Heavy';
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
    Sites: style.ink.points.length,
    Pattern: style.ink.voronoi.pools ? 'Pools' : 'Veins',
    Hatching: style.ink.stroke.period < 5.6 ? 'Fine' : style.ink.stroke.period < 7 ? 'Medium' : 'Coarse',
    'Stroke breakup': style.ink.stroke.breakup < 0.47 ? 'Light' : style.ink.stroke.breakup < 0.60 ? 'Moderate' : 'Heavy',
    Corners: style.corners,
    Weaves: hive.tiles.filter(tile => tile.layers.length > 1).length,
  };
  const score = rarityScore(traits, style.ink.rarityPoints);
  const legendary = score >= 12 && traits.Weaves >= 2;
  const Rarity = legendary ? 'Legendary' : score >= 10 ? 'Rare' : score >= 6 ? 'Uncommon' : 'Common';
  return { ...traits, Rarity };
}
