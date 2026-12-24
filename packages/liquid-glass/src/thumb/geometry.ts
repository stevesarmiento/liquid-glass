/**
 * Where the thumb pass draws: the lens box, grown by the bleed and snapped
 * outward to whole device pixels so the canvas is never resampled.
 */

import { thumbBleed, type GlassThumbLook } from "./look";

export interface ThumbLensBox {
  /** The lens's top-left corner in the scene, CSS px (fractions allowed). */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ThumbViewport {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Size in device pixels: whole numbers. */
  pixelWidth: number;
  pixelHeight: number;
}

/**
 * The rectangle of the scene a thumb draw covers. Its edges sit on device
 * pixels of the scene (the scene's origin is taken to be on one), and it
 * holds the lens plus `thumbBleed` on every side.
 */
export function thumbViewport(
  lens: ThumbLensBox,
  look: Pick<GlassThumbLook, "shadowBlur" | "shadowOffset" | "hairlineWidth">,
  pixelRatio: number,
): ThumbViewport {
  return bleedViewport(lens, thumbBleed(look, Math.min(lens.width, lens.height)), pixelRatio);
}

/**
 * `lens` grown by `bleed` CSS px on every side and snapped outward to whole
 * device pixels of the scene (whose origin is taken to be on one).
 */
export function bleedViewport(lens: ThumbLensBox, bleed: number, pixelRatio: number): ThumbViewport {
  const ratio = pixelRatio > 0 && Number.isFinite(pixelRatio) ? pixelRatio : 1;
  const x0 = Math.floor((lens.left - bleed) * ratio);
  const y0 = Math.floor((lens.top - bleed) * ratio);
  const x1 = Math.ceil((lens.left + lens.width + bleed) * ratio);
  const y1 = Math.ceil((lens.top + lens.height + bleed) * ratio);
  const pixelWidth = Math.max(1, x1 - x0);
  const pixelHeight = Math.max(1, y1 - y0);
  return {
    left: x0 / ratio,
    top: y0 / ratio,
    width: pixelWidth / ratio,
    height: pixelHeight / ratio,
    pixelWidth,
    pixelHeight,
  };
}
