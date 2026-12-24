import { describe, expect, it } from "vitest";
import type { GlassPerfSnapshot } from "liquid-glass";

import { formatPerfOverlay } from "./perfOverlayText";

function snapshot(overrides: Partial<GlassPerfSnapshot> = {}): GlassPerfSnapshot {
  return {
    draws: { svg: 0, canvas: 0, webgl: 0 },
    maps: {
      generated: 0,
      generatedMs: 0,
      cacheHits: 0,
      cacheMisses: 0,
      generatedOutsideCache: 0,
      urlCacheHits: 0,
      urlCacheMisses: 0,
      transientHolds: 0,
      settleRebuilds: 0,
    },
    blur: { cacheHits: 0, cacheMisses: 0 },
    stages: {
      source: { ms: 0, count: 0 },
      blur: { ms: 0, count: 0 },
      glass: { ms: 0, count: 0 },
      blit: { ms: 0, count: 0 },
    },
    compositor: { flushes: 0, instances: 0 },
    blitStrategy: "direct",
    canvasFit: "roomy",
    gpu: { ms: 0, samples: 0, supported: null },
    webglContexts: { created: 1, destroyed: 0, active: 1, lost: 0 },
    programs: { builds: 0, parallel: null, blockedMs: 0, readyMs: 0 },
    qualityLevel: 0,
    ...overrides,
  };
}

describe("formatPerfOverlay", () => {
  it("reports all-zero rates for an idle page", () => {
    const text = formatPerfOverlay(snapshot(), snapshot(), 0.5);
    expect(text).toContain("draws/s  svg 0  cpu 0  gl 0");
    expect(text).toContain("hit 100%");
    expect(text).toContain("cpu ms/s source 0.0  blur 0.0  glass 0.0  blit 0.0");
    expect(text).toContain("flush/s  0  (0 per flush)");
    expect(text).toContain("gpu      —");
  });

  it("says when the compositor copies from a snapshot, as of the newer reading", () => {
    const direct = snapshot({ compositor: { flushes: 30, instances: 60 } });
    const viaSnapshot = snapshot({ compositor: { flushes: 30, instances: 60 }, blitStrategy: "snapshot" });
    expect(formatPerfOverlay(snapshot(), direct, 0.5)).toMatch(/^flush\/s {2}60 {2}\(2\.0 per flush\)$/m);
    expect(formatPerfOverlay(snapshot(), viaSnapshot, 0.5)).toMatch(
      /^flush\/s {2}60 {2}\(2\.0 per flush\) {2}via snapshot$/m,
    );
    // What it copied with before does not matter.
    expect(formatPerfOverlay(viaSnapshot, direct, 0.5)).not.toContain("via snapshot");
  });

  it("says when the shared canvas is kept snug, after the way it copies", () => {
    const flushes = { compositor: { flushes: 30, instances: 60 } };
    const snug = snapshot({ ...flushes, canvasFit: "snug" });
    const both = snapshot({ ...flushes, canvasFit: "snug", blitStrategy: "snapshot" });
    expect(formatPerfOverlay(snapshot(), snug, 0.5)).toMatch(
      /^flush\/s {2}60 {2}\(2\.0 per flush\) {2}snug canvas$/m,
    );
    expect(formatPerfOverlay(snapshot(), both, 0.5)).toMatch(
      /^flush\/s {2}60 {2}\(2\.0 per flush\) {2}via snapshot {2}snug canvas$/m,
    );
    expect(formatPerfOverlay(snug, snapshot(flushes), 0.5)).not.toContain("snug canvas");
  });

  it("reports shader program builds as totals, and whether they ran in the background", () => {
    expect(formatPerfOverlay(snapshot(), snapshot(), 0.5)).toContain("shaders  —");
    const background = snapshot({ programs: { builds: 1, parallel: true, blockedMs: 1.24, readyMs: 5.61 } });
    // Totals: the same line whatever the earlier snapshot held.
    for (const previous of [snapshot(), background]) {
      expect(formatPerfOverlay(previous, background, 0.5)).toContain(
        "shaders  1 build  1.2 ms main thread  ready in 5.6 ms  (background)",
      );
    }
    const waited = snapshot({ programs: { builds: 2, parallel: false, blockedMs: 18, readyMs: 18 } });
    const text = formatPerfOverlay(snapshot(), waited, 0.5);
    expect(text).toContain("shaders  2 builds  18.0 ms main thread  ready in 18.0 ms");
    expect(text).not.toContain("(background)");
  });

  it("derives per-second rates from the snapshot delta", () => {
    const before = snapshot();
    const after = snapshot({
      draws: { svg: 0, canvas: 0, webgl: 60 },
      stages: {
        source: { ms: 1, count: 30 },
        blur: { ms: 2, count: 30 },
        glass: { ms: 3, count: 60 },
        blit: { ms: 4, count: 30 },
      },
      compositor: { flushes: 30, instances: 60 },
      gpu: { ms: 15, samples: 30, supported: true },
    });
    const text = formatPerfOverlay(before, after, 0.5);
    expect(text).toContain("gl 120");
    expect(text).toContain("cpu ms/s source 2.0  blur 4.0  glass 6.0  blit 8.0");
    expect(text).toContain("flush/s  60  (2.0 per flush)");
    expect(text).toContain("gpu      30.0 ms/s  (0.500 ms/flush)");
  });

  it("says when GPU timer queries are unavailable", () => {
    const text = formatPerfOverlay(snapshot(), snapshot({ gpu: { ms: 0, samples: 0, supported: false } }), 1);
    expect(text).toContain("timer queries unavailable");
  });

  it("computes the map cache hit rate over the interval only", () => {
    const before = snapshot({ maps: { ...snapshot().maps, cacheHits: 100, cacheMisses: 100 } });
    const after = snapshot({ maps: { ...snapshot().maps, cacheHits: 103, cacheMisses: 101 } });
    expect(formatPerfOverlay(before, after, 1)).toContain("hit 75%");
  });

  it("never divides by a zero interval", () => {
    const text = formatPerfOverlay(snapshot(), snapshot({ draws: { svg: 1, canvas: 0, webgl: 0 } }), 0);
    expect(text).toContain("svg 1000");
  });
});
