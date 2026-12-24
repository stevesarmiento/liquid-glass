import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import type { LiquidGlassEngine } from "../../engine/types";
import { surfaceViewport } from "../../surface/geometry";
import { glassSurfaceLook, surfaceBleed, type GlassSurfaceDraw } from "../../surface/look";
import { thumbViewport } from "../../thumb/geometry";
import { glassThumbLook, type GlassThumbLens } from "../../thumb/look";
import { NEUTRAL_DISPLACEMENT_MAP } from "../contract";
import { CANVAS_STRENGTH } from "../cpu/render-utils";
import { buildLocalGlassDrawInput, renderLocalGlassWebgl, type LocalGlassDrawSpec } from "./local";
import type { WebglGlassRenderer } from "./renderer";

// The engine and the map cache are watched: a thumb draw must not reach either, nor a surface draw.
const fakes = vi.hoisted(() => ({
  mapLookups: [] as unknown[][],
  enginesCreated: 0,
}));

vi.mock("../../engine/map-cache", async (original) => {
  const actual = await original<typeof import("../../engine/map-cache")>();
  return {
    ...actual,
    getCachedDisplacementMap: (...args: Parameters<typeof actual.getCachedDisplacementMap>) => {
      fakes.mapLookups.push(args);
      return actual.getCachedDisplacementMap(...args);
    },
  };
});

vi.mock("../../engine/create-engine", async (original) => {
  const actual = await original<typeof import("../../engine/create-engine")>();
  return {
    ...actual,
    createLiquidGlassEngine: (...args: Parameters<typeof actual.createLiquidGlassEngine>) => {
      fakes.enginesCreated += 1;
      return actual.createLiquidGlassEngine(...args);
    },
  };
});

/** A scratch canvas whose 2D context records what is drawn into it. */
function sceneCanvas() {
  const canvas = document.createElement("canvas");
  const ctx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
  };
  vi.spyOn(canvas, "getContext").mockImplementation(((type: string) =>
    type === "2d" ? ctx : null) as never);
  return { canvas, ctx };
}

/** An engine that must not be touched. */
const untouchable = new Proxy({} as LiquidGlassEngine, {
  get(_target, property) {
    throw new Error(`the engine was asked for ${String(property)}`);
  },
});

const SWITCH: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
/** The lifted lens of a switch, 50 x 33 at (35, 23.5) in a 120 x 80 scene. */
const LENS = { width: 50, height: 33, radius: 16.5 };

function thumbSpec(overrides: Partial<LocalGlassDrawSpec> = {}): LocalGlassDrawSpec {
  return {
    sceneCanvas: sceneCanvas().canvas,
    lens: LENS,
    sourceWidth: 120,
    sourceHeight: 80,
    lensX: 35,
    lensY: 23.5,
    pixelRatio: 2,
    source: vi.fn(),
    sceneKey: "v:1|0,0|z:1",
    thumb: SWITCH,
    ...overrides,
  };
}

/** A button of regular glass on a light page: its shadow reaches 13 px past the box. */
const BUTTON: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 50, height: 33 }) };

/** The same 50 x 33 box at (35, 23.5) in a 120 x 80 scene, as a surface. */
function surfaceSpec(overrides: Partial<LocalGlassDrawSpec> = {}): LocalGlassDrawSpec {
  return thumbSpec({ thumb: undefined, surface: BUTTON, ...overrides });
}

