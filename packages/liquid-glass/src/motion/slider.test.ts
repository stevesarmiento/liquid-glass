import { describe, expect, it } from "vitest";

import { decimalPlaces, sliderPercent, sliderValueAt, snapSliderValue } from "./slider";

describe("sliderPercent", () => {
  it("maps the range onto 0..100", () => {
    expect(sliderPercent(0, 0, 100)).toBe(0);
    expect(sliderPercent(25, 0, 100)).toBe(25);
    expect(sliderPercent(100, 0, 100)).toBe(100);
    expect(sliderPercent(15, 10, 20)).toBe(50);
    expect(sliderPercent(-5, -10, 10)).toBe(25);
  });

  it("clamps values outside the range", () => {
    expect(sliderPercent(-40, 0, 100)).toBe(0);
    expect(sliderPercent(140, 0, 100)).toBe(100);
  });

  it("is 0 for an empty or inverted range", () => {
    expect(sliderPercent(5, 10, 10)).toBe(0);
    expect(sliderPercent(5, 10, 0)).toBe(0);
  });
});

describe("decimalPlaces", () => {
  it("counts the digits after the point", () => {
    expect(decimalPlaces(3)).toBe(0);
    expect(decimalPlaces(-12)).toBe(0);
    expect(decimalPlaces(0.5)).toBe(1);
    expect(decimalPlaces(0.25)).toBe(2);
    expect(decimalPlaces(1.125)).toBe(3);
  });

  it("reads exponent notation", () => {
    expect((1e-7).toString()).toBe("1e-7");
    expect(decimalPlaces(1e-7)).toBe(7);
    expect(decimalPlaces(2.5e-8)).toBe(8);
  });
});

describe("snapSliderValue", () => {
  it("snaps to the nearest step counted from min", () => {
    expect(snapSliderValue(12, 0, 100, 5)).toBe(10);
    expect(snapSliderValue(13, 0, 100, 5)).toBe(15);
    expect(snapSliderValue(12.5, 0, 100, 5)).toBe(15);
    // Steps start at min, not at 0: 3, 13, 23…
    expect(snapSliderValue(17, 3, 100, 10)).toBe(13);
    expect(snapSliderValue(19, 3, 100, 10)).toBe(23);
  });

  it("defaults to whole steps", () => {
    expect(snapSliderValue(41.4, 0, 100)).toBe(41);
    expect(snapSliderValue(41.6, 0, 100)).toBe(42);
    expect(snapSliderValue(41.6, 0, 100, undefined)).toBe(42);
  });

  it("takes the step as the input attribute gives it", () => {
    expect(snapSliderValue(12, 0, 100, "5")).toBe(10);
    expect(snapSliderValue(0.26, 0, 1, "0.1")).toBe(0.3);
  });

  it("does not snap for 'any' or an unusable step", () => {
    expect(snapSliderValue(41.37, 0, 100, "any")).toBe(41.37);
    expect(snapSliderValue(41.37, 0, 100, 0)).toBe(41.37);
    expect(snapSliderValue(41.37, 0, 100, -5)).toBe(41.37);
    expect(snapSliderValue(41.37, 0, 100, "nope")).toBe(41.37);
    expect(snapSliderValue(41.37, 0, 100, Infinity)).toBe(41.37);
  });

  it("clamps before and after snapping", () => {
    expect(snapSliderValue(-20, 0, 100, 5)).toBe(0);
    expect(snapSliderValue(250, 0, 100, 5)).toBe(100);
    expect(snapSliderValue(250, 0, 100, "any")).toBe(100);
    // The last step (0, 30, 60, 90, 120) is past max: it stays inside.
    expect(snapSliderValue(98, 0, 100, 30)).toBe(90);
    expect(snapSliderValue(106, 0, 110, 30)).toBe(110);
  });

  it("leaves no floating-point dust", () => {
    expect(0.1 * 3).not.toBe(0.3);
    expect(snapSliderValue(0.3, 0, 1, 0.1)).toBe(0.3);
    expect(snapSliderValue(0.7000001, 0, 1, 0.1)).toBe(0.7);
    expect(snapSliderValue(1.15, 0, 2, 0.05)).toBe(1.15);
  });

  it("rounds to the finer of the step's and the minimum's precision", () => {
    expect(snapSliderValue(1.3, 0.25, 10, 1)).toBe(1.25);
    expect(snapSliderValue(2.9, 0.25, 10, 0.5)).toBe(2.75);
    expect(snapSliderValue(0.34, 0.005, 1, 0.1)).toBe(0.305);
  });
});

describe("sliderValueAt", () => {
  it("is the stepped value at a ratio of the range", () => {
    expect(sliderValueAt(0, 0, 100)).toBe(0);
    expect(sliderValueAt(1, 0, 100)).toBe(100);
    expect(sliderValueAt(0.504, 0, 100)).toBe(50);
    expect(sliderValueAt(0.5, 10, 20, 0.5)).toBe(15);
    expect(sliderValueAt(0.26, -1, 1, 0.25)).toBe(-0.5);
    expect(sliderValueAt(0.333, 0, 1, "any")).toBe(0.333);
  });
});
