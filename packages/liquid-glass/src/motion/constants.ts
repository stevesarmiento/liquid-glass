/**
 * Every tuning number of the glass motion, in one place. The state machines
 * in this folder read their defaults from here, and so do the hooks and the
 * design-system components built on them — change a feel here, not in a
 * component.
 */

import type { SpringConfig } from "./spring";

// --- Springs ---------------------------------------------------------------
//
// The spring values are fitted to the motion the earlier frame-stepped
// integrator gave at 60 Hz; the springs are now solved exactly, so every
// refresh rate gets that motion. At 120 Hz the earlier integrator ran a
// slightly looser spring (track 724.5 / 45.69, release 408.8 / 17.17, open
// 357.8 / 26.78, close 495.3 / 39.98): within half a pixel of the 60 Hz
// motion on a 10 px release, the bounce overshooting 22.9% instead of 21.4%.
// Those are the numbers to put here if the 120 Hz feel is ever preferred.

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

// --- Button (the dropdown's trigger presses like one) -----------------------
//
// Press feel: the attack is near-instant so the button responds the moment
// the pointer goes down. On release the material holds its excited state
// briefly, then relaxes. Keep the hold and the decay SHORT: every ms a
// released button stays inflated reads as input lag on quick taps (about
// 250ms release-to-rest here; a 150+300ms tail read as sluggish).

/** How long a button stays excited after a release, in ms. */
export const BUTTON_PRESS_HOLD_MS = 70;
/** Button press tween attack, in ms. */
export const BUTTON_PRESS_TWEEN_IN_MS = 90;
/** Button press tween release, in ms. */
export const BUTTON_PRESS_TWEEN_OUT_MS = 180;
/** Pressed optics: lens scale multiplier at full press. */
export const BUTTON_PRESS_OPTICS_SCALE = 1.15;
/** Pressed optics: additive glow at full press. */
export const BUTTON_PRESS_GLOW_BOOST = 0.45;
/** Cap for the pressed glow. */
export const BUTTON_PRESS_MAX_GLOW = 2;
/**
 * Glow is the only press-boosted parameter baked into the displacement map,
 * so quantizing it caps a full press tween at this many + 1 cached maps
 * (shared by every button of the same optics) instead of one fresh map per
 * frame. About 0.06 glow per step is sub-perceptual; the scale boost stays
 * continuous via shader uniforms.
 */
export const BUTTON_PRESS_GLOW_STEPS = 8;
/**
 * Peak opacity of the press overexposure bloom (0 = off). Deliberately hot —
 * the additive press reads as light blowing out through the glass.
 */
export const BUTTON_PRESS_EXPOSURE = 0.62;
/** Extra saturation at full press, layered on the resting tint. */
export const BUTTON_PRESS_SATURATION_BOOST = 0.9;
/** Cap for the pressed saturation. */
export const BUTTON_PRESS_MAX_SATURATION = 3;
/**
 * Press growth: the WHOLE button (glass face + label) scales up by this much
 * with the press tween — the material rises toward the finger instead of
 * compressing. A confident, tactile rise that does not displace neighbouring
 * layout (transforms do not affect flow).
 */
export const BUTTON_PRESS_SCALE_BOOST = 0.16;
/**
 * Grab deformation: press-and-drag does not move the button (it is anchored
 * UI), it stretches the glass toward the pull and bounces back on release.
 * Subtle on a button: the deflection approaches this many px…
 */
export const BUTTON_GRAB_MAX_PX = 8;
/** …and this fraction of it is applied as translation. */
export const BUTTON_GRAB_TRANSLATE_FACTOR = 0.4;

// --- Slider ------------------------------------------------------------------

/** How long the thumb stays swollen after a keyboard change, in ms. */
export const SLIDER_KEYBOARD_HOLD_MS = 320;
/** Apex stretch of the thumb when pulled past an end, in px (rubberband asymptote). */
export const SLIDER_DEFORMATION_MAX_PX = 10;
/** Rubberband falloff of that stretch, in px. */
export const SLIDER_DEFORMATION_FALLOFF_PX = 80;
/** Cap of the mid-track velocity lag stretch, in px. */
export const SLIDER_DEFORMATION_LAG_MAX_PX = 4;
/** Uniform swell of the thumb while it is held. */
export const SLIDER_ACTIVE_LENS_SCALE = 1.16;

