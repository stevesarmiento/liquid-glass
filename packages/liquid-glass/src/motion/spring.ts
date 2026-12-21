/**
 * Minimal damped spring used for material deformation physics (apex
 * rubberband stretch + release bounce). Pure and unit-testable: no DOM, no
 * timers — callers feed frame deltas into `step`.
 *
 * `step` evaluates the exact solution of the damped oscillator, so where the
 * spring is after 100ms does not depend on how many frames those 100ms were
 * cut into: the motion is the same at 60 and 120Hz, and through dropped
 * frames.
 */

import { SPRING_MAX_FRAME_MS, SPRING_SETTLE_EPSILON, SPRING_SETTLE_FRAME_S } from "./constants";

export interface SpringConfig {
  /** Restoring force coefficient, in 1/s² (react-spring-style magnitudes). */
  stiffness: number;
  /** Velocity damping coefficient, in 1/s. */
  damping: number;
  /** Simulated mass. Defaults to 1. */
  mass?: number;
}

export interface Spring {
  /** Current position, in the caller's units (px here). */
  position: number;
  /** Current velocity, in units per second. */
  velocity: number;
  /** Position the spring is pulled toward. */
  target: number;
  /** Swaps the spring constants without disturbing position/velocity. */
  setConfig(config: SpringConfig): void;
  /**
   * Advances the spring by `dtMs` milliseconds along its exact trajectory:
   * two steps of 8ms land where one step of 16ms does. A delta above 128ms
   * (a background tab, a long stall) is clamped to 128ms, so the motion
   * resumes instead of having silently finished. Returns the new position.
   */
  step(dtMs: number): number;
  /**
   * True when the spring has effectively come to rest at its target: the
   * position is within `epsilon` px of the target and the per-frame travel
   * (velocity × one 60fps frame) is also below `epsilon`.
   */
  isSettled(epsilon?: number): boolean;
}

export function createSpring(initialConfig: SpringConfig): Spring {
  let position = 0;
  let velocity = 0;
  let target = 0;

  // With y = position − target the spring obeys y″ + 2·decay·y′ + ω₀²·y = 0.
  /** Half the damping rate, c / 2m, in 1/s: the envelope decays as e^(−decay·t). */
  let decay = 0;
  /** Squared natural frequency, k / m, in 1/s². */
  let omega0Sq = 0;
  /** decay² − ω₀²: negative when the spring oscillates, positive when it creeps. */
  let discriminant = 0;
  /** √|discriminant|: the oscillation frequency, or the spread of the two decay rates. */
  let root = 0;

  const configure = (config: SpringConfig) => {
    const mass = config.mass ?? 1;
    decay = config.damping / (2 * mass);
    omega0Sq = config.stiffness / mass;
    discriminant = decay * decay - omega0Sq;
    root = Math.sqrt(Math.abs(discriminant));
  };
  configure(initialConfig);

  return {
    get position() {
      return position;
    },
    set position(next: number) {
      position = next;
    },
    get velocity() {
      return velocity;
    },
    set velocity(next: number) {
      velocity = next;
    },
    get target() {
      return target;
    },
    set target(next: number) {
      target = next;
    },
    setConfig(config: SpringConfig) {
      configure(config);
    },
    step(dtMs: number) {
      if (!Number.isFinite(dtMs) || dtMs <= 0) return position;

      const t = Math.min(dtMs, SPRING_MAX_FRAME_MS) / 1000;
      const y0 = position - target;
      const v0 = velocity;

      if (discriminant < 0) {
        // Underdamped: a decaying oscillation at frequency `root`.
        const envelope = Math.exp(-decay * t);
        const cos = Math.cos(root * t);
        const sin = Math.sin(root * t);
        position = target + envelope * (y0 * cos + ((v0 + decay * y0) / root) * sin);
        velocity = envelope * (v0 * cos - ((decay * v0 + omega0Sq * y0) / root) * sin);
      } else if (discriminant > 0) {
        // Overdamped: the sum of a slow and a fast exponential.
        const slow = -decay + root;
        const fast = -decay - root;
        const slowPart = (v0 - fast * y0) / (slow - fast);
        const fastPart = y0 - slowPart;
        const slowDecay = Math.exp(slow * t);
        const fastDecay = Math.exp(fast * t);
        position = target + slowPart * slowDecay + fastPart * fastDecay;
        velocity = slowPart * slow * slowDecay + fastPart * fast * fastDecay;
      } else {
        // Critically damped: the fastest return without overshoot.
        const envelope = Math.exp(-decay * t);
        const drift = v0 + decay * y0;
        position = target + envelope * (y0 + drift * t);
        velocity = envelope * (v0 - decay * drift * t);
      }

      return position;
    },
    isSettled(epsilon = SPRING_SETTLE_EPSILON) {
      return (
        Math.abs(position - target) <= epsilon &&
        Math.abs(velocity) * SPRING_SETTLE_FRAME_S <= epsilon
      );
    },
  };
}

/**
 * Diminishing-returns pull used when dragging past a clamp point, mirroring
 * iOS scroll-edge resistance: `maxPx * overshoot / (overshoot + falloffPx)`.
 * Returns 0 at zero overshoot and asymptotically approaches `maxPx`, never
 * reaching it. Monotonically increasing in `overshootPx`.
 */
export function rubberband(overshootPx: number, maxPx: number, falloffPx: number): number {
  if (overshootPx <= 0) return 0;
  return (maxPx * overshootPx) / (overshootPx + falloffPx);
}
