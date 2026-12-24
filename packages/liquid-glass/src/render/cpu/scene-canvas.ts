import { clampLensScales, clampMergedScales } from "../../engine/map-slope";
import type { DisplacementMap, LensParams } from "../../engine/types";
import type { WebglGlassChrome } from "../webgl/renderer";
import {
  CANVAS_STRENGTH,
  applyCanvasBlur,
  resizeCanvas,
  roundedRectInside,
  sampleGlassChannel,
  sampleMapDistance,
  specularAlpha,
} from "./render-utils";

/** Minimal draw rect (LensGeometry satisfies it; merged regions use radius 0). */
export interface SceneCanvasDrawRect {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

export interface SceneCanvasDrawInput {
  containerRect: DOMRect;
  geometry: SceneCanvasDrawRect;
  image: HTMLImageElement;
  lens: LensParams;
  map: DisplacementMap;
  /**
   * "rect" (default) clips to the rounded rect; "map" decodes the merged
   * map's alpha-encoded signed distance into a crisp (~1px AA) blob mask.
   */
  maskMode?: "rect" | "map";
  /**
   * Saturation + tint fill + interior highlight glow + border + drop shadow
   * drawn from the decoded blob distance ("map" mode only). Unlike WebGL,
   * the canvas path shades the border flat — no rim highlight — to keep the
   * per-pixel loop cheap.
   */
  chrome?: WebglGlassChrome;
  /**
   * Per-lens rects (center + half size, region px) the chrome's interior
   * glow is anchored to ("map" mode only). Mirrors WebglGlassDrawInput.
   */
  lensRects?: Array<{ x: number; y: number; halfW: number; halfH: number }>;
}

function getPixelRatio(): number {
  const ratio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  return Math.max(1, Math.min(ratio, 3));
}

export interface SceneCanvasRenderer {
  /** The canvas drawn into. The caller places and styles it. */
  readonly canvas: HTMLCanvasElement;
  clear(): void;
  draw(input: SceneCanvasDrawInput): void;
}

/**
 * The CPU renderer for an image scene: refracts the scene image through the
 * map one pixel at a time and writes the lens box into a canvas laid over the
 * scene. The fallback for when WebGL2 is unavailable or its context is lost;
 * it mirrors the shader's maths (flat border shading aside).
 */
export function createSceneCanvasRenderer(): SceneCanvasRenderer {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
  const sceneCanvas = document.createElement("canvas");
  const sceneCtx = sceneCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  let sceneCache: { key: string; pixels: ImageData } | null = null;

  return {
    canvas,
    clear() {
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    draw(input: SceneCanvasDrawInput) {
      if (!ctx || !sceneCtx) return;
      const pixelRatio = getPixelRatio();
      const cssWidth = Math.max(1, Math.round(input.containerRect.width));
      const cssHeight = Math.max(1, Math.round(input.containerRect.height));
      const width = Math.max(1, Math.round(cssWidth * pixelRatio));
      const height = Math.max(1, Math.round(cssHeight * pixelRatio));
      resizeCanvas(canvas, width, height);
      resizeCanvas(sceneCanvas, width, height);
      ctx.clearRect(0, 0, width, height);
      const blur = input.lens.blur;
      const cacheKey = getCanvasSceneCacheKey(input.image, width, height, blur, pixelRatio);
      if (sceneCache?.key !== cacheKey) {
        drawCoverImage(sceneCtx, input.image, width, height, blur * pixelRatio);
        applyCanvasBlur(sceneCtx, width, height, blur, pixelRatio);
        sceneCache = {
          key: cacheKey,
          pixels: sceneCtx.getImageData(0, 0, width, height),
        };
      }
      const scenePixels = sceneCache.pixels;
      const lensW = Math.max(1, Math.round(input.geometry.width * pixelRatio));
      const lensH = Math.max(1, Math.round(input.geometry.height * pixelRatio));
      const left = Math.round(input.geometry.left * pixelRatio);
      const top = Math.round(input.geometry.top * pixelRatio);
      const output = ctx.createImageData(lensW, lensH);
      const out = output.data;
      const mapMask = input.maskMode === "map";
      const chrome = mapMask ? input.chrome : undefined;
      // No-fold guard (see engine/map-slope.ts): identical clamp to the SVG
      // and WebGL sinks so all renderers stay visually consistent.
      const clampedScales = mapMask
        ? clampMergedScales(
            input.map,
            input.lens,
            input.geometry.width,
            input.geometry.height,
            CANVAS_STRENGTH,
          )
        : clampLensScales(input.map, input.lens, { strength: CANVAS_STRENGTH });
      const sampleLens =
        clampedScales.scaleX !== input.lens.scaleX || clampedScales.scaleY !== input.lens.scaleY
          ? { ...input.lens, scaleX: clampedScales.scaleX, scaleY: clampedScales.scaleY }
          : input.lens;
      const shadowColor = chrome?.shadowColor;
      const hasShadow = Boolean(shadowColor && shadowColor[3] > 0);
      const shadowOffsetX = chrome?.shadowOffset?.[0] ?? 0;
      const shadowOffsetY = chrome?.shadowOffset?.[1] ?? 0;
      const shadowBlur = Math.max(1e-3, chrome?.shadowBlur ?? 0);
      const saturation = chrome?.saturation ?? 1;
      // Interior highlight glow (CPU mirror of the shader's per-lens
      // radial-gradient + hot-spot lobes): precompute per-lens anchors and
      // radii outside the pixel loop. Glow alpha 0 / no lens rects disable.
      const glowColor = chrome?.glowColor ?? [0, 0, 0, 0];
      const glowLenses =
        chrome && glowColor[3] > 0 && input.lensRects
          ? input.lensRects.slice(0, 4).map((rect) => {
              const anchor = chrome.glowAnchor ?? [0.5, 0.5];
              const radiiFrac = chrome.glowRadii ?? [1, 1];
              const rx = Math.max(radiiFrac[0] * rect.halfW * 2, 1e-3);
              const ry = Math.max(radiiFrac[1] * rect.halfH * 2, 1e-3);
              // Hot-spot mask radii = sqrt(2) * (0.34, 0.39) * gradient radii.
              const hx = Math.max(0.480833 * rx, 1e-3);
              const hy = Math.max(0.551543 * ry, 1e-3);
              return {
                ax: rect.x - rect.halfW + anchor[0] * rect.halfW * 2,
                ay: rect.y - rect.halfH + anchor[1] * rect.halfH * 2,
                rx,
                ry,
                hx,
                hy,
                // ~CSS blur(10px) widening of the hot-spot fade, ray units.
                blurFrac: 10 / Math.max(Math.min(hx, hy), 1),
              };
            })
          : [];
      const glowSpread = chrome?.highlightSpread ?? 0;
      const glowFade = Math.max(glowSpread - (chrome?.highlightCore ?? 0), 1e-3);
      const glowRotation = chrome?.glowRotation ?? 0;
      const glowCos = Math.cos(glowRotation);
      const glowSin = Math.sin(glowRotation);

      for (let y = 0; y < lensH; y += 1) {
        for (let x = 0; x < lensW; x += 1) {
          const outIndex = (y * lensW + x) * 4;
          const cssX = (x + 0.5) / pixelRatio;
          const cssY = (y + 0.5) / pixelRatio;
          // "map" decodes the alpha-encoded signed distance and rebuilds a
          // crisp ~1px-AA coverage edge (the raw alpha ramp spans the whole
          // ±MERGED_ALPHA_DISTANCE_RANGE band); "rect" keeps the binary
          // rounded-rect test.
          let coverage = 1;
          let distance = 0;
          if (mapMask) {
            distance = sampleMapDistance(input.map, cssX, cssY, input.geometry.width, input.geometry.height);
            coverage = Math.min(1, Math.max(0, 0.5 - distance));
          } else if (
            !roundedRectInside(cssX, cssY, input.geometry.width, input.geometry.height, input.geometry.radius)
          ) {
            coverage = 0;
          }
          // Drop shadow under the glass: decode the blob distance at the
          // point the shadow is cast from and fade it over the blur radius
          // (same curve as the shader's smoothstep(-blur * 0.25, blur, d)).
          let shadowAlpha = 0;
          if (hasShadow && coverage < 1) {
            const dShadow = sampleMapDistance(
              input.map,
              cssX - shadowOffsetX,
              cssY - shadowOffsetY,
              input.geometry.width,
              input.geometry.height,
            );
            shadowAlpha = shadowColor![3] * (1 - smoothstep(-shadowBlur * 0.25, shadowBlur, dShadow));
          }
          if (coverage <= 0) {
            if (shadowAlpha > 0) {
              out[outIndex] = Math.round(shadowColor![0] * 255);
              out[outIndex + 1] = Math.round(shadowColor![1] * 255);
              out[outIndex + 2] = Math.round(shadowColor![2] * 255);
              out[outIndex + 3] = Math.round(shadowAlpha * 255);
            } else {
              out[outIndex + 3] = 0;
            }
            continue;
          }

          const sampleInput = {
            source: scenePixels.data,
            sourceWidth: width,
            sourceHeight: height,
            map: input.map,
            lens: sampleLens,
            lensWidth: input.geometry.width,
            lensHeight: input.geometry.height,
            lensX: input.geometry.left,
            lensY: input.geometry.top,
            localX: cssX,
            localY: cssY,
            pixelRatio,
            strength: CANVAS_STRENGTH,
          };

          out[outIndex] = sampleGlassChannel(sampleInput, 0);
          out[outIndex + 1] = sampleGlassChannel(sampleInput, 1);
          out[outIndex + 2] = sampleGlassChannel(sampleInput, 2);
          out[outIndex + 3] = coverage >= 1 ? 255 : Math.round(coverage * 255);

          const alpha = specularAlpha(input.map, cssX, cssY, input.geometry.width, input.geometry.height);
          if (alpha > 0) {
            out[outIndex] = Math.round(out[outIndex] * (1 - alpha) + 255 * alpha);
            out[outIndex + 1] = Math.round(out[outIndex + 1] * (1 - alpha) + 255 * alpha);
            out[outIndex + 2] = Math.round(out[outIndex + 2] * (1 - alpha) + 255 * alpha);
          }

          if (chrome) {
            // Backdrop saturation (Rec. 709 luma, same weights as the
            // shader), applied before tint compositing.
            if (saturation !== 1) {
              const lum = 0.2126 * out[outIndex] + 0.7152 * out[outIndex + 1] + 0.0722 * out[outIndex + 2];
              out[outIndex] = Math.round(lum + (out[outIndex] - lum) * saturation);
              out[outIndex + 1] = Math.round(lum + (out[outIndex + 1] - lum) * saturation);
              out[outIndex + 2] = Math.round(lum + (out[outIndex + 2] - lum) * saturation);
            }
            // Tint fill: src-over the refracted color inside the blob.
            const tintAlpha = chrome.tint[3];
            if (tintAlpha > 0) {
              out[outIndex] = Math.round(out[outIndex] * (1 - tintAlpha) + chrome.tint[0] * 255 * tintAlpha);
              out[outIndex + 1] = Math.round(
                out[outIndex + 1] * (1 - tintAlpha) + chrome.tint[1] * 255 * tintAlpha,
              );
              out[outIndex + 2] = Math.round(
                out[outIndex + 2] * (1 - tintAlpha) + chrome.tint[2] * 255 * tintAlpha,
              );
            }
            // Interior highlight glow src-over the tint, under the border:
            // per-lens primary gradient lobe + rotated, blur-widened
            // hot-spot lobe (same math as the WebGL shader's glow).
            if (glowLenses.length > 0) {
              let combined = 0;
              for (const lens of glowLenses) {
                const relX = cssX - lens.ax;
                const relY = cssY - lens.ay;
                const r1 = Math.hypot(relX / lens.rx, relY / lens.ry);
                const t1 = Math.min(1, Math.max(0, (glowSpread - r1) / glowFade));
                // Rotate by -glowRotation into the hot-spot's local frame.
                const localX = relX * glowCos + relY * glowSin;
                const localY = -relX * glowSin + relY * glowCos;
                const r2 = Math.hypot(localX / lens.hx, localY / lens.hy);
                const t2 = Math.min(
                  1,
                  Math.max(0, (glowSpread + lens.blurFrac - r2) / (glowFade + 2 * lens.blurFrac)),
                );
                combined = Math.max(combined, Math.min(1, t1 + 0.62 * t2));
              }
              const glowAlpha = combined * glowColor[3];
              if (glowAlpha > 0) {
                out[outIndex] = Math.round(out[outIndex] * (1 - glowAlpha) + glowColor[0] * 255 * glowAlpha);
                out[outIndex + 1] = Math.round(
                  out[outIndex + 1] * (1 - glowAlpha) + glowColor[1] * 255 * glowAlpha,
                );
                out[outIndex + 2] = Math.round(
                  out[outIndex + 2] * (1 - glowAlpha) + glowColor[2] * 255 * glowAlpha,
                );
              }
            }
            // Border band -borderWidth < d < 0 with ~1px AA on both edges
            // (flat shading; the WebGL shader adds the rim highlight).
            const band =
              Math.min(1, Math.max(0, 0.5 - distance)) *
              Math.min(1, Math.max(0, distance + chrome.borderWidth + 0.5));
            const borderAlpha = chrome.border[3] * band;
            if (borderAlpha > 0) {
              out[outIndex] = Math.round(
                out[outIndex] * (1 - borderAlpha) + chrome.border[0] * 255 * borderAlpha,
              );
              out[outIndex + 1] = Math.round(
                out[outIndex + 1] * (1 - borderAlpha) + chrome.border[1] * 255 * borderAlpha,
              );
              out[outIndex + 2] = Math.round(
                out[outIndex + 2] * (1 - borderAlpha) + chrome.border[2] * 255 * borderAlpha,
              );
            }
          }

          // Glass over drop shadow on the antialiased edge (straight alpha,
          // mirroring the shader's premultiplied glass-over-shadow blend).
          if (shadowAlpha > 0) {
            const outA = coverage + shadowAlpha * (1 - coverage);
            const shadowWeight = (shadowAlpha * (1 - coverage)) / outA;
            const glassWeight = coverage / outA;
            out[outIndex] = Math.round(out[outIndex] * glassWeight + shadowColor![0] * 255 * shadowWeight);
            out[outIndex + 1] = Math.round(
              out[outIndex + 1] * glassWeight + shadowColor![1] * 255 * shadowWeight,
            );
            out[outIndex + 2] = Math.round(
              out[outIndex + 2] * glassWeight + shadowColor![2] * 255 * shadowWeight,
            );
            out[outIndex + 3] = Math.round(outA * 255);
          }
        }
      }

      ctx.putImageData(output, left, top);
    },
  };
}

/** GLSL-style smoothstep (edge0 < edge1 assumed, as in the shader). */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  width: number,
  height: number,
  bleed = 0,
): void {
  const scale = Math.max(
    (width + bleed * 4) / image.naturalWidth,
    (height + bleed * 4) / image.naturalHeight,
  );
  const drawW = image.naturalWidth * scale;
  const drawH = image.naturalHeight * scale;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
}

function getCanvasSceneCacheKey(
  image: HTMLImageElement,
  width: number,
  height: number,
  blur: number,
  pixelRatio: number,
): string {
  return [
    image.currentSrc || image.src,
    image.naturalWidth,
    image.naturalHeight,
    width,
    height,
    Math.round(blur * 100),
    Math.round(pixelRatio * 100),
  ].join("|");
}
