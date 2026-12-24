import type { DisplacementMap, LensParams } from "../engine/types";
import type { GlassSurfaceDraw } from "../surface/look";
import type { GlassThumbLens } from "../thumb/look";

/**
 * The render contract: everything a caller hands the GPU side to draw one
 * piece of glass. Components and the scene controller build these; the
 * standalone WebGL renderer and the shared compositor consume them. Nothing
 * else crosses that boundary, so this file is the one place to look when a
 * draw input changes.
 *
 * Units are CSS pixels unless a name says otherwise. Colours are straight
 * (non-premultiplied) RGBA in 0..1.
 */

export type WebglGlassSceneSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/** Lens rectangle in CSS units, in scene coordinates. */
export interface WebglGlassLensRect {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

/** Output rectangle in CSS units, in scene coordinates. */
export interface WebglGlassViewport {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Glass "chrome" drawn by the shader from the merged blob SDF (maskMode
 * "map" only): backdrop saturation, tint fill, per-lens interior highlight
 * glow, border band, rim highlight, and a drop shadow composited under the
 * blob. Colors are straight
 * (non-premultiplied) 0..1 RGBA floats. The optional fields default to inert
 * values (saturation 1, transparent shadow, round wide lobe).
 */
export interface WebglGlassChrome {
  /** Fill composited src-over the refracted scene inside the blob. */
  tint: [number, number, number, number];
  /** Border band color. */
  border: [number, number, number, number];
  /** Border band width in CSS px, inward from the blob edge. */
  borderWidth: number;
  /** Rim highlight color the border blends toward on the lit side. */
  highlight: [number, number, number];
  /** 0..1 rim highlight intensity (0 disables the rim entirely). */
  highlightStrength: number;
  /** CSS-space unit vector toward the light; (0, -1) is light from above. */
  lightDir: [number, number];
  /** ~0..1 angular width of the rim lobe (wider = lower exponent). Default 0. */
  highlightSpread?: number;
  /** 0..1 tight boosted core lobe mixed into the rim peak. Default 0. */
  highlightCore?: number;
  /**
   * Anisotropic stretch of the rim lobe (highlight width/height fractions);
   * [1, 1] keeps it round. Default [1, 1].
   */
  highlightAniso?: [number, number];
  /**
   * Interior highlight glow color (straight RGBA, opacity baked into alpha).
   * Drawn per lens (`lensRects`) src-over the tint fill, under the border —
   * the CSS chrome's radial-gradient background layer + blurred `::before`
   * hot-spot. Alpha 0 (default) disables the glow.
   */
  glowColor?: [number, number, number, number];
  /**
   * Glow gradient anchor as fractions of each lens box (can be negative /
   * out of box, e.g. [0.24, -0.2] anchors above the lens). Default [0.5, 0.5].
   */
  glowAnchor?: [number, number];
  /** Glow gradient radii as fractions of the lens width/height. Default [1, 1]. */
  glowRadii?: [number, number];
  /** Hot-spot rotation in radians (CSS clockwise). Default 0. */
  glowRotation?: number;
  /** Backdrop saturation applied inside the blob; 1 (default) is a no-op. */
  saturation?: number;
  /**
   * Uniform brightness lift inside the blob, 0..1 toward white — press
   * illumination ("the light turns on"). Evaluated inside the blob mask, so
   * it morphs with the deformed glass. Default 0 (no-op).
   */
  innerBrightness?: number;
  /**
   * Pointer-anchored interior light (straight RGBA, alpha = strength).
   * Radial falloff around `innerLightPos`, clipped by the blob — the glass
   * knows where the light source is. Alpha 0 (default) disables it.
   */
  innerLight?: [number, number, number, number];
  /** Interior light center in region CSS px. Default [0, 0]. */
  innerLightPos?: [number, number];
  /** Interior light falloff radius in CSS px. Default 110. */
  innerLightRadius?: number;
  /** Drop shadow color; alpha 0 (default) disables the shadow. */
  shadowColor?: [number, number, number, number];
  /**
   * Shadow offset in CSS px. |offset| + blur must stay within the map's
   * alpha-band range (alphaDistRange) or the shadow clips to a hard ring.
   */
  shadowOffset?: [number, number];
  /** Shadow fade distance past the blob edge, in CSS px. */
  shadowBlur?: number;
}

export interface WebglGlassDrawInput {
  /** Image, canvas, or bitmap holding the scene behind the lens. */
  scene: WebglGlassSceneSource;
  /**
   * Cache key for the blurred scene (should capture the scene content
   * identity). Omit for mutable canvases to re-upload and re-blur each frame;
   * blur radius and scene size are folded into cache validity automatically.
   */
  sceneKey?: string;
  map: DisplacementMap;
  /** Normalized lens params (see normalizeLensParams). */
  lens: LensParams;
  /**
   * Lens `map` was generated from, when it differs from `lens` (e.g. a
   * transiently quantized map stretched over the exact lens box). Only used
   * by the no-fold scale clamp's interior test; defaults to `lens`.
   */
  mapLens?: LensParams;
  geometry: WebglGlassLensRect;
  /** Scene size in CSS units. */
  sceneWidth: number;
  sceneHeight: number;
  /** Output rect in scene CSS coordinates; defaults to the full scene. */
  viewport?: WebglGlassViewport;
  /**
   * How the scene source maps onto the scene rect: "cover" replicates the CPU
   * path's cover-fit with blur bleed (default for images), "fill" stretches
   * (default for canvases/bitmaps already drawn at scene size).
   */
  fit?: "cover" | "fill";
  pixelRatio?: number;
  strength?: number;
  /**
   * "rect" (default) masks the output with the rounded-rect SDF of
   * `geometry`. "map" decodes a signed distance from the displacement map's
   * alpha channel instead — used for merged multi-lens (metaball) maps,
   * whose alpha encodes an SDF band and whose `geometry` is the merged
   * region rect.
   */
  maskMode?: "rect" | "map";
  /**
   * Chrome (saturation + tint fill + border + rim highlight + drop shadow)
   * drawn from the merged blob SDF. Only takes effect with maskMode "map";
   * omitted = no chrome.
   */
  chrome?: WebglGlassChrome;
  /**
   * Per-lens rects (center + half size, in region px relative to
   * `geometry`'s top-left) the interior glow is anchored to. Up to 4 entries
   * (extra entries are ignored); only takes effect with maskMode "map" and a
   * chrome whose `glowColor` alpha is > 0.
   */
  lensRects?: Array<{ x: number; y: number; halfW: number; halfH: number }>;
  /**
   * Half-range (px) of the signed-distance band encoded in the map's alpha
   * channel. Defaults to the engine's MERGED_ALPHA_DISTANCE_RANGE.
   */
  alphaDistRange?: number;
  /**
   * Draws the lifted thumb of a switch or a slider instead (see
   * `src/thumb/`): `geometry` is the lens, and `viewport` usually reaches
   * past it for the hairline and the shadow (`thumbBleed`). The displacement
   * map, the lens optics (blur included), the mask mode and `chrome` are not
   * used: a thumb's optics are its look's, and its tint is `thumb.tint`. Pass
   * `NEUTRAL_DISPLACEMENT_MAP`.
   */
  thumb?: GlassThumbLens;
  /**
   * Draws a surface (a button, a menu, a dialog) as one body of glass
   * instead (see `src/surface/`): `geometry` is its box, and `viewport`
   * usually reaches past it for the hairline and the shadow
   * (`surfaceBleed`). The scene is frosted by the look, not by `lens.blur`.
   * As for a thumb, the map, the lens optics, the mask mode and `chrome`
   * are not used; pass `NEUTRAL_DISPLACEMENT_MAP`. Ignored with `thumb`.
   */
  surface?: GlassSurfaceDraw;
}

/** A map that displaces nothing, for draws that do not read one. */
export const NEUTRAL_DISPLACEMENT_MAP: DisplacementMap = {
  width: 1,
  height: 1,
  rgba: new Uint8ClampedArray([128, 128, 128, 255]),
};
