import { describe, expect, it } from "vitest";

import {
  createThumbSpring,
  springSet,
  springTo,
  stepSpring,
  type ThumbSpring,
  type ThumbSpringParams,
} from "../thumb/spring";
import * as surface from "./index";
import {
  DIALOG_MOTION,
  MENU_MOTION,
  createGlassDialogMotion,
  createGlassMenuMorph,
  panelContentBlur,
  type GlassDialogFrame,
  type GlassDialogMotion,
  type GlassMenuFrame,
  type GlassMenuMorph,
  type GlassPanelRect,
} from "./panel";

const FRAME = 1 / 120;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;
/** The last of `items`. */
const last = <T>(items: readonly T[]): T => items[items.length - 1]!;
/** `values` without the repeats that follow one another. */
const changes = (values: readonly number[]): number[] =>
  values.filter((value, index) => index === 0 || value !== values[index - 1]);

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

describe("panelContentBlur", () => {
  it("is the radius in whole px", () => {
    expect(panelContentBlur(3.2, 1)).toBe(3);
    expect(panelContentBlur(3.4, 0.5)).toBe(3);
    expect(panelContentBlur(2.5, 1)).toBe(3);
    expect(panelContentBlur(2.49, 1)).toBe(2);
    expect(panelContentBlur(1, 0.2)).toBe(1);
    expect(panelContentBlur(0.5, 1)).toBe(1);
    expect(panelContentBlur(7, 1)).toBe(7);
  });

  it("is none for a radius that rounds to nothing, and for one under nothing", () => {
    expect(panelContentBlur(0.49, 1)).toBe(0);
    expect(panelContentBlur(0, 1)).toBe(0);
    // Not a negative zero either: it is written into a style.
    expect(panelContentBlur(-0.4, 1)).toBe(0);
    expect(panelContentBlur(-3, 1)).toBe(0);
  });

  it("is none for content too faint to see: under a hundredth of it", () => {
    expect(panelContentBlur(3.2, 0)).toBe(0);
    expect(panelContentBlur(3.2, 0.0099)).toBe(0);
    expect(panelContentBlur(3.2, -1)).toBe(0);
    expect(panelContentBlur(3.2, 0.01)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// The dialog.

/** A dialog 400 by 300 px, with corners of 24 px. */
const W = 400;
const H = 300;
const R = 24;

// The reference's dialog (unzoid/liquid-glass, `react/dialog.tsx`), written out on springs of its
// own: the tests below hold the port to these numbers and formulas, not to its own table.
const SCALE_OPEN = { dampingRatio: 0.72, response: 0.34 };
const SCALE_CLOSE = { dampingRatio: 0.96, response: 0.19 };
const SHIFT_OPEN = { dampingRatio: 0.82, response: 0.32 };
const SHIFT_CLOSE = { dampingRatio: 0.96, response: 0.19 };
const ALPHA_OPEN = { dampingRatio: 1, response: 0.16 };
const ALPHA_CLOSE = { dampingRatio: 1, response: 0.135 };
const SCRIM_OPEN = { dampingRatio: 1, response: 0.22 };
const SCRIM_CLOSE = { dampingRatio: 1, response: 0.15 };

interface ReferenceDialog {
  scale: ThumbSpring;
  shift: ThumbSpring;
  alpha: ThumbSpring;
  scrim: ThumbSpring;
  opening: boolean;
}

/** `createDialogMotion`. */
const referenceDialog = (): ReferenceDialog => ({
  scale: createThumbSpring(0.88),
  shift: createThumbSpring(8),
  alpha: createThumbSpring(0),
  scrim: createThumbSpring(0),
  opening: false,
});

/** `aimDialogMotion`. */
function aimReferenceDialog(dialog: ReferenceDialog, opening: boolean, instant = false): void {
  dialog.opening = opening;
  springTo(dialog.scale, opening ? 1 : 0.91, opening ? SCALE_OPEN : SCALE_CLOSE);
  springTo(dialog.shift, opening ? 0 : 4, opening ? SHIFT_OPEN : SHIFT_CLOSE);
  springTo(dialog.alpha, opening ? 1 : 0, opening ? ALPHA_OPEN : ALPHA_CLOSE);
  springTo(dialog.scrim, opening ? 1 : 0, opening ? SCRIM_OPEN : SCRIM_CLOSE);
  if (instant) {
    for (const spring of [dialog.scale, dialog.shift, dialog.alpha, dialog.scrim]) {
      springSet(spring, spring.target);
    }
  }
}

/** `stepDialogMotion`, and the test its tick makes of a dialog that has gone. */
function stepReferenceDialog(dialog: ReferenceDialog, dt: number): boolean {
  let moving = stepSpring(dialog.scale, dt);
  moving = stepSpring(dialog.shift, dt) || moving;
  moving = stepSpring(dialog.alpha, dt) || moving;
  moving = stepSpring(dialog.scrim, dt) || moving;
  const gone = !dialog.opening && dialog.alpha.value <= 0.008 && dialog.scrim.value <= 0.008;
  return moving && !gone;
}

/** `apply`: what it gives the glass body, the scrim and the content. */
function referenceDialogFrame(
  dialog: ReferenceDialog,
  width: number,
  height: number,
  radius: number,
): GlassDialogFrame {
  const s = Math.max(0.01, dialog.scale.value);
  const dy = dialog.shift.value;
  const a = clamp01(dialog.alpha.value);
  const scrim = clamp01(dialog.scrim.value);
  const still = dialog.opening && Math.abs(s - 1) < 0.0005 && Math.abs(dy) < 0.05 && a >= 0.998;
  if (still) {
    return {
      body: { x: 0, y: 0, width, height },
      radius,
      alpha: 1,
      scrim,
      content: { y: 0, scale: 1, blur: 0 },
      still,
    };
  }
  const bw = width * s;
  const bh = height * s;
  // `contentBlur`: whole px, and none for content too faint to see.
  const blur = dialog.opening && a >= 0.01 ? Math.max(0, Math.round(3.2 * (1 - a))) : 0;
  return {
    body: { x: (width - bw) / 2, y: (height - bh) / 2 + dy, width: bw, height: bh },
    radius: radius * s,
    alpha: a,
    scrim,
    content: { y: dy, scale: s, blur },
    still,
  };
}

function expectRect(got: GlassPanelRect, want: GlassPanelRect, when = ""): void {
  expect(got.x, `${when} x`).toBeCloseTo(want.x, 9);
  expect(got.y, `${when} y`).toBeCloseTo(want.y, 9);
  expect(got.width, `${when} width`).toBeCloseTo(want.width, 9);
  expect(got.height, `${when} height`).toBeCloseTo(want.height, 9);
}

function expectDialogFrame(got: GlassDialogFrame, want: GlassDialogFrame, when = ""): void {
  expectRect(got.body, want.body, `${when} body`);
  expect(got.radius, `${when} radius`).toBeCloseTo(want.radius, 9);
  expect(got.alpha, `${when} alpha`).toBeCloseTo(want.alpha, 9);
  expect(got.scrim, `${when} scrim`).toBeCloseTo(want.scrim, 9);
  expect(got.content.y, `${when} content y`).toBeCloseTo(want.content.y, 9);
  expect(got.content.scale, `${when} content scale`).toBeCloseTo(want.content.scale, 9);
  expect(got.content.blur, `${when} content blur`).toBe(want.content.blur);
  expect(got.still, `${when} still`).toBe(want.still);
}

/** The port and the reference side by side: aimed alike, advanced alike, and compared after every frame. */
function dialogBeside(width = W, height = H, radius = R) {
  const motion = createGlassDialogMotion();
  const reference = referenceDialog();
  let clock = 0;
  const compare = () => {
    const when = `at ${clock.toFixed(5)} s:`;
    expectDialogFrame(
      motion.frame(width, height, radius),
      referenceDialogFrame(reference, width, height, radius),
      when,
    );
  };
  const beside = {
    motion,
    reference,
    aim(opening: boolean, instant = false) {
      motion.aim(opening, instant);
      aimReferenceDialog(reference, opening, instant);
      compare();
      return beside;
    },
    /** One frame of `dt` seconds. */
    step(dt: number) {
      clock += dt;
      expect(motion.advance(dt), `at ${clock.toFixed(5)} s: moving`).toBe(stepReferenceDialog(reference, dt));
      compare();
      return beside;
    },
    /** `seconds` of frames of `dt`. */
    run(seconds: number, dt = FRAME) {
      for (let i = 0; i < Math.round(seconds / dt); i += 1) beside.step(dt);
      return beside;
    },
  };
  return beside;
}

type DialogShot = GlassDialogFrame & { moving: boolean };

/** Advances a dialog `frames` times by `dt`: its frame, and what `advance` said, after each. */
function dialogShots(motion: GlassDialogMotion, frames: number, dt = FRAME): DialogShot[] {
  const shots: DialogShot[] = [];
  for (let i = 0; i < frames; i += 1) {
    const moving = motion.advance(dt);
    shots.push({ ...motion.frame(W, H, R), moving });
  }
  return shots;
}

/** A dialog at rest open, closed for `away` seconds, and opening again for `back`. */
function reopenedDialog(away: number, back: number) {
  const beside = dialogBeside().aim(true, true).aim(false).step(away).aim(true);
  return back > 0 ? beside.step(back) : beside;
}

/** The frame of an open dialog at rest. */
const OPEN_DIALOG = {
  body: { x: 0, y: 0, width: W, height: H },
  radius: R,
  alpha: 1,
  scrim: 1,
  content: { y: 0, scale: 1, blur: 0 },
  still: true,
};

describe("DIALOG_MOTION", () => {
  it("has the reference's springs, sizes, shifts, blur and threshold", () => {
    expect(DIALOG_MOTION).toEqual({
      scaleOpen: { dampingRatio: 0.72, response: 0.34 },
      scaleClose: { dampingRatio: 0.96, response: 0.19 },
      shiftOpen: { dampingRatio: 0.82, response: 0.32 },
      shiftClose: { dampingRatio: 0.96, response: 0.19 },
      alphaOpen: { dampingRatio: 1, response: 0.16 },
      alphaClose: { dampingRatio: 1, response: 0.135 },
      scrimOpen: { dampingRatio: 1, response: 0.22 },
      scrimClose: { dampingRatio: 1, response: 0.15 },
      scaleFrom: 0.88,
      scaleExit: 0.91,
      shiftFrom: 8,
      shiftExit: 4,
      blur: 3.2,
      gone: 0.008,
    });
  });

  it("is what the library exports, with the machine", () => {
    expect(surface.GLASS_DIALOG_MOTION).toBe(DIALOG_MOTION);
    expect(surface.createGlassDialogMotion).toBe(createGlassDialogMotion);
  });
});

describe("a dialog that has not been aimed", () => {
  it("is small, low and unseen: 0.88 of its size, 8 px down, no alpha, no scrim", () => {
    const motion = createGlassDialogMotion();
    expect(motion.opening).toBe(false);
    // 352 by 264 px in the middle of 400 by 300, and 8 px further down.
    expectDialogFrame(motion.frame(W, H, R), {
      body: { x: 24, y: 26, width: 352, height: 264 },
      radius: 21.12,
      alpha: 0,
      scrim: 0,
      content: { y: 8, scale: 0.88, blur: 0 },
      still: false,
    });
  });

  it("has nothing to advance", () => {
    const motion = createGlassDialogMotion();
    const before = motion.frame(W, H, R);
    expect(motion.advance(FRAME)).toBe(false);
    expect(motion.advance(2)).toBe(false);
    expect(motion.frame(W, H, R)).toEqual(before);
    expect(motion.opening).toBe(false);
  });
});

describe("a dialog aimed at once", () => {
  it("open, is where the layout has it, with nothing left to move", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    expect(motion.opening).toBe(true);
    expect(motion.frame(W, H, R)).toEqual(OPEN_DIALOG);
    expect(motion.advance(FRAME)).toBe(false);
    expect(motion.frame(W, H, R)).toEqual(OPEN_DIALOG);
  });

  it("closed, is at its exit: 0.91 of its size, 4 px down, unseen", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false, true);
    expect(motion.opening).toBe(false);
    // 364 by 273 px in the middle of 400 by 300, and 4 px further down.
    const exit = {
      body: { x: 18, y: 17.5, width: 364, height: 273 },
      radius: 21.84,
      alpha: 0,
      scrim: 0,
      content: { y: 4, scale: 0.91, blur: 0 },
      still: false,
    };
    expectDialogFrame(motion.frame(W, H, R), exit);
    expect(motion.advance(FRAME)).toBe(false);
    expectDialogFrame(motion.frame(W, H, R), exit);
  });

  it("lands from the middle of a flight too, and stops there", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    dialogShots(motion, 12);
    expect(motion.frame(W, H, R).still).toBe(false);
    motion.aim(true, true);
    expect(motion.frame(W, H, R)).toEqual(OPEN_DIALOG);
    // Its speed went with it: nothing carries it past.
    expect(motion.advance(FRAME)).toBe(false);
    expect(motion.frame(W, H, R)).toEqual(OPEN_DIALOG);

    motion.aim(false);
    dialogShots(motion, 6);
    motion.aim(false, true);
    expect(motion.frame(W, H, R).content).toEqual({ y: 4, scale: 0.91, blur: 0 });
    expect(motion.frame(W, H, R).alpha).toBe(0);
    expect(motion.frame(W, H, R).scrim).toBe(0);
  });

  it("is not at once unless asked: a plain aim moves nothing yet", () => {
    const motion = createGlassDialogMotion();
    const before = motion.frame(W, H, R);
    motion.aim(true);
    expect(motion.opening).toBe(true);
    expect(motion.frame(W, H, R)).toEqual(before);
    motion.aim(true, false);
    expect(motion.frame(W, H, R)).toEqual(before);
  });
});

describe("a dialog opening", () => {
  it("is the reference's, frame for frame, until it rests where the layout has it", () => {
    const beside = dialogBeside().aim(true).run(1.2);
    expect(beside.motion.advance(FRAME)).toBe(false);
    expect(beside.motion.frame(W, H, R)).toEqual(OPEN_DIALOG);
  });

  it.each([
    ["1/240", 1 / 240],
    ["1/60", 1 / 60],
    ["1/30", 1 / 30],
    ["1/10", 0.1],
    ["2/5", 0.4],
  ])("is the reference's in frames of %s s", (_name, dt) => {
    dialogBeside().aim(true).run(1.2, dt);
  });

  it("is the reference's in uneven frames, and for a dialog of another size", () => {
    const beside = dialogBeside(37, 911, 60).aim(true);
    for (const dt of [0.004, 0.031, 0.0005, 0.016, 0.09, 0.002, 0.25, 0.008, 0.6]) beside.step(dt);
  });

  it("comes up past its size and its place, a little, and settles back", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    const shots = dialogShots(motion, 240, 1 / 240);
    // Springs that bounce: 0.72 and 0.82 of critical damping overshoot by 3.8% and 1.1% of the way.
    const largest = Math.max(...shots.map((shot) => shot.content.scale));
    expect(largest).toBeGreaterThan(1.004);
    expect(largest).toBeLessThan(1.005);
    const highest = Math.min(...shots.map((shot) => shot.content.y));
    expect(highest).toBeLessThan(-0.08);
    expect(highest).toBeGreaterThan(-0.095);
    expect(last(shots).content).toEqual({ y: 0, scale: 1, blur: 0 });
  });

  it("fades in, and its scrim with it, without passing whole", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    const shots = dialogShots(motion, 240, 1 / 240);
    for (let i = 1; i < shots.length; i += 1) {
      expect(shots[i]!.alpha).toBeGreaterThanOrEqual(shots[i - 1]!.alpha);
      expect(shots[i]!.scrim).toBeGreaterThanOrEqual(shots[i - 1]!.scrim);
      expect(shots[i]!.alpha).toBeLessThanOrEqual(1);
      expect(shots[i]!.scrim).toBeLessThanOrEqual(1);
    }
    // The scrim is the slower of the two.
    expect(shots[11]!.scrim).toBeLessThan(shots[11]!.alpha - 0.1);
    expect(last(shots).alpha).toBe(1);
    expect(last(shots).scrim).toBe(1);
  });

  it("rises on the springs of the table", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    const shots = dialogShots(motion, 36);
    const scale = springTrace(0.88, 1, SCALE_OPEN, 36);
    const shift = springTrace(8, 0, SHIFT_OPEN, 36);
    const alpha = springTrace(0, 1, ALPHA_OPEN, 36);
    const scrim = springTrace(0, 1, SCRIM_OPEN, 36);
    shots.forEach((shot, i) => {
      expect(shot.content.scale, `scale ${i}`).toBeCloseTo(scale[i]!, 9);
      expect(shot.content.y, `shift ${i}`).toBeCloseTo(shift[i]!, 9);
      expect(shot.alpha, `alpha ${i}`).toBeCloseTo(alpha[i]!, 9);
      expect(shot.scrim, `scrim ${i}`).toBeCloseTo(scrim[i]!, 9);
    });
  });

  it("blurs its content only while it fades in, by whole px: 3, 2, 1, none", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    const shots = dialogShots(motion, 200, 1 / 1000);
    for (const shot of shots) {
      // 3.2 px for no content at all, less as it comes, and none while it is too faint to see.
      const blur = shot.alpha >= 0.01 ? Math.round(3.2 * (1 - shot.alpha)) : 0;
      expect(shot.content.blur).toBe(blur);
    }
    expect(shots[0]!.alpha).toBeLessThan(0.01);
    expect(changes(shots.map((shot) => shot.content.blur))).toEqual([0, 3, 2, 1, 0]);
  });
});

