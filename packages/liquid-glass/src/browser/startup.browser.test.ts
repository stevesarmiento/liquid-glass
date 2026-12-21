import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createGlassCompositor,
  getSharedGlassCompositor,
  resetSharedGlassCompositorForTests,
  type GlassCompositor,
} from "../render/compositor";
import { createWebglGlassRenderer, type WebglGlassRenderer } from "../render/webgl/renderer";
import { GLASS_PROGRAM_KINDS, type GlassProgramKind } from "../render/webgl/shaders";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { preloadLiquidGlass } from "../scene/preload";
import { makeMergedInput, makeRectInput, pixelGuardFixtures } from "./fixtures";
import { diffPixels, pixelAt, readCanvas, type PixelGrid } from "./pixels";
import { renderReference } from "./reference";

/**
 * Startup on a real GPU: the shader programs build in the background where
 * the browser can report their progress (Chrome and Safari; Firefox cannot),
 * and nothing on the way to the first frame waits for the compiler.
 *
 * "Waits for the compiler" is observable: reading `COMPILE_STATUS` or
 * `LINK_STATUS` is what blocks, so these tests count those reads.
 */

const COMPLETION_STATUS_KHR = 0x91b1;

/** Whether this browser can report shader progress without blocking. */
const parallel = (() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  const supported = gl?.getExtension("KHR_parallel_shader_compile") != null;
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return supported;
})();

/** Counts the status reads that wait for the compiler, on every WebGL2 context. */
function countBlockingReads(): { count: () => number } {
  let reads = 0;
  const getProgramParameter = WebGL2RenderingContext.prototype.getProgramParameter;
  vi.spyOn(WebGL2RenderingContext.prototype, "getProgramParameter").mockImplementation(function (
    this: WebGL2RenderingContext,
    program: WebGLProgram,
    name: number,
  ) {
    if (name !== COMPLETION_STATUS_KHR) reads += 1;
    return getProgramParameter.call(this, program, name);
  });
  const getShaderParameter = WebGL2RenderingContext.prototype.getShaderParameter;
  vi.spyOn(WebGL2RenderingContext.prototype, "getShaderParameter").mockImplementation(function (
    this: WebGL2RenderingContext,
    shader: WebGLShader,
    name: number,
  ) {
    reads += 1;
    return getShaderParameter.call(this, shader, name);
  });
  return { count: () => reads };
}

function expectSamePixels(expected: PixelGrid, actual: PixelGrid, label: string): void {
  const diff = diffPixels(expected, actual, 0);
  expect(diff.sameSize, `${label}: size`).toBe(true);
  expect(
    diff.firstBad,
    `${label}: first differing pixel (maxDelta ${diff.maxDelta}, ${diff.overTolerance} pixels)`,
  ).toBeNull();
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

let compositor: GlassCompositor | null = null;
let renderer: WebglGlassRenderer | null = null;

afterEach(() => {
  compositor?.destroy();
  compositor = null;
  renderer?.destroy();
  renderer = null;
  resetSharedGlassCompositorForTests();
  vi.restoreAllMocks();
});

function create(
  canvas?: HTMLCanvasElement | OffscreenCanvas,
  glassPrograms?: readonly GlassProgramKind[],
): GlassCompositor {
  compositor = createGlassCompositor({ ...(canvas ? { canvas } : {}), ...(glassPrograms ? { glassPrograms } : {}) });
  if (!compositor) throw new Error("compositor unavailable in the test browser");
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

/** Waits, a task at a time, for something the browser does in the background. */
async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 5000) throw new Error(`timed out waiting for ${what}`);
    await nextTask();
  }
}

/** A canvas nothing has drawn to yet still has the size every canvas starts with. */
const untouched = (canvas: HTMLCanvasElement): boolean => canvas.width === 300 && canvas.height === 150;

