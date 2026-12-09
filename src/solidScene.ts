import {
  BoxGeometry,
  BackSide,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LineDashedMaterial,
  LineSegments,
  Mesh,
  Plane,
  Quaternion,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  SRGBColorSpace,
} from 'three';
import { ART_H, ART_W, TILE_H, TILE_W, measureHive } from './hive.ts';
import type { Tile } from './hive.ts';
import { INK_GLSL, createInkUniforms, faceInkPlacements } from './ink.ts';
import type { Ink } from './ink.ts';
import previewUnwrap from './previewUnwrap.json';
import { DOWN, PX, RIGHT, VIEW, makeSolidCamera, screenToWorld } from './solidView.ts';

// The first joint pops this long after the page is ready.
const START_S = 0.3;
const REACH = 6;
const EXT = REACH + 3;
const BLEED = 0.45;

export const REST_ANGLE = 1e-4;

const NEIGHBORS = [
  [-1, 0],
  [0, -1],
  [1, -1],
  [1, 0],
  [0, 1],
  [-1, 1],
];

const EDGE_DIGIT = [0, 5, 4, 3, 2, 1];

const RODS: Array<{ axis: 0 | 1 | 2; sign: number }> = [
  { axis: 0, sign: -1 },
  { axis: 1, sign: -1 },
  { axis: 2, sign: -1 },
  { axis: 0, sign: 1 },
  { axis: 1, sign: 1 },
  { axis: 2, sign: 1 },
];

function hexCorners(): Array<[number, number]> {
  const radius = TILE_W / 2;
  const apothem = TILE_H / 2;
  return [
    [-radius / 2, -apothem],
    [-radius, 0],
    [-radius / 2, apothem],
    [radius / 2, apothem],
    [radius, 0],
    [radius / 2, -apothem],
  ];
}

// Round corner: inner radius is the outer radius minus the beam width.
const BEAM = 3.4;
const HUB = BEAM / 2;
const OUTER = BEAM + 0;
// The dashed hex board under the beams. 0 hides it.
const GRID = 0;
const INNER = OUTER - BEAM;
const BEND = (OUTER + INNER) / 2;
const BEND_STEPS = 8;

const DIR = RODS.map(({ axis, sign }) => {
  const v = new Vector3();
  v.setComponent(axis, sign);
  return v;
});

// The cut plane contains VIEW, so the two faces project to the same line
// even when their joints land at different depths.
const CUT_NORMAL = DIR.map((arm) => arm.clone().addScaledVector(VIEW, -arm.dot(VIEW)).normalize());

type ProfilePoint = { a: number; b: number; na: number; nb: number };
type SweepFrame = { p: Vector3; n: Vector3; b: Vector3 };
type Bucket = { pos: number[]; nrm: number[]; section: number[]; idx: number[] };

// Sharp square. Each corner is two vertices so the edge stays a hard crease.
function beamProfile(): ProfilePoint[] {
  const h = BEAM / 2;
  const sides: Array<[number, number, number, number]> = [
    [h, h, 1, 0],
    [h, -h, 1, 0],
    [h, -h, 0, -1],
    [-h, -h, 0, -1],
    [-h, -h, -1, 0],
    [-h, h, -1, 0],
    [-h, h, 0, 1],
    [h, h, 0, 1],
  ];
  return sides.map(([a, b, na, nb]) => ({ a, b, na, nb }));
}

function axesFor(u: Vector3): { n: Vector3; b: Vector3 } {
  const helper = Math.abs(u.y) > 0.5 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const b = new Vector3().crossVectors(u, helper).normalize();
  const n = new Vector3().crossVectors(b, u).normalize();
  return { n, b };
}

function addVert(bucket: Bucket, p: Vector3, normal: Vector3, s: number, t: number, cap = false): number {
  const index = bucket.pos.length / 3;
  bucket.pos.push(p.x, p.y, p.z);
  bucket.nrm.push(normal.x, normal.y, normal.z);
  bucket.section.push(s, t, cap ? 2 : 1);
  return index;
}

function triOut(bucket: Bucket, ia: number, ib: number, ic: number, out: Vector3) {
  const ax = bucket.pos[ib * 3] - bucket.pos[ia * 3];
  const ay = bucket.pos[ib * 3 + 1] - bucket.pos[ia * 3 + 1];
  const az = bucket.pos[ib * 3 + 2] - bucket.pos[ia * 3 + 2];
  const bx = bucket.pos[ic * 3] - bucket.pos[ia * 3];
  const by = bucket.pos[ic * 3 + 1] - bucket.pos[ia * 3 + 1];
  const bz = bucket.pos[ic * 3 + 2] - bucket.pos[ia * 3 + 2];
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  if (nx * out.x + ny * out.y + nz * out.z < 0) bucket.idx.push(ia, ic, ib);
  else bucket.idx.push(ia, ib, ic);
}

function appendSweep(bucket: Bucket, prof: ProfilePoint[], frames: SweepFrame[], endNormal?: Vector3) {
  const rings: number[][] = [];
  for (const frame of frames) {
    const ring: number[] = [];
    const cut = frame === frames[frames.length - 1] ? endNormal : undefined;
    const axis = cut && new Vector3().crossVectors(frame.n, frame.b);
    for (const pt of prof) {
      const p = frame.p.clone().addScaledVector(frame.n, pt.a).addScaledVector(frame.b, pt.b);
      if (cut && axis) p.addScaledVector(axis, (cut.dot(frame.p) - cut.dot(p)) / cut.dot(axis));
      const normal = frame.n.clone().multiplyScalar(pt.na).addScaledVector(frame.b, pt.nb).normalize();
      ring.push(addVert(bucket, p, normal, (pt.na === 0 ? pt.a : pt.b) / HUB, 0));
    }
    rings.push(ring);
  }
  const count = prof.length;
  for (let i = 0; i < frames.length - 1; i++) {
    for (let j = 0; j < count; j++) {
      const j1 = (j + 1) % count;
      const out = new Vector3().fromArray(bucket.nrm, rings[i][j] * 3);
      triOut(bucket, rings[i][j], rings[i][j1], rings[i + 1][j], out);
      triOut(bucket, rings[i][j1], rings[i + 1][j1], rings[i + 1][j], out);
    }
  }
  if (!endNormal) return;
  const last = frames[frames.length - 1];
  const center = addVert(bucket, last.p, endNormal, 0, 0, true);
  const rim = rings[rings.length - 1].map((vi, i) => {
    const p = new Vector3().fromArray(bucket.pos, vi * 3);
    return addVert(bucket, p, endNormal, prof[i].a / HUB, prof[i].b / HUB, true);
  });
  for (let j = 0; j < count; j++) triOut(bucket, center, rim[j], rim[(j + 1) % count], endNormal);
}