describe("a dialog coming to rest", () => {
  it("is still once its size, its place and its alpha are there, before its springs rest", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    const shots = dialogShots(motion, 2000, 1 / 2000);
    const first = shots.findIndex((shot) => shot.still);
    // About 0.39 s in.
    expect(first).toBeGreaterThan(700);
    expect(first).toBeLessThan(850);
    // The size is the last to arrive: the frame before, it alone was out, by under a thousandth.
    const before = shots[first - 1]!;
    expect(Math.abs(before.content.scale - 1)).toBeGreaterThanOrEqual(0.0005);
    expect(Math.abs(before.content.scale - 1)).toBeLessThan(0.001);
    expect(Math.abs(before.content.y)).toBeLessThan(0.05);
    expect(before.alpha).toBeGreaterThanOrEqual(0.998);
    // Still, it is drawn where the layout has it, though the springs go on for a while.
    const still = shots[first]!;
    expect(still.moving).toBe(true);
    expect(still.body).toEqual({ x: 0, y: 0, width: W, height: H });
    expect(still.radius).toBe(R);
    expect(still.alpha).toBe(1);
    expect(still.content).toEqual({ y: 0, scale: 1, blur: 0 });
    // The scrim is not part of it: it is still on its way.
    expect(still.scrim).toBeLessThan(1);
    expect(still.scrim).toBeGreaterThan(0.999);
    // And it stays still.
    for (const shot of shots.slice(first)) expect(shot.still).toBe(true);
    expect(shots.findIndex((shot) => !shot.moving)).toBeGreaterThan(first + 400);
  });

  it("is still with its alpha at 0.998 or over", () => {
    // Closed for a thousandth of a second: everything is all but where it was.
    const { motion, reference } = reopenedDialog(0.001, 0);
    expect(reference.alpha.value).toBeGreaterThanOrEqual(0.998);
    expect(reference.alpha.value).toBeLessThan(0.9995);
    const frame = motion.frame(W, H, R);
    expect(frame.still).toBe(true);
    // And drawn as whole.
    expect(frame.alpha).toBe(1);
  });

  it("is not still with its alpha under 0.998, though its size and place are there", () => {
    const frame = reopenedDialog(0.002, 0).motion.frame(W, H, R);
    expect(frame.alpha).toBeLessThan(0.998);
    expect(frame.alpha).toBeGreaterThan(0.99);
    expect(Math.abs(frame.content.scale - 1)).toBeLessThan(0.00025);
    expect(Math.abs(frame.content.y)).toBeLessThan(0.025);
    expect(frame.still).toBe(false);
  });

  it("is still with its size within 0.0005 of whole", () => {
    for (const [away, back] of [
      [0.001, 0.185],
      // Just inside: 0.00048 over.
      [0.008, 0.2675],
    ] as const) {
      const { motion, reference } = reopenedDialog(away, back);
      expect(Math.abs(reference.scale.value - 1)).toBeGreaterThan(0.00025);
      expect(Math.abs(reference.scale.value - 1)).toBeLessThan(0.0005);
      expect(motion.frame(W, H, R).still).toBe(true);
    }
    expect(reopenedDialog(0.008, 0.2675).reference.scale.value - 1).toBeGreaterThan(0.000477);
  });

  it("is not still with its size 0.0005 or more over, though its place and alpha are there", () => {
    for (const [back, under] of [
      [0.283, 0.001],
      // Just outside: 0.00051 over.
      [0.27, 0.000524],
    ] as const) {
      const frame = reopenedDialog(0.008, back).motion.frame(W, H, R);
      expect(frame.content.scale - 1).toBeGreaterThanOrEqual(0.0005);
      expect(frame.content.scale - 1).toBeLessThan(under);
      expect(Math.abs(frame.content.y)).toBeLessThan(0.025);
      expect(frame.alpha).toBeGreaterThan(0.999);
      expect(frame.still).toBe(false);
    }
  });

  it("is not still with its size 0.0005 or more under, either", () => {
    // Opening, turned back for a moment, and opening again.
    const beside = dialogBeside().aim(true).step(0.205).aim(false).step(0.005).aim(true).step(0.198);
    const frame = beside.motion.frame(W, H, R);
    expect(1 - frame.content.scale).toBeGreaterThanOrEqual(0.0005);
    expect(Math.abs(frame.content.y)).toBeLessThan(0.05);
    expect(frame.alpha).toBeGreaterThanOrEqual(0.998);
    expect(frame.still).toBe(false);
  });

  it("is still with its place within 0.05 px", () => {
    for (const [away, back, over] of [
      [0.01, 0.234, 0.025],
      // Just inside: 0.048 px down.
      [0.026, 0.233, 0.0477],
    ] as const) {
      const { motion, reference } = reopenedDialog(away, back);
      expect(reference.shift.value).toBeGreaterThan(over);
      expect(reference.shift.value).toBeLessThan(0.05);
      expect(motion.frame(W, H, R).still).toBe(true);
    }
  });

  it("is not still with its place 0.05 px or more out, though its size and alpha are there", () => {
    for (const [back, under] of [
      [0.228, 0.1],
      // Just outside: 0.052 px down.
      [0.2315, 0.0524],
    ] as const) {
      const frame = reopenedDialog(0.026, back).motion.frame(W, H, R);
      expect(frame.content.y).toBeGreaterThanOrEqual(0.05);
      expect(frame.content.y).toBeLessThan(under);
      expect(Math.abs(frame.content.scale - 1)).toBeLessThan(0.00025);
      expect(frame.alpha).toBeGreaterThanOrEqual(0.998);
      expect(frame.still).toBe(false);
    }
  });

  it("is never still on its way out, even before it has moved", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false);
    expect(motion.frame(W, H, R)).toEqual({ ...OPEN_DIALOG, still: false });
    for (const shot of dialogShots(motion, 60)) expect(shot.still).toBe(false);
  });
});

