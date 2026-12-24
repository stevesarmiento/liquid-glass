import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LENS_PARAMS, normalizeLensParams } from "../engine/defaults";
import * as mapSlope from "../engine/map-slope";
import { clampLensScales } from "../engine/map-slope";
import { computeDomeConstants, generateDisplacementMap, roundedRectSdf } from "../engine/ts-engine";
import type { LensParams } from "../engine/types";
import { glassThumbLook, type GlassThumbLook } from "./look";
import {
  THUMB_CHROMA_GREEN,
  THUMB_CHROMA_RED,
  THUMB_OPTICS_LIGHT,
  resetThumbOpticsForTests,
  resolveThumbOptics,
  thumbBlur,
  thumbChroma,
  thumbOpticsAt,
  thumbOpticsField,
  thumbOpticsSlope,
  type ThumbOptics,
  type ThumbOpticsBox,
} from "./optics";

afterEach(() => {
  resetThumbOpticsForTests();
  vi.restoreAllMocks();
});

/** The lifted lens of a slider, 58 x 38, and of a switch, 50 x 33: both pills. */
const SLIDER: ThumbOpticsBox = { hx: 29, hy: 19, radius: 19 };
const SWITCH: ThumbOpticsBox = { hx: 25, hy: 16.5, radius: 16.5 };
/** A box with straight edges all round. */
const BOX: ThumbOpticsBox = { hx: 40, hy: 20, radius: 8 };

const lookWith = (overrides: Partial<GlassThumbLook> = {}): GlassThumbLook => ({
  ...glassThumbLook("slider"),
  ...overrides,
});

/** The lens of a look that has it on, or a failed test. */
function opticsOf(overrides: Partial<GlassThumbLook>, box: ThumbOpticsBox = SLIDER): ThumbOptics {
  const optics = resolveThumbOptics(lookWith(overrides), box);
  if (!optics) throw new Error("the look left the lens off");
  return optics;
}

/** The same lens as the engine takes it, for a map of `mapSize` texels a side. */
function lensParams(look: GlassThumbLook, box: ThumbOpticsBox, mapSize: number): LensParams {
  return normalizeLensParams({
    width: 2 * box.hx,
    height: 2 * box.hy,
    radius: box.radius,
    scaleX: look.scaleX,
    scaleY: look.scaleY,
    chroma: look.chroma,
    depth: look.depth,
    dome: look.dome,
    splay: look.splay,
    glow: look.glow,
    edge: look.edge,
    glowSpread: look.glowSpread,
    glowExponent: look.glowExponent,
    edgeExponent: look.edgeExponent,
    specularRotation: look.specularRotation,
    maxSlope: look.maxSlope,
    blur: 0,
    mapSize,
  });
}

const at = (optics: ThumbOptics, x: number, y: number): [number, number, number] => {
  const out = new Float64Array(3);
  thumbOpticsAt(optics, x, y, out);
  return [out[0], out[1], out[2]];
};

const fieldAt = (optics: ThumbOptics, x: number, y: number): [number, number, number, number] => {
  const out = new Float64Array(4);
  thumbOpticsField(optics, x, y, out);
  return [out[0], out[1], out[2], out[3]];
};

