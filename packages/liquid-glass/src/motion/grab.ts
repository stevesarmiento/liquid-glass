/**
 * Grabbable material without React or the DOM: a press-and-drag on an
 * anchored glass element does not move it, it deflects it. The deflection
 * (pointer − origin) runs through the rubberband curve, a spring per axis
 * tracks it, and release bounces back to rest. The machine holds the state
 * and is stepped with frame deltas; `computeGrabTransform` turns its
 * deflection into the CSS transform.
 */

import {
  GLASS_DEFORMATION_RELEASE_SPRING,
  GLASS_DEFORMATION_TRACK_SPRING,
  GRAB_FALLOFF_PX,
  GRAB_MAX_PX,
  GRAB_MAX_STRETCH,
  GRAB_MIN_DEFLECTION_PX,
  GRAB_SETTLE_EPSILON_PX,
} from "./constants";
import { createSpring, rubberband, type SpringConfig } from "./spring";

export interface GlassGrabTransform {
  transform: string;
  transformOrigin: string;
}

/**
 * Pure deflection→transform mapping: translate a fraction of the deflection,
 * then stretch along the deflection direction (rotate, anisotropic scale,
 * rotate back) while constricting the cross axis. Returns null at ~zero
 * deflection (identity — clear the inline styles).
 */
export function computeGrabTransform(
  dx: number,
  dy: number,
  options: {
    sizePx: number;
    stretchFactor: number;
    volumeConservation: number;
    translateFactor: number;
  },
): GlassGrabTransform | null {
  const magnitude = Math.hypot(dx, dy);
  if (!Number.isFinite(magnitude) || magnitude < GRAB_MIN_DEFLECTION_PX) return null;

  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const stretch = Math.min(
    GRAB_MAX_STRETCH,
    (magnitude / Math.max(1, options.sizePx)) * options.stretchFactor,
  );
  const translateX = dx * options.translateFactor;
  const translateY = dy * options.translateFactor;

  return {
    transform:
      `translate(${translateX}px, ${translateY}px) ` +
      `rotate(${angleDeg}deg) ` +
      `scale(${1 + stretch}, ${1 - stretch * options.volumeConservation}) ` +
      `rotate(${-angleDeg}deg)`,
    transformOrigin: "center",
  };
}

/** The options of a grab that shape its motion (the hook adds its outputs). */
export interface GlassGrabMotionOptions {
  /**
   * Master switch (e.g. interactivity combined with `disabled`). Latched when
   * a grab begins; when false, the hook never deforms. Defaults to true.
   */
  enabled?: boolean;
  /** Maximum deflection in px (rubberband asymptote). Defaults to 8. */
  maxPx?: number;
  /** Rubberband falloff in px — higher means a slower approach to maxPx. Defaults to 90. */
  falloffPx?: number;
  /** Spring used while tracking the pull. Defaults to GLASS_DEFORMATION_TRACK_SPRING (600/38). */
  trackSpring?: SpringConfig;
  /** Spring used after release (the bounce). Defaults to GLASS_DEFORMATION_RELEASE_SPRING (380/16). */
  releaseSpring?: SpringConfig;
}

export interface GlassGrabMachineDeps {
  /** Current options; read on every call, so they may change at any time. */
  options(): GlassGrabMotionOptions;
  /** Whether the user asked for reduced motion; latched when a grab begins. */
  reducedMotion?(): boolean;
}

