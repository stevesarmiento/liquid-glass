import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createGlassCompositor,
  getSharedGlassCompositor,
  resetSharedGlassCompositorForTests,
  type GlassCompositor,
} from "../render/compositor";
import { createWebglGlassRenderer, type WebglGlassRenderer } from "../render/webgl/renderer";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { preloadLiquidGlass } from "../scene/preload";
import { makeRectInput, pixelGuardFixtures } from "./fixtures";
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

function create(canvas?: HTMLCanvasElement | OffscreenCanvas): GlassCompositor {
  compositor = createGlassCompositor(canvas ? { canvas } : {});
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  return compositor;
}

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
    const shared = create();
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