describe("resolveThumbOptics", () => {
  it.each([
    ["switch", "light"],
    ["switch", "dark"],
    ["slider", "light"],
    ["slider", "dark"],
  ] as const)("leaves the lens off for the default %s look on a %s surface", (kind, appearance) => {
    expect(resolveThumbOptics(glassThumbLook(kind, appearance), SLIDER)).toBeNull();
  });

  it.each([
    ["chroma", { chroma: 1 }],
    ["a blur", { blur: 6 }],
    ["a depth", { depth: 4 }],
    ["a dome", { dome: 12 }],
    ["a splay", { splay: 0.2 }],
    ["a fold cap", { maxSlope: 9 }],
  ])("is still off with %s alone: none of them moves or lights anything by itself", (_name, overrides) => {
    expect(resolveThumbOptics(lookWith(overrides), SLIDER)).toBeNull();
  });

  it.each([
    ["a displacement along x", { scaleX: 6 }],
    ["one along y", { scaleY: 6 }],
    ["an outward one", { scaleX: -6 }],
    ["a glow", { glow: 0.3 }],
    ["an edge", { edge: 0.3 }],
  ])("is on with %s", (_name, overrides) => {
    expect(resolveThumbOptics(lookWith(overrides), SLIDER)).not.toBeNull();
  });

  it("is off for a look that holds something that is not a number, and for a box with no size", () => {
    expect(resolveThumbOptics(lookWith({ scaleX: 6, depth: Number.NaN }), SLIDER)).toBeNull();
    expect(resolveThumbOptics(lookWith({ scaleX: Number.POSITIVE_INFINITY }), SLIDER)).toBeNull();
    expect(resolveThumbOptics(lookWith({ scaleX: 6 }), { hx: 0, hy: 19, radius: 0 })).toBeNull();
    expect(resolveThumbOptics(lookWith({ scaleX: 6 }), { hx: 29, hy: 0, radius: 0 })).toBeNull();
    expect(resolveThumbOptics(lookWith({ scaleX: 6 }), { hx: -4, hy: 19, radius: 0 })).toBeNull();
  });

  it("takes the box as it is, with a corner radius no larger than half its short side and no less than 0", () => {
    expect(opticsOf({ scaleX: 6 }, { hx: 29, hy: 19, radius: 400 })).toMatchObject({
      halfW: 29,
      halfH: 19,
      radius: 19,
    });
    expect(opticsOf({ scaleX: 6 }, { hx: 10, hy: 19, radius: 400 }).radius).toBe(10);
    expect(opticsOf({ scaleX: 6 }, { hx: 29, hy: 19, radius: -3 }).radius).toBe(0);
    expect(opticsOf({ scaleX: 6 }, BOX).radius).toBe(8);
  });

  it("keeps every number inside the range LensParams gives it", () => {
    const wild = opticsOf({
      scaleX: 9000,
      scaleY: -9000,
      glow: 99,
      edge: -2,
      depth: 500,
      splay: 7,
      glowSpread: 0,
      glowExponent: 0,
      edgeExponent: 99,
      maxSlope: 1e9,
    });
    // The fold cap is out of the way (100 is its own limit): the displacement is the range's end.
    expect(wild.scaleX).toBeLessThanOrEqual(512);
    expect(wild.scaleY).toBeGreaterThanOrEqual(-512);
    expect(wild.glow).toBe(4);
    expect(wild.edge).toBe(0);
    // No deeper than the lens's short side.
    expect(wild.depth).toBe(38);
    expect(wild.splay).toBe(1);
    expect(wild.glowThreshold).toBeCloseTo(0.95 * Math.SQRT2, 12);
    expect(wild.glowRange).toBeCloseTo(0.05 * Math.SQRT2, 12);
    expect(wild.glowExponent).toBe(0.1);
    expect(wild.edgeExponent).toBe(8);

    const low = opticsOf({ scaleX: 6, depth: -5, splay: -1, glowSpread: 50 });
    expect(low.depth).toBe(0);
    expect(low.splay).toBe(0.001);
    expect(low.glowRange).toBeCloseTo(2 * Math.SQRT2, 12);
  });

  it("points the light where the rotation says, in degrees", () => {
    const quarter = opticsOf({ glow: 1, specularRotation: 90 });
    expect(quarter.lightX).toBeCloseTo(0, 12);
    expect(quarter.lightY).toBeCloseTo(1, 12);
    const diagonal = opticsOf({ glow: 1 });
    expect(diagonal.lightX).toBeCloseTo(Math.SQRT1_2, 12);
    expect(diagonal.lightY).toBeCloseTo(Math.SQRT1_2, 12);
    // No further round than a full turn either way.
    const far = opticsOf({ glow: 1, specularRotation: 5000 });
    expect(far.lightX).toBeCloseTo(Math.cos(2 * Math.PI), 12);
    expect(far.lightY).toBeCloseTo(Math.sin(2 * Math.PI), 12);
  });

  it("has no dome at 0, and the engine's dome over this box otherwise", () => {
    const flat = opticsOf({ scaleX: 6 });
    expect([flat.domeRx, flat.domeRy, flat.domeScaleX, flat.domeScaleY]).toEqual([0, 0, 0, 0]);

    const domed = opticsOf({ scaleX: 6, dome: 9 });
    // A dome 9 px high over a half width of 29: the circle through its top and its two ends.
    expect(domed.domeRx).toBeCloseTo((29 * 29 + 81) / 18, 9);
    expect(domed.domeRy).toBeCloseTo((19 * 19 + 81) / 18, 9);
    const engine = computeDomeConstants(9, 29, 19);
    expect([domed.domeScaleX, domed.domeScaleY]).toEqual([engine.scaleX, engine.scaleY]);
    expect(domed.domeScaleX).toBeGreaterThan(0);
    expect(domed.domeScaleY).toBeGreaterThan(0);
    // Its slope is what the lens bends by: steeper towards the edge.
    expect(fieldAt(domed, 28, 0)[0] / 28).toBeGreaterThan(fieldAt(domed, 20, 0)[0] / 20);
  });

  it("holds a dome too tall for the box to what the engine makes of it", () => {
    const tall = opticsOf({ scaleX: 6, dome: 500 });
    const engine = computeDomeConstants(500, 29, 19);
    expect([tall.domeRx, tall.domeRy]).toEqual([engine.rx, engine.ry]);
    // No taller than a hair under half the short side.
    expect(tall.domeRy).toBeCloseTo((19 * 19 + 18 * 18) / 36, 9);
  });

  it("remembers its answer: the same look over the same box is worked out once", () => {
    const scan = vi.spyOn(mapSlope, "clampScalesForMap");
    const look = lookWith({ scaleX: 6 });
    const first = resolveThumbOptics(look, SLIDER);
    expect(resolveThumbOptics({ ...look }, { ...SLIDER })).toBe(first);
    expect(scan).toHaveBeenCalledTimes(1);

    // Any number of the lens, or of the box, is a new answer.
    expect(resolveThumbOptics({ ...look, depth: 11 }, SLIDER)).not.toBe(first);
    expect(resolveThumbOptics(look, { ...SLIDER, hx: 30 })).not.toBe(first);
    expect(resolveThumbOptics(look, { ...SLIDER, hy: 18 })).not.toBe(first);
    expect(resolveThumbOptics(look, { ...SLIDER, radius: 4 })).not.toBe(first);
    expect(scan).toHaveBeenCalledTimes(5);

    // A look that leaves it off is remembered as well.
    expect(resolveThumbOptics(lookWith(), SLIDER)).toBeNull();
    expect(resolveThumbOptics(lookWith(), SLIDER)).toBeNull();
  });

  it.each([
    "scaleX",
    "scaleY",
    "chroma",
    "glow",
    "edge",
    "depth",
    "dome",
    "splay",
    "glowSpread",
    "glowExponent",
    "edgeExponent",
    "specularRotation",
    "maxSlope",
  ] as const)("works a new answer out when the look's %s changes", (key) => {
    const look = lookWith({ scaleX: 6, scaleY: 5, glow: 0.3, edge: 0.3, dome: 4, chroma: 0.2, splay: 0.5 });
    const first = resolveThumbOptics(look, SLIDER);
    expect(resolveThumbOptics({ ...look, [key]: look[key] + 0.03125 }, SLIDER)).not.toBe(first);
    expect(resolveThumbOptics({ ...look }, SLIDER)).toBe(first);
  });

  it("forgets its oldest answers rather than keeping every size a lifting thumb passes through", () => {
    const look = lookWith({ scaleX: 6 });
    const first = resolveThumbOptics(look, SLIDER);
    for (let grow = 1; grow <= 16; grow += 1) resolveThumbOptics(look, { ...SLIDER, hx: 29 + grow });
    expect(resolveThumbOptics(look, SLIDER)).not.toBe(first);
    // The newest are still there.
    const recent = resolveThumbOptics(look, { ...SLIDER, hx: 45 });
    expect(resolveThumbOptics(look, { ...SLIDER, hx: 45 })).toBe(recent);
  });
});

