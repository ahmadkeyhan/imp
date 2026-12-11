import { Color, DataTexture, LinearFilter, RGBAFormat, SRGBColorSpace, Vector2, Vector3 } from 'three';

// Imp's WebGL adaptation of Propagande's Codrops Ink Shader pipeline.
// https://tympanus.net/codrops/2026/12/03/procedural-organic-texture/
const MAX_POINTS = 8;
const RAMP_SIZE = 1024;
const FACE_LIGHTNESS = [0, -0.08, 0.10, -0.16];
const DARK_FACE_LIGHTNESS = [0, -0.12, 0.13, -0.24];
const TURN = Math.PI * 2;
const INK_DRIFT_RATE = 4.5;

const HARMONIES = [
  { name: 'Monochrome', weight: 42, rarityPoints: 0, hues: [0] },
  { name: 'Analogous', weight: 32, rarityPoints: 0, hues: [0, -0.09, 0.12] },
  { name: 'Complementary', weight: 18, rarityPoints: 1, hues: [0, 0.5] },
  { name: 'Triadic', weight: 8, rarityPoints: 4, hues: [0, 1 / 3, 2 / 3] },
] as const;
const HARMONY_WEIGHT = HARMONIES.reduce((sum, harmony) => sum + harmony.weight, 0);

type Point = { x: number; y: number; drift: number; phase: number; speed: number };
type Stop = { at: number; rgb: Color };
type Voronoi = { warp: number; frequency: number; band: number; offset: number; pools: boolean };
type Stroke = {
  period: number;
  slant: number;
  profile: number;
  softness: number;
  curve: number;
  crossProfile: number;
  crossStrength: number;
  breakup: number;
};

export type Ink = {
  name: (typeof HARMONIES)[number]['name'];
  rarityPoints: number;
  background: string;
  highlight: string;
  shade: string;
  points: Point[];
  stops: Stop[];
  voronoi: Voronoi;
  stroke: Stroke;
  grainSeed: number;
};

function seededStage(seed: number) {
  let state = Math.floor(seed * 0x100000000);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let bits = Math.imul(state ^ (state >>> 15), state | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 0x100000000;
  };
}

function between(rnd: () => number, low: number, high: number) {
  return low + (high - low) * rnd();
}

export function faceInkPlacements(ink: Ink, count: number): Vector3[] {
  const rnd = seededStage(ink.grainSeed / 256);
  return Array.from({ length: count }, () =>
    new Vector3(between(rnd, -0.36, 0.36), between(rnd, -0.36, 0.36), between(rnd, -0.35, 0.35)),
  );
}

function makePoints(rnd: () => number): Point[] {
  const roll = rnd();
  const count = roll < 0.15 ? 4 : roll < 0.45 ? 5 : roll < 0.77 ? 6 : roll < 0.95 ? 7 : MAX_POINTS;
  const rotation = rnd() * TURN;
  return Array.from({ length: count }, (_, index) => {
    const angle = rotation + (index + between(rnd, -0.3, 0.3)) * TURN / (count - 1);
    const radius = index === 0 ? between(rnd, 0, 0.23) : between(rnd, 0.35, 0.84);
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      drift: index < 3 ? between(rnd, 0.008, 0.026) : 0,
      phase: rnd() * TURN,
      speed: between(rnd, 0.09, 0.21),
    };
  });
}

function pigment(hue: number, saturation: number, lightness: number) {
  return new Color().setHSL(hue, saturation, lightness, SRGBColorSpace);
}

function hex(color: Color) {
  return '#' + color.getHexString();
}

function pickHarmony(unit: number) {
  let roll = unit * HARMONY_WEIGHT;
  for (const harmony of HARMONIES) {
    roll -= harmony.weight;
    if (roll < 0) return harmony;
  }
  return HARMONIES[HARMONIES.length - 1];
}

