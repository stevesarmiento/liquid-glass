import type { LensParams, MergedMapInput } from "../../engine/types";
import type { NormalizedLensInstance } from "./state";

/**
 * Where merged lenses sit: the one rectangle of the container that every
 * lens (and its margin) falls inside, and each lens placed within it. Pure
 * geometry: the caller measures the container.
 */
export interface MergedLayout {
  /** Each lens's centre in container px, not rounded. */
  centers: Array<{ cx: number; cy: number }>;
  /** The region in container px. `radius` is always 0: the map carries the shape. */
  geometry: { left: number; top: number; width: number; height: number; radius: number };
  /** What the merged map is generated from: the lenses in region px. */
  input: MergedMapInput;
  /**
   * Per-lens rects (centre and half size, region px). They anchor the
   * chrome's interior highlight glow to each lens box, like the CSS
   * chrome's per-element radial gradient.
   */
  lensRects: Array<{ x: number; y: number; halfW: number; halfH: number }>;
}

export interface MergedLayoutInput {
  /** The container's measured size, in px. */
  containerWidth: number;
  containerHeight: number;
  lenses: readonly NormalizedLensInstance[];
  /** Shared optics of every lens. */
  lens: LensParams;
  /** Smooth-union blend distance, in px. */
  blend: number;
  /**
   * How far the region reaches past the lens boxes on every side, in px:
   * the blend distance plus the bleed (displacement and blur tails) plus
   * the drop shadow's reach, so none of them is clipped at the region edge.
   */
  margin: number;
}

/**
 * The region is the bounding box of the lens boxes grown by `margin` and
 * clamped to the container (never smaller than 1px either way).
 */
export function layoutMergedLenses(input: MergedLayoutInput): MergedLayout {
  const containerWidth = Math.max(1, input.containerWidth);
  const containerHeight = Math.max(1, input.containerHeight);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const centers = input.lenses.map((instance) => {
    const cx = instance.position.unit === "px" ? instance.position.x : instance.position.x * containerWidth;
    const cy = instance.position.unit === "px" ? instance.position.y : instance.position.y * containerHeight;
    minX = Math.min(minX, cx - instance.width / 2);
    minY = Math.min(minY, cy - instance.height / 2);
    maxX = Math.max(maxX, cx + instance.width / 2);
    maxY = Math.max(maxY, cy + instance.height / 2);
    return { cx, cy };
  });

  const regionLeft = Math.max(0, minX - input.margin);
  const regionTop = Math.max(0, minY - input.margin);
  const regionWidth = Math.max(1, Math.min(containerWidth, maxX + input.margin) - regionLeft);
  const regionHeight = Math.max(1, Math.min(containerHeight, maxY + input.margin) - regionTop);

  const mergedInput: MergedMapInput = {
    regionWidth,
    regionHeight,
    blend: input.blend,
    lens: input.lens,
    lenses: centers.map(({ cx, cy }, index) => ({
      x: cx - regionLeft,
      y: cy - regionTop,
      width: input.lenses[index].width,
      height: input.lenses[index].height,
      radius: input.lenses[index].radius,
    })),
  };

  return {
    centers,
    geometry: { left: regionLeft, top: regionTop, width: regionWidth, height: regionHeight, radius: 0 },
    input: mergedInput,
    lensRects: mergedInput.lenses.map((instance) => ({
      x: instance.x,
      y: instance.y,
      halfW: instance.width / 2,
      halfH: instance.height / 2,
    })),
  };
}
