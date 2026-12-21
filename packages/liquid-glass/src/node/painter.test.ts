import { beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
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
});
