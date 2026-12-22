import type { LensParams } from "liquid-glass";

/**
 * How the thumb of a switch or a slider looks while it is pressed.
 *
 * - "classic" (the default): the look these components have always had. The
 *   thumb swells into a clear pill with a pale border, and what is under it
 *   shows through almost undistorted, folded over at the very rim.
 * - "lens": the thumb lifts into a small magnifying-glass-in-reverse. What is
 *   under it is drawn smaller, pinched in from the rim, inside a dark
 *   hairline, with a lit edge at top and bottom, a soft shade inside the rim
 *   and a shadow underneath.
 *
 * A settings object is the lens look with its numbers replaced: what the
 * playground's look lab edits.
 *
 * Nothing here changes the engine or the shaders. The pinch is the existing
 * lens run outward (negative scale) with a deep falloff; the lighting is CSS
 * on the thumb, fed through custom properties whose fallbacks are the classic
 * values, so a component without a look renders exactly as before.
 */
export type GlassThumbLook = "classic" | "lens" | GlassThumbLookSettings;

export interface GlassThumbLookSettings {
  // --- Optics. Lengths are shares of the pressed thumb's short side. ---
  /** Sideways bend. Negative samples outward: the content is drawn smaller. */
  scaleX: number;
  /** Vertical bend. Negative samples outward. */
  scaleY: number;
  /** How far in from the rim the bend runs. 0.5 reaches the middle. */
  depth: number;
  /** Bulge of the face. 0 keeps the middle flat. */
  dome: number;
  /** Softening of what is seen through the thumb. */
  blur: number;
  /** Colour fringe at the rim (not a length). */
  chroma: number;
  /** Shape of the bend across the corners (not a length). */
  splay: number;
  /** Largest slope of the bend before it is reined in; high lets the rim fold. */
  maxSlope: number;
  /** Zoom of everything under the thumb about its centre. Below 1 draws it smaller. */
  sourceZoom: number;

  // --- Finish. Strengths are 0..1; lengths are shares of the short side unless they say px. ---
  /** Dark outline around the thumb. */
  hairline: number;
  /** Width of that outline, in px. */
  hairlineWidth: number;
  /** Bright edge caught at the top and the bottom. */
  gleam: number;
  /** Rim in the colour of the track under the thumb. */
  reflect: number;
  /** Shade just inside the rim. */
  shade: number;
  /** How far in that shade reaches. */
  shadeDepth: number;
  /** White veil over the whole face. */
  veil: number;
  /** Shadow under the thumb. */
  shadow: number;
  /** How far below the thumb the shadow falls. */
  shadowOffset: number;
  /** How soft the shadow is. */
  shadowBlur: number;
}

/** Which control the thumb belongs to: the two lenses bend differently. */
export type GlassThumbKind = "switch" | "slider";

/**
 * The lens look's numbers, per control. Tuned in the playground's look lab.
 *
 * - A switch's thumb sits on a track about its own size, so its lens draws
 *   the whole track smaller: an outward bend that reaches the middle.
 * - A slider's thumb rides a thin track, so its lens leaves the middle alone
 *   and bends hard in a narrow band at the rim, with a colour fringe there.
 */
export const GLASS_THUMB_LENS_LOOKS: Record<GlassThumbKind, GlassThumbLookSettings> = {
  switch: {
    scaleX: -0.55,
    scaleY: -0.4,
    depth: 0.45,
    dome: 0,
    blur: 0,
    chroma: 0.12,
    splay: 0.45,
    maxSlope: 100,
    sourceZoom: 1,

    hairline: 0.5,
    hairlineWidth: 0.85,
    gleam: 0.4,
    reflect: 0.3,
    shade: 0.28,
    shadeDepth: 0.26,
    veil: 0.04,
    shadow: 0.18,
    shadowOffset: 0.22,
    shadowBlur: 0.4,
  },
  slider: {
    scaleX: 0.4,
    scaleY: 0.4,
    depth: 0.16,
    dome: 0,
    blur: 0,
    chroma: 0.6,
    splay: 0.45,
    maxSlope: 100,
    sourceZoom: 1,

    hairline: 0.5,
    hairlineWidth: 0.85,
    gleam: 0.35,
    reflect: 0,
    shade: 0.08,
    shadeDepth: 0.22,
    veil: 0.08,
    shadow: 0.18,
    shadowOffset: 0.22,
    shadowBlur: 0.4,
  },
};

