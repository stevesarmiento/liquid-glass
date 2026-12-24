import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeDeformationTarget,
  computeDeformationTransform,
  createGlassDeformationMachine,
  createGlassPointerVelocityTracker,
  type GlassDeformationOptions,
} from "./deformation";
import { rubberband } from "./spring";

describe("computeDeformationTransform", () => {
  it("pull +x: translates with the pull, stretches from the left anchor, constricts across", () => {
    // stretch = 10/100 · 0.9 = 0.09
    expect(computeDeformationTransform(10, { sizePx: 100 })).toEqual({
      transform: "translateX(5.5px) scaleX(1.09) scaleY(0.9415)",
      transformOrigin: "left center",
    });
  });

  it("pull −x anchors on the right", () => {
    expect(computeDeformationTransform(-10, { sizePx: 100 })).toEqual({
      transform: "translateX(-5.5px) scaleX(1.09) scaleY(0.9415)",
      transformOrigin: "right center",
    });
  });

  it("pull along y swaps the axes and anchors top/bottom", () => {
    expect(computeDeformationTransform(10, { sizePx: 100, axis: "y" })).toEqual({
      transform: "translateY(5.5px) scaleX(0.9415) scaleY(1.09)",
      transformOrigin: "center top",
    });
    expect(computeDeformationTransform(-10, { sizePx: 100, axis: "y" }).transformOrigin).toBe(
      "center bottom",
    );
  });

  it("is the identity at zero, anchored as a positive pull", () => {
    expect(computeDeformationTransform(0, { sizePx: 100 })).toEqual({
      transform: "translateX(0px) scaleX(1) scaleY(1)",
      transformOrigin: "left center",
    });
  });

  it("press squishes around the centre: constricts the axis, bulges across", () => {
    expect(computeDeformationTransform(10, { sizePx: 100, mode: "press" })).toEqual({
      transform: "scaleX(0.91) scaleY(1.0585)",
      transformOrigin: "center",
    });
    expect(computeDeformationTransform(-10, { sizePx: 100, mode: "press", axis: "y" })).toEqual({
      transform: "scaleX(1.0585) scaleY(0.91)",
      transformOrigin: "center",
    });
  });

  it("press never collapses the element", () => {
    expect(computeDeformationTransform(1000, { sizePx: 10, mode: "press" }).transform).toMatch(
      /^scaleX\(0\.01\) /,
    );
  });

  it("swell grows both axes; volumeConservation 1 is a uniform scale-up", () => {
    expect(computeDeformationTransform(10, { sizePx: 100, mode: "swell" })).toEqual({
      transform: "scaleX(1.09) scaleY(1.0585)",
      transformOrigin: "center",
    });
    expect(
      computeDeformationTransform(10, { sizePx: 100, mode: "swell", volumeConservation: 1 })
        .transform,
    ).toBe("scaleX(1.09) scaleY(1.09)");
  });

  it("honours volumeConservation in pull mode", () => {
    expect(computeDeformationTransform(10, { sizePx: 100, volumeConservation: 0 }).transform).toBe(
      "translateX(5.5px) scaleX(1.09) scaleY(1)",
    );
  });

  it("treats sizes below 1px as 1px", () => {
    expect(computeDeformationTransform(1, { sizePx: 0 }).transform).toBe(
      computeDeformationTransform(1, { sizePx: 1 }).transform,
    );
    expect(computeDeformationTransform(1, { sizePx: -5 }).transform).toBe(
      computeDeformationTransform(1, { sizePx: 1 }).transform,
    );
    expect(computeDeformationTransform(1, { sizePx: 1 }).transform).toMatch(
      /^translateX\(0\.55px\) scaleX\(1\.9\) scaleY\(0\.41[45]\d*\)$/,
    );
  });
});

describe("computeDeformationTarget", () => {
  it("rubberbands the pull toward 10px with an 80px falloff by default", () => {
    expect(computeDeformationTarget(80, 0)).toBeCloseTo(5, 12);
    expect(computeDeformationTarget(-80, 0)).toBeCloseTo(-5, 12);
    expect(computeDeformationTarget(1e9, 0)).toBeLessThan(10);
    expect(computeDeformationTarget(1e9, 0)).toBeGreaterThan(9.99);
  });

  it("uses maxPx and falloffPx", () => {
    expect(computeDeformationTarget(60, 0, { maxPx: 6, falloffPx: 60 })).toBeCloseTo(3, 12);
  });

  it("is zero without a pull unless the lag is on", () => {
    expect(computeDeformationTarget(0, 5)).toBe(0);
    expect(computeDeformationTarget(0, 5, { lagEnabled: false })).toBe(0);
  });

  it("lag: stretches with pointer velocity, capped at 40% of maxPx by default", () => {
    // input = |v| · 3, rubberbanded to a cap of 4 with a 6px falloff.
    expect(computeDeformationTarget(0, 2, { lagEnabled: true })).toBeCloseTo(
      rubberband(6, 4, 6),
      12,
    );
    expect(computeDeformationTarget(0, -2, { lagEnabled: true })).toBeCloseTo(-2, 12);
    expect(computeDeformationTarget(0, 1e6, { lagEnabled: true })).toBeLessThan(4);
    expect(computeDeformationTarget(0, 1e6, { lagEnabled: true, maxPx: 20 })).toBeGreaterThan(7.9);
    expect(computeDeformationTarget(0, 0, { lagEnabled: true })).toBe(0);
  });

  it("lag: an explicit lagMaxPx wins over the ratio", () => {
    expect(computeDeformationTarget(0, 2, { lagEnabled: true, lagMaxPx: 1 })).toBeCloseTo(0.5, 12);
  });

  it("a pull overrides the lag", () => {
    expect(computeDeformationTarget(80, 1000, { lagEnabled: true })).toBeCloseTo(5, 12);
  });
});

