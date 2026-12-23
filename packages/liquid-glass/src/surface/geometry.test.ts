import { describe, expect, it } from "vitest";

import { surfaceViewport } from "./geometry";
import { glassSurfaceLook, surfaceBleed } from "./look";

// A button: 120 x 44, whose shadow reaches 13 px past it.
const box = { left: 10, top: 6, width: 120, height: 44 };
const look = glassSurfaceLook({ width: 120, height: 44 });
/** A look that only bleeds the 2 px every surface gets. */
const bare = { shadow: 0, shadowX: 0, shadowY: 0, shadowBlur: 0, shadowSpread: 0, hairlineWidth: 0 };

describe("surfaceViewport", () => {
  it("is the box grown by the bleed on every side", () => {
    expect(surfaceBleed(look)).toBe(13);
    expect(surfaceViewport(box, look, 1)).toEqual({
      left: -3,
      top: -7,
      width: 146,
      height: 70,
      pixelWidth: 146,
      pixelHeight: 70,
    });
  });

  it("grows an upright box the same way", () => {
    const upright = surfaceViewport({ left: 10, top: 6, width: 44, height: 120 }, look, 1);
    expect(upright).toEqual({ left: -3, top: -7, width: 70, height: 146, pixelWidth: 70, pixelHeight: 146 });
  });

  it("counts device pixels at 2x and 3x, and stays the same CSS box when the box is on whole px", () => {
    expect(surfaceViewport(box, look, 2)).toEqual({
      left: -3,
      top: -7,
      width: 146,
      height: 70,
      pixelWidth: 292,
      pixelHeight: 140,
    });
    expect(surfaceViewport(box, look, 3)).toEqual({
      left: -3,
      top: -7,
      width: 146,
      height: 70,
      pixelWidth: 438,
      pixelHeight: 210,
    });
  });

  it("counts device pixels below 1x too, where one is wider than a px", () => {
    // [-3, 143] x [-7, 63] at half density is [-1.5, 71.5] x [-3.5, 31.5] device px: [-2, 72] x [-4, 32].
    expect(surfaceViewport(box, look, 0.5)).toEqual({
      left: -4,
      top: -8,
      width: 148,
      height: 72,
      pixelWidth: 74,
      pixelHeight: 36,
    });
  });

  it("snaps a box at a fraction of a px outward to whole device pixels", () => {
    const moved = { left: 10.3, top: 6.7, width: 120, height: 44 };
    // 1x: [-2.7, 143.3] x [-6.3, 63.7] grows to [-3, 144] x [-7, 64].
    expect(surfaceViewport(moved, look, 1)).toEqual({
      left: -3,
      top: -7,
      width: 147,
      height: 71,
      pixelWidth: 147,
      pixelHeight: 71,
    });
    // 2x: [-5.4, 286.6] x [-12.6, 127.4] device px grows to [-6, 287] x [-13, 128].
    expect(surfaceViewport(moved, look, 2)).toEqual({
      left: -3,
      top: -6.5,
      width: 146.5,
      height: 70.5,
      pixelWidth: 293,
      pixelHeight: 141,
    });
    // 3x: [-8.1, 429.9] x [-18.9, 191.1] device px grows to [-9, 430] x [-19, 192].
    const at3 = surfaceViewport(moved, look, 3);
    expect(at3.pixelWidth).toBe(439);
    expect(at3.pixelHeight).toBe(211);
    expect(at3.left).toBe(-3);
    expect(at3.top).toBeCloseTo(-19 / 3, 12);
    expect(at3.width).toBeCloseTo(439 / 3, 12);
    expect(at3.height).toBeCloseTo(211 / 3, 12);
  });

  it("snaps a fractional size too", () => {
    // [8, 22.5] x [4, 14.25] at 1x; at 2x [16, 45] x [8, 28.5] device px.
    const small = { left: 10, top: 6, width: 10.5, height: 6.25 };
    expect(surfaceViewport(small, bare, 1)).toEqual({
      left: 8,
      top: 4,
      width: 15,
      height: 11,
      pixelWidth: 15,
      pixelHeight: 11,
    });
    expect(surfaceViewport(small, bare, 2)).toEqual({
      left: 8,
      top: 4,
      width: 14.5,
      height: 10.5,
      pixelWidth: 29,
      pixelHeight: 21,
    });
  });

  it.each([1, 1.25, 1.5, 2, 2.625, 3])(
    "at ratio %s every edge is on a device pixel and the box and its bleed are inside",
    (ratio) => {
      for (const left of [0, 10.3, -4.75, 123.456]) {
        for (const top of [0, 6.7, -0.01]) {
          const moved = { left, top, width: 120.4, height: 44.2 };
          const view = surfaceViewport(moved, look, ratio);
          const bleed = 13;
          for (const edge of [view.left, view.top, view.left + view.width, view.top + view.height]) {
            expect(edge * ratio).toBeCloseTo(Math.round(edge * ratio), 9);
          }
          expect(view.width * ratio).toBeCloseTo(view.pixelWidth, 9);
          expect(view.height * ratio).toBeCloseTo(view.pixelHeight, 9);
          expect(Number.isInteger(view.pixelWidth)).toBe(true);
          expect(Number.isInteger(view.pixelHeight)).toBe(true);
          expect(view.left).toBeLessThanOrEqual(left - bleed + 1e-9);
          expect(view.top).toBeLessThanOrEqual(top - bleed + 1e-9);
          expect(view.left + view.width).toBeGreaterThanOrEqual(left + moved.width + bleed - 1e-9);
          expect(view.top + view.height).toBeGreaterThanOrEqual(top + moved.height + bleed - 1e-9);
          // And no more than a device pixel is added on any side.
          expect(view.left).toBeGreaterThan(left - bleed - 1 / ratio - 1e-9);
          expect(view.top).toBeGreaterThan(top - bleed - 1 / ratio - 1e-9);
          expect(view.left + view.width).toBeLessThan(left + moved.width + bleed + 1 / ratio + 1e-9);
          expect(view.top + view.height).toBeLessThan(top + moved.height + bleed + 1 / ratio + 1e-9);
        }
      }
    },
  );

  it.each([0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "treats a pixel ratio of %s as 1",
    (ratio) => {
      expect(surfaceViewport(box, look, ratio)).toEqual(surfaceViewport(box, look, 1));
      const moved = { left: 10.3, top: 6.7, width: 120, height: 44 };
      expect(surfaceViewport(moved, look, ratio)).toEqual(surfaceViewport(moved, look, 1));
    },
  );

  it("is never smaller than one device pixel", () => {
    const view = surfaceViewport({ left: 10, top: 6, width: -10, height: -10 }, bare, 2);
    expect(view.pixelWidth).toBe(1);
    expect(view.pixelHeight).toBe(1);
    expect(view.width).toBe(0.5);
    expect(view.height).toBe(0.5);
    expect(view.left).toBe(8);
    expect(view.top).toBe(4);
  });

  it("follows the look: a wider shadow is a wider viewport", () => {
    // A floating panel's shadow reaches 68 px.
    const floating = glassSurfaceLook({ floating: true });
    expect(surfaceViewport(box, floating, 1)).toEqual({
      left: -58,
      top: -62,
      width: 256,
      height: 180,
      pixelWidth: 256,
      pixelHeight: 180,
    });
    // An offset to the side counts as one downward does.
    const aside = surfaceViewport(box, { ...bare, shadow: 0.2, shadowX: -30 }, 1);
    expect(aside).toEqual({
      left: -20,
      top: -24,
      width: 180,
      height: 104,
      pixelWidth: 180,
      pixelHeight: 104,
    });
    // No shadow: the 2 px every surface gets.
    const none = surfaceViewport(box, { ...look, shadow: 0 }, 1);
    expect(none).toEqual({ left: 8, top: 4, width: 124, height: 48, pixelWidth: 124, pixelHeight: 48 });
  });

  it("leaves room for a wide hairline", () => {
    const wide = surfaceViewport(box, { ...bare, hairlineWidth: 4 }, 1);
    expect(wide).toEqual({ left: 5, top: 1, width: 130, height: 54, pixelWidth: 130, pixelHeight: 54 });
  });

  it("does not change the box or the look", () => {
    const frozenBox = Object.freeze({ ...box });
    const frozenLook = Object.freeze({ ...look });
    expect(surfaceViewport(frozenBox, frozenLook, 2)).toEqual(surfaceViewport(box, look, 2));
  });
});