/** The settings a look stands for on this kind of control; null for the classic look. */
export function thumbLookSettings(
  look: GlassThumbLook | undefined,
  kind: GlassThumbKind,
): GlassThumbLookSettings | null {
  if (look === undefined || look === "classic") return null;
  return look === "lens" ? GLASS_THUMB_LENS_LOOKS[kind] : look;
}

export interface ResolvedThumbLook {
  /** Lens overrides, in px for a pressed thumb of the given size. */
  lens: Partial<LensParams>;
  /** Zoom of the source under the thumb. */
  sourceZoom: number;
  /** Custom properties for the component's root. */
  style: Record<string, string>;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const atLeast0 = (value: number): number => Math.max(0, Number.isFinite(value) ? value : 0);
const px = (value: number): string => `${Math.round(value * 100) / 100}px`;
const alpha = (value: number): string => String(Math.round(clamp01(value) * 1000) / 1000);

/**
 * What a look comes to for a pressed thumb `width` x `height` px: the lens
 * overrides, the source zoom and the custom properties. Null for the classic
 * look, which sets nothing.
 */
export function resolveThumbLook(
  look: GlassThumbLook | undefined,
  kind: GlassThumbKind,
  size: { width: number; height: number },
): ResolvedThumbLook | null {
  const settings = thumbLookSettings(look, kind);
  if (!settings) return null;
  const side = Math.max(1, Math.min(size.width, size.height));

  const outer = [
    `0 0 0 ${px(atLeast0(settings.hairlineWidth))} rgba(0, 0, 0, ${alpha(settings.hairline)})`,
    `0 ${px(settings.shadowOffset * side)} ${px(atLeast0(settings.shadowBlur) * side)} rgba(0, 0, 0, ${alpha(settings.shadow)})`,
  ];
  const reflect = `${Math.round(clamp01(settings.reflect) * 100)}%`;
  const inner = [
    // The light is above: a bright sliver at the top, a fainter one at the bottom.
    `inset 0 1px 0.5px rgba(255, 255, 255, ${alpha(settings.gleam)})`,
    `inset 0 -1px 0.5px rgba(255, 255, 255, ${alpha(clamp01(settings.gleam) * 0.7)})`,
    `inset 0 0 0 1.2px color-mix(in srgb, var(--lgds-thumb-accent, transparent) ${reflect}, transparent)`,
    `inset 0 0 ${px(atLeast0(settings.shadeDepth) * side)} rgba(0, 0, 0, ${alpha(settings.shade)})`,
  ];

  return {
    lens: {
      scaleX: settings.scaleX * side,
      scaleY: settings.scaleY * side,
      depth: atLeast0(settings.depth) * side,
      dome: atLeast0(settings.dome) * side,
      blur: atLeast0(settings.blur) * side,
      chroma: atLeast0(settings.chroma),
      splay: settings.splay,
      maxSlope: settings.maxSlope,
      // The finish lights the thumb; the map's own highlight would add a white band.
      glow: 0,
      edge: 0,
    },
    sourceZoom: settings.sourceZoom,
    style: {
      "--lgds-thumb-outer": outer.join(", "),
      "--lgds-thumb-inner": inner.join(", "),
      "--lgds-thumb-surface-bg": `rgba(255, 255, 255, ${alpha(settings.veil)})`,
      "--lgds-thumb-surface-border": "transparent",
      "--lgds-thumb-surface-shadow": "none",
    },
  };
}
