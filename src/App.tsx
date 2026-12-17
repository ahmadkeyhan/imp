import { useEffect, useRef, useState } from 'react';
import { initBoot } from './bootloader.ts';
import type { BootContext } from './bootloader.ts';
import { hiveFeatures } from './features.ts';
import { HiveThree } from './HiveThree.tsx';
import { generateHive } from './hive.ts';
import type { Hive } from './hive.ts';
import { pickStyle } from './style.ts';
import type { Style } from './style.ts';
import { STROKE_PREVIEW_BACKGROUND, type InkMapping } from './solidScene.ts';

const UNWRAP_PREVIEW_SEED = '163458bd7ec18171f07351a0be289ffaac88a5be67679f32ae01fe0524450d22';

export default function App() {
  const bootRef = useRef<BootContext | null>(null);
  const hiveRef = useRef<{ hive: Hive; art: Style } | null>(null);
  if (!bootRef.current) bootRef.current = initBoot();
  if (!hiveRef.current) {
    const hive = generateHive(bootRef.current.rnd);
    hiveRef.current = { hive, art: pickStyle(bootRef.current.rnd) };
  }

  const { hive, art } = hiveRef.current;
  const capture = bootRef.current.isCapture;
  const params = new URLSearchParams(location.search);
  const requestedMapping = params.get('uv');
  const inkMapping: InkMapping = params.get('ink') === '0' ? 'strokes' : requestedMapping === 'face'
    ? 'face'
    : requestedMapping === 'atlas' && window.$bootloader.hash === UNWRAP_PREVIEW_SEED ? 'atlas' : 'seamless';
  const [box, setBox] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));

  useEffect(() => {
    const onResize = () => setBox({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const background = inkMapping === 'strokes' ? STROKE_PREVIEW_BACKGROUND : art.ink.background;
    document.documentElement.style.background = background;
    document.body.style.background = background;
    bootRef.current?.setFeatures(hiveFeatures(hive, art));
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => bootRef.current?.capture());
    });
    return () => cancelAnimationFrame(frame);
  }, [hive, art, inkMapping]);

  return (
    <>
      <HiveThree tiles={hive.tiles} ink={art.ink} voidCount={art.void} round={art.corners === 'Round'} viewFromBelow={art.viewFromBelow} width={box.width} height={box.height} animate={!capture} inkMapping={inkMapping} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} />
      {/* <HiveMark tiles={hive.tiles} art={art} width={width} height={height} style={frame} /> */}
    </>
  );
}
