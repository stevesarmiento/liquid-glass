import { describe, expect, it } from "vitest";

import {
  createThumbSpring,
  springSet,
  springTo,
  stepRate,
  stepSpring,
  type ThumbSpringParams,
} from "../thumb/spring";
import * as surface from "./index";
import {
  SURFACE_PRESS,
  createGlassSurfacePressMachine,
  createPressLight,
  createPull,
  lightMoving,
  lightPress,
  lightPressed,
  lightRelease,
  pullMoving,
  pullRelease,
  pullToward,
  rubberBandPull,
  stepLight,
  stepPull,
  stretchedBox,
  surfacePressRadius,
  surfacePressScale,
  type GlassSurfacePressFrame,
  type GlassSurfacePressMachineOptions,
  type PressLight,
  type Pull,
  type SurfacePressRect,
} from "./press";

const FRAME = 1 / 120;
/** The light's slice. */
const SLICE = 1 / 120;

// The ported numbers, written out: the tests below hold the machine to these, not to its own table.
const RISE = { dampingRatio: 0.54, response: 0.18 };
const FALL = { dampingRatio: 0.45, response: 0.3 };
const FOLLOW = { dampingRatio: 0.82, response: 0.14 };
const SETTLE = { dampingRatio: 0.62, response: 0.33 };
const LIGHT_RISE = { dampingRatio: 0.8, response: 0.18 };
const LIGHT_FALL = { dampingRatio: 1, response: 0.44 };
/** The scale a held surface 31 to 90 px wide comes to. */
const FULL = 1 + 16 / 90;

/** The gallery's flex control. */
const SIZE = { width: 90, height: 70 };
const REST: GlassSurfacePressFrame = {
  body: { x: 0, y: 0, width: 90, height: 70 },
  scale: 1,
  light: 0,
  pull: { x: 0, y: 0 },
  lift: 0,
  moving: false,
};
/** Points in the control, and far outside it on each side. */
const INSIDE = { x: 45, y: 35 };
const RIGHT = { x: 400, y: 35 };
const LEFT = { x: -310, y: 35 };
const BELOW = { x: 45, y: 380 };

/** A pull `distance` px past an edge through the ported rubber band, at the ported resistance. */
const band = (distance: number, limit: number): number =>
  Math.sign(distance) * (1 - 1 / ((Math.abs(distance) * 0.12) / limit + 1)) * limit;

/** A spring of its own, stepped frame by frame from `from` towards `to`: its value after every frame. */
function springTrace(
  from: number,
  to: number,
  params: ThumbSpringParams,
  frames: number,
  dt = FRAME,
): number[] {
  const spring = createThumbSpring(from);
  springTo(spring, to, params);
  const trace: number[] = [];
  for (let i = 0; i < frames; i += 1) {
    stepSpring(spring, dt);
    trace.push(spring.value);
  }
  return trace;
}

/** A value pushed towards `target` slice by slice: where it is after every slice. */
function rateTrace(
  value: number,
  rate: number,
  target: number,
  params: ThumbSpringParams,
  slices: number,
): { value: number; rate: number }[] {
  const trace: { value: number; rate: number }[] = [];
  let at = { value, rate };
  for (let i = 0; i < slices; i += 1) {
    at = stepRate(at.value, at.rate, target, params, SLICE);
    trace.push(at);
  }
  return trace;
}

/** The body the ported formulas give a surface of `size` at `scale` under `pull`. */
function bodyAt(
  size: { width: number; height: number },
  scale: number,
  pull: { x: number; y: number } = { x: 0, y: 0 },
): SurfacePressRect {
  const width = (size.width * scale + Math.abs(pull.x)) / (1 + (Math.abs(pull.y) / size.height) * 0.38);
  const height = (size.height * scale + Math.abs(pull.y)) / (1 + (Math.abs(pull.x) / size.width) * 0.38);
  return {
    x: size.width / 2 + pull.x * 1.1 - width / 2,
    y: size.height / 2 + pull.y * 1.1 - height / 2,
    width,
    height,
  };
}

/** The last of `items`. */
const last = <T>(items: readonly T[]): T => items[items.length - 1]!;

function expectBody(body: SurfacePressRect, expected: SurfacePressRect, digits = 9): void {
  expect(body.x).toBeCloseTo(expected.x, digits);
  expect(body.y).toBeCloseTo(expected.y, digits);
  expect(body.width).toBeCloseTo(expected.width, digits);
  expect(body.height).toBeCloseTo(expected.height, digits);
}

/** A machine with a size, stepped frame by frame: `run` advances it and every frame is kept. */
function harness(
  options?: GlassSurfacePressMachineOptions,
  size: { width: number; height: number } = SIZE,
  dt = FRAME,
) {
  const machine = createGlassSurfacePressMachine(options);
  machine.size(size.width, size.height);
  const frames: GlassSurfacePressFrame[] = [];
  const step = (): GlassSurfacePressFrame => {
    const frame = machine.advance(dt);
    frames.push(frame);
    return frame;
  };
  /** Advances by `seconds` and returns the last frame. */
  const run = (seconds: number): GlassSurfacePressFrame => {
    let frame = step();
    for (let i = 1; i < Math.round(seconds / dt); i += 1) frame = step();
    return frame;
  };
  return {
    machine,
    frames,
    step,
    run,
    /** Presses and holds until nothing moves. */
    hold(): GlassSurfacePressFrame {
      machine.press();
      return run(1);
    },
    /** Steps until nothing moves; returns the seconds that took. */
    runToRest(): number {
      let count = 1;
      while (step().moving && count < 2400) count += 1;
      return count * dt;
    },
  };
}

describe("the press's tuning", () => {
  it("is the ported numbers", () => {
    expect(SURFACE_PRESS).toEqual({
      lift: {
        rise: { dampingRatio: 0.54, response: 0.18 },
        fall: { dampingRatio: 0.45, response: 0.3 },
        fallsIfPeakedOnRelease: true,
      },
      scale: 1 + 16 / 90,
      measuredSize: 90,
      pullLimit: 32,
      actionLimit: 4,
      drift: 1.1,
      minimumGrow: 5.5,
      follow: { dampingRatio: 0.82, response: 0.14 },
      settle: { dampingRatio: 0.62, response: 0.33 },
      light: {
        rise: { dampingRatio: 0.8, response: 0.18 },
        fall: { dampingRatio: 1, response: 0.44 },
        slice: 1 / 120,
        gone: 0.001,
        restValue: 5e-4,
        restRate: 0.005,
      },
      stretch: {
        limit: 32,
        crossLimit: 12,
        drift: 1.1,
        resistance: 0.12,
        squeeze: 0.38,
        segmentLimit: 6,
      },
    });
  });

  it("no spring of it stops short at its target: the growth and the pull both ring", () => {
    const springs = [
      SURFACE_PRESS.lift.rise,
      SURFACE_PRESS.lift.fall,
      SURFACE_PRESS.follow,
      SURFACE_PRESS.settle,
      SURFACE_PRESS.light.rise,
      SURFACE_PRESS.light.fall,
    ];
    for (const spring of springs) expect(spring).not.toHaveProperty("clamp");
  });

  it("is what the library exports, with the machine", () => {
    expect(surface.GLASS_SURFACE_PRESS_MOTION).toBe(SURFACE_PRESS);
    expect(surface.createGlassSurfacePressMachine).toBe(createGlassSurfacePressMachine);
    expect(surface.glassSurfacePressScale).toBe(surfacePressScale);
    expect(surface.glassSurfacePressRadius).toBe(surfacePressRadius);
  });
});

describe("surfacePressScale", () => {
  it("a compact control grows in proportion: 16 px on every 90", () => {
    expect(surfacePressScale(60)).toBeCloseTo(1 + 16 / 90, 12);
    expect(surfacePressScale(60) * 60 - 60).toBeCloseTo(10.6667, 4);
    expect(surfacePressScale(45) * 45 - 45).toBeCloseTo(8, 9);
    expect(surfacePressScale(31) * 31 - 31).toBeCloseTo(5.5111, 4);
  });

  it("the measured control, 90 px wide, grows by 16 px", () => {
    expect(surfacePressScale(90)).toBeCloseTo(106 / 90, 12);
  });

  it("a long capsule grows by those 16 px and no more", () => {
    expect(surfacePressScale(91) * 91 - 91).toBeCloseTo(16, 9);
    expect(surfacePressScale(180)).toBeCloseTo(1 + 16 / 180, 12);
    expect(surfacePressScale(360)).toBeCloseTo(1 + 16 / 360, 12);
    expect(surfacePressScale(3600) * 3600 - 3600).toBeCloseTo(16, 9);
  });

  it("a small button still grows by 5.5 px", () => {
    expect(surfacePressScale(20)).toBeCloseTo(1.275, 12);
    expect(surfacePressScale(10)).toBeCloseTo(1.55, 12);
    expect(surfacePressScale(30) * 30 - 30).toBeCloseTo(5.5, 9);
    expect(surfacePressScale(1)).toBeCloseTo(6.5, 12);
  });

  it("the least growth takes over just under 31 px, where the proportion gives as much", () => {
    const width = 5.5 / (16 / 90);
    expect(width).toBeCloseTo(30.9375, 9);
    expect(surfacePressScale(width)).toBeCloseTo(1 + 16 / 90, 12);
    expect(surfacePressScale(width - 1)).toBeGreaterThan(1 + 16 / 90);
    expect(surfacePressScale(width + 1)).toBeCloseTo(1 + 16 / 90, 12);
  });

  it("never shrinks with the width in px, nor grows as a factor", () => {
    let grown = 0;
    let scale = Infinity;
    for (let width = 1; width <= 400; width += 1) {
      const next = surfacePressScale(width);
      expect(next * width - width).toBeGreaterThanOrEqual(grown - 1e-9);
      expect(next).toBeLessThanOrEqual(scale + 1e-12);
      grown = next * width - width;
      scale = next;
    }
  });

  it("a surface with no width does not grow", () => {
    expect(surfacePressScale(0)).toBe(1);
    expect(surfacePressScale(-40)).toBe(1);
    expect(surfacePressScale(Number.NaN)).toBe(1);
  });
});

