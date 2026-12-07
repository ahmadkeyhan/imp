import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Vector2, WebGLRenderer, SRGBColorSpace } from 'three';
import { ART_H, ART_W, type Tile } from './hive.ts';
import type { Palette, VoidCount } from './style.ts';
import { buildHive, REST_ANGLE } from './solidScene.ts';
import { ease, frameScale, FULL_REVEAL_HOLD, revealTurn } from './solidView.ts';
import type { createTokenGif } from './tokenGif.ts';

const MAX_YAW = 1.25;
const MAX_PITCH = 0.85;
const TEASE_AT = 7; // Seconds before the one-time preview turn.
const ORBIT_FLASH_MIN_ANGLE = 0.015;
const SETTLE_SPEED = 0.12;

const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));

export function HiveThree({ tiles, palette, round = false, voidCount = 0, viewFromBelow = false, width, height, animate = false, style }: {
  tiles: Tile[];
  palette: Palette;
  /** Round the two-arm corners. Joints of three or more stay sharp boxes. */
  round?: boolean;
  voidCount?: VoidCount;
  viewFromBelow?: boolean;
  width: number;
  height: number;
  /** The live piece: rise, light, comb and orbit. Off for capture. */
  animate?: boolean;
  style?: CSSProperties;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Outlives a resize, so going fullscreen does not replay the build.
  const bornRef = useRef<number | null>(null);
  const duskRef = useRef(new URLSearchParams(location.search).get('dusk') === '1');
  const nightRef = useRef(duskRef.current ? 1 : 0);
  // When the current build began, in ms after `born`. Done: it has finished.
  const buildRef = useRef({ from: 0, done: false });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * 1.5, 3));
    renderer.setSize(width, height);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const scale = frameScale(width, height);
    const hive = buildHive(tiles, palette, width / scale, height / scale, round, voidCount, viewFromBelow);
    bornRef.current ??= performance.now();
    const born = bornRef.current;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cursor = new Vector2(1e5, 1e5);

    // Orbit state. Held: follows the hand. Released: a spring brings it home.
    let yaw = 0;
    let pitch = 0;
    let vYaw = 0;
    let vPitch = 0;
    let drag: { x: number; y: number } | null = null;
    let showAt = -1; // start of a scripted reveal, in seconds
    let showSize = 1;
    let teased = calm || performance.now() - born > TEASE_AT * 1000;
    let orbitMoved = false;
    let snapAt = -10;
    let last = performance.now();
    let frame = 0;
    let disposed = false;
    let loadingGif = false;
    let recording: {
      gif: ReturnType<typeof createTokenGif>;
      start: number;
      frame: number;
      frameCount: number;
      frameMs: number;
    } | undefined;

    const draw = (now: number) => {
      const elapsed = now - born;
      const time = elapsed / 1000;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;

      if (animate && !teased && time > TEASE_AT) {
        teased = true;
        showAt = time;
        showSize = 0.13;
      }
      if (showAt >= 0 && !drag) {
        const u = time - showAt;
        const teasing = showSize < 0.5;
        const hold = teasing ? 0.15 : FULL_REVEAL_HOLD;
        const remaining = 2.6 + hold - u;
        const turn = revealTurn(u, hold) * showSize;
        yaw = (teasing ? hive.tease.x : 0.8) * turn;
        pitch = (teasing ? hive.tease.y : -0.38) * turn;
        if (teasing && Math.hypot(yaw, pitch) <= REST_ANGLE) yaw = pitch = 0;
        if (remaining <= 0) {
          showAt = -1;
          yaw = pitch = 0;
        }
      } else if (!drag && (yaw || pitch)) {
        vYaw += (-70 * yaw - 13 * vYaw) * dt;
        vPitch += (-70 * pitch - 13 * vPitch) * dt;
        yaw += vYaw * dt;
        pitch += vPitch * dt;
        if (Math.hypot(yaw, pitch) < 0.006 && Math.hypot(vYaw, vPitch) < SETTLE_SPEED) yaw = pitch = vYaw = vPitch = 0;
      }
      const angle = Math.hypot(yaw, pitch);
      if (angle > ORBIT_FLASH_MIN_ANGLE) orbitMoved = true;
      if (orbitMoved && !drag && angle === 0) {
        orbitMoved = false;
        snapAt = time;
      }

      const building = animate && (!calm || recording !== undefined) && !buildRef.current.done;
      const buildAt = (elapsed - buildRef.current.from) / 1000;
      // A hand on the piece ends the build at once: the view that opens needs it whole.
      if (building && (drag || yaw || pitch)) {
        hive.assemble(hive.buildTime);
        buildRef.current.done = true;
      }
      const amount = hive.orbit(yaw, pitch, dt);
      if (building && !buildRef.current.done) {
        hive.assemble(buildAt);
        if (buildAt >= hive.buildTime) {
          buildRef.current.done = true;
          snapAt = time; // the last run lands: it closes, and cannot
        }
      }
      if (animate) {
        hive.tick({
          time: calm && !recording ? 0 : time,
          field: recording ? 0 : ease((time - 0.5) / 2.2) * (1 - amount * 0.65),
          night: (nightRef.current += ((duskRef.current ? 1 : 0) - nightRef.current) * Math.min(1, dt * 4)),
          snap: Math.exp(-(time - snapAt) * 4.5),
          cursor,
        });
      }
      for (let i = 0; i < hive.groups.length; i++) hive.groups[i].group.position.copy(hive.bases[i]);
      renderer.localClippingEnabled = building && !buildRef.current.done;
      renderer.render(hive.scene, hive.camera);
    };

    const aim = (event: PointerEvent) => {
      const rect = host.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      hive.setPointer(
        clamp(((event.clientX - rect.left) / rect.width - 0.5) * 2, 1),
        clamp(((event.clientY - rect.top) / rect.height - 0.5) * 2, 1),
      );
      // Pointer in artboard pixels, measured from the middle of the board.
      cursor.set(
        (event.clientX - rect.left - rect.width / 2) / scale,
        (event.clientY - rect.top - rect.height / 2) / scale,
      );
      if (cursor.length() > ART_W + ART_H) cursor.setLength(ART_W + ART_H);
    };
    const onMove = (event: PointerEvent) => {
      aim(event);
      if (!drag) return;
      const k = 3.2 / Math.min(width, height);
      yaw = clamp(yaw - (event.clientX - drag.x) * k, MAX_YAW);
      pitch = clamp(pitch + (event.clientY - drag.y) * k, MAX_PITCH);
      drag = { x: event.clientX, y: event.clientY };
    };
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || recording) return;
      aim(event);
      drag = { x: event.clientX, y: event.clientY };
      showAt = -1;
      teased = true;
      vYaw = vPitch = 0;
      host.setPointerCapture(event.pointerId);
      host.style.cursor = 'grabbing';
    };
    const onUp = () => {
      drag = null;
      host.style.cursor = 'grab';
    };
    const onLeave = () => {
      cursor.set(1e5, 1e5);
      hive.resetPointer();
    };
    const reveal = () => {
      if (drag || showAt >= 0 || recording) return;
      teased = true;
      showSize = 1;
      showAt = (performance.now() - born) / 1000;
    };
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === 's') {
        if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || loadingGif || recording || drag) return;
        event.preventDefault();
        loadingGif = true;
        void import('./tokenGif.ts')
          .then(({ createTokenGif, GIF_FRAME_COUNT, GIF_FRAME_MS }) => {
            if (disposed || drag) return;
            const gif = createTokenGif(renderer.domElement, palette.background);
            const start = performance.now();
            recording = { gif, start, frame: 0, frameCount: GIF_FRAME_COUNT, frameMs: GIF_FRAME_MS };
            buildRef.current = { from: start - born, done: false };
            yaw = pitch = vYaw = vPitch = 0;
            orbitMoved = false;
            snapAt = -10;
            teased = true;
            showSize = 1;
            showAt = (start - born) / 1000 + hive.buildTime + 0.6;
          })
          .catch((error: unknown) => console.error('Could not record token GIF', error))
          .finally(() => { loadingGif = false; });
      } else if (key === 'r') {
        // Build it again.
        if (!recording && !drag && !yaw && !pitch && showAt < 0) {
          teased = true;
          buildRef.current = { from: performance.now() - born, done: false };
        }
      } else if (event.code === 'Space') {
        event.preventDefault();
        reveal();
      } else if (key === 'd') {
        duskRef.current = !duskRef.current;
      } else if (key === 'b' && !event.repeat) {
        hive.togglePastelFinish();
      } else if (key === 'f') {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.().catch(() => {});
      }
    };

    draw(performance.now());
    if (animate) {
      host.style.cursor = 'grab';
      host.style.touchAction = 'none';
      host.addEventListener('pointermove', onMove);
      host.addEventListener('pointerdown', onDown);
      host.addEventListener('pointerup', onUp);
      host.addEventListener('pointercancel', onUp);
      host.addEventListener('pointerleave', onLeave);
      host.addEventListener('dblclick', reveal);
      window.addEventListener('keydown', onKey);
      const loop = (now: number) => {
        if (recording) {
          const sampleAt = recording.start + recording.frame * recording.frameMs;
          if (now >= sampleAt) {
            try {
              draw(sampleAt);
              recording.gif.captureFrame();
              recording.frame++;
              if (recording.frame === recording.frameCount) {
                recording.gif.download();
                recording = undefined;
              }
            } catch (error) {
              recording = undefined;
              console.error('Could not record token GIF', error);
            }
          }
        } else {
          draw(now);
        }
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
    } else {
      draw(performance.now());
    }

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointerup', onUp);
      host.removeEventListener('pointercancel', onUp);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('dblclick', reveal);
      window.removeEventListener('keydown', onKey);
      host.removeChild(renderer.domElement);
      hive.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    };
  }, [tiles, palette, round, voidCount, viewFromBelow, width, height, animate]);

  return <div ref={hostRef} style={{ width, height, ...style }} />;
}
