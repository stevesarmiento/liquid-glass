/**
 * The look of a glass surface (a button, a menu, a dialog): every number the
 * surface pass draws with.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md): its two materials (`core/material.ts`) and the
 * constants of its surface shader. The defaults are that library's values.
 *
 * How the pass reads them (thumb.frag.glsl, `composeSurface`):
 * - `frost` is the Gaussian sigma of the blurred backdrop, CSS px, averaged
 *   in a gamma (`frostGamma`) that favours the lighter detail (light glass,
 *   1.4) or the darker (dark glass, 0.8).
 * - The rim bends what is behind it inward: a point `depth` px inside the
 *   edge looks `pull × radius × (1 − depth / bezel)^falloff` px further in,
 *   red and blue split by `dispersion` of that.
 * - The face's tone on luma: `lift + luma × (gain − curve × luma)`, then
 *   saturation around the new luma. A `lift` of 0 is clear glass: no tone.
 * - Lighting: two thin specular rims from a light straight above (`shine`),
 *   a sheen just inside the lit edges, a faint shade inside the top and the
 *   flanks, a hairline just outside the edge, and a shadow.
 *
 * The settings from `scaleX` on are not ported: they are this library's own
 * lens (`LensParams`), laid over that look and off by default, as on a
 * thumb (see ../thumb/optics.ts). Neither is `tintColor*`'s being part of
 * the look: that library takes a colour per surface; here it is four
 * numbers.
 *
 * Not carried over: the sharp backdrop frosted glass can let through
 * (`sharp`, `rimSharp`: 0 in both materials there), and the hairline's
 * weighing the sharp backdrop (here it weighs the frosted one, the only
 * picture the pass reads).
 */

import { LENS_PARAM_LIMITS } from "../engine/defaults";
import type { LensParams } from "../engine/types";
import {
  GLASS_THUMB_OPTICS_KEYS,
  LENS_LOOK_DEFAULTS,
  type GlassThumbAppearance,
  type GlassThumbOpticsKey,
} from "../thumb/look";
import type { GlassThumbTint } from "../thumb/tint";

/** Regular glass is frosted and toned; clear glass is the same glass without either. */
export type GlassSurfaceMaterial = "regular" | "clear";
export type GlassSurfaceAppearance = GlassThumbAppearance;

export interface GlassSurfaceLook {
  // ── Shape ──
  /** 0 for circular corners, 1 for continuous ones (a squircle). */
  smoothing: number;

  // ── What is behind ──
  /** Gaussian sigma of the frost, CSS px. 0 for sharp glass. */
  frost: number;
  /** The gamma the frost is averaged in: above 1 leans to the lighter detail, below to the darker. */
  frostGamma: number;
  /** A black layer between the backdrop and the glass, 0..1. */
  dim: number;

  // ── The rim's bend ──
  /** How deep the bend runs, CSS px. */
  bezel: number;
  /** How far the very rim looks inward, as a share of the corner radius. */
  pull: number;
  /** The power the bend falls off with towards the inside. */
  falloff: number;
  /** Red/blue split of the bend, 0..1. */
  dispersion: number;

  // ── The face ──
  /** The tone on luma: `lift + luma × (gain − curve × luma)`. 0 lift: no tone at all. */
  lift: number;
  gain: number;
  curve: number;
  /** Saturation around the toned luma. */
  saturation: number;
  /** A colour laid over the face, keeping some of the light and dark behind it: 0..1 each. */
  tintColorR: number;
  tintColorG: number;
  tintColorB: number;
  /** How much of that colour, 0..1. 0: none. */
  tintColor: number;

  // ── Light ──
  /** The two specular rims of the bevel (top and bottom). */
  shine: number;
  /** A soft sheen just inside the lit edges, screen-blended. */
  sheen: number;
  /** How far towards white a full press light takes the face. */
  pressLight: number;

  // ── Outline and shadow ──
  /** The hairline just outside the edge: strength on the flanks. */
  hairline: number;
  /** The share of it kept at the top and bottom. */
  hairlineCap: number;
  /** Its width, CSS px. */
  hairlineWidth: number;
  /** The shadow's opacity, 0..1. */
  shadow: number;
  /** Its offset, CSS px. */
  shadowX: number;
  shadowY: number;
  /** Its blur, CSS px, as CSS counts it: twice the Gaussian's sigma. */
  shadowBlur: number;
  /** How far it is grown before it is blurred, CSS px. */
  shadowSpread: number;