beforeEach(() => {
  fakes.mapLookups.length = 0;
  fakes.enginesCreated = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("buildLocalGlassDrawInput for a thumb", () => {
  it("is a draw of the lens box with a neutral map, over the box the thumb pass covers", () => {
    const spec = thumbSpec();
    const build = buildLocalGlassDrawInput(spec)!;

    expect(build.input).toEqual({
      scene: spec.sceneCanvas,
      sceneKey: "v:1|0,0|z:1",
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens: normalizeLensParams(LENS),
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      // The lens and 17 px of bleed, on device pixels: [36, 204] x [13, 147] at 2x.
      viewport: { left: 18, top: 6.5, width: 84, height: 67 },
      fit: "fill",
      pixelRatio: 2,
      thumb: SWITCH,
    });
    // The very objects, not copies.
    expect(build.input.map).toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(build.input.thumb).toBe(SWITCH);
    expect(build.input.scene).toBe(spec.sceneCanvas);
    // Nothing a displacement lens would carry.
    expect("strength" in build.input).toBe(false);
    expect("mapLens" in build.input).toBe(false);
    expect("maskMode" in build.input).toBe(false);
  });

  it("the neutral map is one mid-grey texel: it displaces nothing", () => {
    expect(NEUTRAL_DISPLACEMENT_MAP.width).toBe(1);
    expect(NEUTRAL_DISPLACEMENT_MAP.height).toBe(1);
    expect(Array.from(NEUTRAL_DISPLACEMENT_MAP.rgba)).toEqual([128, 128, 128, 255]);
  });

  it("says how large the canvas is and where it starts relative to the lens", () => {
    const build = buildLocalGlassDrawInput(thumbSpec())!;
    expect(build.cssWidth).toBe(84);
    expect(build.cssHeight).toBe(67);
    expect(build.cssLeft).toBe(-17);
    expect(build.cssTop).toBe(-17);
  });

  it("snaps the viewport to device pixels, so a lens at a fraction of a px starts a fraction further out", () => {
    const build = buildLocalGlassDrawInput(thumbSpec({ lensX: 35.3, lensY: 23.8 }))!;
    // [36.6, 204.6] x [13.6, 147.6] device px grows to [36, 205] x [13, 148].
    expect(build.input.viewport).toEqual({ left: 18, top: 6.5, width: 84.5, height: 67.5 });
    expect(build.cssWidth).toBe(84.5);
    expect(build.cssHeight).toBe(67.5);
    expect(build.cssLeft).toBeCloseTo(-17.3, 10);
    expect(build.cssTop).toBeCloseTo(-17.3, 10);
    // The geometry stays exact: only the canvas is snapped.
    expect(build.input.geometry).toEqual({ left: 35.3, top: 23.8, width: 50, height: 33, radius: 16.5 });
  });

  it.each([1, 2, 3])("is thumbViewport at pixel ratio %s", (pixelRatio) => {
    const spec = thumbSpec({ pixelRatio, lensX: 12.25, lensY: 40.6 });
    const build = buildLocalGlassDrawInput(spec)!;
    const expected = thumbViewport(
      { left: 12.25, top: 40.6, width: 50, height: 33 },
      SWITCH.look,
      pixelRatio,
    );
    expect(build.input.viewport).toEqual({
      left: expected.left,
      top: expected.top,
      width: expected.width,
      height: expected.height,
    });
    expect(build.input.pixelRatio).toBe(pixelRatio);
    // Whole device pixels: the compositor's output is never resampled.
    expect(build.cssWidth * pixelRatio).toBeCloseTo(expected.pixelWidth, 9);
    expect(build.cssHeight * pixelRatio).toBeCloseTo(expected.pixelHeight, 9);
    expect(build.cssLeft).toBe(expected.left - 12.25);
    expect(build.cssTop).toBe(expected.top - 40.6);
  });

  it("follows the look: a look with no shadow needs only 2 px around the lens", () => {
    const look = { ...glassThumbLook("slider"), shadowBlur: 0, shadowOffset: 0 };
    const build = buildLocalGlassDrawInput(
      thumbSpec({ thumb: { ...SWITCH, kind: "slider", look }, lensY: 23 }),
    )!;
    expect(build.input.viewport).toEqual({ left: 33, top: 21, width: 54, height: 37 });
    expect(build.cssLeft).toBe(-2);
    expect(build.cssTop).toBe(-2);
  });

  it("never asks the engine or the map cache for anything", () => {
    const build = buildLocalGlassDrawInput(
      thumbSpec({ engine: untouchable, mapLens: { ...LENS, width: 64 } }),
    );
    expect(build).not.toBeNull();
    // Nor does it create the default engine when none is given.
    buildLocalGlassDrawInput(thumbSpec());

    expect(fakes.mapLookups).toHaveLength(0);
    expect(fakes.enginesCreated).toBe(0);
  });

  it("draws the source into the scratch canvas at device resolution", () => {
    const { canvas, ctx } = sceneCanvas();
    const source = vi.fn();
    buildLocalGlassDrawInput(thumbSpec({ sceneCanvas: canvas, source }));

    expect(canvas.width).toBe(240);
    expect(canvas.height).toBe(160);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 240, 160);
    expect(ctx.scale).toHaveBeenCalledTimes(1);
    expect(ctx.scale).toHaveBeenCalledWith(2, 2);
    expect(source).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledWith({
      ctx,
      metrics: {
        sourceWidth: 120,
        sourceHeight: 80,
        lensWidth: 50,
        lensHeight: 33,
        lensX: 35,
        lensY: 23.5,
        pixelRatio: 2,
      },
    });
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
  });

  it("does not draw the source again while the scene key holds, however the lens moves, grows or lifts", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    const spec = thumbSpec({ sceneCanvas: canvas, source });

    buildLocalGlassDrawInput(spec);
    buildLocalGlassDrawInput({ ...spec, lensX: 60, lensY: 30 });
    buildLocalGlassDrawInput({ ...spec, lensX: 61.5, lens: { width: 54, height: 30, radius: 15 } });
    const last = buildLocalGlassDrawInput({ ...spec, lensX: 80, thumb: { ...SWITCH, lift: 0.3 } })!;

    expect(source).toHaveBeenCalledTimes(1);
    // The draws themselves do follow the lens.
    expect(last.input.geometry.left).toBe(80);
    expect(last.input.thumb?.lift).toBe(0.3);
  });

  it("draws the source again for a new scene key, a new size, a new zoom or another canvas", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    const spec = thumbSpec({ sceneCanvas: canvas, source });
    buildLocalGlassDrawInput(spec);

    buildLocalGlassDrawInput({ ...spec, sceneKey: "v:2|0,0|z:1" });
    expect(source).toHaveBeenCalledTimes(2);
    buildLocalGlassDrawInput({ ...spec, sceneKey: "v:2|0,0|z:1", sourceWidth: 121 });
    expect(source).toHaveBeenCalledTimes(3);
    buildLocalGlassDrawInput({ ...spec, sceneKey: "v:2|0,0|z:1", sourceWidth: 121, sourceZoom: 1.1 });
    expect(source).toHaveBeenCalledTimes(4);
    buildLocalGlassDrawInput({
      ...spec,
      sceneKey: "v:2|0,0|z:1",
      sourceWidth: 121,
      sourceZoom: 1.1,
      pixelRatio: 3,
    });
    expect(source).toHaveBeenCalledTimes(5);
    buildLocalGlassDrawInput({ ...spec, sceneCanvas: sceneCanvas().canvas });
    expect(source).toHaveBeenCalledTimes(6);
  });

  it("draws the source every time when there is no scene key", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    const spec = thumbSpec({ sceneCanvas: canvas, source, sceneKey: undefined });
    const build = buildLocalGlassDrawInput(spec)!;
    buildLocalGlassDrawInput(spec);
    expect(source).toHaveBeenCalledTimes(2);
    expect(build.input.sceneKey).toBeUndefined();
  });

  it("is null when the scratch canvas has no 2D context", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(null);
    const source = vi.fn();
    expect(buildLocalGlassDrawInput(thumbSpec({ sceneCanvas: canvas, source }))).toBeNull();
    expect(source).not.toHaveBeenCalled();
  });

  it.each([
    [0.5, 1],
    [1.5, 1.5],
    [5, 3],
  ])("clamps a pixel ratio of %s to %s", (given, used) => {
    const build = buildLocalGlassDrawInput(thumbSpec({ pixelRatio: given }))!;
    expect(build.input.pixelRatio).toBe(used);
    const expected = thumbViewport({ left: 35, top: 23.5, width: 50, height: 33 }, SWITCH.look, used);
    expect(build.cssWidth).toBe(expected.width);
  });

  it("takes the display's pixel ratio when none is given", () => {
    vi.stubGlobal("devicePixelRatio", 3);
    const { canvas } = sceneCanvas();
    const build = buildLocalGlassDrawInput(thumbSpec({ sceneCanvas: canvas, pixelRatio: undefined }))!;
    expect(build.input.pixelRatio).toBe(3);
    expect(canvas.width).toBe(360);
  });
});

