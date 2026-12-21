/**
 * Every tuning number of the glass motion, in one place. The state machines
 * in this folder read their defaults from here, and so do the hooks and the
 * design-system components built on them — change a feel here, not in a
 * component.
 */

import type { SpringConfig } from "./spring";

// --- Springs ---------------------------------------------------------------

/**
 * Spring used while the material is being pulled: stiff and all but
 * critically damped (ζ ≈ 0.97), so the deformation feels glued to the pointer
 * without reading as rigid and does not overshoot.
 */
export const GLASS_DEFORMATION_TRACK_SPRING: SpringConfig = { stiffness: 972, damping: 60.2 };
/**
 * Spring used after release: underdamped (ζ ≈ 0.44), so the material
 * overshoots zero by about a fifth of the deflection and once more, smaller,
 * on the way back — the bounce.
 */
export const GLASS_DEFORMATION_RELEASE_SPRING: SpringConfig = { stiffness: 447, damping: 18.6 };

/**
 * Largest delta one spring `step` consumes, in ms. A longer gap (a background
 * tab, a long stall) resumes the motion from here instead of skipping it.
 */
export const SPRING_MAX_FRAME_MS = 128;
/** Seconds in one 60fps frame; converts velocity for the spring settle test. */
export const SPRING_SETTLE_FRAME_S = 1 / 60;
/** Default rest threshold of a spring, in the caller's units. */
export const SPRING_SETTLE_EPSILON = 0.01;
/** Frame delta assumed for the first frame of a loop, in ms. */
export const FIRST_FRAME_MS = 16;

// --- Press -----------------------------------------------------------------

/** How long the pressed cue is held after a release before it relaxes, in ms. */
export const PRESS_HOLD_MS = 320;
/** Press tween attack duration, in ms. */
export const PRESS_TWEEN_IN_MS = 150;
/** Press tween release duration, in ms. */
export const PRESS_TWEEN_OUT_MS = 260;
/** Pressed-optics boost: lens scale multiplier at full press. */
export const PRESS_BOOST_SCALE = 1.15;
/** Pressed-optics boost: additive glow at full press. */
export const PRESS_BOOST_GLOW = 0.45;
/** Cap for the boosted glow. */
export const PRESS_BOOST_MAX_GLOW = 2;

// --- Deformation (pull / press / swell along one axis) ----------------------

/** Maximum apex deformation in px (rubberband asymptote). */
export const DEFORMATION_MAX_PX = 10;
/** Rubberband falloff in px — higher means a slower approach to the maximum. */
export const DEFORMATION_FALLOFF_PX = 80;
/** Cross-axis counter-scale per unit of axis scale (volume conservation). */
export const DEFORMATION_VOLUME_CONSERVATION = 0.65;
/** Travel applied along the deformation axis per px of deformation. */
export const DEFORMATION_TRANSLATE_RATIO = 0.55;
/** Stretch applied per (deformation / element size along the axis). */
export const DEFORMATION_STRETCH_RATIO = 0.9;
/** Smallest scale along the axis a "press" deformation may reach. */
export const DEFORMATION_MIN_SCALE = 0.01;
/** Cap of the mid-track lag stretch, as a fraction of the maximum deformation. */
export const DEFORMATION_LAG_MAX_RATIO = 0.4;
/** Converts pointer velocity (px/ms) into rubberband input px for the lag stretch. */
export const DEFORMATION_LAG_VELOCITY_GAIN_MS = 3;
/** Rubberband falloff for the velocity lag — small, so it saturates quickly. */
export const DEFORMATION_LAG_FALLOFF_PX = 6;
/** Exponential decay time constant (ms) for sampled velocity once the pointer rests. */
export const POINTER_VELOCITY_DECAY_MS = 60;
/** EMA smoothing factor applied to instantaneous pointer velocity samples. */
export const POINTER_VELOCITY_SMOOTHING = 0.4;
/** Pointer samples closer together than this (ms) are folded into the previous one. */
export const POINTER_MIN_SAMPLE_INTERVAL_MS = 0.5;
/** Spring rest threshold in px before a deformation's inline styles are cleared. */
export const DEFORMATION_SETTLE_EPSILON_PX = 0.05;

// --- Grab (free two-axis deflection) ----------------------------------------

/** Rubberband asymptote for the grab deflection, in px. */
export const GRAB_MAX_PX = 8;
/** Rubberband falloff in px — higher means a slower approach to the maximum. */
export const GRAB_FALLOFF_PX = 90;
/**
 * Stretch per (deflection px / element size). The default size estimate is the
 * mean of the element's width and height, so for a typical button-sized
 * element (~70px mean) the default factor yields ~6% stretch at the maximum.
 */
export const GRAB_STRETCH_FACTOR = 0.5;
/** Cross-axis counter-scale per unit of stretch (volume conservation). */
export const GRAB_VOLUME_CONSERVATION = 0.65;
/** Fraction of the deflection applied as translation. */
export const GRAB_TRANSLATE_FACTOR = 0.45;
/** Hard cap on the stretch scale delta, so huge pulls never look rubbery-fake. */
export const GRAB_MAX_STRETCH = 0.08;
/** Spring rest threshold in px (per axis) before inline styles are cleared. */
export const GRAB_SETTLE_EPSILON_PX = 0.05;
/** Deflections below this magnitude render as identity. */
export const GRAB_MIN_DEFLECTION_PX = 1e-3;