describe("a dialog closing", () => {
  it("is the reference's, frame for frame", () => {
    dialogBeside().aim(true, true).aim(false).run(0.6);
  });

  it.each([
    ["1/1000", 1 / 1000],
    ["1/60", 1 / 60],
    ["1/30", 1 / 30],
    ["1/10", 0.1],
  ])("is the reference's in frames of %s s", (_name, dt) => {
    dialogBeside().aim(true, true).aim(false).run(0.6, dt);
  });

  it("shrinks to 0.91 of its size and sinks 4 px, on the springs of the table", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false);
    const shots = dialogShots(motion, 18);
    const scale = springTrace(1, 0.91, SCALE_CLOSE, 18);
    const shift = springTrace(0, 4, SHIFT_CLOSE, 18);
    const alpha = springTrace(1, 0, ALPHA_CLOSE, 18);
    const scrim = springTrace(1, 0, SCRIM_CLOSE, 18);
    shots.forEach((shot, i) => {
      expect(shot.content.scale, `scale ${i}`).toBeCloseTo(scale[i]!, 9);
      expect(shot.content.y, `shift ${i}`).toBeCloseTo(shift[i]!, 9);
      expect(shot.alpha, `alpha ${i}`).toBeCloseTo(alpha[i]!, 9);
      expect(shot.scrim, `scrim ${i}`).toBeCloseTo(scrim[i]!, 9);
    });
  });

  it("has gone once it and its scrim are both at 0.008 or under, though it is still shrinking", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false);
    const shots = dialogShots(motion, 400, 1 / 1000);
    const gone = shots.findIndex((shot) => !shot.moving);
    // 0.165 s in.
    expect(gone).toBe(164);
    expect(shots[gone]!.alpha).toBeLessThanOrEqual(0.008);
    expect(shots[gone]!.scrim).toBeLessThanOrEqual(0.008);
    // The scrim is the slower: the dialog alone being that faint is not enough.
    const before = shots[gone - 1]!;
    expect(before.alpha).toBeLessThanOrEqual(0.008);
    expect(before.scrim).toBeGreaterThan(0.008);
    expect(before.moving).toBe(true);
    expect(shots.findIndex((shot) => shot.alpha <= 0.008)).toBeLessThan(gone - 10);
    // Its springs have not rested: it is not yet at its exit.
    expect(shots[gone]!.content.scale).toBeGreaterThan(0.911);
    expect(shots[gone]!.content.y).toBeLessThan(3.95);
    // And it stays gone, as it goes on to its exit.
    for (const shot of shots.slice(gone)) expect(shot.moving).toBe(false);
    expect(last(shots).content).toEqual({ y: 4, scale: 0.91, blur: 0 });
    expect(last(shots).alpha).toBe(0);
    expect(last(shots).scrim).toBe(0);
  });

  it("has not gone while it can still be seen, however faint its scrim", () => {
    // Opened for 3 ms and closed: both go on rising for a moment, the dialog well ahead of its scrim.
    const motion = createGlassDialogMotion();
    motion.aim(true);
    motion.advance(0.003);
    motion.aim(false);
    expect(motion.frame(W, H, R).alpha).toBeLessThanOrEqual(0.008);
    const shots = dialogShots(motion, 200, 1 / 1000);
    const gone = shots.findIndex((shot) => !shot.moving);
    expect(gone).toBeGreaterThan(60);
    shots.slice(0, gone + 1).forEach((shot, i) => {
      expect(shot.moving, `frame ${i}`).toBe(!(shot.alpha <= 0.008 && shot.scrim <= 0.008));
    });
    // The scrim alone that faint: with the dialog on its way up, and again on its way down.
    const scrimOnly = shots.map((shot) => shot.scrim <= 0.008 && shot.alpha > 0.008);
    expect(scrimOnly.slice(0, 4)).toEqual([true, true, false, false]);
    expect(shots[1]!.alpha).toBeGreaterThan(shots[0]!.alpha);
    expect(scrimOnly.slice(gone - 6, gone + 1)).toEqual([true, true, true, true, true, true, false]);
    expect(shots[gone - 1]!.alpha).toBeLessThan(shots[gone - 2]!.alpha);
  });

  it("never blurs its content", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false);
    const shots = dialogShots(motion, 200, 1 / 1000);
    // Not at the alphas an opening dialog is blurred at.
    expect(shots.some((shot) => shot.alpha > 0.2 && shot.alpha < 0.5)).toBe(true);
    for (const shot of shots) expect(shot.content.blur).toBe(0);
  });

  it("has gone already if it was never opened", () => {
    const motion = createGlassDialogMotion();
    motion.aim(false);
    expect(motion.opening).toBe(false);
    expect(motion.advance(FRAME)).toBe(false);
    expect(motion.frame(W, H, R).alpha).toBe(0);
    expect(motion.frame(W, H, R).scrim).toBe(0);
  });
});

describe("a dialog turned round in the middle of a flight", () => {
  it("does not jump: the frame after the aim is the frame before it", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    dialogShots(motion, 30, 1 / 1000);
    const before = motion.frame(W, H, R);
    expect(before.content.blur).toBe(2);
    motion.aim(false);
    expect(motion.opening).toBe(false);
    // All that changes is that its content, now leaving, is not blurred.
    expect(motion.frame(W, H, R)).toEqual({ ...before, content: { ...before.content, blur: 0 } });

    dialogShots(motion, 40, 1 / 1000);
    const leaving = motion.frame(W, H, R);
    motion.aim(true);
    expect(motion.opening).toBe(true);
    const back = motion.frame(W, H, R);
    expect({ ...back, content: { ...back.content, blur: 0 } }).toEqual(leaving);
  });

  it("keeps its speed: told to close, it goes on growing, rising and fading in for a moment", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    dialogShots(motion, 80, 1 / 1000);
    const before = motion.frame(W, H, R);
    // Larger than its exit and higher than it: from a standstill it would shrink and sink.
    expect(before.content.scale).toBeGreaterThan(0.93);
    expect(before.content.y).toBeLessThan(3.9);
    motion.aim(false);
    expect(motion.advance(1 / 1000)).toBe(true);
    const after = motion.frame(W, H, R);
    expect(after.content.scale).toBeGreaterThan(before.content.scale);
    expect(after.content.y).toBeLessThan(before.content.y);
    expect(after.alpha).toBeGreaterThan(before.alpha);
    expect(after.scrim).toBeGreaterThan(before.scrim);
    // And then it turns.
    const later = last(dialogShots(motion, 60, 1 / 1000));
    expect(later.content.scale).toBeLessThan(before.content.scale);
    expect(later.alpha).toBeLessThan(before.alpha);
  });

  it("is the reference's through an opening, a closing and an opening again", () => {
    dialogBeside()
      .aim(true)
      .run(0.09)
      .aim(false)
      .run(0.05, 1 / 60)
      .aim(true)
      .run(0.12, 1 / 240)
      .aim(false)
      .run(0.1)
      .aim(true)
      .run(1.2);
  });

  it("is not gone when it is opened again, however faint it was", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true, true);
    motion.aim(false);
    expect(last(dialogShots(motion, 200, 1 / 1000)).moving).toBe(false);
    motion.aim(true);
    const shots = dialogShots(motion, 3, 1 / 1000);
    expect(shots[0]!.alpha).toBeLessThanOrEqual(0.008);
    expect(shots[0]!.scrim).toBeLessThanOrEqual(0.008);
    for (const shot of shots) expect(shot.moving).toBe(true);
  });
});