describe("thumbChroma and thumbBlur", () => {
  it("are 0 for the default looks", () => {
    expect(thumbChroma(glassThumbLook("switch"))).toBe(0);
    expect(thumbBlur(glassThumbLook("switch"))).toBe(0);
  });

  it("stay inside the ranges LensParams gives chroma and blur", () => {
    expect(thumbChroma({ chroma: 0.6 })).toBe(0.6);
    expect(thumbChroma({ chroma: -1 })).toBe(0);
    expect(thumbChroma({ chroma: 99 })).toBe(8);
    expect(thumbBlur({ blur: 3.5 })).toBe(3.5);
    expect(thumbBlur({ blur: -1 })).toBe(0);
    expect(thumbBlur({ blur: 9999 })).toBe(128);
  });

  it("are 0 for anything that is not a number", () => {
    expect(thumbChroma({ chroma: Number.NaN })).toBe(0);
    expect(thumbChroma({ chroma: Number.POSITIVE_INFINITY })).toBe(0);
    expect(thumbBlur({ blur: Number.NaN })).toBe(0);
    expect(thumbBlur({ blur: Number.NEGATIVE_INFINITY })).toBe(0);
  });

  it("split red twice as far as green", () => {
    expect(THUMB_CHROMA_RED).toBe(0.2);
    expect(THUMB_CHROMA_GREEN).toBe(0.1);
  });
});

