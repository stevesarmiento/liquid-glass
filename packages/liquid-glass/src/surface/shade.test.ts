import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveThumbOptics, thumbOpticsAt, type ThumbOptics } from "../thumb/optics";
import {
  coverage,
  gaussianEdge,
  rimCoverage,
  smoothstep,
  thumbShapeDistance,
  type ThumbField,
  type ThumbSceneSampler,
  type ThumbShape,
} from "../thumb/shade";
import { thumbGlowAt, type GlassThumbTint } from "../thumb/tint";
import { glassSurfaceLook, type GlassSurfaceDraw, type GlassSurfaceLook } from "./look";
import { shadeSurfacePixel, surfaceRimPull } from "./shade";

// The shape's distance is the real one; its calls are noted down while a test asks for them.
const measured = vi.hoisted(() => ({ calls: null as unknown[][] | null }));
vi.mock("../thumb/shade", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../thumb/shade")>();
  const thumbShapeDistance = (...args: Parameters<typeof actual.thumbShapeDistance>): number => {
    measured.calls?.push(args);
    return actual.thumbShapeDistance(...args);
  };
  return { ...actual, thumbShapeDistance };
});

/**
 * A 180 x 120 body centred on (100, 70) with 20 px corners. Along the middle of each side the
 * outward normal is exactly the side's own, from the edge to deeper than any light or bend goes.
 */
const BODY: ThumbShape = { cx: 100, cy: 70, hx: 90, hy: 60, radius: 20 };
const CENTRE: [number, number] = [100, 70];
/** A point `w` px inside the middle of a side (negative: outside it). */
const top = (w: number): [number, number] => [100, 10 + w];
const bottom = (w: number): [number, number] => [100, 130 - w];
const left = (w: number): [number, number] => [10 + w, 70];
const right = (w: number): [number, number] => [190 - w, 70];
/** A point `w` px inside the middle of a corner, on its diagonal (`sx`, `sy`: which corner). */
const corner = (w: number, sx = 1, sy = -1): [number, number] => [
  BODY.cx + sx * (BODY.hx - BODY.radius + (BODY.radius - w) * Math.SQRT1_2),
  BODY.cy + sy * (BODY.hy - BODY.radius + (BODY.radius - w) * Math.SQRT1_2),
];
/** A pixel so small that coverage is all or nothing a hundredth of a px from an edge. */
const FINE = 0.01;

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
  out[0] = Math.min(Math.max(x / 200, 0), 1);
  out[1] = Math.min(Math.max(y / 140, 0), 1);
  out[2] = 0.5;
};
/** A grey ramp: every channel brightens downward. */
const greyRamp: ThumbSceneSampler = (_x, y, out) => {
  const value = Math.min(Math.max(y / 200, 0), 1);
  out[0] = value;
  out[1] = value;
  out[2] = value;
};
/** A scene with something of every colour in it. */
const scene: ThumbSceneSampler = (x, y, out) => {
  out[0] = 0.5 + 0.45 * Math.sin(x / 9);
  out[1] = 0.5 + 0.45 * Math.cos(y / 7);
  out[2] = 0.5 + 0.35 * Math.sin((x + y) / 11);
};

/** Clear glass with nothing on it: no bend, no fringe, no light, no hairline, no shadow. */
const QUIET: GlassSurfaceLook = {
  ...glassSurfaceLook({ material: "clear" }),
  pull: 0,
  dispersion: 0,
  shine: 0,
  sheen: 0,
  hairline: 0,
  shadow: 0,
};
const lookOf = (over: Partial<GlassSurfaceLook> = {}): GlassSurfaceLook => ({ ...QUIET, ...over });
const draw = (
  over: Partial<GlassSurfaceLook> = {},
  rest: Partial<GlassSurfaceDraw> = {},
): GlassSurfaceDraw => ({
  look: lookOf(over),
  ...rest,
});

function shade(
  at: [number, number],
  surface: GlassSurfaceDraw,
  sample: ThumbSceneSampler = flat(0.5),
  shape: ThumbShape = BODY,
  pixel = 1,
): [number, number, number, number] {
  const out = new Float32Array([9, 9, 9, 9]);
  shadeSurfacePixel(at[0], at[1], shape, surface, pixel, sample, out);
  return [out[0], out[1], out[2], out[3]];
}

/** Where each read of the scene lands, in order. */
function reads(
  at: [number, number],
  surface: GlassSurfaceDraw,
  shape: ThumbShape = BODY,
  pixel = 1,
): Array<[number, number]> {
  const sample = vi.fn(ramp);
  shadeSurfacePixel(at[0], at[1], shape, surface, pixel, sample, new Float32Array(4));
  return sample.mock.calls.map((call) => [call[0], call[1]] as [number, number]);
}

function expectColor(got: number[], want: number[], digits = 5): void {
  expect(got).toHaveLength(4);
  for (let channel = 0; channel < want.length; channel += 1) {
    expect(got[channel], `channel ${channel}`).toBeCloseTo(want[channel], digits);
  }
}

function expectReads(got: Array<[number, number]>, want: Array<[number, number]>): void {
  expect(got).toHaveLength(want.length);
  for (let i = 0; i < want.length; i += 1) {
    expect(got[i][0], `read ${i}, x`).toBeCloseTo(want[i][0], 5);
    expect(got[i][1], `read ${i}, y`).toBeCloseTo(want[i][1], 5);
  }
}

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

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mixed = (from: number, to: number, amount: number): number => from + (to - from) * amount;

beforeEach(() => {
  measured.calls = null;
});

describe("surfaceRimPull", () => {
  const rim = { bezel: 15, pull: 1 / 3, falloff: 2.5 };

  it("at the very edge is the look's pull, as a share of the corner radius", () => {
    expect(surfaceRimPull(rim, 0, 30)).toBeCloseTo(10, 12);
    expect(surfaceRimPull(rim, 0, 18)).toBeCloseTo(6, 12);
    expect(surfaceRimPull({ ...rim, pull: 0.5 }, 0, 30)).toBeCloseTo(15, 12);
    expect(surfaceRimPull({ ...rim, pull: 0 }, 0, 30)).toBe(0);
  });

  it("falls off towards the inside with the look's power", () => {
    // Halfway through the 15 px band: 0.5^2.5 of 10 px.
    expect(surfaceRimPull(rim, 7.5, 30)).toBeCloseTo(1.767767, 6);
    // A third of the way: (2/3)^2.5.
    expect(surfaceRimPull(rim, 5, 30)).toBeCloseTo(3.628874, 6);
    // Other powers: a straight line, and a square.
    expect(surfaceRimPull({ ...rim, falloff: 1 }, 7.5, 30)).toBeCloseTo(5, 12);
    expect(surfaceRimPull({ ...rim, falloff: 1 }, 3, 30)).toBeCloseTo(8, 12);
    expect(surfaceRimPull({ ...rim, falloff: 2 }, 7.5, 30)).toBeCloseTo(2.5, 12);
  });

  it("is 0 from the band's inner edge on: the whole interior", () => {
    expect(surfaceRimPull(rim, 14.9, 30)).toBeGreaterThan(0);
    expect(surfaceRimPull(rim, 15, 30)).toBe(0);
    expect(surfaceRimPull(rim, 16, 30)).toBe(0);
    expect(surfaceRimPull(rim, 400, 30)).toBe(0);
  });

  it("runs the band as deep as the bezel", () => {
    expect(surfaceRimPull({ ...rim, bezel: 6 }, 3, 30)).toBeCloseTo(10 * 0.5 ** 2.5, 12);
    expect(surfaceRimPull({ ...rim, bezel: 6 }, 6, 30)).toBe(0);
    expect(surfaceRimPull({ ...rim, bezel: 24 }, 12, 30)).toBeCloseTo(10 * 0.5 ** 2.5, 12);
  });

  it("but no deeper than the corner radius", () => {
    // A 10 px corner: the band is 10 px, not 15.
    expect(surfaceRimPull(rim, 5, 10)).toBeCloseTo((10 / 3) * 0.5 ** 2.5, 12);
    expect(surfaceRimPull(rim, 10, 10)).toBe(0);
    expect(surfaceRimPull(rim, 12, 10)).toBe(0);
  });

  it("and no shallower than 1 px", () => {
    for (const bezel of [0.2, 0, -5]) {
      expect(surfaceRimPull({ ...rim, bezel }, 0.5, 10)).toBeCloseTo((10 / 3) * 0.5 ** 2.5, 12);
      expect(surfaceRimPull({ ...rim, bezel }, 0.2, 10)).toBeCloseTo((10 / 3) * 0.8 ** 2.5, 12);
      expect(surfaceRimPull({ ...rim, bezel }, 1, 10)).toBe(0);
    }
  });

  it("counts a point outside the edge as on it", () => {
    expect(surfaceRimPull(rim, -3, 30)).toBeCloseTo(10, 12);
  });

  it("never falls off slower than a square root, and never pulls outward", () => {
    // The reference holds them the same as it uploads the material (render/glass.ts).
    expect(surfaceRimPull({ ...rim, falloff: 0 }, 7.5, 30)).toBeCloseTo(10 * Math.sqrt(0.5), 12);
    expect(surfaceRimPull({ ...rim, falloff: 0.5 }, 7.5, 30)).toBeCloseTo(10 * Math.sqrt(0.5), 12);
    expect(surfaceRimPull({ ...rim, falloff: 0.6 }, 7.5, 30)).toBeCloseTo(10 * 0.5 ** 0.6, 12);
    expect(surfaceRimPull({ ...rim, falloff: 0 }, 15, 30)).toBe(0);
    expect(surfaceRimPull({ ...rim, pull: -0.3 }, 0, 30)).toBe(0);
    expect(surfaceRimPull({ ...rim, pull: 0.01 }, 0, 30)).toBeCloseTo(0.3, 12);
  });
});

