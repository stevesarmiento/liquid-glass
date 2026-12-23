/**
 * The look of a lifted thumb: every number the thumb pass draws with.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md). The defaults are that library's values: its
 * `composeThumb` shader constants, the "clear" material and the thumb's
 * growth. Lengths that scale with the lens say so; everything else is a
 * plain factor.
 *
 * The settings from `scaleX` on are not ported: they are this library's own
 * lens (`LensParams`), laid over that look and off by default (see
 * optics.ts).
 */

import { DEFAULT_LENS_PARAMS } from "../engine/defaults";
import type { LensParams } from "../engine/types";
import type { GlassThumbTint } from "./tint";

export type GlassThumbKind = "switch" | "slider";
export type GlassThumbAppearance = "light" | "dark";

export interface GlassThumbLook {
  /**
   * How far the pressed lens grows past the resting thumb on each side. For
   * a switch both are shares of the thumb's short side; for a slider `growX`
   * is a share of its length.
   */
  growX: number;
  growY: number;
  /** 0 for circular corners, 1 for continuous ones (a squircle shoulder). */
  smoothing: number;
  /** 1 on dark surfaces: deeper shadow, shade that follows the flanks. */
  dark: number;

  /** Switch: how far the shoulders sample outward, as shares of the short side. */
  pinchX: number;
  pinchY: number;
  /** Switch: contraction of the long axis through the centre. */
  squeeze: number;
  /** Switch: depth (share of the half short side) over which the pinch eases in from the edge. */
  enter: number;

  /** Slider: width of the bending rim, as a share of the short side. */
  rimBand: number;
  /** Slider: inward bend at the very edge, as a share of the short side. */
  rimBend: number;
  /** Slider: red/blue split at the very edge, as a share of the short side. */
  dispersion: number;

  /** White laid over the whole face. */
  veil: number;
  /** Extra colour kept through the glass. */
  vivid: number;
  /** Shade under the lit shoulder. */
  shoulderShade: number;
  /** Shade at the two ends. */
  endShade: number;
  /** Switch: the backdrop's colour caught on the rim (1 is the full effect). */
  reflect: number;

  /** The two thin specular rims on the bevel. */
  shine: number;
  /** The sheen just inside the top and bottom. */
  sheen: number;
  /** Darkening of the outermost pixel of the face. */
  rimShade: number;
  /** The dark hairline around the lens, strongest on the flanks. */
  hairline: number;
  /** Share of the hairline kept at the top and bottom. */
  hairlineCap: number;
  /** Hairline width, CSS px. */
  hairlineWidth: number;

  /** Strength of the ring of shadow the lifted lens casts. */
  shadow: number;
  /** How far down the shadow is cast, px on a lens 84 px tall (scales with the lens). */
  shadowOffset: number;
  /** The shadow's Gaussian sigma, px on a lens 84 px tall. */
  shadowBlur: number;
  /** The ring's width, px on a lens 84 px tall. */
  shadowWidth: number;

  // The library's own lens, laid over the thumb's. These are `LensParams`
  // of the same names, with the same units and limits. The first six are
  // 0 by default, which leaves the thumb exactly as it is without them.

  /**
   * Displacement of the library's lens along x and y, px: what
   * `LensParams.scaleX` / `scaleY` are to a glass node. It is added to the
   * thumb's own bend as the thumb lifts. Negative looks outward. 0 is off.
   */
  scaleX: number;
  scaleY: number;
  /**
   * Colour separation: red is looked up 20% further along the whole bend
   * (the thumb's own and the library's) per unit, green 10%. 0 is off.
   */
  chroma: number;
  /** The diagonal glow of the library's lens. 0 is off. */
  glow: number;
  /** Its bright edge. 0 is off. */
  edge: number;
  /** Blur of everything seen through the thumb, CSS px. 0 is off. */
  blur: number;
  /** How far the library's displacement reaches in from the edge, px. */
  depth: number;
  /** Height of the dome the displacement follows, px; 0 for a flat ramp. */
  dome: number;
  /** 1 bends straight out from the centre; lower turns the bend to face the nearer edge. */
  splay: number;
  /** Width of the glow's band, and the exponents of the glow and of the edge. */
  glowSpread: number;
  glowExponent: number;
  edgeExponent: number;
  /** Direction of the glow and the edge light, degrees. */
  specularRotation: number;
  /** Cap on how steeply the library's displacement may change, px per px: above 1 the image folds. */
  maxSlope: number;
}