/** Looks that have the lens on, in the shapes a thumb is drawn in. */
const LENSES: Array<[string, Partial<GlassThumbLook>, ThumbOpticsBox]> = [
  ["a plain ramp on a slider", { scaleX: 14, scaleY: 10 }, SLIDER],
  ["a shallow, splayed one on a switch", { scaleX: 14, scaleY: 10, depth: 4, splay: 0.3 }, SWITCH],
  ["a dome with a glow and an edge", { scaleX: -12, scaleY: 8, dome: 9, glow: 0.7, edge: 0.6 }, SLIDER],
  ["a deep one on a box", { scaleX: 20, scaleY: 20, depth: 30, dome: 14, splay: 0.55, glow: 1 }, BOX],
  [
    "a light turned to -80 degrees",
    { glow: 0.75, edge: 0.78, glowSpread: 0.05, specularRotation: -80 },
    SWITCH,
  ],
  ["no depth at all", { scaleX: 14, scaleY: 10, depth: 0, edge: 1 }, SLIDER],
];

describe("thumbOpticsField, against the map the engine generates for the same lens", () => {
  it.each(LENSES)("%s", (_name, overrides, box) => {
    const look = lookWith(overrides);
    const optics = opticsOf(overrides, box);
    const size = 96;
    const map = generateDisplacementMap(lensParams(look, box, size));
    let inside = 0;
    let worst = 0;
    let worstLight = 0;
    for (let py = 0; py < size; py += 1) {
      const y = ((py + 0.5) / size) * (2 * box.hy) - box.hy;
      for (let px = 0; px < size; px += 1) {
        const x = ((px + 0.5) / size) * (2 * box.hx) - box.hx;
        const [fx, fy, light, isInside] = fieldAt(optics, x, y);
        const index = (py * size + px) * 4;
        const mapInside = roundedRectSdf(x, y, box.hx, box.hy, Math.min(box.radius, box.hx, box.hy)) < 0;
        expect(isInside === 1, `inside at ${px}, ${py}`).toBe(mapInside);
        if (!mapInside) {
          expect([fx, fy, light]).toEqual([0, 0, 0]);
          continue;
        }
        inside += 1;
        // The map holds 0.5 - 0.5 * field in a byte, and 128 + 127 * light.
        worst = Math.max(
          worst,
          Math.abs((0.5 - 0.5 * fx) * 255 - map.rgba[index]),
          Math.abs((0.5 - 0.5 * fy) * 255 - map.rgba[index + 1]),
        );
        worstLight = Math.max(worstLight, Math.abs(128 + 127 * light - map.rgba[index + 2]));
      }
    }
    expect(inside).toBeGreaterThan(size * size * 0.5);
    // Half a byte of rounding, and nothing more.
    expect(worst).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(worstLight).toBeLessThanOrEqual(0.5 + 1e-6);
  });
});

