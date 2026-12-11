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
  Void: Style['void'];
  Weaves: number;
};

const symmetryPoints: Record<string, number> = { None: 0, Mirror: 2, Threefold: 3, Sixfold: 4 };

function rarityScore(traits: Traits, inkPoints: number): number {
  return symmetryPoints[traits.Symmetry] + inkPoints + Number(traits.Void > 0)
    + (traits.Footprint === 'Triangle' ? 2 : Number(traits.Footprint === 'Twin'))
    + (traits.Sites === 8 ? 2 : 0)
    + (traits.Pattern === 'Pools' ? 1 : 0)
    + (traits.Hatching === 'Coarse' ? 1 : 0)
    + (traits['Stroke breakup'] === 'Heavy' ? 1 : 0)
    + (traits.Corners === 'Round' ? 1 : 0)
    + (traits.Density === 'Dense' ? 2 : 0)
    + Math.min(traits.Weaves, 4);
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
    Hatching: style.ink.stroke.period < 5.46 ? 'Fine' : style.ink.stroke.period < 7.56 ? 'Medium' : 'Coarse',
    'Stroke breakup': style.ink.stroke.breakup < 0.461 ? 'Light' : style.ink.stroke.breakup < 0.646 ? 'Moderate' : 'Heavy',
    Corners: style.corners,
    Void: style.void,
    Weaves: hive.tiles.filter(tile => tile.layers.length > 1).length,
  };
  const score = rarityScore(traits, style.ink.rarityPoints);
  const legendary = score >= 13 && traits.Weaves >= 2;
  const Rarity = legendary ? 'Legendary' : score >= 9 ? 'Rare' : score >= 5 ? 'Uncommon' : 'Common';
  return { ...traits, Rarity };
}
