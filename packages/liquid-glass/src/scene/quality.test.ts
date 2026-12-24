import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { glassTicker } from "../motion/ticker";

import {
  createGlassQualityGovernor,
  getGlassQualityLevel,
  noteGlassWork,
  resetGlassQualityForTests,
  setGlassQualityOverride,
  subscribeGlassQuality,
} from "./quality";

afterEach(() => {
  resetGlassQualityForTests();
});

describe("createGlassQualityGovernor", () => {
  // dwellMs deliberately longer than a 30-frame × 40ms feed (1200ms) so a
  // single feed can change the level at most once.
  const options = {
    degradeAboveMs: 24,
    upgradeBelowMs: 14,
    degradeFrames: 5,
    upgradeFrames: 10,
    dwellMs: 2000,
  };

  function feed(governor: ReturnType<typeof createGlassQualityGovernor>, deltaMs: number, frames: number, startAt: number) {
    let now = startAt;
    for (let i = 0; i < frames; i += 1) {
      now += deltaMs;
      governor.step(deltaMs, now);
    }
    return now;
  }

  it("starts at full quality and stays there under budget", () => {
    const governor = createGlassQualityGovernor(options);
    feed(governor, 16, 50, 0);
    expect(governor.level).toBe(0);
  });

  it("degrades after sustained over-budget frames, one level per dwell", () => {
    const governor = createGlassQualityGovernor(options);
    // EMA needs a few frames to cross the threshold, then degradeFrames more.
    let now = feed(governor, 40, 30, 0);
    expect(governor.level).toBe(1);
    // Continues degrading after the dwell elapses.
    now = feed(governor, 40, 30, now + options.dwellMs);
    expect(governor.level).toBe(2);
    now = feed(governor, 40, 30, now + options.dwellMs);
    expect(governor.level).toBe(3);
    // Never past 3.
    feed(governor, 40, 60, now + options.dwellMs);
    expect(governor.level).toBe(3);
  });

  it("upgrades slowly after sustained under-budget frames", () => {
    const governor = createGlassQualityGovernor(options);
    let now = feed(governor, 40, 30, 0);
    expect(governor.level).toBe(1);
    // A short fast burst is NOT enough: the EMA must decay below the upgrade
    // threshold, the dwell must expire, and upgradeFrames must accumulate.
    now = feed(governor, 8, 5, now);
    expect(governor.level).toBe(1);
    // Sustained fast frames eventually upgrade back to 0.
    feed(governor, 8, 400, now);
    expect(governor.level).toBe(0);
  });

  it("treats large gaps as scheduling pauses, not jank", () => {
    const governor = createGlassQualityGovernor(options);
    for (let i = 0; i < 60; i += 1) {
      governor.step(5000, i * 5000); // hidden-tab style gaps
    }
    expect(governor.level).toBe(0);
  });

  it("respects the dwell between changes", () => {
    const governor = createGlassQualityGovernor(options);
    const now = feed(governor, 40, 30, 0);
    expect(governor.level).toBe(1);
    // Immediately after the change, more bad frames must NOT change the level
    // again until dwellMs has passed.
    feed(governor, 40, 2, now);
    expect(governor.level).toBe(1);
  });
});

describe("setGlassQualityOverride", () => {
  it("pins the effective level and returns to adaptive on null", () => {
    expect(getGlassQualityLevel()).toBe(0);
    setGlassQualityOverride(2);
    expect(getGlassQualityLevel()).toBe(2);
    setGlassQualityOverride(null);
    expect(getGlassQualityLevel()).toBe(0);
  });
});

describe("idle relax", () => {
  it("relax() steps back toward full quality and clamps at 0", () => {
    const governor = createGlassQualityGovernor({ degradeFrames: 1, dwellMs: 0 });
    // Degrade to 3 with sustained jank.
    for (let i = 0; i < 500; i += 1) governor.step(40, i * 40);
    expect(governor.level).toBe(3);
    expect(governor.relax(1_000_000)).toBe(true);
    expect(governor.level).toBe(2);
    governor.relax(1_000_001);
    governor.relax(1_000_002);
    expect(governor.level).toBe(0);
    // Already at full quality: no-op.
    expect(governor.relax(1_000_003)).toBe(false);
    expect(governor.level).toBe(0);
  });
});


describe("the frame sampler", () => {
  let frames: FrameRequestCallback[];
  let clock: number;

  /** Runs `count` frames `dtMs` apart; `work` marks glass work on each. */
  const run = (count: number, dtMs: number, work = false) => {
    for (let i = 0; i < count; i += 1) {
      clock += dtMs;
      if (work) noteGlassWork();
      const pending = frames;
      frames = [];
      for (const callback of pending) callback(clock);
    }
  };

  beforeEach(() => {
    frames = [];
    clock = 10_000;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.spyOn(performance, "now").mockImplementation(() => clock);
  });

  afterEach(() => {
    resetGlassQualityForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(glassTicker.size).toBe(0);
  });

  it("does not run until glass work happens", () => {
    expect(glassTicker.size).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it("joins the shared frame loop once, however much work is noted", () => {
    noteGlassWork();
    noteGlassWork();
    noteGlassWork();
    expect(glassTicker.size).toBe(1);
    expect(frames).toHaveLength(1);
    run(10, 16, true);
    expect(glassTicker.size).toBe(1);
    expect(frames).toHaveLength(1);
  });

  it("degrades under sustained slow frames while work continues, and tells its listeners", () => {
    let notified = 0;
    const unsubscribe = subscribeGlassQuality(() => (notified += 1));
    run(20, 40, true);
    expect(getGlassQualityLevel()).toBe(0);
    // 30 frames over budget degrade one level; the next needs a 2s dwell.
    run(50, 40, true);
    expect(getGlassQualityLevel()).toBe(1);
    expect(notified).toBe(1);
    run(60, 40, true);
    expect(getGlassQualityLevel()).toBe(2);
    expect(notified).toBe(2);
    unsubscribe();
  });

  it("stays at full quality on smooth frames", () => {
    run(600, 16, true);
    expect(getGlassQualityLevel()).toBe(0);
  });

  it("leaves the loop two seconds after the last glass work", () => {
    noteGlassWork();
    run(124, 16); // 1984ms idle
    expect(glassTicker.size).toBe(1);
    run(2, 16); // past 2000ms
    expect(glassTicker.size).toBe(0);
    expect(frames).toHaveLength(0);

    // More work joins again, and the gap in between is not read as jank.
    clock += 60_000;
    noteGlassWork();
    expect(glassTicker.size).toBe(1);
    run(40, 16, true);
    expect(getGlassQualityLevel()).toBe(0);
  });

  it("once idle, steps back toward full quality every three seconds", () => {
    run(400, 40, true);
    const degraded = getGlassQualityLevel();
    expect(degraded).toBeGreaterThanOrEqual(2);

    run(60, 40); // 2.4s without work: the sampler stops
    expect(glassTicker.size).toBe(0);
    expect(getGlassQualityLevel()).toBe(degraded);

    for (let level = degraded - 1; level >= 0; level -= 1) {
      clock += 3000;
      vi.advanceTimersByTime(3000);
      expect(getGlassQualityLevel()).toBe(level);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does nothing where there are no animation frames", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    noteGlassWork();
    expect(glassTicker.size).toBe(0);
  });

  it("reset leaves the loop", () => {
    noteGlassWork();
    expect(glassTicker.size).toBe(1);
    resetGlassQualityForTests();
    expect(glassTicker.size).toBe(0);
    expect(frames).toHaveLength(0);
  });
});
