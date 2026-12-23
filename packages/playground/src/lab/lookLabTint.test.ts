import { GLASS_TINTS, glassThumbTint } from "liquid-glass";
import { describe, expect, it } from "vitest";

import {
  LOOK_TINT_COLORS,
  LOOK_TINT_CONTROLS,
  LOOK_TINT_MODES,
  LOOK_TINT_NAMES,
  clampLookTintValue,
  defaultLookLabTint,
  formatLookLabTint,
  lookLabTintProp,
  parseLookLabTint,
  withLookTintColor,
  withLookTintValue,
} from "./lookLabTint";

describe("the lab's tint controls", () => {
  it("offers every named tint of the library", () => {
    expect(LOOK_TINT_NAMES).toEqual(Object.keys(GLASS_TINTS));
    expect(LOOK_TINT_NAMES).toContain("aqua");
  });

  it("offers none, a named tint and its own", () => {
    expect(LOOK_TINT_MODES).toEqual(["none", "preset", "custom"]);
  });

  it("has one control for every field of its own tint, and no other", () => {
    const keys = [...LOOK_TINT_CONTROLS, ...LOOK_TINT_COLORS].map((control) => control.key).sort();
    expect(keys).toEqual(Object.keys(defaultLookLabTint().custom).sort());
  });

  it("can reach the default of every number", () => {
    const custom = defaultLookLabTint().custom;
    for (const control of LOOK_TINT_CONTROLS) {
      expect(control.min, control.key).toBeLessThan(control.max);
      expect(custom[control.key], control.key).toBeGreaterThanOrEqual(control.min);
      expect(custom[control.key], control.key).toBeLessThanOrEqual(control.max);
    }
  });
});

describe("defaultLookLabTint", () => {
  it("is no tint", () => {
    expect(defaultLookLabTint().mode).toBe("none");
    expect(lookLabTintProp(defaultLookLabTint())).toBeUndefined();
  });

  it("is a new object each time", () => {
    const first = defaultLookLabTint();
    first.custom.opacity = 1;
    first.mode = "custom";
    expect(defaultLookLabTint().custom.opacity).toBe(0.3);
    expect(defaultLookLabTint().mode).toBe("none");
  });

  it("leaves the look's own shadow alone", () => {
    const custom = { ...defaultLookLabTint(), mode: "custom" as const };
    expect(glassThumbTint(lookLabTintProp(custom))?.shadowScale).toBeCloseTo(1, 10);
  });
});

