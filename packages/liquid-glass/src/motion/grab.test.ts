import { describe, expect, it } from "vitest";

import { computeGrabTransform, createGlassGrabMachine, type GlassGrabMotionOptions } from "./grab";
import { rubberband } from "./spring";

describe("computeGrabTransform", () => {
  const OPTIONS = { sizePx: 80, stretchFactor: 0.5, volumeConservation: 0.65, translateFactor: 0.45 };

  it("returns null (identity) at ~zero deflection", () => {
    expect(computeGrabTransform(0, 0, OPTIONS)).toBeNull();
    expect(computeGrabTransform(1e-4, -1e-4, OPTIONS)).toBeNull();
  });

  it("returns null for a non-finite deflection", () => {
    expect(computeGrabTransform(Number.NaN, 0, OPTIONS)).toBeNull();
    expect(computeGrabTransform(0, Number.POSITIVE_INFINITY, OPTIONS)).toBeNull();
  });

  it("maps a +x deflection to translate + axis-aligned stretch with cross constriction", () => {
    const mapped = computeGrabTransform(8, 0, OPTIONS);
    expect(mapped).not.toBeNull();
    // translate = deflection · translateFactor; stretch = 8/80 · 0.5 = 0.05.
    expect(mapped!.transform).toBe(
      "translate(3.6px, 0px) rotate(0deg) scale(1.05, 0.9675) rotate(0deg)",
    );
    expect(mapped!.transformOrigin).toBe("center");
  });

  it("rotates the stretch axis onto the deflection direction", () => {
    const mapped = computeGrabTransform(0, 8, OPTIONS);
    expect(mapped!.transform).toContain("rotate(90deg)");
    expect(mapped!.transform).toContain("rotate(-90deg)");
    expect(mapped!.transform).toContain("translate(0px, 3.6px)");

    const diagonal = computeGrabTransform(5, 5, OPTIONS);
    expect(diagonal!.transform).toContain("rotate(45deg)");

    const left = computeGrabTransform(-8, 0, OPTIONS);
    expect(left!.transform).toBe(
      "translate(-3.6px, 0px) rotate(180deg) scale(1.05, 0.9675) rotate(-180deg)",
    );
  });

  it("caps the stretch at 8% no matter the deflection", () => {
    const mapped = computeGrabTransform(400, 0, { ...OPTIONS, sizePx: 10 });
    expect(mapped!.transform).toContain("scale(1.08,");
  });

  it("treats sizes below 1px as 1px", () => {
    expect(computeGrabTransform(0.01, 0, { ...OPTIONS, sizePx: 0 })!.transform).toBe(
      computeGrabTransform(0.01, 0, { ...OPTIONS, sizePx: 1 })!.transform,
    );
  });
});