describe("thumbOpticsField", () => {
  it("is nothing outside the lens, and on its very edge", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, glow: 1, edge: 1 });
    expect(fieldAt(optics, 40, 0)).toEqual([0, 0, 0, 0]);
    expect(fieldAt(optics, 0, -25)).toEqual([0, 0, 0, 0]);
    expect(fieldAt(optics, 29, 0)).toEqual([0, 0, 0, 0]);
    // The corner of the box lies outside the pill.
    expect(fieldAt(optics, 27, 17)).toEqual([0, 0, 0, 0]);
    expect(fieldAt(optics, 0, 0)[3]).toBe(1);
  });

  it("is nothing at the centre and points outward everywhere else, mirrored about both axes", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, depth: 30 });
    const [cx, cy] = fieldAt(optics, 0, 0);
    expect(Math.abs(cx)).toBe(0);
    expect(Math.abs(cy)).toBe(0);
    const [fx, fy] = fieldAt(optics, 12, 7);
    expect(fx).toBeGreaterThan(0);
    expect(fy).toBeGreaterThan(0);
    expect(fieldAt(optics, -12, 7).slice(0, 2)).toEqual([-fx, fy]);
    expect(fieldAt(optics, 12, -7).slice(0, 2)).toEqual([fx, -fy]);
    expect(fieldAt(optics, -12, -7).slice(0, 2)).toEqual([-fx, -fy]);
  });

  it("falls away from the edge inward, over the depth", () => {
    const shallow = opticsOf({ scaleX: 14, depth: 3 }, BOX);
    const deep = opticsOf({ scaleX: 14, depth: 18 }, BOX);
    // Along the middle of a box, near its right edge and 12 px in.
    const near = fieldAt(shallow, 39, 0)[0];
    const far = fieldAt(shallow, 28, 0)[0];
    expect(near).toBeGreaterThan(0.4);
    expect(far).toBeLessThan(0.01);
    expect(fieldAt(deep, 28, 0)[0]).toBeGreaterThan(far * 10);
    // Half of the full bend where the inner box's edge is: depth px in.
    expect(fieldAt(shallow, 37, 0)[0]).toBeCloseTo(0.5 * (37 / 40), 9);
  });

  it("with no depth has no displacement inside at all", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, depth: 0 });
    for (const [x, y] of [
      [0, 0],
      [20, 5],
      [28.5, 0],
      [-10, -18],
    ]) {
      const [fx, fy] = fieldAt(optics, x, y);
      // (The falloff is held a hair above 0, where single precision ends.)
      expect(Math.abs(fx)).toBeLessThan(1e-8);
      expect(Math.abs(fy)).toBeLessThan(1e-8);
    }
  });

  it("without a dome rises in a straight line from the centre; with one, slowly at first", () => {
    const flat = opticsOf({ scaleX: 14, depth: 80 }, BOX);
    const domed = opticsOf({ scaleX: 14, depth: 80, dome: 19 }, BOX);
    // Deep enough that the falloff is the same for both: compare the two at the same points.
    const ratio = (optics: ThumbOptics, x: number): number =>
      fieldAt(optics, x, 0)[0] / fieldAt(optics, 39.9, 0)[0];
    const straight = ratio(flat, 10);
    const curved = ratio(domed, 10);
    expect(curved).toBeLessThan(straight * 0.8);
  });

  it("with a splay below 1 turns the bend to face the nearer edge, and keeps its length", () => {
    const straight = opticsOf({ scaleX: 14, scaleY: 10, depth: 80, splay: 1 }, BOX);
    const splayed = opticsOf({ scaleX: 14, scaleY: 10, depth: 80, splay: 0.1 }, BOX);
    // Close to the right edge, well away from the top and bottom ones.
    const [sx, sy] = fieldAt(straight, 38, 6);
    const [tx, ty] = fieldAt(splayed, 38, 6);
    expect(Math.hypot(tx, ty)).toBeCloseTo(Math.hypot(sx, sy), 9);
    // More of it along x, less along y.
    expect(tx).toBeGreaterThan(sx);
    expect(ty).toBeLessThan(sy * 0.5);
    // Further from both edges than half the short side, the splay changes nothing.
    expect(fieldAt(splayed, 2, 0).slice(0, 2)).toEqual(fieldAt(straight, 2, 0).slice(0, 2));
    expect(fieldAt(splayed, 2, 1).slice(0, 2)).not.toEqual(fieldAt(straight, 2, 1).slice(0, 2));
  });

  it("takes a splay of 0.999 and up as none", () => {
    const one = opticsOf({ scaleX: 14, depth: 80, splay: 1 }, BOX);
    const nearly = opticsOf({ scaleX: 14, depth: 80, splay: 0.9995 }, BOX);
    expect(fieldAt(nearly, 38, 6)).toEqual(fieldAt(one, 38, 6));
    const less = opticsOf({ scaleX: 14, depth: 80, splay: 0.99 }, BOX);
    expect(fieldAt(less, 38, 6)).not.toEqual(fieldAt(one, 38, 6));
  });

  it("lights the edge along the light's axis, strongest on the very rim", () => {
    const optics = opticsOf({ edge: 1, specularRotation: 0 }, BOX);
    // The light lies along x: the right and left edges catch it, the top one does not.
    const rim = fieldAt(optics, 39.9, 0)[2];
    expect(rim).toBeGreaterThan(0.9);
    expect(fieldAt(optics, -39.9, 0)[2]).toBeCloseTo(rim, 9);
    expect(fieldAt(optics, 0, -19.9)[2]).toBeLessThan(1e-9);
    // Three px in, the edge light is gone.
    expect(fieldAt(optics, 38.5, 0)[2]).toBeLessThan(rim);
    expect(fieldAt(optics, 36.9, 0)[2]).toBe(0);
  });

  it("glows only past the threshold along the light's axis, and no more than fully", () => {
    const optics = opticsOf({ glow: 4, depth: 80 }, BOX);
    // On the diagonal the axis is longest; across it there is none.
    expect(fieldAt(optics, 30, 15)[2]).toBe(1);
    expect(fieldAt(optics, 30, -15)[2]).toBe(0);
    expect(fieldAt(optics, 0, 0)[2]).toBe(0);
    const soft = opticsOf({ glow: 0.5, depth: 80 }, BOX);
    const value = fieldAt(soft, 30, 15)[2];
    expect(value).toBeGreaterThan(0);
    expect(value).toBeLessThan(0.5);
  });

  it("has no light with neither glow nor edge", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10 });
    expect(fieldAt(optics, 20, 10)[2]).toBe(0);
    expect(fieldAt(optics, 28.5, 0)[2]).toBe(0);
  });

  it("stays finite for any depth, however small", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, depth: 1e-9, glow: 1, edge: 1 });
    for (const value of [
      ...fieldAt(optics, 28.9, 0),
      ...fieldAt(optics, 0, 0),
      ...fieldAt(optics, 5, -18.9),
    ]) {
      expect(Number.isFinite(value)).toBe(true);
    }
  });
});

