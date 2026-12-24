import { describe, expect, it } from "vitest";

import { SLIDER_THUMB } from "./motion";
import {
  createGlassThumbSliderMachine,
  type GlassThumbSliderFrame,
  type GlassThumbSliderMachineOptions,
} from "./slider-machine";
import { rubberBand } from "./spring";

const FRAME = 1 / 120;
const { deform } = SLIDER_THUMB;

/** A machine on a clock: `run` advances it frame by frame and keeps every frame. */
function harness(options?: GlassThumbSliderMachineOptions) {
  const machine = createGlassThumbSliderMachine(options);
  let now = 0;
  const frames: GlassThumbSliderFrame[] = [];
  const step = (position: number, excess?: number): GlassThumbSliderFrame => {
    now += FRAME * 1000;
    const frame =
      excess === undefined
        ? machine.advance(FRAME, now, position)
        : machine.advance(FRAME, now, position, excess);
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
    /** Holds the thumb at `position` for `seconds`; returns the last frame. */
    run(seconds: number, position: number, excess?: number): GlassThumbSliderFrame {
      let frame = step(position, excess);
      for (let i = 1; i < Math.round(seconds / FRAME); i += 1) frame = step(position, excess);
      return frame;
    },
    /** Moves the thumb from `from` at `speed` px a second for `seconds`; returns where it ended. */
    sweep(seconds: number, from: number, speed: number): number {
      let position = from;
      for (let i = 0; i < Math.round(seconds / FRAME); i += 1) {
        position += speed * FRAME;
        step(position);
      }
      return position;
    },
  };
}

/** A pressed thumb, fully lifted and still, at `position`. */
function lifted(position: number, rtl = false, options?: GlassThumbSliderMachineOptions) {
  const h = harness(options);
  h.step(position);
  h.machine.press(h.now, rtl);
  h.run(0.5, position);
  return h;
}

