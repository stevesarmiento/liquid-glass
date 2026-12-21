/** Pixel helpers for the real-browser suites. */

export interface PixelGrid {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Reads a canvas (2D or WebGL) back as straight-alpha RGBA. Same-task for WebGL. */
export function readCanvas(source: HTMLCanvasElement): PixelGrid {
  const scratch = document.createElement("canvas");
  scratch.width = source.width;
  scratch.height = source.height;
  const ctx = scratch.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0);
  return {
    width: source.width,
    height: source.height,
    data: ctx.getImageData(0, 0, source.width, source.height).data,
  };
}

export interface PixelDiff {
  sameSize: boolean;
  /** Largest per-channel absolute difference. */
  maxDelta: number;
  /** Pixels with any channel differing by more than `tolerance`. */
  overTolerance: number;
  firstBad: { x: number; y: number; expected: number[]; actual: number[] } | null;
}

export function diffPixels(expected: PixelGrid, actual: PixelGrid, tolerance = 1): PixelDiff {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return { sameSize: false, maxDelta: Infinity, overTolerance: Infinity, firstBad: null };
  }
  let maxDelta = 0;
  let overTolerance = 0;
  let firstBad: PixelDiff["firstBad"] = null;
  for (let i = 0; i < expected.data.length; i += 4) {
    let worst = 0;
    for (let c = 0; c < 4; c += 1) {
      const delta = Math.abs(expected.data[i + c] - actual.data[i + c]);
      if (delta > worst) worst = delta;
    }
    if (worst > maxDelta) maxDelta = worst;
    if (worst > tolerance) {
      overTolerance += 1;
      if (!firstBad) {
        const pixel = i / 4;
        firstBad = {
          x: pixel % expected.width,
          y: Math.floor(pixel / expected.width),
          expected: Array.from(expected.data.slice(i, i + 4)),
          actual: Array.from(actual.data.slice(i, i + 4)),
        };
      }
    }
  }
  return { sameSize: true, maxDelta, overTolerance, firstBad };
}

/** Content sanity: how much of the grid is opaque, and how many distinct colours it has. */
export function describePixels(grid: PixelGrid): { opaqueShare: number; distinctColors: number } {
  let opaque = 0;
  const colors = new Set<number>();
  for (let i = 0; i < grid.data.length; i += 4) {
    if (grid.data[i + 3] > 250) opaque += 1;
    colors.add((grid.data[i] << 16) | (grid.data[i + 1] << 8) | grid.data[i + 2]);
  }
  return { opaqueShare: opaque / (grid.data.length / 4), distinctColors: colors.size };
}

export function pixelAt(grid: PixelGrid, x: number, y: number): [number, number, number, number] {
  const i = (Math.floor(y) * grid.width + Math.floor(x)) * 4;
  return [grid.data[i], grid.data[i + 1], grid.data[i + 2], grid.data[i + 3]];
}
