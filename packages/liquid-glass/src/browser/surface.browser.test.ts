import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { createGlassCompositor, type GlassCompositor } from "../render/compositor";
import { NEUTRAL_DISPLACEMENT_MAP } from "../render/contract";
import { boxMatchedSigma } from "../render/webgl/blur";
import {
  createWebglGlassRenderer,
  type WebglGlassDrawInput,
  type WebglGlassRenderer,
} from "../render/webgl/renderer";
import { frostRgba, frostedSceneSampler, shadeSurfacePixels } from "../surface/cpu";
import { surfaceViewport } from "../surface/geometry";
import {
  glassSurfaceLook,
  surfaceBlurRadiusPx,
  surfaceFrostGamma,
  type GlassSurfaceDraw,
  type GlassSurfaceLook,
  type GlassSurfaceLookOptions,
} from "../surface/look";
import { glassThumbTint, type GlassThumbTint } from "../thumb/tint";
import { makeScene } from "./fixtures";
import { idealGaussianBlur } from "./ideal-blur";
import { readCanvas, type PixelGrid } from "./pixels";

/**
 * The surface pass on a real GPU, held to the TypeScript version of the
 * same math (`shadeSurfacePixel`): the shader and the CPU fallback must
 * draw the same glass. With no frost the two read the same scene and must
 * agree to rounding; with frost the TypeScript version reads an exact
 * Gaussian of the scene, which the GPU's blur stage approximates.
 */

const renderers: WebglGlassRenderer[] = [];
const compositors: GlassCompositor[] = [];

afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy();
  for (const compositor of compositors.splice(0)) compositor.destroy();
  vi.restoreAllMocks();
});

interface Case {
  name: string;
  options?: GlassSurfaceLookOptions;
  /** Settings laid over the default look. */
  look?: Partial<GlassSurfaceLook>;
  alpha?: number;
  light?: number;
  tint?: GlassThumbTint | null;
  pixelRatio: number;
  /** The surface's box in the scene, CSS px. */
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

const SCENE_WIDTH = 200;
const SCENE_HEIGHT = 140;

/** A button: a capsule. */
const BUTTON = { left: 41.3, top: 47.6, width: 118.4, height: 44.2, radius: 999 };
/** A panel: continuous corners. */
const PANEL = { left: 34, top: 22, width: 132, height: 96, radius: 22 };
/** A chip, at a fractional place. */
const CHIP = { left: 70.25, top: 55.5, width: 61.5, height: 28.75, radius: 9.5 };

function makeInput(
  c: Case,
  scene: HTMLCanvasElement,
): { input: WebglGlassDrawInput; surface: GlassSurfaceDraw } {
  const surface: GlassSurfaceDraw = {
    look: { ...glassSurfaceLook({ width: c.width, height: c.height, ...c.options }), ...c.look },
    ...(c.alpha === undefined ? {} : { alpha: c.alpha }),
    ...(c.light === undefined ? {} : { light: c.light }),
    ...(c.tint ? { tint: c.tint } : {}),
  };
  // The lens's own blur is not a surface's: the look's frost is.
  const lens = normalizeLensParams({ width: c.width, height: c.height, radius: c.radius, blur: 9 });
  const geometry = { left: c.left, top: c.top, width: lens.width, height: lens.height, radius: lens.radius };
  const viewport = surfaceViewport(geometry, surface.look, c.pixelRatio);
  return {
    surface,
    input: {
      scene,
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens,
      geometry,
      sceneWidth: SCENE_WIDTH,
      sceneHeight: SCENE_HEIGHT,
      viewport: { left: viewport.left, top: viewport.top, width: viewport.width, height: viewport.height },
      fit: "fill",
      pixelRatio: c.pixelRatio,
      surface,
    },
  };
}

function sceneFor(c: Case, seed = 3): HTMLCanvasElement {
  return makeScene(Math.round(SCENE_WIDTH * c.pixelRatio), Math.round(SCENE_HEIGHT * c.pixelRatio), seed);
}

function drawGpu(input: WebglGlassDrawInput): PixelGrid {
  const renderer = createWebglGlassRenderer(document.createElement("canvas"));
  if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
  renderers.push(renderer);
  renderer.render(input);
  return readCanvas(renderer.canvas);
}

/**
 * The TypeScript version's picture. `frost`: "exact" reads an exact Gaussian
 * of the scene, in floating point; "box" frosts as the CPU fallback does.
 */
function drawCpu(
  c: Case,
  input: WebglGlassDrawInput,
  surface: GlassSurfaceDraw,
  scene: HTMLCanvasElement,
  frost: "exact" | "box" = "exact",
): PixelGrid {
  const pixels = scene.getContext("2d")!.getImageData(0, 0, scene.width, scene.height);
  const radius = surfaceBlurRadiusPx(surface.look, c.pixelRatio);
  const gamma = surfaceFrostGamma(surface.look, c.pixelRatio);
  let data: Uint8ClampedArray = pixels.data;
  if (radius > 0 && frost === "box") {
    frostRgba(data, scene.width, scene.height, radius, gamma);
  } else if (radius > 0) {
    const powered = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
      powered[i] = i % 4 === 3 ? data[i] : Math.pow(data[i] / 255, gamma) * 255;
    }
    const blurred = idealGaussianBlur(
      { width: scene.width, height: scene.height, data: powered },
      boxMatchedSigma(radius),
    );
    // The sampler only indexes: floats do as well as bytes.
    data = blurred as unknown as Uint8ClampedArray;
  }
  const sample = frostedSceneSampler(data, scene.width, scene.height, SCENE_WIDTH, SCENE_HEIGHT, gamma);
  const viewport = surfaceViewport(input.geometry, surface.look, c.pixelRatio);
  const { geometry } = input;
  const shaded = shadeSurfacePixels(
    {
      cx: geometry.left + geometry.width / 2,
      cy: geometry.top + geometry.height / 2,
      hx: geometry.width / 2,
      hy: geometry.height / 2,
      radius: geometry.radius,
    },
    surface,
    viewport,
    sample,
  );
  return { width: viewport.pixelWidth, height: viewport.pixelHeight, data: shaded };
}

