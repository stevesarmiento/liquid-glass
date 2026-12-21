import { createElement, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";

import { createGlassDeformationMachine } from "../motion/deformation";
import { createSpring } from "../motion/spring";
import { createGlassTicker, glassTicker, type GlassTick } from "../motion/ticker";
import { useGlassDeformation, type GlassDeformationHandle } from "../react/material/useGlassDeformation";
import { useGlassGrab, type GlassGrabHandle } from "../react/material/useGlassGrab";

/**
 * The motion layer against a real frame clock and a real layout engine: jsdom
 * has neither, so the unit tests feed frames by hand.
 */

const nextFrames = (count: number) =>
  new Promise<void>((resolve) => {
    let left = count;
    const step = () => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

const until = async (condition: () => boolean, timeoutMs: number) => {
  const started = performance.now();
  while (!condition()) {
    if (performance.now() - started > timeoutMs) throw new Error("timed out waiting");
    await nextFrames(1);
  }
  return performance.now() - started;
};

describe("the frame loop on real frames", () => {
  it("asks for one frame per frame for twenty subscribers", async () => {
    const ticker = createGlassTicker();
    const original = window.requestAnimationFrame;
    let requests = 0;
    window.requestAnimationFrame = (callback) => {
      requests += 1;
      return original.call(window, callback);
    };
    try {
      let frames = 0;
      let calls = 0;
      const leaves = [ticker.add({ motion: () => (frames += 1) })];
      for (let i = 0; i < 19; i += 1) {
        leaves.push(ticker.add({ motion: () => (calls += 1), read: () => (calls += 1), draw: () => (calls += 1) }));
      }
      const before = requests;
      await new Promise<void>((resolve) => {
        const leave = ticker.add({
          draw: () => {
            if (frames < 12) return;
            leave();
            resolve();
          },
        });
        leaves.push(leave);
      });
      // Stop counting before anything else asks for frames.
      const asked = requests - before;
      for (const leave of leaves) leave();

      expect(frames).toBe(12);
      expect(calls).toBe(19 * 3 * 12);
      // The first request was made by the first `add`, before `before` was
      // read; from then on, one at the end of each frame.
      expect(asked).toBe(12);
      expect(ticker.running).toBe(false);
    } finally {
      window.requestAnimationFrame = original;
    }
  });

  it("hands out the frame clock: deltas add up to the time between frames", async () => {
    const ticker = createGlassTicker();
    const ticks: GlassTick[] = [];
    await new Promise<void>((resolve) => {
      const leave = ticker.add({
        motion: (tick) => {
          ticks.push(tick);
          if (ticks.length === 20) {
            leave();
            resolve();
          }
        },
      });
    });
    expect(ticks[0]!.delta).toBe(16);
    let sum = 0;
    for (let i = 1; i < ticks.length; i += 1) {
      expect(ticks[i]!.time).toBeGreaterThan(ticks[i - 1]!.time);
      expect(ticks[i]!.delta).toBeCloseTo(ticks[i]!.time - ticks[i - 1]!.time, 9);
      sum += ticks[i]!.delta;
    }
    expect(sum).toBeCloseTo(ticks[19]!.time - ticks[0]!.time, 6);
    // A real display: somewhere between 20 and 500 frames a second.
    expect(sum / 19).toBeGreaterThan(2);
    expect(sum / 19).toBeLessThan(50);
  });

  it("a spring stepped every frame and one stepped every third frame stay together", async () => {
    const ticker = createGlassTicker();
    const everyFrame = createSpring({ stiffness: 447, damping: 18.6 });
    const everyThird = createSpring({ stiffness: 447, damping: 18.6 });
    everyFrame.position = 10;
    everyThird.position = 10;
    let pending = 0;
    let frames = 0;
    let worst = 0;
    let compared = 0;
    let stalled = false;
    await new Promise<void>((resolve) => {
      const leave = ticker.add({
        motion: (tick) => {
          frames += 1;
          everyFrame.step(tick.delta);
          pending += tick.delta;
          // A stall longer than the spring's 128ms clamp is clamped
          // differently by the two cadences; that says nothing about the maths.
          if (tick.delta > 128 || pending > 128) stalled = true;
          if (frames % 3 === 0) {
            everyThird.step(pending);
            pending = 0;
            if (!stalled) {
              worst = Math.max(worst, Math.abs(everyFrame.position - everyThird.position));
              compared += 1;
            }
          }
          if (frames === 45) {
            leave();
            resolve();
          }
        },
      });
    });
    expect(compared).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1e-9);
    // And it really moved: three quarters of a second of bounce is nearly over.
    expect(Math.abs(everyFrame.position)).toBeLessThan(10);
  });

  it("a release bounce comes to rest in about half a second of real time", async () => {
    const ticker = createGlassTicker();
    const machine = createGlassDeformationMachine({ options: () => ({}) });
    machine.setPull(400);
    // Hold for a moment so the tracking spring reaches the pull.
    let held = 0;
    await new Promise<void>((resolve) => {
      const leave = ticker.add({
        motion: (tick) => {
          machine.step(tick.delta);
          held += tick.delta;
          if (held > 250) {
            leave();
            resolve();
          }
        },
      });
    });
    expect(machine.position).toBeGreaterThan(8);

    machine.release();
    const started = performance.now();
    let lowest = 0;
    let longestFrame = 0;
    await new Promise<void>((resolve) => {
      const leave = ticker.add({
        motion: (tick) => {
          longestFrame = Math.max(longestFrame, tick.delta);
          const moving = machine.step(tick.delta);
          lowest = Math.min(lowest, machine.position);
          if (!moving) {
            leave();
            resolve();
          }
        },
      });
    });
    const took = performance.now() - started;
    // Overshoots by about a fifth of the deflection, whatever the frame rate.
    expect(lowest).toBeLessThan(-1.2);
    expect(lowest).toBeGreaterThan(-2.3);
    expect(machine.position).toBe(0);
    // ~0.55s in simulated time; real time adds at most a frame, unless a
    // frame stalled past the 128ms clamp.
    if (longestFrame <= 128) {
      expect(took).toBeGreaterThan(400);
      expect(took).toBeLessThan(800);
    }
  });
});

describe("the material hooks in a real browser", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    if (root) flushSync(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    expect(glassTicker.size).toBe(0);
  });

  const mount = <T>(useHook: (ref: RefObject<HTMLDivElement | null>) => T) => {
    host = document.createElement("div");
    host.style.cssText = "position:fixed;left:40px;top:40px;";
    document.body.append(host);
    const target = document.createElement("div");
    target.style.cssText = "width:120px;height:40px;background:#888;";
    host.append(target);
    const mountPoint = document.createElement("div");
    host.append(mountPoint);
    const ref = { current: target };
    let handle!: T;
    const Probe = () => {
      handle = useHook(ref);
      return null;
    };
    root = createRoot(mountPoint);
    flushSync(() => root?.render(createElement(Probe)));
    return { handle, target };
  };

  it("a deformation stretches the real element, bounces, and leaves it untouched", async () => {
    const { handle, target } = mount<GlassDeformationHandle>((ref) => useGlassDeformation(ref));
    expect(getComputedStyle(target).transform).toBe("none");
    const restWidth = target.getBoundingClientRect().width;

    handle.setPull(400);
    expect(glassTicker.size).toBe(1);
    await until(() => target.getBoundingClientRect().width > restWidth * 1.05, 2000);
    // Pulled right: anchored on the left, so the left edge only moves by the translate.
    // (Firefox reports the origin with its z component: "left center 0px".)
    expect(target.style.transformOrigin).toMatch(/^left center/);
    expect(getComputedStyle(target).transform).toMatch(/^matrix\(/);
    // The layout box is untouched: only the transform changes.
    expect(target.offsetWidth).toBe(120);

    handle.release();
    let sawOvershoot = false;
    const took = await until(() => {
      if (target.style.transformOrigin.startsWith("right center")) sawOvershoot = true;
      return target.style.transform === "";
    }, 3000);
    expect(sawOvershoot).toBe(true);
    expect(took).toBeLessThan(1500);
    expect(getComputedStyle(target).transform).toBe("none");
    expect(target.getBoundingClientRect().width).toBeCloseTo(restWidth, 6);
    expect(glassTicker.size).toBe(0);
  });

  it("a grab deflects the real element toward the pointer and springs back", async () => {
    const deflections: Array<[number, number]> = [];
    const { handle, target } = mount<GlassGrabHandle>((ref) =>
      useGlassGrab(ref, { onDeflection: (dx, dy) => deflections.push([dx, dy]) }),
    );
    const rest = target.getBoundingClientRect();

    handle.grab(100, 60);
    handle.pull(400, 60);
    await until(() => deflections.length > 0 && deflections[deflections.length - 1]![0] > 5.5, 2000);
    const pulled = target.getBoundingClientRect();
    // Moved and stretched toward the pull (to the right), slimmer across it.
    expect(pulled.right).toBeGreaterThan(rest.right + 2);
    expect(pulled.width).toBeGreaterThan(rest.width);
    expect(pulled.height).toBeLessThan(rest.height);

    handle.release();
    await until(() => !handle.active, 3000);
    expect(deflections[deflections.length - 1]).toEqual([0, 0]);
    expect(Math.min(...deflections.map(([dx]) => dx))).toBeLessThan(-0.5);
    expect(target.style.transform).toBe("");
    const back = target.getBoundingClientRect();
    expect(back.left).toBeCloseTo(rest.left, 6);
    expect(back.width).toBeCloseTo(rest.width, 6);
  });

  it("a deformation and a grab share one frame request per frame", async () => {
    // Count from before anything asks for a frame: the loop notices when the
    // page's frame function is swapped under it and would ask again.
    const original = window.requestAnimationFrame;
    let requests = 0;
    window.requestAnimationFrame = (callback) => {
      requests += 1;
      return original.call(window, callback);
    };
    const a = mount<GlassDeformationHandle>((ref) => useGlassDeformation(ref));
    const firstRoot = root;
    const firstHost = host;
    const b = mount<GlassGrabHandle>((ref) => useGlassGrab(ref));
    try {
      a.handle.setPull(200);
      b.handle.grab(0, 0);
      b.handle.pull(300, 100);
      expect(glassTicker.size).toBe(2);
      // Both joined, one frame asked for.
      expect(requests).toBe(1);

      let frames = 0;
      await new Promise<void>((resolve) => {
        const leave = glassTicker.add({
          motion: () => {
            frames += 1;
            if (frames === 10) {
              leave();
              resolve();
            }
          },
        });
      });
      // The one that started the loop, plus one at the end of each frame.
      expect(requests).toBe(11);
      expect(a.target.style.transform).not.toBe("");
      expect(b.target.style.transform).not.toBe("");
    } finally {
      window.requestAnimationFrame = original;
      a.handle.cancel();
      b.handle.cancel();
      if (firstRoot) flushSync(() => firstRoot.unmount());
      firstHost?.remove();
    }
  });
});
