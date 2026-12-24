import { describe, expect, it } from "vitest";

import { SWITCH_DRAG_THRESHOLD_PX } from "./constants";
import { createGlassSwitchGesture, switchCheckedAt } from "./switch";

describe("switchCheckedAt", () => {
  it("turns on from the middle of the travel", () => {
    expect(switchCheckedAt(0)).toBe(false);
    expect(switchCheckedAt(0.49)).toBe(false);
    expect(switchCheckedAt(0.5)).toBe(true);
    expect(switchCheckedAt(1)).toBe(true);
  });
});

describe("createGlassSwitchGesture", () => {
  it("a tap is not a drag, and its click counts", () => {
    const gesture = createGlassSwitchGesture();

    expect(gesture.active).toBe(false);
    gesture.down(100);
    expect(gesture.active).toBe(true);
    expect(gesture.up(100)).toBe(false);
    expect(gesture.active).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("small jitter under the threshold is still a tap", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    expect(gesture.move(102)).toBe(false);
    expect(gesture.move(96.5)).toBe(false);
    expect(gesture.up(103.9)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("becomes a drag at the threshold, in either direction", () => {
    expect(SWITCH_DRAG_THRESHOLD_PX).toBe(4);

    const right = createGlassSwitchGesture();
    right.down(100);
    expect(right.move(103.99)).toBe(false);
    expect(right.move(104)).toBe(true);

    const left = createGlassSwitchGesture();
    left.down(100);
    expect(left.move(96.01)).toBe(false);
    expect(left.move(96)).toBe(true);
  });

  it("a drag decides on release and swallows exactly one click", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    expect(gesture.move(130)).toBe(true);
    expect(gesture.up(130)).toBe(true);
    expect(gesture.active).toBe(false);
    expect(gesture.swallowClick()).toBe(true);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("stays a drag when the pointer comes back to where it started", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    expect(gesture.move(120)).toBe(true);
    // Back inside the threshold: the knob stops following…
    expect(gesture.move(101)).toBe(false);
    // …but the release still decides, and the click is still swallowed.
    expect(gesture.up(100)).toBe(true);
    expect(gesture.swallowClick()).toBe(true);
  });

  it("a release far from the press is a drag even with no move in between", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    expect(gesture.up(104)).toBe(true);
    expect(gesture.swallowClick()).toBe(true);

    gesture.down(100);
    expect(gesture.up(95)).toBe(true);
  });

  it("ignores moves when no press is active", () => {
    const gesture = createGlassSwitchGesture();

    expect(gesture.move(500)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);

    gesture.down(100);
    gesture.up(100);
    expect(gesture.move(500)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("a new press forgets the last drag", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    gesture.move(150);
    gesture.up(150);
    // The click never came (e.g. released off the control). Next press:
    gesture.down(150);
    expect(gesture.up(150)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("a cancelled drag swallows nothing", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    expect(gesture.move(150)).toBe(true);
    gesture.cancel();
    expect(gesture.active).toBe(false);
    expect(gesture.move(160)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });

  it("losing capture ends the press; the click is kept only if the press was let go", () => {
    const held = createGlassSwitchGesture();
    held.down(100);
    held.move(150);
    // Capture lost while a release hold is still pending (the normal end of
    // a drag): the click that follows is still the drag's.
    held.lostCapture(false);
    expect(held.active).toBe(false);
    expect(held.swallowClick()).toBe(true);

    const interrupted = createGlassSwitchGesture();
    interrupted.down(100);
    interrupted.move(150);
    interrupted.lostCapture(true);
    expect(interrupted.active).toBe(false);
    expect(interrupted.swallowClick()).toBe(false);
  });

  it("a blur ends the press but keeps the drag's click swallowed", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    gesture.move(150);
    gesture.blur();
    expect(gesture.active).toBe(false);
    expect(gesture.move(170)).toBe(false);
    expect(gesture.swallowClick()).toBe(true);
  });

  it("takes its own threshold", () => {
    const gesture = createGlassSwitchGesture({ thresholdPx: 10 });

    gesture.down(0);
    expect(gesture.move(9)).toBe(false);
    expect(gesture.move(10)).toBe(true);
    gesture.cancel();

    gesture.down(0);
    expect(gesture.up(9)).toBe(false);
    gesture.down(0);
    expect(gesture.up(-10)).toBe(true);
  });

  it("a release with no press measures from the last press", () => {
    // What the control's refs did: a stray pointerup still compares against
    // the last recorded start.
    const gesture = createGlassSwitchGesture();
    expect(gesture.up(0)).toBe(false);
    expect(gesture.up(4)).toBe(true);
  });

  it("a swallowed click closes the drag: a stray release after it is a tap again", () => {
    const gesture = createGlassSwitchGesture();

    gesture.down(100);
    gesture.move(150);
    gesture.up(150);
    expect(gesture.swallowClick()).toBe(true);
    expect(gesture.up(100)).toBe(false);
    expect(gesture.swallowClick()).toBe(false);
  });
});
