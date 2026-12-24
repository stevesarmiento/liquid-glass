import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiquidGlassEngine } from "../engine/types";
import { getSharedGlassCompositor, resetSharedGlassCompositorForTests } from "../render/compositor";
import { createStub2dCanvas, createStubGl } from "../render/webgl/test-stub-gl";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "./perf-stats";
import { preloadLiquidGlass } from "./preload";

const engines = vi.hoisted(() => ({
  requested: [] as Array<string | undefined>,
  wasmReady: null as Promise<void> | null,
}));

vi.mock("../engine/create-engine", () => ({
  getSharedLiquidGlassEngine: (options: { mode?: string } = {}) => {
    engines.requested.push(options.mode);
    const wasm = options.mode === "wasm";
    return {
      mode: wasm ? "wasm" : "ts",
      ready: wasm ? (engines.wasmReady ?? Promise.resolve()) : Promise.resolve(),
    } as unknown as LiquidGlassEngine;
  },
}));

/** Makes every canvas hand out `gl` for "webgl2"; returns the spy. */
function serveWebgl2(gl: WebGL2RenderingContext) {
  return vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
    this: HTMLCanvasElement,
    type: string,
  ) {
    return type === "webgl2" ? (gl as never) : null;
  });
}
const webgl2Requests = (spy: ReturnType<typeof serveWebgl2>) =>
  spy.mock.calls.filter(([type]) => type === "webgl2").length;

