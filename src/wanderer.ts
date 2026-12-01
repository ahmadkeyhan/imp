import { hashHiveLayout, NEIGHBORS, type Tile } from './hive.ts';

const SIDE_TURN = 2 * Math.PI / 3;
const CHARACTER_SHARE = 0.08;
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

function pickWanderer(tiles: Tile[]) {
  // Hash the layout so the trait is consistent in the live view and stills.
  let hash = hashHiveLayout(tiles);

  const byCell = new Map(tiles.map((tile) => [`${tile.q},${tile.r}`, tile]));
  const seats = tiles.flatMap(({ q, r, name }, index) => POSES.flatMap((pose) => {
    if (name[pose.arm] !== '1' || name[pose.normal] === '1') return [];
    const [dq, dr] = NEIGHBORS[pose.arm];
    const end = byCell.get(`${q + dq},${r + dr}`);
    // The sprite and its shadow need the face clear at both beam joints.
    return end?.name[pose.normal] === '1' ? [] : [{ index, ...pose }];
  }));
  if (!seats.length) return;

  hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
  return seats[hash % seats.length];
}

function pickGazer(tiles: Tile[], hash: number) {


  const byCell = new Map(tiles.map((tile, index) => [`${tile.q},${tile.r}`, index]));
  const seats = tiles.flatMap(({ q, r, name }, index) => POSES.slice(0, 2).flatMap((pose) => {
    const { arm, normal } = pose;
    const flank = arm === 3 ? 5 : 3;
    if (name[arm] !== '1' || name[normal] === '1' || name[flank] === '1') return [];
    const [dq, dr] = NEIGHBORS[arm];
    const endIndex = byCell.get(`${q + dq},${r + dr}`);
    if (endIndex === undefined) return [];
    const end = tiles[endIndex].name;
    if (end[normal] === '1' || end[flank] === '1') return [];
    return [{ index, ...pose, flank }];
  }));
  return seats.length ? seats[(hash >>> 8) % seats.length] : undefined;
}

export function pickCharacter(tiles: Tile[]) {
  const hash = Math.imul(hashHiveLayout(tiles) ^ 0x9e3779b9, 2654435761) >>> 0;
  const roll = hash / 0x100000000;
  if (roll >= 2 * CHARACTER_SHARE) return;
  if (roll < CHARACTER_SHARE) {
    const gazer = pickGazer(tiles, hash);
    return gazer ? { ...gazer, name: 'Gazer' as const } : undefined;
  }
  const wanderer = pickWanderer(tiles);
  return wanderer ? { ...wanderer, name: 'Wanderer' as const } : undefined;
}