describe("what the field leaves in a used array", () => {
  it("writes all four numbers outside the shape too: nothing of the last pixel is left", () => {
    const optics = resolveThumbOptics({ ...glassThumbLook("switch"), scaleX: 10, scaleY: 10, glow: 1 }, BOX)!;
    const out = new Float64Array([9, 9, 9, 9]);
    thumbOpticsField(optics, BOX.hx + 5, BOX.hy + 5, out);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    out.fill(7);
    thumbOpticsField(optics, 0, -BOX.hy - 1, out);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
  });

  it("is there for a box smaller than a pixel", () => {
    const tiny = { hx: 0.5, hy: 0.4, radius: 0.4 };
    const optics = resolveThumbOptics({ ...glassThumbLook("switch"), scaleX: 10, scaleY: 10 }, tiny);
    expect(optics).not.toBeNull();
    expect(optics!.halfW).toBe(0.5);
    expect(optics!.halfH).toBe(0.4);
    expect(
      resolveThumbOptics({ ...glassThumbLook("switch"), scaleX: 10 }, { hx: 0, hy: 4, radius: 0 }),
    ).toBeNull();
    expect(
      resolveThumbOptics({ ...glassThumbLook("switch"), scaleX: 10 }, { hx: 4, hy: 0, radius: 0 }),
    ).toBeNull();
  });
});

describe("thumbOpticsAt", () => {
  it("looks the scene up half the field times the displacement away, towards the centre for a positive one", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, depth: 80, maxSlope: 100 }, BOX);
    const [fx, fy] = fieldAt(optics, 30, 12);
    const [dx, dy, light] = at(optics, 30, 12);
    expect(dx).toBeCloseTo(-0.5 * fx * 14, 12);
    expect(dy).toBeCloseTo(-0.5 * fy * 10, 12);
    expect(dx).toBeLessThan(0);
    expect(dy).toBeLessThan(0);
    expect(light).toBe(0);
  });

  it("looks outward for a negative displacement", () => {
    const optics = opticsOf({ scaleX: -14, scaleY: -10, depth: 80, maxSlope: 100 }, BOX);
    const [dx, dy] = at(optics, 30, 12);
    expect(dx).toBeGreaterThan(0);
    expect(dy).toBeGreaterThan(0);
  });

  it("moves along one axis only when the other has no displacement", () => {
    const optics = opticsOf({ scaleX: 14, depth: 80, maxSlope: 100 }, BOX);
    const [dx, dy] = at(optics, 30, 12);
    expect(dx).not.toBe(0);
    expect(Math.abs(dy)).toBe(0);
  });

  it("takes a pixel no more than 52% of the way to white, as the engine's light does", () => {
    expect(THUMB_OPTICS_LIGHT).toBe(0.52);
    const optics = opticsOf({ glow: 4, depth: 80 }, BOX);
    expect(at(optics, 30, 15)[2]).toBeCloseTo(0.52, 12);
    const half = opticsOf({ edge: 0.5, specularRotation: 0 }, BOX);
    const [, , light] = at(half, 39.9, 0);
    expect(light).toBeCloseTo(0.52 * fieldAt(half, 39.9, 0)[2], 12);
    expect(light).toBeGreaterThan(0.2);
    expect(light).toBeLessThan(0.27);
  });

  it("is nothing outside the lens", () => {
    const optics = opticsOf({ scaleX: 14, scaleY: 10, glow: 1, edge: 1 });
    expect(at(optics, 60, 0)).toEqual([-0, -0, 0]);
  });
});

