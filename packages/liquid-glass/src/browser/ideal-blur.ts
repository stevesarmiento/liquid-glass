import { boxMatchedSigma, computeFitTransform } from "../render/webgl/blur";
import type { PixelGrid } from "./pixels";

/** Straight RGBA as floats (0..255), same layout as `PixelGrid.data`. */
export interface FloatGrid {
  width: number;
  height: number;
  data: Float32Array;
}

/**
 * A slow, exact Gaussian blur on the CPU, in floating point: what the GPU
 * blur stage is an approximation OF. Sampled at whole pixels out to 4 sigma,
 * edges clamped, no intermediate rounding. Returns straight RGBA floats
 * (0..255), same layout as `PixelGrid.data`.
 */
export function idealGaussianBlur(scene: PixelGrid | FloatGrid, sigma: number): Float32Array {
  const { width, height } = scene;
  const source = Float32Array.from(scene.data);
  if (!(sigma > 0)) return source;
  const side = Math.max(1, Math.ceil(sigma * 4));
  const weights = new Float64Array(side + 1);
  let total = 0;
  for (let i = 0; i <= side; i += 1) {
    weights[i] = Math.exp(-(i * i) / (2 * sigma * sigma));
    total += i === 0 ? weights[i] : 2 * weights[i];
  }
  for (let i = 0; i <= side; i += 1) weights[i] /= total;

  const horizontal = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        let acc = source[(y * width + x) * 4 + c] * weights[0];
        for (let i = 1; i <= side; i += 1) {
          const left = Math.max(0, x - i);
          const right = Math.min(width - 1, x + i);
          acc += (source[(y * width + left) * 4 + c] + source[(y * width + right) * 4 + c]) * weights[i];
        }
        horizontal[(y * width + x) * 4 + c] = acc;
      }
    }
  }
  const out = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        let acc = horizontal[(y * width + x) * 4 + c] * weights[0];
        for (let i = 1; i <= side; i += 1) {
          const up = Math.max(0, y - i);
          const down = Math.min(height - 1, y + i);
          acc += (horizontal[(up * width + x) * 4 + c] + horizontal[(down * width + x) * 4 + c]) * weights[i];
        }
        out[(y * width + x) * 4 + c] = acc;
      }
    }
  }
  return out;
}

/** The sigma, in device pixels, the blur stage aims for. */
export function targetSigma(blurCss: number, pixelRatio: number): number {
  return boxMatchedSigma(Math.round(Math.max(0, blurCss) * pixelRatio));
}

export interface BlurError {
  /** Mean absolute RGB error, 8-bit levels. */
  mean: number;
  /** Root-mean-square RGB error, 8-bit levels. */
  rms: number;
  /** Largest single-channel error, 8-bit levels. */
  max: number;
}

/** How far `actual` is from the ideal blur, over RGB. */
export function blurError(ideal: Float32Array, actual: PixelGrid): BlurError {
  let sum = 0;
  let squares = 0;
  let max = 0;
  let count = 0;
  for (let i = 0; i < ideal.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      const delta = Math.abs(ideal[i + c] - actual.data[i + c]);
      sum += delta;
      squares += delta * delta;
      if (delta > max) max = delta;
      count += 1;
    }
  }
  return { mean: sum / count, rms: Math.sqrt(squares / count), max };
}

/**
 * The blur stage's fit, on the CPU in floating point: the source resampled
 * to a `sceneW` x `sceneH` device-pixel scene. Each scene pixel is a
 * tent-weighted average of the source texels around its centre, reaching as
 * far as one scene pixel is wide (never under one source texel, where this
 * is bilinear filtering). Texels past the source's edge repeat its edge.
 */
export function idealFit(
  source: PixelGrid,
  sceneW: number,
  sceneH: number,
  fit: "cover" | "fill",
  bleedPx = 0,
): FloatGrid {
  const { uvScale, uvOffset } = computeFitTransform(fit, source, sceneW, sceneH, bleedPx);
  const axis = (pixels: number, size: number, scale: number, offset: number) => {
    const reach = Math.max(1, (Math.abs(scale) / pixels) * size);
    // For each scene pixel: the source texels it reads and their weights.
    return Array.from({ length: pixels }, (_, pixel) => {
      const centre = (((pixel + 0.5) / pixels) * scale + offset) * size;
      const taps = new Map<number, number>();
      let total = 0;
      for (let texel = Math.floor(centre - reach - 1); texel <= Math.ceil(centre + reach + 1); texel += 1) {
        const weight = Math.max(0, 1 - Math.abs(texel + 0.5 - centre) / reach);
        if (weight <= 0) continue;
        const clamped = Math.min(Math.max(texel, 0), size - 1);
        taps.set(clamped, (taps.get(clamped) ?? 0) + weight);
        total += weight;
      }
      return [...taps].map(([texel, weight]) => [texel, weight / total] as const);
    });
  };
  const columns = axis(sceneW, source.width, uvScale[0], uvOffset[0]);
  const rows = axis(sceneH, source.height, uvScale[1], uvOffset[1]);
  const data = new Float32Array(sceneW * sceneH * 4);
  for (let y = 0; y < sceneH; y += 1) {
    for (let x = 0; x < sceneW; x += 1) {
      for (const [sourceY, weightY] of rows[y]) {
        for (const [sourceX, weightX] of columns[x]) {
          const from = (sourceY * source.width + sourceX) * 4;
          const to = (y * sceneW + x) * 4;
          const weight = weightX * weightY;
          data[to] += source.data[from] * weight;
          data[to + 1] += source.data[from + 1] * weight;
          data[to + 2] += source.data[from + 2] * weight;
          data[to + 3] += source.data[from + 3] * weight;
        }
      }
    }
  }
  return { width: sceneW, height: sceneH, data };
}
