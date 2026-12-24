import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import type { ResolvedLensParams } from "../engine/types";
import { getGlassPerfSnapshot } from "../scene/perf-stats";
import { DEFAULT_RESIZE_SETTLE_MS, useTransientMapLens } from "./useTransientMapLens";

let latest: ResolvedLensParams | null = null;

function Probe({ width, height, settleMs }: { width: number; height: number; settleMs?: number }): null {
  latest = useTransientMapLens(normalizeLensParams({ width, height }), settleMs);
  return null;
}

describe("useTransientMapLens", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    latest = null;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  function render(width: number, height: number, settleMs?: number): void {
    act(() => {
      root.render(<Probe height={height} settleMs={settleMs} width={width} />);
    });
  }

  it("returns the exact lens on mount and after a single size change", () => {
    render(100, 50);
    expect(latest?.width).toBe(100);

    // First change of a burst stays exact (one-off relayouts pay nothing).
    render(110, 50);
    expect(latest?.width).toBe(110);
  });

  it("quantizes during a burst and settles back to exact", () => {
    render(100, 50);
    render(110, 50);
    // Second rapid change enters transient mode.
    render(120, 60);
    expect(latest?.width).toBe(quantizeLensSizeUp(120));
    expect(latest?.height).toBe(quantizeLensSizeUp(60));
    expect(latest?.width).toBeGreaterThanOrEqual(120);

    // Radius is never clamped tighter than the exact lens allows.
    expect(latest?.radius).toBe(normalizeLensParams({ width: 120, height: 60 }).radius);

    act(() => {
      vi.advanceTimersByTime(DEFAULT_RESIZE_SETTLE_MS + 20);
    });
    expect(latest?.width).toBe(120);
    expect(latest?.height).toBe(60);
  });

  it("restarts the settle window on further changes", () => {
    render(100, 50);
    render(110, 50);
    render(120, 50);
    act(() => {
      vi.advanceTimersByTime(DEFAULT_RESIZE_SETTLE_MS - 20);
    });
    render(130, 50);
    expect(latest?.width).toBe(quantizeLensSizeUp(130));

    act(() => {
      vi.advanceTimersByTime(DEFAULT_RESIZE_SETTLE_MS - 20);
    });
    // Timer restarted by the 130 change: still transient.
    expect(latest?.width).toBe(quantizeLensSizeUp(130));

    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(latest?.width).toBe(130);
  });

  it("treats slow changes (further apart than settleMs) as exact", () => {
    render(100, 50);
    render(110, 50);
    act(() => {
      vi.advanceTimersByTime(DEFAULT_RESIZE_SETTLE_MS + 20);
    });
    render(120, 50);
    expect(latest?.width).toBe(120);
  });

  it("is disabled entirely with settleMs 0", () => {
    render(100, 50, 0);
    render(110, 50, 0);
    render(120, 50, 0);
    render(130, 50, 0);
    expect(latest?.width).toBe(130);
  });

  it("starts no settle timer for a single size change", () => {
    render(100, 50);
    render(110, 50);

    // Nothing to settle back from.
    expect(vi.getTimerCount()).toBe(0);

    render(120, 50);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("counts a hold per quantized lens, and a rebuild when the burst settles", () => {
    const before = getGlassPerfSnapshot().maps;
    const since = () => {
      const now = getGlassPerfSnapshot().maps;
      return {
        holds: now.transientHolds - before.transientHolds,
        rebuilds: now.settleRebuilds - before.settleRebuilds,
      };
    };

    render(100, 50);
    render(110, 50);
    expect(since()).toEqual({ holds: 0, rebuilds: 0 });

    render(120, 50);
    expect(since()).toEqual({ holds: 1, rebuilds: 0 });
    render(130, 50);
    expect(since()).toEqual({ holds: 2, rebuilds: 0 });

    act(() => {
      vi.advanceTimersByTime(DEFAULT_RESIZE_SETTLE_MS);
    });
    expect(since()).toEqual({ holds: 2, rebuilds: 1 });
  });

  it("returns the very lens it was given outside a burst, so nothing downstream sees a change", () => {
    const lens = normalizeLensParams({ width: 100, height: 50 });
    let seen: ResolvedLensParams | null = null;
    function IdentityProbe({ value }: { value: ResolvedLensParams }): null {
      seen = useTransientMapLens(value);
      return null;
    }

    act(() => root.render(<IdentityProbe value={lens} />));
    expect(seen).toBe(lens);
    act(() => root.render(<IdentityProbe value={lens} />));
    expect(seen).toBe(lens);

    // A new lens of another size, once: still the lens itself.
    const wider = normalizeLensParams({ width: 110, height: 50 });
    act(() => root.render(<IdentityProbe value={wider} />));
    expect(seen).toBe(wider);

    // In a burst it is a copy, and the same copy for the same lens.
    const widest = normalizeLensParams({ width: 120, height: 50 });
    act(() => root.render(<IdentityProbe value={widest} />));
    const held = seen;
    expect(held).not.toBe(widest);
    act(() => root.render(<IdentityProbe value={widest} />));
    expect(seen).toBe(held);
  });
});
