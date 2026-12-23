import { afterEach, describe, expect, it, vi } from "vitest";

import { createThumbSceneSampler } from "../thumb/cpu";
import type { ThumbViewport } from "../thumb/geometry";
import type { ThumbSceneSampler, ThumbShape } from "../thumb/shade";
import { frostRgba, frostedSceneSampler, renderSurfaceCanvas, shadeSurfacePixels } from "./cpu";
import { surfaceViewport } from "./geometry";
import { glassSurfaceLook, type GlassSurfaceDraw, type GlassSurfaceLook } from "./look";
import { shadeSurfacePixel } from "./shade";

/** A button at (20, 22) in a 120 x 80 scene: 80 x 36, a pill. */
const SHAPE: ThumbShape = { cx: 60, cy: 40, hx: 40, hy: 18, radius: 18 };
const BOX = { left: 20, top: 22, width: 80, height: 36 };
const SURFACE: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 80, height: 36 }) };
/** Clear glass with nothing on it: a pixel of the face is the scene's colour and nothing else. */
const QUIET: GlassSurfaceLook = {
  ...glassSurfaceLook({ material: "clear" }),
  pull: 0,
  dispersion: 0,
  shine: 0,
  sheen: 0,
  hairline: 0,
  shadow: 0,
};
const gradient: ThumbSceneSampler = (x, y, out) => {
  out[0] = Math.min(Math.max(x / 120, 0), 1);
  out[1] = Math.min(Math.max(y / 80, 0), 1);
  out[2] = 0.4;
};
const flat =
  (value: number): ThumbSceneSampler =>
  (_x, _y, out) =>
    out.fill(value, 0, 3);

afterEach(() => {
  vi.restoreAllMocks();
});

/** What `shadeSurfacePixels` should hold at one pixel: `shadeSurfacePixel` at its centre, un-premultiplied. */
function expected(
  viewport: ThumbViewport,
  x: number,
  y: number,
  surface = SURFACE,
  sample = gradient,
): number[] {
  const out = new Float32Array(4);
  const cssX = viewport.left + ((x + 0.5) * viewport.width) / viewport.pixelWidth;
  const cssY = viewport.top + ((y + 0.5) * viewport.height) / viewport.pixelHeight;
  shadeSurfacePixel(cssX, cssY, SHAPE, surface, viewport.width / viewport.pixelWidth, sample, out);
  if (out[3] <= 0) return [0, 0, 0, 0];
  return [
    Math.round((out[0] / out[3]) * 255),
    Math.round((out[1] / out[3]) * 255),
    Math.round((out[2] / out[3]) * 255),
    Math.round(out[3] * 255),
  ];
}

const pixelAt = (bytes: Uint8ClampedArray, viewport: ThumbViewport, x: number, y: number): number[] =>
  Array.from(bytes.subarray((y * viewport.pixelWidth + x) * 4, (y * viewport.pixelWidth + x) * 4 + 4));

/** How many bytes of two pictures differ; every one of them when their sizes do. */
function differing(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  let count = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) count += 1;
  return count;
}

