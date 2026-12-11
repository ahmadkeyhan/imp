// Flat-top hex hive. Digit 0 is the upper-left edge, then clockwise:
// NW, N, NE, SE, S, SW. A shared edge meets the opposite digit (0-3, 1-4, 2-5).

export const ART_W = 640;
export const ART_H = 800*Math.sin(Math.PI/3);
export const TILE_W = 160;
export const TILE_H = 160*Math.sin(Math.PI/3);

const HEX_W = 160;
const HEX_H = 160*Math.sin(Math.PI/3);
const HEX_CX = 80;
const HEX_CY = 80*Math.sin(Math.PI/3);

// Chance the hive is an impossible object. 0 keeps every structure buildable
// in 3D. 1 keeps only structures whose beams fail to close.
export const IMPOSSIBLE = 1;
const MIN_RODS = 12;
const MIN_LOOPS = 2;

// Sides 0 and 3 step x, sides 1 and 4 step y, sides 2 and 5 step z.
// Opposite sides step opposite ways. A loop that does not return to the same
// point cannot be built.
const AXIS = [0, 1, 2, 0, 1, 2];
const STEP = [-1, -1, -1, 1, 1, 1];

// Token radius includes the center cell. Axial distance counts only the rings.
const RINGS = 2;

function radius(q: number, r: number): number {
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

type Inside = (q: number, r: number) => boolean;

type Footprint = {
  name: string;
  weight: number;
  pick: (rnd: () => number) => Inside;
};

const TWIN_AXES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, -1],
];

const FOOTPRINTS: Footprint[] = [
  { name: 'Hive', weight: 40, pick: () => (q, r) => radius(q, r) <= RINGS },
  { name: 'Ring', weight: 28, pick: () => (q, r) => radius(q, r) >= RINGS - 1 && radius(q, r) <= RINGS },
  { name: 'Triangle', weight: 12,
    pick: (rnd) => {
      const flip = rnd() < 0.5 ? 1 : -1;
      return (q, r) => Math.max(flip * q, flip * r, flip * -(q + r)) <= 1;
    },
  },
  { name: 'Twin', weight: 20,
    pick: (rnd) => {
      const [dq, dr] = TWIN_AXES[Math.floor(rnd() * TWIN_AXES.length)];
      return (q, r) => radius(q - dq, r - dr) < RINGS || radius(q + dq, r + dr) < RINGS;
    },
  },
  // The inner 7 cells. Left out: most seeds there were the same triangle.
  // { name: 'Core', weight: 25, pick: () => (q, r) => radius(q, r) <= 1 },
];

// How hard the search leans toward empty cells. Sparse frames tend to come out
// as one loop, a figure-8, or a chain. Dense frames tend to be lattices.
const DENSITIES = [
  { name: 'Sparse', weight: 42, bias: 0.34 },
  { name: 'Loop', weight: 14, bias: 0 },
  { name: 'Medium', weight: 22, bias: 0 },
  { name: 'Dense', weight: 22, bias: -0.2 },
];

// Shares of eligible footprints deliberately built with each symmetry.
const MIRROR_SHARE = 0.15;
const THREEFOLD_SHARE = 0.06;
const SIXFOLD_SHARE = 0.02;

function pickWeighted<T extends { weight: number }>(items: T[], rnd: () => number): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = rnd() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

// Reflection across a hex axis, then k steps of a 60 degree turn. Side s of a
// cell becomes side MIRROR_SIDE[s] + k of its image. Each of the six is its own inverse.
const MIRROR_SIDE = [2, 1, 0, 5, 4, 3];

function turn(q: number, r: number, steps: number): [number, number] {
  let a = q;
  let b = r;
  for (let i = 0; i < steps; i++) [a, b] = [-b, a + b];
  return [a, b];
}

function mirrorCell(q: number, r: number, k: number): [number, number] {
  return turn(-q, r + q, k);
}

function mapMask(mask: number, side: (s: number) => number): number {
  let out = 0;
  for (let s = 0; s < 6; s++) {
    if (bit(mask, s)) out |= 1 << (5 - side(s));
  }
  return out;
}

function mirrorMask(mask: number, k: number): number {
  return mapMask(mask, (s) => (MIRROR_SIDE[s] + k) % 6);
}

function turnMask(mask: number, steps: number): number {
  return mapMask(mask, (s) => (s + steps) % 6);
}

// Screen step from (q, r) to a neighbor. Index is the side digit.
export const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [0, -1],
  [1, -1],
  [1, 0],
  [0, 1],
  [-1, 1],
];

