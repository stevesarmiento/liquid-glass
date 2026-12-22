import { GLASS_THUMB_LENS_LOOKS } from "@liquid-glass/design-system";
import { describe, expect, it } from "vitest";

import {
  LOOK_CONTROL_GROUPS,
  LOOK_KINDS,
  changedLookKeys,
  clampLookValue,
  defaultLookLabSettings,
  formatLookSettings,
  parseLookLabSettings,
} from "./lookLabSettings";

const controls = LOOK_CONTROL_GROUPS.flatMap((group) => group.controls);

describe("the lab's controls", () => {
  it("has one slider for every setting of the look, and no other", () => {
    expect(controls.map((control) => control.key).sort()).toEqual(
      Object.keys(GLASS_THUMB_LENS_LOOKS.switch).sort(),
    );
  });

  it("can reach the shipped value of every setting, for both kinds, on a step", () => {
    for (const kind of LOOK_KINDS) {
      for (const control of controls) {
        const value = GLASS_THUMB_LENS_LOOKS[kind][control.key];
        expect(value, `${kind}.${control.key}`).toBeGreaterThanOrEqual(control.min);
        expect(value, `${kind}.${control.key}`).toBeLessThanOrEqual(control.max);
        const steps = (value - control.min) / control.step;
        expect(Math.abs(steps - Math.round(steps)), `${kind}.${control.key} step`).toBeLessThan(1e-6);
      }
    }
  });

  it("covers the switch and the slider", () => {
    expect(LOOK_KINDS).toEqual(["switch", "slider"]);
  });
});

describe("clampLookValue", () => {
  it("keeps a value inside its slider's range", () => {
    expect(clampLookValue("switch", "hairline", 0.4)).toBe(0.4);
    expect(clampLookValue("switch", "hairline", 7)).toBe(1);
    expect(clampLookValue("switch", "hairline", -7)).toBe(0);
    expect(clampLookValue("switch", "scaleX", -99)).toBe(-3);
  });

  it("falls back to that kind's shipped value when it is not a number", () => {
    for (const bad of [undefined, null, "0.5", Number.NaN, Infinity]) {
      expect(clampLookValue("switch", "scaleX", bad)).toBe(GLASS_THUMB_LENS_LOOKS.switch.scaleX);
      expect(clampLookValue("slider", "scaleX", bad)).toBe(GLASS_THUMB_LENS_LOOKS.slider.scaleX);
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
      expect(parseLookLabSettings(text), String(text)).toEqual(GLASS_THUMB_LENS_LOOKS);
    }
  });

  it("reads back what was stored", () => {
    const stored = defaultLookLabSettings();
    stored.switch.scaleX = -1.25;
    stored.slider.gleam = 0.9;
    expect(parseLookLabSettings(JSON.stringify(stored))).toEqual(stored);
  });

  it("fills in what is missing, kind by kind and key by key", () => {
    const parsed = parseLookLabSettings('{"slider":{"depth":0.3}}');
    expect(parsed.switch).toEqual(GLASS_THUMB_LENS_LOOKS.switch);
    expect(parsed.slider).toEqual({ ...GLASS_THUMB_LENS_LOOKS.slider, depth: 0.3 });
  });

  it("clamps what is out of range and drops what it does not know", () => {
    const parsed = parseLookLabSettings('{"switch":{"shadow":9,"veil":"thick","colour":"red"}}');
    expect(parsed.switch.shadow).toBe(1);
    expect(parsed.switch.veil).toBe(GLASS_THUMB_LENS_LOOKS.switch.veil);
    expect(parsed.switch).not.toHaveProperty("colour");
  });

  it("never hands back the shipped objects themselves", () => {
    const parsed = parseLookLabSettings(null);
    expect(parsed.switch).not.toBe(GLASS_THUMB_LENS_LOOKS.switch);
    parsed.switch.scaleX = 3;
    expect(defaultLookLabSettings().switch.scaleX).toBe(GLASS_THUMB_LENS_LOOKS.switch.scaleX);
  });
});

describe("what to paste back", () => {
  it('an untouched look is just "lens"', () => {
    expect(changedLookKeys("switch", { ...GLASS_THUMB_LENS_LOOKS.switch })).toEqual([]);
    expect(formatLookSettings("switch", { ...GLASS_THUMB_LENS_LOOKS.switch })).toBe('thumbLook="lens"');
  });

  it("a tuned look lists only what was changed, on top of that kind's lens", () => {
    const tuned = { ...GLASS_THUMB_LENS_LOOKS.slider, depth: 0.3, gleam: 0.9 };
    expect(changedLookKeys("slider", tuned)).toEqual(["depth", "gleam"]);
    expect(formatLookSettings("slider", tuned)).toBe(
      "thumbLook={{\n  ...GLASS_THUMB_LENS_LOOKS.slider,\n  depth: 0.3,\n  gleam: 0.9,\n}}",
    );
  });

  it("what counts as changed depends on the kind", () => {
    // The slider's lens, held against the switch's.
    expect(changedLookKeys("switch", { ...GLASS_THUMB_LENS_LOOKS.slider }).length).toBeGreaterThan(0);
  });
});
