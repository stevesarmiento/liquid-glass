import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { createTsLiquidGlassEngine, mapKey } from "../../engine/ts-engine";
import type { LensGeometry, LensParams } from "../../engine/types";
import type { SceneCanvasDrawInput } from "../../render/cpu/scene-canvas";
import type { WebglGlassDrawInput } from "../../render/webgl/renderer";
import { applyImageLens, type ImagePassInput } from "./image-pass";
import type { SceneOverlays } from "./overlays";
import { normalizeOptions, type NormalizedControllerState } from "./state";

const engine = createTsLiquidGlassEngine();
const LENS = normalizeLensParams({ width: 120, height: 80, radius: 24, mapSize: 32 });
const MAP = engine.generateDisplacementMap(LENS);

/** Overlays that record what was asked of them. Show/hide report a DOM change. */
function fakeOverlays(image: HTMLImageElement | null) {
  return {
    image: vi.fn<SceneOverlays["image"]>(() => image),
    webgl: vi.fn<SceneOverlays["webgl"]>(() => null),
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

describe("applyImageLens", () => {
  let container: HTMLDivElement;
  let source: HTMLDivElement;
  let target: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    source = document.createElement("div");
    target = document.createElement("div");
    container.append(source, target);
    document.body.append(container);
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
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
      ...options,
    });
  }

  function geometryFor(lens: LensParams, x = 0.5, y = 0.5): LensGeometry {
    return engine.computeLensGeometry({
      containerWidth: 400,
      containerHeight: 300,
      x,
      y,
      unit: "normalized",
      mode: "target",
      lens,
    });
  }

  function input(overlays: SceneOverlays, overrides: Partial<ImagePassInput> = {}): ImagePassInput {
    const lens = overrides.lens ?? LENS;
    return {
      overlays,
      renderer: "webgl",
      state: stateFor(),
      targetElement: target,
      lens,
      geometry: geometryFor(lens),
      key: mapKey(lens),
      map: MAP,
      ...overrides,
    };
  }

  const webglKey = (overlays: ReturnType<typeof fakeOverlays>) => overlays.drawWebgl.mock.lastCall![0];
  const cpuKey = (overlays: ReturnType<typeof fakeOverlays>) => overlays.drawCpu.mock.lastCall![0];

  it("asks for the scene image by the state's URL", () => {
    const overlays = fakeOverlays(fakeImage());

    applyImageLens(input(overlays, { state: stateFor({ sourceImageUrl: "other.png" }) }));

    expect(overlays.image).toHaveBeenCalledWith("other.png");
  });

  describe("with WebGL", () => {
    it("shows the WebGL canvas, hides the CPU one, and draws the rect lens", () => {
      const image = fakeImage();
      const overlays = fakeOverlays(image);
      const geometry = geometryFor(LENS);

      applyImageLens(input(overlays, { geometry }));

      expect(overlays.showWebgl).toHaveBeenCalledTimes(1);
      expect(overlays.hideCpu).toHaveBeenCalledTimes(1);
      expect(overlays.showCpu).not.toHaveBeenCalled();
      expect(overlays.hideWebgl).not.toHaveBeenCalled();
      expect(overlays.drawCpu).not.toHaveBeenCalled();
      expect(overlays.drawWebgl).toHaveBeenCalledTimes(1);

      const [, maskMode, build] = overlays.drawWebgl.mock.lastCall!;
      expect(maskMode).toBe("rect");
      const drawn: WebglGlassDrawInput = build();
      expect(drawn.scene).toBe(image);
      expect(drawn.map).toBe(MAP);
      expect(drawn.lens).toBe(LENS);
      expect(drawn.geometry).toBe(geometry);
      expect(drawn.sceneWidth).toBe(400);
      expect(drawn.sceneHeight).toBe(300);
      // The scene key names the image and the blur it is blurred with.
      expect(drawn.sceneKey).toBe(`scene.png|640|480|${Math.round(LENS.blur * 100)}`);
    });

    it("clears the canvas instead of drawing while the image or the map is missing", () => {
      const noImage = fakeOverlays(null);
      applyImageLens(input(noImage));
      expect(noImage.clearWebgl).toHaveBeenCalledTimes(1);
      expect(noImage.drawWebgl).not.toHaveBeenCalled();
      expect(noImage.clearCpu).not.toHaveBeenCalled();

      const noMap = fakeOverlays(fakeImage());
      applyImageLens(input(noMap, { map: null }));
      expect(noMap.clearWebgl).toHaveBeenCalledTimes(1);
      expect(noMap.drawWebgl).not.toHaveBeenCalled();
    });
  });

  describe("with the CPU canvas", () => {
    it("shows the CPU canvas, hides the WebGL one, and draws", () => {
      const image = fakeImage();
      const overlays = fakeOverlays(image);
      const geometry = geometryFor(LENS);

      applyImageLens(input(overlays, { renderer: "canvas", geometry }));

      expect(overlays.showCpu).toHaveBeenCalledTimes(1);
      expect(overlays.hideWebgl).toHaveBeenCalledTimes(1);
      expect(overlays.showWebgl).not.toHaveBeenCalled();
      expect(overlays.hideCpu).not.toHaveBeenCalled();
      expect(overlays.drawWebgl).not.toHaveBeenCalled();
      expect(overlays.drawCpu).toHaveBeenCalledTimes(1);

      const drawn: SceneCanvasDrawInput = overlays.drawCpu.mock.lastCall![1]();
      expect(drawn.image).toBe(image);
      expect(drawn.map).toBe(MAP);
      expect(drawn.lens).toBe(LENS);
      expect(drawn.geometry).toBe(geometry);
      expect(drawn.containerRect.width).toBe(400);
      expect(drawn.containerRect.height).toBe(300);
    });

    it("clears the canvas instead of drawing while the image or the map is missing", () => {
      const noImage = fakeOverlays(null);
      applyImageLens(input(noImage, { renderer: "canvas" }));
      expect(noImage.clearCpu).toHaveBeenCalledTimes(1);
      expect(noImage.drawCpu).not.toHaveBeenCalled();
      expect(noImage.clearWebgl).not.toHaveBeenCalled();

      const noMap = fakeOverlays(fakeImage());
      applyImageLens(input(noMap, { renderer: "canvas", map: null }));
      expect(noMap.clearCpu).toHaveBeenCalledTimes(1);
      expect(noMap.drawCpu).not.toHaveBeenCalled();
    });
  });

  describe("the element the canvas stands in for", () => {
    it("is hidden and loses its filter", () => {
      target.style.filter = "url(#lg)";

      applyImageLens(input(fakeOverlays(fakeImage())));

      expect(target.style.filter).toBe("");
      expect(target.style.visibility).toBe("hidden");
    });

    it("the other element loses its filter too", () => {
      source.style.filter = "url(#lg)";

      applyImageLens(input(fakeOverlays(fakeImage())));

      expect(source.style.filter).toBe("");
      expect(source.style.visibility).toBe("");
    });

    it("in source mode the other element is the target", () => {
      target.style.filter = "url(#lg)";

      applyImageLens(
        input(fakeOverlays(fakeImage()), { state: stateFor({ mode: "source" }), targetElement: source }),
      );

      expect(target.style.filter).toBe("");
      expect(source.style.visibility).toBe("hidden");
      expect(target.style.visibility).toBe("");
    });
  });

  it("counts the DOM writes: canvases shown and hidden, and the element's styles", () => {
    target.style.filter = "url(#lg)";
    source.style.filter = "url(#lg)";
    const overlays = fakeOverlays(fakeImage());

    // show + hide + target filter + target visibility + source filter.
    expect(applyImageLens(input(overlays))).toBe(5);

    // Second time the styles are already there; the fake canvases still report a change.
    expect(applyImageLens(input(overlays))).toBe(2);

    overlays.showWebgl.mockReturnValue(false);
    overlays.hideCpu.mockReturnValue(false);
    expect(applyImageLens(input(overlays))).toBe(0);
    // Without an image the writes are the same; only the draw differs.
    expect(applyImageLens(input(fakeOverlays(null)))).toBe(2);
  });

  // The draw key is what lets an unchanged apply skip its draw, so anything
  // that changes the picture has to change the key.
  describe.each(["webgl", "canvas"] as const)("the %s draw key", (renderer) => {
    const keyOf = (overrides: Partial<ImagePassInput> = {}, image = fakeImage()) => {
      const overlays = fakeOverlays(image);
      applyImageLens(input(overlays, { renderer, ...overrides }));
      return renderer === "webgl" ? webglKey(overlays) : cpuKey(overlays);
    };

    it("is the same for the same inputs", () => {
      expect(keyOf()).toBe(keyOf());
    });

    it("differs from the other renderer's", () => {
      const other = fakeOverlays(fakeImage());
      applyImageLens(input(other, { renderer: renderer === "webgl" ? "canvas" : "webgl" }));
      const otherKey = renderer === "webgl" ? cpuKey(other) : webglKey(other);
      expect(keyOf()).not.toBe(otherKey);
    });

    it.each([
      ["left", { left: 7 }],
      ["top", { top: 7 }],
      ["width", { width: 77 }],
      ["height", { height: 77 }],
      ["radius", { radius: 7 }],
    ] as const)("changes with the lens %s", (_name, change) => {
      expect(keyOf({ geometry: { ...geometryFor(LENS), ...change } })).not.toBe(keyOf());
    });

    it.each([
      ["scaleX", { scaleX: 61 }],
      ["scaleY", { scaleY: 61 }],
      ["chroma", { chroma: 0.9 }],
      ["maxSlope", { maxSlope: 3 }],
    ] as const)("changes with %s", (_name, change) => {
      expect(keyOf({ lens: { ...LENS, ...change }, key: mapKey(LENS) })).not.toBe(keyOf());
    });

    it("changes with the map", () => {
      expect(keyOf({ key: "another-map" })).not.toBe(keyOf());
    });

    it("changes with the image", () => {
      expect(keyOf({}, fakeImage("other.png"))).not.toBe(keyOf());
    });

    it("prefers the image's resolved source", () => {
      const resolved = { ...fakeImage(), currentSrc: "scene@2x.png" } as HTMLImageElement;
      expect(keyOf({}, resolved)).toContain("scene@2x.png");
      expect(keyOf({}, resolved)).not.toContain("scene.png");
    });

    it("changes with the container size", () => {
      const before = keyOf();
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 300));
      const wider = keyOf();
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 350));
      const taller = keyOf();

      expect(wider).not.toBe(before);
      expect(taller).not.toBe(before);
    });
  });

  it("the WebGL key changes with the blur and the image's size, which the scene is blurred from", () => {
    const keyOf = (overrides: Partial<ImagePassInput> = {}, image = fakeImage()) => {
      const overlays = fakeOverlays(image);
      applyImageLens(input(overlays, overrides));
      return webglKey(overlays);
    };

    expect(keyOf({ lens: { ...LENS, blur: LENS.blur + 1 } })).not.toBe(keyOf());
    expect(keyOf({}, { ...fakeImage(), naturalWidth: 800 } as HTMLImageElement)).not.toBe(keyOf());
    expect(keyOf({}, { ...fakeImage(), naturalHeight: 600 } as HTMLImageElement)).not.toBe(keyOf());
  });
});
