/**
 * What every glass thumb shares: its tuning numbers, the lift that raises it
 * into a lens while it is held, and the box of that lens.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md).
 */

import {
  clamped,
  createThumbSpring,
  springSet,
  springTo,
  stepSpring,
  type ThumbSpring,
  type ThumbSpringParams,
} from "./spring";
import type { GlassThumbKind, GlassThumbLook } from "./look";

/** The display rate the per-frame constants were tuned at. */
export const THUMB_TUNED_HZ = 120;

/** A lift counts as peaked at this value. */
const PEAK_AT = 0.99;

/** A lifted shape: rising, held at its peak, then falling. */
export interface LiftSprings {
  readonly rise: ThumbSpringParams;
  readonly fall: ThumbSpringParams;
  /**
   * Release while still rising: fall at once if the lift already peaked
   * (true), or always finish rising first so a quick tap still shows the
   * whole lift (false).
   */
  readonly fallsIfPeakedOnRelease: boolean;
}

/** The switch's thumb. */
export const SWITCH_THUMB = {
  travel: { dampingRatio: 0.84, response: 0.31 },
  follow: { dampingRatio: 0.82, response: 0.23 },
  /** Maximum pull as a fraction of the thumb's travel. */
  pullLimit: 0.4,
  lift: {
    rise: clamped({ dampingRatio: 0.78, response: 0.16 }),
    fall: clamped({ dampingRatio: 0.87, response: 0.28 }),
    fallsIfPeakedOnRelease: true,
  } satisfies LiftSprings,
  /** A tap stays glass until the thumb has crossed the track. */
  minLiftMs: 200,
  stretchMax: 0.075,
  stretchPerSpeed: 0.00055,
  stretchSpring: { dampingRatio: 0.48, response: 0.2 },
  /** Dragging from the opposite half commits after this share of the width. */
  dragCommit: 0.4,
  dragSlop: 3,
  /** The track's colour change: seconds, and its CSS timing curve. */
  colorSeconds: 0.4,
  colorCurve: [0.24, 0.6, 0.34, 1],
} as const;

/** The slider's thumb. */
export const SLIDER_THUMB = {
  lift: {
    rise: { dampingRatio: 0.8, response: 0.18 },
    fall: { dampingRatio: 1, response: 0.39 },
    fallsIfPeakedOnRelease: true,
  } satisfies LiftSprings,
  // Keep the fill critically damped. Only the glass rebounds past it.
  follow: { dampingRatio: 1, response: 0.315 },
  edge: { dampingRatio: 0.78, response: 0.24 },
  pullLimit: 12,
  pullStretch: 0.2,
  trackSqueeze: 0.4,
  deform: {
    spring: { dampingRatio: 0.5, response: 0.415 },
    fastAt: 520,
    fastest: 0.1,
    jolt: 7.4,
    /** Seconds of velocity difference, bounded in CSS px. */
    lag: 0.011,
    maxOffset: 4.5,
    narrowest: -0.135,
    widest: 0.13,
  },
} as const;

export type LiftPhase = "resting" | "rising" | "peaked" | "waiting" | "falling";

/**
 * A lift rises to 1 while pressed and falls back after. A quick tap must
 * still show the whole lift, so a release during the rise can wait for the
 * peak before falling.
 */
export interface Lift {
  phase: LiftPhase;
  readonly value: ThumbSpring;
}

export const createLift = (): Lift => ({ phase: "resting", value: createThumbSpring(0) });

const fall = (lift: Lift, springs: LiftSprings): void => {
  lift.phase = "falling";
  springTo(lift.value, 0, springs.fall);
};

export function liftPress(lift: Lift, springs: LiftSprings): void {
  lift.phase = "rising";
  springTo(lift.value, 1, springs.rise);
}

export function liftRelease(lift: Lift, springs: LiftSprings): void {
  const rising = lift.phase === "rising" || lift.phase === "waiting";
  const peaked = springs.fallsIfPeakedOnRelease && lift.value.value >= PEAK_AT;
  if (rising && !peaked) lift.phase = "waiting";
  else fall(lift, springs);
}

export function stepLift(lift: Lift, dt: number, springs: LiftSprings): void {
  stepSpring(lift.value, dt);
  const atPeak = lift.value.value >= PEAK_AT;
  if (lift.phase === "rising" && atPeak) lift.phase = "peaked";
  else if (lift.phase === "waiting" && atPeak) fall(lift, springs);
  else if (lift.phase === "falling" && !lift.value.active) lift.phase = "resting";
}

export const liftMoving = (lift: Lift): boolean => lift.value.active || lift.phase === "waiting";

/** Puts a lift where reduced motion wants it: fully up while pressed, down otherwise. */
export function liftSnap(lift: Lift, pressed: boolean): void {
  springSet(lift.value, pressed ? 1 : 0);
  lift.phase = pressed ? "peaked" : "resting";
}

/** What a thumb looks like this frame. */
export interface GlassThumbFrame {
  /** 0..1: how far the thumb has lifted into its lens. */
  readonly progress: number;
  /** Stretch along the path, as a fraction of the lifted length. */
  readonly stretch: number;
  /** Visual shift of the lens from the thumb along the track, px. */
  readonly lensOffset?: number;
  /** False once nothing is moving: the next frame would be the same. */
  readonly moving: boolean;
}

export interface GlassThumbRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The lens around a resting thumb of `size`, in the thumb's own px (0, 0 is
 * the thumb's top-left corner): grown on every side by the look's `growX`
 * and `growY` as the thumb lifts, then stretched along the track and
 * squeezed across it by `frame.stretch`.
 */
export function glassThumbLensRect(
  size: { width: number; height: number },
  frame: Pick<GlassThumbFrame, "progress" | "stretch" | "lensOffset">,
  kind: GlassThumbKind,
  look: Pick<GlassThumbLook, "growX" | "growY">,
): GlassThumbRect {
  const offset = frame.lensOffset ?? 0;
  const growAlong = look.growX * (kind === "slider" ? size.width : size.height) * frame.progress;
  const growAcross = look.growY * size.height * frame.progress;
  const width = size.width + growAlong * 2;
  const height = size.height + growAcross * 2;
  const along = 1 + frame.stretch;
  const across = 1 / along;
  // Scaled about its own centre.
  const centreX = offset + size.width / 2;
  const centreY = size.height / 2;
  return {
    x: centreX - (width * along) / 2,
    y: centreY - (height * across) / 2,
    width: width * along,
    height: height * across,
  };
}
