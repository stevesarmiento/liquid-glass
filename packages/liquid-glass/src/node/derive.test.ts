import { describe, expect, it } from "vitest";

import { DEFAULT_LENS_PARAMS, autoMapSize, normalizeLensParams } from "../engine/defaults";
import { resolveGlassTint } from "../render/tints";
import {
  nodeSceneKey,
  nodeSurfaceVariables,
  nodeUsesWebgl,
  resolveNodeLens,
  resolveNodeRenderer,
} from "./derive";

describe("resolveNodeLens", () => {
  it("keeps a pinned map size at every quality level", () => {
    for (const level of [0, 1, 2] as const) {
      expect(resolveNodeLens({ width: 80, height: 40, mapSize: 96 }, level, 2).mapSize).toBe(96);
    }
  });

  it("derives the map size from the lens size in device pixels", () => {
    const lens = resolveNodeLens({ width: 80, height: 40 }, 0, 2);

    expect(lens.mapSize).toBe(autoMapSize(80, 40, 2));
    expect(lens.mapSize).toBeGreaterThan(resolveNodeLens({ width: 80, height: 40 }, 0, 1).mapSize);
    expect(lens).toEqual(normalizeLensParams({ width: 80, height: 40, mapSize: autoMapSize(80, 40, 2) }));
  });

  it("uses the default lens size when none is given", () => {
    const expected = autoMapSize(DEFAULT_LENS_PARAMS.width, DEFAULT_LENS_PARAMS.height, 1);

    expect(resolveNodeLens(undefined, 0, 1).mapSize).toBe(expected);
    expect(resolveNodeLens({}, 0, 1).mapSize).toBe(expected);
    expect(resolveNodeLens({ width: 300 }, 0, 1).mapSize).toBe(
      autoMapSize(300, DEFAULT_LENS_PARAMS.height, 1),
    );
    expect(resolveNodeLens({ height: 300 }, 0, 1).mapSize).toBe(
      autoMapSize(DEFAULT_LENS_PARAMS.width, 300, 1),
    );
  });

  it("halves the derived map size from quality level 1, never below 32", () => {
    const full = resolveNodeLens({ width: 320, height: 200 }, 0, 2).mapSize;

    expect(full).toBeGreaterThan(64);
    expect(resolveNodeLens({ width: 320, height: 200 }, 1, 2).mapSize).toBe(full / 2);
    expect(resolveNodeLens({ width: 320, height: 200 }, 2, 2).mapSize).toBe(full / 2);
    expect(resolveNodeLens({ width: 8, height: 8 }, 1, 1).mapSize).toBe(32);
  });

  it("drops chromatic separation from quality level 2, pinned map or not", () => {
    expect(resolveNodeLens({ chroma: 0.6 }, 0, 1).chroma).toBe(0.6);
    expect(resolveNodeLens({ chroma: 0.6 }, 1, 1).chroma).toBe(0.6);
    expect(resolveNodeLens({ chroma: 0.6 }, 2, 1).chroma).toBe(0);
    expect(resolveNodeLens({ chroma: 0.6 }, 3, 1).chroma).toBe(0);
    expect(resolveNodeLens({ chroma: 0.6, mapSize: 64 }, 1, 1).chroma).toBe(0.6);
    expect(resolveNodeLens({ chroma: 0.6, mapSize: 64 }, 2, 1).chroma).toBe(0);
  });
});

describe("resolveNodeRenderer", () => {
  const base = { isSafari: false, hasCanvasSource: true, hasSvgSource: true };

  it("does what it is told when told", () => {
    expect(resolveNodeRenderer({ ...base, renderer: "svg", isSafari: true })).toBe("svg");
    expect(resolveNodeRenderer({ ...base, renderer: "canvas" })).toBe("canvas");
    // WebGL draws into the canvas slot.
    expect(resolveNodeRenderer({ ...base, renderer: "webgl" })).toBe("canvas");
  });

  it("auto: the canvas in Safari when there is a canvas source", () => {
    expect(resolveNodeRenderer({ ...base, renderer: "auto", isSafari: true })).toBe("canvas");
    expect(resolveNodeRenderer({ ...base, renderer: "auto", isSafari: true, hasCanvasSource: false })).toBe(
      "svg",
    );
  });

  it("auto: SVG elsewhere when there is live DOM to refract, the canvas otherwise", () => {
    expect(resolveNodeRenderer({ ...base, renderer: "auto" })).toBe("svg");
    expect(resolveNodeRenderer({ ...base, renderer: "auto", hasSvgSource: false })).toBe("canvas");
    expect(
      resolveNodeRenderer({ renderer: "auto", isSafari: false, hasCanvasSource: false, hasSvgSource: false }),
    ).toBe("canvas");
  });
});

describe("nodeUsesWebgl", () => {
  it("tries the GPU for auto and webgl on the canvas path", () => {
    expect(nodeUsesWebgl("canvas", "auto", false)).toBe(true);
    expect(nodeUsesWebgl("canvas", "webgl", false)).toBe(true);
  });

  it("not when the CPU canvas was asked for, not on the SVG path, not once it has failed", () => {
    expect(nodeUsesWebgl("canvas", "canvas", false)).toBe(false);
    expect(nodeUsesWebgl("svg", "auto", false)).toBe(false);
    expect(nodeUsesWebgl("svg", "svg", false)).toBe(false);
    expect(nodeUsesWebgl("canvas", "auto", true)).toBe(false);
    expect(nodeUsesWebgl("canvas", "webgl", true)).toBe(false);
  });
});

