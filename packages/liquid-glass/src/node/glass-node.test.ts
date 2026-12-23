import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import type { LiquidGlassEngine } from "../engine/types";
import { resolveGlassTint, withTintBackgroundAlpha } from "../render/tints";
import { glassTicker } from "../motion/ticker";
import { getGlassPerfSnapshot } from "../scene/perf-stats";
import { resetGlassQualityForTests, setGlassQualityOverride } from "../scene/quality";
import { glassSurfaceLook, type GlassSurfaceDraw } from "../surface/look";
import { glassThumbLook, type GlassThumbLens } from "../thumb/look";
import { glassThumbTint } from "../thumb/tint";
import { nodeSurfaceVariables, resolveNodeLens } from "./derive";
import { createGlassNode, type GlassNodeHandle, type GlassNodeOptions } from "./glass-node";
import type { GlassNodePaint } from "./painter";

// The painter, the render gate and the WASM engine are replaced by fakes:
// these tests are about what the node asks for and when.
const fakes = vi.hoisted(() => ({
  painters: [] as Array<{
    onFallback: () => void;
    /** Glass lands in the canvas: what the compositor says when it copies a draw in. */
    onDraw: () => void;
    webglOk: boolean;
    paintWebgl: ReturnType<typeof vi.fn>;
    paintCpu: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  }>,
  gates: [] as Array<{
    element: Element;
    active: boolean;
    listeners: Set<(active: boolean) => void>;
    destroyed: boolean;
    set(active: boolean): void;
  }>,
  gateActive: true,
  wasm: null as unknown,
  engineLookups: 0,
  qualitySubscriptions: 0,
  /** The page is still building the program a draw needs: draws are queued, and land later. */
  building: false,
}));

vi.mock("./painter", () => ({
  createGlassNodePainter: (options: { onFallback: () => void; onDraw?: () => void }) => {
    const painter = {
      onFallback: options.onFallback,
      onDraw: () => options.onDraw?.(),
      webglOk: true,
      // A draw lands at once, unless the page is still building the program it needs.
      paintWebgl: vi.fn(() => {
        if (painter.webglOk && !fakes.building) options.onDraw?.();
        return painter.webglOk;
      }),
      paintCpu: vi.fn(() => options.onDraw?.()),
      release: vi.fn(),
    };
    fakes.painters.push(painter);
    return painter;
  },
}));

vi.mock("../scene/render-gate", () => ({
  createRenderGate: (element: Element) => {
    const gate = {
      element,
      active: fakes.gateActive,
      listeners: new Set<(active: boolean) => void>(),
      destroyed: false,
      subscribe(listener: (active: boolean) => void) {
        gate.listeners.add(listener);
        return () => gate.listeners.delete(listener);
      },
      destroy() {
        gate.destroyed = true;
      },
      set(active: boolean) {
        gate.active = active;
        for (const listener of gate.listeners) listener(active);
      },
    };
    fakes.gates.push(gate);
    return gate;
  },
}));

vi.mock("../engine/create-engine", async (original) => {
  const actual = await original<typeof import("../engine/create-engine")>();
  return {
    ...actual,
    getSharedLiquidGlassEngine: (options: { mode?: string }) => {
      fakes.engineLookups += 1;
      return options.mode === "wasm" ? fakes.wasm : actual.getSharedLiquidGlassEngine(options as never);
    },
  };
});

vi.mock("../scene/quality", async (original) => {
  const actual = await original<typeof import("../scene/quality")>();
  return {
    ...actual,
    subscribeGlassQuality: (listener: () => void) => {
      fakes.qualitySubscriptions += 1;
      const leave = actual.subscribeGlassQuality(listener);
      return () => {
        fakes.qualitySubscriptions -= 1;
        leave();
      };
    },
  };
});

let rafCallbacks: FrameRequestCallback[] = [];
function flushFrame(): void {
  const callbacks = rafCallbacks;
  rafCallbacks = [];
  for (const callback of callbacks) callback(performance.now());
}

const drawSource = vi.fn();
const BASE: GlassNodeOptions = {
  lens: { width: 64, height: 40, radius: 20 },
  sourceWidth: 240,
  sourceHeight: 80,
  lensX: 88,
  lensY: 20,
  drawSource,
  sourceVersion: 1,
};