export function hashHiveLayout(tiles: Tile[]): number {
  let hash = 2166136261;
  for (const { q, r, name } of tiles) {
    hash = Math.imul(hash ^ (q + 2), 16777619);
    hash = Math.imul(hash ^ (r + 2), 16777619);
    hash = Math.imul(hash ^ Number.parseInt(name, 2), 16777619);
  }
  return hash >>> 0;
}

export type Tile = {
  q: number;
  r: number;
  /** Combined side mask, six digits. */
  name: string;
  /** Rod groups in this cell, ordered back to front. */
  layers: string[];
  /** Piece ownership for layouts where separate pieces share a projected rod. */
  layerPieces?: number[];
  x: number;
  y: number;
};

type Cell = {
  q: number;
  r: number;
  outer: number;
  neighbors: number[];
};

function maskName(mask: number): string {
  return mask.toString(2).padStart(6, '0');
}

// Evaluate crossings in their actual beam network. Layers are ordered back to front.
function chooseLayers(at: number, cells: Cell[], masks: number[], layers: number[][], allowSeparate = true): number[] {
  const mask = masks[at];
  const sides = cells[at].neighbors.map((_, side) => side).filter(side => bit(mask, side));
  if (sides.length < 4) return [mask];

  // Remove the central joint and trace where each arm returns. Earlier splits
  // are respected: arriving on one layer never grants access to its sibling.
  const returns = sides.map(start => {
    const reached = new Set<number>();
    const seen = new Set<number>();
    const queue = [[cells[at].neighbors[start], (start + 3) % 6]];
    for (let head = 0; head < queue.length; head++) {
      const [cell, entry] = queue[head];
      const layer = layers[cell].find(group => bit(group, entry))!;
      const key = cell * 64 + layer;
      if (seen.has(key)) continue;
      seen.add(key);
      for (let side = 0; side < 6; side++) {
        if (!bit(layer, side)) continue;
        const next = cells[cell].neighbors[side];
        const opposite = (side + 3) % 6;
        if (next === at) reached.add(opposite);
        else queue.push([next, opposite]);
      }
    }
    return reached;
  });

  // A through-line reads more clearly if it continues beyond this cell.
  const run = sides.map(side => {
    let length = 0;
    let cell = cells[at].neighbors[side];
    while (cell >= 0) {
      const path = layers[cell].find(group => bit(group, (side + 3) % 6));
      if (!path || !bit(path, side)) break;
      length++;
      cell = cells[cell].neighbors[side];
    }
    return length;
  });
  // A busier junction needs stronger evidence to sacrifice its shared hub.
  let best = 4 + 1.5 * (sides.length - 4);
  let result = [mask];
  for (let front = (mask - 1) & mask; front; front = (front - 1) & mask) {
    const back = mask ^ front;
    const sizes = [countBits(front), countBits(back)];
    if (sizes.some(size => size < 2 || size > 3)) continue;
    let switches = 0;
    let continuity = 0;
    let weave = 0;
    for (const [i, side] of sides.entries()) {
      const forward = bit(front, side);
      if (forward !== bit(front, sides[(i + 1) % sides.length])) switches++;
      if (forward && bit(front, (side + 3) % 6)) continuity += 0.75 + 0.5 * run[i];
      const neighbor = layers[cells[at].neighbors[side]];
      if (neighbor.length > 1) {
        const neighborFront = bit(neighbor[neighbor.length - 1], (side + 3) % 6);
        weave += neighborFront !== forward ? 0.65 : -0.65;
      }
    }
    // Four layer changes around the cell mean the arms interleave in the
    // resting projection. A split with adjacent arms needs a physical return.
    const interleaves = switches >= 4;
    const reconnects = sides.some((side, i) =>
      bit(front, side) && [...returns[i]].some(end => bit(back, end)),
    );
    if (!reconnects && (!allowSeparate || !interleaves)) continue;
    const crossingBonus = interleaves ? (reconnects ? 1 : 8) : 0;
    const score = switches + continuity + weave + crossingBonus;
    if (score > best) {
      best = score;
      result = [back, front];
    }
  }
  return result;
}

function bit(mask: number, side: number): number {
  return (mask >> (5 - side)) & 1;
}