describe("a dialog's frame", () => {
  it("keeps the glass centred on the dialog, scaled, and moved down by its shift", () => {
    for (const [width, height, radius] of [
      [400, 300, 24],
      [37, 911, 60],
      [1280, 2, 0],
    ] as const) {
      const motion = createGlassDialogMotion();
      motion.aim(true);
      for (let i = 0; i < 40; i += 1) {
        motion.advance(FRAME);
        const frame = motion.frame(width, height, radius);
        if (frame.still) continue;
        const { scale, y } = frame.content;
        expect(frame.body.width).toBeCloseTo(width * scale, 9);
        expect(frame.body.height).toBeCloseTo(height * scale, 9);
        expect(frame.body.x + frame.body.width / 2).toBeCloseTo(width / 2, 9);
        expect(frame.body.y + frame.body.height / 2).toBeCloseTo(height / 2 + y, 9);
        expect(frame.radius).toBeCloseTo(radius * scale, 9);
      }
    }
  });

  it("is asked, not told: asking moves nothing, and each answer is the asker's own", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    motion.advance(0.05);
    const first = motion.frame(W, H, R);
    const copy = structuredClone(first);
    first.body.x = 999;
    first.content.scale = 7;
    expect(motion.frame(W, H, R)).toEqual(copy);
    expect(motion.frame(W, H, R)).not.toBe(motion.frame(W, H, R));
    // Another size is another frame of the same motion.
    expect(motion.frame(100, 50, 8).content).toEqual(copy.content);
    expect(motion.frame(100, 50, 8).alpha).toBe(copy.alpha);

    motion.aim(true, true);
    const still = motion.frame(W, H, R);
    still.body.width = 1;
    still.content.scale = 3;
    expect(motion.frame(W, H, R)).toEqual(OPEN_DIALOG);
  });

  it("does not move in a frame of no time, though it is still on its way", () => {
    const motion = createGlassDialogMotion();
    motion.aim(true);
    motion.advance(0.05);
    const before = motion.frame(W, H, R);
    expect(motion.advance(0)).toBe(true);
    expect(motion.advance(-1)).toBe(true);
    expect(motion.advance(Number.NaN)).toBe(true);
    expect(motion.frame(W, H, R)).toEqual(before);
  });

  it("is where it would be after that long, in one frame or in many", () => {
    const flights: Array<(motion: GlassDialogMotion) => void> = [
      (motion) => motion.aim(true),
      (motion) => {
        motion.aim(true, true);
        motion.aim(false);
      },
      (motion) => {
        motion.aim(true);
        motion.advance(0.07);
        motion.aim(false);
      },
    ];
    for (const start of flights) {
      for (const seconds of [0.05, 0.12, 0.25]) {
        const once = createGlassDialogMotion();
        start(once);
        const moving = once.advance(seconds);
        const many = createGlassDialogMotion();
        start(many);
        const shots = dialogShots(many, 250, seconds / 250);
        expectDialogFrame(once.frame(W, H, R), many.frame(W, H, R), `${seconds} s:`);
        expect(moving).toBe(last(shots).moving);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The menu.

/** A round button, and the menu it opens: below it, to its left. */
const BUTTON: GlassPanelRect = { x: 100, y: 20, width: 40, height: 40 };
const PANEL: GlassPanelRect = { x: 12, y: 68, width: 220, height: 180 };
const AT = { button: BUTTON, panel: PANEL, radius: 22 };
/** A wide button, and a menu above it and to its right, the page's origin between them. */
const ELSEWHERE = {
  button: { x: -30, y: 12, width: 120, height: 44 },
  panel: { x: 16, y: -260, width: 300, height: 240 },
  radius: 28,
};

// The reference's menu (`motion/menu.ts`), written out on springs of its own, less what the port
// leaves out on purpose: the second body of glass, with its `travel` and `kick` springs and its merge.
const OPEN = { dampingRatio: 0.74, response: 0.36 };
const CLOSE = { dampingRatio: 0.86, response: 0.435 };
const CORNERS = { dampingRatio: 0.92, response: 0.4 };
const CONTENT_SCALE = { dampingRatio: 0.76, response: 0.54 };
const LABEL_OPEN = { dampingRatio: 1, response: 0.28 };
const LABEL_CLOSE = { dampingRatio: 1, response: 0.114 };
const TRIGGER_OPEN = { dampingRatio: 0.78, response: 0.165 };
const TRIGGER_CLOSE = { dampingRatio: 0.66, response: 0.235 };

interface ReferenceMenu {
  open: ThumbSpring;
  scale: ThumbSpring;
  round: ThumbSpring;
  label: ThumbSpring;
  trigger: ThumbSpring;
  opening: boolean;
}

/** `createMorph`. */
const referenceMenu = (): ReferenceMenu => ({
  open: createThumbSpring(0),
  scale: createThumbSpring(1.24),
  round: createThumbSpring(1),
  label: createThumbSpring(0),
  trigger: createThumbSpring(1),
  opening: false,
});

/** `retarget`. */
function aimReferenceMenu(menu: ReferenceMenu, opening: boolean, instant = false): void {
  menu.opening = opening;
  const end = opening ? 1 : 0;
  springTo(menu.open, end, opening ? OPEN : CLOSE);
  springTo(menu.scale, opening ? 1 : 0.86, CONTENT_SCALE);
  springTo(menu.round, 1 - end, CORNERS);
  springTo(menu.label, end, opening ? LABEL_OPEN : LABEL_CLOSE);
  springTo(menu.trigger, 1 - end, opening ? TRIGGER_OPEN : TRIGGER_CLOSE);
  if (instant) {
    for (const spring of [menu.open, menu.scale, menu.round, menu.label, menu.trigger]) {
      springSet(spring, spring.target);
    }
  }
}

/** `stepMorph`: a frame is split where the menu passes 0.78 open, and where it passes 0.44. */
function stepReferenceMenu(menu: ReferenceMenu, dt: number): boolean {
  const before = menu.open.value;
  let moving = stepSpring(menu.open, dt);
  for (const spring of [menu.scale, menu.label]) moving = stepSpring(spring, dt) || moving;
  const after = menu.open.value;
  const elapsed = (threshold: number) =>
    before === after ? dt : dt * clamp01((after - threshold) / (after - before));
  if (!menu.opening || after > 0.78) {
    moving = stepSpring(menu.round, !menu.opening || before >= 0.78 ? dt : elapsed(0.78)) || moving;
  }
  if (menu.opening || after < 0.44) {
    moving = stepSpring(menu.trigger, menu.opening || before <= 0.44 ? dt : elapsed(0.44)) || moving;
  }
  return moving;
}

/** The test `animatePanelMorph`'s tick makes of a menu on its way back: it is the button again. */
const referenceMenuClosed = (menu: ReferenceMenu): boolean =>
  !menu.opening && menu.open.value <= 0.006 && Math.abs(1 - menu.trigger.value) < 0.012;

/**
 * `morphFrame`, for the one body the port draws: the button's box growing into the panel's. The
 * corner rule, the face and the content are the reference's, for a menu that hangs below its button.
 */
function referenceMenuFrame(menu: ReferenceMenu, at: typeof AT): GlassMenuFrame {
  const { button, panel } = at;
  const h = Math.max(0, menu.open.value);
  const width = Math.max(1, lerp(button.width, panel.width, h));
  const height = Math.max(1, lerp(button.height, panel.height, h));
  const x = lerp(button.x, panel.x, h);
  const y = lerp(button.y, panel.y, h);
  const pill = Math.min(width, height) / 2;
  const alpha = clamp01(menu.label.value);
  return {
    body: { x, y, width, height },
    radius: lerp(Math.min(pill, at.radius), pill, clamp01(menu.round.value)),
    grown: h,
    face: clamp01(menu.trigger.value),
    content: {
      alpha,
      scale: menu.scale.value,
      x: x + width / 2 - panel.x - panel.width / 2,
      y: y - panel.y,
      // `contentBlur`, which the reference leaves off a menu that is closing.
      blur: menu.opening && alpha >= 0.01 ? Math.max(0, Math.round(3.4 * (1 - alpha))) : 0,
    },
  };
}

function expectMenuFrame(got: GlassMenuFrame, want: GlassMenuFrame, when = "", contentScale = true): void {
  expectRect(got.body, want.body, `${when} body`);
  expect(got.radius, `${when} radius`).toBeCloseTo(want.radius, 9);
  expect(got.grown, `${when} grown`).toBeCloseTo(want.grown, 9);
  expect(got.face, `${when} face`).toBeCloseTo(want.face, 9);
  expect(got.content.alpha, `${when} content alpha`).toBeCloseTo(want.content.alpha, 9);
  if (contentScale) expect(got.content.scale, `${when} content scale`).toBeCloseTo(want.content.scale, 9);
  expect(got.content.x, `${when} content x`).toBeCloseTo(want.content.x, 9);
  expect(got.content.y, `${when} content y`).toBeCloseTo(want.content.y, 9);
  expect(got.content.blur, `${when} content blur`).toBe(want.content.blur);
}

/**
 * The port and the reference side by side: aimed alike, advanced alike, and compared after every
 * frame. The reference drops a menu that has closed and makes a new one for the next opening, so
 * here it becomes a new one; the size of content that is not there is then not compared.
 */
function menuBeside(at = AT) {
  const morph = createGlassMenuMorph();
  const reference = referenceMenu();
  let closed = false;
  let clock = 0;
  const compare = () => {
    const when = `at ${clock.toFixed(5)} s:`;
    expectMenuFrame(morph.frame(at), referenceMenuFrame(reference, at), when, !closed);
  };
  const beside = {
    morph,
    reference,
    aim(opening: boolean, instant = false) {
      morph.aim(opening, instant);
      aimReferenceMenu(reference, opening, instant);
      closed = !opening && instant;
      if (closed) Object.assign(reference, referenceMenu());
      compare();
      return beside;
    },
    /** One frame of `dt` seconds. */
    step(dt: number) {
      clock += dt;
      let moving = stepReferenceMenu(reference, dt);
      if (referenceMenuClosed(reference)) {
        Object.assign(reference, referenceMenu());
        closed = true;
        moving = false;
      }
      expect(morph.advance(dt), `at ${clock.toFixed(5)} s: moving`).toBe(moving);
      compare();
      return beside;
    },
    /** `seconds` of frames of `dt`. */
    run(seconds: number, dt = FRAME) {
      for (let i = 0; i < Math.round(seconds / dt); i += 1) beside.step(dt);
      return beside;
    },
  };
  return beside;
}

type MenuShot = GlassMenuFrame & { moving: boolean };

/** Advances a menu `frames` times by `dt`: its frame, and what `advance` said, after each. */
function menuShots(morph: GlassMenuMorph, frames: number, dt = FRAME, at = AT): MenuShot[] {
  const shots: MenuShot[] = [];
  for (let i = 0; i < frames; i += 1) {
    const moving = morph.advance(dt);
    shots.push({ ...morph.frame(at), moving });
  }
  return shots;
}

/** A menu that is open and at rest. */
function openMenu(): GlassMenuMorph {
  const morph = createGlassMenuMorph();
  morph.aim(true, true);
  return morph;
}

/** A menu, and the reference's springs beside it, opened for `seconds` and then told to close. */
function turnedBack(seconds: number) {
  const morph = createGlassMenuMorph();
  const reference = referenceMenu();
  morph.aim(true);
  aimReferenceMenu(reference, true);
  morph.advance(seconds);
  stepReferenceMenu(reference, seconds);
  morph.aim(false);
  aimReferenceMenu(reference, false);
  return { morph, reference };
}

/** The frame of a menu that is the button, as far as it shows: its content is not there. */
const BUTTON_AGAIN = {
  body: BUTTON,
  radius: 20,
  grown: 0,
  face: 1,
  content: { alpha: 0, x: -2, y: -48, blur: 0 },
};
/** The frame of an open menu at rest. */
const OPEN_MENU = {
  body: PANEL,
  radius: 22,
  grown: 1,
  face: 0,
  content: { alpha: 1, scale: 1, x: 0, y: 0, blur: 0 },
};

describe("MENU_MOTION", () => {
  it("has the reference's springs, sizes, thresholds and blur", () => {
    expect(MENU_MOTION).toEqual({
      open: { dampingRatio: 0.74, response: 0.36 },
      close: { dampingRatio: 0.86, response: 0.435 },
      corners: { dampingRatio: 0.92, response: 0.4 },
      contentScale: { dampingRatio: 0.76, response: 0.54 },
      labelOpen: { dampingRatio: 1, response: 0.28 },
      labelClose: { dampingRatio: 1, response: 0.114 },
      triggerOpen: { dampingRatio: 0.78, response: 0.165 },
      triggerClose: { dampingRatio: 0.66, response: 0.235 },
      contentFrom: 1.24,
      contentExit: 0.86,
      cornersFrom: 0.78,
      triggerBelow: 0.44,
      blur: 3.4,
      closed: 0.006,
      faceBack: 0.012,
    });
  });

  it("is what the library exports, with the machine", () => {
    expect(surface.GLASS_MENU_MOTION).toBe(MENU_MOTION);
    expect(surface.createGlassMenuMorph).toBe(createGlassMenuMorph);
  });
});

describe("a menu that has not been aimed", () => {
  it("is the button: its box, a pill, its face whole, and content 1.24 of its size that is not there", () => {
    const morph = createGlassMenuMorph();
    expect(morph.opening).toBe(false);
    expect(morph.frame(AT)).toEqual({
      body: BUTTON,
      radius: 20,
      grown: 0,
      face: 1,
      // The middle of the button's top edge is 2 px left of the menu's, and 48 px above it.
      content: { alpha: 0, scale: 1.24, x: -2, y: -48, blur: 0 },
    });
  });

  it("is as round as the button's shorter side allows", () => {
    const morph = createGlassMenuMorph();
    expect(morph.frame({ ...AT, button: { x: 0, y: 0, width: 120, height: 44 } }).radius).toBe(22);
    expect(morph.frame({ ...AT, button: { x: 0, y: 0, width: 30, height: 80 } }).radius).toBe(15);
    // Whatever the menu's corners will be.
    expect(morph.frame({ ...AT, radius: 4 }).radius).toBe(20);
    expect(morph.frame({ ...AT, radius: 400 }).radius).toBe(20);
  });

  it("has nothing to advance", () => {
    const morph = createGlassMenuMorph();
    const before = morph.frame(AT);
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.advance(2)).toBe(false);
    expect(morph.frame(AT)).toEqual(before);
    expect(morph.opening).toBe(false);
  });
});

describe("a menu aimed at once", () => {
  it("open, is the panel: its box, its corners, the button's face gone, its content in place", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true, true);
    expect(morph.opening).toBe(true);
    expect(morph.frame(AT)).toEqual(OPEN_MENU);
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.frame(AT)).toEqual(OPEN_MENU);
  });

  it("open, has the panel's corner radius, or a pill's where that is smaller", () => {
    const morph = openMenu();
    expect(morph.frame({ ...AT, radius: 0 }).radius).toBe(0);
    expect(morph.frame({ ...AT, radius: 89 }).radius).toBe(89);
    // Half the panel's shorter side.
    expect(morph.frame({ ...AT, radius: 90 }).radius).toBe(90);
    expect(morph.frame({ ...AT, radius: 500 }).radius).toBe(90);
    expect(morph.frame({ ...AT, panel: { x: 0, y: 0, width: 30, height: 300 } }).radius).toBe(15);
  });

  it("closed, is the button again, with nothing left to move", () => {
    const morph = openMenu();
    morph.aim(false, true);
    expect(morph.opening).toBe(false);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
    const before = morph.frame(AT);
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.frame(AT)).toEqual(before);
  });

  it("lands from the middle of a flight too, and stops there", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    menuShots(morph, 12);
    morph.aim(true, true);
    expect(morph.frame(AT)).toEqual(OPEN_MENU);
    // Its speed went with it: nothing carries it past.
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.frame(AT)).toEqual(OPEN_MENU);

    morph.aim(false);
    menuShots(morph, 6);
    morph.aim(false, true);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
    const before = morph.frame(AT);
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.frame(AT)).toEqual(before);
  });

  it("is not at once unless asked: a plain aim moves nothing yet", () => {
    const morph = createGlassMenuMorph();
    const before = morph.frame(AT);
    morph.aim(true);
    expect(morph.opening).toBe(true);
    expect(morph.frame(AT)).toEqual(before);
    morph.aim(true, false);
    expect(morph.frame(AT)).toEqual(before);
  });
});

