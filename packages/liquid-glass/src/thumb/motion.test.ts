import { describe, expect, it } from "vitest";

import { glassThumbLook } from "./look";
import {
  SLIDER_THUMB,
  SWITCH_THUMB,
  THUMB_TUNED_HZ,
  createLift,
  glassThumbLensRect,
  liftMoving,
  liftPress,
  liftRelease,
  liftSnap,
  stepLift,
  type Lift,
  type LiftSprings,
} from "./motion";

const FRAME = 1 / 120;

/** Steps a lift frame by frame for `seconds`, and returns its value after every frame. */
function run(lift: Lift, springs: LiftSprings, seconds: number): number[] {
  const trace: number[] = [];
  for (let i = 0; i < Math.round(seconds / FRAME); i += 1) {
    stepLift(lift, FRAME, springs);
    trace.push(lift.value.value);
  }
  return trace;
}

/** Steps until the lift's phase changes; returns the seconds that took. */
function runUntilPhaseChanges(lift: Lift, springs: LiftSprings): number {
  const phase = lift.phase;
  let frames = 0;
  while (lift.phase === phase && frames < 2400) {
    stepLift(lift, FRAME, springs);
    frames += 1;
  }
  return frames * FRAME;
}

describe("the thumbs' tuning", () => {
  it("was tuned at 120 Hz", () => {
    expect(THUMB_TUNED_HZ).toBe(120);
  });

  it("the switch's numbers are the ported ones", () => {
    expect(SWITCH_THUMB).toEqual({
      travel: { dampingRatio: 0.84, response: 0.31 },
      follow: { dampingRatio: 0.82, response: 0.23 },
      pullLimit: 0.4,
      lift: {
        rise: { dampingRatio: 0.78, response: 0.16, clamp: true },
        fall: { dampingRatio: 0.87, response: 0.28, clamp: true },
        fallsIfPeakedOnRelease: true,
      },
      minLiftMs: 200,
      stretchMax: 0.075,
      stretchPerSpeed: 0.00055,
      stretchSpring: { dampingRatio: 0.48, response: 0.2 },
      dragCommit: 0.4,
      dragSlop: 3,
      colorSeconds: 0.4,
      colorCurve: [0.24, 0.6, 0.34, 1],
    });
  });

  it("the slider's numbers are the ported ones", () => {
    expect(SLIDER_THUMB).toEqual({
      lift: {
        rise: { dampingRatio: 0.8, response: 0.18 },
        fall: { dampingRatio: 1, response: 0.39 },
        fallsIfPeakedOnRelease: true,
      },
      follow: { dampingRatio: 1, response: 0.315 },
      edge: { dampingRatio: 0.78, response: 0.24 },
      pullLimit: 12,
      pullStretch: 0.2,
      trackSqueeze: 0.4,
      deform: {
        spring: { dampingRatio: 0.5, response: 0.415 },
        fastAt: 520,
        fastest: 0.1,
        jolt: 7.4,
        lag: 0.011,
        maxOffset: 4.5,
        narrowest: -0.135,
        widest: 0.13,
      },
    });
  });
});

