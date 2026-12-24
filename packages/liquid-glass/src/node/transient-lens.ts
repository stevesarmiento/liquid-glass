import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import type { ResolvedLensParams } from "../engine/types";

/** Quiet time after the last size change before regenerating at exact size. */
export const DEFAULT_RESIZE_SETTLE_MS = 120;

/**
 * Tells a resize burst from a one-off size change, for choosing the lens a
 * displacement map is looked up with.
 *
 * During a burst (size changes closer together than `settleMs`) the map is
 * looked up at a size snapped UP to a coarse geometric grid
 * (`quantizeLensSizeUp`), so a continuous morph touches a handful of map
 * cache keys instead of one per frame, and a repeat morph between the same
 * endpoints touches none. Every render path samples the map in normalized
 * lens space, so the quantized map stretches over the exact box for free.
 *
 * The first size change of a burst stays exact (one-off relayouts pay
 * nothing), and animations that do not resize the lens box (press,
 * deformation) never enter a burst.
 */
export interface TransientLensState {
  /**
   * Notes the lens size seen at time `at` (ms) and says whether the map
   * should be looked up quantized. `settleMs <= 0` turns bursts off.
   */
  observe(width: number, height: number, at: number, settleMs: number): boolean;
  /**
   * Ends the burst: the size has been still for `settleMs`. Returns whether
   * there was one to end (the caller then redraws at the exact size).
   */
  settle(): boolean;
  /** Whether a burst is under way. */
  readonly transient: boolean;
}

export function createTransientLensState(width: number, height: number): TransientLensState {
  let lastWidth = width;
  let lastHeight = height;
  let lastChangeAt = -Infinity;
  let transient = false;

  return {
    observe(nextWidth, nextHeight, at, settleMs) {
      if (settleMs > 0 && (nextWidth !== lastWidth || nextHeight !== lastHeight)) {
        transient = at - lastChangeAt < settleMs;
        lastChangeAt = at;
        lastWidth = nextWidth;
        lastHeight = nextHeight;
      }
      return settleMs > 0 && transient;
    },
    settle() {
      if (!transient) return false;
      transient = false;
      return true;
    },
    get transient() {
      return transient;
    },
  };
}

/** The lens size a map is looked up at: snapped up to the grid during a burst. */
export function transientMapSize(
  lens: Pick<ResolvedLensParams, "width" | "height">,
  transient: boolean,
): { width: number; height: number } {
  return transient
    ? { width: quantizeLensSizeUp(lens.width), height: quantizeLensSizeUp(lens.height) }
    : { width: lens.width, height: lens.height };
}

/**
 * The lens to look the map up with: `lens` itself (by identity) when the
 * size is unchanged, otherwise a copy at that size.
 */
export function mapLensAtSize(lens: ResolvedLensParams, width: number, height: number): ResolvedLensParams {
  return width === lens.width && height === lens.height
    ? lens
    : normalizeLensParams({ ...lens, width, height });
}