describe("a menu opening", () => {
  it("is the reference's, frame for frame, until it rests as the panel", () => {
    const beside = menuBeside().aim(true).run(1.5);
    expect(beside.morph.advance(FRAME)).toBe(false);
    expect(beside.morph.frame(AT)).toEqual(OPEN_MENU);
  });

  it.each([
    ["1/1000", 1 / 1000],
    ["1/240", 1 / 240],
    ["1/60", 1 / 60],
    ["1/30", 1 / 30],
    ["1/12", 1 / 12],
    ["1/4", 0.25],
    ["2", 2],
  ])("is the reference's in frames of %s s", (_name, dt) => {
    menuBeside().aim(true).run(2, dt);
  });

  it("is the reference's in uneven frames, between boxes placed otherwise", () => {
    const beside = menuBeside(ELSEWHERE).aim(true);
    for (const dt of [0.004, 0.031, 0.0005, 0.016, 0.07, 0.002, 0.045, 0.008, 0.13, 0.6]) beside.step(dt);
  });

  it("takes about nine tenths of a second, and says when it has rested", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 180);
    const rested = shots.findIndex((shot) => !shot.moving);
    expect(rested).toBeGreaterThan(100);
    expect(rested).toBeLessThan(125);
    for (const shot of shots.slice(rested)) expect(shot.moving).toBe(false);
    expect(morph.frame(AT)).toEqual(OPEN_MENU);
  });

  it.each([
    ["below and to the left", AT],
    ["above and to the right", ELSEWHERE],
  ])("grows from the button's box into the panel's, %s: every side by how far it has grown", (_name, at) => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    for (const shot of menuShots(morph, 120, FRAME, at)) {
      const { grown } = shot;
      expect(shot.body.x).toBeCloseTo(lerp(at.button.x, at.panel.x, grown), 9);
      expect(shot.body.y).toBeCloseTo(lerp(at.button.y, at.panel.y, grown), 9);
      expect(shot.body.width).toBeCloseTo(lerp(at.button.width, at.panel.width, grown), 9);
      expect(shot.body.height).toBeCloseTo(lerp(at.button.height, at.panel.height, grown), 9);
    }
  });

  it("grows on the open spring of the table, which carries it 3% past the panel before it settles", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 240, 1 / 240);
    const open = springTrace(0, 1, OPEN, 240, 1 / 240);
    shots.forEach((shot, i) => expect(shot.grown, `frame ${i}`).toBeCloseTo(open[i]!, 9));
    const most = shots.reduce((a, b) => (b.grown > a.grown ? b : a));
    expect(most.grown).toBeGreaterThan(1.031);
    expect(most.grown).toBeLessThan(1.032);
    // Past the panel's box on every side.
    expect(most.body.width).toBeGreaterThan(PANEL.width + 5);
    expect(most.body.height).toBeGreaterThan(PANEL.height + 4);
    expect(most.body.x).toBeLessThan(PANEL.x - 2);
    expect(most.body.y).toBeGreaterThan(PANEL.y + 1);
    expect(last(shots).grown).toBe(1);
  });

  it("stays a pill until it is 0.78 open, and squares its corners off to the panel's from there", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 1200, 1 / 1000);
    const pill = (shot: MenuShot) => Math.min(shot.body.width, shot.body.height) / 2;
    const crossing = shots.findIndex((shot) => shot.grown > 0.78);
    // 0.129 s in.
    expect(crossing).toBe(128);
    for (const shot of shots.slice(0, crossing)) expect(shot.radius).toBeCloseTo(pill(shot), 9);
    // The frame it passes 0.78 in, the corners have only just begun.
    expect(pill(shots[crossing]!) - shots[crossing]!.radius).toBeGreaterThan(0);
    expect(pill(shots[crossing]!) - shots[crossing]!.radius).toBeLessThan(0.01);
    // A tenth of a second on they are well under a pill's, and at the end they are the panel's.
    expect(shots[crossing + 100]!.radius).toBeLessThan(pill(shots[crossing + 100]!) - 20);
    expect(last(shots).radius).toBe(22);
    // The corner spring passes its end by a hair; the corners do not go under the panel's for it.
    for (const shot of shots.slice(crossing)) expect(shot.radius).toBeGreaterThanOrEqual(22);
    const corners = springTrace(1, 0, CORNERS, 1200 - crossing, 1 / 1000);
    expect(Math.min(...corners)).toBeLessThan(-0.0005);
  });

  it("squares the corners off on the corner spring of the table, from where it passed 0.78", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const dt = 1 / 4000;
    const shots = menuShots(morph, 2000, dt);
    const crossing = shots.findIndex((shot) => shot.grown > 0.78);
    const corners = springTrace(1, 0, CORNERS, 2000, dt);
    for (let i = crossing + 1; i < shots.length; i += 40) {
      const shot = shots[i]!;
      const pill = Math.min(shot.body.width, shot.body.height) / 2;
      // Within the part of one short frame it started in: a few hundredths of a px here.
      expect(Math.abs(shot.radius - lerp(22, pill, clamp01(corners[i - crossing - 1]!)))).toBeLessThan(0.05);
    }
  });

  it("is a pill throughout when the panel's corners are no smaller than a pill's", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    for (let i = 0; i < 150; i += 1) {
      morph.advance(FRAME);
      const frame = morph.frame({ ...AT, radius: 400 });
      expect(frame.radius).toBeCloseTo(Math.min(frame.body.width, frame.body.height) / 2, 9);
    }
  });

  it("lets go of the button's face at once, on the trigger spring, and never shows less than none", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 120);
    const trigger = springTrace(1, 0, TRIGGER_OPEN, 120);
    shots.forEach((shot, i) => expect(shot.face, `frame ${i}`).toBeCloseTo(clamp01(trigger[i]!), 9));
    expect(shots[0]!.face).toBeLessThan(1);
    // The spring dips 2% under nothing; the face stops at none.
    expect(Math.min(...trigger)).toBeLessThan(-0.015);
    expect(Math.min(...shots.map((shot) => shot.face))).toBe(0);
    // Gone long before the corners start: the menu is not yet 0.78 open.
    const gone = shots.findIndex((shot) => shot.face === 0);
    expect(shots[gone]!.grown).toBeLessThan(0.78);
  });

  it("brings its content in from 1.24 of its size, fading in on the label spring", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 150);
    const scale = springTrace(1.24, 1, CONTENT_SCALE, 150);
    const label = springTrace(0, 1, LABEL_OPEN, 150);
    shots.forEach((shot, i) => {
      expect(shot.content.scale, `scale ${i}`).toBeCloseTo(scale[i]!, 9);
      expect(shot.content.alpha, `alpha ${i}`).toBeCloseTo(label[i]!, 9);
      expect(shot.content.alpha).toBeLessThanOrEqual(1);
    });
    // The scale bounces under its size before it settles.
    expect(Math.min(...shots.map((shot) => shot.content.scale))).toBeLessThan(0.995);
    expect(last(shots).content).toEqual({ alpha: 1, scale: 1, x: 0, y: 0, blur: 0 });
  });

  it("keeps the middle of its content's top edge on the middle of the glass's", () => {
    for (const at of [AT, ELSEWHERE]) {
      const morph = createGlassMenuMorph();
      morph.aim(true);
      const opening = menuShots(morph, 60, FRAME, at);
      morph.aim(false);
      for (const shot of [...opening, ...menuShots(morph, 30, FRAME, at)]) {
        const top = { x: shot.body.x + shot.body.width / 2, y: shot.body.y };
        expect(shot.content.x).toBeCloseTo(top.x - (at.panel.x + at.panel.width / 2), 9);
        expect(shot.content.y).toBeCloseTo(top.y - at.panel.y, 9);
      }
    }
  });

  it("blurs its content only while it fades in, by whole px: 3, 2, 1, none", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    const shots = menuShots(morph, 400, 1 / 1000);
    for (const shot of shots) {
      // 3.4 px for no content at all, less as it comes, and none while it is too faint to see.
      const blur = shot.content.alpha >= 0.01 ? Math.round(3.4 * (1 - shot.content.alpha)) : 0;
      expect(shot.content.blur).toBe(blur);
    }
    expect(shots[0]!.content.alpha).toBeLessThan(0.01);
    expect(changes(shots.map((shot) => shot.content.blur))).toEqual([0, 3, 2, 1, 0]);
  });
});