describe("a lift", () => {
  const springs = SWITCH_THUMB.lift;

  it("starts at rest, down", () => {
    const lift = createLift();
    expect(lift.phase).toBe("resting");
    expect(lift.value).toEqual({ value: 0, velocity: 0, target: 0, params: null, active: false });
    expect(liftMoving(lift)).toBe(false);
    // Stepping a resting lift leaves it resting.
    stepLift(lift, 1, springs);
    expect(lift.phase).toBe("resting");
    expect(lift.value.value).toBe(0);
  });

  it("each lift is its own", () => {
    const first = createLift();
    const second = createLift();
    liftPress(first, springs);
    expect(second.phase).toBe("resting");
    expect(second.value.active).toBe(false);
  });

  it("rises on the rise spring when pressed, and peaks at 1", () => {
    const lift = createLift();
    liftPress(lift, springs);
    expect(lift.phase).toBe("rising");
    expect(lift.value).toMatchObject({ target: 1, params: springs.rise, active: true });
    expect(liftMoving(lift)).toBe(true);

    const trace = run(lift, springs, 0.05);
    expect(lift.phase).toBe("rising");
    expect(trace[trace.length - 1]).toBeGreaterThan(0.2);
    expect(trace[trace.length - 1]).toBeLessThan(0.99);
    for (let i = 1; i < trace.length; i += 1) expect(trace[i]).toBeGreaterThan(trace[i - 1]);

    run(lift, springs, 0.5);
    expect(lift.phase).toBe("peaked");
    // The switch's rise stops at the top instead of overshooting.
    expect(lift.value.value).toBe(1);
    expect(liftMoving(lift)).toBe(false);
  });

  it("counts as peaked from 0.99, while the spring still finishes", () => {
    const lift = createLift();
    liftPress(lift, SLIDER_THUMB.lift);
    lift.value.value = 0.989;
    lift.value.velocity = 0;
    stepLift(lift, 1e-6, SLIDER_THUMB.lift);
    expect(lift.phase).toBe("rising");

    lift.value.value = 0.9905;
    stepLift(lift, 1e-6, SLIDER_THUMB.lift);
    expect(lift.phase).toBe("peaked");
    expect(lift.value.active).toBe(true);
    expect(liftMoving(lift)).toBe(true);
  });

  it("stays peaked for as long as it is held", () => {
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 5);
    expect(lift.phase).toBe("peaked");
    expect(lift.value.value).toBe(1);
  });

  it("falls on the fall spring when released at its peak, and comes to rest", () => {
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 1);

    liftRelease(lift, springs);
    expect(lift.phase).toBe("falling");
    expect(lift.value).toMatchObject({ target: 0, params: springs.fall, active: true, value: 1 });
    expect(liftMoving(lift)).toBe(true);

    const trace = run(lift, springs, 0.1);
    expect(lift.phase).toBe("falling");
    for (let i = 1; i < trace.length; i += 1) expect(trace[i]).toBeLessThan(trace[i - 1]);

    run(lift, springs, 2);
    expect(lift.phase).toBe("resting");
    expect(lift.value.value).toBe(0);
    expect(liftMoving(lift)).toBe(false);
  });

  it("released during the rise, waits for the peak and then falls: a quick tap shows the whole lift", () => {
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 0.03);
    const atRelease = lift.value.value;
    expect(atRelease).toBeLessThan(0.5);

    liftRelease(lift, springs);
    expect(lift.phase).toBe("waiting");
    // Still on its way up, on the rise spring.
    expect(lift.value).toMatchObject({ target: 1, params: springs.rise, active: true });
    expect(liftMoving(lift)).toBe(true);

    stepLift(lift, FRAME, springs);
    expect(lift.phase).toBe("waiting");
    expect(lift.value.value).toBeGreaterThan(atRelease);

    const waited = runUntilPhaseChanges(lift, springs);
    expect(lift.phase).toBe("falling");
    expect(waited).toBeLessThan(0.2);
    // It turned around at the top.
    expect(lift.value.value).toBeGreaterThanOrEqual(0.99);
    expect(lift.value).toMatchObject({ target: 0, params: springs.fall, active: true });

    run(lift, springs, 2);
    expect(lift.phase).toBe("resting");
    expect(lift.value.value).toBe(0);
    expect(liftMoving(lift)).toBe(false);
  });

  it("counts as moving while it waits, even if its spring is not", () => {
    const lift = createLift();
    liftPress(lift, springs);
    liftRelease(lift, springs);
    lift.value.active = false;
    expect(lift.phase).toBe("waiting");
    expect(liftMoving(lift)).toBe(true);
    lift.phase = "peaked";
    expect(liftMoving(lift)).toBe(false);
  });

  it("released again while it waits, keeps waiting", () => {
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 0.02);
    liftRelease(lift, springs);
    liftRelease(lift, springs);
    expect(lift.phase).toBe("waiting");
    expect(lift.value.target).toBe(1);
  });

  it("pressed again while it falls, rises from where it is", () => {
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 1);
    liftRelease(lift, springs);
    run(lift, springs, 0.08);
    const at = lift.value.value;
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(1);

    liftPress(lift, springs);

    expect(lift.phase).toBe("rising");
    expect(lift.value.value).toBe(at);
    run(lift, springs, 1);
    expect(lift.phase).toBe("peaked");
  });

  describe("released in the frame it reaches the top, before a step has seen the peak", () => {
    const nearTop = (fallsIfPeakedOnRelease: boolean) => {
      const lift = createLift();
      const tuned = { ...SLIDER_THUMB.lift, fallsIfPeakedOnRelease };
      liftPress(lift, tuned);
      lift.value.value = 0.995;
      expect(lift.phase).toBe("rising");
      liftRelease(lift, tuned);
      return lift;
    };

    it("falls at once when a lift that has peaked may", () => {
      const lift = nearTop(true);
      expect(lift.phase).toBe("falling");
      expect(lift.value.target).toBe(0);
    });

    it("waits when the lift is to finish rising first", () => {
      const lift = nearTop(false);
      expect(lift.phase).toBe("waiting");
      expect(lift.value.target).toBe(1);
    });

    it("exactly 0.99 is the peak", () => {
      const lift = createLift();
      liftPress(lift, SLIDER_THUMB.lift);
      lift.value.value = 0.99;
      liftRelease(lift, SLIDER_THUMB.lift);
      expect(lift.phase).toBe("falling");

      const below = createLift();
      liftPress(below, SLIDER_THUMB.lift);
      below.value.value = 0.9899;
      liftRelease(below, SLIDER_THUMB.lift);
      expect(below.phase).toBe("waiting");
    });
  });

  it("a lift that finishes rising first still falls once it has peaked", () => {
    const tuned = { ...SWITCH_THUMB.lift, fallsIfPeakedOnRelease: false };
    const lift = createLift();
    liftPress(lift, tuned);
    run(lift, tuned, 1);
    expect(lift.phase).toBe("peaked");
    liftRelease(lift, tuned);
    expect(lift.phase).toBe("falling");
  });

  it("released while resting, is at rest again a step later", () => {
    const lift = createLift();
    liftRelease(lift, springs);
    expect(lift.phase).toBe("falling");
    stepLift(lift, FRAME, springs);
    expect(lift.phase).toBe("resting");
    expect(lift.value.value).toBe(0);
    expect(liftMoving(lift)).toBe(false);
  });

  it("the slider's lift bounces a little past the top and settles on it", () => {
    const lift = createLift();
    liftPress(lift, SLIDER_THUMB.lift);
    const trace = run(lift, SLIDER_THUMB.lift, 2);
    expect(Math.max(...trace)).toBeGreaterThan(1);
    expect(Math.max(...trace)).toBeLessThan(1.05);
    expect(lift.value.value).toBe(1);
    expect(lift.phase).toBe("peaked");
    expect(liftMoving(lift)).toBe(false);
  });

  it("a step of no time moves nothing but still notices the peak", () => {
    const lift = createLift();
    liftPress(lift, springs);
    stepLift(lift, 0, springs);
    expect(lift.value.value).toBe(0);
    expect(lift.phase).toBe("rising");
    lift.value.value = 1;
    stepLift(lift, 0, springs);
    expect(lift.phase).toBe("peaked");
  });
});