describe("shadeSurfacePixels", () => {
  it.each([1, 2, 1.5])("at %sx, is every pixel of the viewport shaded at its centre", (ratio) => {
    const viewport = surfaceViewport(BOX, SURFACE.look, ratio);
    const bytes = shadeSurfacePixels(SHAPE, SURFACE, viewport, gradient);

    expect(bytes).toBeInstanceOf(Uint8ClampedArray);
    expect(bytes).toHaveLength(viewport.pixelWidth * viewport.pixelHeight * 4);
    // Wider than tall, so rows and columns cannot be taken for each other.
    expect(viewport.pixelWidth).toBeGreaterThan(viewport.pixelHeight);
    let mismatches = 0;
    let drawn = 0;
    for (let y = 0; y < viewport.pixelHeight; y += 1) {
      for (let x = 0; x < viewport.pixelWidth; x += 1) {
        const want = expected(viewport, x, y);
        const got = pixelAt(bytes, viewport, x, y);
        if (got.some((value, c) => value !== want[c])) mismatches += 1;
        if (got[3] > 0) drawn += 1;
      }
    }
    expect(mismatches).toBe(0);
    expect(drawn).toBeGreaterThan(80 * 36 * ratio * ratio);
  });

  it("shades a viewport that starts at a fraction of a px, at each pixel's own centre", () => {
    const viewport: ThumbViewport = {
      left: 18.25,
      top: 55.5,
      width: 6,
      height: 4,
      pixelWidth: 12,
      pixelHeight: 8,
    };
    const bytes = shadeSurfacePixels(SHAPE, SURFACE, viewport, gradient);
    expect(bytes).toHaveLength(12 * 8 * 4);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 12; x += 1) {
        expect(pixelAt(bytes, viewport, x, y), `pixel ${x}, ${y}`).toEqual(expected(viewport, x, y));
      }
    }
  });

  it("keeps each row to itself: what is past the viewport's right edge is not drawn into the next row", () => {
    // Two rows across the pill's left end: clear on the left, glass from x = 20 on and past the right edge.
    const viewport: ThumbViewport = { left: 16, top: 38, width: 8, height: 2, pixelWidth: 8, pixelHeight: 2 };
    const bytes = shadeSurfacePixels(SHAPE, { look: QUIET }, viewport, flat(0.6));
    for (let y = 0; y < 2; y += 1) {
      for (let x = 0; x < 3; x += 1) expect(pixelAt(bytes, viewport, x, y)).toEqual([0, 0, 0, 0]);
      expect(pixelAt(bytes, viewport, 7, y)[3]).toBe(255);
      for (let x = 0; x < 8; x += 1) {
        expect(pixelAt(bytes, viewport, x, y)).toEqual(expected(viewport, x, y, { look: QUIET }, flat(0.6)));
      }
    }
  });

  it("draws the library's own lens when the look turns it on, as shadeSurfacePixel does", () => {
    const look = { ...SURFACE.look, scaleX: 16, scaleY: 12, depth: 18, splay: 0.4, chroma: 2, glow: 1 };
    const surface: GlassSurfaceDraw = { look };
    const viewport = surfaceViewport(BOX, look, 2);
    const bytes = shadeSurfacePixels(SHAPE, surface, viewport, gradient);
    const plain = shadeSurfacePixels(SHAPE, SURFACE, viewport, gradient);
    let mismatches = 0;
    let changed = 0;
    for (let y = 0; y < viewport.pixelHeight; y += 1) {
      for (let x = 0; x < viewport.pixelWidth; x += 1) {
        const want = expected(viewport, x, y, surface);
        const got = pixelAt(bytes, viewport, x, y);
        if (got.some((value, c) => value !== want[c])) mismatches += 1;
        if (got.some((value, c) => Math.abs(value - pixelAt(plain, viewport, x, y)[c]) > 4)) changed += 1;
      }
    }
    expect(mismatches).toBe(0);
    // A good part of the face is a different picture from the default look's.
    expect(changed).toBeGreaterThan(viewport.pixelWidth * viewport.pixelHeight * 0.05);
  });

  it("is opaque glass on the surface, shadow below it and nothing in the corners", () => {
    const look = { ...QUIET, shadow: 0.4, shadowY: 5.5, shadowBlur: 8 };
    const viewport = surfaceViewport(BOX, look, 1);
    const bytes = shadeSurfacePixels(SHAPE, { look }, viewport, gradient);
    const at = (cssX: number, cssY: number) =>
      pixelAt(bytes, viewport, Math.floor(cssX - viewport.left), Math.floor(cssY - viewport.top));

    // The scene at the centre of that pixel, (60.5, 40.5): red 60.5 / 120, green 40.5 / 80, blue 0.4.
    expect(at(SHAPE.cx, SHAPE.cy)).toEqual([129, 129, 102, 255]);

    // A pixel centred on the cast shape's edge, 5.5 px below the surface: black at half the shadow's strength.
    const shadow = at(SHAPE.cx, SHAPE.cy + SHAPE.hy + 5.5);
    expect(shadow.slice(0, 3)).toEqual([0, 0, 0]);
    expect(shadow[3]).toBe(51);

    expect(pixelAt(bytes, viewport, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(bytes, viewport, viewport.pixelWidth - 1, 0)).toEqual([0, 0, 0, 0]);
  });

  it("writes straight alpha: a half-covered edge pixel keeps the face's full colour", () => {
    // One row of pixels whose centres are on the bottom edge, over a flat scene.
    const viewport: ThumbViewport = {
      left: 56,
      top: SHAPE.cy + SHAPE.hy - 0.5,
      width: 8,
      height: 1,
      pixelWidth: 8,
      pixelHeight: 1,
    };
    const bytes = shadeSurfacePixels(SHAPE, { look: QUIET }, viewport, flat(0.6));
    // Half covered; premultiplied the colour would be 77.
    for (let x = 0; x < 8; x += 1) expect(pixelAt(bytes, viewport, x, 0)).toEqual([153, 153, 153, 128]);
  });

  it("writes the colour of a tinted shadow straight, too", () => {
    const tint = {
      fill: [0, 0, 0, 0] as [number, number, number, number],
      saturation: 1,
      border: [0, 0, 0, 0] as [number, number, number, number],
      glow: [0, 0, 0, 0] as [number, number, number, number],
      glowAnchor: [0.5, 0.5] as [number, number],
      glowRadii: [1, 1] as [number, number],
      glowCore: 0.25,
      glowSpread: 0.75,
      glowRotation: 0,
      shadow: [0.2, 0.4, 0.8] as [number, number, number],
      shadowScale: 1,
    };
    const look = { ...QUIET, shadow: 0.4, shadowY: 10, shadowBlur: 0 };
    // One pixel, 5 px below the surface: inside the hard shadow.
    const viewport: ThumbViewport = {
      left: 60,
      top: SHAPE.cy + SHAPE.hy + 4.5,
      width: 1,
      height: 1,
      pixelWidth: 1,
      pixelHeight: 1,
    };
    const bytes = shadeSurfacePixels(SHAPE, { look, tint }, viewport, flat(0.6));
    expect(Array.from(bytes)).toEqual([51, 102, 204, 102]);
  });

  it("leaves pixels with no coverage at transparent black", () => {
    const viewport = surfaceViewport(BOX, SURFACE.look, 1);
    const gone = shadeSurfacePixels(SHAPE, { ...SURFACE, alpha: 0 }, viewport, gradient);
    expect(gone).toHaveLength(viewport.pixelWidth * viewport.pixelHeight * 4);
    expect(gone.every((value) => value === 0)).toBe(true);
  });

  it("takes the size of a pixel from the viewport's width over its pixels across", () => {
    // 8 px over 4 pixels: pixels 2 px wide. Their centres are 0.8 px inside the bottom edge,
    // a quarter of the way up a 2 px pixel's ramp, where a 1 px pixel's would be over.
    const viewport: ThumbViewport = {
      left: 56,
      top: SHAPE.cy + SHAPE.hy - 1.3,
      width: 8,
      height: 1,
      pixelWidth: 4,
      pixelHeight: 1,
    };
    const bytes = shadeSurfacePixels(SHAPE, { look: QUIET }, viewport, flat(0.6));
    for (let x = 0; x < 4; x += 1) expect(pixelAt(bytes, viewport, x, 0)).toEqual([153, 153, 153, 215]);
  });

  it("has a crisper edge on a denser viewport", () => {
    const partial = (ratio: number) => {
      const viewport = surfaceViewport(BOX, QUIET, ratio);
      const bytes = shadeSurfacePixels(SHAPE, { look: QUIET }, viewport, gradient);
      // Px along the column through the centre that are neither clear nor opaque, in CSS px.
      const x = Math.floor((SHAPE.cx - viewport.left) * ratio);
      let count = 0;
      for (let y = 0; y < viewport.pixelHeight; y += 1) {
        const alpha = pixelAt(bytes, viewport, x, y)[3];
        if (alpha > 0 && alpha < 255) count += 1;
      }
      return count / ratio;
    };
    expect(partial(1)).toBeGreaterThan(partial(3));
    expect(partial(3)).toBeGreaterThan(0);
  });
});

