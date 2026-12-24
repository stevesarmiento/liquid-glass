import { getSharedLiquidGlassEngine } from "../engine/create-engine";
import type {
  LensParams,
  LiquidGlassEngine,
  LiquidGlassEngineMode,
  ResolvedLensParams,
} from "../engine/types";
import { glassTicker } from "../motion/ticker";
import type { GlassCanvasSource } from "../render/cpu/local-canvas";
import {
  resolveGlassTint,
  withTintBackgroundAlpha,
  type GlassTint,
  type GlassTintInput,
  type GlassTintName,
} from "../render/tints";
import type { GlassSurfaceDraw } from "../surface/look";
import type { GlassThumbLens } from "../thumb/look";
import { ensureLiquidGlassStyles } from "../react/inject-styles";
import { glassTokens } from "../react/tokens";
import { countMapSettleRebuild, countMapTransientHold } from "../scene/perf-stats";
import { getGlassQualityLevel, subscribeGlassQuality } from "../scene/quality";
import { createRenderGate, type RenderGate } from "../scene/render-gate";
import { nodeSceneKey, nodeSurfaceVariables, nodeUsesWebgl, resolveNodeLens } from "./derive";
import { createGlassNodePainter } from "./painter";
import {
  DEFAULT_RESIZE_SETTLE_MS,
  createTransientLensState,
  mapLensAtSize,
  transientMapSize,
} from "./transient-lens";

const REDUCED_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce)";
/** Where `useWebgl` sits in the list of what a draw depends on. */
const USES_WEBGL = 9;

export interface GlassNodeOptions {
  lens?: Partial<LensParams>;
  /** Size of the scene `drawSource` draws, in CSS px. */
  sourceWidth: number;
  sourceHeight: number;
  /** Where the lens sits in that scene (its top-left corner), in CSS px. */
  lensX: number;
  lensY: number;
  /** Draws what is behind the glass. Called whenever the node redraws its scene. */
  drawSource: GlassCanvasSource;
  /**
   * Content version of `drawSource`'s output. With it, a redraw happens when
   * this value changes, not when the function's identity does, and the GPU
   * path skips the scene redraw and its blur while it is unchanged. Fold in
   * everything that affects the drawn pixels. Without it, a new `drawSource`
   * function redraws, and `invalidate()` is how to say the content changed.
   */
  sourceVersion?: string | number;
  /**
   * Uniform zoom of the source about the lens centre, applied before the
   * displacement. Below 1 shows a minified view. Default 1.
   */
  sourceZoom?: number;
  /**
   * "auto" and "webgl" draw on the GPU through the page's shared compositor
   * and fall back to the CPU; "canvas" always draws on the CPU. Refracting
   * live DOM (the SVG path) is `createLiquidGlassController`'s job.
   */
  renderer?: "auto" | "canvas" | "webgl";
  engineMode?: LiquidGlassEngineMode;
  /** Extra class names for the root element and for the surface. */
  className?: string;
  surfaceClassName?: string;
  surfaceTone?: "dark" | "light" | "clear";
  surfaceBlur?: number | string;
  /** The surface's tint. A `thumb` has no surface: give it its tint as `thumb.tint`. */
  tint?: GlassTintName | GlassTintInput | GlassTint;
  /**
   * Honour `prefers-reduced-transparency: reduce` by showing an opaque-ish
   * tinted surface with no refraction. Default true.
   */
  respectReducedTransparency?: boolean;
  /**
   * Take part in the adaptive quality governor: under sustained main-thread
   * pressure the node degrades in steps (smaller maps, then no chroma
   * separation, then surface only) and recovers. Default true. A `thumb`
   * takes no part: it has no map and no chroma to give up, and nothing to
   * show in place of its drawing.
   */
  adaptiveQuality?: boolean;
  /**
   * Stop drawing while the node is offscreen or the tab is hidden (the last
   * frame stays), and repaint when it comes back. Default true.
   */
  pauseOffscreen?: boolean;
  /**
   * Quiet time (ms) after a lens size change before the displacement map is
   * regenerated at the exact size; during a resize burst a coarser map is
   * stretched over the exact box. 0 turns that off. Default 120.
   */
  resizeSettleMs?: number;
  /** Show the surface only. */
  disabled?: boolean;
  /**
   * Draw the lifted thumb of a switch or a slider instead of a displacement
   * lens (see `glassThumbLook`). `lens` then only gives the lens's box and
   * radius, which may be fractions of a pixel: displacement, chroma, glow
   * and blur are the look's (`glassThumbOpticsFromLens` carries a lens's
   * settings over), and a tint is `thumb.tint` (`glassThumbTint`). The drawing reaches past the
   * box for the hairline and the shadow, so nothing around the node may clip
   * it. The surface is not shown, and `drawSource` must draw the same scene
   * wherever the lens is: with a `sourceVersion`, moving the lens does not
   * redraw it (unless `sourceZoom` is not 1: the zoom is about the lens).
   */
  thumb?: GlassThumbLens;
  /**
   * Draw the node as one body of glass (a button, a menu, a dialog) instead
   * of a displacement lens (see `glassSurfaceLook`): frost, a bend at the
   * rim, a toned face, lighting, a hairline and a shadow, all in the canvas.
   * `lens` then only gives the box and its radius; the look carries the
   * rest, the library's own optics included (`glassSurfaceOpticsFromLens`),
   * and a tint is `surface.tint` (`glassThumbTint`). The drawing reaches
   * past the box for the hairline and the shadow, and the frost reads the
   * scene around the box: give it a scene that is larger than the box by
   * about 2.5 times the look's `frost`. The scene is taken not to depend on
   * where the box is in it: a box that moves or grows (a press, a menu
   * opening) is drawn again from the scene as it was. Where glass cannot be drawn (reduced
   * transparency, `disabled`), the node's surface element and `tint` stand
   * in. Ignored with `thumb`.
   */
  surface?: GlassSurfaceDraw;
}

