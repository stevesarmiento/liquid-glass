import { getDisplacementMapCacheStats } from "../engine/map-cache";
import { getMapUrlCacheStats } from "../render/svg/map-url-cache";
import { getGlassQualityLevel, noteGlassWork } from "./quality";

/**
 * Lightweight global performance counters for the glass pipeline. All
 * counters are monotonic totals — consumers (e.g. the playground PerfOverlay)
 * sample snapshots and diff them over time to derive rates. Counting is a few
 * integer increments, cheap enough to leave on in production.
 *
 * Also exposed on `globalThis.__LIQUID_GLASS_PERF__` for ad-hoc inspection:
 * `__LIQUID_GLASS_PERF__.snapshot()` in the console.
 */

export type GlassDrawBackend = "svg" | "canvas" | "webgl";

const counters = {
  drawsSvg: 0,
  drawsCanvas: 0,
  drawsWebgl: 0,
  blurCacheHits: 0,
  blurCacheMisses: 0,
  mapsGeneratedOutsideCache: 0,
  mapTransientHolds: 0,
  mapSettleRebuilds: 0,
  webglContextsCreated: 0,
  webglContextsDestroyed: 0,
  webglContextsLost: 0,
};

/**
 * Main-thread stages of a glass draw. These are CPU-side submit times
 * (`performance.now()` deltas), not GPU execution times — GL calls return
 * before the GPU runs them. GPU time is reported separately (`gpu`).
 */
export type GlassStage = "source" | "blur" | "glass" | "blit";

const GLASS_STAGES: readonly GlassStage[] = ["source", "blur", "glass", "blit"];

const stageTotals: Record<GlassStage, { ms: number; count: number }> = {
  source: { ms: 0, count: 0 },
  blur: { ms: 0, count: 0 },
  glass: { ms: 0, count: 0 },
  blit: { ms: 0, count: 0 },
};

const compositorTotals = { flushes: 0, instances: 0 };
/** How the shared compositor copies into the visible canvases (see render/blit-strategy.ts). */
let blitStrategy: "direct" | "snapshot" = "direct";
/** How big the shared compositor keeps its canvas (see render/blit-strategy.ts). */
let canvasFit: "roomy" | "snug" = "roomy";

const gpuTotals: { ms: number; samples: number; supported: boolean | null } = {
  ms: 0,
  samples: 0,
  supported: null,
};

const programTotals: { builds: number; parallel: boolean | null; blockedMs: number; readyMs: number } = {
  builds: 0,
  parallel: null,
  blockedMs: 0,
  readyMs: 0,
};

/** High-resolution clock for stage timing (0 where `performance` is missing). */
export function glassNow(): number {
  return typeof performance !== "undefined" ? performance.now() : 0;
}

/** Adds one timed run of `stage` (`ms` of main-thread time). */
export function addGlassStageTime(stage: GlassStage, ms: number): void {
  const total = stageTotals[stage];
  total.ms += ms > 0 ? ms : 0;
  total.count += 1;
}

/**
 * One set of shader programs built (a context's first ones, or a glass
 * program built later, by itself): whether the browser could report
 * completion without waiting, the main-thread time the build took, and the
 * time from its start until the programs were usable.
 */
export function noteGlassProgramBuild(parallel: boolean, blockedMs: number, readyMs: number): void {
  programTotals.builds += 1;
  programTotals.parallel = parallel;
  programTotals.blockedMs += blockedMs > 0 ? blockedMs : 0;
  programTotals.readyMs += readyMs > 0 ? readyMs : 0;
}

/** One compositor flush that drew `instances` glass instances. */
export function countCompositorFlush(instances: number): void {
  compositorTotals.flushes += 1;
  compositorTotals.instances += instances;
}

/** Whether GPU timer queries are available on the glass context (null = not probed). */
/** The shared compositor reports which way it copies into the visible canvases. */
export function setGlassBlitStrategy(strategy: "direct" | "snapshot"): void {
  blitStrategy = strategy;
}