function buildCells(inside: Inside): Cell[] {
  const coords: { q: number; r: number }[] = [];
  for (let q = -RINGS; q <= RINGS; q++) {
    for (let r = -RINGS; r <= RINGS; r++) {
      if (radius(q, r) <= RINGS) coords.push({ q, r });
    }
  }

  const index = new Map(coords.map((cell, i) => [`${cell.q},${cell.r}`, i]));
  return coords.map((cell) => {
    let outer = 0;
    const open = inside(cell.q, cell.r);
    const neighbors = NEIGHBORS.map(([dq, dr], side) => {
      const nq = cell.q + dq;
      const nr = cell.r + dr;
      const next = index.get(`${nq},${nr}`);
      if (!open || next === undefined || !inside(nq, nr)) {
        outer |= 1 << (5 - side);
        return -1;
      }
      return next;
    });
    return { q: cell.q, r: cell.r, outer, neighbors };
  });
}

// Random order, tilted by crossing count. A positive bias puts masks with
// fewer crossings first.
function tilt(items: number[], bias: number, rnd: () => number): number[] {
  return items
    .map((mask) => ({ mask, key: rnd() + bias * countBits(mask) }))
    .sort((a, b) => a.key - b.key)
    .map((item) => item.mask);
}

function slot(q: number, r: number): { x: number; y: number } {
  const cx = ART_W / 2 + q * HEX_W * 0.75;
  const cy = ART_H / 2 + (r + q / 2) * HEX_H;
  return { x: cx - HEX_CX, y: cy - HEX_CY };
}

// A finished assignment has split into more than one road network when a
// closed piece sits beside another piece. A piece is closed once none of its
// crossings still faces an empty cell.
function piecesSplit(cells: Cell[], assigned: number[]): boolean {
  const seen = new Uint8Array(cells.length);
  let pieces = 0;
  let closed = 0;
  for (let i = 0; i < cells.length; i++) {
    if (assigned[i] <= 0 || seen[i]) continue;
    pieces++;
    const stack = [i];
    seen[i] = 1;
    let open = false;
    while (stack.length) {
      const index = stack.pop() as number;
      const cell = cells[index];
      for (let side = 0; side < 6; side++) {
        if (!bit(assigned[index], side)) continue;
        const neighbor = cell.neighbors[side];
        if (neighbor < 0) continue;
        if (assigned[neighbor] < 0) {
          open = true;
          continue;
        }
        if (assigned[neighbor] > 0 && !seen[neighbor]) {
          seen[neighbor] = 1;
          stack.push(neighbor);
        }
      }
    }
    if (!open) closed++;
    if (closed > 0 && pieces > 1) return true;
  }
  return false;
}

function isPossible(cells: Cell[], assigned: number[]): boolean {
  const placed: Array<[number, number, number] | null> = cells.map(() => null);
  for (let start = 0; start < cells.length; start++) {
    if (assigned[start] <= 0 || placed[start]) continue;
    placed[start] = [0, 0, 0];
    const stack = [start];
    while (stack.length) {
      const index = stack.pop() as number;
      const here = placed[index] as [number, number, number];
      const cell = cells[index];
      for (let side = 0; side < 6; side++) {
        if (!bit(assigned[index], side)) continue;
        const neighbor = cell.neighbors[side];
        if (neighbor < 0 || assigned[neighbor] <= 0) continue;
        const next: [number, number, number] = [here[0], here[1], here[2]];
        next[AXIS[side]] += STEP[side];
        const got = placed[neighbor];
        if (!got) {
          placed[neighbor] = next;
          stack.push(neighbor);
          continue;
        }
        if (got[0] !== next[0] || got[1] !== next[1] || got[2] !== next[2]) return false;
      }
    }
  }
  return true;
}

export type Hive = {
  footprint: string;
  density: string;
  tiles: Tile[];
};

// Occupied cells reach the footprint's min and max on q, r, and q + r, so the
// structure cannot slide to another place inside the same footprint.
function spans(cells: Cell[], assigned: number[], inside: Inside): boolean {
  let footMin = [Infinity, Infinity, Infinity];
  let footMax = [-Infinity, -Infinity, -Infinity];
  let usedMin = [Infinity, Infinity, Infinity];
  let usedMax = [-Infinity, -Infinity, -Infinity];
  let used = 0;
  for (let index = 0; index < cells.length; index++) {
    const q = cells[index].q;
    const r = cells[index].r;
    if (!inside(q, r)) continue;
    const proj = [q, r, q + r];
    for (let axis = 0; axis < 3; axis++) {
      footMin[axis] = Math.min(footMin[axis], proj[axis]);
      footMax[axis] = Math.max(footMax[axis], proj[axis]);
    }
    if (assigned[index] <= 0) continue;
    used++;
    for (let axis = 0; axis < 3; axis++) {
      usedMin[axis] = Math.min(usedMin[axis], proj[axis]);
      usedMax[axis] = Math.max(usedMax[axis], proj[axis]);
    }
  }
  return used > 0 && footMin.every((value, axis) => value === usedMin[axis] && footMax[axis] === usedMax[axis]);
}

