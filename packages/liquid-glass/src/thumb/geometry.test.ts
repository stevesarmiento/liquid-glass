import { describe, expect, it } from "vitest";

import { thumbViewport } from "./geometry";
import { glassThumbLook, thumbBleed } from "./look";

// The lens of a switch: 50 x 33, whose shadow and hairline reach 17 px past it.
const look = glassThumbLook("switch");
const lens = { left: 10, top: 6, width: 50, height: 33 };
/** A look that only bleeds the 2 px every thumb gets. */
const bare = { shadowBlur: 0, shadowOffset: 0, hairlineWidth: 0 };

describe("thumbViewport", () => {
  it("is the lens grown by the bleed on every side", () => {
    expect(thumbBleed(look, 33)).toBe(17);
    expect(thumbViewport(lens, look, 1)).toEqual({
      left: -7,
      top: -11,
      width: 84,
      height: 67,
      pixelWidth: 84,
      pixelHeight: 67,
    });
  });

  it("takes the bleed from the lens's short side, whichever that is", () => {
    const upright = thumbViewport({ left: 10, top: 6, width: 33, height: 50 }, look, 1);
    expect(upright).toEqual({ left: -7, top: -11, width: 67, height: 84, pixelWidth: 67, pixelHeight: 84 });
  });

  it("counts device pixels at 2x and 3x, and stays the same CSS box when the lens is on whole px", () => {
    expect(thumbViewport(lens, look, 2)).toEqual({
      left: -7,
      top: -11,
      width: 84,
      height: 67,
      pixelWidth: 168,
      pixelHeight: 134,
    });
    expect(thumbViewport(lens, look, 3)).toEqual({
      left: -7,
      top: -11,
      width: 84,
      height: 67,
      pixelWidth: 252,
      pixelHeight: 201,
    });
  });

  it("snaps a lens at a fraction of a px outward to whole device pixels", () => {
    const box = { left: 10.3, top: 6.7, width: 50, height: 33 };
    // 1x: [-6.7, 77.3] x [-10.3, 56.7] grows to [-7, 78] x [-11, 57].
    expect(thumbViewport(box, look, 1)).toEqual({
      left: -7,
      top: -11,
      width: 85,
      height: 68,
      pixelWidth: 85,
      pixelHeight: 68,
    });
    // 2x: [-13.4, 154.6] x [-20.6, 113.4] device px grows to [-14, 155] x [-21, 114].
    expect(thumbViewport(box, look, 2)).toEqual({
      left: -7,
      top: -10.5,
      width: 84.5,
      height: 67.5,
      pixelWidth: 169,
      pixelHeight: 135,
    });
    // 3x: [-20.1, 231.9] x [-30.9, 170.1] device px grows to [-21, 232] x [-31, 171].
    const at3 = thumbViewport(box, look, 3);
    expect(at3.pixelWidth).toBe(253);
    expect(at3.pixelHeight).toBe(202);
    expect(at3.left).toBe(-7);
    expect(at3.top).toBeCloseTo(-31 / 3, 12);
    expect(at3.width).toBeCloseTo(253 / 3, 12);
    expect(at3.height).toBeCloseTo(202 / 3, 12);
  });

  it("snaps a fractional size too", () => {
    // [8, 22.5] x [4, 14.25] at 1x; at 2x [16, 45] x [8, 28.5] device px.
    const box = { left: 10, top: 6, width: 10.5, height: 6.25 };
    expect(thumbViewport(box, bare, 1)).toEqual({
      left: 8,
      top: 4,
      width: 15,
      height: 11,
      pixelWidth: 15,
      pixelHeight: 11,
    });
    expect(thumbViewport(box, bare, 2)).toEqual({
      left: 8,
      top: 4,
      width: 14.5,
      height: 10.5,
      pixelWidth: 29,
      pixelHeight: 21,
    });
  });

  it.each([1, 1.25, 1.5, 2, 2.625, 3])(
    "at ratio %s every edge is on a device pixel and the lens and its bleed are inside",
    (ratio) => {
      for (const left of [0, 10.3, -4.75, 123.456]) {
        for (const top of [0, 6.7, -0.01]) {
          const box = { left, top, width: 50.4, height: 33.2 };
          const view = thumbViewport(box, look, ratio);
          const bleed = thumbBleed(look, 33.2);
          for (const edge of [view.left, view.top, view.left + view.width, view.top + view.height]) {
            expect(edge * ratio).toBeCloseTo(Math.round(edge * ratio), 9);
          }
          expect(view.width * ratio).toBeCloseTo(view.pixelWidth, 9);
          expect(view.height * ratio).toBeCloseTo(view.pixelHeight, 9);
          expect(Number.isInteger(view.pixelWidth)).toBe(true);
          expect(Number.isInteger(view.pixelHeight)).toBe(true);
          expect(view.left).toBeLessThanOrEqual(left - bleed + 1e-9);
          expect(view.top).toBeLessThanOrEqual(top - bleed + 1e-9);
          expect(view.left + view.width).toBeGreaterThanOrEqual(left + box.width + bleed - 1e-9);
          expect(view.top + view.height).toBeGreaterThanOrEqual(top + box.height + bleed - 1e-9);
          // And no more than a device pixel is added on any side.
          expect(view.left).toBeGreaterThan(left - bleed - 1 / ratio - 1e-9);
          expect(view.top).toBeGreaterThan(top - bleed - 1 / ratio - 1e-9);
          expect(view.left + view.width).toBeLessThan(left + box.width + bleed + 1 / ratio + 1e-9);
          expect(view.top + view.height).toBeLessThan(top + box.height + bleed + 1 / ratio + 1e-9);
        }
      }
    },
  );

  it.each([0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "treats a pixel ratio of %s as 1",
    (ratio) => {
      expect(thumbViewport(lens, look, ratio)).toEqual(thumbViewport(lens, look, 1));
      const box = { left: 10.3, top: 6.7, width: 50, height: 33 };
      expect(thumbViewport(box, look, ratio)).toEqual(thumbViewport(box, look, 1));
    },
  );

  it("is never smaller than one device pixel", () => {
    const view = thumbViewport({ left: 10, top: 6, width: -10, height: -10 }, bare, 2);
    expect(view.pixelWidth).toBe(1);
    expect(view.pixelHeight).toBe(1);
    expect(view.width).toBe(0.5);
    expect(view.height).toBe(0.5);
    expect(view.left).toBe(8);
    expect(view.top).toBe(4);
  });

  it("follows the look: a wider shadow is a wider viewport", () => {
    const wide = thumbViewport(lens, { ...look, shadowOffset: 40 }, 1);
    const narrow = thumbViewport(lens, { ...look, shadowOffset: 0, shadowBlur: 0 }, 1);
    expect(wide.width).toBeGreaterThan(thumbViewport(lens, look, 1).width);
    expect(narrow).toEqual({ left: 8, top: 4, width: 54, height: 37, pixelWidth: 54, pixelHeight: 37 });
  });
});