describe("shadeSurfacePixel", () => {
  describe("the face", () => {
    it("deep inside quiet clear glass is the scene as it is, opaque", () => {
      expect(shade(CENTRE, draw(), flat(0.5))).toEqual([0.5, 0.5, 0.5, 1]);
      expect(shade([60, 50], draw(), flat(0.25, 0.5, 0.75))).toEqual([0.25, 0.5, 0.75, 1]);
    });

    it("reads the scene once, where the pixel is", () => {
      for (const at of [CENTRE, [60, 50], [141.5, 96.25]] as Array<[number, number]>) {
        expectReads(reads(at, draw()), [at]);
        const [r, g, b, a] = shade(at, draw(), ramp);
        expectColor([r, g, b, a], [at[0] / 200, at[1] / 140, 0.5, 1]);
      }
    });

    it("is measured from the shape's centre, wherever that is", () => {
      const moved = { ...BODY, cx: 431.5, cy: -212.25 };
      const look = glassSurfaceLook();
      for (const [dx, dy] of [
        [0, 0],
        [-88, 3],
        [70, -52],
        [91, 0],
        [10, 66],
      ]) {
        const here = shade([BODY.cx + dx, BODY.cy + dy], { look }, flat(0.3, 0.5, 0.7));
        const there = shade([moved.cx + dx, moved.cy + dy], { look }, flat(0.3, 0.5, 0.7), moved);
        expectColor(there, here, 6);
      }
    });
  });

  describe("the edge", () => {
    const alpha = (at: [number, number], pixel = 1) => shade(at, draw(), flat(0.5), BODY, pixel)[3];

    it("is half covered on the measured edge, and ramps over a pixel and a half", () => {
      for (const side of [top, bottom, left, right]) {
        expect(alpha(side(0))).toBeCloseTo(0.5, 6);
        // A quarter of the ramp either side: t^2 (3 - 2t) at 0.25 and 0.75.
        expect(alpha(side(0.4))).toBeCloseTo(0.84375, 6);
        expect(alpha(side(-0.4))).toBeCloseTo(0.15625, 6);
        expect(alpha(side(1))).toBe(1);
        expect(alpha(side(-1))).toBe(0);
      }
    });

    it("ramps over fewer px on a denser display, and more on a coarser one", () => {
      expect(alpha(bottom(0.2), 0.5)).toBeCloseTo(0.84375, 6);
      expect(alpha(bottom(0.5), 0.5)).toBe(1);
      expect(alpha(bottom(-0.5), 0.5)).toBe(0);
      expect(alpha(bottom(0.8), 2)).toBeCloseTo(0.84375, 6);
      expect(alpha(bottom(-0.8), 2)).toBeCloseTo(0.15625, 6);
    });

    it("follows the corners", () => {
      const look = { smoothing: 0 };
      expect(shade(corner(0), draw(look))[3]).toBeCloseTo(0.5, 6);
      expect(shade(corner(0.4, -1, 1), draw(look))[3]).toBeCloseTo(0.84375, 6);
      // The box's own corner is well outside the glass.
      expect(shade([189.5, 10.5], draw(look))[3]).toBe(0);
    });

    it("rounds its corners by the look's smoothing", () => {
      // 10 degrees round the corner from the top edge, on the circle: outside a continuous corner.
      const angle = (80 * Math.PI) / 180;
      const at: [number, number] = [170 + 20 * Math.cos(angle), 30 - 20 * Math.sin(angle)];
      expect(shade(at, draw({ smoothing: 0 }))[3]).toBeCloseTo(0.5, 5);
      const smooth = shade(at, draw({ smoothing: 1 }))[3];
      expect(smooth).toBeLessThan(0.4);
      expect(smooth).toBeCloseTo(coverage(thumbShapeDistance(BODY, 1, at[0], at[1]), 1), 6);
    });

    it("is premultiplied: colour fades with the coverage", () => {
      // The bottom edge has no shade of its own.
      expectColor(shade(bottom(0), draw(), flat(0.6)), [0.3, 0.3, 0.3, 0.5]);
      expectColor(shade(bottom(0.4), draw(), flat(0.6)), [0.50625, 0.50625, 0.50625, 0.84375]);
      expectColor(shade(bottom(-0.4), draw(), flat(0.2, 0.6, 1)), [0.03125, 0.09375, 0.15625, 0.15625]);
    });
  });

  describe("the surface's opacity", () => {
    const busy = { hairline: 0.34, hairlineCap: 0.3, shadow: 0.4, shadowY: 6, shadowBlur: 8 };

    it("at 0 draws nothing anywhere", () => {
      const gone = draw(busy, { alpha: 0 });
      for (const at of [CENTRE, top(0), right(-0.5), bottom(-6), bottom(3), [300, 300]] as Array<
        [number, number]
      >) {
        expect(shade(at, gone)).toEqual([0, 0, 0, 0]);
      }
    });

    it("scales the face", () => {
      expectColor(shade(CENTRE, draw({}, { alpha: 0.5 }), flat(0.6)), [0.3, 0.3, 0.3, 0.5]);
      expectColor(shade(CENTRE, draw({}, { alpha: 0.25 }), flat(0.2, 0.4, 0.8)), [0.05, 0.1, 0.2, 0.25]);
      expectColor(shade(bottom(0), draw({}, { alpha: 0.5 }), flat(0.6)), [0.15, 0.15, 0.15, 0.25]);
    });

    it("is whole when it is not given", () => {
      expect(shade(CENTRE, { look: lookOf() })).toEqual([0.5, 0.5, 0.5, 1]);
      expect(shade(CENTRE, { look: lookOf(), alpha: undefined })).toEqual([0.5, 0.5, 0.5, 1]);
    });

    it("is clamped to 0..1", () => {
      for (const at of [CENTRE, bottom(0.3), right(-0.5), bottom(-6)]) {
        expect(shade(at, draw(busy, { alpha: 3 }))).toEqual(shade(at, draw(busy, { alpha: 1 })));
        expect(shade(at, draw(busy, { alpha: -2 }))).toEqual([0, 0, 0, 0]);
      }
    });
  });

  describe("outside the surface", () => {
    it("with no shadow, draws nothing and does not read the scene", () => {
      const sample = vi.fn(flat(0.5));
      for (const at of [[300, 70], [100, -80], [-50, 200], top(-3), right(-3), [193, 133]] as Array<
        [number, number]
      >) {
        expect(shade(at, draw({ hairline: 0.34 }), sample)).toEqual([0, 0, 0, 0]);
      }
      expect(sample).not.toHaveBeenCalled();
    });

    it("far away, a default look draws nothing to speak of", () => {
      for (const options of [
        {},
        { appearance: "dark" },
        { floating: true },
        { material: "clear" },
      ] as const) {
        for (const at of [
          [400, 70],
          [100, -250],
          [-150, 330],
        ] as Array<[number, number]>) {
          const [r, g, b, a] = shade(at, { look: glassSurfaceLook(options) });
          expect([r, g, b]).toEqual([0, 0, 0]);
          expect(a).toBeLessThan(1e-6);
        }
      }
    });

    it("overwrites whatever the output held", () => {
      const out = new Float32Array([0.3, 0.4, 0.5, 0.6]);
      shadeSurfacePixel(400, 70, BODY, draw(), 1, flat(0.5), out);
      expect(Array.from(out)).toEqual([0, 0, 0, 0]);
      // And writes all four where there is glass.
      const face = new Float32Array([7, 7, 7, 7]);
      shadeSurfacePixel(100, 70, BODY, draw(), 1, flat(0.25), face);
      expect(Array.from(face)).toEqual([0.25, 0.25, 0.25, 1]);
    });
  });

  describe("the box it stops measuring at", () => {
    /** How the shape was measured for one pixel: the arguments of each call. */
    const measure = (at: [number, number], surface: GlassSurfaceDraw, pixel: number): unknown[][] => {
      const calls: unknown[][] = [];
      measured.calls = calls;
      shadeSurfacePixel(at[0], at[1], BODY, surface, pixel, flat(0.5), new Float32Array(4), null);
      measured.calls = null;
      return calls;
    };
    const count = (at: [number, number], surface: GlassSurfaceDraw, pixel: number): number =>
      measure(at, surface, pixel).length;
    // A hairline 1 px wide on half-px pixels: 1 + 2 x 0.5 + 1/16 = 2.0625 px, exact in binary.
    const wide = draw({ hairlineWidth: 1 });
    const step = 1 / 1024;

    it("is the hairline's width, two pixels and a sixteenth of a px past the surface's box", () => {
      expect(count(right(-2.0625), wide, 0.5)).toBe(1);
      expect(count(right(-2.0625 - step), wide, 0.5)).toBe(0);
      expect(count(left(-2.0625), wide, 0.5)).toBe(1);
      expect(count(left(-2.0625 - step), wide, 0.5)).toBe(0);
      expect(count(top(-2.0625), wide, 0.5)).toBe(1);
      expect(count(top(-2.0625 - step), wide, 0.5)).toBe(0);
      expect(count(bottom(-2.0625), wide, 0.5)).toBe(1);
      expect(count(bottom(-2.0625 - step), wide, 0.5)).toBe(0);
    });

    it("goes by the side the point is furthest past", () => {
      expect(count([192.0625, 132.0625], wide, 0.5)).toBe(1);
      expect(count([192.0625 + step, 132], wide, 0.5)).toBe(0);
      expect(count([192, 132.0625 + step], wide, 0.5)).toBe(0);
      // Inside along one axis, past it along the other.
      expect(count([100, 132.0625 + step], wide, 0.5)).toBe(0);
      expect(count([192.0625 + step, 70], wide, 0.5)).toBe(0);
      // Everywhere inside is measured.
      expect(count(CENTRE, wide, 0.5)).toBe(1);
      expect(count([11, 129], wide, 0.5)).toBe(1);
    });

    it("grows with the hairline and with the pixel", () => {
      expect(count(right(-4.0625), draw({ hairlineWidth: 3 }), 0.5)).toBe(1);
      expect(count(right(-4.0625 - step), draw({ hairlineWidth: 3 }), 0.5)).toBe(0);
      expect(count(right(-3.0625), wide, 1)).toBe(1);
      expect(count(right(-3.0625 - step), wide, 1)).toBe(0);
      expect(count(right(-1.5625), wide, 0.25)).toBe(1);
      expect(count(right(-1.5625 - step), wide, 0.25)).toBe(0);
      expect(count(right(-0.0625), draw({ hairlineWidth: 0 }), 0)).toBe(1);
      expect(count(right(-0.0625 - step), draw({ hairlineWidth: 0 }), 0)).toBe(0);
    });

    it("measures the shape with the look's smoothing and bezel, for the normal as well", () => {
      const look = lookOf({ smoothing: 0.4, bezel: 9 });
      const calls = measure([188, 12], { look }, 1);
      expect(calls).toHaveLength(1);
      const [shape, smoothing, x, y, into, bezel] = calls[0];
      expect([shape, smoothing, x, y, bezel]).toEqual([BODY, 0.4, 188, 12, 9]);
      expect(into).toBeDefined();
    });

    it("measures the cast shape for the shadow, moved by its offset, and only outside whole cover", () => {
      const cast = draw({ shadow: 0.4, shadowX: 3, shadowY: 5, shadowBlur: 8, smoothing: 0.4 });
      // Far outside: the shadow alone.
      expect(measure([300, 200], cast, 1)).toEqual([[BODY, 0.4, 297, 195]]);
      // On the edge: the shape, then its shadow.
      const onEdge = measure(bottom(0), cast, 1);
      expect(onEdge).toHaveLength(2);
      expect(onEdge[1]).toEqual([BODY, 0.4, 97, 125]);
      // Under glass that covers the whole pixel there is none to work out.
      expect(count(CENTRE, cast, 1)).toBe(1);
      expect(count(bottom(1), cast, 1)).toBe(1);
      // Glass that is partly see-through shows its shadow through itself.
      expect(count(CENTRE, { ...cast, alpha: 0.5 }, 1)).toBe(2);
    });

    it("does not work out a shadow of no strength", () => {
      expect(count(bottom(0), draw({ shadow: 0, shadowBlur: 8 }), 1)).toBe(1);
      expect(count(bottom(0), draw({ shadow: -0.4, shadowBlur: 8 }), 1)).toBe(1);
      expect(count([300, 200], draw({ shadow: 0 }), 1)).toBe(0);
      // Nor one a tint scales away.
      const scaled = draw({ shadow: 0.4 }, { tint: tintOf({ shadowScale: 0 }) });
      expect(count([300, 200], scaled, 1)).toBe(0);
    });
  });

  describe("the hairline", () => {
    const lined = { hairline: 0.34, hairlineCap: 0.3 };
    const hair = (
      at: [number, number],
      look: Partial<GlassSurfaceLook> = lined,
      sample = flat(0.5),
      pixel = FINE,
    ) => shade(at, draw(look), sample, BODY, pixel);

    it("darkens a thin band just outside the edge: black, with only an alpha", () => {
      // On the flanks, over mid grey: 0.34 / 0.5.
      expectColor(hair(right(-0.1)), [0, 0, 0, 0.68]);
      expectColor(hair(left(-0.1)), [0, 0, 0, 0.68]);
    });

    it("keeps the look's cap of it at the top and bottom", () => {
      expectColor(hair(top(-0.1)), [0, 0, 0, 0.204]);
      expectColor(hair(bottom(-0.1)), [0, 0, 0, 0.204]);
      expect(hair(top(-0.1), { ...lined, hairlineCap: 1 })[3]).toBeCloseTo(0.68, 5);
      expect(hair(top(-0.1), { ...lined, hairlineCap: 0 })[3]).toBe(0);
      // The cap is the top and bottom's alone.
      expect(hair(right(-0.1), { ...lined, hairlineCap: 0 })[3]).toBeCloseTo(0.68, 5);
    });

    it("turns from one to the other round a corner, by how far the edge faces sideways", () => {
      // Halfway round: 1 - sin 45 of the way from the cap to the whole.
      const flank = 1 - Math.SQRT1_2;
      const want = (0.34 * (0.3 + 0.7 * flank)) / 0.5;
      expect(want).toBeCloseTo(0.343417, 6);
      for (const [sx, sy] of [
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ]) {
        expect(hair(corner(-0.1, sx, sy), { ...lined, smoothing: 0 })[3]).toBeCloseTo(want, 5);
      }
    });

    it("is whole next to the edge and thins out in two steps across the look's width", () => {
      // Three nested strokes, weighted 7, 16 and 7 of 30, end at 0.173, 0.5 and 0.827 of the width.
      expect(hair(right(-0.1))[3]).toBeCloseTo(0.68, 5);
      expect(hair(right(-0.13))[3]).toBeCloseTo(0.68, 5);
      expect(hair(right(-0.16))[3]).toBeCloseTo((0.68 * 23) / 30, 5);
      expect(hair(right(-0.41))[3]).toBeCloseTo((0.68 * 23) / 30, 5);
      expect(hair(right(-0.44))[3]).toBeCloseTo((0.68 * 7) / 30, 5);
      expect(hair(right(-0.69))[3]).toBeCloseTo((0.68 * 7) / 30, 5);
      expect(hair(right(-0.72))[3]).toBe(0);
      expect(hair(right(-0.85))[3]).toBe(0);
    });

    it("is as wide as the look says", () => {
      const wide = { ...lined, hairlineWidth: 2 };
      expect(hair(right(-0.33), wide)[3]).toBeCloseTo(0.68, 5);
      expect(hair(right(-0.36), wide)[3]).toBeCloseTo((0.68 * 23) / 30, 5);
      expect(hair(right(-0.98), wide)[3]).toBeCloseTo((0.68 * 23) / 30, 5);
      expect(hair(right(-1.02), wide)[3]).toBeCloseTo((0.68 * 7) / 30, 5);
      expect(hair(right(-1.64), wide)[3]).toBeCloseTo((0.68 * 7) / 30, 5);
      expect(hair(right(-1.67), wide)[3]).toBe(0);
      expect(hair(right(-0.1), { ...lined, hairlineWidth: 0 })[3]).toBe(0);
    });

    it("covers the part of a pixel the band takes, on pixels of any size", () => {
      for (const [pixel, out] of [
        [1, 0.8],
        [1, 1.2],
        [0.25, 0.7],
        [0.25, 0.8],
        [4, 2],
        [4, 3],
      ]) {
        const band = rimCoverage(out, 0.85, pixel);
        expect(band, `${out} px out on pixels of ${pixel}`).toBeGreaterThan(0.001);
        // Beside whatever of the pixel the glass itself still covers.
        const glass = coverage(out, pixel);
        expect(hair(right(-out), lined, flat(0.5), pixel)[3]).toBeCloseTo(glass + band * 0.68, 5);
        expect(hair(left(-out), lined, flat(0.5), pixel)[3]).toBeCloseTo(glass + band * 0.68, 5);
      }
    });

    it("is as strong as the look's hairline, and never quite blacks out what is under it", () => {
      expect(hair(right(-0.1), { hairline: 0.1 })[3]).toBeCloseTo(0.2, 5);
      expect(hair(right(-0.1), { hairline: 0.44 })[3]).toBeCloseTo(0.88, 5);
      expect(hair(right(-0.1), { hairline: 0.45 })[3]).toBeCloseTo(0.9, 5);
      expect(hair(right(-0.1), { hairline: 0.9 })[3]).toBeCloseTo(0.9, 5);
      expect(hair(right(-0.1), { hairline: 50 })[3]).toBeCloseTo(0.9, 5);
      expect(hair(right(-0.1), { hairline: 0 })[3]).toBe(0);
    });

    it("is stronger over a dark backdrop, as if it were no darker than 0.35", () => {
      const faint = { hairline: 0.2 };
      expect(hair(right(-0.1), faint, flat(0.7))[3]).toBeCloseTo(0.2 / 0.7, 5);
      expect(hair(right(-0.1), faint, flat(1))[3]).toBeCloseTo(0.2, 5);
      expect(hair(right(-0.1), faint, flat(0.36))[3]).toBeCloseTo(0.2 / 0.36, 5);
      expect(hair(right(-0.1), faint, flat(0.35))[3]).toBeCloseTo(0.2 / 0.35, 5);
      expect(hair(right(-0.1), faint, flat(0.2))[3]).toBeCloseTo(0.2 / 0.35, 5);
      expect(hair(right(-0.1), faint, flat(0))[3]).toBeCloseTo(0.2 / 0.35, 5);
    });

    it("weighs the backdrop by its luma", () => {
      const faint = { hairline: 0.2 };
      expect(hair(right(-0.1), faint, flat(0, 1, 0))[3]).toBeCloseTo(0.2 / 0.7152, 5);
      expect(hair(right(-0.1), faint, flat(1, 1, 0))[3]).toBeCloseTo(0.2 / 0.9278, 5);
      expect(hair(right(-0.1), faint, flat(0, 1, 1))[3]).toBeCloseTo(0.2 / 0.7874, 5);
      expect(hair(right(-0.1), faint, flat(1, 0.5, 0.25))[3]).toBeCloseTo(0.2 / 0.58825, 5);
    });

    it("reads the backdrop once, under the pixel itself", () => {
      const at = right(-0.1);
      const sample = vi.fn(ramp);
      const out = new Float32Array(4);
      shadeSurfacePixel(at[0], at[1], BODY, draw(lined), FINE, sample, out);
      expect(sample).toHaveBeenCalledTimes(1);
      expect([sample.mock.calls[0][0], sample.mock.calls[0][1]]).toEqual(at);
      // Red and blue there: 190.1 / 200 and 0.5; green 0.5.
      expect(out[3]).toBeCloseTo(0.34 / luma(190.1 / 200, 0.5, 0.5), 5);
    });

    it("fades with the surface's opacity", () => {
      const at = right(-0.1);
      expect(shade(at, draw(lined, { alpha: 0.5 }), flat(0.5), BODY, FINE)[3]).toBeCloseTo(0.34, 5);
      expect(shade(at, draw(lined, { alpha: 0.25 }), flat(0.5), BODY, FINE)[3]).toBeCloseTo(0.17, 5);
    });

    it("is not drawn on the glass itself", () => {
      // A tenth of a px inside: whole cover, and one read for the face.
      expect(hair(right(0.1))).toEqual(shade(right(0.1), draw(), flat(0.5), BODY, FINE));
      expect(hair(right(0.1))[3]).toBe(1);
      expect(reads(right(0.1), draw(lined), BODY, FINE)).toHaveLength(1);
    });

    it("shares a pixel with the glass: the two alphas add up", () => {
      // On the flank's edge, on 1 px pixels: half glass, and the band's share of the hairline.
      const band = rimCoverage(0, 0.85, 1);
      expect(band).toBeGreaterThan(0.2);
      const [r, g, b, a] = shade(right(0), draw(lined), flat(0.5));
      expect(a).toBeCloseTo(0.5 + band * 0.68, 5);
      // The colour is the face's alone: 0.5 under the flank's shade, half covered.
      expectColor([r, g, b, a], [0.24525, 0.24525, 0.24525]);
    });
  });

  describe("the shadow", () => {
    const cast = { shadow: 0.4, shadowX: 0, shadowY: 6, shadowBlur: 8, shadowSpread: 0 };
    /** A shadow with a hard edge, cast 10 px down. */
    const hard = { shadow: 0.4, shadowY: 10, shadowBlur: 0 };
    const thrown = (at: [number, number], look: Partial<GlassSurfaceLook>, pixel = 1) =>
      shade(at, draw(look), flat(0.5), BODY, pixel);

    it("is the body's shape moved by the offset and blurred: black, with only an alpha", () => {
      // On the cast shape's edge, half of it.
      expectColor(thrown(bottom(-6), cast), [0, 0, 0, 0.2]);
      // One sigma (half the blur, 4 px) outside the cast edge, and one inside.
      expect(thrown(bottom(-10), cast)[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(1)), 6);
      expect(thrown(bottom(-10), cast)[3]).toBeCloseTo(0.0635, 3);
      expect(thrown(bottom(-2), cast)[3]).toBeCloseTo(0.4 * gaussianEdge(1), 6);
      expect(thrown(bottom(-2), cast)[3]).toBeCloseTo(0.3365, 3);
      // Two sigma outside.
      expect(thrown(bottom(-14), cast)[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(2)), 6);
    });

    it("counts the blur as CSS does: twice the Gaussian's sigma", () => {
      const soft = { ...cast, shadowBlur: 16 };
      expect(thrown(bottom(-6), soft)[3]).toBeCloseTo(0.2, 6);
      expect(thrown(bottom(-14), soft)[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(1)), 6);
      expect(thrown(bottom(-22), soft)[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(2)), 6);
    });

    it("falls where the offset puts it, along either axis and either way", () => {
      // Down: little above the surface.
      expect(thrown(top(-6), cast)[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(3)), 6);
      expect(thrown(top(-6), cast)[3]).toBeLessThan(0.001);
      expect(thrown(top(-6), { ...cast, shadowY: -6 })[3]).toBeCloseTo(0.2, 6);
      expect(thrown(right(-6), { ...cast, shadowX: 6, shadowY: 0 })[3]).toBeCloseTo(0.2, 6);
      expect(thrown(left(-6), { ...cast, shadowX: 6, shadowY: 0 })[3]).toBeCloseTo(
        0.4 * (1 - gaussianEdge(3)),
        6,
      );
      expect(thrown(left(-6), { ...cast, shadowX: -6, shadowY: 0 })[3]).toBeCloseTo(0.2, 6);
      // Both at once, beside the bottom edge: the cast edge is 6 px down still.
      expect(thrown([140, 136], { ...cast, shadowX: 30 })[3]).toBeCloseTo(0.2, 6);
    });

    it("is grown by the spread before it is blurred", () => {
      expect(thrown(bottom(-9), { ...cast, shadowSpread: 3 })[3]).toBeCloseTo(0.2, 6);
      expect(thrown(bottom(-6), { ...cast, shadowSpread: 4 })[3]).toBeCloseTo(0.4 * gaussianEdge(1), 6);
      expect(thrown(bottom(-3), { ...cast, shadowSpread: -3 })[3]).toBeCloseTo(0.2, 6);
    });

    it("with a blur of 0 has a hard edge, a pixel's ramp wide", () => {
      expect(thrown(bottom(-5), hard)).toEqual([0, 0, 0, expect.closeTo(0.4, 6)]);
      expect(thrown(bottom(-9), hard)[3]).toBeCloseTo(0.4, 6);
      expect(thrown(bottom(-10), hard)[3]).toBeCloseTo(0.2, 6);
      expect(thrown(bottom(-10.4), hard)[3]).toBeCloseTo(0.0625, 5);
      expect(thrown(bottom(-9.6), hard)[3]).toBeCloseTo(0.3375, 5);
      expect(thrown(bottom(-11), hard)[3]).toBe(0);
      // The ramp is the pixel's.
      expect(thrown(bottom(-10.2), hard, 0.5)[3]).toBeCloseTo(0.0625, 5);
      expect(thrown(bottom(-10.5), hard, 0.5)[3]).toBe(0);
      // A negative blur is no blur either.
      expect(thrown(bottom(-5), { ...hard, shadowBlur: -8 })[3]).toBeCloseTo(0.4, 6);
      expect(thrown(bottom(-11), { ...hard, shadowBlur: -8 })[3]).toBe(0);
    });

    it("with any blur above 0 is a Gaussian, however slight", () => {
      // A sigma of 1 px and of half a px: one sigma outside the cast edge, where a hard edge has
      // nothing left (1 px out) or under a tenth (half a px out).
      expect(thrown(bottom(-11), { ...hard, shadowBlur: 2 })[3]).toBeCloseTo(0.4 * (1 - gaussianEdge(1)), 6);
      expect(thrown(bottom(-10.5), { ...hard, shadowBlur: 1 })[3]).toBeCloseTo(
        0.4 * (1 - gaussianEdge(1)),
        6,
      );
      expect(thrown(bottom(-10.1), { ...hard, shadowBlur: 0.2 })[3]).toBeCloseTo(
        0.4 * (1 - gaussianEdge(1)),
        6,
      );
      expect(thrown(bottom(-10.5), hard)[3]).toBeLessThan(0.04);
    });

    it("is as strong as the look's shadow", () => {
      expect(thrown(bottom(-5), { ...hard, shadow: 0.06 })[3]).toBeCloseTo(0.06, 6);
      expect(thrown(bottom(-5), { ...hard, shadow: 1 })[3]).toBeCloseTo(1, 6);
      expect(thrown(bottom(-6), { ...cast, shadow: 1 })[3]).toBeCloseTo(0.5, 6);
      expect(thrown(bottom(-5), { ...hard, shadow: 0 })).toEqual([0, 0, 0, 0]);
      expect(thrown(bottom(-5), { ...hard, shadow: -0.4 })).toEqual([0, 0, 0, 0]);
    });

    it("never exceeds full black", () => {
      expect(thrown(bottom(-5), { ...hard, shadow: 5 })[3]).toBe(1);
      expect(thrown(bottom(-6), { ...cast, shadow: 3 })[3]).toBe(1);
      expect(thrown(bottom(-6), { ...cast, shadow: 1.5 })[3]).toBeCloseTo(0.75, 6);
    });

    it("fades with the surface's opacity", () => {
      expect(shade(bottom(-5), draw(hard, { alpha: 0.5 }))[3]).toBeCloseTo(0.2, 6);
      expect(shade(bottom(-6), draw(cast, { alpha: 0.25 }))[3]).toBeCloseTo(0.05, 6);
    });

    it("fills only what the glass leaves of a pixel", () => {
      // On the bottom edge the glass covers half; the hard shadow is whole there.
      expectColor(thrown(bottom(0), hard), [0.25, 0.25, 0.25, 0.7]);
      expectColor(thrown(bottom(0.4), hard), [0.421875, 0.421875, 0.421875, 0.90625]);
      expectColor(thrown(bottom(-0.4), hard), [0.078125, 0.078125, 0.078125, 0.49375]);
      // The blurred one: 6 px inside its own edge, a sigma and a half.
      expect(thrown(bottom(0), cast)[3]).toBeCloseTo(0.5 + 0.5 * 0.4 * gaussianEdge(1.5), 6);
      // Under whole glass, none.
      expect(thrown(bottom(1), hard)).toEqual([0.5, 0.5, 0.5, 1]);
      expect(thrown(CENTRE, { ...hard, shadow: 1 })).toEqual([0.5, 0.5, 0.5, 1]);
    });

    it("fills only what the hairline leaves, too", () => {
      // Beside the flank, the hairline takes 0.68 of the pixel; the shadow is whole under it.
      const look = { hairline: 0.34, shadow: 0.4, shadowX: 10, shadowBlur: 0 };
      expectColor(shade(right(-0.1), draw(look), flat(0.5), BODY, FINE), [0, 0, 0, 0.68 + 0.32 * 0.4]);
      expectColor(shade(right(-0.5), draw(look), flat(0.5), BODY, FINE), [
        0,
        0,
        0,
        (0.68 * 7) / 30 + (1 - (0.68 * 7) / 30) * 0.4,
      ]);
    });

    it("shows through glass that is only partly opaque", () => {
      // The opacity is the body's own, as a shape's alpha is in the reference (not its surface's
      // opacity, which fades the finished pixel): half-opaque glass leaves half the pixel, and the
      // shadow is half as strong as well.
      const look = { shadow: 0.8, shadowBlur: 0 };
      expectColor(shade(CENTRE, draw(look, { alpha: 0.5 }), flat(0.6)), [0.3, 0.3, 0.3, 0.7]);
      expectColor(shade(CENTRE, draw(look, { alpha: 0.25 }), flat(0.6)), [0.15, 0.15, 0.15, 0.4]);
    });

    it("does not read the scene", () => {
      const sample = vi.fn(flat(0.5));
      shade(bottom(-6), draw(cast), sample);
      shade([220, 150], draw(cast), sample);
      expect(sample).not.toHaveBeenCalled();
    });

    it("of every default look is black, and half its strength on the cast shape's edge", () => {
      for (const options of [
        {},
        { appearance: "dark" },
        { floating: true },
        { width: 160, height: 160 },
      ] as const) {
        const look = glassSurfaceLook(options);
        const [r, g, b, a] = shade(bottom(-look.shadowY), { look });
        expect([r, g, b]).toEqual([0, 0, 0]);
        expect(a).toBeCloseTo(look.shadow / 2, 6);
      }
    });
  });

  describe("how the rim bends what is behind it", () => {
    const bent = draw({ pull: 1 / 3 });
    // 3 px into the 15 px band of a 20 px corner: 20 / 3 x 0.8^2.5.
    const pull3 = 3.816223;

    it("looks further in at the rim, along the edge's normal", () => {
      expect((20 / 3) * 0.8 ** 2.5).toBeCloseTo(pull3, 6);
      expectReads(reads(top(3), bent), [[100, 13 + pull3]]);
      expectReads(reads(bottom(3), bent), [[100, 127 - pull3]]);
      expectReads(reads(left(3), bent), [[13 + pull3, 70]]);
      expectReads(reads(right(3), bent), [[187 - pull3, 70]]);
    });

    it("bends less the deeper the point, and not at all past the bezel", () => {
      // Halfway through the band: 20 / 3 x 0.5^2.5.
      expectReads(reads(bottom(7.5), bent), [[100, 122.5 - 1.178511]]);
      expectReads(reads(bottom(1), bent), [[100, 129 - (20 / 3) * (14 / 15) ** 2.5]]);
      expectReads(reads(bottom(15), bent), [[100, 115]]);
      expectReads(reads(bottom(16), bent), [[100, 114]]);
      expectReads(reads(CENTRE, bent), [CENTRE]);
    });

    it("turns with the edge round a corner", () => {
      const round = draw({ pull: 1 / 3, smoothing: 0 });
      for (const [sx, sy] of [
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ]) {
        const at = corner(3, sx, sy);
        expectReads(reads(at, round), [
          [at[0] - sx * Math.SQRT1_2 * pull3, at[1] - sy * Math.SQRT1_2 * pull3],
        ]);
      }
    });

    it("is the look's: its pull, its bezel, its falloff", () => {
      expectReads(reads(bottom(3), draw({ pull: 0.6 })), [[100, 127 - 12 * 0.8 ** 2.5]]);
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, bezel: 6 })), [[100, 127 - 1.178511]]);
      expectReads(reads(bottom(6), draw({ pull: 1 / 3, bezel: 6 })), [[100, 124]]);
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, falloff: 1 })), [[100, 127 - (20 / 3) * 0.8]]);
      expectReads(reads(bottom(3), draw({ pull: 0 })), [[100, 127]]);
    });

    it("scales with the corner radius, and its band is no deeper than that", () => {
      const tight = { ...BODY, radius: 10 };
      // 10 / 3 x 0.5^2.5, halfway through a 10 px band.
      expectReads(reads(bottom(5), bent, tight), [[100, 125 - 0.589256]]);
      expectReads(reads(bottom(10), bent, tight), [[100, 120]]);
      expectReads(reads(bottom(12), bent, tight), [[100, 118]]);
    });

    it("takes a corner radius no larger than half the short side", () => {
      // A pill: its ends have the radius of half its height, whatever it asks for.
      const pill = { cx: 100, cy: 70, hx: 90, hy: 12, radius: 400 };
      expectReads(reads([100, 60], bent, pill), [[100, 60 + 4 * (10 / 12) ** 2.5]]);
    });

    it("treats a shape with square corners as having 1 px ones", () => {
      const square = { ...BODY, radius: 0 };
      // 1 / 3 x 0.5^2.5, halfway through a 1 px band.
      expectReads(reads(bottom(0.5), bent, square, FINE), [[100, 129.5 - 0.058926]]);
      expectReads(reads(bottom(1.5), bent, square, FINE), [[100, 128.5]]);
    });

    it("shows the scene from where it looks", () => {
      // Under the bottom edge nothing but the bend touches the colour.
      const [r, g, b, a] = shade(bottom(3), bent, ramp);
      expectColor([r, g, b, a], [0.5, (127 - pull3) / 140, 0.5, 1]);
      const side = shade(left(4), bent, ramp);
      // On the flank the shade is on it too: 1.9%.
      const pull4 = (20 / 3) * (11 / 15) ** 2.5;
      expectColor(side, [((14 + pull4) / 200) * 0.981, 0.5 * 0.981, 0.5 * 0.981, 1]);
    });
  });

  describe("the rim's colour fringe", () => {
    const fringed = draw({ pull: 1 / 3, dispersion: 0.22 });
    const pull3 = (20 / 3) * 0.8 ** 2.5;
    // The split at 3 px in: 0.22 x 0.8^2.5.
    const spread3 = 0.125935;

    it("looks red up short of the bend and blue past it, green on it", () => {
      expect(0.22 * 0.8 ** 2.5).toBeCloseTo(spread3, 6);
      expectReads(reads(bottom(3), fringed), [
        [100, 127 - pull3 * (1 - spread3)],
        [100, 127 - pull3],
        [100, 127 - pull3 * (1 + spread3)],
      ]);
      expectReads(reads(right(3), fringed), [
        [187 - pull3 * (1 - spread3), 70],
        [187 - pull3, 70],
        [187 - pull3 * (1 + spread3), 70],
      ]);
    });

    it("splits by the look's dispersion of the bend, wherever the bend is", () => {
      // Halfway through the band the bend is 0.5^2.5 of its most, and the split with it.
      const pull = (20 / 3) * 0.5 ** 2.5;
      const spread = 0.22 * 0.5 ** 2.5;
      expectReads(reads(top(7.5), fringed), [
        [100, 17.5 + pull * (1 - spread)],
        [100, 17.5 + pull],
        [100, 17.5 + pull * (1 + spread)],
      ]);
      const strong = draw({ pull: 1 / 3, dispersion: 0.5 });
      expectReads(reads(bottom(3), strong), [
        [100, 127 - pull3 * (1 - 0.5 * 0.8 ** 2.5)],
        [100, 127 - pull3],
        [100, 127 - pull3 * (1 + 0.5 * 0.8 ** 2.5)],
      ]);
    });

    it("takes red from the first read, green from the second, blue from the third", () => {
      // A grey ramp that brightens downward: red is read lowest, blue highest.
      const [r, g, b, a] = shade(bottom(3), fringed, greyRamp);
      expectColor(
        [r, g, b, a],
        [(127 - pull3 * (1 - spread3)) / 200, (127 - pull3) / 200, (127 - pull3 * (1 + spread3)) / 200, 1],
      );
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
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
      expectColor(shade(bottom(3), fringed, tagged), [0.8, 0.8, 0.8, 1]);
      expect(call).toBe(3);
      // And the other way about.
      call = 0;
      const dull: ThumbSceneSampler = (_x, _y, out) => {
        out[0] = call === 0 ? 0.2 : 0.8;
        out[1] = call === 1 ? 0.2 : 0.8;
        out[2] = call === 2 ? 0.2 : 0.8;
        call += 1;
      };
      expectColor(shade(bottom(3), fringed, dull), [0.2, 0.2, 0.2, 1]);
    });

    it("holds the dispersion to 0..1", () => {
      // As the reference does when it uploads the material (render/glass.ts).
      const spread = 0.8 ** 2.5;
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 1.5 })), [
        [100, 127 - pull3 * (1 - spread)],
        [100, 127 - pull3],
        [100, 127 - pull3 * (1 + spread)],
      ]);
      expect(reads(bottom(3), draw({ pull: 1 / 3, dispersion: -0.5 }))).toHaveLength(1);
    });

    it("reads once where the split is a thousandth of the bend or less", () => {
      // Past the band nothing bends.
      expect(reads(bottom(15), fringed)).toHaveLength(1);
      expect(reads(CENTRE, fringed)).toHaveLength(1);
      // At 3 px in the split is 0.5724 of the dispersion.
      expect(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 0.0017 }))).toHaveLength(1);
      expect(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 0.0018 }))).toHaveLength(3);
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 0.0017 })), [[100, 127 - pull3]]);
      expect(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 0 }))).toHaveLength(1);
    });

    it("has no fringe without a bend, and counts a pull under a thousandth of a px as that much", () => {
      expect(reads(bottom(3), draw({ pull: 0, dispersion: 0.22 }))).toHaveLength(1);
      // A 20 px corner pulling 0.0002 px: the split is a fifth of what a real pull would give.
      const faint = { pull: 1e-5, dispersion: 0.005 };
      expect(reads(bottom(3), draw(faint))).toHaveLength(1);
      expect(reads(bottom(3), draw({ ...faint, dispersion: 0.05 }))).toHaveLength(3);
      expect(reads(bottom(3), draw({ pull: 1e-4, dispersion: 0.005 }))).toHaveLength(3);
      // A pull of 0.0015 px counts whole: 0.5724 of a dispersion of 0.002 is over a thousandth.
      expect(reads(bottom(3), draw({ pull: 7.5e-5, dispersion: 0.002 }))).toHaveLength(3);
      expect(reads(bottom(3), draw({ pull: 7.5e-5, dispersion: 0.0017 }))).toHaveLength(1);
    });
  });

  describe("the colour separation along the bend", () => {
    const pull3 = (20 / 3) * 0.8 ** 2.5;

    it("reads the scene three times, red and green further along the bend than blue", () => {
      // Per unit of chroma red goes 0.2 further and green 0.1.
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, chroma: 1.5 })), [
        [100, 127 - pull3 * 1.3],
        [100, 127 - pull3 * 1.15],
        [100, 127 - pull3],
      ]);
      expectReads(reads(left(3), draw({ pull: 1 / 3, chroma: 2 })), [
        [13 + pull3 * 1.4, 70],
        [13 + pull3 * 1.2, 70],
        [13 + pull3, 70],
      ]);
    });

    it("goes on top of the rim's own fringe", () => {
      const spread = 0.22 * 0.8 ** 2.5;
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, dispersion: 0.22, chroma: 1.5 })), [
        [100, 127 - pull3 * (1 - spread + 0.3)],
        [100, 127 - pull3 * 1.15],
        [100, 127 - pull3 * (1 + spread)],
      ]);
    });

    it("takes red from the red read, green from the green, blue from the blue", () => {
      const [r, g, b, a] = shade(bottom(3), draw({ pull: 1 / 3, chroma: 1.5 }), greyRamp);
      expectColor(
        [r, g, b, a],
        [(127 - pull3 * 1.3) / 200, (127 - pull3 * 1.15) / 200, (127 - pull3) / 200, 1],
      );
    });

    it("separates nothing where nothing bends", () => {
      const three = reads(CENTRE, draw({ pull: 1 / 3, chroma: 3 }));
      expectReads(three, [CENTRE, CENTRE, CENTRE]);
    });

    it("is off at 0 and below, and holds to LensParams's range above", () => {
      expect(reads(bottom(3), draw({ pull: 1 / 3, chroma: 0 }))).toHaveLength(1);
      expect(reads(bottom(3), draw({ pull: 1 / 3, chroma: -2 }))).toHaveLength(1);
      expect(reads(bottom(3), draw({ pull: 1 / 3, chroma: Number.NaN }))).toHaveLength(1);
      expect(reads(bottom(3), draw({ pull: 1 / 3, chroma: 0.01 }))).toHaveLength(3);
      // 8 at most: red 1.6 further, green 0.8.
      expectReads(reads(bottom(3), draw({ pull: 1 / 3, chroma: 50 })), [
        [100, 127 - pull3 * 2.6],
        [100, 127 - pull3 * 1.8],
        [100, 127 - pull3],
      ]);
    });
  });

  describe("the dimming layer", () => {
    it("darkens what is behind the glass by the look's dim", () => {
      expectColor(shade(CENTRE, draw({ dim: 0.25 }), flat(0.8)), [0.6, 0.6, 0.6, 1]);
      expectColor(shade(CENTRE, draw({ dim: 0.5 }), flat(0.2, 0.6, 1)), [0.1, 0.3, 0.5, 1]);
      expectColor(shade(CENTRE, draw({ dim: 1 }), flat(0.8)), [0, 0, 0, 1]);
      expectColor(shade(CENTRE, draw({ dim: 0 }), flat(0.8)), [0.8, 0.8, 0.8, 1]);
    });

    it("holds the dim to 0..1", () => {
      // As the reference does when it uploads the material (render/glass.ts).
      expectColor(shade(CENTRE, draw({ dim: 1.5 }), flat(0.8)), [0, 0, 0, 1]);
      expectColor(shade(CENTRE, draw({ dim: -0.5 }), flat(0.4)), [0.4, 0.4, 0.4, 1]);
    });

    it("lies under the face's tone", () => {
      // The tone lifts what the dim left: 0.1 + 0.4, not half of 0.1 + 0.8.
      const look = { dim: 0.5, lift: 0.1, gain: 1, curve: 0, saturation: 1 };
      expectColor(shade(CENTRE, draw(look), flat(0.8)), [0.5, 0.5, 0.5, 1]);
    });
  });

  describe("the face's tone", () => {
    const light = { lift: 128 / 255, gain: 0.55, curve: 0.06, saturation: 1.08 };
    const dark = { lift: 20 / 255, gain: 0.86, curve: 0.42, saturation: 1.28 };
    const toned = (look: Partial<GlassSurfaceLook>, r: number, g = r, b = r) =>
      shade(CENTRE, draw(look), flat(r, g, b));

    it("with no lift is no tone at all, whatever the rest says", () => {
      const look = { lift: 0, gain: 0.3, curve: 0.5, saturation: 4 };
      expectColor(toned(look, 0.3, 0.6, 0.9), [0.3, 0.6, 0.9, 1], 6);
      expectColor(toned(look, 1, 0, 0), [1, 0, 0, 1], 6);
    });

    it("on light glass is a milky lift of the darks: lift + luma (gain - curve luma)", () => {
      // 128 / 255 over black; + 0.5 x (0.55 - 0.03) over mid grey; + 0.49 over white.
      expectColor(toned(light, 0), [0.501961, 0.501961, 0.501961, 1]);
      expectColor(toned(light, 0.5), [0.761961, 0.761961, 0.761961, 1]);
      expectColor(toned(light, 1), [0.991961, 0.991961, 0.991961, 1]);
    });

    it("on dark glass keeps shadows deep and rolls off the highlights", () => {
      // 20 / 255 over black; + 0.5 x (0.86 - 0.21) over mid grey; + 0.44 over white.
      expectColor(toned(dark, 0), [0.078431, 0.078431, 0.078431, 1]);
      expectColor(toned(dark, 0.5), [0.403431, 0.403431, 0.403431, 1]);
      expectColor(toned(dark, 1), [0.518431, 0.518431, 0.518431, 1]);
    });

    it("takes each of its three numbers", () => {
      // 0.2 + 0.8 x (0.5 - 0.25 x 0.8).
      expect(toned({ lift: 0.2, gain: 0.5, curve: 0.25, saturation: 1 }, 0.8)[0]).toBeCloseTo(0.44, 5);
      expect(toned({ lift: 0.3, gain: 0.5, curve: 0.25, saturation: 1 }, 0.8)[0]).toBeCloseTo(0.54, 5);
      expect(toned({ lift: 0.2, gain: 0.75, curve: 0.25, saturation: 1 }, 0.8)[0]).toBeCloseTo(0.64, 5);
      expect(toned({ lift: 0.2, gain: 0.5, curve: 0.5, saturation: 1 }, 0.8)[0]).toBeCloseTo(0.28, 5);
      // A lift below 0 is a tone as well.
      expect(toned({ lift: -0.1, gain: 0.5, curve: 0, saturation: 1 }, 0.8)[0]).toBeCloseTo(0.3, 5);
    });

    it("moves each channel away from the toned luma by the saturation", () => {
      // A pale colour, its channels 0.08 apart: under the 0.12 where the saturation starts to ease.
      const look = { lift: 0.2, gain: 0.5, curve: 0.25, saturation: 2 };
      const l = luma(0.5, 0.45, 0.42);
      expect(l).toBeCloseTo(0.458464, 6);
      const base = 0.2 + l * (0.5 - 0.25 * l);
      expectColor(toned(look, 0.5, 0.45, 0.42), [
        base + (0.5 - l) * 2,
        base + (0.45 - l) * 2,
        base + (0.42 - l) * 2,
        1,
      ]);
      expectColor(toned(look, 0.5, 0.45, 0.42), [0.459757, 0.359757, 0.299757, 1]);
      // Saturation 1 keeps the distances; 0 leaves the toned luma alone.
      expectColor(toned({ ...look, saturation: 1 }, 0.5, 0.45, 0.42), [
        base + 0.5 - l,
        base + 0.45 - l,
        base + 0.42 - l,
        1,
      ]);
      expectColor(toned({ ...look, saturation: 0 }, 0.5, 0.45, 0.42), [base, base, base, 1]);
    });

    it("eases the saturation off on vivid pixels: by up to 38%, from 0.12 to 0.72 between channels", () => {
      const look = { lift: 0.2, gain: 0.5, curve: 0.25, saturation: 1 };
      const expected = (r: number, g: number, b: number, eased: number) => {
        const l = luma(r, g, b);
        const base = 0.2 + l * (0.5 - 0.25 * l);
        return [base + (r - l) * eased, base + (g - l) * eased, base + (b - l) * eased, 1];
      };
      // 0.12 apart: not yet.
      expectColor(toned(look, 0.5, 0.38, 0.38), expected(0.5, 0.38, 0.38, 1));
      // 0.42 apart, halfway: 19% off.
      expectColor(toned(look, 0.6, 0.18, 0.18), expected(0.6, 0.18, 0.18, 0.81));
      // 0.27 apart, a quarter of the way: 0.38 x 0.15625 off.
      expectColor(toned(look, 0.5, 0.23, 0.23), expected(0.5, 0.23, 0.23, 1 - 0.38 * 0.15625));
      // 0.72 apart and more: all 38%.
      expectColor(toned(look, 0.9, 0.18, 0.18), expected(0.9, 0.18, 0.18, 0.62));
      expectColor(toned(look, 0.9, 0.1, 0.1), expected(0.9, 0.1, 0.1, 0.62));
      // The spread is between the brightest and the darkest channel, whichever they are.
      expectColor(toned(look, 0.18, 0.6, 0.3), expected(0.18, 0.6, 0.3, 0.81));
      expectColor(toned(look, 0.3, 0.18, 0.6), expected(0.3, 0.18, 0.6, 0.81));
      expectColor(toned(look, 0.4, 0.6, 0.18), expected(0.4, 0.6, 0.18, 0.81));
    });

    it("weighs the channels by their luma", () => {
      const look = { lift: 0.2, gain: 0.5, curve: 0.1, saturation: 1 };
      // Pure red, luma 0.2126: 0.2 + 0.2126 x (0.5 - 0.02126), then 62% of the way out.
      expectColor(toned(look, 1, 0, 0), [0.789968, 0.169968, 0.169968, 1]);
      // Pure green, luma 0.7152.
      expectColor(toned(look, 0, 1, 0), [0.063025, 0.683025, 0.063025, 1]);
      // Pure blue, luma 0.0722.
      expectColor(toned(look, 0, 0, 1), [0.190815, 0.190815, 0.810815, 1]);
    });

    it("stops at black and at white", () => {
      // Lifted past white.
      expectColor(toned({ lift: 0.9, gain: 1, curve: 0, saturation: 1 }, 0.6), [1, 1, 1, 1], 6);
      // Pushed below black, and one channel past white.
      const loud = toned({ lift: 0.1, gain: 0.5, curve: 0, saturation: 6 }, 0.9, 0.1, 0.1);
      expect(loud).toEqual([1, 0, 0, 1]);
      const sunk = toned({ lift: -0.5, gain: 0.5, curve: 0, saturation: 1 }, 0.5);
      expect(sunk).toEqual([0, 0, 0, 1]);
    });
  });

  describe("a colour over the face", () => {
    const tinted = (look: Partial<GlassSurfaceLook>, r: number, g = r, b = r) =>
      shade(CENTRE, draw(look), flat(r, g, b));
    const orange = { tintColorR: 1, tintColorG: 0.5, tintColorB: 0.2 };

    it("is laid over by the look's amount, keeping some of the light and dark behind it", () => {
      // Over 0.4 grey the colour is at 0.75 + 0.5 x 0.4 = 0.95 of itself.
      expectColor(tinted({ ...orange, tintColor: 0.5 }, 0.4), [0.675, 0.4375, 0.295, 1]);
      expectColor(tinted({ ...orange, tintColor: 1 }, 0.4), [0.95, 0.475, 0.19, 1]);
      expectColor(tinted({ ...orange, tintColor: 0.2 }, 0.4), [0.51, 0.415, 0.358, 1]);
    });

    it("is brighter over a bright backdrop and darker over a dark one", () => {
      // Over black, three quarters of itself; over white, one and a quarter, held at white.
      expectColor(tinted({ ...orange, tintColor: 1 }, 0), [0.75, 0.375, 0.15, 1]);
      expectColor(tinted({ ...orange, tintColor: 1 }, 1), [1, 0.625, 0.25, 1]);
      expectColor(tinted({ ...orange, tintColor: 1 }, 0.5), [1, 0.5, 0.2, 1]);
    });

    it("weighs the backdrop by its luma", () => {
      const grey = { tintColorR: 0.5, tintColorG: 0.5, tintColorB: 0.5, tintColor: 1 };
      expectColor(tinted(grey, 1, 0, 0), [0.42815, 0.42815, 0.42815, 1]);
      expectColor(tinted(grey, 0, 1, 0), [0.5538, 0.5538, 0.5538, 1]);
      expectColor(tinted(grey, 0, 0, 1), [0.39305, 0.39305, 0.39305, 1]);
    });

    it("holds the colour between black and white", () => {
      expectColor(
        tinted({ tintColorR: 3, tintColorG: -1, tintColorB: 0.5, tintColor: 0.5 }, 0.4),
        [0.7, 0.2, 0.4375, 1],
      );
      expectColor(
        tinted({ tintColorR: -1, tintColorG: 3, tintColorB: 3, tintColor: 0.5 }, 0.4),
        [0.2, 0.7, 0.7, 1],
      );
      expectColor(
        tinted({ tintColorR: 0.5, tintColorG: 0.5, tintColorB: -1, tintColor: 1 }, 0.4),
        [0.475, 0.475, 0, 1],
      );
    });

    it("is not there at 0 or below", () => {
      expectColor(tinted({ ...orange, tintColor: 0 }, 0.4), [0.4, 0.4, 0.4, 1], 6);
      expectColor(tinted({ ...orange, tintColor: -0.5 }, 0.4), [0.4, 0.4, 0.4, 1], 6);
    });

    it("goes over the tone, and weighs the toned face", () => {
      // The tone takes 0.4 grey to 0.4 + 0.4 x 0.5 = 0.6: the colour is at 1.05 of itself, held at white.
      const look = { lift: 0.4, gain: 0.5, curve: 0, saturation: 1, ...orange, tintColor: 0.5 };
      expectColor(tinted(look, 0.4), [mixed(0.6, 1, 0.5), mixed(0.6, 0.525, 0.5), mixed(0.6, 0.21, 0.5), 1]);
    });
  });

  describe("the light a press gathers", () => {
    it("takes the face towards white by the look's press light", () => {
      expectColor(shade(CENTRE, draw({}, { light: 1 }), flat(0.4)), [0.58, 0.58, 0.58, 1]);
      expectColor(shade(CENTRE, draw({}, { light: 0.5 }), flat(0.4)), [0.49, 0.49, 0.49, 1]);
      // Dark glass gathers less.
      expectColor(
        shade(CENTRE, draw({ pressLight: 0.18 }, { light: 1 }), flat(0.4)),
        [0.508, 0.508, 0.508, 1],
      );
      expectColor(shade(CENTRE, draw({ pressLight: 1 }, { light: 1 }), flat(0.4)), [1, 1, 1, 1]);
      expectColor(shade(CENTRE, draw({ pressLight: 0 }, { light: 1 }), flat(0.4)), [0.4, 0.4, 0.4, 1], 6);
    });

    it("lights each channel by how far it is from white", () => {
      expectColor(shade(CENTRE, draw({}, { light: 1 }), flat(0.2, 0.5, 1)), [0.44, 0.65, 1, 1]);
    });

    it("is none when it is not given, and is clamped to 0..1", () => {
      expect(shade(CENTRE, draw({}, { light: undefined }), flat(0.4))).toEqual(
        shade(CENTRE, draw(), flat(0.4)),
      );
      expect(shade(CENTRE, draw({}, { light: 0 }), flat(0.4))).toEqual(shade(CENTRE, draw(), flat(0.4)));
      expect(shade(CENTRE, draw({}, { light: -2 }), flat(0.4))).toEqual(shade(CENTRE, draw(), flat(0.4)));
      expectColor(shade(CENTRE, draw({}, { light: 3 }), flat(0.4)), [0.58, 0.58, 0.58, 1]);
    });

    it("falls on the toned and coloured face", () => {
      // The tone takes 0.4 to 0.4 (0.2 + 0.4 x 0.5); lit first it would end at 0.49.
      const look = { lift: 0.2, gain: 0.5, curve: 0, saturation: 1 };
      expectColor(shade(CENTRE, draw(look, { light: 1 }), flat(0.4)), [0.58, 0.58, 0.58, 1]);
      // A whole colour of 0.2 at 0.95 of itself, then lit.
      const coloured = { tintColorR: 0.2, tintColorG: 0.2, tintColorB: 0.2, tintColor: 1 };
      expectColor(shade(CENTRE, draw(coloured, { light: 1 }), flat(0.4)), [0.433, 0.433, 0.433, 1]);
    });

    it("lies under the lighting on the face", () => {
      // On the flank, 11 px in, the shade is 0.95%: of the lit face, not of the face before the light.
      expectColor(shade(right(11), draw({}, { light: 1 }), flat(0.4)), [0.57449, 0.57449, 0.57449, 1]);
    });
  });

  describe("the lighting on the face", () => {
    const lit = (at: [number, number], look: Partial<GlassSurfaceLook> = {}, value = 0.5, pixel = 1) =>
      shade(at, draw(look), flat(value), BODY, pixel);

    it("shades the face faintly inside the lit top edge: most 7 px in, gone by 18", () => {
      // 1.9% at its most; half of that halfway up and halfway down the bump.
      expect(lit(top(7))[0]).toBeCloseTo(0.5 * 0.981, 6);
      expect(lit(top(3.5))[0]).toBeCloseTo(0.5 * 0.9905, 6);
      expect(lit(top(12.5))[0]).toBeCloseTo(0.5 * 0.9905, 6);
      // A quarter of the way up: t^2 (3 - 2t) at 0.25.
      expect(lit(top(1.75))[0]).toBeCloseTo(0.5 * (1 - 0.019 * 0.15625), 6);
      // Three quarters of the way down from 7 to 18.
      expect(lit(top(15.25))[0]).toBeCloseTo(0.5 * (1 - 0.019 * 0.15625), 6);
      expect(lit(top(18))[0]).toBe(0.5);
      expect(lit(top(30))[0]).toBe(0.5);
    });

    it("does not shade inside the bottom edge, which faces away from the light", () => {
      for (const within of [1, 3.5, 7, 12.5, 17]) expect(lit(bottom(within))[0]).toBe(0.5);
    });

    it("shades the flanks: whole to 5 px in, gone by 17", () => {
      for (const side of [left, right]) {
        expect(lit(side(1))[0]).toBeCloseTo(0.5 * 0.981, 6);
        expect(lit(side(5))[0]).toBeCloseTo(0.5 * 0.981, 6);
        expect(lit(side(8))[0]).toBeCloseTo(0.5 * (1 - 0.019 * 0.84375), 6);
        expect(lit(side(11))[0]).toBeCloseTo(0.5 * 0.9905, 6);
        expect(lit(side(14))[0]).toBeCloseTo(0.5 * (1 - 0.019 * 0.15625), 6);
        expect(lit(side(17))[0]).toBe(0.5);
        expect(lit(side(25))[0]).toBe(0.5);
      }
    });

    it("mixes the two round a corner, by how far the edge faces the light", () => {
      const round = { smoothing: 0 };
      // 7 px in on the diagonal. The flank's band there: 1 - t^2 (3 - 2t) at t = 1/6.
      const band = 1 - (1 / 36) * (3 - 1 / 3);
      const flank = 1 - Math.SQRT1_2;
      // Facing the light: sin 45 of the top's shade, and the flank's share.
      const upper = 1 - 0.019 * (Math.SQRT1_2 + flank * band);
      expect(upper).toBeCloseTo(0.981412, 6);
      expect(lit(corner(7, 1, -1), round)[0]).toBeCloseTo(0.5 * upper, 6);
      expect(lit(corner(7, -1, -1), round)[0]).toBeCloseTo(0.5 * upper, 6);
      // Facing away: the flank's share alone.
      const lower = 1 - 0.019 * flank * band;
      expect(lit(corner(7, 1, 1), round)[0]).toBeCloseTo(0.5 * lower, 6);
      expect(lit(corner(7, -1, 1), round)[0]).toBeCloseTo(0.5 * lower, 6);
    });

    it("shades every channel alike", () => {
      expectColor(shade(right(2), draw(), flat(0.2, 0.6, 1)), [0.1962, 0.5886, 0.981, 1]);
    });

    describe("the sheen", () => {
      const sheen = { sheen: 0.2 };

      it("is screen-blended just inside the top and bottom edges, fading over 6 px", () => {
        // Half of it 3 px in, three quarters 1.5 px in.
        expect(lit(bottom(3), sheen, 0.4)[0]).toBeCloseTo(0.46, 6);
        expect(lit(bottom(1.5), sheen, 0.4)[0]).toBeCloseTo(0.49, 6);
        expect(lit(bottom(4.5), sheen, 0.4)[0]).toBeCloseTo(0.43, 6);
        expect(lit(bottom(6), sheen, 0.4)[0]).toBeCloseTo(0.4, 6);
        expect(lit(bottom(9), sheen, 0.4)[0]).toBeCloseTo(0.4, 6);
      });

      it("goes on the shaded face at the top", () => {
        // 3 px in the shade is 0.019 x 0.393586; the sheen then covers a tenth of what is left to white.
        const shaded = 0.4 * (1 - 0.019 * 0.393586);
        expect(smoothstep(0, 7, 3)).toBeCloseTo(0.393586, 6);
        expect(lit(top(3), sheen, 0.4)[0]).toBeCloseTo(shaded + (1 - shaded) * 0.1, 6);
        expect(lit(top(3), sheen, 0.4)[0]).toBeCloseTo(0.457308, 5);
      });

      it("is as strong as the look's sheen, and lifts each channel by how far it is from white", () => {
        expect(lit(bottom(3), { sheen: 0.6 }, 0.4)[0]).toBeCloseTo(0.58, 6);
        expect(lit(bottom(3), { sheen: 0 }, 0.4)[0]).toBeCloseTo(0.4, 6);
        expectColor(shade(bottom(3), draw(sheen), flat(0, 0.5, 1)), [0.1, 0.55, 1, 1]);
      });

      it("is not on the flanks", () => {
        expect(lit(right(3), sheen, 0.4)[0]).toBeCloseTo(0.4 * 0.981, 6);
        expect(lit(left(1.5), sheen, 0.4)[0]).toBeCloseTo(0.4 * 0.981, 6);
      });

      it("falls off round a corner with the cube of how far the edge faces up or down", () => {
        // On the lower corner's diagonal, 3 px in: the flank's share of the shade, then sin^3 45 of half the sheen.
        const shaded = 0.4 * (1 - 0.019 * (1 - Math.SQRT1_2));
        const amount = 0.2 * Math.SQRT1_2 ** 3 * 0.5;
        expect(lit(corner(3, 1, 1), { ...sheen, smoothing: 0 }, 0.4)[0]).toBeCloseTo(
          shaded + (1 - shaded) * amount,
          6,
        );
        expect(shaded + (1 - shaded) * amount).toBeCloseTo(0.419066, 5);
      });
    });

    describe("the two specular rims", () => {
      const shine = { shine: 0.2 };
      const gleam = (at: [number, number], look: Partial<GlassSurfaceLook> = shine, value = 0.4) =>
        lit(at, look, value, FINE)[0];

      it("add the look's shine on the bevel at the bottom, whole next to the edge", () => {
        expect(gleam(bottom(0.1))).toBeCloseTo(0.6, 6);
        expect(gleam(bottom(0.1), { shine: 0.35 })).toBeCloseTo(0.75, 6);
        expect(gleam(bottom(0.1), { shine: 0 })).toBeCloseTo(0.4, 6);
      });

      it("and at the top, on the shaded face", () => {
        const shaded = 0.4 * (1 - 0.019 * smoothstep(0, 7, 0.1));
        expect(gleam(top(0.1))).toBeCloseTo(shaded + 0.2, 6);
        expect(gleam(top(0.1))).toBeGreaterThan(0.5999);
      });

      it("thin out in two steps across a bevel 1.02 px wide", () => {
        // Three nested strokes end at 0.173, 0.5 and 0.827 of the width: 0.176, 0.51 and 0.844 px.
        expect(gleam(bottom(0.16))).toBeCloseTo(0.6, 6);
        expect(gleam(bottom(0.19))).toBeCloseTo(0.4 + (0.2 * 23) / 30, 6);
        expect(gleam(bottom(0.5))).toBeCloseTo(0.4 + (0.2 * 23) / 30, 6);
        expect(gleam(bottom(0.52))).toBeCloseTo(0.4 + (0.2 * 7) / 30, 6);
        expect(gleam(bottom(0.83))).toBeCloseTo(0.4 + (0.2 * 7) / 30, 6);
        expect(gleam(bottom(0.86))).toBeCloseTo(0.4, 6);
        expect(gleam(bottom(2))).toBeCloseTo(0.4, 6);
      });

      it("are not on the flanks", () => {
        expect(gleam(right(0.1))).toBeCloseTo(0.4 * 0.981, 6);
        expect(gleam(left(0.3))).toBeCloseTo(0.4 * 0.981, 6);
      });

      it("fall off round a corner with the cube of how far the edge faces up or down", () => {
        const shaded = 0.4 * (1 - 0.019 * (1 - Math.SQRT1_2));
        expect(gleam(corner(0.1, 1, 1), { ...shine, smoothing: 0 })).toBeCloseTo(
          shaded + 0.2 * Math.SQRT1_2 ** 3,
          5,
        );
        expect(gleam(corner(0.1, -1, 1), { ...shine, smoothing: 0 })).toBeCloseTo(
          shaded + 0.2 * Math.SQRT1_2 ** 3,
          5,
        );
      });

      it("stop at white", () => {
        expect(gleam(bottom(0.1), { shine: 0.9 })).toBe(1);
        expect(gleam(bottom(0.1), shine, 0.95)).toBe(1);
      });

      it("go on after the sheen, which lifts by what is left to white", () => {
        // A tenth of a px in the sheen is 59/60 of itself.
        const both = { shine: 0.3, sheen: 0.2 };
        expect(gleam(bottom(0.1), both)).toBeCloseTo(0.4 + 0.6 * 0.2 * (59 / 60) + 0.3, 6);
        expect(gleam(bottom(0.1), both)).toBeCloseTo(0.818, 5);
      });

      it("keep their weight in a pixel the glass only partly covers", () => {
        // On the edge itself, on 1 px pixels: the bevel's share of the pixel over the glass's half.
        const bevel = rimCoverage(0, 1.02, 1) / 0.5;
        expect(bevel).toBeGreaterThan(0.5);
        expect(bevel).toBeLessThan(1);
        expectColor(shade(bottom(0), draw(shine), flat(0.4)), [
          (0.4 + 0.2 * bevel) * 0.5,
          (0.4 + 0.2 * bevel) * 0.5,
          (0.4 + 0.2 * bevel) * 0.5,
          0.5,
        ]);
        // Half a px outside, where a tenth of the pixel is glass.
        const cover = coverage(0.5, 1);
        const outer = rimCoverage(-0.5, 1.02, 1) / cover;
        const [r, , , a] = shade(bottom(-0.5), draw(shine), flat(0.4));
        expect(a).toBeCloseTo(cover, 6);
        expect(r / a).toBeCloseTo(0.4 + 0.2 * outer, 5);
      });

      it("where next to none of a pixel is glass, count it as a ten-thousandth", () => {
        const at = bottom(-0.795);
        const d = thumbShapeDistance(BODY, 1, at[0], at[1]);
        const cover = coverage(d, 1);
        expect(cover).toBeGreaterThan(0);
        expect(cover).toBeLessThan(1e-4);
        const [r, , , a] = shade(at, draw(shine), flat(0.4));
        expect(r / a).toBeCloseTo(0.4 + (0.2 * rimCoverage(-d, 1.02, 1)) / 1e-4, 4);
        // Weighed by the cover itself the rim would be whole there.
        expect(r / a).toBeLessThan(0.5);
      });
    });

    it("is all within 18 px of the edge: deeper, the face is untouched", () => {
      const bright = { shine: 0.5, sheen: 0.5 };
      for (const at of [top(18), top(19), bottom(18), left(18), right(40), CENTRE, [40, 100]] as Array<
        [number, number]
      >) {
        expect(lit(at, bright, 0.4)).toEqual(lit(at, {}, 0.4));
        expect(lit(at, bright, 0.4)[0]).toBeCloseTo(0.4, 6);
      }
      // Just short of it the top's shade is still there.
      expect(lit(top(17), {}, 0.4)[0]).toBeLessThan(0.39999);
    });
  });

  describe("a default look", () => {
    it("of regular light glass tones the scene and lights its rims", () => {
      const look = glassSurfaceLook();
      // Deep inside: the milky tone of mid grey.
      expectColor(shade(CENTRE, { look }), [0.761961, 0.761961, 0.761961, 1]);
      // A tenth of a px inside the bottom edge: the sheen (59/60 of 0.099) and the whole rim (0.198).
      const toned = 128 / 255 + 0.5 * (0.55 - 0.03);
      const lit = toned + (1 - toned) * 0.099 * (59 / 60) + 0.198;
      expect(shade(bottom(0.1), { look }, flat(0.5), BODY, FINE)[0]).toBeCloseTo(lit, 5);
    });

    it("of regular dark glass keeps the scene deep", () => {
      const look = glassSurfaceLook({ appearance: "dark" });
      expectColor(shade(CENTRE, { look }), [0.403431, 0.403431, 0.403431, 1]);
      expectColor(shade(CENTRE, { look, light: 1 }), [
        0.403431 + 0.596569 * 0.18,
        0.403431 + 0.596569 * 0.18,
        0.403431 + 0.596569 * 0.18,
        1,
      ]);
    });

    it("of clear glass shows the scene as it is, bent and fringed at the rim", () => {
      const look = glassSurfaceLook({ material: "clear" });
      expectColor(shade(CENTRE, { look }, flat(0.3, 0.6, 0.9)), [0.3, 0.6, 0.9, 1], 6);
      expect(reads(CENTRE, { look })).toHaveLength(1);
      expect(reads(bottom(3), { look })).toHaveLength(3);
      // Regular glass bends as much, without the fringe.
      const regular = reads(bottom(3), { look: glassSurfaceLook() });
      expectReads(regular, [[100, 127 - (20 / 3) * 0.8 ** 2.5]]);
    });
  });
});