describe("frostRgba", () => {
  /** A row of pixels, each of one grey, with the alpha given. */
  const row = (values: number[], alpha = 255): Uint8ClampedArray => {
    const bytes = new Uint8ClampedArray(values.length * 4);
    values.forEach((value, i) => bytes.set([value, value, value, alpha], i * 4));
    return bytes;
  };
  const reds = (bytes: Uint8ClampedArray): number[] => Array.from(bytes).filter((_, i) => i % 4 === 0);

  it("leaves the bytes alone with a radius of 0 or less, whatever the gamma", () => {
    for (const radius of [0, -3]) {
      for (const gamma of [1, 1.4, 0.8]) {
        const bytes = new Uint8ClampedArray([51, 102, 204, 77, 250, 0, 30, 255]);
        frostRgba(bytes, 2, 1, radius, gamma);
        expect(Array.from(bytes)).toEqual([51, 102, 204, 77, 250, 0, 30, 255]);
      }
    }
  });

  it("raises each colour to the gamma: over one colour that is all a blur leaves to see", () => {
    // 0.2, 0.4 and 0.8, squared: 0.04, 0.16 and 0.64.
    const one = new Uint8ClampedArray(3 * 3 * 4);
    for (let i = 0; i < 9; i += 1) one.set([51, 102, 204, 77], i * 4);
    frostRgba(one, 3, 3, 1, 2);
    for (let i = 0; i < 9; i += 1)
      expect(Array.from(one.subarray(i * 4, i * 4 + 4))).toEqual([10, 41, 163, 77]);

    // And their square roots: 0.4472, 0.6325 and 0.8944.
    const other = new Uint8ClampedArray(3 * 3 * 4);
    for (let i = 0; i < 9; i += 1) other.set([51, 102, 204, 77], i * 4);
    frostRgba(other, 3, 3, 2, 0.5);
    for (let i = 0; i < 9; i += 1) {
      expect(Array.from(other.subarray(i * 4, i * 4 + 4))).toEqual([114, 161, 228, 77]);
    }
  });

  it("keeps black black and white white at any gamma", () => {
    for (const gamma of [0.25, 0.8, 1.4, 4]) {
      const bytes = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
      frostRgba(bytes, 2, 1, 1, gamma);
      expect(Array.from(bytes)).toEqual([0, 0, 0, 255, 0, 0, 0, 255]);
      const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
      frostRgba(white, 2, 1, 1, gamma);
      expect(Array.from(white)).toEqual([255, 255, 255, 255, 255, 255, 255, 255]);
    }
  });

  it("with a gamma of 1 is a plain box blur", () => {
    // Each pixel becomes the mean of itself and its neighbours (the edges repeat): 306 / 3.
    const bytes = row([51, 204, 51]);
    frostRgba(bytes, 3, 1, 1, 1);
    expect(reds(bytes)).toEqual([102, 102, 102]);
    const wide = row([0, 0, 0, 255, 0, 0, 0]);
    frostRgba(wide, 7, 1, 1, 1);
    expect(reds(wide)).toEqual([0, 0, 85, 85, 85, 0, 0]);
  });

  it("blurs by the radius it is given, in pixels", () => {
    const wide = row([0, 0, 0, 255, 0, 0, 0]);
    frostRgba(wide, 7, 1, 2, 1);
    expect(reds(wide)).toEqual([0, 51, 51, 51, 51, 51, 0]);
  });

  it("applies the gamma before the blur: the colours are averaged in it", () => {
    // 51 and 204 squared are 10 and 163; their mean of three is 61. Blurred first it would be 102 squared: 41.
    const bytes = row([51, 204, 51]);
    frostRgba(bytes, 3, 1, 1, 2);
    expect(reds(bytes)).toEqual([61, 61, 61]);
  });

  it("blurs the alpha as it is, outside the gamma", () => {
    const bytes = new Uint8ClampedArray([255, 255, 255, 51, 255, 255, 255, 204, 255, 255, 255, 51]);
    frostRgba(bytes, 3, 1, 1, 2);
    expect(Array.from(bytes)).toEqual([255, 255, 255, 102, 255, 255, 255, 102, 255, 255, 255, 102]);
  });

  it("blurs down the columns as well as along the rows", () => {
    const column = row([51, 204, 51]);
    frostRgba(column, 1, 3, 1, 2);
    expect(reds(column)).toEqual([61, 61, 61]);
  });
});

