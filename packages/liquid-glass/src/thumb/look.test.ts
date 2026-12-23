import { describe, expect, it } from "vitest";

import { DEFAULT_LENS_PARAMS, LENS_PARAM_LIMITS } from "../engine/defaults";
import { resolveThumbOptics } from "./optics";
import {
  GLASS_THUMB_LOOK_KEYS,
  GLASS_THUMB_OPTICS_KEYS,
  THUMB_REST_RIM,
  glassThumbLook,
  glassThumbOpticsFromLens,
  resolveGlassThumbLook,
  thumbBleed,
  thumbFit,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLook,
} from "./look";

/** The numbers every default look shares. */
const SHARED = {
  smoothing: 1,
  pinchX: 0.44,
  pinchY: 0.34,
  squeeze: 0.18,
  enter: 0.31,
  rimBand: 0.16,
  rimBend: 0.26,
  dispersion: 0.03,
  veil: 0.1,
  vivid: 0.1,
  reflect: 1,
  hairline: 0.34,
  hairlineWidth: 0.85,
  shadowOffset: 19,
  shadowBlur: 9,
  shadowWidth: 15,
  // The library's own lens: off, and a plain ramp once it is turned up.
  scaleX: 0,
  scaleY: 0,
  chroma: 0,
  glow: 0,
  edge: 0,
  blur: 0,
  depth: 12,
  dome: 0,
  splay: 0.78,
  glowSpread: 0.62,
  glowExponent: 1.5,
  edgeExponent: 1.2,
  specularRotation: 45,
  maxSlope: 1.4,
};

/** The documented defaults, written out in full: one per kind and surface. */
const DEFAULTS: Array<[GlassThumbKind, GlassThumbAppearance, GlassThumbLook]> = [
  [
    "switch",
    "light",
    {
      ...SHARED,
      growX: 0.45,
      growY: 0.325,
      dark: 0,
      shoulderShade: 0.16,
      endShade: 0.0945,
      shine: 0.165,
      sheen: 0.099,
      rimShade: 0.16,
      hairlineCap: 0.3,
      shadow: 0.13,
    },
  ],
  [
    "switch",
    "dark",
    {
      ...SHARED,
      growX: 0.45,
      growY: 0.325,
      dark: 1,
      shoulderShade: 0.16,
      endShade: 0.19575,
      shine: 0.22,
      sheen: 0.0825,
      rimShade: 0.4,
      hairlineCap: 0,
      shadow: 0.33,
    },
  ],
  [
    "slider",
    "light",
    {
      ...SHARED,
      growX: 10.5 / 37,
      growY: 7 / 24,
      dark: 0,
      shoulderShade: 0.05,
      endShade: 0.07,
      shine: 0.165,
      sheen: 0.099,
      rimShade: 0.16,
      hairlineCap: 0.3,
      shadow: 0.13,
    },
  ],
  [
    "slider",
    "dark",
    {
      ...SHARED,
      growX: 10.5 / 37,
      growY: 7 / 24,
      dark: 1,
      shoulderShade: 0.05,
      endShade: 0.145,
      shine: 0.22,
      sheen: 0.0825,
      rimShade: 0.07,
      hairlineCap: 0,
      shadow: 0.33,
    },
  ],
];