describe("buildLocalGlassDrawInput for a surface", () => {
  it("is a draw of the box with a neutral map, over the box the surface pass covers", () => {
    const spec = surfaceSpec();
    const build = buildLocalGlassDrawInput(spec)!;

    expect(build.input).toEqual({
      scene: spec.sceneCanvas,
      sceneKey: "v:1|0,0|z:1",
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens: normalizeLensParams(LENS),
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      // The box and 13 px of bleed, on device pixels: [44, 196] x [21, 139] at 2x.
      viewport: { left: 22, top: 10.5, width: 76, height: 59 },
      fit: "fill",
      pixelRatio: 2,
      surface: BUTTON,
    });
    expect(surfaceBleed(BUTTON.look)).toBe(13);
    // The very objects, not copies.
    expect(build.input.map).toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(build.input.surface).toBe(BUTTON);
    expect(build.input.scene).toBe(spec.sceneCanvas);
    // Not a thumb, and nothing a displacement lens would carry.
    expect(build.input.thumb).toBeUndefined();
    expect("strength" in build.input).toBe(false);
    expect("mapLens" in build.input).toBe(false);
    expect("maskMode" in build.input).toBe(false);
  });

  it("says how large the canvas is and where it starts relative to the box", () => {
    const build = buildLocalGlassDrawInput(surfaceSpec())!;
    expect(build.cssWidth).toBe(76);
    expect(build.cssHeight).toBe(59);
    expect(build.cssLeft).toBe(-13);
    expect(build.cssTop).toBe(-13);
  });

  it("snaps the viewport to device pixels, so a box at a fraction of a px starts a fraction further out", () => {
    const build = buildLocalGlassDrawInput(surfaceSpec({ lensX: 35.3, lensY: 23.8 }))!;
    // [44.6, 196.6] x [21.6, 139.6] device px grows to [44, 197] x [21, 140].
    expect(build.input.viewport).toEqual({ left: 22, top: 10.5, width: 76.5, height: 59.5 });
    expect(build.cssWidth).toBe(76.5);
    expect(build.cssHeight).toBe(59.5);
    expect(build.cssLeft).toBeCloseTo(-13.3, 10);
    expect(build.cssTop).toBeCloseTo(-13.3, 10);
    // The geometry stays exact: only the canvas is snapped.
    expect(build.input.geometry).toEqual({ left: 35.3, top: 23.8, width: 50, height: 33, radius: 16.5 });
  });

  it.each([1, 2, 3])("is surfaceViewport at pixel ratio %s", (pixelRatio) => {
    const spec = surfaceSpec({ pixelRatio, lensX: 12.25, lensY: 40.6 });
    const build = buildLocalGlassDrawInput(spec)!;
    const expected = surfaceViewport(
      { left: 12.25, top: 40.6, width: 50, height: 33 },
      BUTTON.look,
      pixelRatio,
    );
    expect(build.input.viewport).toEqual({
      left: expected.left,
      top: expected.top,
      width: expected.width,
      height: expected.height,
    });
    expect(build.input.pixelRatio).toBe(pixelRatio);
    // Whole device pixels: the compositor's output is never resampled.
    expect(build.cssWidth * pixelRatio).toBeCloseTo(expected.pixelWidth, 9);
    expect(build.cssHeight * pixelRatio).toBeCloseTo(expected.pixelHeight, 9);
    expect(build.cssLeft).toBe(expected.left - 12.25);
    expect(build.cssTop).toBe(expected.top - 40.6);
    // It is not the box a thumb of this size would get.
    const asThumb = thumbViewport({ left: 12.25, top: 40.6, width: 50, height: 33 }, SWITCH.look, pixelRatio);
    expect(build.cssWidth).not.toBe(asThumb.width);
  });

  it("follows the look: a look with no shadow needs only 2 px around the box", () => {
    const look = { ...BUTTON.look, shadow: 0 };
    const build = buildLocalGlassDrawInput(surfaceSpec({ surface: { look }, lensY: 23 }))!;
    expect(build.input.viewport).toEqual({ left: 33, top: 21, width: 54, height: 37 });
    expect(build.cssLeft).toBe(-2);
    expect(build.cssTop).toBe(-2);
  });

  it("follows the look: a floating panel's deep shadow reaches 68 px, a wide hairline its width and one more", () => {
    const floating = glassSurfaceLook({ floating: true, width: 50, height: 33 });
    const panel = buildLocalGlassDrawInput(surfaceSpec({ surface: { look: floating } }))!;
    // [-33, 153] x [-44.5, 124.5] CSS px, on device pixels at 2x.
    expect(panel.input.viewport).toEqual({ left: -33, top: -44.5, width: 186, height: 169 });
    expect(panel.cssLeft).toBe(-68);
    expect(panel.cssTop).toBe(-68);

    const wide = { ...BUTTON.look, shadow: 0, hairlineWidth: 4 };
    const outlined = buildLocalGlassDrawInput(surfaceSpec({ surface: { look: wide }, lensY: 23 }))!;
    expect(outlined.input.viewport).toEqual({ left: 30, top: 18, width: 60, height: 43 });
    expect(outlined.cssLeft).toBe(-5);
  });

  it("carries the press's light, the opacity and a tint as they are given", () => {
    const tint = {
      fill: [0.1, 0.2, 0.3, 0.4],
      saturation: 1.2,
      border: [1, 1, 1, 0.5],
      glow: [1, 1, 1, 0.3],
      glowAnchor: [0.5, 0.1],
      glowRadii: [0.6, 0.4],
      glowCore: 0.2,
      glowSpread: 0.9,
      glowRotation: 0,
      shadow: [0, 0, 0],
      shadowScale: 1,
    } satisfies NonNullable<GlassSurfaceDraw["tint"]>;
    const pressed: GlassSurfaceDraw = { look: BUTTON.look, light: 0.6, alpha: 0.8, tint };
    const build = buildLocalGlassDrawInput(surfaceSpec({ surface: pressed }))!;
    expect(build.input.surface).toBe(pressed);
    // None of them moves the canvas.
    expect(build.input.viewport).toEqual({ left: 22, top: 10.5, width: 76, height: 59 });
  });

  it("never asks the engine or the map cache for anything", () => {
    const build = buildLocalGlassDrawInput(
      surfaceSpec({ engine: untouchable, mapLens: { ...LENS, width: 64 } }),
    );
    expect(build).not.toBeNull();
    // Nor does it create the default engine when none is given.
    buildLocalGlassDrawInput(surfaceSpec());

    expect(fakes.mapLookups).toHaveLength(0);
    expect(fakes.enginesCreated).toBe(0);
  });

  it("draws the source into the scratch canvas at device resolution", () => {
    const { canvas, ctx } = sceneCanvas();
    const source = vi.fn();
    buildLocalGlassDrawInput(surfaceSpec({ sceneCanvas: canvas, source }));

    expect(canvas.width).toBe(240);
    expect(canvas.height).toBe(160);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 240, 160);
    expect(ctx.scale).toHaveBeenCalledTimes(1);
    expect(ctx.scale).toHaveBeenCalledWith(2, 2);
    expect(source).toHaveBeenCalledTimes(1);
    // The box itself, not the larger one the pass draws into.
    expect(source).toHaveBeenCalledWith({
      ctx,
      metrics: {
        sourceWidth: 120,
        sourceHeight: 80,
        lensWidth: 50,
        lensHeight: 33,
        lensX: 35,
        lensY: 23.5,
        pixelRatio: 2,
      },
    });
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
  });

  it("does not draw the source again while the scene key holds, however the surface moves, grows or is pressed", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    const spec = surfaceSpec({ sceneCanvas: canvas, source });

    buildLocalGlassDrawInput(spec);
    buildLocalGlassDrawInput({ ...spec, lensX: 60, lensY: 30 });
    buildLocalGlassDrawInput({ ...spec, lensX: 61.5, lens: { width: 54, height: 30, radius: 15 } });
    buildLocalGlassDrawInput({ ...spec, surface: { look: { ...BUTTON.look, frost: 2 } } });
    const last = buildLocalGlassDrawInput({ ...spec, lensX: 80, surface: { ...BUTTON, light: 0.3 } })!;

    expect(source).toHaveBeenCalledTimes(1);
    // The draws themselves do follow the surface.
    expect(last.input.geometry.left).toBe(80);
    expect(last.input.surface?.light).toBe(0.3);
  });

  it("draws the source again for a new scene key, and every time when there is none", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    const spec = surfaceSpec({ sceneCanvas: canvas, source });
    buildLocalGlassDrawInput(spec);
    buildLocalGlassDrawInput({ ...spec, sceneKey: "v:2|0,0|z:1" });
    expect(source).toHaveBeenCalledTimes(2);
    const unkeyed = buildLocalGlassDrawInput({ ...spec, sceneKey: undefined })!;
    buildLocalGlassDrawInput({ ...spec, sceneKey: undefined });
    expect(source).toHaveBeenCalledTimes(4);
    expect(unkeyed.input.sceneKey).toBeUndefined();
  });

  it("is null when the scratch canvas has no 2D context", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(null);
    const source = vi.fn();
    expect(buildLocalGlassDrawInput(surfaceSpec({ sceneCanvas: canvas, source }))).toBeNull();
    expect(source).not.toHaveBeenCalled();
  });

  it.each([
    [0.5, 1],
    [1.5, 1.5],
    [5, 3],
  ])("clamps a pixel ratio of %s to %s", (given, used) => {
    const build = buildLocalGlassDrawInput(surfaceSpec({ pixelRatio: given }))!;
    expect(build.input.pixelRatio).toBe(used);
    const expected = surfaceViewport({ left: 35, top: 23.5, width: 50, height: 33 }, BUTTON.look, used);
    expect(build.cssWidth).toBe(expected.width);
    expect(build.cssTop).toBe(expected.top - 23.5);
  });

  it("takes the display's pixel ratio when none is given", () => {
    vi.stubGlobal("devicePixelRatio", 3);
    const { canvas } = sceneCanvas();
    const build = buildLocalGlassDrawInput(surfaceSpec({ sceneCanvas: canvas, pixelRatio: undefined }))!;
    expect(build.input.pixelRatio).toBe(3);
    expect(canvas.width).toBe(360);
    // A third of a device pixel at 3x: [66, 294] x [31.5 -> 31, 208.5 -> 209].
    expect(build.input.viewport).toEqual({ left: 22, top: 31 / 3, width: 76, height: 178 / 3 });
  });
});