describe("nodeSceneKey", () => {
  it("is undefined without a source version", () => {
    expect(nodeSceneKey(undefined, 1, 2, 1)).toBeUndefined();
  });

  it("names the version, the lens position and the zoom", () => {
    expect(nodeSceneKey(7, 10, 20, 0.8)).toBe("v:7|10,20|z:0.8");
    expect(nodeSceneKey("a", 0, 0, 1)).toBe("v:a|0,0|z:1");
    // A version of 0 or "" is still a version.
    expect(nodeSceneKey(0, 0, 0, 1)).toBe("v:0|0,0|z:1");
    expect(nodeSceneKey("", 0, 0, 1)).toBe("v:|0,0|z:1");
  });

  it("changes with each part", () => {
    const base = nodeSceneKey(1, 10, 20, 1);
    expect(nodeSceneKey(2, 10, 20, 1)).not.toBe(base);
    expect(nodeSceneKey(1, 11, 20, 1)).not.toBe(base);
    expect(nodeSceneKey(1, 10, 21, 1)).not.toBe(base);
    expect(nodeSceneKey(1, 10, 20, 0.9)).not.toBe(base);
  });
});

describe("nodeSurfaceVariables", () => {
  const tint = resolveGlassTint({
    color: "#6fd7d0",
    highlightColor: "#ffffff",
    highlightOpacity: 0.5,
    highlightX: 0.24,
    highlightY: -0.2,
    highlightWidth: 1.16,
    highlightHeight: 0.74,
    highlightCore: 0.36,
    highlightSpread: 0.68,
    highlightRotation: -10.004,
  });
  const lens = { width: 64, height: 40, radius: 20 };

  it("carries the tint's colours as they are", () => {
    const vars = nodeSurfaceVariables(tint, lens, 0);

    expect(vars["--lg-glass-bg"]).toBe(tint.background);
    expect(vars["--lg-glass-border"]).toBe(tint.border);
    expect(vars["--lg-glass-highlight"]).toBe(tint.highlight);
    expect(vars["--lg-glass-shadow"]).toBe(tint.shadow);
    expect(vars["--lg-glass-saturation"]).toBe(tint.saturation);
  });

  it("writes the highlight's fractions as percentages to one decimal, its rotation in degrees to two", () => {
    const vars = nodeSurfaceVariables(tint, lens, 0);

    expect(vars["--lg-glass-highlight-width"]).toBe("116%");
    expect(vars["--lg-glass-highlight-height"]).toBe("74%");
    expect(vars["--lg-glass-highlight-core"]).toBe("36%");
    expect(vars["--lg-glass-highlight-spread"]).toBe("68%");
    expect(vars["--lg-glass-highlight-x"]).toBe("24%");
    expect(vars["--lg-glass-highlight-y"]).toBe("-20%");
    expect(vars["--lg-glass-highlight-rotation"]).toBe("-10deg");
    expect(nodeSurfaceVariables({ ...tint, highlightX: 0.12345 }, lens, 0)["--lg-glass-highlight-x"]).toBe(
      "12.3%",
    );
    expect(
      nodeSurfaceVariables({ ...tint, highlightRotation: 12.346 }, lens, 0)["--lg-glass-highlight-rotation"],
    ).toBe("12.35deg");
  });

  it("takes the radius from the lens", () => {
    expect(nodeSurfaceVariables(tint, lens, 0)["--lg-glass-radius"]).toBe("20px");
  });

  it("sizes the shine's blur to 15% of the lens's short side, between 2 and 10px", () => {
    expect(nodeSurfaceVariables(tint, lens, 0)["--lg-glass-shine-blur"]).toBe("6px");
    expect(nodeSurfaceVariables(tint, { ...lens, width: 30 }, 0)["--lg-glass-shine-blur"]).toBe("4.5px");
    expect(nodeSurfaceVariables(tint, { ...lens, height: 8 }, 0)["--lg-glass-shine-blur"]).toBe("2px");
    expect(
      nodeSurfaceVariables(tint, { width: 400, height: 300, radius: 20 }, 0)["--lg-glass-shine-blur"],
    ).toBe("10px");
  });

  it("takes the surface blur as px or as written, never negative", () => {
    expect(nodeSurfaceVariables(tint, lens, 6)["--lg-glass-surface-blur"]).toBe("6px");
    expect(nodeSurfaceVariables(tint, lens, -3)["--lg-glass-surface-blur"]).toBe("0px");
    expect(nodeSurfaceVariables(tint, lens, "0.5rem")["--lg-glass-surface-blur"]).toBe("0.5rem");
  });

  it("names exactly the properties the surface stylesheet reads", () => {
    expect(Object.keys(nodeSurfaceVariables(tint, lens, 0))).toEqual([
      "--lg-glass-bg",
      "--lg-glass-border",
      "--lg-glass-highlight",
      "--lg-glass-highlight-width",
      "--lg-glass-highlight-height",
      "--lg-glass-highlight-core",
      "--lg-glass-highlight-spread",
      "--lg-glass-highlight-rotation",
      "--lg-glass-highlight-x",
      "--lg-glass-highlight-y",
      "--lg-glass-radius",
      "--lg-glass-shine-blur",
      "--lg-glass-saturation",
      "--lg-glass-shadow",
      "--lg-glass-surface-blur",
    ]);
  });
});
