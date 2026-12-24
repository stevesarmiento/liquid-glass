import { beforeEach, describe, expect, it } from "vitest";

import { GLASS_TINTS, createGlassTint, type GlassTint } from "../render/tints";
import {
  THUMB_GLOW_HOT,
  THUMB_GLOW_HOT_X,
  THUMB_GLOW_HOT_Y,
  THUMB_TINT_SHADOW_OPACITY,
  glassThumbTint,
  resetThumbTintForTests,
  thumbGlowAt,
  thumbGlowBlur,
  type GlassThumbTint,
} from "./tint";

beforeEach(() => resetThumbTintForTests());

/** A tint that does nothing, with a highlight ready to be turned on. */
const tintOf = (over: Partial<GlassThumbTint> = {}): GlassThumbTint => ({
  fill: [0, 0, 0, 0],
  saturation: 1,
  border: [0, 0, 0, 0],
  glow: [1, 1, 1, 1],
  glowAnchor: [0.5, 0.5],
  glowRadii: [1, 1],
  glowCore: 0.25,
  glowSpread: 0.75,
  glowRotation: 0,
  shadow: [0, 0, 0],
  shadowScale: 1,
  ...over,
});

describe("glassThumbTint", () => {
  it("is null without a tint", () => {
    expect(glassThumbTint(undefined)).toBeNull();
    expect(glassThumbTint(null)).toBeNull();
  });

  it("is null for a name no tint has", () => {
    expect(glassThumbTint("blue" as never)).toBeNull();
    // And the next real one is still worked out.
    expect(glassThumbTint("smoke")?.fill).toEqual([17 / 255, 20 / 255, 22 / 255, 0.18]);
  });

  it("reads a named tint: its fill, border, saturation and shadow", () => {
    const clear = glassThumbTint("clear");
    expect(clear).toEqual({
      fill: [1, 1, 1, 0.045],
      saturation: 1.08,
      border: [1, 1, 1, 0.5],
      glow: [1, 1, 1, 0],
      glowAnchor: [0.24, -0.2],
      glowRadii: [1.16, 0.74],
      glowCore: 0.36,
      glowSpread: 0.68,
      glowRotation: (-10 * Math.PI) / 180,
      shadow: [0, 0, 0],
      shadowScale: 1,
    });
    const aqua = glassThumbTint("aqua");
    expect(aqua?.fill).toEqual([72 / 255, 186 / 255, 190 / 255, 0.16]);
    expect(aqua?.border).toEqual([178 / 255, 245 / 255, 246 / 255, 0.56]);
    expect(aqua?.saturation).toBe(1.22);
    expect(aqua?.shadow).toEqual([7 / 255, 71 / 255, 79 / 255]);
    expect(aqua?.shadowScale).toBeCloseTo(1, 12);
  });

  it("reads tint settings: a colour and its opacities, and the highlight's place and shape", () => {
    const tint = glassThumbTint({
      color: "#ff8000",
      opacity: 0.5,
      borderOpacity: 0.25,
      highlightColor: "#0000ff",
      highlightOpacity: 0.75,
      highlightX: 0.3,
      highlightY: 0.1,
      highlightWidth: 1.5,
      highlightHeight: 0.5,
      highlightCore: 0.2,
      highlightSpread: 0.9,
      highlightRotation: 90,
      saturation: 2,
    });
    expect(tint?.fill).toEqual([1, 128 / 255, 0, 0.5]);
    expect(tint?.border).toEqual([1, 128 / 255, 0, 0.25]);
    expect(tint?.glow).toEqual([0, 0, 1, 0.75]);
    expect(tint?.glowAnchor).toEqual([0.3, 0.1]);
    expect(tint?.glowRadii).toEqual([1.5, 0.5]);
    expect(tint?.glowCore).toBe(0.2);
    expect(tint?.glowSpread).toBe(0.9);
    expect(tint?.glowRotation).toBeCloseTo(Math.PI / 2, 12);
    expect(tint?.saturation).toBe(2);
  });

  it("turns the shadow's opacity into a multiple of the look's own shadow", () => {
    expect(THUMB_TINT_SHADOW_OPACITY).toBe(0.28);
    // What a tint has when none is given leaves the look's shadow as it is.
    expect(glassThumbTint({})?.shadowScale).toBe(1);
    expect(glassThumbTint({ shadowOpacity: 0.14 })?.shadowScale).toBeCloseTo(0.5, 12);
    expect(glassThumbTint({ shadowOpacity: 0 })?.shadowScale).toBe(0);
    expect(glassThumbTint({ shadowOpacity: 1 })?.shadowScale).toBeCloseTo(1 / 0.28, 12);
  });

  it("takes a resolved tint as it is", () => {
    const resolved = createGlassTint({ color: "#102030", opacity: 0.4, shadowOpacity: 0.56 });
    const tint = glassThumbTint(resolved);
    expect(tint?.fill).toEqual([16 / 255, 32 / 255, 48 / 255, 0.4]);
    expect(tint?.shadowScale).toBeCloseTo(2, 12);
    expect(glassThumbTint(GLASS_TINTS.rose)).toEqual(glassThumbTint("rose"));
  });

  it("reads a colour it cannot parse as none, and a shadow it cannot parse as the look's own", () => {
    const odd: GlassTint = {
      ...GLASS_TINTS.clear,
      background: "rebeccapurple",
      border: "hsl(0 0% 0%)",
      highlight: "red",
      shadow: "black",
    };
    const tint = glassThumbTint(odd);
    expect(tint?.fill).toEqual([0, 0, 0, 0]);
    expect(tint?.border).toEqual([0, 0, 0, 0]);
    expect(tint?.glow).toEqual([0, 0, 0, 0]);
    expect(tint?.shadow).toEqual([0, 0, 0]);
    expect(tint?.shadowScale).toBe(1);
  });

  it("keeps every number finite and in range, whatever a resolved tint holds", () => {
    const wild: GlassTint = {
      ...GLASS_TINTS.clear,
      saturation: Number.NaN,
      highlightX: Number.NaN,
      highlightY: Number.POSITIVE_INFINITY,
      highlightWidth: -2,
      highlightHeight: -3,
      highlightCore: 5,
      highlightSpread: 0.2,
      highlightRotation: Number.NaN,
      shadow: "rgba(0, 0, 0, 1)",
    };
    const tint = glassThumbTint(wild);
    expect(tint?.saturation).toBe(1);
    // What is not a number is the tint's default.
    expect(tint?.glowAnchor).toEqual([0.24, -0.2]);
    expect(tint?.glowRotation).toBeCloseTo((-10 * Math.PI) / 180, 12);
    expect(tint?.glowRadii).toEqual([0, 0]);
    expect(tint?.glowCore).toBe(1);
    // The highlight ends past its core, however little.
    expect(tint?.glowSpread).toBeCloseTo(1.001, 12);
    expect(tint?.shadowScale).toBeCloseTo(1 / 0.28, 12);
    expect(glassThumbTint({ ...GLASS_TINTS.clear, saturation: 9 })?.saturation).toBe(3);
    expect(glassThumbTint({ ...GLASS_TINTS.clear, saturation: -1 })?.saturation).toBe(0);
    expect(glassThumbTint({ ...GLASS_TINTS.clear, highlightCore: -1 })?.glowCore).toBe(0);
    for (const value of Object.values(tint ?? {}).flat()) expect(Number.isFinite(value)).toBe(true);
  });

  it("hands the same tint back for the same settings, and another for others", () => {
    const first = glassThumbTint({ color: "#ff0000", opacity: 0.3 });
    expect(glassThumbTint({ color: "#ff0000", opacity: 0.3 })).toBe(first);
    const second = glassThumbTint({ color: "#ff0000", opacity: 0.31 });
    expect(second).not.toBe(first);
    expect(second?.fill[3]).toBe(0.31);
    expect(glassThumbTint("rose")).toBe(glassThumbTint("rose"));
    expect(glassThumbTint("rose")).not.toBe(glassThumbTint("aqua"));
  });

  it("works it out again after a reset", () => {
    const first = glassThumbTint("rose");
    resetThumbTintForTests();
    const again = glassThumbTint("rose");
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});

describe("thumbGlowBlur", () => {
  it("is 15% of the lens's short side, between 2 and 10 px", () => {
    expect(thumbGlowBlur(33)).toBeCloseTo(4.95, 12);
    expect(thumbGlowBlur(4)).toBe(2);
    expect(thumbGlowBlur(200)).toBe(10);
  });
});

describe("thumbGlowAt", () => {
  // A lens 200 x 200: the highlight's radii are 200 px, its hot spot's 96 and 110 px, soft by
  // 10 px, which is a tenth of the hot spot's narrower radius.
  const H = 100;
  const tint = tintOf();
  const hotRx = THUMB_GLOW_HOT_X * 200;
  const hotRy = THUMB_GLOW_HOT_Y * 200;
  const soft = 10 / hotRx;
  const at = (x: number, y: number, t: GlassThumbTint = tint, hx = H, hy = H) => thumbGlowAt(t, x, y, hx, hy);

  it("is whole at the highlight's centre and gone outside it", () => {
    expect(at(0, 0)).toBe(1);
    expect(at(H, 0)).toBeGreaterThan(0);
    // The ellipse ends at 75% of its radii: 150 px.
    expect(at(150, 0)).toBe(0);
    expect(at(0, 150)).toBe(0);
    expect(at(400, 300)).toBe(0);
  });

  it("fades from its core to its spread, and the hot spot adds 62% of its own fade", () => {
    expect(THUMB_GLOW_HOT).toBe(0.62);
    // 120 px along x: the ellipse is at 0.6 of its radii, past the core (0.25) by 0.35 of a 0.5 fade.
    // The hot spot there is past its own edge.
    expect(120 / hotRx).toBeGreaterThan(0.75 + soft);
    expect(at(120, 0)).toBeCloseTo((0.75 - 0.6) / 0.5, 12);
    // 60 px along x: 0.3 of the radii, and well inside the hot spot's fade.
    const lobe = (0.75 - 0.3) / 0.5;
    const hot = (0.75 + soft - 60 / hotRx) / (0.5 + 2 * soft);
    expect(hot).toBeGreaterThan(0.2);
    expect(hot).toBeLessThan(0.8);
    expect(lobe + 0.62 * hot).toBeGreaterThan(1);
    expect(at(60, 0)).toBe(1);
    // A fainter ellipse shows the sum: 40 px out, with the ellipse's fade moved inward.
    const narrow = tintOf({ glowCore: 0, glowSpread: 0.4 });
    const narrowHot = (0.4 + soft - 40 / hotRx) / (0.4 + 2 * soft);
    expect(narrowHot).toBeGreaterThan(0.1);
    expect(at(40, 0, narrow)).toBeCloseTo((0.4 - 0.2) / 0.4 + 0.62 * narrowHot, 12);
    // Along y the hot spot is taller.
    const tall = (0.4 + soft - 40 / hotRy) / (0.4 + 2 * soft);
    expect(at(0, 40, narrow)).toBeCloseTo((0.4 - 0.2) / 0.4 + 0.62 * tall, 12);
    expect(at(0, 40, narrow)).toBeGreaterThan(at(40, 0, narrow) + 0.03);
  });

  it("is centred on its anchor, a fraction of the box from its top-left corner", () => {
    const moved = tintOf({ glowAnchor: [0.25, 0.75] });
    // (0.25, 0.75) of a 200 px box is 50 px left of the centre and 50 px below it.
    expect(at(-50, 50, moved)).toBe(1);
    expect(at(-50 + 120, 50, moved)).toBeCloseTo(at(120, 0), 12);
    expect(at(-50, 50 - 120, moved)).toBeCloseTo(at(0, -120), 12);
    // An anchor outside the box is fine: the highlight then shows only its near side.
    const above = tintOf({ glowAnchor: [0.5, -0.5] });
    expect(at(0, -H, above)).toBeCloseTo(at(0, 100), 12);
  });

  it("has radii that are fractions of the box's width and of its height", () => {
    const wide = tintOf({ glowRadii: [2, 0.5] });
    // 240 px along x on radii of 400 px is where 120 px was on 200.
    expect(at(240, 0, wide)).toBeCloseTo(at(120, 0), 12);
    expect(at(0, 74.9, wide)).toBeGreaterThan(0);
    expect(at(0, 75, wide)).toBe(0);
    // On a box 100 x 40 the same fractions are other lengths.
    expect(at(74.9, 0, tintOf({ glowCore: 0.7 }), 50, 20)).toBeGreaterThan(0);
    expect(at(75, 0, tintOf({ glowCore: 0.7 }), 50, 20)).toBe(0);
    expect(at(0, 29.9, tintOf({ glowCore: 0.7 }), 50, 20)).toBeGreaterThan(0);
    expect(at(0, 30, tintOf({ glowCore: 0.7 }), 50, 20)).toBe(0);
  });

  it("turns its hot spot clockwise, and only its hot spot", () => {
    const narrow = tintOf({ glowCore: 0, glowSpread: 0.4 });
    const quarter = tintOf({ glowCore: 0, glowSpread: 0.4, glowRotation: Math.PI / 2 });
    // The ellipse is round here, so what changes is the hot spot: its long axis, which
    // pointed down, now points left, and its short one down.
    expect(at(0, 40, quarter)).toBeCloseTo(at(40, 0, narrow), 12);
    expect(at(-40, 0, quarter)).toBeCloseTo(at(0, 40, narrow), 12);
    expect(at(40, 0, quarter)).toBeCloseTo(at(0, 40, narrow), 12);
    // A sixth of a turn clockwise: the point one sixth of a turn round from the x axis
    // (down and to the right, y being down) is where the x axis was.
    const sixth = tintOf({ glowCore: 0, glowSpread: 0.4, glowRotation: Math.PI / 3 });
    expect(at(40 * Math.cos(Math.PI / 3), 40 * Math.sin(Math.PI / 3), sixth)).toBeCloseTo(
      at(40, 0, narrow),
      12,
    );
    expect(at(40 * Math.cos(Math.PI / 3), -40 * Math.sin(Math.PI / 3), sixth)).toBeGreaterThan(
      at(40, 0, narrow) + 0.02,
    );
  });

  it("softens its hot spot by the lens's size: more, in proportion, on a small lens", () => {
    const narrow = tintOf({ glowCore: 0, glowSpread: 0.4 });
    // A 20 x 20 lens: radii 20 px, the hot spot's narrower radius 9.6 px, soft by 3 px.
    const smallSoft = 3 / (THUMB_GLOW_HOT_X * 20);
    const hot = (0.4 + smallSoft - 6 / (THUMB_GLOW_HOT_X * 20)) / (0.4 + 2 * smallSoft);
    expect(at(6, 0, narrow, 10, 10)).toBeCloseTo((0.4 - 0.3) / 0.4 + 0.62 * hot, 12);
    // On a slim lens the softness goes by its short side, and by the hot spot's narrower radius.
    const slimSoft = 3 / (THUMB_GLOW_HOT_Y * 20);
    const slim = (0.4 + slimSoft - 60 / hotRx) / (0.4 + 2 * slimSoft);
    expect(at(60, 0, narrow, H, 10)).toBeCloseTo((0.4 - 0.3) / 0.4 + 0.62 * slim, 12);
  });

  it("stays a number on a lens or a highlight with no size", () => {
    for (const value of [
      at(0, 0, tintOf({ glowRadii: [0, 0] })),
      at(3, 2, tintOf({ glowRadii: [0, 0] })),
      at(0, 0, tint, 0, 0),
      at(1, 1, tint, 0, 0),
      at(5, 5, tintOf({ glowCore: 0.5, glowSpread: 0.5 })),
    ]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    // A highlight with no size is a point: nothing a px away from it.
    expect(at(3, 2, tintOf({ glowRadii: [0, 0] }))).toBe(0);
  });
});
