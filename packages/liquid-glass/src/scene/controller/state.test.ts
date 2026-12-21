import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LENS_PARAMS, normalizeLensParams } from "../../engine/defaults";
import { createTsLiquidGlassEngine } from "../../engine/ts-engine";
import { GLASS_TINTS } from "../../render/tints";
import {
  lensParamsForInstance,
  normalizeOptions,
  resolveMergedRenderer,
  resolveRenderer,
  type NormalizedControllerState,
} from "./state";

const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

const engine = createTsLiquidGlassEngine();
const container = document.createElement("div");

function normalize(options: Partial<Parameters<typeof normalizeOptions>[0]> = {}): NormalizedControllerState {
  return normalizeOptions({ container, engine, ...options });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("normalizeOptions", () => {
  it("fills in every default", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME);
    expect(normalize()).toEqual({
      container,
      source: undefined,
      target: undefined,
      engine,
      onStats: undefined,
      sourceImageUrl: undefined,
      lens: normalizeLensParams(undefined),
      mode: "source",
      renderer: "auto",
      position: { x: 0.5, y: 0.5, unit: "normalized" },
      lenses: undefined,
      blend: 40,
      tint: undefined,
      safariRefresh: false,
      respectReducedTransparency: true,
    });
  });

  it("keeps what it is given", () => {
    const source = document.createElement("div");
    const target = document.createElement("div");
    const onStats = vi.fn();
    const state = normalize({
      source,
      target,
      onStats,
      sourceImageUrl: "scene.png",
      mode: "target",
      renderer: "webgl",
      position: { x: 12, y: 34, unit: "px" },
      blend: 12,
      safariRefresh: true,
      respectReducedTransparency: false,
      lens: { width: 200, scaleX: 33 },
    });

    expect(state.source).toBe(source);
    expect(state.target).toBe(target);
    expect(state.onStats).toBe(onStats);
    expect(state.sourceImageUrl).toBe("scene.png");
    expect(state.mode).toBe("target");
    expect(state.renderer).toBe("webgl");
    expect(state.position).toEqual({ x: 12, y: 34, unit: "px" });
    expect(state.blend).toBe(12);
    expect(state.safariRefresh).toBe(true);
    expect(state.respectReducedTransparency).toBe(false);
    expect(state.lens.width).toBe(200);
    expect(state.lens.scaleX).toBe(33);
    expect(state.lens.height).toBe(DEFAULT_LENS_PARAMS.height);
  });

  it("fills a partial position one field at a time", () => {
    expect(normalize({ position: { x: 0.2 } as never }).position).toEqual({
      x: 0.2,
      y: 0.5,
      unit: "normalized",
    });
    expect(normalize({ position: { x: 5, y: 6 } }).position).toEqual({ x: 5, y: 6, unit: "normalized" });
  });

  it("never lets the blend distance go negative", () => {
    expect(normalize({ blend: -8 }).blend).toBe(0);
    expect(normalize({ blend: 0 }).blend).toBe(0);
  });

  it("turns the Safari filter refresh on by default in Safari only", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(SAFARI);
    expect(normalize().safariRefresh).toBe(true);
    expect(normalize({ safariRefresh: false }).safariRefresh).toBe(false);
  });

  it("resolves a tint name, a tint input and a full tint alike", () => {
    expect(normalize({ tint: "frost" }).tint).toBe(GLASS_TINTS.frost);
    expect(normalize({ tint: { color: "#ff0000", opacity: 0.5 } }).tint?.background).toMatch(
      /^rgba\(255, 0, 0/,
    );
    expect(normalize({ tint: GLASS_TINTS.smoke }).tint).toEqual(GLASS_TINTS.smoke);
  });

  describe("lenses", () => {
    it("take their size from the shared lens unless they give their own", () => {
      const state = normalize({
        lens: { width: 120, height: 80, radius: 30 },
        lenses: [
          { position: { x: 0.3, y: 0.4 } },
          { position: { x: 10, y: 20, unit: "px" }, width: 50, height: 40, radius: 8 },
        ],
      });

      expect(state.lenses).toEqual([
        { position: { x: 0.3, y: 0.4, unit: "normalized" }, width: 120, height: 80, radius: 30 },
        { position: { x: 10, y: 20, unit: "px" }, width: 50, height: 40, radius: 8 },
      ]);
    });

    it("clamp the radius to half the shorter side, and the size to 1px", () => {
      const [wide, tall, tiny, negative] = normalize({
        lens: { width: 120, height: 80, radius: 30 },
        lenses: [
          { position: { x: 0, y: 0 }, width: 100, height: 20, radius: 50 },
          { position: { x: 0, y: 0 }, width: 20, height: 100 },
          { position: { x: 0, y: 0 }, width: 0, height: -5 },
          { position: { x: 0, y: 0 }, radius: -4 },
        ],
      }).lenses!;

      expect(wide.radius).toBe(10);
      // The shared radius (30) is clamped too.
      expect(tall.radius).toBe(10);
      expect(tiny).toMatchObject({ width: 1, height: 1, radius: 0.5 });
      expect(negative.radius).toBe(0);
    });

    it("keep the first four", () => {
      const lenses = Array.from({ length: 6 }, (_, index) => ({ position: { x: index, y: 0 } }));
      expect(normalize({ lenses }).lenses?.map((lens) => lens.position.x)).toEqual([0, 1, 2, 3]);
    });

    it("an empty list stays a list", () => {
      expect(normalize({ lenses: [] }).lenses).toEqual([]);
    });
  });
});

