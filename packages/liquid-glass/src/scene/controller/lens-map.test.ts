import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { clearDisplacementMapCache } from "../../engine/map-cache";
import { createTsLiquidGlassEngine, mapKey } from "../../engine/ts-engine";
import { MAP_REGEN_MIN_INTERVAL_MS, createLensMapSource } from "./lens-map";

describe("createLensMapSource", () => {
  const engine = createTsLiquidGlassEngine();
  const small = normalizeLensParams({ width: 40, height: 30, radius: 10, mapSize: 32 });
  const other = normalizeLensParams({ width: 60, height: 30, radius: 10, mapSize: 32 });
  const third = normalizeLensParams({ width: 80, height: 30, radius: 10, mapSize: 32 });
  let retry: ReturnType<typeof vi.fn<() => void>>;
  let onGenerated: ReturnType<typeof vi.fn<(ms: number) => void>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    clearDisplacementMapCache();
    retry = vi.fn();
    onGenerated = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearDisplacementMapCache();
  });

  const create = () => createLensMapSource({ engine, retry, onGenerated });

  it("generates the first map at once", () => {
    const source = create();
    expect(source.version).toBe(0);

    const map = source.resolve(small, mapKey(small));

    expect(map).not.toBeNull();
    expect(map!.width).toBe(32);
    expect(source.version).toBe(1);
    expect(onGenerated).toHaveBeenCalledTimes(1);
    expect(onGenerated.mock.calls[0][0]).toBeGreaterThanOrEqual(0);
  });

  it("hands back the same map while the lens is unchanged", () => {
    const source = create();
    const map = source.resolve(small, mapKey(small));
    vi.advanceTimersByTime(1000);

    expect(source.resolve(small, mapKey(small))).toBe(map);
    expect(source.version).toBe(1);
    expect(onGenerated).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it("generates a changed lens straight away once the interval has passed", () => {
    const source = create();
    const first = source.resolve(small, mapKey(small));
    vi.advanceTimersByTime(MAP_REGEN_MIN_INTERVAL_MS);

    const second = source.resolve(other, mapKey(other));

    expect(second).not.toBe(first);
    expect(source.version).toBe(2);
    expect(retry).not.toHaveBeenCalled();
  });

  it("mid-burst keeps the previous map and asks to be tried again when the interval is up", () => {
    const source = create();
    const first = source.resolve(small, mapKey(small));
    vi.advanceTimersByTime(MAP_REGEN_MIN_INTERVAL_MS - 1);

    expect(source.resolve(other, mapKey(other))).toBe(first);
    expect(source.version).toBe(1);
    expect(retry).not.toHaveBeenCalled();

    // More changes in the burst do not stack up more timers.
    expect(source.resolve(third, mapKey(third))).toBe(first);
    vi.advanceTimersByTime(MAP_REGEN_MIN_INTERVAL_MS - 1);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);

    // The retry lands the latest value.
    const latest = source.resolve(third, mapKey(third));
    expect(latest).not.toBe(first);
    expect(latest!.width).toBe(32);
    expect(source.version).toBe(2);
    vi.advanceTimersByTime(1000);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("can throttle again after a retry fired", () => {
    const source = create();
    source.resolve(small, mapKey(small));
    source.resolve(other, mapKey(other));
    vi.advanceTimersByTime(MAP_REGEN_MIN_INTERVAL_MS);
    source.resolve(other, mapKey(other));
    expect(source.version).toBe(2);

    source.resolve(third, mapKey(third));
    vi.advanceTimersByTime(MAP_REGEN_MIN_INTERVAL_MS);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("measures the interval from the last generation, not the last request", () => {
    const source = create();
    source.resolve(small, mapKey(small));
    vi.advanceTimersByTime(100);
    source.resolve(other, mapKey(other)); // throttled
    vi.advanceTimersByTime(30);

    // 130ms after the first generation: allowed, though only 30ms after the request.
    source.resolve(other, mapKey(other));
    expect(source.version).toBe(2);
  });

  it("destroy() drops the pending retry", () => {
    const source = create();
    source.resolve(small, mapKey(small));
    source.resolve(other, mapKey(other));
    source.destroy();
    vi.advanceTimersByTime(1000);

    expect(retry).not.toHaveBeenCalled();
    // And is safe to call with nothing pending.
    source.destroy();
  });
});
