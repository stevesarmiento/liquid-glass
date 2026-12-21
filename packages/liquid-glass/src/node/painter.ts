import type { LiquidGlassEngine, ResolvedLensParams } from "../engine/types";
import { getSharedGlassCompositor, type GlassCompositorInstance } from "../render/compositor";
import { renderLocalGlassCanvas, type GlassCanvasSource } from "../render/cpu/local-canvas";
import { buildLocalGlassDrawInput } from "../render/webgl/local";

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
}

export function createGlassNodePainter(options: GlassNodePainterOptions): GlassNodePainter {
  let entry: {
    canvas: HTMLCanvasElement;
    instance: GlassCompositorInstance;
    sceneCanvas: HTMLCanvasElement;
  } | null = null;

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
        const instance = getSharedGlassCompositor()?.register({ canvas, onFallback: options.onFallback });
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
      });
      if (build !== null && entry.instance.update(build.input)) {
        canvas.style.width = `${build.cssWidth}px`;
        canvas.style.height = `${build.cssHeight}px`;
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
    },
    release,
  };
}
