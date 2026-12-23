import { describe, expect, it } from "vitest";

import { DEFAULT_LENS_PARAMS, LENS_PARAM_LIMITS } from "../engine/defaults";
import { GLASS_THUMB_OPTICS_KEYS } from "../thumb/look";
import { resolveThumbOptics } from "../thumb/optics";
import {
  GLASS_SURFACE_LOOK_KEYS,
  SURFACE_CLEAR_PANEL_FROST,
  glassSurfaceLook,
  glassSurfaceOpticsFromLens,
  mixGlassSurfaceLook,
  resolveGlassSurfaceLook,
  surfaceBleed,
  surfaceBlurRadiusPx,
  surfaceFrost,
  surfaceFrostGamma,
  surfacePanelAmount,
  type GlassSurfaceAppearance,
  type GlassSurfaceLook,
  type GlassSurfaceLookOptions,
  type GlassSurfaceMaterial,
} from "./look";

/** The numbers every default look shares, for a control-sized box that rests on the page. */
const SHARED = {
  smoothing: 1,
  dim: 0,
  // The rim.
  bezel: 15,
  pull: 1 / 3,
  falloff: 2.5,
  // No colour over the face.
  tintColorR: 1,
  tintColorG: 1,
  tintColorB: 1,
  tintColor: 0,
  hairlineWidth: 0.85,
  // A control's shadow: faint and tight.
  shadow: 0.012,
  shadowX: 0,
  shadowY: 7,
  shadowBlur: 4.4,
  shadowSpread: 0,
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

/** The reference library's two materials on its two appearances, written out in full. */
const DEFAULTS: Array<[GlassSurfaceMaterial, GlassSurfaceAppearance, GlassSurfaceLook]> = [
  [
    "regular",
    "light",
    {
      ...SHARED,
      frost: 10,
      frostGamma: 1.4,
      dispersion: 0,
      lift: 128 / 255,
      gain: 0.55,
      curve: 0.06,
      saturation: 1.08,
      shine: 0.198,
      sheen: 0.099,
      pressLight: 0.3,
      hairline: 0.38,
      hairlineCap: 0.3,
    },
  ],
  [
    "regular",
    "dark",
    {
      ...SHARED,
      frost: 10,
      frostGamma: 0.8,
      dispersion: 0,
      lift: 20 / 255,
      gain: 0.86,
      curve: 0.42,
      saturation: 1.28,
      shine: 0.275,
      sheen: 0.0825,
      pressLight: 0.18,
      hairline: 0.46,
      hairlineCap: 0,
    },
  ],
  [
    "clear",
    "light",
    {
      ...SHARED,
      frost: 0,
      frostGamma: 1.4,
      dispersion: 0.22,
      lift: 0,
      gain: 1,
      curve: 0,
      saturation: 1,
      shine: 0.165,
      sheen: 0.099,
      pressLight: 0.3,
      hairline: 0.34,
      hairlineCap: 0.3,
    },
  ],
  [
    "clear",
    "dark",
    {
      ...SHARED,
      frost: 0,
      frostGamma: 0.8,
      dispersion: 0.22,
      lift: 0,
      gain: 1,
      curve: 0,
      saturation: 1,
      shine: 0.22,
      sheen: 0.0825,
      pressLight: 0.18,
      hairline: 0.34,
      hairlineCap: 0,
    },
  ],
];

const SHADOW_KEYS = ["shadow", "shadowX", "shadowY", "shadowBlur", "shadowSpread"] as const;
type Shadow = Pick<GlassSurfaceLook, (typeof SHADOW_KEYS)[number]>;

function shadowOf(options: GlassSurfaceLookOptions): Shadow {
  const look = glassSurfaceLook(options);
  return {
    shadow: look.shadow,
    shadowX: look.shadowX,
    shadowY: look.shadowY,
    shadowBlur: look.shadowBlur,
    shadowSpread: look.shadowSpread,
  };
}

function expectShadow(options: GlassSurfaceLookOptions, expected: Shadow): void {
  const shadow = shadowOf(options);
  for (const key of SHADOW_KEYS) expect(shadow[key], key).toBeCloseTo(expected[key], 12);
}

function expectLook(look: GlassSurfaceLook, expected: GlassSurfaceLook): void {
  expect(Object.keys(look).sort()).toEqual(Object.keys(expected).sort());
  for (const key of GLASS_SURFACE_LOOK_KEYS) expect(look[key], key).toBeCloseTo(expected[key], 12);
}

describe("glassSurfaceLook", () => {
  it.each(DEFAULTS)("%s glass on a %s page has the reference's numbers", (material, appearance, expected) => {
    expectLook(glassSurfaceLook({ material, appearance }), expected);
  });

  it("is regular glass on a light page when nothing is said", () => {
    const regularLight = DEFAULTS[0][2];
    expectLook(glassSurfaceLook(), regularLight);
    expectLook(glassSurfaceLook({}), regularLight);
    expect(glassSurfaceLook({ appearance: "light" })).toEqual(glassSurfaceLook());
    expect(glassSurfaceLook({ material: "regular" })).toEqual(glassSurfaceLook());
  });

  it("takes anything that is not dark as light, and anything that is not clear as regular", () => {
    const odd = { appearance: "dusk", material: "frosted" } as unknown as GlassSurfaceLookOptions;
    expect(glassSurfaceLook(odd)).toEqual(glassSurfaceLook());
    expect(glassSurfaceLook({ appearance: "dark" }).frostGamma).toBe(0.8);
    expect(glassSurfaceLook({ material: "clear" }).lift).toBe(0);
  });

  it("hands back a new object every time, so a caller can change its copy", () => {
    const first = glassSurfaceLook();
    first.frost = 99;
    first.shadow = 1;
    expect(glassSurfaceLook().frost).toBe(10);
    expect(glassSurfaceLook().shadow).toBeCloseTo(0.012, 12);
    const clear = glassSurfaceLook({ material: "clear" });
    clear.dispersion = 0.9;
    clear.bezel = 2;
    expect(glassSurfaceLook({ material: "clear" }).dispersion).toBe(0.22);
    expect(glassSurfaceLook({ material: "regular" }).bezel).toBe(15);
  });

  it("gives regular glass the rim's bend without its colour fringes, and a stronger rim light and hairline", () => {
    for (const appearance of ["light", "dark"] as const) {
      const regular = glassSurfaceLook({ appearance });
      const clear = glassSurfaceLook({ material: "clear", appearance });
      expect(regular.dispersion).toBe(0);
      expect(clear.dispersion).toBe(0.22);
      for (const key of ["bezel", "pull", "falloff", "sheen", "hairlineCap", "pressLight"] as const) {
        expect(regular[key], key).toBe(clear[key]);
      }
      expect(regular.shine).toBeGreaterThan(clear.shine);
      expect(regular.hairline).toBeGreaterThan(clear.hairline);
    }
  });

  it("leaves clear glass without a tone: no lift, and a curve that changes nothing", () => {
    for (const appearance of ["light", "dark"] as const) {
      const clear = glassSurfaceLook({ material: "clear", appearance });
      expect([clear.lift, clear.gain, clear.curve, clear.saturation]).toEqual([0, 1, 0, 1]);
    }
  });
});

describe("how tinted regular glass is", () => {
  const face = (options: GlassSurfaceLookOptions) => {
    const look = glassSurfaceLook(options);
    return [look.frost, look.lift, look.gain, look.curve, look.saturation];
  };
  const expectFace = (options: GlassSurfaceLookOptions, expected: number[]) => {
    const got = face(options);
    for (let i = 0; i < expected.length; i += 1) expect(got[i], `number ${i}`).toBeCloseTo(expected[i], 12);
  };

  it("at 0.5, the default, is the face as the reference gives it", () => {
    expect(glassSurfaceLook({ tintAmount: 0.5 })).toEqual(glassSurfaceLook());
    expect(glassSurfaceLook({ tintAmount: 0.5, appearance: "dark" })).toEqual(
      glassSurfaceLook({ appearance: "dark" }),
    );
  });

  it("at 0 is clearer: less frost, a fainter lift on light glass, a wider curve, more saturation", () => {
    // Light: frost 10 x 0.6, lift 128 x 0.75, gain and curve x 1.25, saturation x 1.2.
    expectFace({ tintAmount: 0 }, [6, 96 / 255, 0.6875, 0.075, 1.296]);
    // Dark: the lift stays, gain and curve x 1.15.
    expectFace({ tintAmount: 0, appearance: "dark" }, [6, 20 / 255, 0.989, 0.483, 1.536]);
  });

  it("at 1 is milkier in light and darker in dark: more frost, a narrower curve, less saturation", () => {
    // Light: frost 10 x 1.4, lift 128 x 1.25, gain and curve x 0.75, saturation x 0.8.
    expectFace({ tintAmount: 1 }, [14, 160 / 255, 0.4125, 0.045, 0.864]);
    // Dark: the lift stays, gain and curve x 0.85.
    expectFace({ tintAmount: 1, appearance: "dark" }, [14, 20 / 255, 0.731, 0.357, 1.024]);
  });

  it("moves evenly between the ends", () => {
    // Light at 0.75: frost x 1.2, lift x 1.125, gain and curve x 0.875, saturation x 0.9.
    expectFace({ tintAmount: 0.75 }, [12, 144 / 255, 0.48125, 0.0525, 0.972]);
    // Dark at 0.25: frost x 0.8, gain and curve x 1.075, saturation x 1.1.
    expectFace({ tintAmount: 0.25, appearance: "dark" }, [8, 20 / 255, 0.9245, 0.4515, 1.408]);
  });

  it("stops at 0 and at 1", () => {
    expect(glassSurfaceLook({ tintAmount: -3 })).toEqual(glassSurfaceLook({ tintAmount: 0 }));
    expect(glassSurfaceLook({ tintAmount: 7 })).toEqual(glassSurfaceLook({ tintAmount: 1 }));
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined])(
    "takes %s as the default",
    (tintAmount) => {
      expect(glassSurfaceLook({ tintAmount })).toEqual(glassSurfaceLook());
      expect(glassSurfaceLook({ tintAmount, appearance: "dark" })).toEqual(
        glassSurfaceLook({ appearance: "dark" }),
      );
    },
  );

  it("changes the face only: the rim, the lighting and the shadow stay", () => {
    for (const appearance of ["light", "dark"] as const) {
      const base = glassSurfaceLook({ appearance });
      for (const tintAmount of [0, 1]) {
        const look = glassSurfaceLook({ appearance, tintAmount });
        for (const key of GLASS_SURFACE_LOOK_KEYS) {
          if (["frost", "lift", "gain", "curve", "saturation"].includes(key)) continue;
          expect(look[key], key).toBe(base[key]);
        }
      }
    }
  });

  it("is not clear glass's to take", () => {
    for (const appearance of ["light", "dark"] as const) {
      const clear = glassSurfaceLook({ material: "clear", appearance });
      expect(glassSurfaceLook({ material: "clear", appearance, tintAmount: 0 })).toEqual(clear);
      expect(glassSurfaceLook({ material: "clear", appearance, tintAmount: 1 })).toEqual(clear);
    }
  });
});

describe("surfacePanelAmount", () => {
  it("is 0 at a control's size, 1 at a panel's, and even between", () => {
    expect(surfacePanelAmount(64)).toBe(0);
    expect(surfacePanelAmount(88)).toBe(0.25);
    expect(surfacePanelAmount(112)).toBe(0.5);
    expect(surfacePanelAmount(136)).toBe(0.75);
    expect(surfacePanelAmount(160)).toBe(1);
  });

  it("stays 0 below 64 px and 1 above 160 px", () => {
    expect(surfacePanelAmount(63)).toBe(0);
    expect(surfacePanelAmount(20)).toBe(0);
    expect(surfacePanelAmount(0)).toBe(0);
    expect(surfacePanelAmount(-50)).toBe(0);
    expect(surfacePanelAmount(161)).toBe(1);
    expect(surfacePanelAmount(4000)).toBe(1);
  });
});

describe("the shadow of resting glass", () => {
  it("is a control's up to 64 px: faint and tight", () => {
    const control = { shadow: 0.012, shadowX: 0, shadowY: 7, shadowBlur: 4.4, shadowSpread: 0 };
    expectShadow({ width: 64, height: 64 }, control);
    expectShadow({ width: 120, height: 44 }, control);
    expectShadow({ width: 1, height: 1 }, control);
    expectShadow({ width: 0, height: 0 }, control);
    expectShadow({ width: -40, height: -40 }, control);
  });

  it("is softer and wider on larger glass, evenly up to 160 px", () => {
    // A quarter of the way: 0.012 + 0.012, 7.25, twice a sigma of 2.2 + 2.45.
    expectShadow(
      { width: 88, height: 88 },
      { shadow: 0.024, shadowX: 0, shadowY: 7.25, shadowBlur: 9.3, shadowSpread: 0 },
    );
    // Halfway: twice a sigma of 7.1.
    expectShadow(
      { width: 112, height: 112 },
      { shadow: 0.036, shadowX: 0, shadowY: 7.5, shadowBlur: 14.2, shadowSpread: 0 },
    );
    // A panel: twice a sigma of 12.
    expectShadow(
      { width: 160, height: 160 },
      { shadow: 0.06, shadowX: 0, shadowY: 8, shadowBlur: 24, shadowSpread: 0 },
    );
  });

  it("stops growing at 160 px", () => {
    const panel = { shadow: 0.06, shadowX: 0, shadowY: 8, shadowBlur: 24, shadowSpread: 0 };
    expectShadow({ width: 161, height: 161 }, panel);
    expectShadow({ width: 900, height: 2000 }, panel);
  });

  it("goes by the shorter side, whichever that is", () => {
    const half = shadowOf({ width: 112, height: 112 });
    expect(shadowOf({ width: 112, height: 700 })).toEqual(half);
    expect(shadowOf({ width: 700, height: 112 })).toEqual(half);
    expect(shadowOf({ width: 700, height: 40 })).toEqual(shadowOf({ width: 40, height: 40 }));
  });

  it("counts a side that is missing or not a number as nothing", () => {
    const control = shadowOf({});
    expect(control.shadow).toBeCloseTo(0.012, 12);
    expect(shadowOf({ width: 160 })).toEqual(control);
    expect(shadowOf({ height: 160 })).toEqual(control);
    expect(shadowOf({ width: Number.NaN, height: 160 })).toEqual(control);
    expect(shadowOf({ width: 160, height: Number.POSITIVE_INFINITY })).toEqual(control);
  });

  it("is the same on a light and a dark page, for either material", () => {
    for (const size of [40, 112, 300]) {
      const light = shadowOf({ width: size, height: size });
      expect(shadowOf({ width: size, height: size, appearance: "dark" })).toEqual(light);
      expect(shadowOf({ width: size, height: size, material: "clear" })).toEqual(light);
    }
  });
});

describe("the shadow of floating glass", () => {
  it("is an open panel's: deep and wide, darker on a dark page", () => {
    expectShadow(
      { floating: true },
      { shadow: 0.12, shadowX: 0, shadowY: 8, shadowBlur: 48, shadowSpread: 0 },
    );
    expectShadow(
      { floating: true, appearance: "dark" },
      { shadow: 0.18, shadowX: 0, shadowY: 8, shadowBlur: 48, shadowSpread: 0 },
    );
  });

  it("does not depend on the size or on the lift", () => {
    const floating = shadowOf({ floating: true });
    expect(shadowOf({ floating: true, width: 30, height: 30 })).toEqual(floating);
    expect(shadowOf({ floating: true, width: 500, height: 500 })).toEqual(floating);
    expect(shadowOf({ floating: true, shadowLift: 0.3 })).toEqual(floating);
    expect(shadowOf({ floating: true, material: "clear" })).toEqual(floating);
  });

  it("gives floating clear glass a little frost, for the text it carries", () => {
    expect(SURFACE_CLEAR_PANEL_FROST).toBe(3);
    expect(glassSurfaceLook({ material: "clear", floating: true }).frost).toBe(3);
    expect(glassSurfaceLook({ material: "clear", floating: true, appearance: "dark" }).frost).toBe(3);
    expect(glassSurfaceLook({ material: "clear", floating: false }).frost).toBe(0);
    expect(glassSurfaceLook({ material: "clear" }).frost).toBe(0);
    // Regular glass keeps its own.
    expect(glassSurfaceLook({ floating: true }).frost).toBe(10);
  });

  it("changes nothing else", () => {
    for (const [material, appearance] of DEFAULTS) {
      const resting = glassSurfaceLook({ material, appearance });
      const floating = glassSurfaceLook({ material, appearance, floating: true });
      for (const key of GLASS_SURFACE_LOOK_KEYS) {
        if ((SHADOW_KEYS as readonly string[]).includes(key)) continue;
        if (material === "clear" && key === "frost") continue;
        expect(floating[key], key).toBe(resting[key]);
      }
    }
  });
});

describe("the shadow as glass lifts", () => {
  it("moves from resting glass's towards floating glass's by the lift", () => {
    // Halfway from a control's (0.012, 7, 4.4) to a light panel's (0.12, 8, 48).
    expectShadow(
      { shadowLift: 0.5 },
      { shadow: 0.066, shadowX: 0, shadowY: 7.5, shadowBlur: 26.2, shadowSpread: 0 },
    );
    // A quarter of the way from a 160 px box's (0.06, 8, 24) to a dark panel's (0.18, 8, 48).
    expectShadow(
      { shadowLift: 0.25, appearance: "dark", width: 160, height: 160 },
      { shadow: 0.09, shadowX: 0, shadowY: 8, shadowBlur: 30, shadowSpread: 0 },
    );
    // A tenth of the way from a 112 px box's (0.036, 7.5, 14.2) to a light panel's.
    expectShadow(
      { shadowLift: 0.1, width: 112, height: 112 },
      { shadow: 0.0444, shadowX: 0, shadowY: 7.55, shadowBlur: 17.58, shadowSpread: 0 },
    );
  });

  it("at 1 is floating glass's shadow, on glass that is otherwise resting", () => {
    expectShadow({ shadowLift: 1 }, shadowOf({ floating: true }));
    expectShadow({ shadowLift: 1, appearance: "dark" }, shadowOf({ floating: true, appearance: "dark" }));
    // Still resting: clear glass gets no panel frost from a lift.
    expect(glassSurfaceLook({ material: "clear", shadowLift: 1 }).frost).toBe(0);
  });

  it("stops at 0 and at 1", () => {
    expect(shadowOf({ shadowLift: -2 })).toEqual(shadowOf({}));
    expect(shadowOf({ shadowLift: 0 })).toEqual(shadowOf({}));
    expect(shadowOf({ shadowLift: 5 })).toEqual(shadowOf({ shadowLift: 1 }));
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, undefined])("takes a lift of %s as none", (shadowLift) => {
    expect(shadowOf({ shadowLift })).toEqual(shadowOf({}));
    expect(shadowOf({ shadowLift, width: 200, height: 200 })).toEqual(shadowOf({ width: 200, height: 200 }));
  });
});

describe("the library's own lens in a default look", () => {
  it.each(DEFAULTS)("is off for %s glass on a %s page", (material, appearance) => {
    for (const floating of [false, true]) {
      const look = glassSurfaceLook({ material, appearance, floating });
      for (const key of ["scaleX", "scaleY", "chroma", "glow", "edge", "blur"] as const) {
        expect(look[key], key).toBe(0);
      }
      expect(resolveThumbOptics(look, { hx: 60, hy: 22, radius: 22 })).toBeNull();
    }
  });

  it("is shaped by the engine's own defaults", () => {
    const look = glassSurfaceLook();
    for (const key of [
      "splay",
      "glowSpread",
      "glowExponent",
      "edgeExponent",
      "specularRotation",
      "maxSlope",
    ] as const) {
      expect(look[key], key).toBe(DEFAULT_LENS_PARAMS[key]);
    }
  });
});

describe("GLASS_SURFACE_LOOK_KEYS", () => {
  it("lists every number of the look once, in the order the interface declares them", () => {
    expect(GLASS_SURFACE_LOOK_KEYS).toEqual([
      "smoothing",
      "frost",
      "frostGamma",
      "dim",
      "bezel",
      "pull",
      "falloff",
      "dispersion",
      "lift",
      "gain",
      "curve",
      "saturation",
      "tintColorR",
      "tintColorG",
      "tintColorB",
      "tintColor",
      "shine",
      "sheen",
      "pressLight",
      "hairline",
      "hairlineCap",
      "hairlineWidth",
      "shadow",
      "shadowX",
      "shadowY",
      "shadowBlur",
      "shadowSpread",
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

  it.each(DEFAULTS)("covers exactly what a %s look on a %s page holds", (material, appearance) => {
    for (const floating of [false, true]) {
      const look = glassSurfaceLook({ material, appearance, floating, shadowLift: 0.4 });
      expect([...GLASS_SURFACE_LOOK_KEYS].sort()).toEqual(Object.keys(look).sort());
      expect(new Set(GLASS_SURFACE_LOOK_KEYS).size).toBe(GLASS_SURFACE_LOOK_KEYS.length);
      for (const key of GLASS_SURFACE_LOOK_KEYS) expect(Number.isFinite(look[key]), key).toBe(true);
    }
  });

  it("ends with the lens settings a thumb's look has, in the same order", () => {
    expect(GLASS_SURFACE_LOOK_KEYS.slice(-GLASS_THUMB_OPTICS_KEYS.length)).toEqual([
      ...GLASS_THUMB_OPTICS_KEYS,
    ]);
  });
});

describe("resolveGlassSurfaceLook", () => {
  it.each([undefined, null, {}])("is the default look with overrides %s", (overrides) => {
    const dark = { appearance: "dark", width: 200, height: 120 } as const;
    expect(resolveGlassSurfaceLook(dark, overrides)).toEqual(glassSurfaceLook(dark));
    const clear = { material: "clear", floating: true } as const;
    expect(resolveGlassSurfaceLook(clear, overrides)).toEqual(glassSurfaceLook(clear));
  });

  it("is regular glass on a light page when no options are given", () => {
    expect(resolveGlassSurfaceLook()).toEqual(glassSurfaceLook());
    expect(resolveGlassSurfaceLook(undefined, { frost: 4 })).toEqual({ ...glassSurfaceLook(), frost: 4 });
  });

  it("lays the overrides over the default, and leaves the rest alone", () => {
    const look = resolveGlassSurfaceLook(
      { appearance: "dark" },
      { frost: 2, shadow: 0, lift: 0, tintColor: 0.5 },
    );
    expect(look).toEqual({
      ...glassSurfaceLook({ appearance: "dark" }),
      frost: 2,
      shadow: 0,
      lift: 0,
      tintColor: 0.5,
    });
  });

  it("takes every number of the look", () => {
    const overrides = Object.fromEntries(
      GLASS_SURFACE_LOOK_KEYS.map((key, index) => [key, -(index + 1) / 8]),
    );
    expect(resolveGlassSurfaceLook({ material: "clear", appearance: "dark" }, overrides)).toEqual(overrides);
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
    const overrides = { frost: value, shine: 0.5 } as unknown as Partial<GlassSurfaceLook>;
    expect(resolveGlassSurfaceLook({}, overrides)).toEqual({ ...glassSurfaceLook(), shine: 0.5 });
  });

  it("ignores keys the look does not have", () => {
    const overrides = { bogus: 3, veil: 0.4, frost: 2 } as unknown as Partial<GlassSurfaceLook>;
    const look = resolveGlassSurfaceLook({}, overrides);
    expect(look).toEqual({ ...glassSurfaceLook(), frost: 2 });
    expect("bogus" in look).toBe(false);
    expect("veil" in look).toBe(false);
  });

  it("does not change the overrides or the options, and hands back a look of its own", () => {
    const overrides = { frost: 4 };
    const options = { appearance: "dark", width: 90, height: 90 } as const;
    const look = resolveGlassSurfaceLook(options, overrides);
    look.frost = 0.9;
    look.gain = 0;
    expect(overrides).toEqual({ frost: 4 });
    expect(options).toEqual({ appearance: "dark", width: 90, height: 90 });
    expect(resolveGlassSurfaceLook(options, overrides)).toEqual({ ...glassSurfaceLook(options), frost: 4 });
  });
});

describe("mixGlassSurfaceLook", () => {
  /** A look with every number of it given by its place in the list. */
  const lookOf = (value: (index: number) => number): GlassSurfaceLook => {
    const look = glassSurfaceLook();
    GLASS_SURFACE_LOOK_KEYS.forEach((key, index) => {
      look[key] = value(index);
    });
    return look;
  };
  /** Two looks that differ in every number but one, some up and some down, each by its own amount. */
  const from = lookOf((index) => index * 2 - 20);
  const to = lookOf((index) => 100 - index * index);
  const light = glassSurfaceLook({ width: 44, height: 44 });
  const dark = glassSurfaceLook({ appearance: "dark", floating: true });

  it.each([0, -0, -0.25, -40, Number.NEGATIVE_INFINITY])("is the first look itself at %s", (t) => {
    expect(mixGlassSurfaceLook(from, to, t)).toBe(from);
    expect(mixGlassSurfaceLook(light, dark, t)).toBe(light);
  });

  it.each([1, 1.0001, 1.5, 2, 40])("is the second look itself at %s", (t) => {
    expect(mixGlassSurfaceLook(from, to, t)).toBe(to);
    expect(mixGlassSurfaceLook(light, dark, t)).toBe(dark);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("takes %s as no way at all: the first look itself", (t) => {
    expect(mixGlassSurfaceLook(from, to, t)).toBe(from);
  });

  it.each([0.25, 0.5, 0.75, 0.1, 0.999])(
    "at %s is every number that far from the first to the second",
    (t) => {
      const look = mixGlassSurfaceLook(from, to, t);
      expect(Object.keys(look).sort()).toEqual([...GLASS_SURFACE_LOOK_KEYS].sort());
      GLASS_SURFACE_LOOK_KEYS.forEach((key, index) => {
        const a = index * 2 - 20;
        const b = 100 - index * index;
        expect(look[key], key).toBeCloseTo(a + (b - a) * t, 9);
      });
    },
  );

  it("goes down as it goes up, and leaves alone what the two share", () => {
    const quarter = mixGlassSurfaceLook(from, to, 0.25);
    // The first number: a quarter of the way from -20 up to 100.
    expect(quarter.smoothing).toBe(10);
    // The last: a quarter of the way from 60 down to -1500.
    expect(quarter.maxSlope).toBe(-330);
    // The eleventh is 0 in both.
    expect(from.curve).toBe(to.curve);
    expect(quarter.curve).toBe(0);
  });

  it("halfway between a control on a light page and a panel on a dark one is half of each", () => {
    const half = mixGlassSurfaceLook(light, dark, 0.5);
    expect(half.frostGamma).toBeCloseTo(1.1, 12);
    expect(half.lift).toBeCloseTo(74 / 255, 12);
    expect(half.gain).toBeCloseTo(0.705, 12);
    expect(half.curve).toBeCloseTo(0.24, 12);
    expect(half.saturation).toBeCloseTo(1.18, 12);
    expect(half.shine).toBeCloseTo(0.2365, 12);
    expect(half.pressLight).toBeCloseTo(0.24, 12);
    expect(half.hairline).toBeCloseTo(0.42, 12);
    expect(half.hairlineCap).toBeCloseTo(0.15, 12);
    // The shadow, from a control's (0.012, 7, 4.4) to a dark panel's (0.18, 8, 48).
    expect(half.shadow).toBeCloseTo(0.096, 12);
    expect(half.shadowY).toBeCloseTo(7.5, 12);
    expect(half.shadowBlur).toBeCloseTo(26.2, 12);
    // What the two share stays.
    for (const key of ["smoothing", "frost", "bezel", "pull", "falloff", "depth", "splay"] as const) {
      expect(half[key], key).toBe(light[key]);
    }
  });

  it("is the same look from either end", () => {
    for (const t of [0.2, 0.5, 0.9]) {
      expectLook(mixGlassSurfaceLook(to, from, 1 - t), mixGlassSurfaceLook(from, to, t));
      expectLook(mixGlassSurfaceLook(dark, light, 1 - t), mixGlassSurfaceLook(light, dark, t));
    }
  });

  it("of a look and itself is that look", () => {
    expect(mixGlassSurfaceLook(dark, dark, 0.3)).toEqual(dark);
    expect(mixGlassSurfaceLook(from, from, 0.7)).toEqual(from);
  });

  it("is a look of its own anywhere between, however near an end", () => {
    for (const t of [Number.MIN_VALUE, 1e-9, 0.5, 1 - 1e-9]) {
      const look = mixGlassSurfaceLook(from, to, t);
      expect(look).not.toBe(from);
      expect(look).not.toBe(to);
    }
    // And all but that end.
    const nearFirst = mixGlassSurfaceLook(from, to, 1e-9);
    const nearSecond = mixGlassSurfaceLook(from, to, 1 - 1e-9);
    for (const key of GLASS_SURFACE_LOOK_KEYS) {
      expect(nearFirst[key], key).toBeCloseTo(from[key], 5);
      expect(nearSecond[key], key).toBeCloseTo(to[key], 5);
    }
  });

  it("changes neither look, and is the caller's to change", () => {
    const first = { ...light };
    const second = { ...dark };
    const look = mixGlassSurfaceLook(first, second, 0.4);
    expect(first).toEqual(light);
    expect(second).toEqual(dark);
    look.frost = 99;
    look.shadow = 1;
    expect(first).toEqual(light);
    expect(second).toEqual(dark);
    expect(mixGlassSurfaceLook(first, second, 0.4).frost).toBe(10);
  });
});

describe("glassSurfaceOpticsFromLens", () => {
  it("picks the settings a look shares with a lens, by name", () => {
    const lens = {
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
    };
    expect(glassSurfaceOpticsFromLens(lens)).toEqual(lens);
    expect(glassSurfaceOpticsFromLens(lens)).not.toBe(lens);
  });

  it("leaves out what the lens does not say, and what is not a look's", () => {
    expect(glassSurfaceOpticsFromLens({ chroma: 3, width: 40, height: 20, radius: 9, mapSize: 64 })).toEqual({
      chroma: 3,
    });
    expect(glassSurfaceOpticsFromLens({})).toEqual({});
    expect(glassSurfaceOpticsFromLens(null)).toEqual({});
    expect(glassSurfaceOpticsFromLens(undefined)).toEqual({});
  });

  it("ignores values that are not finite numbers", () => {
    expect(
      glassSurfaceOpticsFromLens({
        scaleX: Number.NaN,
        scaleY: Number.POSITIVE_INFINITY,
        depth: Number.NEGATIVE_INFINITY,
        chroma: "2" as unknown as number,
        glow: 0,
      }),
    ).toEqual({ glow: 0 });
  });

  it("names lens settings only: each of them a LensParams field with a limit, and a number of the look", () => {
    for (const key of Object.keys(glassSurfaceOpticsFromLens(DEFAULT_LENS_PARAMS))) {
      expect(LENS_PARAM_LIMITS[key as keyof typeof LENS_PARAM_LIMITS], key).toBeDefined();
      expect(GLASS_SURFACE_LOOK_KEYS).toContain(key);
    }
    expect(Object.keys(glassSurfaceOpticsFromLens(DEFAULT_LENS_PARAMS))).toEqual([
      ...GLASS_THUMB_OPTICS_KEYS,
    ]);
  });

  it("laid over a default look, a lens's shape alone leaves the surface as it was", () => {
    // Only the amounts turn the lens on.
    const look = {
      ...glassSurfaceLook(),
      ...glassSurfaceOpticsFromLens({ splay: 0.3, depth: 30, dome: 50 }),
    };
    expect(resolveThumbOptics(look, { hx: 60, hy: 22, radius: 12 })).toBeNull();
    const on = { ...glassSurfaceLook(), ...glassSurfaceOpticsFromLens({ scaleX: 12 }) };
    expect(resolveThumbOptics(on, { hx: 60, hy: 22, radius: 12 })).not.toBeNull();
  });
});

describe("surfaceBleed", () => {
  const none = { shadow: 0, shadowX: 0, shadowY: 0, shadowBlur: 0, shadowSpread: 0, hairlineWidth: 0.85 };
  /** A shadow of full strength, to be given a shape. */
  const cast = { ...none, shadow: 1 };

  it("covers the shadow: 2.5 sigma of blur plus its offset", () => {
    // A control's: 2.5 x 2.2 + 7 = 12.5.
    expect(surfaceBleed(glassSurfaceLook())).toBe(13);
    // A 160 px box's: 2.5 x 12 + 8.
    expect(surfaceBleed(glassSurfaceLook({ width: 160, height: 160 }))).toBe(38);
    // A floating panel's: 2.5 x 24 + 8.
    expect(surfaceBleed(glassSurfaceLook({ floating: true }))).toBe(68);
    expect(surfaceBleed(glassSurfaceLook({ floating: true, appearance: "dark", material: "clear" }))).toBe(
      68,
    );
  });

  it("counts the blur as CSS does: twice the Gaussian's sigma", () => {
    expect(surfaceBleed({ ...cast, shadowBlur: 8 })).toBe(10);
    expect(surfaceBleed({ ...cast, shadowBlur: 16 })).toBe(20);
  });

  it("goes by the larger of the two offsets, whichever way it points", () => {
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowX: 3, shadowY: 20 })).toBe(25);
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowX: 20, shadowY: 3 })).toBe(25);
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowX: -20, shadowY: 3 })).toBe(25);
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowX: 3, shadowY: -20 })).toBe(25);
  });

  it("adds a spread that grows the shadow, not one that shrinks it", () => {
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowY: 10, shadowSpread: 6 })).toBe(21);
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowY: 10, shadowSpread: -6 })).toBe(15);
  });

  it("counts a negative blur as none", () => {
    expect(surfaceBleed({ ...cast, shadowBlur: -8, shadowY: 10 })).toBe(10);
  });

  it("is a whole number of px, rounded up", () => {
    // 2.5 x 2 + 15: nothing to round.
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowY: 15 })).toBe(20);
    expect(surfaceBleed({ ...cast, shadowBlur: 4, shadowY: 15.01 })).toBe(21);
    // 2.5 x 1.5 + 3 = 6.75.
    expect(surfaceBleed({ ...cast, shadowBlur: 3, shadowY: 3 })).toBe(7);
  });

  it("leaves a shadow of no strength out", () => {
    const wide = { shadowX: 0, shadowY: 30, shadowBlur: 40, shadowSpread: 5, hairlineWidth: 0.85 };
    expect(surfaceBleed({ ...wide, shadow: 0 })).toBe(2);
    expect(surfaceBleed({ ...wide, shadow: -0.5 })).toBe(2);
    expect(surfaceBleed({ ...wide, shadow: 0.001 })).toBe(85);
  });

  it("always leaves room for the hairline, and never less than 2 px", () => {
    expect(surfaceBleed(none)).toBe(2);
    expect(surfaceBleed({ ...none, hairlineWidth: 0 })).toBe(2);
    expect(surfaceBleed({ ...none, hairlineWidth: 1 })).toBe(2);
    expect(surfaceBleed({ ...none, hairlineWidth: 2.5 })).toBe(4);
    expect(surfaceBleed({ ...none, hairlineWidth: 3 })).toBe(4);
    expect(surfaceBleed({ ...none, hairlineWidth: -4 })).toBe(2);
    // The larger of the hairline and the shadow, not their sum.
    expect(surfaceBleed({ ...cast, hairlineWidth: 5, shadowBlur: 1, shadowY: 0.5 })).toBe(6);
    expect(surfaceBleed({ ...cast, hairlineWidth: 5, shadowBlur: 1, shadowY: 6 })).toBe(8);
    // A faint shadow that reaches less than 2 px still leaves the 2.
    expect(surfaceBleed({ ...cast, shadowBlur: 0.4, shadowY: 0.5 })).toBe(2);
  });
});