describe("createGlassThumbSliderMachine", () => {
  describe("at rest", () => {
    it("is down, where the value puts it, with nothing moving", () => {
      const h = harness();
      expect(h.step(50)).toEqual({
        progress: 0,
        position: 50,
        lensOffset: 0,
        pull: 0,
        stretch: 0,
        moving: false,
      });
      expect(h.machine.pressed).toBe(false);
    });

    it("goes wherever the value goes, at once: nothing lags a thumb nobody holds", () => {
      const h = harness();
      h.step(50);
      for (const position of [80, 12, 300, 299.5]) {
        expect(h.step(position)).toEqual({
          progress: 0,
          position,
          lensOffset: 0,
          pull: 0,
          stretch: 0,
          moving: false,
        });
      }
    });

    it("ignores a pointer past the end", () => {
      const h = harness();
      expect(h.run(0.5, 50, 40)).toMatchObject({ pull: 0, stretch: 0, moving: false });
    });

    it("a release with no press does nothing", () => {
      const h = harness();
      h.machine.release(0);
      expect(h.machine.pressed).toBe(false);
      expect(h.step(50)).toMatchObject({ progress: 0, moving: false });
    });
  });

  describe("the lift", () => {
    it("rises while pressed, and holds at the top", () => {
      const h = harness();
      h.step(50);
      h.machine.press(h.now);
      expect(h.machine.pressed).toBe(true);

      const early = h.run(0.05, 50);
      expect(early.progress).toBeGreaterThan(0.1);
      expect(early.progress).toBeLessThan(0.9);
      expect(early.moving).toBe(true);

      const held = h.run(1, 50);
      expect(held).toEqual({ progress: 1, position: 50, lensOffset: 0, pull: 0, stretch: 0, moving: false });
      // Never more than fully lifted, though the spring itself bounces past.
      expect(Math.max(...h.frames.map((frame) => frame.progress))).toBe(1);
      // It is up within a quarter of a second.
      expect(h.frames.findIndex((frame) => frame.progress >= 0.99) * FRAME).toBeLessThan(0.25);
    });

    it("starts from the press, not from the first frame after it", () => {
      const h = harness();
      h.step(50);
      // Pressed five frames ago, with no frame drawn since: six frames of lift by the next one.
      h.machine.press(h.now - 5 * FRAME * 1000);
      const late = h.step(50);

      const prompt = harness();
      prompt.step(50);
      prompt.machine.press(prompt.now);
      expect(late.progress).toBeGreaterThan(prompt.step(50).progress + 0.2);
      expect(late.progress).toBeCloseTo(prompt.run(5 * FRAME, 50).progress, 9);
    });

    it("falls when released, and comes to rest down", () => {
      const h = lifted(50);
      h.machine.release(h.now);
      expect(h.machine.pressed).toBe(false);

      const falling = h.run(0.1, 50);
      expect(falling.progress).toBeLessThan(1);
      expect(falling.progress).toBeGreaterThan(0);
      expect(falling.moving).toBe(true);

      expect(h.run(2, 50)).toEqual({
        progress: 0,
        position: 50,
        lensOffset: 0,
        pull: 0,
        stretch: 0,
        moving: false,
      });
      // Critically damped: it never dips below the track.
      expect(Math.min(...h.frames.map((frame) => frame.progress))).toBe(0);
    });

    it("a quick tap still shows the whole lift before it falls", () => {
      const h = harness();
      h.step(50);
      h.machine.press(h.now);
      h.machine.release(h.now + 30);

      const last = h.run(3, 50);

      const peak = Math.max(...h.frames.map((frame) => frame.progress));
      expect(peak).toBeGreaterThanOrEqual(0.99);
      expect(last).toMatchObject({ progress: 0, moving: false });
      // Up first, then down: it does not turn around early.
      const top = h.frames.findIndex((frame) => frame.progress === peak);
      for (let i = 2; i <= top; i += 1) {
        expect(h.frames[i].progress).toBeGreaterThanOrEqual(h.frames[i - 1].progress);
      }
      for (let i = top + 1; i < h.frames.length; i += 1) {
        expect(h.frames[i].progress).toBeLessThanOrEqual(h.frames[i - 1].progress);
      }
    });

    it("a second press during a press is ignored", () => {
      const h = lifted(50);
      // Would start the lift's clock again, and flip the direction.
      h.machine.press(h.now + 5000, true);
      expect(h.machine.pressed).toBe(true);
      expect(h.step(50).progress).toBe(1);

      const reference = lifted(50);
      h.sweep(0.2, 50, 900);
      reference.sweep(0.2, 50, 900);
      const offsets = h.frames.slice(-24).map((frame) => frame.lensOffset);
      expect(offsets).toEqual(reference.frames.slice(-24).map((frame) => frame.lensOffset));
      expect(Math.min(...offsets)).toBeLessThan(-1);
    });

    it("pressed again while it falls, rises again", () => {
      const h = lifted(50);
      h.machine.release(h.now);
      const falling = h.run(0.15, 50);
      expect(falling.progress).toBeLessThan(0.9);
      h.machine.press(h.now);
      expect(h.run(1, 50).progress).toBe(1);
    });
  });

  describe("following the value while held", () => {
    it("starts where the value is on the first frame, even when already pressed", () => {
      const h = harness();
      h.machine.press(0);
      expect(h.step(77).position).toBe(77);
    });

    it("eases to a value that jumps, without overshooting, and lands on it exactly", () => {
      const h = lifted(50);
      const start = h.frames.length;

      const first = h.step(120);
      expect(first.position).toBeGreaterThan(50);
      expect(first.position).toBeLessThan(60);
      expect(first.moving).toBe(true);

      const last = h.run(2, 120);
      expect(last.position).toBe(120);
      expect(last.moving).toBe(false);
      const eased = h.frames.slice(start);
      for (let i = 1; i < eased.length; i += 1) {
        expect(eased[i].position).toBeGreaterThanOrEqual(eased[i - 1].position);
        expect(eased[i].position).toBeLessThanOrEqual(120);
      }
      // Most of the way there in a fifth of a second.
      expect(eased[24].position).toBeGreaterThan(100);
    });

    it("keeps following a value that keeps moving", () => {
      const h = lifted(50);
      const end = h.sweep(0.5, 50, 400);
      const behind = h.frames[h.frames.length - 1].position;
      expect(behind).toBeLessThan(end);
      expect(behind).toBeGreaterThan(end - 60);
      expect(h.run(2, end).position).toBe(end);
    });

    it("still eases while the lift is falling, and snaps again once everything is down", () => {
      const h = lifted(50);
      h.machine.release(h.now);
      const easing = h.step(120);
      expect(easing.position).toBeGreaterThan(50);
      expect(easing.position).toBeLessThan(70);

      h.run(3, 120);
      expect(h.step(120)).toMatchObject({ position: 120, progress: 0, moving: false });
      expect(h.step(20)).toMatchObject({ position: 20, moving: false });
    });
  });

  describe("pulling past an end", () => {
    it("the held thumb follows the pointer past the end like a rubber band", () => {
      const h = lifted(100);
      const frame = h.run(2, 100, 30);
      const expected = rubberBand(30, SLIDER_THUMB.pullLimit);
      expect(expected).toBeCloseTo(6.947, 3);
      expect(frame.pull).toBeCloseTo(expected, 6);
      expect(frame.position).toBe(100);
      expect(frame.moving).toBe(false);
      // It springs there: a touch past on the way.
      const most = Math.max(...h.frames.map((f) => f.pull));
      expect(most).toBeGreaterThan(expected);
      expect(most).toBeLessThan(expected * 1.05);
    });

    it("pulls the other way past the other end", () => {
      const h = lifted(0);
      const frame = h.run(2, 0, -30);
      expect(frame.pull).toBeCloseTo(-rubberBand(30, SLIDER_THUMB.pullLimit), 6);
    });

    it("stays under the pull limit however far the pointer goes", () => {
      const h = lifted(100);
      for (const excess of [1, 12, 60, 500, 1e7]) {
        const frame = h.run(2, 100, excess);
        expect(frame.pull).toBeLessThan(SLIDER_THUMB.pullLimit);
        expect(frame.pull).toBeCloseTo(rubberBand(excess, SLIDER_THUMB.pullLimit), 6);
      }
      expect(h.frames[h.frames.length - 1].pull).toBeGreaterThan(SLIDER_THUMB.pullLimit - 0.01);
    });

    it("keeps the lens elongated while it is held there, up to the widest it gets", () => {
      const h = lifted(100);
      const some = h.run(2, 100, 30);
      expect(some.stretch).toBeCloseTo(
        (rubberBand(30, SLIDER_THUMB.pullLimit) / SLIDER_THUMB.pullLimit) * SLIDER_THUMB.pullStretch,
        6,
      );
      expect(some.stretch).toBeCloseTo(0.1158, 4);

      const most = h.run(2, 100, 1e7);
      expect(most.stretch).toBe(deform.widest);
      // The same the other way: the strain has no direction.
      expect(h.run(2, 100, -1e7).stretch).toBe(deform.widest);
    });

    it("lets go when the pointer comes back inside", () => {
      const h = lifted(100);
      h.run(1, 100, 30);
      const frame = h.run(2, 100, 0);
      expect(frame).toMatchObject({ pull: 0, stretch: 0, moving: false });
    });

    it("lets go when released, wherever the pointer still is", () => {
      const h = lifted(100);
      h.run(1, 100, 30);
      h.machine.release(h.now);
      const first = h.step(100, 30);
      expect(first.pull).toBeLessThan(rubberBand(30, SLIDER_THUMB.pullLimit));
      expect(h.run(3, 100, 30)).toEqual({
        progress: 0,
        position: 100,
        lensOffset: 0,
        pull: 0,
        stretch: 0,
        moving: false,
      });
    });
  });

  describe("the lens while it is dragged", () => {
    it("lengthens with speed, trails the thumb, then wobbles back and settles", () => {
      const h = lifted(50);
      const start = h.frames.length;
      const end = h.sweep(0.3, 50, 1000);
      const dragged = h.frames.slice(start);

      // Stretched along the path by the end of the sweep, and behind the thumb during it.
      expect(dragged[dragged.length - 1].stretch).toBeGreaterThan(0.08);
      expect(Math.min(...dragged.map((frame) => frame.lensOffset))).toBeLessThan(-2);
      expect(dragged.every((frame) => frame.moving)).toBe(true);

      const stopped = h.frames.length;
      const last = h.run(3, end);
      const after = h.frames.slice(stopped);
      // The stop kicks it the other way: it squashes, and swings ahead of the thumb.
      expect(Math.min(...after.map((frame) => frame.stretch))).toBeLessThan(-0.05);
      expect(Math.max(...after.map((frame) => frame.lensOffset))).toBeGreaterThan(2);

      expect(last).toEqual({
        progress: 1,
        position: end,
        lensOffset: 0,
        pull: 0,
        stretch: 0,
        moving: false,
      });
      // The wobble dies within about a second.
      const rested = after.findIndex((frame) => !frame.moving);
      expect(rested * FRAME).toBeGreaterThan(0.3);
      expect(rested * FRAME).toBeLessThan(1.5);
      expect(after.slice(rested).every((frame) => !frame.moving)).toBe(true);
    });

    it.each([200, 1000, 6000, 40000])(
      "at %s px a second the stretch and the offset stay within their bounds",
      (speed) => {
        const h = lifted(50);
        const end = h.sweep(0.25, 50, speed);
        h.sweep(0.25, end, -speed);
        h.run(1.5, 50);
        for (const frame of h.frames) {
          expect(frame.stretch).toBeLessThanOrEqual(deform.widest);
          expect(frame.stretch).toBeGreaterThanOrEqual(deform.narrowest);
          expect(Math.abs(frame.lensOffset)).toBeLessThanOrEqual(deform.maxOffset);
        }
        expect(h.frames[h.frames.length - 1].moving).toBe(false);
      },
    );

    it("a slow drag barely changes the lens", () => {
      const h = lifted(50);
      const start = h.frames.length;
      h.sweep(0.5, 50, 20);
      const dragged = h.frames.slice(start);
      expect(Math.max(...dragged.map((frame) => Math.abs(frame.stretch)))).toBeLessThan(0.01);
      expect(Math.max(...dragged.map((frame) => Math.abs(frame.lensOffset)))).toBeLessThan(0.3);
    });

    it("does not deform a thumb that is down", () => {
      const h = harness();
      h.step(50);
      h.sweep(0.3, 50, 2000);
      expect(h.frames.every((frame) => frame.stretch === 0 && frame.lensOffset === 0)).toBe(true);
    });

    it("scales with the lift: a thumb halfway up deforms half as much", () => {
      const h = harness();
      h.step(50);
      h.machine.press(h.now);
      h.sweep(0.03, 50, 3000);
      const frame = h.frames[h.frames.length - 1];
      expect(frame.progress).toBeGreaterThan(0);
      expect(frame.progress).toBeLessThan(0.5);
      expect(Math.abs(frame.lensOffset)).toBeLessThanOrEqual(deform.maxOffset * frame.progress);
      expect(Math.abs(frame.lensOffset)).toBeGreaterThan(0);
    });

    it("leans the same way whichever way it is dragged: behind the thumb", () => {
      const right = lifted(200);
      const left = lifted(200);
      right.sweep(0.2, 200, 800);
      left.sweep(0.2, 200, -800);
      for (let i = 0; i < right.frames.length; i += 1) {
        expect(left.frames[i].lensOffset).toBeCloseTo(-right.frames[i].lensOffset, 9);
        expect(left.frames[i].stretch).toBeCloseTo(right.frames[i].stretch, 9);
      }
      expect(right.frames[right.frames.length - 1].lensOffset).toBeLessThan(-1);
      expect(left.frames[left.frames.length - 1].lensOffset).toBeGreaterThan(1);
    });
  });

  describe("right to left", () => {
    it("flips the lens's offset and nothing else", () => {
      const ltr = lifted(50, false);
      const rtl = lifted(50, true);
      const end = ltr.sweep(0.3, 50, 1000);
      rtl.sweep(0.3, 50, 1000);
      ltr.run(1.5, end);
      rtl.run(1.5, end);

      expect(rtl.frames).toHaveLength(ltr.frames.length);
      for (let i = 0; i < ltr.frames.length; i += 1) {
        expect(rtl.frames[i].lensOffset).toBeCloseTo(-ltr.frames[i].lensOffset, 12);
        expect(rtl.frames[i].stretch).toBe(ltr.frames[i].stretch);
        expect(rtl.frames[i].position).toBe(ltr.frames[i].position);
        expect(rtl.frames[i].progress).toBe(ltr.frames[i].progress);
        expect(rtl.frames[i].moving).toBe(ltr.frames[i].moving);
      }
      expect(Math.min(...ltr.frames.map((frame) => frame.lensOffset))).toBeLessThan(-2);
      expect(Math.max(...rtl.frames.map((frame) => frame.lensOffset))).toBeGreaterThan(2);
    });

    it("is left to right unless the press says otherwise, and each press says anew", () => {
      const h = lifted(50, true);
      h.machine.release(h.now);
      h.run(2, 50);
      h.machine.press(h.now);
      h.run(0.5, 50);
      const reference = lifted(50);
      h.sweep(0.2, 50, 900);
      reference.sweep(0.2, 50, 900);
      expect(h.frames[h.frames.length - 1].lensOffset).toBeCloseTo(
        reference.frames[reference.frames.length - 1].lensOffset,
        9,
      );
    });
  });

  describe("with reduced motion", () => {
    const reducedMotion = () => true;
    const still = (progress: number, position: number) => ({
      progress,
      position,
      lensOffset: 0,
      pull: 0,
      stretch: 0,
      moving: false,
    });

    it("the thumb is fully lifted the frame after a press and down the frame after a release", () => {
      const h = harness({ reducedMotion });
      expect(h.step(50)).toEqual(still(0, 50));
      h.machine.press(h.now);
      expect(h.step(50)).toEqual(still(1, 50));
      h.machine.release(h.now);
      expect(h.step(50)).toEqual(still(0, 50));
    });

    it("sits on the value, undeformed, however fast it is dragged or far it is pulled", () => {
      const h = harness({ reducedMotion });
      h.step(50);
      h.machine.press(h.now);
      let position = 50;
      for (let i = 0; i < 40; i += 1) {
        position += 25;
        expect(h.step(position, i * 3)).toEqual(still(1, position));
      }
    });

    it("turned on mid-drag, drops the wobble at once", () => {
      let reduced = false;
      const h = harness({ reducedMotion: () => reduced });
      h.step(50);
      h.machine.press(h.now);
      h.run(0.5, 50);
      const end = h.sweep(0.2, 50, 1500);
      expect(h.frames[h.frames.length - 1].stretch).not.toBe(0);

      reduced = true;
      expect(h.step(end, 20)).toEqual(still(1, end));

      // And off again: it starts from still, not from where the wobble was.
      reduced = false;
      const next = h.step(end);
      expect(Math.abs(next.stretch)).toBeLessThan(0.001);
      expect(next.position).toBe(end);
    });
  });

  describe("told not to deform", () => {
    const deformation = () => false;

    it("lifts and follows the value on its springs as ever", () => {
      const plain = lifted(50);
      const stiff = lifted(50, false, { deformation });
      expect(stiff.frames.map((frame) => frame.progress)).toEqual(
        plain.frames.map((frame) => frame.progress),
      );
      plain.run(0.3, 120);
      stiff.run(0.3, 120);
      expect(stiff.frames.map((frame) => frame.position)).toEqual(
        plain.frames.map((frame) => frame.position),
      );
      // It eased there: the follow spring is still the thumb's.
      const eased = stiff.frames.slice(-36).map((frame) => frame.position);
      expect(eased[0]).toBeGreaterThan(50);
      expect(eased[0]).toBeLessThan(120);
    });

    it("keeps the lens's shape and place however fast it is dragged", () => {
      const h = lifted(50, false, { deformation });
      const start = h.frames.length;
      const end = h.sweep(0.3, 50, 1000);
      h.run(2, end);
      for (const frame of h.frames.slice(start)) {
        expect(frame.stretch).toBe(0);
        expect(frame.lensOffset).toBe(0);
        expect(frame.pull).toBe(0);
      }
      // Moving only while the thumb travels: there is no wobble to wait out.
      const rested = h.frames.slice(start).findIndex((frame) => !frame.moving);
      const plain = lifted(50);
      const plainStart = plain.frames.length;
      plain.run(2, plain.sweep(0.3, 50, 1000));
      expect(rested).toBeLessThan(plain.frames.slice(plainStart).findIndex((frame) => !frame.moving));
      expect(h.frames[h.frames.length - 1]).toEqual({
        progress: 1,
        position: end,
        lensOffset: 0,
        pull: 0,
        stretch: 0,
        moving: false,
      });
    });

    it("does not follow a pointer past an end", () => {
      const h = lifted(100, false, { deformation });
      const start = h.frames.length;
      h.run(1, 100, 30);
      h.run(1, 100, -1e7);
      for (const frame of h.frames.slice(start)) {
        expect(frame.pull).toBe(0);
        expect(frame.stretch).toBe(0);
        expect(frame.moving).toBe(false);
      }
    });

    it("turned off in the middle of a pull, lets the pull spring back and drops the wobble", () => {
      let deforms = true;
      const h = lifted(100, false, { deformation: () => deforms });
      const end = h.sweep(0.2, 100, 1500);
      // A tenth of a second past the end: pulled most of the way, and still wobbling from the sweep.
      const pulled = h.run(0.1, end, 30).pull;
      expect(pulled).toBeGreaterThan(3);
      expect(h.frames[h.frames.length - 1].lensOffset).not.toBe(0);

      deforms = false;
      const first = h.step(end, 30);
      expect(first.stretch).toBeCloseTo(
        (Math.abs(first.pull) / SLIDER_THUMB.pullLimit) * SLIDER_THUMB.pullStretch,
        9,
      );
      expect(first.lensOffset).toBe(0);
      // The pull springs back from where it was, rather than snapping.
      expect(first.pull).toBeGreaterThan(3);
      expect(h.run(2, end, 30)).toMatchObject({ pull: 0, stretch: 0, lensOffset: 0, moving: false });

      // And on again: the pull comes back.
      deforms = true;
      expect(h.run(2, end, 30).pull).toBeCloseTo(rubberBand(30, SLIDER_THUMB.pullLimit), 6);
    });

    it("says so whatever the lag option says", () => {
      const h = lifted(50, false, { deformation, lag: () => true });
      const start = h.frames.length;
      h.run(1, h.sweep(0.3, 50, 1000), 20);
      expect(h.frames.slice(start).every((f) => f.stretch === 0 && f.lensOffset === 0 && f.pull === 0)).toBe(
        true,
      );
    });
  });

  describe("told not to lag", () => {
    const lag = () => false;

    it("keeps the lens's shape and place while it is dragged", () => {
      const h = lifted(50, false, { lag });
      const start = h.frames.length;
      const end = h.sweep(0.3, 50, 1000);
      const last = h.run(2, end);
      for (const frame of h.frames.slice(start)) {
        expect(frame.stretch).toBe(0);
        expect(frame.lensOffset).toBe(0);
      }
      expect(last).toMatchObject({ position: end, moving: false });
      // The thumb itself moved as it does with the lag: same springs.
      const plain = lifted(50);
      const plainStart = plain.frames.length;
      plain.run(2, plain.sweep(0.3, 50, 1000));
      expect(h.frames.slice(start).map((frame) => frame.position)).toEqual(
        plain.frames.slice(plainStart).map((frame) => frame.position),
      );
    });

    it("still pulls past an end like a rubber band, and elongates there", () => {
      const h = lifted(100, false, { lag });
      const frame = h.run(2, 100, 30);
      const pull = rubberBand(30, SLIDER_THUMB.pullLimit);
      expect(frame.pull).toBeCloseTo(pull, 6);
      expect(frame.stretch).toBeCloseTo((pull / SLIDER_THUMB.pullLimit) * SLIDER_THUMB.pullStretch, 6);
      expect(frame.lensOffset).toBe(0);
    });

    it("turned off mid-drag drops the wobble at once, and on again starts from still", () => {
      let lags = true;
      const h = lifted(50, false, { lag: () => lags });
      const end = h.sweep(0.2, 50, 1500);
      const before = h.frames[h.frames.length - 1];
      expect(before.stretch).toBeGreaterThan(0.05);
      expect(before.lensOffset).not.toBe(0);

      lags = false;
      const held = h.step(end);
      expect(held.stretch).toBe(0);
      expect(held.lensOffset).toBe(0);

      lags = true;
      const next = h.step(end);
      // One frame of following the speed again: nowhere near where the wobble was.
      expect(Math.abs(next.stretch)).toBeLessThan(before.stretch / 4);
    });
  });

  describe("advance", () => {
    it("counts at most a tenth of a second of travel per frame", () => {
      const long = lifted(50);
      const capped = lifted(50);
      const a = long.machine.advance(5, long.now + 5000, 250);
      const b = capped.machine.advance(0.1, capped.now + 5000, 250);
      expect(a.position).toBeCloseTo(b.position, 9);
      expect(a.position).toBeLessThan(250);
      expect(a.position).toBeGreaterThan(100);
      expect(a.stretch).toBeCloseTo(b.stretch, 9);
      expect(a.lensOffset).toBeCloseTo(b.lensOffset, 9);
    });

    it("a frame of no time moves nothing", () => {
      const h = lifted(50);
      h.sweep(0.1, 50, 800);
      const before = h.frames[h.frames.length - 1];
      const again = h.machine.advance(0, h.now, 50 + 80);
      expect(again.position).toBe(before.position);
      expect(again.stretch).toBe(before.stretch);
      expect(again.progress).toBe(before.progress);
    });

    it("a clock that runs backwards does not un-lift the thumb", () => {
      const h = harness();
      h.step(50);
      h.machine.press(h.now);
      const up = h.run(0.08, 50);
      const back = h.machine.advance(FRAME, h.now - 500, 50);
      expect(back.progress).toBe(up.progress);
      // And the lift picks up from where the clock had got to.
      expect(h.step(50).progress).toBeGreaterThan(up.progress);
    });
  });
});

