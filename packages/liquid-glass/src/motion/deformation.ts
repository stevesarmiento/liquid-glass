/**
 * One-axis material deformation without React or the DOM: the pull on a
 * thumb or a whole control runs through a rubberband curve, a spring tracks
 * it, and release bounces back to rest. The machine holds the state and is
 * stepped with frame deltas; `computeDeformationTransform` turns its position
 * into the CSS transform.
 */

import { now } from "./clock";
import {
  DEFORMATION_FALLOFF_PX,
  DEFORMATION_LAG_FALLOFF_PX,
  DEFORMATION_LAG_MAX_RATIO,
  DEFORMATION_LAG_VELOCITY_GAIN_MS,
  DEFORMATION_MAX_PX,
  DEFORMATION_MIN_SCALE,
  DEFORMATION_SETTLE_EPSILON_PX,
  DEFORMATION_STRETCH_RATIO,
  DEFORMATION_TRANSLATE_RATIO,
  DEFORMATION_VOLUME_CONSERVATION,
  GLASS_DEFORMATION_RELEASE_SPRING,
  GLASS_DEFORMATION_TRACK_SPRING,
  POINTER_MIN_SAMPLE_INTERVAL_MS,
  POINTER_VELOCITY_DECAY_MS,
  POINTER_VELOCITY_SMOOTHING,
} from "./constants";
import { createSpring, rubberband, type SpringConfig } from "./spring";

export interface GlassDeformationOptions {
  /**
   * Master switch (e.g. a `materialDeformation` prop combined with
   * `disabled`). Latched when a deformation begins; when false, the hook
   * never writes a transform. Defaults to true.
   */
  enabled?: boolean;
  /** Axis the material deforms along. Defaults to "x". */
  axis?: "x" | "y";
  /**
   * - "pull" (default): drag-overshoot stretch. The element translates with
   *   the pull, stretches along the axis away from an anchor on the side
   *   opposite the pull, and constricts on the cross axis.
   * - "press": centered compression. The element constricts along the axis
   *   around its center (no translation) and bulges on the cross axis — a
   *   press squish.
   * - "swell": centered expansion. The element grows along the axis around
   *   its center and grows on the cross axis by `volumeConservation` — a
   *   press that makes the material rise toward the finger instead of
   *   compressing (volumeConservation 1 = uniform scale-up).
   */
  mode?: "pull" | "press" | "swell";
  /**
   * Extent of the element along the deformation axis, in px; normalizes the
   * stretch factor. Defaults to the element's measured size.
   */
  sizePx?: number;
  /** Maximum apex deformation in px (rubberband asymptote). Defaults to 10. */
  maxPx?: number;
  /** Rubberband falloff in px — higher means a slower approach to maxPx. Defaults to 80. */
  falloffPx?: number;
  /**
   * Cross-axis counter-scale per unit of axis scale, so the material reads as
   * conserving volume. Defaults to 0.65.
   */
  volumeConservation?: number;
  /** Spring used while tracking the pull. Defaults to GLASS_DEFORMATION_TRACK_SPRING. */
  trackSpring?: SpringConfig;
  /** Spring used after release (the bounce). Defaults to GLASS_DEFORMATION_RELEASE_SPRING. */
  releaseSpring?: SpringConfig;
  /** Enables the subtle velocity-based stretch while dragging mid-track. */
  lagEnabled?: boolean;
  /** Cap in px for the mid-track lag stretch. Defaults to 40% of maxPx. */
  lagMaxPx?: number;
}

/** Converts pointer coordinate samples into instantaneous velocities (px/ms). */
export interface GlassPointerVelocityTracker {
  /**
   * Feeds one pointer coordinate. Returns the instantaneous velocity in
   * px/ms, or undefined when there is nothing to report yet (first sample, or
   * samples closer together than the folding threshold).
   */
  sample(coordinate: number): number | undefined;
  /** Forgets previous samples. Call when a new drag begins. */
  reset(): void;
}

/**
 * Companion to the deformation's `setPull`: tracks successive pointer
 * coordinates and yields the instantaneous velocity samples the lag stretch
 * consumes. Samples closer together than 0.5ms are folded into the previous
 * one so duplicate pointer events cannot produce velocity spikes.
 */