  // ── The library's own lens, over the look. Off by default. ──
  /** Displacement along x and y, px (`LensParams.scaleX` / `scaleY`). 0: none. */
  scaleX: number;
  scaleY: number;
  /** Colour separation along the bend (`LensParams.chroma`). 0: none. */
  chroma: number;
  /** Light across the face and on the very edge (`LensParams.glow` / `edge`). 0: none. */
  glow: number;
  edge: number;
  /** Blur added to the frost, CSS px (`LensParams.blur`). 0: none. */
  blur: number;
  /** How deep the lens's bend runs, px (`LensParams.depth`). */
  depth: number;
  /** 0 for a flat ramp, up to 100 for a full dome (`LensParams.dome`). */
  dome: number;
  /** 0 bends along the edge's normal, 1 straight out from the centre (`LensParams.splay`). */
  splay: number;
  glowSpread: number;
  glowExponent: number;
  edgeExponent: number;
  /** Where the lens's light comes from, degrees (`LensParams.specularRotation`). */
  specularRotation: number;
  /** The fold cap (`LensParams.maxSlope`). */
  maxSlope: number;
}

export type GlassSurfaceLookKey = keyof GlassSurfaceLook;

export interface GlassSurfaceLookOptions {
  material?: GlassSurfaceMaterial;
  appearance?: GlassSurfaceAppearance;
  /** The surface's border box, CSS px: larger glass casts a softer, wider shadow. */
  width?: number;
  height?: number;
  /** Glass that floats above the content (menus, dialogs) casts the deeper shadow those cast. */
  floating?: boolean;
  /**
   * How tinted regular glass is, 0..1: from clearer (less frost, a fainter
   * face) to milkier in light and darker in dark. Default 0.5.
   */
  tintAmount?: number;
  /** 0..1: how far the shadow has moved from resting glass's towards floating glass's. */
  shadowLift?: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Frost (Gaussian sigma, CSS px) of clear glass on floating panels, which carry text. */
export const SURFACE_CLEAR_PANEL_FROST = 3;

/** 0 at a control's size (64 px and under), 1 at a panel's (160 px and over). */
export function surfacePanelAmount(size: number): number {
  return clamp01((size - 64) / 96);
}

/** The rim, shared by both materials and both appearances. */
const RIM = { bezel: 15, pull: 1 / 3, falloff: 2.5, dispersion: 0.22 } as const;

/** The lighting, per appearance. */
const LIGHTING = {
  light: { shine: 0.165, sheen: 0.099, hairline: 0.34, hairlineCap: 0.3, pressLight: 0.3 },
  dark: { shine: 0.22, sheen: 0.0825, hairline: 0.34, hairlineCap: 0, pressLight: 0.18 },
} as const;

/** Regular glass's face, per appearance, at tint amount 0.5. */
const FACE = {
  light: { frost: 10, lift: 128 / 255, gain: 0.55, curve: 0.06, saturation: 1.08 },
  dark: { frost: 10, lift: 20 / 255, gain: 0.86, curve: 0.42, saturation: 1.28 },
} as const;

/** Frost is averaged in a gamma that favours the lighter (light) or darker (dark) detail. */
const FROST_GAMMA = { light: 1.4, dark: 0.8 } as const;

interface Shadow {
  shadow: number;
  shadowX: number;
  shadowY: number;
  shadowBlur: number;
  shadowSpread: number;
}

/** Controls cast a faint, tight shadow; larger glass a softer, wider one. */
function restingShadow(panel: number): Shadow {
  return {
    shadow: lerp(0.012, 0.06, panel),
    shadowX: 0,
    shadowY: lerp(7, 8, panel),
    shadowBlur: lerp(2.2, 12, panel) * 2,
    shadowSpread: 0,
  };
}

/** An open panel's shadow. */
function floatingShadow(dark: boolean): Shadow {
  return { shadow: dark ? 0.18 : 0.12, shadowX: 0, shadowY: 8, shadowBlur: 48, shadowSpread: 0 };
}

function mixShadow(a: Shadow, b: Shadow, t: number): Shadow {
  return {
    shadow: lerp(a.shadow, b.shadow, t),
    shadowX: lerp(a.shadowX, b.shadowX, t),
    shadowY: lerp(a.shadowY, b.shadowY, t),
    shadowBlur: lerp(a.shadowBlur, b.shadowBlur, t),
    shadowSpread: lerp(a.shadowSpread, b.shadowSpread, t),
  };
}

const finiteOr = (value: number | undefined, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/**
 * The default look of a surface: a material on a light or a dark page, for
 * a box of this size. Every number can be changed afterwards.
 *
 * @example
 * const look = glassSurfaceLook({ appearance: "dark", width: 120, height: 44 });
 */
export function glassSurfaceLook(options: GlassSurfaceLookOptions = {}): GlassSurfaceLook {
  const appearance = options.appearance === "dark" ? "dark" : "light";
  const dark = appearance === "dark";
  const floating = options.floating === true;
  const shorter = Math.max(1, Math.min(finiteOr(options.width, 0), finiteOr(options.height, 0)));
  const panel = floating ? 1 : surfacePanelAmount(shorter);
  const lifted = clamp01(finiteOr(options.shadowLift, 0));
  const shadow = floating
    ? floatingShadow(dark)
    : lifted > 0
      ? mixShadow(restingShadow(panel), floatingShadow(dark), lifted)
      : restingShadow(panel);
  const shared = {
    smoothing: 1,
    frostGamma: FROST_GAMMA[appearance],
    dim: 0,
    tintColorR: 1,
    tintColorG: 1,
    tintColorB: 1,
    tintColor: 0,
    hairlineWidth: 0.85,
    ...shadow,
    ...LENS_LOOK_DEFAULTS,
  };

  if (options.material === "clear") {
    return {
      ...shared,
      frost: floating ? SURFACE_CLEAR_PANEL_FROST : 0,
      ...RIM,
      lift: 0,
      gain: 1,
      curve: 0,
      saturation: 1,
      ...LIGHTING[appearance],
    };
  }

  // The amount moves the face around the default (its middle): towards less frost and a
  // fainter face at the clear end, more frost and a stronger face at the tinted end.
  const face = FACE[appearance];
  const t = clamp01(finiteOr(options.tintAmount, 0.5)) - 0.5;
  const range = 1 - (dark ? 0.3 : 0.5) * t;
  return {
    ...shared,
    frost: face.frost * (1 + 0.8 * t),
    ...RIM,
    // The bend without colour fringes: those are clear glass's.
    dispersion: 0,
    lift: dark ? face.lift : clamp01(face.lift * (1 + 0.5 * t)),
    // Scale the whole curve so that increasing tint can't invert the highlights.
    gain: face.gain * range,
    curve: face.curve * range,
    saturation: face.saturation * (1 - 0.4 * t),
    ...LIGHTING[appearance],
    shine: dark ? 0.275 : 0.198,
    hairline: dark ? 0.46 : 0.38,
  };
}

/** Every number of the look once, in the order `GlassSurfaceLook` lists them. */
const KEY_ORDER = {
  smoothing: 0,
  frost: 0,
  frostGamma: 0,
  dim: 0,
  bezel: 0,
  pull: 0,
  falloff: 0,
  dispersion: 0,
  lift: 0,
  gain: 0,
  curve: 0,
  saturation: 0,
  tintColorR: 0,
  tintColorG: 0,
  tintColorB: 0,
  tintColor: 0,
  shine: 0,
  sheen: 0,
  pressLight: 0,
  hairline: 0,
  hairlineCap: 0,
  hairlineWidth: 0,
  shadow: 0,
  shadowX: 0,
  shadowY: 0,
  shadowBlur: 0,
  shadowSpread: 0,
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
} satisfies Record<GlassSurfaceLookKey, 0>;

export const GLASS_SURFACE_LOOK_KEYS = Object.keys(KEY_ORDER) as GlassSurfaceLookKey[];

/**
 * What a glass lens's settings say about a surface's look: the ones the two
 * share, where `lens` gives a finite number (as `glassThumbOpticsFromLens`).
 */
export function glassSurfaceOpticsFromLens(
  lens: Partial<LensParams> | null | undefined,
): Partial<Pick<GlassSurfaceLook, GlassThumbOpticsKey>> {
  const optics: Partial<Pick<GlassSurfaceLook, GlassThumbOpticsKey>> = {};
  if (!lens) return optics;
  for (const key of GLASS_THUMB_OPTICS_KEYS) {
    const value = lens[key];
    if (typeof value === "number" && Number.isFinite(value)) optics[key] = value;
  }
  return optics;
}

/** The default look with `overrides` laid over it; values that are not finite numbers are ignored. */
export function resolveGlassSurfaceLook(
  options: GlassSurfaceLookOptions = {},
  overrides?: Partial<GlassSurfaceLook> | null,
): GlassSurfaceLook {
  const look = glassSurfaceLook(options);
  if (!overrides) return look;
  for (const key of GLASS_SURFACE_LOOK_KEYS) {
    const value = overrides[key];
    if (typeof value === "number" && Number.isFinite(value)) look[key] = value;
  }
  return look;
}

/**
 * A look between two: every number `t` of the way from `from` to `to`
 * (0 is `from`, 1 is `to`, and nothing past either). For a surface that
 * becomes another, such as a button that grows into a menu.
 */
export function mixGlassSurfaceLook(
  from: GlassSurfaceLook,
  to: GlassSurfaceLook,
  t: number,
): GlassSurfaceLook {
  const amount = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  if (amount === 0) return from;
  if (amount === 1) return to;
  const look = { ...from };
  for (const key of GLASS_SURFACE_LOOK_KEYS) look[key] = from[key] + (to[key] - from[key]) * amount;
  return look;
}

/** One draw of a surface: its look, how much of it is there, and the press light in it. */
export interface GlassSurfaceDraw {
  look: GlassSurfaceLook;
  /**
   * 0..1: how much of the body is there. Default 1. The shadow shows through
   * a body that is partly there; for a plain fade, fade the element instead.
   */
  alpha?: number;
  /** 0..1: the light a press gathers in the glass. Default 0. */
  light?: number;
  /** A glass tint over the surface (`glassThumbTint`). Without one the surface is its look alone. */
  tint?: GlassThumbTint | null;
}

/**
 * How far the surface pass draws past the surface's box, CSS px: the
 * hairline and the shadow.
 */
export function surfaceBleed(
  look: Pick<
    GlassSurfaceLook,
    "shadow" | "shadowX" | "shadowY" | "shadowBlur" | "shadowSpread" | "hairlineWidth"
  >,
): number {
  let reach = Math.max(2, look.hairlineWidth + 1);
  if (look.shadow > 0) {
    const sigma = Math.max(0, look.shadowBlur) / 2;
    reach = Math.max(
      reach,
      2.5 * sigma + Math.max(Math.abs(look.shadowX), Math.abs(look.shadowY)) + Math.max(0, look.shadowSpread),
    );
  }
  return Math.ceil(reach);
}

/** The frost's Gaussian sigma, CSS px: never negative, 0 when it is not a number. */
export function surfaceFrost(look: Pick<GlassSurfaceLook, "frost">): number {
  return Number.isFinite(look.frost) ? Math.max(0, look.frost) : 0;
}

/**
 * The gamma the frost is averaged in. 1 (plain averaging) when nothing is
 * blurred or when it is not a usable number.
 */
export function surfaceFrostGamma(
  look: Pick<GlassSurfaceLook, "frost" | "frostGamma" | "blur">,
  pixelRatio = 1,
): number {
  if (surfaceBlurRadiusPx(look, pixelRatio) <= 0) return 1;
  const gamma = look.frostGamma;
  return Number.isFinite(gamma) && gamma > 0 ? Math.min(4, Math.max(0.25, gamma)) : 1;
}

/**
 * What the scene behind a surface is blurred by, as the renderers count a
 * blur: the radius, in scene pixels, of the box whose variance is the
 * frost's Gaussian's plus the look's own `blur`'s.
 */
export function surfaceBlurRadiusPx(
  look: Pick<GlassSurfaceLook, "frost" | "blur">,
  pixelRatio: number,
): number {
  const ratio = pixelRatio > 0 && Number.isFinite(pixelRatio) ? pixelRatio : 1;
  const sigma = surfaceFrost(look) * ratio;
  const { min, max } = LENS_PARAM_LIMITS.blur;
  const blur = Number.isFinite(look.blur) ? Math.min(Math.max(look.blur, min), max) : 0;
  // A box of radius r has variance r (r + 1) / 3 (`boxMatchedSigma`).
  const box = Math.round(blur * ratio);
  const variance = sigma * sigma + (box * (box + 1)) / 3;
  if (variance <= 0) return 0;
  return Math.round((-1 + Math.sqrt(1 + 12 * variance)) / 2);
}
