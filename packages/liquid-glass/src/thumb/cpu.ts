/**
 * The thumb pass on the CPU: every pixel of the viewport through
 * `shadeThumbPixel`. Used when there is no WebGL2. Free of the DOM apart
 * from `renderThumbCanvas`, which reads the scene canvas and writes the
 * visible one.
 */

import { boxBlurRgba } from "../render/cpu/render-utils";
import type { GlassThumbLens } from "./look";
import { resolveThumbOptics, thumbBlur } from "./optics";
import { shadeThumbPixel, type ThumbSceneSampler, type ThumbShape } from "./shade";
import type { ThumbViewport } from "./geometry";

/**
 * A sampler over straight RGBA bytes laid out as a `width` × `height` image
 * that covers `sceneWidth` × `sceneHeight` CSS px: bilinear, clamped at the
 * edges, the way the GPU reads its scene texture.
 */
export function createThumbSceneSampler(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sceneWidth: number,
  sceneHeight: number,
): ThumbSceneSampler {
  const maxX = width - 1;
  const maxY = height - 1;
  return (x, y, out) => {
    // Texel centres sit at half-integers, as in a texture.
    const u = Math.min(Math.max(x / sceneWidth, 0), 1) * width - 0.5;
    const v = Math.min(Math.max(y / sceneHeight, 0), 1) * height - 0.5;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const fx = u - x0;
    const fy = v - y0;
    const xa = Math.min(Math.max(x0, 0), maxX);
    const xb = Math.min(Math.max(x0 + 1, 0), maxX);
    const ya = Math.min(Math.max(y0, 0), maxY);
    const yb = Math.min(Math.max(y0 + 1, 0), maxY);
    const i00 = (ya * width + xa) * 4;
    const i10 = (ya * width + xb) * 4;
    const i01 = (yb * width + xa) * 4;
    const i11 = (yb * width + xb) * 4;
    for (let c = 0; c < 3; c += 1) {
      const top = rgba[i00 + c] + (rgba[i10 + c] - rgba[i00 + c]) * fx;
      const bottom = rgba[i01 + c] + (rgba[i11 + c] - rgba[i01 + c]) * fx;
      out[c] = (top + (bottom - top) * fy) / 255;
    }
  };
}

/**
 * Shades the whole viewport. Returns straight (not premultiplied) RGBA
 * bytes, `viewport.pixelWidth` × `viewport.pixelHeight`, ready for an
 * `ImageData`.
 */
export function shadeThumbPixels(
  shape: ThumbShape,
  lens: GlassThumbLens,
  viewport: ThumbViewport,
  sample: ThumbSceneSampler,
): Uint8ClampedArray {
  const { pixelWidth, pixelHeight } = viewport;
  const pixel = viewport.width / pixelWidth;
  const out = new Uint8ClampedArray(pixelWidth * pixelHeight * 4);
  const shaded = new Float32Array(4);
  // The library's lens over this box, worked out once for the whole draw.
  const optics = resolveThumbOptics(lens.look, shape);
  for (let y = 0; y < pixelHeight; y += 1) {
    const cssY = viewport.top + ((y + 0.5) / pixelHeight) * viewport.height;
    for (let x = 0; x < pixelWidth; x += 1) {
      const cssX = viewport.left + ((x + 0.5) / pixelWidth) * viewport.width;
      shadeThumbPixel(cssX, cssY, shape, lens, pixel, sample, shaded, optics);
      const alpha = shaded[3];
      if (alpha <= 0) continue;
      const index = (y * pixelWidth + x) * 4;
      out[index] = Math.round((shaded[0] / alpha) * 255);
      out[index + 1] = Math.round((shaded[1] / alpha) * 255);
      out[index + 2] = Math.round((shaded[2] / alpha) * 255);
      out[index + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

export interface ThumbCanvasRenderInput {
  /** The visible canvas. */
  canvas: HTMLCanvasElement;
  /** The scene behind the glass, drawn at `sceneWidth` × `sceneHeight` CSS px. */
  scene: HTMLCanvasElement;
  sceneWidth: number;
  sceneHeight: number;
  shape: ThumbShape;
  lens: GlassThumbLens;
  viewport: ThumbViewport;
  /** Scene pixels per CSS px: what the look's blur is measured against. Default 1. */
  pixelRatio?: number;
}

/** Draws the thumb pass into `canvas` on the CPU. False without 2D contexts. */
export function renderThumbCanvas(input: ThumbCanvasRenderInput): boolean {
  const { canvas, scene, viewport } = input;
  const sceneCtx = scene.getContext("2d", { alpha: true, willReadFrequently: true });
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!sceneCtx || !ctx || scene.width <= 0 || scene.height <= 0) return false;
  if (canvas.width !== viewport.pixelWidth || canvas.height !== viewport.pixelHeight) {
    canvas.width = viewport.pixelWidth;
    canvas.height = viewport.pixelHeight;
  }
  const pixels = sceneCtx.getImageData(0, 0, scene.width, scene.height);
  // The look's blur, as the lens renderer blurs: a box of this many scene pixels, on the
  // bytes just read (the scene canvas itself is kept from draw to draw, sharp).
  const blurRadius = Math.round(thumbBlur(input.lens.look) * Math.max(1, input.pixelRatio ?? 1));
  if (blurRadius > 0) boxBlurRgba(pixels.data, scene.width, scene.height, blurRadius);
  const sample = createThumbSceneSampler(
    pixels.data,
    scene.width,
    scene.height,
    input.sceneWidth,
    input.sceneHeight,
  );
  const shaded = shadeThumbPixels(input.shape, input.lens, viewport, sample);
  const image = ctx.createImageData(viewport.pixelWidth, viewport.pixelHeight);
  image.data.set(shaded);
  ctx.putImageData(image, 0, 0);
  return true;
}