// Randomized backtracking. Tighter outer constraints go first. A mask is
// kept only when every already-assigned neighbor agrees on the shared edge.
// Roads stay one piece. A single-crossing tile may appear at most twice.
// The all-zero hive is rejected. The beams must reach every side of the
// footprint, so one loop cannot be slid to a second place. IMPOSSIBLE picks
// a buildable frame or a contradictory one before the search starts. A rare
// seed copies every mask onto its mirror cell, across an axis the footprint
// is symmetric about.
export function generateHive(rnd: () => number): Hive {
  const shape = pickWeighted(FOOTPRINTS, rnd);
  const footprint = { name: shape.name, inside: shape.pick(rnd) };
  const cells = buildCells(footprint.inside);
  const assigned = new Array<number>(cells.length).fill(-1);
  for (let index = 0; index < cells.length; index++) {
    if (!footprint.inside(cells[index].q, cells[index].r)) assigned[index] = 0;
  }

  const lookup = new Map(cells.map((cell, i) => [`${cell.q},${cell.r}`, i]));
  const axes = [0, 1, 2, 3, 4, 5].filter((k) =>
    cells.every((cell) => {
      const [mq, mr] = mirrorCell(cell.q, cell.r, k);
      return footprint.inside(cell.q, cell.r) === footprint.inside(mq, mr);
    }),
  );
  const roll = rnd();
  const rotate = roll >= MIRROR_SHARE && roll < MIRROR_SHARE + THREEFOLD_SHARE && footprint.name !== 'Twin' ? 2
    : roll >= MIRROR_SHARE + THREEFOLD_SHARE && roll < MIRROR_SHARE + THREEFOLD_SHARE + SIXFOLD_SHARE &&
      (footprint.name === 'Hive' || footprint.name === 'Ring') ? 1 : 0;
  const mirror = roll < MIRROR_SHARE && axes.length ? axes[Math.floor(rnd() * axes.length)] : -1;
  // A mirrored half, or the thin ring, that also leans empty has only a
  // handful of answers.
  const sparse = mirror < 0 && !rotate && footprint.name !== 'Ring';
  const densityChoice = pickWeighted(sparse ? DENSITIES : DENSITIES.filter((item) => item.name !== 'Sparse'), rnd);
  const partner = cells.map((cell) => {
    if (mirror < 0) return -1;
    const [mq, mr] = mirrorCell(cell.q, cell.r, mirror);
    return lookup.get(`${mq},${mr}`) ?? -1;
  });
  // Check every image of the cell, even when the search fills an orbit out of order.
  const rotations = cells.map(cell => {
    const images = [];
    for (let steps = rotate; steps > 0 && steps < 6; steps += rotate) {
      const [q, r] = turn(cell.q, cell.r, steps);
      images.push({ index: lookup.get(`${q},${r}`)!, steps });
    }
    return images;
  });
  const hasRotation = (steps: number) => cells.every((cell, i) => {
    const [q, r] = turn(cell.q, cell.r, steps);
    return assigned[lookup.get(`${q},${r}`)!] === turnMask(assigned[i], steps);
  });
  const preferSimple = mirror < 0 && !rotate && footprint.name !== 'Triangle' && densityChoice.name === 'Loop';
  const varyOrder = preferSimple || densityChoice.name === 'Sparse';
  const priority = cells.map((_, index) => varyOrder ? rnd() : index);
  const order = cells
    .map((_, index) => index)
    .filter((index) => assigned[index] < 0)
    .sort((a, b) => {
      const span = (outer: number) => 1 << (6 - countBits(outer));
      return span(cells[a].outer) - span(cells[b].outer) || priority[a] - priority[b];
    });
  if (rotate) {
    // Fill one orbit at a time so forced masks prune the search immediately.
    const rank = new Map(order.map((at, index) => [at, index]));
    const orbitRank = (at: number) => Math.min(rank.get(at)!, ...rotations[at].map(image => rank.get(image.index)!));
    order.sort((a, b) => orbitRank(a) - orbitRank(b));
  }
  const wantImpossible = rnd() < IMPOSSIBLE;

  // Give the backtracking search one optional free end and its symmetry partners.
  const tip = order[Math.floor(rnd() * order.length)];
  const tipCells = new Set([tip, partner[tip], ...rotations[tip].map(image => image.index)]);

  const legal = (index: number): number[] => {
    const cell = cells[index];
    const options: number[] = [];
    for (let mask = 0; mask < 64; mask++) {
      if (mask & cell.outer) continue;
      if (countBits(mask) === 1 && !tipCells.has(index)) continue;
      let fits = true;
      for (let side = 0; side < 6; side++) {
        const neighbor = cell.neighbors[side];
        if (neighbor < 0 || assigned[neighbor] < 0) continue;
        const opposite = (side + 3) % 6;
        if (bit(mask, side) !== bit(assigned[neighbor], opposite)) {
          fits = false;
          break;
        }
      }
      if (fits) options.push(mask);
    }
    return options;
  };

  const search = (step: number): boolean => {
    if (!wantImpossible && !isPossible(cells, assigned)) return false;
    if (step === order.length) {
      const rods = assigned.reduce((sum, mask) => sum + countBits(mask), 0) / 2;
      const joints = assigned.filter(mask => mask !== 0).length;
      // A connected planar layout has rods - joints + 1 bounded faces.
      if (rods < MIN_RODS || rods - joints + 1 < MIN_LOOPS) return false;
      const formed = !piecesSplit(cells, assigned);
      // The same loop can sit anywhere the footprint allows. Only a structure
      // that reaches every side of its footprint has one position.
      if ((rotate === 2 && hasRotation(1)) || (mirror >= 0 && hasRotation(2))) return false;
      return formed && spans(cells, assigned, footprint.inside) && isPossible(cells, assigned) !== wantImpossible;
    }
    const at = order[step];
    let options = tilt(legal(at), densityChoice.bias, rnd);
    if (preferSimple) options.sort((a, b) => Number(countBits(a) > 2) - Number(countBits(b) > 2));
    if (mirror >= 0) {
      const twin = partner[at];
      if (twin === at) {
        options = options.filter((mask) => mirrorMask(mask, mirror) === mask);
      } else if (assigned[twin] >= 0) {
        const forced = mirrorMask(assigned[twin], mirror);
        options = options.includes(forced) ? [forced] : [];
      }
    }
    if (rotate) {
      options = options.filter(mask => rotations[at].every(({ index, steps }) => {
        const image = index === at ? mask : assigned[index];
        return image < 0 || image === turnMask(mask, steps);
      }));
    }
    for (const mask of options) {
      assigned[at] = mask;
      if (!piecesSplit(cells, assigned) && search(step + 1)) return true;
      assigned[at] = -1;
    }
    return false;
  };

  // Small frames that land on a mirror image by chance are a handful of shapes
  // that repeat, so symmetry only comes from the roll. A rejected frame starts
  // a fresh search. Backtracking from it would settle on its nearest neighbor.
  const mirrored = () =>
    [0, 1, 2, 3, 4, 5].some((k) =>
      cells.every((cell, i) => {
        const [mq, mr] = mirrorCell(cell.q, cell.r, k);
        const j = lookup.get(`${mq},${mr}`);
        return j !== undefined && assigned[j] === mirrorMask(assigned[i], k);
      }),
    );
  for (let attempt = 0; ; attempt++) {
    if (!search(0)) throw new Error('hive: no structure matched the edge rules');
    if (rotate || mirror >= 0 || attempt >= 4 || !mirrored()) break;
    for (const at of order) assigned[at] = -1;
  }

  const layers = assigned.map(mask => [mask]);
  for (const index of order) {
    layers[index] = chooseLayers(index, cells, assigned, layers);
    // Preserve the existing seed stream for the style rolls.
    if (countBits(assigned[index]) >= 4) rnd();
  }
  const tiles = cells.flatMap((cell, index) => {
    if (!footprint.inside(cell.q, cell.r)) return [];
    const name = maskName(assigned[index]);
    return [{
      q: cell.q,
      r: cell.r,
      name,
      layers: layers[index].map(maskName),
      ...slot(cell.q, cell.r),
    }];
  });
  if (!interweavePieces(tiles)) {
    // Keep the layout and rebuild its junctions with physical connectivity.
    assigned.forEach((mask, i) => { layers[i] = [mask]; });
    for (const index of order) layers[index] = chooseLayers(index, cells, assigned, layers, false);
    const byCell = new Map(cells.map((cell, index) => [`${cell.q},${cell.r}`, layers[index]]));
    for (const tile of tiles) tile.layers = byCell.get(`${tile.q},${tile.r}`)!.map(maskName);
  }
  extendCrossingPieces(tiles);
  // Count projected rods against the full board.
  const rods = tiles.reduce((total, tile) => total + countBits(Number.parseInt(tile.name, 2)), 0) / 2;
  const fill = rods / (3 * RINGS * (3 * RINGS + 1));
  const density = fill < 16 / 42 ? 'Sparse' : fill < 2 / 3 ? 'Medium' : 'Dense';
  return { footprint: footprint.name, density, tiles };
}

