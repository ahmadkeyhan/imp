import * as T from 'three';
import { generateHive, NEIGHBORS, ART_W, ART_H } from '../src/hive.ts';
import { seeded } from '../src/seed.ts';
import { pickStyle } from '../src/style.ts';
import { buildHive } from '../src/solidScene.ts';
import { VIEW } from '../src/solidView.ts';

const seed = '9dbc6a92d47f3bf0d486092adba2ca213e32c3cb7c2a70b91d7a9c1e4cbc845f';
const rnd = seeded(seed);
const { tiles } = generateHive(rnd);
const style = pickStyle(rnd);
const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1.5);
renderer.setSize(400, 435);
renderer.setClearColor(style.palette.background);
const v = (x,y,z) => new T.Vector3(x,y,z);
const axes = [v(-1,0,0),v(0,-1,0),v(0,0,-1),v(1,0,0),v(0,1,0),v(0,0,1)];
const side = (a,b) => NEIGHBORS.findIndex(([q,r]) => tiles[a].q+q===tiles[b].q && tiles[a].r+r===tiles[b].r);

function study(kind) {
  const hive = buildHive(tiles,style.palette,ART_W,ART_H,false,0);
  const layers = tiles.map(()=>[]);
  let index=0;
  tiles.forEach((tile,i)=>{if(tile.name!=='000000') for(const mask of tile.layers) layers[i].push({mask,group:hive.groups[index++].group});});
  const layer = (i,s) => layers[i].find(entry=>entry.mask[s]==='1');
  const route = kind==='ladder' ? [9,10,11] : kind==='bridge' ? [0,4,9] : [12,7,3,0,4,9,13];
  const scene=hive.scene;
  scene.add(new T.HemisphereLight(0xfff5e9,0x78648b,2));
  const light=new T.DirectionalLight(0xfff4dc,2.1);light.position.set(-3,-8,5);scene.add(light);
  const additions=new T.Group();scene.add(additions);
  function mesh(geo,color,at,options={}) {
    const m=new T.Mesh(geo,new T.MeshStandardMaterial({color,side:T.DoubleSide,...options}));
    m.position.copy(at); additions.add(m);return m;
  }
  function strand(a,b,r,color) {
    const delta=b.clone().sub(a);
    const m=mesh(new T.CylinderGeometry(r,r,delta.length(),8),color,a.clone().lerp(b,.5));
    m.quaternion.setFromUnitVectors(v(0,1,0),delta.normalize());
  }
  function hideArm(i,s) {
    const {mask,group}=layer(i,s);
    group.children[1+[...mask.slice(0,s)].filter(c=>c==='1').length].visible=false;
  }
  const p=layer(route[0],side(route[0],route[1])).group.position.clone();
  const points=[p];
  for(let k=1;k<route.length;k++) points.push(points[k-1].clone().addScaledVector(axes[side(route[k-1],route[k])],12));
  // Center the replacement in the same depth range as the original run.
  const offset=layer(route.at(-1),side(route.at(-1),route.at(-2))).group.position.clone().sub(points.at(-1)).dot(VIEW)/2;
  points.forEach(pt=>pt.addScaledVector(VIEW,offset));
  renderer.render(scene,hive.camera);
  const before=renderer.domElement.toDataURL();
  if(kind==='waterfall'){
    for(let k=0;k<route.length;k++){
      const s=side(route[k],route[k===0?1:k-1]);
      layer(route[k],s).group.position.copy(points[k]);
    }
    hideArm(12,4);hideArm(13,1);
    const surface=points.map(pt=>pt.clone().add(v(0,-1.75,0)));
    const water=0x468f99;
    for(let k=1;k<surface.length;k++){
      const a=surface[k-1],b=surface[k],alongX=Math.abs(a.x-b.x)>1;
      mesh(new T.BoxGeometry(alongX?14.15:2.15,.07,alongX?2.15:14.15),water,a.clone().lerp(b,.5),{roughness:.16});
      for(const sign of [-1,1]){
        const margin=alongX?v(0,0,1.28*sign):v(1.28*sign,0,0);
        mesh(new T.BoxGeometry(alongX?12:.32,.38,alongX?.32:12),style.palette.topMid,a.clone().lerp(b,.5).add(margin).add(v(0,-.12,0)));
      }
    }
    const lip=surface[0].clone().add(v(1.78,0,0));
    for(let n=0;n<29;n++){
      const t=n/28, z=(t-.5)*2.15, a=lip.clone().add(v(0,0,z)), b=a.clone().add(v(.32,1,0)), c=b.clone().add(v(.09,11,.09*Math.sin(n)));
      const tint=[0x9dd4d1,0x62a9b8,0xe0f4ed,0x83bfca][(n*7+Math.floor(n/5))%4];
      strand(a,b,.065,tint);strand(b,c,.065,tint);
      mesh(new T.SphereGeometry(.12+.09*Math.abs(Math.sin(n)),8,6),0xd2ebe7,c);
    }
  }else{
    for(let k=1;k<route.length;k++){hideArm(route[k-1],side(route[k-1],route[k]));hideArm(route[k],side(route[k],route[k-1]));}
    layer(route[1],side(route[1],route[0])).group.children[0].visible=false;
    const vertical=kind==='ladder', dir=axes[side(route[0],route[1])];
    const start=p.clone().addScaledVector(dir,1.7),length=20.6;
    const point=(t,z,h=0)=>start.clone().addScaledVector(dir,length*t).add(v(0,(vertical?0:2.5*Math.sin(Math.PI*t))+h,z));
    for(const sign of [-1,1]){
      for(let k=0;k<20;k++){
        strand(point(k/20,sign*1.28),point((k+1)/20,sign*1.28),.13,0x806041);
        if(!vertical) strand(point(k/20,sign*1.34,-1.65),point((k+1)/20,sign*1.34,-1.65),.09,0x92704c);
      }
      if(!vertical)for(let k=0;k<=4;k++)strand(point(k/4,sign*1.28),point(k/4,sign*1.34,-1.65),.08,0x7a593e);
    }
    const count=vertical?9:17;
    for(let n=0;n<count;n++){
      const t=(n+.5)/count;
      const plate=mesh(new T.BoxGeometry(vertical?1.12:.99,vertical?.26:.23,3.05),vertical?style.palette.topLow:[0xad825e,0xb78f69,0x997455][n%3],point(t,0));
      if(!vertical)plate.rotation.z=Math.atan(2.5*Math.PI*Math.cos(Math.PI*t)/length);
    }
  }
  renderer.render(scene,hive.camera);
  const after=renderer.domElement.toDataURL();
  const card=document.querySelector('#'+kind),img=card.querySelector('img'),button=card.querySelector('button');
  img.src=after;
  button.onclick=()=>{const original=button.textContent==='Show original';img.src=original?before:after;button.textContent=original?'Show sketch':'Show original';};
  hive.dispose();
}
for(const kind of ['ladder','waterfall','bridge'])study(kind);
renderer.dispose();