describe("a menu closing", () => {
  it("is the reference's, frame for frame, until it is the button again", () => {
    const beside = menuBeside().aim(true, true).aim(false).run(1);
    expect(beside.morph.advance(FRAME)).toBe(false);
    expect(beside.morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
  });

  it.each([
    ["1/2000", 1 / 2000],
    ["1/240", 1 / 240],
    ["1/60", 1 / 60],
    ["1/30", 1 / 30],
    ["1/12", 1 / 12],
    ["1/4", 0.25],
    ["2", 2],
  ])("is the reference's in frames of %s s", (_name, dt) => {
    menuBeside().aim(true, true).aim(false).run(2, dt);
  });

  it("is the reference's in uneven frames, between boxes placed otherwise", () => {
    const beside = menuBeside(ELSEWHERE).aim(true, true).aim(false);
    for (const dt of [0.004, 0.031, 0.0005, 0.016, 0.07, 0.002, 0.045, 0.008, 0.13, 0.6]) beside.step(dt);
  });

  it("shrinks on the close spring of the table, its content leaving on theirs", () => {
    const morph = openMenu();
    morph.aim(false);
    const shots = menuShots(morph, 30);
    const open = springTrace(1, 0, CLOSE, 30);
    const scale = springTrace(1, 0.86, CONTENT_SCALE, 30);
    const label = springTrace(1, 0, LABEL_CLOSE, 30);
    shots.forEach((shot, i) => {
      expect(shot.grown, `grown ${i}`).toBeCloseTo(open[i]!, 9);
      expect(shot.content.scale, `scale ${i}`).toBeCloseTo(scale[i]!, 9);
      expect(shot.content.alpha, `alpha ${i}`).toBeCloseTo(label[i]!, 9);
      expect(shot.content.blur).toBe(0);
    });
    // The content is all but gone in a tenth of a second, at alphas an opening menu is blurred at.
    expect(shots[5]!.content.alpha).toBeGreaterThan(0.2);
    expect(shots[5]!.content.alpha).toBeLessThan(0.6);
    expect(shots[12]!.content.alpha).toBeLessThan(0.03);
  });

  it("rounds its corners back at once, on the corner spring of the table", () => {
    const morph = openMenu();
    morph.aim(false);
    const shots = menuShots(morph, 40);
    const corners = springTrace(0, 1, CORNERS, 40);
    shots.forEach((shot, i) => {
      const pill = Math.min(shot.body.width, shot.body.height) / 2;
      // Towards a pill, from the panel's corners or a pill's, whichever is the smaller by then.
      expect(shot.radius, `frame ${i}`).toBeCloseTo(lerp(Math.min(pill, 22), pill, corners[i]!), 9);
    });
    expect(shots[0]!.radius).toBeGreaterThan(22);
    expect(shots[0]!.grown).toBeGreaterThan(0.78);
  });

  it("keeps the button's face away until it is under 0.44 open", () => {
    const morph = openMenu();
    morph.aim(false);
    const shots = menuShots(morph, 500, 1 / 1000);
    const crossing = shots.findIndex((shot) => shot.grown < 0.44);
    // 0.12 s in.
    expect(crossing).toBe(119);
    for (const shot of shots.slice(0, crossing)) expect(shot.face).toBe(0);
    // The frame it passes 0.44 in, the face has only just begun to come back.
    expect(shots[crossing]!.face).toBeGreaterThan(0);
    expect(shots[crossing]!.face).toBeLessThan(0.001);
    expect(shots[crossing + 60]!.face).toBeGreaterThan(0.5);
  });

  it("brings the face back on the trigger spring of the table, from where it passed 0.44", () => {
    const morph = openMenu();
    morph.aim(false);
    const dt = 1 / 4000;
    const shots = menuShots(morph, 1200, dt);
    const crossing = shots.findIndex((shot) => shot.grown < 0.44);
    const trigger = springTrace(0, 1, TRIGGER_CLOSE, 1200, dt);
    for (let i = crossing + 1; i < shots.length; i += 40) {
      // Within the part of one short frame it started in.
      expect(Math.abs(shots[i]!.face - clamp01(trigger[i - crossing - 1]!))).toBeLessThan(0.004);
    }
    // The spring swings 6% past whole; the face stops at whole.
    expect(Math.max(...trigger)).toBeGreaterThan(1.05);
    expect(Math.max(...shots.map((shot) => shot.face))).toBe(1);
  });

  it("is the button again once it is 0.006 open or under and its face within 0.012 of whole", () => {
    const morph = openMenu();
    morph.aim(false);
    const shots = menuShots(morph, 120);
    const closed = shots.findIndex((shot) => !shot.moving);
    // About 0.36 s in.
    expect(closed).toBeGreaterThan(38);
    expect(closed).toBeLessThan(48);
    expect(shots[closed]).toMatchObject(BUTTON_AGAIN);
    // Put there, not arrived: its content was still on its way to its exit.
    const before = shots[closed - 1]!;
    expect(before.moving).toBe(true);
    expect(Math.abs(before.content.scale - 0.86)).toBeGreaterThan(0.001);
    expect(springTrace(1, 0.86, CONTENT_SCALE, closed + 30).slice(closed)).not.toContain(0.86);
    // Every spring is at rest from then on: nothing moves, and nothing is said to.
    for (const shot of shots.slice(closed)) expect(shot).toEqual({ ...shots[closed]!, moving: false });
  });

  it("is a pill again the frame it closes, whatever corners the panel has", () => {
    const morph = openMenu();
    morph.aim(false);
    let frames = 0;
    while (morph.advance(FRAME)) frames += 1;
    expect(frames).toBeLessThan(60);
    // The corner spring is put back with the rest: it had not rested either.
    expect(last(springTrace(0, 1, CORNERS, frames + 1))).not.toBe(1);
    expect(morph.frame({ ...AT, radius: 4 }).radius).toBe(20);
    expect(morph.frame({ ...AT, radius: 0 }).radius).toBe(20);
  });

  it("is not the button again while it is more than 0.006 open, however whole its face", () => {
    // Opened for 4 ms and closed: the face is back long before the glass.
    const { morph, reference } = turnedBack(0.004);
    const dt = 1 / 2000;
    let faceWholeFirst = false;
    for (let i = 0; i < 2000; i += 1) {
      stepReferenceMenu(reference, dt);
      const face = Math.abs(1 - reference.trigger.value);
      const closed = reference.open.value <= 0.006 && face < 0.012;
      expect(morph.advance(dt), `frame ${i}`).toBe(!closed);
      if (closed) break;
      if (face < 0.006 && reference.open.value <= 0.012) faceWholeFirst = true;
    }
    expect(faceWholeFirst).toBe(true);
    // The frame it closed in, it was within the 0.006, and not by much.
    expect(reference.open.value).toBeGreaterThan(0.003);
    expect(reference.open.value).toBeLessThanOrEqual(0.006);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
  });

  it("is not the button again while its face is 0.012 or more past whole, however closed it is", () => {
    // Opened for 0.14 s and closed: the glass is back before the face has settled.
    const { morph, reference } = turnedBack(0.14);
    const dt = 1 / 2000;
    let glassClosedFirst = false;
    for (let i = 0; i < 2000; i += 1) {
      stepReferenceMenu(reference, dt);
      const face = reference.trigger.value - 1;
      const closed = reference.open.value <= 0.006 && Math.abs(face) < 0.012;
      expect(morph.advance(dt), `frame ${i}`).toBe(!closed);
      if (closed) break;
      if (reference.open.value <= 0.003 && face >= 0.012 && face < 0.024) glassClosedFirst = true;
    }
    expect(glassClosedFirst).toBe(true);
    expect(reference.trigger.value - 1).toBeGreaterThan(0.006);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
  });

  it("is the button again at once when it had barely opened: every spring is put back", () => {
    // Opened for 3 ms: 0.002 open, its face 0.008 short of whole, a trace of content.
    const { morph, reference } = turnedBack(0.003);
    const barely = morph.frame(AT);
    expect(barely.grown).toBeGreaterThan(0.001);
    expect(barely.face).toBeLessThan(0.994);
    expect(barely.face).toBeGreaterThan(0.988);
    expect(barely.content.alpha).toBeGreaterThan(0.001);
    stepReferenceMenu(reference, 1 / 2000);
    expect(reference.open.value).toBeGreaterThan(0.001);
    expect(reference.open.value).toBeLessThan(0.003);
    expect(1 - reference.trigger.value).toBeGreaterThan(0.006);
    expect(1 - reference.trigger.value).toBeLessThan(0.012);
    expect(morph.advance(1 / 2000)).toBe(false);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
    // None of them carries on from where it was, or at the speed it had.
    const closed = morph.frame(AT);
    for (const shot of menuShots(morph, 20)) expect(shot).toEqual({ ...closed, moving: false });
  });

  it("is never less than the button: closed a little past nothing, it is the button's box", () => {
    const { morph, reference } = menuBeside().aim(true, true).aim(false);
    const dt = 1 / 1000;
    let past = 0;
    for (let i = 0; i < 400; i += 1) {
      const moving = stepReferenceMenu(reference, dt);
      const under = reference.open.value < 0;
      if (referenceMenuClosed(reference)) break;
      expect(morph.advance(dt)).toBe(moving);
      const frame = morph.frame(AT);
      expect(frame.grown).toBeGreaterThanOrEqual(0);
      expect(frame.body.width).toBeGreaterThanOrEqual(BUTTON.width);
      expect(frame.body.height).toBeGreaterThanOrEqual(BUTTON.height);
      if (!under) continue;
      past += 1;
      expect(frame.grown).toBe(0);
      expect(frame.body).toEqual(BUTTON);
      expect(frame.radius).toBe(20);
    }
    // The close spring does pass nothing before the face has settled.
    expect(past).toBeGreaterThan(2);
  });

  it("is closed already if it was never opened", () => {
    const morph = createGlassMenuMorph();
    morph.aim(false);
    expect(morph.opening).toBe(false);
    expect(morph.advance(FRAME)).toBe(false);
    expect(morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
  });
});

describe("a menu that has closed, opened again", () => {
  // The reference drops a menu's springs when it has closed (`onClosed` in `react/menu.tsx` and
  // `react/popover.tsx` sets `morph.current = null`) and makes new ones for the next opening
  // (`createMorph`), so content always comes in from 1.24 of its size. The port keeps the machine,
  // so it puts the content's scale back there when it has closed, not at its exit (0.86).
  it("brings its content in from 1.24 of its size, as the first time", () => {
    const morph = openMenu();
    morph.aim(false);
    expect(last(menuShots(morph, 120)).moving).toBe(false);
    morph.aim(true);
    expect(morph.frame(AT).content.scale).toBeCloseTo(1.24, 9);
  });

  // The same after a close that was aimed at once, which is how a menu that mounts closed is
  // first aimed.
  it("brings its content in from 1.24 of its size after a close at once, too", () => {
    const morph = createGlassMenuMorph();
    morph.aim(false, true);
    morph.aim(true);
    expect(morph.frame(AT).content.scale).toBeCloseTo(1.24, 9);
  });

  it("grows, loses its face and squares its corners as the first time", () => {
    const morph = openMenu();
    morph.aim(false);
    // Opened again the frame it closes: nothing is still on its way from before.
    let frames = 0;
    while (morph.advance(FRAME)) frames += 1;
    expect(frames).toBeLessThan(60);
    morph.aim(true);
    const fresh = createGlassMenuMorph();
    fresh.aim(true);
    const again = menuShots(morph, 180);
    const first = menuShots(fresh, 180);
    again.forEach((shot, i) => {
      const want = first[i]!;
      // All but the size of its content, and so when it has rested: see above.
      expectMenuFrame(shot, want, `frame ${i}:`, false);
    });
    expect(last(again).moving).toBe(false);
  });
});

describe("a menu turned round in the middle of a flight", () => {
  it("does not jump: the frame after the aim is the frame before it", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    menuShots(morph, 60, 1 / 1000);
    const before = morph.frame(AT);
    expect(before.content.blur).toBe(2);
    morph.aim(false);
    expect(morph.opening).toBe(false);
    // All that changes is that its content, now leaving, is not blurred.
    expect(morph.frame(AT)).toEqual({ ...before, content: { ...before.content, blur: 0 } });

    menuShots(morph, 20, 1 / 1000);
    const leaving = morph.frame(AT);
    morph.aim(true);
    expect(morph.opening).toBe(true);
    const back = morph.frame(AT);
    expect(back.content.blur).toBeGreaterThan(0);
    expect({ ...back, content: { ...back.content, blur: 0 } }).toEqual(leaving);
  });

  it("keeps its speed: told to close, it goes on growing for a moment", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    menuShots(morph, 100, 1 / 1000);
    const before = morph.frame(AT);
    expect(before.grown).toBeGreaterThan(0.5);
    morph.aim(false);
    expect(morph.advance(1 / 1000)).toBe(true);
    const after = morph.frame(AT);
    // From a standstill it would shrink.
    expect(after.grown).toBeGreaterThan(before.grown);
    expect(after.body.width).toBeGreaterThan(before.body.width);
    expect(after.content.alpha).toBeGreaterThan(before.content.alpha);
    // And then it turns.
    expect(last(menuShots(morph, 100, 1 / 1000)).grown).toBeLessThan(before.grown);
  });

  it("holds the face where it was until the glass is under 0.44 open again", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    // 0.05 s in the face is going fast, and the glass is a fifth open.
    menuShots(morph, 50, 1 / 1000);
    morph.aim(true);
    menuShots(morph, 50, 1 / 1000);
    const held = morph.frame(AT);
    expect(held.grown).toBeGreaterThan(0.44);
    morph.aim(false);
    for (const shot of menuShots(morph, 400, 1 / 1000)) {
      if (shot.grown < 0.44) break;
      expect(shot.face).toBe(held.face);
    }
  });

  it("says it is moving for as long as anything is: the glass can be the last to rest", () => {
    // Open, closed for one short frame and opened again: the content settles before the glass does.
    const morph = openMenu();
    morph.aim(false);
    morph.advance(1 / 240);
    morph.aim(true);
    const shots = menuShots(morph, 240, 1 / 240);
    const rested = shots.findIndex((shot) => !shot.moving);
    expect(rested).toBeGreaterThan(100);
    // The frame before, the content was in place and the glass was not, by a hair.
    const before = shots[rested - 1]!;
    expect(before.content.alpha).toBe(1);
    expect(before.content.scale).toBe(1);
    expect(before.grown).not.toBe(1);
    expect(before.grown).toBeCloseTo(1, 4);
    // Nothing moves once it has said it rests.
    expect(shots[rested]).toEqual({ ...OPEN_MENU, moving: false });
    for (const shot of shots.slice(rested)) expect(shot).toEqual(shots[rested]);
  });

  it("is the reference's through openings and closings cut short, in frames of all lengths", () => {
    menuBeside()
      .aim(true)
      .run(0.2)
      .aim(false)
      .run(0.1, 1 / 60)
      .aim(true)
      .run(0.05, 1 / 240)
      .aim(false)
      .run(0.06, 1 / 30)
      .aim(true)
      .run(0.3, 1 / 1000)
      .aim(false)
      .run(0.021, 0.007)
      .aim(true)
      .run(0.15, 0.05)
      .aim(false)
      .run(1.2);
  });

  it.each([0.001, 0.004, 0.01, 0.03, 0.08, 0.14, 0.2, 0.3, 0.6])(
    "is the reference's when it is closed %s s into its opening",
    (seconds) => {
      const beside = menuBeside()
        .aim(true)
        .step(seconds)
        .aim(false)
        .run(1.2, 1 / 2000);
      expect(beside.morph.advance(FRAME)).toBe(false);
      expect(beside.morph.frame(AT)).toMatchObject(BUTTON_AGAIN);
    },
  );

  it.each([0.02, 0.04, 0.05, 0.06, 0.1, 0.119, 0.121, 0.2, 0.34])(
    "is the reference's when it is opened again %s s into its closing",
    (seconds) => {
      const beside = menuBeside()
        .aim(true, true)
        .aim(false)
        .step(seconds)
        .aim(true)
        .run(1.5, 1 / 500);
      expect(beside.morph.advance(FRAME)).toBe(false);
      expect(beside.morph.frame(AT)).toEqual(OPEN_MENU);
    },
  );
});