describe("glassThumbLook", () => {
  it.each(DEFAULTS)("the %s on a %s surface has the documented numbers", (kind, appearance, expected) => {
    const look = glassThumbLook(kind, appearance);
    expect(Object.keys(look).sort()).toEqual(Object.keys(expected).sort());
    for (const key of GLASS_THUMB_LOOK_KEYS) expect(look[key], key).toBeCloseTo(expected[key], 12);
  });

  it("is the light look when no surface is named", () => {
    expect(glassThumbLook("switch")).toEqual(glassThumbLook("switch", "light"));
    expect(glassThumbLook("slider")).toEqual(glassThumbLook("slider", "light"));
    expect(glassThumbLook("switch").dark).toBe(0);
  });

  it("hands back a new object every time, so a caller can change its copy", () => {
    const first = glassThumbLook("switch");
    first.veil = 0.9;
    expect(glassThumbLook("switch").veil).toBe(0.1);
  });

  it("grows a 32 x 20 switch face into a 50 x 33 lens, and a 37 x 24 slider thumb into 58 x 38", () => {
    const toggle = glassThumbLook("switch");
    expect(32 + 2 * toggle.growX * 20).toBeCloseTo(50, 12);
    expect(20 + 2 * toggle.growY * 20).toBeCloseTo(33, 12);
    const slider = glassThumbLook("slider");
    expect(37 + 2 * slider.growX * 37).toBeCloseTo(58, 12);
    expect(24 + 2 * slider.growY * 24).toBeCloseTo(38, 12);
  });

  it("shades the ends of a switch 35% more than those of a slider", () => {
    for (const appearance of ["light", "dark"] as const) {
      const ratio =
        glassThumbLook("switch", appearance).endShade / glassThumbLook("slider", appearance).endShade;
      expect(ratio).toBeCloseTo(1.35, 12);
    }
  });
});

describe("the library's own lens in a default look", () => {
  it.each(DEFAULTS)("is off for the %s on a %s surface", (kind, appearance) => {
    const look = glassThumbLook(kind, appearance);
    for (const key of ["scaleX", "scaleY", "chroma", "glow", "edge", "blur"] as const) {
      expect(look[key], key).toBe(0);
    }
  });

  it("is shaped by the engine's own defaults where the classic thumb has none", () => {
    const look = glassThumbLook("slider");
    for (const key of ["splay", "glowSpread", "glowExponent", "edgeExponent", "specularRotation"] as const) {
      expect(look[key], key).toBe(DEFAULT_LENS_PARAMS[key]);
    }
    expect(look.maxSlope).toBe(DEFAULT_LENS_PARAMS.maxSlope);
  });
});

describe("THUMB_REST_RIM", () => {
  it("is the resting rim every thumb shares", () => {
    expect(THUMB_REST_RIM).toEqual({ bezel: 15, pull: 1 / 3, falloff: 2.5, dispersion: 0.22 });
  });
});

describe("GLASS_THUMB_LOOK_KEYS", () => {
  it("lists every number of the look once, in the order the interface declares them", () => {
    expect(GLASS_THUMB_LOOK_KEYS).toEqual([
      "growX",
      "growY",
      "smoothing",
      "dark",
      "pinchX",
      "pinchY",
      "squeeze",
      "enter",
      "rimBand",
      "rimBend",
      "dispersion",
      "veil",
      "vivid",
      "shoulderShade",
      "endShade",
      "reflect",
      "shine",
      "sheen",
      "rimShade",
      "hairline",
      "hairlineCap",
      "hairlineWidth",
      "shadow",
      "shadowOffset",
      "shadowBlur",
      "shadowWidth",
      "scaleX",
      "scaleY",
      "chroma",
      "glow",
      "edge",
      "blur",
      "depth",
      "dome",
      "splay",
      "glowSpread",
      "glowExponent",
      "edgeExponent",
      "specularRotation",
      "maxSlope",
    ]);
  });

  it.each(DEFAULTS)("covers exactly what the %s look on a %s surface holds", (kind, appearance) => {
    const look = glassThumbLook(kind, appearance);
    expect([...GLASS_THUMB_LOOK_KEYS].sort()).toEqual(Object.keys(look).sort());
    expect(new Set(GLASS_THUMB_LOOK_KEYS).size).toBe(GLASS_THUMB_LOOK_KEYS.length);
    for (const key of GLASS_THUMB_LOOK_KEYS) expect(Number.isFinite(look[key]), key).toBe(true);
  });
});

