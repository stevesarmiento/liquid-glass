import type { GlassPerfSnapshot } from "liquid-glass";

/**
 * Pure formatter for the PerfOverlay: turns two monotonic snapshots and the
 * time between them into per-second rates. Kept free of React/DOM so it can
 * be unit-tested.
 */
export function formatPerfOverlay(
  previous: GlassPerfSnapshot,
  next: GlassPerfSnapshot,
  seconds: number,
): string {
  const span = Math.max(0.001, seconds);
  const rate = (after: number, before: number) => Math.round((after - before) / span);
  /** Milliseconds of work per second of wall time (10 = 1% of the main thread). */
  const msPerSecond = (after: number, before: number) => ((after - before) / span).toFixed(1);

  const hits = next.maps.cacheHits - previous.maps.cacheHits;
  const misses = next.maps.cacheMisses - previous.maps.cacheMisses;
  const lookups = hits + misses;
  const hitPercent = lookups > 0 ? Math.round((hits / lookups) * 100) : 100;

  const flushes = next.compositor.flushes - previous.compositor.flushes;
  const flushed = next.compositor.instances - previous.compositor.instances;
  const perFlush = flushes > 0 ? (flushed / flushes).toFixed(1) : "0";

  const gpuSamples = next.gpu.samples - previous.gpu.samples;
  const gpuLine =
    next.gpu.supported === false
      ? "gpu      timer queries unavailable"
      : gpuSamples > 0
        ? `gpu      ${msPerSecond(next.gpu.ms, previous.gpu.ms)} ms/s  (${((next.gpu.ms - previous.gpu.ms) / gpuSamples).toFixed(3)} ms/flush)`
        : "gpu      —";

  // Totals, not rates: shader programs are built once per GL context (the
  // merged glass program as a build of its own, when a shape first needs it).
  const { programs } = next;
  const programsLine =
    programs.builds === 0
      ? "shaders  —"
      : `shaders  ${programs.builds} build${programs.builds === 1 ? "" : "s"}  ${programs.blockedMs.toFixed(1)} ms main thread  ready in ${programs.readyMs.toFixed(1)} ms${programs.parallel ? "  (background)" : ""}`;

  const stage = (name: keyof GlassPerfSnapshot["stages"]) =>
    msPerSecond(next.stages[name].ms, previous.stages[name].ms);

  return [
    `draws/s  svg ${rate(next.draws.svg, previous.draws.svg)}  cpu ${rate(next.draws.canvas, previous.draws.canvas)}  gl ${rate(next.draws.webgl, previous.draws.webgl)}`,
    `maps/s   gen ${rate(next.maps.generated, previous.maps.generated)}  hit ${hitPercent}%  (other ${rate(next.maps.generatedOutsideCache, previous.maps.generatedOutsideCache)})  ${msPerSecond(next.maps.generatedMs, previous.maps.generatedMs)} ms/s`,
    `blur/s   hit ${rate(next.blur.cacheHits, previous.blur.cacheHits)}  miss ${rate(next.blur.cacheMisses, previous.blur.cacheMisses)}`,
    `cpu ms/s source ${stage("source")}  blur ${stage("blur")}  glass ${stage("glass")}  blit ${stage("blit")}`,
    // "via snapshot", "snug canvas": this browser's copies were measured slow (Firefox).
    `flush/s  ${rate(next.compositor.flushes, previous.compositor.flushes)}  (${perFlush} per flush)${next.blitStrategy === "snapshot" ? "  via snapshot" : ""}${next.canvasFit === "snug" ? "  snug canvas" : ""}`,
    gpuLine,
    programsLine,
    `gl ctx   ${next.webglContexts.active} active (${next.webglContexts.created} created)  q${next.qualityLevel}`,
  ].join("\n");
}
