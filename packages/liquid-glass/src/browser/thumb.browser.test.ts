import { afterEach, describe, expect, it, vi } from "vitest";

import { createGlassCompositor, type GlassCompositor } from "../render/compositor";
import { NEUTRAL_DISPLACEMENT_MAP } from "../render/contract";
import { normalizeLensParams } from "../engine/defaults";
import {
  createWebglGlassRenderer,
  type WebglGlassDrawInput,
  type WebglGlassRenderer,
} from "../render/webgl/renderer";
import { createThumbSceneSampler, shadeThumbPixels } from "../thumb/cpu";
import { thumbViewport } from "../thumb/geometry";
import {
  glassThumbLook,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLens,
  type GlassThumbLook,
} from "../thumb/look";
import { glassThumbTint, type GlassThumbTint } from "../thumb/tint";
import { makeScene } from "./fixtures";
import { readCanvas, type PixelGrid } from "./pixels";

/**
 * The thumb pass on a real GPU, held to the TypeScript version of the same
 * math (`shadeThumbPixel`): the shader and the CPU fallback must draw the
 * same lens.
 */

const renderers: WebglGlassRenderer[] = [];
const compositors: GlassCompositor[] = [];

afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy();
  for (const compositor of compositors.splice(0)) compositor.destroy();
  vi.restoreAllMocks();
});

interface Case {
  kind: GlassThumbKind;
  appearance: GlassThumbAppearance;
  lift: number;
  alpha: number;
  pixelRatio: number;
  /** Lens box in the scene, CSS px. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Settings laid over the default look. */
  look?: Partial<GlassThumbLook>;
  /** A glass tint over the lens. */
  tint?: GlassThumbTint | null;
  /** What the look is for, in a test's name. */
  name?: string;
}

const SCENE_WIDTH = 160;
const SCENE_HEIGHT = 110;

function makeInput(c: Case, scene: HTMLCanvasElement): { input: WebglGlassDrawInput; thumb: GlassThumbLens } {
  const thumb: GlassThumbLens = {
    kind: c.kind,
    lift: c.lift,
    alpha: c.alpha,
    look: { ...glassThumbLook(c.kind, c.appearance), ...c.look },
    ...(c.tint ? { tint: c.tint } : {}),
  };
  // The lens's own blur is not a thumb's: the look's is.
  const lens = normalizeLensParams({ width: c.width, height: c.height, radius: 999, blur: 9 });
  const geometry = { left: c.left, top: c.top, width: lens.width, height: lens.height, radius: lens.radius };
  const viewport = thumbViewport(geometry, thumb.look, c.pixelRatio);
  return {
    thumb,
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
      thumb,
    },
  };
}

function drawGpu(input: WebglGlassDrawInput): PixelGrid {
  const renderer = createWebglGlassRenderer(document.createElement("canvas"));
  if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
  renderers.push(renderer);
  renderer.render(input);
  return readCanvas(renderer.canvas);
}

function drawCpu(
  c: Case,
  input: WebglGlassDrawInput,
  thumb: GlassThumbLens,
  scene: HTMLCanvasElement,
): PixelGrid {
  const pixels = scene.getContext("2d")!.getImageData(0, 0, scene.width, scene.height);
  const sample = createThumbSceneSampler(pixels.data, scene.width, scene.height, SCENE_WIDTH, SCENE_HEIGHT);
  const viewport = thumbViewport(input.geometry, thumb.look, c.pixelRatio);
  const { geometry } = input;
  const data = shadeThumbPixels(
    {
      cx: geometry.left + geometry.width / 2,
      cy: geometry.top + geometry.height / 2,
      hx: geometry.width / 2,
      hy: geometry.height / 2,
      radius: geometry.radius,
    },
    thumb,
    viewport,
    sample,
  );
  return { width: viewport.pixelWidth, height: viewport.pixelHeight, data };
}

/** Largest difference between two straight-alpha grids, compared as premultiplied bytes. */
function premultipliedDelta(a: PixelGrid, b: PixelGrid): { max: number; over: number; at: string } {
  let max = 0;
  let over = 0;
  let at = "";
  for (let i = 0; i < a.data.length; i += 4) {
    const alphaA = a.data[i + 3] / 255;
    const alphaB = b.data[i + 3] / 255;
    let worst = Math.abs(a.data[i + 3] - b.data[i + 3]);
    for (let ch = 0; ch < 3; ch += 1) {
      worst = Math.max(worst, Math.abs(a.data[i + ch] * alphaA - b.data[i + ch] * alphaB));
    }
    if (worst > 3) over += 1;
    if (worst > max) {
      max = worst;
      const pixel = i / 4;
      at = `(${pixel % a.width}, ${Math.floor(pixel / a.width)}) gpu ${Array.from(a.data.slice(i, i + 4))} cpu ${Array.from(b.data.slice(i, i + 4))}`;
    }
  }
  return { max, over, at };
}