describe("clampLookTintValue", () => {
  it("keeps a number inside its slider", () => {
    expect(clampLookTintValue("opacity", 0.4)).toBe(0.4);
    expect(clampLookTintValue("opacity", 4)).toBe(1);
    expect(clampLookTintValue("opacity", -4)).toBe(0);
    expect(clampLookTintValue("saturation", 2.5)).toBe(2.5);
    expect(clampLookTintValue("saturation", 9)).toBe(3);
  });

  it("is nothing for what is not a number", () => {
    expect(clampLookTintValue("opacity", Number.NaN)).toBeUndefined();
    expect(clampLookTintValue("opacity", Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(clampLookTintValue("opacity", "0.4")).toBeUndefined();
    expect(clampLookTintValue("opacity", undefined)).toBeUndefined();
  });

  it("is nothing for a field that has no slider", () => {
    expect(clampLookTintValue("color" as never, 0.4)).toBeUndefined();
  });
});

describe("withLookTintValue and withLookTintColor", () => {
  it("records a moved number, clamped, without touching what it was given", () => {
    const tint = defaultLookLabTint();
    const next = withLookTintValue(tint, "borderOpacity", 2);
    expect(next.custom.borderOpacity).toBe(1);
    expect(next.custom.opacity).toBe(tint.custom.opacity);
    expect(next.mode).toBe("none");
    expect(tint).toEqual(defaultLookLabTint());
  });

  it("changes nothing for what is not a number", () => {
    const tint = defaultLookLabTint();
    expect(withLookTintValue(tint, "opacity", Number.NaN)).toBe(tint);
    expect(withLookTintValue(tint, "opacity", "1")).toBe(tint);
  });

  it("records a picked colour, in lower case, without touching what it was given", () => {
    const tint = defaultLookLabTint();
    const next = withLookTintColor(tint, "highlightColor", "#FFAA00");
    expect(next.custom.highlightColor).toBe("#ffaa00");
    expect(next.custom.color).toBe(tint.custom.color);
    expect(tint).toEqual(defaultLookLabTint());
  });

  it("changes nothing for what is not a #rrggbb colour", () => {
    const tint = defaultLookLabTint();
    for (const value of ["red", "#fff", "#ffaa000", "x#ffaa00", "#ffaa00x", "#ggaa00", "", 7, null]) {
      expect(withLookTintColor(tint, "color", value), String(value)).toBe(tint);
    }
  });
});

describe("parseLookLabTint", () => {
  it("is the default for nothing, broken text and what is not an object", () => {
    for (const text of [null, undefined, "", "{", "7", "null", '"aqua"']) {
      expect(parseLookLabTint(text), String(text)).toEqual(defaultLookLabTint());
    }
  });

  it("reads back what was stored", () => {
    const tint = withLookTintColor(
      withLookTintValue({ ...defaultLookLabTint(), mode: "custom", name: "rose" }, "saturation", 2),
      "color",
      "#00ff88",
    );
    expect(parseLookLabTint(JSON.stringify(tint))).toEqual(tint);
  });

  it("keeps the default of a field that is unknown, out of type or missing", () => {
    const parsed = parseLookLabTint(
      JSON.stringify({
        mode: "sparkly",
        name: "blue",
        custom: { color: "red", opacity: "0.9", highlightOpacity: 0.5, more: 1 },
      }),
    );
    expect(parsed).toEqual({
      ...defaultLookLabTint(),
      custom: { ...defaultLookLabTint().custom, highlightOpacity: 0.5 },
    });
  });

  it("clamps a number out of its slider's range", () => {
    const parsed = parseLookLabTint(JSON.stringify({ mode: "custom", custom: { saturation: 99 } }));
    expect(parsed.mode).toBe("custom");
    expect(parsed.custom.saturation).toBe(3);
  });

  it("keeps the mode and the name when the custom part is not an object", () => {
    for (const custom of [null, 7, "x"]) {
      expect(parseLookLabTint(JSON.stringify({ mode: "preset", name: "amber", custom }))).toEqual({
        ...defaultLookLabTint(),
        mode: "preset",
        name: "amber",
      });
    }
  });
});

describe("lookLabTintProp", () => {
  it("is the name of a named tint", () => {
    expect(lookLabTintProp({ ...defaultLookLabTint(), mode: "preset", name: "smoke" })).toBe("smoke");
  });

  it("is a copy of the lab's own tint", () => {
    const tint = { ...defaultLookLabTint(), mode: "custom" as const };
    expect(lookLabTintProp(tint)).toEqual(tint.custom);
    expect(lookLabTintProp(tint)).not.toBe(tint.custom);
  });

  it("is something the thumb can take, for every mode", () => {
    expect(glassThumbTint(lookLabTintProp(defaultLookLabTint()))).toBeNull();
    for (const name of LOOK_TINT_NAMES) {
      expect(
        glassThumbTint(lookLabTintProp({ ...defaultLookLabTint(), mode: "preset", name })),
        name,
      ).not.toBeNull();
    }
    const custom = glassThumbTint(lookLabTintProp({ ...defaultLookLabTint(), mode: "custom" }));
    expect(custom?.fill[3]).toBeCloseTo(0.3, 10);
    expect(custom?.border[3]).toBeCloseTo(0.6, 10);
    expect(custom?.glow[3]).toBeCloseTo(0.35, 10);
  });
});

describe("formatLookLabTint", () => {
  it("is nothing when there is no tint", () => {
    expect(formatLookLabTint(defaultLookLabTint())).toBe("");
  });

  it("is the name of a named tint", () => {
    expect(formatLookLabTint({ ...defaultLookLabTint(), mode: "preset", name: "rose" })).toBe(
      'glassTint="rose"',
    );
  });

  it("is the whole of the lab's own tint, numbers kept short", () => {
    const tint = withLookTintValue({ ...defaultLookLabTint(), mode: "custom" }, "opacity", 0.123456);
    expect(formatLookLabTint(tint)).toBe(
      [
        "glassTint={{",
        '  color: "#1a88f8",',
        '  highlightColor: "#ffffff",',
        "  opacity: 0.1235,",
        "  borderOpacity: 0.6,",
        "  highlightOpacity: 0.35,",
        "  saturation: 1.08,",
        "  shadowOpacity: 0.28,",
        "}}",
      ].join("\n"),
    );
  });
});