describe("the library's own lens over the surface", () => {
  /** Well inside the face, off both axes: no rim, no lighting. */
  const inside: [number, number] = [130, 88];
  /** A lens that is all displacement, with the fold cap out of the way. */
  const lensLook = { scaleX: 14, scaleY: 10, depth: 80, maxSlope: 100 };
  /** A lens that is all light. */
  const glowLook = { glow: 1, glowSpread: 2, depth: 80 };
  const oursAt = (
    look: Partial<GlassSurfaceLook>,
    at: [number, number],
    shape = BODY,
  ): [number, number, number] => {
    const optics = resolveThumbOptics(lookOf(look), shape);
    if (!optics) throw new Error("the look left the lens off");
    const out = new Float64Array(3);
    thumbOpticsAt(optics, at[0] - shape.cx, at[1] - shape.cy, out);
    return [out[0], out[1], out[2]];
  };

  it.each([{}, { appearance: "dark" }, { material: "clear" }, { floating: true }] as const)(
    "is not there for a default look (%o): every pixel is what it is without it",
    (options) => {
      const surface = { look: glassSurfaceLook(options) };
      for (let y = BODY.cy - BODY.hy - 9; y <= BODY.cy + BODY.hy + 22; y += 6.5) {
        for (let x = BODY.cx - BODY.hx - 9; x <= BODY.cx + BODY.hx + 9; x += 6.5) {
          const plain = new Float32Array(4);
          const resolved = new Float32Array(4);
          shadeSurfacePixel(x, y, BODY, surface, 0.5, scene, plain, null);
          shadeSurfacePixel(x, y, BODY, surface, 0.5, scene, resolved);
          expect(Array.from(resolved), `at ${x}, ${y}`).toEqual(Array.from(plain));
        }
      }
    },
  );

  it("moves the read by its own displacement", () => {
    const [dx, dy] = oursAt(lensLook, inside);
    expect(Math.abs(dx)).toBeGreaterThan(0.5);
    expect(Math.abs(dy)).toBeGreaterThan(0.5);
    expectReads(reads(inside, draw(lensLook)), [[inside[0] + dx, inside[1] + dy]]);
  });

  it("adds it to the rim's bend", () => {
    const at = bottom(3);
    const [dx, dy] = oursAt(lensLook, at);
    expect(Math.abs(dy)).toBeGreaterThan(0.5);
    const pull = (20 / 3) * 0.8 ** 2.5;
    expectReads(reads(at, draw({ ...lensLook, pull: 1 / 3 })), [[at[0] + dx, at[1] - pull + dy]]);
    const off: [number, number] = [187, 60];
    const [sx, sy] = oursAt(lensLook, off);
    expect(Math.abs(sy)).toBeGreaterThan(0.2);
    expectReads(reads(off, draw({ ...lensLook, pull: 1 / 3 })), [[off[0] - pull + sx, off[1] + sy]]);
  });

  it("is measured from the surface's centre, wherever the surface is", () => {
    const moved = { ...BODY, cx: 340.5, cy: -75.25 };
    const [dx, dy] = oursAt(lensLook, inside);
    const there: [number, number] = [inside[0] - BODY.cx + moved.cx, inside[1] - BODY.cy + moved.cy];
    expectReads(reads(there, draw(lensLook), moved), [[there[0] + dx, there[1] + dy]]);
  });

  it("takes the colour separation along its bend as well", () => {
    const [dx, dy] = oursAt({ ...lensLook, chroma: 1.5 }, inside);
    expectReads(reads(inside, draw({ ...lensLook, chroma: 1.5 })), [
      [inside[0] + dx * 1.3, inside[1] + dy * 1.3],
      [inside[0] + dx * 1.15, inside[1] + dy * 1.15],
      [inside[0] + dx, inside[1] + dy],
    ]);
  });

  describe("its light", () => {
    it("takes the face towards white where the lens's glow falls", () => {
      const [dx, dy, light] = oursAt(glowLook, inside);
      expect([dx, dy]).toEqual([-0, -0]);
      expect(light).toBeGreaterThan(0.05);
      expect(light).toBeLessThan(0.52);
      expectColor(shade(inside, draw(glowLook), flat(0.2, 0.4, 0.8)), [
        0.2 + 0.8 * light,
        0.4 + 0.6 * light,
        0.8 + 0.2 * light,
        1,
      ]);
    });

    it("and a press's light share what is left to white", () => {
      const [, , light] = oursAt(glowLook, inside);
      const both = light + (1 - light) * 0.5 * 0.3;
      expectColor(shade(inside, draw(glowLook, { light: 0.5 }), flat(0.4)), [
        0.4 + 0.6 * both,
        0.4 + 0.6 * both,
        0.4 + 0.6 * both,
        1,
      ]);
      const whole = light + (1 - light) * 0.3;
      expect(shade(inside, draw(glowLook, { light: 1 }), flat(0.4))[0]).toBeCloseTo(0.4 + 0.6 * whole, 5);
    });

    it("lights along the edge too", () => {
      const at: [number, number] = [150, 128.5];
      const [, , light] = oursAt({ edge: 1 }, at);
      expect(light).toBeGreaterThan(0.1);
      // No shade inside the bottom edge: the scene, lit.
      expectColor(shade(at, draw({ edge: 1 }), flat(0.4)), [
        0.4 + 0.6 * light,
        0.4 + 0.6 * light,
        0.4 + 0.6 * light,
        1,
      ]);
    });
  });

  describe("the lens it is handed", () => {
    const shadeWith = (
      at: [number, number],
      surface: GlassSurfaceDraw,
      optics?: ThumbOptics | null,
    ): number[] => {
      const out = new Float32Array(4);
      if (optics === undefined) shadeSurfacePixel(at[0], at[1], BODY, surface, 1, ramp, out);
      else shadeSurfacePixel(at[0], at[1], BODY, surface, 1, ramp, out, optics);
      return Array.from(out);
    };

    it("is worked out from the look and the shape when none is handed over", () => {
      const surface = draw({ ...lensLook, glow: 0.8 });
      const optics = resolveThumbOptics(surface.look, BODY);
      expect(optics).not.toBeNull();
      for (const at of [inside, bottom(3), [40, 30], right(0.3)] as Array<[number, number]>) {
        expect(shadeWith(at, surface)).toEqual(shadeWith(at, surface, optics));
        expect(shadeWith(at, surface, undefined)).toEqual(shadeWith(at, surface, optics));
      }
      expect(shadeWith(inside, surface)).not.toEqual(shadeWith(inside, draw()));
    });

    it("is left off when null is handed over", () => {
      const surface = draw({ ...lensLook, glow: 0.8 });
      for (const at of [inside, bottom(3), [40, 30]] as Array<[number, number]>) {
        expect(shadeWith(at, surface, null)).toEqual(shadeWith(at, draw()));
      }
    });

    it("is used rather than worked out", () => {
      // A look whose lens is off, drawn with another look's lens.
      const optics = resolveThumbOptics(lookOf(lensLook), BODY);
      expect(shadeWith(inside, draw(), optics)).toEqual(shadeWith(inside, draw(lensLook)));
      expect(shadeWith(inside, draw(), optics)).not.toEqual(shadeWith(inside, draw()));
    });
  });
});

