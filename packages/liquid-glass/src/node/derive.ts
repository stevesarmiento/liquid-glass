import { DEFAULT_LENS_PARAMS, autoMapSize, normalizeLensParams } from "../engine/defaults";
import type { LensParams, ResolvedLensParams } from "../engine/types";
import type { GlassRendererMode } from "../render/cpu/local-canvas";
import type { GlassTint } from "../render/tints";
import type { GlassQualityLevel } from "../scene/quality";

/**
 * What a glass node works out from its options before it draws. Pure: the
 * React `GlassNode` and the vanilla `createGlassNode` both read these, so
 * the two cannot drift apart.
 */

/**
 * The lens a node draws with. When the caller does not pin `mapSize` it
 * follows the lens size in device pixels, so small controls get small
 * (cheap) maps. The quality governor halves that from level 1 and drops
 * chromatic separation (one refraction sample instead of three) from level 2.
 */
export function resolveNodeLens(
  input: Partial<LensParams> | undefined,
  qualityLevel: GlassQualityLevel,
  pixelRatio: number,
): ResolvedLensParams {
  const lens = input ?? {};
  const quality = qualityLevel >= 2 ? { chroma: 0 } : null;
  if (lens.mapSize !== undefined) return normalizeLensParams({ ...lens, ...quality });
  const width = lens.width ?? DEFAULT_LENS_PARAMS.width;
  const height = lens.height ?? DEFAULT_LENS_PARAMS.height;
  const mapSize = Math.max(32, autoMapSize(width, height, pixelRatio) / (qualityLevel >= 1 ? 2 : 1));
  return normalizeLensParams({ ...lens, ...quality, mapSize });
}

/**
 * Which element draws the glass: an SVG filter over live DOM, or a canvas.
 * "webgl" draws into the canvas too; GPU or CPU is decided at draw time.
 */
export function resolveNodeRenderer(input: {
  renderer: GlassRendererMode;
  isSafari: boolean;
  hasCanvasSource: boolean;
  hasSvgSource: boolean;
}): "svg" | "canvas" {
  if (input.renderer === "svg") return "svg";
  if (input.renderer === "canvas" || input.renderer === "webgl") return "canvas";
  if (input.isSafari && input.hasCanvasSource) return "canvas";
  if (input.hasSvgSource) return "svg";
  return "canvas";
}

/**
 * Whether a canvas draw should try the shared GPU compositor first. Not
 * once it has failed for this node, and not when the CPU canvas was asked for.
 */
export function nodeUsesWebgl(
  activeRenderer: "svg" | "canvas",
  renderer: GlassRendererMode,
  webglFailed: boolean,
): boolean {
  return activeRenderer === "canvas" && !webglFailed && (renderer === "auto" || renderer === "webgl");
}

/**
 * Names the content of a node's source scene, so the GPU path can skip the
 * source redraw, the upload and the blur when it has not changed. The lens
 * position is part of it: a source may read it while drawing. Undefined
 * without a `sourceVersion`: the scene is then redrawn every time.
 */
export function nodeSceneKey(
  sourceVersion: string | number | undefined,
  lensX: number,
  lensY: number,
  sourceZoom: number,
): string | undefined {
  return sourceVersion !== undefined ? `v:${sourceVersion}|${lensX},${lensY}|z:${sourceZoom}` : undefined;
}

function cssLength(value: number | string): string {
  return typeof value === "number" ? `${Math.max(0, value)}px` : value;
}

function percent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`;
}

function degrees(value: number): string {
  return `${Math.round(value * 100) / 100}deg`;
}

/**
 * The custom properties a node's surface is styled with: its tint, and the
 * radius and shine that follow the lens.
 */
export function nodeSurfaceVariables(
  tint: GlassTint,
  lens: Pick<ResolvedLensParams, "width" | "height" | "radius">,
  surfaceBlur: number | string,
): Record<`--lg-glass-${string}`, string | number> {
  return {
    "--lg-glass-bg": tint.background,
    "--lg-glass-border": tint.border,
    "--lg-glass-highlight": tint.highlight,
    "--lg-glass-highlight-width": percent(tint.highlightWidth),
    "--lg-glass-highlight-height": percent(tint.highlightHeight),
    "--lg-glass-highlight-core": percent(tint.highlightCore),
    "--lg-glass-highlight-spread": percent(tint.highlightSpread),
    "--lg-glass-highlight-rotation": degrees(tint.highlightRotation),
    "--lg-glass-highlight-x": percent(tint.highlightX),
    "--lg-glass-highlight-y": percent(tint.highlightY),
    "--lg-glass-radius": cssLength(lens.radius),
    "--lg-glass-shine-blur": `${Math.max(2, Math.min(10, Math.min(lens.width, lens.height) * 0.15))}px`,
    "--lg-glass-saturation": tint.saturation,
    "--lg-glass-shadow": tint.shadow,
    "--lg-glass-surface-blur": cssLength(surfaceBlur),
  };
}
