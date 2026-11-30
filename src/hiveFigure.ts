import { DoubleSide, Sprite, SpriteMaterial, SRGBColorSpace, TextureLoader } from 'three';
import type { Texture } from 'three';

const FIGURES = {
  Wanderer: {
    url: new URL('./wanderer.png', import.meta.url).href,
    width: 256, height: 384, anchorX: 70, anchorY: 256, spriteHeight: 5.4,
  },
  Gazer: {
    url: new URL('./gazer.png', import.meta.url).href,
    width: 256, height: 256, anchorX: 65, anchorY: 152, spriteHeight: 4,
  },
};
type Figure = keyof typeof FIGURES;
type Facings = Record<'left' | 'right', Texture>;
const loader = new TextureLoader();
const loaded: Partial<Record<Figure, Facings>> = {};

function loadFigure(figure: Figure) {
  return loader.loadAsync(FIGURES[figure].url).then((texture) => {
    texture.colorSpace = SRGBColorSpace;
    // The hive camera uses an inverted vertical frustum.
    texture.repeat.y = -1;
    texture.offset.y = 1;
    const mirrored = texture.clone();
    mirrored.repeat.x = -1;
    mirrored.offset.x = 1;
    loaded[figure] = { left: texture, right: mirrored };
  }).catch(() => undefined);
}

export const hiveFigureReady = Promise.all([loadFigure('Wanderer'), loadFigure('Gazer')]);

export function makeHiveFigure(figure: Figure, mirrored: boolean, rotation: number) {
  const { width, height, anchorX, anchorY, spriteHeight } = FIGURES[figure];
  const facing = mirrored ? 'right' : 'left';
  const material = new SpriteMaterial({
    map: loaded[figure]?.[facing] ?? null,
    visible: Boolean(loaded[figure]),
    transparent: true,
    // The inverted frustum also reverses the billboard's triangle winding.
    side: DoubleSide,
    depthTest: false,
    depthWrite: false,
    rotation,
  });
  const group = new Sprite(material);
  const x = anchorX / width;
  group.center.set(mirrored ? 1 - x : x, anchorY / height);
  group.scale.set(spriteHeight * width / height, spriteHeight, 1);
  group.renderOrder = 1;
  let disposed = false;

  if (!loaded[figure]) {
    void hiveFigureReady.then(() => {
      const textures = loaded[figure];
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
