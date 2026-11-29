import { DoubleSide, Sprite, SpriteMaterial, SRGBColorSpace, TextureLoader } from 'three';
import type { Texture } from 'three';

const imageUrl = new URL('./hive-figure.png', import.meta.url).href;
const FOOT_X = 70;
const FOOT_Y = 256;
const WIDTH = 256;
const HEIGHT = 384;
const SPRITE_HEIGHT = 5.4;
const loader = new TextureLoader();
let loaded: Record<'left' | 'right', Texture> | undefined;

export const hiveFigureReady = loader.loadAsync(imageUrl).then((texture) => {
  texture.colorSpace = SRGBColorSpace;
  // The hive camera uses an inverted vertical frustum.
  texture.repeat.y = -1;
  texture.offset.y = 1;
  const mirrored = texture.clone();
  mirrored.repeat.x = -1;
  mirrored.offset.x = 1;
  loaded = { left: texture, right: mirrored };
  return loaded;
}).catch(() => undefined);

export function makeHiveFigure(mirrored: boolean, rotation: number) {
  const facing = mirrored ? 'right' : 'left';
  const material = new SpriteMaterial({
    map: loaded?.[facing] ?? null,
    visible: Boolean(loaded),
    transparent: true,
    // The inverted frustum also reverses the billboard's triangle winding.
    side: DoubleSide,
    depthTest: false,
    depthWrite: false,
    rotation,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      #ifdef USE_MAP
        // The baked shadow is lighter than the boots where the two meet.
        float body = 1.0;
        if (vMapUv.y < ${1 - 242 / HEIGHT}) {
          body = (1.0 - smoothstep(0.04, 0.058, sampledDiffuseColor.r))
            * smoothstep(${1 - 266 / HEIGHT}, ${1 - 261 / HEIGHT}, vMapUv.y);
        }
        // Blending black at partial alpha darkens the underlying beam color.
        diffuseColor.rgb *= body;
        diffuseColor.a *= mix(0.56, 1.0, body);
      #endif
    `);
  };
  const group = new Sprite(material);
  const footX = FOOT_X / WIDTH;
  group.center.set(mirrored ? 1 - footX : footX, FOOT_Y / HEIGHT);
  group.scale.set(SPRITE_HEIGHT * WIDTH / HEIGHT, SPRITE_HEIGHT, 1);
  group.renderOrder = 1;
  let disposed = false;

  if (!loaded) {
    void hiveFigureReady.then((textures) => {
      if (disposed || !textures) return;
      material.map = textures[facing];
      material.visible = true;
      material.needsUpdate = true;
    });
  }

  return {
    group,
    dispose: () => {
      disposed = true;
      material.dispose();
    },
  };
}
