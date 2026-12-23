import type { LiquidGlassEngine, ResolvedLensParams } from "../engine/types";
import { getSharedGlassCompositor, type GlassCompositorInstance } from "../render/compositor";
import { renderLocalGlassCanvas, type GlassCanvasSource } from "../render/cpu/local-canvas";
import { countGlassDraw } from "../scene/perf-stats";
import { buildLocalGlassDrawInput, type LocalGlassDrawBuild } from "../render/webgl/local";
import { renderSurfaceCanvas } from "../surface/cpu";
import { surfaceViewport } from "../surface/geometry";
import type { GlassSurfaceDraw } from "../surface/look";
import { renderThumbCanvas } from "../thumb/cpu";
import { thumbViewport } from "../thumb/geometry";
import type { GlassThumbLens } from "../thumb/look";

/** One draw of a glass node: the source scene and the lens over it. */
export interface GlassNodePaint {
  engine: LiquidGlassEngine;
  /** Geometry and optics. */
  lens: ResolvedLensParams;
  /** The lens the map is looked up with; differs from `lens` only during a resize burst. */
  mapLens: ResolvedLensParams;
  sourceWidth: number;
  sourceHeight: number;
  lensX: number;
  lensY: number;
  source: GlassCanvasSource;
  /** See `nodeSceneKey`. */
  sceneKey?: string;
  sourceZoom: number;
  /** Draw the lifted thumb of a switch or a slider instead of a displacement lens. */
  thumb?: GlassThumbLens;
  /** Draw a surface as one body of glass instead of a displacement lens. Ignored with `thumb`. */
  surface?: GlassSurfaceDraw;
}

/**
 * Canvases last placed for a thumb or a surface. Kept here rather than read back from the
 * style: a browser reads a radius of "0" back as "0px".
 */
const placedForThumb = new WeakSet<HTMLCanvasElement>();

/** Puts a canvas that was placed for a thumb back on the lens, for a draw that covers the lens exactly. */
function unplaceThumb(canvas: HTMLCanvasElement): void {
  if (!placedForThumb.delete(canvas)) return;
  canvas.style.left = "";
  canvas.style.top = "";
  canvas.style.borderRadius = "";
}

/**
 * Sizes the visible canvas, and places it where the draw starts: on the
 * lens for a displacement lens, past it for a thumb or a surface (whose
 * hairline and shadow lie outside the lens, and must not be clipped to its
 * corners).
 */
function placeCanvas(canvas: HTMLCanvasElement, build: LocalGlassDrawBuild, thumb: boolean): void {
  canvas.style.width = `${build.cssWidth}px`;
  canvas.style.height = `${build.cssHeight}px`;
  if (thumb) {
    canvas.style.left = `${build.cssLeft}px`;
    canvas.style.top = `${build.cssTop}px`;
    canvas.style.borderRadius = "0";
    placedForThumb.add(canvas);
  } else unplaceThumb(canvas);
}

/**
 * Draws a glass node into its visible canvas: through the page's shared GPU
 * compositor, or per pixel on the CPU. The visible canvas only ever holds a
 * 2D context (the compositor owns the one GL context and blits into it), so
 * the CPU path can take over the same element, and the pixels last blitted
 * survive a lost GL context.
 */
export interface GlassNodePainter {
  /**
   * Queues the draw on the shared compositor. False when it cannot draw (no
   * WebGL2, a lost or failed context, no 2D scratch context): the caller
   * then uses `paintCpu` from here on.
   */
  paintWebgl(canvas: HTMLCanvasElement, paint: GlassNodePaint): boolean;
  paintCpu(canvas: HTMLCanvasElement, paint: GlassNodePaint): void;
  /**
   * Gives up the compositor registration. The page's GL context and its
   * programs stay alive for other nodes, and the painter can be used again.
   */
  release(): void;
}

export interface GlassNodePainterOptions {
  /** The compositor failed for good after this node registered: switch to the CPU path. */
  onFallback(): void;
  /**
   * Glass is in the canvas: on the GPU when the compositor copies it in
   * (frames after `paintWebgl` while a program is still building), on the
   * CPU before `paintCpu` returns.
   */
  onDraw?(): void;
}

