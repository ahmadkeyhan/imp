import { GIFEncoder, applyPalette, quantize } from 'gifenc';

export const GIF_FRAME_MS = 50;
export const GIF_FRAME_COUNT = 10_000 / GIF_FRAME_MS;

export function createTokenGif(source: HTMLCanvasElement, background: string) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!context) throw new Error('Could not create the GIF capture canvas');

  const gif = GIFEncoder();
  const { width, height } = canvas;
  context.fillStyle = background;

  return {
    captureFrame() {
      context.fillRect(0, 0, width, height);
      context.drawImage(source, 0, 0);
      const rgba = context.getImageData(0, 0, width, height).data;
      const palette = quantize(rgba, 256);
      gif.writeFrame(applyPalette(rgba, palette), width, height, { palette, delay: GIF_FRAME_MS });
    },
    download() {
      gif.finish();
      const url = URL.createObjectURL(new Blob([gif.bytes()], { type: 'image/gif' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'token.gif';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    },
  };
}