// --- Switch ------------------------------------------------------------------

/** How long the knob stays swollen after a release, in ms. */
export const SWITCH_PRESS_HOLD_MS = 320;
/**
 * Swell of the knob while it is held, per axis: the height grows past the
 * track (the press flourish) while the width swells only modestly, so the
 * held knob stays capsule-shaped instead of ballooning wide.
 */
export const SWITCH_ACTIVE_LENS_SCALE_X = 1.5;
export const SWITCH_ACTIVE_LENS_SCALE_Y = 1.85;
/** Pointer travel before a press on the switch becomes a drag, in px. */
export const SWITCH_DRAG_THRESHOLD_PX = 4;
/** Apex stretch of the knob when pulled past an end, in px (rubberband asymptote). */
export const SWITCH_DEFORMATION_MAX_PX = 6;
/** Rubberband falloff of that stretch, in px. */
export const SWITCH_DEFORMATION_FALLOFF_PX = 60;

// --- Dropdown ----------------------------------------------------------------

/** Menu opening: slightly underdamped, so the menu pops out of the trigger like liquid. */
export const DROPDOWN_OPEN_SPRING: SpringConfig = { stiffness: 413, damping: 30.7 };
/** Menu closing: faster and critically damped, so it is reabsorbed without wobble. */
export const DROPDOWN_CLOSE_SPRING: SpringConfig = { stiffness: 629, damping: 50.2 };
/** Rest threshold of the open/close morph, in progress units (0..1). */
export const DROPDOWN_OPEN_SETTLE_EPSILON = 0.002;
/** How long the menu DOM stays visible after a close starts, in ms. */
export const DROPDOWN_CLOSE_HIDE_MS = 280;
/** Open progress at which the menu items start their staggered reveal. */
export const DROPDOWN_ITEM_REVEAL_PROGRESS = 0.55;
/** Spring overshoot clamp for the lens interpolation (the gooey "pop"). */
export const DROPDOWN_MAX_LENS_PROGRESS = 1.1;
/** Press growth of the trigger's icon; the same rise a button makes. */
export const DROPDOWN_PRESS_ICON_SCALE = 1.16;
/** Press growth of the trigger's glass face, expressed in the merged map. */
export const DROPDOWN_PRESS_FACE_SCALE = 1.16;
/**
 * Anisotropic press squish of the trigger, per axis. Off: the press is
 * uniform growth, matching a button's.
 */
export const DROPDOWN_PRESS_SQUISH_X = 0;
export const DROPDOWN_PRESS_SQUISH_Y = 0;
/**
 * Press illumination of the trigger, in the glass itself: a uniform
 * brightness lift across the blob. "natural" is the material's own subtle
 * response; "additive" is the hotter, bloom-like grade.
 */
export const DROPDOWN_PRESS_BRIGHTNESS: Record<"natural" | "additive", number> = {
  natural: 0.14,
  additive: 0.55,
};
/** Grab on the open menu: a bigger body than a button, so a bigger deflection, in px. */
export const DROPDOWN_MENU_GRAB_MAX_PX = 12;
/** Pointer travel before a menu press becomes a grab, in px (taps stay pure clicks). */
export const DROPDOWN_MENU_GRAB_ENGAGE_PX = 3;
/** Fraction of the deflection applied to the menu lens centre. */
export const DROPDOWN_MENU_GRAB_CENTER_FACTOR = 0.6;
/** Menu lens growth per px of |deflection| along each axis (stretch toward the pull). */
export const DROPDOWN_MENU_GRAB_SIZE_FACTOR = 0.5;
/** Content parallax: the items ride lighter than the glass itself. */
export const DROPDOWN_MENU_GRAB_CONTENT_FACTOR = 0.3;
/** Grab on the trigger: the same deflection as a button's, in px. */
export const DROPDOWN_TRIGGER_GRAB_MAX_PX = 8;
/** Fraction of the deflection applied to the trigger lens centre. */
export const DROPDOWN_TRIGGER_GRAB_CENTER_FACTOR = 0.6;
/** Trigger lens growth per px of |deflection| along each axis. */
export const DROPDOWN_TRIGGER_GRAB_SIZE_FACTOR = 0.5;
/** Icon parallax: the icon rides lighter than the glass itself. */
export const DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR = 0.3;