describe("resolveGlassThumbLook", () => {
  it.each([undefined, null, {}])("is the default look with overrides %s", (overrides) => {
    expect(resolveGlassThumbLook("switch", "dark", overrides)).toEqual(glassThumbLook("switch", "dark"));
    expect(resolveGlassThumbLook("slider", "light", overrides)).toEqual(glassThumbLook("slider"));
  });

  it("defaults to the light surface", () => {
    expect(resolveGlassThumbLook("slider")).toEqual(glassThumbLook("slider", "light"));
    expect(resolveGlassThumbLook("slider", undefined, { veil: 0.5 }).dark).toBe(0);
  });

  it("lays the overrides over the default, and leaves the rest alone", () => {
    const look = resolveGlassThumbLook("switch", "light", { veil: 0.4, shadow: 0, growX: 1.5, dark: 1 });
    expect(look).toEqual({ ...glassThumbLook("switch"), veil: 0.4, shadow: 0, growX: 1.5, dark: 1 });
  });

  it("takes every number of the look", () => {
    const overrides = Object.fromEntries(GLASS_THUMB_LOOK_KEYS.map((key, index) => [key, -(index + 1) / 8]));
    expect(resolveGlassThumbLook("slider", "dark", overrides)).toEqual(overrides);
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["undefined", undefined],
    ["null", null],
    ["a string", "0.5"],
    ["an object", { value: 1 }],
  ])("ignores %s", (_name, value) => {
    const overrides = { veil: value, shine: 0.5 } as unknown as Partial<GlassThumbLook>;
    const look = resolveGlassThumbLook("switch", "light", overrides);
    expect(look).toEqual({ ...glassThumbLook("switch"), shine: 0.5 });
  });

  it("ignores keys the look does not have", () => {
    const overrides = { bogus: 3, veil: 0.2 } as unknown as Partial<GlassThumbLook>;
    const look = resolveGlassThumbLook("switch", "light", overrides);
    expect(look).toEqual({ ...glassThumbLook("switch"), veil: 0.2 });
    expect("bogus" in look).toBe(false);
  });

  it("does not change the overrides, and hands back a look of its own", () => {
    const overrides = { veil: 0.4 };
    const look = resolveGlassThumbLook("switch", "light", overrides);
    look.veil = 0.9;
    expect(overrides).toEqual({ veil: 0.4 });
    expect(resolveGlassThumbLook("switch", "light", overrides).veil).toBe(0.4);
  });
});

describe("thumbFit", () => {
  it("is 1 for a lens 84 px tall, and scales with it", () => {
    expect(thumbFit(42)).toBe(1);
    expect(thumbFit(21)).toBe(0.5);
    expect(thumbFit(52.5)).toBe(1.25);
  });

  it("never goes below a quarter or above one and a half", () => {
    expect(thumbFit(10.5)).toBe(0.25);
    expect(thumbFit(5)).toBe(0.25);
    expect(thumbFit(0)).toBe(0.25);
    expect(thumbFit(-40)).toBe(0.25);
    expect(thumbFit(63)).toBe(1.5);
    expect(thumbFit(400)).toBe(1.5);
  });
});

describe("thumbBleed", () => {
  const look = glassThumbLook("switch");

  it("covers the shadow below a lifted lens: 2.5 sigma of blur plus the offset, scaled with the lens", () => {
    // 2.5 * 9 + 19 = 41.5 px on a lens 84 px tall.
    expect(thumbBleed(look, 84)).toBe(42);
    // The 33 px lens of a switch: 41.5 * 16.5 / 42 = 16.3.
    expect(thumbBleed(look, 33)).toBe(17);
    // The 38 px lens of a slider: 41.5 * 19 / 42 = 18.8.
    expect(thumbBleed(glassThumbLook("slider"), 38)).toBe(19);
  });

  it("stops growing, and shrinking, where the fit does", () => {
    expect(thumbBleed(look, 126)).toBe(63);
    expect(thumbBleed(look, 1000)).toBe(63);
    expect(thumbBleed(look, 21)).toBe(11);
    expect(thumbBleed(look, 2)).toBe(11);
    expect(thumbBleed(look, 0)).toBe(11);
    expect(thumbBleed(look, -10)).toBe(11);
  });

  it("is a whole number of px, rounded up", () => {
    // 41.5 * 0.5 = 20.75.
    expect(thumbBleed(look, 42)).toBe(21);
    // Exactly 20: nothing to round.
    expect(thumbBleed({ shadowBlur: 4, shadowOffset: 10, hairlineWidth: 0.85 }, 84)).toBe(20);
  });

  it("always leaves room for the hairline, and never less than 2 px", () => {
    expect(thumbBleed({ shadowBlur: 0, shadowOffset: 0, hairlineWidth: 0.85 }, 84)).toBe(2);
    expect(thumbBleed({ shadowBlur: 0, shadowOffset: 0, hairlineWidth: 0 }, 84)).toBe(2);
    expect(thumbBleed({ shadowBlur: 0, shadowOffset: 0, hairlineWidth: 1 }, 84)).toBe(2);
    expect(thumbBleed({ shadowBlur: 0, shadowOffset: 0, hairlineWidth: 2.5 }, 84)).toBe(4);
    expect(thumbBleed({ shadowBlur: 0, shadowOffset: 0, hairlineWidth: 3 }, 84)).toBe(4);
    // The larger of the two, not their sum.
    expect(thumbBleed({ shadowBlur: 1, shadowOffset: 0.5, hairlineWidth: 5 }, 84)).toBe(6);
    expect(thumbBleed({ shadowBlur: 1, shadowOffset: 4.5, hairlineWidth: 5 }, 84)).toBe(7);
  });

  it("counts a negative blur or offset as none", () => {
    expect(thumbBleed({ shadowBlur: -9, shadowOffset: -19, hairlineWidth: 0.85 }, 84)).toBe(2);
    expect(thumbBleed({ shadowBlur: -9, shadowOffset: 19, hairlineWidth: 0.85 }, 84)).toBe(19);
    expect(thumbBleed({ shadowBlur: 4, shadowOffset: -19, hairlineWidth: 0.85 }, 84)).toBe(10);
  });
});

