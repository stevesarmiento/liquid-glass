/**
 * Where the surface pass draws: the surface's box, grown by the bleed and
 * snapped outward to whole device pixels so the canvas is never resampled.
 */

import { bleedViewport, type ThumbLensBox, type ThumbViewport } from "../thumb/geometry";
import { surfaceBleed, type GlassSurfaceLook } from "./look";

/**
 * The rectangle of the scene a surface draw covers: the box plus
 * `surfaceBleed` on every side, its edges on device pixels of the scene.
 */
export function surfaceViewport(
  box: ThumbLensBox,
  look: Pick<
    GlassSurfaceLook,
    "shadow" | "shadowX" | "shadowY" | "shadowBlur" | "shadowSpread" | "hairlineWidth"
  >,
  pixelRatio: number,
): ThumbViewport {
  return bleedViewport(box, surfaceBleed(look), pixelRatio);
}