export function createGlassPointerVelocityTracker(): GlassPointerVelocityTracker {
  let lastCoordinate: number | null = null;
  let lastTime: number | null = null;

  return {
    sample(coordinate: number) {
      const sampleTime = now();
      if (lastCoordinate === null || lastTime === null) {
        lastCoordinate = coordinate;
        lastTime = sampleTime;
        return undefined;
      }

      const dt = sampleTime - lastTime;
      if (dt < POINTER_MIN_SAMPLE_INTERVAL_MS) return undefined;

      const velocity = (coordinate - lastCoordinate) / dt;
      lastCoordinate = coordinate;
      lastTime = sampleTime;
      return velocity;
    },
    reset() {
      lastCoordinate = null;
      lastTime = null;
    },
  };
}

export interface GlassDeformationTransform {
  transform: string;
  transformOrigin: string;
}

/**
 * Pure deformation→transform mapping. `sizePx` is the element's extent along
 * the axis. In "pull" mode the element translates with the pull and stretches
 * away from an anchor on the side opposite it while the cross axis
 * constricts; "press" and "swell" scale around the center instead.
 */
export function computeDeformationTransform(
  deformationPx: number,
  options: {
    sizePx: number;
    axis?: "x" | "y";
    mode?: "pull" | "press" | "swell";
    volumeConservation?: number;
  },
): GlassDeformationTransform {
  const { axis = "x", mode = "pull", volumeConservation = DEFORMATION_VOLUME_CONSERVATION } = options;
  const vertical = axis === "y";
  const size = Math.max(1, options.sizePx);
  const stretch = (Math.abs(deformationPx) / size) * DEFORMATION_STRETCH_RATIO;

  if (mode === "press" || mode === "swell") {
    // Centered press deformation: "press" constricts the axis while the
    // cross axis bulges; "swell" grows both (the material rises toward
    // the finger instead of compressing).
    const scaleAlong =
      mode === "swell" ? 1 + stretch : Math.max(DEFORMATION_MIN_SCALE, 1 - stretch);
    const scaleAcross = 1 + stretch * volumeConservation;
    return {
      transformOrigin: "center",
      transform: vertical
        ? `scaleX(${scaleAcross}) scaleY(${scaleAlong})`
        : `scaleX(${scaleAlong}) scaleY(${scaleAcross})`,
    };
  }

  const scaleAlong = 1 + stretch;
  const scaleAcross = 1 - stretch * volumeConservation;
  // Anchor on the side opposite the pull so the material stretches away
  // from its anchor. Near zero the transform is ~identity, so the origin
  // flip during a bounce zero-crossing is invisible.
  if (vertical) {
    return {
      transformOrigin: deformationPx >= 0 ? "center top" : "center bottom",
      transform: `translateY(${deformationPx * DEFORMATION_TRANSLATE_RATIO}px) scaleX(${scaleAcross}) scaleY(${scaleAlong})`,
    };
  }
  return {
    transformOrigin: deformationPx >= 0 ? "left center" : "right center",
    transform: `translateX(${deformationPx * DEFORMATION_TRANSLATE_RATIO}px) scaleX(${scaleAlong}) scaleY(${scaleAcross})`,
  };
}

/**
 * Where the spring should aim for a pull (px before the rubberband curve)
 * and, when the pull is zero and the lag is on, for the pointer velocity
 * (px/ms): the signed, rubberbanded deformation in px.
 */
export function computeDeformationTarget(
  pullPx: number,
  velocity: number,
  options: Pick<GlassDeformationOptions, "maxPx" | "falloffPx" | "lagEnabled" | "lagMaxPx"> = {},
): number {
  const {
    maxPx = DEFORMATION_MAX_PX,
    falloffPx = DEFORMATION_FALLOFF_PX,
    lagEnabled = false,
    lagMaxPx,
  } = options;

  if (pullPx !== 0) {
    return Math.sign(pullPx) * rubberband(Math.abs(pullPx), maxPx, falloffPx);
  }
  if (!lagEnabled) return 0;

  const lagCap = lagMaxPx ?? maxPx * DEFORMATION_LAG_MAX_RATIO;
  const stretchInput = Math.abs(velocity) * DEFORMATION_LAG_VELOCITY_GAIN_MS;
  return Math.sign(velocity) * rubberband(stretchInput, lagCap, DEFORMATION_LAG_FALLOFF_PX);
}