export function createGlassNodePainter(options: GlassNodePainterOptions): GlassNodePainter {
  let entry: {
    canvas: HTMLCanvasElement;
    instance: GlassCompositorInstance;
    sceneCanvas: HTMLCanvasElement;
  } | null = null;

  /** The scene a thumb is shaded from on the CPU; made when first needed. */
  let cpuScene: HTMLCanvasElement | null = null;

  function release(): void {
    entry?.instance.destroy();
    entry = null;
  }

  return {
    paintWebgl(canvas, paint) {
      if (entry && entry.canvas !== canvas) release();
      if (!entry) {
        // One page-level GL context shared by every glass node; this node
        // only registers a blit target on it. Null = no WebGL2 (or the
        // compositor failed permanently).
        const instance = getSharedGlassCompositor()?.register({
          canvas,
          onFallback: options.onFallback,
          onDraw: () => options.onDraw?.(),
        });
        if (!instance) return false;
        entry = { canvas, instance, sceneCanvas: document.createElement("canvas") };
      }
      const build = buildLocalGlassDrawInput({
        sceneCanvas: entry.sceneCanvas,
        engine: paint.engine,
        lens: paint.lens,
        mapLens: paint.mapLens === paint.lens ? undefined : paint.mapLens,
        sourceWidth: paint.sourceWidth,
        sourceHeight: paint.sourceHeight,
        lensX: paint.lensX,
        lensY: paint.lensY,
        source: paint.source,
        sceneKey: paint.sceneKey,
        sourceZoom: paint.sourceZoom,
        thumb: paint.thumb,
        surface: paint.surface,
      });
      if (build !== null && entry.instance.update(build.input)) {
        placeCanvas(canvas, build, paint.thumb !== undefined || paint.surface !== undefined);
        return true;
      }
      // The compositor could not render (no 2D scratch context, lost or
      // failed GL).
      release();
      return false;
    },
    paintCpu(canvas, paint) {
      // Release any compositor registration left over from the GPU path.
      release();
      if (paint.thumb || paint.surface) {
        // The same scene the GPU path reads, shaded pixel by pixel.
        cpuScene ??= document.createElement("canvas");
        const build = buildLocalGlassDrawInput({
          sceneCanvas: cpuScene,
          lens: paint.lens,
          sourceWidth: paint.sourceWidth,
          sourceHeight: paint.sourceHeight,
          lensX: paint.lensX,
          lensY: paint.lensY,
          source: paint.source,
          sceneKey: paint.sceneKey,
          sourceZoom: paint.sourceZoom,
          thumb: paint.thumb,
          surface: paint.surface,
        });
        if (!build) return;
        const { geometry, pixelRatio = 1 } = build.input;
        const target = {
          canvas,
          scene: cpuScene,
          sceneWidth: paint.sourceWidth,
          sceneHeight: paint.sourceHeight,
          shape: {
            cx: geometry.left + geometry.width / 2,
            cy: geometry.top + geometry.height / 2,
            hx: geometry.width / 2,
            hy: geometry.height / 2,
            radius: geometry.radius,
          },
          pixelRatio,
        };
        const drawn = paint.thumb
          ? renderThumbCanvas({
              ...target,
              lens: paint.thumb,
              viewport: thumbViewport(geometry, paint.thumb.look, pixelRatio),
            })
          : renderSurfaceCanvas({
              ...target,
              surface: paint.surface!,
              viewport: surfaceViewport(geometry, paint.surface!.look, pixelRatio),
            });
        if (drawn) {
          placeCanvas(canvas, build, true);
          countGlassDraw("canvas");
          options.onDraw?.();
        }
        return;
      }
      unplaceThumb(canvas);
      renderLocalGlassCanvas({
        canvas,
        engine: paint.engine,
        lens: paint.lens,
        mapLens: paint.mapLens === paint.lens ? undefined : paint.mapLens,
        sourceWidth: paint.sourceWidth,
        sourceHeight: paint.sourceHeight,
        lensX: paint.lensX,
        lensY: paint.lensY,
        source: paint.source,
        sourceZoom: paint.sourceZoom,
      });
      options.onDraw?.();
    },
    release,
  };
}