/** How far apart two straight-alpha grids are, compared as premultiplied bytes. */
function premultipliedDelta(
  a: PixelGrid,
  b: PixelGrid,
  limit = 3,
): { max: number; over: number; mean: number; at: string } {
  let max = 0;
  let over = 0;
  let sum = 0;
  let at = "";
  for (let i = 0; i < a.data.length; i += 4) {
    const alphaA = a.data[i + 3] / 255;
    const alphaB = b.data[i + 3] / 255;
    let worst = Math.abs(a.data[i + 3] - b.data[i + 3]);
    for (let ch = 0; ch < 3; ch += 1) {
      worst = Math.max(worst, Math.abs(a.data[i + ch] * alphaA - b.data[i + ch] * alphaB));
    }
    sum += worst;
    if (worst > limit) over += 1;
    if (worst > max) {
      max = worst;
      const pixel = i / 4;
      at = `(${pixel % a.width}, ${Math.floor(pixel / a.width)}) gpu ${Array.from(a.data.slice(i, i + 4))} cpu ${Array.from(b.data.slice(i, i + 4))}`;
    }
  }
  return { max, over, mean: sum / (a.data.length / 4), at };
}

/** How many pixels differ by more than `by` in any channel, premultiplied. */
function differing(a: PixelGrid, b: PixelGrid, by: number): number {
  return premultipliedDelta(a, b, by).over;
}

/** How much the picture changes from pixel to pixel across the middle of the body. */
function detail(grid: PixelGrid): number {
  let total = 0;
  const y0 = Math.round(grid.height * 0.4);
  const y1 = Math.round(grid.height * 0.6);
  const x0 = Math.round(grid.width * 0.35);
  const x1 = Math.round(grid.width * 0.65);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * grid.width + x) * 4;
      for (let ch = 0; ch < 3; ch += 1) {
        total += Math.abs(grid.data[i + ch] - grid.data[i + 4 + ch]);
        total += Math.abs(grid.data[i + ch] - grid.data[i + grid.width * 4 + ch]);
      }
    }
  }
  return total;
}

/** The mean of the colour channels across the middle of the body, 0..255. */
function brightness(grid: PixelGrid): number {
  let total = 0;
  let count = 0;
  for (let y = Math.round(grid.height * 0.4); y < Math.round(grid.height * 0.6); y += 1) {
    for (let x = Math.round(grid.width * 0.35); x < Math.round(grid.width * 0.65); x += 1) {
      const i = (y * grid.width + x) * 4;
      total += grid.data[i] + grid.data[i + 1] + grid.data[i + 2];
      count += 3;
    }
  }
  return total / count;
}

const NO_FROST = { frost: 0 };