describe("lensParamsForInstance", () => {
  it("is the shared optics with the instance's box", () => {
    const shared = normalizeLensParams({
      width: 120,
      height: 80,
      radius: 30,
      scaleX: 44,
      blur: 3,
      mapSize: 128,
    });
    const lens = lensParamsForInstance(shared, {
      position: { x: 0, y: 0, unit: "px" },
      width: 64,
      height: 48,
      radius: 12,
    });

    expect(lens).toEqual({ ...shared, width: 64, height: 48, radius: 12 });
  });
});

describe("resolveRenderer", () => {
  it("is the renderer asked for", () => {
    for (const renderer of ["svg", "canvas", "webgl"] as const) {
      expect(resolveRenderer(normalize({ renderer }))).toBe(renderer);
    }
  });

  it("auto is the SVG filter", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME);
    expect(resolveRenderer(normalize())).toBe("svg");
    expect(resolveRenderer(normalize({ mode: "target", sourceImageUrl: "scene.png" }))).toBe("svg");
  });

  it("auto is WebGL in Safari, over an image scene, in target mode — all three", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(SAFARI);
    expect(resolveRenderer(normalize({ mode: "target", sourceImageUrl: "scene.png" }))).toBe("webgl");
    expect(resolveRenderer(normalize({ mode: "source", sourceImageUrl: "scene.png" }))).toBe("svg");
    expect(resolveRenderer(normalize({ mode: "target" }))).toBe("svg");
    expect(resolveRenderer(normalize({ mode: "target", sourceImageUrl: "" }))).toBe("svg");
  });
});

describe("resolveMergedRenderer", () => {
  it("needs an image scene", () => {
    expect(resolveMergedRenderer(normalize({ renderer: "webgl" }))).toBeNull();
    expect(resolveMergedRenderer(normalize({ renderer: "canvas", sourceImageUrl: "" }))).toBeNull();
  });

  it("cannot be the SVG filter", () => {
    expect(resolveMergedRenderer(normalize({ renderer: "svg", sourceImageUrl: "scene.png" }))).toBeNull();
  });

  it("is WebGL unless the CPU canvas is asked for, in any browser", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME);
    expect(resolveMergedRenderer(normalize({ renderer: "auto", sourceImageUrl: "scene.png" }))).toBe("webgl");
    expect(resolveMergedRenderer(normalize({ renderer: "webgl", sourceImageUrl: "scene.png" }))).toBe(
      "webgl",
    );
    expect(resolveMergedRenderer(normalize({ renderer: "canvas", sourceImageUrl: "scene.png" }))).toBe(
      "canvas",
    );
  });
});
