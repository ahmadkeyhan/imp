import type { Tile } from './hive.ts';

export function pickWanderer(tiles: Tile[]) {
  // Hash the layout so the trait is consistent in the live view and stills.
  let hash = 2166136261;
  for (const { q, r, name } of tiles) {
    hash = Math.imul(hash ^ (q + 2), 16777619);
    hash = Math.imul(hash ^ (r + 2), 16777619);
    hash = Math.imul(hash ^ Number.parseInt(name, 2), 16777619);
  }
  hash >>>= 0;
  if (hash % 20 !== 0) return undefined;

  const seats = tiles.flatMap(({ name }, index) => {
    // Stand along a horizontal arm so an upright at the joint leaves the feet clear.
    return (['left', 'right'] as const).flatMap((facing) =>
      name[facing === 'left' ? 3 : 5] === '1' ? [{ index, facing }] : [],
    );
  });
  return seats.length ? seats[(hash >>> 16) % seats.length] : undefined;
}
