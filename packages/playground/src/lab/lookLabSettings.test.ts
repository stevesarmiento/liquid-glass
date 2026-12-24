import { GLASS_THUMB_LOOK_KEYS, glassThumbLook } from "@liquid-glass/design-system";
import { GLASS_THUMB_OPTICS_KEYS, LENS_PARAM_LIMITS } from "liquid-glass";
import { describe, expect, it } from "vitest";

import {
  LOOK_CONTROL_GROUPS,
  LOOK_KINDS,
  changedLookKeys,
  clampLookValue,
  defaultLookLabSettings,
  formatLookSettings,
  lookControlGroupsFor,
  lookValue,
  parseLookLabSettings,
  withLookValue,
} from "./lookLabSettings";

const controls = LOOK_CONTROL_GROUPS.flatMap((group) => group.controls);

describe("the lab's controls", () => {
  it("has one slider for every number of the look, and no other", () => {
    expect(controls.map((control) => control.key).sort()).toEqual([...GLASS_THUMB_LOOK_KEYS].sort());
  });

  it("can reach the shipped value of every number, for both kinds on both surfaces", () => {
    for (const kind of LOOK_KINDS) {
      for (const appearance of ["light", "dark"] as const) {
        const look = glassThumbLook(kind, appearance);
        for (const control of controls) {
          expect(look[control.key], `${kind}.${appearance}.${control.key}`).toBeGreaterThanOrEqual(
            control.min,
          );
          expect(look[control.key], `${kind}.${appearance}.${control.key}`).toBeLessThanOrEqual(control.max);
        }
      }
    }
  });

  it("covers the switch and the slider", () => {
    expect(LOOK_KINDS).toEqual(["switch", "slider"]);
  });

  it("shows a kind only the sliders that do something for it", () => {
    const keys = (kind: "switch" | "slider") =>
      lookControlGroupsFor(kind).flatMap((group) => group.controls.map((control) => control.key));
    expect(keys("switch")).toContain("pinchX");
    expect(keys("switch")).toContain("reflect");
    expect(keys("switch")).not.toContain("rimBend");
    expect(keys("slider")).toContain("rimBend");
    expect(keys("slider")).toContain("dispersion");
    expect(keys("slider")).not.toContain("pinchX");
    expect(keys("slider")).not.toContain("reflect");
    // What both share is on both.
    for (const key of ["growX", "veil", "shine", "hairline", "shadow"] as const) {
      expect(keys("switch")).toContain(key);
      expect(keys("slider")).toContain(key);
    }
    // The library's own lens is the same for both.
    for (const key of GLASS_THUMB_OPTICS_KEYS) {
      expect(keys("switch")).toContain(key);
      expect(keys("slider")).toContain(key);
    }
    // No group is left empty for either kind.
    for (const kind of LOOK_KINDS) {
      expect(lookControlGroupsFor(kind).every((group) => group.controls.length > 0)).toBe(true);
      expect(lookControlGroupsFor(kind).map((group) => group.title)).toEqual(
        LOOK_CONTROL_GROUPS.map((group) => group.title),
      );
    }
  });
});