/** No frost: the shader and the TypeScript version read the same scene. */
const CASES: Case[] = [
  { name: "clear glass, a button", options: { material: "clear" }, pixelRatio: 2, ...BUTTON },
  {
    name: "clear glass on a dark page, a chip",
    options: { material: "clear", appearance: "dark" },
    pixelRatio: 3,
    ...CHIP,
  },
  { name: "clear glass, a panel at 1x", options: { material: "clear" }, pixelRatio: 1, ...PANEL },
  { name: "regular glass's face, a button", look: NO_FROST, pixelRatio: 2, ...BUTTON },
  {
    name: "regular glass's face on a dark page, a panel",
    options: { appearance: "dark" },
    look: NO_FROST,
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "regular glass at its most tinted, a chip at 1x",
    options: { tintAmount: 1 },
    look: NO_FROST,
    pixelRatio: 1,
    ...CHIP,
  },
  {
    name: "a floating panel's shadow, dark",
    options: { appearance: "dark", floating: true },
    look: NO_FROST,
    pixelRatio: 1,
    ...PANEL,
  },
  { name: "half there", options: { material: "clear" }, alpha: 0.5, pixelRatio: 2, ...BUTTON },
  { name: "half there, regular", look: NO_FROST, alpha: 0.35, pixelRatio: 1, ...CHIP },
  { name: "a full press's light", look: NO_FROST, light: 1, pixelRatio: 2, ...BUTTON },
  {
    name: "half a press's light on clear dark glass",
    options: { material: "clear", appearance: "dark" },
    light: 0.5,
    pixelRatio: 2,
    ...CHIP,
  },
  {
    name: "a colour over the face",
    look: { ...NO_FROST, tintColorR: 0.1, tintColorG: 0.45, tintColorB: 1, tintColor: 0.6 },
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "dimmed, with a wider and stronger hairline",
    options: { material: "clear" },
    look: { dim: 0.4, hairline: 0.9, hairlineCap: 0.6, hairlineWidth: 2.4 },
    pixelRatio: 2,
    ...CHIP,
  },
  {
    name: "a hard shadow to one side, grown",
    options: { material: "clear" },
    look: { shadow: 0.5, shadowX: 6, shadowY: -4, shadowBlur: 0, shadowSpread: 3 },
    pixelRatio: 2,
    ...CHIP,
  },
  // The dim comes before the face's tone, which is not a straight line: the order shows.
  { name: "regular glass's face, dimmed", look: { ...NO_FROST, dim: 0.4 }, pixelRatio: 2, ...BUTTON },
  {
    name: "a strong soft shadow, grown",
    look: { ...NO_FROST, shadow: 0.7, shadowX: -5, shadowY: 9, shadowBlur: 14, shadowSpread: 2 },
    pixelRatio: 1,
    ...BUTTON,
  },
  {
    name: "a deeper bend with more colour in it",
    options: { material: "clear" },
    look: { bezel: 26, pull: 0.6, falloff: 1.2, dispersion: 0.6 },
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "circular corners, no shadow and no hairline",
    options: { material: "clear" },
    look: { smoothing: 0, shadow: 0, hairline: 0 },
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "more light on the rims",
    look: { ...NO_FROST, shine: 0.8, sheen: 0.5 },
    pixelRatio: 3,
    ...CHIP,
  },
];

/** The library's own lens settings over the default look. */
const OPTICS_CASES: Case[] = [
  {
    name: "a plain bend",
    options: { material: "clear" },
    look: { scaleX: 18, scaleY: 12 },
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "a deep bend, little splay, colours apart, over a face",
    look: { ...NO_FROST, scaleX: 20, scaleY: 20, depth: 30, splay: 0.2, chroma: 2 },
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "a dome at 1x",
    options: { material: "clear" },
    look: { scaleX: 10, scaleY: 10, dome: 80, maxSlope: 100 },
    pixelRatio: 1,
    ...CHIP,
  },
  {
    name: "glow and edge light, turned, under a press",
    look: {
      ...NO_FROST,
      glow: 2,
      edge: 1.5,
      glowSpread: 0.4,
      glowExponent: 2.5,
      edgeExponent: 0.6,
      specularRotation: 120,
    },
    light: 0.6,
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "colours apart on the surface's own bend alone",
    options: { material: "clear" },
    look: { chroma: 3 },
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "colours apart on regular glass's bend, which has no fringe of its own",
    look: { ...NO_FROST, chroma: 3 },
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "everything, held by the fold cap",
    options: { material: "clear", appearance: "dark" },
    look: { scaleX: 60, scaleY: 60, depth: 20, splay: 0.5, chroma: 1, glow: 1, edge: 1, maxSlope: 0.5 },
    pixelRatio: 3,
    ...CHIP,
  },
];

