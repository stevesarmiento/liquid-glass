import { describe, expect, it, vi } from "vitest";

import {
  THUMB_REST_RIM,
  glassThumbLook,
  type GlassThumbKind,
  type GlassThumbLens,
  type GlassThumbLook,
} from "./look";
import {
  gaussianEdge,
  shadeThumbPixel,
  smoothstep,
  thumbShapeDistance,
  type ThumbField,
  type ThumbSceneSampler,
  type ThumbShape,
} from "./shade";
import { resolveThumbOptics, thumbOpticsAt, type ThumbOptics } from "./optics";
import { glassThumbTint, thumbGlowAt, type GlassThumbTint } from "./tint";

/** The lifted lens of a switch: a 50 x 33 pill centred on (60, 40). */
const PILL: ThumbShape = { cx: 60, cy: 40, hx: 25, hy: 16.5, radius: 16.5 };
/** A rounded rectangle with straight edges on all four sides. */
const BOX: ThumbShape = { cx: 0, cy: 0, hx: 40, hy: 20, radius: 10 };

const field = (): ThumbField => ({ d: 0, nx: 0, ny: 0, r: 0 });

/** A scene of one colour everywhere. */
const flat =
  (r: number, g = r, b = r): ThumbSceneSampler =>
  (_x, _y, out) => {
    out[0] = r;
    out[1] = g;
    out[2] = b;
  };
/** A scene that brightens to the right in red and downward in green. */
const ramp: ThumbSceneSampler = (x, y, out) => {
  out[0] = Math.min(Math.max(x / 120, 0), 1);
  out[1] = Math.min(Math.max(y / 80, 0), 1);
  out[2] = 0.5;
};
/** A grey ramp: every channel brightens to the right. */
const greyRamp: ThumbSceneSampler = (x, _y, out) => {
  const value = Math.min(Math.max(x / 120, 0), 1);
  out[0] = value;
  out[1] = value;
  out[2] = value;
};

function lensOf(
  kind: GlassThumbKind,
  overrides: Partial<GlassThumbLens> = {},
  look: Partial<GlassThumbLook> = {},
): GlassThumbLens {
  return { kind, lift: 1, alpha: 1, look: { ...glassThumbLook(kind), ...look }, ...overrides };
}

function shade(
  x: number,
  y: number,
  lens: GlassThumbLens,
  sample: ThumbSceneSampler = flat(0.5),
  shape: ThumbShape = PILL,
  pixel = 1,
): [number, number, number, number] {
  const out = new Float32Array([9, 9, 9, 9]);
  shadeThumbPixel(x, y, shape, lens, pixel, sample, out);
  return [out[0], out[1], out[2], out[3]];
}

describe("smoothstep", () => {
  it("is 0 up to the first edge, 1 from the second, and an S-curve between", () => {
    expect(smoothstep(2, 6, 1)).toBe(0);
    expect(smoothstep(2, 6, 2)).toBe(0);
    expect(smoothstep(2, 6, 6)).toBe(1);
    expect(smoothstep(2, 6, 60)).toBe(1);
    expect(smoothstep(2, 6, 4)).toBe(0.5);
    // t = 0.2: t^2 (3 - 2t).
    expect(smoothstep(0, 1, 0.2)).toBeCloseTo(0.104, 12);
    expect(smoothstep(0, 1, 0.8)).toBeCloseTo(0.896, 12);
    expect(smoothstep(-0.8, 0.8, 0)).toBe(0.5);
  });

  it("runs the other way when the edges do, as in GLSL", () => {
    expect(smoothstep(6, 2, 7)).toBe(0);
    expect(smoothstep(6, 2, 1)).toBe(1);
    expect(smoothstep(6, 2, 5)).toBeCloseTo(0.15625, 12);
  });
});

describe("gaussianEdge", () => {
  it("is the share of a unit Gaussian to the left of x", () => {
    expect(gaussianEdge(0)).toBe(0.5);
    // The normal distribution's table, to the approximation's three decimals.
    expect(gaussianEdge(1)).toBeCloseTo(0.8413, 3);
    expect(gaussianEdge(-1)).toBeCloseTo(0.1587, 3);
    expect(gaussianEdge(2)).toBeCloseTo(0.9772, 3);
    expect(gaussianEdge(0.5)).toBeCloseTo(0.6915, 3);
    expect(gaussianEdge(-2.5)).toBeCloseTo(0.0062, 3);
  });

  it("goes to 0 far left and 1 far right, and the two sides add up to 1", () => {
    expect(gaussianEdge(8)).toBeGreaterThan(0.999999);
    expect(gaussianEdge(8)).toBeLessThanOrEqual(1);
    expect(gaussianEdge(-8)).toBeLessThan(0.000001);
    expect(gaussianEdge(-8)).toBeGreaterThanOrEqual(0);
    for (const x of [0.1, 0.7, 1.3, 2.9, 5]) expect(gaussianEdge(x) + gaussianEdge(-x)).toBeCloseTo(1, 12);
  });

  it("only ever rises", () => {
    let last = gaussianEdge(-6);
    for (let x = -5.9; x <= 6; x += 0.1) {
      const next = gaussianEdge(x);
      expect(next).toBeGreaterThan(last);
      last = next;
    }
  });
});

describe("thumbShapeDistance", () => {
  it("is negative inside, 0 on the edge and positive outside, in px", () => {
    for (const smoothing of [0, 1]) {
      expect(thumbShapeDistance(BOX, smoothing, 0, 0)).toBe(-20);
      expect(thumbShapeDistance(BOX, smoothing, 0, -15)).toBe(-5);
      expect(thumbShapeDistance(BOX, smoothing, 0, -20)).toBe(0);
      expect(thumbShapeDistance(BOX, smoothing, 0, -25)).toBe(5);
      expect(thumbShapeDistance(BOX, smoothing, 0, 27)).toBe(7);
      expect(thumbShapeDistance(BOX, smoothing, 40, 0)).toBe(0);
      expect(thumbShapeDistance(BOX, smoothing, -44, 0)).toBeCloseTo(4, 2);
      expect(thumbShapeDistance(BOX, smoothing, 36, 0)).toBeCloseTo(-4, 2);
    }
  });

  it("is measured from the shape's centre, wherever that is", () => {
    for (const [dx, dy] of [
      [0, 0],
      [7, -3],
      [38, 19],
      [44, 26],
      [-10, 30],
    ]) {
      const moved = { ...BOX, cx: 123.5, cy: -40.25 };
      expect(thumbShapeDistance(moved, 1, 123.5 + dx, -40.25 + dy)).toBeCloseTo(
        thumbShapeDistance(BOX, 1, dx, dy),
        10,
      );
    }
  });

  it("with circular corners, is the distance to the corner's arc", () => {
    // The corner's circle is centred on (30, 10) with radius 10.
    for (const degrees of [5, 30, 45, 60, 85]) {
      const angle = (degrees * Math.PI) / 180;
      const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
      const f = field();
      expect(thumbShapeDistance(BOX, 0, 30 + 10 * ux, 10 + 10 * uy, f)).toBeCloseTo(0, 10);
      expect(f.nx).toBeCloseTo(ux, 10);
      expect(f.ny).toBeCloseTo(uy, 10);
      expect(thumbShapeDistance(BOX, 0, 30 + 14 * ux, 10 + 14 * uy)).toBeCloseTo(4, 10);
      expect(thumbShapeDistance(BOX, 0, 30 + 7 * ux, 10 + 7 * uy)).toBeCloseTo(-3, 10);
    }
  });

  it("with continuous corners, the curve leaves the edges earlier and meets the arc at 45 degrees", () => {
    const onArc = (degrees: number, smoothing: number, f?: ThumbField) => {
      const angle = (degrees * Math.PI) / 180;
      return thumbShapeDistance(BOX, smoothing, 30 + 10 * Math.cos(angle), 10 + 10 * Math.sin(angle), f);
    };
    // The same point at the middle of the corner.
    const f = field();
    expect(onArc(45, 1, f)).toBeCloseTo(0, 10);
    expect(f.nx).toBeCloseTo(Math.SQRT1_2, 10);
    expect(f.ny).toBeCloseTo(Math.SQRT1_2, 10);
    // Towards the edges the smooth curve runs inside the arc, by a fraction of a px.
    for (const degrees of [10, 20, 70, 80]) {
      expect(onArc(degrees, 0)).toBeCloseTo(0, 10);
      expect(onArc(degrees, 1)).toBeGreaterThan(0.1);
      expect(onArc(degrees, 1)).toBeLessThan(0.3);
    }
    // Half the smoothing: the curve leaves the arc later, and by less.
    for (const degrees of [10, 80]) {
      expect(onArc(degrees, 0.5)).toBeGreaterThan(0.01);
      expect(onArc(degrees, 0.5)).toBeLessThan(onArc(degrees, 1));
    }
    for (const degrees of [20, 70]) expect(onArc(degrees, 0.5)).toBeCloseTo(0, 10);
    // The two halves of the corner mirror each other.
    expect(onArc(30, 1)).toBeCloseTo(onArc(60, 1), 6);
    expect(onArc(10, 1)).toBeCloseTo(onArc(80, 1), 6);
  });

  it("with continuous corners, the transition reaches into the straight edge", () => {
    // 5 px before the corner's arc would start: still exact for a circular corner.
    expect(thumbShapeDistance(BOX, 0, 25, -23)).toBe(3);
    const smooth = thumbShapeDistance(BOX, 1, 25, -23);
    expect(smooth).toBeGreaterThan(3);
    expect(smooth).toBeLessThan(3.05);
    // Further along the edge it is the plain distance again.
    expect(thumbShapeDistance(BOX, 1, 10, -23)).toBe(3);
  });

  it("clamps the smoothing to 0..1", () => {
    for (const [x, y] of [
      [38, 17],
      [41, 19],
      [25, -23],
    ]) {
      expect(thumbShapeDistance(BOX, 7, x, y)).toBe(thumbShapeDistance(BOX, 1, x, y));
      expect(thumbShapeDistance(BOX, -3, x, y)).toBe(thumbShapeDistance(BOX, 0, x, y));
    }
  });

  it("smooths a corner no further than its edges have room for", () => {
    // A pill has no straight part on its ends: they stay round whatever the smoothing.
    for (const degrees of [-80, -40, 0, 40, 80]) {
      const angle = (degrees * Math.PI) / 180;
      const x = PILL.cx + 8.5 + 16.5 * Math.cos(angle);
      const y = PILL.cy + 16.5 * Math.sin(angle);
      // Within 45 degrees of the end's axis the curve is the arc.
      if (Math.abs(degrees) <= 45) expect(thumbShapeDistance(PILL, 1, x, y)).toBeCloseTo(0, 9);
      expect(Math.abs(thumbShapeDistance(PILL, 1, x, y))).toBeLessThan(0.2);
    }
    // A circle: no room on either side.
    const circle = { cx: 0, cy: 0, hx: 12, hy: 12, radius: 12 };
    for (const degrees of [0, 17, 45, 73, 90, 200]) {
      const angle = (degrees * Math.PI) / 180;
      expect(thumbShapeDistance(circle, 1, 12 * Math.cos(angle), 12 * Math.sin(angle))).toBeCloseTo(0, 9);
      expect(thumbShapeDistance(circle, 1, 15 * Math.cos(angle), 15 * Math.sin(angle))).toBeCloseTo(3, 9);
    }
  });

  it("is the same in all four quarters, with the normals mirrored", () => {
    for (const smoothing of [0, 1]) {
      for (const [dx, dy] of [
        [38, 17],
        [45, 3],
        [12, 26],
        [33, 12],
        [10, 5],
      ]) {
        const a = field();
        const d = thumbShapeDistance(BOX, smoothing, dx, dy, a);
        for (const [sx, sy] of [
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]) {
          const b = field();
          expect(thumbShapeDistance(BOX, smoothing, dx * sx, dy * sy, b)).toBeCloseTo(d, 12);
          expect(b.nx).toBeCloseTo(a.nx * sx, 12);
          expect(b.ny).toBeCloseTo(a.ny * sy, 12);
        }
      }
    }
  });

  it("gives the outward normal of the nearest edge", () => {
    const f = field();
    thumbShapeDistance(BOX, 0, 5, -26, f);
    expect([f.nx, f.ny]).toEqual([0, -1]);
    thumbShapeDistance(BOX, 0, 5, 26, f);
    expect([f.nx, f.ny]).toEqual([0, 1]);
    thumbShapeDistance(BOX, 0, 46, 3, f);
    expect([f.nx, f.ny]).toEqual([1, 0]);
    thumbShapeDistance(BOX, 0, -46, -3, f);
    expect([f.nx, f.ny]).toEqual([-1, 0]);
  });

  it("inside, leans towards every edge that is nearly as close", () => {
    const f = field();
    // Just inside the top edge, far from the sides: straight up.
    thumbShapeDistance(BOX, 0, 0, -19, f);
    expect(f.ny).toBeLessThan(-0.99);
    expect(Math.abs(f.nx)).toBeLessThan(0.01);
    // At the centre of a square every edge is as close: along the diagonal.
    const square = { cx: 0, cy: 0, hx: 20, hy: 20, radius: 4 };
    thumbShapeDistance(square, 0, 0, 0, f);
    expect(f.nx).toBeCloseTo(Math.SQRT1_2, 12);
    expect(f.ny).toBeCloseTo(Math.SQRT1_2, 12);
    // 3 px nearer the right edge than the bottom one: mostly right, still some down.
    thumbShapeDistance(square, 0, 3, 0, f);
    expect(f.nx).toBeGreaterThan(f.ny);
    expect(f.ny).toBeGreaterThan(0.3);
  });

  it("always gives a normal of length 1", () => {
    const f = field();
    for (const shape of [BOX, PILL, { cx: 0, cy: 0, hx: 20, hy: 20, radius: 0 }]) {
      for (const smoothing of [0, 0.4, 1]) {
        for (let y = shape.cy - 40.3; y < shape.cy + 41; y += 3.1) {
          for (let x = shape.cx - 60.7; x < shape.cx + 61; x += 3.3) {
            thumbShapeDistance(shape, smoothing, x, y, f);
            expect(Math.hypot(f.nx, f.ny)).toBeCloseTo(1, 9);
          }
        }
      }
    }
  });

  it("reports the corner radius the shape really has", () => {
    const f = field();
    thumbShapeDistance(BOX, 1, 0, 0, f);
    expect(f.r).toBe(10);
    // Never more than half the short side.
    thumbShapeDistance({ ...BOX, radius: 400 }, 1, 0, 0, f);
    expect(f.r).toBe(20);
    thumbShapeDistance({ cx: 0, cy: 0, hx: 8, hy: 30, radius: 400 }, 1, 0, 0, f);
    expect(f.r).toBe(8);
    expect(thumbShapeDistance({ ...BOX, radius: 400 }, 0, 40, 0)).toBeCloseTo(0, 12);
    // On the ends of the pill that made.
    expect(
      thumbShapeDistance({ ...BOX, radius: 400 }, 0, 20 + 20 * Math.SQRT1_2, 20 * Math.SQRT1_2),
    ).toBeCloseTo(0, 10);
  });

  it("a shape with no radius is a box with square corners", () => {
    const sharp = { ...BOX, radius: 0 };
    const f = field();
    for (const smoothing of [0, 1]) {
      expect(thumbShapeDistance(sharp, smoothing, 0, 0)).toBe(-20);
      expect(thumbShapeDistance(sharp, smoothing, 39, 19)).toBe(-1);
      expect(thumbShapeDistance(sharp, smoothing, 40, 20)).toBe(0);
      // Past a corner: the further of the two edges.
      expect(thumbShapeDistance(sharp, smoothing, 43, 24, f)).toBe(4);
      expect([f.nx, f.ny, f.r]).toEqual([0, 1, 0]);
      expect(thumbShapeDistance(sharp, smoothing, 45, 24, f)).toBe(5);
      expect([f.nx, f.ny]).toEqual([1, 0]);
    }
  });

  it("returns the same distance with or without a field, and fills the field with it", () => {
    for (const [x, y] of [
      [0, 0],
      [38, 17],
      [-45, 30],
      [25, -23],
    ]) {
      const f = field();
      const d = thumbShapeDistance(BOX, 1, x, y, f);
      expect(f.d).toBe(d);
      expect(thumbShapeDistance(BOX, 1, x, y)).toBe(d);
    }
  });

  it("with circular corners is the rounded box's distance everywhere; continuous ones stay within a quarter px of it", () => {
    // The textbook distance to a box with round corners, written independently.
    const roundedBox = (x: number, y: number) => {
      const qx = Math.abs(x) - 30;
      const qy = Math.abs(y) - 10;
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 10;
    };
    let furthest = 0;
    for (let y = -40; y <= 40; y += 0.83) {
      for (let x = -60; x <= 60; x += 0.91) {
        const exact = roundedBox(x, y);
        expect(thumbShapeDistance(BOX, 0, x, y)).toBeCloseTo(exact, 9);
        const smooth = thumbShapeDistance(BOX, 1, x, y);
        furthest = Math.max(furthest, Math.abs(smooth - exact));
        // Never deeper than the nearest edge's line.
        expect(smooth).toBeGreaterThanOrEqual(Math.max(Math.abs(x) - 40, Math.abs(y) - 20) - 1e-12);
      }
    }
    expect(furthest).toBeLessThan(0.25);
    expect(furthest).toBeGreaterThan(0.1);
  });
});

