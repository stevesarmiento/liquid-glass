import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearDisplacementMapCache, getCachedDisplacementMap } from "../engine/map-cache";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import {
  addGlassGpuTime,
  addGlassStageTime,
  countBlurCache,
  countCompositorFlush,
  countGlassDraw,
  getGlassPerfSnapshot,
  glassNow,
  resetGlassPerfCounters,
  setGlassGpuTimingSupported,
} from "./perf-stats";
import { resetGlassQualityForTests } from "./quality";

beforeEach(() => {
  resetGlassPerfCounters();
  clearDisplacementMapCache();
});

afterEach(() => {
  resetGlassQualityForTests();
  vi.restoreAllMocks();
});

describe("glass perf counters", () => {
  it("counts draws per backend", () => {
    countGlassDraw("svg");
    countGlassDraw("canvas", 2);
    countGlassDraw("webgl", 3);
    expect(getGlassPerfSnapshot().draws).toEqual({ svg: 1, canvas: 2, webgl: 3 });
  });

  it("counts blur cache hits and misses", () => {
    countBlurCache(true);
    countBlurCache(false);
    countBlurCache(false);
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 1, cacheMisses: 2 });
  });

  it("accumulates stage time and run counts independently per stage", () => {
    addGlassStageTime("source", 1.5);
    addGlassStageTime("source", 0.5);
    addGlassStageTime("blur", 4);
    addGlassStageTime("glass", 0.25);
    addGlassStageTime("blit", 0.75);
    const { stages } = getGlassPerfSnapshot();
    expect(stages.source).toEqual({ ms: 2, count: 2 });
    expect(stages.blur).toEqual({ ms: 4, count: 1 });
    expect(stages.glass).toEqual({ ms: 0.25, count: 1 });
    expect(stages.blit).toEqual({ ms: 0.75, count: 1 });
  });

  it("never lets a negative or NaN duration reduce a stage total", () => {
    addGlassStageTime("glass", 2);
    addGlassStageTime("glass", -5);
    addGlassStageTime("glass", Number.NaN);
    const { glass } = getGlassPerfSnapshot().stages;
    expect(glass.ms).toBe(2);
    // The runs still happened; only their bogus durations are dropped.
    expect(glass.count).toBe(3);
  });

  it("tracks compositor flushes and the instances drawn across them", () => {
    countCompositorFlush(1);
    countCompositorFlush(12);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 2, instances: 13 });
  });

  it("reports GPU time only once probed, and keeps the capability across resets", () => {
    expect(getGlassPerfSnapshot().gpu.samples).toBe(0);
    setGlassGpuTimingSupported(true);
    addGlassGpuTime(0.4);
    addGlassGpuTime(0.6);
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 1, samples: 2, supported: true });

    resetGlassPerfCounters();
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 0, samples: 0, supported: true });

    setGlassGpuTimingSupported(false);
    expect(getGlassPerfSnapshot().gpu.supported).toBe(false);
  });

  it("snapshots are copies: mutating one does not corrupt the counters", () => {
    addGlassStageTime("blur", 1);
    const first = getGlassPerfSnapshot();
    first.stages.blur.ms = 999;
    first.compositor.flushes = 999;
    first.gpu.ms = 999;
    const second = getGlassPerfSnapshot();
    expect(second.stages.blur.ms).toBe(1);
    expect(second.compositor.flushes).toBe(0);
    expect(second.gpu.ms).toBe(0);
  });

  it("reset clears stage, flush and draw counters", () => {
    countGlassDraw("webgl");
    addGlassStageTime("blit", 3);
    countCompositorFlush(4);
    resetGlassPerfCounters();
    const snap = getGlassPerfSnapshot();
    expect(snap.draws.webgl).toBe(0);
    expect(snap.stages.blit).toEqual({ ms: 0, count: 0 });
    expect(snap.compositor).toEqual({ flushes: 0, instances: 0 });
  });

  it("times map generation on cache misses only", () => {
    const engine = createTsLiquidGlassEngine();
    const clock = vi.spyOn(performance, "now");
    let now = 100;
    clock.mockImplementation(() => now);
    const generate = vi.spyOn(engine, "generateDisplacementMap").mockImplementation((params) => {
      now += 7; // each generation "takes" 7ms
      return { width: params.mapSize, height: params.mapSize, rgba: new Uint8ClampedArray(4) };
    });

    getCachedDisplacementMap(engine, { mapSize: 16 });
    getCachedDisplacementMap(engine, { mapSize: 16 }); // hit: no time added
    getCachedDisplacementMap(engine, { mapSize: 32 });

    expect(generate).toHaveBeenCalledTimes(2);
    const { maps } = getGlassPerfSnapshot();
    expect(maps.generated).toBe(2);
    expect(maps.generatedMs).toBe(14);
    expect(maps.cacheHits).toBe(1);
  });

  it("glassNow is monotonic and finite", () => {
    const a = glassNow();
    const b = glassNow();
    expect(Number.isFinite(a)).toBe(true);
    expect(b).toBeGreaterThanOrEqual(a);
  });

  it("exposes the snapshot on globalThis for console inspection", () => {
    countGlassDraw("svg");
    expect(globalThis.__LIQUID_GLASS_PERF__?.snapshot().draws.svg).toBe(1);
    globalThis.__LIQUID_GLASS_PERF__?.reset();
    expect(getGlassPerfSnapshot().draws.svg).toBe(0);
  });
});