describe("the library's own lens in the lab", () => {
  const ours = LOOK_CONTROL_GROUPS.filter((group) => group.title.startsWith("Our lens"));
  const oursControls = ours.flatMap((group) => group.controls);

  it("has its own groups, after the look's, holding every lens setting and nothing else", () => {
    expect(ours.map((group) => group.title)).toEqual(["Our lens: bend", "Our lens: light and blur"]);
    expect(LOOK_CONTROL_GROUPS.slice(-2)).toEqual(ours);
    expect(oursControls.map((control) => control.key).sort()).toEqual([...GLASS_THUMB_OPTICS_KEYS].sort());
    expect(oursControls.every((control) => control.kinds === undefined)).toBe(true);
  });

  it("is off as shipped: every amount starts at 0, the low end or the middle of its slider", () => {
    for (const kind of LOOK_KINDS) {
      const look = glassThumbLook(kind, "light");
      for (const key of ["scaleX", "scaleY", "chroma", "glow", "edge", "blur"] as const) {
        expect(look[key], `${kind}.${key}`).toBe(0);
      }
    }
    for (const key of ["chroma", "glow", "edge", "blur"] as const) {
      expect(oursControls.find((control) => control.key === key)!.min).toBe(0);
    }
    for (const key of ["scaleX", "scaleY"] as const) {
      const control = oursControls.find((entry) => entry.key === key)!;
      expect(control.min).toBe(-control.max);
    }
  });

  it("never lets a slider leave the range the library itself keeps", () => {
    for (const control of oursControls) {
      const limit = LENS_PARAM_LIMITS[control.key as keyof typeof LENS_PARAM_LIMITS];
      expect(control.min, control.key).toBeGreaterThanOrEqual(limit.min);
      expect(control.max, control.key).toBeLessThanOrEqual(limit.max);
      expect(control.max, control.key).toBeGreaterThan(control.min);
    }
  });

  it("clamps, stores and prints a lens setting like any other number of the look", () => {
    expect(clampLookValue("chroma", 99)).toBe(8);
    expect(clampLookValue("scaleX", -500)).toBe(-60);
    expect(clampLookValue("splay", 0)).toBe(0.001);
    const moved = withLookValue("switch", "light", {}, "chroma", 2);
    expect(moved).toEqual({ chroma: 2 });
    expect(withLookValue("switch", "light", moved, "chroma", 0)).toEqual({});
    expect(lookValue("slider", "dark", { scaleX: 12 }, "scaleX")).toBe(12);
    expect(lookValue("slider", "dark", {}, "splay")).toBe(glassThumbLook("slider", "dark").splay);
    expect(parseLookLabSettings(JSON.stringify({ switch: { scaleY: 500, glow: 1.5 } })).switch).toEqual({
      scaleY: 60,
      glow: 1.5,
    });
    expect(formatLookSettings({ veil: 0.2, scaleX: 12, chroma: 2 })).toBe(
      "thumbLook={{\n  veil: 0.2,\n  scaleX: 12,\n  chroma: 2,\n}}",
    );
  });
});

describe("clampLookValue", () => {
  it("keeps a value inside its slider's range", () => {
    expect(clampLookValue("hairline", 0.4)).toBe(0.4);
    expect(clampLookValue("hairline", 7)).toBe(1);
    expect(clampLookValue("hairline", -7)).toBe(0);
    expect(clampLookValue("shadowOffset", 99)).toBe(40);
    expect(clampLookValue("enter", 0)).toBe(0.01);
  });

  it("is no setting when it is not a number", () => {
    for (const bad of [undefined, null, "0.5", Number.NaN, Infinity]) {
      expect(clampLookValue("pinchX", bad)).toBeUndefined();
    }
  });
});

describe("parseLookLabSettings", () => {
  it("gives the shipped look for nothing, for rubbish and for the wrong shape", () => {
    for (const text of [
      null,
      undefined,
      "",
      "{",
      "null",
      "7",
      '"lens"',
      "[]",
      '{"switch":7,"slider":null}',
    ]) {
      expect(parseLookLabSettings(text)).toEqual(defaultLookLabSettings());
    }
  });

  it("keeps the numbers it knows, clamps them, and drops the rest", () => {
    const parsed = parseLookLabSettings(
      JSON.stringify({
        switch: { pinchX: 0.2, hairline: 9, gleam: 0.4, veil: "0.3", shadow: null },
        slider: { rimBend: 0.5 },
        button: { pinchX: 1 },
      }),
    );
    // Strictly: a dropped number is not there at all, not there as undefined.
    expect(parsed).toStrictEqual({ switch: { pinchX: 0.2, hairline: 1 }, slider: { rimBend: 0.5 } });
  });

  it("gives a fresh object every time", () => {
    const a = defaultLookLabSettings();
    a.switch.veil = 0.5;
    expect(defaultLookLabSettings().switch).toEqual({});
  });

  it("reads back what it wrote", () => {
    const settings = { switch: { pinchX: 0.3, shadowBlur: 12 }, slider: { dispersion: 0.1 } };
    expect(parseLookLabSettings(JSON.stringify(settings))).toEqual(settings);
  });
});