export interface GlassNodeHandle {
  /**
   * The node: a `<span>` holding the glass canvas and its surface. Place it
   * where the glass should be; it is not attached anywhere by default.
   */
  readonly element: HTMLSpanElement;
  /**
   * Changes options. Any number of calls in a frame make one redraw, on the
   * shared frame loop's draw pass.
   */
  update(next: Partial<GlassNodeOptions>): void;
  /** Redraws although no option changed: the source would draw something new. */
  invalidate(): void;
  /**
   * Draws now what `update` or `invalidate` left for the next frame. For a
   * caller that is itself in the frame loop's draw pass, so the glass is not
   * a frame behind the styles it writes there. Does nothing when no draw is
   * waiting.
   */
  flush(): void;
  /**
   * Whether the node draws its glass right now. False while it is disabled,
   * has nothing to draw from, or shows the surface only because the user
   * prefers reduced transparency or the quality governor stepped down.
   */
  readonly refracting: boolean;
  /** Removes the element and gives up everything the node holds. */
  destroy(): void;
}

/**
 * A glass control without a framework: the same element, pixels and
 * behaviour as the React `GlassNode` drawing from a canvas source.
 *
 * ```ts
 * const node = createGlassNode({
 *   lens: { width: 64, height: 40, radius: 20 },
 *   sourceWidth: 240,
 *   sourceHeight: 40,
 *   lensX: 0,
 *   lensY: 0,
 *   drawSource: ({ ctx, metrics }) => drawTrack(ctx, metrics),
 *   sourceVersion: 0,
 * });
 * thumb.append(node.element);
 * node.update({ lensX: 88 });
 * ```
 */