function appendElbow(bucket: Bucket, prof: ProfilePoint[], u: Vector3, v: Vector3) {
  const binormal = new Vector3().crossVectors(u, v).normalize();
  const center = new Vector3().addScaledVector(u, BEND).addScaledVector(v, BEND);
  const frames: SweepFrame[] = [];
  for (let step = 0; step <= BEND_STEPS; step++) {
    const t = (Math.PI / 2) * (step / BEND_STEPS);
    const radial = u.clone().multiplyScalar(-Math.sin(t)).addScaledVector(v, -Math.cos(t));
    const tangent = v.clone().multiplyScalar(Math.sin(t)).addScaledVector(u, -Math.cos(t));
    frames.push({
      p: center.clone().addScaledVector(radial, BEND),
      n: new Vector3().crossVectors(binormal, tangent).normalize(),
      b: binormal.clone(),
    });
  }
  appendSweep(bucket, prof, frames);
}

// Two perpendicular arms. Straights and joints of three or more stay a sharp miter.
function elbowArms(open: boolean[]): [number, number] | null {
  const arms: number[] = [];
  for (let i = 0; i < 6; i++) if (open[i]) arms.push(i);
  if (arms.length !== 2 || RODS[arms[0]].axis === RODS[arms[1]].axis) return null;
  return [arms[0], arms[1]];
}

function buildElbow(arms: [number, number]): BufferGeometry {
  const prof = beamProfile();
  const bucket: Bucket = { pos: [], nrm: [], section: [], idx: [] };
  for (const i of arms) {
    const u = DIR[i];
    const { n, b } = axesFor(u);
    const frame = (reach: number) => ({ p: u.clone().multiplyScalar(reach), n, b });

    appendSweep(bucket, prof, [frame(BEND), frame(REACH)], CUT_NORMAL[i]);
  }
  appendElbow(bucket, prof, DIR[arms[0]], DIR[arms[1]]);
  return sweepGeometry(bucket);
}

function buildCutRod(side: number): BufferGeometry {
  const axis = DIR[side];
  const { n, b } = axesFor(axis);
  const bucket: Bucket = { pos: [], nrm: [], section: [], idx: [] };
  appendSweep(bucket, beamProfile(), [
    { p: axis.clone().multiplyScalar(HUB), n, b },
    { p: axis.clone().multiplyScalar(REACH), n, b },
  ], CUT_NORMAL[side]);
  return sweepGeometry(bucket);
}

function sweepGeometry(bucket: Bucket): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(bucket.pos, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(bucket.nrm, 3));
  geo.setAttribute('beamSection', new Float32BufferAttribute(bucket.section, 3));
  geo.setIndex(bucket.idx);
  geo.computeBoundingSphere();
  return geo;
}

function placeRod(mesh: Mesh, axis: 0 | 1 | 2, sign: number) {
  const center = (sign * (BEAM / 2 + EXT)) / 2;
  mesh.rotation.set(0, 0, 0);
  mesh.position.set(0, 0, 0);
  if (axis === 0) mesh.position.x = center;
  else if (axis === 1) {
    mesh.rotation.z = Math.PI / 2;
    mesh.position.y = center;
  } else {
    mesh.rotation.y = -Math.PI / 2;
    mesh.position.z = center;
  }
}

function clipPlanes(cx: number, cy: number, corners: Array<[number, number]>, bleed = BLEED): Plane[] {
  return corners.map((corner, edge) => {
    const next = corners[(edge + 1) % 6];
    const mx = (corner[0] + next[0]) / 2;
    const my = (corner[1] + next[1]) / 2;
    const len = Math.hypot(mx, my);
    const point = screenToWorld(cx + mx + (mx / len) * bleed, cy + my + (my / len) * bleed);
    const normal = screenToWorld(-mx, -my).normalize();
    return new Plane().setFromNormalAndCoplanarPoint(normal, point);
  });
}

const SOLID_VERT = `
  varying float vScreenX;
  varying vec3 vNormal;
  varying vec3 vWorld;
  attribute vec3 beamSection;
  varying vec3 vBeamSection;
  #ifdef INK_ATLAS
    attribute vec3 inkAtlas;
    attribute vec3 inkAtlasEdgeDistance;
    attribute vec2 inkAtlasNeighbor0;
    attribute vec2 inkAtlasNeighbor1;
    attribute vec2 inkAtlasNeighbor2;
    varying vec3 vInkAtlas;
    varying vec3 vInkAtlasEdgeDistance;
    varying vec2 vInkAtlasNeighbor0;
    varying vec2 vInkAtlasNeighbor1;
    varying vec2 vInkAtlasNeighbor2;
  #endif
  #include <clipping_planes_pars_vertex>
  void main() {
    vec4 point = vec4(position, 1.0);
    vec4 mvPosition = modelViewMatrix * point;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vWorld = (modelMatrix * point).xyz;
    vBeamSection = beamSection;
    #ifdef INK_ATLAS
      vInkAtlas = inkAtlas;
      vInkAtlasEdgeDistance = inkAtlasEdgeDistance;
      vInkAtlasNeighbor0 = inkAtlasNeighbor0;
      vInkAtlasNeighbor1 = inkAtlasNeighbor1;
      vInkAtlasNeighbor2 = inkAtlasNeighbor2;
    #endif
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
    vScreenX = gl_Position.x / gl_Position.w;
  }
`;