describe("createGlassGrabMachine", () => {
  const make = (options: GlassGrabMotionOptions = {}, reducedMotion = false) => {
    const live = { options, reducedMotion };
    const machine = createGlassGrabMachine({
      options: () => live.options,
      reducedMotion: () => live.reducedMotion,
    });
    return { machine, live };
  };

  const run = (
    machine: { step(dt: number): boolean; dx: number; dy: number },
    frames: number,
    dt = 16,
  ) => {
    const trace: Array<[number, number]> = [];
    for (let i = 0; i < frames; i += 1) {
      if (!machine.step(dt)) break;
      trace.push([machine.dx, machine.dy]);
    }
    return trace;
  };

  it("is at rest until grabbed; pulls before a grab are ignored", () => {
    const { machine } = make();
    machine.pull(500, 500);
    expect(machine.active).toBe(false);
    expect(machine.step(16)).toBe(false);
    expect([machine.dx, machine.dy]).toEqual([0, 0]);
  });

  it("grab begins a deformation once; a second grab only re-anchors", () => {
    const { machine } = make();
    expect(machine.grab(100, 100)).toBe(true);
    expect(machine.active).toBe(true);
    expect(machine.dragging).toBe(true);
    machine.pull(190, 100);
    run(machine, 120);
    expect(machine.dx).toBeCloseTo(4, 3);

    // Re-anchoring resets the target until the next pull.
    expect(machine.grab(190, 100)).toBe(false);
    run(machine, 120);
    expect(machine.dx).toBeCloseTo(0, 3);
    machine.pull(190, 190);
    run(machine, 120);
    expect(machine.dy).toBeCloseTo(4, 3);
  });

  it("deflects toward the pointer, rubberbanded along its direction", () => {
    const { machine } = make();
    machine.grab(0, 0);
    machine.pull(300, -400);
    run(machine, 200);
    const magnitude = rubberband(500, 8, 90);
    expect(machine.dx).toBeCloseTo(0.6 * magnitude, 3);
    expect(machine.dy).toBeCloseTo(-0.8 * magnitude, 3);
    expect(Math.hypot(machine.dx, machine.dy)).toBeLessThan(8);
  });

  it("uses maxPx and falloffPx, read live", () => {
    const { machine, live } = make({ maxPx: 20, falloffPx: 10 });
    machine.grab(0, 0);
    machine.pull(10, 0);
    run(machine, 200);
    expect(machine.dx).toBeCloseTo(10, 3);
    live.options = { maxPx: 40, falloffPx: 10 };
    machine.pull(10, 0);
    run(machine, 200);
    expect(machine.dx).toBeCloseTo(20, 3);
  });

  it("a pull back onto the origin relaxes the deflection", () => {
    const { machine } = make();
    machine.grab(50, 50);
    machine.pull(500, 50);
    run(machine, 100);
    machine.pull(50, 50);
    run(machine, 200);
    expect(machine.dx).toBeCloseTo(0, 3);
    expect(machine.dragging).toBe(true);
  });

  it("treats non-finite coordinates as zero", () => {
    const { machine } = make();
    machine.grab(Number.NaN, Number.POSITIVE_INFINITY);
    machine.pull(90, Number.NaN);
    run(machine, 200);
    expect(machine.dx).toBeCloseTo(4, 3);
    expect(machine.dy).toBe(0);
  });

  it("never settles while held", () => {
    const { machine } = make();
    machine.grab(0, 0);
    expect(run(machine, 300)).toHaveLength(300);
  });

  it("release bounces through zero on both axes, then rests exactly at zero", () => {
    const { machine } = make();
    machine.grab(0, 0);
    machine.pull(1000, 1000);
    run(machine, 120);
    expect(machine.release()).toBe(true);
    expect(machine.dragging).toBe(false);
    const trace = run(machine, 2000);
    expect(Math.min(...trace.map(([dx]) => dx))).toBeLessThan(-0.2);
    expect(Math.min(...trace.map(([, dy]) => dy))).toBeLessThan(-0.2);
    expect(trace.length).toBeLessThan(200);
    expect(machine.active).toBe(false);
    expect([machine.dx, machine.dy]).toEqual([0, 0]);
  });

  it("keeps bouncing along one axis while the other is already at rest", () => {
    for (const axis of ["x", "y"] as const) {
      const { machine } = make();
      machine.grab(0, 0);
      machine.pull(axis === "x" ? 1000 : 0, axis === "y" ? 1000 : 0);
      run(machine, 120);
      machine.release();
      const trace = run(machine, 2000);
      expect(trace.length).toBeGreaterThan(10);
      const along = trace.map(([dx, dy]) => (axis === "x" ? dx : dy));
      const across = trace.map(([dx, dy]) => (axis === "x" ? dy : dx));
      expect(Math.min(...along)).toBeLessThan(-0.5);
      expect(Math.max(...across.map(Math.abs))).toBe(0);
    }
  });

  it("pulls after a release are ignored", () => {
    const { machine } = make();
    machine.grab(0, 0);
    machine.release();
    machine.pull(1000, 0);
    run(machine, 2000);
    expect(machine.dx).toBe(0);
  });

  it("release does nothing when no grab is active", () => {
    const { machine } = make();
    expect(machine.release()).toBe(false);
  });

  it("cancel returns to rest at once and reports whether a grab was active", () => {
    const { machine } = make();
    expect(machine.cancel()).toBe(false);
    machine.grab(0, 0);
    machine.pull(1000, 0);
    run(machine, 30);
    expect(machine.cancel()).toBe(true);
    expect([machine.dx, machine.dy]).toEqual([0, 0]);
    expect(machine.active).toBe(false);
    expect(machine.step(16)).toBe(false);
  });

  it("is inert when disabled or under reduced motion, latched at the grab", () => {
    const disabled = make({ enabled: false });
    expect(disabled.machine.grab(0, 0)).toBe(false);
    expect(disabled.machine.active).toBe(false);
    disabled.machine.pull(500, 0);
    expect(disabled.machine.step(16)).toBe(false);

    const reduced = make({}, true);
    expect(reduced.machine.grab(0, 0)).toBe(false);
    reduced.live.reducedMotion = false;
    expect(reduced.machine.grab(0, 0)).toBe(true);
    // Latched: turning it on mid-grab does not interrupt.
    reduced.live.reducedMotion = true;
    reduced.machine.pull(500, 0);
    run(reduced.machine, 60);
    expect(reduced.machine.dx).toBeGreaterThan(5);
  });

  it("works without a reducedMotion dependency", () => {
    expect(createGlassGrabMachine({ options: () => ({}) }).grab(0, 0)).toBe(true);
  });

  it("uses the custom springs", () => {
    const stiff = make();
    const slow = make({ trackSpring: { stiffness: 20, damping: 9 } });
    for (const { machine } of [stiff, slow]) {
      machine.grab(0, 0);
      machine.pull(90, 0);
      run(machine, 10);
    }
    expect(slow.machine.dx).toBeLessThan(stiff.machine.dx * 0.5);

    const overdamped = make({ releaseSpring: { stiffness: 100, damping: 60 } });
    overdamped.machine.grab(0, 0);
    overdamped.machine.pull(90, 0);
    run(overdamped.machine, 200);
    overdamped.machine.release();
    expect(Math.min(...run(overdamped.machine, 5000).map(([dx]) => dx))).toBeGreaterThanOrEqual(0);
  });
});