describe("createGlassPointerVelocityTracker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const clockAt = (times: number[]) => {
    let index = 0;
    vi.spyOn(performance, "now").mockImplementation(() => times[Math.min(index++, times.length - 1)]!);
  };

  it("reports nothing for the first sample, then px/ms between samples", () => {
    clockAt([100, 110, 130]);
    const tracker = createGlassPointerVelocityTracker();
    expect(tracker.sample(50)).toBeUndefined();
    expect(tracker.sample(70)).toBe(2);
    expect(tracker.sample(60)).toBe(-0.5);
  });

  it("folds samples closer than 0.5ms into the previous one", () => {
    clockAt([100, 100.4, 101]);
    const tracker = createGlassPointerVelocityTracker();
    tracker.sample(0);
    expect(tracker.sample(1000)).toBeUndefined();
    // Measured against the first sample, not the folded one.
    expect(tracker.sample(10)).toBe(10);
  });

  it("reset forgets the previous sample", () => {
    clockAt([0, 10, 20, 30]);
    const tracker = createGlassPointerVelocityTracker();
    tracker.sample(0);
    tracker.sample(10);
    tracker.reset();
    expect(tracker.sample(500)).toBeUndefined();
    expect(tracker.sample(510)).toBe(1);
  });
});

describe("createGlassDeformationMachine", () => {
  const make = (options: GlassDeformationOptions = {}, reducedMotion = false) => {
    const live = { options, reducedMotion };
    const machine = createGlassDeformationMachine({
      options: () => live.options,
      reducedMotion: () => live.reducedMotion,
    });
    return { machine, live };
  };

  const run = (machine: { step(dt: number): boolean; position: number }, frames: number, dt = 16) => {
    const trace: number[] = [];
    for (let i = 0; i < frames; i += 1) {
      if (!machine.step(dt)) break;
      trace.push(machine.position);
    }
    return trace;
  };

  it("is at rest until pulled", () => {
    const { machine } = make();
    expect(machine.active).toBe(false);
    expect(machine.dragging).toBe(false);
    expect(machine.position).toBe(0);
  });

  it("the first pull begins a deformation; later pulls only feed it", () => {
    const { machine } = make();
    expect(machine.setPull(40)).toBe(true);
    expect(machine.active).toBe(true);
    expect(machine.dragging).toBe(true);
    expect(machine.setPull(80)).toBe(false);
    expect(machine.setPull(0)).toBe(false);
  });

  it("tracks the rubberbanded pull", () => {
    const { machine } = make();
    machine.setPull(80);
    const trace = run(machine, 120);
    expect(trace).toHaveLength(120);
    expect(machine.position).toBeCloseTo(5, 3);
    machine.setPull(-80);
    run(machine, 120);
    expect(machine.position).toBeCloseTo(-5, 3);
  });

  it("never settles while held, even at rest", () => {
    const { machine } = make();
    machine.setPull(0);
    expect(run(machine, 200)).toHaveLength(200);
    expect(machine.active).toBe(true);
  });

  it("release bounces through zero, then comes to rest exactly at zero", () => {
    const { machine } = make();
    machine.setPull(400);
    run(machine, 120);
    const held = machine.position;
    expect(held).toBeGreaterThan(8);

    expect(machine.release()).toBe(true);
    expect(machine.dragging).toBe(false);
    expect(machine.active).toBe(true);
    const trace = run(machine, 1000);
    // Underdamped (380/16): it swings past zero.
    expect(Math.min(...trace)).toBeLessThan(-0.5);
    expect(trace.length).toBeLessThan(200);
    expect(machine.active).toBe(false);
    expect(machine.position).toBe(0);
    // Stepping at rest stays at rest.
    expect(machine.step(16)).toBe(false);
  });

  it("release does nothing when no deformation is active", () => {
    const { machine } = make();
    expect(machine.release()).toBe(false);
  });

  it("a pull after a release starts a new deformation mid-bounce without a jump", () => {
    const { machine } = make();
    machine.setPull(400);
    run(machine, 120);
    machine.release();
    run(machine, 3);
    const before = machine.position;
    expect(machine.setPull(400)).toBe(true);
    expect(machine.position).toBe(before);
    expect(machine.dragging).toBe(true);
  });

  it("cancel returns to rest at once", () => {
    const { machine } = make();
    machine.setPull(400);
    run(machine, 30);
    machine.cancel();
    expect(machine.position).toBe(0);
    expect(machine.active).toBe(false);
    expect(machine.dragging).toBe(false);
    expect(machine.step(16)).toBe(false);
    expect(machine.position).toBe(0);
  });

  it("is inert when disabled, latched at the first pull", () => {
    const { machine, live } = make({ enabled: false });
    expect(machine.setPull(400)).toBe(false);
    expect(machine.active).toBe(false);
    expect(machine.dragging).toBe(false);

    // Enabled for the next deformation…
    live.options = {};
    expect(machine.setPull(400)).toBe(true);
    // …and switching it off mid-drag does not interrupt the one in flight.
    live.options = { enabled: false };
    expect(machine.setPull(400)).toBe(false);
    run(machine, 60);
    expect(machine.position).toBeGreaterThan(5);
  });

  it("is inert under reduced motion, latched at the first pull", () => {
    const { machine, live } = make({}, true);
    expect(machine.setPull(400)).toBe(false);
    expect(machine.active).toBe(false);
    live.reducedMotion = false;
    expect(machine.setPull(400)).toBe(true);
    live.reducedMotion = true;
    run(machine, 60);
    expect(machine.position).toBeGreaterThan(5);
  });

  it("works without a reducedMotion dependency", () => {
    const machine = createGlassDeformationMachine({ options: () => ({}) });
    expect(machine.setPull(10)).toBe(true);
  });

  it("reads the options live: maxPx changes retarget a held pull", () => {
    const { machine, live } = make({ maxPx: 10, falloffPx: 80 });
    machine.setPull(80);
    run(machine, 120);
    expect(machine.position).toBeCloseTo(5, 3);
    live.options = { maxPx: 20, falloffPx: 80 };
    run(machine, 120);
    expect(machine.position).toBeCloseTo(10, 3);
  });

  it("uses the custom springs: a soft release takes longer to settle", () => {
    const settleFrames = (options: GlassDeformationOptions) => {
      const { machine } = make(options);
      machine.setPull(400);
      run(machine, 200);
      machine.release();
      return run(machine, 5000).length;
    };
    expect(settleFrames({ releaseSpring: { stiffness: 60, damping: 4 } })).toBeGreaterThan(
      settleFrames({}) * 2,
    );
    // A heavily damped release spring never crosses zero.
    const { machine } = make({ releaseSpring: { stiffness: 100, damping: 60 } });
    machine.setPull(400);
    run(machine, 200);
    machine.release();
    expect(Math.min(...run(machine, 5000))).toBeGreaterThanOrEqual(0);
  });

  it("a slow track spring lags the pull", () => {
    const { machine: stiff } = make();
    const { machine: slow } = make({ trackSpring: { stiffness: 20, damping: 9 } });
    stiff.setPull(80);
    slow.setPull(80);
    run(stiff, 10);
    run(slow, 10);
    expect(slow.position).toBeLessThan(stiff.position * 0.5);
  });

  it("lag: velocity samples stretch the material mid-track and decay when the pointer rests", () => {
    const { machine } = make({ lagEnabled: true });
    machine.setPull(0);
    for (let i = 0; i < 20; i += 1) {
      machine.setPull(0, 3);
      machine.step(16);
    }
    const moving = machine.position;
    expect(moving).toBeGreaterThan(0.5);
    expect(moving).toBeLessThan(4);

    // No more samples: the estimate decays (60ms time constant) and the
    // stretch relaxes while still held.
    run(machine, 120);
    expect(Math.abs(machine.position)).toBeLessThan(0.02);
    expect(machine.dragging).toBe(true);
  });

  it("lag: smooths the velocity samples and ignores non-finite ones", () => {
    const { machine: a } = make({ lagEnabled: true });
    const { machine: b } = make({ lagEnabled: true });
    a.setPull(0, 3);
    b.setPull(0, 3);
    b.setPull(0, Number.NaN);
    b.setPull(0, Number.POSITIVE_INFINITY);
    a.step(16);
    b.step(16);
    expect(b.position).toBe(a.position);

    // One sample moves the estimate 40% of the way, so a second identical
    // sample raises the target further.
    const { machine: c } = make({ lagEnabled: true });
    c.setPull(0, 3);
    c.setPull(0, 3);
    c.step(16);
    expect(c.position).toBeGreaterThan(a.position);
  });

  it("lag is off by default", () => {
    const { machine } = make();
    machine.setPull(0, 50);
    run(machine, 30);
    expect(machine.position).toBe(0);
  });

  it("release drops the lag velocity", () => {
    const { machine } = make({ lagEnabled: true });
    machine.setPull(0, 50);
    machine.release();
    run(machine, 1000);
    expect(machine.position).toBe(0);
    // A new deformation starts with no leftover velocity.
    machine.setPull(0);
    run(machine, 30);
    expect(machine.position).toBe(0);
  });
});
