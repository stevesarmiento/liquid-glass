import { describe, expect, it } from "vitest";

import { SWITCH_THUMB } from "./motion";
import { rubberBand } from "./spring";
import {
  createGlassThumbSwitchMachine,
  type GlassThumbSwitchFrame,
  type GlassThumbSwitchLayout,
} from "./switch-machine";

const FRAME = 1 / 120;
/** A switch 60 px wide whose thumb travels 28 px: its halves meet at x = 30. */
const LAYOUT: GlassThumbSwitchLayout = { width: 60, travel: 28, rtl: false };
/** Presses in the off half and in the on half of a left-to-right switch. */
const OFF_SIDE = 10;
const ON_SIDE = 50;

/** A machine on a clock: `run` advances it frame by frame and keeps every frame. */
function harness(
  checked = false,
  options: {
    layout?: Partial<GlassThumbSwitchLayout>;
    reducedMotion?: () => boolean;
    deformation?: () => boolean;
  } = {},
) {
  const machine = createGlassThumbSwitchMachine(
    checked,
    options.reducedMotion || options.deformation
      ? { reducedMotion: options.reducedMotion, deformation: options.deformation }
      : undefined,
  );
  machine.layout({ ...LAYOUT, ...options.layout });
  let now = 0;
  const frames: GlassThumbSwitchFrame[] = [];
  const step = (): GlassThumbSwitchFrame => {
    now += FRAME * 1000;
    const frame = machine.advance(FRAME, now);
    frames.push(frame);
    return frame;
  };
  return {
    machine,
    frames,
    get now() {
      return now;
    },
    step,
    /** Advances by `seconds` and returns the last frame. */
    run(seconds: number): GlassThumbSwitchFrame {
      let frame = step();
      for (let i = 1; i < Math.round(seconds / FRAME); i += 1) frame = step();
      return frame;
    },
    /** Advances until `now` is at least `ms`. */
    runTo(ms: number): GlassThumbSwitchFrame {
      let frame = step();
      while (now < ms - 1e-6) frame = step();
      return frame;
    },
  };
}

