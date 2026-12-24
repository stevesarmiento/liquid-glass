/**
 * The switch's thumb. The lens follows the grab continuously; the track
 * previews a binary choice, and only release commits it. A tap carries the
 * lifted lens to the other side.
 *
 * Free of React and the DOM: feed it presses and frame times, read a frame.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md).
 */

import {
  SWITCH_THUMB as config,
  THUMB_TUNED_HZ,
  createLift,
  liftMoving,
  liftPress,
  liftRelease,
  liftSnap,
  stepLift,
  type GlassThumbFrame,
} from "./motion";
import { createThumbSpring, rubberBand, springSet, springTo, stepSpring } from "./spring";

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export interface GlassThumbSwitchLayout {
  /** The switch's width, px. */
  readonly width: number;
  /** How far the thumb travels from off to on, px. */
  readonly travel: number;
  readonly rtl: boolean;
}

export interface GlassThumbSwitchFrame extends GlassThumbFrame {
  /** 0 off, 1 on, with a little elastic travel past each end. */
  readonly position: number;
  /** The thumb's offset from its off place, px (negative in right-to-left). */
  readonly offset: number;
  /** The side to show as chosen: where a drag would land, else the checked state. */
  readonly on: boolean;
}

export interface GlassThumbSwitchMachine {
  layout(layout: GlassThumbSwitchLayout): void;
  /** The checked state from outside. Animated unless `animate` is false. */
  setChecked(checked: boolean, animate?: boolean): void;
  /** A press at `x` (px from the switch's left edge), at time `now` (ms). */
  press(x: number, now: number): void;
  drag(x: number): void;
  /**
   * The press ended. With `commit`, returns the state the switch lands on: a
   * drag lands where it was taken, a tap toggles. Without, it returns to the
   * current state and returns null.
   */
  release(commit: boolean, now: number): boolean | null;
  /**
   * Keeps the thumb lifted with nothing pressing it, until it is let go
   * again: for demos, and for showing the lens while something else is
   * going on. The thumb still follows `setChecked`, and still takes presses.
   * Not part of the port.
   */
  hold(held: boolean, now: number): void;
  /** Advances by `dt` seconds to time `now` (ms). */
  advance(dt: number, now: number): GlassThumbSwitchFrame;
  /** Lifted: by a press, or by `hold`. */
  readonly pressed: boolean;
  /** A press is in progress (`press` was called and `release` has not been). */
  readonly dragging: boolean;
}

export interface GlassThumbSwitchMachineOptions {
  /** Asked whenever motion would start: true leaves out every spring. */
  reducedMotion?: () => boolean;
  /**
   * Asked every frame: false keeps the lens's shape still (no stretch with
   * its speed, no pull past an end of the track). The thumb still lifts and
   * travels on its springs. Not part of the port. Default: it deforms.
   */
  deformation?: () => boolean;
}