export type Point = { x: number; y: number };

export type Measure = {
  cells: number;
  loops: number;
  paradoxes: number;
  topology: string;
  symmetry: string;
  /** Cell centers around each loop that fails to close, in walking order. */
  broken: Point[][];
  /** Step at which each tile appears in the build, or -1 for an empty tile. */
  order: number[];
};

// Same beams on every mirror cell, or on every cell turned by 120 or 60 degrees.
function symmetryOf(tiles: Tile[], mask: number[], index: Map<string, number>): string {
  const holds = (map: (q: number, r: number) => [number, number], side: (m: number) => number) =>
    tiles.every((tile, i) => {
      const [q, r] = map(tile.q, tile.r);
      const j = index.get(`${q},${r}`);
      return j !== undefined && mask[j] === side(mask[i]);
    });
  if (holds((q, r) => turn(q, r, 1), (m) => turnMask(m, 1))) return 'Sixfold';
  if (holds((q, r) => turn(q, r, 2), (m) => turnMask(m, 2))) return 'Threefold';
  for (let k = 0; k < 6; k++) {
    if (holds((q, r) => mirrorCell(q, r, k), (m) => mirrorMask(m, k))) return 'Mirror';
  }
  return 'None';
}

// Breadth-first from the topmost joint. Loops close where two fronts meet,
// so the beam that completes a loop tends to land late.
function buildOrder(tiles: Tile[], mask: number[], neighbor: (i: number, side: number) => number): number[] {
  const order = tiles.map(() => -1);
  let start = -1;
  for (let i = 0; i < tiles.length; i++) {
    if (!mask[i]) continue;
    if (start < 0 || tiles[i].y < tiles[start].y || (tiles[i].y === tiles[start].y && tiles[i].x < tiles[start].x)) start = i;
  }
  if (start < 0) return order;
  let step = 0;
  order[start] = step++;
  const queue = [start];
  while (queue.length) {
    const i = queue.shift() as number;
    for (let side = 0; side < 6; side++) {
      if (!bit(mask[i], side)) continue;
      const j = neighbor(i, side);
      if (j < 0 || order[j] >= 0) continue;
      order[j] = step++;
      queue.push(j);
    }
  }
  return order;
}