describe("createGlassThumbSwitchMachine", () => {
  describe("at rest", () => {
    it("an unchecked switch sits at its off place, down, with nothing moving", () => {
      const { step, machine } = harness(false);
      expect(step()).toEqual({ progress: 0, stretch: 0, moving: false, position: 0, offset: 0, on: false });
      expect(machine.pressed).toBe(false);
      expect(machine.dragging).toBe(false);
    });

    it("a checked switch sits a travel away", () => {
      const { step } = harness(true);
      expect(step()).toEqual({ progress: 0, stretch: 0, moving: false, position: 1, offset: 28, on: true });
    });

    it("stays there however long nothing happens", () => {
      const h = harness(true);
      h.run(2);
      expect(h.frames.every((frame) => !frame.moving && frame.position === 1 && frame.progress === 0)).toBe(
        true,
      );
    });
  });

  describe("setChecked", () => {
    it("carries the thumb across on a spring, down, and comes to rest exactly there", () => {
      const h = harness(false);
      h.machine.setChecked(true);

      const first = h.step();
      expect(first.on).toBe(true);
      expect(first.moving).toBe(true);
      expect(first.position).toBeGreaterThan(0);
      expect(first.position).toBeLessThan(0.1);

      const last = h.run(1.5);
      expect(last).toEqual({ progress: 0, stretch: 0, moving: false, position: 1, offset: 28, on: true });
      // The thumb was never lifted or stretched: nothing pressed it.
      expect(h.frames.every((frame) => frame.progress === 0 && frame.stretch === 0)).toBe(true);
      // It arrives in about a third of a second, a little past the far end on the way.
      const arrived = h.frames.findIndex((frame) => frame.position >= 1);
      expect(arrived * FRAME).toBeGreaterThan(0.15);
      expect(arrived * FRAME).toBeLessThan(0.4);
      expect(Math.max(...h.frames.map((frame) => frame.position))).toBeLessThan(1.02);
    });

    it("comes back the same way", () => {
      const h = harness(true);
      h.machine.setChecked(false);
      expect(h.step().on).toBe(false);
      const last = h.run(1.5);
      expect(last.position).toBe(0);
      expect(last.offset).toBeCloseTo(0, 12);
      expect(last.moving).toBe(false);
    });

    it("jumps when told not to animate, even mid-flight", () => {
      const h = harness(false);
      h.machine.setChecked(true, false);
      expect(h.step()).toMatchObject({ position: 1, offset: 28, on: true, moving: false });

      h.machine.setChecked(false);
      h.run(0.05);
      h.machine.setChecked(true, false);
      expect(h.step()).toMatchObject({ position: 1, on: true, moving: false });
    });

    it("asks for nothing when the thumb is already there", () => {
      const h = harness(true);
      h.machine.setChecked(true);
      expect(h.step().moving).toBe(false);
    });

    it("turns around mid-flight without a jump", () => {
      const h = harness(false);
      h.machine.setChecked(true);
      const before = h.run(0.08);
      h.machine.setChecked(false);
      const after = h.step();
      expect(Math.abs(after.position - before.position)).toBeLessThan(0.08);
      expect(after.on).toBe(false);
      expect(h.run(1.5).position).toBe(0);
    });
  });

  describe("a tap", () => {
    it.each([
      ["off, tapped on its own half", false, OFF_SIDE],
      ["off, tapped on the far half", false, ON_SIDE],
      ["on, tapped on its own half", true, ON_SIDE],
      ["on, tapped on the far half", true, OFF_SIDE],
    ])("a switch that is %s toggles", (_name, checked, x) => {
      const h = harness(checked);
      h.machine.press(x, h.now);
      h.run(0.05);
      expect(h.machine.release(true, h.now)).toBe(!checked);

      const last = h.run(1.5);
      expect(last.position).toBe(checked ? 0 : 1);
      expect(last.progress).toBe(0);
      expect(last.moving).toBe(false);
    });

    it("lifts the thumb, carries the lifted lens across, and sets it down on the other side", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      expect(h.machine.pressed).toBe(true);
      expect(h.machine.dragging).toBe(true);
      // The thumb does not move while it is only pressed.
      const held = h.run(0.05);
      expect(held.position).toBe(0);
      expect(held.progress).toBeGreaterThan(0);

      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.machine.pressed).toBe(false);
      expect(h.machine.dragging).toBe(false);

      const start = h.frames.length;
      h.run(1.5);
      const after = h.frames.slice(start);
      // Fully lifted while it crosses.
      const crossing = after.filter((frame) => frame.position > 0.2 && frame.position < 0.8);
      expect(crossing.length).toBeGreaterThan(3);
      expect(crossing.every((frame) => frame.progress > 0.9)).toBe(true);
      // And it stretches along its path while it moves, never past the limit.
      expect(Math.max(...after.map((frame) => frame.stretch))).toBeGreaterThan(0.02);
      for (const frame of h.frames) {
        expect(frame.stretch).toBeLessThanOrEqual(SWITCH_THUMB.stretchMax);
        expect(frame.stretch).toBeGreaterThanOrEqual(-SWITCH_THUMB.stretchMax);
        expect(frame.progress).toBeGreaterThanOrEqual(0);
        expect(frame.progress).toBeLessThanOrEqual(1);
      }
      expect(after[after.length - 1]).toMatchObject({ position: 1, progress: 0, stretch: 0, moving: false });
    });

    it("shows the checked state it was given until it is told the new one", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.release(true, h.now);
      // The thumb is on its way; the caller decides whether the value changes.
      expect(h.run(0.5).on).toBe(false);
      h.machine.setChecked(true);
      expect(h.run(0.5)).toMatchObject({ on: true, position: 1 });
    });

    it("a move within the slop is still a tap", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + SWITCH_THUMB.dragSlop);
      h.machine.drag(OFF_SIDE - SWITCH_THUMB.dragSlop);
      const frame = h.run(0.1);
      expect(frame.position).toBe(0);
      expect(frame.on).toBe(false);
      expect(h.machine.release(true, h.now)).toBe(true);
    });
  });

  describe("a quick tap stays lifted", () => {
    it("for the minimum lift time, so the thumb is glass all the way across", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      h.machine.release(true, 20);

      const justBefore = h.runTo(SWITCH_THUMB.minLiftMs - 10);
      expect(justBefore.progress).toBe(1);
      expect(justBefore.moving).toBe(true);

      const justAfter = h.runTo(SWITCH_THUMB.minLiftMs + 40);
      expect(justAfter.progress).toBeLessThan(1);
      expect(justAfter.progress).toBeGreaterThan(0);

      expect(h.runTo(1500)).toMatchObject({ progress: 0, moving: false, position: 1 });
    });

    it("counts as moving while it waits to fall, though nothing else is", () => {
      // No travel: the thumb has nowhere to go, so only the lift is left.
      const h = harness(false, { layout: { travel: 0 } });
      h.machine.press(OFF_SIDE, 0);
      h.machine.release(false, 5);
      const waiting = h.runTo(SWITCH_THUMB.minLiftMs - 20);
      expect(waiting.progress).toBe(1);
      expect(waiting.moving).toBe(true);
      expect(h.runTo(1500).moving).toBe(false);
    });

    it("a press held longer than that falls as soon as it is let go", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      const held = h.runTo(500);
      expect(held.progress).toBe(1);
      // Pressed and still: nothing to animate.
      expect(held.moving).toBe(false);

      h.machine.release(true, h.now);
      const falling = h.run(0.05);
      expect(falling.progress).toBeLessThan(0.95);
      expect(falling.moving).toBe(true);
    });

    it("the fall starts at the minimum lift time even when a frame straddles it", () => {
      const fine = harness(false);
      fine.machine.press(OFF_SIDE, 0);
      fine.machine.release(true, 20);
      const reference = fine.runTo(250);

      const coarse = createGlassThumbSwitchMachine(false);
      coarse.layout(LAYOUT);
      coarse.press(OFF_SIDE, 0);
      coarse.release(true, 20);
      coarse.advance(0.1, 100);
      coarse.advance(0.1, 190);
      // One frame from before the lift-off to 50 ms after it.
      const frame = coarse.advance(0.06, 250);

      expect(frame.progress).toBeLessThan(1);
      expect(frame.progress).toBeCloseTo(reference.progress, 6);
    });

    it("a release that comes after the minimum lift time is not moved back to it", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      h.runTo(300);
      h.machine.release(true, h.now + 100);
      // Not yet: the release is 100 ms ahead of the clock.
      expect(h.run(0.05).progress).toBe(1);
      expect(h.run(0.1).progress).toBeLessThan(1);
    });
  });

  describe("a drag", () => {
    it("the thumb follows the pointer, a travel's worth per travel", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 14);
      const frame = h.run(1);
      expect(frame.position).toBeCloseTo(0.5, 6);
      expect(frame.offset).toBeCloseTo(14, 4);
      expect(frame.progress).toBe(1);

      h.machine.drag(OFF_SIDE + 21);
      expect(h.run(1).position).toBeCloseTo(0.75, 6);
    });

    it("follows on the quicker spring", () => {
      const dragged = harness(false);
      dragged.machine.press(OFF_SIDE, 0);
      dragged.machine.drag(OFF_SIDE + 28);
      const set = harness(false);
      set.machine.setChecked(true);
      expect(dragged.run(0.1).position).toBeGreaterThan(set.run(0.1).position + 0.05);
    });

    it("starts from where the thumb is, not from the pointer", () => {
      const h = harness(true);
      // Pressed on the thumb's own half, anywhere in it.
      h.machine.press(ON_SIDE + 5, h.now);
      h.machine.drag(ON_SIDE + 5 - 7);
      expect(h.run(1).position).toBeCloseTo(0.75, 6);
    });

    it("starts once the pointer has moved more than the slop, and counts as a drag from then on", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 3);
      expect(h.run(0.2).position).toBe(0);

      h.machine.drag(OFF_SIDE + 3.5);
      expect(h.run(0.5).position).toBeCloseTo(3.5 / 28, 6);

      // Back within the slop: still a drag, which lands by where it is.
      h.machine.drag(OFF_SIDE + 1);
      expect(h.machine.release(true, h.now)).toBe(false);
      expect(h.run(1.5).position).toBe(0);
    });

    it("previews the side it would land on, and commits nothing until release", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      expect(h.step().on).toBe(false);
      h.machine.drag(40);
      expect(h.step().on).toBe(true);
      h.machine.drag(20);
      expect(h.step().on).toBe(false);
      h.machine.drag(31);
      expect(h.step().on).toBe(true);
      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.run(1.5).position).toBe(1);
    });

    describe("pressed on the thumb's own half, lands by the half the pointer is in", () => {
      it.each([
        [false, OFF_SIDE, 29.9, false],
        [false, OFF_SIDE, 30, true],
        [false, OFF_SIDE, 55, true],
        [true, ON_SIDE, 30, true],
        [true, ON_SIDE, 29.9, false],
        [true, ON_SIDE, 5, false],
      ])("checked %s, pressed at %s, released at %s: %s", (checked, from, to, lands) => {
        const h = harness(checked);
        h.machine.press(from, h.now);
        h.machine.drag(to);
        expect(h.step().on).toBe(lands);
        expect(h.machine.release(true, h.now)).toBe(lands);
        expect(h.run(1.5).position).toBe(lands ? 1 : 0);
      });
    });

    describe("pressed on the opposite half, commits once dragged 40% of the width towards the other side", () => {
      // 40% of 60 px is 24 px.
      it.each([
        // Off, pressed on the on half: turning on takes more than 24 px further that way.
        [false, ON_SIDE, ON_SIDE + 10, false],
        [false, ON_SIDE, ON_SIDE + 24, false],
        [false, ON_SIDE, ON_SIDE + 24.5, true],
        [false, ON_SIDE, ON_SIDE - 20, false],
        // On, pressed on the off half: it stays on until dragged more than 24 px further that way.
        [true, OFF_SIDE, OFF_SIDE - 10, true],
        [true, OFF_SIDE, OFF_SIDE - 24, true],
        [true, OFF_SIDE, OFF_SIDE - 24.5, false],
        [true, OFF_SIDE, OFF_SIDE + 20, true],
      ])("checked %s, pressed at %s, released at %s: %s", (checked, from, to, lands) => {
        const h = harness(checked);
        h.machine.press(from, h.now);
        h.machine.drag(to);
        expect(h.step().on).toBe(lands);
        expect(h.machine.release(true, h.now)).toBe(lands);
        expect(h.run(1.5).position).toBe(lands ? 1 : 0);
      });
    });

    it("stretches like a rubber band past the on end, and holds its tension while the pointer stops", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      // Two travels: one past the end.
      h.machine.drag(OFF_SIDE + 56);
      const frame = h.run(1.5);
      const pull = rubberBand(1, SWITCH_THUMB.pullLimit);
      expect(pull).toBeCloseTo(0.2316, 4);
      expect(frame.position).toBeCloseTo(1 + pull, 6);
      expect(frame.offset).toBeCloseTo((1 + pull) * 28, 4);
      // Elongated by the strain, although nothing moves any more.
      expect(frame.stretch).toBeCloseTo((pull / SWITCH_THUMB.pullLimit) * SWITCH_THUMB.stretchMax, 6);
      expect(frame.moving).toBe(false);
      expect(frame.on).toBe(true);

      // Let go: it lands on, on the end itself.
      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.run(1.5)).toMatchObject({ position: 1, stretch: 0, moving: false });
    });

    it("and past the off end", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE - 28);
      const frame = h.run(1.5);
      expect(frame.position).toBeCloseTo(-rubberBand(1, SWITCH_THUMB.pullLimit), 6);
      expect(frame.offset).toBeLessThan(0);
      expect(frame.stretch).toBeGreaterThan(0.04);
      expect(frame.on).toBe(false);
      expect(h.machine.release(true, h.now)).toBe(false);
      expect(h.run(1.5).position).toBe(0);
    });

    it("never pulls further than the limit, however far the pointer goes", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(1e7);
      const far = h.run(1.5);
      expect(far.position).toBeLessThan(1 + SWITCH_THUMB.pullLimit);
      expect(far.position).toBeGreaterThan(1 + SWITCH_THUMB.pullLimit - 0.01);
      // At the limit the strain alone stretches it all the way.
      expect(far.stretch).toBeCloseTo(SWITCH_THUMB.stretchMax, 4);

      h.machine.drag(-1e7);
      const back = h.run(1.5);
      expect(back.position).toBeGreaterThan(-SWITCH_THUMB.pullLimit);
      expect(back.position).toBeLessThan(-SWITCH_THUMB.pullLimit + 0.01);
    });

    it("released without a commit, returns null and goes back to the state it had", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(55);
      expect(h.run(0.5).on).toBe(true);

      expect(h.machine.release(false, h.now)).toBeNull();

      expect(h.machine.dragging).toBe(false);
      expect(h.machine.pressed).toBe(false);
      const last = h.run(1.5);
      expect(last).toMatchObject({ position: 0, on: false, progress: 0, moving: false });
    });

    it("a cancelled tap does not toggle either", () => {
      const h = harness(true);
      h.machine.press(ON_SIDE, h.now);
      expect(h.machine.release(false, h.now)).toBeNull();
      expect(h.run(1.5)).toMatchObject({ position: 1, on: true, moving: false });
    });

    it("previews nothing where the thumb has no travel, but still lands by side", () => {
      const h = harness(false, { layout: { travel: 0 } });
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(45);
      const frame = h.run(0.3);
      expect(frame.position).toBe(0);
      expect(frame.offset).toBeCloseTo(0, 12);
      expect(frame.on).toBe(true);
      expect(h.machine.release(true, h.now)).toBe(true);
    });
  });

  describe("presses and releases out of turn", () => {
    it("a release with no press returns null and changes nothing", () => {
      const h = harness(false);
      expect(h.machine.release(true, 0)).toBeNull();
      expect(h.machine.release(false, 0)).toBeNull();
      expect(h.step()).toMatchObject({ position: 0, moving: false, progress: 0 });
    });

    it("a second release returns null", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      expect(h.machine.release(true, 10)).toBe(true);
      expect(h.machine.release(true, 20)).toBeNull();
    });

    it("a second press during a press is ignored: the drag keeps its start", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      h.machine.press(ON_SIDE, 5);
      // 2 px from the first press: within the slop, so still a tap. From the
      // second it would be a 38 px drag.
      h.machine.drag(OFF_SIDE + 2);
      expect(h.step().position).toBe(0);
      expect(h.machine.release(true, h.now)).toBe(true);
    });

    it("a drag with no press does nothing", () => {
      const h = harness(false);
      h.machine.drag(55);
      expect(h.step()).toMatchObject({ position: 0, on: false, moving: false });
      expect(h.machine.dragging).toBe(false);
    });

    it("a press while the thumb is still falling from the last one lifts it again", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, 0);
      h.runTo(300);
      h.machine.release(false, h.now);
      const falling = h.run(0.06);
      expect(falling.progress).toBeLessThan(1);
      expect(falling.progress).toBeGreaterThan(0);

      h.machine.press(OFF_SIDE, h.now);
      expect(h.machine.pressed).toBe(true);
      expect(h.run(0.5).progress).toBe(1);
    });
  });

  describe("the checked state set from outside during a drag", () => {
    it("does not pull the thumb out of the hand, and is where a cancelled drag returns to", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 14);
      h.run(0.5);

      h.machine.setChecked(true);
      const held = h.run(0.5);
      expect(held.position).toBeCloseTo(0.5, 6);
      // The preview is still where the drag would land.
      expect(held.on).toBe(false);

      expect(h.machine.release(false, h.now)).toBeNull();
      expect(h.run(1.5)).toMatchObject({ position: 1, on: true });
    });

    it("a tap then toggles from the new state", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.setChecked(true);
      expect(h.step().on).toBe(true);
      expect(h.machine.release(true, h.now)).toBe(false);
    });

    it("jumps nowhere during a drag even when told not to animate", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.setChecked(true, false);
      expect(h.step().position).toBe(0);
    });
  });

  describe("hold", () => {
    it("lifts the thumb with nothing pressing it, and keeps it lifted", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      expect(h.machine.pressed).toBe(true);
      expect(h.machine.dragging).toBe(false);

      expect(h.run(0.05).progress).toBeGreaterThan(0);
      const lifted = h.run(3);
      expect(lifted).toMatchObject({ progress: 1, position: 0, on: false, moving: false });
    });

    it("stays lifted through a press and its release, which still toggles", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      h.run(0.5);

      h.machine.press(OFF_SIDE, h.now);
      expect(h.machine.dragging).toBe(true);
      h.run(0.05);
      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.machine.dragging).toBe(false);
      expect(h.machine.pressed).toBe(true);

      const start = h.frames.length;
      const last = h.run(2);
      expect(h.frames.slice(start).every((frame) => frame.progress === 1)).toBe(true);
      expect(last).toMatchObject({ position: 1, progress: 1, moving: false });
    });

    it("stays lifted through a drag that is cancelled", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      h.run(0.5);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(50);
      h.run(0.3);
      expect(h.machine.release(false, h.now)).toBeNull();
      expect(h.run(2)).toMatchObject({ position: 0, progress: 1 });
    });

    it("follows the checked state while lifted", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      h.run(0.5);
      h.machine.setChecked(true);
      const start = h.frames.length;
      const last = h.run(1.5);
      expect(last).toMatchObject({ position: 1, on: true, progress: 1, moving: false });
      const crossing = h.frames.slice(start);
      expect(crossing.every((frame) => frame.progress === 1)).toBe(true);
      // The lifted lens stretches as it crosses.
      expect(Math.max(...crossing.map((frame) => frame.stretch))).toBeGreaterThan(0.02);
    });

    it("falls when it is let go", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      h.run(1);
      h.machine.hold(false, h.now);
      expect(h.machine.pressed).toBe(false);
      const falling = h.run(0.08);
      expect(falling.progress).toBeLessThan(1);
      expect(falling.moving).toBe(true);
      expect(h.run(1.5)).toMatchObject({ progress: 0, moving: false });
    });

    it("let go at once, still shows the whole lift for the minimum time", () => {
      const h = harness(false);
      h.machine.hold(true, 0);
      h.machine.hold(false, 20);
      expect(h.runTo(SWITCH_THUMB.minLiftMs - 10).progress).toBe(1);
      expect(h.runTo(1500)).toMatchObject({ progress: 0, moving: false });
    });

    it("asked twice, or let go when it was not held, changes nothing", () => {
      const h = harness(false);
      h.machine.hold(false, 0);
      expect(h.machine.pressed).toBe(false);
      expect(h.run(0.3).progress).toBe(0);

      h.machine.hold(true, h.now);
      h.run(1);
      // A second ask must not start the minimum lift time again.
      h.machine.hold(true, h.now);
      h.machine.hold(false, h.now);
      expect(h.run(0.08).progress).toBeLessThan(1);
    });

    it("taken up during a press, keeps the thumb lifted after the release", () => {
      const h = harness(false);
      h.machine.press(OFF_SIDE, h.now);
      h.run(0.3);
      h.machine.hold(true, h.now);
      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.machine.pressed).toBe(true);
      expect(h.run(2)).toMatchObject({ progress: 1, position: 1 });

      h.machine.hold(false, h.now);
      expect(h.run(1.5).progress).toBe(0);
    });

    it("let go during a press, stays lifted until the press ends", () => {
      const h = harness(false);
      h.machine.hold(true, h.now);
      h.run(0.5);
      h.machine.press(OFF_SIDE, h.now);
      h.machine.hold(false, h.now);
      expect(h.machine.pressed).toBe(true);
      expect(h.run(1).progress).toBe(1);

      h.machine.release(false, h.now);
      expect(h.machine.pressed).toBe(false);
      expect(h.run(1.5)).toMatchObject({ progress: 0, moving: false });
    });
  });

  describe("right to left", () => {
    it("the thumb travels the other way", () => {
      const off = harness(false, { layout: { rtl: true } });
      expect(off.step().offset).toBeCloseTo(0, 12);
      const on = harness(true, { layout: { rtl: true } });
      expect(on.step()).toMatchObject({ position: 1, offset: -28, on: true });

      off.machine.setChecked(true);
      const last = off.run(1.5);
      expect(last.position).toBe(1);
      expect(last.offset).toBe(-28);
    });

    it("the on half is the left one: a drag towards it turns the switch on", () => {
      const h = harness(false, { layout: { rtl: true } });
      // Off sits on the right.
      h.machine.press(50, h.now);
      h.machine.drag(36);
      const half = h.run(1);
      expect(half.position).toBeCloseTo(0.5, 6);
      expect(half.offset).toBeCloseTo(-14, 4);
      expect(half.on).toBe(false);

      h.machine.drag(29);
      expect(h.step().on).toBe(true);
      expect(h.machine.release(true, h.now)).toBe(true);
      expect(h.run(1.5).offset).toBe(-28);
    });

    it("the 40% rule runs the other way too", () => {
      for (const [to, lands] of [
        [10 - 24, false],
        [10 - 24.5, true],
        [10 + 20, false],
      ] as const) {
        const h = harness(false, { layout: { rtl: true } });
        // Pressed on the on half of a switch that is off.
        h.machine.press(10, h.now);
        h.machine.drag(to);
        expect(h.machine.release(true, h.now)).toBe(lands);
      }
    });

    it("a tap toggles", () => {
      const h = harness(true, { layout: { rtl: true } });
      h.machine.press(10, 0);
      expect(h.machine.release(true, 10)).toBe(false);
      const last = h.run(1.5);
      expect(last.position).toBe(0);
      expect(last.offset).toBeCloseTo(0, 12);
    });
  });

  describe("told not to deform", () => {
    const deformation = () => false;

    it("lifts and crosses on its springs as ever, and never stretches", () => {
      const plain = harness(false);
      const stiff = harness(false, { deformation });
      for (const h of [plain, stiff]) {
        h.machine.press(OFF_SIDE, h.now);
        h.run(0.05);
        expect(h.machine.release(true, h.now)).toBe(true);
        h.run(1.5);
      }
      expect(stiff.frames.map((frame) => frame.progress)).toEqual(
        plain.frames.map((frame) => frame.progress),
      );
      expect(stiff.frames.map((frame) => frame.position)).toEqual(
        plain.frames.map((frame) => frame.position),
      );
      expect(stiff.frames.map((frame) => frame.on)).toEqual(plain.frames.map((frame) => frame.on));
      // The plain one stretched on its way across; this one kept its shape.
      expect(Math.max(...plain.frames.map((frame) => frame.stretch))).toBeGreaterThan(0.02);
      expect(stiff.frames.every((frame) => frame.stretch === 0)).toBe(true);
      expect(stiff.frames[stiff.frames.length - 1]).toMatchObject({
        position: 1,
        progress: 0,
        moving: false,
      });
    });

    it("stops at the end of the track under a pointer that goes past it", () => {
      const h = harness(false, { deformation });
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 56);
      const frame = h.run(1.5);
      expect(frame.position).toBe(1);
      expect(frame.offset).toBe(28);
      expect(frame.stretch).toBe(0);
      expect(frame.on).toBe(true);
      // And past the other end.
      h.machine.drag(OFF_SIDE - 400);
      expect(h.run(1.5)).toMatchObject({ position: 0, stretch: 0, on: false, moving: false });
      // Its spring carries it a touch past each end on the way: that is travel, and strains nothing.
      expect(Math.max(...h.frames.map((f) => f.position))).toBeGreaterThan(1);
      expect(Math.max(...h.frames.map((f) => f.position))).toBeLessThan(1.1);
      expect(h.frames.every((f) => f.stretch === 0)).toBe(true);
    });

    it("asked each frame: turned off under a pull, the stretch goes at once", () => {
      let deforms = true;
      const h = harness(false, { deformation: () => deforms });
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 56);
      expect(h.run(1.5).stretch).toBeGreaterThan(0.04);
      deforms = false;
      expect(h.step().stretch).toBe(0);
      // The thumb goes back to the end with the next move of the pointer.
      h.machine.drag(OFF_SIDE + 57);
      expect(h.run(1.5)).toMatchObject({ position: 1, stretch: 0 });
      deforms = true;
      h.machine.drag(OFF_SIDE + 56);
      expect(h.run(1.5).position).toBeCloseTo(1 + rubberBand(1, SWITCH_THUMB.pullLimit), 6);
    });
  });

  describe("with reduced motion", () => {
    const reducedMotion = () => true;

    it("the thumb goes where the state says at once", () => {
      const h = harness(false, { reducedMotion });
      h.machine.setChecked(true);
      expect(h.step()).toEqual({ progress: 0, stretch: 0, moving: false, position: 1, offset: 28, on: true });
    });

    it("a press lifts it fully in one frame and a release drops it in one, with no stretch", () => {
      const h = harness(false, { reducedMotion });
      h.machine.press(OFF_SIDE, h.now);
      expect(h.step()).toMatchObject({ progress: 1, stretch: 0, moving: false });

      expect(h.machine.release(true, h.now)).toBe(true);
      // No minimum lift time either.
      expect(h.step()).toEqual({
        progress: 0,
        stretch: 0,
        moving: false,
        position: 1,
        offset: 28,
        on: false,
      });
    });

    it("a drag puts the thumb under the pointer, and stops dead at the ends", () => {
      const h = harness(false, { reducedMotion });
      h.machine.press(OFF_SIDE, h.now);
      h.machine.drag(OFF_SIDE + 7);
      expect(h.step()).toMatchObject({ position: 0.25, offset: 7, stretch: 0, moving: false });
      h.machine.drag(OFF_SIDE + 100);
      expect(h.step()).toMatchObject({ position: 1, stretch: 0, moving: false, on: true });
      h.machine.drag(OFF_SIDE - 100);
      expect(h.step()).toMatchObject({ position: 0, stretch: 0, moving: false, on: false });
    });

    it("turned on while the thumb is moving, finishes the move at once", () => {
      let reduced = false;
      const h = harness(false, { reducedMotion: () => reduced });
      h.machine.setChecked(true);
      const before = h.run(0.05);
      expect(before.position).toBeLessThan(1);
      expect(before.moving).toBe(true);

      reduced = true;
      expect(h.step()).toMatchObject({ position: 1, moving: false });
    });

    it("is asked every time, not once", () => {
      let reduced = true;
      const h = harness(false, { reducedMotion: () => reduced });
      h.machine.setChecked(true);
      expect(h.step().position).toBe(1);
      reduced = false;
      h.machine.setChecked(false);
      const frame = h.step();
      expect(frame.position).toBeGreaterThan(0.9);
      expect(frame.moving).toBe(true);
    });
  });

  describe("advance", () => {
    it("takes at most a tenth of a second of travel per call", () => {
      const long = createGlassThumbSwitchMachine(false);
      const capped = createGlassThumbSwitchMachine(false);
      for (const machine of [long, capped]) {
        machine.layout(LAYOUT);
        machine.setChecked(true);
      }
      const a = long.advance(5, 5000);
      const b = capped.advance(0.1, 100);
      expect(a.position).toBeCloseTo(b.position, 9);
      expect(a.position).toBeLessThan(1);
      expect(a.position).toBeGreaterThan(0.2);
    });

    it("lands in the same place whatever the frame rate", () => {
      const at120 = harness(false);
      at120.machine.setChecked(true);
      const fine = at120.run(0.1);

      const at60 = createGlassThumbSwitchMachine(false);
      at60.layout(LAYOUT);
      at60.setChecked(true);
      let coarse = at60.advance(1 / 60, 1000 / 60);
      for (let i = 2; i <= 6; i += 1) coarse = at60.advance(1 / 60, (i * 1000) / 60);

      expect(coarse.position).toBeCloseTo(fine.position, 9);
    });

    it("a frame of no time is where the thumb already was", () => {
      const h = harness(false);
      h.machine.setChecked(true);
      const before = h.run(0.05);
      const again = h.machine.advance(0, h.now);
      expect(again.position).toBe(before.position);
      expect(again.moving).toBe(true);
    });

    it("works before any layout was given: nowhere to travel", () => {
      const machine = createGlassThumbSwitchMachine(true);
      const frame = machine.advance(FRAME, 8);
      expect(frame.position).toBe(1);
      expect(frame.offset).toBeCloseTo(0, 12);
      expect(frame.on).toBe(true);
    });

    it("takes a new layout as it comes", () => {
      const h = harness(true);
      expect(h.step().offset).toBe(28);
      h.machine.layout({ width: 80, travel: 40, rtl: false });
      expect(h.step().offset).toBe(40);
      h.machine.layout({ width: 80, travel: 40, rtl: true });
      expect(h.step().offset).toBe(-40);
    });
  });
});

