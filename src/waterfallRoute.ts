import { measureHive, NEIGHBORS, TILE_W, TILE_H, type Tile } from './hive.ts';

// Walk the boundaries of visible, paradoxical openings. A graph cycle can
// weave through several openings and still fail to read as one watercourse.
export function waterfallRoute(tiles: Tile[], broken = measureHive(tiles).broken): number[] | undefined {
  const centers = new Map(tiles.map((tile, i) => [
    [tile.x + TILE_W / 2, tile.y + TILE_H / 2].join(), i,
  ]));
  const candidates: number[][] = [];
  for (const boundary of broken) {
    // A three-rod Penrose triangle leaves only two rods for the waterbed.
    if (boundary.length <= 3) continue;
    const ring = boundary.map(({x,y}) => centers.get([x,y].join())!);
    if (new Set(ring).size !== ring.length) continue;
    const sides = ring.map((id,i) => {
      const next = tiles[ring[(i+1)%ring.length]];
      return NEIGHBORS.findIndex(([q,r]) => tiles[id].q+q===next.q && tiles[id].r+r===next.r);
    });
    const vertical = sides.filter(s => s===1 || s===4);
    if (vertical.length !== 1) continue;
    const joined = ring.every((id,i) => {
      const incoming = (sides[(i+ring.length-1)%ring.length]+3)%6;
      return tiles[id].layers.some(mask => mask[incoming]==='1' && mask[sides[i]]==='1');
    });
    if (!joined) continue;
    const edge = sides.indexOf(vertical[0]);
    const down = vertical[0]===4;
    const top = down ? edge : (edge+1)%ring.length;
    candidates.push(ring.map((_,i) => ring[(top+(down ? -i : i)+ring.length)%ring.length]));
  }
  return candidates.sort((a,b) => b.length-a.length)[0];
}