describe("frostedSceneSampler", () => {
  const read = (sample: ThumbSceneSampler, x: number, y: number): number[] => {
    const out = new Float32Array([9, 9, 9, 9]);
    sample(x, y, out);
    return Array.from(out);
  };
  /** Two texels side by side over a 20 x 10 px scene: their centres at x = 5 and x = 15. */
  const two = new Uint8ClampedArray([64, 128, 255, 255, 0, 255, 16, 255]);

  it("with a gamma of 1 reads the bytes as they are", () => {
    const sample = frostedSceneSampler(two, 2, 1, 20, 10, 1);
    const plain = createThumbSceneSampler(two, 2, 1, 20, 10);
    for (const [x, y] of [
      [5, 5],
      [15, 5],
      [10, 5],
      [7.5, 2],
      [-4, 30],
    ]) {
      expect(read(sample, x, y)).toEqual(read(plain, x, y));
    }
    expect(read(sample, 5, 5)[0]).toBeCloseTo(64 / 255, 6);
    expect(read(sample, 15, 5)[1]).toBeCloseTo(1, 6);
  });

  it("undoes the gamma as it reads: each colour to the power of one over it", () => {
    const squared = frostedSceneSampler(two, 2, 1, 20, 10, 2);
    const left = read(squared, 5, 5);
    expect(left[0]).toBeCloseTo(Math.sqrt(64 / 255), 6);
    expect(left[1]).toBeCloseTo(Math.sqrt(128 / 255), 6);
    expect(left[2]).toBeCloseTo(1, 6);
    const right = read(squared, 15, 5);
    expect(right[0]).toBe(0);
    expect(right[1]).toBeCloseTo(1, 6);
    expect(right[2]).toBeCloseTo(Math.sqrt(16 / 255), 6);

    // Light glass's 1.4 and dark glass's 0.8.
    expect(read(frostedSceneSampler(two, 2, 1, 20, 10, 1.4), 5, 5)[1]).toBeCloseTo(
      (128 / 255) ** (1 / 1.4),
      6,
    );
    expect(read(frostedSceneSampler(two, 2, 1, 20, 10, 0.8), 5, 5)[1]).toBeCloseTo((128 / 255) ** 1.25, 6);
    expect((128 / 255) ** 1.25).toBeCloseTo(0.42251, 5);
  });

  it("writes three channels and leaves the fourth alone", () => {
    expect(read(frostedSceneSampler(two, 2, 1, 20, 10, 2), 5, 5)[3]).toBe(9);
    expect(read(frostedSceneSampler(two, 2, 1, 20, 10, 1), 5, 5)[3]).toBe(9);
  });

  it("blends neighbours as they are stored, then undoes the gamma", () => {
    // Halfway between the two texels: red 32 / 255, to the power of a half.
    const sample = frostedSceneSampler(two, 2, 1, 20, 10, 2);
    const middle = read(sample, 10, 5);
    expect(middle[0]).toBeCloseTo(Math.sqrt(32 / 255), 6);
    expect(middle[1]).toBeCloseTo(Math.sqrt(191.5 / 255), 6);
    expect(middle[2]).toBeCloseTo(Math.sqrt(135.5 / 255), 6);
  });

  it("maps CSS px to texels by the scene's size, and holds the edge texels beyond it", () => {
    const sample = frostedSceneSampler(two, 2, 1, 20, 10, 2);
    expect(read(sample, 0, 0)[0]).toBeCloseTo(Math.sqrt(64 / 255), 6);
    expect(read(sample, -50, 99)[0]).toBeCloseTo(Math.sqrt(64 / 255), 6);
    expect(read(sample, 20, 10)[2]).toBeCloseTo(Math.sqrt(16 / 255), 6);
    // The same bytes over a scene twice as wide: the middle is at 20.
    const wide = frostedSceneSampler(two, 2, 1, 40, 10, 2);
    expect(read(wide, 20, 5)[0]).toBeCloseTo(Math.sqrt(32 / 255), 6);
    expect(read(wide, 10, 5)[0]).toBeCloseTo(Math.sqrt(64 / 255), 6);
    // And over rows: two texels one above the other.
    const tall = frostedSceneSampler(two, 1, 2, 10, 20, 2);
    expect(read(tall, 5, 5)[0]).toBeCloseTo(Math.sqrt(64 / 255), 6);
    expect(read(tall, 5, 15)[0]).toBe(0);
    expect(read(tall, 5, 10)[0]).toBeCloseTo(Math.sqrt(32 / 255), 6);
  });

  it("gives back what `frostRgba` was given, to a byte's rounding, where the blur changes nothing", () => {
    for (const gamma of [1.4, 0.8, 2.2]) {
      const bytes = new Uint8ClampedArray(4 * 4 * 4);
      for (let i = 0; i < 16; i += 1) bytes.set([40, 128, 230, 255], i * 4);
      frostRgba(bytes, 4, 4, 2, gamma);
      const sample = frostedSceneSampler(bytes, 4, 4, 4, 4, gamma);
      const [r, g, b] = read(sample, 2, 2);
      expect(r).toBeCloseTo(40 / 255, 1);
      expect(g).toBeCloseTo(128 / 255, 2);
      expect(b).toBeCloseTo(230 / 255, 2);
    }
  });
});

