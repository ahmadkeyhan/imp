import {
  BoxGeometry,
  BackSide,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Mesh,
  Plane,
  Quaternion,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three';
import { ART_H, ART_W, TILE_H, TILE_W, beamPieces, hashHiveLayout, measureHive } from './hive.ts';
import type { Tile } from './hive.ts';
import { INK_GLSL, createInkUniforms, faceInkPlacements, inkForPiece } from './ink.ts';
import type { Ink } from './ink.ts';
import type { VoidCount } from './style.ts';
import previewUnwrap from './previewUnwrap.json';
import { DOWN, PX, RIGHT, VIEW, makeSolidCamera, screenToWorld } from './solidView.ts';

export const STROKE_PREVIEW_BACKGROUND = '#101010';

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
const SLOT_WIDTH = (2 * REACH - BEAM) / 13;

type RodSegment = { from: number; to: number };

function rodSegments(): RodSegment[] {
  // Each endpoint owns three plates up to the midpoint of the connection.
  return Array.from({ length: 3 }, (_, index) => {
    const slot = 2 * index + 1;
    return { from: HUB + slot * SLOT_WIDTH, to: HUB + (slot + 1) * SLOT_WIDTH };
  });
}
const OUTER = BEAM + 0;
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

function addVert(bucket: Bucket, p: Vector3, normal: Vector3, s: number, t: number, sectionKind = 1): number {
  const index = bucket.pos.length / 3;
  bucket.pos.push(p.x, p.y, p.z);
  bucket.nrm.push(normal.x, normal.y, normal.z);
  bucket.section.push(s, t, sectionKind);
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

function appendSweep(bucket: Bucket, prof: ProfilePoint[], frames: SweepFrame[], cap0: boolean, cap1: boolean, endNormal?: Vector3, elbowCut: -1 | 0 | 1 = 0) {
  const rings: number[][] = [];
  const exposedEnd = elbowCut === -1 ? frames[0] : elbowCut === 1 ? frames[frames.length - 1] : undefined;
  const endAxis = exposedEnd && new Vector3().crossVectors(exposedEnd.n, exposedEnd.b);
  for (const frame of frames) {
    const ring: number[] = [];
    const cut = frame === frames[frames.length - 1] ? endNormal : undefined;
    const axis = cut && new Vector3().crossVectors(frame.n, frame.b);
    for (const pt of prof) {
      const p = frame.p.clone().addScaledVector(frame.n, pt.a).addScaledVector(frame.b, pt.b);
      if (cut && axis) p.addScaledVector(axis, (cut.dot(frame.p) - cut.dot(p)) / cut.dot(axis));
      const normal = frame.n.clone().multiplyScalar(pt.na).addScaledVector(frame.b, pt.nb).normalize();
      const rim = exposedEnd && endAxis
        ? Math.max(0, 1 - Math.abs(p.dot(endAxis) - exposedEnd.p.dot(endAxis)) / HUB)
        : 0;
      ring.push(addVert(bucket, p, normal, (pt.na === 0 ? pt.a : pt.b) / HUB, rim, 1));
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
  const cap = (frame: SweepFrame, ring: number[], outward: Vector3) => {
    const center = addVert(bucket, frame.p, outward, 0, 0, endNormal ? 2 : 3);
    const rim = ring.map((vi, i) => {
      const p = new Vector3().fromArray(bucket.pos, vi * 3);
      return addVert(bucket, p, outward, prof[i].a / HUB, prof[i].b / HUB, endNormal ? 2 : 3);
    });
    for (let j = 0; j < count; j++) triOut(bucket, center, rim[j], rim[(j + 1) % count], outward);
  };
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (cap0) cap(first, rings[0], new Vector3().crossVectors(first.b, first.n).normalize());
  if (cap1) cap(last, rings[rings.length - 1], endNormal ?? new Vector3().crossVectors(last.n, last.b).normalize());
}

function appendElbow(bucket: Bucket, prof: ProfilePoint[], u: Vector3, v: Vector3, cut: -1 | 0 | 1) {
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
  if (cut !== 0) {
    const end = cut === -1 ? frames[0] : frames[frames.length - 1];
    end.p.addScaledVector(cut === -1 ? u : v, HUB - BEND);
  }
  appendSweep(bucket, prof, frames, cut === -1, cut === 1, undefined, cut);
}

// Two perpendicular arms. Straights and joints of three or more stay a sharp miter.
function elbowArms(open: boolean[]): [number, number] | null {
  const arms: number[] = [];
  for (let i = 0; i < 6; i++) if (open[i]) arms.push(i);
  if (arms.length !== 2 || RODS[arms[0]].axis === RODS[arms[1]].axis) return null;
  return [arms[0], arms[1]];
}

function buildElbow(arms: [number, number], patterns: Set<number>): BufferGeometry {
  const prof = beamProfile();
  const bucket: Bucket = { pos: [], nrm: [], section: [], idx: [] };
  for (const i of arms) {
    const u = DIR[i];
    const { n, b } = axesFor(u);
    const frame = (reach: number) => ({ p: u.clone().multiplyScalar(reach), n, b });

    if (!patterns.has(i)) appendSweep(bucket, prof, [frame(BEND), frame(REACH)], false, true, CUT_NORMAL[i]);
  }
  const cut = patterns.has(arms[0]) ? -1 : patterns.has(arms[1]) ? 1 : 0;
  appendElbow(bucket, prof, DIR[arms[0]], DIR[arms[1]], cut);
  return sweepGeometry(bucket);
}

function buildCutRod(side: number, segment?: RodSegment): BufferGeometry {
  const axis = DIR[side];
  const { n, b } = axesFor(axis);
  const bucket: Bucket = { pos: [], nrm: [], section: [], idx: [] };
  appendSweep(bucket, beamProfile(), [
    { p: axis.clone().multiplyScalar(segment?.from ?? HUB), n, b },
    { p: axis.clone().multiplyScalar(segment?.to ?? REACH), n, b },
  ], !!segment && segment.from > HUB, true, segment ? undefined : CUT_NORMAL[side]);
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

  #endif
  uniform float uPx;
  uniform vec3 uTop;
  uniform float uStudioLight;
  ${INK_GLSL}
  // Continuation of the beam on either side of each axis.
  uniform float uHasNeg[3];
  uniform float uHasPos[3];
  uniform vec3 uGapNeg;
  uniform vec3 uGapPos;
  uniform vec3 uWeaveBackMin[3];
  uniform vec3 uWeaveBackMax[3];
  uniform bool uHasWeaveBehind;
  uniform vec3 uCenter;
  uniform float uSnap;
  uniform float uHalf;
    uniform vec3 uView;
    uniform bool uAssembled;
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
    if (vBeamSection.z > 1.5 && vBeamSection.z < 2.5) {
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

  #ifdef INK_FACE_PLACEMENT
    vec2 placeFaceInk(vec2 uv, vec3 placement, vec3 faceNormal, vec3 acrossHatch) {
      // Align the existing primary hatch phase with a face axis by rotating
      // the whole chart. The connected face supplies one shared placement.
      vec2 across = normalize(inkSurfaceUV(acrossHatch, faceNormal));
      if (placement.z < 0.0) across = -across;
      vec2 chart = vec2(dot(uv, across), dot(uv, vec2(-across.y, across.x)));
      vec2 phase = normalize(vec2(1.0, uStroke.slant));
      return mat2(phase, vec2(-phase.y, phase.x)) * chart + placement.xy;
    }
  #endif

  bool coversWeave(vec3 point) {
    // Test the sibling layer just outside the front edge, along the view ray.
    vec3 ray = -uView;
    vec3 inverseRay = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), ray))
      / max(abs(ray), vec3(0.00001));
    for (int axis = 0; axis < 3; axis++) {
      vec3 a = (uWeaveBackMin[axis] - point) * inverseRay;
      vec3 b = (uWeaveBackMax[axis] - point) * inverseRay;
      vec3 near = min(a, b);
      vec3 far = max(a, b);
      float enter = max(max(near.x, near.y), near.z);
      float exit = min(min(far.x, far.y), far.z);
      if (exit >= max(enter, 0.0)) return true;
    }
    return false;
  }

  vec3 faceInkColor(float tone, vec3 n) {
    vec3 weights = n * n;
    vec3 face = inkColor(tone, 1.0) * weights.x
              + inkColor(tone, 2.0) * weights.y
              + inkColor(1.0 - tone, 3.0) * weights.z;
    return mix(inkColor(tone, 0.0), face, uStudioLight);
  }

  void main() {
    #include <clipping_planes_fragment>
    vec3 n = normalize(vNormal);
    vec3 rel = vWorld - uOrigin;
    // Paired rod faces share a normal and resting position even across a depth jump.
    vec2 inkUV = inkSurfaceUV(rel, n) * (uPx / uInkArtWidth);
    #ifdef INK_FACE_PLACEMENT
      if (vBeamSection.z < 1.5 || vBeamSection.z > 2.5) {
        // Flat faces use one chart, including both halves of hidden cuts.
        // On a rounded bend the normal carries the UV smoothly between charts.
        vec3 weights = n * n;
        inkUV = placeFaceInk(inkUV, uFaceInkPlacements[n.x < 0.0 ? 3 : 0],
          vec3(1, 0, 0), vec3(0, 0, 1)) * weights.x
              + placeFaceInk(inkUV, uFaceInkPlacements[n.y < 0.0 ? 4 : 1],
          vec3(0, 1, 0), vec3(1, 0, 0)) * weights.y
              + placeFaceInk(inkUV, uFaceInkPlacements[n.z < 0.0 ? 5 : 2],
          vec3(0, 0, 1), vec3(0, 1, 0)) * weights.z;
      }
    #endif
    const float beamInkScale = 1.00;
    float tone = printInk(inkUV * beamInkScale);
    #ifdef INK_ATLAS
      // Both sides sample both atlas charts at a flat split. Extrapolate the
      // neighboring chart into the blend so a matching print stays intact.
      vec3 blend = 1.0 - smoothstep(vec3(0.0), vec3(1.15), vInkAtlasEdgeDistance);
      float atlas = printInk(vInkAtlas.xy * beamInkScale);
      atlas += printInk(vInkAtlasNeighbor0 * beamInkScale) * blend.x;
      atlas += printInk(vInkAtlasNeighbor1 * beamInkScale) * blend.y;
      atlas += printInk(vInkAtlasNeighbor2 * beamInkScale) * blend.z;
      tone = mix(tone, atlas / (1.0 + blend.x + blend.y + blend.z), vInkAtlas.z);
    #endif
    vec3 color = faceInkColor(tone, n);
    #if defined(INK_ROUNDED_ELBOW) && defined(INK_FACE_PLACEMENT)
      if (vBeamSection.z < 1.5 || vBeamSection.z > 2.5) {
        // Sample the adjoining charts separately. Interpolating coordinates
        // would sweep through unrelated ink between their seeded placements.
        vec3 x = vec3(1, 0, 0);
        vec3 y = vec3(0, 1, 0);
        vec3 z = vec3(0, 0, 1);
        float scale = uPx / uInkArtWidth * beamInkScale;
        float tx = printInk(placeFaceInk(inkSurfaceUV(rel, x) * scale,
          uFaceInkPlacements[n.x < 0.0 ? 3 : 0], x, z));
        float ty = printInk(placeFaceInk(inkSurfaceUV(rel, y) * scale,
          uFaceInkPlacements[n.y < 0.0 ? 4 : 1], y, x));
        float tz = printInk(placeFaceInk(inkSurfaceUV(rel, z) * scale,
          uFaceInkPlacements[n.z < 0.0 ? 5 : 2], z, y));
        vec3 weights = n * n;
        color = faceInkColor(tx, x) * weights.x
              + faceInkColor(ty, y) * weights.y
              + faceInkColor(tz, z) * weights.z;
      }
    #endif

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
        arms *= 1.0 - vec3(
          offset.x < 0.0 ? uGapNeg.x : uGapPos.x,
          offset.y < 0.0 ? uGapNeg.y : uGapPos.y,
          offset.z < 0.0 ? uGapNeg.z : uGapPos.z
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
      vec2 edgeGradient = vec2(dFdx(edge), dFdy(edge));
      vec3 edgeInward = slope / max(length(slope), 0.000001);
      // Shear caps project to a line at rest but can still cover isolated samples.
      if (abs(dot(n, uView)) < 0.00001) discard;

    // Trace the square beam profile rather than the triangle mesh or a rod's
    // endpoint. Sheared caps add no stroke, so a hidden cut stays hidden.
    if (vBeamSection.z < 1.5 || vBeamSection.z > 2.5) {
      float silhouette = 1.0 - smoothstep(-0.12, 0.12, dot(-edgeInward, uView));
      if (uAssembled && uHasWeaveBehind && silhouette > 0.0 && edge < 0.16) {
        float worldPerEdge = abs(dot(dx, cross(dy, n))) / max(length(slope), 0.000001);
        vec3 outside = offset - edgeInward * (max(edge, 0.0) * worldPerEdge + 0.03);
        if (coversWeave(outside)) silhouette = 0.0;
      }
      // The stroke is a fraction of the beam half-width. Screen derivatives
      // only soften the boundary, so the line scales with the structure.
      const float strokeWidth = 0.096;
      float feather = max(length(edgeGradient) * 0.5, 0.0001);
      float stroke = 1.0 - smoothstep(strokeWidth - feather, strokeWidth + feather, edge);
      if (stroke > 0.0) {
        // Creases adapt to the face ink. The silhouette keeps one ramp color.
        vec3 paper = faceInkColor(0.0, n);
        vec3 denseInk = faceInkColor(1.0, n);
        const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
        float paperContrast = abs(dot(paper - color, luma));
        float inkContrast = abs(dot(denseInk - color, luma));
        float creaseTone = paperContrast >= inkContrast ? 0.18 : 0.86;
        vec3 strokeColor = mix(faceInkColor(creaseTone, n), inkColor(0.0, 0.0), silhouette);
        color = mix(color, strokeColor, stroke * mix(0.76, 1.0, silhouette));
      }
    }

    color = mix(color, uTop, uSnap * 0.8);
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
  /** Update the ink, snap flash and dusk. Never called for stills. */
  tick: (live: { time: number; snap: number; night: number }) => void;
};

type Rod = { meshes: Mesh[]; segments?: RodSegment[]; axis: 0 | 1 | 2; sign: number; side: number };

type BeamLayer = { index: number; mask: string; piece: number };

function connectedFacePlacements(layers: BeamLayer[], neighbor: (tile: number, side: number) => number, ink: Ink) {
  const faceCount = 6;
  const links = new Map<string, number>();
  layers.forEach(({ index, mask, piece }, layer) => {
    for (let side = 0; side < faceCount; side++) {
      if (mask[side] === '1') links.set(`${index}:${side}:${piece}`, layer);
    }
  });

  const roots = Array.from({ length: layers.length * faceCount }, (_, index) => index);
  const root = (index: number): number => {
    while (index !== roots[index]) {
      roots[index] = roots[roots[index]];
      index = roots[index];
    }
    return index;
  };

  layers.forEach(({ index, mask, piece }, layer) => {
    for (let side = 0; side < faceCount; side++) {
      if (mask[side] !== '1') continue;
      const opposite = (side + 3) % faceCount;
      const next = links.get(`${neighbor(index, side)}:${opposite}:${piece}`);
      if (next === undefined || next <= layer) continue;

      // Only the four long faces continue across the cut. The opposite
      // arm belongs to this connection's layer, even at a stacked joint.
      for (let face = 0; face < faceCount; face++) {
        if (face % 3 === RODS[side].axis) continue;
        const a = root(layer * faceCount + face);
        const b = root(next * faceCount + face);
        roots[Math.max(a, b)] = Math.min(a, b);
      }
    }
  });

  const placements = faceInkPlacements(ink, roots.length);
  return layers.map((_, layer) => Array.from({ length: faceCount }, (_, face) =>
    placements[root(layer * faceCount + face)],
  ));
}

export type InkMapping = 'face' | 'atlas' | 'seamless' | 'strokes';

export function buildHive(tiles: Tile[], ink: Ink, viewW = ART_W, viewH = ART_H, round = false, viewFromBelow = false, inkMapping: InkMapping = 'seamless', voidCount: VoidCount = 0): SolidHive {
  const scene = new Scene();
  const camera = makeSolidCamera(viewW, viewH, viewFromBelow);
  const viewSign = viewFromBelow ? -1 : 1;
  const screenRight = RIGHT.clone().multiplyScalar(viewSign);
  const strokePreview = inkMapping === 'strokes';
  const groundColor = new Color(strokePreview ? STROKE_PREVIEW_BACKGROUND : ink.background);
  const duskColor = new Color(strokePreview ? '#080808' : '#08070d');
  const background = groundColor.clone();
  scene.background = background;
  const pieceIds = beamPieces(tiles);
  const prints = new Map<number, { ink: Ink; print: ReturnType<typeof createInkUniforms> }>();
  const studioLight = { value: 1 };
  const origin = screenToWorld(ART_W / 2, ART_H / 2);
  const corners = hexCorners();
  const jointGeo = new BoxGeometry(BEAM, BEAM, BEAM);
  const rodGeo = new BoxGeometry(EXT - BEAM / 2, BEAM, BEAM);
  const unwrappedGeometries = new Map<Mesh, BufferGeometry>();
  const connectedUnwrap = inkMapping === 'atlas';
  const facePlacement = strokePreview || inkMapping === 'seamless';
  const beamDefines = {
    ...(strokePreview && { STROKE_PREVIEW: 1 }),
    ...(connectedUnwrap && { INK_ATLAS: 1 }),
    ...(facePlacement && { INK_FACE_PLACEMENT: 1 }),
  };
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
  const parts: Array<BeamLayer & { group: Group; lift: Vector3; rods: Rod[]; elbow: Mesh | null; hub: Mesh | null }> = [];
  const cutRods = new Map<string, BufferGeometry>();
  const voidSides = tiles.map(() => new Set<number>());
  if (voidCount > 0 && !connectedUnwrap) {
    const pieceCrossings = tiles.map(tile => new Set(pieceIds.get(tile)?.values()).size > 1);
    let candidates = tiles.flatMap(({ name, layers }, index) =>
      [...name].flatMap((digit, side) => {
        const neighbor = walk.neighbor(index, side);
        const opposite = (side + 3) % 6;
        if (digit !== '1' || neighbor < 0 || tiles[neighbor].name[opposite] !== '1') return [];
        // Void alignment puts its rod in front of the other layer at both ends.
        if (pieceCrossings[index] || pieceCrossings[neighbor]) return [];
        if (layers.filter(layer => layer[side] === '1').length > 1) return [];
        return [{ index, side, neighbor, opposite }];
      }),
    );
    let hash = hashHiveLayout(tiles);
    for (let i = 0; i < voidCount && candidates.length > 0; i++) {
      hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
      const { index, side, neighbor, opposite } = candidates[Math.floor((hash / 4294967296) * candidates.length)];
      voidSides[index].add(side);
      voidSides[neighbor].add(opposite);
      candidates = candidates.filter((arm) =>
        arm.index !== index && arm.index !== neighbor && arm.neighbor !== index && arm.neighbor !== neighbor,
      );
    }
  }
  const shared = {
    uAssembled: { value: true },
    uSnap: { value: 0 },
    uRestView: { value: VIEW.clone().multiplyScalar(viewSign) },
    uView: { value: VIEW.clone().multiplyScalar(viewSign) },
  };

  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index];
    if (tile.name === '000000') continue;
    const cx = tile.x + TILE_W / 2;
    const cy = tile.y + TILE_H / 2;
    const patterns = voidSides[index];
    for (const [layer, mask] of tile.layers.entries()) {
      const piece = pieceIds.get(tile)?.get(mask) ?? 0;
      let finish = prints.get(piece);
      if (!finish) {
        const pieceInk = inkForPiece(ink, piece);
        finish = { ink: pieceInk, print: createInkUniforms(pieceInk, !strokePreview) };
        prints.set(piece, finish);
      }
      const open = [...mask].map((digit) => digit === '1');
      const roundedArms = round && elbowArms(open);
      const behind = tile.layers[layer - 1];
      const backOffset = VIEW.clone().multiplyScalar(-2 * BEAM * viewSign);
      const weaveBounds = [0, 1, 2].map(axis => ({
        min: backOffset.clone().addScalar(-HUB).setComponent(axis,
          backOffset.getComponent(axis) - (behind?.[axis] === '1' ? REACH : HUB)),
        max: backOffset.clone().addScalar(HUB).setComponent(axis,
          backOffset.getComponent(axis) + (behind?.[axis + 3] === '1' ? REACH : HUB)),
      }));
      const material = new ShaderMaterial({
        uniforms: {
          uOrigin: { value: origin },
          uRight: { value: screenRight },
          uDown: { value: DOWN },
          uPx: { value: PX },
          uInkArtWidth: { value: ART_W },
          ...finish.print.uniforms,
          uHalf: { value: BEAM / 2 },
          uGapNeg: { value: [0, 1, 2].map(side => Number(patterns.has(side) && open[side])) },
          uGapPos: { value: [3, 4, 5].map(side => Number(patterns.has(side) && open[side])) },
          uHasNeg: { value: [0, 1, 2].map((side) => (open[side] ? 1 : 0)) },
          uHasPos: { value: [3, 4, 5].map((side) => (open[side] ? 1 : 0)) },
          uHasWeaveBehind: { value: behind !== undefined },
          uWeaveBackMin: { value: weaveBounds.map(bounds => bounds.min) },
          uWeaveBackMax: { value: weaveBounds.map(bounds => bounds.max) },
          uTop: { value: srgb(strokePreview ? '#f5f5f5' : finish.ink.highlight) },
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
          defines: roundedArms ? { ...beamDefines, INK_ROUNDED_ELBOW: 1 } : beamDefines,
          clipping: true,
          clippingPlanes: sides.filter(side => !patterns.has(side)).map((side) => planes[EDGE_DIGIT.indexOf(side)]),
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
      const part: (typeof parts)[number] = { group, lift: new Vector3(), rods: [], elbow: null, hub: null, index, mask, piece };
      if (roundedArms) {
        const key = `${mask}:${roundedArms.map((side) => patterns.has(side)).join(',')}`;
        let elbow = elbows.get(key);
        if (!elbow) {
          elbow = buildElbow(roundedArms, patterns);
          elbows.set(key, elbow);
        }
        part.elbow = new Mesh(elbow, cutAt(roundedArms));
        group.add(part.elbow);
      } else {
        part.hub = new Mesh(jointGeo, cutAt([]));
        group.add(part.hub);
      }
      for (let side = 0; side < 6; side++) {
        if (!open[side] || (roundedArms && !patterns.has(side))) continue;
        const { axis, sign } = RODS[side];
        const segments = patterns.has(side) ? rodSegments() : undefined;
        const rodMaterial = cutAt([side]);
        const meshes = Array.from({ length: segments?.length ?? 1 }, () => {
          const mesh = new Mesh(rodGeo, rodMaterial);
          placeRod(mesh, axis, sign);
          group.add(mesh);
          return mesh;
        });
        part.rods.push({ meshes, axis, sign, side, segments });
      }
      part.lift.copy(walk.lift[index]);
      parts.push(part);
      scene.add(group);
      groups.push({ group });
    }
  }

  if (facePlacement) {
    connectedFacePlacements(parts, walk.neighbor, ink).forEach((value, index) => {
      // The hub, elbow and rods read the same uniform object for this layer.
      materials[index].uniforms.uFaceInkPlacements = { value };
    });
  }

  // The orbit turns about the middle of the real object and backs off to fit it.
  const rest = { position: camera.position.clone(), up: camera.up.clone() };
  const flat = groups.map((entry) => entry.group.position.clone());
  const restLift = parts.map(part => {
    const layers = tiles[part.index].layers;
    for (const side of voidSides[part.index]) {
      // Both ends must agree on the depth of the patterned rod, including
      // when either end belongs to a weave. Keep its crossing behind it.
      const layer = layers.indexOf(part.mask);
      const separation = (layer - (layers.length - 1) / 2) * BEAM * 2 * viewSign;
      const crossingDepth = part.mask[side] === '1' ? 0 : -BEAM * 2 * viewSign;
      const localLift = -DIR[side].dot(VIEW) * REACH + crossingDepth - separation;
      // During orbit, lift the whole connection from its shared midpoint.
      const neighbor = walk.neighbor(part.index, side);
      part.lift.add(walk.lift[neighbor]).multiplyScalar(0.5).addScaledVector(VIEW, localLift);
      return localLift;
    }
    return 0;
  });
  const bases = flat.map((p, i) => p.clone().addScaledVector(VIEW, restLift[i]));
  // Still renders draw the scene directly, before any orbit frame runs.
  parts.forEach((part, i) => part.group.position.copy(bases[i]));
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
  const PLATE_TURN_S = 0.80;
  const PLATE_STAGGER_S = 0.11;
  const PLATE_PAUSE_S = 0.75;
  const plateTurns = parts.flatMap(part => part.rods.flatMap(rod => {
    if (!rod.segments) return [];
    const stroke = strokes.get(joined(part.index, walk.neighbor(part.index, rod.side)));
    const leaving = !stroke || stroke.from === part.index;
    const axis = DIR[rod.side].clone().multiplyScalar(leaving ? 1 : -1);
    return rod.meshes.map((mesh, index) => ({
      mesh,
      axis,
      delay: (leaving ? index : 2 * rod.meshes.length - 1 - index) * PLATE_STAGGER_S,
    }));
  }));
  const plateCycle = Math.max(0, ...plateTurns.map(plate => plate.delay)) + PLATE_TURN_S + PLATE_PAUSE_S;
  let plateLoopStart: number | undefined;
  // The last term lets the last joint finish its bounce, or it stays swollen.
  const buildTime = START_S + strokes.size * STROKE_S + 0.45;
  // Past this, the whole arm is outside its cell and already clipped away.
  const GROWN = 7.9;
  const span01 = (t: number, from: number, length: number) => Math.min(1, Math.max(0, (t - from) / length));
  // From small, past full size, and back.
  const pop = (u: number) => 1 + 3.2 * (u - 1) ** 3 + 2.2 * (u - 1) ** 2;
  const setRodSegment = (mesh: Mesh, rod: Rod, from: number, to: number) => {
    if (mesh.geometry !== rodGeo) {
      mesh.geometry = rodGeo;
      placeRod(mesh, rod.axis, rod.sign);
    }
    mesh.visible = to - from > 0.02;
    mesh.scale.x = Math.max(0.001, (to - from) / (EXT - HUB));
    mesh.position.setComponent(rod.axis, (rod.sign * (from + to)) / 2);
  };
  const setRod = (rod: Rod, from: number, to: number) => {
    rod.meshes.forEach((mesh, index) => {
      const segment = rod.segments?.[index];
      setRodSegment(mesh, rod, Math.max(from, segment?.from ?? from), Math.min(to, segment?.to ?? to));
    });
  };
  const finishSegment = (rod: Rod, index: number) => {
    const mesh = rod.meshes[index];
    if (mesh.geometry !== rodGeo) return;
    const segment = rod.segments?.[index];
    const key = [rod.side, segment?.from ?? HUB, segment?.to ?? REACH].join(':');
    let geo = cutRods.get(key);
    if (!geo) {
      geo = buildCutRod(rod.side, segment);
      cutRods.set(key, geo);
    }
    mesh.geometry = unwrappedGeometries.get(mesh) ?? geo;
    mesh.visible = true;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
  };
  const finishRod = (rod: Rod) => rod.meshes.forEach((_, index) => finishSegment(rod, index));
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
    if (!done && plateLoopStart !== undefined) {
      plateLoopStart = undefined;
      for (const plate of plateTurns) plate.mesh.quaternion.identity();
    }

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
    const open = angle > REST_ANGLE;
    parts.forEach((part, i) => {
      // Sliding along VIEW is invisible from the resting camera, so the whole
      // real depth goes in at once. A partial depth would split every joint;
      // the full one splits only the joints that truly cannot meet.
      bases[i].copy(flat[i]).addScaledVector(part.lift, open ? 1 : 0).addScaledVector(VIEW, open ? 0 : restLift[i]);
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
    return amount;
  };

  const tick: SolidHive['tick'] = (live) => {
    if (shared.uAssembled.value && plateTurns.length && live.time > 0) {
      plateLoopStart ??= live.time;
      const phase = (live.time - plateLoopStart) % plateCycle;
      for (const { mesh, axis, delay } of plateTurns) {
        const turn = span01(phase, delay, PLATE_TURN_S);
        // A late overshoot settles with zero velocity at the end of the turn.
        const eased = turn * turn * (3 - 2 * turn) + 16 * turn ** 5 * (1 - turn) ** 2;
        // A square plate has the same silhouette after a quarter-turn.
        mesh.quaternion.setFromAxisAngle(axis, turn === 1 ? 0 : eased * Math.PI / 2);
      }
    }
    for (const { print } of prints.values()) print.setTime(live.time);
    shared.uSnap.value = live.snap;
    background.lerpColors(groundColor, duskColor, live.night);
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
      for (const { print } of prints.values()) print.map?.dispose();
      jointGeo.dispose();
      rodGeo.dispose();
      for (const elbow of elbows.values()) elbow.dispose();
      for (const rod of cutRods.values()) rod.dispose();
      for (const geometry of unwrappedGeometries.values()) geometry.dispose();
      for (const material of [...materials, ...cuts]) material.dispose();
    },
  };
}