describe("shadeThumbPixel", () => {
  describe("the face", () => {
    it("is opaque at the centre, the scene under a thin veil of white", () => {
      const [r, g, b, a] = shade(PILL.cx, PILL.cy, lensOf("switch"));
      expect(a).toBe(1);
      // 0.5 mixed 10% towards white.
      expect(r).toBeCloseTo(0.55, 4);
      expect(g).toBeCloseTo(0.55, 4);
      expect(b).toBeCloseTo(0.55, 4);
    });

    it.each(["switch", "slider"] as const)("the veil is the look's, for a %s", (kind) => {
      expect(shade(PILL.cx, PILL.cy, lensOf(kind, {}, { veil: 0 }))[0]).toBeCloseTo(0.5, 4);
      expect(shade(PILL.cx, PILL.cy, lensOf(kind, {}, { veil: 0.5 }))[0]).toBeCloseTo(0.75, 4);
      expect(shade(PILL.cx, PILL.cy, lensOf(kind, {}, { veil: 1 }))[0]).toBeCloseTo(1, 4);
    });

    it("keeps a saturated fill vivid through the glass", () => {
      // Pure green: luma 0.7152.
      const [r, g, b] = shade(PILL.cx, PILL.cy, lensOf("slider"), flat(0, 1, 0));
      // 0.1 veil, then 10% of each channel's distance from the luma: red and blue drop.
      expect(g).toBeCloseTo(1, 4);
      expect(r).toBeCloseTo(0.1 - 0.1 * 0.7152, 4);
      expect(b).toBeCloseTo(0.1 - 0.1 * 0.7152, 4);

      const plain = shade(PILL.cx, PILL.cy, lensOf("slider", {}, { vivid: 0 }), flat(0, 1, 0));
      expect(plain[0]).toBeCloseTo(0.1, 4);
      expect(plain[2]).toBeCloseTo(0.1, 4);
    });

    it("never goes below black or above white", () => {
      const loud = { vivid: 4, veil: 0 };
      for (const sample of [flat(1, 0, 0), flat(0, 0, 1), flat(1, 1, 0)]) {
        const [r, g, b, a] = shade(PILL.cx, PILL.cy, lensOf("slider", {}, loud), sample);
        for (const channel of [r, g, b]) {
          expect(channel).toBeGreaterThanOrEqual(0);
          expect(channel).toBeLessThanOrEqual(1);
        }
        expect(a).toBe(1);
      }
    });

    it("reads the scene where the pixel is, in the middle of the face", () => {
      const sample = vi.fn(ramp);
      const [r, g] = shade(PILL.cx, PILL.cy, lensOf("slider", {}, { veil: 0, vivid: 0 }), sample);
      expect(r).toBeCloseTo(PILL.cx / 120, 3);
      expect(g).toBeCloseTo(PILL.cy / 80, 3);
      expect(sample).toHaveBeenCalledTimes(1);
      expect(sample.mock.calls[0][0]).toBeCloseTo(PILL.cx, 6);
      expect(sample.mock.calls[0][1]).toBeCloseTo(PILL.cy, 6);
    });

    it("catches light inside its top and bottom edges", () => {
      const sheenless = { sheen: 0, shine: 0 };
      for (const y of [PILL.cy - PILL.hy + 2, PILL.cy + PILL.hy - 2]) {
        const lit = shade(PILL.cx, y, lensOf("slider"));
        const unlit = shade(PILL.cx, y, lensOf("slider", {}, sheenless));
        expect(lit[0]).toBeGreaterThan(unlit[0] + 0.02);
        // A brighter sheen, a brighter edge.
        expect(shade(PILL.cx, y, lensOf("slider", {}, { sheen: 0.3 }))[0]).toBeGreaterThan(lit[0] + 0.03);
      }
      // Not on the flanks, which face away from the light.
      const flank = shade(PILL.cx - PILL.hx + 2, PILL.cy, lensOf("slider"));
      const flankUnlit = shade(PILL.cx - PILL.hx + 2, PILL.cy, lensOf("slider", {}, sheenless));
      expect(flank[0]).toBeCloseTo(flankUnlit[0], 5);
    });

    it("has a thin specular rim on the bevel at the top", () => {
      const y = PILL.cy - PILL.hy + 1;
      const base = shade(PILL.cx, y, lensOf("slider", {}, { shine: 0 }));
      const shiny = shade(PILL.cx, y, lensOf("slider", {}, { shine: 0.5 }));
      expect(shiny[0]).toBeGreaterThan(base[0] + 0.05);
      // Only on the bevel: nothing three px further in.
      const deeper = PILL.cy - PILL.hy + 4;
      expect(shade(PILL.cx, deeper, lensOf("slider", {}, { shine: 0.5 }))[0]).toBeCloseTo(
        shade(PILL.cx, deeper, lensOf("slider", {}, { shine: 0 }))[0],
        6,
      );
    });

    it("shades its ends, by the look's end shade", () => {
      const x = PILL.cx - PILL.hx + 4;
      const none = shade(x, PILL.cy, lensOf("slider", {}, { endShade: 0 }), flat(0.8));
      const some = shade(x, PILL.cy, lensOf("slider", {}, { endShade: 0.3 }), flat(0.8));
      expect(some[0]).toBeLessThan(none[0] - 0.1);
      // The top and bottom are not ends.
      const top = PILL.cy - PILL.hy + 4;
      expect(shade(PILL.cx, top, lensOf("slider", {}, { endShade: 0.3 }), flat(0.8))[0]).toBeCloseTo(
        shade(PILL.cx, top, lensOf("slider", {}, { endShade: 0 }), flat(0.8))[0],
        3,
      );
    });

    it("shades under the lit shoulder, by the look's shoulder shade", () => {
      // Halfway in from the top edge, where the shoulder band is strongest.
      const y = PILL.cy - PILL.hy + 8.5;
      const none = shade(PILL.cx, y, lensOf("slider", {}, { shoulderShade: 0 }), flat(0.8));
      const some = shade(PILL.cx, y, lensOf("slider", {}, { shoulderShade: 0.4 }), flat(0.8));
      expect(some[0]).toBeLessThan(none[0] - 0.2);
      // The bottom faces away from the light: no shoulder there.
      const bottom = PILL.cy + PILL.hy - 8.5;
      expect(shade(PILL.cx, bottom, lensOf("slider", {}, { shoulderShade: 0.4 }), flat(0.8))[0]).toBeCloseTo(
        shade(PILL.cx, bottom, lensOf("slider", {}, { shoulderShade: 0 }), flat(0.8))[0],
        6,
      );
    });

    it("a switch keeps the shoulder of a dark backdrop unshaded", () => {
      const y = PILL.cy - PILL.hy + 8.5;
      const look = { shoulderShade: 0.4, veil: 0, pinchX: 0, pinchY: 0, squeeze: 0 };
      const none = { ...look, shoulderShade: 0 };
      // Nearly black: the shoulder is left alone.
      expect(shade(PILL.cx, y, lensOf("switch", {}, look), flat(0.05))[0]).toBeCloseTo(
        shade(PILL.cx, y, lensOf("switch", {}, none), flat(0.05))[0],
        6,
      );
      // Bright: shaded in full.
      expect(shade(PILL.cx, y, lensOf("switch", {}, look), flat(0.8))[0]).toBeLessThan(
        shade(PILL.cx, y, lensOf("switch", {}, none), flat(0.8))[0] - 0.2,
      );
      // A slider shades the dark backdrop too.
      expect(shade(PILL.cx, y, lensOf("slider", {}, look), flat(0.05))[0]).toBeLessThan(
        shade(PILL.cx, y, lensOf("slider", {}, none), flat(0.05))[0],
      );
    });

    it("darkens its outermost pixel, by the look's rim shade", () => {
      const y = PILL.cy - PILL.hy + 1;
      const none = shade(PILL.cx, y, lensOf("slider", {}, { rimShade: 0 }), flat(0.8));
      const some = shade(PILL.cx, y, lensOf("slider", {}, { rimShade: 0.5 }), flat(0.8));
      expect(some[0]).toBeLessThan(none[0] - 0.05);
      // On a dark surface the rim is shaded along the flanks only.
      const dark = { dark: 1 };
      expect(shade(PILL.cx, y, lensOf("slider", {}, { rimShade: 0.5, ...dark }), flat(0.8))[0]).toBeCloseTo(
        shade(PILL.cx, y, lensOf("slider", {}, { rimShade: 0, ...dark }), flat(0.8))[0],
        4,
      );
      const x = PILL.cx - PILL.hx + 1;
      expect(shade(x, PILL.cy, lensOf("slider", {}, { rimShade: 0.5, ...dark }), flat(0.8))[0]).toBeLessThan(
        shade(x, PILL.cy, lensOf("slider", {}, { rimShade: 0, ...dark }), flat(0.8))[0] - 0.05,
      );
    });
  });

  describe("the edge", () => {
    it("is half covered half a px inside the measured edge, and ramps over a pixel and a half", () => {
      const rest = lensOf("slider", { lift: 0 });
      const top = PILL.cy - PILL.hy;
      expect(shade(PILL.cx, top + 0.5, rest)[3]).toBeCloseTo(0.5, 6);
      expect(shade(PILL.cx, top + 1.3, rest)[3]).toBe(1);
      expect(shade(PILL.cx, top - 0.3, rest)[3]).toBe(0);
      const inside = shade(PILL.cx, top + 0.9, rest)[3];
      const outside = shade(PILL.cx, top + 0.1, rest)[3];
      expect(inside).toBeGreaterThan(0.5);
      expect(inside).toBeLessThan(1);
      expect(outside).toBeGreaterThan(0);
      expect(outside).toBeLessThan(0.5);
      expect(inside + outside).toBeCloseTo(1, 6);
    });

    it("ramps over fewer px on a denser display", () => {
      const rest = lensOf("slider", { lift: 0 });
      const y = PILL.cy - PILL.hy + 0.1;
      expect(shade(PILL.cx, y, rest, flat(0.5), PILL, 1)[3]).toBeGreaterThan(0.03);
      expect(shade(PILL.cx, y, rest, flat(0.5), PILL, 0.5)[3]).toBe(0);
      expect(shade(PILL.cx, y + 0.8, rest, flat(0.5), PILL, 0.5)[3]).toBe(1);
      expect(shade(PILL.cx, y + 0.8, rest, flat(0.5), PILL, 1)[3]).toBeLessThan(1);
    });

    it("is premultiplied: colour fades with the coverage", () => {
      const rest = lensOf("slider", { lift: 0 }, { rimShade: 0, shine: 0, sheen: 0 });
      const [r, g, b, a] = shade(PILL.cx, PILL.cy - PILL.hy + 0.5, rest, flat(0.6));
      expect(a).toBeCloseTo(0.5, 6);
      expect(r).toBeLessThanOrEqual(a);
      expect(r / a).toBeGreaterThan(0.5);
      expect(r / a).toBeLessThan(0.75);
      expect(g).toBeCloseTo(r, 6);
      expect(b).toBeCloseTo(r, 6);
    });
  });

  describe("outside the lens", () => {
    it("far away, a lifted lens draws nothing to speak of", () => {
      for (const [x, y] of [
        [PILL.cx + 200, PILL.cy],
        [PILL.cx, PILL.cy - 120],
        [PILL.cx - 90, PILL.cy + 90],
      ]) {
        const [r, g, b, a] = shade(x, y, lensOf("switch"));
        expect([r, g, b]).toEqual([0, 0, 0]);
        expect(a).toBeLessThan(1e-5);
      }
    });

    it("a resting lens draws nothing beyond its box and hairline, and does not read the scene there", () => {
      const sample = vi.fn(flat(0.5));
      for (const kind of ["switch", "slider"] as const) {
        const rest = lensOf(kind, { lift: 0 });
        // 3 px out: past the hairline (0.85) and two pixels' ramp.
        expect(shade(PILL.cx, PILL.cy - PILL.hy - 3, rest, sample)).toEqual([0, 0, 0, 0]);
        expect(shade(PILL.cx + PILL.hx + 3, PILL.cy, rest, sample)).toEqual([0, 0, 0, 0]);
        expect(shade(PILL.cx + 100, PILL.cy + 100, rest, sample)).toEqual([0, 0, 0, 0]);
        // Below it, where a lifted lens has its shadow.
        expect(shade(PILL.cx, PILL.cy + PILL.hy + 6, rest, sample)).toEqual([0, 0, 0, 0]);
      }
      expect(sample).not.toHaveBeenCalled();
    });

    it("a resting lens has no shadow and no hairline even right at its edge", () => {
      const rest = lensOf("switch", { lift: 0 });
      // Just outside the left end, where a lifted lens has its hairline.
      expect(shade(PILL.cx - PILL.hx - 0.4, PILL.cy, rest, flat(1))).toEqual([0, 0, 0, 0]);
      expect(shade(PILL.cx, PILL.cy + PILL.hy + 1.5, rest, flat(1))).toEqual([0, 0, 0, 0]);
      // Negative lifts count as resting.
      expect(shade(PILL.cx, PILL.cy + PILL.hy + 6, lensOf("switch", { lift: -1 }))).toEqual([0, 0, 0, 0]);
    });

    it("overwrites whatever the output held", () => {
      const out = new Float32Array([0.3, 0.4, 0.5, 0.6]);
      shadeThumbPixel(PILL.cx + 300, PILL.cy, PILL, lensOf("switch", { lift: 0 }), 1, flat(0.5), out);
      expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    });
  });

  describe("the shadow", () => {
    const below: [number, number] = [PILL.cx, PILL.cy + PILL.hy + 8];
    const above: [number, number] = [PILL.cx, PILL.cy - PILL.hy - 8];

    it("is cast below a lifted lens, not above it: black, with only an alpha", () => {
      const lens = lensOf("switch");
      const under = shade(...below, lens);
      const over = shade(...above, lens);
      expect(under.slice(0, 3)).toEqual([0, 0, 0]);
      // 0.13 strength times the ring's share there.
      expect(under[3]).toBeGreaterThan(0.03);
      expect(under[3]).toBeLessThan(0.13);
      expect(over[3]).toBeLessThan(0.001);
      expect(under[3]).toBeGreaterThan(over[3] * 50);
    });

    it("fades under the part of a pixel the lens covers", () => {
      // On the lens's drawn edge at the bottom: part lens, part what is around it.
      const edge: [number, number] = [PILL.cx, PILL.cy + PILL.hy - 0.5];
      const covered = shade(...edge, lensOf("switch", {}, { hairline: 0, shadow: 0 }))[3];
      expect(covered).toBeGreaterThan(0.2);
      expect(covered).toBeLessThan(0.8);
      // What is drawn there is the lens over the ring: take the lens off to read the ring.
      const ring = (alpha: number) => {
        const drawn = shade(...edge, lensOf("switch", { alpha }, { hairline: 0 }))[3];
        return (drawn - covered * alpha) / (1 - covered * alpha);
      };
      expect(ring(1)).toBeGreaterThan(0.01);
      // The ring goes with the lens's opacity and with the share of the pixel the lens leaves.
      expect(ring(1) / ring(0.5)).toBeCloseTo((2 * (1 - covered)) / (1 - 0.5 * covered), 4);
    });

    it("is as strong as the look's shadow, the lift and the lens's opacity", () => {
      const full = shade(...below, lensOf("switch"))[3];
      expect(shade(...below, lensOf("switch", {}, { shadow: 0 }))[3]).toBe(0);
      expect(shade(...below, lensOf("switch", {}, { shadow: 0.26 }))[3]).toBeCloseTo(full * 2, 6);
      expect(shade(...below, lensOf("switch", { lift: 0.5 }))[3]).toBeCloseTo(full / 2, 6);
      expect(shade(...below, lensOf("switch", { alpha: 0.5 }))[3]).toBeCloseTo(full / 2, 6);
      // Deeper on a dark surface, by the dark look's own number.
      const dark = { ...lensOf("switch"), look: glassThumbLook("switch", "dark") };
      expect(shade(...below, dark)[3]).toBeCloseTo((full * 0.33) / 0.13, 6);
    });

    it("never exceeds full black", () => {
      const heavy = shade(...below, lensOf("switch", {}, { shadow: 50 }));
      expect(heavy[3]).toBe(1);
      expect(heavy.slice(0, 3)).toEqual([0, 0, 0]);
    });

    it("moves with the look's offset and spreads with its blur", () => {
      // No offset: the ring sits evenly around the lens.
      const centred = lensOf("switch", {}, { shadowOffset: 0 });
      expect(shade(...above, centred)[3]).toBeCloseTo(shade(...below, centred)[3], 6);
      // A wider blur reaches further down.
      const far: [number, number] = [PILL.cx, PILL.cy + PILL.hy + 16];
      expect(shade(...far, lensOf("switch", {}, { shadowBlur: 18 }))[3]).toBeGreaterThan(
        shade(...far, lensOf("switch"))[3] * 2,
      );
      // A wider ring is a darker one where it lies.
      expect(shade(...below, lensOf("switch", {}, { shadowWidth: 30 }))[3]).toBeGreaterThan(
        shade(...below, lensOf("switch"))[3],
      );
      expect(shade(...below, lensOf("switch", {}, { shadowWidth: 0 }))[3]).toBe(0);
    });

    it("scales with the lens: twice the lens casts it twice as far", () => {
      const big: ThumbShape = { cx: 120, cy: 80, hx: 50, hy: 33, radius: 33 };
      const small = shade(...below, lensOf("switch", {}, { hairline: 0 }))[3];
      const large = shade(120, 80 + 33 + 16, lensOf("switch", {}, { hairline: 0 }), flat(0.5), big)[3];
      expect(large).toBeCloseTo(small, 6);
    });

    it("a blur of 0 is a hard-edged ring, not a division by zero", () => {
      const sharp = lensOf("switch", {}, { shadowBlur: 0 });
      for (let y = PILL.cy - 40; y <= PILL.cy + 50; y += 1.7) {
        for (let x = PILL.cx - 45; x <= PILL.cx + 45; x += 2.3) {
          for (const value of shade(x, y, sharp)) {
            expect(Number.isFinite(value)).toBe(true);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThanOrEqual(1);
          }
        }
      }
      // The ring is the outer 5.9 px of the lens's outline moved 7.5 px down: at full strength
      // 5 px below the lens, and gone just past where that outline ends.
      expect(shade(PILL.cx, PILL.cy + PILL.hy + 5, sharp)[3]).toBeCloseTo(0.13, 4);
      expect(shade(PILL.cx, PILL.cy + PILL.hy + 9, sharp)[3]).toBeLessThan(1e-6);
      // Nor right under the lens's own edge, which the ring does not reach back to.
      expect(shade(PILL.cx, PILL.cy + PILL.hy + 1.2, sharp, flat(1))[3]).toBeLessThan(1e-6);
    });

    it("shows through a lens that is only partly opaque", () => {
      const [r, g, b, a] = shade(PILL.cx, PILL.cy, lensOf("switch", { alpha: 0.5 }));
      const opaque = shade(PILL.cx, PILL.cy, lensOf("switch"));
      // The colour is exactly half; the alpha a little more than half.
      expect(r).toBeCloseTo(opaque[0] / 2, 6);
      expect(g).toBeCloseTo(opaque[1] / 2, 6);
      expect(b).toBeCloseTo(opaque[2] / 2, 6);
      expect(a).toBeGreaterThan(0.5);
      expect(a).toBeLessThan(0.52);
    });
  });

  describe("the hairline", () => {
    const flank: [number, number] = [PILL.cx - PILL.hx - 0.4, PILL.cy];
    const cap: [number, number] = [PILL.cx, PILL.cy - PILL.hy - 0.4];
    const shadowless = { shadow: 0 };

    it("darkens a thin band just outside a lifted lens, strongest on the flanks", () => {
      const lens = lensOf("switch", {}, shadowless);
      const side = shade(...flank, lens, flat(1));
      const top = shade(...cap, lens, flat(1));
      expect(side.slice(0, 3)).toEqual([0, 0, 0]);
      expect(side[3]).toBeGreaterThan(0.05);
      expect(side[3]).toBeLessThan(0.1);
      // The light look keeps 30% of it at the top and bottom.
      expect(top[3]).toBeGreaterThan(0.02);
      expect(top[3]).toBeLessThan(side[3] * 0.6);
      // Two px out there is none.
      expect(shade(flank[0] - 2, flank[1], lens, flat(1))[3]).toBe(0);
    });

    it("is the look's: its strength, its width, its cap", () => {
      const of = (look: Partial<GlassThumbLook>, at = flank) =>
        shade(...at, lensOf("switch", {}, { ...shadowless, ...look }), flat(1))[3];
      expect(of({ hairline: 0 })).toBe(0);
      expect(of({ hairline: 0.17 })).toBeCloseTo(of({}) / 2, 6);
      expect(of({ hairlineWidth: 0 })).toBe(0);
      // A wider line reaches a point 1.5 px out; the default one does not.
      const further: [number, number] = [flank[0] - 1.6, flank[1]];
      expect(of({}, further)).toBe(0);
      expect(of({ hairlineWidth: 3 }, further)).toBeGreaterThan(0.05);
      // The dark look has none at the top and bottom.
      expect(of({ hairlineCap: 0 }, cap)).toBeLessThan(1e-6);
      expect(of({ hairlineCap: 1 }, cap)).toBeGreaterThan(of({}, cap) * 2);
      // The cap does not change the flanks.
      expect(of({ hairlineCap: 0 })).toBeCloseTo(of({ hairlineCap: 1 }), 6);
    });

    it("never quite blacks out what is under it", () => {
      // Far stronger and wider than any look's, over a dark picture: 95% where it is whole.
      const lens = lensOf("switch", {}, { ...shadowless, hairline: 50, hairlineWidth: 30 });
      expect(shade(PILL.cx - PILL.hx - 1, PILL.cy, lens, flat(0.1))[3]).toBeCloseTo(0.95, 6);
      expect(shade(PILL.cx, PILL.cy - PILL.hy - 1, lens, flat(0.1))[3]).toBeCloseTo(0.95, 6);
    });

    it("is stronger over a dark backdrop, up to a limit", () => {
      const lens = lensOf("switch", {}, shadowless);
      const onWhite = shade(...flank, lens, flat(1))[3];
      const onGrey = shade(...flank, lens, flat(0.5))[3];
      const onBlack = shade(...flank, lens, flat(0))[3];
      expect(onGrey).toBeCloseTo(onWhite * 2, 5);
      expect(onBlack).toBeGreaterThan(onGrey);
      // Backdrops darker than 0.35 all count the same.
      expect(onBlack).toBeCloseTo(shade(...flank, lens, flat(0.2))[3], 6);
      expect(onBlack).toBeLessThanOrEqual(0.95);
    });

    it("reads the backdrop under the pixel itself", () => {
      const sample = vi.fn(flat(1));
      shade(...flank, lensOf("switch", {}, shadowless), sample);
      expect(sample).toHaveBeenCalledTimes(1);
      expect(sample.mock.calls[0].slice(0, 2)).toEqual(flank);
    });

    it("fades with the lens's opacity", () => {
      const full = shade(...flank, lensOf("switch", {}, shadowless), flat(1))[3];
      expect(shade(...flank, lensOf("switch", { alpha: 0.25 }, shadowless), flat(1))[3]).toBeCloseTo(
        full / 4,
        6,
      );
    });
  });

  describe("the lens's opacity", () => {
    it("at 0 draws nothing anywhere", () => {
      for (const kind of ["switch", "slider"] as const) {
        const gone = lensOf(kind, { alpha: 0 });
        for (let y = PILL.cy - 30; y <= PILL.cy + 40; y += 3.1) {
          for (let x = PILL.cx - 40; x <= PILL.cx + 40; x += 3.7) {
            expect(shade(x, y, gone, flat(0.2))).toEqual([0, 0, 0, 0]);
          }
        }
      }
    });

    it("scales the face", () => {
      const opaque = shade(PILL.cx, PILL.cy, lensOf("slider", {}, { shadow: 0 }));
      for (const alpha of [0.25, 0.5, 0.75]) {
        const faded = shade(PILL.cx, PILL.cy, lensOf("slider", { alpha }, { shadow: 0 }));
        expect(faded[3]).toBeCloseTo(alpha, 6);
        for (let c = 0; c < 3; c += 1) expect(faded[c]).toBeCloseTo(opaque[c] * alpha, 6);
      }
    });

    it("is clamped to 0..1, as is the lift", () => {
      expect(shade(PILL.cx, PILL.cy, lensOf("switch", { alpha: 4 }))).toEqual(
        shade(PILL.cx, PILL.cy, lensOf("switch")),
      );
      expect(shade(PILL.cx, PILL.cy, lensOf("switch", { alpha: -4 }))).toEqual([0, 0, 0, 0]);
      const below: [number, number] = [PILL.cx, PILL.cy + PILL.hy + 8];
      expect(shade(...below, lensOf("switch", { lift: 7 }))).toEqual(shade(...below, lensOf("switch")));
      const rim: [number, number] = [PILL.cx - PILL.hx + 3, PILL.cy + 2];
      expect(shade(...rim, lensOf("switch", { lift: 7 }), ramp)).toEqual(
        shade(...rim, lensOf("switch"), ramp),
      );
    });
  });

  describe("how the glass bends", () => {
    const rim: [number, number] = [PILL.cx - PILL.hx + 3, PILL.cy + 2];
    /** Where a pixel's one read of the scene lands. */
    const readAt = (at: [number, number], lens: GlassThumbLens) => {
      const sample = vi.fn(ramp);
      shade(...at, lens, sample);
      return sample.mock.calls.map((call) => [call[0], call[1]] as [number, number]);
    };
    const quiet = { reflect: 0, dispersion: 0 };

    it("a switch and a slider bend the same scene differently", () => {
      const toggle = shade(...rim, lensOf("switch"), ramp);
      const slider = shade(...rim, lensOf("slider"), ramp);
      expect(Math.abs(toggle[0] - slider[0])).toBeGreaterThan(0.05);
      // Even with the very same look: the kind alone picks the lens.
      const look = glassThumbLook("switch");
      const a = shade(...rim, { kind: "switch", lift: 1, alpha: 1, look }, ramp);
      const b = shade(...rim, { kind: "slider", lift: 1, alpha: 1, look }, ramp);
      expect(Math.abs(a[0] - b[0])).toBeGreaterThan(0.05);
      // In the middle of the face neither bends anything, and they agree.
      const centreA = shade(PILL.cx + 0.001, PILL.cy, { kind: "switch", lift: 1, alpha: 1, look }, flat(0.5));
      const centreB = shade(PILL.cx + 0.001, PILL.cy, { kind: "slider", lift: 1, alpha: 1, look }, flat(0.5));
      expect(centreA[0]).toBeCloseTo(centreB[0], 5);
    });

    it("a lifted switch reads outward near its ends: the track pinches in", () => {
      const [[x]] = readAt(rim, lensOf("switch", {}, quiet));
      expect(x).toBeLessThan(rim[0] - 3);
      // Less with a gentler pinch, none with none (the squeeze aside).
      const [[gentler]] = readAt(rim, lensOf("switch", {}, { ...quiet, pinchX: 0.1 }));
      expect(gentler).toBeGreaterThan(x);
      expect(gentler).toBeLessThan(rim[0]);
      const [[none]] = readAt(rim, lensOf("switch", {}, { ...quiet, pinchX: 0, pinchY: 0, squeeze: 0 }));
      expect(none).toBeCloseTo(rim[0], 6);
    });

    it("a lifted switch squeezes its long axis through the centre", () => {
      const mid: [number, number] = [PILL.cx + 6, PILL.cy];
      const look = { ...quiet, pinchX: 0, pinchY: 0 };
      const [[x, y]] = readAt(mid, lensOf("switch", {}, look));
      // 0.18 of the distance from the centre, further out.
      expect(x).toBeCloseTo(mid[0] + 0.18 * 6, 5);
      expect(y).toBeCloseTo(mid[1], 5);
      const [[unsqueezed]] = readAt(mid, lensOf("switch", {}, { ...look, squeeze: 0 }));
      expect(unsqueezed).toBeCloseTo(mid[0], 6);
    });

    it("a lifted slider bends hard at the very rim, inward, and not at all deeper in", () => {
      const [[x]] = readAt(rim, lensOf("slider", {}, quiet));
      expect(x).toBeGreaterThan(rim[0] + 1);
      const [[none]] = readAt(rim, lensOf("slider", {}, { ...quiet, rimBend: 0 }));
      expect(none).toBeCloseTo(rim[0], 6);
      // The band is 16% of the short side: 5.3 px. Past it, straight through.
      const deep: [number, number] = [PILL.cx - PILL.hx + 9, PILL.cy];
      const [[straight]] = readAt(deep, lensOf("slider", {}, quiet));
      expect(straight).toBeCloseTo(deep[0], 6);
      // A wider band reaches there.
      const [[bent]] = readAt(deep, lensOf("slider", {}, { ...quiet, rimBand: 0.6 }));
      expect(bent).toBeGreaterThan(deep[0] + 0.5);
    });

    it("a lifted slider splits red from blue at the rim", () => {
      const edge: [number, number] = [PILL.cx - PILL.hx + 1.5, PILL.cy];
      const split = shade(...edge, lensOf("slider", {}, { dispersion: 0.2 }), greyRamp);
      expect(Math.abs(split[0] - split[2])).toBeGreaterThan(0.01);
      // Three reads: one a channel, spread along the edge's normal.
      const reads = readAt(edge, lensOf("slider", {}, { dispersion: 0.2 }));
      expect(reads).toHaveLength(3);
      expect(reads[0][0]).toBeGreaterThan(reads[1][0]);
      expect(reads[2][0]).toBeLessThan(reads[1][0]);
      expect(reads[0][0] - reads[1][0]).toBeCloseTo(reads[1][0] - reads[2][0], 5);

      // No dispersion, one read, and a grey scene stays grey.
      const whole = shade(...edge, lensOf("slider", {}, { dispersion: 0 }), greyRamp);
      expect(whole[0]).toBeCloseTo(whole[2], 6);
      expect(readAt(edge, lensOf("slider", {}, { dispersion: 0 }))).toHaveLength(1);
      // A switch never splits.
      const toggle = shade(...edge, lensOf("switch", {}, { dispersion: 0.2, reflect: 0 }), greyRamp);
      expect(toggle[0]).toBeCloseTo(toggle[2], 6);
    });

    it("at rest both bend like a body: pulled inward at the rim, the same for either kind", () => {
      const restSwitch = readAt(rim, lensOf("switch", { lift: 0 }));
      const restSlider = readAt(rim, lensOf("slider", { lift: 0 }));
      // The slider's resting rim also splits colour (three reads); its middle read is the body's.
      expect(restSwitch).toHaveLength(1);
      expect(restSlider).toHaveLength(3);
      expect(restSlider[1][0]).toBeCloseTo(restSwitch[0][0], 6);
      expect(restSwitch[0][0]).toBeGreaterThan(rim[0] + 1);
      // And the resting look ignores the lifted lens's numbers.
      const changed = readAt(rim, lensOf("switch", { lift: 0 }, { pinchX: 2, squeeze: 1 }));
      expect(changed[0][0]).toBeCloseTo(restSwitch[0][0], 6);
    });

    it("blends from the body's bend to the lens's as it lifts", () => {
      const look = quiet;
      const [[rest]] = readAt(rim, lensOf("switch", { lift: 0 }, look));
      const [[half]] = readAt(rim, lensOf("switch", { lift: 0.5 }, look));
      const [[full]] = readAt(rim, lensOf("switch", { lift: 1 }, look));
      expect(half).toBeCloseTo((rest + full) / 2, 5);
      expect(rest).toBeGreaterThan(full);
    });

    it("a lifted switch catches the backdrop's colour on its rim, top and bottom", () => {
      const top: [number, number] = [PILL.cx, PILL.cy - PILL.hy + 1];
      // A scene that is white beyond the lens's sides and black under it.
      const sides: ThumbSceneSampler = (x, _y, out) => {
        const value = Math.abs(x - PILL.cx) > 8 ? 1 : 0;
        out[0] = value;
        out[1] = value;
        out[2] = value;
      };
      const without = shade(...top, lensOf("switch", {}, { reflect: 0 }), sides);
      const reflecting = shade(...top, lensOf("switch", {}, { reflect: 1 }), sides);
      expect(reflecting[0]).toBeGreaterThan(without[0] + 0.05);
      // Not at rest, and not on a slider.
      expect(shade(...top, lensOf("switch", { lift: 0 }, { reflect: 1 }), sides)).toEqual(
        shade(...top, lensOf("switch", { lift: 0 }, { reflect: 0 }), sides),
      );
      expect(shade(...top, lensOf("slider", {}, { reflect: 1 }), sides)).toEqual(
        shade(...top, lensOf("slider", {}, { reflect: 0 }), sides),
      );
      // Nor deeper than the bevel.
      const deeper: [number, number] = [PILL.cx, PILL.cy - PILL.hy + 5];
      expect(shade(...deeper, lensOf("switch", {}, { reflect: 1 }), sides)).toEqual(
        shade(...deeper, lensOf("switch", {}, { reflect: 0 }), sides),
      );
    });
  });

  describe("whatever it is given", () => {
    const looks: Array<[string, GlassThumbLens]> = [
      ["a light switch", { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch", "light") }],
      ["a dark switch", { kind: "switch", lift: 0.6, alpha: 0.8, look: glassThumbLook("switch", "dark") }],
      ["a light slider", { kind: "slider", lift: 1, alpha: 1, look: glassThumbLook("slider", "light") }],
      ["a dark slider", { kind: "slider", lift: 0.3, alpha: 1, look: glassThumbLook("slider", "dark") }],
      ["a resting slider", { kind: "slider", lift: 0, alpha: 1, look: glassThumbLook("slider") }],
    ];

    it.each(looks)("%s is premultiplied colour within 0..1 at every pixel", (_name, lens) => {
      for (const sample of [ramp, flat(0), flat(1), flat(1, 0, 0)]) {
        for (let y = PILL.cy - 40; y <= PILL.cy + 50; y += 2.3) {
          for (let x = PILL.cx - 50; x <= PILL.cx + 50; x += 2.9) {
            const [r, g, b, a] = shade(x, y, lens, sample);
            expect(Number.isFinite(a)).toBe(true);
            expect(a).toBeGreaterThanOrEqual(0);
            expect(a).toBeLessThanOrEqual(1);
            for (const channel of [r, g, b]) {
              expect(channel).toBeGreaterThanOrEqual(0);
              expect(channel).toBeLessThanOrEqual(a + 1e-6);
            }
          }
        }
      }
    });

    it("is the same on the left and the right of a symmetric scene", () => {
      const sample: ThumbSceneSampler = (x, y, out) => {
        out[0] = Math.min(Math.abs(x - PILL.cx) / 40, 1);
        out[1] = Math.min(Math.max(y / 80, 0), 1);
        out[2] = 0.3;
      };
      for (const lens of [lensOf("switch"), lensOf("slider"), lensOf("switch", { lift: 0.4 })]) {
        for (const [dx, dy] of [
          [3, 0],
          [22, 4],
          [24.5, -6],
          [27, 9],
          [10, 20],
          [14, -16.2],
        ]) {
          const right = shade(PILL.cx + dx, PILL.cy + dy, lens, sample);
          const left = shade(PILL.cx - dx, PILL.cy + dy, lens, sample);
          // The slider's red and blue swap sides with the fringe; green and alpha do not.
          expect(left[1]).toBeCloseTo(right[1], 5);
          expect(left[3]).toBeCloseTo(right[3], 6);
          if (lens.kind === "switch") {
            expect(left[0]).toBeCloseTo(right[0], 5);
            expect(left[2]).toBeCloseTo(right[2], 5);
          }
        }
      }
    });

    it("draws shapes too small to have a face without a NaN", () => {
      const speck: ThumbShape = { cx: 5, cy: 5, hx: 0.3, hy: 0.2, radius: 0.2 };
      const none: ThumbShape = { cx: 5, cy: 5, hx: 0, hy: 0, radius: 0 };
      for (const shape of [speck, none]) {
        for (const lens of [lensOf("switch"), lensOf("slider"), lensOf("slider", { lift: 0 })]) {
          for (let y = 0; y <= 10; y += 0.7) {
            for (let x = 0; x <= 10; x += 0.7) {
              for (const value of shade(x, y, lens, ramp, shape)) {
                expect(Number.isFinite(value)).toBe(true);
                expect(value).toBeGreaterThanOrEqual(0);
                expect(value).toBeLessThanOrEqual(1);
              }
            }
          }
        }
      }
    });

    it("does not change the lens, the look or the shape", () => {
      const lens = lensOf("switch");
      const before = JSON.stringify(lens);
      const shape = { ...PILL };
      shade(PILL.cx - 20, PILL.cy + 3, lens, ramp, shape);
      expect(JSON.stringify(lens)).toBe(before);
      expect(shape).toEqual(PILL);
    });
  });
});

describe("the library's own lens over the thumb's", () => {
  /** Where each read of the scene lands, in order. */
  const readsAt = (at: [number, number], lens: GlassThumbLens, optics?: ThumbOptics | null) => {
    const sample = vi.fn(ramp);
    const out = new Float32Array(4);
    if (optics === undefined) shadeThumbPixel(at[0], at[1], PILL, lens, 1, sample, out);
    else shadeThumbPixel(at[0], at[1], PILL, lens, 1, sample, out, optics);
    return sample.mock.calls.map((call) => [call[0], call[1]] as [number, number]);
  };
  /** Well inside the face, off both axes: one read of the scene, no rim, no reflection. */
  const inside: [number, number] = [PILL.cx + 9, PILL.cy + 5];
  /** A lens that is all displacement, with the fold cap out of the way. */
  const lensLook = { scaleX: 14, scaleY: 10, depth: 80, maxSlope: 100 };
  const oursAt = (look: Partial<GlassThumbLook>, at: [number, number]): [number, number, number] => {
    const optics = resolveThumbOptics({ ...glassThumbLook("switch"), ...look }, PILL);
    if (!optics) throw new Error("the look left the lens off");
    const out = new Float64Array(3);
    thumbOpticsAt(optics, at[0] - PILL.cx, at[1] - PILL.cy, out);
    return [out[0], out[1], out[2]];
  };

  it.each(["switch", "slider"] as const)(
    "is not there for a default %s: every pixel is what it is without it",
    (kind) => {
      const lens = lensOf(kind);
      for (let y = PILL.cy - PILL.hy - 6; y <= PILL.cy + PILL.hy + 20; y += 2.5) {
        for (let x = PILL.cx - PILL.hx - 6; x <= PILL.cx + PILL.hx + 6; x += 2.5) {
          const plain = new Float32Array(4);
          const resolved = new Float32Array(4);
          shadeThumbPixel(x, y, PILL, lens, 0.5, ramp, plain, null);
          shadeThumbPixel(x, y, PILL, lens, 0.5, ramp, resolved);
          expect(Array.from(resolved), `at ${x}, ${y}`).toEqual(Array.from(plain));
        }
      }
    },
  );

  it("reads the scene once per pixel when it is off, as before", () => {
    expect(readsAt(inside, lensOf("switch"))).toHaveLength(1);
    expect(readsAt(inside, lensOf("switch", {}, lensLook))).toHaveLength(1);
  });

  it("moves the read by its own displacement, over the thumb's bend", () => {
    const [[plainX, plainY]] = readsAt(inside, lensOf("switch"));
    const [[x, y]] = readsAt(inside, lensOf("switch", {}, lensLook));
    const [dx, dy] = oursAt(lensLook, inside);
    expect(Math.abs(dx)).toBeGreaterThan(0.5);
    expect(Math.abs(dy)).toBeGreaterThan(0.5);
    expect(x - plainX).toBeCloseTo(dx, 9);
    expect(y - plainY).toBeCloseTo(dy, 9);
  });

  it("is measured from the lens's centre, wherever the lens is", () => {
    const moved: ThumbShape = { ...PILL, cx: PILL.cx + 31, cy: PILL.cy - 12 };
    const read = (shape: ThumbShape, look: Partial<GlassThumbLook>): [number, number] => {
      const sample = vi.fn(ramp);
      const at: [number, number] = [shape.cx + 9, shape.cy + 5];
      shadeThumbPixel(at[0], at[1], shape, lensOf("switch", {}, look), 1, sample, new Float32Array(4));
      return [sample.mock.calls[0][0] - at[0], sample.mock.calls[0][1] - at[1]];
    };
    const here = read(PILL, lensLook);
    const there = read(moved, lensLook);
    expect(there[0]).toBeCloseTo(here[0], 9);
    expect(there[1]).toBeCloseTo(here[1], 9);
  });

  it("comes in with the lift", () => {
    for (const lift of [0.25, 0.5, 1]) {
      const [[plainX, plainY]] = readsAt(inside, lensOf("switch", { lift }));
      const [[x, y]] = readsAt(inside, lensOf("switch", { lift }, lensLook));
      const [dx, dy] = oursAt(lensLook, inside);
      expect(x - plainX).toBeCloseTo(dx * lift, 9);
      expect(y - plainY).toBeCloseTo(dy * lift, 9);
    }
  });

  it("does nothing to a thumb at rest", () => {
    const at: [number, number] = [PILL.cx + 9, PILL.cy + 5];
    const resting = shade(...at, lensOf("switch", { lift: 0 }), ramp);
    expect(shade(...at, lensOf("switch", { lift: 0 }, { ...lensLook, glow: 2, edge: 2 }), ramp)).toEqual(
      resting,
    );
  });

  it("uses the lens it is handed rather than working one out", () => {
    const lens = lensOf("switch", {}, lensLook);
    const other = resolveThumbOptics({ ...lens.look, scaleX: 3, scaleY: 3 }, PILL);
    const [[plainX]] = readsAt(inside, lens, null);
    const [[x]] = readsAt(inside, lens, other);
    const [[own]] = readsAt(inside, lens);
    expect(x - plainX).toBeCloseTo(oursAt({ ...lensLook, scaleX: 3, scaleY: 3 }, inside)[0], 9);
    expect(own - plainX).toBeCloseTo(oursAt(lensLook, inside)[0], 9);
    // Handed none, the thumb is drawn without it, whatever its look says.
    expect(readsAt(inside, lens, null)).toEqual(readsAt(inside, lensOf("switch")));
  });

  describe("its light", () => {
    // The glow lies along the light's axis: full at the bottom right, none at the top right.
    const lit: [number, number] = [PILL.cx + 12, PILL.cy + 12];
    const unlit: [number, number] = [PILL.cx + 12, PILL.cy - 12];
    const glow = { glow: 4, depth: 80, reflect: 0 };
    const plain = { reflect: 0 };

    it("falls where the lens's glow falls", () => {
      expect(oursAt(glow, lit)[2]).toBeGreaterThan(0.3);
      expect(oursAt(glow, lit)[2]).toBeLessThan(0.52);
      expect(oursAt(glow, unlit)[2]).toBe(0);
      // Nearer the rim it is at its most: 52% of the way to white.
      expect(oursAt(glow, [PILL.cx + 15, PILL.cy + 12])[2]).toBeCloseTo(0.52, 9);
    });

    it.each([
      ["a black scene", 0],
      ["a dark scene", 0.2],
      ["a bright scene", 0.8],
    ])("takes %s towards white before the face is drawn over it", (_name, value) => {
      // Lit by L, a scene of one colour c is drawn as a scene of c + (1 - c) L is unlit:
      // the veil, the shades and the shine all go over the light.
      const amount = oursAt(glow, lit)[2];
      for (const kind of ["switch", "slider"] as const) {
        const got = shade(...lit, lensOf(kind, {}, glow), flat(value));
        const same = shade(...lit, lensOf(kind, {}, plain), flat(value + (1 - value) * amount));
        for (let channel = 0; channel < 4; channel += 1) expect(got[channel]).toBeCloseTo(same[channel], 6);
        expect(got[0]).toBeGreaterThan(shade(...lit, lensOf(kind, {}, plain), flat(value))[0] + 0.03);
      }
    });

    it("comes in with the lift", () => {
      const amount = oursAt(glow, lit)[2];
      const state = { lift: 0.5, alpha: 1 };
      const got = shade(...lit, lensOf("slider", state, glow), flat(0.2));
      const same = shade(...lit, lensOf("slider", state, plain), flat(0.2 + 0.8 * amount * 0.5));
      for (let channel = 0; channel < 4; channel += 1) expect(got[channel]).toBeCloseTo(same[channel], 6);
    });

    it("lights each channel alike, by how far it is from white", () => {
      const amount = oursAt(glow, lit)[2];
      const lift = (value: number) => value + (1 - value) * amount;
      const got = shade(...lit, lensOf("slider", {}, { ...glow, vivid: 0 }), flat(0.1, 0.5, 0.9));
      const same = shade(
        ...lit,
        lensOf("slider", {}, { ...plain, vivid: 0 }),
        flat(lift(0.1), lift(0.5), lift(0.9)),
      );
      for (let channel = 0; channel < 4; channel += 1) expect(got[channel]).toBeCloseTo(same[channel], 6);
    });

    it("leaves the face as it was where the glow does not fall", () => {
      const dark = flat(0.2);
      expect(shade(...unlit, lensOf("slider", {}, glow), dark)).toEqual(
        shade(...unlit, lensOf("slider", {}, plain), dark),
      );
    });

    it("lights along the edge too", () => {
      const rim: [number, number] = [PILL.cx, PILL.cy - PILL.hy + 0.5];
      const edge = { edge: 4, reflect: 0 };
      expect(oursAt(edge, rim)[2]).toBeCloseTo(0.52, 9);
      expect(oursAt(edge, [PILL.cx, PILL.cy])[2]).toBe(0);
      const got = shade(...rim, lensOf("slider", {}, edge), flat(0.2));
      expect(got[0]).toBeGreaterThan(shade(...rim, lensOf("slider", {}, plain), flat(0.2))[0] + 0.05);
    });
  });
});

describe("the colour separation along the bend", () => {
  const reads = (at: [number, number], lens: GlassThumbLens) => {
    const sample = vi.fn(ramp);
    shadeThumbPixel(at[0], at[1], PILL, lens, 1, sample, new Float32Array(4));
    return sample.mock.calls.map((call) => [call[0], call[1]] as [number, number]);
  };
  /** Near the left end of the pill, where a lifted switch pinches hard. */
  const bent: [number, number] = [PILL.cx - PILL.hx + 6, PILL.cy + 3];

  it("reads the scene three times, red and green further along the bend than blue", () => {
    const [[plainX, plainY]] = reads(bent, lensOf("switch"));
    const shiftX = plainX - bent[0];
    const shiftY = plainY - bent[1];
    expect(Math.hypot(shiftX, shiftY)).toBeGreaterThan(2);

    const three = reads(bent, lensOf("switch", {}, { chroma: 1.5 }));
    expect(three).toHaveLength(3);
    const [red, green, blue] = three;
    expect(red[0]).toBeCloseTo(bent[0] + shiftX * 1.3, 9);
    expect(red[1]).toBeCloseTo(bent[1] + shiftY * 1.3, 9);
    expect(green[0]).toBeCloseTo(bent[0] + shiftX * 1.15, 9);
    expect(green[1]).toBeCloseTo(bent[1] + shiftY * 1.15, 9);
    // Blue stays where the single read was.
    expect(blue[0]).toBeCloseTo(plainX, 9);
    expect(blue[1]).toBeCloseTo(plainY, 9);
  });

  it("takes red from the red read, green from the green, blue from the blue", () => {
    // A grey ramp: the further left a channel is read, the darker it comes out.
    const [[plainX]] = reads(bent, lensOf("switch"));
    expect(plainX).toBeLessThan(bent[0]);
    const quiet = { vivid: 0, reflect: 0 };
    const [r, g, b] = shade(...bent, lensOf("switch", {}, { ...quiet, chroma: 2 }), greyRamp);
    expect(r).toBeLessThan(g);
    expect(g).toBeLessThan(b);
    const [r0, g0, b0] = shade(...bent, lensOf("switch", {}, quiet), greyRamp);
    expect(r0).toBe(g0);
    expect(g0).toBe(b0);
    // Blue is read where everything was read before.
    expect(b).toBe(b0);
  });

  it("takes each channel from its own read and from no other", () => {
    // The first read is bright in red only, the second in green only, the third in blue only.
    let call = 0;
    const tagged: ThumbSceneSampler = (_x, _y, out) => {
      out[0] = call === 0 ? 0.8 : 0.2;
      out[1] = call === 1 ? 0.8 : 0.2;
      out[2] = call === 2 ? 0.8 : 0.2;
      call += 1;
    };
    const quiet = { vivid: 0, reflect: 0 };
    for (const kind of ["switch", "slider"] as const) {
      const at: [number, number] = kind === "switch" ? bent : [PILL.cx - PILL.hx + 2, PILL.cy + 2];
      call = 0;
      const got = shade(...at, lensOf(kind, {}, { ...quiet, chroma: 2 }), tagged);
      expect(call).toBe(3);
      // Every channel got its bright read: the same as a scene that is bright all over.
      const bright = shade(...at, lensOf(kind, {}, { ...quiet, chroma: 2 }), flat(0.8));
      for (let channel = 0; channel < 4; channel += 1) expect(got[channel]).toBeCloseTo(bright[channel], 6);
    }
    // A slider's own fringe, with no separation asked for, routes its three reads the same way.
    const rim: [number, number] = [PILL.cx - PILL.hx + 2, PILL.cy + 2];
    call = 0;
    const own = shade(...rim, lensOf("slider", {}, quiet), tagged);
    expect(call).toBe(3);
    const bright = shade(...rim, lensOf("slider", {}, quiet), flat(0.8));
    for (let channel = 0; channel < 4; channel += 1) expect(own[channel]).toBeCloseTo(bright[channel], 6);
  });

  it("separates nothing where nothing bends", () => {
    const still = { pinchX: 0, pinchY: 0, squeeze: 0, reflect: 0, vivid: 0 };
    const centre: [number, number] = [PILL.cx + 4, PILL.cy];
    const three = reads(centre, lensOf("switch", {}, { ...still, chroma: 3 }));
    expect(three).toHaveLength(3);
    for (const [x, y] of three) {
      expect(x).toBeCloseTo(centre[0], 9);
      expect(y).toBeCloseTo(centre[1], 9);
    }
  });

  it("follows the library's lens as well as the thumb's own bend", () => {
    const lensLook = { scaleX: 14, scaleY: 10, depth: 80, maxSlope: 100 };
    const inside: [number, number] = [PILL.cx + 9, PILL.cy + 5];
    const [[plainX, plainY]] = reads(inside, lensOf("switch", {}, lensLook));
    const [red, green, blue] = reads(inside, lensOf("switch", {}, { ...lensLook, chroma: 1 }));
    expect(blue[0]).toBeCloseTo(plainX, 9);
    expect(red[0] - inside[0]).toBeCloseTo((plainX - inside[0]) * 1.2, 9);
    expect(red[1] - inside[1]).toBeCloseTo((plainY - inside[1]) * 1.2, 9);
    expect(green[0] - inside[0]).toBeCloseTo((plainX - inside[0]) * 1.1, 9);
  });

  it("keeps a slider's own fringe at the rim, on top", () => {
    const rim: [number, number] = [PILL.cx - PILL.hx + 2, PILL.cy + 2];
    const own = reads(rim, lensOf("slider"));
    // The slider's fringe alone: red and blue either side of green, along the normal.
    expect(own).toHaveLength(3);
    const shiftX = own[1][0] - rim[0];
    const shiftY = own[1][1] - rim[1];
    const both = reads(rim, lensOf("slider", {}, { chroma: 1 }));
    expect(both).toHaveLength(3);
    expect(both[0][0] - own[0][0]).toBeCloseTo(shiftX * 0.2, 9);
    expect(both[0][1] - own[0][1]).toBeCloseTo(shiftY * 0.2, 9);
    expect(both[1][0] - own[1][0]).toBeCloseTo(shiftX * 0.1, 9);
    expect(both[2][0]).toBeCloseTo(own[2][0], 9);
    expect(both[2][1]).toBeCloseTo(own[2][1], 9);
  });

  it("with no fringe of its own, a slider's three reads are the bend's alone", () => {
    const rim: [number, number] = [PILL.cx - PILL.hx + 2, PILL.cy + 2];
    const [[plainX, plainY]] = reads(rim, lensOf("slider", {}, { dispersion: 0 }));
    const [red, green, blue] = reads(rim, lensOf("slider", {}, { dispersion: 0, chroma: 1 }));
    expect(red[0] - rim[0]).toBeCloseTo((plainX - rim[0]) * 1.2, 9);
    expect(green[1] - rim[1]).toBeCloseTo((plainY - rim[1]) * 1.1, 9);
    expect(blue).toEqual([plainX, plainY]);
  });

  it("is off at 0 and below, and holds to LensParams's range above", () => {
    expect(reads(bent, lensOf("switch", {}, { chroma: 0 }))).toHaveLength(1);
    expect(reads(bent, lensOf("switch", {}, { chroma: -2 }))).toHaveLength(1);
    expect(reads(bent, lensOf("switch", {}, { chroma: Number.NaN }))).toHaveLength(1);
    const most = reads(bent, lensOf("switch", {}, { chroma: 8 }));
    expect(reads(bent, lensOf("switch", {}, { chroma: 500 }))).toEqual(most);
  });
});

describe("a slider's rim, in numbers", () => {
  const reads = (at: [number, number], lens: GlassThumbLens) => {
    const sample = vi.fn(ramp);
    shadeThumbPixel(at[0], at[1], PILL, lens, 1, sample, new Float32Array(4));
    return sample.mock.calls.map((call) => [call[0], call[1]] as [number, number]);
  };
  const look = glassThumbLook("slider");
  const size = 2 * PILL.hy;
  /** 2 px inside the left end, on the axis, and 2 px inside the top edge: the same depth. */
  const end: [number, number] = [PILL.cx - PILL.hx + 2, PILL.cy];
  const top: [number, number] = [PILL.cx, PILL.cy - PILL.hy + 2];

  it("bends as far inward under the top edge as at an end, each along its own normal", () => {
    const [, atEnd] = reads(end, lensOf("slider"));
    const [, atTop] = reads(top, lensOf("slider"));
    const inward = atEnd[0] - end[0];
    expect(inward).toBeGreaterThan(0.5);
    expect(atEnd[1] - end[1]).toBeCloseTo(0, 9);
    expect(atTop[1] - top[1]).toBeCloseTo(inward, 6);
    expect(atTop[0] - top[0]).toBeCloseTo(0, 9);
  });

  it("splits red from blue by the look's dispersion, the short side and the square of the rim's curve", () => {
    for (const at of [end, top]) {
      const axis = at === end ? 0 : 1;
      const [red, green, blue] = reads(at, lensOf("slider"));
      // The bend is rimBend x size x curve: that gives the curve at this depth.
      const curve = Math.abs(green[axis] - at[axis]) / (look.rimBend * size);
      expect(curve).toBeGreaterThan(0.05);
      expect(curve).toBeLessThan(1);
      const split = look.dispersion * size * curve * curve;
      expect(split).toBeGreaterThan(0.01);
      expect(Math.abs(blue[axis] - red[axis])).toBeCloseTo(2 * split, 9);
      expect(Math.abs(green[axis] - red[axis])).toBeCloseTo(split, 9);
    }
  });

  it("at rest, splits them by a share of how far the body pulls", () => {
    const resting = lensOf("slider", { lift: 0, alpha: 1 });
    const [red, green, blue] = reads(end, resting);
    const pull = Math.abs(green[0] - end[0]);
    expect(pull).toBeGreaterThan(0.2);
    expect(Math.abs(blue[0] - red[0])).toBeCloseTo(2 * THUMB_REST_RIM.dispersion * pull, 9);
  });
});

describe("the normal inside, along the straight edges", () => {
  // A box with square corners, 80 by 40: inside it every point is "along the straight edges".
  const box = { cx: 100, cy: 50, hx: 40, hy: 20, radius: 0 };
  const lean = Math.max(THUMB_REST_RIM.bezel * 0.35, 1);
  const normalAt = (x: number, y: number) => {
    const f: ThumbField = { d: 0, nx: 0, ny: 0, r: 0 };
    thumbShapeDistance(box, 1, x, y, f);
    return f;
  };

  it("leans towards the nearer edge, by how much nearer it is", () => {
    // 4 px from the bottom edge, 10 px from the right one.
    const nearBottom = normalAt(130, 66);
    expect(nearBottom.nx / nearBottom.ny).toBeCloseTo(Math.exp(-6 / lean), 6);
    expect(Math.hypot(nearBottom.nx, nearBottom.ny)).toBeCloseTo(1, 9);
    // 4 px from the right edge, 10 px from the bottom one: the other way round.
    const nearRight = normalAt(136, 60);
    expect(nearRight.ny / nearRight.nx).toBeCloseTo(Math.exp(-6 / lean), 6);
    // As near to both: along the diagonal.
    const between = normalAt(134, 64);
    expect(between.nx).toBeCloseTo(Math.SQRT1_2, 9);
    expect(between.ny).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it("points out of the quarter the point is in", () => {
    const f = normalAt(70, 34);
    expect(f.nx).toBeLessThan(0);
    expect(f.ny).toBeLessThan(0);
    expect(f.nx / f.ny).toBeCloseTo(Math.exp(-6 / lean), 6);
    expect(f.d).toBeCloseTo(-4, 9);
  });
});

describe("a glass tint over the lens", () => {
  /** A tint that changes nothing. */
  const tintOf = (over: Partial<GlassThumbTint> = {}): GlassThumbTint => ({
    fill: [0, 0, 0, 0],
    saturation: 1,
    border: [0, 0, 0, 0],
    glow: [0, 0, 0, 0],
    glowAnchor: [0.5, 0.5],
    glowRadii: [1, 1],
    glowCore: 0.25,
    glowSpread: 0.75,
    glowRotation: 0,
    shadow: [0, 0, 0],
    shadowScale: 1,
    ...over,
  });
  /** Well inside the face, off both axes: no rim, no reflection, no border. */
  const inside: [number, number] = [PILL.cx + 9, PILL.cy + 5];
  const below: [number, number] = [PILL.cx, PILL.cy + PILL.hy + 8];
  const mixed = (from: number, to: number, amount: number) => from + (to - from) * amount;
  const expectSame = (got: number[], want: number[], digits = 6) => {
    for (let channel = 0; channel < 4; channel += 1) expect(got[channel]).toBeCloseTo(want[channel], digits);
  };
  const everyPixel = (visit: (x: number, y: number) => void) => {
    for (let y = PILL.cy - PILL.hy - 6; y <= PILL.cy + PILL.hy + 20; y += 2.5) {
      for (let x = PILL.cx - PILL.hx - 6; x <= PILL.cx + PILL.hx + 6; x += 2.5) visit(x, y);
    }
  };

  it.each(["switch", "slider"] as const)("without one, a %s is drawn as its look alone", (kind) => {
    everyPixel((x, y) => {
      const plain = shade(x, y, lensOf(kind), ramp, PILL, 0.5);
      expect(shade(x, y, lensOf(kind, { tint: null }), ramp, PILL, 0.5), `at ${x}, ${y}`).toEqual(plain);
      expect(shade(x, y, lensOf(kind, { tint: undefined }), ramp, PILL, 0.5)).toEqual(plain);
    });
  });

  it.each(["switch", "slider"] as const)("a tint that asks for nothing leaves a %s as it was", (kind) => {
    for (const lift of [1, 0.4]) {
      everyPixel((x, y) => {
        const plain = shade(x, y, lensOf(kind, { lift }), ramp, PILL, 0.5);
        const tinted = shade(x, y, lensOf(kind, { lift, tint: tintOf() }), ramp, PILL, 0.5);
        expectSame(tinted, plain, 7);
      });
    }
  });

  it("reads the scene no more often than without one", () => {
    const count = (lens: GlassThumbLens, at: [number, number]) => {
      const sample = vi.fn(ramp);
      shadeThumbPixel(at[0], at[1], PILL, lens, 1, sample, new Float32Array(4));
      return sample.mock.calls.length;
    };
    const loud = tintOf({ fill: [1, 0, 0, 0.5], border: [0, 1, 0, 1], glow: [0, 0, 1, 1], saturation: 2 });
    for (const at of [inside, below, [PILL.cx, PILL.cy - PILL.hy + 0.3] as [number, number]]) {
      expect(count(lensOf("switch", { tint: loud }), at)).toBe(count(lensOf("switch"), at));
      expect(count(lensOf("slider", { tint: loud }), at)).toBe(count(lensOf("slider"), at));
    }
  });

  describe("its fill", () => {
    it.each(["switch", "slider"] as const)(
      "is laid over what a %s shows, under the thumb's own lighting",
      (kind) => {
        // A scene of one colour c under a fill F of opacity a is drawn as a scene of c + (F - c) a.
        const fill: [number, number, number, number] = [0.9, 0.3, 0.1, 0.4];
        const got = shade(...inside, lensOf(kind, { tint: tintOf({ fill }) }), flat(0.2, 0.5, 0.7));
        const same = shade(
          ...inside,
          lensOf(kind),
          flat(mixed(0.2, 0.9, 0.4), mixed(0.5, 0.3, 0.4), mixed(0.7, 0.1, 0.4)),
        );
        expectSame(got, same);
        // And it shows: redder, less blue.
        const plain = shade(...inside, lensOf(kind), flat(0.2, 0.5, 0.7));
        expect(got[0]).toBeGreaterThan(plain[0] + 0.15);
        expect(got[2]).toBeLessThan(plain[2] - 0.15);
      },
    );

    it("at full opacity is all there is to see through the lens", () => {
      const tint = tintOf({ fill: [0.1, 0.6, 0.3, 1] });
      const got = shade(...inside, lensOf("slider", { tint }), ramp);
      expectSame(got, shade(...inside, lensOf("slider"), flat(0.1, 0.6, 0.3)));
    });

    it("is as strong on a thumb that has only begun to lift", () => {
      const state = { lift: 0.3, alpha: 1 };
      const tint = tintOf({ fill: [1, 0, 0, 0.5] });
      const got = shade(...inside, lensOf("switch", { ...state, tint }), flat(0.4));
      expectSame(got, shade(...inside, lensOf("switch", state), flat(0.7, 0.2, 0.2)));
    });
  });

  describe("its saturation", () => {
    const scene = flat(0.8, 0.4, 0.2);
    const luma = 0.8 * 0.2126 + 0.4 * 0.7152 + 0.2 * 0.0722;

    it("at 0 leaves only the brightness of what is seen", () => {
      const got = shade(...inside, lensOf("slider", { tint: tintOf({ saturation: 0 }) }), scene);
      expectSame(got, shade(...inside, lensOf("slider"), flat(luma)));
    });

    it("above 1 pushes each channel away from that brightness", () => {
      const got = shade(...inside, lensOf("slider", { tint: tintOf({ saturation: 1.5 }) }), scene);
      const push = (value: number) => mixed(luma, value, 1.5);
      expectSame(got, shade(...inside, lensOf("slider"), flat(push(0.8), push(0.4), push(0.2))));
      const plain = shade(...inside, lensOf("slider"), scene);
      expect(got[0] - got[2]).toBeGreaterThan(plain[0] - plain[2] + 0.1);
    });

    it("stops at black and at white", () => {
      const got = shade(...inside, lensOf("slider", { tint: tintOf({ saturation: 3 }) }), scene);
      // 0.8 goes past white and 0.2 below black.
      expect(mixed(luma, 0.8, 3)).toBeGreaterThan(1);
      expect(mixed(luma, 0.2, 3)).toBeLessThan(0);
      expectSame(got, shade(...inside, lensOf("slider"), flat(1, mixed(luma, 0.4, 3), 0)));
    });

    it("goes under the fill: a whole fill hides it", () => {
      const fill: [number, number, number, number] = [0.3, 0.3, 0.9, 1];
      const got = shade(...inside, lensOf("slider", { tint: tintOf({ fill, saturation: 0 }) }), scene);
      expectSame(got, shade(...inside, lensOf("slider", { tint: tintOf({ fill }) }), scene));
      // Under half a fill it still shows.
      const half: [number, number, number, number] = [0.3, 0.3, 0.9, 0.5];
      const grey = shade(...inside, lensOf("slider", { tint: tintOf({ fill: half, saturation: 0 }) }), scene);
      expectSame(
        grey,
        shade(
          ...inside,
          lensOf("slider"),
          flat(mixed(luma, 0.3, 0.5), mixed(luma, 0.3, 0.5), mixed(luma, 0.9, 0.5)),
        ),
      );
    });
  });

  describe("its highlight", () => {
    const glow: [number, number, number, number] = [1, 0.9, 0.2, 0.8];
    const tint = tintOf({ glow, glowAnchor: [0.3, 0.2], glowRadii: [0.9, 0.7], glowRotation: 0.4 });

    it("falls where `thumbGlowAt` says, by the highlight's own opacity", () => {
      for (const at of [inside, [PILL.cx - 12, PILL.cy - 6], [PILL.cx + 4, PILL.cy + 2]] as const) {
        const amount = thumbGlowAt(tint, at[0] - PILL.cx, at[1] - PILL.cy, PILL.hx, PILL.hy) * 0.8;
        const got = shade(at[0], at[1], lensOf("slider", { tint }), flat(0.3));
        const same = shade(
          at[0],
          at[1],
          lensOf("slider"),
          flat(mixed(0.3, 1, amount), mixed(0.3, 0.9, amount), mixed(0.3, 0.2, amount)),
        );
        expectSame(got, same);
      }
      // Whole near its centre, less further from it, none at the far side of the lens.
      expect(thumbGlowAt(tint, -12, -6, PILL.hx, PILL.hy)).toBe(1);
      const part = thumbGlowAt(tint, 4, 2, PILL.hx, PILL.hy);
      expect(part).toBeGreaterThan(0.1);
      expect(part).toBeLessThan(0.9);
      expect(thumbGlowAt(tint, 9, 5, PILL.hx, PILL.hy)).toBe(0);
      // Where it falls the lens is visibly its colour: yellow over grey.
      const lit = shade(PILL.cx - 12, PILL.cy - 6, lensOf("slider", { tint }), flat(0.3));
      const plain = shade(PILL.cx - 12, PILL.cy - 6, lensOf("slider"), flat(0.3));
      expect(lit[0]).toBeGreaterThan(plain[0] + 0.3);
      expect(lit[2]).toBeLessThan(plain[2]);
    });

    it("is measured from the lens's centre, wherever the lens is", () => {
      const moved: ThumbShape = { ...PILL, cx: PILL.cx + 31, cy: PILL.cy - 17 };
      expectSame(
        shade(inside[0] + 31, inside[1] - 17, lensOf("slider", { tint }), flat(0.3), moved),
        shade(...inside, lensOf("slider", { tint }), flat(0.3)),
      );
    });

    it("goes over the fill", () => {
      const fill: [number, number, number, number] = [0, 0.4, 0.8, 1];
      const whole = tintOf({ fill, glow: [1, 1, 1, 1], glowRadii: [4, 4] });
      // The highlight covers the lens: nothing of the fill is left.
      expect(thumbGlowAt(whole, 9, 5, PILL.hx, PILL.hy)).toBe(1);
      expectSame(
        shade(...inside, lensOf("slider", { tint: whole }), flat(0.3)),
        shade(...inside, lensOf("slider"), flat(1)),
      );
    });

    it("with no opacity is not worked out at all", () => {
      const off = tintOf({ glow: [1, 1, 1, 0], glowRadii: [Number.NaN, Number.NaN] });
      const got = shade(...inside, lensOf("slider", { tint: off }), flat(0.3));
      expect(got).toEqual(shade(...inside, lensOf("slider", { tint: tintOf() }), flat(0.3)));
    });
  });

  describe("its border", () => {
    /** On the top edge, where the band is at its fullest; the look's own rim work is set aside. */
    const quiet = { rimShade: 0, shine: 0, sheen: 0, reflect: 0 };
    const edgeY = PILL.cy - PILL.hy;
    const at = (depth: number, tint: GlassThumbTint | null, pixel = 0.25) =>
      shade(PILL.cx, edgeY + depth, lensOf("slider", { tint }, quiet), flat(0.5), PILL, pixel);

    it("is a band of its colour just inside the edge, fading out a px in", () => {
      const red = tintOf({ border: [1, 0, 0, 1] });
      // The lens's drawn edge is half a px inside its box.
      const edge = at(0.75, red);
      expect(edge[3]).toBe(1);
      expect(edge[0]).toBeGreaterThan(at(0.75, null)[0] + 0.25);
      expect(edge[1]).toBeLessThan(at(0.75, null)[1] - 0.25);
      // Strongest at the edge, weaker deeper in, gone a px and the edge's ramp further.
      const strength = (depth: number) => at(depth, red)[0] - at(depth, null)[0];
      expect(strength(0.75)).toBeGreaterThan(strength(1.0));
      expect(strength(1.0)).toBeGreaterThan(strength(1.3));
      expect(strength(1.3)).toBeGreaterThan(0.01);
      expect(strength(1.8)).toBe(0);
      expect(strength(6)).toBe(0);
    });

    it("is whole at the very edge", () => {
      // At the drawn edge the band covers all that the lens covers of the pixel. (No hairline
      // and no shadow here: they would add their black to the same pixel.)
      const alone = { ...quiet, hairline: 0, shadow: 0 };
      const [r, g, b, a] = shade(
        PILL.cx,
        edgeY + 0.5,
        lensOf("slider", { tint: tintOf({ border: [0.2, 0.9, 0.4, 1] }) }, alone),
        flat(0.5),
        PILL,
        0.25,
      );
      expect(a).toBeCloseTo(0.5, 6);
      expect(r / a).toBeCloseTo(0.2, 2);
      expect(g / a).toBeCloseTo(0.9, 2);
      expect(b / a).toBeCloseTo(0.4, 2);
    });

    it("is as strong as its opacity", () => {
      const none = at(0.9, null);
      const whole = at(0.9, tintOf({ border: [1, 0, 0, 1] }));
      const half = at(0.9, tintOf({ border: [1, 0, 0, 0.5] }));
      for (let channel = 0; channel < 3; channel += 1) {
        expect(half[channel]).toBeCloseTo((none[channel] + whole[channel]) / 2, 6);
      }
      expect(at(0.9, tintOf({ border: [1, 0, 0, 0] }))).toEqual(at(0.9, tintOf()));
    });

    it("goes over the thumb's lighting, and under the shade of its outermost pixel", () => {
      const red = tintOf({ border: [1, 0, 0, 1] });
      const lit = (look: Partial<GlassThumbLook>) =>
        shade(PILL.cx, edgeY + 0.5, lensOf("slider", { tint: red }, look), flat(0.5), PILL, 0.25);
      // The shine and the sheen whiten the rim: the border covers them.
      const bright = { ...quiet, shine: 0.9, sheen: 0.9 };
      const plain = (look: Partial<GlassThumbLook>) =>
        shade(PILL.cx, edgeY + 0.5, lensOf("slider", {}, look), flat(0.5), PILL, 0.25);
      expect(plain(bright)[1]).toBeGreaterThan(plain(quiet)[1] + 0.1);
      expectSame(lit(bright), lit(quiet), 2);
      // The rim shade still darkens it.
      expect(lit({ ...quiet, rimShade: 0.5 })[0]).toBeLessThan(lit(quiet)[0] - 0.05);
    });

    it("follows the edge all the way round", () => {
      const red = tintOf({ border: [1, 0, 0, 1] });
      const strength = (x: number, y: number) =>
        shade(x, y, lensOf("slider", { tint: red }, quiet), flat(0.5), PILL, 0.25)[0] -
        shade(x, y, lensOf("slider", {}, quiet), flat(0.5), PILL, 0.25)[0];
      expect(strength(PILL.cx, PILL.cy + PILL.hy - 0.75)).toBeGreaterThan(0.25);
      expect(strength(PILL.cx - PILL.hx + 0.75, PILL.cy)).toBeGreaterThan(0.25);
      expect(strength(PILL.cx + PILL.hx - 0.75, PILL.cy)).toBeGreaterThan(0.25);
      expect(strength(PILL.cx, PILL.cy)).toBe(0);
    });
  });

  describe("its shadow", () => {
    const noLine = { hairline: 0 };

    it("gives the ring under the lens its colour, at the strength the look has", () => {
      const tint = tintOf({ shadow: [0.2, 0.4, 0.8] });
      const plain = shade(...below, lensOf("switch"));
      const [r, g, b, a] = shade(...below, lensOf("switch", { tint }));
      expect(a).toBeCloseTo(plain[3], 7);
      expect(a).toBeGreaterThan(0.03);
      // Premultiplied: the colour times the ring's alpha.
      expect(r).toBeCloseTo(0.2 * a, 7);
      expect(g).toBeCloseTo(0.4 * a, 7);
      expect(b).toBeCloseTo(0.8 * a, 7);
    });

    it("scales the look's shadow", () => {
      const full = shade(...below, lensOf("switch"))[3];
      expect(shade(...below, lensOf("switch", { tint: tintOf({ shadowScale: 2 }) }))[3]).toBeCloseTo(
        full * 2,
        6,
      );
      expect(shade(...below, lensOf("switch", { tint: tintOf({ shadowScale: 0.5 }) }))[3]).toBeCloseTo(
        full / 2,
        6,
      );
      expect(shade(...below, lensOf("switch", { tint: tintOf({ shadowScale: 0 }) }))[3]).toBe(0);
      // The dark look's deeper shadow is scaled from where it is.
      const dark = { ...lensOf("switch"), look: glassThumbLook("switch", "dark") };
      expect(shade(...below, { ...dark, tint: tintOf({ shadowScale: 0.5 }) })[3]).toBeCloseTo(
        shade(...below, dark)[3] / 2,
        6,
      );
      // And never past full.
      const heavy = shade(
        ...below,
        lensOf("switch", { tint: tintOf({ shadowScale: 400, shadow: [1, 1, 1] }) }),
      );
      expect(heavy).toEqual([1, 1, 1, 1]);
    });

    it("draws nothing around a lens at rest, whatever its colour", () => {
      const tint = tintOf({ shadow: [1, 0.5, 0.25], shadowScale: 3 });
      expect(shade(...below, lensOf("switch", { tint, lift: 0 }))).toEqual([0, 0, 0, 0]);
      const flank: [number, number] = [PILL.cx - PILL.hx + 0.1, PILL.cy];
      expect(shade(...flank, lensOf("switch", { tint, lift: 0 }), flat(0.5), PILL, 0.25)).toEqual([
        0, 0, 0, 0,
      ]);
    });

    it("leaves the hairline black, and over the ring", () => {
      // Just outside the drawn edge on the flank (half a px inside the box), where the hairline
      // is strongest; a ring wide enough to reach there.
      const flank: [number, number] = [PILL.cx - PILL.hx + 0.1, PILL.cy];
      const look = { shadowOffset: 0, shadowWidth: 30, shadow: 0.6 };
      const tint = tintOf({ shadow: [1, 1, 1] });
      const lined = shade(...flank, lensOf("switch", { tint }, look), flat(0.5), PILL, 0.25);
      const bare = shade(...flank, lensOf("switch", { tint }, { ...look, ...noLine }), flat(0.5), PILL, 0.25);
      // Without the hairline the ring is its colour through and through.
      expect(bare[3]).toBeGreaterThan(0.2);
      expect(bare[0] / bare[3]).toBeCloseTo(1, 5);
      // With it there is more alpha and less of the ring's colour: black went over.
      expect(lined[3]).toBeGreaterThan(bare[3] + 0.05);
      expect(lined[0]).toBeLessThan(bare[0] - 0.02);
      // The hairline's share is what it is without a tint: the alpha is the untinted alpha.
      expect(lined[3]).toBeCloseTo(shade(...flank, lensOf("switch", {}, look), flat(0.5), PILL, 0.25)[3], 6);
      // A hairline with no ring under it is black.
      const lone = shade(
        ...flank,
        lensOf("switch", { tint: tintOf({ shadow: [1, 1, 1], shadowScale: 0 }) }, look),
        flat(0.5),
        PILL,
        0.25,
      );
      expect(lone[3]).toBeGreaterThan(0.05);
      expect(lone.slice(0, 3)).toEqual([0, 0, 0]);
      // Together: the hairline over the ring, each covering what the other leaves.
      expect(lined[3]).toBeCloseTo(bare[3] + lone[3] * (1 - bare[3]), 6);
      expect(lined[0]).toBeCloseTo(bare[0] * (1 - lone[3]), 6);
    });

    it("shows beside the lens in a pixel the lens only partly covers", () => {
      // On the lens's drawn edge at the bottom: half lens, half what is around it.
      const edge: [number, number] = [PILL.cx, PILL.cy + PILL.hy - 0.5];
      const look = { ...noLine, shadowOffset: 0, shadowWidth: 30, shadow: 5 };
      const black = shade(...edge, lensOf("switch", { tint: tintOf() }, look), flat(0.5), PILL, 0.25);
      const white = shade(
        ...edge,
        lensOf("switch", { tint: tintOf({ shadow: [1, 1, 1] }) }, look),
        flat(0.5),
        PILL,
        0.25,
      );
      expect(black[3]).toBeCloseTo(white[3], 7);
      const cover = shade(...edge, lensOf("switch", {}, { ...look, shadow: 0 }), flat(0.5), PILL, 0.25)[3];
      expect(cover).toBeGreaterThan(0.3);
      expect(cover).toBeLessThan(0.7);
      // The ring's alpha outside the lens's share of the pixel, in the ring's colour.
      const ring = (white[3] - cover) / (1 - cover);
      expect(ring).toBeGreaterThan(0.2);
      for (let channel = 0; channel < 3; channel += 1) {
        expect(white[channel] - black[channel]).toBeCloseTo(ring * (1 - cover), 5);
      }
      // Each channel has its own share of it.
      const amber = shade(
        ...edge,
        lensOf("switch", { tint: tintOf({ shadow: [1, 0.5, 0] }) }, look),
        flat(0.5),
        PILL,
        0.25,
      );
      expect(amber[0] - black[0]).toBeCloseTo(ring * (1 - cover), 5);
      expect(amber[1] - black[1]).toBeCloseTo(0.5 * ring * (1 - cover), 5);
      expect(amber[2] - black[2]).toBeCloseTo(0, 6);
    });

    it("a resting lens has none, tinted or not", () => {
      const tint = tintOf({ shadow: [1, 1, 1], shadowScale: 3 });
      expect(shade(...below, lensOf("switch", { lift: 0, tint }))).toEqual([0, 0, 0, 0]);
    });
  });

  it("draws a named tint: the lens takes its colour", () => {
    const rose = glassThumbTint("rose");
    const got = shade(...inside, lensOf("switch", { tint: rose }), flat(0.5));
    const plain = shade(...inside, lensOf("switch"), flat(0.5));
    // Rose: a pink fill at 15%.
    expect(got[0]).toBeGreaterThan(plain[0] + 0.04);
    expect(got[0]).toBeGreaterThan(got[1] + 0.04);
    for (const value of got) expect(Number.isFinite(value)).toBe(true);
  });

  it("stays within 0..1 everywhere, whatever the tint", () => {
    const loud = tintOf({
      fill: [1, 0, 1, 0.7],
      saturation: 3,
      border: [0, 1, 0, 1],
      glow: [1, 1, 0, 1],
      shadow: [1, 0.5, 0],
      shadowScale: 3.5,
    });
    for (const kind of ["switch", "slider"] as const) {
      everyPixel((x, y) => {
        for (const value of shade(x, y, lensOf(kind, { tint: loud }), ramp, PILL, 0.5)) {
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
        }
      });
    }
  });

  it("does not change the tint", () => {
    const tint = tintOf({
      fill: [1, 0, 0, 0.5],
      border: [0, 1, 0, 1],
      glow: [0, 0, 1, 1],
      shadow: [1, 1, 1],
    });
    const before = JSON.stringify(tint);
    everyPixel((x, y) => shade(x, y, lensOf("slider", { tint }), ramp));
    expect(JSON.stringify(tint)).toBe(before);
  });
});