describe("the clock a switch machine keeps", () => {
  /** A machine with the layout, advanced by hand: `at(ms)` runs one frame that ends at `ms`. */
  function manual(checked = false) {
    const machine = createGlassThumbSwitchMachine(checked);
    machine.layout(LAYOUT);
    let now = 0;
    return {
      machine,
      at(ms: number): GlassThumbSwitchFrame {
        const dt = (ms - now) / 1000;
        now = ms;
        return machine.advance(dt, ms);
      },
    };
  }

  it("lets a quick tap rise for its whole minimum time, even when one frame spans the lift-off", () => {
    // A tap let go at 20 ms starts to fall at 200 ms. One machine sees that moment between two
    // frames, the other has a frame end on it: both are as far up afterwards.
    const spanning = manual();
    const split = manual();
    for (const m of [spanning, split]) {
      m.machine.press(OFF_SIDE, 0);
      m.at(8);
      expect(m.machine.release(true, 20)).toBe(true);
      m.at(150);
    }
    split.at(200);
    const a = spanning.at(250);
    const b = split.at(250);
    expect(a.progress).toBeGreaterThan(0.2);
    expect(a.progress).toBeLessThan(1);
    expect(a.progress).toBeCloseTo(b.progress, 3);
  });

  it("starts a hold's lift from the moment of the hold, not from the last frame", () => {
    const { machine } = manual();
    // Long after the machine was made, with no frame in between.
    machine.hold(true, 5000);
    const first = machine.advance(FRAME, 5000 + FRAME * 1000);
    expect(first.progress).toBeGreaterThan(0);
    expect(first.progress).toBeLessThan(0.5);
    expect(first.moving).toBe(true);
  });

  it("takes a press short of the middle for a press on that side", () => {
    // x = 25 of 60 is in the off half: a drag from there lands by where it ends.
    const { machine, at } = manual();
    machine.press(25, 0);
    at(8);
    machine.drag(32);
    expect(at(16).on).toBe(true);
    machine.drag(29);
    expect(at(24).on).toBe(false);
    expect(machine.release(true, 30)).toBe(false);
  });
});