/** A canvas whose 2D context is a recorder, or missing. */
function stubCanvas(context: object | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  vi.spyOn(canvas, "getContext").mockImplementation(((type: string) =>
    type === "2d" ? context : null) as never);
  return canvas;
}

function sceneOf(width: number, height: number, fill: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([...fill, 255], i * 4);
  const getImageData = vi.fn(() => ({ data, width, height }));
  const canvas = stubCanvas({ getImageData });
  canvas.width = width;
  canvas.height = height;
  return { canvas, getImageData, data };
}

/** A scene that is black on its left half and white on its right. */
function splitScene(width: number, height: number) {
  const scene = sceneOf(width, height, [0, 0, 0]);
  for (let y = 0; y < height; y += 1) {
    for (let x = width / 2; x < width; x += 1) scene.data.set([255, 255, 255, 255], (y * width + x) * 4);
  }
  return scene;
}

function targetOf() {
  const putImageData = vi.fn();
  const createImageData = vi.fn((width: number, height: number) => ({
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
  }));
  const canvas = stubCanvas({ putImageData, createImageData });
  return { canvas, putImageData, createImageData };
}

describe("renderSurfaceCanvas", () => {
  const viewport = surfaceViewport(BOX, SURFACE.look, 2);
  const inputFor = (canvas: HTMLCanvasElement, scene: HTMLCanvasElement, surface = SURFACE) => ({
    canvas,
    scene,
    sceneWidth: 120,
    sceneHeight: 80,
    shape: SHAPE,
    surface,
    viewport,
  });
  /** What the canvas should hold: the scene's bytes frosted by this radius in this gamma, then shaded. */
  const frostedAndShaded = (
    bytes: Uint8ClampedArray,
    width: number,
    height: number,
    surface: GlassSurfaceDraw,
    radius: number,
    gamma: number,
  ): Uint8ClampedArray => {
    const copy = new Uint8ClampedArray(bytes);
    frostRgba(copy, width, height, radius, gamma);
    const sample = frostedSceneSampler(copy, width, height, 120, 80, gamma);
    return shadeSurfacePixels(SHAPE, surface, viewport, sample);
  };
  const drawnBy = (target: ReturnType<typeof targetOf>): Uint8ClampedArray =>
    target.putImageData.mock.calls[0][0].data as Uint8ClampedArray;

  it("shades the viewport from the scene's pixels and puts the result in the canvas", () => {
    const scene = sceneOf(240, 160, [200, 100, 50]);
    const target = targetOf();
    const surface = { look: QUIET };

    expect(renderSurfaceCanvas(inputFor(target.canvas, scene.canvas, surface))).toBe(true);

    // Sized to the viewport's device pixels.
    expect(target.canvas.width).toBe(viewport.pixelWidth);
    expect(target.canvas.height).toBe(viewport.pixelHeight);
    // The whole scene, read once.
    expect(scene.getImageData).toHaveBeenCalledTimes(1);
    expect(scene.getImageData).toHaveBeenCalledWith(0, 0, 240, 160);
    expect(target.createImageData).toHaveBeenCalledTimes(1);
    expect(target.createImageData).toHaveBeenCalledWith(viewport.pixelWidth, viewport.pixelHeight);
    expect(target.putImageData).toHaveBeenCalledTimes(1);
    const [image, x, y] = target.putImageData.mock.calls[0];
    expect([x, y]).toEqual([0, 0]);
    expect(image).toBe(target.createImageData.mock.results[0].value);

    // The pixels: what the sampler over those bytes shades to.
    const sample = createThumbSceneSampler(scene.data, 240, 160, 120, 80);
    const want = shadeSurfacePixels(SHAPE, surface, viewport, sample);
    expect(image.data).toHaveLength(viewport.pixelWidth * viewport.pixelHeight * 4);
    expect(differing(image.data as Uint8ClampedArray, want)).toBe(0);
    // And that is the scene's colour at the surface's centre.
    const centre = pixelAt(
      image.data,
      viewport,
      Math.floor((SHAPE.cx - viewport.left) * 2),
      Math.floor((SHAPE.cy - viewport.top) * 2),
    );
    expect(centre).toEqual([200, 100, 50, 255]);
  });

  it("maps the scene's pixels over its CSS size, whatever its density", () => {
    // The same flat picture at 1x and at 2x gives the same canvas.
    const at1 = sceneOf(120, 80, [30, 160, 90]);
    const at2 = sceneOf(240, 160, [30, 160, 90]);
    const first = targetOf();
    const second = targetOf();
    renderSurfaceCanvas(inputFor(first.canvas, at1.canvas));
    renderSurfaceCanvas({ ...inputFor(second.canvas, at2.canvas), pixelRatio: 2 });
    expect(differing(drawnBy(first), drawnBy(second))).toBe(0);
    // A split scene is read where the split is: black left of the centre, white right of it.
    const split = splitScene(120, 80);
    const third = targetOf();
    renderSurfaceCanvas(inputFor(third.canvas, split.canvas, { look: QUIET }));
    const image = third.putImageData.mock.calls[0][0].data as Uint8ClampedArray;
    const y = Math.floor((SHAPE.cy - viewport.top) * 2);
    const x = Math.floor((SHAPE.cx - viewport.left) * 2);
    expect(pixelAt(image, viewport, x - 8, y)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(image, viewport, x + 8, y)).toEqual([255, 255, 255, 255]);
  });

  it("asks for a scene context it can read back from, and a plain one to draw into", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    const target = targetOf();
    renderSurfaceCanvas(inputFor(target.canvas, scene.canvas));
    expect(scene.canvas.getContext).toHaveBeenCalledWith("2d", { alpha: true, willReadFrequently: true });
    expect(target.canvas.getContext).toHaveBeenCalledWith("2d", { alpha: true });
  });

  it("does not resize a canvas that already has the right size", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    const target = targetOf();
    target.canvas.width = viewport.pixelWidth;
    target.canvas.height = viewport.pixelHeight;
    const resized = vi.fn();
    for (const axis of ["width", "height"] as const) {
      const value = target.canvas[axis];
      Object.defineProperty(target.canvas, axis, { configurable: true, get: () => value, set: resized });
    }

    expect(renderSurfaceCanvas(inputFor(target.canvas, scene.canvas))).toBe(true);
    expect(resized).not.toHaveBeenCalled();
  });

  it("resizes when only one side differs", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    for (const [width, height] of [
      [viewport.pixelWidth, 7],
      [7, viewport.pixelHeight],
    ]) {
      const target = targetOf();
      target.canvas.width = width;
      target.canvas.height = height;
      renderSurfaceCanvas(inputFor(target.canvas, scene.canvas));
      expect(target.canvas.width).toBe(viewport.pixelWidth);
      expect(target.canvas.height).toBe(viewport.pixelHeight);
    }
  });

  it("returns false, and draws nothing, when the scene has no 2D context", () => {
    const target = targetOf();
    const scene = stubCanvas(null);
    scene.width = 120;
    scene.height = 80;
    target.canvas.width = 5;

    expect(renderSurfaceCanvas(inputFor(target.canvas, scene))).toBe(false);

    expect(target.putImageData).not.toHaveBeenCalled();
    expect(target.canvas.width).toBe(5);
  });

  it("returns false when the canvas has no 2D context", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    const canvas = stubCanvas(null);

    expect(renderSurfaceCanvas(inputFor(canvas, scene.canvas))).toBe(false);

    expect(scene.getImageData).not.toHaveBeenCalled();
  });

  it.each([
    ["no width", 0, 80],
    ["no height", 120, 0],
  ])("returns false for a scene with %s", (_name, width, height) => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    scene.canvas.width = width;
    scene.canvas.height = height;
    const target = targetOf();
    target.canvas.width = 5;

    expect(renderSurfaceCanvas(inputFor(target.canvas, scene.canvas))).toBe(false);

    expect(scene.getImageData).not.toHaveBeenCalled();
    expect(target.putImageData).not.toHaveBeenCalled();
    expect(target.canvas.width).toBe(5);
  });

  it("draws from a scene of a single pixel", () => {
    const scene = sceneOf(1, 1, [200, 100, 50]);
    const target = targetOf();
    expect(renderSurfaceCanvas(inputFor(target.canvas, scene.canvas, { look: QUIET }))).toBe(true);
    const image = drawnBy(target);
    const centre = pixelAt(
      image,
      viewport,
      Math.floor((SHAPE.cx - viewport.left) * 2),
      Math.floor((SHAPE.cy - viewport.top) * 2),
    );
    expect(centre).toEqual([200, 100, 50, 255]);
  });

  describe("the frost", () => {
    /** The surface drawn over a split scene of this density, and the scene's bytes before the draw. */
    const drawSplit = (surface: GlassSurfaceDraw, pixelRatio: number | undefined, density: number) => {
      const scene = splitScene(120 * density, 80 * density);
      const before = new Uint8ClampedArray(scene.data);
      const target = targetOf();
      expect(renderSurfaceCanvas({ ...inputFor(target.canvas, scene.canvas, surface), pixelRatio })).toBe(
        true,
      );
      return { drawn: drawnBy(target), before, width: 120 * density, height: 80 * density, scene, target };
    };
    /** The red byte along the row through the centre, a pixel per CSS px either side of the split. */
    const rowOf = (drawn: Uint8ClampedArray): number[] => {
      const y = Math.floor((SHAPE.cy - viewport.top) * 2);
      return [-12, -6, -2, 2, 6, 12].map(
        (dx) => drawn[(y * viewport.pixelWidth + Math.floor((SHAPE.cx + dx - viewport.left) * 2)) * 4],
      );
    };

    it("is a box whose radius is worked out from the look's frost and the scene's density", () => {
      // Regular glass, sigma 10 px: a radius of 17 scene pixels at 1x and of 34 at 2x.
      const at1 = drawSplit(SURFACE, 1, 1);
      expect(differing(at1.drawn, frostedAndShaded(at1.before, 120, 80, SURFACE, 17, 1.4))).toBe(0);
      const at2 = drawSplit(SURFACE, 2, 2);
      expect(differing(at2.drawn, frostedAndShaded(at2.before, 240, 160, SURFACE, 34, 1.4))).toBe(0);
      // Neither is what the other radius gives.
      expect(differing(at2.drawn, frostedAndShaded(at2.before, 240, 160, SURFACE, 17, 1.4))).toBeGreaterThan(
        0,
      );
      expect(differing(at1.drawn, frostedAndShaded(at1.before, 120, 80, SURFACE, 16, 1.4))).toBeGreaterThan(
        0,
      );
      expect(differing(at1.drawn, frostedAndShaded(at1.before, 120, 80, SURFACE, 18, 1.4))).toBeGreaterThan(
        0,
      );
    });

    it("is averaged in the look's gamma: 1.4 on light glass, 0.8 on dark", () => {
      const light = drawSplit(SURFACE, 1, 1);
      expect(differing(light.drawn, frostedAndShaded(light.before, 120, 80, SURFACE, 17, 1))).toBeGreaterThan(
        0,
      );
      const dark: GlassSurfaceDraw = {
        look: glassSurfaceLook({ appearance: "dark", width: 80, height: 36 }),
      };
      const drawn = drawSplit(dark, 1, 1);
      expect(differing(drawn.drawn, frostedAndShaded(drawn.before, 120, 80, dark, 17, 0.8))).toBe(0);
      expect(differing(drawn.drawn, frostedAndShaded(drawn.before, 120, 80, dark, 17, 1.4))).toBeGreaterThan(
        0,
      );
    });

    it("leans to the lighter side of an edge above a gamma of 1, and to the darker below", () => {
      const frosted = (frostGamma: number) =>
        rowOf(drawSplit({ look: { ...QUIET, frost: 10, frostGamma } }, 1, 1).drawn);
      const plain = frosted(1);
      const lighter = frosted(1.4);
      const darker = frosted(0.8);
      // A ramp across the split, rising all the way.
      for (let i = 1; i < plain.length; i += 1) expect(plain[i]).toBeGreaterThan(plain[i - 1]);
      expect(plain[2] + plain[3]).toBeGreaterThan(235);
      expect(plain[2] + plain[3]).toBeLessThan(275);
      for (let i = 0; i < plain.length; i += 1) {
        expect(lighter[i]).toBeGreaterThan(plain[i] + 5);
        expect(darker[i]).toBeLessThan(plain[i] - 5);
      }
    });

    it("reads the scene sharp when the look has no frost and no blur", () => {
      const sharp = drawSplit({ look: QUIET }, 2, 2);
      expect(rowOf(sharp.drawn)).toEqual([0, 0, 0, 255, 255, 255]);
      expect(differing(sharp.drawn, frostedAndShaded(sharp.before, 240, 160, { look: QUIET }, 0, 1))).toBe(0);
      // The scene's bytes are as they were.
      expect(differing(sharp.scene.data, sharp.before)).toBe(0);
    });

    it("softens what is seen through the glass, more for more frost", () => {
      const soft = rowOf(drawSplit({ look: { ...QUIET, frost: 3 } }, 1, 1).drawn);
      for (let i = 1; i < soft.length; i += 1) expect(soft[i]).toBeGreaterThanOrEqual(soft[i - 1]);
      expect(soft[2]).toBeGreaterThan(40);
      expect(soft[0]).toBeLessThan(12);
      expect(soft[5]).toBeGreaterThan(243);
      const softer = rowOf(drawSplit({ look: { ...QUIET, frost: 10 } }, 1, 1).drawn);
      expect(softer[0]).toBeGreaterThan(soft[0] + 20);
      expect(softer[5]).toBeLessThan(soft[5] - 5);
    });

    it("counts the look's own blur in, by its variance", () => {
      // Blur alone: its radius in scene pixels, 3 at 1x and 6 at 2x.
      const blurred: GlassSurfaceDraw = { look: { ...QUIET, blur: 3 } };
      const at1 = drawSplit(blurred, 1, 1);
      expect(differing(at1.drawn, frostedAndShaded(at1.before, 120, 80, blurred, 3, 1.4))).toBe(0);
      const at2 = drawSplit(blurred, 2, 2);
      expect(differing(at2.drawn, frostedAndShaded(at2.before, 240, 160, blurred, 6, 1.4))).toBe(0);
      // With a frost of 3 as well: a radius of 6, where the frost alone is 5.
      const both: GlassSurfaceDraw = { look: { ...QUIET, frost: 3, blur: 4 } };
      const drawn = drawSplit(both, 1, 1);
      expect(differing(drawn.drawn, frostedAndShaded(drawn.before, 120, 80, both, 6, 1.4))).toBe(0);
      expect(differing(drawn.drawn, frostedAndShaded(drawn.before, 120, 80, both, 5, 1.4))).toBeGreaterThan(
        0,
      );
    });

    it("takes a density below 1, or none, as 1", () => {
      const at1 = drawSplit(SURFACE, 1, 1).drawn;
      expect(differing(drawSplit(SURFACE, undefined, 1).drawn, at1)).toBe(0);
      expect(differing(drawSplit(SURFACE, 0.25, 1).drawn, at1)).toBe(0);
      expect(differing(drawSplit(SURFACE, 0, 1).drawn, at1)).toBe(0);
      expect(differing(drawSplit(SURFACE, 2, 1).drawn, at1)).toBeGreaterThan(0);
    });

    it("picks the gamma by the blur in scene pixels, as it picks the radius", () => {
      // A frost of 0.3 px blurs nothing at 1x; at 4x it is a box of radius 2, averaged in 1.4.
      const faint: GlassSurfaceDraw = { look: { ...QUIET, frost: 0.3 } };
      const at1 = drawSplit(faint, 1, 1);
      expect(differing(at1.drawn, frostedAndShaded(at1.before, 120, 80, faint, 0, 1))).toBe(0);
      const at4 = drawSplit(faint, 4, 4);
      expect(differing(at4.drawn, frostedAndShaded(at4.before, 480, 320, faint, 2, 1.4))).toBe(0);
      expect(differing(at4.drawn, frostedAndShaded(at4.before, 480, 320, faint, 2, 1))).toBeGreaterThan(0);
    });

    it("reads the scene once all the same, and frosts every draw afresh", () => {
      const first = drawSplit(SURFACE, 1, 1);
      expect(first.scene.getImageData).toHaveBeenCalledTimes(1);
      expect(first.target.putImageData).toHaveBeenCalledTimes(1);
      // The same input again gives the same picture.
      expect(differing(drawSplit(SURFACE, 1, 1).drawn, first.drawn)).toBe(0);
    });
  });
});
