import { describe, expect, it } from "vitest";

import { createSpring, rubberband } from "./spring";

/** Runs the spring at a fixed frame delta and returns the trace of positions. */
function simulate(spring: ReturnType<typeof createSpring>, frames: number, dtMs = 16): number[] {
  const trace: number[] = [];
  for (let i = 0; i < frames; i += 1) {
    trace.push(spring.step(dtMs));
  }
  return trace;
}

/**
 * An independent reference: fourth-order Runge–Kutta with a 0.05ms step. It
 * shares no code or formula with `createSpring`.
 */
function integrate(
  config: { stiffness: number; damping: number; mass?: number },
  start: { position: number; velocity: number; target: number },
  ms: number,
): { position: number; velocity: number } {
  const mass = config.mass ?? 1;
  const acceleration = (x: number, v: number) =>
    (-config.stiffness * (x - start.target) - config.damping * v) / mass;
  let x = start.position;
  let v = start.velocity;
  const steps = Math.round(ms / 0.05);
  const h = ms / steps / 1000;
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
  return { position: x, velocity: v };
}

const TRACK = { stiffness: 972, damping: 60.2 };
const RELEASE = { stiffness: 447, damping: 18.6 };

describe("createSpring", () => {
  it("converges to its target and settles", () => {
    const spring = createSpring(TRACK);
    spring.target = 10;

    simulate(spring, 250); // 4s at 60fps

    expect(spring.position).toBeCloseTo(10, 3);
    expect(spring.isSettled(0.01)).toBe(true);
  });

  it("overshoots at least once before settling when underdamped (the bounce)", () => {
    const spring = createSpring(RELEASE);
    spring.position = 8; // deformed state at release
    spring.target = 0;

    const trace = simulate(spring, 250);

    // The bounce: position must cross through the target and swing past it.
    const minPosition = Math.min(...trace);
    expect(minPosition).toBeLessThan(-0.5);
    // ...and still come to rest at the target afterwards.
    expect(spring.position).toBeCloseTo(0, 3);
    expect(spring.isSettled(0.01)).toBe(true);
  });

  it("does not overshoot noticeably with the stiff drag-tracking config", () => {
    const spring = createSpring(TRACK);
    spring.target = 10;

    const trace = simulate(spring, 250);

    // All but critically damped: any overshoot is far below a tenth of a pixel.
    expect(Math.max(...trace)).toBeLessThan(10.001);
  });

  describe("follows the exact trajectory", () => {
    const CASES: Array<[string, { stiffness: number; damping: number; mass?: number }]> = [
      ["the tracking spring", TRACK],
      ["the release spring", RELEASE],
      ["a lightly damped spring", { stiffness: 300, damping: 2 }],
      ["an undamped spring", { stiffness: 250, damping: 0 }],
      ["a critically damped spring", { stiffness: 400, damping: 40 }],
      ["a barely underdamped spring", { stiffness: 400, damping: 39.999 }],
      ["a barely overdamped spring", { stiffness: 400, damping: 40.001 }],
      ["an overdamped spring", { stiffness: 100, damping: 60 }],
      ["a heavily overdamped spring", { stiffness: 50, damping: 400 }],
      ["a heavy mass", { stiffness: 900, damping: 30, mass: 4 }],
      ["a light mass", { stiffness: 90, damping: 3, mass: 0.25 }],
      ["no stiffness (pure drag)", { stiffness: 0, damping: 12 }],
      ["no stiffness and no damping (free motion)", { stiffness: 0, damping: 0 }],
    ];
    const STARTS = [
      { position: 0, velocity: 0, target: 10 },
      { position: 8, velocity: 0, target: 0 },
      { position: -3, velocity: 140, target: 5 },
      { position: 4, velocity: -90, target: 4 },
    ];

    for (const [name, config] of CASES) {
      it(name, () => {
        for (const start of STARTS) {
          const spring = createSpring(config);
          spring.position = start.position;
          spring.velocity = start.velocity;
          spring.target = start.target;
          // An uneven frame cadence, 500ms in all.
          const frames = [16.7, 8.3, 33.4, 4, 50, 16.7, 100, 21.3, 120, 16.7, 16.7, 96.2];
          let elapsed = 0;
          for (const dt of frames) {
            spring.step(dt);
            elapsed += dt;
            const reference = integrate(config, start, elapsed);
            expect(spring.position).toBeCloseTo(reference.position, 6);
            expect(spring.velocity).toBeCloseTo(reference.velocity, 4);
          }
          expect(elapsed).toBeCloseTo(500, 9);
        }
      });
    }

    it("stays accurate a hair's breadth either side of critical damping", () => {
      // The over- and underdamped formulas divide by the distance from
      // critical; right next to it they must still agree with the critical one.
      for (const nudge of [-1e-6, -1e-10, -1e-13, 0, 1e-13, 1e-10, 1e-6]) {
        const spring = createSpring({ stiffness: 400, damping: 40 * (1 + nudge) });
        spring.position = 3;
        spring.velocity = -25;
        spring.target = 1;
        for (let i = 0; i < 6; i += 1) spring.step(25);
        // Critically damped, ω₀ = 20, after 150ms: e^(−3)·(y₀ + (v₀ + 20·y₀)·t).
        const expected = 1 + Math.exp(-3) * (2 + (-25 + 40) * 0.15);
        expect(spring.position).toBeCloseTo(expected, 5);
        expect(Number.isFinite(spring.velocity)).toBe(true);
      }
    });

    it("matches the textbook solutions", () => {
      // Undamped, ω₀ = π: x(t) = cos(πt), so half a period is one second.
      const undamped = createSpring({ stiffness: Math.PI ** 2, damping: 0 });
      undamped.position = 1;
      for (let i = 0; i < 10; i += 1) undamped.step(100);
      expect(undamped.position).toBeCloseTo(-1, 12);
      expect(undamped.velocity).toBeCloseTo(0, 10);

      // Critically damped, ω₀ = 10: x(t) = e^(−10t)(1 + 10t).
      const critical = createSpring({ stiffness: 100, damping: 20 });
      critical.position = 1;
      critical.step(100);
      expect(critical.position).toBeCloseTo(2 / Math.E, 12);
      expect(critical.velocity).toBeCloseTo(-10 / Math.E, 12);

      // Underdamped: successive peaks shrink by e^(−decay·period).
      const ringing = createSpring({ stiffness: 400, damping: 4 });
      ringing.position = 1;
      const period = (2 * Math.PI) / Math.sqrt(400 - 4);
      for (let i = 0; i < 4; i += 1) ringing.step((period * 1000) / 4);
      expect(ringing.position).toBeCloseTo(Math.exp(-2 * period), 12);
    });
  });

  describe("does not depend on the frame rate", () => {
    const at = (config: { stiffness: number; damping: number }, dtMs: number, totalMs: number) => {
      const spring = createSpring(config);
      spring.position = 8;
      spring.target = 0;
      for (let elapsed = 0; elapsed < totalMs - 1e-9; elapsed += dtMs) spring.step(dtMs);
      return spring;
    };

    it("is in the same place after 200ms at 30, 60, 120 and 240Hz", () => {
      for (const config of [TRACK, RELEASE]) {
        const reference = at(config, 200, 200);
        // 200ms exceeds the clamp, so compare against 100ms twice.
        const twice = at(config, 100, 200);
        for (const hz of [30, 60, 120, 240]) {
          const frames = (200 * hz) / 1000;
          const spring = at(config, 200 / frames, 200);
          expect(spring.position).toBeCloseTo(twice.position, 10);
          expect(spring.velocity).toBeCloseTo(twice.velocity, 8);
        }
        expect(reference.position).not.toBeCloseTo(twice.position, 3);
      }
    });

    it("two steps land where one step of their sum does", () => {
      const a = createSpring(RELEASE);
      const b = createSpring(RELEASE);
      a.position = 8;
      b.position = 8;
      a.velocity = -40;
      b.velocity = -40;

      a.step(64);
      b.step(7);
      b.step(57);

      expect(b.position).toBeCloseTo(a.position, 12);
      expect(b.velocity).toBeCloseTo(a.velocity, 10);
    });

    it("the bounce peaks at the same depth at 60 and 120Hz", () => {
      const depth = (hz: number) => {
        const spring = createSpring(RELEASE);
        spring.position = 10;
        let min = 0;
        for (let i = 0; i < hz; i += 1) min = Math.min(min, spring.step(1000 / hz));
        return min;
      };
      // Sampled at twice the rate the peak can only be resolved better.
      expect(depth(60)).toBeGreaterThan(-2.2);
      expect(depth(60)).toBeLessThan(-2.0);
      expect(Math.abs(depth(120) - depth(60))).toBeLessThan(0.02);
    });
  });

  it("retargeting mid-flight keeps position and velocity continuous", () => {
    const spring = createSpring(RELEASE);
    spring.target = 10;
    simulate(spring, 5);
    const { position, velocity } = spring;
    spring.target = -4;
    expect(spring.position).toBe(position);
    expect(spring.velocity).toBe(velocity);
    // The very next instant barely moves it.
    spring.step(0.01);
    expect(spring.position).toBeCloseTo(position + (velocity * 0.01) / 1000, 4);
  });

  it("clamps absurd deltas to 128ms and stays finite", () => {
    const spring = createSpring(TRACK);
    const reference = createSpring(TRACK);
    spring.target = 10;
    reference.target = 10;

    const afterHugeStep = spring.step(1_000_000);
    reference.step(128);

    expect(Number.isFinite(afterHugeStep)).toBe(true);
    expect(Number.isFinite(spring.velocity)).toBe(true);
    expect(spring.position).toBe(reference.position);
    expect(spring.velocity).toBe(reference.velocity);
    // A single (clamped) step cannot teleport straight onto the target settled.
    expect(spring.isSettled(0.0001)).toBe(false);
    expect(spring.step(Number.POSITIVE_INFINITY)).toBe(spring.position);
  });

  it("ignores zero, negative, and non-finite deltas", () => {
    const spring = createSpring(TRACK);
    spring.position = 3;
    spring.target = 10;

    expect(spring.step(0)).toBe(3);
    expect(spring.step(-50)).toBe(3);
    expect(spring.step(Number.NaN)).toBe(3);
    expect(spring.velocity).toBe(0);
  });

  it("stays put at rest on its target", () => {
    const spring = createSpring(RELEASE);
    spring.position = 5;
    spring.target = 5;
    simulate(spring, 60);
    expect(spring.position).toBe(5);
    expect(spring.velocity).toBe(0);
  });

  it("retains position and velocity across setConfig, and moves by the new constants", () => {
    const spring = createSpring(TRACK);
    spring.target = 10;
    simulate(spring, 5);

    const position = spring.position;
    const velocity = spring.velocity;
    spring.setConfig(RELEASE);

    expect(spring.position).toBe(position);
    expect(spring.velocity).toBe(velocity);

    spring.step(40);
    const reference = integrate(RELEASE, { position, velocity, target: 10 }, 40);
    expect(spring.position).toBeCloseTo(reference.position, 6);
  });

  it("isSettled needs both the position and the per-frame travel inside epsilon", () => {
    const spring = createSpring(RELEASE);
    spring.target = 1;
    spring.position = 1.005;
    expect(spring.isSettled()).toBe(true);
    spring.position = 1.02;
    expect(spring.isSettled()).toBe(false);
    expect(spring.isSettled(0.05)).toBe(true);
    spring.position = 1;
    spring.velocity = 0.5; // 0.0083 per 60fps frame
    expect(spring.isSettled()).toBe(true);
    spring.velocity = -0.7; // 0.0117 per frame
    expect(spring.isSettled()).toBe(false);
  });
});

describe("rubberband", () => {
  it("returns 0 at zero or negative overshoot", () => {
    expect(rubberband(0, 10, 80)).toBe(0);
    expect(rubberband(-25, 10, 80)).toBe(0);
  });

  it("is monotonically increasing", () => {
    const samples = [1, 10, 40, 120, 300, 1000, 10_000];
    const values = samples.map((overshoot) => rubberband(overshoot, 10, 80));

    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThan(values[i - 1] ?? Number.POSITIVE_INFINITY);
    }
  });

  it("is bounded by maxPx and approaches it asymptotically", () => {
    expect(rubberband(40, 10, 80)).toBeLessThan(10);
    expect(rubberband(1_000_000, 10, 80)).toBeLessThan(10);
    expect(rubberband(1_000_000, 10, 80)).toBeGreaterThan(9.99);
  });

  it("matches the documented falloff curve", () => {
    expect(rubberband(40, 10, 80)).toBeCloseTo(10 * (40 / 120), 10);
    expect(rubberband(120, 10, 80)).toBeCloseTo(10 * (120 / 200), 10);
    expect(rubberband(300, 10, 80)).toBeCloseTo(10 * (300 / 380), 10);
  });
});
