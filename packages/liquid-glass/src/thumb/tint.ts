/**
 * A tint over a thumb's lens: the library's own glass tint (`GlassTint`, the
 * one a glass node's surface shows), worked into the thumb pass. Not part of
 * the port: without a tint the pass draws exactly what the ported shader
 * does.
 *
 * What a tint does to a thumb, in the order the pass applies it:
 * - `saturation` to what is seen through the lens;
 * - `fill` over that, and the interior `glow` (the tint's highlight) over the
 *   fill: the body of the glass, which the thumb's own lighting then falls on;
 * - `border` as a band 1 px wide just inside the edge, over the lighting;
 * - `shadow` as the colour of the ring of shadow a lifted lens casts, and
 *   `shadowScale` as that ring's strength next to the look's own.
 */

import {
  parseCssColor,
  resolveGlassTint,
  type GlassTint,
  type GlassTintInput,
  type GlassTintName,
} from "../render/tints";

/** Straight (not premultiplied) RGBA, each 0..1. */
export type GlassThumbRgba = [number, number, number, number];

export interface GlassThumbTint {
  /** Laid over what is seen through the lens; its alpha is how much. */
  fill: GlassThumbRgba;
  /** Saturation of what is seen through the lens. 1 leaves it as it is. */
  saturation: number;
  /** A band 1 px wide just inside the edge. */
  border: GlassThumbRgba;
  /** The interior highlight: a soft ellipse of this colour over the fill. Alpha 0 is none. */
  glow: GlassThumbRgba;
  /** Where the ellipse is centred, as fractions of the lens's box ((0, 0) is its top-left). */
  glowAnchor: [number, number];
  /** Its radii, as fractions of the box's width and height. */
  glowRadii: [number, number];
  /** How far out (0..1 of the radii) the highlight stays whole, and where it has faded out. */
  glowCore: number;
  glowSpread: number;
  /** Rotation of its hot spot, radians, clockwise. */
  glowRotation: number;
  /** Colour of the ring of shadow under a lifted lens. */
  shadow: [number, number, number];
  /** The ring's strength, as a multiple of the look's `shadow`. 1 leaves it as it is. */
  shadowScale: number;
}

/**
 * The shadow opacity a tint has when none is given (`createGlassTint`), and
 * the "clear" tint's. A thumb's look has a shadow strength of its own, which
 * differs between light and dark surfaces, so a tint scales it: this much
 * opacity leaves it alone, half of it halves it.
 */
export const THUMB_TINT_SHADOW_OPACITY = 0.28;

/** The highest saturation and shadow scale a thumb tint carries. */
const MOST_SATURATION = 3;
const MOST_SHADOW_SCALE = 1 / THUMB_TINT_SHADOW_OPACITY;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const NO_COLOR: GlassThumbRgba = [0, 0, 0, 0];

let memo: { key: string; tint: GlassThumbTint } | null = null;

/**
 * A glass tint as a thumb draws it. Null for no tint (`null`, `undefined`):
 * the thumb is then drawn as its look alone.
 *
 * @example
 * node.update({ thumb: { kind: "switch", lift, alpha: lift, look, tint: glassThumbTint("rose") } });
 */
export function glassThumbTint(
  input: GlassTintName | GlassTintInput | GlassTint | null | undefined,
): GlassThumbTint | null {
  if (input === null || input === undefined) return null;
  // A thumb asks every frame of its lift, with the same tint.
  const key = JSON.stringify(input);
  if (memo?.key === key) return memo.tint;
  // A name that is not a tint's (from untyped code) is no tint.
  const tint = resolveGlassTint(input) as GlassTint | undefined;
  if (!tint) return null;
  const glow = parseCssColor(tint.highlight) ?? NO_COLOR;
  const shadow = parseCssColor(tint.shadow) ?? [0, 0, 0, THUMB_TINT_SHADOW_OPACITY];
  // `resolveGlassTint` has made the highlight's numbers finite; their range is still open.
  const core = clamp(tint.highlightCore, 0, 1);
  const resolved: GlassThumbTint = {
    fill: parseCssColor(tint.background) ?? NO_COLOR,
    saturation: Number.isFinite(tint.saturation) ? clamp(tint.saturation, 0, MOST_SATURATION) : 1,
    border: parseCssColor(tint.border) ?? NO_COLOR,
    glow,
    glowAnchor: [tint.highlightX, tint.highlightY],
    glowRadii: [Math.max(0, tint.highlightWidth), Math.max(0, tint.highlightHeight)],
    glowCore: core,
    // The fade needs some width: the highlight ends past its core.
    glowSpread: Math.max(core + 0.001, tint.highlightSpread),
    glowRotation: (tint.highlightRotation * Math.PI) / 180,
    shadow: [shadow[0], shadow[1], shadow[2]],
    shadowScale: clamp(shadow[3] / THUMB_TINT_SHADOW_OPACITY, 0, MOST_SHADOW_SCALE),
  };
  memo = { key, tint: resolved };
  return resolved;
}

/** Forgets the last tint worked out. Tests only. */
export function resetThumbTintForTests(): void {
  memo = null;
}

/** The hot spot's share of the highlight's radii, along x and y (the CSS chrome's `::before`). */
export const THUMB_GLOW_HOT_X = 0.480833;
export const THUMB_GLOW_HOT_Y = 0.551543;
/** How much of the highlight the hot spot adds. */
export const THUMB_GLOW_HOT = 0.62;

/** The hot spot's softness, px, on a lens whose short side is `short` px (as a glass node's shine). */
export function thumbGlowBlur(short: number): number {
  return clamp(short * 0.15, 2, 10);
}

/**
 * How much of the tint's highlight shows at `relX`, `relY` (px from the
 * lens's centre) on a lens of half size `hx` × `hy`: 0..1, before the
 * highlight's own alpha. The same two lobes a glass surface draws: an
 * ellipse that fades from its core to its spread, and a softer, rotated hot
 * spot inside it.
 */
export function thumbGlowAt(
  tint: GlassThumbTint,
  relX: number,
  relY: number,
  hx: number,
  hy: number,
): number {
  const width = 2 * hx;
  const height = 2 * hy;
  const x = relX + hx - tint.glowAnchor[0] * width;
  const y = relY + hy - tint.glowAnchor[1] * height;
  const rx = Math.max(tint.glowRadii[0] * width, 1e-3);
  const ry = Math.max(tint.glowRadii[1] * height, 1e-3);
  const fade = Math.max(tint.glowSpread - tint.glowCore, 1e-3);
  const lobe = clamp((tint.glowSpread - Math.hypot(x / rx, y / ry)) / fade, 0, 1);
  const cos = Math.cos(tint.glowRotation);
  const sin = Math.sin(tint.glowRotation);
  const hotRx = Math.max(THUMB_GLOW_HOT_X * rx, 1e-3);
  const hotRy = Math.max(THUMB_GLOW_HOT_Y * ry, 1e-3);
  const soft = thumbGlowBlur(Math.min(width, height)) / Math.max(Math.min(hotRx, hotRy), 1);
  const hot = clamp(
    (tint.glowSpread + soft - Math.hypot((cos * x + sin * y) / hotRx, (cos * y - sin * x) / hotRy)) /
      (fade + 2 * soft),
    0,
    1,
  );
  return clamp(lobe + THUMB_GLOW_HOT * hot, 0, 1);
}