/** Glass tints over the default look. */
const TINT_CASES: Case[] = [
  { name: "a named tint", look: NO_FROST, tint: glassThumbTint("rose"), pixelRatio: 2, ...BUTTON },
  {
    name: "a half fill and no colour left under it",
    options: { material: "clear" },
    tint: glassThumbTint({ color: "#2060ff", opacity: 0.5, saturation: 0 }),
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "more colour and a whole border",
    options: { material: "clear", appearance: "dark" },
    tint: glassThumbTint({ color: "#ffcc00", opacity: 0, borderOpacity: 1, saturation: 2.6 }),
    pixelRatio: 3,
    ...CHIP,
  },
  {
    name: "a highlight, off centre and turned, under a press",
    look: NO_FROST,
    light: 0.7,
    tint: glassThumbTint({
      opacity: 0,
      borderOpacity: 0,
      highlightColor: "#ff3080",
      highlightOpacity: 0.9,
      highlightX: 0.3,
      highlightY: 0.15,
      highlightWidth: 0.8,
      highlightHeight: 0.9,
      highlightCore: 0.2,
      highlightSpread: 0.9,
      highlightRotation: 35,
    }),
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "a coloured shadow, twice as strong, half there",
    options: { floating: true },
    look: NO_FROST,
    alpha: 0.5,
    tint: glassThumbTint({
      background: "rgba(255, 255, 255, 0)",
      border: "rgba(255, 255, 255, 0)",
      highlight: "rgba(255, 255, 255, 0)",
      highlightWidth: 1,
      highlightHeight: 1,
      highlightCore: 0.3,
      highlightSpread: 0.7,
      highlightRotation: 0,
      highlightX: 0.5,
      highlightY: 0.5,
      shadow: "rgba(20, 60, 255, 0.56)",
      saturation: 1,
    }),
    pixelRatio: 1,
    ...CHIP,
  },
  {
    name: "the playground's dark glass, over the library's own lens and a colour",
    look: {
      ...NO_FROST,
      scaleX: 14,
      scaleY: 10,
      chroma: 1.5,
      glow: 0.8,
      tintColorR: 1,
      tintColorG: 0.3,
      tintColorB: 0.2,
      tintColor: 0.3,
    },
    tint: glassThumbTint({
      color: "#000000",
      opacity: 0.1,
      borderOpacity: 0.48,
      highlightColor: "#000000",
      highlightWidth: 1.58,
      highlightHeight: 1.07,
      highlightCore: 0.67,
      highlightSpread: 1.13,
      highlightRotation: -10,
      highlightX: 0.5,
      highlightY: -0.03,
      highlightOpacity: 0.92,
      shadowOpacity: 0.19,
      saturation: 1.38,
    }),
    pixelRatio: 2,
    ...PANEL,
  },
  {
    // The fill goes on first and the highlight over it: in two colours the order shows.
    name: "a fill under a highlight of another colour",
    options: { material: "clear" },
    tint: glassThumbTint({
      color: "#2060ff",
      opacity: 0.5,
      borderOpacity: 0,
      highlightColor: "#ffd040",
      highlightOpacity: 0.8,
      highlightX: 0.4,
      highlightY: 0.3,
      highlightWidth: 1.2,
      highlightHeight: 1.1,
      highlightCore: 0.3,
      highlightSpread: 0.9,
      highlightRotation: 20,
    }),
    pixelRatio: 2,
    ...BUTTON,
  },
];

/** Frosted: the default looks as they are. */
const FROST_CASES: Case[] = [
  { name: "regular glass, a button", pixelRatio: 2, ...BUTTON },
  { name: "regular glass on a dark page, a panel", options: { appearance: "dark" }, pixelRatio: 2, ...PANEL },
  { name: "regular glass, a chip at 1x", pixelRatio: 1, ...CHIP },
  { name: "regular glass at 3x", options: { appearance: "dark" }, pixelRatio: 3, ...CHIP },
  {
    name: "a clear floating panel's light frost at 1x",
    options: { material: "clear", floating: true },
    pixelRatio: 1,
    ...PANEL,
  },
  {
    name: "a clear floating panel's light frost at 2x, dark",
    options: { material: "clear", floating: true, appearance: "dark" },
    pixelRatio: 2,
    ...PANEL,
  },
  {
    name: "the least tinted regular glass with the library's blur and lens over it",
    options: { tintAmount: 0 },
    look: { blur: 4, scaleX: 16, scaleY: 12, chroma: 1 },
    pixelRatio: 2,
    ...BUTTON,
  },
  {
    name: "the library's blur alone on clear glass",
    options: { material: "clear" },
    look: { blur: 5 },
    pixelRatio: 2,
    ...BUTTON,
  },
];

