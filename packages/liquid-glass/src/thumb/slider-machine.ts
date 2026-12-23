/**
 * The slider's thumb. The value changes as soon as the pointer moves; the
 * glass can rock slightly around the end of the fill without bouncing the
 * value or the track.
 *
 * Free of React and the DOM: feed it presses and frame times, read a frame.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md).
 */

import {
  SLIDER_THUMB as slider,
  THUMB_TUNED_HZ,
  createLift,
  liftMoving,
  liftPress,
  liftRelease,
  liftSnap,
  stepLift,
  type GlassThumbFrame,
} from "./motion";
import {
  createThumbSpring,
  rubberBand,
  springSet,
  springTo,
  stepRate,
  stepSpring,
  type ThumbSpringParams,
} from "./spring";

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

interface DeformParams {
  readonly spring: ThumbSpringParams;
  readonly fastAt: number;
  readonly fastest: number;
  readonly jolt: number;
  readonly narrowest: number;
  readonly widest: number;
}

interface Deform {
  stretch: number;
  rate: number;
  pace: number;
}

const deformMoving = (state: Deform): boolean =>
  Math.abs(state.stretch) > 5e-4 || Math.abs(state.rate) > 0.005;

/**
 * The lens squashes along its path with speed and wobbles back when it
 * stops: a spring whose target is the speed, kicked the other way when the
 * finger slows down.
 */
function stepDeform(state: Deform, speed: number, params: DeformParams, dt: number): void {
  if (dt <= 0) return;
  const pace = Math.min(1, Math.abs(speed) / params.fastAt);
  const kick = params.jolt * Math.min(0, pace - state.pace);
  const next = stepRate(state.stretch, state.rate + kick, pace * params.fastest, params.spring, dt);
  state.stretch = clamp(next.value, params.narrowest, params.widest);
  state.rate = next.rate;
  state.pace = pace;
  if (pace === 0 && !deformMoving(state)) {
    state.rate = 0;
    state.stretch = 0;
  }
}

export interface GlassThumbSliderFrame extends GlassThumbFrame {
  /** Visual position along the rail, in px, before pulling past an end. */
  readonly position: number;
  /** How far the thumb is pulled past an end, px (signed). */
  readonly pull: number;
  readonly lensOffset: number;
}

export interface GlassThumbSliderMachine {
  /** A press at time `now` (ms). */
  press(now: number, rtl?: boolean): void;
  release(now: number): void;
  /**
   * Advances by `dt` seconds to time `now` (ms). `position` is where the
   * value puts the thumb along the rail and `excess` how far the pointer is
   * past an end, both in px.
   */
  advance(dt: number, now: number, position: number, excess?: number): GlassThumbSliderFrame;
  readonly pressed: boolean;
}

export interface GlassThumbSliderMachineOptions {
  /** Asked every frame: true leaves out every spring. */
  reducedMotion?: () => boolean;
  /**
   * Asked every frame: false keeps the lens's shape still and on the thumb
   * (no pull past an end of the track, nothing that follows its speed). The
   * thumb still lifts and follows the value on its springs. Not part of the
   * port. Default: it deforms.
   */
  deformation?: () => boolean;
  /**
   * Asked every frame: false leaves out what follows the thumb's speed (the
   * lens lengthening and trailing behind), and keeps the pull past an end.
   * Not part of the port. Default: it lags.
   */
  lag?: () => boolean;
}

export function createGlassThumbSliderMachine(
  options: GlassThumbSliderMachineOptions = {},
): GlassThumbSliderMachine {
  const lift = createLift();
  const travel = createThumbSpring();
  const pull = createThumbSpring();
  const { deform } = slider;
  const still = { value: 0, rate: 0 };
  let velocity = still;
  const shape: Deform = { stretch: 0, rate: 0, pace: 0 };
  let direction = 1;
  let pressed = false;
  let initialized = false;
  let liftAt = 0;

  return {
    get pressed() {
      return pressed;
    },
    press(now, rtl = false) {
      if (pressed) return;
      pressed = true;
      direction = rtl ? -1 : 1;
      liftAt = now;
      liftPress(lift, slider.lift);
    },
    release(now) {
      if (!pressed) return;
      pressed = false;
      stepLift(lift, Math.max(0, now - liftAt) / 1000, slider.lift);
      liftAt = now;
      liftRelease(lift, slider.lift);
    },
    advance(dt, now, position, excess = 0) {
      const reduced = options.reducedMotion?.() ?? false;
      const deforms = options.deformation?.() ?? true;
      const lags = deforms && (options.lag?.() ?? true);
      if (reduced) {
        liftSnap(lift, pressed);
        springSet(pull, 0);
      } else {
        // The frame loop caps dt for continuous input. Time the short lift
        // from the actual press, even if a frame was missed.
        stepLift(lift, Math.max(0, now - liftAt) / 1000, slider.lift);
        liftAt = Math.max(liftAt, now);
        const edge = pressed && deforms ? rubberBand(excess, slider.pullLimit) : 0;
        if (edge !== pull.target) springTo(pull, edge, slider.edge);
        stepSpring(pull, dt);
      }

      const progress = clamp(lift.value.value, 0, 1);
      // Integrate the follower and both secondary springs on the same clock.
      // Let the glass finish ringing after travel has reached its destination.
      if (!initialized || reduced || (!pressed && !travel.active && !liftMoving(lift))) {
        springSet(travel, position);
      } else if (position !== travel.target) springTo(travel, position, slider.follow);
      initialized = true;
      if (reduced || progress === 0) {
        stepSpring(travel, dt);
        velocity = still;
        shape.stretch = shape.rate = shape.pace = 0;
      } else {
        // Interpolate the two frame samples. Sampling intermediate peaks of
        // a stepped input would add artificial lag during constant-speed drags.
        const duration = Math.min(dt, 0.1);
        const previous = travel.velocity;
        stepSpring(travel, duration);
        if (lags) {
          for (let left = duration; left > 0; left -= 1 / THUMB_TUNED_HZ) {
            const h = Math.min(left, 1 / THUMB_TUNED_HZ);
            const speed = travel.velocity + (previous - travel.velocity) * (left / duration);
            velocity = stepRate(velocity.value, velocity.rate, speed * direction, deform.spring, h);
            stepDeform(shape, speed, deform, h);
          }
          // Once the fill stops, judge the remaining wobble in visible pixels.
          if (
            !travel.active &&
            Math.abs(velocity.value * deform.lag) < 0.01 &&
            Math.abs(velocity.rate * deform.lag) < 0.1
          )
            velocity = still;
        } else {
          // Nothing follows the thumb's speed: the lens keeps its shape and its place.
          velocity = still;
          shape.stretch = shape.rate = shape.pace = 0;
        }
      }
      const speed = travel.velocity * direction;
      const offset = lags
        ? clamp((velocity.value - speed) * deform.lag, -deform.maxOffset, deform.maxOffset)
        : 0;
      // Holding beyond an end keeps the lens elongated even after the pointer stops.
      const strain = Math.abs(pull.value) / slider.pullLimit;
      const stretch = clamp(shape.stretch + strain * slider.pullStretch, deform.narrowest, deform.widest);
      return {
        progress,
        position: travel.value,
        lensOffset: offset * progress,
        pull: pull.value,
        stretch: stretch * progress,
        moving: liftMoving(lift) || travel.active || pull.active || deformMoving(shape) || velocity !== still,
      };
    },
  };
}
