import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boostGlassLens,
  createGlassPressMachine,
  createGlassPressTween,
  easeOutCubic,
  isGlassActivationKey,
} from "./press";

describe("isGlassActivationKey", () => {
  it("matches Space and Enter (including legacy Spacebar)", () => {
    expect(isGlassActivationKey(" ")).toBe(true);
    expect(isGlassActivationKey("Enter")).toBe(true);
    expect(isGlassActivationKey("Spacebar")).toBe(true);
    expect(isGlassActivationKey("a")).toBe(false);
    expect(isGlassActivationKey("Escape")).toBe(false);
    expect(isGlassActivationKey("")).toBe(false);
  });
});

describe("easeOutCubic", () => {
  it("runs from 0 to 1, fastest at the start", () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 12);
    // Monotonic, and the first half covers most of the travel.
    let previous = 0;
    for (let t = 0.05; t <= 1.0001; t += 0.05) {
      const value = easeOutCubic(t);
      expect(value).toBeGreaterThan(previous);
      previous = value;
    }
  });
});

describe("boostGlassLens", () => {
  const lens = { scaleX: 40, scaleY: 20, glow: 0.5, radius: 12 };

  it("returns the resting optics at progress 0 and keeps other fields", () => {
    expect(boostGlassLens(lens, 0)).toEqual(lens);
    expect(boostGlassLens(lens, 0)).not.toBe(lens);
  });

  it("applies the default boost at full press: scale ×1.15, glow +0.45", () => {
    const boosted = boostGlassLens(lens, 1);
    expect(boosted.scaleX).toBeCloseTo(46, 10);
    expect(boosted.scaleY).toBeCloseTo(23, 10);
    expect(boosted.glow).toBeCloseTo(0.95, 10);
    expect(boosted.radius).toBe(12);
  });

  it("scales the boost linearly with progress", () => {
    const half = boostGlassLens(lens, 0.5);
    expect(half.scaleX).toBeCloseTo(40 * 1.075, 10);
    expect(half.scaleY).toBeCloseTo(20 * 1.075, 10);
    expect(half.glow).toBeCloseTo(0.5 + 0.225, 10);
  });

  it("caps the glow at maxGlow (default 2)", () => {
    expect(boostGlassLens({ ...lens, glow: 1.9 }, 1).glow).toBe(2);
    expect(boostGlassLens(lens, 1, { glow: 5, maxGlow: 1.2 }).glow).toBe(1.2);
  });

  it("honours a custom scale and glow", () => {
    const boosted = boostGlassLens(lens, 1, { scale: 1.5, glow: 0.1, maxGlow: 3 });
    expect(boosted.scaleX).toBeCloseTo(60, 10);
    expect(boosted.scaleY).toBeCloseTo(30, 10);
    expect(boosted.glow).toBeCloseTo(0.6, 10);
  });

  it("glowSteps quantizes only the glow, with exact endpoints", () => {
    const boost = { glowSteps: 4 };
    const glows = new Set<number>();
    const scales = new Set<number>();
    for (let i = 0; i <= 100; i += 1) {
      const boosted = boostGlassLens(lens, i / 100, boost);
      glows.add(boosted.glow);
      scales.add(boosted.scaleX);
    }
    expect(glows.size).toBe(5);
    expect(scales.size).toBe(101);
    expect(boostGlassLens(lens, 0, boost).glow).toBe(0.5);
    expect(boostGlassLens(lens, 1, boost).glow).toBeCloseTo(0.95, 12);
    // Rounds to the nearest step: 0.3 → 1/4, 0.4 → 2/4.
    expect(boostGlassLens(lens, 0.3, boost).glow).toBeCloseTo(0.5 + 0.45 * 0.25, 12);
    expect(boostGlassLens(lens, 0.4, boost).glow).toBeCloseTo(0.5 + 0.45 * 0.5, 12);
  });

  it("ignores a zero or negative glowSteps", () => {
    expect(boostGlassLens(lens, 0.3, { glowSteps: 0 }).glow).toBeCloseTo(0.5 + 0.45 * 0.3, 12);
    expect(boostGlassLens(lens, 0.3, { glowSteps: -2 }).glow).toBeCloseTo(0.5 + 0.45 * 0.3, 12);
  });
});

