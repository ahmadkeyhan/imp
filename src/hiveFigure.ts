import { BackSide, BufferGeometry, Float32BufferAttribute, Group, LatheGeometry, Mesh, ShaderMaterial, SphereGeometry, Vector2, Vector3 } from 'three';
import gazerMesh from './gazerMesh.json';

type Figure = 'Gazer' | 'Wanderer';

// The support plane is local Y=0. Local +Z points along the walk or over the ledge.
export function makeHiveFigure(name: Figure, midnight: boolean) {
  const group = new Group();
  group.name = name;
  const sphere = new SphereGeometry(1, 28, 20);
  const cloak = new LatheGeometry([
    [0, .85], [.52, .85], [.59, .94], [.55, 1.16], [.46, 1.53],
    [.42, 1.86], [.39, 2.06], [.30, 2.16], [.19, 2.20], [0, 2.20],
  ].map(([r,y]) => new Vector2(r,y)), 36);
  function finish(warm: boolean) {
    return new ShaderMaterial({
      // Match the inverted orthographic frustum used by the beam meshes.
      side: BackSide,
      uniforms: { gazer: { value: Number(name === 'Gazer') }, warm: { value: Number(warm) }, midnight: { value: Number(midnight) } },
      vertexShader: `
        varying vec3 surfaceNormal;
        varying float height;
        void main() {
          height = position.y;
          surfaceNormal = normalMatrix * normal;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }`,
      fragmentShader: `
        varying vec3 surfaceNormal;
        varying float height;
        uniform float warm, midnight, gazer;
        void main() {
          vec3 n = normalize(surfaceNormal);
          float light = smoothstep(-.85,.95,dot(n,normalize(vec3(-.45,-.7,.65))));
          float rim = pow(1.-abs(n.z),1.7);
          vec3 robe = mix(vec3(.14,.13,.27),vec3(.32,.47,.62),light);
          robe += rim * mix(vec3(.07,.34,.33),vec3(.36,.10,.19),smoothstep(-.5,.5,n.x));
          vec3 amber = mix(vec3(.89,.34,.19),vec3(1.,.86,.58),light);
          if (gazer > .5) {
            float sideLight = smoothstep(-.45,.85,abs(n.x));
            robe = mix(vec3(.22,.25,.40),mix(vec3(.36,.76,.79),vec3(.67,.47,.64),smoothstep(-.4,.4,n.x)),sideLight*.85);
            amber = mix(vec3(1.,.42,.13),vec3(1.,.86,.63),smoothstep(1.50,2.40,height)*(.68+.32*light));
          }
          amber += rim * vec3(.06,.08,.09);
          float gray = mix(.065,.27,light) + warm*(.12+.12*light) + .08*rim;
          gl_FragColor = vec4(mix(vec3(gray), mix(robe,amber,warm), midnight),1.);
        }`,
    });
  }
  const cloth = finish(false), skin = finish(true);
  if (name === 'Gazer') {
    const addSculpt = (data: typeof gazerMesh.robe, material: ShaderMaterial) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(data.positions, 3));
      geometry.setAttribute('normal', new Float32BufferAttribute(data.normals, 3));
      geometry.setIndex(data.indices);
      group.add(new Mesh(geometry, material));
      return geometry;
    };
    const robeGeometry = addSculpt(gazerMesh.robe, cloth);
    const warmGeometry = addSculpt(gazerMesh.warm, skin);
    sphere.dispose();
    cloak.dispose();
    return { group, dispose() { robeGeometry.dispose(); warmGeometry.dispose(); cloth.dispose(); skin.dispose(); } };
  }
  function oval(x: number,y: number,z: number,rx: number,ry: number,rz: number, material=cloth) {
    const mesh = new Mesh(sphere, material);
    mesh.position.set(x,y,z);
    mesh.scale.set(rx,ry,rz);
    group.add(mesh);
    return mesh;
  }
  function limb(a: Vector3,b: Vector3,r: number) {
    const center = a.clone().lerp(b,.5);
    const mesh = oval(center.x,center.y,center.z,r,a.distanceTo(b)/2+r*.65,r);
    mesh.quaternion.setFromUnitVectors(new Vector3(0,1,0),b.clone().sub(a).normalize());
  }
  const body = new Mesh(cloak,cloth);
  body.scale.z=.82;
  body.rotation.x=.09;
  group.add(body);
  const chin = .10;
  const head=oval(0,2.60,chin,.46,.54,.44,skin);
  head.rotation.x=.06;
  oval(0,2.56,chin+.38,.095,.105,.11,skin);
  for(const hand of [-1,1]) {
    const step = hand*.43;
    const hip = new Vector3(hand*.22,1.13,.04);
    const knee = new Vector3(hand*.23,.59,step*.55+.10);
    const heel = new Vector3(hand*.24,.16,step);
    limb(hip,knee,.17); limb(knee,heel,.14);
    oval(heel.x,.13,step+.10,.17,.13,.27,skin);
    const shoulder = new Vector3(hand*.31,1.98,.13);
    const elbow = new Vector3(hand*.43,1.57,-step*.46);
    const wrist = new Vector3(hand*.43,1.29,-step*.92);
    limb(shoulder,elbow,.145); limb(elbow,wrist,.12);
    oval(wrist.x,wrist.y,wrist.z,.115,.12,.14,skin);
  }
  return { group, dispose() { sphere.dispose(); cloak.dispose(); cloth.dispose(); skin.dispose(); } };
}
