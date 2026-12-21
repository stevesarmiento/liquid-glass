/**
 * The pointer gesture of a switch, without React or the DOM: a press that
 * stays put is a tap (the click toggles), one that travels past a threshold
 * is a drag (the knob follows, the release decides, and the click the
 * browser sends afterwards is swallowed).
 */

import { SWITCH_DRAG_THRESHOLD_PX } from "./constants";

export interface GlassSwitchGestureOptions {
  /** Pointer travel in px before a press becomes a drag. Defaults to 4. */
  thresholdPx?: number;
}

export interface GlassSwitchGesture {
  /** True between `down` and `up`/`cancel`/`lostCapture`. */
  readonly active: boolean;
  /** A press begins at pointer x. */
  down(x: number): void;
  /**
   * The pointer moved. Returns true when it is now at least the threshold
   * away from where it went down — the knob should follow it. (A pointer
   * that comes back inside the threshold stops moving the knob, but the
   * gesture stays a drag.) False when no press is active.
   */
  move(x: number): boolean;
  /**
   * The press ends at pointer x. Returns true when the gesture was a drag:
   * the caller decides the state from where the knob was dropped.
   */
  up(x: number): boolean;
  /** The press was cancelled: nothing to decide, and the next click counts. */
  cancel(): void;
  /**
   * Pointer capture was lost. `released` says whether the press itself was
   * let go by that (no hold pending); if so the next click counts again.
   */
  lostCapture(released: boolean): void;
  /** The control lost focus mid-press. */
  blur(): void;
  /**
   * A click arrived. Returns true when it belongs to a drag that already
   * decided the state and must be ignored; the one after it counts again.
   */
  swallowClick(): boolean;
}

/** Where on the knob's travel (0..1) a dropped drag turns the switch on. */
export const switchCheckedAt = (ratio: number): boolean => ratio >= 0.5;

export function createGlassSwitchGesture(options: GlassSwitchGestureOptions = {}): GlassSwitchGesture {
  const thresholdPx = options.thresholdPx ?? SWITCH_DRAG_THRESHOLD_PX;
  let active = false;
  let startX = 0;
  let dragged = false;
  let suppressClick = false;

  return {
    get active() {
      return active;
    },
    down(x) {
      startX = x;
      dragged = false;
      active = true;
      suppressClick = false;
    },
    move(x) {
      if (!active) return false;
      if (Math.abs(x - startX) < thresholdPx) return false;
      dragged = true;
      suppressClick = true;
      return true;
    },
    up(x) {
      const wasDrag = dragged || Math.abs(x - startX) >= thresholdPx;
      active = false;
      if (wasDrag) {
        dragged = true;
        suppressClick = true;
      }
      return wasDrag;
    },
    cancel() {
      active = false;
      suppressClick = false;
    },
    lostCapture(released) {
      active = false;
      if (released) suppressClick = false;
    },
    blur() {
      active = false;
    },
    swallowClick() {
      if (!suppressClick) return false;
      dragged = false;
      suppressClick = false;
      return true;
    },
  };
}
