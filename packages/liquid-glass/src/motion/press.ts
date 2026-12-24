/**
 * The press behaviour of glass controls, without React or the DOM: which keys
 * activate, the pressed state with its hold after a release, the 0..1 press
 * tween, and the optics boost that follows it.
 */

import type { LensParams } from "../engine/types";

import {
  PRESS_BOOST_GLOW,
  PRESS_BOOST_MAX_GLOW,
  PRESS_BOOST_SCALE,
  PRESS_HOLD_MS,
} from "./constants";

/** True for the keys that activate a button-like control (Space/Enter). */
export const isGlassActivationKey = (key: string): boolean =>
  key === " " || key === "Enter" || key === "Spacebar";

/** The press tween's easing: fast attack, soft landing. */
export const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;

/**
 * Minimal lens shape `boostGlassLens` operates on. Allows preset lenses that
 * omit derived fields (e.g. `mapSize`, which GlassNode auto-computes).
 */
export type GlassBoostableLens = Partial<LensParams> & Pick<LensParams, "scaleX" | "scaleY" | "glow">;

/** Progress-scaled optics boost applied by `boostGlassLens`. */
export interface GlassLensBoost {
  /** Lens scale multiplier at full press. Defaults to 1.15. */
  scale?: number;
  /** Additive glow at full press. Defaults to 0.45. */
  glow?: number;
  /** Cap for the boosted glow. Defaults to 2. */
  maxGlow?: number;
  /**
   * Quantizes the GLOW term of the tween to this many steps. Glow is the only
   * boosted parameter baked into the displacement map (`mapKey` excludes
   * scaleX/scaleY), so each tween frame at continuous glow generates a fresh
   * O(mapSize²) map. With e.g. 8 steps a full press touches at most 9 map-
   * cache keys — shared by every control with the same optics — while the
   * dominant visible cue (scale) stays perfectly continuous via shader
   * uniforms / feColorMatrix. Endpoints (progress 0 and 1) are always exact.
   * Omit for the legacy continuous glow.
   */
  glowSteps?: number;
}

/**
 * Derives progress-boosted optics from resting lens params: lens scale and
 * glow rise with `progress` (0..1) so a press intensifies the refraction
 * instead of swapping maps. With the default boost this is the glass pressed
 * cue (scale ×1.15, +0.45 glow, capped at 2).
 */
export function boostGlassLens<L extends GlassBoostableLens>(
  lens: L,
  progress: number,
  boost?: GlassLensBoost,
): L {
  const scale = boost?.scale ?? PRESS_BOOST_SCALE;
  const glow = boost?.glow ?? PRESS_BOOST_GLOW;
  const maxGlow = boost?.maxGlow ?? PRESS_BOOST_MAX_GLOW;
  const glowSteps = boost?.glowSteps;
  const glowProgress =
    glowSteps && glowSteps > 0 ? Math.round(progress * glowSteps) / glowSteps : progress;
  return {
    ...lens,
    scaleX: lens.scaleX * (1 + (scale - 1) * progress),
    scaleY: lens.scaleY * (1 + (scale - 1) * progress),
    glow: Math.min(maxGlow, lens.glow + glow * glowProgress),
  };
}

export interface GlassPressMachineOptions {
  /** Hold after a release, in ms; read when a hold starts. Defaults to 320. */
  holdMs?(): number | undefined;
  /** Called whenever the pressed state changes. */
  onChange?(pressed: boolean): void;
}

/**
 * The pressed state with its post-release hold: the material stays excited
 * for `holdMs` after a release instead of dropping at once.
 */
export interface GlassPressMachine {
  /** True from a press until the hold after its release has run out. */
  readonly pressed: boolean;
  /** Enters the pressed state and cancels any pending hold-release. */
  press(): void;
  /** Enters the pressed state now and auto-releases after `holdMs`. */
  holdRelease(): void;
  /**
   * Releases only when no hold-release is pending (lost-pointer-capture
   * semantics: a completed press keeps its hold). Returns true if it released.
   */
  releaseIfIdle(): boolean;
  /** Releases immediately and clears any pending hold-release. */
  cancel(): void;
  /** Drops a pending hold-release without changing the state (teardown). */
  dispose(): void;
}

export function createGlassPressMachine(options: GlassPressMachineOptions = {}): GlassPressMachine {
  let pressed = false;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;

  const set = (next: boolean) => {
    if (pressed === next) return;
    pressed = next;
    options.onChange?.(next);
  };

  const clearReleaseTimer = () => {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  };

  return {
    get pressed() {
      return pressed;
    },
    press() {
      clearReleaseTimer();
      set(true);
    },
    holdRelease() {
      set(true);
      clearReleaseTimer();
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        set(false);
      }, options.holdMs?.() ?? PRESS_HOLD_MS);
    },
    releaseIfIdle() {
      if (releaseTimer !== null) return false;
      set(false);
      return true;
    },
    cancel() {
      clearReleaseTimer();
      set(false);
    },
    dispose() {
      clearReleaseTimer();
    },
  };
}

/**
 * The 0..1 press tween: eased toward the pressed state over a fixed duration,
 * restarting from wherever it is when the target flips mid-flight. Time is
 * passed in, so it is deterministic.
 */
export interface GlassPressTween {
  /** Current progress, 0 (rest) to 1 (fully pressed). */
  readonly value: number;
  /** True while a tween toward the target is still running. */
  readonly running: boolean;
  /**
   * Aims at `target` starting at `nowMs`: `inMs` when rising, `outMs` when
   * falling. Returns false when the value is already there (nothing to run).
   */
  retarget(target: 0 | 1, nowMs: number, inMs: number, outMs: number): boolean;
  /** Advances to `nowMs`. Returns true while the tween still has to run. */
  step(nowMs: number): boolean;
  /** Jumps to `target` and stops (reduced motion, no animation frames). */
  snap(target: 0 | 1): void;
  /** Stops where it is; the next `retarget` starts from the current value. */
  stop(): void;
}

export function createGlassPressTween(initial: 0 | 1 = 0): GlassPressTween {
  let value: number = initial;
  let from: number = initial;
  let target: number = initial;
  let startedAt = 0;
  let durationMs = 0;
  let running = false;

  return {
    get value() {
      return value;
    },
    get running() {
      return running;
    },
    retarget(nextTarget, nowMs, inMs, outMs) {
      running = false;
      if (value === nextTarget) return false;
      from = value;
      target = nextTarget;
      durationMs = nextTarget > from ? inMs : outMs;
      startedAt = nowMs;
      running = true;
      return true;
    },
    step(nowMs) {
      if (!running) return false;
      // A frame's timestamp can lie a little before the moment the tween was
      // aimed (both happen within one frame): that is progress 0, not negative.
      const t = durationMs > 0 ? Math.min(1, Math.max(0, (nowMs - startedAt) / durationMs)) : 1;
      value = from + (target - from) * easeOutCubic(t);
      running = t < 1;
      return running;
    },
    snap(nextTarget) {
      running = false;
      value = nextTarget;
    },
    stop() {
      running = false;
    },
  };
}
