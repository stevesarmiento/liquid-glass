import {
  glassThumbOpticsFromLens,
  parseCssColor,
  resolveGlassThumbLook,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLook,
  type LensParams,
} from "liquid-glass";

/**
 * The lens look with some of its numbers replaced. Every number is listed
 * on `GlassThumbLook` (liquid-glass); what is left out keeps its default.
 * That includes the library's own lens over the look (`scaleX`, `scaleY`,
 * `depth`, `splay`, `chroma`, `glow`, `edge`, `blur`, ...), off by default.
 */
export interface GlassThumbLookOptions extends Partial<GlassThumbLook> {
  /**
   * Which defaults to start from. Without it the control decides from the
   * surface behind it: "dark" on a dark one.
   */
  appearance?: GlassThumbAppearance;
}

/**
 * How the thumb of a switch or a slider looks.
 *
 * - "lens" (the default): at rest a white thumb; held, it lifts into a clear
 *   lens that grows past the track, bends what is under it, and stretches
 *   with its speed. Drawn and moved the way unzoid/liquid-glass does it
 *   (ported; see liquid-glass's THIRD_PARTY_NOTICES.md).
 * - a settings object: the lens look with numbers replaced. This is what the
 *   playground's look lab edits.
 * - "classic": the look these components had before: a clear pill over a
 *   displacement map.
 */
export type GlassThumbLookProp = "classic" | "lens" | GlassThumbLookOptions;

/**
 * Every number of the look a prop stands for, on a surface of the given
 * appearance. Null for the classic look, which has none.
 *
 * `lens` is the control's `glassLens`: the settings it shares with a look
 * (displacement, chroma, glow, edge, blur and their shape) go over the
 * defaults, and under the numbers a settings object gives itself.
 */
export function resolveThumbLook(
  look: GlassThumbLookProp | undefined,
  kind: GlassThumbKind,
  surface: GlassThumbAppearance = "light",
  lens?: Partial<LensParams> | null,
): GlassThumbLook | null {
  if (look === "classic") return null;
  const optics = glassThumbOpticsFromLens(lens);
  if (look === undefined || look === "lens") return resolveGlassThumbLook(kind, surface, optics);
  const { appearance, ...overrides } = look;
  // A number the settings leave out, or give as something that is not one, keeps the lens's.
  const given: Partial<GlassThumbLook> = { ...optics };
  for (const [key, value] of Object.entries(overrides)) {
    if (typeof value === "number" && Number.isFinite(value)) given[key as keyof GlassThumbLook] = value;
  }
  return resolveGlassThumbLook(kind, appearance ?? surface, given);
}

const linear = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** Below this relative luminance a surface counts as dark (mid grey is 0.18). */
const DARK_BELOW = 0.18;

/**
 * Whether a surface of this CSS colour wants the light or the dark look. A
 * see-through colour is taken over white; one that cannot be read (a named
 * colour, a gradient) counts as light.
 */
export function surfaceAppearance(color: string | null | undefined): GlassThumbAppearance {
  const parsed = color ? parseCssColor(color) : null;
  if (!parsed) return "light";
  const [r, g, b, alpha] = parsed;
  const over = (channel: number): number => channel * alpha + (1 - alpha);
  const luminance = 0.2126 * linear(over(r)) + 0.7152 * linear(over(g)) + 0.0722 * linear(over(b));
  return luminance < DARK_BELOW ? "dark" : "light";
}

/**
 * A control's `glassSurfaceBlur` as the look's `blur`: px, from a number or
 * a CSS px length. Nothing for no blur, or for a length that is not in px.
 * It goes under the control's `glassLens`, whose own `blur` wins.
 */
export function thumbBlurFromSurface(surfaceBlur: number | string | null | undefined): { blur?: number } {
  const px =
    typeof surfaceBlur === "number"
      ? surfaceBlur
      : typeof surfaceBlur === "string" && /^\s*[+-]?(\d+\.?\d*|\.\d+)(px)?\s*$/i.test(surfaceBlur)
        ? Number.parseFloat(surfaceBlur)
        : Number.NaN;
  return Number.isFinite(px) && px > 0 ? { blur: px } : {};
}