describe("createGlassPressMachine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("presses, then holds for 320ms after a release", () => {
    const changes: boolean[] = [];
    const machine = createGlassPressMachine({ onChange: (pressed) => changes.push(pressed) });
    expect(machine.pressed).toBe(false);

    machine.press();
    expect(machine.pressed).toBe(true);
    machine.holdRelease();
    vi.advanceTimersByTime(319);
    expect(machine.pressed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(machine.pressed).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("reads holdMs when the hold starts", () => {
    let holdMs: number | undefined = 50;
    const machine = createGlassPressMachine({ holdMs: () => holdMs });
    machine.holdRelease();
    holdMs = 5000;
    vi.advanceTimersByTime(50);
    expect(machine.pressed).toBe(false);

    machine.holdRelease();
    vi.advanceTimersByTime(4999);
    expect(machine.pressed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(machine.pressed).toBe(false);

    // undefined falls back to the default.
    holdMs = undefined;
    machine.holdRelease();
    vi.advanceTimersByTime(319);
    expect(machine.pressed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(machine.pressed).toBe(false);
  });

  it("holdRelease presses on its own (a click without a pointer down)", () => {
    const machine = createGlassPressMachine();
    machine.holdRelease();
    expect(machine.pressed).toBe(true);
  });

  it("a new hold restarts the timer instead of stacking", () => {
    const machine = createGlassPressMachine();
    machine.holdRelease();
    vi.advanceTimersByTime(300);
    machine.holdRelease();
    vi.advanceTimersByTime(300);
    expect(machine.pressed).toBe(true);
    vi.advanceTimersByTime(20);
    expect(machine.pressed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("press() clears a pending hold so the press sticks", () => {
    const machine = createGlassPressMachine();
    machine.holdRelease();
    machine.press();
    vi.advanceTimersByTime(10_000);
    expect(machine.pressed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releaseIfIdle keeps a pending hold and reports whether it released", () => {
    const machine = createGlassPressMachine();
    machine.press();
    machine.holdRelease();
    expect(machine.releaseIfIdle()).toBe(false);
    expect(machine.pressed).toBe(true);
    vi.advanceTimersByTime(320);
    expect(machine.pressed).toBe(false);

    machine.press();
    expect(machine.releaseIfIdle()).toBe(true);
    expect(machine.pressed).toBe(false);
    // Idle and already released: still reports a release.
    expect(machine.releaseIfIdle()).toBe(true);
  });

  it("cancel releases at once and drops the hold", () => {
    const changes: boolean[] = [];
    const machine = createGlassPressMachine({ onChange: (pressed) => changes.push(pressed) });
    machine.press();
    machine.holdRelease();
    machine.cancel();
    expect(machine.pressed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual([true, false]);
  });

  it("only reports real changes", () => {
    const changes: boolean[] = [];
    const machine = createGlassPressMachine({ onChange: (pressed) => changes.push(pressed) });
    machine.cancel();
    machine.releaseIfIdle();
    machine.press();
    machine.press();
    machine.holdRelease();
    expect(changes).toEqual([true]);
  });

  it("dispose drops the pending hold without changing the state", () => {
    const changes: boolean[] = [];
    const machine = createGlassPressMachine({ onChange: (pressed) => changes.push(pressed) });
    machine.holdRelease();
    machine.dispose();
    vi.advanceTimersByTime(1000);
    expect(machine.pressed).toBe(true);
    expect(changes).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createGlassPressTween", () => {
  it("starts at rest, or pressed when asked", () => {
    expect(createGlassPressTween().value).toBe(0);
    expect(createGlassPressTween(1).value).toBe(1);
    expect(createGlassPressTween().running).toBe(false);
  });

  it("has nothing to run when already at the target", () => {
    const tween = createGlassPressTween();
    expect(tween.retarget(0, 100, 150, 260)).toBe(false);
    expect(tween.running).toBe(false);
    expect(tween.step(200)).toBe(false);
    expect(tween.value).toBe(0);
  });

  it("rises over inMs with ease-out and lands exactly on 1", () => {
    const tween = createGlassPressTween();
    expect(tween.retarget(1, 1000, 150, 260)).toBe(true);
    expect(tween.step(1075)).toBe(true);
    expect(tween.value).toBeCloseTo(0.875, 12);
    expect(tween.step(1150)).toBe(false);
    expect(tween.value).toBe(1);
    expect(tween.running).toBe(false);
    // Further steps change nothing.
    expect(tween.step(5000)).toBe(false);
    expect(tween.value).toBe(1);
  });

  it("falls over outMs", () => {
    const tween = createGlassPressTween(1);
    tween.retarget(0, 0, 150, 260);
    tween.step(130);
    expect(tween.value).toBeCloseTo(1 - 0.875, 12);
    expect(tween.step(259)).toBe(true);
    expect(tween.step(260)).toBe(false);
    expect(tween.value).toBe(0);
  });

  it("restarts from where it is when the target flips mid-flight", () => {
    const tween = createGlassPressTween();
    tween.retarget(1, 0, 150, 260);
    tween.step(75);
    const reached = tween.value;
    expect(tween.retarget(0, 75, 150, 260)).toBe(true);
    // No jump at the flip.
    tween.step(75);
    expect(tween.value).toBe(reached);
    tween.step(75 + 130);
    expect(tween.value).toBeCloseTo(reached * (1 - 0.875), 12);
    tween.step(75 + 260);
    expect(tween.value).toBe(0);
  });

  it("is independent of how often it is stepped", () => {
    const coarse = createGlassPressTween();
    const fine = createGlassPressTween();
    coarse.retarget(1, 0, 150, 260);
    fine.retarget(1, 0, 150, 260);
    for (let t = 1; t <= 100; t += 1) fine.step(t);
    coarse.step(100);
    expect(fine.value).toBe(coarse.value);
  });

  it("a zero duration lands on the target with the first step, whatever its time", () => {
    for (const stepAt of [500, 499, 501]) {
      const tween = createGlassPressTween();
      expect(tween.retarget(1, 500, 0, 0)).toBe(true);
      expect(tween.step(stepAt)).toBe(false);
      expect(tween.value).toBe(1);
    }
  });

  it("never runs backwards when a step is stamped before the retarget", () => {
    const tween = createGlassPressTween();
    tween.retarget(1, 1000, 150, 260);
    expect(tween.step(994)).toBe(true);
    expect(tween.value).toBe(0);
    const falling = createGlassPressTween(1);
    falling.retarget(0, 1000, 150, 260);
    falling.step(994);
    expect(falling.value).toBe(1);
  });

  it("snap jumps and stops", () => {
    const tween = createGlassPressTween();
    tween.retarget(1, 0, 150, 260);
    tween.snap(1);
    expect(tween.value).toBe(1);
    expect(tween.running).toBe(false);
    expect(tween.step(10)).toBe(false);
    expect(tween.value).toBe(1);
  });

  it("stop freezes the value; the next retarget starts from it", () => {
    const tween = createGlassPressTween();
    tween.retarget(1, 0, 150, 260);
    tween.step(75);
    const frozen = tween.value;
    tween.stop();
    expect(tween.step(150)).toBe(false);
    expect(tween.value).toBe(frozen);
    tween.retarget(1, 1000, 150, 260);
    tween.step(1150);
    expect(tween.value).toBe(1);
  });
});