const SOLID_FRAG = `
  varying float vScreenX;
  varying vec3 vNormal;
  varying vec3 vWorld;
  #ifdef INK_ATLAS
    varying vec3 vInkAtlas;
    varying vec3 vInkAtlasEdgeDistance;
    varying vec2 vInkAtlasNeighbor0;
    varying vec2 vInkAtlasNeighbor1;
    varying vec2 vInkAtlasNeighbor2;
  #endif
  uniform vec3 uOrigin;
  uniform vec3 uRight;
  uniform vec3 uDown;
  uniform vec3 uRestView;
  #ifdef INK_FACE_PLACEMENT
    uniform vec3 uFaceInkPlacements[6];

    vec2 placeFaceInk(vec2 uv, vec3 placement) {
      float c = cos(placement.z), s = sin(placement.z);
      return mat2(c, s, -s, c) * uv + placement.xy;
    }
  #endif
  uniform float uPx;
  uniform vec3 uTop;
  uniform float uStudioLight;
  ${INK_GLSL}
  // Continuation of the beam on either side of each axis.
  uniform float uHasNeg[3];
  uniform float uHasPos[3];
  uniform vec3 uCenter;
  uniform float uSnap;
  uniform float uHalf;
    uniform vec3 uView;
    uniform bool uAssembled;
    uniform float uOrbitAmount;

    // Intersect the reflected ray with a finite rectangular studio light.
    vec3 panel(vec3 point, vec3 ray, vec3 direction, vec2 size, vec3 left, vec3 right) {
      vec3 axis = normalize(direction);
      float incidence = dot(ray, axis);
      if (incidence <= 0.0) return vec3(0.0);
      vec3 hit = point + ray * ((72.0 - dot(point, axis)) / incidence);
      vec3 horizontal = normalize(cross(vec3(0.0, 1.0, 0.0), axis));
      vec2 uv = vec2(dot(hit, horizontal), dot(hit, cross(axis, horizontal))) / size;
      float coverage = 1.0 - smoothstep(0.24, 1.18, max(abs(uv.x), abs(uv.y)));
      return coverage * mix(left, right, smoothstep(-0.82, 0.82, uv.x + uv.y * 0.35));
    }
    varying vec3 vBeamSection;

    // Measure the outline of the joined face. At a reentrant corner both
    // arms continue past the hub and the nearest boundary is the corner tip.
    float jointEdge(vec2 p, vec2 arms) {
      vec2 inset = 1.0 - abs(p) / uHalf;
      if (arms.x > 0.5 && arms.y > 0.5) return length(max(inset, 0.0));
      if (arms.x > 0.5) return abs(inset.y);
      if (arms.y > 0.5) return abs(inset.x);
      return min(abs(inset.x), abs(inset.y));
    }
  #include <clipping_planes_pars_fragment>

  vec2 inkSurfaceUV(vec3 rel, vec3 normal) {
    if (vBeamSection.z > 1.5) {
      // The cut is edge-on at rest. Map its exposed surface in its own plane.
      vec3 alongCut = normalize(cross(uRestView, normal));
      return vec2(dot(rel, alongCut), dot(rel, uRestView));
    }

    vec2 uv = vec2(dot(rel, uRight), dot(rel, uDown));
    vec2 tilt = vec2(dot(normal, uRight), dot(normal, uDown));
    // Undo the orthographic foreshortening along the face's tilt. This gives
    // a flat face uniform texel size in its own plane and turns the print at
    // creases. Cap the stretch where a curved face goes edge-on.
    float facing = max(abs(dot(normal, uRestView)), 0.46);
    uv += tilt * (dot(uv, tilt) / (facing * (1.0 + facing)));
    return uv;
  }

  void main() {
    #include <clipping_planes_fragment>
    vec3 n = normalize(vNormal);
    vec3 rel = vWorld - uOrigin;
    // Paired rod faces share a normal and resting position even across a depth jump.
    vec2 inkUV = inkSurfaceUV(rel, n) * (uPx / uInkArtWidth);
    #ifdef INK_FACE_PLACEMENT
      if (vBeamSection.z < 1.5) {
        // Flat faces use one chart, including both halves of hidden cuts.
        // On a rounded bend the normal carries the UV smoothly between charts.
        vec3 weights = n * n;
        inkUV = placeFaceInk(inkUV, uFaceInkPlacements[n.x < 0.0 ? 3 : 0]) * weights.x
              + placeFaceInk(inkUV, uFaceInkPlacements[n.y < 0.0 ? 4 : 1]) * weights.y
              + placeFaceInk(inkUV, uFaceInkPlacements[n.z < 0.0 ? 5 : 2]) * weights.z;
      }
    #endif
    vec3 pigment = printInk(inkUV);
    #ifdef INK_ATLAS
      // Both sides sample both atlas charts at a flat split. Extrapolate the
      // neighboring chart into the blend so a matching print stays intact.
      vec3 blend = 1.0 - smoothstep(vec3(0.0), vec3(1.15), vInkAtlasEdgeDistance);
      vec3 atlas = printInk(vInkAtlas.xy);
      atlas += printInk(vInkAtlasNeighbor0) * blend.x;
      atlas += printInk(vInkAtlasNeighbor1) * blend.y;
      atlas += printInk(vInkAtlasNeighbor2) * blend.z;
      pigment = mix(pigment, atlas / (1.0 + blend.x + blend.y + blend.z), vInkAtlas.z);
    #endif
    vec3 color = pigment * dot(abs(n), vec3(0.86, 1.0, 0.72)) / dot(abs(n), vec3(1.0));

    vec3 offset = vWorld - uCenter;
    vec3 an = abs(n);
    int facing = (an.x >= an.y && an.x >= an.z) ? 0 : (an.y >= an.z ? 1 : 2);

      // Follow the square profile around bends and across the sheared caps.
      float edge = 1.0 - max(abs(vBeamSection.x), abs(vBeamSection.y));
      if (vBeamSection.z < 0.5) {
        vec3 arms = vec3(
          offset.x < 0.0 ? uHasNeg[0] : uHasPos[0],
          offset.y < 0.0 ? uHasNeg[1] : uHasPos[1],
          offset.z < 0.0 ? uHasNeg[2] : uHasPos[2]
        );
        // A connected hub face is internal once the rods have finished growing.
        if (vBeamSection.z < -0.5 && uAssembled && dot(abs(n), arms) > 0.99) discard;
        edge = facing == 0 ? jointEdge(offset.yz, arms.yz)
             : facing == 1 ? jointEdge(offset.xz, arms.xz)
                           : jointEdge(offset.xy, arms.xy);
      }

      vec3 dx = dFdx(vWorld), dy = dFdy(vWorld);
      vec3 slope = cross(dy, n) * dFdx(edge) + cross(n, dx) * dFdy(edge);
      slope *= sign(dot(dx, cross(dy, n)));
      // Average the bevel over a pixel so a subpixel ridge cannot sample
      // a different studio panel on every other pixel of a diagonal.
      float width = max(fwidth(edge), 0.0001);
      float lo = max(0.0, edge - 0.5 * width);
      float hi = max(lo + 0.0001, edge + 0.5 * width);
      float bevel = (exp(-17.0 * lo) - exp(-17.0 * hi)) / (17.0 * (hi - lo));
      vec3 bevelNormal = normalize(n - slope / max(length(slope), 0.000001) * bevel);
      // Shear caps project to a line at rest but can still cover isolated samples.
      if (abs(dot(n, uView)) < 0.00001) discard;
      vec3 ray = reflect(-uView, bevelNormal);
      // Both halves of an impossible join share an artboard position but differ
      // in depth. Introduce that depth only as orbit reveals the actual geometry.
      vec3 artboard = uRight * dot(rel, uRight) + uDown * dot(rel, uDown);
      vec3 point = mix(artboard, rel, uOrbitAmount);
      vec3 reflection = panel(point, ray, vec3(-0.65,-0.68,-0.42), vec2(38.0, 51.0),
        uTop * 0.05, uTop * 0.14);
      reflection += panel(point, ray, vec3(0.77,0.55,-0.21), vec2(22.0, 40.0),
        pigment * 0.03, pigment * 0.10);
      color = mix(color, min(color + reflection, vec3(1.0)), uStudioLight);

    color = mix(color, uTop, uSnap * 0.8);
    gl_FragColor = vec4(color, 1.0);
  }
`;