const CASES: Case[] = [
  {
    kind: "switch",
    appearance: "light",
    lift: 1,
    alpha: 1,
    pixelRatio: 2,
    left: 50,
    top: 36,
    width: 59.4,
    height: 42.9,
  },
  {
    kind: "switch",
    appearance: "dark",
    lift: 1,
    alpha: 1,
    pixelRatio: 2,
    left: 44.3,
    top: 30.6,
    width: 50,
    height: 33,
  },
  {
    kind: "switch",
    appearance: "light",
    lift: 0.45,
    alpha: 0.45,
    pixelRatio: 1,
    left: 61.25,
    top: 40.5,
    width: 40.1,
    height: 25.85,
  },
  {
    kind: "slider",
    appearance: "light",
    lift: 1,
    alpha: 1,
    pixelRatio: 2,
    left: 48,
    top: 34,
    width: 58,
    height: 38,
  },
  {
    kind: "slider",
    appearance: "dark",
    lift: 1,
    alpha: 1,
    pixelRatio: 3,
    left: 52.4,
    top: 37.2,
    width: 46.6,
    height: 30.6,
  },
  {
    kind: "slider",
    appearance: "light",
    lift: 0.3,
    alpha: 0.3,
    pixelRatio: 1,
    left: 55.5,
    top: 41.7,
    width: 43.3,
    height: 28.2,
  },
];

/** The library's own lens settings over the default look: each a different part of the field. */
const OPTICS_CASES: Case[] = [
  { ...CASES[0], name: "a plain bend", look: { scaleX: 18, scaleY: 12 } },
  {
    ...CASES[4],
    name: "a deep bend, little splay, colours apart",
    look: { scaleX: 20, scaleY: 20, depth: 30, splay: 0.2, chroma: 2 },
  },
  {
    ...CASES[2],
    name: "a dome, half lifted, at 1x",
    look: { scaleX: 10, scaleY: 10, dome: 80, maxSlope: 100 },
  },
  {
    ...CASES[1],
    name: "a full dome over a shallow rim",
    look: { scaleX: 8, scaleY: 14, dome: 100, depth: 5 },
  },
  {
    ...CASES[3],
    name: "glow and edge light, turned",
    look: {
      glow: 2,
      edge: 1.5,
      glowSpread: 0.4,
      glowExponent: 2.5,
      edgeExponent: 0.6,
      specularRotation: 120,
    },
  },
  { ...CASES[0], name: "colours apart on the thumb's own bend alone", look: { chroma: 3 } },
  { ...CASES[3], name: "colours apart over a slider's own fringe", look: { chroma: 1.5 } },
  {
    ...CASES[3],
    name: "everything, held by the fold cap",
    look: { scaleX: 60, scaleY: 60, depth: 20, splay: 0.5, chroma: 1, glow: 1, edge: 1, maxSlope: 0.5 },
  },
  {
    ...CASES[5],
    name: "a bend the other way, barely lifted",
    look: { scaleX: -16, scaleY: -10, depth: 16, chroma: 0.8, glow: 0.6 },
  },
];

/** A tint that is only its highlight: a strong one, turned. */
const HIGHLIGHT_ONLY = {
  opacity: 0,
  borderOpacity: 0,
  highlightColor: "#ff3080",
  highlightOpacity: 0.9,
  highlightCore: 0.2,
  highlightSpread: 0.9,
  highlightRotation: 35,
};

/** Glass tints over the default look: each part of a tint, then all of them at once. */
const TINT_CASES: Case[] = [
  { ...CASES[0], name: "a named tint", tint: glassThumbTint("rose") },
  {
    ...CASES[3],
    name: "a half fill and no colour left under it",
    tint: glassThumbTint({ color: "#2060ff", opacity: 0.5, saturation: 0 }),
  },
  {
    ...CASES[4],
    name: "more colour and a whole border",
    tint: glassThumbTint({ color: "#ffcc00", opacity: 0, borderOpacity: 1, saturation: 2.6 }),
  },
  {
    ...CASES[1],
    name: "a highlight, off centre and turned",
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
  },
  {
    ...CASES[2],
    name: "a coloured shadow, twice as strong, half lifted",
    tint: glassThumbTint({ ...glassThumbTintShadow(), opacity: 0, borderOpacity: 0 }),
  },
  {
    ...CASES[5],
    name: "the playground's dark glass, over the library's own lens",
    look: { scaleX: 14, scaleY: 10, chroma: 1.5, glow: 0.8 },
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
  },
  // The highlight's hot spot is softened by 15% of the lens's short side, held to 2..10 px.
  {
    ...CASES[0],
    name: "a highlight on a lens too small for a softer one",
    pixelRatio: 1,
    left: 70,
    top: 50,
    width: 20,
    height: 11,
    tint: glassThumbTint(HIGHLIGHT_ONLY),
  },
  {
    ...CASES[3],
    name: "a highlight on a lens too large for a sharper one",
    left: 20,
    top: 17,
    width: 120,
    height: 76,
    tint: glassThumbTint(HIGHLIGHT_ONLY),
  },
];

