import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LensParams } from "../../engine/types";
import { normalizeLensParams } from "../../engine/defaults";

import { glassTicker } from "../../motion/ticker";

import { useGlassPress, type GlassPress, type GlassPressOptions } from "./useGlassPress";

function Harness({
  options,
  onRender,
}: {
  options?: GlassPressOptions;
  onRender: (press: GlassPress<HTMLButtonElement>) => void;
}) {
  onRender(useGlassPress<HTMLButtonElement>(options));
  return null;
}

describe("useGlassPress", () => {
  let host: HTMLDivElement;
  let root: Root;
  let latest: GlassPress<HTMLButtonElement>;

  const mount = (options?: GlassPressOptions) => {
    act(() => {
      root.render(<Harness onRender={(press) => (latest = press)} options={options} />);
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("presses and auto-releases after holdMs on holdRelease", () => {
    mount({ tween: false });

    act(() => latest.press());
    expect(latest.pressed).toBe(true);
    expect(latest.progress).toBe(1);

    act(() => latest.holdRelease());
    expect(latest.pressed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(319);
    });
    expect(latest.pressed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(latest.pressed).toBe(false);
    expect(latest.progress).toBe(0);
  });

  it("honors a custom holdMs", () => {
    mount({ holdMs: 50, tween: false });

    act(() => latest.holdRelease());
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(latest.pressed).toBe(false);
  });

  it("press() clears a pending hold-release so the press sticks", () => {
    mount({ tween: false });

    act(() => latest.holdRelease());
    act(() => latest.press());
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(latest.pressed).toBe(true);
  });

  it("releaseIfIdle keeps a held release and reports whether it released", () => {
    mount({ tween: false });

    act(() => latest.holdRelease());
    let released: boolean | undefined;
    act(() => {
      released = latest.releaseIfIdle();
    });
    expect(released).toBe(false);
    expect(latest.pressed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(320);
    });
    act(() => {
      released = latest.releaseIfIdle();
    });
    expect(released).toBe(true);
    expect(latest.pressed).toBe(false);
  });

  it("cancel releases immediately and clears the hold timer", () => {
    mount({ tween: false });

    act(() => latest.holdRelease());
    act(() => latest.cancel());
    expect(latest.pressed).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(latest.pressed).toBe(false);
  });

  it("forcePressed holds the pressed state externally", () => {
    mount({ forcePressed: true, tween: false });
    expect(latest.pressed).toBe(true);
    expect(latest.progress).toBe(1);
  });

  it("gates press-side handlers on disabled but keeps key-up release live", () => {
    mount({ disabled: true, tween: false });

    const button = document.createElement("button");
    const pointerEvent = { currentTarget: button, pointerId: 1 } as never;
    act(() => latest.handlers.onPointerDown(pointerEvent));
    expect(latest.pressed).toBe(false);

    act(() => latest.handlers.onKeyDown({ key: " ", repeat: false } as never));
    expect(latest.pressed).toBe(false);

    // Release-side parity: an in-flight press always resolves with the hold.
    act(() => latest.handlers.onKeyUp({ key: "Enter" } as never));
    expect(latest.pressed).toBe(true);
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(latest.pressed).toBe(false);
  });

  it("presses via pointer and activation keys, ignoring key repeats", () => {
    mount({ tween: false });

    const button = document.createElement("button");
    act(() => latest.handlers.onPointerDown({ currentTarget: button, pointerId: 1 } as never));
    expect(latest.pressed).toBe(true);
    act(() => latest.handlers.onPointerUp({ currentTarget: button, pointerId: 1 } as never));
    expect(latest.pressed).toBe(true);
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(latest.pressed).toBe(false);

    act(() => latest.handlers.onKeyDown({ key: "x", repeat: false } as never));
    expect(latest.pressed).toBe(false);
    act(() => latest.handlers.onKeyDown({ key: " ", repeat: true } as never));
    expect(latest.pressed).toBe(false);
    act(() => latest.handlers.onKeyDown({ key: " ", repeat: false } as never));
    expect(latest.pressed).toBe(true);
    act(() => latest.handlers.onBlur({} as never));
    expect(latest.pressed).toBe(false);
  });

  it("drops a pending hold-release when it unmounts", () => {
    mount({ tween: false });
    act(() => latest.holdRelease());
    expect(vi.getTimerCount()).toBe(1);
    act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tweens progress over frames, and leaves the frame loop when it lands", () => {
    mount();
    expect(glassTicker.size).toBe(0);
    act(() => latest.press());
    expect(glassTicker.size).toBe(1);
    expect(latest.progress).toBe(0);

    const seen: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      seen.push(latest.progress);
    }
    // 150ms attack: strictly rising, then exactly 1.
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[0]).toBeLessThan(1);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(seen[seen.length - 1]).toBe(1);
    expect(glassTicker.size).toBe(0);
  });

  it("leaves the frame loop when it unmounts mid-tween", () => {
    mount();
    act(() => latest.press());
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(glassTicker.size).toBe(1);
    act(() => root.render(null));
    expect(glassTicker.size).toBe(0);
  });

  it("jumps instead of tweening under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    mount();
    act(() => latest.press());
    expect(latest.progress).toBe(1);
    expect(glassTicker.size).toBe(0);
    act(() => latest.cancel());
    expect(latest.progress).toBe(0);
    expect(glassTicker.size).toBe(0);
  });

  it("boostLens scales optics and glow with progress and clamps the glow", () => {
    const lens: LensParams = normalizeLensParams({ scaleX: 40, scaleY: 20, glow: 1.9 });

    mount({ tween: false });
    const resting = latest.boostLens(lens);
    expect(resting.scaleX).toBe(40);
    expect(resting.scaleY).toBe(20);
    expect(resting.glow).toBeCloseTo(1.9, 10);

    act(() => latest.press());
    const boosted = latest.boostLens(lens);
    expect(boosted.scaleX).toBeCloseTo(40 * 1.15, 10);
    expect(boosted.scaleY).toBeCloseTo(20 * 1.15, 10);
    expect(boosted.glow).toBe(2); // 1.9 + 0.45 clamped to the default max

    const custom = latest.boostLens(lens, { scale: 1.5, glow: 0.1, maxGlow: 3 });
    expect(custom.scaleX).toBeCloseTo(40 * 1.5, 10);
    expect(custom.glow).toBeCloseTo(2, 10); // 1.9 + 0.1
  });

  it("glowSteps quantizes the glow ramp to at most steps+1 values with exact endpoints", () => {
    const lens: LensParams = normalizeLensParams({ glow: 0.5 });
    const boost = { glowSteps: 4 };

    mount(); // tween enabled
    expect(latest.boostLens(lens, boost).glow).toBeCloseTo(0.5, 10); // resting endpoint

    const glows = new Set<number>();
    act(() => latest.press());
    for (let i = 0; i < 40; i += 1) {
      act(() => {
        vi.advanceTimersByTime(10);
      });
      glows.add(latest.boostLens(lens, boost).glow);
    }

    expect(glows.size).toBeLessThanOrEqual(5); // 4 steps -> at most 5 distinct values
    // Pressed endpoint is exact (progress 1 -> full default 0.45 boost).
    expect(latest.boostLens(lens, boost).glow).toBeCloseTo(0.95, 10);
    // Scale stays continuous/unquantized at the endpoint.
    expect(latest.boostLens(lens, boost).scaleX).toBeCloseTo(lens.scaleX * 1.15, 10);
  });
});