export type GlassThumbLookKey = keyof GlassThumbLook;

/** The rim's bend at rest, shared by every thumb: depth (px), pull, falloff, colour split. */
export const THUMB_REST_RIM = { bezel: 15, pull: 1 / 3, falloff: 2.5, dispersion: 0.22 } as const;

const SHARED = {
  smoothing: 1,
  pinchX: 0.44,
  pinchY: 0.34,
  squeeze: 0.18,
  enter: 0.31,
  rimBand: 0.16,
  rimBend: 0.26,
  dispersion: 0.03,
  veil: 0.1,
  vivid: 0.1,
  reflect: 1,
  hairline: 0.34,
  hairlineWidth: 0.85,
  shadowOffset: 19,
  shadowBlur: 9,
  shadowWidth: 15,
} as const;

/**
 * The library's lens over a thumb: off. Turned up, it starts as a plain
 * magnifying ramp that does not fold (no dome, the engine's own splay and
 * fold cap).
 */
const OPTICS = {
  scaleX: 0,
  scaleY: 0,
  chroma: 0,
  glow: 0,
  edge: 0,
  blur: 0,
  depth: 12,
  dome: 0,
  splay: DEFAULT_LENS_PARAMS.splay,
  glowSpread: DEFAULT_LENS_PARAMS.glowSpread,
  glowExponent: DEFAULT_LENS_PARAMS.glowExponent,
  edgeExponent: DEFAULT_LENS_PARAMS.edgeExponent,
  specularRotation: DEFAULT_LENS_PARAMS.specularRotation,
  maxSlope: DEFAULT_LENS_PARAMS.maxSlope,
} as const;

/** The library's lens as a look starts with it: off. Shared with a surface's look. */
export const LENS_LOOK_DEFAULTS = OPTICS;

const LIGHT = {
  dark: 0,
  shine: 0.165,
  sheen: 0.099,
  hairlineCap: 0.3,
  shadow: 0.13,
  rimShade: 0.16,
} as const;
const DARK = { dark: 1, shine: 0.22, sheen: 0.0825, hairlineCap: 0, shadow: 0.33 } as const;

/** A 32 × 20 face becomes a 50 × 33 lens. */
const SWITCH = { growX: 0.45, growY: 0.325, shoulderShade: 0.16 } as const;
/** A 37 × 24 thumb rises into a 58 × 38 lens. */
const SLIDER = { growX: 10.5 / 37, growY: 7 / 24, shoulderShade: 0.05 } as const;

/** The shade at the ends is 35% stronger on a switch. */
const SWITCH_END_SHADE = 1.35;

/** The default look of this kind of thumb on this kind of surface. */
export function glassThumbLook(
  kind: GlassThumbKind,
  appearance: GlassThumbAppearance = "light",
): GlassThumbLook {
  const dark = appearance === "dark";
  const toggle = kind === "switch";
  return {
    ...SHARED,
    ...OPTICS,
    ...(dark ? DARK : LIGHT),
    ...(toggle ? SWITCH : SLIDER),
    endShade: (dark ? 0.145 : 0.07) * (toggle ? SWITCH_END_SHADE : 1),
    // On dark surfaces the outermost pixel is shaded along the flanks only.
    rimShade: dark ? (toggle ? 0.4 : 0.07) : LIGHT.rimShade,
  };
}