export function createGlassNode(options: GlassNodeOptions): GlassNodeHandle {
  let state: GlassNodeOptions = { ...options };
  let destroyed = false;

  const root = document.createElement("span");
  const surface = document.createElement("div");
  surface.setAttribute("aria-hidden", "true");
  const shine = document.createElement("span");
  shine.setAttribute("aria-hidden", "true");
  shine.className = "lg-glass-surface__shine";
  const content = document.createElement("div");
  content.className = "lg-glass-surface__content";
  surface.append(shine, content);
  root.append(surface);
  /** Present only while the node can refract. */
  let canvas: HTMLCanvasElement | null = null;
  const surfaceStyle = new Map<string, string>();

  /** Cancels the render waiting for the next frame; null when none is. */
  let cancelRender: (() => void) | null = null;
  /** A draw is owed whatever the inputs say: asked for, or skipped while gated. */
  let dirty = true;
  /** What the canvas was last drawn from. */
  let drawn: readonly unknown[] | null = null;
  let webglFailed = false;
  /**
   * A surface's glass is in the canvas. Until it is (its program may still
   * be building, for the first surface on a page), the surface element
   * stands in for it.
   */
  let bodyShown = false;
  const painter = createGlassNodePainter({
    onFallback: () => {
      webglFailed = true;
      schedule();
    },
    onDraw: () => {
      if (bodyShown || state.thumb || !state.surface) return;
      bodyShown = true;
      setSurfaceStyle("display", "none");
    },
  });

  // Memos by content, so an update that repeats a value keeps identities.
  let lensMemo: { key: string; lens: ResolvedLensParams } | null = null;
  let tintMemo: { key: string; tint: GlassTint } | null = null;
  let engineMemo: { mode: LiquidGlassEngineMode; engine: LiquidGlassEngine } | null = null;
  /** Bumps when an engine that changes its output once loaded (WASM) is ready. */
  let readyVersion = 0;

  let transientState: ReturnType<typeof createTransientLensState> | null = null;
  let mapLensMemo: {
    lens: ResolvedLensParams;
    width: number;
    height: number;
    mapLens: ResolvedLensParams;
  } | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let settleKey = "";
  let held: { lens: ResolvedLensParams; mapLens: ResolvedLensParams } | null = null;

  let gate: RenderGate | null = null;
  let leaveGate: (() => void) | null = null;

  let reducedTransparency = false;
  let transparencyQuery: MediaQueryList | null = null;
  const onTransparencyChange = (event: MediaQueryListEvent): void => {
    reducedTransparency = event.matches;
    schedule();
  };
  if (typeof matchMedia === "function") {
    try {
      transparencyQuery = matchMedia(REDUCED_TRANSPARENCY_QUERY);
      reducedTransparency = transparencyQuery.matches;
      transparencyQuery.addEventListener?.("change", onTransparencyChange);
    } catch {
      transparencyQuery = null;
    }
  }
  const leaveQuality = subscribeGlassQuality(schedule);

  ensureLiquidGlassStyles();
  render();

  return {
    element: root,
    get refracting() {
      return canvas !== null;
    },
    // Both do nothing once destroyed: `schedule` is where that is checked.
    update(next) {
      state = { ...state, ...next };
      schedule();
    },
    invalidate() {
      dirty = true;
      schedule();
    },
    flush() {
      if (destroyed || !cancelRender) return;
      cancelRender();
      cancelRender = null;
      render();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelRender?.();
      cancelRender = null;
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = null;
      leaveQuality();
      transparencyQuery?.removeEventListener?.("change", onTransparencyChange);
      syncGate(false);
      painter.release();
      root.remove();
    },
  };

  /** Coalesces every change of a frame into one render (the latest state wins). */
  function schedule(): void {
    if (destroyed || cancelRender) return;
    if (typeof requestAnimationFrame !== "function") {
      render();
      return;
    }
    cancelRender = glassTicker.once("draw", () => {
      cancelRender = null;
      render();
    });
  }

  function syncGate(enabled: boolean): void {
    if (enabled === (gate !== null)) return;
    if (!enabled) {
      leaveGate?.();
      leaveGate = null;
      gate?.destroy();
      gate = null;
      return;
    }
    gate = createRenderGate(root);
    leaveGate = gate.subscribe((active) => {
      if (!active) return;
      // Back in view: repaint with whatever changed meanwhile.
      dirty = true;
      schedule();
    });
  }

  function resolveEngine(mode: LiquidGlassEngineMode): LiquidGlassEngine {
    if (engineMemo?.mode === mode) return engineMemo.engine;
    const engine = getSharedLiquidGlassEngine({ mode });
    engineMemo = { mode, engine };
    // A TS engine produces the same maps before and after `ready`; only an
    // engine that changes what it generates once loaded needs a second pass.
    if (engine.mode !== "ts") {
      void engine.ready.then(
        () => {
          if (engineMemo?.engine !== engine) return;
          readyVersion += 1;
          schedule();
        },
        // Load failure: the engine keeps serving TS maps; nothing to redraw.
        () => undefined,
      );
    }
    return engine;
  }

  function resolveLens(qualityLevel: ReturnType<typeof getGlassQualityLevel>): ResolvedLensParams {
    const key = `${JSON.stringify(state.lens ?? {})}|${qualityLevel}`;
    if (lensMemo?.key !== key) {
      const pixelRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      lensMemo = { key, lens: resolveNodeLens(state.lens, qualityLevel, pixelRatio) };
    }
    return lensMemo.lens;
  }

  function resolveTint(): GlassTint {
    const input = state.tint ?? "clear";
    const key = JSON.stringify(input);
    if (tintMemo?.key !== key) tintMemo = { key, tint: resolveGlassTint(input) };
    return tintMemo.tint;
  }

  /** The lens the map is looked up with: quantized during a resize burst. */
  function resolveMapLens(lens: ResolvedLensParams, settleMs: number): ResolvedLensParams {
    transientState ??= createTransientLensState(lens.width, lens.height);
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const transient = transientState.observe(lens.width, lens.height, now, settleMs);
    const size = transientMapSize(lens, transient);
    if (
      mapLensMemo?.lens !== lens ||
      mapLensMemo.width !== size.width ||
      mapLensMemo.height !== size.height
    ) {
      mapLensMemo = { lens, ...size, mapLens: mapLensAtSize(lens, size.width, size.height) };
    }

    // After `settleMs` without a size change, go back to the exact lens (one
    // last map at the exact size). A new size starts the wait again.
    const nextSettleKey = `${lens.width}|${lens.height}|${settleMs}`;
    if (nextSettleKey !== settleKey) {
      settleKey = nextSettleKey;
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = null;
      if (settleMs > 0 && transientState.transient) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          // Only ever set during a burst, and cleared when the size moves on.
          transientState?.settle();
          countMapSettleRebuild();
          schedule();
        }, settleMs);
      }
    }

    const mapLens = mapLensMemo.mapLens;
    if (mapLens !== lens && (held?.lens !== lens || held.mapLens !== mapLens)) countMapTransientHold();
    held = { lens, mapLens };
    return mapLens;
  }

  function setSurfaceStyle(name: string, value: string): void {
    if (surfaceStyle.get(name) === value) return;
    surfaceStyle.set(name, value);
    surface.style.setProperty(name, value);
  }

  function render(): void {
    const {
      sourceWidth,
      sourceHeight,
      lensX,
      lensY,
      drawSource,
      sourceVersion,
      sourceZoom = 1,
      renderer = "auto",
      engineMode = "auto",
      surfaceTone = "clear",
      surfaceBlur = 0,
      respectReducedTransparency = true,
      adaptiveQuality = true,
      pauseOffscreen = true,
      resizeSettleMs = DEFAULT_RESIZE_SETTLE_MS,
      disabled = false,
      thumb,
    } = state;
    // One body of glass, drawn like a thumb: in the canvas, by its look.
    const body = thumb ? undefined : state.surface;
    const shaped = thumb !== undefined || body !== undefined;

    // A thumb has one way to be drawn, and it is cheap (one small pass, no
    // map): the governor's steps would save nothing until the last, which
    // would take the thumb away in the middle of a press.
    // A surface likewise: its frost is the scene's one blur, and it has no map.
    const qualityLevel = adaptiveQuality && !shaped ? getGlassQualityLevel() : 0;
    // Quality level 3 is the reduced-transparency fallback: surface chrome
    // and tint, no refraction.
    const reduced = (respectReducedTransparency && reducedTransparency) || qualityLevel >= 3;
    const engine = resolveEngine(engineMode);
    const lens = resolveLens(qualityLevel);
    // No map for a thumb, so nothing to quantize while its lens grows.
    const mapLens = shaped ? lens : resolveMapLens(lens, resizeSettleMs);
    const baseTint = resolveTint();
    const tint = reduced ? withTintBackgroundAlpha(baseTint, 0.85) : baseTint;
    const canRender = !disabled && !reduced && sourceWidth > 0 && sourceHeight > 0;

    // The element: classes, the surface's tint and shape, the canvas.
    const rootClass = ["lg-glass-node", state.className].filter(Boolean).join(" ");
    if (root.className !== rootClass) root.className = rootClass;
    const surfaceClass = [
      "lg-glass-surface",
      `lg-glass-surface--${surfaceTone}`,
      "lg-glass-surface--pill",
      "lg-glass-surface--elevated",
      "lg-glass-node__surface",
      state.surfaceClassName,
    ]
      .filter(Boolean)
      .join(" ");
    if (surface.className !== surfaceClass) surface.className = surfaceClass;
    setSurfaceStyle("--lg-glass-blur", glassTokens.blur.default);
    for (const [name, value] of Object.entries(nodeSurfaceVariables(tint, lens, surfaceBlur))) {
      setSurfaceStyle(name, String(value));
    }
    setSurfaceStyle("border-radius", `${lens.radius}px`);
    // A thumb is all drawn in the canvas: it has no surface of its own.
    // So is a surface, once its glass is there: until then, and where glass cannot be drawn,
    // the element stands in for it.
    if (!body || !canRender) bodyShown = false;
    setSurfaceStyle("display", thumb || bodyShown ? "none" : "");

    syncGate(pauseOffscreen);

    if (!canRender) {
      // Surface only. The next canvas starts blank, and its first draw is owed.
      if (canvas) {
        canvas.remove();
        canvas = null;
        painter.release();
        drawn = null;
      }
      return;
    }
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.className = "lg-glass-node__canvas";
      root.insertBefore(canvas, surface);
    }

    const useWebgl = nodeUsesWebgl("canvas", renderer, webglFailed);
    // Everything the pixels depend on. The source counts by its version when
    // it has one, by its identity otherwise. The lens is covered by the map
    // lens, which is a new object whenever the lens is.
    const thumbKey = thumb ? JSON.stringify(thumb) : body ? JSON.stringify(body) : "";
    const inputs: readonly unknown[] = [
      sourceVersion !== undefined ? sourceVersion : drawSource,
      engine,
      // A thumb's lens changes size every frame of its lift: go by the
      // numbers it draws with, not by the quantized map lens.
      shaped ? `${lens.width}|${lens.height}|${lens.radius}` : mapLens,
      lensX,
      lensY,
      sourceWidth,
      sourceHeight,
      sourceZoom,
      readyVersion,
      useWebgl,
      thumbKey,
    ];
    if (!dirty && drawn && inputs.every((value, index) => Object.is(value, drawn?.[index]))) return;
    // Gated: the canvas keeps its last frame. Coming back into view always
    // repaints, so nothing needs remembering here.
    if (gate && !gate.active) return;
    dirty = false;
    drawn = inputs;

    const paint = {
      engine,
      lens,
      mapLens,
      sourceWidth,
      sourceHeight,
      lensX,
      lensY,
      source: drawSource,
      // A thumb's scene, and a surface's, does not depend on where the lens
      // is, unless it is zoomed: the zoom is about the lens's centre.
      sceneKey: shaped
        ? sourceZoom === 1
          ? nodeSceneKey(sourceVersion, 0, 0, sourceZoom)
          : nodeSceneKey(sourceVersion, lensX + lens.width / 2, lensY + lens.height / 2, sourceZoom)
        : nodeSceneKey(sourceVersion, lensX, lensY, sourceZoom),
      sourceZoom,
      thumb,
      surface: body,
    };
    if (useWebgl) {
      if (painter.paintWebgl(canvas, paint)) return;
      // No GPU for this node from here on; the same canvas takes the CPU draw.
      webglFailed = true;
      drawn = inputs.map((value, index) => (index === USES_WEBGL ? false : value));
    }
    painter.paintCpu(canvas, paint);
  }
}