describe("the fold cap", () => {
  /** A map the size of the grid the cap measures on. */
  const GRID = 128;

  it.each([
    ["a shallow ramp", { scaleX: 40, scaleY: 40, depth: 3 }, SLIDER],
    ["a ramp with a dome", { scaleX: 60, scaleY: 30, depth: 6, dome: 12 }, SLIDER],
    ["a splayed one on a switch", { scaleX: 50, scaleY: 50, depth: 5, splay: 0.3, chroma: 0.6 }, SWITCH],
    ["an outward one on a box", { scaleX: -80, scaleY: 25, depth: 8, maxSlope: 0.9 }, BOX],
  ] as Array<[string, Partial<GlassThumbLook>, ThumbOpticsBox]>)(
    "limits the displacement where the engine limits a map's: %s",
    (_name, overrides, box) => {
      const look = lookWith(overrides);
      const optics = opticsOf(overrides, box);
      const lens = lensParams(look, box, GRID);
      const engine = clampLensScales(generateDisplacementMap(lens), lens);
      // The same slope, read off the same bytes: the same cap.
      expect(optics.scaleX).toBeCloseTo(engine.scaleX, 9);
      expect(optics.scaleY).toBeCloseTo(engine.scaleY, 9);
      // And these are capped: less than what the look asked for.
      expect(Math.abs(optics.scaleX)).toBeLessThan(Math.abs(look.scaleX));
      expect(Math.sign(optics.scaleX)).toBe(Math.sign(look.scaleX));
    },
  );

  it.each([
    // A rim thinner than two cells: the steepest step is between the outermost rows and columns.
    ["a rim one cell deep on a box", { scaleX: 30, scaleY: 30, depth: 0.3 }, BOX],
    ["a rim two cells deep on a box", { scaleX: 30, scaleY: 30, depth: 0.7 }, BOX],
    ["a thin rim on a tall box", { scaleX: 30, scaleY: 30, depth: 0.5 }, { hx: 14, hy: 36, radius: 3 }],
    ["a thin rim on a pill", { scaleX: 30, scaleY: 30, depth: 0.4 }, SWITCH],
    ["a thin splayed rim", { scaleX: 30, scaleY: 30, depth: 0.6, splay: 0.25 }, BOX],
    ["a dome over a thin rim", { scaleX: 30, scaleY: 30, depth: 1, dome: 30 }, { hx: 30, hy: 30, radius: 4 }],
    ["a deep ramp", { scaleX: 30, scaleY: 30, depth: 40 }, BOX],
  ] as Array<[string, Partial<GlassThumbLook>, ThumbOpticsBox]>)(
    "reads the same steepest step off the field as the engine reads off its map, both ways: %s",
    (_name, overrides, box) => {
      const look = lookWith({ ...overrides, maxSlope: 100 });
      const optics = opticsOf({ ...overrides, maxSlope: 100 }, box);
      const lens = lensParams(look, box, GRID);
      const engine = mapSlope.computeLensMapTexelSlope(generateDisplacementMap(lens), lens);
      const measured = thumbOpticsSlope(optics);
      expect(measured.x).toBeCloseTo(engine.x, 12);
      expect(measured.y).toBeCloseTo(engine.y, 12);
      expect(measured.x).toBeGreaterThan(0);
      expect(measured.y).toBeGreaterThan(0);
    },
  );

  it("reads the engine's steepest step for lenses of every sort", () => {
    // A fixed run of lenses: sizes, depths, domes, splays. The cap reads rounded bytes, so
    // only the same cells, rounded the same way, give the same steps every time.
    let seed = 20261222;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const between = (low: number, high: number): number => low + (high - low) * next();
    let compared = 0;
    for (let i = 0; i < 60; i += 1) {
      const hx = between(8, 60);
      const hy = between(8, 40);
      const box = { hx, hy, radius: between(0, Math.min(hx, hy)) };
      const overrides = {
        scaleX: 30,
        scaleY: 30,
        depth: between(0.2, 2 * Math.min(hx, hy)),
        dome: next() < 0.4 ? between(1, 120) : 0,
        splay: next() < 0.5 ? between(0.05, 1) : 1,
        maxSlope: 100,
      };
      const look = lookWith(overrides);
      const lens = lensParams(look, box, GRID);
      const engine = mapSlope.computeLensMapTexelSlope(generateDisplacementMap(lens), lens);
      const measured = thumbOpticsSlope(opticsOf(overrides, box));
      expect(measured.x, `lens ${i} along`).toBeCloseTo(engine.x, 12);
      expect(measured.y, `lens ${i} across`).toBeCloseTo(engine.y, 12);
      compared += 1;
    }
    expect(compared).toBe(60);
  });

  it("leaves a gentle lens exactly as the look has it", () => {
    const optics = opticsOf({ scaleX: 6, scaleY: 4 });
    expect(optics.scaleX).toBe(6);
    expect(optics.scaleY).toBe(4);
  });

  it("lets more through with a higher cap, and everything with the highest", () => {
    const tight = opticsOf({ scaleX: 60, scaleY: 60, depth: 3, maxSlope: 0.5 });
    const loose = opticsOf({ scaleX: 60, scaleY: 60, depth: 3, maxSlope: 3 });
    expect(loose.scaleX / tight.scaleX).toBeCloseTo(6, 6);
    expect(loose.scaleY / tight.scaleY).toBeCloseTo(6, 6);
    const open = opticsOf({ scaleX: 60, scaleY: 60, depth: 3, maxSlope: 100 });
    expect([open.scaleX, open.scaleY]).toEqual([60, 60]);
  });

  it("counts the colour separation: red is looked up further, so it folds sooner", () => {
    const plain = opticsOf({ scaleX: 60, depth: 3 });
    const split = opticsOf({ scaleX: 60, depth: 3, chroma: 2 });
    expect(plain.scaleX / split.scaleX).toBeCloseTo(1 + THUMB_CHROMA_RED * 2, 9);
  });

  it("does not measure a lens that only lights", () => {
    const scan = vi.spyOn(mapSlope, "clampScalesForMap");
    opticsOf({ glow: 1, edge: 1 });
    expect(scan).not.toHaveBeenCalled();
    opticsOf({ scaleY: 3 });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("measures the steepest step between neighbours inside the lens, on both axes", () => {
    const flat = thumbOpticsSlope(opticsOf({ scaleX: 1, depth: 80 }, BOX));
    // A ramp over 128 cells: a byte or a few from one cell to the next.
    expect(flat.x).toBeGreaterThanOrEqual(1 / 255);
    expect(flat.x).toBeLessThanOrEqual(4 / 255);
    expect(flat.y).toBeGreaterThanOrEqual(1 / 255);
    expect(Number.isInteger(Math.round(flat.x * 255 * 1e6) / 1e6)).toBe(true);
    const steep = thumbOpticsSlope(opticsOf({ scaleX: 1, depth: 2 }, BOX));
    expect(steep.x).toBeGreaterThan(flat.x * 4);
    expect(steep.y).toBeGreaterThan(flat.y * 4);
  });

  it("finds the steepest step wherever it is: a slope is the same mirrored", () => {
    // With a splay the field is steepest off the axes; the quadrant it is measured in must show it.
    const optics = opticsOf({ scaleX: 1, depth: 5, splay: 0.2 }, BOX);
    const measured = thumbOpticsSlope(optics);
    let bruteX = 0;
    let bruteY = 0;
    const a = new Float64Array(4);
    const b = new Float64Array(4);
    for (let py = 0; py < 128; py += 1) {
      const y = ((py + 0.5) / 128) * 40 - 20;
      const yNext = ((py + 1.5) / 128) * 40 - 20;
      for (let px = 0; px < 128; px += 1) {
        const x = ((px + 0.5) / 128) * 80 - 40;
        const xNext = ((px + 1.5) / 128) * 80 - 40;
        thumbOpticsField(optics, x, y, a);
        if (!a[3]) continue;
        const byte = (value: number): number => Math.round((0.5 - 0.5 * value) * 255) / 255;
        if (px + 1 < 128) {
          thumbOpticsField(optics, xNext, y, b);
          if (b[3]) bruteX = Math.max(bruteX, Math.abs(byte(b[0]) - byte(a[0])));
        }
        if (py + 1 < 128) {
          thumbOpticsField(optics, x, yNext, b);
          if (b[3]) bruteY = Math.max(bruteY, Math.abs(byte(b[1]) - byte(a[1])));
        }
      }
    }
    expect(measured.x).toBeCloseTo(bruteX, 12);
    expect(measured.y).toBeCloseTo(bruteY, 12);
  });
});

describe("the look's defaults for the lens", () => {
  it("are the engine's own where it has them", () => {
    const look = glassThumbLook("switch");
    expect(look.splay).toBe(DEFAULT_LENS_PARAMS.splay);
    expect(look.maxSlope).toBe(DEFAULT_LENS_PARAMS.maxSlope);
  });

  it("do not fold: a displacement a fifth of the lens's short side goes through whole", () => {
    const optics = opticsOf({ scaleX: 7, scaleY: 7 });
    expect([optics.scaleX, optics.scaleY]).toEqual([7, 7]);
  });
});