describe("the press light", () => {
  /** A light pressed and stepped for `slices` slices. */
  function pressedFor(slices: number): PressLight {
    const light = createPressLight();
    lightPress(light);
    for (let i = 0; i < slices; i += 1) stepLight(light, SLICE);
    return light;
  }

  /** The slices a light takes from a press to full. */
  const TO_FULL = 21;

  describe("idle", () => {
    it("starts dark and still, not pressed", () => {
      const light = createPressLight();
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
      expect(lightPressed(light)).toBe(false);
      expect(lightMoving(light)).toBe(false);
    });

    it("stays so however long nothing happens", () => {
      const light = createPressLight();
      stepLight(light, 2);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
    });

    it("a release with no press changes nothing", () => {
      const light = createPressLight();
      const state = light.state;
      lightRelease(light);
      expect(light.state).toBe(state);
    });
  });

  describe("rising", () => {
    it("a press makes it rise on the ported spring, a slice at a time", () => {
      const light = createPressLight();
      lightPress(light);
      expect(light.state).toEqual({ phase: "rising" });
      expect(lightPressed(light)).toBe(true);
      const twin = rateTrace(0, 0, 1, LIGHT_RISE, TO_FULL - 1);
      for (const at of twin) {
        stepLight(light, SLICE);
        expect(light.value).toBeCloseTo(at.value, 12);
        expect(light.rate).toBeCloseTo(at.rate, 10);
        expect(light.state).toEqual({ phase: "rising" });
        expect(lightPressed(light)).toBe(true);
        expect(lightMoving(light)).toBe(true);
      }
      // A slice in: ω² · slice², with ω = 2π / 0.18.
      expect(twin[0]!.value).toBeCloseTo(0.08462, 5);
      expect(light.value).toBeLessThan(1);
      expect(light.value).toBeGreaterThan(0.999);
    });

    it("is full on the slice it reaches 1, 175 ms in, and is still pressed", () => {
      const light = pressedFor(TO_FULL - 1);
      expect(light.state).toEqual({ phase: "rising" });
      stepLight(light, SLICE);
      expect(light.state).toEqual({ phase: "full" });
      expect(light.value).toBeGreaterThanOrEqual(1);
      expect(lightPressed(light)).toBe(true);
    });

    it("counts as there at exactly 1", () => {
      const light: PressLight = { state: { phase: "rising" }, value: 1, rate: 0 };
      stepLight(light, SLICE);
      expect(light).toEqual({ state: { phase: "full" }, value: 1, rate: 0 });
    });
  });

  describe("full", () => {
    it("rings a hair past 1 and settles on it", () => {
      const light = pressedFor(TO_FULL);
      const twin = rateTrace(0, 0, 1, LIGHT_RISE, 240);
      let highest = 0;
      for (let i = TO_FULL; i < 240; i += 1) {
        stepLight(light, SLICE);
        expect(light.value).toBeCloseTo(twin[i]!.value, 12);
        expect(light.state).toEqual({ phase: "full" });
        highest = Math.max(highest, light.value);
      }
      expect(highest).toBeGreaterThan(1.0004);
      expect(highest).toBeLessThan(1.001);
      expect(Math.abs(light.value - 1)).toBeLessThan(1e-9);
      expect(lightMoving(light)).toBe(false);
      expect(lightPressed(light)).toBe(true);
    });

    it("still moves until it is within 0.0005 of full and slower than 0.005 a second", () => {
      const moving = (value: number, rate: number, phase: "rising" | "full" = "full"): boolean =>
        lightMoving({ state: { phase }, value, rate });
      expect(moving(1, 0)).toBe(false);
      expect(moving(1.0004, 0)).toBe(false);
      expect(moving(0.9996, 0)).toBe(false);
      expect(moving(1.0006, 0)).toBe(true);
      expect(moving(0.9994, 0)).toBe(true);
      expect(moving(1, 0.004)).toBe(false);
      expect(moving(1, -0.004)).toBe(false);
      expect(moving(1, 0.005)).toBe(false);
      expect(moving(1, 0.006)).toBe(true);
      expect(moving(1, -0.006)).toBe(true);
      // The same goes while it is still on its way.
      expect(moving(0.5, 0, "rising")).toBe(true);
      expect(moving(1, 0.006, "rising")).toBe(true);
      expect(moving(1.0004, 0.004, "rising")).toBe(false);
    });

    it("stops moving a little after it arrives, not at once", () => {
      const light = pressedFor(TO_FULL);
      expect(lightMoving(light)).toBe(true);
      let slices = TO_FULL;
      while (lightMoving(light) && slices < 600) {
        stepLight(light, SLICE);
        slices += 1;
      }
      expect(slices).toBe(25);
    });
  });

  describe("released at full", () => {
    it("lingers, no longer pressed, and counts as moving though nothing changes", () => {
      const light = pressedFor(240);
      lightRelease(light);
      expect(light.state).toEqual({ phase: "lingering", wait: 0, waitRate: 0 });
      expect(lightPressed(light)).toBe(false);
      expect(lightMoving(light)).toBe(true);
      expect(lightMoving({ state: { phase: "lingering", wait: 0.5, waitRate: 0 }, value: 1, rate: 0 })).toBe(
        true,
      );
    });

    it("lingers at full for one rise time, then falls", () => {
      const light = pressedFor(240);
      lightRelease(light);
      const wait = rateTrace(0, 0, 1, LIGHT_RISE, TO_FULL);
      for (let i = 0; i < TO_FULL - 1; i += 1) {
        stepLight(light, SLICE);
        expect(light.state).toEqual({
          phase: "lingering",
          wait: expect.closeTo(wait[i]!.value, 12),
          waitRate: expect.closeTo(wait[i]!.rate, 10),
        });
        expect(Math.abs(light.value - 1)).toBeLessThan(1e-9);
      }
      stepLight(light, SLICE);
      expect(light.state).toEqual({ phase: "falling" });
      expect(Math.abs(light.value - 1)).toBeLessThan(1e-9);
    });

    it("the wait is over at exactly 1", () => {
      const light: PressLight = { state: { phase: "lingering", wait: 1, waitRate: 0 }, value: 1, rate: 0 };
      stepLight(light, SLICE);
      expect(light.state).toEqual({ phase: "falling" });
    });

    it("keeps settling on full while it lingers", () => {
      // Let go the slice it arrives, still ringing: it goes on as a held light does.
      const light = pressedFor(TO_FULL);
      const held = pressedFor(TO_FULL);
      lightRelease(light);
      for (let i = 0; i < TO_FULL - 1; i += 1) {
        stepLight(light, SLICE);
        stepLight(held, SLICE);
        expect(light.value).toBe(held.value);
        expect(light.rate).toBe(held.rate);
      }
      expect(light.value).not.toBe(pressedFor(TO_FULL).value);
    });
  });

  describe("falling", () => {
    it("fades on the ported spring until it is under 0.001, and is then gone", () => {
      const light: PressLight = { state: { phase: "falling" }, value: 1, rate: 0 };
      const twin = rateTrace(1, 0, 0, LIGHT_FALL, 200);
      const last = twin.findIndex((at) => at.value <= 0.001);
      expect(last).toBe(85);
      for (let i = 0; i < last; i += 1) {
        stepLight(light, SLICE);
        expect(light.value).toBeCloseTo(twin[i]!.value, 12);
        expect(light.rate).toBeCloseTo(twin[i]!.rate, 10);
        expect(light.value).toBeGreaterThan(0.001);
        expect(light.state).toEqual({ phase: "falling" });
        expect(lightMoving(light)).toBe(true);
        expect(lightPressed(light)).toBe(false);
      }
      stepLight(light, SLICE);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
      expect(lightMoving(light)).toBe(false);
    });

    it("never dips below dark: the fall does not ring", () => {
      const light: PressLight = { state: { phase: "falling" }, value: 1, rate: 0 };
      let previous = 1;
      for (let i = 0; i < 240; i += 1) {
        stepLight(light, SLICE);
        expect(light.value).toBeGreaterThanOrEqual(0);
        expect(light.value).toBeLessThanOrEqual(previous);
        previous = light.value;
      }
      expect(light.value).toBe(0);
    });

    it("moves for as long as any light is left, in whatever phase it is not held", () => {
      for (const phase of ["idle", "finishing", "falling"] as const) {
        expect(lightMoving({ state: { phase }, value: 0.0001, rate: 0 })).toBe(true);
        expect(lightMoving({ state: { phase }, value: 0, rate: 0 })).toBe(false);
        expect(lightMoving({ state: { phase }, value: 0, rate: 3 })).toBe(false);
      }
    });

    it("a release does nothing more to it", () => {
      const light: PressLight = { state: { phase: "falling" }, value: 0.4, rate: -1 };
      const state = light.state;
      lightRelease(light);
      expect(light.state).toBe(state);
    });
  });

  describe("released while rising (a tap)", () => {
    it("finishes rising, as a held light would, then falls without lingering", () => {
      const light = pressedFor(4);
      const held = pressedFor(4);
      expect(light.value).toBeCloseTo(0.4667, 4);
      lightRelease(light);
      expect(light.state).toEqual({ phase: "finishing" });
      expect(lightPressed(light)).toBe(false);
      expect(lightMoving(light)).toBe(true);
      for (let i = 4; i < TO_FULL - 1; i += 1) {
        stepLight(light, SLICE);
        stepLight(held, SLICE);
        expect(light.value).toBe(held.value);
        expect(light.state).toEqual({ phase: "finishing" });
      }
      stepLight(light, SLICE);
      expect(light.value).toBeGreaterThanOrEqual(1);
      expect(light.state).toEqual({ phase: "falling" });
      stepLight(light, 2);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
    });

    it("released before it has risen at all, has nothing to finish", () => {
      const light = createPressLight();
      lightPress(light);
      lightRelease(light);
      expect(light.state).toEqual({ phase: "finishing" });
      expect(lightMoving(light)).toBe(false);
      stepLight(light, SLICE);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
      stepLight(light, 1);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
    });

    it("a second release does nothing more", () => {
      const light = pressedFor(4);
      lightRelease(light);
      const state = light.state;
      lightRelease(light);
      expect(light.state).toBe(state);
    });
  });

  describe("pressed again", () => {
    it("while it lingers: it is held again, and a release lingers afresh", () => {
      const light = pressedFor(240);
      lightRelease(light);
      for (let i = 0; i < 10; i += 1) stepLight(light, SLICE);
      lightPress(light);
      expect(light.state).toEqual({ phase: "rising" });
      expect(lightPressed(light)).toBe(true);
      const state = light.state;
      lightRelease(light);
      // (Just under full after settling, it is still "rising": it finishes, then falls.)
      expect(light.state).not.toBe(state);
      expect(lightPressed(light)).toBe(false);
    });

    it("while it falls: rises again from where it is, carrying its speed", () => {
      const light: PressLight = { state: { phase: "falling" }, value: 1, rate: 0 };
      for (let i = 0; i < 15; i += 1) stepLight(light, SLICE);
      const { value, rate } = light;
      expect(value).toBeGreaterThan(0.3);
      expect(value).toBeLessThan(0.6);
      expect(rate).toBeLessThan(0);
      lightPress(light);
      expect(light).toEqual({ state: { phase: "rising" }, value, rate });
      const twin = rateTrace(value, rate, 1, LIGHT_RISE, 12);
      for (const at of twin) {
        stepLight(light, SLICE);
        expect(light.value).toBeCloseTo(at.value, 12);
      }
      stepLight(light, 1);
      expect(light.state).toEqual({ phase: "full" });
      expect(light.value).toBeCloseTo(1, 6);
    });

    it("and let go at once while it falls: finishes rising all the same, then fades out", () => {
      const light: PressLight = { state: { phase: "falling" }, value: 1, rate: 0 };
      for (let i = 0; i < 15; i += 1) stepLight(light, SLICE);
      lightPress(light);
      lightRelease(light);
      // Still on its way down as it is let go: that is not a light with nothing to finish.
      expect(light.rate).toBeLessThan(0);
      expect(light.state).toEqual({ phase: "finishing" });
      const twin = rateTrace(light.value, light.rate, 1, LIGHT_RISE, 12);
      for (const at of twin) {
        stepLight(light, SLICE);
        expect(light.value).toBeCloseTo(at.value, 12);
        expect(light.state).toEqual({ phase: "finishing" });
      }
      expect(light.value).toBeGreaterThan(0.9);
      stepLight(light, 2);
      expect(light).toEqual({ state: { phase: "idle" }, value: 0, rate: 0 });
    });

    it("while it finishes a tap: it is simply held", () => {
      const light = pressedFor(4);
      lightRelease(light);
      stepLight(light, SLICE);
      lightPress(light);
      expect(light.state).toEqual({ phase: "rising" });
      stepLight(light, 1);
      expect(light.state).toEqual({ phase: "full" });
      expect(lightPressed(light)).toBe(true);
    });
  });

  describe("stepLight", () => {
    it("cuts a frame into slices of 1/120 s: one frame at 60 Hz is two at 120", () => {
      const slow = createPressLight();
      const fast = createPressLight();
      lightPress(slow);
      lightPress(fast);
      for (let i = 0; i < 30; i += 1) {
        stepLight(slow, 1 / 60);
        stepLight(fast, 1 / 120);
        stepLight(fast, 1 / 120);
        expect(slow.value).toBe(fast.value);
        expect(slow.rate).toBe(fast.rate);
        expect(slow.state).toEqual(fast.state);
      }
    });

    it("steps what is left of a frame after the whole slices as a shorter one", () => {
      const light = createPressLight();
      lightPress(light);
      stepLight(light, 0.0125);
      const whole = stepRate(0, 0, 1, LIGHT_RISE, 1 / 120);
      const part = stepRate(whole.value, whole.rate, 1, LIGHT_RISE, 0.0125 - 1 / 120);
      expect(light.value).toBeCloseTo(part.value, 12);
      expect(light.rate).toBeCloseTo(part.rate, 10);
    });

    it("steps a frame shorter than a slice as it is", () => {
      const light = createPressLight();
      lightPress(light);
      stepLight(light, 0.003);
      expect(light.value).toBeCloseTo(stepRate(0, 0, 1, LIGHT_RISE, 0.003).value, 14);
    });

    it("reads the same at any frame rate whose frames are whole slices", () => {
      /** Pressed for half a second, then let go: the light every 12th of a second. */
      const at = (hz: number): number[] => {
        const light = createPressLight();
        lightPress(light);
        const samples: number[] = [];
        for (let i = 1; i <= hz; i += 1) {
          stepLight(light, 1 / hz);
          if (i % (hz / 12) === 0) samples.push(light.value);
          if (i === hz / 2) lightRelease(light);
        }
        return samples;
      };
      const reference = at(120);
      expect(reference).toHaveLength(12);
      expect(Math.max(...reference)).toBeGreaterThan(1);
      expect(reference[9]!).toBeGreaterThan(0.05);
      expect(reference[9]!).toBeLessThan(0.5);
      for (const hz of [24, 60]) {
        at(hz).forEach((value, index) => expect(value).toBeCloseTo(reference[index]!, 12));
      }
    });

    it("a frame of no time, or of time running backwards, changes nothing", () => {
      // Pressed again at full: "rising" at 1, and the next slice would call it full.
      const light = pressedFor(TO_FULL);
      lightPress(light);
      const before = { state: light.state, value: light.value, rate: light.rate };
      stepLight(light, 0);
      stepLight(light, -1);
      stepLight(light, Number.NaN);
      expect(light).toEqual(before);
      expect(light.state).toBe(before.state);
    });
  });
});

