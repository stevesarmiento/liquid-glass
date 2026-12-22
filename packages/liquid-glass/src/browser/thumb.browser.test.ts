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
} from "../thumb/look";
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
}

const SCENE_WIDTH = 160;
const SCENE_HEIGHT = 110;

function makeInput(c: Case, scene: HTMLCanvasElement): { input: WebglGlassDrawInput; thumb: GlassThumbLens } {
  const thumb: GlassThumbLens = {
    kind: c.kind,
    lift: c.lift,
    alpha: c.alpha,
    look: glassThumbLook(c.kind, c.appearance),
  };
  const lens = normalizeLensParams({ width: c.width, height: c.height, radius: 999, blur: 0 });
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

  it.each([CASES[0], CASES[4]])(
    "draws a thumb into its canvas as the TypeScript version does, without being asked first: $kind at $pixelRatio x",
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
