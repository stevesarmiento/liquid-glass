import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import {
  MERGED_ALPHA_DISTANCE_RANGE,
  generateMergedDisplacementMap,
  mergedMapKey,
} from "../../engine/merged";
import { createTsLiquidGlassEngine, targetBleed } from "../../engine/ts-engine";
import type { LiquidGlassEngine, MergedMapInput } from "../../engine/types";
import type { SceneCanvasDrawInput } from "../../render/cpu/scene-canvas";
import type { WebglGlassDrawInput, WebglGlassRenderer } from "../../render/webgl/renderer";
import { getGlassPerfSnapshot } from "../perf-stats";
import { chromeFromTint, chromeShadowReach } from "./chrome";
import { createMergedPass } from "./merged-pass";
import { layoutMergedLenses } from "./merged-region";
import type { SceneOverlays } from "./overlays";
import { normalizeOptions, type NormalizedControllerState } from "./state";

const tsEngine = createTsLiquidGlassEngine();
const LENS = normalizeLensParams({ width: 100, height: 60, radius: 20, mapSize: 32 });
const TWO = [{ position: { x: 0.4, y: 0.5 } }, { position: { x: 0.6, y: 0.5 } }];

/** Overlays that record what was asked of them. Show/hide report a DOM change. */
function fakeOverlays(image: HTMLImageElement | null, hasWebgl = true) {
  return {
    image: vi.fn<SceneOverlays["image"]>(() => image),
    webgl: vi.fn<SceneOverlays["webgl"]>(() => (hasWebgl ? ({} as WebglGlassRenderer) : null)),
    showWebgl: vi.fn<SceneOverlays["showWebgl"]>(() => true),
    hideWebgl: vi.fn<SceneOverlays["hideWebgl"]>(() => true),
    showCpu: vi.fn<SceneOverlays["showCpu"]>(() => true),
    hideCpu: vi.fn<SceneOverlays["hideCpu"]>(() => true),
    drawWebgl: vi.fn<SceneOverlays["drawWebgl"]>(),
    clearWebgl: vi.fn<SceneOverlays["clearWebgl"]>(),
    drawCpu: vi.fn<SceneOverlays["drawCpu"]>(),
    clearCpu: vi.fn<SceneOverlays["clearCpu"]>(),
    destroy: vi.fn<SceneOverlays["destroy"]>(),
  } satisfies SceneOverlays;
}

function fakeImage(src = "scene.png"): HTMLImageElement {
  return { src, currentSrc: "", naturalWidth: 640, naturalHeight: 480, complete: true } as HTMLImageElement;
}

