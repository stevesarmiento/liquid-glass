import type { LensParams, LensPosition, LiquidGlassEngine, LiquidGlassRenderMode } from "../../engine/types";
import type { GlassTint, GlassTintInput, GlassTintName } from "../../render/tints";

/**
 * The controller's public types. They live here so the pieces of the
 * controller can share them; `scene/controller.ts` re-exports them all.
 */

export interface LiquidGlassControllerStats {
  activeEngine: "wasm" | "ts";
  activeRenderer: LiquidGlassRenderer;
  applyCount: number;
  domWrites: number;
  lastMapMs: number;
  lastApplyMs: number;
}

export type LiquidGlassRenderer = "auto" | "svg" | "canvas" | "webgl";

export interface LensInstanceInput {
  /** Same units handling as the top-level `position` option. */
  position: LensPosition;
  /** Defaults to the shared lens params' width. */
  width?: number;
  /** Defaults to the shared lens params' height. */
  height?: number;
  /** Defaults to the shared lens params' radius (clamped to the lens size). */
  radius?: number;
}

export interface LiquidGlassControllerOptions {
  container: HTMLElement;
  source?: HTMLElement;
  target?: HTMLElement;
  lens?: Partial<LensParams>;
  position?: LensPosition;
  engine?: LiquidGlassEngine;
  mode?: LiquidGlassRenderMode;
  /**
   * "svg" filters live DOM; "webgl"/"canvas" refract an image scene
   * (`sourceImageUrl`). "auto" (default) picks svg, except Safari + target
   * mode + image scene where it tries WebGL and falls back to the CPU canvas.
   * An explicit "webgl" also downgrades to "canvas" when WebGL2 is
   * unavailable or the context is lost.
   */
  renderer?: LiquidGlassRenderer;
  /**
   * Multiple lens instances sharing the optics of `lens`. Two or more
   * entries enable merged "liquid blend" (metaball) rendering, which needs a
   * pixel-readable scene: it requires `sourceImageUrl` and the webgl/canvas
   * renderers. With renderer "svg" or without an image scene, only the first
   * lens is rendered through the regular single-lens path (a dev-only warning
   * is logged once). A single entry behaves exactly like `position` (+ the
   * optional per-lens size overrides).
   */
  lenses?: LensInstanceInput[];
  /** Smooth-union blend distance for merged lenses, in px. Default 40. */
  blend?: number;
  /**
   * Glass chrome tint for merged (multi-lens) rendering. The WebGL shader
   * derives backdrop saturation, a tint fill, border band, angular rim
   * highlight, and a drop shadow from the merged blob SDF, so the chrome
   * merges with the metaball instead of being drawn as separate DOM circles
   * (the CPU canvas fallback draws the same saturation + fill + border +
   * shadow but shades the border flat — no rim highlight). Single-lens paths
   * ignore it.
   */
  tint?: GlassTintName | GlassTintInput | GlassTint;
  sourceImageUrl?: string;
  safariRefresh?: boolean;
  /**
   * When true (the default), honor `prefers-reduced-transparency: reduce` by
   * skipping the displacement filter entirely.
   */
  respectReducedTransparency?: boolean;
  /**
   * When true (the default), defer applies while the container is offscreen
   * or the tab is hidden; the deferred apply runs on re-entry.
   */
  pauseOffscreen?: boolean;
  onStats?: (stats: LiquidGlassControllerStats) => void;
}

export interface LiquidGlassController {
  readonly stats: LiquidGlassControllerStats;
  update(next: Partial<LiquidGlassControllerOptions>): void;
  setPosition(position: LensPosition): void;
  /**
   * Fast path for dragging one lens of a multi-lens setup. Index 0 also works
   * in single-lens mode (alias of `setPosition`).
   */
  setLensPosition(index: number, position: LensPosition): void;
  destroy(): void;
}

/** Default smooth-union blend distance (px) for merged multi-lens scenes. */
export const DEFAULT_MERGED_BLEND = 40;
