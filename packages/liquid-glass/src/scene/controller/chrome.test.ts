import { describe, expect, it } from "vitest";

import { MERGED_ALPHA_DISTANCE_RANGE } from "../../engine/merged";
import { GLASS_TINTS, resolveGlassTint, type GlassTint } from "../../render/tints";
import { chromeFromTint, chromeKey, chromeShadowReach, createChromeCache } from "./chrome";

const BASE: GlassTint = {
  background: "rgba(10, 20, 30, 0.4)",
  border: "rgba(255, 128, 0, 0.5)",
  highlight: "rgba(255, 255, 204, 0.6)",
  highlightWidth: 1.2,
  highlightHeight: 0.8,
  highlightCore: 0.3,
  highlightSpread: 0.7,
  highlightRotation: 0,
  highlightX: 0.5,
  highlightY: 0.5,
  shadow: "rgba(0, 0, 0, 0.5)",
  saturation: 1.4,
};

const close = (actual: number[] | undefined, expected: number[]) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => expect(actual![index]).toBeCloseTo(value, 6));
};

describe("chromeFromTint", () => {
  it("parses the fill, the border and the shadow colours", () => {
    const chrome = chromeFromTint(BASE);

    close(chrome.tint, [10 / 255, 20 / 255, 30 / 255, 0.4]);
    close(chrome.border, [1, 128 / 255, 0, 0.5]);
    close(chrome.shadowColor, [0, 0, 0, 0.5]);
    expect(chrome.borderWidth).toBe(1);
    expect(chrome.saturation).toBe(1.4);
  });

  it("falls back to transparent for colours it cannot parse", () => {
    const chrome = chromeFromTint({ ...BASE, background: "nope", border: "", shadow: "?", highlight: "x" });

    expect(chrome.tint).toEqual([0, 0, 0, 0]);
    expect(chrome.border).toEqual([0, 0, 0, 0]);
    expect(chrome.shadowColor).toEqual([0, 0, 0, 0]);
    // No highlight colour: a white rim at the floor strength, and no glow.
    expect(chrome.highlight).toEqual([1, 1, 1]);
    expect(chrome.highlightStrength).toBe(0.18);
    expect(chrome.glowColor).toEqual([1, 1, 1, 0]);
  });

  it("takes the rim's colour and strength from the highlight, with a floor on the strength", () => {
    const strong = chromeFromTint(BASE);
    close(strong.highlight, [1, 1, 0.8]);
    expect(strong.highlightStrength).toBeCloseTo(0.6, 6);

    // Presets ship a transparent highlight: the rim keeps a faint floor…
    const preset = chromeFromTint(GLASS_TINTS.frost);
    expect(preset.highlightStrength).toBe(0.18);
    // …but the interior glow does not: its alpha is the highlight's own.
    expect(preset.glowColor?.[3]).toBe(0);
    close(strong.glowColor, [1, 1, 0.8, 0.6]);
  });

  it("passes the lobe shape through", () => {
    const chrome = chromeFromTint({ ...BASE, highlightX: 0.2, highlightY: 0.1 });

    expect(chrome.highlightSpread).toBe(0.7);
    expect(chrome.highlightCore).toBe(0.3);
    expect(chrome.highlightAniso).toEqual([1.2, 0.8]);
    expect(chrome.glowAnchor).toEqual([0.2, 0.1]);
    expect(chrome.glowRadii).toEqual([1.2, 0.8]);
  });

  describe("light direction", () => {
    it("is top-light when the highlight sits at the centre", () => {
      expect(chromeFromTint(BASE).lightDir).toEqual([0, -1]);
      expect(chromeFromTint({ ...BASE, highlightX: 0.53, highlightY: 0.47 }).lightDir).toEqual([0, -1]);
      expect(chromeFromTint({ ...BASE, highlightX: NaN }).lightDir).toEqual([0, -1]);
    });

    it("points from the centre toward the highlight, as a unit vector", () => {
      close(chromeFromTint({ ...BASE, highlightX: 1, highlightY: 0.5 }).lightDir, [1, 0]);
      close(chromeFromTint({ ...BASE, highlightX: 0.5, highlightY: 1.5 }).lightDir, [0, 1]);
      close(chromeFromTint({ ...BASE, highlightX: 0.2, highlightY: 0.1 }).lightDir, [-0.6, -0.8]);
      // Just outside the dead zone it already has a direction.
      close(chromeFromTint({ ...BASE, highlightX: 0.56, highlightY: 0.5 }).lightDir, [1, 0]);
    });

    it("turns clockwise on screen with highlightRotation", () => {
      close(chromeFromTint({ ...BASE, highlightRotation: 90 }).lightDir, [1, 0]);
      close(chromeFromTint({ ...BASE, highlightRotation: -90 }).lightDir, [-1, 0]);
      close(chromeFromTint({ ...BASE, highlightRotation: 180 }).lightDir, [0, 1]);
      close(chromeFromTint({ ...BASE, highlightX: 1, highlightRotation: 90 }).lightDir, [0, 1]);
      expect(chromeFromTint({ ...BASE, highlightRotation: NaN }).lightDir).toEqual([0, -1]);
    });

    it("gives the glow the same rotation, in radians", () => {
      expect(chromeFromTint({ ...BASE, highlightRotation: 90 }).glowRotation).toBeCloseTo(Math.PI / 2, 9);
      expect(chromeFromTint({ ...BASE, highlightRotation: -10 }).glowRotation).toBeCloseTo(-Math.PI / 18, 9);
    });
  });

  it("scales the CSS shadow (0 18px 48px) to fit the map's distance band exactly", () => {
    const chrome = chromeFromTint(BASE);

    expect(chrome.shadowOffset?.[0]).toBe(0);
    expect(chrome.shadowOffset?.[1]).toBeCloseTo((18 * MERGED_ALPHA_DISTANCE_RANGE) / 66, 9);
    expect(chrome.shadowBlur).toBeCloseTo((48 * MERGED_ALPHA_DISTANCE_RANGE) / 66, 9);
    expect(chrome.shadowOffset![1] + chrome.shadowBlur!).toBeCloseTo(MERGED_ALPHA_DISTANCE_RANGE, 9);
  });
});