describe("buildLocalGlassDrawInput for a draw that is given both a thumb and a surface", () => {
  it("is the thumb's draw: the thumb's box, and the surface is not passed on", () => {
    const spec = surfaceSpec({ thumb: SWITCH });
    const build = buildLocalGlassDrawInput(spec)!;
    const asThumb = buildLocalGlassDrawInput(thumbSpec())!;

    expect(build.input.thumb).toBe(SWITCH);
    expect(build.input.surface).toBeUndefined();
    // The lens and the thumb's 17 px of bleed, not the surface's 13.
    expect(build.input.viewport).toEqual({ left: 18, top: 6.5, width: 84, height: 67 });
    expect(build.cssWidth).toBe(84);
    expect(build.cssHeight).toBe(67);
    expect(build.cssLeft).toBe(-17);
    expect(build.cssTop).toBe(-17);
    // In every respect the draw a thumb alone gets.
    expect({ ...build, input: { ...build.input, scene: null } }).toEqual({
      ...asThumb,
      input: { ...asThumb.input, scene: null },
    });
    expect(build.input.map).toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(fakes.mapLookups).toHaveLength(0);
  });

  it("is the thumb's whatever the surface's look would reach", () => {
    const floating: GlassSurfaceDraw = { look: glassSurfaceLook({ floating: true, width: 50, height: 33 }) };
    const build = buildLocalGlassDrawInput(surfaceSpec({ thumb: SWITCH, surface: floating, pixelRatio: 1 }))!;
    const expected = thumbViewport({ left: 35, top: 23.5, width: 50, height: 33 }, SWITCH.look, 1);
    expect(build.cssWidth).toBe(expected.width);
    expect(build.cssLeft).toBe(expected.left - 35);
    expect(build.input.surface).toBeUndefined();
  });

  it("a thumb alone carries no surface, and a surface alone no thumb", () => {
    expect(buildLocalGlassDrawInput(thumbSpec())!.input.surface).toBeUndefined();
    expect(buildLocalGlassDrawInput(thumbSpec({ surface: undefined }))!.input.surface).toBeUndefined();
    const alone = buildLocalGlassDrawInput(surfaceSpec())!;
    expect(alone.input.thumb).toBeUndefined();
    expect(alone.input.surface).toBe(BUTTON);
  });
});