export function createGlassThumbSwitchMachine(
  checked: boolean,
  options: GlassThumbSwitchMachineOptions = {},
): GlassThumbSwitchMachine {
  let layout: GlassThumbSwitchLayout = { width: 0, travel: 0, rtl: false };
  let current = checked;
  const position = createThumbSpring(checked ? 1 : 0);
  const lift = createLift();
  const stretch = createThumbSpring();
  let pressed = false;
  /** Lifted by `hold` rather than by a press. */
  let holding = false;
  let lastTime = 0;
  let fallAt: number | null = null;
  let lastPosition: number | null = null;
  let drag: {
    x: number;
    origin: number;
    start: boolean;
    oppositeHalf: boolean;
    moved: boolean;
    landing: boolean;
  } | null = null;
  const reduced = (): boolean => options.reducedMotion?.() ?? false;
  const deforms = (): boolean => options.deformation?.() ?? true;

  const goTo = (target: number, dragging = false): void => {
    if (reduced()) springSet(position, target);
    else if (position.active || target !== position.value)
      springTo(position, target, dragging ? config.follow : config.travel);
  };

  const landing = (x: number): boolean => {
    if (!drag) return current;
    if (!drag.oppositeHalf) return x >= layout.width / 2 !== layout.rtl;
    const delta = (x - drag.x) * (layout.rtl ? -1 : 1);
    return drag.start ? delta >= -layout.width * config.dragCommit : delta > layout.width * config.dragCommit;
  };

  /** The lift, and the stretch that follows the thumb's speed along its path (px). */
  const advanceThumb = (dt: number, now: number, along: number): GlassThumbFrame => {
    const still = reduced();
    if (still) {
      liftSnap(lift, pressed);
      springSet(stretch, 0);
      fallAt = null;
    } else {
      // Split a frame at lift-off so a fast click still shows the whole rise.
      if (!pressed && fallAt !== null && now >= fallAt) {
        stepLift(lift, Math.max(0, fallAt - lastTime) / 1000, config.lift);
        liftRelease(lift, config.lift);
        lastTime = fallAt;
        fallAt = null;
      }
      stepLift(lift, Math.max(0, now - lastTime) / 1000, config.lift);
    }
    lastTime = now;
    const progress = clamp(lift.value.value, 0, 1);
    const speed = lastPosition !== null && dt > 0 ? Math.abs(along - lastPosition) / dt : 0;
    lastPosition = along;
    const target = Math.min(config.stretchMax, speed * config.stretchPerSpeed) * progress;
    if (!still && progress > 0 && deforms()) {
      if (target !== stretch.target) springTo(stretch, target, config.stretchSpring);
      stepSpring(stretch, dt);
    } else if (stretch.active || stretch.value !== 0) springSet(stretch, 0);
    return {
      progress,
      stretch: clamp(stretch.value, -config.stretchMax, config.stretchMax) * progress,
      moving: liftMoving(lift) || (!pressed && fallAt !== null) || stretch.active,
    };
  };

  return {
    get pressed() {
      return pressed;
    },
    get dragging() {
      return drag !== null;
    },
    layout(next) {
      layout = next;
    },
    setChecked(next, animate = true) {
      current = next;
      if (drag) return;
      if (animate) goTo(Number(next));
      else springSet(position, next ? 1 : 0);
    },
    press(x, now) {
      if (drag) return;
      const half = x >= layout.width / 2 !== layout.rtl;
      drag = {
        x,
        origin: position.value,
        start: current,
        oppositeHalf: half !== current,
        moved: false,
        landing: current,
      };
      if (pressed) return;
      pressed = true;
      lastTime = now;
      fallAt = now + config.minLiftMs;
      liftPress(lift, config.lift);
    },
    drag(x) {
      if (!drag) return;
      drag.moved ||= Math.abs(x - drag.x) > config.dragSlop;
      if (!drag.moved) return;
      drag.landing = landing(x);
      if (layout.travel <= 0) return;
      const delta = (x - drag.x) * (layout.rtl ? -1 : 1);
      const at = drag.origin + delta / layout.travel;
      const edge = clamp(at, 0, 1);
      const pull = reduced() || !deforms() ? 0 : rubberBand(at - edge, config.pullLimit);
      goTo(edge + pull, true);
    },
    release(commit, now) {
      const ended = drag;
      if (!ended) return null;
      drag = null;
      if (pressed && !holding) {
        pressed = false;
        fallAt = Math.max(now, fallAt ?? now);
      }
      if (!commit) {
        goTo(Number(current));
        return null;
      }
      const result = ended.moved ? ended.landing : !current;
      goTo(Number(result));
      return result;
    },
    hold(held, now) {
      if (held === holding) return;
      holding = held;
      if (held) {
        if (pressed) return;
        pressed = true;
        lastTime = now;
        fallAt = now + config.minLiftMs;
        liftPress(lift, config.lift);
      } else if (pressed && !drag) {
        pressed = false;
        fallAt = Math.max(now, fallAt ?? now);
      }
    },
    advance(dt, now) {
      if (reduced() && position.active) springSet(position, position.target);
      const direction = layout.travel * (layout.rtl ? -1 : 1);
      let left = Math.min(dt, 0.1);
      let frame: GlassThumbFrame;
      do {
        const h = Math.min(left, 1 / THUMB_TUNED_HZ);
        stepSpring(position, h);
        left -= h;
        frame = advanceThumb(h, now - left * 1000, position.value * direction);
      } while (left > 0);
      // Keep the rubber band under tension after the pointer stops. The value
      // still commits only once, and never leaves the two logical stops.
      const excess = position.value - clamp(position.value, 0, 1);
      // (A thumb that does not deform may still overshoot an end on its spring: no strain in that.)
      const strain = deforms() ? Math.min(1, Math.abs(excess) / config.pullLimit) : 0;
      const offset = position.value * direction;
      return {
        ...frame,
        stretch: Math.min(config.stretchMax, frame.stretch + strain * frame.progress * config.stretchMax),
        position: position.value,
        offset,
        on: drag?.moved ? drag.landing : current,
        moving: position.active || frame.moving,
      };
    },
  };
}