describe("lookValue and withLookValue", () => {
  it("shows the default for the surface until a number is moved", () => {
    expect(lookValue("switch", "light", {}, "shadow")).toBe(glassThumbLook("switch", "light").shadow);
    expect(lookValue("switch", "dark", {}, "shadow")).toBe(glassThumbLook("switch", "dark").shadow);
    expect(glassThumbLook("switch", "dark").shadow).not.toBe(glassThumbLook("switch", "light").shadow);
    expect(lookValue("switch", "dark", { shadow: 0.5 }, "shadow")).toBe(0.5);
    expect(lookValue("slider", "light", { shadow: 0 }, "shadow")).toBe(0);
  });

  it("takes the default of its own kind of control", () => {
    const toggle = glassThumbLook("switch", "light").growX;
    const slider = glassThumbLook("slider", "light").growX;
    expect(slider).not.toBe(toggle);
    expect(lookValue("slider", "light", {}, "growX")).toBe(slider);
    expect(lookValue("switch", "light", {}, "growX")).toBe(toggle);
    // The other kind's default is a setting here.
    expect(withLookValue("switch", "light", {}, "growX", slider)).toEqual({ growX: slider });
    expect(withLookValue("slider", "light", {}, "growX", slider)).toEqual({});
    expect(withLookValue("switch", "light", {}, "growX", toggle)).toEqual({});
  });

  it("records a moved number, clamped, without touching what it was given", () => {
    const moved = { veil: 0.2 };
    const next = withLookValue("switch", "light", moved, "pinchX", 5);
    expect(next).toEqual({ veil: 0.2, pinchX: 1 });
    expect(moved).toEqual({ veil: 0.2 });
  });

  it("forgets a number put back on the default for this surface", () => {
    const base = glassThumbLook("slider", "light");
    expect(withLookValue("slider", "light", { rimBend: 0.5 }, "rimBend", base.rimBend)).toEqual({});
    // The dark default is another number: on a light surface it is a setting.
    const dark = glassThumbLook("slider", "dark").shadow;
    expect(withLookValue("slider", "light", {}, "shadow", dark)).toEqual({ shadow: dark });
    expect(withLookValue("slider", "dark", {}, "shadow", dark)).toEqual({});
  });

  it("forgets a number that is not one", () => {
    expect(withLookValue("switch", "light", { veil: 0.2 }, "veil", Number.NaN)).toStrictEqual({});
    expect(withLookValue("switch", "light", { veil: 0.2 }, "pinchX", "1")).toStrictEqual({ veil: 0.2 });
  });
});

describe("changedLookKeys and formatLookSettings", () => {
  it("lists what was moved in the look's own order", () => {
    expect(changedLookKeys({})).toEqual([]);
    expect(changedLookKeys({ shadow: 0.2, growX: 0.5 })).toEqual(["growX", "shadow"]);
    expect(changedLookKeys({ veil: 0 })).toEqual(["veil"]);
    expect(changedLookKeys({ veil: undefined, shadow: 0.2 })).toEqual(["shadow"]);
  });

  it("is the plain lens look when nothing was moved", () => {
    expect(formatLookSettings({})).toBe('thumbLook="lens"');
  });

  it("is an object of only the moved numbers otherwise", () => {
    expect(formatLookSettings({ shadow: 0.25, growX: 0.123456 })).toBe(
      "thumbLook={{\n  growX: 0.1235,\n  shadow: 0.25,\n}}",
    );
  });
});