describe("a menu's frame", () => {
  it("is never under 1 px wide or high: a box that was not measured is a dot", () => {
    const nowhere = { x: 5, y: 6, width: 0, height: 0 };
    const morph = createGlassMenuMorph();
    const dot = morph.frame({ button: nowhere, panel: PANEL, radius: 22 });
    expect(dot.body).toEqual({ x: 5, y: 6, width: 1, height: 1 });
    expect(dot.radius).toBe(0.5);
    // The content's top edge is on the dot's, which is 1 px wide.
    expect(dot.content.x).toBe(5 + 0.5 - 12 - 110);
    morph.aim(true, true);
    const point = morph.frame({ button: BUTTON, panel: nowhere, radius: 22 });
    expect(point.body).toEqual({ x: 5, y: 6, width: 1, height: 1 });
    expect(point.radius).toBe(0.5);
    expect(point.content.x).toBe(0.5);
    // Each side on its own.
    expect(
      morph.frame({ button: BUTTON, panel: { x: 0, y: 0, width: 0.25, height: 80 }, radius: 22 }).body,
    ).toEqual({ x: 0, y: 0, width: 1, height: 80 });
    expect(
      morph.frame({ button: BUTTON, panel: { x: 0, y: 0, width: 80, height: -3 }, radius: 22 }).body,
    ).toEqual({
      x: 0,
      y: 0,
      width: 80,
      height: 1,
    });
  });

  it("is asked, not told: asking moves nothing, changes nothing it is given, and each answer is the asker's own", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    morph.advance(0.15);
    const at = structuredClone(AT);
    const first = morph.frame(at);
    expect(at).toEqual(AT);
    const copy = structuredClone(first);
    first.body.x = 999;
    first.content.scale = 7;
    expect(morph.frame(at)).toEqual(copy);
    expect(morph.frame(at)).not.toBe(morph.frame(at));
    expect(morph.frame(at).body).not.toBe(at.button);

    // At rest too: the boxes it is given are not handed back to be changed.
    morph.aim(true, true);
    const open = morph.frame(at);
    open.body.width = 1;
    morph.aim(false, true);
    const closed = morph.frame(at);
    closed.body.width = 1;
    expect(at).toEqual(AT);
  });

  it("does not move in a frame of no time, though it is still on its way", () => {
    const morph = createGlassMenuMorph();
    morph.aim(true);
    morph.advance(0.15);
    const before = morph.frame(AT);
    expect(before.grown).toBeGreaterThan(0.78);
    expect(morph.advance(0)).toBe(true);
    expect(morph.advance(-1)).toBe(true);
    expect(morph.advance(Number.NaN)).toBe(true);
    expect(morph.frame(AT)).toEqual(before);
  });

  it("is where it would be after that long, in one frame or in many, short of 0.78 and 0.44", () => {
    // Opening it is 0.78 open 0.129 s in; closing, 0.44 open 0.12 s in.
    for (const [start, seconds] of [
      [(morph: GlassMenuMorph) => morph.aim(true), 0.12],
      [(morph: GlassMenuMorph) => (morph.aim(true, true), morph.aim(false)), 0.11],
    ] as const) {
      const once = createGlassMenuMorph();
      start(once);
      expect(once.advance(seconds)).toBe(true);
      const many = createGlassMenuMorph();
      start(many);
      menuShots(many, 300, seconds / 300);
      expectMenuFrame(once.frame(AT), many.frame(AT), `${seconds} s:`);
    }
  });

  it.each([
    ["1/30", 1 / 30, 0.5, 0.02],
    ["1/60", 1 / 60, 0.15, 0.006],
    ["1/120", 1 / 120, 0.06, 0.002],
  ])(
    "in frames of %s s is where short frames have it, past 0.78 and 0.44, within a part of a px and of a face",
    (_name, dt, px, face) => {
      const fine = 32;
      for (const closing of [false, true]) {
        const slow = createGlassMenuMorph();
        const fast = createGlassMenuMorph();
        for (const morph of [slow, fast]) {
          if (closing) morph.aim(true, true);
          morph.aim(!closing);
        }
        let furthest = 0;
        for (let i = 0; i < Math.round(0.34 / dt); i += 1) {
          slow.advance(dt);
          for (let j = 0; j < fine; j += 1) fast.advance(dt / fine);
          const a = slow.frame(AT);
          const b = fast.frame(AT);
          // The glass and the content are on springs that take a frame of any length.
          expectRect(a.body, b.body);
          expect(a.grown).toBeCloseTo(b.grown, 9);
          expect(a.content.alpha).toBeCloseTo(b.content.alpha, 9);
          expect(a.content.scale).toBeCloseTo(b.content.scale, 9);
          expect(a.content.x).toBeCloseTo(b.content.x, 9);
          expect(a.content.y).toBeCloseTo(b.content.y, 9);
          expect(a.content.blur).toBe(b.content.blur);
          // The corners and the face start in the middle of a frame, which is split there.
          expect(Math.abs(a.radius - b.radius)).toBeLessThan(px);
          expect(Math.abs(a.face - b.face)).toBeLessThan(face);
          furthest = Math.max(furthest, Math.abs(a.radius - b.radius), Math.abs(a.face - b.face));
        }
        // Not the same to the last digit: the split is by a straight line through the frame.
        expect(furthest).toBeGreaterThan(0);
      }
    },
  );

  it("starts the corners later in a slow frame than the frame's start: only for the part past 0.78", () => {
    // One frame of a twentieth of a second, from 0.1 s in, passes 0.78 at 0.129 s.
    const morph = createGlassMenuMorph();
    morph.aim(true);
    morph.advance(0.1);
    const before = morph.frame(AT).grown;
    morph.advance(0.05);
    const frame = morph.frame(AT);
    const pill = Math.min(frame.body.width, frame.body.height) / 2;
    // The share of the frame past the threshold, by a straight line between its two ends.
    const part = (0.05 * (frame.grown - 0.78)) / (frame.grown - before);
    expect(part).toBeGreaterThan(0.01);
    expect(part).toBeLessThan(0.03);
    const [corners] = springTrace(1, 0, CORNERS, 1, part);
    expect(frame.radius).toBeCloseTo(lerp(22, pill, corners!), 9);
    // A whole frame of squaring off would have gone ten times as far.
    const [whole] = springTrace(1, 0, CORNERS, 1, 0.05);
    expect(pill - frame.radius).toBeLessThan((pill - lerp(22, pill, whole!)) / 5);
  });

  it("brings the face back later in a slow frame than the frame's start: only for the part past 0.44", () => {
    // One frame of a twentieth of a second, from 0.09 s in, passes 0.44 at 0.12 s.
    const morph = openMenu();
    morph.aim(false);
    morph.advance(0.09);
    const before = morph.frame(AT).grown;
    morph.advance(0.05);
    const frame = morph.frame(AT);
    const part = (0.05 * (frame.grown - 0.44)) / (frame.grown - before);
    expect(part).toBeGreaterThan(0.01);
    expect(part).toBeLessThan(0.03);
    const [trigger] = springTrace(0, 1, TRIGGER_CLOSE, 1, part);
    expect(frame.face).toBeCloseTo(trigger!, 9);
    const [whole] = springTrace(0, 1, TRIGGER_CLOSE, 1, 0.05);
    expect(frame.face).toBeLessThan(whole! / 3);
  });
});
