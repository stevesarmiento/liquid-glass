import type { ChangeEventHandler, CSSProperties, InputHTMLAttributes, ReactNode } from "react";
import type {
  GlassRendererMode,
  GlassTint,
  GlassTintInput,
  GlassTintName,
  LensParams,
  LiquidGlassEngineMode,
} from "liquid-glass";
import type { GlassBackdrop } from "../../../lib/backdrop";
import type { GlassThumbLookProp } from "../../../lib/thumbLook";
import type { GlassComponentSize } from "../sizes";

export interface GlassSliderProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "children" | "defaultValue" | "max" | "min" | "onChange" | "size" | "type" | "value"
> {
  /** Holds the active glass stage for demos or externally controlled interactions. */
  active?: boolean;
  /**
   * Uniform zoom of the glass source about the lens center (< 1 zooms out,
   * showing a literal minified view of the track + surround; the lens optics
   * then only carry edge character). Default 1.
   */
  glassSourceZoom?: number;
  /**
   * Same-origin image painted into the glass refraction source (CSS cover
   * semantics against the anchor, like GlassButton's backdrop) so the glass
   * refracts real content instead of a flat sampled surface color. Forces
   * the canvas/webgl render path.
   */
  glassBackdrop?: GlassBackdrop;
  /** Initial value for uncontrolled sliders. */
  defaultValue?: number;
  /** Label rendered above the slider. */
  label?: ReactNode;
  /** Maximum slider value. */
  max?: number;
  /** Minimum slider value. */
  min?: number;
  /** Native change handler for the underlying range input. */
  onChange?: ChangeEventHandler<HTMLInputElement>;
  /** Numeric value callback for controlled or uncontrolled usage. */
  onValueChange?: (value: number) => void;
  /** Displays the current value beside the label. */
  showValue?: boolean;
  /** Preset size for the slider geometry. Manual sizing props override preset values. */
  size?: GlassComponentSize;
  /** Width of the full slider control. */
  sliderWidth?: CSSProperties["width"];
  /** Height of the slider interaction area. */
  controlHeight?: number;
  /** Height of the slider track. */
  trackHeight?: number;
  /** Formats the displayed value when `showValue` is enabled. */
  valueFormatter?: (value: number) => ReactNode;
  /** Controlled slider value. */
  value?: number;
  /** Glass lens tuning for the thumb node. */
  glassLens?: Partial<LensParams>;
  /**
   * How the thumb looks. "lens" (default): a white thumb that lifts into a
   * clear lens while it is held, drawn and moved the way unzoid/liquid-glass
   * does it. A settings object is that look with numbers replaced (see
   * `GlassThumbLookOptions`). "classic" is the look from before: a clear
   * pill over a displacement map.
   *
   * With the lens look, `glassLens` gives the resting thumb's `width` and
   * `height`, and its optics go over the look as the library's own lens:
   * `scaleX`, `scaleY`, `depth`, `dome`, `splay`, `maxSlope`, `chroma`,
   * `glow`, `edge` (with `glowSpread`, `glowExponent`, `edgeExponent`,
   * `specularRotation`) and `blur`. None of them is set by default, so the
   * look is unchanged until you give one; the same numbers in a `thumbLook`
   * settings object win. `glassSourceZoom`, `glassTint`, `glassSurfaceBlur`,
   * `materialDeformation` and `materialLag` apply too (see each).
   * `engineMode` does nothing: the lens has no displacement map for an
   * engine to work out.
   */
  thumbLook?: GlassThumbLookProp;
  /** Color used for the filled portion of the slider track. */
  fillColor?: CSSProperties["backgroundColor"];
  /** Color used for the unfilled slider track. */
  trackColor?: CSSProperties["backgroundColor"];
  /**
   * Dynamic tint forwarded to the glass thumb node. With the lens look it
   * tints the lifted lens: its fill, border, highlight and saturation, and
   * the colour and strength of its shadow (a shadow opacity of 0.28, the
   * default, leaves the look's own). Not set, the lens is its look alone;
   * the resting thumb stays white.
   */
  glassTint?: GlassTintName | GlassTintInput | GlassTint;
  /**
   * Optional frosted background blur in px for the glass thumb surface.
   * Defaults to 0. With the lens look it is the look's `blur` (a number or a
   * px length), unless `glassLens` or `thumbLook` gives one.
   */
  glassSurfaceBlur?: number | string;
  /**
   * Enables the liquid material deformation: dragging past the track ends
   * stretches the thumb with rubberband resistance and releasing it bounces
   * back through an underdamped spring. Keyboard interactions never deform,
   * and `prefers-reduced-motion: reduce` disables it regardless of this prop.
   * Defaults to true. With the lens look, false keeps the lifted lens's
   * shape still and on the thumb: no pull past an end, nothing that follows
   * its speed.
   */
  materialDeformation?: boolean;
  /**
   * Adds a subtle velocity-based stretch while dragging anywhere on the
   * track (capped at ~40% of the apex deformation) so the material carries a
   * hint of inertia. Requires `materialDeformation`. Defaults to true. With
   * the lens look, false leaves out the lens lengthening and trailing behind
   * the thumb with its speed; it still pulls past an end.
   */
  materialLag?: boolean;
  /** Engine mode forwarded to liquid-glass. */
  engineMode?: LiquidGlassEngineMode;
  /** Renderer mode forwarded to liquid-glass. */
  renderer?: GlassRendererMode;
}