beforeEach(() => {
  engines.requested.length = 0;
  engines.wasmReady = null;
  resetGlassPerfCounters();
  // jsdom has no canvas contexts at all; tests that need WebGL2 serve a stub.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  resetSharedGlassCompositorForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("preloadLiquidGlass", () => {
  it("resolves with webgl false where there is no WebGL2 (jsdom default)", async () => {
    expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: false });
  });

  it("creates the shared context and resolves with webgl true", async () => {
    const { gl } = createStubGl();
    const spy = serveWebgl2(gl);
    expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: true });
    expect(webgl2Requests(spy)).toBe(1);
    expect(getGlassPerfSnapshot().programs.builds).toBe(1);
  });

  it("is the same context the components then use", async () => {
    const { gl } = createStubGl();
    const spy = serveWebgl2(gl);
    await preloadLiquidGlass();
    const compositor = getSharedGlassCompositor();
    expect(compositor?.isReady()).toBe(true);
    expect(webgl2Requests(spy)).toBe(1);
  });

  it("called again does nothing more", async () => {
    const { gl } = createStubGl();
    const spy = serveWebgl2(gl);
    await preloadLiquidGlass();
    expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: true });
    await Promise.all([preloadLiquidGlass(), preloadLiquidGlass()]);
    expect(webgl2Requests(spy)).toBe(1);
    expect(getGlassPerfSnapshot().programs.builds).toBe(1);
  });

  describe("where the browser builds programs in the background", () => {
    it("resolves when the programs are done, not before, and never waits for them", async () => {
      vi.useFakeTimers();
      const { gl, compile } = createStubGl({ parallelCompile: true });
      serveWebgl2(gl);
      let result: unknown = null;
      void preloadLiquidGlass().then((value) => {
        result = value;
      });
      await vi.advanceTimersByTimeAsync(60);
      expect(result).toBeNull();
      expect(compile.statusQueries).toBe(0);

      compile.complete = true;
      await vi.advanceTimersByTimeAsync(4);
      expect(result).toEqual({ engine: "ts", webgl: true });
    });

    it("a component mounting after it draws in its first microtask", async () => {
      vi.useFakeTimers();
      const { gl, compile } = createStubGl({ parallelCompile: true });
      serveWebgl2(gl);
      compile.complete = true;
      const preloaded = preloadLiquidGlass();
      await vi.advanceTimersByTimeAsync(0);
      await preloaded;

      const compositor = getSharedGlassCompositor()!;
      expect(compositor.isReady()).toBe(true);
      const target = createStub2dCanvas();
      const scene = document.createElement("canvas");
      compositor.register({ canvas: target.canvas }).update({
        scene,
        map: { width: 4, height: 4, rgba: new Uint8ClampedArray(64).fill(128) },
        lens: { width: 32, height: 20, radius: 8, blur: 0, chroma: 0, scaleX: 0, scaleY: 0 } as never,
        geometry: { left: 0, top: 0, width: 32, height: 20, radius: 8 },
        sceneWidth: 32,
        sceneHeight: 20,
        pixelRatio: 1,
      });
      await Promise.resolve();
      expect(target.drawImageCalls.length).toBe(1);
    });

    it("resolves with webgl false when the programs do not build", async () => {
      vi.useFakeTimers();
      const { gl, compile } = createStubGl({ parallelCompile: true });
      serveWebgl2(gl);
      compile.linkOk = false;
      compile.complete = true;
      const preloaded = preloadLiquidGlass();
      await vi.advanceTimersByTimeAsync(0);
      expect(await preloaded).toEqual({ engine: "ts", webgl: false });
      // And again afterwards: the failed compositor is not retried.
      expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: false });
    });

    it("resolves with webgl false when the context is lost meanwhile", async () => {
      vi.useFakeTimers();
      const { gl } = createStubGl({ parallelCompile: true });
      const canvases: HTMLCanvasElement[] = [];
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
        this: HTMLCanvasElement,
        type: string,
      ) {
        if (type !== "webgl2") return null;
        canvases.push(this);
        return gl as never;
      });
      const preloaded = preloadLiquidGlass();
      canvases[0].dispatchEvent(new Event("webglcontextlost"));
      expect(await preloaded).toEqual({ engine: "ts", webgl: false });
    });
  });

  it("webgl: false creates no context", async () => {
    const { gl } = createStubGl();
    const spy = serveWebgl2(gl);
    expect(await preloadLiquidGlass({ webgl: false })).toEqual({ engine: "ts", webgl: false });
    expect(webgl2Requests(spy)).toBe(0);
    expect(getGlassPerfSnapshot().programs.builds).toBe(0);
  });

  describe("engine", () => {
    it("warms the default engine unless told otherwise", async () => {
      await preloadLiquidGlass();
      expect(engines.requested).toEqual([undefined]);
      engines.requested.length = 0;
      await preloadLiquidGlass({ engineMode: "ts" });
      expect(engines.requested).toEqual(["ts"]);
    });

    it("waits for the WASM engine to load and reports it", async () => {
      let loaded: () => void = () => undefined;
      engines.wasmReady = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      let result: unknown = null;
      void preloadLiquidGlass({ engineMode: "wasm" }).then((value) => {
        result = value;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(result).toBeNull();
      loaded();
      await vi.waitFor(() => expect(result).toEqual({ engine: "wasm", webgl: false }));
      expect(engines.requested).toEqual(["wasm"]);
    });

    it("reports ts, without rejecting, when the WASM module fails to load", async () => {
      engines.wasmReady = Promise.reject(new Error("no wasm for you"));
      expect(await preloadLiquidGlass({ engineMode: "wasm" })).toEqual({ engine: "ts", webgl: false });
    });

    it("warms the engine and the programs side by side", async () => {
      vi.useFakeTimers();
      const { gl, compile } = createStubGl({ parallelCompile: true });
      serveWebgl2(gl);
      let loaded: () => void = () => undefined;
      engines.wasmReady = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      let result: unknown = null;
      void preloadLiquidGlass({ engineMode: "wasm" }).then((value) => {
        result = value;
      });
      // The programs finish first; the result still waits for the engine.
      compile.complete = true;
      await vi.advanceTimersByTimeAsync(4);
      expect(result).toBeNull();
      expect(getSharedGlassCompositor()?.isReady()).toBe(true);
      loaded();
      await vi.advanceTimersByTimeAsync(0);
      expect(result).toEqual({ engine: "wasm", webgl: true });
    });
  });

  describe("on the server", () => {
    it("resolves at once with webgl false and touches nothing", async () => {
      const { gl } = createStubGl();
      const spy = serveWebgl2(gl);
      vi.stubGlobal("document", undefined);
      expect(await preloadLiquidGlass({ engineMode: "wasm" })).toEqual({ engine: "ts", webgl: false });
      expect(engines.requested).toEqual([]);
      expect(webgl2Requests(spy)).toBe(0);
    });

    it("the same without a window", async () => {
      vi.stubGlobal("window", undefined);
      expect(await preloadLiquidGlass()).toEqual({ engine: "ts", webgl: false });
      expect(engines.requested).toEqual([]);
    });
  });
});