describe("glassThumbOpticsFromLens", () => {
  it("picks the settings a look shares with a lens, by name", () => {
    expect(
      glassThumbOpticsFromLens({
        scaleX: 12,
        scaleY: -8,
        chroma: 2,
        glow: 0.4,
        edge: 0.3,
        blur: 1.5,
        depth: 20,
        dome: 60,
        splay: 0.5,
        glowSpread: 0.3,
        glowExponent: 2,
        edgeExponent: 0.9,
        specularRotation: 100,
        maxSlope: 3,
      }),
    ).toEqual({
      scaleX: 12,
      scaleY: -8,
      chroma: 2,
      glow: 0.4,
      edge: 0.3,
      blur: 1.5,
      depth: 20,
      dome: 60,
      splay: 0.5,
      glowSpread: 0.3,
      glowExponent: 2,
      edgeExponent: 0.9,
      specularRotation: 100,
      maxSlope: 3,
    });
  });

  it("leaves out what the lens does not say, and what is not a thumb's", () => {
    expect(glassThumbOpticsFromLens({ chroma: 3, width: 40, height: 20, radius: 9, mapSize: 64 })).toEqual({
      chroma: 3,
    });
    expect(glassThumbOpticsFromLens({})).toEqual({});
    expect(glassThumbOpticsFromLens(null)).toEqual({});
    expect(glassThumbOpticsFromLens(undefined)).toEqual({});
  });

  it("ignores values that are not finite numbers", () => {
    expect(
      glassThumbOpticsFromLens({
        scaleX: Number.NaN,
        scaleY: Number.POSITIVE_INFINITY,
        chroma: "2" as unknown as number,
        glow: 0,
      }),
    ).toEqual({ glow: 0 });
  });

  it("names every lens setting of the look, each of them a LensParams field with a limit", () => {
    expect(GLASS_THUMB_OPTICS_KEYS).toEqual(GLASS_THUMB_LOOK_KEYS.slice(-GLASS_THUMB_OPTICS_KEYS.length));
    for (const key of GLASS_THUMB_OPTICS_KEYS) expect(LENS_PARAM_LIMITS[key], key).toBeDefined();
  });

  it("laid over a default look, a default lens's shape leaves the thumb as it was", () => {
    // Only the amounts turn the lens on: a look that takes a lens's shape settings is still the default.
    const look = {
      ...glassThumbLook("switch"),
      ...glassThumbOpticsFromLens({ splay: 0.3, depth: 30, dome: 50 }),
    };
    expect(resolveThumbOptics(look, { hx: 20, hy: 12, radius: 12 })).toBeNull();
  });
});