describe("surfaceFrost", () => {
  it("is the look's frost, never negative", () => {
    expect(surfaceFrost({ frost: 10 })).toBe(10);
    expect(surfaceFrost({ frost: 0.25 })).toBe(0.25);
    expect(surfaceFrost({ frost: 0 })).toBe(0);
    expect(surfaceFrost({ frost: -3 })).toBe(0);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("is 0 for %s", (frost) => {
    expect(surfaceFrost({ frost })).toBe(0);
  });
});

describe("surfaceBlurRadiusPx", () => {
  const of = (frost: number, blur = 0, pixelRatio = 1) => surfaceBlurRadiusPx({ frost, blur }, pixelRatio);

  it("is the radius of the box that spreads as far as the frost's Gaussian", () => {
    // A box of radius r has variance r (r + 1) / 3: r = (sqrt(1 + 12 sigma^2) - 1) / 2.
    // Sigma 10: (sqrt(1201) - 1) / 2 = 16.83.
    expect(of(10)).toBe(17);
    // Sigma 3: (sqrt(109) - 1) / 2 = 4.72.
    expect(of(3)).toBe(5);
    // Sigma 6 and 14, the ends of regular glass's frost: 9.90 and 23.75.
    expect(of(6)).toBe(10);
    expect(of(14)).toBe(24);
    // Sigma 1: 1.30.
    expect(of(1)).toBe(1);
  });

  it("is 0 for a frost too faint to reach the next pixel, and for none", () => {
    expect(of(0)).toBe(0);
    // Sigma 0.4: 0.35.
    expect(of(0.4)).toBe(0);
    // Sigma 0.6: 0.65.
    expect(of(0.6)).toBe(1);
    // A box of radius 1/2 has a variance of 1/4: a sigma of half a px is where the first pixel comes in.
    expect(of(0.49)).toBe(0);
    expect(of(0.51)).toBe(1);
    expect(of(-10)).toBe(0);
    expect(of(Number.NaN)).toBe(0);
    expect(of(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("counts scene pixels: the same frost is a wider box on a denser scene", () => {
    // Sigma 20 scene px: 34.14. Sigma 30: 51.46. Sigma 15: 25.49.
    expect(of(10, 0, 2)).toBe(34);
    expect(of(10, 0, 3)).toBe(51);
    expect(of(10, 0, 1.5)).toBe(25);
    // Sigma 5: 8.17.
    expect(of(10, 0, 0.5)).toBe(8);
  });

  it.each([0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "treats a pixel ratio of %s as 1",
    (ratio) => {
      expect(of(10, 0, ratio)).toBe(17);
      expect(of(0, 6, ratio)).toBe(6);
    },
  );

  it("with no frost is the look's own blur, in whole scene pixels", () => {
    expect(of(0, 3)).toBe(3);
    expect(of(0, 1)).toBe(1);
    expect(of(0, 40)).toBe(40);
    expect(of(0, 3, 2)).toBe(6);
    expect(of(0, 2.5, 3)).toBe(8);
    // Rounded before it is counted: 0.4 scene px is none, 0.6 is one.
    expect(of(0, 0.2, 2)).toBe(0);
    expect(of(0, 0.3, 2)).toBe(1);
  });

  it("holds the blur to the range LensParams gives it", () => {
    expect(of(0, -5)).toBe(0);
    expect(of(0, 128)).toBe(128);
    expect(of(0, 500)).toBe(128);
    expect(of(0, Number.NaN)).toBe(0);
    expect(of(0, Number.POSITIVE_INFINITY)).toBe(0);
    expect(of(10, Number.NaN)).toBe(17);
    expect(of(10, -5)).toBe(17);
  });

  it("adds the two as blurs add: by their variances", () => {
    // 9 + 4 x 5 / 3 = 15.67: (sqrt(189) - 1) / 2 = 6.37. Alone they are 5 and 4.
    expect(of(3, 4)).toBe(6);
    // 100 + 10 x 11 / 3 = 136.67: (sqrt(1641) - 1) / 2 = 19.75.
    expect(of(10, 10)).toBe(20);
    // At 2x: 400 + 20 x 21 / 3 = 540: (sqrt(6481) - 1) / 2 = 39.75.
    expect(of(10, 10, 2)).toBe(40);
    // A frost too faint on its own still widens a blur: 0.36 + 2 / 3 = 1.03, 1.26 -> 1; with 0.9: 0.81 + 2 / 3, 1.69 -> 2.
    expect(of(0.6, 1)).toBe(1);
    expect(of(0.9, 1)).toBe(2);
  });

  it("is a whole number", () => {
    for (const frost of [0, 0.3, 1.7, 4.4, 10, 13.33]) {
      for (const blur of [0, 0.7, 3.2]) {
        for (const ratio of [1, 1.25, 2, 2.625]) {
          const radius = of(frost, blur, ratio);
          expect(Number.isInteger(radius)).toBe(true);
          expect(radius).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe("surfaceFrostGamma", () => {
  const of = (frostGamma: number, frost = 10, blur = 0, pixelRatio?: number) =>
    pixelRatio === undefined
      ? surfaceFrostGamma({ frost, frostGamma, blur })
      : surfaceFrostGamma({ frost, frostGamma, blur }, pixelRatio);

  it("is the look's gamma when something is blurred", () => {
    expect(surfaceFrostGamma(glassSurfaceLook())).toBe(1.4);
    expect(surfaceFrostGamma(glassSurfaceLook({ appearance: "dark" }))).toBe(0.8);
    expect(of(2.2)).toBe(2.2);
    expect(of(1)).toBe(1);
    // The look's own blur counts as much as its frost.
    expect(of(1.4, 0, 3)).toBe(1.4);
    expect(surfaceFrostGamma(glassSurfaceLook({ material: "clear", floating: true }))).toBe(1.4);
  });

  it("is 1, plain averaging, when nothing is blurred", () => {
    expect(surfaceFrostGamma(glassSurfaceLook({ material: "clear" }))).toBe(1);
    expect(surfaceFrostGamma(glassSurfaceLook({ material: "clear", appearance: "dark" }))).toBe(1);
    expect(of(1.4, 0, 0)).toBe(1);
    expect(of(0.8, -4, 0)).toBe(1);
    // A frost too faint to blur a pixel.
    expect(of(1.4, 0.3, 0)).toBe(1);
  });

  it("goes by the blur in scene pixels: a faint frost counts on a denser scene", () => {
    // Sigma 0.3 px is no blur at 1x, the default, and a box of radius 2 at 4x.
    expect(of(1.4, 0.3, 0)).toBe(1);
    expect(of(1.4, 0.3, 0, 1)).toBe(1);
    expect(of(1.4, 0.3, 0, 4)).toBe(1.4);
    // Sigma 0.6 px is one pixel at 1x, the default, and none at half that.
    expect(of(1.4, 0.6, 0)).toBe(1.4);
    expect(of(1.4, 0.6, 0, 0.5)).toBe(1);
  });

  it("stays between a quarter and 4", () => {
    expect(of(0.25)).toBe(0.25);
    expect(of(0.2)).toBe(0.25);
    expect(of(0.001)).toBe(0.25);
    expect(of(4)).toBe(4);
    expect(of(4.5)).toBe(4);
    expect(of(900)).toBe(4);
    expect(of(0.3)).toBe(0.3);
    expect(of(3.9)).toBe(3.9);
  });

  it.each([0, -1.4, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "is 1 for a gamma of %s",
    (gamma) => {
      expect(of(gamma)).toBe(1);
    },
  );
});