// Every enclosed opening in the frame is bounded by a loop of beams. Walking a
// loop in 3D lands back at the start, or off by a whole number of steps along
// the view ray (1, -1, 1). A loop that lands off the start is a paradox.
//
// Topology names the whole frame, never a part of it:
// - Penrose: one loop with three corners.
// - Loop: one loop with more corners.
// - Figure-8: two loops that meet at one joint.
// - Spectacles: two loops joined by a bar.
// - Chain: three or more loops, none sharing a beam.
// - Theta: two loops sharing a beam.
// - Lattice: three or more loops, some sharing beams.
export function beamPieces(tiles: Tile[]): Map<Tile, Map<string, number>> {
  if (tiles.some(tile => tile.layerPieces)) {
    return new Map(tiles.filter(tile => tile.layerPieces).map(tile => [
      tile, new Map(tile.layers.map((mask, layer) => [mask, tile.layerPieces![layer]])),
    ]));
  }
  const cells = new Map(tiles.map(tile => [`${tile.q},${tile.r}`, tile]));
  const layers = new Map<Tile, Map<string, number>>();
  let pieces = 0;
  for (const tile of tiles) {
    for (const mask of tile.layers) {
      if (!mask.includes('1') || layers.get(tile)?.has(mask)) continue;
      const piece = pieces++;
      const queue = [{ tile, mask }];
      for (const { tile: cell, mask: arms } of queue) {
        let seen = layers.get(cell);
        if (!seen) layers.set(cell, seen = new Map());
        if (seen.has(arms)) continue;
        seen.set(arms, piece);
        for (const [side, [dq, dr]] of NEIGHBORS.entries()) {
          if (arms[side] !== '1') continue;
          const next = cells.get(`${cell.q + dq},${cell.r + dr}`);
          const other = next?.layers.find(layer => layer[(side + 3) % 6] === '1');
          if (next && other && !layers.get(next)?.has(other)) queue.push({ tile: next, mask: other });
        }
      }
    }
  }
  return layers;
}