describe("the slider machine's clock", () => {
  /** A held, settled thumb at 0 whose value then jumps to 120 px, sampled 60 times a second. */
  function jump(hz: number) {
    const machine = createGlassThumbSliderMachine();
    const dt = 1 / hz;
    let now = 0;
    const advance = (position: number): GlassThumbSliderFrame => {
      now += dt * 1000;
      return machine.advance(dt, now, position);
    };
    advance(0);
    machine.press(now);
    for (let i = 0; i < hz / 2; i += 1) advance(0);
    const samples: GlassThumbSliderFrame[] = [];
    for (let i = 1; i <= Math.round(0.6 * hz); i += 1) {
      const frame = advance(120);
      if (i % (hz / 60) === 0) samples.push(frame);
    }
    return samples;
  }

  it("travels and wobbles the same at 60 and at 120 frames a second", () => {
    const slow = jump(60);
    const fast = jump(120);
    expect(slow).toHaveLength(fast.length);
    // The lens does deform on the way: this compares something.
    expect(Math.max(...fast.map((frame) => frame.stretch))).toBeGreaterThan(0.05);
    expect(Math.max(...fast.map((frame) => Math.abs(frame.lensOffset)))).toBeGreaterThan(3);
    slow.forEach((frame, index) => {
      const other = fast[index]!;
      expect(Math.abs(frame.position - other.position)).toBeLessThan(0.01);
      expect(Math.abs(frame.stretch - other.stretch)).toBeLessThan(0.003);
      expect(Math.abs(frame.lensOffset - other.lensOffset)).toBeLessThan(0.15);
    });
  });

  it("counts the rise up to the release, even when no frame ended on it", () => {
    // Both are pressed at 0 and let go at 60 ms, mid-rise. One has a frame end on the release.
    const run = (frameAtRelease: boolean): GlassThumbSliderFrame => {
      const machine = createGlassThumbSliderMachine();
      machine.advance(FRAME, 0, 0);
      machine.press(0);
      machine.advance(0.02, 20, 0);
      if (frameAtRelease) machine.advance(0.04, 60, 0);
      machine.release(60);
      return machine.advance(frameAtRelease ? 0.02 : 0.06, 80, 0);
    };
    const without = run(false);
    const withFrame = run(true);
    expect(withFrame.progress).toBeGreaterThan(0.05);
    expect(withFrame.progress).toBeLessThan(1);
    expect(without.progress).toBeCloseTo(withFrame.progress, 3);
  });
});
