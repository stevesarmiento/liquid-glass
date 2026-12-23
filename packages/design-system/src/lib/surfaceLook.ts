import {
  glassSurfaceOpticsFromLens,
  parseCssColor,
  resolveGlassSurfaceLook,
  type GlassSurfaceAppearance,
  type GlassSurfaceLook,
  type GlassSurfaceMaterial,
  type LensParams,
} from "liquid-glass";

import { thumbBlurFromSurface } from "./thumbLook";

/**
 * The glass look with some of its numbers replaced. Every number is listed
 * on `GlassSurfaceLook` (liquid-glass); what is left out keeps its default.
 * That includes the library's own lens over the look (`scaleX`, `scaleY`,
 * `depth`, `splay`, `chroma`, `glow`, `edge`, `blur`, ...), off by default.
 */
export interface GlassSurfaceLookOptions extends Partial<GlassSurfaceLook> {
  /**
   * "regular" glass is frosted and toned; "clear" glass is neither, and
   * splits colours at its rim. Without it the component decides.
   */
  material?: GlassSurfaceMaterial;
  /**
   * Which defaults to start from. Without it the component decides from the
   * surface behind it: "dark" on a dark one.
   */
  appearance?: GlassSurfaceAppearance;
  /** How tinted regular glass is, 0..1: from clearer to milkier (light) or darker (dark). Default 0.5. */
  tintAmount?: number;
}

/**
 * How a button, a dropdown or a dialog looks.
 *
 * - "glass" (the default): one body of glass, frosted, bent at the rim,
 *   with its lighting, hairline and shadow, that grows and lights up under
 *   a press. Drawn and moved the way unzoid/liquid-glass does it (ported;
 *   see liquid-glass's THIRD_PARTY_NOTICES.md).
 * - a settings object: that look with numbers replaced. This is what the
 *   playground's look lab edits.
 * - "classic": the look these components had before: a clear pill over a
 *   displacement map.
 */
export type GlassSurfaceLookProp = "classic" | "glass" | GlassSurfaceLookOptions;

/** What a component brings to its look, under what the look's own settings say. */
export interface SurfaceLookContext {
  /** The surface's box, CSS px: larger glass casts a softer shadow. */
  width: number;
  height: number;
  /** The page behind it. */
  appearance?: GlassSurfaceAppearance;
  /** The component's material when the look names none. */
  material?: GlassSurfaceMaterial;
  /** Glass that floats above the content (a menu, a dialog). */
  floating?: boolean;
  /** A CSS colour laid over the face (a tinted button's accent); its alpha scales `colorAmount`. */
  color?: string | null;
  /** How much of `color`, 0..1. */
  colorAmount?: number;
  /** The component's `glassLens`: the settings it shares with a look go over the defaults. */
  lens?: Partial<LensParams> | null;
  /** The component's `glassSurfaceBlur`: added to the frost, under `lens.blur`. */
  surfaceBlur?: number | string | null;
}

/**
 * Every number of the look a prop stands for. Null for the classic look,
 * which has none.
 *
 * From the bottom up: the material's defaults, the component's colour, its
 * `glassSurfaceBlur`, its `glassLens`, and the numbers a settings object
 * gives itself.
 */
export function resolveSurfaceLook(
  look: GlassSurfaceLookProp | undefined,
  context: SurfaceLookContext,
): GlassSurfaceLook | null {
  if (look === "classic") return null;
  const settings: GlassSurfaceLookOptions = look === undefined || look === "glass" ? {} : look;
  const { material, appearance, tintAmount, ...overrides } = settings;
  const given: Partial<GlassSurfaceLook> = {
    ...surfaceColor(context.color, context.colorAmount),
    ...thumbBlurFromSurface(context.surfaceBlur),
    ...glassSurfaceOpticsFromLens(context.lens),
  };
  // A number the settings leave out, or give as something that is not one, keeps what is under it.
  for (const [key, value] of Object.entries(overrides)) {
    if (typeof value === "number" && Number.isFinite(value)) given[key as keyof GlassSurfaceLook] = value;
  }
  return resolveGlassSurfaceLook(
    {
      material: material ?? context.material,
      appearance: appearance ?? context.appearance,
      width: context.width,
      height: context.height,
      floating: context.floating,
      tintAmount,
    },
    given,
  );
}

/** A CSS colour as the look's `tintColor*` numbers. Nothing for no colour, or one that cannot be read. */
export function surfaceColor(
  color: string | null | undefined,
  amount = 1,
): Partial<Pick<GlassSurfaceLook, "tintColorR" | "tintColorG" | "tintColorB" | "tintColor">> {
  const parsed = color ? parseCssColor(color) : null;
  if (!parsed) return {};
  const [r, g, b, alpha] = parsed;
  const strength = Math.min(1, Math.max(0, amount * alpha));
  if (!(strength > 0)) return {};
  return { tintColorR: r, tintColorG: g, tintColorB: b, tintColor: strength };
}
