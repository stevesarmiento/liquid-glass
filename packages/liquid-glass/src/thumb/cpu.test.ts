import { afterEach, describe, expect, it, vi } from "vitest";

import { createThumbSceneSampler, renderThumbCanvas, shadeThumbPixels } from "./cpu";
import { thumbViewport, type ThumbViewport } from "./geometry";
import { glassThumbLook, type GlassThumbLens } from "./look";
import { shadeThumbPixel, type ThumbSceneSampler, type ThumbShape } from "./shade";

/** A 2 x 2 image whose four texels differ in every channel (the alpha bytes are there to be ignored). */
const FOUR = new Uint8ClampedArray([
  // (0, 0) and (1, 0)
  0, 100, 200, 255, 255, 0, 50, 7,
  // (0, 1) and (1, 1)
  51, 51, 51, 0, 102, 204, 0, 255,
]);
const TEXELS = [
  [0, 100, 200],
  [255, 0, 50],
  [51, 51, 51],
  [102, 204, 0],
];

function read(sample: ThumbSceneSampler, x: number, y: number): number[] {
  const out = new Float32Array([9, 9, 9, 9]);
  sample(x, y, out);
  return Array.from(out);
}

function expectColor(actual: number[], bytes: number[]): void {
  for (let c = 0; c < 3; c += 1) expect(actual[c]).toBeCloseTo(bytes[c] / 255, 6);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createThumbSceneSampler", () => {
  const sample = createThumbSceneSampler(FOUR, 2, 2, 2, 2);

  it("reads a texel at its centre, as straight colour in 0..1", () => {
    expectColor(read(sample, 0.5, 0.5), TEXELS[0]);
    expectColor(read(sample, 1.5, 0.5), TEXELS[1]);
    expectColor(read(sample, 0.5, 1.5), TEXELS[2]);
    expectColor(read(sample, 1.5, 1.5), TEXELS[3]);
  });

  it("writes three channels and leaves the fourth alone", () => {
    expect(read(sample, 0.5, 0.5)[3]).toBe(9);
    expect(read(sample, 1.5, 1.5)[3]).toBe(9);
  });

  it("blends neighbours linearly between their centres", () => {
    // Halfway along the top row.
    expectColor(read(sample, 1, 0.5), [127.5, 50, 125]);
    // A quarter of the way from the left texel to the right one.
    expectColor(read(sample, 0.75, 0.5), [63.75, 75, 162.5]);
    // Halfway down the left column.
    expectColor(read(sample, 0.5, 1), [25.5, 75.5, 125.5]);
    // Three quarters of the way down the right column.
    expectColor(read(sample, 1.5, 1.25), [140.25, 153, 12.5]);
    // The middle of all four.
    expectColor(read(sample, 1, 1), [102, 88.75, 75.25]);
  });

  it("holds the edge texel from its centre outward, and beyond the image", () => {
    expectColor(read(sample, 0, 0), TEXELS[0]);
    expectColor(read(sample, 0.2, 0.3), TEXELS[0]);
    expectColor(read(sample, -50, -50), TEXELS[0]);
    expectColor(read(sample, 2, 0), TEXELS[1]);
    expectColor(read(sample, 99, -3), TEXELS[1]);
    expectColor(read(sample, -1, 2), TEXELS[2]);
    expectColor(read(sample, 2, 2), TEXELS[3]);
    expectColor(read(sample, 1e6, 1e6), TEXELS[3]);
    // Along an edge it still blends along that edge.
    expectColor(read(sample, 1, -4), [127.5, 50, 125]);
    expectColor(read(sample, 7, 1), [178.5, 102, 25]);
  });

  it("maps CSS px to texels by the scene's size, not the image's", () => {
    // The same image stretched over 20 x 10 px: texel centres at (5, 2.5), (15, 2.5), ...
    const stretched = createThumbSceneSampler(FOUR, 2, 2, 20, 10);
    expectColor(read(stretched, 5, 2.5), TEXELS[0]);
    expectColor(read(stretched, 15, 2.5), TEXELS[1]);
    expectColor(read(stretched, 5, 7.5), TEXELS[2]);
    expectColor(read(stretched, 15, 7.5), TEXELS[3]);
    expectColor(read(stretched, 10, 5), [102, 88.75, 75.25]);
    expectColor(read(stretched, 10, 2.5), [127.5, 50, 125]);
    expectColor(read(stretched, 20, 10), TEXELS[3]);
  });

  it("reads a scene drawn at 2x at half-px steps", () => {
    // 4 x 2 texels over 2 x 1 px: red counts the column, green the row.
    const dense = new Uint8ClampedArray(4 * 2 * 4);
    for (let y = 0; y < 2; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        dense[(y * 4 + x) * 4] = x * 40;
        dense[(y * 4 + x) * 4 + 1] = y * 200;
        dense[(y * 4 + x) * 4 + 2] = 17;
      }
    }
    const sampler = createThumbSceneSampler(dense, 4, 2, 2, 1);
    expectColor(read(sampler, 0.25, 0.25), [0, 0, 17]);
    expectColor(read(sampler, 0.75, 0.25), [40, 0, 17]);
    expectColor(read(sampler, 1.75, 0.75), [120, 200, 17]);
    expectColor(read(sampler, 1, 0.5), [60, 100, 17]);
    // Rows do not bleed into each other: the second row starts at index 16.
    expectColor(read(sampler, 0.25, 0.75), [0, 200, 17]);
  });

  it("a one-texel image is that colour everywhere", () => {
    const one = createThumbSceneSampler(new Uint8ClampedArray([10, 20, 30, 255]), 1, 1, 40, 40);
    for (const [x, y] of [
      [0, 0],
      [20, 20],
      [40, 40],
      [-5, 90],
    ]) {
      expectColor(read(one, x, y), [10, 20, 30]);
    }
  });
});