function extendCrossingPieces(tiles: Tile[]) {
  const pieces = beamPieces(tiles);
  if (new Set([...pieces.values()].flatMap(layers => [...layers.values()])).size < 2) return;

  const cells = new Map(tiles.map(tile => [`${tile.q},${tile.r}`, tile]));
  const candidates: Array<{ from: Tile; to: Tile; side: number; a: number; b: number; shared: boolean; stacked: boolean }> = [];
  for (const [from, layers] of pieces) {
    NEIGHBORS.slice(0, 3).forEach(([dq, dr], side) => {
      const to = cells.get(`${from.q + dq},${from.r + dr}`);
      if (!to) return;
      const otherLayers = pieces.get(to);
      if (!otherLayers) return;
      const opposite = side + 3;
      for (const [mask, piece] of layers) {
        if (mask[side] === '1') continue;
        const a = from.layers.indexOf(mask);
        const b = to.layers.findIndex(other => otherLayers.get(other) === piece
          && other[opposite] === '0');
        if (b < 0) continue;
        const shared = from.name[side] === '1';
        const stacked = !shared && a === 0 && b === 0 && from.layers.length === 2 && to.layers.length === 2
          && layers.get(from.layers[1]) === otherLayers.get(to.layers[1]);
        if (shared) {
          const ownerA = from.layers.findIndex(other => other[side] === '1');
          const ownerB = to.layers.findIndex(other => other[opposite] === '1');
          // An overlapping rod must keep the same depth order at both ends.
          if ((a > ownerA) !== (b > ownerB)) continue;
        }
        candidates.push({ from, to, side, a, b, shared, stacked });
      }
    });
  }
  if (!candidates.length) return;
  for (const [tile, layers] of pieces) tile.layerPieces = tile.layers.map(mask => layers.get(mask)!);

  const open = (tile: Tile, layer: number, side: number) => {
    const flag = 1 << (5 - side);
    tile.layers[layer] = maskName(Number.parseInt(tile.layers[layer], 2) | flag);
    tile.name = maskName(Number.parseInt(tile.name, 2) | flag);
  };
  let hash = hashHiveLayout(tiles);
  for (let added = 0; added < 2 && candidates.length; added++) {
    hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
    const overlapping = candidates.filter(candidate => candidate.shared || candidate.stacked);
    const options = overlapping.length ? overlapping : candidates;
    const { from, to, side, a, b, stacked } = options[hash % options.length];
    open(from, a, side);
    open(to, b, side + 3);
    if (stacked) {
      open(from, 1, side);
      open(to, 1, side + 3);
    }
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = candidates[i];
      if (candidate.from === from || candidate.from === to || candidate.to === from || candidate.to === to) {
        candidates.splice(i, 1);
      }
    }
  }
}

export function countPieces(tiles: Tile[]): number {
  return new Set([...beamPieces(tiles).values()].flatMap(layers => [...layers.values()])).size;
}

function interweavePieces(tiles: Tile[]): boolean {
  const pieces = beamPieces(tiles);
  const sizes: number[] = [];
  const crossings: Tile[][][] = [];
  for (const [tile, layers] of pieces) {
    for (const [mask, piece] of layers) {
      sizes[piece] = (sizes[piece] ?? 0) + countBits(Number.parseInt(mask, 2));
    }
    if (tile.layers.length !== 2) continue;
    const [back, front] = tile.layers;
    const a = layers.get(back)!;
    const b = layers.get(front)!;
    if (a === b) continue;
    const arms = [...back].flatMap((bit, side) => bit === '1' ? [a] : front[side] === '1' ? [b] : []);
    if (arms.filter((piece, i) => piece !== arms[(i + 1) % arms.length]).length < 4) continue;
    const byFront = crossings[a] ??= [];
    (byFront[b] ??= []).push(tile);
  }
  if (sizes.length < 2) return true;
  if (Math.min(...sizes) < Math.max(...sizes) * 0.30) return false;
  const linked = new Set([0]);
  const flips = new Set<Tile>();
  for (const piece of linked) {
    for (let other = 0; other < sizes.length; other++) {
      if (linked.has(other)) continue;
      const behind = crossings[piece]?.[other] ?? [];
      const ahead = crossings[other]?.[piece] ?? [];
      if (behind.length + ahead.length < 2) continue;
      if (!behind.length || !ahead.length) {
        const sameOrder = behind.length ? behind : ahead;
        flips.add(sameOrder[sameOrder.length - 1]);
      }
      linked.add(other);
    }
  }
  if (linked.size !== sizes.length) return false;
  for (const tile of flips) tile.layers.reverse();
  return true;
}