/** A resolved tint whose shadow is blue and twice the default's opacity. */
function glassThumbTintShadow() {
  return {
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
  };
}

/** How many pixels differ by more than `by` in any channel, premultiplied. */
function differing(a: PixelGrid, b: PixelGrid, by: number): number {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const alphaA = a.data[i + 3] / 255;
    const alphaB = b.data[i + 3] / 255;
    let worst = Math.abs(a.data[i + 3] - b.data[i + 3]);
    for (let ch = 0; ch < 3; ch += 1) {
      worst = Math.max(worst, Math.abs(a.data[i + ch] * alphaA - b.data[i + ch] * alphaB));
    }
    if (worst > by) count += 1;
  }
  return count;
}

/** How much the picture changes from pixel to pixel across the middle of the lens. */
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

describe("the thumb pass on this browser's GPU", () => {
  it.each(CASES)(
    "draws what the TypeScript version draws: $kind, $appearance, lift $lift at $pixelRatio x",
    (c) => {
      const scene = makeScene(
        Math.round(SCENE_WIDTH * c.pixelRatio),
        Math.round(SCENE_HEIGHT * c.pixelRatio),
        3,
      );
      const { input, thumb } = makeInput(c, scene);
      const gpu = drawGpu(input);
      const cpu = drawCpu(c, input, thumb, scene);
      expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
      const delta = premultipliedDelta(gpu, cpu);
      // Float precision and the browser's unpremultiply on read-back.
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
    },
  );

  it.each(OPTICS_CASES)(
    "draws the library's own lens as the TypeScript version does: $name ($kind at $pixelRatio x)",
    (c) => {
      const scene = makeScene(
        Math.round(SCENE_WIDTH * c.pixelRatio),
        Math.round(SCENE_HEIGHT * c.pixelRatio),
        3,
      );
      const { input, thumb } = makeInput(c, scene);
      const gpu = drawGpu(input);
      const cpu = drawCpu(c, input, thumb, scene);
      expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
      const delta = premultipliedDelta(gpu, cpu);
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);

      // And it is a different picture from the default look's, on both.
      const plain = makeInput({ ...c, look: undefined }, scene);
      const changed = differing(gpu, drawGpu(plain.input), 6);
      expect(changed).toBeGreaterThan(gpu.width * gpu.height * 0.01);
      expect(differing(cpu, drawCpu(c, plain.input, plain.thumb, scene), 6)).toBeGreaterThan(changed * 0.8);
    },
  );

  it.each(TINT_CASES)(
    "draws a glass tint as the TypeScript version does: $name ($kind at $pixelRatio x)",
    (c) => {
      const scene = makeScene(
        Math.round(SCENE_WIDTH * c.pixelRatio),
        Math.round(SCENE_HEIGHT * c.pixelRatio),
        3,
      );
      const { input, thumb } = makeInput(c, scene);
      expect(thumb.tint).toBeTruthy();
      const gpu = drawGpu(input);
      const cpu = drawCpu(c, input, thumb, scene);
      expect([gpu.width, gpu.height]).toEqual([cpu.width, cpu.height]);
      const delta = premultipliedDelta(gpu, cpu);
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);

      // And it is a different picture from the same look untinted, on both.
      const plain = makeInput({ ...c, tint: null }, scene);
      const changed = differing(gpu, drawGpu(plain.input), 6);
      expect(changed).toBeGreaterThan(gpu.width * gpu.height * 0.01);
      expect(differing(cpu, drawCpu(c, plain.input, plain.thumb, scene), 6)).toBeGreaterThan(changed * 0.8);
    },
  );

  it("a tint that asks for nothing is the untinted picture, to the byte", () => {
    const c = CASES[0];
    const scene = makeScene(SCENE_WIDTH * c.pixelRatio, SCENE_HEIGHT * c.pixelRatio, 3);
    const nothing = glassThumbTint({ ...glassThumbTintShadow(), shadow: "rgba(0, 0, 0, 0.28)" });
    const plain = drawGpu(makeInput(c, scene).input);
    expect(differing(drawGpu(makeInput({ ...c, tint: nothing }, scene).input), plain, 0)).toBe(0);
  });

  it("a tint goes away with the draw that has none: the next thumb is plain again", () => {
    const c = CASES[0];
    const scene = makeScene(SCENE_WIDTH * c.pixelRatio, SCENE_HEIGHT * c.pixelRatio, 3);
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

  it("blurs what shows through by the look's blur, and by nothing else", () => {
    const c = CASES[0];
    const scene = makeScene(SCENE_WIDTH * c.pixelRatio, SCENE_HEIGHT * c.pixelRatio, 3);
    const sharp = drawGpu(makeInput(c, scene).input);
    const soft = drawGpu(makeInput({ ...c, look: { blur: 3 } }, scene).input);
    const softer = drawGpu(makeInput({ ...c, look: { blur: 8 } }, scene).input);
    expect([soft.width, soft.height]).toEqual([sharp.width, sharp.height]);
    expect(detail(sharp)).toBeGreaterThan(0);
    expect(detail(soft)).toBeLessThan(detail(sharp) * 0.6);
    expect(detail(softer)).toBeLessThan(detail(soft) * 0.8);
    // The thumb itself is not blurred with it: the same pixels are glass. (The hairline
    // outside is weighed by the scene behind it, so its alpha follows the blur.)
    let moved = 0;
    for (let i = 3; i < sharp.data.length; i += 4) {
      if ((sharp.data[i] === 255) !== (soft.data[i] === 255)) moved += 1;
    }
    expect(moved).toBe(0);
    // A blur that rounds to no pixels is the sharp picture.
    const none = drawGpu(makeInput({ ...c, look: { blur: 0.2 } }, scene).input);
    expect(differing(none, sharp, 0)).toBe(0);
  });

  it("is glass inside the lens and only shade outside it", () => {
    const c = CASES[0];
    const scene = makeScene(SCENE_WIDTH * 2, SCENE_HEIGHT * 2, 3);
    const { input } = makeInput(c, scene);
    const gpu = drawGpu(input);
    const centre = ((gpu.height >> 1) * gpu.width + (gpu.width >> 1)) * 4;
    expect(gpu.data[centre + 3]).toBe(255);
    // The top-left corner of the output is far outside the lens: no colour, at most a little shade.
    expect(Array.from(gpu.data.slice(0, 3))).toEqual([0, 0, 0]);
    expect(gpu.data[3]).toBeLessThan(40);
    // Below the lens the shadow is there.
    const below = ((gpu.height - 6) * gpu.width + (gpu.width >> 1)) * 4;
    expect(gpu.data[below + 3]).toBeGreaterThan(0);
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

describe("the thumb program on the shared compositor", () => {
  it("is not built until it is asked for, and then once", async () => {
    const programs = countPrograms();
    const compositor = createCompositor();
    expect(await compositor.whenReady()).toBe(true);
    // Let whatever the compositor builds on its own get under way.
    await nextTask();
    const before = programs.count();
    compositor.prepareProgram("thumb");
    expect(programs.count()).toBe(before + 1);
    await until(() => compositor.prepareProgram("thumb"), "the thumb program");
    expect(compositor.prepareProgram("thumb")).toBe(true);
    expect(programs.count()).toBe(before + 1);
  });

  it("can be asked for while the compositor is still starting", async () => {
    const programs = countPrograms();
    const compositor = createCompositor();
    compositor.prepareProgram("thumb");
    expect(await compositor.whenReady()).toBe(true);
    await until(() => compositor.prepareProgram("thumb"), "the thumb program");
    const built = programs.count();
    // Drawing a thumb builds nothing more.
    const c = CASES[0];
    const scene = makeScene(SCENE_WIDTH * c.pixelRatio, SCENE_HEIGHT * c.pixelRatio, 3);
    const target = document.createElement("canvas");
    expect(compositor.register({ canvas: target }).update(makeInput(c, scene).input)).toBe(true);
    await Promise.resolve();
    expect(programs.count()).toBe(built);
  });

  it.each([CASES[0], CASES[4], OPTICS_CASES[1], OPTICS_CASES[7], TINT_CASES[0], TINT_CASES[5]])(
    "draws a thumb into its canvas as the TypeScript version does, without being asked first: $kind at $pixelRatio x $name",
    async (c) => {
      const scene = makeScene(
        Math.round(SCENE_WIDTH * c.pixelRatio),
        Math.round(SCENE_HEIGHT * c.pixelRatio),
        3,
      );
      const { input, thumb } = makeInput(c, scene);
      const cpu = drawCpu(c, input, thumb, scene);
      const compositor = createCompositor();
      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      expect(compositor.register({ canvas: target, onFallback }).update(input)).toBe(true);
      await compositor.whenReady();
      await until(() => target.width === cpu.width && target.height === cpu.height, "the thumb's first draw");
      const drawn = readCanvas(target);
      const delta = premultipliedDelta(drawn, cpu);
      expect(delta.over, `pixels more than 3 apart; worst ${delta.max} at ${delta.at}`).toBe(0);
      expect(onFallback).not.toHaveBeenCalled();
    },
  );
});