const GROUND_VERT = `
  varying vec3 vWorld;
  // The resting camera. The ground ignores the orbit, so it never shows an edge.
  uniform mat4 uRest;
  void main() {
    vWorld = position;
    gl_Position = uRest * vec4(position, 1.0);
  }
`;

const GROUND_FRAG = `
  varying vec3 vWorld;
  uniform vec3 uOrigin;
  uniform vec3 uRight;
  uniform vec3 uDown;
  uniform float uSpan;
  uniform vec3 uBg;
  uniform vec3 uTop;
  uniform vec3 uGrid;
  uniform vec3 uShade;
  uniform float uField;
  uniform float uTime;
  uniform float uPx;
  uniform vec2 uArtCenter;
  uniform float uSnap;
  uniform float uNight;

  // The board does not stop at the hive: the same flat-top hexes, to every edge.
  vec3 comb(vec3 color) {
    vec2 art = vec2(dot(vWorld, uRight), dot(vWorld, uDown)) * uPx - uArtCenter;
    float tileH = 160.0 * 0.8660254;
    float fq = art.x / 120.0;
    float fr = art.y / tileH - fq * 0.5;
    vec3 cube = vec3(fq, fr, -fq - fr);
    vec3 round3 = floor(cube + 0.5);
    vec3 diff = abs(round3 - cube);
    if (diff.x > diff.y && diff.x > diff.z) round3.x = -round3.y - round3.z;
    else if (diff.y > diff.z) round3.y = -round3.x - round3.z;
    else round3.z = -round3.x - round3.y;
    vec2 d = art - vec2(round3.x * 120.0, (round3.y + round3.x * 0.5) * tileH);
    float reach = max(abs(d.y), max(abs(d.y * 0.5 + d.x * 0.8660254), abs(d.y * 0.5 - d.x * 0.8660254)));
    float edge = tileH * 0.5 - reach;
    float aa = max(fwidth(art.x), 0.001);
    float line = 1.0 - smoothstep(aa * 0.4, aa * 1.6, edge);

    float ring = max(abs(round3.x), max(abs(round3.y), abs(round3.z)));
    float outside = smoothstep(2.0, 3.0, ring);
    float far = length(art) / 1000.0;
    float fade = 1.0 - smoothstep(0.25, 1.05, far);
    float front = mod(uTime * 0.6, 22.0);
    float swell = exp(-pow(ring - front, 2.0) * 1.6) * outside;

    color = mix(color, color * mix(vec3(1.0), uShade, 0.55), smoothstep(0.3, 1.35, far) * mix(0.1, 0.55, uNight));
    color = mix(color, uTop, exp(-dot(art, art) / (330.0 * 330.0)) * mix(0.0, 0.34, uNight));
    color = mix(color, vec3(1.0), swell * fade * (0.13 + uSnap * 0.2));
    vec3 ink = mix(uGrid * 0.86, uTop, uNight);
    color = mix(color, ink, line * outside * (fade * mix(0.1, 0.14, uNight) + swell * 0.45));
    return color;
  }

  void main() {
    vec3 rel = vWorld - uOrigin;
    vec3 color = uBg;
    if (uNight > 0.0) {
      // Dusk: only the ground goes dark. The beams keep their colors and glow against it.
      float halo = exp(-dot(rel, rel) / (uSpan * uSpan * 0.45));
      vec3 dusk = mix(vec3(0.075, 0.066, 0.13), vec3(0.19, 0.15, 0.25), halo);
      color = mix(color, dusk, uNight);
    }
    if (uField > 0.0) {
      vec3 lit = comb(color);
      // The same comb, with its light and shade turned down after dusk.
      color = mix(color, lit, uField * mix(1.0, 0.3, uNight));
    }
    gl_FragColor = vec4(color, 1.0);
  }
`;

function srgb(hex: string): Vector3 {
  const tone = Number.parseInt(hex.slice(1), 16);
  return new Vector3(((tone >> 16) & 255) / 255, ((tone >> 8) & 255) / 255, (tone & 255) / 255);
}

