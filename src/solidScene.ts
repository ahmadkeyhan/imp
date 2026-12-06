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
  Matrix4,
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
import { ART_H, ART_W, TILE_H, TILE_W, hashHiveLayout, measureHive } from './hive.ts';
import type { Tile } from './hive.ts';
import { makeHiveFigure } from './hiveFigure.ts';
import { pickCharacter } from './wanderer.ts';
import type { Palette, VoidCount } from './style.ts';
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
    const center = addVert(bucket, frame.p, outward, 0, 0, elbowCut ? 4 : 1);
    const rim = ring.map((vi, i) => {
      const p = new Vector3().fromArray(bucket.pos, vi * 3);
      return addVert(bucket, p, outward, prof[i].a / HUB, prof[i].b / HUB, elbowCut ? 4 : 1);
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
  #include <clipping_planes_pars_vertex>
  void main() {
    vec4 point = vec4(position, 1.0);
    vec4 mvPosition = modelViewMatrix * point;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vWorld = (modelMatrix * point).xyz;
    vBeamSection = beamSection;
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
    vScreenX = gl_Position.x / gl_Position.w;
  }
`;

const SOLID_FRAG = `
  varying float vScreenX;
  varying vec3 vNormal;
  varying vec3 vWorld;
  uniform vec3 uOrigin;
  uniform vec3 uRight;
  uniform vec3 uDown;
  uniform float uSpan;
  uniform vec2 uPointer;
  uniform vec3 uTop;
  uniform ivec3 uFaceOrder;
  uniform float uStudioSide;
  uniform float uGradientPointerY;
  uniform float uStudioPastel;
  uniform vec3 uTopMid;
  uniform vec3 uTopLow;
  uniform vec3 uWarm;
  uniform vec3 uBlush;
  uniform vec3 uCool;
  uniform vec3 uLow;
  uniform vec3 uShade;
  uniform vec3 uBg;
  // Continuation of the beam on either side of each axis.
  uniform float uHasNeg[3];
  uniform float uHasPos[3];
  uniform vec3 uCenter;
  uniform float uSnap;
  uniform float uHalf;
    uniform vec3 uView;
    uniform bool uAssembled;
    uniform vec3 uGapNeg;
    uniform vec3 uGapPos;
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

    vec3 toStudioAxes(vec3 world) {
      // Top, right and left axes point toward the resting camera.
      vec3 faces = vec3(-world.y, world.x, world.z);
      return vec3(faces[uFaceOrder.y], -faces[uFaceOrder.x], faces[uFaceOrder.z]);
    }

  const float SEAM = 4.2;

  // Only enough grain to keep the long gradients from banding. No sine in the
  // hash: on some graphics chips that draws faint slanted stripes.
  float grit(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 12.0 * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  void main() {
    #include <clipping_planes_fragment>
    vec3 n = normalize(vNormal);
    vec3 rel = vWorld - uOrigin;
    float h = clamp(-dot(rel, uDown) / uSpan + uGradientPointerY * 0.7, -1.0, 1.0);
    float across = clamp(dot(rel, uRight) / uSpan, -1.0, 1.0);

    float topF = smoothstep(0.25, 0.92, abs(n.y));
    float rightF = smoothstep(0.25, 0.92, abs(n.x));
    float leftF = smoothstep(0.25, 0.92, abs(n.z));
    float face = max(topF + rightF + leftF, 0.001);

    // How far from the joint along this arm: 0 at the joint, 1 half way to the next.
    vec3 offset = vWorld - uCenter;
    vec3 a = abs(offset);
    vec3 an = abs(n);
    int facing = (an.x >= an.y && an.x >= an.z) ? 0 : (an.y >= an.z ? 1 : 2);
    if (facing == 0) a.x = -1.0;
    else if (facing == 1) a.y = -1.0;
    else a.z = -1.0;
    float reach = max(a.x, max(a.y, a.z));
    // Neighboring joints meet on a hexagon edge, which crosses a face at a
    // slant, as near as 4.3 along the arm. Everything that depends on dist must
    // have settled by then, or it stops short on that slanted line.
    float dist = clamp((reach - uHalf) / (SEAM - uHalf), 0.0, 1.0);

    vec3 pale = mix(uBg, uTopMid, 0.35);

    // Tops: one long fall of light, cream above, then peach, then a green cast.
    vec3 top = mix(uTopLow, uTopMid, smoothstep(-0.85, -0.2, h));
    top = mix(top, mix(uTopMid, uTop, 0.6), smoothstep(-0.15, 0.3, h));
    top = mix(top, uTop, smoothstep(0.25, 0.85, h));

    // Faces toward the right: rose at the joint, dissolving toward the ground.
    vec3 warm = mix(uBlush, uWarm, smoothstep(-0.35, 0.7, h));
    warm = mix(warm, pale, smoothstep(-0.1, 1.0, dist) * 0.12);
    warm = mix(warm, pale, smoothstep(0.15, -0.75, h) * smoothstep(0.0, 0.9, across) * 0.42);
    warm = mix(warm, uShade, smoothstep(-0.15, -0.85, across) * 0.75);
    warm = mix(warm, mix(uLow, pale, 0.3), smoothstep(-0.3, -0.85, h) * 0.7);

    // Faces toward the left: the gradient runs the other way, rose into lilac and blue.
    vec3 cool = mix(uWarm, uShade, smoothstep(0.45, -0.45, across));
    cool = mix(mix(pale, uBlush, 0.35), cool, 0.8 + 0.2 * smoothstep(-0.1, 1.0, dist));
    cool = mix(cool, mix(pale, uBlush, 0.35), smoothstep(-0.1, 0.8, across) * 0.36);
    cool = mix(cool, uCool, smoothstep(0.05, -0.75, across) * smoothstep(0.75, -0.15, h));
    cool = mix(cool, mix(uLow, pale, (1.0 - dist) * 0.12), smoothstep(-0.15, -0.7, h));
    cool = mix(cool, uTop, smoothstep(0.5, 1.0, h) * 0.45);

    vec3 faceWeights = vec3(topF, rightF, leftF);
    vec3 color = (top * faceWeights[uFaceOrder.x]
      + warm * faceWeights[uFaceOrder.y]
      + cool * faceWeights[uFaceOrder.z]) / face;

      // Follow the square profile around bends and across the sheared caps.
      float edge = 1.0 - max(abs(vBeamSection.x), abs(vBeamSection.y));
      if (vBeamSection.z < 0.5) {
        vec3 arms = vec3(
          offset.x < 0.0 ? uHasNeg[0] : uHasPos[0],
          offset.y < 0.0 ? uHasNeg[1] : uHasPos[1],
          offset.z < 0.0 ? uHasNeg[2] : uHasPos[2]
        );
        // A flush void exposes the hub face that this arm normally continues.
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

      // The inside edge of the elbow cap runs flush into its adjoining arm.
      if (vBeamSection.z > 3.5) edge = 1.0 - max(vBeamSection.x, abs(vBeamSection.y));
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
      // Translate the lighting rig under the cursor without shifting the grain.
      vec3 lightOrigin = point - 24.0 * uDown * uPointer.y;
    #ifndef IRIDESCENT
    if (uStudioPastel < 0.5) {
      // Apply the studio reflection only across the rolled edge of the pastel finish.
      vec3 rim = pow(max(color, vec3(0.0)), vec3(1.38)) * 0.80;
      rim += panel(lightOrigin, ray, vec3(-0.65,-0.68,-0.42), vec2(43.0, 58.0),
        mix(color, uTop, 0.28) * 0.38, mix(color, uTop, 0.48) * 0.48);
      rim += panel(lightOrigin, ray, vec3(0.77,0.55,-0.21), vec2(20.0, 44.0),
        color * 0.32, mix(color, uTop, 0.38) * 0.48);
      float coverage = clamp(0.5 + edge / width, 0.0, 1.0);
      color = mix(color, rim, bevel * coverage);
    } else {
    #endif
      // The underside sees the opposite normals and rays. Move the entire
      // studio rig to that side so the same panels still light the faces.
      lightOrigin = toStudioAxes(lightOrigin * uStudioSide);
      ray = toStudioAxes(ray * uStudioSide);
    #ifdef IRIDESCENT
      vec3 base = vec3(0.018, 0.020, 0.030);
      vec3 keyA = vec3(0.24,0.43,0.84), keyB = vec3(0.94,0.62,0.77);
      vec3 fillA = vec3(0.035,0.055,0.12), fillB = vec3(0.38,0.17,0.74);
      vec3 sideA = vec3(0.095,0.095,0.22), sideB = vec3(0.70,0.39,0.55);
      vec3 rimA = vec3(0.24,0.24,0.65), rimB = vec3(0.67,0.23,0.78);
      vec3 edgeTone = vec3(0.085,0.085,0.105);
    #else
      vec3 pastel = color;
      vec3 base = pastel * 0.72;
      vec3 keyA = uTopLow * 0.56, keyB = uTop * 0.68;
      vec3 fillA = uCool * 0.32, fillB = uLow * 0.60;
      vec3 sideA = uWarm * 0.36, sideB = uBlush * 0.61;
      vec3 rimA = uLow * 0.34, rimB = uTop * 0.48;
      vec3 edgeTone = mix(pastel * 0.62, uShade, 0.18);
    #endif
      color = base;
      color += panel(lightOrigin, ray, vec3(-0.65,-0.68,-0.42), vec2(34.0, 43.0), keyA, keyB);
      color += panel(lightOrigin, ray, vec3(-0.45,0.63,0.64), vec2(19.0, 31.0), fillA, fillB);
      color += panel(lightOrigin, ray, vec3(0.77,0.55,-0.21), vec2(19.0, 33.0), sideA, sideB);
      color += panel(lightOrigin, ray, vec3(0.2,-0.65,0.74), vec2(13.0, 63.0), rimA, rimB);
    #ifndef IRIDESCENT
      color = mix(pastel, min(color, vec3(1.0)), 0.38);
    #endif
      color = mix(edgeTone, color, smoothstep(0.3 * width, 1.25 * width, edge));
    #ifndef IRIDESCENT
    }
    #endif

    vec2 screen = vec2(dot(vWorld, uRight), dot(vWorld, uDown));
    color += (grit(screen) - 0.5) * 0.012;

    // A broad exposure shift across the screen also follows the visible sides in orbit.
    color *= exp2(0.32 * uPointer.x * clamp(vScreenX * 2.0, -1.0, 1.0));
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
  uniform vec2 uPointer;
  uniform vec3 uBg;
  uniform vec3 uTop;
  uniform vec3 uWarm;
  uniform vec3 uCool;
  uniform vec3 uLow;
  uniform vec3 uGrid;
  uniform vec3 uShade;
  uniform float uField;
  uniform float uTime;
  uniform float uPx;
  uniform vec2 uArtCenter;
  uniform float uViewSign;
  uniform vec2 uCursor;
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
    float near = exp(-dot(art - uCursor, art - uCursor) / (150.0 * 150.0));

    color = mix(color, color * mix(vec3(1.0), uShade, 0.55), smoothstep(0.3, 1.35, far) * mix(0.1, 0.55, uNight));
    color = mix(color, uTop, exp(-dot(art, art) / (330.0 * 330.0)) * mix(0.0, 0.34, uNight));
    color = mix(color, vec3(1.0), swell * fade * (0.13 + uSnap * 0.2));
    vec3 ink = mix(uGrid * 0.86, uTop, uNight);
    color = mix(color, ink, line * outside * (fade * mix(0.1, 0.14, uNight) + swell * 0.45));
    color = mix(color, vec3(1.0), line * near * 0.75);
    return color;
  }

  void main() {
    vec3 rel = vWorld - uOrigin;
    float height = clamp(-dot(rel, uDown) / uSpan, -1.0, 1.0);
    float across = clamp(dot(rel, uRight) / uSpan, -1.0, 1.0);
    float h = clamp(height + uPointer.y * 0.7, -1.0, 1.0);
    // A flat field, as in the reference. Only the pointer adds a little air.
    vec3 color = uBg;
    float glow = uPointer.x * across * uViewSign;
    color = mix(color, vec3(1.0), clamp(glow, 0.0, 1.0) * 0.05);
    if (uNight > 0.0) {
      // Dusk: only the ground goes dark. The beams keep their colors and glow against it.
      float halo = exp(-dot(rel, rel) / (uSpan * uSpan * 0.45));
      vec3 dusk = mix(vec3(0.075, 0.066, 0.13), vec3(0.19, 0.15, 0.25), halo);
      color = mix(color, dusk + (color - uBg) * 0.12, uNight);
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
  setPointer: (x: number, y: number) => void;
  resetPointer: () => void;
  togglePastelFinish: () => void;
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
  tick: (live: { time: number; field: number; snap: number; night: number; cursor: Vector2 }) => void;
};

type Rod = { meshes: Mesh[]; axis: 0 | 1 | 2; sign: number; side: number; segments?: RodSegment[] };

export function buildHive(tiles: Tile[], palette: Palette, viewW = ART_W, viewH = ART_H, round = false, voidCount: VoidCount = 0, viewFromBelow = false): SolidHive {
  const scene = new Scene();
  const camera = makeSolidCamera(viewW, viewH, viewFromBelow);
  const viewSign = viewFromBelow ? -1 : 1;
  const screenRight = RIGHT.clone().multiplyScalar(viewSign);
  const pointer = new Vector2();
  // Rest the studio panels at the upper-left hover look in studio coordinates.
  const restLight = palette.finish === 'iridescent' ? new Vector2() : new Vector2(-0.5, -0.9 * viewSign);
  const beamPointer = restLight.clone();
  const restGradientY = palette.finish === 'iridescent' ? 0 : -0.3;
  const gradientPointerY = { value: restGradientY };
  let pointerOverArtwork = false;
  const origin = screenToWorld(ART_W / 2, ART_H / 2);
  const corners = hexCorners();
  const jointGeo = new BoxGeometry(BEAM, BEAM, BEAM);
  const rodGeo = new BoxGeometry(EXT - BEAM / 2, BEAM, BEAM);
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
  const parts: Array<{ group: Group; lift: Vector3; rods: Rod[]; elbow: Mesh | null; hub: Mesh | null; index: number; mask: string }> = [];
  const cutRods = new Map<string, BufferGeometry>();
  const seat = pickCharacter(tiles);
  const seatEnd = seat ? walk.neighbor(seat.index, seat.arm) : -1;
  const voidSides = tiles.map(() => new Set<number>());
  if (voidCount > 0) {
    let candidates = tiles.flatMap(({ name }, index) =>
      [...name].flatMap((digit, side) => {
        const neighbor = walk.neighbor(index, side);
        const opposite = (side + 3) % 6;
        if (digit !== '1' || neighbor < 0 || tiles[neighbor].name[opposite] !== '1') return [];
        if (seat && (index === seat.index || neighbor === seat.index || index === seatEnd || neighbor === seatEnd)) return [];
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
    uView: { value: VIEW.clone().multiplyScalar(viewSign) },
    uOrbitAmount: { value: 0 },
  };
  const beamDefines = palette.finish === 'iridescent' ? { IRIDESCENT: 1 } : {};
  const studioPastel = { value: 1 };

  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index];
    if (tile.name === '000000') continue;
    const cx = tile.x + TILE_W / 2;
    const cy = tile.y + TILE_H / 2;
    const patterns = voidSides[index];
    for (const [layer, mask] of tile.layers.entries()) {
      const open = [...mask].map((digit) => digit === '1');
      const roundedArms = round && elbowArms(open);
      const material = new ShaderMaterial({
        uniforms: {
          uOrigin: { value: origin },
          uRight: { value: screenRight },
          uDown: { value: DOWN },
          uSpan: { value: 20 },
          uHalf: { value: BEAM / 2 },
          uGapNeg: { value: [0, 1, 2].map((side) => Number(open[side] && patterns.has(side))) },
          uGapPos: { value: [3, 4, 5].map((side) => Number(open[side] && patterns.has(side))) },
          uTopMid: { value: srgb(palette.topMid) },
          uTopLow: { value: srgb(palette.topLow) },
          uBlush: { value: srgb(palette.blush) },
          uHasNeg: { value: [0, 1, 2].map((side) => (open[side] ? 1 : 0)) },
          uHasPos: { value: [3, 4, 5].map((side) => (open[side] ? 1 : 0)) },
          uPointer: { value: beamPointer },
          uTop: { value: srgb(palette.top) },
          uFaceOrder: { value: palette.faceOrder ?? [0, 1, 2] },
          uStudioSide: { value: viewSign },
          uGradientPointerY: gradientPointerY,
          uStudioPastel: studioPastel,
          uWarm: { value: srgb(palette.right) },
          uCool: { value: srgb(palette.left) },
          uLow: { value: srgb(palette.low) },
          uShade: { value: srgb(palette.shade) },
          uBg: { value: srgb(palette.background) },
          uCenter: { value: new Vector3() },
          ...shared,
        },
        vertexShader: SOLID_VERT,
        fragmentShader: SOLID_FRAG,
        defines: beamDefines,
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
          // Plates already end at their slot boundaries. A cell-edge plane
          // would slice diagonally through their square faces during assembly.
          clippingPlanes: sides.filter((side) => !patterns.has(side)).map((side) => planes[EDGE_DIGIT.indexOf(side)]),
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
      const part: (typeof parts)[number] = { group, lift: new Vector3(), rods: [], elbow: null, hub: null, index, mask };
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

  // Temporarily hide characters while preserving each token's seeded placement.
  const characterRendering = { enabled: false };
  const figure = characterRendering.enabled && seat ? makeHiveFigure(seat.name, palette.finish === 'iridescent') : undefined;
  if (seat && figure) {
    figure.group.position.copy(DIR[seat.arm]).multiplyScalar(4.1).addScaledVector(DIR[seat.normal], BEAM / 2);
    const up = DIR[seat.normal];
    const forward = DIR[seat.name === 'Gazer' ? seat.flank : seat.arm];
    const right = up.clone().cross(forward);
    figure.group.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, up, forward));
    // Seat the hips on the beam and let the lower legs clear the lip.
    if (seat.name === 'Gazer') figure.group.position.addScaledVector(forward, HUB - .34);
    const part = parts.find(({ index, mask }) => index === seat.index && mask[seat.arm] === '1')!;
    part.group.add(figure.group);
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
    color: new Color(palette.grid),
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
      uPointer: { value: pointer },
      uBg: { value: srgb(palette.background) },
      uTop: { value: srgb(palette.top) },
      uWarm: { value: srgb(palette.right) },
      uCool: { value: srgb(palette.left) },
      uLow: { value: srgb(palette.low) },
      uRest: { value: camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse) },
      uGrid: { value: srgb(palette.grid) },
      uShade: { value: srgb(palette.shade) },
      uField: { value: 0 },
      uTime: { value: 0 },
      uPx: { value: PX },
      uArtCenter: { value: new Vector2(ART_W / 2, ART_H / 2) },
      uViewSign: { value: viewSign },
      uCursor: { value: new Vector2(1e5, 1e5) },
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
  // A figure can extend across the cell seam. Align its entire support exactly
  // as we do for a stack of plates, including the depth of crossing layers.
  const alignedSides = voidSides.map(sides => new Set(sides));
  if (seat && seatEnd >= 0) {
    alignedSides[seat.index].add(seat.arm);
    alignedSides[seatEnd].add((seat.arm + 3) % 6);
  }
  const restLift = parts.map(part => {
    const layers = tiles[part.index].layers;
    for (const side of alignedSides[part.index]) {
      // Both ends must agree on the depth of the patterned rod, including
      // when either end belongs to a weave. Keep its crossing behind it.
      const layer = layers.indexOf(part.mask);
      const separation = (layer - (layers.length - 1) / 2) * BEAM * 2 * viewSign;
      const characterSupport = seat && (part.index === seat.index || part.index === seatEnd);
      const crossingDepth = part.mask[side] === '1' ? 0 : -BEAM * 2 * (characterSupport ? 1 : viewSign);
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
    mesh.geometry = geo;
    mesh.visible = true;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
  };
  const finishRod = (rod: Rod) => rod.meshes.forEach((_, index) => finishSegment(rod, index));
  for (const part of parts) {
    for (const rod of part.rods) finishRod(rod);
  }

  const assemble = (seconds: number) => {
    const done = seconds >= buildTime;
    shared.uAssembled.value = done;
    if (!done && plateLoopStart !== undefined) {
      plateLoopStart = undefined;
      for (const plate of plateTurns) plate.mesh.quaternion.identity();
    }
    if (figure) figure.group.visible = done;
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
    gridMat.opacity = GRID * (1 - amount);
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
    shared.uSnap.value = live.snap;
    groundMat.uniforms.uNight.value = live.night;
    groundMat.uniforms.uField.value = live.field;
    groundMat.uniforms.uTime.value = live.time;
    groundMat.uniforms.uCursor.value.set(live.cursor.x * viewSign, live.cursor.y);
  };

  return {
    orbit,
    tick,
    assemble,
    buildTime,
    scene,
    tease: new Vector2(walk.tease.x, walk.tease.y * viewSign),
    camera,
    setPointer(x, y) {
      pointerOverArtwork = true;
      pointer.set(x, y);
      beamPointer.set(x, y);
      gradientPointerY.value = y;
    },
    togglePastelFinish() {
      if (palette.finish === 'iridescent') return;
      studioPastel.value = 1 - studioPastel.value;
      if (!pointerOverArtwork) {
        beamPointer.copy(studioPastel.value ? restLight : pointer);
        gradientPointerY.value = studioPastel.value ? restGradientY : 0;
      }
    },
    resetPointer() {
      pointerOverArtwork = false;
      pointer.set(0, 0);
      beamPointer.copy(palette.finish === 'iridescent' || studioPastel.value ? restLight : pointer);
      gradientPointerY.value = studioPastel.value ? restGradientY : 0;
    },
    groups,
    bases,
    dispose: () => {
      figure?.dispose();
      jointGeo.dispose();
      rodGeo.dispose();
      for (const elbow of elbows.values()) elbow.dispose();
      for (const rod of cutRods.values()) rod.dispose();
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
  palette: Palette,
  target: HTMLCanvasElement,
  width: number,
  height: number,
  token: { ok: boolean },
  round = false,
  voidCount: VoidCount = 0,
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
    const hive = buildHive(tiles, palette, ART_W, ART_H, round, voidCount, viewFromBelow);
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