describe("createMergedPass", () => {
  let container: HTMLDivElement;
  let source: HTMLDivElement;
  let target: HTMLDivElement;
  let generate: ReturnType<
    typeof vi.fn<(input: MergedMapInput) => ReturnType<typeof generateMergedDisplacementMap>>
  >;
  let engine: LiquidGlassEngine;
  let onGenerated: ReturnType<typeof vi.fn<(ms: number) => void>>;

  beforeEach(() => {
    container = document.createElement("div");
    source = document.createElement("div");
    target = document.createElement("div");
    container.append(source, target);
    document.body.append(container);
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    generate = vi.fn(generateMergedDisplacementMap);
    engine = {
      ...tsEngine,
      mode: tsEngine.mode,
      ready: tsEngine.ready,
      generateMergedDisplacementMap: generate,
    };
    onGenerated = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  function stateFor(
    options: Partial<Parameters<typeof normalizeOptions>[0]> = {},
  ): NormalizedControllerState {
    return normalizeOptions({
      container,
      source,
      target,
      engine,
      mode: "target",
      sourceImageUrl: "scene.png",
      lens: LENS,
      lenses: TWO,
      ...options,
    });
  }

  /** The layout the pass should arrive at for this state. */
  function expectedLayout(state: NormalizedControllerState) {
    const chrome = state.tint ? chromeFromTint(state.tint) : undefined;
    return layoutMergedLenses({
      containerWidth: 800,
      containerHeight: 600,
      lenses: state.lenses ?? [],
      lens: state.lens,
      blend: state.blend,
      margin: state.blend + targetBleed(state.lens) + chromeShadowReach(chrome),
    });
  }

  const create = (overlays: SceneOverlays) => createMergedPass({ engine, overlays, onGenerated });

  describe("the region", () => {
    it("reaches past the lenses by the blend distance and the bleed", () => {
      const overlays = fakeOverlays(fakeImage());
      const state = stateFor({ blend: 30 });
      const expected = expectedLayout(state);
      // Not clamped by the container, so every part of the margin shows.
      expect(expected.geometry.left).toBeGreaterThan(0);
      expect(expected.geometry.top).toBeGreaterThan(0);
      const lensLeft = 0.4 * 800 - 50;
      expect(lensLeft - expected.geometry.left).toBeCloseTo(30 + targetBleed(LENS), 6);

      create(overlays).apply(state, target, "webgl");

      const drawn: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      expect(drawn.geometry).toEqual(expected.geometry);
      expect(drawn.lensRects).toEqual(expected.lensRects);
      expect(generate).toHaveBeenLastCalledWith(expected.input);
    });

    it("reaches further for a tint that casts a shadow", () => {
      const overlays = fakeOverlays(fakeImage());
      const state = stateFor({ blend: 30, tint: "clear" });
      const reach = chromeShadowReach(chromeFromTint(state.tint!));
      expect(reach).toBeGreaterThan(0);
      const expected = expectedLayout(state);
      expect(expected.geometry.left).toBeGreaterThan(0);
      expect(expected.geometry.top).toBeGreaterThan(0);

      create(overlays).apply(state, target, "webgl");

      const drawn: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      expect(drawn.geometry).toEqual(expected.geometry);
      expect(0.4 * 800 - 50 - drawn.geometry.left).toBeCloseTo(30 + targetBleed(LENS) + reach, 6);
    });
  });

  describe("the merged map", () => {
    it("is generated once and reused while the blob keeps its shape", () => {
      const overlays = fakeOverlays(fakeImage());
      const pass = create(overlays);
      const state = stateFor();

      pass.apply(state, target, "webgl");
      pass.apply(state, target, "webgl");
      // The whole group moved: same shape, same map.
      pass.apply(
        stateFor({ lenses: [{ position: { x: 0.45, y: 0.5 } }, { position: { x: 0.65, y: 0.5 } }] }),
        target,
        "webgl",
      );

      expect(generate).toHaveBeenCalledTimes(1);
      const first: WebglGlassDrawInput = overlays.drawWebgl.mock.calls[0][2]();
      const last: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      expect(last.map).toBe(first.map);
      expect(first.map).toBe(generate.mock.results[0].value);
    });

    it("is generated again when one lens moves against the other", () => {
      const overlays = fakeOverlays(fakeImage());
      const pass = create(overlays);

      pass.apply(stateFor(), target, "webgl");
      pass.apply(
        stateFor({ lenses: [{ position: { x: 0.4, y: 0.5 } }, { position: { x: 0.55, y: 0.5 } }] }),
        target,
        "webgl",
      );

      expect(generate).toHaveBeenCalledTimes(2);
      const last: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      expect(last.map).toBe(generate.mock.results[1].value);
    });

    it("reports each generation's time, and counts it as made outside the cache", () => {
      const overlays = fakeOverlays(fakeImage());
      const pass = create(overlays);
      const before = getGlassPerfSnapshot().maps.generatedOutsideCache;
      const now = vi.spyOn(performance, "now");
      now.mockReturnValueOnce(100).mockReturnValueOnce(107.5);

      pass.apply(stateFor(), target, "webgl");

      expect(onGenerated).toHaveBeenCalledTimes(1);
      expect(onGenerated).toHaveBeenCalledWith(7.5);
      expect(getGlassPerfSnapshot().maps.generatedOutsideCache - before).toBe(1);

      // Reused: nothing reported, nothing counted.
      pass.apply(stateFor(), target, "webgl");
      expect(onGenerated).toHaveBeenCalledTimes(1);
      expect(getGlassPerfSnapshot().maps.generatedOutsideCache - before).toBe(1);
    });

    it("comes from the built-in generator when the engine has none", () => {
      const overlays = fakeOverlays(fakeImage());
      const plain: LiquidGlassEngine = { ...engine, generateMergedDisplacementMap: undefined };
      const state = stateFor();

      createMergedPass({ engine: plain, overlays, onGenerated }).apply(state, target, "webgl");

      expect(generate).not.toHaveBeenCalled();
      const drawn: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      const expected = generateMergedDisplacementMap(expectedLayout(state).input);
      expect(drawn.map.width).toBe(expected.width);
      expect(drawn.map.height).toBe(expected.height);
      expect(drawn.map.rgba).toEqual(expected.rgba);
    });
  });

  describe("with WebGL", () => {
    it("shows the WebGL canvas, hides the CPU one, and draws the blob from the map's mask", () => {
      const image = fakeImage();
      const overlays = fakeOverlays(image);
      const state = stateFor({ tint: "clear" });

      const result = create(overlays).apply(state, target, "webgl");

      expect(result.renderer).toBe("webgl");
      expect(overlays.webgl).toHaveBeenCalledWith("map");
      expect(overlays.showWebgl).toHaveBeenCalledTimes(1);
      expect(overlays.hideCpu).toHaveBeenCalledTimes(1);
      expect(overlays.showCpu).not.toHaveBeenCalled();
      expect(overlays.hideWebgl).not.toHaveBeenCalled();
      expect(overlays.drawCpu).not.toHaveBeenCalled();

      const [key, maskMode, build] = overlays.drawWebgl.mock.lastCall!;
      expect(key.startsWith("mw|")).toBe(true);
      expect(maskMode).toBe("map");
      const drawn: WebglGlassDrawInput = build();
      expect(drawn.scene).toBe(image);
      expect(drawn.maskMode).toBe("map");
      expect(drawn.lens).toBe(state.lens);
      expect(drawn.chrome).toEqual(chromeFromTint(state.tint!));
      // The shader decodes the mask's distance band with the range it was encoded with.
      expect(drawn.alphaDistRange).toBe(MERGED_ALPHA_DISTANCE_RANGE);
      expect(drawn.sceneWidth).toBe(800);
      expect(drawn.sceneHeight).toBe(600);
      expect(drawn.sceneKey).toBe(`scene.png|640|480|${Math.round(state.lens.blur * 100)}`);
    });

    it("draws without chrome when there is no tint", () => {
      const overlays = fakeOverlays(fakeImage());

      create(overlays).apply(stateFor(), target, "webgl");

      const drawn: WebglGlassDrawInput = overlays.drawWebgl.mock.lastCall![2]();
      expect(drawn.chrome).toBeUndefined();
    });

    it("clears the canvas instead of drawing while the image is missing", () => {
      const overlays = fakeOverlays(null);

      create(overlays).apply(stateFor(), target, "webgl");

      expect(overlays.clearWebgl).toHaveBeenCalledTimes(1);
      expect(overlays.drawWebgl).not.toHaveBeenCalled();
      expect(overlays.clearCpu).not.toHaveBeenCalled();
    });

    it("falls back to the CPU canvas when there is no context, and says so", () => {
      const overlays = fakeOverlays(fakeImage(), false);

      const result = create(overlays).apply(stateFor(), target, "webgl");

      expect(result.renderer).toBe("canvas");
      expect(overlays.drawCpu).toHaveBeenCalledTimes(1);
      expect(overlays.drawWebgl).not.toHaveBeenCalled();
      expect(overlays.showCpu).toHaveBeenCalledTimes(1);
      expect(overlays.hideWebgl).toHaveBeenCalledTimes(1);
    });
  });

  describe("with the CPU canvas", () => {
    it("shows the CPU canvas, hides the WebGL one, and draws, without asking for a context", () => {
      const image = fakeImage();
      const overlays = fakeOverlays(image);
      const state = stateFor({ tint: "clear" });
      const expected = expectedLayout(state);

      const result = create(overlays).apply(state, target, "canvas");

      expect(result.renderer).toBe("canvas");
      expect(overlays.webgl).not.toHaveBeenCalled();
      expect(overlays.showCpu).toHaveBeenCalledTimes(1);
      expect(overlays.hideWebgl).toHaveBeenCalledTimes(1);
      expect(overlays.showWebgl).not.toHaveBeenCalled();
      expect(overlays.hideCpu).not.toHaveBeenCalled();
      expect(overlays.drawWebgl).not.toHaveBeenCalled();

      const [key, build] = overlays.drawCpu.mock.lastCall!;
      expect(key.startsWith("mc|")).toBe(true);
      const drawn: SceneCanvasDrawInput = build();
      expect(drawn.image).toBe(image);
      expect(drawn.maskMode).toBe("map");
      expect(drawn.lens).toBe(state.lens);
      expect(drawn.map).toBe(generate.mock.results[0].value);
      expect(drawn.geometry).toEqual(expected.geometry);
      expect(drawn.lensRects).toEqual(expected.lensRects);
      expect(drawn.chrome).toEqual(chromeFromTint(state.tint!));
      expect(drawn.containerRect.width).toBe(800);
      expect(drawn.containerRect.height).toBe(600);
    });

    it("clears the canvas instead of drawing while the image is missing", () => {
      const overlays = fakeOverlays(null);

      create(overlays).apply(stateFor(), target, "canvas");

      expect(overlays.clearCpu).toHaveBeenCalledTimes(1);
      expect(overlays.drawCpu).not.toHaveBeenCalled();
      expect(overlays.clearWebgl).not.toHaveBeenCalled();
    });
  });

  describe("the element the canvas stands in for", () => {
    it("is hidden and loses its filter, and the other element loses its filter", () => {
      target.style.filter = "url(#lg)";
      source.style.filter = "url(#lg)";

      create(fakeOverlays(fakeImage())).apply(stateFor(), target, "webgl");

      expect(target.style.filter).toBe("");
      expect(target.style.visibility).toBe("hidden");
      expect(source.style.filter).toBe("");
      expect(source.style.visibility).toBe("");
    });

    it("in source mode the other element is the target", () => {
      target.style.filter = "url(#lg)";

      create(fakeOverlays(fakeImage())).apply(stateFor({ mode: "source" }), source, "webgl");

      expect(source.style.visibility).toBe("hidden");
      expect(target.style.filter).toBe("");
      expect(target.style.visibility).toBe("");
    });
  });

  it("counts the DOM writes: canvases shown and hidden, and the element's styles", () => {
    target.style.filter = "url(#lg)";
    source.style.filter = "url(#lg)";
    const overlays = fakeOverlays(fakeImage());
    const pass = create(overlays);

    // target filter + target visibility + source filter + show + hide.
    expect(pass.apply(stateFor(), target, "webgl").domWrites).toBe(5);
    expect(pass.apply(stateFor(), target, "webgl").domWrites).toBe(2);
    overlays.showWebgl.mockReturnValue(false);
    overlays.hideCpu.mockReturnValue(false);
    expect(pass.apply(stateFor(), target, "webgl").domWrites).toBe(0);
    // The CPU pair is counted the same way.
    expect(pass.apply(stateFor(), target, "canvas").domWrites).toBe(2);
  });

  // The draw key is what lets an unchanged apply skip its draw, so anything
  // that changes the picture has to change the key.
  describe.each(["webgl", "canvas"] as const)("the %s draw key", (renderer) => {
    const keyOf = (state: NormalizedControllerState, image = fakeImage()) => {
      const overlays = fakeOverlays(image);
      create(overlays).apply(state, target, renderer);
      return renderer === "webgl" ? overlays.drawWebgl.mock.lastCall![0] : overlays.drawCpu.mock.lastCall![0];
    };

    it("is the same for the same inputs", () => {
      expect(keyOf(stateFor())).toBe(keyOf(stateFor()));
    });

    it("changes when a lens moves by less than a pixel, which the map key does not see", () => {
      const moved = stateFor({
        lenses: [
          { position: { x: 320.3, y: 300, unit: "px" } },
          { position: { x: 480.3, y: 300, unit: "px" } },
        ],
      });
      const base = stateFor({
        lenses: [{ position: { x: 320, y: 300, unit: "px" } }, { position: { x: 480, y: 300, unit: "px" } }],
      });
      // Same map for both…
      expect(mergedMapKey(expectedLayout(moved).input)).toBe(mergedMapKey(expectedLayout(base).input));
      // …and the region is clamped to whole pixels the same way or not; the
      // centres alone must be enough to tell the two draws apart.
      expect(keyOf(moved)).not.toBe(keyOf(base));
      expect(keyOf(moved)).toContain("320.3,300;480.3,300");
    });

    it("changes with the tint", () => {
      expect(keyOf(stateFor({ tint: "clear" }))).not.toBe(keyOf(stateFor()));
    });

    it("changes when the tint is taken away, even when nothing else moves", () => {
      // No shadow, so the region is the same with and without the tint: the
      // chrome is the only thing that differs.
      const tint = { color: "#6fd7d0", shadowOpacity: 0 };
      const overlays = fakeOverlays(fakeImage());
      const pass = create(overlays);
      const lastKey = () =>
        renderer === "webgl" ? overlays.drawWebgl.mock.lastCall![0] : overlays.drawCpu.mock.lastCall![0];

      pass.apply(stateFor({ tint }), target, renderer);
      const tinted = lastKey();
      pass.apply(stateFor(), target, renderer);
      const bare = lastKey();

      expect(bare).not.toBe(tinted);
      // The same key as a pass that never had a tint: there is nothing left of it.
      expect(bare).toBe(keyOf(stateFor()));
      // And back on.
      pass.apply(stateFor({ tint }), target, renderer);
      expect(lastKey()).toBe(tinted);
    });

    it("changes with the image", () => {
      expect(keyOf(stateFor(), fakeImage("other.png"))).not.toBe(keyOf(stateFor()));
    });

    it("changes with the container size", () => {
      const before = keyOf(stateFor());
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 640));

      // Lenses in px, so only the container itself changed.
      const px = {
        lenses: [
          { position: { x: 320, y: 300, unit: "px" as const } },
          { position: { x: 480, y: 300, unit: "px" as const } },
        ],
      };
      const taller = keyOf(stateFor(px));
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
      expect(taller).not.toBe(keyOf(stateFor(px)));
      expect(before).toBe(keyOf(stateFor(px)));
    });
  });
});