function walkJoints(tiles: Tile[], order: number[]) {
  const index = new Map(tiles.map((tile, i) => [`${tile.q},${tile.r}`, i]));
  const neighbor = (i: number, side: number): number => {
    if (tiles[i].name[side] !== '1') return -1;
    const [dq, dr] = NEIGHBORS[side];
    return index.get(`${tiles[i].q + dq},${tiles[i].r + dr}`) ?? -1;
  };
  const flat = tiles.map((tile) => screenToWorld(tile.x + TILE_W / 2, tile.y + TILE_H / 2));
  const real: Array<Vector3 | null> = tiles.map(() => null);
  const depth = tiles.map(() => 0);
  const start = order.indexOf(0);
  const queue = start < 0 ? [] : [start];
  if (start >= 0) real[start] = flat[start].clone();
  while (queue.length) {
    const i = queue.shift() as number;
    for (let side = 0; side < 6; side++) {
      const j = neighbor(i, side);
      if (j < 0 || real[j]) continue;
      real[j] = (real[i] as Vector3).clone().addScaledVector(DIR[side], REACH * 2);
      depth[j] = depth[i] + 1;
      queue.push(j);
    }
  }
  const along = tiles.map((_, i) => (real[i] ? (real[i] as Vector3).clone().sub(flat[i]).dot(VIEW) : 0));
  // An orbit separates the halves of a false joint in proportion to their
  // depth mismatch. Pull along the rod so the opening reads as a gap.
  const tease = new Vector2(0.8, -0.38);
  let best = 0;
  for (let i = 0; i < tiles.length; i++) {
    for (let side = 0; side < 6; side++) {
      const j = neighbor(i, side);
      if (j <= i) continue;
      const arm = DIR[side];
      const gap = along[j] - along[i] - 2 * REACH * arm.dot(VIEW);
      const branches = (tiles[i].name + tiles[j].name).split('1').length - 1;
      const score = Math.abs(gap) / branches;
      if (score <= best + 0.00001) continue;
      best = score;
      tease.set(-arm.dot(RIGHT), arm.dot(DOWN)).normalize().multiplyScalar(Math.sign(gap) * 0.89);
    }
  }
  const used = along.filter((_, i) => real[i]);
  const mean = used.reduce((sum, v) => sum + v, 0) / Math.max(1, used.length);
  return {
    depth,
    tease,
    neighbor,
    lift: tiles.map((_, i) => VIEW.clone().multiplyScalar(real[i] ? along[i] - mean : 0)),
  };
}

export type SolidHive = {
  tease: Vector2;
  scene: Scene;
  camera: ReturnType<typeof makeSolidCamera>;
  toggleStudioLight: () => void;
  groups: Array<{ group: Group }>;
  bases: Vector3[];
  dispose: () => void;
  /** Draw the build as it stands this many seconds in. At buildTime or later
   *  the piece is whole. Never called for stills. */
  assemble: (seconds: number) => void;
  buildTime: number;
  /** Turn the camera off the one view where the frame closes. 0, 0 is that view. */
  orbit: (yaw: number, pitch: number, dt: number) => number;
  /** Move the comb and the snap flash. Never called for stills. */
  tick: (live: { time: number; field: number; snap: number; night: number }) => void;
};

type Rod = { mesh: Mesh; axis: 0 | 1 | 2; sign: number; side: number };

export type InkMapping = 'face' | 'atlas' | 'seamless';