export interface GlassDeformationMachineDeps {
  /** Current options; read on every call, so they may change at any time. */
  options(): GlassDeformationOptions;
  /** Whether the user asked for reduced motion; latched when a deformation begins. */
  reducedMotion?(): boolean;
}

export interface GlassDeformationMachine {
  /** True between the first `setPull` and settle/cancel when deformation may run. */
  readonly active: boolean;
  /** True while the material is held (between the first `setPull` and `release`). */
  readonly dragging: boolean;
  /** Spring-tracked, rubberbanded deformation in px. */
  readonly position: number;
  /**
   * Feeds the signed pull in px (before the rubberband curve) and optionally
   * an instantaneous pointer velocity sample in px/ms. The first call after
   * release/cancel begins a new deformation: it latches `enabled` and reduced
   * motion and switches to the tracking spring. Returns true when that
   * happened, i.e. the caller has to start stepping.
   */
  setPull(px: number, velocity?: number): boolean;
  /**
   * Retargets zero with the release spring (the bounce). Returns true when
   * the caller has to keep stepping until `step` reports rest.
   */
  release(): boolean;
  /** Stops at once and returns to rest. */
  cancel(): void;
  /**
   * Advances by `dtMs`. Returns true while the deformation is still moving
   * (read `position`), false once it has come to rest after a release.
   */
  step(dtMs: number): boolean;
}

export function createGlassDeformationMachine(
  deps: GlassDeformationMachineDeps,
): GlassDeformationMachine {
  const spring = createSpring(GLASS_DEFORMATION_TRACK_SPRING);
  let active = false;
  let dragging = false;
  /** Signed pull px from the latest sample. */
  let pullPx = 0;
  /** Smoothed pointer velocity in px/ms. */
  let velocity = 0;

  return {
    get active() {
      return active;
    },
    get dragging() {
      return dragging;
    },
    get position() {
      return spring.position;
    },
    setPull(px, velocitySample) {
      let began = false;
      if (!dragging) {
        // First pull of a new deformation: latch enabled/reduced-motion and
        // start tracking with the stiff spring.
        const options = deps.options();
        active = options.enabled !== false && !(deps.reducedMotion?.() ?? false);
        if (!active) return false;

        dragging = true;
        pullPx = 0;
        velocity = 0;
        spring.setConfig(options.trackSpring ?? GLASS_DEFORMATION_TRACK_SPRING);
        spring.target = 0;
        began = true;
      }
      if (!active) return false;

      if (velocitySample !== undefined && Number.isFinite(velocitySample)) {
        velocity =
          velocity * (1 - POINTER_VELOCITY_SMOOTHING) + velocitySample * POINTER_VELOCITY_SMOOTHING;
      }
      pullPx = px;
      return began;
    },
    release() {
      if (!active) return false;

      dragging = false;
      pullPx = 0;
      velocity = 0;
      spring.setConfig(deps.options().releaseSpring ?? GLASS_DEFORMATION_RELEASE_SPRING);
      spring.target = 0;
      return true;
    },
    cancel() {
      dragging = false;
      active = false;
      pullPx = 0;
      velocity = 0;
      spring.position = 0;
      spring.velocity = 0;
      spring.target = 0;
    },
    step(dtMs) {
      if (dragging) {
        // Pointer-move events stop when the pointer rests, so decay the
        // velocity estimate here to let the lag stretch spring back to zero.
        velocity *= Math.exp(-Math.max(0, dtMs) / POINTER_VELOCITY_DECAY_MS);
        spring.target = computeDeformationTarget(pullPx, velocity, deps.options());
      }

      spring.step(dtMs);

      if (!dragging && spring.isSettled(DEFORMATION_SETTLE_EPSILON_PX)) {
        spring.position = 0;
        spring.velocity = 0;
        active = false;
        return false;
      }
      return true;
    },
  };
}