export interface GlassGrabMachine {
  /** True between grab and settle/cancel while the deformation may run. */
  readonly active: boolean;
  /** True while the material is held (between `grab` and `release`). */
  readonly dragging: boolean;
  /** Spring-tracked, rubberbanded deflection in px. */
  readonly dx: number;
  readonly dy: number;
  /**
   * Begins a grab anchored at the given coordinates, or re-anchors a running
   * one. Latches `enabled` and reduced motion; while either vetoes, the grab
   * is inert. Returns true when a new grab began, i.e. the caller has to
   * start stepping.
   */
  grab(originX: number, originY: number): boolean;
  /** Feeds the current pointer position; the deflection is pointer − origin, rubberbanded. */
  pull(x: number, y: number): void;
  /**
   * Retargets (0, 0) with the release spring (the bounce). Returns true when
   * the caller has to keep stepping until `step` reports rest.
   */
  release(): boolean;
  /** Stops at once and returns to rest. Returns whether a grab was active. */
  cancel(): boolean;
  /**
   * Advances by `dtMs`. Returns true while the deflection is still moving
   * (read `dx`/`dy`), false once it has come to rest after a release.
   */
  step(dtMs: number): boolean;
}

const finiteOrZero = (value: number): number => (Number.isFinite(value) ? value : 0);

export function createGlassGrabMachine(deps: GlassGrabMachineDeps): GlassGrabMachine {
  const springX = createSpring(GLASS_DEFORMATION_TRACK_SPRING);
  const springY = createSpring(GLASS_DEFORMATION_TRACK_SPRING);
  let active = false;
  let dragging = false;
  let originX = 0;
  let originY = 0;
  /** Rubberbanded deflection targets from the latest pull sample. */
  let targetDx = 0;
  let targetDy = 0;

  return {
    get active() {
      return active;
    },
    get dragging() {
      return dragging;
    },
    get dx() {
      return springX.position;
    },
    get dy() {
      return springY.position;
    },
    grab(nextOriginX, nextOriginY) {
      let began = false;
      if (!dragging) {
        // First grab of a new deformation: latch enabled/reduced-motion and
        // start tracking with the stiff spring pair.
        const options = deps.options();
        active = options.enabled !== false && !(deps.reducedMotion?.() ?? false);
        if (!active) return false;

        dragging = true;
        const track = options.trackSpring ?? GLASS_DEFORMATION_TRACK_SPRING;
        springX.setConfig(track);
        springY.setConfig(track);
        began = true;
      }
      if (!active) return false;

      originX = finiteOrZero(nextOriginX);
      originY = finiteOrZero(nextOriginY);
      targetDx = 0;
      targetDy = 0;
      return began;
    },
    pull(x, y) {
      if (!active || !dragging) return;

      const vx = finiteOrZero(x) - originX;
      const vy = finiteOrZero(y) - originY;
      const distance = Math.hypot(vx, vy);
      if (distance < GRAB_MIN_DEFLECTION_PX) {
        targetDx = 0;
        targetDy = 0;
        return;
      }

      const { maxPx = GRAB_MAX_PX, falloffPx = GRAB_FALLOFF_PX } = deps.options();
      const magnitude = rubberband(distance, maxPx, falloffPx);
      targetDx = (vx / distance) * magnitude;
      targetDy = (vy / distance) * magnitude;
    },
    release() {
      if (!active) return false;

      dragging = false;
      targetDx = 0;
      targetDy = 0;
      const bounce = deps.options().releaseSpring ?? GLASS_DEFORMATION_RELEASE_SPRING;
      springX.setConfig(bounce);
      springY.setConfig(bounce);
      springX.target = 0;
      springY.target = 0;
      return true;
    },
    cancel() {
      const wasActive = active;
      dragging = false;
      active = false;
      targetDx = 0;
      targetDy = 0;
      for (const spring of [springX, springY]) {
        spring.position = 0;
        spring.velocity = 0;
        spring.target = 0;
      }
      return wasActive;
    },
    step(dtMs) {
      if (dragging) {
        springX.target = targetDx;
        springY.target = targetDy;
      }
      springX.step(dtMs);
      springY.step(dtMs);

      if (
        !dragging &&
        springX.isSettled(GRAB_SETTLE_EPSILON_PX) &&
        springY.isSettled(GRAB_SETTLE_EPSILON_PX)
      ) {
        springX.position = 0;
        springX.velocity = 0;
        springY.position = 0;
        springY.velocity = 0;
        active = false;
        return false;
      }
      return true;
    },
  };
}