describe("a glass tint over the surface", () => {
  /** Well inside the face, off both axes: no rim, no lighting, no border. */
  const inside: [number, number] = [130, 88];
  const everyPixel = (visit: (x: number, y: number) => void) => {
    for (let y = BODY.cy - BODY.hy - 9; y <= BODY.cy + BODY.hy + 22; y += 6.5) {
      for (let x = BODY.cx - BODY.hx - 9; x <= BODY.cx + BODY.hx + 9; x += 6.5) visit(x, y);
    }
  };

  it.each([{}, { appearance: "dark" }, { material: "clear" }] as const)(
    "without one, a default look (%o) is drawn as it is",
    (options) => {
      const look = glassSurfaceLook(options);
      everyPixel((x, y) => {
        const plain = shade([x, y], { look }, scene, BODY, 0.5);
        expect(shade([x, y], { look, tint: null }, scene, BODY, 0.5), `at ${x}, ${y}`).toEqual(plain);
        expect(shade([x, y], { look, tint: undefined }, scene, BODY, 0.5)).toEqual(plain);
      });
    },
  );

  it("a tint that asks for nothing leaves the surface as it was", () => {
    for (const options of [{}, { appearance: "dark" }, { material: "clear", floating: true }] as const) {
      const look = glassSurfaceLook(options);
      let worst = 0;
      everyPixel((x, y) => {
        const plain = shade([x, y], { look }, scene, BODY, 0.5);
        const tinted = shade([x, y], { look, tint: tintOf() }, scene, BODY, 0.5);
        for (let channel = 0; channel < 4; channel += 1) {
          worst = Math.max(worst, Math.abs(tinted[channel] - plain[channel]));
        }
      });
      expect(worst).toBeLessThan(5e-7);
    }
  });

  it("reads the scene no more often than without one", () => {
    const loud = tintOf({ fill: [1, 0, 0, 0.5], border: [0, 1, 0, 1], glow: [0, 0, 1, 1], saturation: 2 });
    const look = glassSurfaceLook({ material: "clear" });
    for (const at of [inside, bottom(-6), bottom(0.3), right(-0.4), bottom(3)]) {
      expect(reads(at, { look, tint: loud })).toEqual(reads(at, { look }));
    }
  });

  describe("its saturation", () => {
    const seen = (saturation: number, r: number, g: number, b: number) =>
      shade(inside, draw({}, { tint: tintOf({ saturation }) }), flat(r, g, b));

    it("at 0 leaves only the brightness of what is seen", () => {
      // The luma of (0.9, 0.3, 0.1).
      expectColor(seen(0, 0.9, 0.3, 0.1), [0.41312, 0.41312, 0.41312, 1]);
      expectColor(seen(0, 1, 0, 0), [0.2126, 0.2126, 0.2126, 1]);
      expectColor(seen(0, 0, 1, 0), [0.7152, 0.7152, 0.7152, 1]);
      expectColor(seen(0, 0, 0, 1), [0.0722, 0.0722, 0.0722, 1]);
    });

    it("moves each channel away from that brightness, or towards it", () => {
      // The luma of (0.6, 0.4, 0.3) is 0.4353.
      expectColor(seen(2, 0.6, 0.4, 0.3), [0.7647, 0.3647, 0.1647, 1]);
      expectColor(seen(0.5, 0.6, 0.4, 0.3), [0.51765, 0.41765, 0.36765, 1]);
      expectColor(seen(1, 0.6, 0.4, 0.3), [0.6, 0.4, 0.3, 1], 6);
    });

    it("stops at black and at white", () => {
      expect(seen(3, 0.9, 0.3, 0.1)).toEqual([1, expect.closeTo(0.07376, 5), 0, 1]);
      // The luma of (0.1, 0.9, 0.3) is 0.6866: green goes past white, red below black.
      expect(seen(3, 0.1, 0.9, 0.3)).toEqual([0, 1, 0, 1]);
      // The luma of (0.3, 0.1, 0.9) is 0.20028: blue goes past white, green below black.
      expect(seen(3, 0.3, 0.1, 0.9)).toEqual([expect.closeTo(0.49944, 5), 0, 1, 1]);
    });

    it("goes under the fill, on the toned and coloured face", () => {
      const grey = tintOf({ saturation: 0, fill: [1, 0, 0, 0.5] });
      const l = luma(0.9, 0.3, 0.1);
      expectColor(shade(inside, draw({}, { tint: grey }), flat(0.9, 0.3, 0.1)), [
        mixed(l, 1, 0.5),
        mixed(l, 0, 0.5),
        mixed(l, 0, 0.5),
        1,
      ]);
      // A whole colour over the face first: its luma is what is left.
      const coloured = { tintColorR: 1, tintColorG: 0, tintColorB: 0, tintColor: 1 };
      const red = 0.75 + 0.5 * 0.4;
      expectColor(shade(inside, draw(coloured, { tint: tintOf({ saturation: 0 }) }), flat(0.4)), [
        0.2126 * red,
        0.2126 * red,
        0.2126 * red,
        1,
      ]);
    });
  });

  describe("its fill", () => {
    it("is laid over what is seen, by its opacity", () => {
      const tint = tintOf({ fill: [1, 0, 0.5, 0.4] });
      expectColor(shade(inside, draw({}, { tint }), flat(0.5)), [0.7, 0.3, 0.5, 1]);
      expectColor(shade(inside, draw({}, { tint }), flat(0.2, 0.6, 1)), [0.52, 0.36, 0.8, 1]);
    });

    it("at full opacity is all there is to see, and at none is not there", () => {
      const whole = tintOf({ fill: [0.1, 0.5, 0.9, 1] });
      expectColor(shade(inside, draw({}, { tint: whole }), ramp), [0.1, 0.5, 0.9, 1]);
      const none = tintOf({ fill: [0.1, 0.5, 0.9, 0] });
      expectColor(shade(inside, draw({}, { tint: none }), flat(0.3)), [0.3, 0.3, 0.3, 1], 6);
    });

    it("is lit by a press and by the surface's own lighting", () => {
      const whole = tintOf({ fill: [0.4, 0.4, 0.4, 1] });
      expectColor(shade(inside, draw({}, { tint: whole, light: 1 }), ramp), [0.58, 0.58, 0.58, 1]);
      // On the flank the shade falls on it.
      expectColor(shade(right(2), draw({}, { tint: whole }), ramp), [0.3924, 0.3924, 0.3924, 1]);
    });
  });

  describe("its highlight", () => {
    const tint = tintOf({
      glow: [1, 0.8, 0.2, 0.5],
      glowAnchor: [0.3, 0.25],
      glowRadii: [0.4, 0.5],
    });

    it("falls where `thumbGlowAt` says, by the highlight's own opacity", () => {
      let partial = 0;
      for (const at of [inside, [64, 40], [90, 52], [150, 60], [40, 100], [118, 46], [82, 70]] as Array<
        [number, number]
      >) {
        const amount = thumbGlowAt(tint, at[0] - BODY.cx, at[1] - BODY.cy, BODY.hx, BODY.hy) * 0.5;
        if (amount > 0.01 && amount < 0.49) partial += 1;
        expectColor(shade(at, draw({}, { tint }), flat(0.4)), [
          mixed(0.4, 1, amount),
          mixed(0.4, 0.8, amount),
          mixed(0.4, 0.2, amount),
          1,
        ]);
      }
      expect(partial).toBeGreaterThanOrEqual(2);
      // Whole at its anchor: 30% across, 25% down the box.
      expectColor(shade([64, 40], draw({}, { tint }), flat(0.4)), [0.7, 0.6, 0.3, 1]);
      // And none far from it.
      expectColor(shade([150, 100], draw({}, { tint }), flat(0.4)), [0.4, 0.4, 0.4, 1], 6);
    });

    it("is measured from the surface's centre, wherever the surface is", () => {
      const moved = { ...BODY, cx: 412.5, cy: -93.75 };
      for (const [dx, dy] of [
        [-36, -30],
        [-10, -18],
        [18, -24],
      ]) {
        const here = shade([BODY.cx + dx, BODY.cy + dy], draw({}, { tint }), flat(0.4));
        const there = shade([moved.cx + dx, moved.cy + dy], draw({}, { tint }), flat(0.4), moved);
        expectColor(there, here, 6);
      }
    });

    it("goes over the fill", () => {
      const both = tintOf({ fill: [1, 0, 0, 1], glow: [1, 1, 1, 1], glowAnchor: [0.3, 0.25] });
      expectColor(shade([64, 40], draw({}, { tint: both }), flat(0.4)), [1, 1, 1, 1]);
      const half = tintOf({ fill: [1, 0, 0, 1], glow: [0, 0, 1, 0.5], glowAnchor: [0.3, 0.25] });
      expectColor(shade([64, 40], draw({}, { tint: half }), flat(0.4)), [0.5, 0, 0.5, 1]);
    });

    it("with no opacity is not there", () => {
      const none = tintOf({ glow: [1, 1, 1, 0], glowAnchor: [0.3, 0.25] });
      expectColor(shade([64, 40], draw({}, { tint: none }), flat(0.4)), [0.4, 0.4, 0.4, 1], 6);
    });
  });

  describe("its border", () => {
    const green = tintOf({ border: [0, 1, 0, 0.6] });
    const edge = (at: [number, number], tint = green, look: Partial<GlassSurfaceLook> = {}) =>
      shade(at, draw(look, { tint }), flat(0.5), BODY, FINE);

    it("is a band of its colour just inside the edge, by its opacity", () => {
      expectColor(edge(bottom(0.1)), [0.2, 0.8, 0.2, 1]);
      expectColor(edge(bottom(0.1), tintOf({ border: [1, 0, 0.5, 1] })), [1, 0, 0.5, 1]);
      expectColor(edge(bottom(0.1), tintOf({ border: [1, 0, 0.5, 0.25] })), [0.625, 0.375, 0.5, 1]);
      expectColor(edge(bottom(0.1), tintOf({ border: [1, 0, 0.5, 0] })), [0.5, 0.5, 0.5, 1], 6);
    });

    it("thins out in two steps across 1 px", () => {
      // Three nested strokes end 0.173, 0.5 and 0.827 px in.
      const at = (within: number) => edge(bottom(within))[1];
      expect(at(0.16)).toBeCloseTo(0.8, 5);
      expect(at(0.19)).toBeCloseTo(0.5 + (0.5 * 0.6 * 23) / 30, 5);
      expect(at(0.48)).toBeCloseTo(0.5 + (0.5 * 0.6 * 23) / 30, 5);
      expect(at(0.52)).toBeCloseTo(0.5 + (0.5 * 0.6 * 7) / 30, 5);
      expect(at(0.81)).toBeCloseTo(0.5 + (0.5 * 0.6 * 7) / 30, 5);
      expect(at(0.85)).toBeCloseTo(0.5, 5);
      expect(at(3)).toBeCloseTo(0.5, 5);
    });

    it("follows the edge all the way round", () => {
      for (const at of [top(0.1), left(0.1), right(0.1), corner(0.1, 1, 1), corner(0.1, -1, -1)]) {
        const [r, g, b] = edge(at, tintOf({ border: [0, 1, 0, 1] }), { smoothing: 0 });
        expectColor([r, g, b, 1], [0, 1, 0, 1]);
      }
    });

    it("goes over the surface's lighting", () => {
      // The rim's shine takes 0.5 to 0.8 there; the border is laid over that.
      expectColor(edge(bottom(0.1), tintOf(), { shine: 0.3 }), [0.8, 0.8, 0.8, 1]);
      expectColor(edge(bottom(0.1), green, { shine: 0.3 }), [0.32, 0.92, 0.32, 1]);
      expectColor(edge(bottom(0.1), tintOf({ border: [0, 0, 1, 1] }), { shine: 0.3 }), [0, 0, 1, 1]);
    });

    it("keeps its weight in a pixel the glass only partly covers", () => {
      // On the edge itself, on 1 px pixels.
      const band = rimCoverage(0, 1, 1) / 0.5;
      expect(band).toBeGreaterThan(0.5);
      expect(band).toBeLessThan(1);
      const whole = tintOf({ border: [0, 1, 0, 1] });
      expectColor(shade(bottom(0), draw({}, { tint: whole }), flat(0.5)), [
        0.5 * (1 - band) * 0.5,
        mixed(0.5, 1, band) * 0.5,
        0.5 * (1 - band) * 0.5,
        0.5,
      ]);
    });

    it("where next to none of a pixel is glass, counts it as a ten-thousandth", () => {
      const at = bottom(-0.795);
      const d = thumbShapeDistance(BODY, 1, at[0], at[1]);
      expect(coverage(d, 1)).toBeLessThan(1e-4);
      const whole = tintOf({ border: [0, 1, 0, 1] });
      const [r, g, , a] = shade(at, draw({}, { tint: whole }), flat(0.5));
      const band = rimCoverage(-d, 1, 1) / 1e-4;
      expect(band).toBeLessThan(0.5);
      expect(r / a).toBeCloseTo(0.5 * (1 - band), 4);
      expect(g / a).toBeCloseTo(mixed(0.5, 1, band), 4);
    });
  });

  describe("its shadow", () => {
    const hard = { shadow: 0.4, shadowY: 10, shadowBlur: 0 };
    const blue = tintOf({ shadow: [0.2, 0.4, 0.8] });

    it("gives the shadow its colour, at the strength the look has", () => {
      expectColor(shade(bottom(-5), draw(hard, { tint: blue })), [0.08, 0.16, 0.32, 0.4]);
      // Without a tint it is black.
      expectColor(shade(bottom(-5), draw(hard)), [0, 0, 0, 0.4]);
      expectColor(shade(bottom(-5), draw(hard, { tint: tintOf() })), [0, 0, 0, 0.4]);
    });

    it("scales the look's shadow", () => {
      expectColor(
        shade(bottom(-5), draw(hard, { tint: tintOf({ shadow: [0.2, 0.4, 0.8], shadowScale: 0.5 }) })),
        [0.04, 0.08, 0.16, 0.2],
      );
      expectColor(
        shade(bottom(-5), draw(hard, { tint: tintOf({ shadow: [0.2, 0.4, 0.8], shadowScale: 2 }) })),
        [0.16, 0.32, 0.64, 0.8],
      );
      expect(shade(bottom(-5), draw(hard, { tint: tintOf({ shadow: [1, 1, 1], shadowScale: 0 }) }))).toEqual([
        0, 0, 0, 0,
      ]);
      // Held at full strength.
      expectColor(
        shade(bottom(-5), draw(hard, { tint: tintOf({ shadow: [0.2, 0.4, 0.8], shadowScale: 9 }) })),
        [0.2, 0.4, 0.8, 1],
      );
    });

    it("leaves the hairline black, beside it", () => {
      // The hairline takes 0.68 of the pixel beside the flank; the shadow colours the rest.
      const look = { hairline: 0.34, shadow: 0.4, shadowX: 10, shadowBlur: 0 };
      const thrown = 0.32 * 0.4;
      expectColor(shade(right(-0.1), draw(look, { tint: blue }), flat(0.5), BODY, FINE), [
        0.2 * thrown,
        0.4 * thrown,
        0.8 * thrown,
        0.68 + thrown,
      ]);
      // With no shadow the pixel is the hairline's alone.
      expectColor(
        shade(right(-0.1), draw({ hairline: 0.34 }, { tint: blue }), flat(0.5), BODY, FINE),
        [0, 0, 0, 0.68],
      );
    });

    it("shows beside the glass in a pixel the glass only partly covers", () => {
      // On the bottom edge: half glass (0.5 grey), and the shadow over the other half.
      expectColor(shade(bottom(0), draw(hard, { tint: blue })), [
        0.25 + 0.2 * 0.2,
        0.25 + 0.4 * 0.2,
        0.25 + 0.8 * 0.2,
        0.7,
      ]);
    });

    it("is not under glass that covers the whole pixel", () => {
      expect(shade(CENTRE, draw(hard, { tint: blue }))).toEqual([0.5, 0.5, 0.5, 1]);
    });
  });

  it("stays within 0..1 everywhere, whatever the tint", () => {
    const loud = tintOf({
      fill: [1, 0.2, 0, 0.7],
      saturation: 3,
      border: [1, 1, 1, 1],
      glow: [1, 1, 1, 1],
      shadow: [1, 0.5, 0],
      shadowScale: 3,
    });
    const wrong: string[] = [];
    for (const options of [{}, { appearance: "dark", floating: true }] as const) {
      const look = glassSurfaceLook(options);
      everyPixel((x, y) => {
        const [r, g, b, a] = shade([x, y], { look, tint: loud, light: 1 }, scene, BODY, 0.5);
        const inRange = [r, g, b, a].every((channel) => channel >= 0 && channel <= 1 + 1e-6);
        if (!inRange || Math.max(r, g, b) > a + 1e-6) wrong.push(`at ${x}, ${y}: ${[r, g, b, a]}`);
      });
    }
    expect(wrong).toEqual([]);
  });

  it("does not change the tint", () => {
    const tint = tintOf({
      fill: [1, 0.2, 0, 0.7],
      saturation: 2,
      border: [1, 1, 1, 1],
      glow: [1, 1, 1, 1],
      shadow: [1, 0.5, 0],
    });
    const before = JSON.stringify(tint);
    everyPixel((x, y) => shade([x, y], { look: glassSurfaceLook(), tint }, scene));
    expect(JSON.stringify(tint)).toBe(before);
  });
});