export function createInk(pointSeed: number, strokeSeed: number, voronoiSeed: number, mapSeed: number): Ink {
  const field = seededStage(voronoiSeed);
  const strokes = seededStage(strokeSeed);
  const ramp = seededStage(mapSeed);
  const harmony = pickHarmony(ramp());
  const hue = ramp();
  const accentHue = hue + (harmony.hues[1] ?? 0.035) + between(ramp, -0.022, 0.022);
  const inkHue = hue + (harmony.hues[2] ?? accentHue - hue + 0.05);
  const paper = pigment(hue, between(ramp, 0.46, 0.64), between(ramp, 0.73, 0.81));
  const accent = pigment(accentHue, between(ramp, 0.35, 0.52), between(ramp, 0.61, 0.70));
  const dark = pigment(inkHue, between(ramp, 0.32, 0.72), between(ramp, 0.045, 0.095));
  // Hold paper and ink at the ends. The accent occupies the narrow fringe between them.
  const stops: Stop[] = [
    { at: 0, rgb: paper },
    { at: between(ramp, 0.18, 0.28), rgb: paper },
    { at: between(ramp, 0.46, 0.55), rgb: accent },
    { at: between(ramp, 0.76, 0.87), rgb: dark },
    { at: 1, rgb: dark },
  ];
  const stroke = {
    period: between(strokes, 4.2, 8.4),
    slant: between(strokes, -0.7, 0.7),
    profile: between(strokes, 1.5, 3.6),
    softness: between(strokes, 0.18, 0.32),
    curve: between(strokes, 0.50, 1.40),
  };
  const grainSeed = between(strokes, 31, 231);
  return {
    name: harmony.name,
    rarityPoints: harmony.rarityPoints,
    background: hex(pigment(hue + 0.05, 0.22, 0.057)),
    highlight: hex(stops[0].rgb),
    shade: hex(dark),
    points: makePoints(seededStage(pointSeed)),
    stops,
    voronoi: {
      warp: between(field, 0.13, 0.26),
      frequency: between(field, 2.1, 3.7),
      band: between(field, 0.17, 0.31),
      offset: between(field, 8, 96),
      pools: field() < 0.25,
    },
    stroke: {
      ...stroke,
      crossProfile: between(strokes, 1.2, 3.4),
      crossStrength: between(strokes, 0.30, 0.85),
      breakup: between(strokes, 0.35, 0.72),
    },
    grainSeed,
  };
}

function createColorMap(ink: Ink) {
  const ramp = new Uint8Array(RAMP_SIZE * FACE_LIGHTNESS.length * 4);
  const color = new Color();
  const hsl = { h: 0, s: 0, l: 0 };
  const accentAt = ink.stops[2].at;
  const darkAt = ink.stops[3].at;
  let stop = 0;
  for (let i = 0; i < RAMP_SIZE; i++) {
    const t = i / (RAMP_SIZE - 1);
    while (stop < ink.stops.length - 2 && t >= ink.stops[stop + 1].at) stop++;
    const from = ink.stops[stop];
    const to = ink.stops[stop + 1];
    color.copy(from.rgb).lerp(to.rgb, (t - from.at) / (to.at - from.at));
    color.getHSL(hsl, SRGBColorSpace);
    const darkMix = Math.min(1, Math.max(0, (t - accentAt) / (darkAt - accentAt)));
    FACE_LIGHTNESS.forEach((lightShift, face) => {
      const shift = lightShift + (DARK_FACE_LIGHTNESS[face] - lightShift) * darkMix;
      const lightness = hsl.l + shift * (shift < 0 ? hsl.l * 2 : 1 - hsl.l);
      color.setHSL(hsl.h, hsl.s, lightness);
      ramp.set([Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255), 255],
        (face * RAMP_SIZE + i) * 4);
    });
  }
  // The existing custom materials write sRGB directly, so the lookup stores sRGB bytes.
  const map = new DataTexture(ramp, RAMP_SIZE, FACE_LIGHTNESS.length, RGBAFormat);
  map.minFilter = LinearFilter;
  map.magFilter = LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function inkForPiece(ink: Ink, piece: number): Ink {
  if (piece === 0) return ink;
  const hsl = { h: 0, s: 0, l: 0 };
  const stops = ink.stops.map(({ at, rgb }) => {
    rgb.getHSL(hsl, SRGBColorSpace);
    return { at, rgb: pigment(hsl.h + piece * 0.381966, hsl.s, hsl.l) };
  });
  return { ...ink, stops, highlight: hex(stops[0].rgb), shade: hex(stops[stops.length - 1].rgb) };
}

