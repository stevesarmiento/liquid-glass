import { setStyle } from "../../render/svg/dom";
import {
  createSceneCanvasRenderer,
  type SceneCanvasDrawInput,
  type SceneCanvasRenderer,
} from "../../render/cpu/scene-canvas";
import {
  createWebglGlassRenderer,
  type WebglGlassDrawInput,
  type WebglGlassRenderer,
} from "../../render/webgl/renderer";
import { countGlassDraw } from "../perf-stats";

/**
 * The image scene's drawing surfaces: the scene image itself and the two
 * canvases laid over the container (WebGL, and the CPU fallback). Each draw
 * carries a key naming all of its inputs; a draw whose key matches the last
 * one is skipped, and anything that blanks a canvas forgets its key.
 */
export interface SceneOverlays {
  /** The scene image once it has loaded; null while it loads or with no URL. */
  image(url: string | undefined): HTMLImageElement | null;
  /**
   * The WebGL renderer, created on first use. Null when WebGL2 is
   * unavailable or the context is currently lost, so the caller falls back
   * to the CPU canvas. `maskMode` is the mode of the draw the caller is
   * about to make: a renderer created here builds that mode's shader program
   * first (the other is built if a draw ever needs it).
   */
  webgl(maskMode: "rect" | "map"): WebglGlassRenderer | null;
  /** Each returns whether it changed the DOM. Hiding also clears the canvas. */
  showWebgl(): boolean;
  hideWebgl(): boolean;
  showCpu(): boolean;
  hideCpu(): boolean;
  /**
   * Draws through WebGL unless `key` is what is already on the canvas. No
   * draw happens while the shader program for `maskMode` is still building;
   * `invalidate` is called when it is ready.
   */
  drawWebgl(key: string, maskMode: "rect" | "map", input: () => WebglGlassDrawInput): void;
  clearWebgl(): void;
  /** Draws on the CPU canvas unless `key` is what is already on it. */
  drawCpu(key: string, input: () => SceneCanvasDrawInput): void;
  clearCpu(): void;
  destroy(): void;
}

export interface SceneOverlaysOptions {
  /** Where the canvases go. Read when a canvas is first placed. */
  container(): HTMLElement;
  /** Asks for another apply: the image loaded, the context came back, the programs are built. */
  invalidate(): void;
  isDestroyed(): boolean;
}

function styleOverlayCanvas(canvas: HTMLCanvasElement): void {
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.zIndex = "3";
  canvas.style.pointerEvents = "none";
  canvas.style.display = "none";
}

export function createSceneOverlays(options: SceneOverlaysOptions): SceneOverlays {
  const cpu: SceneCanvasRenderer = createSceneCanvasRenderer();
  styleOverlayCanvas(cpu.canvas);
  options.container().append(cpu.canvas);

  let imageState: { url: string; image: HTMLImageElement } | null = null;
  // Created lazily on the first apply that wants WebGL; renderer stays null
  // when context creation fails so applies fall back to the CPU canvas.
  let webglState: { canvas: HTMLCanvasElement; renderer: WebglGlassRenderer | null } | null = null;
  // Idle hardening: skip renderer draws when the full set of draw inputs is
  // unchanged (e.g. ResizeObserver no-op ticks).
  let lastWebglDrawKey = "";
  let lastCpuDrawKey = "";

  function webgl(maskMode: "rect" | "map"): WebglGlassRenderer | null {
    if (options.isDestroyed()) return null;
    if (!webglState) {
      const canvas = document.createElement("canvas");
      styleOverlayCanvas(canvas);
      const renderer = createWebglGlassRenderer(canvas, {
        maskMode,
        onContextLost: () => {
          lastWebglDrawKey = "";
          options.invalidate();
        },
        onContextRestored: () => {
          // The draw key must not skip the first post-restore render.
          lastWebglDrawKey = "";
          options.invalidate();
        },
        onReady: () => {
          // The programs finished building: draw what was held back.
          lastWebglDrawKey = "";
          options.invalidate();
        },
      });
      if (renderer) options.container().append(canvas);
      webglState = { canvas, renderer };
    }
    const renderer = webglState.renderer;
    if (!renderer || renderer.isContextLost()) return null;
    return renderer;
  }

  return {
    image(url) {
      if (!url) return null;
      if (imageState?.url === url) {
        return imageState.image.complete && imageState.image.naturalWidth ? imageState.image : null;
      }

      const image = new Image();
      image.decoding = "async";
      image.src = url;
      image.onload = () => {
        if (!options.isDestroyed()) options.invalidate();
      };
      imageState = { url, image };
      return null;
    },
    webgl,
    showWebgl() {
      return webglState ? setStyle(webglState.canvas, "display", "block") : false;
    },
    hideWebgl() {
      if (!webglState?.renderer) return false;
      const changed = setStyle(webglState.canvas, "display", "none");
      webglState.renderer.clear();
      // The framebuffer is now blank, so the no-op skip key must not suppress
      // the next draw (e.g. cycling dual → single → dual with nothing moved).
      lastWebglDrawKey = "";
      return changed;
    },
    showCpu() {
      return setStyle(cpu.canvas, "display", "block");
    },
    hideCpu() {
      const changed = setStyle(cpu.canvas, "display", "none");
      cpu.clear();
      // Same invalidation as hideWebgl: a cleared canvas must redraw even
      // when the next apply's draw inputs are identical.
      lastCpuDrawKey = "";
      return changed;
    },
    drawWebgl(key, maskMode, input) {
      const renderer = webglState?.renderer;
      if (!renderer) return;
      // Shader programs still building: leave the canvas as it is rather
      // than stall here waiting for them; `onReady` applies again.
      if (renderer.prepare(maskMode) && key !== lastWebglDrawKey) {
        renderer.render(input());
        lastWebglDrawKey = key;
      }
    },
    clearWebgl() {
      webglState?.renderer?.clear();
      lastWebglDrawKey = "";
    },
    drawCpu(key, input) {
      // Skip the CPU per-pixel loop entirely on no-op applies.
      if (key === lastCpuDrawKey) return;
      cpu.draw(input());
      countGlassDraw("canvas");
      lastCpuDrawKey = key;
    },
    clearCpu() {
      cpu.clear();
      lastCpuDrawKey = "";
    },
    destroy() {
      cpu.canvas.remove();
      webglState?.renderer?.destroy();
      webglState?.canvas.remove();
      webglState = null;
    },
  };
}