export function buildHive(tiles: Tile[], ink: Ink, viewW = ART_W, viewH = ART_H, round = false, viewFromBelow = false, inkMapping: InkMapping = 'seamless'): SolidHive {
  const scene = new Scene();
  const camera = makeSolidCamera(viewW, viewH, viewFromBelow);
  const viewSign = viewFromBelow ? -1 : 1;
  const screenRight = RIGHT.clone().multiplyScalar(viewSign);
  const print = createInkUniforms(ink);
  const studioLight = { value: 1 };
  const origin = screenToWorld(ART_W / 2, ART_H / 2);
  const corners = hexCorners();
  const jointGeo = new BoxGeometry(BEAM, BEAM, BEAM);
  const rodGeo = new BoxGeometry(EXT - BEAM / 2, BEAM, BEAM);
  const unwrappedGeometries = new Map<Mesh, BufferGeometry>();
  const connectedUnwrap = inkMapping === 'atlas';
  const beamDefines = connectedUnwrap ? { INK_ATLAS: 1 } : inkMapping === 'seamless' ? { INK_FACE_PLACEMENT: 1 } : {};
  if (connectedUnwrap) {
    // Growing rods use the existing surface mapping until the completed mesh is in place.
    rodGeo.setAttribute('inkAtlas', new Float32BufferAttribute(rodGeo.attributes.position.count * 3, 3));
    rodGeo.setAttribute('inkAtlasEdgeDistance', new Float32BufferAttribute(rodGeo.attributes.position.count * 3, 3));
    for (let edge = 0; edge < 3; edge++) {
      rodGeo.setAttribute(`inkAtlasNeighbor${edge}`, new Float32BufferAttribute(rodGeo.attributes.position.count * 2, 2));
    }
  }
  for (const geo of [jointGeo, rodGeo]) {
    const section = new Float32BufferAttribute(geo.attributes.position.count * 3, 3);
    if (geo === jointGeo) {
      for (let i = 0; i < section.count; i++) section.setZ(i, -1);
    }
    geo.setAttribute('beamSection', section);
  }
  const elbows = new Map<string, BufferGeometry>();
  const materials: ShaderMaterial[] = [];
  const groups: Array<{ group: Group }> = [];
  const cuts: ShaderMaterial[] = [];
  const measure = measureHive(tiles);

  // Where each joint really is. Walking the beams from the first joint, every
  // step is 12 units along one world axis. The flat position differs from this
  // only along VIEW, until a loop closes: that last beam cannot meet.
  const walk = walkJoints(tiles, measure.order);
  const parts: Array<{ group: Group; lift: Vector3; rods: Rod[]; elbow: Mesh | null; hub: Mesh | null; index: number }> = [];
  const cutRods = new Map<number, BufferGeometry>();
  const shared = {
    ...(inkMapping === 'seamless' ? { uFaceInkPlacements: { value: faceInkPlacements(ink) } } : {}),
    uAssembled: { value: true },
    uSnap: { value: 0 },
    uRestView: { value: VIEW.clone().multiplyScalar(viewSign) },
    uView: { value: VIEW.clone().multiplyScalar(viewSign) },
    uOrbitAmount: { value: 0 },
  };

  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index];
    if (tile.name === '000000') continue;
    const cx = tile.x + TILE_W / 2;
    const cy = tile.y + TILE_H / 2;
    for (const [layer, mask] of tile.layers.entries()) {
      const open = [...mask].map((digit) => digit === '1');
      const roundedArms = round && elbowArms(open);
      const material = new ShaderMaterial({
        uniforms: {
          uOrigin: { value: origin },
          uRight: { value: screenRight },
          uDown: { value: DOWN },
          uPx: { value: PX },
          uInkArtWidth: { value: ART_W },
          ...print.uniforms,
          uHalf: { value: BEAM / 2 },
          uHasNeg: { value: [0, 1, 2].map((side) => (open[side] ? 1 : 0)) },
          uHasPos: { value: [3, 4, 5].map((side) => (open[side] ? 1 : 0)) },
          uTop: { value: srgb(ink.highlight) },
          uStudioLight: studioLight,
          uCenter: { value: new Vector3() },
          ...shared,
        },
        vertexShader: SOLID_VERT,
        fragmentShader: SOLID_FRAG,
        clipping: true,
        clippingPlanes: clipPlanes(cx, cy, corners),
        // The camera's flipped frustum reverses winding. BackSide keeps the
        // outward faces, the ones the orthographic view actually sees.
        side: BackSide,
      });
      materials.push(material);
      const planes = material.clippingPlanes as Plane[];
      // Same uniforms, its own clipping.
      const cutAt = (sides: number[]): ShaderMaterial => {
        const cut = new ShaderMaterial({
          uniforms: material.uniforms,
          vertexShader: SOLID_VERT,
          fragmentShader: SOLID_FRAG,
          defines: beamDefines,
          clipping: true,
          clippingPlanes: sides.map((side) => planes[EDGE_DIGIT.indexOf(side)]),
          side: BackSide,
        });
        cuts.push(cut);
        return cut;
      };
      const group = new Group();
      // Separate the crossing along the projection axis, keeping its silhouette registered.
      const separation = (layer - (tile.layers.length - 1) / 2) * BEAM * 2 * viewSign;
      group.position.copy(screenToWorld(cx, cy)).addScaledVector(VIEW, separation);
      material.uniforms.uCenter.value = group.position;
      const part: (typeof parts)[number] = { group, lift: new Vector3(), rods: [], elbow: null, hub: null, index };
      if (roundedArms) {
        let elbow = elbows.get(mask);
        if (!elbow) {
          elbow = buildElbow(roundedArms);
          elbows.set(mask, elbow);
        }
        part.elbow = new Mesh(elbow, cutAt(roundedArms));
        group.add(part.elbow);
      } else {
        part.hub = new Mesh(jointGeo, cutAt([]));
        group.add(part.hub);
      }
      if (!roundedArms) {
        for (let side = 0; side < 6; side++) {
          if (!open[side]) continue;
          const { axis, sign } = RODS[side];
          const mesh = new Mesh(rodGeo, cutAt([side]));
          placeRod(mesh, axis, sign);
          group.add(mesh);
          part.rods.push({ mesh, axis, sign, side });
        }
      }
      part.lift.copy(walk.lift[index]);
      parts.push(part);
      scene.add(group);
      groups.push({ group });
    }
  }

  const byCell = new Map(tiles.map((tile) => [`${tile.q},${tile.r}`, tile]));
  const gridPts: number[] = [];
  for (const tile of tiles) {
    const cx = tile.x + TILE_W / 2;
    const cy = tile.y + TILE_H / 2;
    for (let edge = 0; edge < 6; edge++) {
      const digit = EDGE_DIGIT[edge];
      const [dq, dr] = NEIGHBORS[digit];
      const neighbor = byCell.get(`${tile.q + dq},${tile.r + dr}`);
      if (neighbor && (tile.q > neighbor.q || (tile.q === neighbor.q && tile.r > neighbor.r))) continue;
      const [x0, y0] = corners[edge];
      const [x1, y1] = corners[(edge + 1) % 6];
      // Behind every beam. A shallow offset leaves the dashes on the receding faces.
      const p0 = screenToWorld(cx + x0, cy + y0).addScaledVector(VIEW, -7 * viewSign);
      const p1 = screenToWorld(cx + x1, cy + y1).addScaledVector(VIEW, -7 * viewSign);
      gridPts.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
    }
  }
  const gridGeo = new BufferGeometry();
  gridGeo.setAttribute('position', new Float32BufferAttribute(gridPts, 3));
  const gridMat = new LineDashedMaterial({
    color: new Color(ink.grid),
    transparent: true,
    opacity: GRID,
    dashSize: 7 / PX,
    gapSize: 6 / PX,
  });
  const grid = new LineSegments(gridGeo, gridMat);
  grid.computeLineDistances();
  // Hidden outright: even transparent dashes would still write depth.
  grid.visible = GRID > 0;
  scene.add(grid);

  const camRight = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const camDown = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const camBack = new Vector3().setFromMatrixColumn(camera.matrixWorld, 2);
  const groundCenter = camera.position.clone().addScaledVector(camBack, -40);
  const halfW = (viewW / PX) * 0.51;
  const halfH = (viewH / PX) * 0.51;
  const groundPts: number[] = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const point = groundCenter.clone().addScaledVector(camRight, sx * halfW).addScaledVector(camDown, sy * halfH);
    groundPts.push(point.x, point.y, point.z);
  }
  const groundGeo = new BufferGeometry();
  groundGeo.setAttribute('position', new Float32BufferAttribute(groundPts, 3));
  groundGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const groundMat = new ShaderMaterial({
    uniforms: {
      uOrigin: { value: origin },
      uRight: { value: RIGHT },
      uDown: { value: DOWN },
      uSpan: { value: viewH / PX / 2 },
      uBg: { value: srgb(ink.background) },
      uTop: { value: srgb(ink.highlight) },
      uRest: { value: camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse) },
      uGrid: { value: srgb(ink.grid) },
      uShade: { value: srgb(ink.shade) },
      uField: { value: 0 },
      uTime: { value: 0 },
      uPx: { value: PX },
      uArtCenter: { value: new Vector2(ART_W / 2, ART_H / 2) },
      uSnap: shared.uSnap,
      uNight: { value: 0 },
    },
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: DoubleSide,
    depthWrite: false,
  });
  const ground = new Mesh(groundGeo, groundMat);
  ground.frustumCulled = false;
  ground.renderOrder = -1;
  scene.add(ground);

  // The orbit turns about the middle of the real object and backs off to fit it.
  const rest = { position: camera.position.clone(), up: camera.up.clone() };
  const flat = groups.map((entry) => entry.group.position.clone());
  const bases = flat.map((p) => p.clone());
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = min.clone().negate();
  parts.forEach((part, i) => {
    const p = flat[i].clone().add(part.lift);
    min.min(p);
    max.max(p);
  });
  const middle = parts.length ? min.clone().add(max).multiplyScalar(0.5) : origin.clone();
  const span = Math.max(8, ...parts.map((part, i) => flat[i].clone().add(part.lift).distanceTo(middle) + EXT));
  const fit = Math.min(1, (Math.min(viewW, viewH) / PX / 2 / span) * 0.96);
  camera.far = 400;

  // The reveal: the piece is sketched one beam at a time, as if by one hand. The
  // walk goes depth first, so the line runs on as far as it can before it goes
  // back to start the next branch. Every beam is drawn once.
  const partAt = new Map(parts.map((part) => [part.index, part]));
  const joined = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const links = new Map<number, number[]>(parts.map((part) => [part.index, []]));
  for (const part of parts) {
    for (let side = 0; side < 6; side++) {
      const other = walk.neighbor(part.index, side);
      if (!partAt.has(other)) continue;
      for (const [from, to] of [[part.index, other], [other, part.index]]) {
        if (!links.get(from)!.includes(to)) links.get(from)!.push(to);
      }
    }
  }
  /** Each beam, by its two joints: its turn, and the joint the line leaves from. */
  const strokes = new Map<string, { turn: number; from: number }>();
  const reached = new Set<number>();
  /** The stroke that first brings the line to each joint, 0 for where it starts. */
  const landing = new Map<number, number>();
  const sketch = (from: number) => {
    reached.add(from);
    for (const to of links.get(from)!) {
      if (strokes.has(joined(from, to))) continue;
      const turn = strokes.size;
      strokes.set(joined(from, to), { turn, from });
      if (!landing.has(to)) landing.set(to, turn + 1);
      if (!reached.has(to)) sketch(to);
    }
  };
  for (const part of [...parts].sort((a, b) => measure.order[a.index] - measure.order[b.index])) {
    if (reached.has(part.index)) continue;
    if (!landing.has(part.index)) landing.set(part.index, 0);
    sketch(part.index);
  }

  const STROKE_S = Math.min(0.26, 3.2 / Math.max(1, strokes.size));
  // The last term lets the last joint finish its bounce, or it stays swollen.
  const buildTime = START_S + strokes.size * STROKE_S + 0.45;
  // Past this, the whole arm is outside its cell and already clipped away.
  const GROWN = 7.9;
  const span01 = (t: number, from: number, length: number) => Math.min(1, Math.max(0, (t - from) / length));
  // From small, past full size, and back.
  const pop = (u: number) => 1 + 3.2 * (u - 1) ** 3 + 2.2 * (u - 1) ** 2;
  const setRod = (rod: Rod, from: number, to: number) => {
    const { mesh } = rod;
    if (mesh.geometry !== rodGeo) {
      mesh.geometry = rodGeo;
      placeRod(mesh, rod.axis, rod.sign);
    }
    mesh.visible = to - from > 0.02;
    mesh.scale.x = Math.max(0.001, (to - from) / (EXT - HUB));
    mesh.position.setComponent(rod.axis, (rod.sign * (from + to)) / 2);
  };
  const finishRod = (rod: Rod) => {
    const { mesh } = rod;
    if (mesh.geometry !== rodGeo) return;
    let geo = cutRods.get(rod.side);
    if (!geo) {
      geo = buildCutRod(rod.side);
      cutRods.set(rod.side, geo);
    }
    mesh.geometry = unwrappedGeometries.get(mesh) ?? geo;
    mesh.visible = true;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
  };
  for (const part of parts) {
    for (const rod of part.rods) finishRod(rod);
  }
  if (connectedUnwrap) {
    // The rows follow the finished mesh order in the connected unwrap export.
    groups.forEach(({ group }, partIndex) => {
      group.children.forEach((child, meshIndex) => {
        const mesh = child as Mesh;
        const geometry = mesh.geometry.toNonIndexed();
        const attribute = new Float32BufferAttribute(geometry.attributes.position.count * 3, 3);
        const distances = new Float32BufferAttribute(geometry.attributes.position.count * 3, 3);
        const neighbors = [0, 1, 2].map(() => new Float32BufferAttribute(geometry.attributes.position.count * 2, 2));
        for (const [triangle, u0, v0, u1, v1, u2, v2, d0, d1, d2, ...neighborUVs] of previewUnwrap[partIndex][meshIndex]) {
          attribute.setXYZ(triangle * 3, u0, v0, 1);
          attribute.setXYZ(triangle * 3 + 1, u1, v1, 1);
          attribute.setXYZ(triangle * 3 + 2, u2, v2, 1);
          // Across a triangle, distance to an edge interpolates from zero at
          // its ends to the triangle's altitude at the opposite vertex.
          const x = d0 < 0 ? 2 : 0;
          const y = d1 < 0 ? 2 : 0;
          const z = d2 < 0 ? 2 : 0;
          distances.setXYZ(triangle * 3, x + Math.max(0, d0), y, z);
          distances.setXYZ(triangle * 3 + 1, x, y + Math.max(0, d1), z);
          distances.setXYZ(triangle * 3 + 2, x, y, z + Math.max(0, d2));
          neighbors.forEach((neighbor, edge) => {
            for (let vertex = 0; vertex < 3; vertex++) {
              const offset = edge * 6 + vertex * 2;
              neighbor.setXY(triangle * 3 + vertex, neighborUVs[offset], neighborUVs[offset + 1]);
            }
          });
        }
        geometry.setAttribute('inkAtlas', attribute);
        geometry.setAttribute('inkAtlasEdgeDistance', distances);
        neighbors.forEach((attribute, edge) => geometry.setAttribute(`inkAtlasNeighbor${edge}`, attribute));
        mesh.geometry = geometry;
        unwrappedGeometries.set(mesh, geometry);
      });
    });
  }

  const assemble = (seconds: number) => {
    const done = seconds >= buildTime;
    shared.uAssembled.value = done;
    for (const part of parts) {
      const here = START_S + (landing.get(part.index) ?? 0) * STROKE_S;
      // A rounded corner is one piece, so it starts earlier and pops whole.
      const block = part.elbow ?? part.hub;
      if (block) {
        const u = done ? 1 : span01(seconds, part.elbow ? here - STROKE_S * 0.5 : here - 0.02, 0.4);
        block.visible = u > 0;
        block.scale.setScalar(u >= 1 ? 1 : Math.max(0.001, 0.35 + 0.65 * pop(u)));
      }
      for (const rod of part.rods) {
        const stroke = strokes.get(joined(part.index, walk.neighbor(part.index, rod.side)));
        // An arm either leads the line out from its joint, or carries it in from
        // the edge of the cell. An arm that leads nowhere just grows.
        const leaving = !stroke || stroke.from === part.index;
        const start = stroke ? START_S + (stroke.turn + (leaving ? 0 : 0.5)) * STROKE_S : here;
        const p = done ? 1 : span01(seconds, start, STROKE_S / 2);
        if (p >= 1) finishRod(rod);
        else if (leaving) setRod(rod, HUB, HUB + (GROWN - HUB) * p);
        else if (p > 0) setRod(rod, GROWN + (HUB - GROWN) * p, GROWN + 1.1);
        else setRod(rod, GROWN, GROWN);
      }
    }
  };

  const orbit = (yaw: number, pitch: number): number => {
    const angle = Math.hypot(yaw, pitch);

    const t = Math.min(1, angle / 0.22);
    const amount = t * t * (3 - 2 * t);
    shared.uOrbitAmount.value = amount;
    const open = angle > REST_ANGLE;
    parts.forEach((part, i) => {
      // Sliding along VIEW is invisible from the resting camera, so the whole
      // real depth goes in at once. A partial depth would split every joint;
      // the full one splits only the joints that truly cannot meet.
      bases[i].copy(flat[i]).addScaledVector(part.lift, open ? 1 : 0);
    });
    const turnBy = new Quaternion()
      .setFromAxisAngle(DOWN, yaw)
      .multiply(new Quaternion().setFromAxisAngle(screenRight, pitch));
    const pivot = origin.clone().lerp(middle, amount);
    const offset = rest.position.clone().sub(origin).setLength(80 + 100 * amount).applyQuaternion(turnBy);
    shared.uView.value.copy(offset).normalize();
    camera.position.copy(pivot).add(offset);
    camera.up.copy(rest.up).applyQuaternion(turnBy);
    camera.lookAt(pivot);
    camera.zoom = 1 + (fit - 1) * amount;
    camera.updateProjectionMatrix();
    gridMat.opacity = GRID * (1 - amount);
    return amount;
  };

  const tick: SolidHive['tick'] = (live) => {
    print.setTime(live.time);
    shared.uSnap.value = live.snap;
    groundMat.uniforms.uNight.value = live.night;
    groundMat.uniforms.uField.value = live.field;
    groundMat.uniforms.uTime.value = live.time;
  };

  return {
    orbit,
    tick,
    assemble,
    buildTime,
    scene,
    tease: new Vector2(walk.tease.x, walk.tease.y * viewSign),
    camera,
    toggleStudioLight() {
      studioLight.value = 1 - studioLight.value;
    },
    groups,
    bases,
    dispose: () => {
      print.map.dispose();
      jointGeo.dispose();
      rodGeo.dispose();
      for (const elbow of elbows.values()) elbow.dispose();
      for (const rod of cutRods.values()) rod.dispose();
      for (const geometry of unwrappedGeometries.values()) geometry.dispose();
      gridGeo.dispose();
      gridMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      for (const material of [...materials, ...cuts]) material.dispose();
    },
  };
}