/** The shared compositor reports how it sizes its canvas. */
export function setGlassCanvasFit(fit: "roomy" | "snug"): void {
  canvasFit = fit;
}

export function setGlassGpuTimingSupported(supported: boolean): void {
  gpuTotals.supported = supported;
}

/** One resolved GPU timer query covering a compositor flush. */
export function addGlassGpuTime(ms: number): void {
  gpuTotals.ms += ms > 0 ? ms : 0;
  gpuTotals.samples += 1;
}

export function countGlassDraw(backend: GlassDrawBackend, count = 1): void {
  if (backend === "svg") counters.drawsSvg += count;
  else if (backend === "canvas") counters.drawsCanvas += count;
  else counters.drawsWebgl += count;
  // Every draw feeds the adaptive quality governor's frame sampler.
  noteGlassWork();
}

export function countBlurCache(hit: boolean): void {
  if (hit) counters.blurCacheHits += 1;
  else counters.blurCacheMisses += 1;
}

/** Map generations that bypass the global cache (merged maps, raw engine use). */
export function countMapGeneratedOutsideCache(): void {
  counters.mapsGeneratedOutsideCache += 1;
}

/** Renders served with a transiently quantized map lens (resize bursts). */
export function countMapTransientHold(): void {
  counters.mapTransientHolds += 1;
}

/** Settle-timer regenerations back to the exact lens size after a burst. */
export function countMapSettleRebuild(): void {
  counters.mapSettleRebuilds += 1;
}

export function glassWebglContextCreated(): void {
  counters.webglContextsCreated += 1;
}

export function glassWebglContextDestroyed(): void {
  counters.webglContextsDestroyed += 1;
}

/** WebGL context-loss events on glass GL canvases (shared compositor / controller). */
export function glassWebglContextLost(): void {
  counters.webglContextsLost += 1;
}

export interface GlassPerfSnapshot {
  draws: { svg: number; canvas: number; webgl: number };
  maps: {
    /** Maps generated via the global cache (cache misses). */
    generated: number;
    /** Main-thread time spent generating those maps. */
    generatedMs: number;
    cacheHits: number;
    cacheMisses: number;
    /** Generations that bypassed the cache (merged maps, raw engine calls). */
    generatedOutsideCache: number;
    urlCacheHits: number;
    urlCacheMisses: number;
    /** Renders served with a transiently quantized map lens (resize bursts). */
    transientHolds: number;
    /** Settle regenerations back to the exact lens size after a burst. */
    settleRebuilds: number;
  };
  blur: { cacheHits: number; cacheMisses: number };
  /**
   * Cumulative main-thread time per draw stage: `source` (component source
   * redraw), `blur` (scene upload + blur passes), `glass` (refraction pass),
   * `blit` (copy into the visible canvases). `count` is the number of timed
   * runs, so `ms / count` is the mean cost of one run.
   */
  stages: Record<GlassStage, { ms: number; count: number }>;
  /** Shared-compositor batching: flushes run, and instances drawn across them. */
  compositor: { flushes: number; instances: number };
  /**
   * How the shared compositor copies its drawing into the visible canvases:
   * "direct" from the GL canvas, or "snapshot" once it has measured direct
   * copies to be slow in this browser (Firefox). A state, not a counter:
   * `resetGlassPerfCounters` leaves it.
   */
  blitStrategy: "direct" | "snapshot";
  /**
   * How big the shared compositor keeps its canvas: "roomy" (sized for the
   * largest recent flush), or "snug" (sized for each flush) once it has
   * measured that copies hold the main thread in this browser (Firefox),
   * where each copy costs the whole canvas. A state, like `blitStrategy`.
   */
  canvasFit: "roomy" | "snug";
  /**
   * GPU execution time of compositor flushes, from timer queries. Opt-in
   * (`setGlassGpuTimingEnabled`) and only where the browser exposes
   * `EXT_disjoint_timer_query_webgl2`; `supported` is null until probed.
   */
  gpu: { ms: number; samples: number; supported: boolean | null };
  webglContexts: { created: number; destroyed: number; active: number; lost: number };
  /**
   * Shader program builds: one per GL context for the programs it starts
   * with, one more for a glass program built when a shape first needs it
   * (the merged one, on the shared context), and the same again after a
   * context restore.
   * `blockedMs` is the main-thread time they took in total; `readyMs` the
   * time from each build's start until its programs were usable, in total.
   * `parallel` says whether the last one could wait without blocking
   * (`KHR_parallel_shader_compile`); null until one was built.
   */
  programs: { builds: number; parallel: boolean | null; blockedMs: number; readyMs: number };
  /** Current adaptive quality level (0 full … 3 surface-only). */
  qualityLevel: number;
}