/** Every number of the look once, in the order `GlassThumbLook` lists them. */
const KEY_ORDER = {
  growX: 0,
  growY: 0,
  smoothing: 0,
  dark: 0,
  pinchX: 0,
  pinchY: 0,
  squeeze: 0,
  enter: 0,
  rimBand: 0,
  rimBend: 0,
  dispersion: 0,
  veil: 0,
  vivid: 0,
  shoulderShade: 0,
  endShade: 0,
  reflect: 0,
  shine: 0,
  sheen: 0,
  rimShade: 0,
  hairline: 0,
  hairlineCap: 0,
  hairlineWidth: 0,
  shadow: 0,
  shadowOffset: 0,
  shadowBlur: 0,
  shadowWidth: 0,
  scaleX: 0,
  scaleY: 0,
  chroma: 0,
  glow: 0,
  edge: 0,
  blur: 0,
  depth: 0,
  dome: 0,
  splay: 0,
  glowSpread: 0,
  glowExponent: 0,
  edgeExponent: 0,
  specularRotation: 0,
  maxSlope: 0,
} satisfies Record<GlassThumbLookKey, 0>;

export const GLASS_THUMB_LOOK_KEYS = Object.keys(KEY_ORDER) as GlassThumbLookKey[];

/**
 * The settings a thumb's look shares with `LensParams`, under the same names
 * and in the same units: the library's own lens over the thumb's.
 */
export const GLASS_THUMB_OPTICS_KEYS = [
  "scaleX",
  "scaleY",
  "chroma",
  "glow",
  "edge",
  "blur",
  "depth",
  "dome",
  "splay",
  "glowSpread",
  "glowExponent",
  "edgeExponent",
  "specularRotation",
  "maxSlope",
] as const satisfies ReadonlyArray<GlassThumbLookKey & keyof LensParams>;

export type GlassThumbOpticsKey = (typeof GLASS_THUMB_OPTICS_KEYS)[number];

/**
 * What a glass lens's settings say about a thumb's look: the ones the two
 * share, where `lens` gives a finite number. Lay the result over a look to
 * drive a thumb with the settings of a glass node.
 *
 * @example
 * const look = { ...glassThumbLook("switch"), ...glassThumbOpticsFromLens({ scaleX: 12, chroma: 2 }) };
 */
export function glassThumbOpticsFromLens(
  lens: Partial<LensParams> | null | undefined,
): Partial<Pick<GlassThumbLook, GlassThumbOpticsKey>> {
  const optics: Partial<Pick<GlassThumbLook, GlassThumbOpticsKey>> = {};
  if (!lens) return optics;
  for (const key of GLASS_THUMB_OPTICS_KEYS) {
    const value = lens[key];
    if (typeof value === "number" && Number.isFinite(value)) optics[key] = value;
  }
  return optics;
}

/** The default look with `overrides` laid over it; values that are not finite numbers are ignored. */
export function resolveGlassThumbLook(
  kind: GlassThumbKind,
  appearance: GlassThumbAppearance = "light",
  overrides?: Partial<GlassThumbLook> | null,
): GlassThumbLook {
  const look = glassThumbLook(kind, appearance);
  if (!overrides) return look;
  for (const key of GLASS_THUMB_LOOK_KEYS) {
    const value = overrides[key];
    if (typeof value === "number" && Number.isFinite(value)) look[key] = value;
  }
  return look;
}

/** One draw of a thumb: which kind, how far it has lifted, and its look. */
export interface GlassThumbLens {
  kind: GlassThumbKind;
  /** 0..1: how far the thumb has lifted into its lens. */
  lift: number;
  /** 0..1: the lens's opacity (it fades in as it lifts). */
  alpha: number;
  look: GlassThumbLook;
  /** A glass tint over the lens (`glassThumbTint`). Without one the lens is its look alone. */
  tint?: GlassThumbTint | null;
}

/** Lens numbers are tuned for a lens about 84 px tall and scale with it. */
export function thumbFit(halfMin: number): number {
  return Math.min(1.5, Math.max(0.25, halfMin / 42));
}

/**
 * How far the thumb pass draws past the lens box, CSS px: the hairline, and
 * the ring of shadow below a lifted lens. `height` is the lens's short side.
 */
export function thumbBleed(
  look: Pick<GlassThumbLook, "shadowBlur" | "shadowOffset" | "hairlineWidth">,
  height: number,
): number {
  const fit = thumbFit(Math.max(1, height / 2));
  const shadow = 2.5 * Math.max(0, look.shadowBlur) * fit + Math.max(0, look.shadowOffset) * fit;
  return Math.ceil(Math.max(2, look.hairlineWidth + 1, shadow));
}