describe("chromeShadowReach", () => {
  it("is the shadow's offset plus its blur", () => {
    expect(chromeShadowReach(chromeFromTint(BASE))).toBeCloseTo(MERGED_ALPHA_DISTANCE_RANGE, 9);
    expect(chromeShadowReach({ ...chromeFromTint(BASE), shadowOffset: [3, 4], shadowBlur: 10 })).toBe(15);
  });

  it("is 0 without a chrome or with a transparent shadow", () => {
    expect(chromeShadowReach(undefined)).toBe(0);
    expect(chromeShadowReach(chromeFromTint({ ...BASE, shadow: "rgba(0, 0, 0, 0)" }))).toBe(0);
    expect(chromeShadowReach({ ...chromeFromTint(BASE), shadowColor: undefined })).toBe(0);
  });

  it("treats missing geometry as none", () => {
    expect(
      chromeShadowReach({ ...chromeFromTint(BASE), shadowOffset: undefined, shadowBlur: undefined }),
    ).toBe(0);
  });
});

describe("chromeKey", () => {
  it("changes with every field the chrome is built from", () => {
    const changes: Array<Partial<GlassTint>> = [
      { background: "rgba(1, 1, 1, 1)" },
      { border: "rgba(1, 1, 1, 1)" },
      { highlight: "rgba(1, 1, 1, 1)" },
      { highlightX: 0.1 },
      { highlightY: 0.1 },
      { highlightRotation: 5 },
      { highlightSpread: 0.9 },
      { highlightCore: 0.1 },
      { highlightWidth: 2 },
      { highlightHeight: 2 },
      { shadow: "rgba(1, 1, 1, 1)" },
      { saturation: 2 },
    ];
    const keys = new Set([chromeKey(BASE), ...changes.map((change) => chromeKey({ ...BASE, ...change }))]);

    expect(keys.size).toBe(changes.length + 1);
  });

  it("ignores the name", () => {
    expect(chromeKey({ ...BASE, name: "mine" })).toBe(chromeKey(BASE));
  });
});

describe("createChromeCache", () => {
  it("hands back the same chrome for the same tint, by value", () => {
    const cache = createChromeCache();
    const first = cache.resolve(BASE);

    expect(first).toEqual(chromeFromTint(BASE));
    expect(cache.resolve(BASE)).toBe(first);
    expect(cache.resolve({ ...BASE })).toBe(first);
    expect(cache.key).toBe(chromeKey(BASE));
  });

  it("builds a new one when the tint changes", () => {
    const cache = createChromeCache();
    const first = cache.resolve(BASE);
    const second = cache.resolve(resolveGlassTint("frost"));

    expect(second).not.toBe(first);
    expect(second).toEqual(chromeFromTint(GLASS_TINTS.frost));
    expect(cache.key).toBe(chromeKey(GLASS_TINTS.frost));
    // Only the last one is kept.
    expect(cache.resolve(BASE)).not.toBe(first);
  });

  it("has no chrome without a tint", () => {
    const cache = createChromeCache();

    expect(cache.key).toBe("");
    expect(cache.resolve(undefined)).toBeUndefined();
    expect(cache.key).toBe("");
  });

  it("names no chrome once the tint is taken away, and the chrome again when it is back", () => {
    const cache = createChromeCache();
    const first = cache.resolve(BASE);

    expect(cache.resolve(undefined)).toBeUndefined();
    // The key says what the last resolve gave, so a draw keyed on it sees
    // the chrome go.
    expect(cache.key).toBe("");

    // The parsed chrome was kept: the same tint coming back costs nothing.
    expect(cache.resolve(BASE)).toBe(first);
    expect(cache.key).toBe(chromeKey(BASE));
  });
});