export function createInkUniforms(ink: Ink, useColorMap = true) {
  const positions = Array.from({ length: MAX_POINTS }, () => new Vector2());
  const map = useColorMap ? createColorMap(ink) : undefined;
  const inkTime = { value: 0 };
  const setTime = (time: number) => {
    inkTime.value = time * INK_DRIFT_RATE;
    ink.points.forEach(({ x, y, drift, phase, speed }, i) => {
      const t = inkTime.value * speed;
      positions[i].set(
        x + drift * Math.sin(t + phase),
        y + drift * Math.sin(t * 0.73 + phase + 2),
      );
    });
  };
  setTime(0);

  return {
    map,
    setTime,
    uniforms: {
      ...(map && { uInkMap: { value: map } }),
      uInkPoints: { value: positions },
      uInkPointCount: { value: ink.points.length },
      uVoronoi: { value: ink.voronoi },
      uStroke: { value: ink.stroke },
      uGrainSeed: { value: ink.grainSeed },
      uInkTime: inkTime,
    },
  };
}

export const INK_GLSL = `
  struct VoronoiSettings { float warp; float frequency; float band; float offset; bool pools; };
  struct StrokeSettings {
    float period; float slant; float profile; float softness; float curve;
    float crossProfile; float crossStrength; float breakup;
  };

  #ifndef STROKE_PREVIEW
    uniform sampler2D uInkMap;
  #endif
  uniform vec2 uInkPoints[${MAX_POINTS}];
  uniform int uInkPointCount;
  uniform VoronoiSettings uVoronoi;
  uniform StrokeSettings uStroke;
  uniform float uGrainSeed;
  uniform float uInkTime;
  uniform float uInkArtWidth;

  float inkHash(vec2 point) {
    vec3 p = fract(point.xyx * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float inkNoise(vec2 point) {
    vec2 cell = floor(point);
    vec2 f = fract(point);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(inkHash(cell), inkHash(cell + vec2(1, 0)), f.x),
      mix(inkHash(cell + vec2(0, 1)), inkHash(cell + vec2(1, 1)), f.x), f.y);
  }

  float voronoiBand(vec2 point) {
    vec2 nearest = vec2(100.0);
    for (int i = 0; i < ${MAX_POINTS}; i++) {
      if (i >= uInkPointCount) break;
      vec2 offset = point - uInkPoints[i];
      float distanceSquared = dot(offset, offset);
      nearest = vec2(min(nearest.x, distanceSquared), min(nearest.y, max(nearest.x, distanceSquared)));
    }
    float border = sqrt(nearest.y) - sqrt(nearest.x);
    if (uVoronoi.pools) return smoothstep(uVoronoi.band * 0.20, uVoronoi.band, border);
    return 1.0 - smoothstep(0.018, uVoronoi.band, border);
  }

  float inkField(vec2 point) {
    vec2 p = point * uVoronoi.frequency + uVoronoi.offset + vec2(0.018, -0.013) * uInkTime;
    vec2 warp = vec2(inkNoise(p), inkNoise(p + vec2(17.3, -9.1))) - 0.5;
    vec2 bent = point + warp * uVoronoi.warp;
    // Soften the large shapes before adding any fine texture.
    vec2 tap = vec2(uVoronoi.band * 0.12, 0.0);
    float blurred = voronoiBand(bent) * 0.40 + 0.15 * (voronoiBand(bent - tap.xy) + voronoiBand(bent + tap.xy)
                                     + voronoiBand(bent - tap.yx) + voronoiBand(bent + tap.yx));
    return clamp((blurred - 0.035) / 0.93, 0.0, 1.0);
  }

  float hatch(vec2 point) {
    vec2 phase = vec2(point.x + point.y * uStroke.slant,
      (point.y + 0.28 * point.x) * (1.18 + uStroke.curve * point.x)) * (uInkArtWidth / uStroke.period);
    vec2 footprint = fwidth(phase);
    vec2 waves = sin(fract(phase) * 3.14159265);
    vec2 profile = vec2(uStroke.profile, uStroke.crossProfile);
    waves = pow(max(waves, 0.0), profile);
    // Average away strokes narrower than a pixel in thumbnails or at grazing angles.
    waves = mix(waves, inversesqrt(1.0 + 1.55 * profile),
      smoothstep(vec2(0.32), vec2(0.85), footprint));
    return waves.x * mix(1.0, waves.y, uStroke.crossStrength);
  }

  vec3 inkColor(float tone, float row) {
    #ifdef STROKE_PREVIEW
      return vec3(mix(0.94, 0.12, tone)) * (row == 1.0 ? 0.85 : row == 3.0 ? 0.69 : 1.0);
    #else
      float x = (0.5 + tone * ${RAMP_SIZE - 1}.0) / ${RAMP_SIZE}.0;
      return texture2D(uInkMap, vec2(x, (row + 0.5) / ${FACE_LIGHTNESS.length}.0)).rgb;
    #endif
  }

  float printInk(vec2 point) {
    float field = inkField(point);
    vec2 art = point * (uInkArtWidth * 1.35);
    float sampleWidth = max(fwidth(art.x), fwidth(art.y));
    vec2 cell = floor(art + vec2(uGrainSeed, 41.37));
    float hash = inkHash(cell);
    float filtered = smoothstep(1.15, 3.4, sampleWidth);
    float grain = mix(hash, 0.5, filtered);
    float whiteNoise = mix(inkHash(cell + vec2(93.0, -37.0)), 0.5, filtered);
    float hatchMask = smoothstep(0.25, 0.75,
      inkNoise(point * 2.7 + uVoronoi.offset + vec2(0.022, 0.011) * uInkTime));
    float grainMask = smoothstep(0.24, 0.78,
      inkNoise(point * 1.8 + vec2(41.0, uVoronoi.offset) + vec2(-0.014, 0.031) * uInkTime));

    // Ink depth fills the stroke profiles. Multiplicative noise breaks up
    // their shoulders while leaving the low threshold at each core intact.
    float depth = clamp(field * 1.12 + 0.17 * hatchMask - 0.13 - 0.14 * grain, 0.0, 1.0);
    float threshold = hatch(point) * mix(0.80 - uStroke.breakup, 1.02, whiteNoise);
    float engraved = smoothstep(threshold, threshold + uStroke.softness, depth);
    float hatchCoverage = mix(field, engraved, hatchMask * 0.82);

    // Paper grain is a separate exposure to the field. The same grain signal
    // dithers the transition between the two layers.
    float lifted = clamp(field + (grainMask - 0.4) * 0.24, 0.0, 1.0);
    float stipple = smoothstep(0.13, 0.94, lifted * mix(0.29, 1.69, grain));
    float grainCoverage = mix(field, stipple, 0.62 + 0.36 * grainMask);
    float grainWeight = clamp(0.14 + 0.58 * grainMask + 0.22 * field + (grain - 0.5) * 0.24, 0.0, 1.0);
    return mix(hatchCoverage, grainCoverage, grainWeight);
  }
`;