export function measureHive(tiles: Tile[]): Measure {
  const index = new Map(tiles.map((tile, i) => [`${tile.q},${tile.r}`, i]));
  const mask = tiles.map((tile) => Number.parseInt(tile.name, 2));
  const neighbor = (i: number, side: number): number => {
    const [dq, dr] = NEIGHBORS[side];
    return index.get(`${tiles[i].q + dq},${tiles[i].r + dr}`) ?? -1;
  };

  const placed: Array<[number, number, number] | null> = tiles.map(() => null);
  for (let start = 0; start < tiles.length; start++) {
    if (!mask[start] || placed[start]) continue;
    placed[start] = [0, 0, 0];
    const stack = [start];
    while (stack.length) {
      const i = stack.pop() as number;
      for (let side = 0; side < 6; side++) {
        if (!bit(mask[i], side)) continue;
        const j = neighbor(i, side);
        if (j < 0 || placed[j]) continue;
        const next = [...(placed[i] as [number, number, number])] as [number, number, number];
        next[AXIS[side]] += STEP[side];
        placed[j] = next;
        stack.push(j);
      }
    }
  }

  const twist = (i: number, side: number, j: number): number => {
    const from = placed[i] as [number, number, number];
    const to = placed[j] as [number, number, number];
    const step = [0, 0, 0];
    step[AXIS[side]] = STEP[side];
    return from[0] + step[0] - to[0];
  };

  const center = (i: number): Point => ({ x: tiles[i].x + TILE_W / 2, y: tiles[i].y + TILE_H / 2 });
  const faceOf = new Map<number, number>();
  const bounded: boolean[] = [];
  const broken: Point[][] = [];
  let loops = 0;
  let paradoxes = 0;
  for (let i = 0; i < tiles.length; i++) {
    for (let side = 0; side < 6; side++) {
      if (!bit(mask[i], side) || faceOf.has(i * 6 + side)) continue;
      const face = bounded.length;
      const path: Point[] = [];
      let at = i;
      let dir = side;
      let winding = 0;
      let area = 0;
      do {
        faceOf.set(at * 6 + dir, face);
        path.push(center(at));
        const next = neighbor(at, dir);
        winding += twist(at, dir, next);
        area += tiles[at].x * tiles[next].y - tiles[next].x * tiles[at].y;
        const back = (dir + 3) % 6;
        let step = 1;
        while (!bit(mask[next], (back + step) % 6)) step++;
        at = next;
        dir = (back + step) % 6;
      } while (at !== i || dir !== side);
      const inside = area < -1e-6;
      bounded.push(inside);
      if (!inside) continue;
      loops++;
      if (winding !== 0) {
        paradoxes++;
        broken.push(path);
      }
    }
  }

  let shared = false;
  let bar = false;
  let corners = 0;
  for (let i = 0; i < tiles.length; i++) {
    const sides: number[] = [];
    for (let side = 0; side < 6; side++) {
      if (!bit(mask[i], side)) continue;
      sides.push(side);
      const j = neighbor(i, side);
      const left = faceOf.get(i * 6 + side) as number;
      const right = faceOf.get(j * 6 + ((side + 3) % 6)) as number;
      if (left === right) bar = true;
      else if (bounded[left] && bounded[right]) shared = true;
    }
    if (sides.length === 2 && sides[1] - sides[0] !== 3) corners++;
  }

  let topology = 'Lattice';
  if (loops === 1) topology = corners === 3 ? 'Penrose' : 'Loop';
  else if (!shared) topology = loops === 2 ? (bar ? 'Spectacles' : 'Figure-8') : 'Chain';
  else if (loops === 2) topology = 'Theta';

  return {
    cells: mask.filter(Boolean).length,
    loops,
    paradoxes,
    topology,
    symmetry: symmetryOf(tiles, mask, index),
    broken,
    order: buildOrder(tiles, mask, neighbor),
  };
}

function countBits(value: number): number {
  let count = 0;
  while (value) {
    count += value & 1;
    value >>= 1;
  }
  return count;
}
