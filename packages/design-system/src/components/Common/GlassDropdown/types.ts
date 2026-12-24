import type { ReactNode, RefObject } from "react";
import type {
  GlassTint,
  GlassTintInput,
  GlassTintName,
  LensParams,
  LiquidGlassEngineMode
} from "liquid-glass";
import type { GlassPressHighlight } from "../press";
import type { GlassSurfaceLookProp } from "../../../lib/surfaceLook";

export interface GlassDropdownItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  onSelect?: () => void;
}

export type GlassDropdownPlacement = "bottom-start" | "bottom" | "bottom-end";

export interface GlassDropdownBackdrop {
  /** Same-origin image URL sliced into the goo refraction scene. */
  image: string;
  /**
   * Element the image visually covers (CSS `background-size: cover` semantics).
   * The scene slice is sampled with live `getBoundingClientRect` measurements,
   * so the goo refracts exactly the pixels behind the dropdown region.
   * Defaults to the dropdown's `offsetParent`.
   */
  anchor?: RefObject<HTMLElement | null>;
}

export interface GlassDropdownProps {
  /** Menu entries. Up to the caller to keep ids unique. */
  items: GlassDropdownItem[];
  /** Trigger content; defaults to an inline three-dots glyph. */
  icon?: ReactNode;
  /** Accessible name for the icon-only trigger. Defaults to "Open menu". */
  label?: string;
  /** Controlled open state. Leave undefined for uncontrolled. */
  open?: boolean;
  /** Initial open state when uncontrolled. */
  defaultOpen?: boolean;
  /** Fired on every open/close intent (also in controlled mode). */
  onOpenChange?: (open: boolean) => void;
  /** Fired when any enabled item is selected (after the item's own onSelect). */
  onSelect?: (item: GlassDropdownItem) => void;
  /** Trigger circle diameter in px. Defaults to 48. */
  triggerSize?: number;
  /** Menu panel width in px. Defaults to 224. */
  menuWidth?: number;
  /** Horizontal alignment of the menu against the trigger. Defaults to "bottom-start". */
  placement?: GlassDropdownPlacement;
  /** Top inset of the open menu over the trigger, in px. Defaults to 0 (menu replaces the button). */
  gap?: number;
  /** Smooth-union (goo) blend distance in px. Defaults to 36. */
  blend?: number;
  /**
   * Image backdrop the merged-lens goo refracts. REQUIRED for the liquid
   * morph: the merged WebGL renderer needs a pixel-readable scene. Without it
   * (or without WebGL2) the dropdown falls back to a CSS-animated glass panel.
   */
  glassBackdrop?: GlassDropdownBackdrop;
  /** Glass chrome tint (fill, border, rim light, shadow, saturation). */
  glassTint?: GlassTintName | GlassTintInput | GlassTint;
  /** Optics overrides for the shared merged-lens params. */
  glassLens?: Partial<LensParams>;
  /** Engine mode forwarded to liquid-glass. */
  engineMode?: LiquidGlassEngineMode;
  /**
   * Press highlight grade on the trigger. Both modes render IN the glass
   * (shader chrome: a brightness lift + a pointer-anchored interior light,
   * clipped by the blob so they morph with the deformed goo — never a DOM
   * overlay). "natural" (default) is the material's subtle response;
   * "additive" is the hotter, bloom-like grade.
   */
  pressHighlight?: GlassPressHighlight;
  /**
   * Enables the grab-the-material behavior on the open menu: press-and-drag
   * elastically deforms the menu lens (it stretches toward the pull, the goo
   * neck reacts) and springs back with a bounce on release. Defaults to true.
   */
  materialDeformation?: boolean;
  /**
   * How the dropdown looks. "glass" (the default) is one body of glass
   * (frosted, bent at the rim, lit, with a hairline and a shadow): the
   * button's, which grows into the menu when it opens. A settings object is
   * that look with numbers replaced (see `GlassSurfaceLookOptions`).
   * "classic" is the dropdown as it was before: two lenses over a
   * displacement map, joined by a neck.
   *
   * In the glass look light or dark glass follows the text's colour,
   * `glassLens` layers the library's lens over the look (only what it
   * names), `glassTint` lays over the glass, a `glassBackdrop` is what the
   * glass looks through but is not needed for it, `materialDeformation`
   * turns the press of a row on and off, and `blend`, `engineMode` and
   * `pressHighlight` do nothing.
   */
  surfaceLook?: GlassSurfaceLookProp;
  className?: string;
}
