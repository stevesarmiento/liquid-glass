import { normalizeLensParams } from "../../engine/defaults";
import type { LensParams, LensPosition, LiquidGlassEngine, LiquidGlassRenderMode } from "../../engine/types";
import { resolveGlassTint, type GlassTint } from "../../render/tints";
import { isSafari } from "../is-safari";
import {
  DEFAULT_MERGED_BLEND,
  type LensInstanceInput,
  type LiquidGlassControllerOptions,
  type LiquidGlassControllerStats,
  type LiquidGlassRenderer,
} from "./types";

/**
 * The controller's options with every default filled in, and the choice of
 * renderer that follows from them. Pure: no DOM is read or written here.
 */

export interface NormalizedLensInstance {
  position: Required<LensPosition>;
  width: number;
  height: number;
  radius: number;
}

export interface NormalizedControllerState {
  container: HTMLElement;
  source?: HTMLElement;
  target?: HTMLElement;
  lens: LensParams;
  position: Required<LensPosition>;
  lenses?: NormalizedLensInstance[];
  blend: number;
  tint?: GlassTint;
  engine: LiquidGlassEngine;
  mode: LiquidGlassRenderMode;
  renderer: LiquidGlassRenderer;
  sourceImageUrl?: string;
  safariRefresh: boolean;
  respectReducedTransparency: boolean;
  onStats?: (stats: LiquidGlassControllerStats) => void;
}

export function normalizeOptions(
  options: LiquidGlassControllerOptions & { engine: LiquidGlassEngine },
): NormalizedControllerState {
  const lens = normalizeLensParams(options.lens);
  return {
    container: options.container,
    source: options.source,
    target: options.target,
    engine: options.engine,
    onStats: options.onStats,
    sourceImageUrl: options.sourceImageUrl,
    lens,
    mode: options.mode ?? "source",
    renderer: options.renderer ?? "auto",
    position: {
      x: options.position?.x ?? 0.5,
      y: options.position?.y ?? 0.5,
      unit: options.position?.unit ?? "normalized",
    },
    // Merged maps support up to 4 lenses; extra entries are ignored.
    lenses: options.lenses
      ? options.lenses.slice(0, 4).map((input) => normalizeLensInstance(input, lens))
      : undefined,
    blend: Math.max(0, options.blend ?? DEFAULT_MERGED_BLEND),
    tint: options.tint ? resolveGlassTint(options.tint) : undefined,
    safariRefresh: options.safariRefresh ?? isSafari(),
    respectReducedTransparency: options.respectReducedTransparency ?? true,
  };
}

function normalizeLensInstance(input: LensInstanceInput, lens: LensParams): NormalizedLensInstance {
  const width = Math.max(1, input.width ?? lens.width);
  const height = Math.max(1, input.height ?? lens.height);
  return {
    position: {
      x: input.position.x,
      y: input.position.y,
      unit: input.position.unit ?? "normalized",
    },
    width,
    height,
    radius: Math.max(0, Math.min(input.radius ?? lens.radius, width / 2, height / 2)),
  };
}

/** Shared optics + one instance's geometry (used by the single-lens path). */
export function lensParamsForInstance(lens: LensParams, instance: NormalizedLensInstance): LensParams {
  return normalizeLensParams({
    ...lens,
    width: instance.width,
    height: instance.height,
    radius: instance.radius,
  });
}

export function resolveRenderer(state: NormalizedControllerState): Exclude<LiquidGlassRenderer, "auto"> {
  if (state.renderer !== "auto") return state.renderer;
  // Where auto used to pick the CPU canvas (Safari + target + image scene),
  // prefer WebGL; apply() downgrades to "canvas" when creation fails.
  if (state.mode === "target" && state.sourceImageUrl && isSafari()) return "webgl";
  return "svg";
}

/**
 * Merged mode needs a pixel-readable scene, so it always renders through the
 * webgl/canvas overlay (on all browsers, not just Safari). Returns null when
 * merged rendering is impossible (svg renderer, or no image scene).
 */
export function resolveMergedRenderer(state: NormalizedControllerState): "webgl" | "canvas" | null {
  if (!state.sourceImageUrl || state.renderer === "svg") return null;
  return state.renderer === "canvas" ? "canvas" : "webgl";
}