describe("the surface pass on this browser's GPU", () => {
  it.each(CASES)("draws what the TypeScript version draws: $name ($pixelRatio x)", (c) => {
    const scene = sceneFor(c);
    const { input, surface } = makeInput(c, scene);
    const gpu = drawGpu(input);
    const cpu = drawCpu(c, input, surface, scene);
    expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
    const delta = premultipliedDelta(gpu, cpu);
    // Float precision and the browser's unpremultiply on read-back.
    expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
  });

  it.each(OPTICS_CASES)(
    "draws the library's own lens as the TypeScript version does: $name ($pixelRatio x)",
    (c) => {
      const scene = sceneFor(c);
      const { input, surface } = makeInput(c, scene);
      const gpu = drawGpu(input);
      const cpu = drawCpu(c, input, surface, scene);
      expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
      const delta = premultipliedDelta(gpu, cpu);
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);

      // And it is a different picture from the look without the lens, on both.
      const plainCase = { ...c, look: c.look?.frost === 0 ? NO_FROST : undefined };
      const plain = makeInput(plainCase, scene);
      const changed = differing(gpu, drawGpu(plain.input), 6);
      expect(changed).toBeGreaterThan(gpu.width * gpu.height * 0.01);
      expect(differing(cpu, drawCpu(plainCase, plain.input, plain.surface, scene), 6)).toBeGreaterThan(
        changed * 0.8,
      );
    },
  );

  it.each(TINT_CASES)("draws a glass tint as the TypeScript version does: $name ($pixelRatio x)", (c) => {
    const scene = sceneFor(c);
    const { input, surface } = makeInput(c, scene);
    expect(surface.tint).toBeTruthy();
    const gpu = drawGpu(input);
    const cpu = drawCpu(c, input, surface, scene);
    expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
    const delta = premultipliedDelta(gpu, cpu);
    expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);

    // And it is a different picture from the same look untinted, on both.
    const plain = makeInput({ ...c, tint: null }, scene);
    const changed = differing(gpu, drawGpu(plain.input), 6);
    expect(changed).toBeGreaterThan(gpu.width * gpu.height * 0.01);
    expect(differing(cpu, drawCpu(c, plain.input, plain.surface, scene), 6)).toBeGreaterThan(changed * 0.8);
  });

  it.each(FROST_CASES)(
    "frosts as the TypeScript version over an exact blur does: $name ($pixelRatio x)",
    (c) => {
      const scene = sceneFor(c);
      const { input, surface } = makeInput(c, scene);
      expect(surfaceBlurRadiusPx(surface.look, c.pixelRatio)).toBeGreaterThan(0);
      const gpu = drawGpu(input);
      const cpu = drawCpu(c, input, surface, scene);
      expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
      // The blur stage is an approximation of the exact blur (see blur-quality.browser.test.ts),
      // and clear glass's fringes read it at three places.
      const delta = premultipliedDelta(gpu, cpu, 6);
      expect(delta.over, `pixels more than 6 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
      expect(delta.mean).toBeLessThan(1);
    },
  );

  it("a tint that asks for nothing is the untinted picture, to the byte", () => {
    const c = CASES[3];
    const scene = sceneFor(c);
    const nothing = glassThumbTint({
      background: "rgba(255, 255, 255, 0)",
      border: "rgba(255, 255, 255, 0)",
      highlight: "rgba(255, 255, 255, 0)",
      highlightWidth: 1,
      highlightHeight: 1,
      highlightCore: 0.3,
      highlightSpread: 0.7,
      highlightRotation: 0,
      highlightX: 0.5,
      highlightY: 0.5,
      shadow: "rgba(0, 0, 0, 0.28)",
      saturation: 1,
    });
    const plain = drawGpu(makeInput(c, scene).input);
    expect(differing(drawGpu(makeInput({ ...c, tint: nothing }, scene).input), plain, 0)).toBe(0);
  });

  it("a tint goes away with the draw that has none: the next surface is plain again", () => {
    const c = CASES[3];
    const scene = sceneFor(c);
    const renderer = createWebglGlassRenderer(document.createElement("canvas"));
    if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
    renderers.push(renderer);
    const plainInput = makeInput(c, scene).input;
    renderer.render(plainInput);
    const plain = readCanvas(renderer.canvas);
    renderer.render(makeInput({ ...c, tint: glassThumbTint("amber") }, scene).input);
    expect(differing(readCanvas(renderer.canvas), plain, 6)).toBeGreaterThan(100);
    renderer.render(plainInput);
    expect(differing(readCanvas(renderer.canvas), plain, 0)).toBe(0);
  });

  it("a press's light goes away with the draw that has none: the next surface is at rest again", () => {
    const c = CASES[0];
    const scene = sceneFor(c);
    const renderer = createWebglGlassRenderer(document.createElement("canvas"));
    if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
    renderers.push(renderer);
    const restInput = makeInput(c, scene).input;
    renderer.render(restInput);
    const rest = readCanvas(renderer.canvas);
    renderer.render(makeInput({ ...c, light: 1 }, scene).input);
    const pressed = readCanvas(renderer.canvas);
    expect(differing(pressed, rest, 6)).toBeGreaterThan(100);
    // The light takes the face towards white, and leaves what is around the body alone.
    expect(brightness(pressed)).toBeGreaterThan(brightness(rest) + 10);
    expect(Array.from(pressed.data.slice(0, 4))).toEqual(Array.from(rest.data.slice(0, 4)));
    // Half a press is in between.
    renderer.render(makeInput({ ...c, light: 0.5 }, scene).input);
    const half = brightness(readCanvas(renderer.canvas));
    expect(half).toBeGreaterThan(brightness(rest) + 4);
    expect(half).toBeLessThan(brightness(pressed) - 4);
    renderer.render(restInput);
    expect(differing(readCanvas(renderer.canvas), rest, 0)).toBe(0);
  });

  it("holds how much of the body is there to 0..1: more than all of it is all of it", () => {
    const c: Case = { name: "a floating panel", options: { floating: true }, pixelRatio: 2, ...PANEL };
    const scene = sceneFor(c, 5);
    const whole = drawGpu(makeInput({ ...c, look: NO_FROST, alpha: 1 }, scene).input);
    const more = drawGpu(makeInput({ ...c, look: NO_FROST, alpha: 1.5 }, scene).input);
    expect(differing(more, whole, 0)).toBe(0);
    // Half of it is another picture, body and shadow both; less than none of it is no picture.
    const half = drawGpu(makeInput({ ...c, look: NO_FROST, alpha: 0.5 }, scene).input);
    expect(differing(half, whole, 6)).toBeGreaterThan(100);
    const less = drawGpu(makeInput({ ...c, look: NO_FROST, alpha: -0.5 }, scene).input);
    expect(less.data.every((byte) => byte === 0)).toBe(true);
    // The TypeScript version holds it the same.
    const { input, surface } = makeInput({ ...c, look: NO_FROST, alpha: 1.5 }, scene);
    const delta = premultipliedDelta(more, drawCpu(c, input, surface, scene));
    expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
  });

  it("a frost goes away with the draw that has none: the next surface over the same scene is sharp again", () => {
    const c: Case = { name: "clear glass", options: { material: "clear" }, pixelRatio: 2, ...BUTTON };
    const scene = sceneFor(c);
    const renderer = createWebglGlassRenderer(document.createElement("canvas"));
    if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
    renderers.push(renderer);
    // The same scene key throughout: only the look says how the scene is to be read.
    const sharpInput = { ...makeInput(c, scene).input, sceneKey: "same" };
    renderer.render(sharpInput);
    const sharp = readCanvas(renderer.canvas);
    for (const frostGamma of [1.4, 0.8]) {
      renderer.render({
        ...makeInput({ ...c, look: { frost: 8, frostGamma } }, scene).input,
        sceneKey: "same",
      });
      expect(detail(readCanvas(renderer.canvas))).toBeLessThan(detail(sharp) * 0.5);
      renderer.render(sharpInput);
      expect(differing(readCanvas(renderer.canvas), sharp, 0)).toBe(0);
    }
  });

  it("frosts what shows through by the look's frost, and by nothing else", () => {
    const c: Case = { name: "clear glass", options: { material: "clear" }, pixelRatio: 2, ...BUTTON };
    const scene = sceneFor(c);
    const sharp = drawGpu(makeInput(c, scene).input);
    const soft = drawGpu(makeInput({ ...c, look: { frost: 3 } }, scene).input);
    const softer = drawGpu(makeInput({ ...c, look: { frost: 8 } }, scene).input);
    expect([soft.width, soft.height]).toEqual([sharp.width, sharp.height]);
    expect(detail(sharp)).toBeGreaterThan(0);
    expect(detail(soft)).toBeLessThan(detail(sharp) * 0.6);
    expect(detail(softer)).toBeLessThan(detail(soft) * 0.8);
    // The body itself is not blurred with it: the same pixels are glass, to a level of alpha where
    // its edge meets the hairline (which is weighed by the scene behind it, so it follows the frost).
    let moved = 0;
    for (let i = 3; i < sharp.data.length; i += 4) {
      if ((sharp.data[i] === 255) !== (soft.data[i] === 255)) {
        if (Math.abs(sharp.data[i] - soft.data[i]) > 2) moved += 1;
      }
    }
    expect(moved).toBe(0);
    // A frost that rounds to no pixels is the sharp picture, whatever gamma comes with it.
    const none = drawGpu(makeInput({ ...c, look: { frost: 0.1, frostGamma: 0.8 } }, scene).input);
    expect(differing(none, sharp, 0)).toBe(0);
    // The lens's own blur is not a surface's: with or without it, the same picture.
    const { input } = makeInput({ ...c, look: { frost: 3 } }, scene);
    expect(input.lens.blur).toBe(9);
    expect(differing(drawGpu({ ...input, lens: { ...input.lens, blur: 0 } }), soft, 0)).toBe(0);
    // The library's blur in the look is: it adds to the frost.
    const both = drawGpu(makeInput({ ...c, look: { frost: 3, blur: 6 } }, scene).input);
    expect(detail(both)).toBeLessThan(detail(soft) * 0.8);
  });

  it("averages the frost in the look's gamma: lighter above 1, darker below it", () => {
    const c: Case = { name: "clear glass", options: { material: "clear" }, pixelRatio: 2, ...PANEL };
    const scene = sceneFor(c);
    const inGamma = (frostGamma: number) =>
      drawGpu(makeInput({ ...c, look: { frost: 10, frostGamma, shine: 0, sheen: 0 } }, scene).input);
    const plain = inGamma(1);
    const light = inGamma(1.4);
    const dark = inGamma(0.8);
    // The busy scene behind it holds white stripes and black lines: where they are averaged the
    // gamma decides which of them the mix leans to.
    expect(brightness(light)).toBeGreaterThan(brightness(plain) + 3);
    expect(brightness(dark)).toBeLessThan(brightness(plain) - 1.5);
    // The same body and the same shade around it in all three, to a level or two of alpha.
    let moved = 0;
    for (let i = 3; i < plain.data.length; i += 4) {
      if (plain.data[i] !== 255 && plain.data[i] !== 0) continue;
      if (Math.abs(light.data[i] - plain.data[i]) > 2 || Math.abs(dark.data[i] - plain.data[i]) > 2)
        moved += 1;
    }
    expect(moved).toBe(0);
  });

  it("is glass inside the body and only shade outside it", () => {
    // A floating panel: its shadow is the deepest a surface casts.
    const c: Case = {
      name: "a floating panel",
      options: { floating: true },
      look: NO_FROST,
      pixelRatio: 2,
      ...PANEL,
    };
    const scene = sceneFor(c);
    const { input, surface } = makeInput(c, scene);
    const gpu = drawGpu(input);
    const viewport = input.viewport!;
    /** The output pixel that holds this point of the scene, CSS px. */
    const at = (cssX: number, cssY: number): number[] => {
      const x = Math.floor((cssX - viewport.left) * c.pixelRatio);
      const y = Math.floor((cssY - viewport.top) * c.pixelRatio);
      return Array.from(gpu.data.slice((y * gpu.width + x) * 4, (y * gpu.width + x) * 4 + 4));
    };
    const right = c.left + c.width;
    const bottom = c.top + c.height;
    const centreX = c.left + c.width / 2;
    const centreY = c.top + c.height / 2;

    // Inside: opaque, and a picture.
    expect(at(centreX, centreY)[3]).toBe(255);
    for (let x = c.left + 3; x < right - 3; x += 1) expect(at(x, centreY)[3], `x ${x}`).toBe(255);
    for (let y = c.top + 3; y < bottom - 3; y += 1) expect(at(centreX, y)[3], `y ${y}`).toBe(255);
    expect(detail(gpu)).toBeGreaterThan(0);

    // Outside, past the hairline: no colour at all, and never opaque.
    const past = surface.look.hairlineWidth + 2;
    let outside = 0;
    for (let y = 0; y < gpu.height; y += 1) {
      for (let x = 0; x < gpu.width; x += 1) {
        const cssX = viewport.left + (x + 0.5) / c.pixelRatio;
        const cssY = viewport.top + (y + 0.5) / c.pixelRatio;
        if (cssX > c.left - past && cssX < right + past && cssY > c.top - past && cssY < bottom + past)
          continue;
        const i = (y * gpu.width + x) * 4;
        outside += 1;
        if (gpu.data[i] + gpu.data[i + 1] + gpu.data[i + 2] !== 0 || gpu.data[i + 3] > 40) {
          throw new Error(`(${x}, ${y}) outside the body is ${Array.from(gpu.data.slice(i, i + 4))}`);
        }
      }
    }
    expect(outside).toBeGreaterThan(gpu.width * gpu.height * 0.5);

    // The shadow is there under the body, deeper than above it (it is thrown 8 px down), and fades away.
    const under = at(centreX, bottom + 6)[3];
    expect(under).toBeGreaterThan(8);
    expect(under).toBeGreaterThan(at(centreX, c.top - 6)[3]);
    expect(at(centreX, bottom + 40)[3]).toBeLessThan(under);
    // The top-left corner of the output is far outside: at most a trace of it.
    expect(Array.from(gpu.data.slice(0, 3))).toEqual([0, 0, 0]);
    expect(gpu.data[3]).toBeLessThan(4);

    // And a body that casts no shadow and has no hairline leaves nothing around it at all.
    const bareInput = makeInput({ ...c, look: { ...NO_FROST, shadow: 0, hairline: 0 } }, scene).input;
    const bare = drawGpu(bareInput);
    const bareViewport = bareInput.viewport!;
    expect(bareViewport.width).toBeLessThan(viewport.width);
    for (let y = 0; y < bare.height; y += 1) {
      for (let x = 0; x < bare.width; x += 1) {
        const cssX = bareViewport.left + (x + 0.5) / c.pixelRatio;
        const cssY = bareViewport.top + (y + 0.5) / c.pixelRatio;
        if (cssX > c.left - 1 && cssX < right + 1 && cssY > c.top - 1 && cssY < bottom + 1) continue;
        const i = (y * bare.width + x) * 4;
        if (bare.data[i + 3] !== 0)
          throw new Error(`(${x}, ${y}) around a bare body has alpha ${bare.data[i + 3]}`);
      }
    }
  });
});

function createCompositor(): GlassCompositor {
  const compositor = createGlassCompositor();
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  compositors.push(compositor);
  return compositor;
}

/** Counts the shader programs created, on every WebGL2 context. */
function countPrograms(): { count: () => number } {
  let created = 0;
  const createProgram = WebGL2RenderingContext.prototype.createProgram;
  vi.spyOn(WebGL2RenderingContext.prototype, "createProgram").mockImplementation(function (
    this: WebGL2RenderingContext,
  ) {
    created += 1;
    return createProgram.call(this);
  });
  return { count: () => created };
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Waits, a task at a time, for something the browser does in the background. */
async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 5000) throw new Error(`timed out waiting for ${what}`);
    await nextTask();
  }
}

describe("the surface program on the shared compositor", () => {
  it("is not built until it is asked for, and then once", async () => {
    const programs = countPrograms();
    const compositor = createCompositor();
    expect(await compositor.whenReady()).toBe(true);
    // Let whatever the compositor builds on its own get under way.
    await nextTask();
    const before = programs.count();
    compositor.prepareProgram("surface");
    expect(programs.count()).toBe(before + 1);
    await until(() => compositor.prepareProgram("surface"), "the surface program");
    expect(compositor.prepareProgram("surface")).toBe(true);
    expect(programs.count()).toBe(before + 1);
    // The thumb program is the same file and another program: asking for it builds one more.
    compositor.prepareProgram("thumb");
    expect(programs.count()).toBe(before + 2);
    await until(() => compositor.prepareProgram("thumb"), "the thumb program");
    expect(compositor.prepareProgram("surface")).toBe(true);
    expect(programs.count()).toBe(before + 2);
  });

  it("can be asked for while the compositor is still starting", async () => {
    const programs = countPrograms();
    const compositor = createCompositor();
    compositor.prepareProgram("surface");
    expect(await compositor.whenReady()).toBe(true);
    await until(() => compositor.prepareProgram("surface"), "the surface program");
    const built = programs.count();
    // Drawing a surface builds nothing more.
    const c = CASES[0];
    const scene = sceneFor(c);
    const target = document.createElement("canvas");
    expect(compositor.register({ canvas: target }).update(makeInput(c, scene).input)).toBe(true);
    await Promise.resolve();
    expect(programs.count()).toBe(built);
  });

  it.each([CASES[0], CASES[4], CASES[6], OPTICS_CASES[1], TINT_CASES[0], TINT_CASES[5]])(
    "draws a surface into its canvas as the TypeScript version does, without being asked first: $name ($pixelRatio x)",
    async (c) => {
      const scene = sceneFor(c);
      const { input, surface } = makeInput(c, scene);
      expect(surfaceBlurRadiusPx(surface.look, c.pixelRatio)).toBe(0);
      const cpu = drawCpu(c, input, surface, scene);
      const compositor = createCompositor();
      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      expect(compositor.register({ canvas: target, onFallback }).update(input)).toBe(true);
      await compositor.whenReady();
      await until(
        () => target.width === cpu.width && target.height === cpu.height,
        "the surface's first draw",
      );
      const drawn = readCanvas(target);
      const delta = premultipliedDelta(drawn, cpu);
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
      expect(onFallback).not.toHaveBeenCalled();
    },
  );

  it.each([FROST_CASES[0], FROST_CASES[1], FROST_CASES[4]])(
    "frosts a surface's scene as the TypeScript version over an exact blur does, without being asked first: $name ($pixelRatio x)",
    async (c) => {
      const scene = sceneFor(c);
      const { input, surface } = makeInput(c, scene);
      expect(surfaceBlurRadiusPx(surface.look, c.pixelRatio)).toBeGreaterThan(0);
      expect(surfaceFrostGamma(surface.look, c.pixelRatio)).not.toBe(1);
      const cpu = drawCpu(c, input, surface, scene);
      const compositor = createCompositor();
      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      expect(compositor.register({ canvas: target, onFallback }).update(input)).toBe(true);
      await compositor.whenReady();
      await until(
        () => target.width === cpu.width && target.height === cpu.height,
        "the surface's first draw",
      );
      // The blur stage's approximation of the exact blur, as on the renderer of its own.
      const delta = premultipliedDelta(readCanvas(target), cpu, 6);
      expect(delta.over, `pixels more than 6 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
      expect(delta.mean).toBeLessThan(1);
      expect(onFallback).not.toHaveBeenCalled();
    },
  );

  it("draws a light and a dark frosted surface in one flush, each over its own scene in its own gamma", async () => {
    const light = FROST_CASES[0];
    const dark = FROST_CASES[1];
    const compositor = createCompositor();
    expect(await compositor.whenReady()).toBe(true);
    const draws = [light, dark].map((c) => {
      const scene = sceneFor(c);
      const { input, surface } = makeInput(c, scene);
      const target = document.createElement("canvas");
      compositor.register({ canvas: target }).update({ ...input, sceneKey: c.name });
      return { target, cpu: drawCpu(c, input, surface, scene) };
    });
    await until(() => compositor.prepareProgram("surface"), "the surface program");
    compositor.flush();
    for (const { target, cpu } of draws) {
      const drawn = readCanvas(target);
      expect([drawn.width, drawn.height]).toEqual([cpu.width, cpu.height]);
      const delta = premultipliedDelta(drawn, cpu, 6);
      expect(delta.over, `pixels more than 6 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
      expect(delta.mean).toBeLessThan(1);
    }
  });
});
