import { getSharedLiquidGlassEngine } from "../engine/create-engine";
import { mapKey } from "../engine/ts-engine";
import type { LensPosition } from "../engine/types";
import { glassTicker } from "../motion/ticker";
import { setStyle } from "../render/svg/dom";
import { applyImageLens } from "./controller/image-pass";
import { createLensMapSource } from "./controller/lens-map";
import { createMergedPass } from "./controller/merged-pass";
import { createSceneOverlays } from "./controller/overlays";
import {
  lensParamsForInstance,
  normalizeOptions,
  resolveMergedRenderer,
  resolveRenderer,
} from "./controller/state";
import { createSvgPass } from "./controller/svg-pass";
import type {
  LiquidGlassController,
  LiquidGlassControllerOptions,
  LiquidGlassControllerStats,
  LiquidGlassRenderer,
} from "./controller/types";
import { createRenderGate, type RenderGate } from "./render-gate";

export { DEFAULT_MERGED_BLEND } from "./controller/types";
export type {
  LensInstanceInput,
  LiquidGlassController,
  LiquidGlassControllerOptions,
  LiquidGlassControllerStats,
  LiquidGlassRenderer,
} from "./controller/types";

const REDUCED_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce)";

let nextFilterId = 0;

/**
 * One glass lens (or a merged group) over a container. This file decides
 * when to draw and which path draws; the paths themselves are in
 * `controller/`:
 *
 * - `svg-pass.ts`: live DOM through an SVG filter.
 * - `image-pass.ts`: one lens over an image scene (WebGL, CPU fallback).
 * - `merged-pass.ts`: merged lenses over an image scene.
 *
 * They share `lens-map.ts` (the single-lens map) and `overlays.ts` (the
 * scene image and the two canvases laid over the container).
 */
