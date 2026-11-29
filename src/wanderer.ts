import { NEIGHBORS, type Tile } from './hive.ts';

const SIDE_TURN = 2 * Math.PI / 3;
const COUNT_WEIGHTS = [70, 20, 10] as const;
// Beam digits also identify the outward face normals. Each cast shadow
// follows the selected arm away from the joint.
const POSES = [
  { arm: 3, normal: 1, rotation: 0, mirrored: false }, // Top, left
  { arm: 5, normal: 1, rotation: 0, mirrored: true }, // Top, right
  { arm: 1, normal: 5, rotation: -SIDE_TURN, mirrored: false }, // Left face, down
  { arm: 3, normal: 5, rotation: -SIDE_TURN, mirrored: true }, // Left face, up
  { arm: 5, normal: 3, rotation: SIDE_TURN, mirrored: false }, // Right face, up
  { arm: 1, normal: 3, rotation: SIDE_TURN, mirrored: true }, // Right face, down
] as const;

export function pickWanderers(tiles: Tile[]) {
  // Hash the layout so the trait is consistent in the live view and stills.
  let hash = 2166136261;
  for (const { q, r, name } of tiles) {
    hash = Math.imul(hash ^ (q + 2), 16777619);
    hash = Math.imul(hash ^ (r + 2), 16777619);
    hash = Math.imul(hash ^ Number.parseInt(name, 2), 16777619);
  }
  hash >>>= 0;
  const [none, one, two] = COUNT_WEIGHTS;
  const roll = hash % (none + one + two);
  const count = roll < none ? 0 : roll < none + one ? 1 : 2;
  if (count === 0) return [];

  const byCell = new Map(tiles.map((tile) => [`${tile.q},${tile.r}`, tile]));
  const seats = tiles.flatMap(({ q, r, name }, index) => POSES.flatMap((pose) => {
    if (name[pose.arm] !== '1' || name[pose.normal] === '1') return [];
    const [dq, dr] = NEIGHBORS[pose.arm];
    const end = byCell.get(`${q + dq},${r + dr}`);
    // The sprite and its shadow need the face clear at both beam joints.
    return end?.name[pose.normal] === '1' ? [] : [{ index, ...pose }];
  }));
  if (!seats.length) return [];

  // The baked shadow follows the arm, so a pair needs the same arm direction.
  const pairedSeats = count === 2
    ? seats.filter((seat) => seats.some(({ arm, index }) => arm === seat.arm && index !== seat.index))
    : [];
  const firstSeats = pairedSeats.length ? pairedSeats : seats;
  hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
  const first = firstSeats[hash % firstSeats.length];
  if (!pairedSeats.length) return [first];

  const secondSeats = pairedSeats.filter(({ arm, index }) => arm === first.arm && index !== first.index);
  hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
  return [first, secondSeats[hash % secondSeats.length]];
}
