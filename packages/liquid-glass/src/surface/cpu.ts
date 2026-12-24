/**
 * The surface pass on the CPU: every pixel of the viewport through
 * `shadeSurfacePixel`. Used when there is no WebGL2. Free of the DOM apart
 * from `renderSurfaceCanvas`, which reads the scene canvas and writes the
 * visible one.
 */

import { boxBlurRgba } from "../render/cpu/render-utils";
import { createThumbSceneSampler } from "../thumb/cpu";
import type { ThumbViewport } from "../thumb/geometry";
import { resolveThumbOptics } from "../thumb/optics";
import type { ThumbSceneSampler, ThumbShape } from "../thumb/shade";
import { surfaceBlurRadiusPx, surfaceFrostGamma, type GlassSurfaceDraw } from "./look";
import { shadeSurfacePixel } from "./shade";

/**
 * Shades the whole viewport. Returns straight (not premultiplied) RGBA
 * bytes, `viewport.pixelWidth` × `viewport.pixelHeight`, ready for an
 * `ImageData`.
 */
export function shadeSurfacePixels(
  shape: ThumbShape,
  surface: GlassSurfaceDraw,
  viewport: ThumbViewport,
  sample: ThumbSceneSampler,
): Uint8ClampedArray {
  const { pixelWidth, pixelHeight } = viewport;
  const pixel = viewport.width / pixelWidth;
  const out = new Uint8ClampedArray(pixelWidth * pixelHeight * 4);
  const shaded = new Float32Array(4);
  // The library's lens over this box, worked out once for the whole draw.
  const optics = resolveThumbOptics(surface.look, shape);
  for (let y = 0; y < pixelHeight; y += 1) {
    const cssY = viewport.top + ((y + 0.5) / pixelHeight) * viewport.height;
    for (let x = 0; x < pixelWidth; x += 1) {
      const cssX = viewport.left + ((x + 0.5) / pixelWidth) * viewport.width;
      shadeSurfacePixel(cssX, cssY, shape, surface, pixel, sample, shaded, optics);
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

/**
 * Frosts straight RGBA bytes in place the way the GPU's blur stage does:
 * each colour raised to `gamma`, a box blur of `radius` pixels, and (in the
 * sampler `frostedSceneSampler` returns) the inverse power on the way out.
 * Alpha is blurred as it is.
 */
export function frostRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  gamma: number,
): void {
  if (radius <= 0) return;
  if (gamma !== 1) {
    const curve = new Uint8ClampedArray(256);
    for (let value = 0; value < 256; value += 1)
      curve[value] = Math.round(Math.pow(value / 255, gamma) * 255);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = curve[rgba[i]];
      rgba[i + 1] = curve[rgba[i + 1]];
      rgba[i + 2] = curve[rgba[i + 2]];
    }
  }
  boxBlurRgba(rgba, width, height, radius);
}

/** A scene sampler over bytes `frostRgba` frosted with this gamma: undoes the gamma as it reads. */
export function frostedSceneSampler(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sceneWidth: number,
  sceneHeight: number,
  gamma: number,
): ThumbSceneSampler {
  const read = createThumbSceneSampler(rgba, width, height, sceneWidth, sceneHeight);
  if (gamma === 1) return read;
  const inverse = 1 / gamma;
  return (x, y, out) => {
    read(x, y, out);
    out[0] = Math.pow(out[0], inverse);
    out[1] = Math.pow(out[1], inverse);
    out[2] = Math.pow(out[2], inverse);
  };
}

export interface SurfaceCanvasRenderInput {
  /** The visible canvas. */
  canvas: HTMLCanvasElement;
  /** The scene behind the glass, drawn at `sceneWidth` × `sceneHeight` CSS px. */
  scene: HTMLCanvasElement;
  sceneWidth: number;
  sceneHeight: number;
  shape: ThumbShape;
  surface: GlassSurfaceDraw;
  viewport: ThumbViewport;
  /** Scene pixels per CSS px: what the look's frost is measured against. Default 1. */
  pixelRatio?: number;
}

/** Draws the surface pass into `canvas` on the CPU. False without 2D contexts. */
export function renderSurfaceCanvas(input: SurfaceCanvasRenderInput): boolean {
  const { canvas, scene, viewport } = input;
  const sceneCtx = scene.getContext("2d", { alpha: true, willReadFrequently: true });
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!sceneCtx || !ctx || scene.width <= 0 || scene.height <= 0) return false;
  if (canvas.width !== viewport.pixelWidth || canvas.height !== viewport.pixelHeight) {
    canvas.width = viewport.pixelWidth;
    canvas.height = viewport.pixelHeight;
  }
  const pixels = sceneCtx.getImageData(0, 0, scene.width, scene.height);
  // The frost, on the bytes just read (the scene canvas itself is kept from draw to draw, sharp).
  const ratio = Math.max(1, input.pixelRatio ?? 1);
  const radius = surfaceBlurRadiusPx(input.surface.look, ratio);
  const gamma = surfaceFrostGamma(input.surface.look, ratio);
  frostRgba(pixels.data, scene.width, scene.height, radius, gamma);
  const sample = frostedSceneSampler(
    pixels.data,
    scene.width,
    scene.height,
    input.sceneWidth,
    input.sceneHeight,
    gamma,
  );
  const shaded = shadeSurfacePixels(input.shape, input.surface, viewport, sample);
  const image = ctx.createImageData(viewport.pixelWidth, viewport.pixelHeight);
  image.data.set(shaded);
  ctx.putImageData(image, 0, 0);
  return true;
}