/** The lifted lens of a switch at (35, 23.5): 50 x 33. */
const SHAPE: ThumbShape = { cx: 60, cy: 40, hx: 25, hy: 16.5, radius: 16.5 };
const LENS: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
const BOX = { left: 35, top: 23.5, width: 50, height: 33 };
const gradient: ThumbSceneSampler = (x, y, out) => {
  out[0] = Math.min(Math.max(x / 120, 0), 1);
  out[1] = Math.min(Math.max(y / 80, 0), 1);
  out[2] = 0.4;
};

/** What `shadeThumbPixels` should hold at one pixel: `shadeThumbPixel` at its centre, un-premultiplied. */
function expected(viewport: ThumbViewport, x: number, y: number, lens = LENS, sample = gradient): number[] {
  const out = new Float32Array(4);
  const cssX = viewport.left + ((x + 0.5) * viewport.width) / viewport.pixelWidth;
  const cssY = viewport.top + ((y + 0.5) * viewport.height) / viewport.pixelHeight;
  shadeThumbPixel(cssX, cssY, SHAPE, lens, viewport.width / viewport.pixelWidth, sample, out);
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

describe("shadeThumbPixels", () => {
  it.each([1, 2, 1.5])("at %sx, is every pixel of the viewport shaded at its centre", (ratio) => {
    const viewport = thumbViewport(BOX, LENS.look, ratio);
    const bytes = shadeThumbPixels(SHAPE, LENS, viewport, gradient);

    expect(bytes).toBeInstanceOf(Uint8ClampedArray);
    expect(bytes).toHaveLength(viewport.pixelWidth * viewport.pixelHeight * 4);
    let mismatches = 0;
    for (let y = 0; y < viewport.pixelHeight; y += 1) {
      for (let x = 0; x < viewport.pixelWidth; x += 1) {
        const want = expected(viewport, x, y);
        const got = pixelAt(bytes, viewport, x, y);
        if (got.some((value, c) => value !== want[c])) mismatches += 1;
      }
    }
    expect(mismatches).toBe(0);
  });

  it("draws the library's own lens when the look turns it on, as shadeThumbPixel does", () => {
    const look = { ...LENS.look, scaleX: 16, scaleY: 12, depth: 18, splay: 0.4, chroma: 2, glow: 1 };
    const lens: GlassThumbLens = { ...LENS, look };
    const viewport = thumbViewport(BOX, look, 2);
    const bytes = shadeThumbPixels(SHAPE, lens, viewport, gradient);
    const plain = shadeThumbPixels(SHAPE, LENS, viewport, gradient);
    let mismatches = 0;
    let changed = 0;
    for (let y = 0; y < viewport.pixelHeight; y += 1) {
      for (let x = 0; x < viewport.pixelWidth; x += 1) {
        const want = expected(viewport, x, y, lens);
        const got = pixelAt(bytes, viewport, x, y);
        if (got.some((value, c) => value !== want[c])) mismatches += 1;
        if (got.some((value, c) => Math.abs(value - pixelAt(plain, viewport, x, y)[c]) > 4)) changed += 1;
      }
    }
    expect(mismatches).toBe(0);
    // A good part of the face is a different picture from the default look's.
    expect(changed).toBeGreaterThan(viewport.pixelWidth * viewport.pixelHeight * 0.05);
  });

  it("is opaque glass on the lens, shadow below it and nothing in the corners", () => {
    const viewport = thumbViewport(BOX, LENS.look, 1);
    const bytes = shadeThumbPixels(SHAPE, LENS, viewport, gradient);
    const at = (cssX: number, cssY: number) =>
      pixelAt(bytes, viewport, Math.floor(cssX - viewport.left), Math.floor(cssY - viewport.top));

    const centre = at(SHAPE.cx, SHAPE.cy);
    expect(centre[3]).toBe(255);
    // The scene there (0.5, 0.5, 0.4), under the veil.
    expect(centre[0]).toBeGreaterThan(120);
    expect(centre[2]).toBeLessThan(centre[0]);

    const shadow = at(SHAPE.cx, SHAPE.cy + SHAPE.hy + 6);
    expect(shadow.slice(0, 3)).toEqual([0, 0, 0]);
    expect(shadow[3]).toBeGreaterThan(5);
    expect(shadow[3]).toBeLessThan(40);

    expect(at(viewport.left + 0.5, viewport.top + 0.5)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(bytes, viewport, viewport.pixelWidth - 1, 0)).toEqual([0, 0, 0, 0]);
  });

  it("writes straight alpha: a half-covered edge pixel keeps the face's full colour", () => {
    // At rest, with nothing that tints the rim, over a flat scene.
    const look = {
      ...glassThumbLook("slider"),
      rimShade: 0,
      shine: 0,
      sheen: 0,
      endShade: 0,
      shoulderShade: 0,
    };
    const lens: GlassThumbLens = { kind: "slider", lift: 0, alpha: 1, look };
    const flat: ThumbSceneSampler = (_x, _y, out) => out.fill(0.6, 0, 3);
    // One row of pixels straddling the top edge: their centres are half a px inside the measured edge.
    const viewport: ThumbViewport = {
      left: 56,
      top: SHAPE.cy - SHAPE.hy,
      width: 8,
      height: 1,
      pixelWidth: 8,
      pixelHeight: 1,
    };
    const bytes = shadeThumbPixels(SHAPE, lens, viewport, flat);
    const inside = shadeThumbPixels(SHAPE, lens, { ...viewport, top: SHAPE.cy - 0.5 }, flat);
    for (let x = 0; x < 8; x += 1) {
      const edge = pixelAt(bytes, viewport, x, 0);
      // About half covered.
      expect(edge[3]).toBeGreaterThan(118);
      expect(edge[3]).toBeLessThan(138);
      // Premultiplied it would be about half of this.
      expect(edge[0]).toBeGreaterThan(pixelAt(inside, viewport, x, 0)[0] - 12);
      expect(edge[0]).toBeGreaterThan(140);
    }
  });

  it("leaves pixels with no coverage at transparent black", () => {
    const viewport = thumbViewport(BOX, LENS.look, 1);
    const gone = shadeThumbPixels(SHAPE, { ...LENS, alpha: 0 }, viewport, gradient);
    expect(gone.every((value) => value === 0)).toBe(true);
  });

  it("takes the pixel size from the viewport: a denser one has a crisper edge", () => {
    const lens: GlassThumbLens = { ...LENS, lift: 0 };
    const partial = (ratio: number) => {
      const viewport = thumbViewport(BOX, lens.look, ratio);
      const bytes = shadeThumbPixels(SHAPE, lens, viewport, gradient);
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

describe("renderThumbCanvas", () => {
  const viewport = thumbViewport(BOX, LENS.look, 2);
  const inputFor = (canvas: HTMLCanvasElement, scene: HTMLCanvasElement) => ({
    canvas,
    scene,
    sceneWidth: 120,
    sceneHeight: 80,
    shape: SHAPE,
    lens: LENS,
    viewport,
  });

  it("shades the viewport from the scene's pixels and puts the result in the canvas", () => {
    const scene = sceneOf(240, 160, [200, 100, 50]);
    const target = targetOf();

    expect(renderThumbCanvas(inputFor(target.canvas, scene.canvas))).toBe(true);

    // Sized to the viewport's device pixels.
    expect(target.canvas.width).toBe(viewport.pixelWidth);
    expect(target.canvas.height).toBe(viewport.pixelHeight);
    // The whole scene, read once.
    expect(scene.getImageData).toHaveBeenCalledTimes(1);
    expect(scene.getImageData).toHaveBeenCalledWith(0, 0, 240, 160);
    expect(target.createImageData).toHaveBeenCalledWith(viewport.pixelWidth, viewport.pixelHeight);
    expect(target.putImageData).toHaveBeenCalledTimes(1);
    const [image, x, y] = target.putImageData.mock.calls[0];
    expect([x, y]).toEqual([0, 0]);
    expect(image).toBe(target.createImageData.mock.results[0].value);

    // The pixels: what the sampler over those bytes shades to.
    const sample = createThumbSceneSampler(scene.data, 240, 160, 120, 80);
    const want = shadeThumbPixels(SHAPE, LENS, viewport, sample);
    expect(Array.from(image.data as Uint8ClampedArray)).toEqual(Array.from(want));
    // And that is the scene's colour under the veil at the lens's centre.
    const centre = pixelAt(
      image.data,
      viewport,
      Math.floor((SHAPE.cx - viewport.left) * 2),
      Math.floor((SHAPE.cy - viewport.top) * 2),
    );
    expect(centre[3]).toBe(255);
    expect(centre[0]).toBeGreaterThan(centre[1]);
    expect(centre[1]).toBeGreaterThan(centre[2]);
  });

  it("maps the scene's pixels over its CSS size, whatever its density", () => {
    // The same picture at 1x and at 2x gives the same canvas.
    const at1 = sceneOf(120, 80, [30, 160, 90]);
    const at2 = sceneOf(240, 160, [30, 160, 90]);
    const first = targetOf();
    const second = targetOf();
    renderThumbCanvas(inputFor(first.canvas, at1.canvas));
    renderThumbCanvas(inputFor(second.canvas, at2.canvas));
    expect(Array.from(first.putImageData.mock.calls[0][0].data as Uint8ClampedArray)).toEqual(
      Array.from(second.putImageData.mock.calls[0][0].data as Uint8ClampedArray),
    );
  });

  it("asks for a scene context it can read back from, and a plain one to draw into", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    const target = targetOf();
    renderThumbCanvas(inputFor(target.canvas, scene.canvas));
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

    expect(renderThumbCanvas(inputFor(target.canvas, scene.canvas))).toBe(true);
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
      renderThumbCanvas(inputFor(target.canvas, scene.canvas));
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

    expect(renderThumbCanvas(inputFor(target.canvas, scene))).toBe(false);

    expect(target.putImageData).not.toHaveBeenCalled();
    expect(target.canvas.width).toBe(5);
  });

  it("returns false when the canvas has no 2D context", () => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    const canvas = stubCanvas(null);

    expect(renderThumbCanvas(inputFor(canvas, scene.canvas))).toBe(false);

    expect(scene.getImageData).not.toHaveBeenCalled();
  });

  describe("with a look that asks for a blur", () => {
    /** A scene that is black on its left half and white on its right. */
    const split = (width: number, height: number) => {
      const scene = sceneOf(width, height, [0, 0, 0]);
      for (let y = 0; y < height; y += 1) {
        for (let x = width / 2; x < width; x += 1) scene.data.set([255, 255, 255, 255], (y * width + x) * 4);
      }
      return scene;
    };
    /** A plain look, so a pixel on the face is the scene's colour and little else. */
    const plain = {
      ...LENS.look,
      pinchX: 0,
      pinchY: 0,
      squeeze: 0,
      veil: 0,
      vivid: 0,
      shoulderShade: 0,
      endShade: 0,
      reflect: 0,
      shine: 0,
      sheen: 0,
    };
    /** The red byte along the row through the lens's centre, a pixel per CSS px either side of the split. */
    const row = (blur: number, pixelRatio?: number, density = 2): number[] => {
      const scene = split(120 * density, 80 * density);
      const target = targetOf();
      renderThumbCanvas({
        ...inputFor(target.canvas, scene.canvas),
        lens: { ...LENS, look: { ...plain, blur } },
        pixelRatio,
      });
      const [image] = target.putImageData.mock.calls[0];
      const y = Math.floor((SHAPE.cy - viewport.top) * 2);
      return [-6, -3, -1, 1, 3, 6].map(
        (dx) => pixelAt(image.data, viewport, Math.floor((SHAPE.cx + dx - viewport.left) * 2), y)[0],
      );
    };

    it("reads the scene sharp at 0", () => {
      const sharp = row(0, 2);
      // Black to the left of the split, white to the right, with nothing between.
      expect(Math.max(...sharp.slice(0, 3))).toBeLessThan(12);
      expect(Math.min(...sharp.slice(3))).toBeGreaterThan(235);
    });

    it("softens what is seen through the lens, more for a larger blur", () => {
      const soft = row(3, 2);
      // A ramp across the split now, rising all the way.
      for (let i = 1; i < soft.length; i += 1) expect(soft[i]).toBeGreaterThanOrEqual(soft[i - 1]);
      expect(soft[2]).toBeGreaterThan(60);
      expect(soft[3]).toBeLessThan(195);
      expect(soft[0]).toBeLessThan(12);
      expect(soft[5]).toBeGreaterThan(235);

      const softer = row(6, 2);
      expect(softer[1]).toBeGreaterThan(soft[1]);
      expect(softer[4]).toBeLessThan(soft[4]);
    });

    it("measures the blur in CSS px: the same softness on a scene of any density", () => {
      const at2 = row(3, 2, 2);
      const at1 = row(3, 1, 1);
      for (let i = 0; i < at2.length; i += 1) expect(Math.abs(at2[i] - at1[i])).toBeLessThan(40);
      // Without the density the box would be half as wide on the denser scene.
      const unscaled = row(3, 1, 2);
      expect(unscaled[2]).toBeLessThan(at2[2] - 8);
    });

    it("takes a density below 1, or none, as 1", () => {
      expect(row(3, undefined, 1)).toEqual(row(3, 1, 1));
      expect(row(3, 0.25, 1)).toEqual(row(3, 1, 1));
    });

    it("blurs by whole scene pixels: a blur that rounds to none is none", () => {
      expect(row(0.2, 2)).toEqual(row(0, 2));
      expect(row(1, 2)).not.toEqual(row(0, 2));
      // One scene pixel is already a blur: the pixels next to the split take some of the other side.
      const one = row(1, 1, 1);
      const sharp = row(0, 1, 1);
      expect(one[2]).toBeGreaterThan(sharp[2] + 30);
      expect(one[3]).toBeLessThan(sharp[3] - 10);
      expect([one[0], one[5]]).toEqual([sharp[0], sharp[5]]);
    });

    it("holds the blur to the range LensParams gives it", () => {
      expect(row(-5, 2)).toEqual(row(0, 2));
      expect(row(Number.NaN, 2)).toEqual(row(0, 2));
    });

    it("reads the scene once all the same", () => {
      const scene = split(240, 160);
      const target = targetOf();
      renderThumbCanvas({
        ...inputFor(target.canvas, scene.canvas),
        lens: { ...LENS, look: { ...plain, blur: 4 } },
        pixelRatio: 2,
      });
      expect(scene.getImageData).toHaveBeenCalledTimes(1);
      expect(target.putImageData).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["no width", 0, 80],
    ["no height", 120, 0],
  ])("returns false for a scene with %s", (_name, width, height) => {
    const scene = sceneOf(120, 80, [0, 0, 0]);
    scene.canvas.width = width;
    scene.canvas.height = height;
    const target = targetOf();

    expect(renderThumbCanvas(inputFor(target.canvas, scene.canvas))).toBe(false);

    expect(scene.getImageData).not.toHaveBeenCalled();
    expect(target.putImageData).not.toHaveBeenCalled();
  });
});
