/**
 * The lifted thumb of a switch or a slider: its look, the pass that draws
 * it, and the machines that move it. See `GlassNodeOptions.thumb`.
 */

export {
  GLASS_THUMB_LOOK_KEYS,
  GLASS_THUMB_OPTICS_KEYS,
  glassThumbLook,
  glassThumbOpticsFromLens,
  resolveGlassThumbLook,
  thumbBleed as glassThumbBleed,
  type GlassThumbAppearance,
  type GlassThumbKind,
  type GlassThumbLens,
  type GlassThumbLook,
  type GlassThumbLookKey,
  type GlassThumbOpticsKey,
} from "./look";
export {
  SLIDER_THUMB as GLASS_SLIDER_THUMB_MOTION,
  SWITCH_THUMB as GLASS_SWITCH_THUMB_MOTION,
  glassThumbLensRect,
  type GlassThumbFrame,
  type GlassThumbRect,
} from "./motion";
export { cubicBezier as glassCubicBezier } from "./spring";
export { glassThumbTint, type GlassThumbRgba, type GlassThumbTint } from "./tint";
export {
  createGlassThumbSwitchMachine,
  type GlassThumbSwitchFrame,
  type GlassThumbSwitchLayout,
  type GlassThumbSwitchMachine,
  type GlassThumbSwitchMachineOptions,
} from "./switch-machine";
export {
  createGlassThumbSliderMachine,
  type GlassThumbSliderFrame,
  type GlassThumbSliderMachine,
  type GlassThumbSliderMachineOptions,
} from "./slider-machine";
export { warmGlassThumb } from "./warm";