// One context for the whole contact sheet. A card per hive would exhaust the
// browser's WebGL context limit.
let shared: WebGLRenderer | null = null;
const queue: Array<() => void> = [];
let pumping = false;

function pump() {
  const job = queue.shift();
  if (!job) {
    pumping = false;
    return;
  }
  job();
  requestAnimationFrame(pump);
}

export function paintHiveStill(
  tiles: Tile[],
  ink: Ink,
  target: HTMLCanvasElement,
  width: number,
  height: number,
  token: { ok: boolean },
  round = false,
  viewFromBelow = false,
) {
  queue.push(() => {
    if (!token.ok) return;
    shared ??= new WebGLRenderer({ antialias: true, alpha: true });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    shared.setPixelRatio(dpr);
    shared.setSize(width, height, false);
    shared.setClearColor(0x000000, 0);
    shared.outputColorSpace = SRGBColorSpace;
    const hive = buildHive(tiles, ink, ART_W, ART_H, round, viewFromBelow);
    shared.render(hive.scene, hive.camera);
    if (token.ok) {
      target.width = Math.round(width * dpr);
      target.height = Math.round(height * dpr);
      target.getContext('2d')?.drawImage(shared.domElement, 0, 0);
    }
    hive.dispose();
  });
  if (!pumping) {
    pumping = true;
    requestAnimationFrame(pump);
  }
}
