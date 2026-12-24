import { describe, expect, it } from "vitest";

import {
  clamped,
  createThumbSpring,
  cubicBezier,
  rubberBand,
  solveSpring,
  springRest,
  springSet,
  springTo,
  stepRate,
  stepSpring,
  type ThumbSpring,
  type ThumbSpringParams,
} from "./spring";

const UNDER: ThumbSpringParams = { dampingRatio: 0.5, response: 0.4 };
const CRITICAL: ThumbSpringParams = { dampingRatio: 1, response: 0.315 };
const OVER: ThumbSpringParams = { dampingRatio: 1.6, response: 0.3 };

/**
 * An independent reference: fourth-order Runge-Kutta of x'' = -w^2 x - 2 z w x'
 * with a 10 microsecond step. It shares no formula with `solveSpring`.
 */
function integrate(params: ThumbSpringParams, x0: number, v0: number, seconds: number) {
  const omega = (2 * Math.PI) / params.response;
  const acceleration = (x: number, v: number) => -omega * omega * x - 2 * params.dampingRatio * omega * v;
  const steps = Math.max(1, Math.round(seconds / 1e-5));
  const h = seconds / steps;
  let x = x0;
  let v = v0;
  for (let i = 0; i < steps; i += 1) {
    const k1x = v;
    const k1v = acceleration(x, v);
    const k2x = v + (h / 2) * k1v;
    const k2v = acceleration(x + (h / 2) * k1x, v + (h / 2) * k1v);
    const k3x = v + (h / 2) * k2v;
    const k3v = acceleration(x + (h / 2) * k2x, v + (h / 2) * k2v);
    const k4x = v + h * k3v;
    const k4v = acceleration(x + h * k3x, v + h * k3v);
    x += (h / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
  }
  return { offset: x, velocity: v };
}

/** Steps a spring at a fixed rate until it rests (or `seconds` pass) and returns every value on the way. */
function run(spring: ThumbSpring, seconds: number, hz = 120): number[] {
  const trace: number[] = [];
  for (let i = 0; i < Math.round(seconds * hz); i += 1) {
    const active = stepSpring(spring, 1 / hz);
    trace.push(spring.value);
    if (!active) break;
  }
  return trace;
}

describe("createThumbSpring", () => {
  it("rests at 0 by default, or at the value given", () => {
    expect(createThumbSpring()).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
    expect(createThumbSpring(3)).toEqual({ value: 3, velocity: 0, target: 3, params: null, active: false });
  });
});

describe("clamped", () => {
  it("is the same spring, marked to stop at its target, and leaves the original alone", () => {
    expect(clamped(UNDER)).toEqual({ dampingRatio: 0.5, response: 0.4, clamp: true });
    expect(UNDER).toEqual({ dampingRatio: 0.5, response: 0.4 });
  });
});

describe("solveSpring", () => {
  it.each([
    ["below critical damping", UNDER],
    ["at critical damping", CRITICAL],
    ["above critical damping", OVER],
    ["barely damped", { dampingRatio: 0.05, response: 0.2 }],
    ["very stiff and heavily damped", { dampingRatio: 4, response: 0.1 }],
  ])("%s, is where the spring really is at that time", (_name, params) => {
    for (const [x0, v0] of [
      [1, 0],
      [-0.4, 6],
      [0, -3],
      [2.5, -20],
    ]) {
      for (const t of [0.004, 1 / 60, 0.1, 0.35]) {
        const solved = solveSpring(params, x0, v0, t);
        const reference = integrate(params, x0, v0, t);
        expect(solved.offset).toBeCloseTo(reference.offset, 6);
        expect(solved.velocity).toBeCloseTo(reference.velocity, 4);
      }
    }
  });

  it("starts where it was told to", () => {
    for (const params of [UNDER, CRITICAL, OVER]) {
      const start = solveSpring(params, 0.7, -2, 0);
      expect(start.offset).toBeCloseTo(0.7, 12);
      expect(start.velocity).toBeCloseTo(-2, 12);
    }
  });

  it("dies away", () => {
    for (const params of [UNDER, CRITICAL, OVER]) {
      const late = solveSpring(params, 1, 5, 10);
      expect(Math.abs(late.offset)).toBeLessThan(1e-9);
      expect(Math.abs(late.velocity)).toBeLessThan(1e-9);
    }
  });

  it("a shorter response is a faster spring", () => {
    const slow = solveSpring({ dampingRatio: 1, response: 0.4 }, 1, 0, 0.1);
    const fast = solveSpring({ dampingRatio: 1, response: 0.2 }, 1, 0, 0.1);
    expect(fast.offset).toBeLessThan(slow.offset);
    expect(fast.offset).toBeGreaterThan(0);
  });

  it("below critical damping it overshoots; at or above it never crosses the target", () => {
    const crossings = (params: ThumbSpringParams) => {
      let count = 0;
      for (let t = 0.001; t < 3; t += 0.001) if (solveSpring(params, 1, 0, t).offset < 0) count += 1;
      return count;
    };
    expect(crossings(UNDER)).toBeGreaterThan(0);
    expect(crossings(CRITICAL)).toBe(0);
    expect(crossings(OVER)).toBe(0);
  });
});

describe("springTo", () => {
  it("starts the spring towards the target and keeps where it is and how fast it moves", () => {
    const spring = createThumbSpring(2);
    spring.velocity = 5;
    springTo(spring, 10, UNDER);
    expect(spring).toEqual({ value: 2, velocity: 5, target: 10, params: UNDER, active: true });
  });
});

describe("springSet", () => {
  it("puts the spring at the value and stops it", () => {
    const spring = createThumbSpring();
    springTo(spring, 10, UNDER);
    stepSpring(spring, 0.05);
    expect(spring.velocity).not.toBe(0);

    springSet(spring, 4);

    expect(spring).toEqual({ value: 4, velocity: 0, target: 4, params: UNDER, active: false });
    expect(stepSpring(spring, 0.05)).toBe(false);
    expect(spring.value).toBe(4);
  });
});

describe("stepSpring", () => {
  it.each([
    ["an underdamped", UNDER],
    ["a critically damped", CRITICAL],
    ["an overdamped", OVER],
  ])("%s spring comes to rest exactly on its target, and says so", (_name, params) => {
    const spring = createThumbSpring(3);
    springTo(spring, -5, params);

    const trace = run(spring, 10);

    expect(spring).toEqual({ value: -5, velocity: 0, target: -5, params, active: false });
    // It took a while, and was on its way the whole time.
    expect(trace.length).toBeGreaterThan(20);
    expect(trace[0]).toBeLessThan(3);
    expect(trace[0]).toBeGreaterThan(-5);
    expect(stepSpring(spring, 1 / 120)).toBe(false);
  });

  it("returns true while it moves and false on the step that brings it to rest", () => {
    const spring = createThumbSpring();
    springTo(spring, 1, CRITICAL);
    expect(stepSpring(spring, 1 / 120)).toBe(true);
    expect(spring.active).toBe(true);
    // Any time step, however long: the solution is exact, so this lands at rest.
    expect(stepSpring(spring, 30)).toBe(false);
    expect(spring.value).toBe(1);
    expect(spring.velocity).toBe(0);
  });

  it("lands where the spring would be whatever the frame times were", () => {
    const even = createThumbSpring();
    const uneven = createThumbSpring();
    const once = createThumbSpring();
    for (const spring of [even, uneven, once]) springTo(spring, 1, UNDER);

    for (let i = 0; i < 24; i += 1) stepSpring(even, 1 / 120);
    for (const dt of [0.003, 0.05, 0.001, 0.09, 0.02, 0.036]) stepSpring(uneven, dt);
    stepSpring(once, 0.2);

    expect(even.value).toBeCloseTo(once.value, 10);
    expect(uneven.value).toBeCloseTo(once.value, 10);
    expect(even.velocity).toBeCloseTo(once.velocity, 8);
    expect(uneven.velocity).toBeCloseTo(once.velocity, 8);
    const solved = solveSpring(UNDER, -1, 0, 0.2);
    expect(once.value).toBeCloseTo(1 + solved.offset, 12);
    expect(once.velocity).toBeCloseTo(solved.velocity, 12);
  });

  it("an underdamped spring overshoots its target; the same spring clamped stops on it", () => {
    const free = createThumbSpring();
    springTo(free, 1, UNDER);
    const freeTrace = run(free, 5);
    expect(Math.max(...freeTrace)).toBeGreaterThan(1.1);

    const held = createThumbSpring();
    springTo(held, 1, clamped(UNDER));
    const heldTrace = run(held, 5);
    expect(Math.max(...heldTrace)).toBe(1);
    expect(held).toMatchObject({ value: 1, velocity: 0, active: false });
    // It stopped on the frame it would have crossed, long before the free one settled.
    expect(heldTrace.length).toBeLessThan(freeTrace.length / 2);
    // Up to that frame the two are the same spring.
    for (let i = 0; i < heldTrace.length - 1; i += 1) expect(heldTrace[i]).toBe(freeTrace[i]);
    expect(freeTrace[heldTrace.length - 1]).toBeGreaterThan(1);
  });

  it("a clamped spring stops from above as well as from below", () => {
    const spring = createThumbSpring(1);
    springTo(spring, 0, clamped(UNDER));
    const trace = run(spring, 5);
    expect(Math.min(...trace)).toBe(0);
    expect(spring.active).toBe(false);
  });

  it("a clamped spring pushed off its target is not stopped before it has moved", () => {
    const spring = createThumbSpring(1);
    springTo(spring, 1, clamped(UNDER));
    spring.velocity = 4;

    expect(stepSpring(spring, 1 / 120)).toBe(true);
    expect(spring.value).toBeGreaterThan(1);

    // It stops when it comes back to the target.
    const trace = run(spring, 5);
    expect(spring).toMatchObject({ value: 1, velocity: 0, active: false });
    expect(Math.min(...trace)).toBe(1);
  });

  it("a spring that is not clamped keeps going through its target", () => {
    const spring = createThumbSpring();
    springTo(spring, 1, { ...UNDER, clamp: false });
    const trace = run(spring, 5);
    expect(Math.max(...trace)).toBeGreaterThan(1.1);
  });

  it("is at rest only when both close to the target and slow", () => {
    // Close, but still moving: half the rest distance away at ten times the rest speed.
    const moving = createThumbSpring(springRest.displacement / 2);
    springTo(moving, 0, CRITICAL);
    moving.velocity = springRest.speed * 10;
    expect(stepSpring(moving, 1e-6)).toBe(true);
    expect(moving.value).not.toBe(0);

    // Slow, but far.
    const far = createThumbSpring(springRest.displacement * 10);
    springTo(far, 0, CRITICAL);
    expect(stepSpring(far, 1e-6)).toBe(true);

    // Close and slow.
    const done = createThumbSpring(springRest.displacement / 2);
    springTo(done, 0, CRITICAL);
    done.velocity = springRest.speed / 2;
    expect(stepSpring(done, 1e-6)).toBe(false);
    expect(done).toMatchObject({ value: 0, velocity: 0, active: false });
  });

  it("names its rest thresholds", () => {
    expect(springRest).toEqual({ displacement: 1e-4, speed: 1e-3 });
  });

  it("can be sent somewhere else mid-flight without a jump", () => {
    const spring = createThumbSpring();
    springTo(spring, 1, CRITICAL);
    for (let i = 0; i < 6; i += 1) stepSpring(spring, 1 / 120);
    const { value, velocity } = spring;
    expect(velocity).toBeGreaterThan(0);

    springTo(spring, -2, UNDER);
    expect(spring.value).toBe(value);
    expect(spring.velocity).toBe(velocity);

    // The next instant it is still right there, still moving the way it was.
    stepSpring(spring, 1e-4);
    expect(spring.value).toBeCloseTo(value + velocity * 1e-4, 5);
    expect(spring.velocity).toBeCloseTo(velocity, 0);
    run(spring, 10);
    expect(spring.value).toBe(-2);
  });

  it.each([0, -0.1, Number.NaN])("a step of %s seconds changes nothing", (dt) => {
    const spring = createThumbSpring();
    springTo(spring, 1, UNDER);
    stepSpring(spring, 0.02);
    const before = { ...spring };

    expect(stepSpring(spring, dt)).toBe(true);

    expect(spring).toEqual(before);
  });

  it("a spring at rest stays put", () => {
    const spring = createThumbSpring(2);
    expect(stepSpring(spring, 1)).toBe(false);
    expect(spring).toEqual({ value: 2, velocity: 0, target: 2, params: null, active: false });

    // Even one whose target was moved without starting it.
    spring.target = 9;
    spring.params = UNDER;
    expect(stepSpring(spring, 1)).toBe(false);
    expect(spring.value).toBe(2);
  });

  it("a spring with no parameters does not move", () => {
    const spring: ThumbSpring = { value: 0, velocity: 0, target: 1, params: null, active: true };
    expect(stepSpring(spring, 0.1)).toBe(true);
    expect(spring.value).toBe(0);
  });
});

describe("stepRate", () => {
  it("is one semi-implicit Euler step: the new rate first, then the value moved by it", () => {
    // w = 2 pi: the rate gains w^2 * (1 - 0) * 0.01.
    const fromRest = stepRate(0, 0, 1, { dampingRatio: 1, response: 1 }, 0.01);
    expect(fromRest.rate).toBeCloseTo(0.39478418, 7);
    expect(fromRest.value).toBeCloseTo(0.0039478418, 9);

    // w = 4 pi: 3 + (-(4 pi)^2 - 2 * 0.5 * 4 pi * 3) * 0.01.
    const moving = stepRate(2, 3, 1, { dampingRatio: 0.5, response: 0.5 }, 0.01);
    expect(moving.rate).toBeCloseTo(1.04387218, 7);
    expect(moving.value).toBeCloseTo(2.0104387218, 9);
  });

  it("does nothing in no time, and does not change what it is given", () => {
    expect(stepRate(2, 3, 1, UNDER, 0)).toEqual({ value: 2, rate: 3 });
  });

  it("is damped by the rate it already has", () => {
    const params = { dampingRatio: 1, response: 1 };
    // At the target, nothing but damping acts.
    const next = stepRate(1, 2, 1, params, 0.01);
    expect(next.rate).toBeLessThan(2);
    expect(next.rate).toBeCloseTo(2 - 2 * 2 * Math.PI * 2 * 0.01, 10);
    const undamped = stepRate(1, 2, 1, { dampingRatio: 0, response: 1 }, 0.01);
    expect(undamped.rate).toBe(2);
    expect(undamped.value).toBe(1.02);
  });

  it("stepped at the tuned rate, settles on a target that holds still", () => {
    let state = { value: 0, rate: 0 };
    let peak = 0;
    for (let i = 0; i < 600; i += 1) {
      state = stepRate(state.value, state.rate, 0.1, { dampingRatio: 0.5, response: 0.415 }, 1 / 120);
      peak = Math.max(peak, state.value);
    }
    expect(state.value).toBeCloseTo(0.1, 6);
    expect(state.rate).toBeCloseTo(0, 5);
    // Underdamped: it went past on the way.
    expect(peak).toBeGreaterThan(0.11);
  });
});

describe("rubberBand", () => {
  it("is (1 - 1 / (d * resistance / limit + 1)) * limit", () => {
    // 0.55 resistance: (1 - 1 / 1.55) * 10.
    expect(rubberBand(10, 10)).toBeCloseTo(3.5483871, 7);
    // (1 - 1 / 2.375) * 0.4
    expect(rubberBand(1, 0.4)).toBeCloseTo(0.23157895, 8);
    expect(rubberBand(30, 12)).toBeCloseTo(6.94736842, 8);
    expect(rubberBand(10, 10, 1)).toBe(5);
    expect(rubberBand(10, 10, 3)).toBe(7.5);
  });

  it("pulls the other way just as far", () => {
    expect(rubberBand(-10, 10)).toBe(-rubberBand(10, 10));
    expect(rubberBand(-1, 0.4)).toBeCloseTo(-0.23157895, 8);
    expect(rubberBand(-10, 10, 1)).toBe(-5);
  });

  it("is nothing for no pull", () => {
    expect(rubberBand(0, 10)).toBe(0);
    expect(rubberBand(-0, 10)).toBe(0);
  });

  it.each([0, -5, Number.NaN])("is nothing when the limit is %s", (limit) => {
    expect(rubberBand(10, limit)).toBe(0);
    expect(rubberBand(-10, limit)).toBe(0);
  });

  it("follows a short pull by its resistance, and gives less and less after", () => {
    expect(rubberBand(0.001, 10)).toBeCloseTo(0.00055, 6);
    expect(rubberBand(0.001, 10, 0.9)).toBeCloseTo(0.0009, 6);
    let last = 0;
    let lastGain = Number.POSITIVE_INFINITY;
    for (let pull = 1; pull <= 200; pull += 1) {
      const at = rubberBand(pull, 10);
      const gain = at - last;
      expect(gain).toBeGreaterThan(0);
      expect(gain).toBeLessThan(lastGain);
      last = at;
      lastGain = gain;
    }
  });

  it("approaches the limit and never reaches it", () => {
    expect(rubberBand(1e3, 12)).toBeGreaterThan(11.7);
    for (const pull of [1, 100, 1e4, 1e9]) {
      expect(rubberBand(pull, 12)).toBeLessThan(12);
      expect(rubberBand(-pull, 12)).toBeGreaterThan(-12);
    }
  });
});

describe("cubicBezier", () => {
  const EASE = [0.25, 0.1, 0.25, 1] as const;
  const EASE_IN_OUT = [0.42, 0, 0.58, 1] as const;
  /** The switch's track colour curve. */
  const COLOR = [0.24, 0.6, 0.34, 1] as const;
  const LINEAR = [0, 0, 1, 1] as const;

  it.each([
    ["ease", EASE],
    ["ease-in-out", EASE_IN_OUT],
    ["the track colour curve", COLOR],
    ["linear", LINEAR],
  ])("%s starts at 0 and ends at 1, and holds those outside 0..1", (_name, curve) => {
    expect(cubicBezier(curve, 0)).toBe(0);
    expect(cubicBezier(curve, 1)).toBe(1);
    expect(cubicBezier(curve, -0.5)).toBe(0);
    expect(cubicBezier(curve, 1.5)).toBe(1);
    expect(cubicBezier(curve, 1e-9)).toBeCloseTo(0, 6);
    expect(cubicBezier(curve, 1 - 1e-9)).toBeCloseTo(1, 6);
  });

  it("is the identity for a linear curve", () => {
    for (const curve of [LINEAR, [1 / 3, 1 / 3, 2 / 3, 2 / 3], [0.2, 0.2, 0.9, 0.9]] as const) {
      for (let x = 0.05; x < 1; x += 0.05) expect(cubicBezier(curve, x)).toBeCloseTo(x, 6);
    }
  });

  it("matches CSS timing functions", () => {
    expect(cubicBezier(EASE, 0.5)).toBeCloseTo(0.8024, 4);
    expect(cubicBezier(EASE, 0.25)).toBeCloseTo(0.4085, 4);
    expect(cubicBezier(EASE_IN_OUT, 0.5)).toBeCloseTo(0.5, 6);
    expect(cubicBezier(EASE_IN_OUT, 0.25)).toBeCloseTo(0.1292, 4);
    // Symmetric about the middle.
    expect(cubicBezier(EASE_IN_OUT, 0.8)).toBeCloseTo(1 - cubicBezier(EASE_IN_OUT, 0.2), 6);
    // Only x matters for the two x's, only y for the two y's.
    expect(cubicBezier([0.25, 1, 0.25, 0.1], 0.5)).not.toBeCloseTo(0.8024, 2);
  });

  it("the track colour curve only ever rises, quickly at first", () => {
    let last = 0;
    for (let x = 0.01; x <= 1; x += 0.01) {
      const y = cubicBezier(COLOR, x);
      expect(y).toBeGreaterThan(last);
      expect(y).toBeLessThanOrEqual(1);
      last = y;
    }
    expect(cubicBezier(COLOR, 0.25)).toBeGreaterThan(0.5);
    expect(cubicBezier(COLOR, 0.5)).toBeGreaterThan(0.8);
  });

  it("is as exact as the number of bisections it is given", () => {
    // One bisection: the curve's own midpoint, whatever x was asked for.
    expect(cubicBezier(LINEAR, 0.3, 1)).toBe(0.5);
    expect(cubicBezier(LINEAR, 0.9, 1)).toBe(0.5);
    // Two: a quarter of the way along it.
    expect(cubicBezier(LINEAR, 0.3, 2)).toBeCloseTo(3 * 0.75 * 0.0625 + 0.015625, 12);
    expect(Math.abs(cubicBezier(EASE, 0.3, 6) - cubicBezier(EASE, 0.3))).toBeGreaterThan(1e-4);
    expect(cubicBezier(EASE, 0.3, 40)).toBeCloseTo(cubicBezier(EASE, 0.3), 6);
  });
});