describe("liftSnap", () => {
  it("puts a pressed lift fully up, at once", () => {
    const lift = createLift();
    liftSnap(lift, true);
    expect(lift.phase).toBe("peaked");
    expect(lift.value).toMatchObject({ value: 1, target: 1, velocity: 0, active: false });
    expect(liftMoving(lift)).toBe(false);
  });

  it("puts a released lift fully down, whatever it was doing", () => {
    const springs = SWITCH_THUMB.lift;
    const lift = createLift();
    liftPress(lift, springs);
    run(lift, springs, 0.03);
    liftRelease(lift, springs);
    expect(lift.phase).toBe("waiting");

    liftSnap(lift, false);

    expect(lift.phase).toBe("resting");
    expect(lift.value).toMatchObject({ value: 0, target: 0, velocity: 0, active: false });
    expect(liftMoving(lift)).toBe(false);
    // And it stays there.
    run(lift, springs, 1);
    expect(lift.value.value).toBe(0);
    expect(lift.phase).toBe("resting");
  });
});

describe("glassThumbLensRect", () => {
  const toggle = glassThumbLook("switch");
  const slider = glassThumbLook("slider");
  const face = { width: 32, height: 20 };
  const knob = { width: 37, height: 24 };
  const close = (rect: { x: number; y: number; width: number; height: number }, expected: typeof rect) => {
    expect(rect.x).toBeCloseTo(expected.x, 10);
    expect(rect.y).toBeCloseTo(expected.y, 10);
    expect(rect.width).toBeCloseTo(expected.width, 10);
    expect(rect.height).toBeCloseTo(expected.height, 10);
  };

  it("is the thumb itself at rest", () => {
    expect(glassThumbLensRect(face, { progress: 0, stretch: 0 }, "switch", toggle)).toEqual({
      x: 0,
      y: 0,
      width: 32,
      height: 20,
    });
    expect(glassThumbLensRect(knob, { progress: 0, stretch: 0 }, "slider", slider)).toEqual({
      x: 0,
      y: 0,
      width: 37,
      height: 24,
    });
  });

  it("a lifted 32 x 20 switch face is a 50 x 33 lens, 9 px out at each end and 6.5 above and below", () => {
    close(glassThumbLensRect(face, { progress: 1, stretch: 0 }, "switch", toggle), {
      x: -9,
      y: -6.5,
      width: 50,
      height: 33,
    });
  });

  it("a lifted 37 x 24 slider thumb is a 58 x 38 lens", () => {
    close(glassThumbLensRect(knob, { progress: 1, stretch: 0 }, "slider", slider), {
      x: -10.5,
      y: -7,
      width: 58,
      height: 38,
    });
  });

  it("grows with the lift", () => {
    close(glassThumbLensRect(face, { progress: 0.5, stretch: 0 }, "switch", toggle), {
      x: -4.5,
      y: -3.25,
      width: 41,
      height: 26.5,
    });
    close(glassThumbLensRect(knob, { progress: 0.25, stretch: 0 }, "slider", slider), {
      x: -2.625,
      y: -1.75,
      width: 42.25,
      height: 27.5,
    });
  });

  it("a switch grows by shares of its short side both ways; a slider grows along by a share of its length", () => {
    const look = { growX: 0.5, growY: 0.25 };
    const size = { width: 40, height: 10 };
    // Switch: 0.5 * 10 at each end, 0.25 * 10 above and below.
    expect(glassThumbLensRect(size, { progress: 1, stretch: 0 }, "switch", look)).toEqual({
      x: -5,
      y: -2.5,
      width: 50,
      height: 15,
    });
    // Slider: 0.5 * 40 at each end.
    expect(glassThumbLensRect(size, { progress: 1, stretch: 0 }, "slider", look)).toEqual({
      x: -20,
      y: -2.5,
      width: 80,
      height: 15,
    });
  });

  it("a stretch lengthens it along the track and thins it across, about its centre, keeping its area", () => {
    const rect = glassThumbLensRect(face, { progress: 1, stretch: 0.1 }, "switch", toggle);
    close(rect, { x: 16 - 27.5, y: 10 - 15, width: 55, height: 30 });
    expect(rect.x + rect.width / 2).toBeCloseTo(16, 10);
    expect(rect.y + rect.height / 2).toBeCloseTo(10, 10);
    expect(rect.width * rect.height).toBeCloseTo(50 * 33, 9);
  });

  it("a negative stretch shortens and thickens it", () => {
    const rect = glassThumbLensRect(knob, { progress: 1, stretch: -0.1 }, "slider", slider);
    expect(rect.width).toBeCloseTo(58 * 0.9, 10);
    expect(rect.height).toBeCloseTo(38 / 0.9, 10);
    expect(rect.x + rect.width / 2).toBeCloseTo(18.5, 10);
    expect(rect.y + rect.height / 2).toBeCloseTo(12, 10);
    expect(rect.width * rect.height).toBeCloseTo(58 * 38, 9);
  });

  it("stretches a resting thumb too", () => {
    const rect = glassThumbLensRect(face, { progress: 0, stretch: 0.25 }, "switch", toggle);
    close(rect, { x: -4, y: 2, width: 40, height: 16 });
  });

  it("the lens offset shifts it along the track only", () => {
    const still = glassThumbLensRect(knob, { progress: 1, stretch: 0.05 }, "slider", slider);
    const ahead = glassThumbLensRect(knob, { progress: 1, stretch: 0.05, lensOffset: 3 }, "slider", slider);
    const behind = glassThumbLensRect(
      knob,
      { progress: 1, stretch: 0.05, lensOffset: -4.5 },
      "slider",
      slider,
    );
    expect(ahead.x).toBeCloseTo(still.x + 3, 10);
    expect(behind.x).toBeCloseTo(still.x - 4.5, 10);
    for (const rect of [ahead, behind]) {
      expect(rect.y).toBe(still.y);
      expect(rect.width).toBe(still.width);
      expect(rect.height).toBe(still.height);
    }
    // No offset is an offset of 0.
    expect(glassThumbLensRect(knob, { progress: 1, stretch: 0.05, lensOffset: 0 }, "slider", slider)).toEqual(
      still,
    );
  });

  it("does not change the size it is given", () => {
    const size = { width: 32, height: 20 };
    glassThumbLensRect(size, { progress: 1, stretch: 0.1, lensOffset: 2 }, "switch", toggle);
    expect(size).toEqual({ width: 32, height: 20 });
  });
});
