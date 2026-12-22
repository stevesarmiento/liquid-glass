import {
  parseCssColor,
  resolveGlassThumbLook,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLook,
} from "liquid-glass";

/**
 * The lens look with some of its numbers replaced. Every number is listed
 * on `GlassThumbLook` (liquid-glass); what is left out keeps its default.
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
 */
export function resolveThumbLook(
  look: GlassThumbLookProp | undefined,
  kind: GlassThumbKind,
  surface: GlassThumbAppearance = "light",
): GlassThumbLook | null {
  if (look === "classic") return null;
  if (look === undefined || look === "lens") return resolveGlassThumbLook(kind, surface);
  const { appearance, ...overrides } = look;
  return resolveGlassThumbLook(kind, appearance ?? surface, overrides);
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