export function createLiquidGlassController(options: LiquidGlassControllerOptions): LiquidGlassController {
  const engine = options.engine ?? getSharedLiquidGlassEngine({ mode: "auto" });
  const stats: LiquidGlassControllerStats = {
    activeEngine: engine.mode,
    activeRenderer: "svg",
    applyCount: 0,
    domWrites: 0,
    lastMapMs: 0,
    lastApplyMs: 0,
  };
  let state = normalizeOptions({ ...options, engine });
  let warnedMergedFallback = false;
  let destroyed = false;
  /** Cancels the apply waiting for the next frame; null when none is. */
  let cancelApply: (() => void) | null = null;
  // Offscreen/hidden gating (pauseOffscreen): applies are deferred while
  // gated and replayed on re-entry.
  let renderGate: RenderGate | null = null;
  let pendingWhileGated = false;

  const onGenerated = (ms: number): void => {
    stats.lastMapMs = ms;
  };
  const svgPass = createSvgPass(`liquid-glass-filter-${nextFilterId++}`);
  const overlays = createSceneOverlays({
    container: () => state.container,
    invalidate: scheduleApply,
    isDestroyed: () => destroyed,
  });
  const lensMap = createLensMapSource({ engine, retry: scheduleApply, onGenerated });
  const mergedPass = createMergedPass({ engine, overlays, onGenerated });

  // Reduced-transparency media query (guard absence, e.g. jsdom/older engines).
  let reducedTransparency = false;
  let transparencyQuery: MediaQueryList | null = null;
  const onTransparencyChange = (event: MediaQueryListEvent): void => {
    reducedTransparency = event.matches;
    scheduleApply();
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

  // Resize handling (guard absence in non-browser test environments).
  let resizeObserver: ResizeObserver | null = null;
  const observedElements = new Set<Element>();
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => scheduleApply());
  }

  if (options.pauseOffscreen ?? true) {
    renderGate = createRenderGate(state.container);
    renderGate.subscribe((active) => {
      if (active && pendingWhileGated && !destroyed) {
        pendingWhileGated = false;
        scheduleApply();
      }
    });
  }

  state.container.prepend(svgPass.svg);
  syncResizeObserver();
  apply();
  void engine.ready
    .then(() => {
      if (!destroyed) scheduleApply();
    })
    .catch(() => undefined);

  return {
    stats,
    update(next) {
      if (destroyed) return;
      state = normalizeOptions({ ...state, ...next, engine });
      syncResizeObserver();
      scheduleApply();
    },
    setPosition: setPositionFast,
    setLensPosition(index, position) {
      if (destroyed) return;
      if (!state.lenses || state.lenses.length === 0) {
        // Single-lens mode: index 0 aliases setPosition.
        if (index !== 0) return;
        setPositionFast(position);
        return;
      }
      const current = state.lenses[index];
      if (!current) return;
      // Fast path mirroring setPosition: skip the full option/lens
      // re-normalization and only swap that lens's (already cheap) position.
      const lenses = state.lenses.slice();
      lenses[index] = {
        ...current,
        position: {
          x: position.x ?? current.position.x,
          y: position.y ?? current.position.y,
          unit: position.unit ?? current.position.unit,
        },
      };
      state = { ...state, lenses };
      scheduleApply();
    },
    destroy() {
      destroyed = true;
      cancelApply?.();
      cancelApply = null;
      lensMap.destroy();
      resizeObserver?.disconnect();
      observedElements.clear();
      renderGate?.destroy();
      renderGate = null;
      transparencyQuery?.removeEventListener?.("change", onTransparencyChange);
      svgPass.destroy();
      overlays.destroy();
      if (state.source) setStyle(state.source, "filter", "");
      if (state.target) setStyle(state.target, "filter", "");
      if (state.target) setStyle(state.target, "visibility", "");
    },
  };

  /**
   * Fast path for pointer-driven drags: skip the full option/lens
   * re-normalization and only swap the (already cheap) position.
   */
  function setPositionFast(position: LensPosition): void {
    if (destroyed) return;
    state = {
      ...state,
      position: {
        x: position.x ?? state.position.x,
        y: position.y ?? state.position.y,
        unit: position.unit ?? state.position.unit,
      },
    };
    scheduleApply();
  }

  /** Coalesce all applies into one per frame (latest state wins). */
  function scheduleApply(): void {
    if (destroyed) return;
    // Offscreen/hidden: remember that work is pending and run it on re-entry
    // (the latest state wins, exactly like rAF coalescing).
    if (renderGate && !renderGate.active) {
      pendingWhileGated = true;
      return;
    }
    if (typeof requestAnimationFrame !== "function") {
      apply();
      return;
    }
    cancelApply ??= glassTicker.once("draw", () => {
      cancelApply = null;
      apply();
    });
  }

  function syncResizeObserver(): void {
    if (!resizeObserver) return;
    const wanted = new Set<Element>([state.container]);
    if (state.mode === "target" && state.target) wanted.add(state.target);
    for (const element of observedElements) {
      if (!wanted.has(element)) {
        resizeObserver.unobserve(element);
        observedElements.delete(element);
      }
    }
    for (const element of wanted) {
      if (!observedElements.has(element)) {
        resizeObserver.observe(element);
        observedElements.add(element);
      }
    }
  }

  function apply(): void {
    if (destroyed) return;
    const applyStarted = performance.now();
    const targetElement = state.mode === "target" ? (state.target ?? state.source) : state.source;
    if (!targetElement) return;

    if (state.respectReducedTransparency && reducedTransparency) {
      let domWrites = 0;
      domWrites += Number(overlays.hideCpu());
      domWrites += Number(overlays.hideWebgl());
      domWrites += Number(setStyle(targetElement, "filter", ""));
      if (state.source) domWrites += Number(setStyle(state.source, "filter", ""));
      if (state.target) {
        domWrites += Number(setStyle(state.target, "filter", ""));
        domWrites += Number(setStyle(state.target, "visibility", ""));
      }
      finishApply(applyStarted, domWrites, resolveRenderer(state));
      return;
    }

    // Two or more lens instances request merged "liquid blend" rendering,
    // which needs a pixel-readable scene (webgl/canvas + image). Otherwise
    // warn once (dev only) and fall through rendering only the primary lens.
    if (state.lenses && state.lenses.length >= 2) {
      const mergedRenderer = resolveMergedRenderer(state);
      if (mergedRenderer) {
        const merged = mergedPass.apply(state, targetElement, mergedRenderer);
        finishApply(applyStarted, merged.domWrites, merged.renderer);
        return;
      }
      warnMergedFallback();
    }

    // Single-lens path. When a `lenses` array is present the primary entry
    // supplies the position and per-lens size overrides.
    const primary = state.lenses && state.lenses.length > 0 ? state.lenses[0] : null;
    const lens = primary ? lensParamsForInstance(state.lens, primary) : state.lens;
    const position = primary ? primary.position : state.position;

    // The SVG filter applies in the filtered element's user space, so in
    // "source" mode geometry must come from the source element's rect (it can
    // differ from the container), while "target" mode positions the overlay
    // within the container.
    const geometryElement = state.mode === "source" ? (state.source ?? state.container) : state.container;
    const rect = geometryElement.getBoundingClientRect();
    const geometry = engine.computeLensGeometry({
      containerWidth: rect.width,
      containerHeight: rect.height,
      x: position.x,
      y: position.y,
      unit: position.unit,
      mode: state.mode,
      lens,
    });
    const key = mapKey(lens);
    const map = lensMap.resolve(lens, key);

    let activeRenderer = resolveRenderer(state);
    if (activeRenderer === "webgl" && !overlays.webgl("rect")) activeRenderer = "canvas";

    if (activeRenderer !== "svg") {
      const domWrites = applyImageLens({
        overlays,
        renderer: activeRenderer,
        state,
        targetElement,
        lens,
        geometry,
        key,
        map,
      });
      finishApply(applyStarted, domWrites, activeRenderer);
      return;
    }

    let domWrites = 0;
    domWrites += Number(overlays.hideCpu());
    domWrites += Number(overlays.hideWebgl());
    domWrites += svgPass.apply({
      state,
      targetElement,
      lens,
      geometry,
      key,
      map,
      mapVersion: lensMap.version,
    });
    finishApply(applyStarted, domWrites, activeRenderer);
  }

  /** Dev-only, once per controller: merged mode needs webgl/canvas + image. */
  function warnMergedFallback(): void {
    if (warnedMergedFallback) return;
    warnedMergedFallback = true;
    const env = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV;
    if (env === "production") return;
    // eslint-disable-next-line no-console
    console.warn(
      "[liquid-glass] Multiple lenses (liquid blend) require a pixel-readable scene: " +
        'set `sourceImageUrl` and use renderer "webgl", "canvas", or "auto". ' +
        "Rendering only the first lens.",
    );
  }

  function finishApply(
    applyStarted: number,
    domWrites: number,
    activeRenderer: Exclude<LiquidGlassRenderer, "auto">,
  ): void {
    stats.activeRenderer = activeRenderer;
    stats.activeEngine = engine.mode;
    stats.applyCount += 1;
    stats.domWrites += domWrites;
    stats.lastApplyMs = performance.now() - applyStarted;
    state.onStats?.({ ...stats });
  }
}