describe("createGlassNode", () => {
  let node: GlassNodeHandle | null;
  let transparencyListeners: Array<(event: MediaQueryListEvent) => void>;
  let reduced: boolean;
  let removedTransparencyListeners: number;

  beforeEach(() => {
    rafCallbacks = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      rafCallbacks.push(callback);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks[id - 1] = () => undefined;
    });
    transparencyListeners = [];
    removedTransparencyListeners = 0;
    reduced = false;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduced && query.includes("prefers-reduced-transparency"),
      media: query,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        transparencyListeners.push(listener);
      },
      removeEventListener: () => {
        removedTransparencyListeners += 1;
      },
    }));
    fakes.painters.length = 0;
    fakes.gates.length = 0;
    fakes.gateActive = true;
    fakes.wasm = null;
    fakes.engineLookups = 0;
    fakes.qualitySubscriptions = 0;
    fakes.building = false;
    node = null;
  });

  afterEach(() => {
    node?.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetGlassQualityForTests();
    document.body.innerHTML = "";
  });

  const create = (options: Partial<GlassNodeOptions> = {}) =>
    (node = createGlassNode({ ...BASE, ...options }));
  const painter = () => fakes.painters[fakes.painters.length - 1];
  const webglPaints = () => painter().paintWebgl.mock.calls as Array<[HTMLCanvasElement, GlassNodePaint]>;
  const cpuPaints = () => painter().paintCpu.mock.calls as Array<[HTMLCanvasElement, GlassNodePaint]>;
  const lastWebgl = () => webglPaints()[webglPaints().length - 1][1];
  const canvasOf = (handle: GlassNodeHandle) => handle.element.querySelector("canvas");
  const surfaceOf = (handle: GlassNodeHandle) =>
    handle.element.querySelector<HTMLDivElement>(".lg-glass-surface")!;

  describe("the element", () => {
    it("is a span holding the canvas and the surface, attached nowhere", () => {
      const handle = create();
      const root = handle.element;

      expect(root.tagName).toBe("SPAN");
      expect(root.className).toBe("lg-glass-node");
      expect(root.isConnected).toBe(false);
      expect(Array.from(root.children, (child) => child.tagName)).toEqual(["CANVAS", "DIV"]);

      const canvas = canvasOf(handle)!;
      expect(canvas.className).toBe("lg-glass-node__canvas");
      expect(canvas.getAttribute("aria-hidden")).toBe("true");

      const surface = surfaceOf(handle);
      expect(surface.getAttribute("aria-hidden")).toBe("true");
      expect(surface.className).toBe(
        "lg-glass-surface lg-glass-surface--clear lg-glass-surface--pill lg-glass-surface--elevated lg-glass-node__surface",
      );
      expect(Array.from(surface.children, (child) => `${child.tagName}.${child.className}`)).toEqual([
        "SPAN.lg-glass-surface__shine",
        "DIV.lg-glass-surface__content",
      ]);
      expect(surface.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
    });

    it("puts the library's stylesheet in the document", () => {
      create();

      expect(document.head.querySelector("style[data-liquid-glass]")).not.toBeNull();
    });

    it("takes extra classes and a tone, and follows them when they change", () => {
      const handle = create({ className: "thumb", surfaceClassName: "thumb-surface", surfaceTone: "dark" });

      expect(handle.element.className).toBe("lg-glass-node thumb");
      expect(surfaceOf(handle).className).toBe(
        "lg-glass-surface lg-glass-surface--dark lg-glass-surface--pill lg-glass-surface--elevated lg-glass-node__surface thumb-surface",
      );

      handle.update({ className: undefined, surfaceClassName: "x", surfaceTone: "light" });
      flushFrame();

      expect(handle.element.className).toBe("lg-glass-node");
      expect(surfaceOf(handle).className).toContain("lg-glass-surface--light");
      expect(surfaceOf(handle).className).toContain("lg-glass-node__surface x");
      expect(surfaceOf(handle).className).not.toContain("dark");
    });

    it("styles the surface from the tint and the lens", () => {
      const handle = create({ tint: "aqua", surfaceBlur: 4 });
      const style = surfaceOf(handle).style;
      const lens = resolveNodeLens(BASE.lens, 0, window.devicePixelRatio || 1);
      const expected = nodeSurfaceVariables(resolveGlassTint("aqua"), lens, 4);

      for (const [name, value] of Object.entries(expected)) {
        expect(style.getPropertyValue(name), name).toBe(String(value));
      }
      expect(style.getPropertyValue("--lg-glass-blur")).toBe("18px");
      expect(style.borderRadius).toBe("20px");
    });

    it("uses the clear tint and no surface blur by default", () => {
      const handle = create();

      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        resolveGlassTint("clear").background,
      );
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-surface-blur")).toBe("0px");
    });

    it("restyles the surface when the tint or the radius changes, without redrawing", () => {
      const handle = create();

      handle.update({ tint: "rose", lens: { width: 64, height: 40, radius: 12 } });
      flushFrame();

      const style = surfaceOf(handle).style;
      expect(style.getPropertyValue("--lg-glass-bg")).toBe(resolveGlassTint("rose").background);
      expect(style.getPropertyValue("--lg-glass-radius")).toBe("12px");
      expect(style.borderRadius).toBe("12px");

      const paints = webglPaints().length;
      handle.update({ tint: "amber" });
      flushFrame();
      expect(style.getPropertyValue("--lg-glass-bg")).toBe(resolveGlassTint("amber").background);
      expect(webglPaints()).toHaveLength(paints);
    });

    it("writes a surface property only when its value changed", () => {
      const handle = create();
      const setProperty = vi.spyOn(surfaceOf(handle).style, "setProperty");

      handle.update({ lensX: 100 });
      flushFrame();
      expect(setProperty).not.toHaveBeenCalled();

      handle.update({ surfaceBlur: 6 });
      flushFrame();
      expect(setProperty.mock.calls).toEqual([["--lg-glass-surface-blur", "6px"]]);
    });
  });

  describe("drawing", () => {
    it("draws at once on creation, on the GPU, from the options", () => {
      const handle = create({ sourceZoom: 0.8 });
      const lens = resolveNodeLens(BASE.lens, 0, window.devicePixelRatio || 1);

      expect(webglPaints()).toHaveLength(1);
      const [canvas, paint] = webglPaints()[0];
      expect(canvas).toBe(canvasOf(handle));
      expect(paint.lens).toEqual(lens);
      expect(paint.mapLens).toBe(paint.lens);
      expect(paint.engine.mode).toBe("ts");
      expect(paint).toMatchObject({
        sourceWidth: 240,
        sourceHeight: 80,
        lensX: 88,
        lensY: 20,
        source: drawSource,
        sceneKey: "v:1|88,20|z:0.8",
        sourceZoom: 0.8,
      });
      expect(cpuPaints()).toHaveLength(0);
    });

    it("defaults the zoom to 1", () => {
      create();

      expect(lastWebgl().sourceZoom).toBe(1);
      expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");
    });

    it("has no scene key without a source version", () => {
      create({ sourceVersion: undefined });

      expect(lastWebgl().sceneKey).toBeUndefined();
    });

    it("makes one draw of any number of updates in a frame, on the next frame", () => {
      const handle = create();

      const once = vi.spyOn(glassTicker, "once");

      handle.update({ lensX: 90 });
      handle.update({ lensX: 95 });
      handle.update({ lensY: 22 });
      expect(webglPaints()).toHaveLength(1);
      expect(rafCallbacks).toHaveLength(1);
      // One place in the frame loop's draw pass for all three.
      expect(once).toHaveBeenCalledTimes(1);
      expect(once.mock.calls[0][0]).toBe("draw");
      once.mockRestore();

      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl()).toMatchObject({ lensX: 95, lensY: 22, sceneKey: "v:1|95,22|z:1" });

      // And it asks for no frame after that.
      flushFrame();
      expect(rafCallbacks).toHaveLength(0);
      expect(webglPaints()).toHaveLength(2);
    });

    it("draws synchronously where there are no animation frames", () => {
      vi.stubGlobal("requestAnimationFrame", undefined);
      const handle = create();

      handle.update({ lensX: 90 });

      expect(webglPaints()).toHaveLength(2);
    });

    it("does not redraw when nothing the pixels depend on changed", () => {
      const handle = create();

      handle.update({});
      flushFrame();
      handle.update({ lensX: 88, lens: { width: 64, height: 40, radius: 20 } });
      flushFrame();

      expect(webglPaints()).toHaveLength(1);
    });

    it.each([
      ["lensX", { lensX: 89 }],
      ["lensY", { lensY: 21 }],
      ["sourceWidth", { sourceWidth: 241 }],
      ["sourceHeight", { sourceHeight: 81 }],
      ["sourceZoom", { sourceZoom: 0.9 }],
      ["the lens", { lens: { width: 64, height: 40, radius: 20, scaleX: 70 } }],
      ["the source version", { sourceVersion: 2 }],
    ] as const)("redraws when %s changes", (_name, change) => {
      const handle = create();

      handle.update(change);
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
      const expected =
        "lens" in change
          ? { lens: resolveNodeLens(change.lens, 0, window.devicePixelRatio || 1) }
          : "sourceVersion" in change
            ? { sceneKey: "v:2|88,20|z:1" }
            : change;
      expect(lastWebgl()).toMatchObject(expected);
      // Outside a resize burst the map is always looked up with the lens itself.
      expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
    });

    it("with a source version, a new draw function alone does not redraw, but is the one used next", () => {
      const handle = create();
      const next = vi.fn();

      handle.update({ drawSource: next });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);

      handle.update({ lensX: 90 });
      flushFrame();
      expect(lastWebgl().source).toBe(next);
    });

    it("without a source version, a new draw function redraws", () => {
      const handle = create({ sourceVersion: undefined });
      const next = vi.fn();

      handle.update({ drawSource: next });
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().source).toBe(next);
    });

    it("invalidate() redraws with nothing changed, once per frame", () => {
      const handle = create();

      handle.invalidate();
      handle.invalidate();
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
    });
  });

  describe("GPU and CPU", () => {
    it('renderer "canvas" draws on the CPU only', () => {
      create({ renderer: "canvas" });

      expect(cpuPaints()).toHaveLength(1);
      expect(webglPaints()).toHaveLength(0);
    });

    it('renderer "webgl" draws on the GPU', () => {
      create({ renderer: "webgl" });

      expect(webglPaints()).toHaveLength(1);
      expect(cpuPaints()).toHaveLength(0);
    });

    it("switches when the renderer option does", () => {
      const handle = create();

      handle.update({ renderer: "canvas" });
      flushFrame();
      expect(cpuPaints()).toHaveLength(1);

      handle.update({ renderer: "auto" });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
    });

    it("takes the draw to the CPU in the same pass when the GPU cannot draw, and stays there", () => {
      const handle = create({ renderer: "canvas" });
      painter().webglOk = false;

      handle.update({ renderer: "auto" });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
      expect(cpuPaints()).toHaveLength(2);
      expect(cpuPaints()[1][0]).toBe(canvasOf(handle));
      expect(cpuPaints()[1][1].lensX).toBe(88);

      // No second CPU draw of the same thing on the next pass…
      handle.update({});
      flushFrame();
      expect(cpuPaints()).toHaveLength(2);

      // …and the GPU is not tried again, even once it could draw.
      painter().webglOk = true;
      handle.update({ lensX: 90 });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
      expect(cpuPaints()).toHaveLength(3);
    });

    it("redraws on the CPU when the compositor fails for good later on", () => {
      const handle = create();

      painter().onFallback();
      expect(cpuPaints()).toHaveLength(0);
      flushFrame();

      expect(cpuPaints()).toHaveLength(1);
      handle.update({ lensX: 90 });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
      expect(cpuPaints()).toHaveLength(2);
    });
  });

  describe("the surface alone", () => {
    it.each([
      ["disabled", { disabled: true }],
      ["with no source width", { sourceWidth: 0 }],
      ["with no source height", { sourceHeight: 0 }],
    ])("%s: no canvas, no draw", (_name, options) => {
      const handle = create(options);

      expect(canvasOf(handle)).toBeNull();
      expect(surfaceOf(handle)).not.toBeNull();
      expect(webglPaints()).toHaveLength(0);
      expect(cpuPaints()).toHaveLength(0);
    });

    it("drops the canvas and its compositor registration when disabled, and starts a fresh canvas after", () => {
      const handle = create();
      const first = canvasOf(handle);

      handle.update({ disabled: true });
      flushFrame();
      expect(canvasOf(handle)).toBeNull();
      expect(painter().release).toHaveBeenCalledTimes(1);

      // Still disabled: nothing more to give up.
      handle.update({ lensX: 90 });
      flushFrame();
      expect(painter().release).toHaveBeenCalledTimes(1);

      handle.update({ disabled: false, lensX: 88 });
      flushFrame();
      const second = canvasOf(handle);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      // Before the surface, like the first.
      expect(handle.element.firstElementChild).toBe(second);
      // Drawn, although every input is what it was before.
      expect(webglPaints()).toHaveLength(2);
      expect(webglPaints()[1][0]).toBe(second);
    });
  });

  describe("reduced transparency", () => {
    it("shows the surface alone, with a more opaque fill", () => {
      reduced = true;
      const handle = create({ tint: "aqua" });

      expect(canvasOf(handle)).toBeNull();
      expect(webglPaints()).toHaveLength(0);
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background,
      );
    });

    it("is ignored when asked", () => {
      reduced = true;
      const handle = create({ respectReducedTransparency: false, tint: "aqua" });

      expect(canvasOf(handle)).not.toBeNull();
      expect(webglPaints()).toHaveLength(1);
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        resolveGlassTint("aqua").background,
      );
    });

    it("follows the setting when it changes", () => {
      const handle = create();
      expect(transparencyListeners).toHaveLength(1);

      transparencyListeners[0]({ matches: true } as MediaQueryListEvent);
      flushFrame();
      expect(canvasOf(handle)).toBeNull();

      transparencyListeners[0]({ matches: false } as MediaQueryListEvent);
      flushFrame();
      expect(canvasOf(handle)).not.toBeNull();
      expect(webglPaints()).toHaveLength(2);
    });

    it("works where there is no matchMedia, or it throws", () => {
      vi.stubGlobal("matchMedia", undefined);
      expect(canvasOf(create())).not.toBeNull();
      node?.destroy();

      vi.stubGlobal("matchMedia", () => {
        throw new Error("no");
      });
      const handle = create();
      expect(canvasOf(handle)).not.toBeNull();
      expect(() => handle.destroy()).not.toThrow();
    });
  });

  describe("the quality governor", () => {
    it("level 1 halves the derived map size", () => {
      const handle = create({ lens: { width: 320, height: 200, radius: 20 } });
      const full = lastWebgl().lens.mapSize;

      setGlassQualityOverride(1);
      flushFrame();

      expect(lastWebgl().lens.mapSize).toBe(full / 2);
      expect(canvasOf(handle)).not.toBeNull();
    });

    it("level 2 drops chroma", () => {
      create({ lens: { width: 64, height: 40, radius: 20, chroma: 0.6 } });
      expect(lastWebgl().lens.chroma).toBe(0.6);

      setGlassQualityOverride(2);
      flushFrame();

      expect(lastWebgl().lens.chroma).toBe(0);
    });

    it("level 3 shows the surface alone, with the more opaque fill, and comes back", () => {
      const handle = create({ tint: "aqua" });

      setGlassQualityOverride(3);
      flushFrame();
      expect(canvasOf(handle)).toBeNull();
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background,
      );

      setGlassQualityOverride(null);
      flushFrame();
      expect(canvasOf(handle)).not.toBeNull();
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        resolveGlassTint("aqua").background,
      );
    });

    it("is ignored with adaptiveQuality off", () => {
      setGlassQualityOverride(3);
      const handle = create({
        adaptiveQuality: false,
        lens: { width: 64, height: 40, radius: 20, chroma: 0.6 },
      });

      expect(canvasOf(handle)).not.toBeNull();
      expect(lastWebgl().lens.chroma).toBe(0.6);
    });
  });

  describe("offscreen", () => {
    it("watches its own element", () => {
      const handle = create();

      expect(fakes.gates).toHaveLength(1);
      expect(fakes.gates[0].element).toBe(handle.element);
    });

    it("holds its draws while out of view and makes one, with the latest state, on the way back", () => {
      const handle = create();
      fakes.gates[0].set(false);

      handle.update({ lensX: 90 });
      flushFrame();
      handle.update({ lensX: 95 });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);

      fakes.gates[0].set(true);
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().lensX).toBe(95);
    });

    it("going out of view asks for no frame", () => {
      create();

      fakes.gates[0].set(false);

      expect(rafCallbacks).toHaveLength(0);
    });

    it("still restyles the surface while out of view", () => {
      const handle = create();
      fakes.gates[0].set(false);

      handle.update({ tint: "rose" });
      flushFrame();

      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        resolveGlassTint("rose").background,
      );
    });

    it("repaints on the way back even when nothing changed", () => {
      create();
      fakes.gates[0].set(false);
      flushFrame();

      fakes.gates[0].set(true);
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
    });

    it("does not draw at creation when it starts out of view", () => {
      fakes.gateActive = false;
      const handle = create();

      expect(canvasOf(handle)).not.toBeNull();
      expect(webglPaints()).toHaveLength(0);

      fakes.gates[0].set(true);
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("with pauseOffscreen off there is no gate, and it can be turned on and off", () => {
      const handle = create({ pauseOffscreen: false });
      expect(fakes.gates).toHaveLength(0);

      handle.update({ pauseOffscreen: true });
      flushFrame();
      expect(fakes.gates).toHaveLength(1);

      handle.update({ pauseOffscreen: false });
      flushFrame();
      expect(fakes.gates[0].destroyed).toBe(true);
      expect(fakes.gates[0].listeners.size).toBe(0);

      // No longer held by the gate that is gone.
      handle.update({ lensX: 90 });
      flushFrame();
      expect(lastWebgl().lensX).toBe(90);

      // On again: a new gate, not the one that was destroyed.
      handle.update({ pauseOffscreen: true });
      flushFrame();
      expect(fakes.gates).toHaveLength(2);
      expect(fakes.gates[1].destroyed).toBe(false);
    });
  });

  describe("a resize burst", () => {
    const sized = (width: number) => ({ lens: { width, height: 40, radius: 20 } });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    });

    it("keeps the first size change exact", () => {
      const handle = create();

      handle.update(sized(70));
      flushFrame();

      expect(lastWebgl().lens.width).toBe(70);
      expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      // Nothing to settle back from.
      expect(vi.getTimerCount()).toBe(0);
    });

    it("looks the map up at a coarser size from the second change, and settles back to exact", () => {
      const handle = create();
      const before = getGlassPerfSnapshot().maps;
      handle.update(sized(70));
      flushFrame();
      vi.advanceTimersByTime(16);

      handle.update(sized(78));
      flushFrame();
      expect(lastWebgl().lens.width).toBe(78);
      expect(lastWebgl().mapLens).not.toBe(lastWebgl().lens);
      expect(lastWebgl().mapLens).toEqual(
        normalizeLensParams({
          ...lastWebgl().lens,
          width: quantizeLensSizeUp(78),
          height: quantizeLensSizeUp(40),
        }),
      );
      expect(getGlassPerfSnapshot().maps.transientHolds - before.transientHolds).toBe(1);

      // Not yet.
      vi.advanceTimersByTime(119);
      flushFrame();
      expect(webglPaints()).toHaveLength(3);

      vi.advanceTimersByTime(1);
      flushFrame();
      expect(webglPaints()).toHaveLength(4);
      expect(lastWebgl().lens.width).toBe(78);
      expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      expect(getGlassPerfSnapshot().maps.settleRebuilds - before.settleRebuilds).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("counts a hold once per map lens, and each new size starts the wait again", () => {
      const handle = create();
      const before = getGlassPerfSnapshot().maps.transientHolds;
      handle.update(sized(70));
      flushFrame();
      vi.advanceTimersByTime(16);
      handle.update(sized(78));
      flushFrame();

      // A move inside the burst: same lens, same map lens, no new hold.
      handle.update({ lensX: 90 });
      flushFrame();
      expect(getGlassPerfSnapshot().maps.transientHolds - before).toBe(1);

      vi.advanceTimersByTime(100);
      handle.update(sized(86));
      flushFrame();
      expect(getGlassPerfSnapshot().maps.transientHolds - before).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      // 100ms after the last change: the first wait would have ended by now.
      vi.advanceTimersByTime(100);
      flushFrame();
      expect(lastWebgl().mapLens).not.toBe(lastWebgl().lens);
      vi.advanceTimersByTime(20);
      flushFrame();
      expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
    });

    it("resizeSettleMs 0 keeps every size exact", () => {
      const handle = create({ resizeSettleMs: 0 });

      for (const width of [70, 78, 86]) {
        handle.update(sized(width));
        flushFrame();
        vi.advanceTimersByTime(16);
        expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      }
      expect(vi.getTimerCount()).toBe(0);
    });

    it("destroy() drops a settle that is still waiting", () => {
      const handle = create();
      handle.update(sized(70));
      flushFrame();
      vi.advanceTimersByTime(16);
      handle.update(sized(78));
      flushFrame();
      expect(vi.getTimerCount()).toBe(1);

      handle.destroy();

      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("the engine", () => {
    function wasmEngine() {
      let ready!: () => void;
      let fail!: (error: Error) => void;
      const engine = {
        mode: "wasm",
        ready: new Promise<void>((resolve, reject) => {
          ready = resolve;
          fail = reject;
        }),
      } as unknown as LiquidGlassEngine;
      fakes.wasm = engine;
      return { engine, ready, fail };
    }

    it("is the shared one for the mode asked for, looked up once per mode", () => {
      const { engine } = wasmEngine();
      const handle = create({ engineMode: "wasm" });

      expect(lastWebgl().engine).toBe(engine);
      handle.update({ lensX: 90 });
      flushFrame();
      handle.update({ lensX: 92 });
      flushFrame();
      expect(fakes.engineLookups).toBe(1);

      handle.update({ engineMode: "ts" });
      flushFrame();
      expect(fakes.engineLookups).toBe(2);
    });

    it("redraws once an engine that loads has loaded", async () => {
      const { ready } = wasmEngine();
      create({ engineMode: "wasm" });

      ready();
      await Promise.resolve();
      await Promise.resolve();
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
    });

    it("does not redraw when it fails to load, or for the TS engine", async () => {
      const { fail } = wasmEngine();
      create({ engineMode: "wasm" });
      fail(new Error("no wasm"));
      await Promise.resolve();
      await Promise.resolve();
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
      node?.destroy();

      create({ engineMode: "ts" });
      await Promise.resolve();
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("redraws when the mode changes, and ignores the old engine's load after that", async () => {
      const { ready } = wasmEngine();
      const handle = create({ engineMode: "wasm" });

      handle.update({ engineMode: "ts" });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().engine.mode).toBe("ts");

      ready();
      await Promise.resolve();
      await Promise.resolve();
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
    });

    it("a load that lands after destroy asks for nothing", async () => {
      const { ready } = wasmEngine();
      const handle = create({ engineMode: "wasm" });
      handle.destroy();

      ready();
      await Promise.resolve();
      await Promise.resolve();

      expect(rafCallbacks).toHaveLength(0);
    });
  });

  describe("destroy()", () => {
    it("removes the element and gives up everything it held", () => {
      const handle = create();
      document.body.append(handle.element);
      handle.update({ lensX: 90 });

      handle.destroy();

      expect(handle.element.isConnected).toBe(false);
      expect(painter().release).toHaveBeenCalledTimes(1);
      expect(fakes.gates[0].destroyed).toBe(true);
      expect(fakes.gates[0].listeners.size).toBe(0);
      expect(removedTransparencyListeners).toBe(1);
      // The draw that was waiting does not happen.
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("stops following the quality governor", () => {
      const handle = create();
      expect(fakes.qualitySubscriptions).toBe(1);
      handle.destroy();
      expect(fakes.qualitySubscriptions).toBe(0);

      setGlassQualityOverride(2);
      flushFrame();

      expect(rafCallbacks).toHaveLength(0);
      expect(webglPaints()).toHaveLength(1);
    });

    it("makes update() and invalidate() do nothing, and can be called twice", () => {
      const handle = create();
      handle.destroy();

      handle.update({ lensX: 90 });
      handle.invalidate();
      handle.destroy();
      flushFrame();

      expect(rafCallbacks).toHaveLength(0);
      expect(webglPaints()).toHaveLength(1);
      expect(painter().release).toHaveBeenCalledTimes(1);
    });

    it("a compositor failure after destroy asks for nothing", () => {
      const handle = create();
      handle.destroy();

      painter().onFallback();

      expect(rafCallbacks).toHaveLength(0);
    });
  });

  describe("refracting", () => {
    it("is true while the node has a canvas to refract into", () => {
      const handle = create();
      expect(handle.refracting).toBe(true);
      expect(canvasOf(handle)).not.toBeNull();
    });

    it.each([
      ["disabled", { disabled: true }],
      ["with no source width", { sourceWidth: 0 }],
      ["with no source height", { sourceHeight: 0 }],
    ])("is false %s", (_name, options) => {
      expect(create(options).refracting).toBe(false);
    });

    it("is false under reduced transparency and at quality level 3, and comes back", () => {
      reduced = true;
      expect(create().refracting).toBe(false);
      node?.destroy();

      reduced = false;
      const handle = create();
      expect(handle.refracting).toBe(true);
      setGlassQualityOverride(3);
      flushFrame();
      expect(handle.refracting).toBe(false);
      setGlassQualityOverride(null);
      flushFrame();
      expect(handle.refracting).toBe(true);
    });

    it("follows the node from draw to draw, not from update to update", () => {
      const handle = create();
      handle.update({ disabled: true });
      // Still the canvas of the last draw, until the next one.
      expect(handle.refracting).toBe(true);
      flushFrame();
      expect(handle.refracting).toBe(false);
      handle.update({ disabled: false });
      handle.flush();
      expect(handle.refracting).toBe(true);
    });

    it("stays true on the CPU: it is about the canvas, not the GPU", () => {
      const handle = create({ renderer: "canvas" });
      expect(cpuPaints()).toHaveLength(1);
      expect(handle.refracting).toBe(true);
    });
  });

  describe("a thumb", () => {
    const thumb: GlassThumbLens = { kind: "switch", lift: 0, alpha: 1, look: glassThumbLook("switch") };
    const lifted = (lift: number): GlassThumbLens => ({ ...thumb, lift });

    it("is handed to the painter with every draw", () => {
      create({ thumb });
      expect(webglPaints()).toHaveLength(1);
      expect(lastWebgl().thumb).toBe(thumb);
      expect(cpuPaints()).toHaveLength(0);
    });

    it("a node without one hands none on", () => {
      create();
      expect(lastWebgl().thumb).toBeUndefined();
    });

    it("hides the surface: a thumb is all drawn in the canvas", () => {
      const handle = create({ thumb });
      expect(surfaceOf(handle).style.display).toBe("none");
      // The canvas is there, before the surface as ever.
      expect(Array.from(handle.element.children, (child) => child.tagName)).toEqual(["CANVAS", "DIV"]);
      expect(handle.refracting).toBe(true);
    });

    it("a node without one shows its surface", () => {
      expect(surfaceOf(create()).style.display).toBe("");
    });

    it("shows the surface again when the thumb is taken away, and hides it when one is given", () => {
      const handle = create({ thumb });
      handle.update({ thumb: undefined });
      flushFrame();
      expect(surfaceOf(handle).style.display).toBe("");
      expect(lastWebgl().thumb).toBeUndefined();
      // Back to a lens: the scene key follows the lens again.
      expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");

      handle.update({ thumb });
      flushFrame();
      expect(surfaceOf(handle).style.display).toBe("none");
      expect(lastWebgl().thumb).toBe(thumb);
      expect(webglPaints()).toHaveLength(3);
    });

    it("keeps the surface hidden where it cannot refract: nothing is drawn for a thumb then", () => {
      const handle = create({ thumb, disabled: true });
      expect(surfaceOf(handle).style.display).toBe("none");
      expect(canvasOf(handle)).toBeNull();
      expect(handle.refracting).toBe(false);
      expect(webglPaints()).toHaveLength(0);
    });

    it("keeps drawing at every quality level: the governor has nothing of a thumb's to take", () => {
      const handle = create({ thumb });
      for (const level of [1, 2, 3] as const) {
        setGlassQualityOverride(level);
        flushFrame();
        handle.update({ thumb: lifted(level / 4) });
        handle.flush();
        expect(canvasOf(handle)).not.toBeNull();
        expect(handle.refracting).toBe(true);
        expect(lastWebgl().thumb).toEqual(lifted(level / 4));
      }
      // One draw at the start, and one for each new lift: a change of level is no reason to draw.
      expect(webglPaints()).toHaveLength(4);
    });

    it("a thumb pressed while the page is already at level 3 is drawn all the same", () => {
      setGlassQualityOverride(3);
      const handle = create({ thumb });
      expect(handle.refracting).toBe(true);
      expect(webglPaints()).toHaveLength(1);
    });

    it("goes back to the page's quality level when the thumb is taken away", () => {
      setGlassQualityOverride(3);
      const handle = create({ thumb });
      handle.update({ thumb: undefined });
      flushFrame();
      expect(handle.refracting).toBe(false);
      expect(surfaceOf(handle).style.display).toBe("");

      handle.update({ thumb });
      flushFrame();
      expect(handle.refracting).toBe(true);
    });

    it("still gives way to reduced transparency", () => {
      reduced = true;
      const handle = create({ thumb });
      expect(handle.refracting).toBe(false);
      expect(webglPaints()).toHaveLength(0);
    });

    it("has a scene key that does not depend on where the lens is", () => {
      create({ thumb });
      expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");
    });

    describe("zoomed", () => {
      /** The centre the zoom is about, as the key carries it. */
      const centreOf = (paint: ReturnType<typeof lastWebgl>) =>
        `${paint.lensX + paint.lens.width / 2},${paint.lensY + paint.lens.height / 2}`;

      it("has a scene key that names the lens's centre: the zoom is about it", () => {
        create({ thumb, sourceZoom: 0.8 });
        const paint = lastWebgl();
        expect(paint.sceneKey).toBe(`v:1|${centreOf(paint)}|z:0.8`);
        expect(paint.sceneKey).not.toBe("v:1|0,0|z:0.8");
        expect(paint.sourceZoom).toBe(0.8);
      });

      it("moving the lens changes the scene key, so the source is drawn again about the new centre", () => {
        const handle = create({ thumb, sourceZoom: 1.2 });
        const keys = new Set([lastWebgl().sceneKey]);
        for (const [lensX, lensY] of [
          [90, 20],
          [120.5, 20],
          [120.5, 23],
        ]) {
          handle.update({ lensX, lensY });
          flushFrame();
          const paint = lastWebgl();
          expect(paint.sceneKey).toBe(`v:1|${centreOf(paint)}|z:1.2`);
          keys.add(paint.sceneKey);
        }
        expect(keys.size).toBe(4);
      });

      it("a lens that grows about its centre keeps its scene key", () => {
        const handle = create({
          thumb,
          sourceZoom: 1.2,
          lens: { width: 40, height: 24, radius: 12 },
          lensX: 100,
          lensY: 30,
        });
        const key = lastWebgl().sceneKey;
        expect(key).toBe("v:1|120,42|z:1.2");
        handle.update({ lens: { width: 56, height: 36, radius: 18 }, lensX: 92, lensY: 24 });
        flushFrame();
        expect(lastWebgl().lens.width).toBe(56);
        expect(lastWebgl().sceneKey).toBe(key);
      });
    });

    it("moving the lens over a versioned source redraws the lens with the same scene key: the source is not drawn again", () => {
      const handle = create({ thumb });
      const key = lastWebgl().sceneKey;
      expect(key).toBe("v:1|0,0|z:1");

      for (const [lensX, lensY] of [
        [90, 20],
        [120.5, 20],
        [140, 23],
      ]) {
        handle.update({ lensX, lensY });
        flushFrame();
        expect(lastWebgl()).toMatchObject({ lensX, lensY, sceneKey: key });
      }
      expect(webglPaints()).toHaveLength(4);
      // The node itself never calls the source: that is the painter's, by the key.
      expect(drawSource).not.toHaveBeenCalled();
    });

    it("the scene key still follows the source's version and zoom", () => {
      const handle = create({ thumb });
      handle.update({ sourceVersion: 2 });
      flushFrame();
      expect(lastWebgl().sceneKey).toBe("v:2|0,0|z:1");
      handle.update({ sourceZoom: 1.25 });
      flushFrame();
      expect(lastWebgl().sceneKey).toMatch(/^v:2\|[\d.]+,[\d.]+\|z:1\.25$/);
      handle.update({ sourceVersion: "b" });
      flushFrame();
      expect(lastWebgl().sceneKey).toMatch(/^v:b\|[\d.]+,[\d.]+\|z:1\.25$/);
      handle.update({ sourceZoom: 1 });
      flushFrame();
      expect(lastWebgl().sceneKey).toBe("v:b|0,0|z:1");
    });

    it("has no scene key without a source version, like any node", () => {
      create({ thumb, sourceVersion: undefined });
      expect(lastWebgl().sceneKey).toBeUndefined();
    });

    it("redraws when the thumb lifts, fades or changes its look", () => {
      const handle = create({ thumb });

      handle.update({ thumb: lifted(0.5) });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().thumb?.lift).toBe(0.5);

      handle.update({ thumb: { ...lifted(0.5), alpha: 0.5 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(3);

      handle.update({ thumb: { ...lifted(0.5), alpha: 0.5, look: { ...thumb.look, veil: 0.3 } } });
      flushFrame();
      expect(webglPaints()).toHaveLength(4);
      expect(lastWebgl().thumb?.look.veil).toBe(0.3);

      handle.update({
        thumb: { ...lifted(0.5), alpha: 0.5, kind: "slider", look: { ...thumb.look, veil: 0.3 } },
      });
      flushFrame();
      expect(webglPaints()).toHaveLength(5);
      expect(lastWebgl().thumb?.kind).toBe("slider");
    });

    it("does not redraw for a thumb that says the same thing in a new object", () => {
      const handle = create({ thumb });
      handle.update({ thumb: { ...thumb, look: { ...thumb.look } } });
      flushFrame();
      handle.update({ thumb: glassThumbLensCopy(thumb) });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("redraws when the lens grows, by the numbers it draws with", () => {
      const handle = create({ thumb });

      handle.update({ lens: { width: 66.5, height: 41.25, radius: 20 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().lens).toMatchObject({ width: 66.5, height: 41.25 });

      handle.update({ lens: { width: 66.5, height: 41.25, radius: 18 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(3);

      // The same numbers again: nothing to draw.
      handle.update({ lens: { width: 66.5, height: 41.25, radius: 18 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(3);
    });

    it("does not redraw when only the lens's optics change: a thumb does not use them", () => {
      const handle = create({ thumb });
      handle.update({ lens: { width: 64, height: 40, radius: 20, scaleX: 70, blur: 3 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("never quantizes the lens while it grows: there is no map to save", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const handle = create({ thumb });
      const before = getGlassPerfSnapshot().maps;

      for (const width of [70, 78, 83, 91]) {
        handle.update({ lens: { width, height: 40, radius: 20 }, thumb: lifted(width / 100) });
        flushFrame();
        vi.advanceTimersByTime(16);
        expect(lastWebgl().lens.width).toBe(width);
        expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      }
      expect(webglPaints()).toHaveLength(5);
      // No hold, and no settle waiting to redraw.
      expect(getGlassPerfSnapshot().maps.transientHolds).toBe(before.transientHolds);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      flushFrame();
      expect(webglPaints()).toHaveLength(5);
    });

    it("takes the draw to the CPU with the thumb when the GPU cannot draw", () => {
      const first = createGlassNode({ ...BASE, thumb });
      node = first;
      painter().webglOk = false;
      first.update({ thumb: lifted(1) });
      flushFrame();

      expect(cpuPaints()).toHaveLength(1);
      expect(cpuPaints()[0][1].thumb?.lift).toBe(1);
      expect(cpuPaints()[0][1].sceneKey).toBe("v:1|0,0|z:1");
      expect(surfaceOf(first).style.display).toBe("none");
    });

    it('draws on the CPU alone with renderer "canvas"', () => {
      create({ thumb, renderer: "canvas" });
      expect(webglPaints()).toHaveLength(0);
      expect(cpuPaints()).toHaveLength(1);
      expect(cpuPaints()[0][1].thumb).toBe(thumb);
    });
  });

  describe("a surface", () => {
    const surface: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 64, height: 40 }) };
    const lit = (light: number): GlassSurfaceDraw => ({ ...surface, light });
    const thumb: GlassThumbLens = { kind: "switch", lift: 0, alpha: 1, look: glassThumbLook("switch") };
    const background = (handle: GlassNodeHandle) => surfaceOf(handle).style.getPropertyValue("--lg-glass-bg");

    it("is handed to the painter with every draw", () => {
      const handle = create({ surface });
      expect(webglPaints()).toHaveLength(1);
      expect(lastWebgl().surface).toBe(surface);
      expect(lastWebgl().thumb).toBeUndefined();
      expect(cpuPaints()).toHaveLength(0);

      handle.update({ lensX: 100 });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().surface).toBe(surface);
    });

    it("a node without one hands none on", () => {
      create();
      expect(lastWebgl().surface).toBeUndefined();
    });

    it("draws with the lens for its box and radius, exact: there is no map to look up at another size", () => {
      create({ surface });
      const lens = resolveNodeLens(BASE.lens, 0, window.devicePixelRatio || 1);
      expect(lastWebgl().lens).toEqual(lens);
      expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      expect(lastWebgl()).toMatchObject({ sourceWidth: 240, sourceHeight: 80, lensX: 88, lensY: 20 });
      expect(lastWebgl().source).toBe(drawSource);
    });

    describe("the element that stands in for it", () => {
      it("is shown until the glass is in the canvas: the first surface on a page waits for its program", () => {
        fakes.building = true;
        const handle = create({ surface });
        expect(webglPaints()).toHaveLength(1);
        expect(surfaceOf(handle).style.display).toBe("");
        // Other changes while it waits leave it there.
        handle.update({ surface: { ...surface, light: 0.5 } });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");

        painter().onDraw();
        expect(surfaceOf(handle).style.display).toBe("none");
        // And it stays away from then on, whatever is drawn next.
        handle.update({ surface: { ...surface, light: 1 } });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("waits again for the glass after the node was off", () => {
        const handle = create({ surface });
        expect(surfaceOf(handle).style.display).toBe("none");
        handle.update({ disabled: true });
        flushFrame();
        fakes.building = true;
        handle.update({ disabled: false });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        painter().onDraw();
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("waits again for the glass of a surface that was taken away and given back", () => {
        const handle = create({ surface });
        handle.update({ surface: undefined });
        flushFrame();
        fakes.building = true;
        handle.update({ surface });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        painter().onDraw();
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("waits for a surface's glass, not a lens's: a lens draw that lands hides nothing", () => {
        const handle = create();
        expect(surfaceOf(handle).style.display).toBe("");
        painter().onDraw();
        expect(surfaceOf(handle).style.display).toBe("");

        // The lens's glass is in the canvas; the surface's is still to come.
        fakes.building = true;
        handle.update({ surface });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        painter().onDraw();
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("a draw that lands for a thumb leaves the element to the thumb's rule", () => {
        fakes.building = true;
        const thumb: GlassThumbLens = { kind: "switch", lift: 0, alpha: 1, look: glassThumbLook("switch") };
        const handle = create({ surface, thumb });
        expect(surfaceOf(handle).style.display).toBe("none");
        painter().onDraw();
        // Taking the thumb away leaves a surface whose glass has not landed yet.
        handle.update({ thumb: undefined });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
      });

      it("is hidden while the glass is drawn: a surface is all in the canvas", () => {
        const handle = create({ surface });
        expect(surfaceOf(handle).style.display).toBe("none");
        // The canvas is there, before the element as ever.
        expect(Array.from(handle.element.children, (child) => child.tagName)).toEqual(["CANVAS", "DIV"]);
        expect(handle.refracting).toBe(true);
      });

      it("is shown again when the surface is taken away, and hidden when one is given", () => {
        const handle = create({ surface });
        handle.update({ surface: undefined });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        expect(lastWebgl().surface).toBeUndefined();
        // Back to a lens: a new draw, of the same scene.
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");

        handle.update({ surface });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(lastWebgl().surface).toBe(surface);
        expect(webglPaints()).toHaveLength(3);
      });

      it.each([
        ["disabled", { disabled: true }],
        ["with no source width", { sourceWidth: 0 }],
        ["with no source height", { sourceHeight: 0 }],
      ])("is shown %s: no glass can be drawn, so it stands in, with the node's tint", (_name, options) => {
        const handle = create({ surface, tint: "aqua", ...options });
        expect(surfaceOf(handle).style.display).toBe("");
        expect(background(handle)).toBe(resolveGlassTint("aqua").background);
        expect(canvasOf(handle)).toBeNull();
        expect(handle.refracting).toBe(false);
        expect(webglPaints()).toHaveLength(0);
        expect(cpuPaints()).toHaveLength(0);
      });

      it("follows disabled: shown while the node is off, hidden again once it draws", () => {
        const handle = create({ surface });

        handle.update({ disabled: true });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        expect(canvasOf(handle)).toBeNull();

        // Still off: a new light changes nothing.
        handle.update({ surface: lit(1) });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        expect(webglPaints()).toHaveLength(1);

        handle.update({ disabled: false });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(canvasOf(handle)).not.toBeNull();
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toEqual(lit(1));
      });

      it("follows the source's size: shown while there is nothing to draw from", () => {
        const handle = create({ surface, sourceWidth: 0 });
        expect(surfaceOf(handle).style.display).toBe("");

        handle.update({ sourceWidth: 240 });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(webglPaints()).toHaveLength(1);

        handle.update({ sourceHeight: 0 });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        expect(handle.refracting).toBe(false);
      });

      it("is shown under reduced transparency, with the more opaque fill", () => {
        reduced = true;
        const handle = create({ surface, tint: "aqua" });
        expect(surfaceOf(handle).style.display).toBe("");
        expect(background(handle)).toBe(withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background);
        expect(handle.refracting).toBe(false);
        expect(webglPaints()).toHaveLength(0);
      });

      it("follows the transparency setting when it changes", () => {
        const handle = create({ surface, tint: "aqua" });
        expect(surfaceOf(handle).style.display).toBe("none");

        transparencyListeners[0]({ matches: true } as MediaQueryListEvent);
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
        expect(background(handle)).toBe(withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background);
        expect(canvasOf(handle)).toBeNull();

        transparencyListeners[0]({ matches: false } as MediaQueryListEvent);
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(background(handle)).toBe(resolveGlassTint("aqua").background);
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toBe(surface);
      });

      it("stays hidden under reduced transparency when the node is told not to mind it", () => {
        reduced = true;
        const handle = create({ surface, respectReducedTransparency: false });
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(handle.refracting).toBe(true);
        expect(lastWebgl().surface).toBe(surface);
      });

      it("writes its display only when it changes", () => {
        const handle = create({ surface });
        const setProperty = vi.spyOn(surfaceOf(handle).style, "setProperty");

        handle.update({ surface: lit(0.5) });
        flushFrame();
        expect(setProperty).not.toHaveBeenCalled();

        handle.update({ disabled: true });
        flushFrame();
        expect(setProperty.mock.calls).toEqual([["display", ""]]);
      });
    });

    describe("with a thumb", () => {
      it("is ignored: the thumb is what is drawn", () => {
        const handle = create({ thumb, surface });
        expect(webglPaints()).toHaveLength(1);
        expect(lastWebgl().thumb).toBe(thumb);
        expect(lastWebgl().surface).toBeUndefined();
        // The thumb's scene key, which does not follow the lens.
        expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("a change of the surface is no reason to draw", () => {
        const handle = create({ thumb, surface });
        handle.update({ surface: lit(1) });
        flushFrame();
        handle.update({ surface: undefined });
        flushFrame();
        expect(webglPaints()).toHaveLength(1);
      });

      it("the element stays hidden where nothing can be drawn: that is the thumb's rule", () => {
        const handle = create({ thumb, surface, disabled: true });
        expect(surfaceOf(handle).style.display).toBe("none");
        expect(canvasOf(handle)).toBeNull();
      });

      it("is drawn once the thumb is taken away, and gives way again when one comes back", () => {
        const handle = create({ thumb, surface });

        handle.update({ thumb: undefined });
        flushFrame();
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().thumb).toBeUndefined();
        expect(lastWebgl().surface).toBe(surface);
        expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");
        expect(surfaceOf(handle).style.display).toBe("none");

        handle.update({ thumb });
        flushFrame();
        expect(webglPaints()).toHaveLength(3);
        expect(lastWebgl().thumb).toBe(thumb);
        expect(lastWebgl().surface).toBeUndefined();
        expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");
      });

      it("once the thumb is gone the element follows the surface's rule: shown where nothing can be drawn", () => {
        const handle = create({ thumb, surface, disabled: true });
        handle.update({ thumb: undefined });
        flushFrame();
        expect(surfaceOf(handle).style.display).toBe("");
      });
    });

    describe("the quality governor", () => {
      it("keeps drawing at every quality level: the governor has nothing of a surface's to take", () => {
        const handle = create({
          surface,
          tint: "aqua",
          lens: { width: 320, height: 200, radius: 20, chroma: 0.6 },
        });
        const { mapSize } = lastWebgl().lens;
        for (const level of [1, 2, 3] as const) {
          setGlassQualityOverride(level);
          flushFrame();
          handle.update({ surface: lit(level / 4) });
          handle.flush();
          expect(canvasOf(handle)).not.toBeNull();
          expect(handle.refracting).toBe(true);
          expect(surfaceOf(handle).style.display).toBe("none");
          expect(lastWebgl().surface).toEqual(lit(level / 4));
          // Its lens is not stepped down either, nor its stand-in made more opaque.
          expect(lastWebgl().lens.mapSize).toBe(mapSize);
          expect(lastWebgl().lens.chroma).toBe(0.6);
          expect(background(handle)).toBe(resolveGlassTint("aqua").background);
        }
        // One draw at the start, and one for each new light: a change of level is no reason to draw.
        expect(webglPaints()).toHaveLength(4);
      });

      it("a surface made while the page is already at level 3 is drawn all the same", () => {
        setGlassQualityOverride(3);
        const handle = create({ surface });
        expect(handle.refracting).toBe(true);
        expect(webglPaints()).toHaveLength(1);
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("goes back to the page's quality level when the surface is taken away", () => {
        setGlassQualityOverride(3);
        const handle = create({ surface });
        handle.update({ surface: undefined });
        flushFrame();
        expect(handle.refracting).toBe(false);
        expect(surfaceOf(handle).style.display).toBe("");

        handle.update({ surface });
        flushFrame();
        expect(handle.refracting).toBe(true);
        expect(surfaceOf(handle).style.display).toBe("none");
      });

      it("the lens that takes its place is stepped down as the level says", () => {
        setGlassQualityOverride(2);
        const handle = create({ surface, lens: { width: 64, height: 40, radius: 20, chroma: 0.6 } });
        expect(lastWebgl().lens.chroma).toBe(0.6);

        handle.update({ surface: undefined });
        flushFrame();
        expect(lastWebgl().lens.chroma).toBe(0);
      });

      it("is drawn with adaptiveQuality off as with it on", () => {
        setGlassQualityOverride(3);
        const handle = create({ surface, adaptiveQuality: false });
        expect(handle.refracting).toBe(true);
        expect(lastWebgl().surface).toBe(surface);
      });
    });

    describe("its scene key", () => {
      it("keeps the lens position, unlike a thumb's: a source may read it while drawing", () => {
        create({ surface });
        expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");
      });

      it("follows the box as it moves", () => {
        const handle = create({ surface });
        const keys = new Set([lastWebgl().sceneKey]);
        for (const [lensX, lensY] of [
          [90, 20],
          [120.5, 20],
          [120.5, 23],
        ]) {
          handle.update({ lensX, lensY });
          flushFrame();
          expect(lastWebgl()).toMatchObject({ lensX, lensY, sceneKey: `v:1|${lensX},${lensY}|z:1` });
          keys.add(lastWebgl().sceneKey);
        }
        expect(keys.size).toBe(4);
        expect(webglPaints()).toHaveLength(4);
      });

      it("zoomed, still names the lens's corner, not its centre", () => {
        const handle = create({ surface, sourceZoom: 0.8 });
        expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:0.8");
        expect(lastWebgl().sourceZoom).toBe(0.8);

        // A box that grows about its centre has a new corner, and so a new key.
        handle.update({ lens: { width: 80, height: 48, radius: 24 }, lensX: 80, lensY: 16 });
        flushFrame();
        expect(lastWebgl().sceneKey).toBe("v:1|80,16|z:0.8");
      });

      it("does not change when only the box's size does", () => {
        const handle = create({ surface });
        handle.update({ lens: { width: 80, height: 48, radius: 24 } });
        flushFrame();
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().sceneKey).toBe("v:1|88,20|z:1");
      });

      it("follows the source's version and zoom", () => {
        const handle = create({ surface });
        handle.update({ sourceVersion: 2 });
        flushFrame();
        expect(lastWebgl().sceneKey).toBe("v:2|88,20|z:1");
        handle.update({ sourceZoom: 1.25 });
        flushFrame();
        expect(lastWebgl().sceneKey).toBe("v:2|88,20|z:1.25");
        handle.update({ sourceVersion: "b" });
        flushFrame();
        expect(lastWebgl().sceneKey).toBe("v:b|88,20|z:1.25");
      });

      it("is none without a source version, like any node", () => {
        create({ surface, sourceVersion: undefined });
        expect(lastWebgl().sceneKey).toBeUndefined();
      });
    });

    it("redraws when the surface's light, alpha, look or tint changes", () => {
      const handle = create({ surface });

      handle.update({ surface: lit(0.5) });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().surface?.light).toBe(0.5);

      handle.update({ surface: { ...lit(0.5), alpha: 0.5 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(3);
      expect(lastWebgl().surface?.alpha).toBe(0.5);

      const frosted = { ...surface.look, frost: 4 };
      handle.update({ surface: { ...lit(0.5), alpha: 0.5, look: frosted } });
      flushFrame();
      expect(webglPaints()).toHaveLength(4);
      expect(lastWebgl().surface?.look.frost).toBe(4);

      const tint = glassThumbTint("rose");
      handle.update({ surface: { ...lit(0.5), alpha: 0.5, look: frosted, tint } });
      flushFrame();
      expect(webglPaints()).toHaveLength(5);
      expect(lastWebgl().surface?.tint).toBe(tint);

      handle.update({ surface: { ...lit(0.5), alpha: 0.5, look: frosted, tint: glassThumbTint("aqua") } });
      flushFrame();
      expect(webglPaints()).toHaveLength(6);
    });

    it("does not redraw for a surface that says the same thing in a new object", () => {
      const handle = create({ surface });
      handle.update({ surface: { ...surface, look: { ...surface.look } } });
      flushFrame();
      handle.update({ surface: glassSurfaceDrawCopy(surface) });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("the node's own tint restyles the element and does not redraw: the surface's tint is its own", () => {
      const handle = create({ surface, tint: "aqua" });
      handle.update({ tint: "rose" });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
      expect(background(handle)).toBe(resolveGlassTint("rose").background);
    });

    it.each([
      ["wider", { width: 66.5, height: 40, radius: 20 }],
      ["taller", { width: 64, height: 41.25, radius: 20 }],
      ["rounder", { width: 64, height: 40, radius: 18 }],
    ])("redraws when the box grows %s, by the numbers it draws with", (_name, lens) => {
      const handle = create({ surface });

      handle.update({ lens });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().lens).toMatchObject(lens);

      // The same numbers again: nothing to draw.
      handle.update({ lens: { ...lens } });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
    });

    it("does not redraw when only the lens's optics change: a surface's are its look's", () => {
      const handle = create({ surface });
      handle.update({ lens: { width: 64, height: 40, radius: 20, scaleX: 70, blur: 3 } });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);
    });

    it("never quantizes the lens while the box grows: there is no map to save", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const handle = create({ surface });
      const before = getGlassPerfSnapshot().maps;

      for (const width of [70, 78, 83, 91]) {
        handle.update({ lens: { width, height: 40, radius: 20 } });
        flushFrame();
        vi.advanceTimersByTime(16);
        expect(lastWebgl().lens.width).toBe(width);
        expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
      }
      expect(webglPaints()).toHaveLength(5);
      // No hold, and no settle waiting to redraw.
      expect(getGlassPerfSnapshot().maps.transientHolds).toBe(before.transientHolds);
      expect(getGlassPerfSnapshot().maps.settleRebuilds).toBe(before.settleRebuilds);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      flushFrame();
      expect(webglPaints()).toHaveLength(5);
    });

    it("takes the draw to the CPU with the surface when the GPU cannot draw, and stays there", () => {
      const handle = create({ surface });
      painter().webglOk = false;
      handle.update({ surface: lit(1) });
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
      expect(cpuPaints()).toHaveLength(1);
      expect(cpuPaints()[0][0]).toBe(canvasOf(handle));
      expect(cpuPaints()[0][1].surface).toEqual(lit(1));
      expect(cpuPaints()[0][1].thumb).toBeUndefined();
      expect(cpuPaints()[0][1].sceneKey).toBe("v:1|88,20|z:1");
      expect(surfaceOf(handle).style.display).toBe("none");

      // No second CPU draw of the same thing, and the GPU is not tried again.
      painter().webglOk = true;
      handle.update({});
      flushFrame();
      expect(cpuPaints()).toHaveLength(1);
      handle.update({ surface: lit(0.5) });
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(cpuPaints()).toHaveLength(2);
      expect(cpuPaints()[1][1].surface).toEqual(lit(0.5));
    });

    it("redraws on the CPU with the surface when the compositor fails for good later on", () => {
      const handle = create({ surface });

      painter().onFallback();
      flushFrame();

      expect(cpuPaints()).toHaveLength(1);
      expect(cpuPaints()[0][1].surface).toBe(surface);
      expect(surfaceOf(handle).style.display).toBe("none");
    });

    it('draws on the CPU alone with renderer "canvas"', () => {
      create({ surface, renderer: "canvas" });
      expect(webglPaints()).toHaveLength(0);
      expect(cpuPaints()).toHaveLength(1);
      expect(cpuPaints()[0][1].surface).toBe(surface);
    });

    it("holds its draws while out of view, and makes one with the latest surface on the way back", () => {
      const handle = create({ surface });
      fakes.gates[0].set(false);

      handle.update({ surface: lit(0.5) });
      flushFrame();
      handle.update({ surface: lit(1) });
      flushFrame();
      expect(webglPaints()).toHaveLength(1);

      fakes.gates[0].set(true);
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().surface).toEqual(lit(1));
    });
  });

  describe("flush()", () => {
    it("draws at once what update() queued for the next frame, with the latest state", () => {
      const handle = create();
      handle.update({ lensX: 90 });
      handle.update({ lensX: 95, lensY: 22 });
      expect(webglPaints()).toHaveLength(1);

      handle.flush();

      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl()).toMatchObject({ lensX: 95, lensY: 22 });
    });

    it("leaves nothing for the frame that was asked for", () => {
      const handle = create();
      const waiting = glassTicker.size;
      handle.update({ lensX: 90 });
      expect(glassTicker.size).toBe(waiting + 1);
      handle.flush();
      // The draw it had asked the frame loop for is called off, not left to find nothing to do.
      expect(glassTicker.size).toBe(waiting);

      flushFrame();
      flushFrame();

      expect(webglPaints()).toHaveLength(2);
      expect(rafCallbacks).toHaveLength(0);
    });

    it("draws what invalidate() queued", () => {
      const handle = create();
      handle.invalidate();
      handle.flush();
      expect(webglPaints()).toHaveLength(2);
      // Once: the draw is no longer owed.
      handle.flush();
      flushFrame();
      expect(webglPaints()).toHaveLength(2);
    });

    it("does nothing when nothing is queued", () => {
      const handle = create();
      const lookups = fakes.engineLookups;

      handle.flush();
      handle.flush();

      expect(webglPaints()).toHaveLength(1);
      expect(rafCallbacks).toHaveLength(0);
      expect(fakes.engineLookups).toBe(lookups);
    });

    it("does not render when nothing is queued, even if a draw is owed", () => {
      const handle = create();
      fakes.gates[0].set(false);
      handle.update({ lensX: 90 });
      // Held: the node is out of view.
      flushFrame();
      // Back in view, but nobody told the node, so it has no frame queued.
      fakes.gates[0].active = true;

      handle.flush();
      expect(webglPaints()).toHaveLength(1);

      // The next thing that queues a draw brings it.
      handle.update({});
      handle.flush();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().lensX).toBe(90);
    });

    it("lets the next update queue a frame again", () => {
      const handle = create();
      handle.update({ lensX: 90 });
      handle.flush();
      flushFrame();

      handle.update({ lensX: 95 });
      expect(webglPaints()).toHaveLength(2);
      expect(rafCallbacks).toHaveLength(1);
      flushFrame();
      expect(webglPaints()).toHaveLength(3);
      expect(lastWebgl().lensX).toBe(95);
    });

    it("can be used every frame: update, flush, update, flush", () => {
      const thumb: GlassThumbLens = { kind: "slider", lift: 0, alpha: 1, look: glassThumbLook("slider") };
      const handle = create({ thumb });
      for (let frame = 1; frame <= 5; frame += 1) {
        handle.update({ lensX: 88 + frame, thumb: { ...thumb, lift: frame / 5 } });
        handle.flush();
        expect(webglPaints()).toHaveLength(1 + frame);
        expect(lastWebgl().lensX).toBe(88 + frame);
        expect(lastWebgl().thumb?.lift).toBe(frame / 5);
        // The scene is the same throughout.
        expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");
      }
      flushFrame();
      expect(webglPaints()).toHaveLength(6);
    });

    it("still skips a draw whose inputs did not change", () => {
      const handle = create();
      handle.update({ lensX: 88 });
      handle.flush();
      expect(webglPaints()).toHaveLength(1);
    });

    it("still holds the draw of a node that is out of view, and draws it on the way back", () => {
      const handle = create();
      fakes.gates[0].set(false);
      handle.update({ lensX: 90 });
      handle.flush();
      expect(webglPaints()).toHaveLength(1);

      fakes.gates[0].set(true);
      handle.flush();
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().lensX).toBe(90);
    });

    it("restyles the surface in the same call", () => {
      const handle = create();
      handle.update({ tint: "aqua", disabled: true });
      handle.flush();
      expect(surfaceOf(handle).style.getPropertyValue("--lg-glass-bg")).toBe(
        resolveGlassTint("aqua").background,
      );
      expect(canvasOf(handle)).toBeNull();
    });

    it("has nothing to do where there are no animation frames: updates draw as they come", () => {
      vi.stubGlobal("requestAnimationFrame", undefined);
      const handle = create();
      handle.update({ lensX: 90 });
      expect(webglPaints()).toHaveLength(2);
      handle.flush();
      expect(webglPaints()).toHaveLength(2);
    });

    it("does nothing after destroy, even with a draw that was queued", () => {
      const handle = create();
      handle.update({ lensX: 90 });
      handle.destroy();

      expect(() => handle.flush()).not.toThrow();
      flushFrame();

      expect(webglPaints()).toHaveLength(1);
      expect(painter().release).toHaveBeenCalledTimes(1);
      expect(rafCallbacks).toHaveLength(0);
    });

    it("draws on the CPU when the compositor has failed and its redraw is still queued", () => {
      const handle = create();
      painter().onFallback();
      expect(cpuPaints()).toHaveLength(0);
      handle.flush();
      expect(cpuPaints()).toHaveLength(1);
      flushFrame();
      expect(cpuPaints()).toHaveLength(1);
    });
  });
});

/** The same thumb, rebuilt from its JSON: equal in every number, shared in none. */
function glassThumbLensCopy(thumb: GlassThumbLens): GlassThumbLens {
  return JSON.parse(JSON.stringify(thumb)) as GlassThumbLens;
}

/** The same surface, rebuilt from its JSON: equal in every number, shared in none. */
function glassSurfaceDrawCopy(surface: GlassSurfaceDraw): GlassSurfaceDraw {
  return JSON.parse(JSON.stringify(surface)) as GlassSurfaceDraw;
}