describe("whatever it is given", () => {
  const looks: Array<[string, GlassSurfaceDraw]> = [
    ["regular light glass", { look: glassSurfaceLook() }],
    ["regular dark glass", { look: glassSurfaceLook({ appearance: "dark" }) }],
    ["clear light glass", { look: glassSurfaceLook({ material: "clear" }) }],
    [
      "floating clear dark glass",
      { look: glassSurfaceLook({ material: "clear", appearance: "dark", floating: true }) },
    ],
    ["pressed, half-opaque glass", { look: glassSurfaceLook(), alpha: 0.5, light: 1 }],
    [
      "glass with every setting turned up",
      {
        look: {
          ...glassSurfaceLook({ floating: true }),
          dim: 0.3,
          tintColorR: 0.2,
          tintColorG: 0.9,
          tintColor: 0.6,
          dispersion: 0.6,
          shine: 0.9,
          sheen: 0.9,
          hairline: 2,
          shadow: 1,
          shadowSpread: 4,
          scaleX: 30,
          scaleY: -20,
          chroma: 4,
          glow: 2,
          edge: 2,
        },
        light: 0.7,
      },
    ],
  ];
  const shapes: Array<[string, ThumbShape]> = [
    ["a panel", BODY],
    ["a pill", { cx: 100, cy: 70, hx: 60, hy: 22, radius: 22 }],
    ["a small button", { cx: 100, cy: 70, hx: 14, hy: 9, radius: 4 }],
  ];

  it.each(looks)("%s is premultiplied colour within 0..1 at every pixel", (_name, surface) => {
    const wrong: string[] = [];
    let pixels = 0;
    for (const [name, shape] of shapes) {
      for (const pixel of [1, 0.5]) {
        for (let y = shape.cy - shape.hy - 20; y <= shape.cy + shape.hy + 40; y += 3.7) {
          for (let x = shape.cx - shape.hx - 20; x <= shape.cx + shape.hx + 20; x += 3.3) {
            const [r, g, b, a] = shade([x, y], surface, scene, shape, pixel);
            const inRange = [r, g, b, a].every((channel) => channel >= 0 && channel <= 1 + 1e-6);
            if (!inRange || Math.max(r, g, b) > a + 1e-6)
              wrong.push(`${name} at ${x}, ${y}: ${[r, g, b, a]}`);
            pixels += 1;
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(pixels).toBeGreaterThan(5000);
  });

  it.each(looks.slice(0, 5))(
    "%s is the same on the left and the right of a symmetric scene",
    (_name, surface) => {
      const mirrored: ThumbSceneSampler = (x, y, out) => {
        out[0] = 0.5 + 0.4 * Math.cos((x - BODY.cx) / 13);
        out[1] = 0.5 + 0.4 * Math.sin(y / 9);
        out[2] = 0.3;
      };
      let worst = 0;
      let drawn = 0;
      for (let y = BODY.cy - BODY.hy - 12; y <= BODY.cy + BODY.hy + 30; y += 4.3) {
        for (let dx = 0.5; dx <= BODY.hx + 12; dx += 4.1) {
          const a = shade([BODY.cx + dx, y], surface, mirrored);
          const b = shade([BODY.cx - dx, y], surface, mirrored);
          for (let channel = 0; channel < 4; channel += 1) {
            worst = Math.max(worst, Math.abs(a[channel] - b[channel]));
          }
          if (a[3] > 0) drawn += 1;
        }
      }
      expect(worst).toBeLessThan(5e-7);
      expect(drawn).toBeGreaterThan(400);
    },
  );

  it("draws shapes too small to have a face without a NaN", () => {
    const look = glassSurfaceLook({ material: "clear" });
    for (const shape of [
      { cx: 5, cy: 5, hx: 0.5, hy: 0.5, radius: 0.5 },
      { cx: 5, cy: 5, hx: 0, hy: 0, radius: 0 },
      { cx: 5, cy: 5, hx: 3, hy: 0.2, radius: 9 },
    ]) {
      for (let y = 0; y <= 10; y += 0.7) {
        for (let x = 0; x <= 10; x += 0.7) {
          const out = shade([x, y], { look }, scene, shape);
          for (const channel of out) expect(Number.isFinite(channel)).toBe(true);
        }
      }
    }
  });

  it("does not change the surface, the look or the shape", () => {
    const look = Object.freeze({ ...glassSurfaceLook({ floating: true }), scaleX: 12, chroma: 1 });
    const surface = Object.freeze({ look, alpha: 0.8, light: 0.4 });
    const shape = Object.freeze({ ...BODY });
    for (const at of [CENTRE, bottom(0), bottom(3), right(-0.4), bottom(-12), [400, 400]] as Array<
      [number, number]
    >) {
      expect(() => shade(at, surface, scene, shape)).not.toThrow();
    }
  });
});

describe("against the reference shader's path for one body", () => {
  type Rgb = [number, number, number];
  const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);
  const dot = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

  // glass.frag.glsl, written out again from the shader: face, tinted, finish, rimPull, hairline,
  // bodyColor and groundAt(p, true, 0, 0) for a lone body. `uPixel` is `pixel`; the uniforms are
  // the look's numbers. The frost is the sampler, and the hairline weighs it (see look.ts).
  const face = (seen: Rgb, look: GlassSurfaceLook): Rgb => {
    if (look.lift === 0) return seen;
    const l = dot(seen);
    const tl = look.lift + l * (look.gain - look.curve * l);
    const chroma = Math.max(seen[0], seen[1], seen[2]) - Math.min(seen[0], seen[1], seen[2]);
    const saturation = look.saturation * (1 - 0.38 * smoothstep(0.12, 0.72, chroma));
    return seen.map((c) => clamp(tl + (c - l) * saturation, 0, 1)) as Rgb;
  };
  const tinted = (seen: Rgb, tint: [number, number, number, number]): Rgb => {
    const l = dot(seen);
    return seen.map((c, i) => mixed(c, clamp(tint[i] * (0.75 + 0.5 * l), 0, 1), tint[3])) as Rgb;
  };
  const finish = (seen: Rgb, ny: number, d: number, look: GlassSurfaceLook, pixel: number): Rgb => {
    if (!(d > -18)) return seen;
    const within = Math.max(-d, 0);
    const facing = -ny;
    const alignment = Math.abs(facing);
    const shine = alignment * alignment * alignment;
    const flank = 1 - alignment;
    const bump = smoothstep(0, 7, within) * (1 - smoothstep(7, 18, within));
    const flankBand = 1 - smoothstep(5, 17, within);
    const keep = 1 - (0.019 * Math.max(facing, 0) * bump + 0.019 * flank * flankBand);
    const bevel = rimCoverage(-d, 0.85 * 1.2, pixel) / Math.max(coverage(d, pixel), 1e-4);
    const gleam = look.shine * shine * bevel;
    const carried = 1 - clamp(within / 6, 0, 1);
    const sheen = look.sheen * shine * carried;
    return seen.map((c) => {
      const shaded = c * keep;
      return Math.min(shaded + (1 - shaded) * sheen + gleam, 1);
    }) as Rgb;
  };
  const reference = (
    px: number,
    py: number,
    shape: ThumbShape,
    surface: GlassSurfaceDraw,
    pixel: number,
    sample: ThumbSceneSampler,
  ): number[] => {
    const look = surface.look;
    const alpha = surface.alpha ?? 1;
    const read = (x: number, y: number): Rgb => {
      const out = new Float32Array(3);
      sample(x, y, out);
      return [out[0], out[1], out[2]];
    };
    const f = field();
    let cover = 0;
    let dark = 0;
    const outX = Math.abs(px - shape.cx) - shape.hx;
    const outY = Math.abs(py - shape.cy) - shape.hy;
    const outsideLone = Math.max(outX, outY) > look.hairlineWidth + 2 * pixel + 0.0625;
    if (!outsideLone) {
      thumbShapeDistance(shape, look.smoothing, px, py, f, look.bezel);
      cover = (1 - smoothstep(-0.8 * pixel, 0.8 * pixel, f.d)) * alpha;
      const band = rimCoverage(f.d, look.hairlineWidth, pixel);
      if (band > 0) {
        const flank = 1 - Math.abs(f.ny);
        const strength = look.hairline * mixed(look.hairlineCap, 1, flank);
        dark = band * Math.min(strength / Math.max(dot(read(px, py)), 0.35), 0.9) * alpha;
      }
    }
    if (look.shadow > 0 && cover < 1) {
      const castDistance =
        thumbShapeDistance(shape, look.smoothing, px - look.shadowX, py - look.shadowY) - look.shadowSpread;
      const sigma = look.shadowBlur / 2;
      const shade = sigma > 0 ? 1 - gaussianEdge(castDistance / sigma) : coverage(castDistance, pixel);
      dark += (1 - cover - dark) * look.shadow * shade * alpha;
    }
    let body: Rgb = [0, 0, 0];
    if (cover > 0) {
      const within = Math.max(-f.d, 0);
      const radius = Math.max(Math.min(f.r, Math.min(shape.hx, shape.hy)), 1);
      const band = clamp(look.bezel, 1, radius);
      const depth = clamp(within / band, 0, 1);
      const pull = depth < 1 ? radius * look.pull * Math.pow(1 - depth, look.falloff) : 0;
      const spread = (look.dispersion * pull) / Math.max(radius * look.pull, 1e-3);
      const shift = [-f.nx * pull, -f.ny * pull];
      const at = (scale: number): Rgb => read(px + shift[0] * scale, py + shift[1] * scale);
      let seen: Rgb = spread <= 1e-3 ? at(1) : [at(1 - spread)[0], at(1)[1], at(1 + spread)[2]];
      seen = face(seen.map((c) => c * (1 - look.dim)) as Rgb, look);
      if (look.tintColor > 0) {
        seen = tinted(seen, [look.tintColorR, look.tintColorG, look.tintColorB, look.tintColor]);
      }
      const light = (surface.light ?? 0) * look.pressLight;
      seen = seen.map((c) => c + (1 - c) * light) as Rgb;
      body = finish(seen, f.ny, f.d, look, pixel);
    }
    return [body[0] * cover, body[1] * cover, body[2] * cover, cover + dark];
  };

  const surfaces: Array<[string, GlassSurfaceDraw]> = [
    ["regular light glass", { look: glassSurfaceLook({ width: 180, height: 120 }) }],
    ["regular dark glass", { look: glassSurfaceLook({ appearance: "dark", width: 100, height: 100 }) }],
    ["clear light glass", { look: glassSurfaceLook({ material: "clear" }) }],
    ["clear dark glass", { look: glassSurfaceLook({ material: "clear", appearance: "dark" }) }],
    ["floating regular glass", { look: glassSurfaceLook({ floating: true }) }],
    [
      "floating clear dark glass",
      { look: glassSurfaceLook({ material: "clear", appearance: "dark", floating: true }) },
    ],
    ["clearer glass", { look: glassSurfaceLook({ tintAmount: 0 }) }],
    ["more tinted dark glass", { look: glassSurfaceLook({ appearance: "dark", tintAmount: 1 }) }],
    ["pressed glass", { look: glassSurfaceLook(), light: 1 }],
    [
      "pressed dark glass, fading in",
      { look: glassSurfaceLook({ appearance: "dark" }), light: 0.6, alpha: 0.4 },
    ],
    [
      "dimmed, coloured clear glass",
      {
        look: {
          ...glassSurfaceLook({ material: "clear", shadowLift: 0.5 }),
          dim: 0.25,
          tintColorR: 0.9,
          tintColorG: 0.3,
          tintColorB: 0.1,
          tintColor: 0.4,
        },
      },
    ],
    [
      "glass with a hard, offset shadow and circular corners",
      {
        look: {
          ...glassSurfaceLook(),
          smoothing: 0,
          shadow: 0.5,
          shadowX: -4,
          shadowBlur: 0,
          shadowSpread: 2,
        },
      },
    ],
  ];
  const shapes: ThumbShape[] = [
    BODY,
    { cx: 100, cy: 70, hx: 60, hy: 22, radius: 22 },
    { cx: 100, cy: 70, hx: 30, hy: 30, radius: 8 },
  ];

  it.each(surfaces)("%s is the reference's pixel, everywhere", (_name, surface) => {
    let worst = 0;
    let where = "";
    let glass = 0;
    let around = 0;
    for (const shape of shapes) {
      for (const pixel of [1, 0.5]) {
        for (let y = shape.cy - shape.hy - 30; y <= shape.cy + shape.hy + 50; y += 3.1) {
          for (let x = shape.cx - shape.hx - 30; x <= shape.cx + shape.hx + 30; x += 2.9) {
            const got = shade([x, y], surface, scene, shape, pixel);
            const want = reference(x, y, shape, surface, pixel, scene);
            for (let channel = 0; channel < 4; channel += 1) {
              const off = Math.abs(got[channel] - want[channel]);
              if (!(off <= worst)) {
                worst = off;
                where = `${x}, ${y} on pixels of ${pixel}, channel ${channel}`;
              }
            }
            if (want[3] >= 0.999 * (surface.alpha ?? 1)) glass += 1;
            else if (want[3] > 0.001) around += 1;
          }
        }
      }
    }
    expect(worst, where).toBeLessThan(2e-6);
    // The sweep has seen the face and what is around it.
    expect(glass).toBeGreaterThan(1000);
    expect(around).toBeGreaterThan(200);
  });
});