describe(`startup (${parallel ? "programs build in the background" : "no parallel shader compile here"})`, () => {
  it("a new compositor does not wait for the compiler, and draws what was queued once the programs are done", async () => {
    const input = makeRectInput({ pixelRatio: 2, seed: 3 });
    const reference = renderReference(input);
    const reads = countBlockingReads();
    const shared = create();
    const target = document.createElement("canvas");
    const onFallback = vi.fn();
    expect(shared.register({ canvas: target, onFallback }).update(input)).toBe(true);
    await Promise.resolve();

    if (parallel) {
      // Created, updated, microtask run: nothing has waited, nothing is drawn.
      expect(reads.count()).toBe(0);
      expect(shared.isReady()).toBe(false);
      expect([target.width, target.height]).toEqual([300, 150]);
    } else {
      expect(shared.isReady()).toBe(true);
    }

    expect(await shared.whenReady()).toBe(true);
    expect(shared.isReady()).toBe(true);
    // One read per program once they were done; never one per shader.
    expect(reads.count()).toBe(3);
    expectSamePixels(reference, readCanvas(target), "first frame");
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("draws a whole screen of controls queued before the programs were ready, each exact, in one flush", async () => {
    const fixtures = pixelGuardFixtures().map(([label, build]) => ({ label, input: build() }));
    const references = fixtures.map(({ input }) => renderReference(input));
    resetGlassPerfCounters();
    // The screen has merged shapes on it, and the one flush is the point:
    // build their program with the rest (by default it is built on demand).
    const shared = create(undefined, GLASS_PROGRAM_KINDS);
    const targets = fixtures.map(() => document.createElement("canvas"));
    fixtures.forEach(({ input }, index) => {
      expect(shared.register({ canvas: targets[index] }).update(input)).toBe(true);
    });
    await shared.whenReady();
    // Where the browser cannot build in the background the draw is the
    // update's own microtask, which has not run yet.
    await Promise.resolve();
    fixtures.forEach(({ label }, index) => {
      expectSamePixels(references[index], readCanvas(targets[index]), label);
    });
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: fixtures.length });
  });

  it("draws the last input given while the programs were building", async () => {
    const shared = create();
    const target = document.createElement("canvas");
    const instance = shared.register({ canvas: target });
    const last = makeRectInput({ pixelRatio: 2, seed: 9, lens: { blur: 6 } });
    const reference = renderReference(last);
    instance.update(makeRectInput({ pixelRatio: 1, seed: 1 }));
    await Promise.resolve();
    instance.update(makeRectInput({ pixelRatio: 3, seed: 2 }));
    instance.update(last);
    await shared.whenReady();
    await Promise.resolve();
    expectSamePixels(reference, readCanvas(target), "last input");
  });

  it("leaves a canvas showing what it showed until the first frame is ready", async () => {
    const target = document.createElement("canvas");
    target.width = 40;
    target.height = 30;
    const context = target.getContext("2d")!;
    context.fillStyle = "rgb(200, 30, 60)";
    context.fillRect(0, 0, 40, 30);

    const input = makeRectInput({ pixelRatio: 2, seed: 4 });
    const reference = renderReference(input);
    const shared = create();
    shared.register({ canvas: target }).update(input);
    if (parallel) {
      await Promise.resolve();
      expect([target.width, target.height]).toEqual([40, 30]);
      expect(pixelAt(readCanvas(target), 20, 15)).toEqual([200, 30, 60, 255]);
    }
    await shared.whenReady();
    await Promise.resolve();
    expectSamePixels(reference, readCanvas(target), "first frame");
  });

  it("flush() right after creation waits for the programs and gives the same pixels", () => {
    const input = makeRectInput({ pixelRatio: 2, seed: 5, lens: { blur: 8 } });
    const reference = renderReference(input);
    const shared = create();
    const target = document.createElement("canvas");
    shared.register({ canvas: target }).update(input);
    shared.flush();
    expect(shared.isReady()).toBe(true);
    expectSamePixels(reference, readCanvas(target), "flushed");
  });

  it("the same on a DOM shared canvas", async () => {
    const input = makeRectInput({ pixelRatio: 2, seed: 6 });
    const reference = renderReference(input);
    const shared = create(document.createElement("canvas"));
    const target = document.createElement("canvas");
    shared.register({ canvas: target }).update(input);
    expect(await shared.whenReady()).toBe(true);
    await Promise.resolve();
    expectSamePixels(reference, readCanvas(target), "first frame");
  });

  it("reports the build in the perf snapshot", async () => {
    resetGlassPerfCounters();
    const shared = create();
    if (parallel) expect(getGlassPerfSnapshot().programs.builds).toBe(0);
    await shared.whenReady();
    const { programs } = getGlassPerfSnapshot();
    expect(programs.builds).toBe(1);
    expect(programs.parallel).toBe(parallel);
    expect(programs.readyMs).toBeGreaterThanOrEqual(programs.blockedMs);
  });

  it("a context lost while the programs build is rebuilt on restore and draws the newest input", async () => {
    const canvas = document.createElement("canvas");
    const shared = create(canvas);
    const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
    const loseContext = gl.getExtension("WEBGL_lose_context")!;
    const target = document.createElement("canvas");
    const onFallback = vi.fn();
    const instance = shared.register({ canvas: target, onFallback });
    const input = makeRectInput({ pixelRatio: 2, seed: 7 });
    const reference = renderReference(input);
    instance.update(makeRectInput({ pixelRatio: 2, seed: 1 }));

    const lost = new Promise<void>((resolve) =>
      canvas.addEventListener("webglcontextlost", () => resolve(), { once: true }),
    );
    loseContext.loseContext();
    // Rejected while lost, but remembered for the restore.
    expect(instance.update(input)).toBe(false);
    await lost;
    await nextTask();
    expect(shared.isAvailable()).toBe(true);
    expect(shared.isReady()).toBe(false);
    expect(await shared.whenReady()).toBe(false);

    const restored = new Promise<void>((resolve) =>
      canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true }),
    );
    loseContext.restoreContext();
    await restored;
    expect(await shared.whenReady()).toBe(true);
    expectSamePixels(reference, readCanvas(target), "after restore");
    expect(onFallback).not.toHaveBeenCalled();
  });

  describe("the merged glass program, by default", () => {
    it("is built alongside the first three where builds run in the background, and on first need elsewhere", async () => {
      const input = makeMergedInput({ pixelRatio: 2 });
      const reference = renderReference(input);
      const programs = countPrograms();
      const reads = countBlockingReads();
      const shared = create();
      // Started with the compositor, with nothing waited for.
      expect(programs.count()).toBe(parallel ? 4 : 3);
      if (parallel) expect(reads.count()).toBe(0);
      expect(await shared.whenReady()).toBe(true);
      // Ready is about the first three: one read each.
      expect(reads.count()).toBe(3);

      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      shared.register({ canvas: target, onFallback }).update(input);
      await Promise.resolve();
      // Usually built by now; if not, the shape is drawn when it is.
      await until(() => !untouched(target), "the merged program");
      expectSamePixels(reference, readCanvas(target), "merged shape");
      expect(programs.count()).toBe(4);
      expect(reads.count()).toBe(4);
      expect(onFallback).not.toHaveBeenCalled();
    });

    it("a dropdown mounted with the page draws exactly, whichever of its program and its first update comes first", async () => {
      const rect = makeRectInput({ pixelRatio: 2, seed: 14 });
      const merged = makeMergedInput({ pixelRatio: 2 });
      const rectReference = renderReference(rect);
      const mergedReference = renderReference(merged);
      resetGlassPerfCounters();
      const shared = create();
      const rectTarget = document.createElement("canvas");
      const mergedTarget = document.createElement("canvas");
      shared.register({ canvas: rectTarget }).update(rect);
      shared.register({ canvas: mergedTarget }).update(merged);
      await shared.whenReady();
      await Promise.resolve();
      expectSamePixels(rectReference, readCanvas(rectTarget), "rect shape");
      await until(() => !untouched(mergedTarget), "the merged program");
      expectSamePixels(mergedReference, readCanvas(mergedTarget), "merged shape");
      expectSamePixels(rectReference, readCanvas(rectTarget), "rect shape, afterwards");
    });
  });

  describe("a compositor started with the rect program only builds the merged one when a shape first needs it", () => {
    const RECT_ONLY = ["rect"] as const;

    it("starts with three programs; the fourth is built without waiting and its shape drawn exactly", async () => {
      const input = makeMergedInput({ pixelRatio: 2 });
      const reference = renderReference(input);
      const programs = countPrograms();
      const shared = create(undefined, RECT_ONLY);
      expect(await shared.whenReady()).toBe(true);
      expect(programs.count()).toBe(3);

      const reads = countBlockingReads();
      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      expect(shared.register({ canvas: target, onFallback }).update(input)).toBe(true);
      await Promise.resolve();
      expect(programs.count()).toBe(4);
      if (parallel) {
        // Started, not waited for; nothing is drawn with the wrong program.
        expect(reads.count()).toBe(0);
        expect(untouched(target)).toBe(true);
        await until(() => !untouched(target), "the merged program");
      }
      // One read for the one program, once it was done.
      expect(reads.count()).toBe(1);
      expectSamePixels(reference, readCanvas(target), "merged shape");
      expect(onFallback).not.toHaveBeenCalled();

      // From here on merged shapes draw in their own microtask.
      const next = makeMergedInput({ pixelRatio: 1, chrome: null });
      const nextTarget = document.createElement("canvas");
      shared.register({ canvas: nextTarget }).update(next);
      await Promise.resolve();
      expectSamePixels(renderReference(next), readCanvas(nextTarget), "second merged shape");
      expect(programs.count()).toBe(4);
    });

    it("a merged shape queued while the first three build has its program built alongside them", async () => {
      // What a GlassDropdown does when it mounts with the page.
      const rect = makeRectInput({ pixelRatio: 2, seed: 13 });
      const merged = makeMergedInput({ pixelRatio: 2 });
      const rectReference = renderReference(rect);
      const mergedReference = renderReference(merged);
      const programs = countPrograms();
      const reads = countBlockingReads();
      const shared = create(undefined, RECT_ONLY);
      const rectTarget = document.createElement("canvas");
      const mergedTarget = document.createElement("canvas");
      shared.register({ canvas: rectTarget }).update(rect);
      shared.register({ canvas: mergedTarget }).update(merged);
      if (parallel) {
        // Started by the update itself, with nothing waited for.
        expect(programs.count()).toBe(4);
        expect(reads.count()).toBe(0);
      }
      await shared.whenReady();
      await Promise.resolve();
      expectSamePixels(rectReference, readCanvas(rectTarget), "rect shape");
      await until(() => !untouched(mergedTarget), "the merged program");
      expectSamePixels(mergedReference, readCanvas(mergedTarget), "merged shape");
      expect(programs.count()).toBe(4);
      expect(reads.count()).toBe(4);
    });

    it("rect shapes queued with it are drawn at once, not held up by the build", async () => {
      const rect = makeRectInput({ pixelRatio: 2, seed: 11 });
      const merged = makeMergedInput({ pixelRatio: 2 });
      const rectReference = renderReference(rect);
      const mergedReference = renderReference(merged);
      const shared = create(undefined, RECT_ONLY);
      await shared.whenReady();
      resetGlassPerfCounters();
      const rectTarget = document.createElement("canvas");
      const mergedTarget = document.createElement("canvas");
      shared.register({ canvas: mergedTarget }).update(merged);
      shared.register({ canvas: rectTarget }).update(rect);
      await Promise.resolve();
      expectSamePixels(rectReference, readCanvas(rectTarget), "rect shape, first flush");
      if (parallel) {
        expect(untouched(mergedTarget)).toBe(true);
        await until(() => !untouched(mergedTarget), "the merged program");
      }
      expectSamePixels(mergedReference, readCanvas(mergedTarget), "merged shape");
      // The rect shape was drawn once and is as it was.
      expectSamePixels(rectReference, readCanvas(rectTarget), "rect shape, afterwards");
      expect(getGlassPerfSnapshot().compositor).toEqual(
        parallel ? { flushes: 2, instances: 2 } : { flushes: 1, instances: 2 },
      );
    });

    it("flush() waits for it and gives the same pixels", async () => {
      const input = makeMergedInput({ pixelRatio: 3, chrome: null });
      const reference = renderReference(input);
      const shared = create(undefined, RECT_ONLY);
      await shared.whenReady();
      const target = document.createElement("canvas");
      shared.register({ canvas: target }).update(input);
      shared.flush();
      expectSamePixels(reference, readCanvas(target), "flushed");
    });

    it("the newest input given while it builds is the one drawn", async () => {
      const last = makeMergedInput({ pixelRatio: 1 });
      const reference = renderReference(last);
      const shared = create(undefined, RECT_ONLY);
      await shared.whenReady();
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      instance.update(makeMergedInput({ pixelRatio: 2, chrome: null }));
      await Promise.resolve();
      instance.update(last);
      await until(() => !untouched(target), "the merged program");
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "last input");
    });

    it("a compositor asked for both builds four programs at startup and draws merged shapes in their own microtask", async () => {
      const input = makeMergedInput({ pixelRatio: 2 });
      const reference = renderReference(input);
      const programs = countPrograms();
      const reads = countBlockingReads();
      const shared = create(undefined, GLASS_PROGRAM_KINDS);
      if (parallel) expect(reads.count()).toBe(0);
      expect(await shared.whenReady()).toBe(true);
      expect(programs.count()).toBe(4);
      expect(reads.count()).toBe(4);
      const target = document.createElement("canvas");
      shared.register({ canvas: target }).update(input);
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "merged shape");
      expect(programs.count()).toBe(4);
    });
  });

  describe("standalone renderer", () => {
    it("is created without waiting, calls onReady, and then draws the reference pixels", async () => {
      const input = makeRectInput({ pixelRatio: 2, seed: 8 });
      const reference = renderReference(input);
      const reads = countBlockingReads();
      let ready: () => void = () => undefined;
      const becameReady = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const onReady = vi.fn(() => ready());
      renderer = createWebglGlassRenderer(document.createElement("canvas"), { onReady })!;
      expect(renderer).not.toBeNull();

      if (parallel) {
        expect(renderer.isReady()).toBe(false);
        expect(reads.count()).toBe(0);
        await becameReady;
        expect(onReady).toHaveBeenCalledTimes(1);
      } else {
        // Ready on return: no callback is needed, and none comes.
        expect(renderer.isReady()).toBe(true);
        await nextTask();
        expect(onReady).not.toHaveBeenCalled();
      }
      expect(renderer.isReady()).toBe(true);
      expect(reads.count()).toBe(3);
      renderer.render(input);
      expectSamePixels(reference, readCanvas(renderer.canvas), "after onReady");
    });

    it("render() right after creation waits for the programs and gives the same pixels", async () => {
      const input = makeRectInput({ pixelRatio: 2, seed: 2, lens: { blur: 3 } });
      const reference = renderReference(input);
      const onReady = vi.fn();
      renderer = createWebglGlassRenderer(document.createElement("canvas"), { onReady })!;
      renderer.render(input);
      expect(renderer.isReady()).toBe(true);
      expectSamePixels(reference, readCanvas(renderer.canvas), "rendered at once");
      // The caller that waited gets no callback later.
      await nextTask();
      await nextTask();
      expect(onReady).not.toHaveBeenCalled();
    });
  });

  describe("standalone renderer, one glass program per mask mode", () => {
    const whenReady = (options: { maskMode?: "rect" | "map" } = {}) => {
      let ready: () => void = () => undefined;
      let wait = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const onReady = vi.fn(() => {
        ready();
        wait = new Promise<void>((resolve) => {
          ready = resolve;
        });
      });
      renderer = createWebglGlassRenderer(document.createElement("canvas"), { ...options, onReady })!;
      expect(renderer).not.toBeNull();
      return { renderer: renderer!, onReady, next: () => wait };
    };

    it("builds the rect program first by default, and the merged one when prepare() asks for it", async () => {
      const rect = makeRectInput({ pixelRatio: 2, seed: 12 });
      const merged = makeMergedInput({ pixelRatio: 2 });
      const rectReference = renderReference(rect);
      const mergedReference = renderReference(merged);
      const programs = countPrograms();
      const made = whenReady();
      const first = made.next();
      if (parallel) await first;
      expect(programs.count()).toBe(3);
      expect(made.renderer.prepare("rect")).toBe(true);
      expect(made.renderer.prepare()).toBe(true);
      expect(programs.count()).toBe(3);

      const reads = countBlockingReads();
      const second = made.next();
      const readyAtOnce = made.renderer.prepare("map");
      expect(programs.count()).toBe(4);
      if (parallel) {
        expect(readyAtOnce).toBe(false);
        expect(reads.count()).toBe(0);
        // Asking again starts nothing new, and the rect program still draws.
        expect(made.renderer.prepare("map")).toBe(false);
        expect(programs.count()).toBe(4);
        expect(made.renderer.prepare("rect")).toBe(true);
        made.renderer.render(rect);
        expectSamePixels(rectReference, readCanvas(made.renderer.canvas), "rect while merged builds");
        await second;
        expect(made.onReady).toHaveBeenCalledTimes(2);
      } else {
        expect(readyAtOnce).toBe(true);
      }
      expect(made.renderer.prepare("map")).toBe(true);
      made.renderer.render(merged);
      expectSamePixels(mergedReference, readCanvas(made.renderer.canvas), "merged");
      made.renderer.render(rect);
      expectSamePixels(rectReference, readCanvas(made.renderer.canvas), "rect again");
      expect(programs.count()).toBe(4);
    });

    it("maskMode: \"map\" builds the merged program first and never the rect one unless asked", async () => {
      const merged = makeMergedInput({ pixelRatio: 1 });
      const reference = renderReference(merged);
      const programs = countPrograms();
      const made = whenReady({ maskMode: "map" });
      const first = made.next();
      if (parallel) await first;
      expect(programs.count()).toBe(3);
      expect(made.renderer.prepare("map")).toBe(true);
      made.renderer.render(merged);
      expectSamePixels(reference, readCanvas(made.renderer.canvas), "merged");
      expect(programs.count()).toBe(3);
    });

    it("render() of the other mode waits for its program rather than draw nothing", () => {
      const merged = makeMergedInput({ pixelRatio: 2, chrome: null });
      const reference = renderReference(merged);
      const made = whenReady();
      made.renderer.render(merged);
      expectSamePixels(reference, readCanvas(made.renderer.canvas), "merged, rendered at once");
    });
  });

  describe("preloadLiquidGlass", () => {
    it("builds the shared context ahead of the first component, which then draws in its first microtask", async () => {
      const input = makeRectInput({ pixelRatio: 2, seed: 10 });
      const reference = renderReference(input);
      resetGlassPerfCounters();
      const reads = countBlockingReads();
      const preloading = preloadLiquidGlass();
      if (parallel) expect(reads.count()).toBe(0);
      expect(await preloading).toEqual({ engine: "ts", webgl: true });
      expect(getGlassPerfSnapshot().programs.builds).toBe(1);

      // What a GlassNode does on mount.
      const shared = getSharedGlassCompositor()!;
      expect(shared.isReady()).toBe(true);
      const target = document.createElement("canvas");
      expect(shared.register({ canvas: target }).update(input)).toBe(true);
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "first frame");
      // Still the one context and the one build.
      expect(getGlassPerfSnapshot().programs.builds).toBe(1);
    });

    it("called twice, and again after it resolved, shares one context", async () => {
      resetGlassPerfCounters();
      const results = await Promise.all([preloadLiquidGlass(), preloadLiquidGlass()]);
      expect(results).toEqual([
        { engine: "ts", webgl: true },
        { engine: "ts", webgl: true },
      ]);
      expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: true });
      expect(getGlassPerfSnapshot().programs.builds).toBe(1);
      expect(getGlassPerfSnapshot().webglContexts.created).toBeGreaterThanOrEqual(1);
    });

    it("webgl: false leaves the context for whoever needs it first", async () => {
      resetGlassPerfCounters();
      expect(await preloadLiquidGlass({ webgl: false })).toEqual({ engine: "ts", webgl: false });
      expect(getGlassPerfSnapshot().programs.builds).toBe(0);
    });
  });
});