export function getGlassPerfSnapshot(): GlassPerfSnapshot {
  const mapStats = getDisplacementMapCacheStats();
  const urlStats = getMapUrlCacheStats();
  return {
    draws: {
      svg: counters.drawsSvg,
      canvas: counters.drawsCanvas,
      webgl: counters.drawsWebgl,
    },
    maps: {
      generated: mapStats.generated,
      generatedMs: mapStats.generatedMs,
      cacheHits: mapStats.hits,
      cacheMisses: mapStats.misses,
      generatedOutsideCache: counters.mapsGeneratedOutsideCache,
      urlCacheHits: urlStats.hits,
      urlCacheMisses: urlStats.misses,
      transientHolds: counters.mapTransientHolds,
      settleRebuilds: counters.mapSettleRebuilds,
    },
    blur: { cacheHits: counters.blurCacheHits, cacheMisses: counters.blurCacheMisses },
    stages: {
      source: { ...stageTotals.source },
      blur: { ...stageTotals.blur },
      glass: { ...stageTotals.glass },
      blit: { ...stageTotals.blit },
    },
    compositor: { ...compositorTotals },
    blitStrategy,
    canvasFit,
    gpu: { ...gpuTotals },
    webglContexts: {
      created: counters.webglContextsCreated,
      destroyed: counters.webglContextsDestroyed,
      active: counters.webglContextsCreated - counters.webglContextsDestroyed,
      lost: counters.webglContextsLost,
    },
    programs: { ...programTotals },
    qualityLevel: getGlassQualityLevel(),
  };
}

/** Resets the draw/blur/context counters (map cache stats reset separately). */
export function resetGlassPerfCounters(): void {
  counters.drawsSvg = 0;
  counters.drawsCanvas = 0;
  counters.drawsWebgl = 0;
  counters.blurCacheHits = 0;
  counters.blurCacheMisses = 0;
  counters.mapsGeneratedOutsideCache = 0;
  counters.mapTransientHolds = 0;
  counters.mapSettleRebuilds = 0;
  for (const stage of GLASS_STAGES) {
    stageTotals[stage].ms = 0;
    stageTotals[stage].count = 0;
  }
  compositorTotals.flushes = 0;
  compositorTotals.instances = 0;
  gpuTotals.ms = 0;
  gpuTotals.samples = 0;
  programTotals.builds = 0;
  programTotals.blockedMs = 0;
  programTotals.readyMs = 0;
  // `gpu.supported` and `programs.parallel` are capabilities, not counters:
  // they survive resets.
  // Context counters are a live gauge; resetting them would corrupt `active`.
}

declare global {
  // eslint-disable-next-line no-var
  var __LIQUID_GLASS_PERF__:
    | {
        snapshot: typeof getGlassPerfSnapshot;
        reset: typeof resetGlassPerfCounters;
      }
    | undefined;
}

if (typeof globalThis !== "undefined") {
  globalThis.__LIQUID_GLASS_PERF__ = {
    snapshot: getGlassPerfSnapshot,
    reset: resetGlassPerfCounters,
  };
}