describe("buildLocalGlassDrawInput for a displacement lens", () => {
  const lensSpec = (overrides: Partial<LocalGlassDrawSpec> = {}) =>
    thumbSpec({ thumb: undefined, ...overrides });

  it("covers the lens exactly and starts on it", () => {
    const build = buildLocalGlassDrawInput(lensSpec({ lensX: 35.3 }))!;
    const lens = normalizeLensParams(LENS);
    expect(build.input.viewport).toEqual({ left: 35.3, top: 23.5, width: 50, height: 33 });
    expect(build.cssWidth).toBe(50);
    expect(build.cssHeight).toBe(33);
    expect(build.cssLeft).toBe(0);
    expect(build.cssTop).toBe(0);
    expect(build.input.lens).toEqual(lens);
    expect(build.input.strength).toBe(CANVAS_STRENGTH);
    expect(build.input.thumb).toBeUndefined();
  });

  it("looks its map up in the cache, with the engine it is given or the default one", () => {
    const build = buildLocalGlassDrawInput(lensSpec())!;
    expect(fakes.mapLookups).toHaveLength(1);
    expect(fakes.mapLookups[0][1]).toEqual(normalizeLensParams(LENS));
    expect(build.input.map).not.toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(build.input.map.width).toBeGreaterThan(1);

    const engine = fakes.mapLookups[0][0];
    buildLocalGlassDrawInput(lensSpec());
    // The default engine is made once.
    expect(fakes.mapLookups[1][0]).toBe(engine);
    expect(fakes.enginesCreated).toBeLessThanOrEqual(1);
  });

  it("a thumb and a lens over the same scratch canvas and key share the scene", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    buildLocalGlassDrawInput(lensSpec({ sceneCanvas: canvas, source }));
    buildLocalGlassDrawInput(thumbSpec({ sceneCanvas: canvas, source }));
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("a surface, a thumb and a lens over the same scratch canvas and key share the scene", () => {
    const { canvas } = sceneCanvas();
    const source = vi.fn();
    buildLocalGlassDrawInput(surfaceSpec({ sceneCanvas: canvas, source }));
    buildLocalGlassDrawInput(lensSpec({ sceneCanvas: canvas, source }));
    buildLocalGlassDrawInput(thumbSpec({ sceneCanvas: canvas, source }));
    buildLocalGlassDrawInput(surfaceSpec({ sceneCanvas: canvas, source }));
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("carries no surface, and is a lens draw when the surface is left out", () => {
    const build = buildLocalGlassDrawInput(lensSpec({ surface: undefined }))!;
    expect(build.input.surface).toBeUndefined();
    expect("surface" in build.input).toBe(false);
    expect(build.input.strength).toBe(CANVAS_STRENGTH);
    expect(build.cssLeft).toBe(0);
    expect(fakes.mapLookups).toHaveLength(1);
  });
});

describe("renderLocalGlassWebgl with a thumb", () => {
  function rendererStub(lost = false) {
    const canvas = document.createElement("canvas");
    const render = vi.fn();
    const renderer = {
      canvas,
      isContextLost: vi.fn(() => lost),
      render,
    } as unknown as WebglGlassRenderer;
    return { renderer, canvas, render };
  }

  it("sizes the renderer's canvas to the thumb's box and renders the thumb draw", () => {
    const { renderer, canvas, render } = rendererStub();
    const spec = thumbSpec();

    expect(renderLocalGlassWebgl({ ...spec, renderer })).toBe(true);

    expect(canvas.style.width).toBe("84px");
    expect(canvas.style.height).toBe("67px");
    expect(render).toHaveBeenCalledTimes(1);
    const [input] = render.mock.calls[0];
    expect(input.thumb).toBe(SWITCH);
    expect(input.map).toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(input.viewport).toEqual({ left: 18, top: 6.5, width: 84, height: 67 });
    expect(fakes.mapLookups).toHaveLength(0);
  });

  it("is false, and draws nothing, on a lost context", () => {
    const { renderer, render } = rendererStub(true);
    const source = vi.fn();
    expect(renderLocalGlassWebgl({ ...thumbSpec({ source }), renderer })).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();
  });

  it("is false when the render throws, or there is no scratch context", () => {
    const { renderer, render } = rendererStub();
    render.mockImplementation(() => {
      throw new Error("GL error");
    });
    expect(renderLocalGlassWebgl({ ...thumbSpec(), renderer })).toBe(false);

    const blank = document.createElement("canvas");
    vi.spyOn(blank, "getContext").mockReturnValue(null);
    const other = rendererStub();
    expect(renderLocalGlassWebgl({ ...thumbSpec({ sceneCanvas: blank }), renderer: other.renderer })).toBe(
      false,
    );
    expect(other.render).not.toHaveBeenCalled();
  });
});

describe("renderLocalGlassWebgl with a surface", () => {
  function rendererStub(lost = false) {
    const canvas = document.createElement("canvas");
    const render = vi.fn();
    const renderer = {
      canvas,
      isContextLost: vi.fn(() => lost),
      render,
    } as unknown as WebglGlassRenderer;
    return { renderer, canvas, render };
  }

  it("sizes the renderer's canvas to the surface's box and renders the surface draw", () => {
    const { renderer, canvas, render } = rendererStub();
    const spec = surfaceSpec();

    expect(renderLocalGlassWebgl({ ...spec, renderer })).toBe(true);

    expect(canvas.style.width).toBe("76px");
    expect(canvas.style.height).toBe("59px");
    expect(render).toHaveBeenCalledTimes(1);
    const [input] = render.mock.calls[0];
    expect(input.surface).toBe(BUTTON);
    expect(input.thumb).toBeUndefined();
    expect(input.map).toBe(NEUTRAL_DISPLACEMENT_MAP);
    expect(input.viewport).toEqual({ left: 22, top: 10.5, width: 76, height: 59 });
    expect(fakes.mapLookups).toHaveLength(0);
  });

  it("renders the thumb draw, in the thumb's box, when it is given a thumb as well", () => {
    const { renderer, canvas, render } = rendererStub();
    expect(renderLocalGlassWebgl({ ...surfaceSpec({ thumb: SWITCH }), renderer })).toBe(true);
    expect(canvas.style.width).toBe("84px");
    expect(canvas.style.height).toBe("67px");
    const [input] = render.mock.calls[0];
    expect(input.thumb).toBe(SWITCH);
    expect(input.surface).toBeUndefined();
  });

  it("is false, and draws nothing, on a lost context", () => {
    const { renderer, render } = rendererStub(true);
    const source = vi.fn();
    expect(renderLocalGlassWebgl({ ...surfaceSpec({ source }), renderer })).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();
  });

  it("is false when the render throws, or there is no scratch context", () => {
    const { renderer, render } = rendererStub();
    render.mockImplementation(() => {
      throw new Error("GL error");
    });
    expect(renderLocalGlassWebgl({ ...surfaceSpec(), renderer })).toBe(false);

    const blank = document.createElement("canvas");
    vi.spyOn(blank, "getContext").mockReturnValue(null);
    const other = rendererStub();
    expect(renderLocalGlassWebgl({ ...surfaceSpec({ sceneCanvas: blank }), renderer: other.renderer })).toBe(
      false,
    );
    expect(other.render).not.toHaveBeenCalled();
  });

  it("is false when the surface program turns out not to build: the render reports the context as lost", () => {
    const canvas = document.createElement("canvas");
    let lost = false;
    const renderer = {
      canvas,
      isContextLost: () => lost,
      render: vi.fn(() => {
        lost = true;
      }),
    } as unknown as WebglGlassRenderer;
    expect(renderLocalGlassWebgl({ ...surfaceSpec(), renderer })).toBe(false);
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });
});
