export type Palette = {
  name: string;
  weight: number;
  finish?: 'iridescent';
  /** Physical face for each color treatment, indexed as top, right, left. */
  faceOrder?: readonly [number, number, number];
  background: string;
  /** Top faces, high in the frame. */
  top: string;
  /** Top faces through the middle, and low in the frame. */
  topMid: string;
  topLow: string;
  /** The soft warm tone beside `right`. */
  blush: string;
  /** Warm side. */
  right: string;
  /** Cool side, toward the top of the frame. */
  left: string;
  /** Cool side, toward the bottom. */
  low: string;
  /** Lower accent. */
  deep: string;
  /** Tint where the face turns from the light. */
  shade: string;
  /** Silhouette against the background. */
  outer: string;
  /** Ridge where two lit faces fold away from each other. */
  outward: string;
  grid: string;
  /** Line drawing under the structure. */
  mark: string;
};

export const PALETTES: Palette[] = [
  {
    name: 'Peach',
    weight: 18,
    background: '#f8ba8c',
    top: '#fff4c2',
    topMid: '#ffd08c',
    topLow: '#bce1bd',
    right: '#d8876b',
    blush: '#ebad87',
    left: '#508a97',
    low: '#9bcfc2',
    deep: '#64aaa1',
    shade: '#9a8495',
    outer: '#c48b84',
    outward: '#fff6ee',
    grid: '#e7b396',
    mark: '#b98a86',
  },
  {
    name: 'Rose',
    weight: 18,
    background: '#f3b2b6',
    top: '#fff1db',
    topMid: '#fabfc4',
    topLow: '#d9bfe8',
    right: '#cb7997',
    blush: '#e7a0b0',
    left: '#697eb8',
    low: '#a8c4e4',
    deep: '#7fb7cf',
    shade: '#a089b1',
    outer: '#c48a98',
    outward: '#fff4f2',
    grid: '#e4b8b4',
    mark: '#b48490',
  },
  {
    name: 'Mist',
    weight: 18,
    background: '#b7c5c6',
    top: '#e8d6c5',
    topMid: '#d5dcd5',
    topLow: '#bcdad7',
    right: '#edb08c',
    blush: '#d5beb1',
    left: '#7498aa',
    low: '#9acdd0',
    deep: '#668597',
    shade: '#788799',
    outer: '#8fa5ac',
    outward: '#f6f5ee',
    grid: '#b2c7c8',
    mark: '#839ba5',
  },
  {
    name: 'Citron',
    weight: 18,
    background: '#dce396',
    top: '#fff8c2',
    topMid: '#e9ef8c',
    topLow: '#b6e9b1',
    right: '#b5a05b',
    blush: '#d8cb83',
    left: '#548872',
    low: '#96c6ab',
    deep: '#5ca58e',
    shade: '#7e8b75',
    outer: '#8b9c5c',
    outward: '#fafbd1',
    grid: '#bfc779',
    mark: '#6c8051',
  },
  {
    name: 'Iris',
    weight: 18,
    background: '#c8bce8',
    top: '#f9ebff',
    topMid: '#dfbaf5',
    topLow: '#b6ccfc',
    right: '#a076ae',
    blush: '#cda8d4',
    left: '#656fa6',
    low: '#a0b6de',
    deep: '#8584ba',
    shade: '#81759f',
    outer: '#9583b3',
    outward: '#f7efff',
    grid: '#b3a4d1',
    mark: '#80699e',
  },
  {
    name: 'Midnight',
    // Not rolled by weight: see MIDNIGHT_SHARE.
    weight: 0,
    finish: 'iridescent',
    background: '#08080d',
    top: '#ffe6ad',
    topMid: '#f0a975',
    topLow: '#a9f4eb',
    right: '#bc537a',
    blush: '#f18e92',
    left: '#5541aa',
    low: '#45cfc6',
    deep: '#365bb5',
    shade: '#332356',
    outer: '#302045',
    outward: '#fff4cf',
    grid: '#35294d',
    mark: '#b58fbc',
  },
];

export const CORNERS = [
  { name: 'Sharp' as const, weight: 75 },
  { name: 'Round' as const, weight: 25 },
];

export type Corners = (typeof CORNERS)[number]['name'];
export type VoidCount = 0 | 1 | 2;

export type Style = {
  palette: Palette;
  viewFromBelow: boolean;
  /** Elbows only. Joints of three or more stay sharp boxes. */
  corners: Corners;
  void: VoidCount;
};

function pick<T extends { weight: number }>(items: T[], rnd: () => number): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = rnd() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

// Midnight takes this part from the end of each other palette's range, so a seed
// that does not turn Midnight keeps the palette it had before.
const MIDNIGHT_SHARE = 0.10;
const midnight = PALETTES.find((p) => p.name === 'Midnight')!;
const FACE_ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

function pickPalette(rnd: () => number): Palette {
  const total = PALETTES.reduce((sum, item) => sum + item.weight, 0);
  let roll = rnd() * total;
  for (const item of PALETTES) {
    if (roll < item.weight) return roll < item.weight * (1 - MIDNIGHT_SHARE) ? item : midnight;
    roll -= item.weight;
  }
  return midnight;
}

// Rolled after the structure, from the same generator.
export function pickStyle(rnd: () => number): Style {
  const palette = pickPalette(rnd);
  const corners = pick(CORNERS, rnd).name;
  const roll = rnd();
  const faceOrder = FACE_ORDERS[Math.floor(rnd() * FACE_ORDERS.length)];
  const viewFromBelow = rnd() < 0.5;
  return { palette: { ...palette, faceOrder }, viewFromBelow, corners, void: roll < 0.2 ? 1 : roll < 0.26 ? 2 : 0 };
}
