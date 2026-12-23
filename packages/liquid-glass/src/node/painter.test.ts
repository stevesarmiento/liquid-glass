import { beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { surfaceViewport } from "../surface/geometry";
import { glassSurfaceLook, type GlassSurfaceDraw } from "../surface/look";
import { thumbViewport } from "../thumb/geometry";
import { glassThumbLook, type GlassThumbLens } from "../thumb/look";
import { createGlassNodePainter, type GlassNodePaint } from "./painter";

// The compositor and the two local renderers are replaced by recorders:
// these tests are about when the painter registers, releases and falls back.
const fakes = vi.hoisted(() => ({
  compositor: true,
  registers: true,
  instances: [] as Array<{
    target: { canvas: HTMLCanvasElement; onFallback?: () => void; onDraw?: () => void };
    update: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    accepts: boolean;
  }>,
  build: vi.fn(),
  buildResult: { input: { tag: "draw-input" }, cssWidth: 64, cssHeight: 40 } as unknown,
  cpu: vi.fn(),
  thumbCpu: vi.fn(),
  thumbCpuDraws: true,
  surfaceCpu: vi.fn(),
  surfaceCpuDraws: true,
}));

vi.mock("../render/compositor", () => ({
  getSharedGlassCompositor: () =>
    fakes.compositor
      ? {
          register: (target: { canvas: HTMLCanvasElement; onFallback?: () => void; onDraw?: () => void }) => {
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
vi.mock("../surface/cpu", () => ({
  renderSurfaceCanvas: (input: unknown) => {
    fakes.surfaceCpu(input);
    return fakes.surfaceCpuDraws;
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
    fakes.surfaceCpu.mockClear();
    fakes.surfaceCpuDraws = true;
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

    it("says when the compositor has copied glass into the canvas, each time, and not before", () => {
      const onDraw = vi.fn();
      const painter = createGlassNodePainter({ onFallback, onDraw });

      // Queued: a draw whose program is still building lands frames later.
      expect(painter.paintWebgl(canvas, paintFor())).toBe(true);
      expect(onDraw).not.toHaveBeenCalled();

      fakes.instances[0].target.onDraw?.();
      fakes.instances[0].target.onDraw?.();
      expect(onDraw).toHaveBeenCalledTimes(2);
      expect(onFallback).not.toHaveBeenCalled();
    });

    it("needs no one to tell: a painter made without onDraw takes the compositor's word and drops it", () => {
      const painter = createGlassNodePainter({ onFallback });
      painter.paintWebgl(canvas, paintFor());

      expect(() => fakes.instances[0].target.onDraw?.()).not.toThrow();
      expect(() => painter.paintCpu(canvas, paintFor())).not.toThrow();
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
    it("says glass is in the canvas before it returns", () => {
      const onDraw = vi.fn();
      const painter = createGlassNodePainter({ onFallback, onDraw });

      painter.paintCpu(canvas, paintFor());
      expect(onDraw).toHaveBeenCalledTimes(1);
      painter.paintCpu(canvas, paintFor({ lensX: 3 }));
      expect(onDraw).toHaveBeenCalledTimes(2);
    });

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

      it("says the thumb's glass is in the canvas once it is drawn, and nothing when it could not be", () => {
        const onDraw = vi.fn();
        const painter = createGlassNodePainter({ onFallback, onDraw });

        painter.paintCpu(canvas, thumbPaint());
        expect(onDraw).toHaveBeenCalledTimes(1);

        fakes.thumbCpuDraws = false;
        painter.paintCpu(canvas, thumbPaint());
        expect(onDraw).toHaveBeenCalledTimes(1);

        // Nor when there was no scene to build it from.
        fakes.thumbCpuDraws = true;
        fakes.buildResult = null;
        painter.paintCpu(canvas, thumbPaint());
        expect(onDraw).toHaveBeenCalledTimes(1);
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

  describe("a surface", () => {
    const surface: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 120, height: 44 }), light: 0.25 };
    /** A button, 120 x 44 at (60.3, 38.5) in a 240 x 120 scene. */
    const surfaceLens = normalizeLensParams({ width: 120, height: 44, radius: 22 });
    const surfacePaint = (overrides: Partial<GlassNodePaint> = {}) =>
      paintFor({
        lens: surfaceLens,
        mapLens: surfaceLens,
        sourceWidth: 240,
        sourceHeight: 120,
        lensX: 60.3,
        lensY: 38.5,
        sceneKey: "v:1|60.3,38.5|z:1",
        surface,
        ...overrides,
      });
    /** What the build says for that box at 2x: where the canvas goes and what is drawn. */
    const surfaceBuild = (pixelRatio = 2) => ({
      input: {
        tag: "surface-draw",
        geometry: { left: 60.3, top: 38.5, width: 120, height: 44, radius: 22 },
        pixelRatio,
      },
      cssWidth: 146.5,
      cssHeight: 70,
      cssLeft: -13.3,
      cssTop: -13,
    });
    /** The lens draw of the same node: on the box. */
    const lensBuild = () => ({ input: {}, cssWidth: 120, cssHeight: 44, cssLeft: 0, cssTop: 0 });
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
    const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };

    beforeEach(() => {
      fakes.buildResult = surfaceBuild();
    });

    describe("paintWebgl", () => {
      it("hands the surface on to the build, and queues the draw it gets back", () => {
        const painter = createGlassNodePainter({ onFallback });

        expect(painter.paintWebgl(canvas, surfacePaint())).toBe(true);

        const [spec] = fakes.build.mock.calls[0];
        expect(spec).toEqual({
          sceneCanvas: expect.any(HTMLCanvasElement),
          engine,
          lens: surfaceLens,
          mapLens: undefined,
          sourceWidth: 240,
          sourceHeight: 120,
          lensX: 60.3,
          lensY: 38.5,
          source,
          sceneKey: "v:1|60.3,38.5|z:1",
          sourceZoom: 1,
          surface,
        });
        expect(spec.surface).toBe(surface);
        expect(spec.thumb).toBeUndefined();
        expect(spec.sceneCanvas).not.toBe(canvas);
        expect(fakes.instances[0].update).toHaveBeenCalledTimes(1);
        expect(fakes.instances[0].update).toHaveBeenCalledWith(surfaceBuild().input);
      });

      it("a lens draw hands no surface on", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, paintFor());
        expect(fakes.build.mock.calls[0][0].surface).toBeUndefined();
      });

      it("a thumb draw hands no surface on, and a surface draw no thumb", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, paintFor({ thumb }));
        painter.paintWebgl(canvas, surfacePaint());
        expect(fakes.build.mock.calls[0][0].thumb).toBe(thumb);
        expect(fakes.build.mock.calls[0][0].surface).toBeUndefined();
        expect(fakes.build.mock.calls[1][0].surface).toBe(surface);
        expect(fakes.build.mock.calls[1][0].thumb).toBeUndefined();
      });

      it("hands a thumb given with it on too: the build draws the thumb, and the canvas is placed for it", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = { ...surfaceBuild(), cssWidth: 84.5, cssHeight: 67, cssLeft: -17.3, cssTop: -17 };

        expect(painter.paintWebgl(canvas, surfacePaint({ thumb }))).toBe(true);

        expect(fakes.build.mock.calls[0][0].thumb).toBe(thumb);
        expect(fakes.build.mock.calls[0][0].surface).toBe(surface);
        expect(canvas.style.left).toBe("-17.3px");
        expect(canvas.style.top).toBe("-17px");
        expect(canvas.style.borderRadius).toBe("0");
      });

      it("sizes the canvas to the draw and places it where the draw starts, past the box, with square corners", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintWebgl(canvas, surfacePaint());

        expect(canvas.style.width).toBe("146.5px");
        expect(canvas.style.height).toBe("70px");
        expect(canvas.style.left).toBe("-13.3px");
        expect(canvas.style.top).toBe("-13px");
        // The hairline and the shadow lie outside the box: nothing may clip them to its corners.
        expect(canvas.style.borderRadius).toBe("0");
      });

      it("follows the draw from frame to frame", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());
        fakes.buildResult = { ...surfaceBuild(), cssWidth: 150, cssHeight: 72, cssLeft: -15, cssTop: -14.5 };

        painter.paintWebgl(canvas, surfacePaint());

        expect(canvas.style.width).toBe("150px");
        expect(canvas.style.height).toBe("72px");
        expect(canvas.style.left).toBe("-15px");
        expect(canvas.style.top).toBe("-14.5px");
        expect(fakes.instances).toHaveLength(1);
      });

      it("keeps one scratch canvas for the node, so an unchanged scene is not redrawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());
        painter.paintWebgl(canvas, surfacePaint({ surface: { ...surface, light: 1 } }));
        expect(fakes.build.mock.calls[1][0].sceneCanvas).toBe(fakes.build.mock.calls[0][0].sceneCanvas);
        expect(fakes.build.mock.calls[1][0].surface.light).toBe(1);
      });

      it.each([
        ["jsdom's", () => document.createElement("canvas")],
        ["a browser's", browserCanvas],
      ])("clears the placement when the canvas goes back to drawing a lens (%s style)", (_name, make) => {
        const element = make();
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(element, surfacePaint());
        expect(element.style.left).toBe("-13.3px");

        fakes.buildResult = lensBuild();
        painter.paintWebgl(element, paintFor());

        expect(element.style.left).toBe("");
        expect(element.style.top).toBe("");
        expect(element.style.borderRadius).toBe("");
        expect(element.style.width).toBe("120px");
        expect(element.style.height).toBe("44px");

        // And places it again for the next surface.
        fakes.buildResult = surfaceBuild();
        painter.paintWebgl(element, surfacePaint());
        expect(element.style.left).toBe("-13.3px");
        expect(element.style.top).toBe("-13px");
        expect(["0", "0px"]).toContain(element.style.borderRadius);
      });

      it("places nothing when the compositor refuses the draw", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());
        canvas.style.left = "";
        canvas.style.top = "";
        fakes.instances[0].accepts = false;

        expect(painter.paintWebgl(canvas, surfacePaint())).toBe(false);

        expect(canvas.style.left).toBe("");
        expect(canvas.style.top).toBe("");
        expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
      });

      it("is false when the scene cannot be built, and nothing is placed", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = null;

        expect(painter.paintWebgl(canvas, surfacePaint())).toBe(false);

        expect(fakes.instances[0].update).not.toHaveBeenCalled();
        expect(canvas.style.width).toBe("");
        expect(canvas.style.left).toBe("");
        expect(canvas.style.borderRadius).toBe("");
      });
    });

    describe("paintCpu", () => {
      const box = { left: 60.3, top: 38.5, width: 120, height: 44 };

      it("builds the same scene into a scratch canvas of its own, and shades the surface from it", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintCpu(canvas, surfacePaint({ sourceZoom: 0.9 }));

        expect(fakes.build).toHaveBeenCalledTimes(1);
        const [spec] = fakes.build.mock.calls[0];
        expect(spec).toEqual({
          sceneCanvas: expect.any(HTMLCanvasElement),
          lens: surfaceLens,
          sourceWidth: 240,
          sourceHeight: 120,
          lensX: 60.3,
          lensY: 38.5,
          source,
          sceneKey: "v:1|60.3,38.5|z:1",
          sourceZoom: 0.9,
          surface,
        });
        expect(spec.surface).toBe(surface);
        expect(spec.thumb).toBeUndefined();
        expect(spec.sceneCanvas).not.toBe(canvas);
        // No engine: a surface has no displacement map.
        expect("engine" in spec).toBe(false);
        expect("mapLens" in spec).toBe(false);

        expect(fakes.surfaceCpu).toHaveBeenCalledTimes(1);
        expect(fakes.surfaceCpu).toHaveBeenCalledWith({
          canvas,
          scene: spec.sceneCanvas,
          sceneWidth: 240,
          sceneHeight: 120,
          // The box as its centre and half size.
          shape: { cx: 60.3 + 60, cy: 60.5, hx: 60, hy: 22, radius: 22 },
          surface,
          viewport: surfaceViewport(box, surface.look, 2),
          // What the look's frost is measured against.
          pixelRatio: 2,
        });
        const [input] = fakes.surfaceCpu.mock.calls[0];
        expect(input.surface).toBe(surface);
        expect(input.scene).toBe(spec.sceneCanvas);
        // A surface draw is not told of a thumb's lens.
        expect("lens" in input).toBe(false);
        // Neither the thumb's renderer is used, nor the lens's, nor the compositor.
        expect(fakes.thumbCpu).not.toHaveBeenCalled();
        expect(fakes.cpu).not.toHaveBeenCalled();
        expect(fakes.instances).toHaveLength(0);
      });

      it("draws over the surface's own viewport: the box and the look's bleed, not a thumb's", () => {
        const painter = createGlassNodePainter({ onFallback });
        // A deeper shadow reaches further: the viewport follows the look.
        const floating: GlassSurfaceDraw = {
          look: glassSurfaceLook({ width: 120, height: 44, floating: true }),
        };

        painter.paintCpu(canvas, surfacePaint());
        painter.paintCpu(canvas, surfacePaint({ surface: floating }));

        const resting = fakes.surfaceCpu.mock.calls[0][0].viewport;
        const lifted = fakes.surfaceCpu.mock.calls[1][0].viewport;
        // 13 px of bleed at 2x, snapped outward to device pixels.
        expect(resting).toEqual({
          left: 47,
          top: 25.5,
          width: 146.5,
          height: 70,
          pixelWidth: 293,
          pixelHeight: 140,
        });
        expect(lifted).toEqual(surfaceViewport(box, floating.look, 2));
        expect(lifted.width).toBeGreaterThan(resting.width);
        expect(lifted.left).toBeLessThan(resting.left);
      });

      it("snaps the viewport at the pixel ratio the scene was built at, 1 when the build names none", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = surfaceBuild(3);
        painter.paintCpu(canvas, surfacePaint());
        const { geometry } = surfaceBuild().input;
        fakes.buildResult = { ...surfaceBuild(), input: { geometry } };
        painter.paintCpu(canvas, surfacePaint());

        const [atThree] = fakes.surfaceCpu.mock.calls[0];
        const [atOne] = fakes.surfaceCpu.mock.calls[1];
        expect(atThree.viewport).toEqual(surfaceViewport(box, surface.look, 3));
        expect(atThree.pixelRatio).toBe(3);
        expect(atOne.viewport).toEqual(surfaceViewport(box, surface.look, 1));
        expect(atOne.pixelRatio).toBe(1);
        expect(atThree.viewport.pixelWidth).not.toBe(atOne.viewport.pixelWidth);
      });

      it("takes the shape from the geometry the build drew with", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = {
          ...surfaceBuild(),
          input: { geometry: { left: 10, top: 20, width: 40, height: 30, radius: 7 }, pixelRatio: 1 },
        };
        painter.paintCpu(canvas, surfacePaint());
        const [input] = fakes.surfaceCpu.mock.calls[0];
        expect(input.shape).toEqual({ cx: 30, cy: 35, hx: 20, hy: 15, radius: 7 });
        expect(input.viewport).toEqual(
          surfaceViewport({ left: 10, top: 20, width: 40, height: 30 }, surface.look, 1),
        );
        // The scene's size is the paint's, not the box's.
        expect(input.sceneWidth).toBe(240);
        expect(input.sceneHeight).toBe(120);
      });

      it("places the canvas like the GPU path does, and counts the draw", () => {
        const painter = createGlassNodePainter({ onFallback });

        painter.paintCpu(canvas, surfacePaint());

        expect(canvas.style.width).toBe("146.5px");
        expect(canvas.style.height).toBe("70px");
        expect(canvas.style.left).toBe("-13.3px");
        expect(canvas.style.top).toBe("-13px");
        expect(canvas.style.borderRadius).toBe("0");
        expect(getGlassPerfSnapshot().draws).toEqual({ svg: 0, canvas: 1, webgl: 0 });

        // Once per draw.
        painter.paintCpu(canvas, surfacePaint());
        expect(getGlassPerfSnapshot().draws.canvas).toBe(2);
      });

      it("keeps one scratch canvas for the node, so an unchanged scene is not redrawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(canvas, surfacePaint());
        painter.paintCpu(canvas, surfacePaint({ lensX: 50 }));
        expect(fakes.build.mock.calls[1][0].sceneCanvas).toBe(fakes.build.mock.calls[0][0].sceneCanvas);
        expect(fakes.surfaceCpu.mock.calls[1][0].scene).toBe(fakes.surfaceCpu.mock.calls[0][0].scene);
        // Each painter has its own.
        const other = createGlassNodePainter({ onFallback });
        other.paintCpu(canvas, surfacePaint());
        expect(fakes.build.mock.calls[2][0].sceneCanvas).not.toBe(fakes.build.mock.calls[0][0].sceneCanvas);
      });

      it("does not use the GPU path's scratch canvas", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());
        painter.paintCpu(canvas, surfacePaint());
        expect(fakes.build.mock.calls[1][0].sceneCanvas).not.toBe(fakes.build.mock.calls[0][0].sceneCanvas);
      });

      it("draws, places and counts nothing when the scene cannot be built", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = null;

        expect(() => painter.paintCpu(canvas, surfacePaint())).not.toThrow();

        expect(fakes.surfaceCpu).not.toHaveBeenCalled();
        expect(fakes.thumbCpu).not.toHaveBeenCalled();
        expect(fakes.cpu).not.toHaveBeenCalled();
        expect(canvas.style.width).toBe("");
        expect(canvas.style.left).toBe("");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(0);
      });

      it("says the surface's glass is in the canvas once it is drawn, and nothing when it could not be", () => {
        const onDraw = vi.fn();
        const painter = createGlassNodePainter({ onFallback, onDraw });

        painter.paintCpu(canvas, surfacePaint());
        expect(onDraw).toHaveBeenCalledTimes(1);

        fakes.surfaceCpuDraws = false;
        painter.paintCpu(canvas, surfacePaint());
        expect(onDraw).toHaveBeenCalledTimes(1);

        // Nor when there was no scene to build it from.
        fakes.surfaceCpuDraws = true;
        fakes.buildResult = null;
        painter.paintCpu(canvas, surfacePaint());
        expect(onDraw).toHaveBeenCalledTimes(1);
      });

      it("places and counts nothing when the surface could not be drawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.surfaceCpuDraws = false;

        painter.paintCpu(canvas, surfacePaint());

        expect(fakes.surfaceCpu).toHaveBeenCalledTimes(1);
        expect(canvas.style.width).toBe("");
        expect(canvas.style.left).toBe("");
        expect(canvas.style.borderRadius).toBe("");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(0);
      });

      it("leaves a canvas placed by an earlier draw where it is when the surface could not be drawn", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(canvas, surfacePaint());
        fakes.surfaceCpuDraws = false;
        fakes.buildResult = { ...surfaceBuild(), cssWidth: 150, cssLeft: -15 };

        painter.paintCpu(canvas, surfacePaint());

        // The pixels of the last draw are still there, and so is their place.
        expect(canvas.style.width).toBe("146.5px");
        expect(canvas.style.left).toBe("-13.3px");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(1);
      });

      it("gives up a registration left over from the GPU path", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());

        painter.paintCpu(canvas, surfacePaint());

        expect(fakes.instances[0].destroy).toHaveBeenCalledTimes(1);
        expect(fakes.surfaceCpu).toHaveBeenCalledTimes(1);
      });

      it.each([
        ["jsdom's", () => document.createElement("canvas")],
        ["a browser's", browserCanvas],
      ])("clears the placement when the canvas goes back to drawing a lens (%s style)", (_name, make) => {
        const element = make();
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(element, surfacePaint());
        expect(element.style.left).toBe("-13.3px");

        painter.paintCpu(element, paintFor());

        expect(fakes.cpu).toHaveBeenCalledTimes(1);
        expect(fakes.cpu.mock.calls[0][0].canvas).toBe(element);
        expect(fakes.surfaceCpu).toHaveBeenCalledTimes(1);
        expect(element.style.left).toBe("");
        expect(element.style.top).toBe("");
        expect(element.style.borderRadius).toBe("");
      });

      it("a canvas placed on the GPU is put back by a lens draw on the CPU", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintWebgl(canvas, surfacePaint());
        expect(canvas.style.top).toBe("-13px");

        painter.paintCpu(canvas, paintFor());

        expect(canvas.style.left).toBe("");
        expect(canvas.style.top).toBe("");
        expect(canvas.style.borderRadius).toBe("");
      });

      it("draws the thumb, not the surface, when both are given", () => {
        const painter = createGlassNodePainter({ onFallback });
        fakes.buildResult = {
          input: { geometry: { left: 35.3, top: 23.5, width: 50, height: 33, radius: 16.5 }, pixelRatio: 2 },
          cssWidth: 84.5,
          cssHeight: 67,
          cssLeft: -17.3,
          cssTop: -17,
        };

        painter.paintCpu(canvas, surfacePaint({ thumb }));

        // The build is told of both: it draws the thumb too.
        expect(fakes.build.mock.calls[0][0].thumb).toBe(thumb);
        expect(fakes.build.mock.calls[0][0].surface).toBe(surface);
        expect(fakes.surfaceCpu).not.toHaveBeenCalled();
        expect(fakes.thumbCpu).toHaveBeenCalledTimes(1);
        const [input] = fakes.thumbCpu.mock.calls[0];
        expect(input.lens).toBe(thumb);
        expect("surface" in input).toBe(false);
        expect(input.viewport).toEqual(
          thumbViewport({ left: 35.3, top: 23.5, width: 50, height: 33 }, thumb.look, 2),
        );
        expect(canvas.style.left).toBe("-17.3px");
        expect(getGlassPerfSnapshot().draws.canvas).toBe(1);
      });

      it("a lens draw on the CPU uses neither the scratch scene nor the surface's renderer", () => {
        const painter = createGlassNodePainter({ onFallback });
        painter.paintCpu(canvas, paintFor());
        expect(fakes.build).not.toHaveBeenCalled();
        expect(fakes.surfaceCpu).not.toHaveBeenCalled();
        expect(fakes.cpu).toHaveBeenCalledTimes(1);
      });
    });
  });
});