describe("the pull", () => {
  const RECT: SurfacePressRect = { x: 10, y: 20, width: 90, height: 70 };

  /** A pull whose axes sit at (x, y), at rest. */
  function pulled(x: number, y: number): Pull {
    const pull = createPull();
    springSet(pull.x, x);
    springSet(pull.y, y);
    return pull;
  }

  describe("rubberBandPull", () => {
    it("a point inside, or on an edge, does not pull", () => {
      expect(rubberBandPull({ x: 50, y: 50 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
      expect(rubberBandPull({ x: 10, y: 20 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
      expect(rubberBandPull({ x: 100, y: 90 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
      expect(rubberBandPull({ x: 99, y: 89 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
      expect(rubberBandPull({ x: 11, y: 21 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
    });

    it("a point past an edge pulls by its distance from that edge, through the rubber band", () => {
      const right = rubberBandPull({ x: 150, y: 50 }, RECT, 32, 0.12);
      expect(right.x).toBeCloseTo(band(50, 32), 12);
      expect(right.y).toBe(0);
      const left = rubberBandPull({ x: -40, y: 50 }, RECT, 32, 0.12);
      expect(left.x).toBeCloseTo(band(-50, 32), 12);
      expect(left.x).toBeLessThan(0);
      const below = rubberBandPull({ x: 50, y: 120 }, RECT, 32, 0.12);
      expect(below).toEqual({ x: 0, y: expect.closeTo(band(30, 32), 12) });
      const above = rubberBandPull({ x: 50, y: -10 }, RECT, 32, 0.12);
      expect(above).toEqual({ x: 0, y: expect.closeTo(band(-30, 32), 12) });
      // 50 px out against a 32 px limit: a little under 5.
      expect(right.x).toBeCloseTo(5.0526, 4);
    });

    it("measures each axis from its own edges, not the other's", () => {
      // RECT is 90 × 70 at (10, 20): its edges are at x = 10 and 100, y = 20 and 90.
      expect(rubberBandPull({ x: 50, y: 100 }, RECT, 32, 0.12).y).toBeCloseTo(band(10, 32), 12);
      expect(rubberBandPull({ x: 50, y: 15 }, RECT, 32, 0.12).y).toBeCloseTo(band(-5, 32), 12);
      expect(rubberBandPull({ x: 105, y: 50 }, RECT, 32, 0.12).x).toBeCloseTo(band(5, 32), 12);
      expect(rubberBandPull({ x: 5, y: 50 }, RECT, 32, 0.12).x).toBeCloseTo(band(-5, 32), 12);
      expect(rubberBandPull({ x: 15, y: 85 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
      expect(rubberBandPull({ x: 95, y: 25 }, RECT, 32, 0.12)).toEqual({ x: 0, y: 0 });
    });

    it("pulls on both axes at once, each from its own edge", () => {
      const corner = rubberBandPull({ x: 110, y: 0 }, RECT, 32, 0.12);
      expect(corner.x).toBeCloseTo(band(10, 32), 12);
      expect(corner.y).toBeCloseTo(band(-20, 32), 12);
    });

    it("takes the resistance and the limits it is given, the vertical limit apart", () => {
      const stiff = rubberBandPull({ x: 150, y: 120 }, RECT, 32, 0.55, 12);
      expect(stiff.x).toBeCloseTo((1 - 1 / ((50 * 0.55) / 32 + 1)) * 32, 12);
      expect(stiff.y).toBeCloseTo((1 - 1 / ((30 * 0.55) / 12 + 1)) * 12, 12);
      const same = rubberBandPull({ x: 150, y: 120 }, RECT, 32, 0.55);
      expect(same.y).toBeCloseTo((1 - 1 / ((30 * 0.55) / 32 + 1)) * 32, 12);
    });

    it("never reaches the limit, and does not pull at all against a limit of 0", () => {
      const far = rubberBandPull({ x: 1e7, y: -1e7 }, RECT, 32, 0.12, 12);
      expect(far.x).toBeLessThan(32);
      expect(far.x).toBeGreaterThan(31.99);
      expect(far.y).toBeGreaterThan(-12);
      expect(far.y).toBeLessThan(-11.99);
      expect(rubberBandPull({ x: 500, y: 500 }, RECT, 0, 0.12)).toEqual({ x: 0, y: 0 });
    });
  });

  describe("pullToward", () => {
    it("starts with nothing pulling", () => {
      const pull = createPull();
      expect(pull.x).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      expect(pull.y).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      expect(pull.x).not.toBe(pull.y);
      expect(pullMoving(pull)).toBe(false);
    });

    it("sends each axis towards the banded pull on the spring it is given", () => {
      const pull = createPull();
      pullToward(pull, { x: 150, y: 120 }, RECT, FOLLOW, 32, 12);
      expect(pull.x.target).toBeCloseTo(band(50, 32), 12);
      expect(pull.y.target).toBeCloseTo(band(30, 12), 12);
      expect(pull.x.params).toBe(FOLLOW);
      expect(pull.y.params).toBe(FOLLOW);
      expect(pull.x.active).toBe(true);
      expect(pull.y.active).toBe(true);
      // Not there yet: the springs carry it.
      expect(pull.x.value).toBe(0);
      expect(pullMoving(pull)).toBe(true);
    });

    it("the limit across is the limit along unless given, and that is 32 px unless given", () => {
      const pull = createPull();
      pullToward(pull, { x: 150, y: 120 }, RECT, FOLLOW, 20);
      expect(pull.x.target).toBeCloseTo(band(50, 20), 12);
      expect(pull.y.target).toBeCloseTo(band(30, 20), 12);
      pullToward(pull, { x: 150, y: 120 }, RECT, FOLLOW);
      expect(pull.x.target).toBeCloseTo(band(50, 32), 12);
      expect(pull.y.target).toBeCloseTo(band(30, 32), 12);
    });

    it("leaves alone an axis that is at rest where it should be", () => {
      const pull = createPull();
      pullToward(pull, { x: 50, y: 120 }, RECT, FOLLOW, 32);
      expect(pull.x).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      expect(pull.y.active).toBe(true);
      // Whatever the other axis is doing.
      pullToward(pull, { x: 50, y: 120 }, RECT, FOLLOW, 32);
      expect(pull.x).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      const other = createPull();
      pullToward(other, { x: 150, y: 50 }, RECT, FOLLOW, 32);
      expect(other.y).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      expect(other.x.active).toBe(true);
      pullToward(other, { x: 150, y: 50 }, RECT, FOLLOW, 32);
      expect(other.y).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
      expect(pullMoving(pull)).toBe(true);
      expect(pullMoving(other)).toBe(true);
    });

    it("hands an axis still on its way to the new spring, even towards the same place", () => {
      const pull = createPull();
      pullToward(pull, { x: 150, y: 120 }, RECT, SETTLE, 32);
      pullToward(pull, { x: 150, y: 120 }, RECT, FOLLOW, 32);
      expect(pull.x.params).toBe(FOLLOW);
      expect(pull.y.params).toBe(FOLLOW);
    });

    it("pulls back to nothing when the point comes inside", () => {
      const pull = pulled(5, -3);
      pullToward(pull, { x: 50, y: 50 }, RECT, FOLLOW, 32);
      expect(pull.x).toMatchObject({ value: 5, target: 0, active: true, params: FOLLOW });
      expect(pull.y).toMatchObject({ value: -3, target: 0, active: true, params: FOLLOW });
    });
  });

  describe("pullRelease", () => {
    it("sends both axes home on the spring it is given, from where they are", () => {
      const pull = pulled(5, -3);
      pullRelease(pull, SETTLE);
      expect(pull.x).toEqual({ value: 5, velocity: 0, target: 0, params: SETTLE, active: true });
      expect(pull.y).toEqual({ value: -3, velocity: 0, target: 0, params: SETTLE, active: true });
    });
  });

  describe("stepPull", () => {
    it("steps both axes as springs", () => {
      const pull = createPull();
      pullToward(pull, { x: 150, y: 120 }, RECT, FOLLOW, 32, 12);
      const x = springTrace(0, pull.x.target, FOLLOW, 12);
      const y = springTrace(0, pull.y.target, FOLLOW, 12);
      for (let i = 0; i < 12; i += 1) {
        stepPull(pull, FRAME);
        expect(pull.x.value).toBeCloseTo(x[i]!, 12);
        expect(pull.y.value).toBeCloseTo(y[i]!, 12);
      }
      expect(pull.x.value).toBeGreaterThan(4);
      expect(pull.y.value).toBeGreaterThan(2);
    });

    /** An axis on its way home from `value` at `velocity`, stepped by no time at all. */
    function nudged(value: number, velocity: number): Pull {
      const pull = createPull();
      pull.x.value = value;
      pull.x.velocity = velocity;
      springTo(pull.x, 0, SETTLE);
      pull.y.value = value;
      pull.y.velocity = velocity;
      springTo(pull.y, 0, SETTLE);
      stepPull(pull, 0);
      return pull;
    }

    it("puts an axis on its target once it is under 0.005 px from it and slower than 0.1 px a second", () => {
      for (const [value, velocity] of [
        [0.004, 0],
        [-0.004, 0],
        [0.004, 0.09],
        [0.004, -0.09],
        [0.0049, 0.099],
      ] as const) {
        const pull = nudged(value, velocity);
        expect(pull.x).toMatchObject({ value: 0, velocity: 0, active: false });
        expect(pull.y).toMatchObject({ value: 0, velocity: 0, active: false });
        expect(pullMoving(pull)).toBe(false);
      }
    });

    it("leaves it moving at 0.005 px, or at 0.1 px a second", () => {
      for (const [value, velocity] of [
        [0.005, 0],
        [-0.005, 0],
        [0.006, 0],
        [-0.006, 0],
        [0.004, 0.1],
        [0.004, -0.1],
        [0.004, 0.2],
        [0.004, -0.2],
        [10, 0],
      ] as const) {
        const pull = nudged(value, velocity);
        expect(pull.x).toMatchObject({ value, velocity, active: true });
        expect(pull.y).toMatchObject({ value, velocity, active: true });
        expect(pullMoving(pull)).toBe(true);
      }
    });

    it("stops well before a spring on its own would, a few thousandths of a pixel out", () => {
      const pull = pulled(17, 0);
      pullRelease(pull, SETTLE);
      const twin = createThumbSpring(17);
      springTo(twin, 0, SETTLE);
      let frames = 0;
      while (pullMoving(pull) && frames < 2400) {
        stepPull(pull, FRAME);
        stepSpring(twin, FRAME);
        frames += 1;
      }
      expect(pull.x.value).toBe(0);
      expect(twin.active).toBe(true);
      expect(Math.abs(twin.value)).toBeLessThan(0.005);
      expect(Math.abs(twin.value)).toBeGreaterThan(1e-4);
    });

    it("does not touch an axis that is not moving", () => {
      const pull = pulled(0.004, 0.004);
      stepPull(pull, FRAME);
      expect(pull.x.value).toBe(0.004);
      expect(pull.y.value).toBe(0.004);
    });

    it("is moving while either axis is", () => {
      const along = pulled(0, 0);
      springTo(along.x, 5, FOLLOW);
      expect(pullMoving(along)).toBe(true);
      const across = pulled(0, 0);
      springTo(across.y, 5, FOLLOW);
      expect(pullMoving(across)).toBe(true);
    });
  });

  describe("stretchedBox", () => {
    it("with no pull is the rect scaled about its centre, given by that centre", () => {
      expect(stretchedBox(RECT, pulled(0, 0), 1, 1)).toEqual({ x: 55, y: 55, width: 90, height: 70 });
      expect(stretchedBox(RECT, pulled(0, 0), 1.2, 0.5)).toEqual({ x: 55, y: 55, width: 108, height: 35 });
    });

    it("a pull along x lengthens it by the pull, carries it half the pull, and squeezes its height", () => {
      const box = stretchedBox(RECT, pulled(18, 0), 1, 1);
      expect(box.x).toBe(55 + 9);
      expect(box.y).toBe(55);
      expect(box.width).toBe(108);
      expect(box.height).toBeCloseTo(70 / (1 + (18 / 90) * 0.38), 12);
      expect(box.height).toBeCloseTo(65.0558, 4);
    });

    it("a pull along y does the same the other way round", () => {
      const box = stretchedBox(RECT, pulled(0, 14), 1, 1);
      expect(box.x).toBe(55);
      expect(box.y).toBe(55 + 7);
      expect(box.height).toBe(84);
      expect(box.width).toBeCloseTo(90 / (1 + (14 / 70) * 0.38), 12);
      expect(box.width).toBeCloseTo(83.6431, 4);
    });

    it("a pull the other way lengthens and squeezes as much, and carries it the other way", () => {
      const box = stretchedBox(RECT, pulled(-18, -14), 1, 1);
      const mirror = stretchedBox(RECT, pulled(18, 14), 1, 1);
      expect(box.width).toBe(mirror.width);
      expect(box.height).toBe(mirror.height);
      expect(box.x).toBe(55 - 9);
      expect(box.y).toBe(55 - 7);
      expect(mirror.width).toBeCloseTo((90 + 18) / (1 + (14 / 70) * 0.38), 12);
      expect(mirror.height).toBeCloseTo((70 + 14) / (1 + (18 / 90) * 0.38), 12);
    });

    it("adds the pull to the scaled size, then squeezes the sum", () => {
      const box = stretchedBox(RECT, pulled(18, 14), 1.2, 1.5);
      expect(box.width).toBeCloseTo((90 * 1.2 + 18) / (1 + (14 / 70) * 0.38), 12);
      expect(box.height).toBeCloseTo((70 * 1.5 + 14) / (1 + (18 / 90) * 0.38), 12);
    });

    it("travels with the pull by the drifts it is given, one for each axis", () => {
      const box = stretchedBox(RECT, pulled(10, 20), 1, 1, 1.1, 0.25);
      expect(box.x).toBeCloseTo(55 + 11, 12);
      expect(box.y).toBeCloseTo(55 + 5, 12);
      const along = stretchedBox(RECT, pulled(10, 20), 1, 1, 1.1);
      expect(along.x).toBeCloseTo(55 + 11, 12);
      expect(along.y).toBeCloseTo(55 + 10, 12);
    });

    it("a rect of no size squeezes to next to nothing rather than dividing by zero", () => {
      const box = stretchedBox({ x: 0, y: 0, width: 0, height: 0 }, pulled(3, 4), 1, 1);
      expect(box.width).toBeCloseTo(3 / (1 + (4 / 1e-6) * 0.38), 13);
      expect(box.height).toBeCloseTo(4 / (1 + (3 / 1e-6) * 0.38), 13);
      expect(box.width).toBeGreaterThan(1e-6);
      expect(box.height).toBeGreaterThan(1e-6);
    });
  });
});

describe("createGlassSurfacePressMachine", () => {
  describe("at rest", () => {
    it("is its own size, dark, with nothing moving", () => {
      const { step, machine } = harness();
      expect(step()).toEqual(REST);
      expect(machine.pressed).toBe(false);
    });

    it("has no size until it is given one", () => {
      const machine = createGlassSurfacePressMachine();
      expect(machine.advance(FRAME)).toEqual({ ...REST, body: { x: 0, y: 0, width: 0, height: 0 } });
    });

    it("stays there however long nothing happens", () => {
      const h = harness();
      h.run(2);
      for (const frame of h.frames) expect(frame).toEqual(REST);
    });

    it("ignores a pointer that moves with nothing pressed", () => {
      const h = harness();
      h.machine.move(RIGHT);
      expect(h.machine.advance(0)).toEqual(REST);
      expect(h.run(0.5)).toEqual(REST);
    });

    it("ignores a release with nothing pressed", () => {
      const h = harness();
      h.machine.release();
      expect(h.machine.advance(0)).toEqual(REST);
      expect(h.run(0.5)).toEqual(REST);
      expect(h.machine.pressed).toBe(false);
    });

    it("takes a new size at once", () => {
      const h = harness();
      h.machine.size(200, 44);
      expect(h.step()).toEqual({ ...REST, body: { x: 0, y: 0, width: 200, height: 44 } });
    });
  });

  describe("growing under a press", () => {
    it("is pressed from the press to the release", () => {
      const h = harness();
      h.machine.press();
      expect(h.machine.pressed).toBe(true);
      h.run(0.05);
      expect(h.machine.pressed).toBe(true);
      h.run(1);
      expect(h.machine.pressed).toBe(true);
      h.machine.release();
      expect(h.machine.pressed).toBe(false);
      h.run(1);
      expect(h.machine.pressed).toBe(false);
    });

    it("grows on the ported spring, ringing past its full size on the way", () => {
      const h = harness();
      h.machine.press();
      h.run(0.5);
      const twin = springTrace(0, 1, RISE, 60);
      h.frames.forEach((frame, index) => {
        expect(frame.lift).toBeCloseTo(twin[index]!, 12);
        expect(frame.scale).toBeCloseTo(1 + (16 / 90) * twin[index]!, 12);
        expect(frame.moving).toBe(true);
      });
      const highest = Math.max(...h.frames.map((frame) => frame.lift));
      expect(highest).toBeGreaterThan(1.12);
      expect(highest).toBeLessThan(1.15);
      expect(h.frames[0]!.lift).toBeCloseTo(0.0379, 4);
      expect(h.frames[3]!.lift).toBeCloseTo(0.4184, 4);
    });

    it("holds at 106 × 82.4 for the 90 × 70 control, grown about its centre, and comes to rest", () => {
      const h = harness();
      h.machine.press();
      expect(h.runToRest()).toBeCloseTo(0.525, 6);
      const held = last(h.frames);
      expect(held.lift).toBe(1);
      expect(held.scale).toBe(FULL);
      expect(held.pull).toEqual({ x: 0, y: 0 });
      expect(held.light).toBeCloseTo(1, 6);
      expect(held.moving).toBe(false);
      expectBody(held.body, { x: -8, y: (70 - 70 * FULL) / 2, width: 106, height: 70 * FULL });
      expect(held.body.height).toBeCloseTo(82.444, 3);
      // And stays.
      const later = h.run(1);
      expect(later.lift).toBe(1);
      expect(later.moving).toBe(false);
      expect(later.body).toEqual(held.body);
    });

    it("keeps its proportions all the way: both sides scale alike about the centre", () => {
      const h = harness();
      h.machine.press();
      h.run(0.6);
      for (const frame of h.frames) {
        expect(frame.body.width).toBeCloseTo(90 * frame.scale, 9);
        expect(frame.body.height).toBeCloseTo(70 * frame.scale, 9);
        expect(frame.body.x + frame.body.width / 2).toBeCloseTo(45, 9);
        expect(frame.body.y + frame.body.height / 2).toBeCloseTo(35, 9);
      }
    });

    it("a small button grows by 5.5 px across, a medium one in proportion, a long one by 16 px", () => {
      const small = harness(undefined, { width: 20, height: 40 }).hold();
      expect(small.scale).toBeCloseTo(1.275, 12);
      expect(small.body.width).toBeCloseTo(25.5, 9);
      expect(small.body.height).toBeCloseTo(51, 9);
      const medium = harness(undefined, { width: 60, height: 30 }).hold();
      expect(medium.scale).toBeCloseTo(FULL, 12);
      expect(medium.body.width).toBeCloseTo(60 + 32 / 3, 9);
      expect(medium.body.height).toBeCloseTo(30 + 16 / 3, 9);
      const long = harness(undefined, { width: 180, height: 44 }).hold();
      expect(long.scale).toBeCloseTo(1 + 16 / 180, 12);
      expect(long.body.width).toBeCloseTo(196, 9);
      expect(long.body.height).toBeCloseTo(44 + (44 * 16) / 180, 9);
    });

    it("follows a size that changes under the press", () => {
      const h = harness();
      h.hold();
      h.machine.size(180, 70);
      const frame = h.step();
      expect(frame.scale).toBeCloseTo(1 + 16 / 180, 12);
      expect(frame.body.width).toBeCloseTo(196, 9);
      expect(frame.moving).toBe(false);
    });

    it("takes the scale it is told instead, to grow more or to shrink", () => {
      const row = harness({ scale: 0.98 }).hold();
      expect(row.scale).toBeCloseTo(0.98, 12);
      expectBody(row.body, { x: 0.9, y: 0.7, width: 88.2, height: 68.6 });
      const more = harness({ scale: 1.5 }, { width: 400, height: 40 }).hold();
      expect(more.scale).toBeCloseTo(1.5, 12);
      expect(more.body.width).toBeCloseTo(600, 9);
      const none = harness({ scale: 1 });
      none.hold();
      for (const frame of none.frames) expect(frame.body).toEqual(REST.body);
      expect(none.frames[5]!.lift).toBeGreaterThan(0.5);
    });

    it("takes a scale of 0 at its word", () => {
      const gone = harness({ scale: 0 }).hold();
      expect(gone.scale).toBe(0);
      expect(gone.body.width).toBe(0);
    });

    it("a second press while held changes nothing that shows", () => {
      const h = harness();
      const held = h.hold();
      h.machine.press();
      expect(h.machine.pressed).toBe(true);
      const again = h.run(0.5);
      expect(again.scale).toBe(held.scale);
      expect(again.body).toEqual(held.body);
      expect(again.light).toBeCloseTo(1, 6);
      expect(again.moving).toBe(false);
    });
  });

  describe("letting go", () => {
    it("falls back on the ported spring, dipping under its own size, and comes to rest exactly", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      const start = h.frames.length;
      h.run(1.5);
      const fall = h.frames.slice(start);
      const twin = springTrace(1, 0, FALL, 60);
      for (let i = 0; i < 60; i += 1) {
        expect(fall[i]!.lift).toBeCloseTo(twin[i]!, 12);
        expect(fall[i]!.scale).toBeCloseTo(1 + (16 / 90) * twin[i]!, 12);
        expect(fall[i]!.moving).toBe(true);
      }
      const lowest = Math.min(...fall.map((frame) => frame.scale));
      expect(lowest).toBeLessThan(0.97);
      expect(lowest).toBeGreaterThan(0.955);
      expect(last(fall)).toEqual(REST);
    });

    it("starts falling the moment it is let go", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      expect(h.step().lift).toBeCloseTo(springTrace(1, 0, FALL, 1)[0]!, 12);
      expect(last(h.frames).lift).toBeLessThan(0.99);
    });

    it("a quick tap still shows the whole growth before it falls back", () => {
      const h = harness();
      h.machine.press();
      h.run(2 * FRAME);
      expect(last(h.frames).lift).toBeLessThan(0.2);
      h.machine.release();
      expect(h.machine.pressed).toBe(false);
      const start = h.frames.length;
      h.run(1.5);
      const after = h.frames.slice(start);
      // It goes on rising exactly as a held one does, up to its peak.
      const twin = springTrace(0, 1, RISE, 12);
      for (let i = 2; i < 9; i += 1) expect(after[i - 2]!.lift).toBeCloseTo(twin[i]!, 12);
      expect(twin[7]!).toBeLessThan(0.99);
      expect(twin[8]!).toBeGreaterThanOrEqual(0.99);
      // Then it turns round: the frame after it peaks, it is on the fall spring.
      expect(after[7]!.lift).toBeLessThan(twin[9]!);
      expect(Math.max(...after.map((frame) => frame.lift))).toBeGreaterThan(1);
      expect(last(after)).toEqual(REST);
    });

    it("a tap of no time at all still grows, though no light has gathered", () => {
      const h = harness();
      h.machine.press();
      h.machine.release();
      const first = h.machine.advance(0);
      expect(first).toEqual({ ...REST, moving: true });
      h.run(1.5);
      expect(Math.max(...h.frames.map((frame) => frame.lift))).toBeGreaterThan(1);
      expect(Math.max(...h.frames.map((frame) => frame.light))).toBe(0);
      expect(last(h.frames)).toEqual(REST);
    });

    it("let go once it has peaked, falls at once rather than waiting for a peak again", () => {
      // Pressed a second time while held (a key, say, under a held pointer), then let go.
      const h = harness();
      h.hold();
      h.machine.press();
      h.machine.release();
      expect(h.step().lift).toBeCloseTo(springTrace(1, 0, FALL, 1)[0]!, 12);
    });

    it("let go between frames just as it peaks, falls from the frame it peaked on", () => {
      const h = harness();
      h.machine.press();
      // Frame 9 is the first at or past 0.99.
      h.run(9 * FRAME);
      expect(h.frames[h.frames.length - 2]!.lift).toBeLessThan(0.99);
      expect(last(h.frames).lift).toBeGreaterThanOrEqual(0.99);
      const before = last(h.frames).lift;
      h.machine.release();
      const held = springTrace(0, 1, RISE, 10)[9]!;
      const next = h.step().lift;
      expect(next).toBeLessThan(held);
      expect(next).not.toBe(before);
    });

    it("comes to rest: nothing moves, and every number is exactly its resting one", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      h.run(0.5);
      h.machine.release();
      const seconds = h.runToRest();
      expect(seconds).toBeGreaterThan(0.8);
      expect(seconds).toBeLessThan(1.1);
      expect(last(h.frames)).toEqual(REST);
      expect(h.frames[h.frames.length - 2]!.moving).toBe(true);
      expect(h.run(1)).toEqual(REST);
    });
  });

  describe("the light", () => {
    it("gathers as the press light does, and holds at full", () => {
      const h = harness();
      h.machine.press();
      h.run(1);
      const twin = rateTrace(0, 0, 1, LIGHT_RISE, 120);
      h.frames.forEach((frame, index) => expect(frame.light).toBeCloseTo(twin[index]!.value, 12));
      expect(h.frames[0]!.light).toBeCloseTo(0.0846, 4);
      expect(Math.max(...h.frames.map((frame) => frame.light))).toBeLessThan(1.001);
      expect(last(h.frames).light).toBeCloseTo(1, 9);
    });

    it("lingers at full after a held press is let go, then fades to nothing", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      const start = h.frames.length;
      h.run(1.5);
      const after = h.frames.slice(start);
      for (let i = 0; i < 20; i += 1) expect(after[i]!.light).toBeCloseTo(1, 6);
      const fall = rateTrace(after[20]!.light, 0, 0, LIGHT_FALL, 40);
      for (let i = 0; i < 40; i += 1) expect(after[21 + i]!.light).toBeCloseTo(fall[i]!.value, 6);
      expect(after[21]!.light).toBeLessThan(1);
      expect(after[60]!.light).toBeLessThan(0.1);
      expect(last(after).light).toBe(0);
      // 21 slices of lingering, then 86 of falling.
      expect(after.findIndex((frame) => frame.light === 0)).toBe(106);
    });

    it("a tap's light finishes rising before it fades, so it shows at all", () => {
      const h = harness();
      h.machine.press();
      h.run(4 * FRAME);
      h.machine.release();
      h.run(1.5);
      const lights = h.frames.map((frame) => frame.light);
      expect(Math.max(...lights)).toBeGreaterThanOrEqual(1);
      expect(lights.indexOf(Math.max(...lights))).toBe(20);
      expect(lights[21]!).toBeLessThan(lights[20]!);
      expect(last(lights)).toBe(0);
    });

    it("keeps the machine moving while it lingers, though nothing else is", () => {
      const h = harness({ scale: 1 });
      h.hold();
      h.machine.release();
      // The growth is over within a second; the light alone still has 175 ms to linger.
      const first = h.step();
      expect(first.light).toBeCloseTo(1, 6);
      expect(first.moving).toBe(true);
    });
  });

  describe("pulled by the pointer", () => {
    it("is not pulled by a pointer inside it", () => {
      const h = harness();
      const held = h.hold();
      for (const point of [INSIDE, { x: 0, y: 0 }, { x: 90, y: 70 }, { x: 1, y: 69 }]) {
        h.machine.move(point);
        expect(h.machine.advance(0)).toEqual(held);
      }
      expect(h.run(0.3)).toEqual(held);
    });

    it("follows a pointer past its edge through the rubber band, on the ported spring", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      const start = h.frames.length;
      const pulled = h.run(1);
      const target = band(310, 32);
      expect(target).toBeCloseTo(17.2023, 4);
      const twin = springTrace(0, target, FOLLOW, 20);
      for (let i = 0; i < 20; i += 1) {
        expect(h.frames[start + i]!.pull.x).toBeCloseTo(twin[i]!, 12);
        expect(h.frames[start + i]!.pull.y).toBe(0);
        expect(h.frames[start + i]!.moving).toBe(true);
      }
      expect(h.frames[start]!.pull.x).toBeCloseTo(0.9796, 4);
      // It overshoots a little, and settles on the banded pull exactly.
      const furthest = Math.max(...h.frames.map((frame) => frame.pull.x));
      expect(furthest).toBeGreaterThan(target + 0.1);
      expect(furthest).toBeLessThan(target + 0.3);
      expect(pulled.pull).toEqual({ x: target, y: 0 });
      expect(pulled.moving).toBe(false);
    });

    it("lengthens towards the pointer, travels with it and squeezes across", () => {
      const h = harness();
      const held = h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      const p = band(310, 32);
      expectBody(pulled.body, {
        x: 45 + p * 1.1 - (106 + p) / 2,
        y: 35 - (70 * FULL) / (1 + (p / 90) * 0.38) / 2,
        width: 106 + p,
        height: (70 * FULL) / (1 + (p / 90) * 0.38),
      });
      expect(pulled.body.width).toBeCloseTo(123.2023, 4);
      expect(pulled.body.height).toBeCloseTo(76.8618, 4);
      expect(pulled.body.x).toBeCloseTo(2.3214, 4);
      expect(pulled.body.height).toBeLessThan(held.body.height);
      // The growth itself is untouched by the pull.
      expect(pulled.scale).toBe(FULL);
      expect(pulled.lift).toBe(1);
    });

    it("pulls up and down as it does sideways, travelling as far", () => {
      const h = harness();
      h.hold();
      h.machine.move(BELOW);
      const pulled = h.run(1);
      // 70 px tall: the pull is limited to 0.45 of that, under the 32 px limit.
      const p = band(310, 31.5);
      expect(pulled.pull).toEqual({ x: 0, y: p });
      expectBody(pulled.body, bodyAt(SIZE, FULL, { x: 0, y: p }));
      expect(pulled.body.y + pulled.body.height / 2).toBeCloseTo(35 + p * 1.1, 9);
      expect(pulled.body.height).toBeCloseTo(70 * FULL + p, 9);
      expect(pulled.body.width).toBeLessThan(106);
    });

    it("is pulled both ways at once from a corner", () => {
      const h = harness();
      h.hold();
      h.machine.move({ x: -60, y: -80 });
      const pulled = h.run(1);
      expect(pulled.pull.x).toBeCloseTo(band(-60, 32), 12);
      expect(pulled.pull.y).toBeCloseTo(band(-80, 31.5), 12);
      expectBody(pulled.body, bodyAt(SIZE, FULL, pulled.pull));
      expect(pulled.body.x).toBeLessThan(-8);
      expect(pulled.body.y).toBeLessThan(-6.3);
    });

    it("every frame's body is its growth and its pull put together", () => {
      const h = harness();
      h.machine.press();
      h.run(0.05);
      h.machine.move({ x: 300, y: -200 });
      h.run(0.2);
      h.machine.release();
      h.run(0.5);
      expect(h.frames.some((frame) => frame.pull.x > 5 && frame.pull.y < -5)).toBe(true);
      for (const frame of h.frames) expectBody(frame.body, bodyAt(SIZE, frame.scale, frame.pull));
    });

    it("stays under 32 px however far the pointer goes", () => {
      const h = harness(undefined, { width: 400, height: 400 });
      h.hold();
      h.machine.move({ x: 1e7, y: -1e7 });
      const pulled = h.run(1);
      expect(pulled.pull.x).toBeCloseTo(band(1e7 - 400, 32), 9);
      expect(pulled.pull.x).toBeLessThan(32);
      expect(pulled.pull.x).toBeGreaterThan(31.99);
      expect(pulled.pull.y).toBeGreaterThan(-32);
      expect(pulled.pull.y).toBeLessThan(-31.99);
    });

    it("on a small surface, stays under 0.45 of its size on each axis", () => {
      const h = harness(undefined, { width: 40, height: 30 });
      h.hold();
      h.machine.move({ x: 240, y: 230 });
      const pulled = h.run(1);
      expect(pulled.pull.x).toBeCloseTo(band(200, 18), 12);
      expect(pulled.pull.y).toBeCloseTo(band(200, 13.5), 12);
      h.machine.move({ x: 1e7, y: 1e7 });
      const far = h.run(1);
      expect(far.pull.x).toBeLessThan(18);
      expect(far.pull.x).toBeGreaterThan(17.99);
      expect(far.pull.y).toBeLessThan(13.5);
      expect(far.pull.y).toBeGreaterThan(13.49);
    });

    it("takes the pull limit it is told: an action in a larger surface moves 4 px at most", () => {
      const h = harness({ pullLimit: SURFACE_PRESS.actionLimit });
      h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      expect(pulled.pull.x).toBeCloseTo(band(310, 4), 12);
      expect(pulled.pull.x).toBeCloseTo(3.6117, 4);
      h.machine.move({ x: 1e7, y: 1e7 });
      const far = h.run(1);
      expect(far.pull.x).toBeLessThan(4);
      expect(far.pull.x).toBeGreaterThan(3.99);
      expect(far.pull.y).toBeLessThan(4);
      expect(far.pull.y).toBeGreaterThan(3.99);
    });

    it("a pull limit of 0 keeps it in place", () => {
      const h = harness({ pullLimit: 0 });
      const held = h.hold();
      h.machine.move(RIGHT);
      expect(h.run(0.5)).toEqual(held);
    });

    it("cannot be pulled before it has a size", () => {
      const machine = createGlassSurfacePressMachine();
      machine.press();
      machine.move({ x: 500, y: 500 });
      const frame = machine.advance(0.1);
      expect(frame.pull).toEqual({ x: 0, y: 0 });
      expect(frame.body).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    });

    it("can be pulled while it is still growing", () => {
      const h = harness();
      h.machine.press();
      h.machine.move(RIGHT);
      const first = h.step();
      expect(first.pull.x).toBeCloseTo(springTrace(0, band(310, 32), FOLLOW, 1)[0]!, 12);
      expect(first.lift).toBeLessThan(0.1);
    });

    it("keeps following a pointer that keeps moving, and reverses without a jump", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      h.machine.move(LEFT);
      // Nothing has moved yet: only the target has.
      expect(h.machine.advance(0)).toEqual({ ...pulled, moving: true });
      const next = h.step();
      expect(next.pull.x).toBeLessThan(pulled.pull.x);
      expect(next.pull.x).toBeGreaterThan(pulled.pull.x - 2.5);
      const other = h.run(1);
      expect(other.pull.x).toBeCloseTo(-pulled.pull.x, 12);
      expect(other.body.x + other.body.width).toBeCloseTo(90 - pulled.body.x, 9);
      expect(other.body.width).toBeCloseTo(pulled.body.width, 9);
      expect(other.body.height).toBeCloseTo(pulled.body.height, 9);
    });

    it("eases back when the pointer comes inside again, still held", () => {
      const h = harness();
      const held = h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      h.machine.move(INSIDE);
      const start = h.frames.length;
      const back = h.run(1);
      const twin = springTrace(pulled.pull.x, 0, FOLLOW, 12);
      for (let i = 0; i < 12; i += 1) expect(h.frames[start + i]!.pull.x).toBeCloseTo(twin[i]!, 12);
      expect(back).toEqual(held);
      expect(h.machine.pressed).toBe(true);
    });

    it("let go, springs back past its place and settles on it, on the ported spring", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      h.machine.release();
      const start = h.frames.length;
      h.run(1.5);
      const after = h.frames.slice(start);
      const twin = springTrace(pulled.pull.x, 0, SETTLE, 60);
      for (let i = 0; i < 60; i += 1) expect(after[i]!.pull.x).toBeCloseTo(twin[i]!, 12);
      const rebound = Math.min(...after.map((frame) => frame.pull.x));
      expect(rebound).toBeLessThan(-1.2);
      expect(rebound).toBeGreaterThan(-1.7);
      expect(last(after)).toEqual(REST);
    });

    it("stops the pull a few thousandths of a pixel out, and puts it exactly home", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      h.run(1);
      h.machine.release();
      const start = h.frames.length;
      h.run(1.5);
      const after = h.frames.slice(start);
      const home = after.findIndex((frame) => frame.pull.x === 0);
      expect(home).toBeGreaterThan(60);
      expect(home).toBeLessThan(100);
      const before = Math.abs(after[home - 1]!.pull.x);
      expect(before).toBeGreaterThan(1e-4);
      expect(before).toBeLessThan(0.02);
      for (const frame of after.slice(home)) expect(frame.pull).toEqual({ x: 0, y: 0 });
    });

    it("moves only because of the pull while a held surface is dragged", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      expect(h.step().moving).toBe(true);
      expect(h.runToRest()).toBeCloseTo(27 * FRAME, 6);
      expect(last(h.frames).moving).toBe(false);
    });

    it("ignores the pointer once it is let go", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      h.machine.move(RIGHT);
      h.run(1.5);
      for (const frame of h.frames) expect(frame.pull).toEqual({ x: 0, y: 0 });
    });
  });

  describe("pressed again before it is back", () => {
    it("grows again from where it is, without a jump", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      const falling = h.run(0.1);
      expect(falling.lift).toBeLessThan(0.6);
      expect(falling.lift).toBeGreaterThan(0.05);
      h.machine.press();
      expect(h.machine.pressed).toBe(true);
      expect(h.machine.advance(0)).toEqual(falling);
      const next = h.step();
      expect(Math.abs(next.lift - falling.lift)).toBeLessThan(0.08);
      const again = h.run(1);
      expect(again.lift).toBe(1);
      expect(again.scale).toBe(FULL);
      expect(again.light).toBeCloseTo(1, 6);
      expect(again.moving).toBe(false);
      expect(Math.min(...h.frames.slice(-120).map((frame) => frame.lift))).toBeGreaterThan(
        falling.lift - 0.1,
      );
    });

    it("gathers its light again from what is left of it", () => {
      const h = harness();
      h.hold();
      h.machine.release();
      const fading = h.run(0.4);
      expect(fading.light).toBeGreaterThan(0.1);
      expect(fading.light).toBeLessThan(0.4);
      h.machine.press();
      const next = h.step();
      expect(next.light).toBeGreaterThan(fading.light);
      expect(next.light).toBeLessThan(fading.light + 0.08);
      const frames = h.frames.length;
      const again = h.run(1);
      expect(again.light).toBeCloseTo(1, 6);
      const lights = h.frames.slice(frames).map((frame) => frame.light);
      expect(lights[20]!).toBeGreaterThan(0.9);
    });

    it("lets the pull finish springing back, until the pointer moves again", () => {
      const h = harness();
      h.hold();
      h.machine.move(RIGHT);
      const pulled = h.run(1);
      h.machine.release();
      h.run(0.05);
      h.machine.press();
      const start = h.frames.length;
      h.run(0.2);
      const twin = springTrace(pulled.pull.x, 0, SETTLE, 30);
      for (let i = 0; i < 24; i += 1) expect(h.frames[start + i]!.pull.x).toBeCloseTo(twin[6 + i]!, 12);
      h.machine.move(RIGHT);
      const again = h.run(1);
      expect(again.pull.x).toBe(pulled.pull.x);
      expectBody(again.body, pulled.body);
      expect(again.moving).toBe(false);
    });

    it("a tap, then a press before its growth has peaked, simply holds", () => {
      const h = harness();
      h.machine.press();
      h.run(2 * FRAME);
      h.machine.release();
      h.run(2 * FRAME);
      h.machine.press();
      const held = h.run(1);
      expect(held.lift).toBe(1);
      expect(held.moving).toBe(false);
      // It never fell: the growth is the held one's all the way.
      const twin = springTrace(0, 1, RISE, 60);
      for (let i = 0; i < 60; i += 1) expect(h.frames[i]!.lift).toBeCloseTo(twin[i]!, 12);
    });
  });

  describe("cancelled", () => {
    it("a cancelled press is a released one: it goes back the same way, wherever the pointer is", () => {
      const letGo = harness();
      const cancelled = harness();
      for (const h of [letGo, cancelled]) {
        h.machine.press();
        h.run(0.1);
        h.machine.move(RIGHT);
        h.run(0.1);
      }
      letGo.machine.move(INSIDE);
      letGo.step();
      cancelled.step();
      // (One came back inside before it ended; the other ended outside.)
      letGo.machine.release();
      cancelled.machine.release();
      expect(letGo.run(1.5)).toEqual(REST);
      expect(cancelled.run(1.5)).toEqual(REST);
      expect(cancelled.machine.pressed).toBe(false);
    });

    it("a release that comes twice (the pointer up, then its capture lost) does nothing more", () => {
      const once = harness();
      const twice = harness();
      for (const h of [once, twice]) {
        h.hold();
        h.machine.move(RIGHT);
        h.run(0.5);
        h.machine.release();
        h.run(0.05);
      }
      twice.machine.release();
      for (let i = 0; i < 180; i += 1) expect(twice.step()).toEqual(once.step());
      expect(last(twice.frames)).toEqual(REST);
    });
  });

  describe("with reduced motion", () => {
    it("neither grows nor follows the pointer, but still lights up", () => {
      const h = harness({ reducedMotion: () => true });
      h.machine.press();
      expect(h.machine.pressed).toBe(true);
      h.machine.move({ x: -300, y: 200 });
      h.run(1);
      const twin = rateTrace(0, 0, 1, LIGHT_RISE, 120);
      h.frames.forEach((frame, index) => {
        expect(frame.body).toEqual(REST.body);
        expect(frame.scale).toBe(1);
        expect(frame.lift).toBe(0);
        expect(frame.pull).toEqual({ x: 0, y: 0 });
        expect(frame.light).toBeCloseTo(twin[index]!.value, 12);
      });
      expect(h.frames[0]!.moving).toBe(true);
      expect(last(h.frames).moving).toBe(false);
      expect(last(h.frames).light).toBeCloseTo(1, 6);
    });

    it("lets the light linger and fade when it is let go", () => {
      const h = harness({ reducedMotion: () => true });
      h.hold();
      h.machine.release();
      expect(h.machine.pressed).toBe(false);
      const first = h.step();
      expect(first.light).toBeCloseTo(1, 6);
      expect(first.moving).toBe(true);
      expect(h.run(1.5)).toEqual(REST);
    });

    it("clears both axes even mid-pull", () => {
      let reduced = false;
      const machine = createGlassSurfacePressMachine({ reducedMotion: () => reduced });
      machine.size(80, 40);
      const rest = machine.advance(0).body;
      machine.press();
      machine.move({ x: -300, y: 200 });
      const pulled = machine.advance(0.08);
      expect(pulled.body).not.toEqual(rest);
      expect(pulled.pull.x).toBeLessThan(-5);
      expect(pulled.pull.y).toBeGreaterThan(5);
      reduced = true;
      const cleared = machine.advance(0);
      expect(cleared.body).toEqual(rest);
      expect(cleared.pull).toEqual({ x: 0, y: 0 });
      expect(cleared.scale).toBe(1);
      expect(cleared.lift).toBe(0);
      machine.release();
      expect(machine.advance(0.1).body).toEqual(rest);
    });

    it("turned on mid-press, leaves only the light moving", () => {
      let reduced = false;
      const h = harness({ reducedMotion: () => reduced });
      h.machine.press();
      h.machine.move(RIGHT);
      h.run(0.05);
      reduced = true;
      h.run(1);
      expect(last(h.frames).moving).toBe(false);
      expect(last(h.frames).light).toBeCloseTo(1, 6);
      expect(last(h.frames).body).toEqual(REST.body);
    });

    it("turned on during a tap's rise, does not leave the growth waiting for a peak for ever", () => {
      let reduced = false;
      const h = harness({ reducedMotion: () => reduced });
      h.machine.press();
      h.run(2 * FRAME);
      h.machine.release();
      reduced = true;
      expect(h.run(2)).toEqual(REST);
    });

    it("turned off again while still held, stays as it is until the next press", () => {
      let reduced = true;
      const h = harness({ reducedMotion: () => reduced });
      h.hold();
      reduced = false;
      const held = h.run(0.5);
      expect(held.body).toEqual(REST.body);
      expect(held.moving).toBe(false);
      h.machine.release();
      expect(h.run(1.5)).toEqual(REST);
      const again = h.hold();
      expect(again.scale).toBe(FULL);
    });

    it("is asked when the press begins: one that began reduced does not grow, even turned off before a frame", () => {
      let reduced = true;
      const h = harness({ reducedMotion: () => reduced });
      h.machine.press();
      reduced = false;
      h.run(1);
      for (const frame of h.frames) {
        expect(frame.body).toEqual(REST.body);
        expect(frame.lift).toBe(0);
      }
      expect(last(h.frames).light).toBeCloseTo(1, 6);
      expect(last(h.frames).moving).toBe(false);
    });

    it("is asked: a machine told nothing moves as ever", () => {
      const h = harness({ reducedMotion: () => false });
      const plain = harness();
      h.hold();
      plain.hold();
      expect(h.frames).toEqual(plain.frames);
    });
  });

  describe("told not to deform", () => {
    it("grows and lights up as ever", () => {
      const h = harness({ deformation: () => false });
      const plain = harness();
      for (const each of [h, plain]) {
        each.hold();
        each.machine.release();
        each.run(1.5);
      }
      expect(h.frames).toEqual(plain.frames);
      expect(h.frames[130]!.scale).toBeLessThan(FULL);
    });

    it("does not follow the pointer: it keeps its shape and its place", () => {
      const h = harness({ deformation: () => false });
      const held = h.hold();
      h.machine.move(RIGHT);
      expect(h.machine.advance(0)).toEqual(held);
      h.machine.move({ x: -500, y: 900 });
      expect(h.run(0.5)).toEqual(held);
      expectBody(held.body, bodyAt(SIZE, FULL));
    });

    it("is asked each time the pointer moves: turned on again, the next move pulls", () => {
      let deforms = false;
      const h = harness({ deformation: () => deforms });
      const held = h.hold();
      h.machine.move(RIGHT);
      deforms = true;
      expect(h.run(0.5)).toEqual(held);
      h.machine.move(RIGHT);
      expect(h.run(1).pull.x).toBeCloseTo(band(310, 32), 12);
    });

    it("turned off in the middle of a pull, lets the pull spring back while still held", () => {
      for (const point of [RIGHT, BELOW]) {
        let deforms = true;
        const h = harness({ deformation: () => deforms });
        const held = h.hold();
        h.machine.move(point);
        const pulled = h.run(1);
        const axis = point === RIGHT ? "x" : "y";
        expect(pulled.pull[axis]).toBeGreaterThan(15);
        deforms = false;
        const start = h.frames.length;
        h.run(1.5);
        const twin = springTrace(pulled.pull[axis], 0, SETTLE, 60);
        for (let i = 0; i < 60; i += 1) expect(h.frames[start + i]!.pull[axis]).toBeCloseTo(twin[i]!, 12);
        expect(last(h.frames)).toEqual(held);
        expect(h.machine.pressed).toBe(true);
      }
    });

    it("does not stir a surface that is not pulled", () => {
      const h = harness({ deformation: () => false });
      expect(h.machine.advance(0)).toEqual(REST);
      const held = h.hold();
      expect(h.machine.advance(0)).toEqual(held);
      expect(held.moving).toBe(false);
    });

    it("says so whatever the lag option says", () => {
      const h = harness({ deformation: () => false, lag: () => false });
      const held = h.hold();
      h.machine.move(RIGHT);
      expect(h.run(0.5)).toEqual(held);
    });
  });

  describe("told not to lag", () => {
    it("is where the pointer has it at once, with nothing trailing", () => {
      const h = harness({ lag: () => false });
      const held = h.hold();
      h.machine.move(RIGHT);
      const pulled = h.machine.advance(0);
      expect(pulled.pull).toEqual({ x: band(310, 32), y: 0 });
      expect(pulled.moving).toBe(false);
      expectBody(pulled.body, bodyAt(SIZE, FULL, pulled.pull));
      expect(h.step()).toEqual(pulled);
      h.machine.move({ x: 45, y: -100 });
      const up = h.machine.advance(0);
      expect(up.pull).toEqual({ x: 0, y: band(-100, 31.5) });
      expect(up.moving).toBe(false);
      h.machine.move(INSIDE);
      expect(h.machine.advance(0)).toEqual(held);
    });

    it("still stretches through the rubber band, under the same limits", () => {
      const h = harness({ lag: () => false, pullLimit: 4 });
      h.hold();
      h.machine.move({ x: 1e7, y: 1e7 });
      const far = h.machine.advance(0);
      expect(far.pull.x).toBeLessThan(4);
      expect(far.pull.x).toBeGreaterThan(3.99);
      expect(far.pull.y).toBeLessThan(4);
      expect(far.pull.y).toBeGreaterThan(3.99);
    });

    it("still grows on its springs", () => {
      const h = harness({ lag: () => false });
      const plain = harness();
      h.hold();
      plain.hold();
      expect(h.frames).toEqual(plain.frames);
    });

    it("let go, still springs back past its place", () => {
      const h = harness({ lag: () => false });
      h.hold();
      h.machine.move(RIGHT);
      h.step();
      h.machine.release();
      const start = h.frames.length;
      h.run(1.5);
      const twin = springTrace(band(310, 32), 0, SETTLE, 60);
      for (let i = 0; i < 60; i += 1) expect(h.frames[start + i]!.pull.x).toBeCloseTo(twin[i]!, 12);
      expect(Math.min(...h.frames.map((frame) => frame.pull.x))).toBeLessThan(-1.2);
      expect(last(h.frames)).toEqual(REST);
    });

    it("is asked each time the pointer moves", () => {
      let lags = true;
      const h = harness({ lag: () => lags });
      h.hold();
      h.machine.move(RIGHT);
      const trailing = h.step();
      expect(trailing.pull.x).toBeLessThan(2);
      expect(trailing.moving).toBe(true);
      lags = false;
      // Not until the pointer moves again.
      expect(h.step().pull.x).toBeLessThan(4);
      h.machine.move(RIGHT);
      expect(h.machine.advance(0).pull.x).toBe(band(310, 32));
      lags = true;
      h.machine.move(LEFT);
      const back = h.step();
      expect(back.pull.x).toBeGreaterThan(14);
      expect(back.moving).toBe(true);
    });
  });

  describe("advance", () => {
    it("a frame of no time moves nothing", () => {
      const h = harness();
      h.machine.press();
      h.machine.move(RIGHT);
      const frame = h.run(0.05);
      expect(h.machine.advance(0)).toEqual(frame);
      expect(h.machine.advance(0)).toEqual(frame);
    });

    it("a frame of no finite length, or of time running backwards, moves nothing either", () => {
      const h = harness();
      h.machine.press();
      h.machine.move(RIGHT);
      const frame = h.run(0.05);
      expect(h.machine.advance(Number.POSITIVE_INFINITY)).toEqual(frame);
      expect(h.machine.advance(Number.NaN)).toEqual(frame);
      expect(h.machine.advance(Number.NEGATIVE_INFINITY)).toEqual(frame);
      expect(h.machine.advance(-1)).toEqual(frame);
      // And it goes on from there as if they had not come.
      const twin = harness();
      twin.machine.press();
      twin.machine.move(RIGHT);
      twin.run(0.05);
      expect(h.step()).toEqual(twin.step());
    });

    it("one long frame lands where many short ones do", () => {
      const long = harness();
      long.machine.press();
      long.machine.move(RIGHT);
      const once = long.machine.advance(1);
      const short = harness();
      short.machine.press();
      short.machine.move(RIGHT);
      const many = short.run(1);
      expect(once.lift).toBe(1);
      expect(once.scale).toBe(many.scale);
      expect(once.pull).toEqual(many.pull);
      expect(once.light).toBeCloseTo(many.light, 9);
      expect(once.moving).toBe(false);
      expectBody(once.body, many.body);
    });
  });
});

describe("the press machine's clock", () => {
  /**
   * A press held, pulled to a corner, let go and left to settle, at `hz`
   * frames a second: the frames on every 30th of a second.
   */
  function play(hz: number): GlassSurfacePressFrame[] {
    const machine = createGlassSurfacePressMachine();
    machine.size(90, 70);
    const samples: GlassSurfacePressFrame[] = [];
    const run = (seconds: number): void => {
      for (let i = 1; i <= Math.round(seconds * hz); i += 1) {
        const frame = machine.advance(1 / hz);
        if (i % (hz / 30) === 0) samples.push(frame);
      }
    };
    machine.advance(1 / hz);
    machine.press();
    run(0.5);
    machine.move({ x: 400, y: -200 });
    run(0.5);
    machine.release();
    run(1.5);
    return samples;
  }

  it("grows, pulls, lights and settles the same at 30, 60 and 120 frames a second", () => {
    const reference = play(120);
    expect(reference).toHaveLength(75);
    // It does all of it on the way: this compares something.
    expect(Math.max(...reference.map((frame) => frame.scale))).toBeGreaterThan(1.19);
    expect(Math.max(...reference.map((frame) => frame.pull.x))).toBeGreaterThan(17);
    expect(Math.min(...reference.map((frame) => frame.pull.y))).toBeLessThan(-13);
    expect(Math.max(...reference.map((frame) => frame.light))).toBeGreaterThan(1);
    for (const hz of [30, 60]) {
      const other = play(hz);
      expect(other).toHaveLength(reference.length);
      other.forEach((frame, index) => {
        const same = reference[index]!;
        expect(frame.lift).toBeCloseTo(same.lift, 9);
        expect(frame.scale).toBeCloseTo(same.scale, 9);
        expect(frame.light).toBeCloseTo(same.light, 9);
        expect(frame.pull.x).toBeCloseTo(same.pull.x, 9);
        expect(frame.pull.y).toBeCloseTo(same.pull.y, 9);
        expectBody(frame.body, same.body);
        expect(frame.moving).toBe(same.moving);
      });
      expect(last(other)).toEqual(REST);
    }
    expect(last(reference)).toEqual(REST);
  });

  it("grows and pulls the same at 240 frames a second too, where the light takes shorter slices", () => {
    const reference = play(120);
    const other = play(240);
    expect(other).toHaveLength(reference.length);
    other.forEach((frame, index) => {
      const same = reference[index]!;
      expect(frame.lift).toBeCloseTo(same.lift, 9);
      expect(frame.scale).toBeCloseTo(same.scale, 9);
      expect(frame.pull.x).toBeCloseTo(same.pull.x, 9);
      expect(frame.pull.y).toBeCloseTo(same.pull.y, 9);
      expectBody(frame.body, same.body);
    });
    // The light is stepped a frame at a time there, so it is near but not the same.
    expect(other[10]!.light).toBeCloseTo(reference[10]!.light, 2);
    expect(last(other)).toEqual(REST);
  });

  for (const hz of [60, 120]) {
    // The reference library's own case.
    it(`a flex control pulls, reverses and recoils at ${hz} Hz`, () => {
      const button = createGlassSurfacePressMachine();
      button.size(90, 70);
      const step = (): GlassSurfacePressFrame => button.advance(1 / hz);
      const settle = (): GlassSurfacePressFrame => {
        for (let i = 0; i < hz; i += 1) step();
        return step();
      };
      const rest = step();
      button.press();
      const held = settle();
      expect(held.body.width).toBeCloseTo(106);
      expect(held.body.height).toBeCloseTo(82.44, 1);
      button.move({ x: 400, y: 35 });
      const pulled = settle();
      expect(pulled.moving).toBe(false);
      expect(pulled.body.width).toBeGreaterThan(held.body.width + 10);
      expect(pulled.body.height).toBeLessThan(held.body.height);
      expect(pulled.body.x).toBeGreaterThan(held.body.x);
      // A capsule stays one: its corners are scaled with the growth, then fitted to the squeezed body.
      expect(surfacePressRadius(pulled, 35)).toBe(pulled.body.height / 2);
      button.move({ x: -310, y: 35 });
      expect(button.advance(0)).toEqual({ ...pulled, moving: true });
      const other = settle();
      expect(other.body.x + other.body.width).toBeCloseTo(90 - pulled.body.x);
      button.release();
      let rebound = 0;
      for (let i = 0; i < hz / 2; i += 1) {
        const r = step().body;
        rebound = Math.max(rebound, r.x + r.width / 2 - 45);
      }
      expect(rebound).toBeGreaterThan(0.5);
      expect(settle()).toEqual(rest);
    });

    it(`a quick tap shows the whole growth and comes back to rest at ${hz} Hz`, () => {
      const machine = createGlassSurfacePressMachine();
      machine.size(90, 70);
      machine.press();
      machine.advance(1 / 30);
      machine.release();
      let highest = 0;
      let last = machine.advance(0);
      for (let i = 0; i < 2 * hz; i += 1) {
        last = machine.advance(1 / hz);
        highest = Math.max(highest, last.lift);
      }
      expect(highest).toBeGreaterThanOrEqual(0.99);
      expect(last).toEqual(REST);
    });
  }
});

describe("surfacePressRadius", () => {
  const frame = (scale: number, width: number, height: number) => ({
    scale,
    body: { x: 0, y: 0, width, height },
  });

  it("scales the corner with the growth, so the shape is kept", () => {
    expect(surfacePressRadius(frame(1, 90, 70), 12)).toBe(12);
    expect(surfacePressRadius(frame(1.5, 135, 105), 12)).toBe(18);
    expect(surfacePressRadius(frame(0.5, 45, 35), 12)).toBe(6);
  });

  it("gives a corner no more than half the body's shorter side", () => {
    expect(surfacePressRadius(frame(1, 90, 70), 999)).toBe(35);
    expect(surfacePressRadius(frame(1, 40, 70), 999)).toBe(20);
    expect(surfacePressRadius(frame(1.2, 90, 70), 30)).toBe(35);
    expect(surfacePressRadius(frame(1.1, 90, 70), 30)).toBeCloseTo(33, 12);
  });

  it("gives a square corner for a radius below zero", () => {
    expect(surfacePressRadius(frame(1.2, 90, 70), -4)).toBe(0);
    expect(surfacePressRadius(frame(1, 90, 70), 0)).toBe(0);
  });

  it("follows a held machine's frame", () => {
    const held = harness().hold();
    expect(surfacePressRadius(held, 12)).toBeCloseTo(12 * FULL, 12);
    expect(surfacePressRadius(held, 999)).toBeCloseTo((70 * FULL) / 2, 9);
  });
});
