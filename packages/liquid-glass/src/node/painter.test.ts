import { beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { thumbViewport } from "../thumb/geometry";
import { glassThumbLook, type GlassThumbLens } from "../thumb/look";
import { createGlassNodePainter, type GlassNodePaint } from "./painter";

// The compositor and the two local renderers are replaced by recorders:
// these tests are about when the painter registers, releases and falls back.
const fakes = vi.hoisted(() => ({
  compositor: true,
  registers: true,
  instances: [] as Array<{
    target: { canvas: HTMLCanvasElement; onFallback?: () => void };
    update: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    accepts: boolean;
  }>,
  build: vi.fn(),
  buildResult: { input: { tag: "draw-input" }, cssWidth: 64, cssHeight: 40 } as unknown,
  cpu: vi.fn(),
  thumbCpu: vi.fn(),
  thumbCpuDraws: true,
}));

vi.mock("../render/compositor", () => ({
  getSharedGlassCompositor: () =>
    fakes.compositor
      ? {
          register: (target: { canvas: HTMLCanvasElement; onFallback?: () => void }) => {
            if (!fakes.registers) return null;
            const instance = {
              target,
              accepts: true,
              update: vi.fn(() => instance.accepts),
              destroy: vi.fn(),
            };
            fakes.instances.push(instance);
            return instance;
          },
        }
      : null,
}));
vi.mock("../render/webgl/local", () => ({
  buildLocalGlassDrawInput: (spec: unknown) => {
    fakes.build(spec);
    return fakes.buildResult;
  },
}));
vi.mock("../render/cpu/local-canvas", () => ({
  renderLocalGlassCanvas: (input: unknown) => fakes.cpu(input),
}));
vi.mock("../thumb/cpu", () => ({
  renderThumbCanvas: (input: unknown) => {
    fakes.thumbCpu(input);
    return fakes.thumbCpuDraws;
  },
}));

const engine = createTsLiquidGlassEngine();
const lens = normalizeLensParams({ width: 64, height: 40, radius: 20, mapSize: 32 });
const source = vi.fn();

function paintFor(overrides: Partial<GlassNodePaint> = {}): GlassNodePaint {
  return {
    engine,
    lens,
    mapLens: lens,
    sourceWidth: 240,
    sourceHeight: 80,
    lensX: 88,
    lensY: 20,
    source,
    sceneKey: "v:1|88,20|z:1",
    sourceZoom: 1,
    ...overrides,
  };
}

describe("createGlassNodePainter", () => {
  let canvas: HTMLCanvasElement;
  let onFallback: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    fakes.compositor = true;
    fakes.registers = true;
    fakes.instances.length = 0;
    fakes.build.mockClear();
    fakes.buildResult = { input: { tag: "draw-input" }, cssWidth: 64, cssHeight: 40 };
    fakes.cpu.mockClear();
    fakes.thumbCpu.mockClear();
    fakes.thumbCpuDraws = true;
    resetGlassPerfCounters();
    canvas = document.createElement("canvas");
    onFallback = vi.fn();
  });

  describe("paintWebgl", () => {
    it("registers the canvas on the shared compositor once, and queues each draw on it", () => {
      const painter = createGlassNodePainter({ onFallback });

      expect(painter.paintWebgl(canvas, paintFor())).toBe(true);
      expect(painter.paintWebgl(canvas, paintFor({ lensX: 90 }))).toBe(true);

      expect(fakes.instances).toHaveLength(1);
      expect(fakes.instances[0].target.canvas).toBe(canvas);
      expect(fakes.instances[0].update).toHaveBeenCalledTimes(2);
      expect(fakes.instances[0].update).toHaveBeenLastCalledWith({ tag: "draw-input" });
    });

    it("hands the compositor's permanent failure on to the caller", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());

      fakes.instances[0].target.onFallback?.();

      expect(onFallback).toHaveBeenCalledTimes(1);
    });

    it("builds the draw from the paint, into a scratch canvas it keeps for the node", () => {
      const painter = createGlassNodePainter({ onFallback });
      const paint = paintFor({ sourceZoom: 0.8 });

      painter.paintWebgl(canvas, paint);
      painter.paintWebgl(canvas, paint);

      const [first] = fakes.build.mock.calls[0];
      const [second] = fakes.build.mock.calls[1];
      expect(first).toEqual({
        sceneCanvas: expect.any(HTMLCanvasElement),
        engine,
        lens,
        mapLens: undefined,
        sourceWidth: 240,
        sourceHeight: 80,
        lensX: 88,
        lensY: 20,
        source,
        sceneKey: "v:1|88,20|z:1",
        sourceZoom: 0.8,
      });
      expect(first.sceneCanvas).not.toBe(canvas);
      // The same scratch canvas, so an unchanged scene is not redrawn.
      expect(second.sceneCanvas).toBe(first.sceneCanvas);
    });

    it("passes the map lens on only when it differs from the lens", () => {
      const painter = createGlassNodePainter({ onFallback });
      const mapLens = normalizeLensParams({ ...lens, width: 76 });

      painter.paintWebgl(canvas, paintFor({ mapLens }));

      expect(fakes.build.mock.lastCall![0].mapLens).toBe(mapLens);
    });

    it("sizes the canvas in CSS px to what was drawn", () => {
      const painter = createGlassNodePainter({ onFallback });
      fakes.buildResult = { input: {}, cssWidth: 71, cssHeight: 43 };

      painter.paintWebgl(canvas, paintFor());

      expect(canvas.style.width).toBe("71px");
      expect(canvas.style.height).toBe("43px");
    });

    it("is false without a compositor, and nothing is drawn or sized", () => {
      fakes.compositor = false;
      const painter = createGlassNodePainter({ onFallback });

      expect(painter.paintWebgl(canvas, paintFor())).toBe(false);

      expect(fakes.build).not.toHaveBeenCalled();
      expect(canvas.style.width).toBe("");
    });

    it("is false when the compositor will not register the canvas", () => {
      fakes.registers = false;
      const painter = createGlassNodePainter({ onFallback });

      expect(painter.paintWebgl(canvas, paintFor())).toBe(false);
      expect(fakes.build).not.toHaveBeenCalled();
    });

    it("is false when the scene cannot be built, and gives the registration up", () => {
      const painter = createGlassNodePainter({ onFallback });
      fakes.buildResult = null;

      expect(painter.paintWebgl(canvas, paintFor())).toBe(false);

      expect(fakes.instances[0].update).not.toHaveBeenCalled();
      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      expect(canvas.style.width).toBe("");
    });

    it("is false when the compositor refuses the draw, and gives the registration up", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());
      canvas.style.width = "";
      fakes.instances[0].accepts = false;

      expect(painter.paintWebgl(canvas, paintFor())).toBe(false);

      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      expect(canvas.style.width).toBe("");
      // A later try registers afresh.
      expect(painter.paintWebgl(canvas, paintFor())).toBe(true);
      expect(fakes.instances).toHaveLength(2);
    });

    it("moves its registration when the canvas is a new element", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());
      const next = document.createElement("canvas");

      painter.paintWebgl(next, paintFor());

      expect(fakes.instances).toHaveLength(2);
      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      expect(fakes.instances[1].target.canvas).toBe(next);
      expect(fakes.instances[1].destroy).not.toHaveBeenCalled();
      // A new scratch canvas with it.
      expect(fakes.build.mock.calls[1][0].sceneCanvas).not.toBe(fakes.build.mock.calls[0][0].sceneCanvas);
    });
  });

  describe("paintCpu", () => {
    it("draws on the canvas itself", () => {
      const painter = createGlassNodePainter({ onFallback });

      painter.paintCpu(canvas, paintFor({ sourceZoom: 0.8 }));

      expect(fakes.cpu).toHaveBeenCalledTimes(1);
      expect(fakes.cpu).toHaveBeenCalledWith({
        canvas,
        engine,
        lens,
        mapLens: undefined,
        sourceWidth: 240,
        sourceHeight: 80,
        lensX: 88,
        lensY: 20,
        source,
        sourceZoom: 0.8,
      });
      expect(fakes.instances).toHaveLength(0);
    });

    it("passes the map lens on only when it differs from the lens", () => {
      const painter = createGlassNodePainter({ onFallback });
      const mapLens = normalizeLensParams({ ...lens, width: 76 });

      painter.paintCpu(canvas, paintFor({ mapLens }));

      expect(fakes.cpu.mock.lastCall![0].mapLens).toBe(mapLens);
    });

    it("gives up a registration left over from the GPU path", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());

      painter.paintCpu(canvas, paintFor());

      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      // Once.
      painter.paintCpu(canvas, paintFor());
      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe("release", () => {
    it("gives the registration up, once", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());

      painter.release();
      painter.release();

      expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
    });

    it("does nothing before any draw", () => {
      expect(() => createGlassNodePainter({ onFallback }).release()).not.toThrow();
    });

    it("leaves the painter usable", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());
      painter.release();

      expect(painter.paintWebgl(canvas, paintFor())).toBe(true);
      expect(fakes.instances).toHaveLength(2);
    });
  });

  describe("a thumb", () => {
    const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
    /** The lifted lens of a switch, 50 x 33 at (35.3, 23.5) in a 120 x 80 scene. */
    const thumbLens = normalizeLensParams({ width: 50, height: 33, radius: 16.5 });
    const thumbPaint = (overrides: Partial<GlassNodePaint> = {}) =>
      paintFor({
        lens: thumbLens,
        mapLens: thumbLens,
        sourceWidth: 120,
        sourceHeight: 80,
        lensX: 35.3,
        lensY: 23.5,
        sceneKey: "v:1|0,0|z:1",
        thumb,
        ...overrides,
      });
    /** What the build says for that lens at 2x: where the canvas goes and what is drawn. */
    const thumbBuild = (pixelRatio = 2) => ({
      input: {
        tag: "thumb-draw",
        geometry: { left: 35.3, top: 23.5, width: 50, height: 33, radius: 16.5 },
        pixelRatio,
      },
      cssWidth: 84.5,
      cssHeight: 67,
      cssLeft: -17.3,
      cssTop: -17,
    });
    /** A canvas whose style reads a radius of 0 back with its unit, as browsers do (jsdom does not). */
    const browserCanvas = () => {
      const element = document.createElement("canvas");
      let radius = "";
      Object.defineProperty(element.style, "borderRadius", {
        configurable: true,
        get: () => radius,
        set: (value: string) => {
          radius = value === "0" ? "0px" : value;
        },
      });
      return element;
    };

    beforeEach(() => {
      fakes.buildResult = thumbBuild();
    });

    describe("paintWebgl", () => {
      it("hands the thumb on to the build, and queues the draw it gets back", () => {
        const painter = createGlassNodePainter({ onFallback });

        expect(painter.paintWebgl(canvas, thumbPaint())).toBe(true);

        const [spec] = fakes.build.mock.calls[0];
        expect(spec).toEqual({
          sceneCanvas: expect.any(HTMLCanvasElement),
          engine,
          lens: thumbLens,
          mapLens: undefined,
          sourceWidth: 120,
          sourceHeight: 80,
          lensX: 35.3,
          lensY: 23.5,
          source,
          sceneKey: "v:1|0,0|z:1",
          sourceZoom: 1,
          thumb,
        });
        expect(spec.thumb).toBe(thumb);
        expect(fakes.instances[0].update).toHaveBeenCalledWith(thumbBuild().input);
      });

      it("a lens draw hands no thumb on", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, paintFor());
        expect(fakes.build.mock.calls[0][0].thumb).toBeUndefined();
      });

      it("sizes the canvas to the draw and places it where the draw starts, past the lens, with square corners", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintWebgl(canvas, thumbPaint());

        expect(canvas.style.width).toBe("84.5px");
        expect(canvas.style.height).toBe("67px");
        expect(canvas.style.left).toBe("-17.3px");
        expect(canvas.style.top).toBe("-17px");
        // The hairline and the shadow lie outside the lens: nothing may clip them to its corners.
        expect(canvas.style.borderRadius).toBe("0");
      });

      it("follows the draw from frame to frame", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, thumbPaint());
        fakes.buildResult = { ...thumbBuild(), cssWidth: 90, cssHeight: 70, cssLeft: -20, cssTop: -18.5 };

        painter.paintWebgl(canvas, thumbPaint());

        expect(canvas.style.width).toBe("90px");
        expect(canvas.style.height).toBe("70px");
        expect(canvas.style.left).toBe("-20px");
        expect(canvas.style.top).toBe("-18.5px");
        expect(fakes.instances).toHaveLength(1);
      });

      it("a lens draw leaves the canvas where the stylesheet puts it", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = { input: {}, cssWidth: 64, cssHeight: 40, cssLeft: 0, cssTop: 0 };
        canvas.style.borderRadius = "4px";
        canvas.style.left = "3px";

        painter.paintWebgl(canvas, paintFor());

        expect(canvas.style.top).toBe("");
        // Nor does it take away a placement that is not its own.
        expect(canvas.style.left).toBe("3px");
        expect(canvas.style.borderRadius).toBe("4px");
      });

      it.each([
        ["jsdom's", () => document.createElement("canvas")],
        ["a browser's", browserCanvas],
      ])("clears the placement when the canvas goes back to drawing a lens (%s style)", (_name, make) => {
        const element = make();
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(element, thumbPaint());
        expect(element.style.left).toBe("-17.3px");

        fakes.buildResult = { input: {}, cssWidth: 64, cssHeight: 40, cssLeft: 0, cssTop: 0 };
        painter.paintWebgl(element, paintFor());

        expect(element.style.left).toBe("");
        expect(element.style.top).toBe("");
        expect(element.style.borderRadius).toBe("");
        expect(element.style.width).toBe("64px");
        expect(element.style.height).toBe("40px");

        // And places it again for the next thumb.
        fakes.buildResult = thumbBuild();
        painter.paintWebgl(element, thumbPaint());
        expect(element.style.left).toBe("-17.3px");
        expect(element.style.top).toBe("-17px");
      });

      it("places nothing when the compositor refuses the draw", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, thumbPaint());
        canvas.style.left = "";
        canvas.style.top = "";
        fakes.instances[0].accepts = false;

        expect(painter.paintWebgl(canvas, thumbPaint())).toBe(false);

        expect(canvas.style.left).toBe("");
        expect(canvas.style.top).toBe("");
      });
    });

    describe("paintCpu", () => {
      it("builds the same scene into a scratch canvas of its own, and shades the thumb from it", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintCpu(canvas, thumbPaint({ sourceZoom: 0.9 }));

        expect(fakes.build).toHaveBeenCalledTimes(1);
        const [spec] = fakes.build.mock.calls[0];
        expect(spec).toEqual({
          sceneCanvas: expect.any(HTMLCanvasElement),
          lens: thumbLens,
          sourceWidth: 120,
          sourceHeight: 80,
          lensX: 35.3,
          lensY: 23.5,
          source,
          sceneKey: "v:1|0,0|z:1",
          sourceZoom: 0.9,
          thumb,
        });
        expect(spec.sceneCanvas).not.toBe(canvas);
        // No engine: a thumb has no displacement map.
        expect("engine" in spec).toBe(false);
        expect("mapLens" in spec).toBe(false);

        expect(fakes.thumbCpu).toHaveBeenCalledTimes(1);
        expect(fakes.thumbCpu).toHaveBeenCalledWith({
          canvas,
          scene: spec.sceneCanvas,
          sceneWidth: 120,
          sceneHeight: 80,
          // The lens box as its centre and half size.
          shape: { cx: 60.3, cy: 40, hx: 25, hy: 16.5, radius: 16.5 },
          lens: thumb,
          viewport: thumbViewport({ left: 35.3, top: 23.5, width: 50, height: 33 }, thumb.look, 2),
          // What the look's blur is measured against.
          pixelRatio: 2,
        });
        expect(fakes.thumbCpu.mock.calls[0][0].lens).toBe(thumb);
        // The lens renderer is not used, nor the compositor.
        expect(fakes.cpu).not.toHaveBeenCalled();
        expect(fakes.instances).toHaveLength(0);
      });

      it("snaps the viewport at the pixel ratio the scene was built at, 1 when the build names none", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = thumbBuild(3);
        painter.paintCpu(canvas, thumbPaint());
        const { geometry } = thumbBuild().input;
        fakes.buildResult = { ...thumbBuild(), input: { geometry } };
        painter.paintCpu(canvas, thumbPaint());

        const box = { left: 35.3, top: 23.5, width: 50, height: 33 };
        expect(fakes.thumbCpu.mock.calls[0][0].viewport).toEqual(thumbViewport(box, thumb.look, 3));
        expect(fakes.thumbCpu.mock.calls[1][0].viewport).toEqual(thumbViewport(box, thumb.look, 1));
        expect(fakes.thumbCpu.mock.calls[0][0].viewport.pixelWidth).not.toBe(
          fakes.thumbCpu.mock.calls[1][0].viewport.pixelWidth,
        );
      });

      it("takes the shape from the geometry the build drew with", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = {
          ...thumbBuild(),
          input: { geometry: { left: 10, top: 20, width: 40, height: 30, radius: 7 }, pixelRatio: 1 },
        };
        painter.paintCpu(canvas, thumbPaint());
        expect(fakes.thumbCpu.mock.calls[0][0].shape).toEqual({ cx: 30, cy: 35, hx: 20, hy: 15, radius: 7 });
      });

      it("places the canvas like the GPU path does, and counts the draw", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintCpu(canvas, thumbPaint());

        expect(canvas.style.width).toBe("84.5px");
        expect(canvas.style.height).toBe("67px");
        expect(canvas.style.left).toBe("-17.3px");
        expect(canvas.style.top).toBe("-17px");
        expect(canvas.style.borderRadius).toBe("0");
        expect(getGlassPerfSnapshot().draws).toEqual({ svg: 0, canvas: 1, webgl: 0 });
      });

      it("keeps one scratch canvas for the node, so an unchanged scene is not redrawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(canvas, thumbPaint());
        painter.paintCpu(canvas, thumbPaint({ lensX: 50 }));
        expect(fakes.build.mock.calls[1][0].sceneCanvas).toBe(fakes.build.mock.calls[0][0].sceneCanvas);
        // Each painter has its own.
        const other = createGlassNodePainter({ onFallback });
        other.paintCpu(canvas, thumbPaint());
        expect(fakes.build.mock.calls[2][0].sceneCanvas).not.toBe(fakes.build.mock.calls[0][0].sceneCanvas);
      });

      it("does not use the GPU path's scratch canvas", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, thumbPaint());
        painter.paintCpu(canvas, thumbPaint());
        expect(fakes.build.mock.calls[1][0].sceneCanvas).not.toBe(fakes.build.mock.calls[0][0].sceneCanvas);
      });

      it("draws, places and counts nothing when the scene cannot be built", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = null;

        expect(() => painter.paintCpu(canvas, thumbPaint())).not.toThrow();

        expect(fakes.thumbCpu).not.toHaveBeenCalled();
        expect(fakes.cpu).not.toHaveBeenCalled();
        expect(canvas.style.width).toBe("");
        expect(canvas.style.left).toBe("");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(0);
      });

      it("places and counts nothing when the thumb could not be drawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.thumbCpuDraws = false;

        painter.paintCpu(canvas, thumbPaint());

        expect(fakes.thumbCpu).toHaveBeenCalledTimes(1);
        expect(canvas.style.width).toBe("");
        expect(canvas.style.left).toBe("");
        expect(canvas.style.borderRadius).toBe("");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(0);
      });

      it("gives up a registration left over from the GPU path", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, thumbPaint());

        painter.paintCpu(canvas, thumbPaint());

        expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      });

      it.each([
        ["jsdom's", () => document.createElement("canvas")],
        ["a browser's", browserCanvas],
      ])("clears the placement when the canvas goes back to drawing a lens (%s style)", (_name, make) => {
        const element = make();
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(element, thumbPaint());
        expect(element.style.left).toBe("-17.3px");

        painter.paintCpu(element, paintFor());

        expect(fakes.cpu).toHaveBeenCalledTimes(1);
        expect(fakes.cpu.mock.calls[0][0].canvas).toBe(element);
        expect(element.style.left).toBe("");
        expect(element.style.top).toBe("");
        expect(element.style.borderRadius).toBe("");
      });

      it("a lens draw on the CPU leaves a canvas no thumb placed alone", () => {
        const painter = createGlassNodePainter({ onFallback });
        canvas.style.left = "3px";
        canvas.style.borderRadius = "0";
        painter.paintCpu(canvas, paintFor());
        expect(canvas.style.left).toBe("3px");
        expect(canvas.style.borderRadius).toBe("0");
        expect(fakes.build).not.toHaveBeenCalled();
        expect(fakes.thumbCpu).not.toHaveBeenCalled();
      });
    });
  });
});
