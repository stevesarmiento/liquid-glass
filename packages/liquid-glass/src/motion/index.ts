/**
 * The motion of glass controls, free of React and the DOM: springs, the
 * press, deformation and grab state machines, and every tuning number
 * (`glassMotion`). The hooks in `liquid-glass/react` are thin wrappers that
 * feed these with pointer events and write their output to elements.
 */

export * as glassMotion from "./constants";
export { GLASS_DEFORMATION_RELEASE_SPRING, GLASS_DEFORMATION_TRACK_SPRING } from "./constants";
export { createSpring, rubberband, type Spring, type SpringConfig } from "./spring";
export {
  boostGlassLens,
  createGlassPressMachine,
  createGlassPressTween,
  easeOutCubic,
  isGlassActivationKey,
  type GlassBoostableLens,
  type GlassLensBoost,
  type GlassPressMachine,
  type GlassPressMachineOptions,
  type GlassPressTween,
} from "./press";
export {
  computeDeformationTarget,
  computeDeformationTransform,
  createGlassDeformationMachine,
  createGlassPointerVelocityTracker,
  type GlassDeformationMachine,
  type GlassDeformationMachineDeps,
  type GlassDeformationOptions,
  type GlassDeformationTransform,
  type GlassPointerVelocityTracker,
} from "./deformation";
export {
  computeGrabTransform,
  createGlassGrabMachine,
  type GlassGrabMachine,
  type GlassGrabMachineDeps,
  type GlassGrabMotionOptions,
  type GlassGrabTransform,
} from "./grab";
export {
  createGlassTicker,
  glassTicker,
  type GlassFrameSource,
  type GlassTick,
  type GlassTickHandlers,
  type GlassTickPhase,
  type GlassTicker,
} from "./ticker";
export { trackPointer, type GlassTrackGeometry, type GlassTrackPosition } from "./track";
export { decimalPlaces, sliderPercent, sliderValueAt, snapSliderValue } from "./slider";
export {
  createGlassSwitchGesture,
  switchCheckedAt,
  type GlassSwitchGesture,
  type GlassSwitchGestureOptions,
} from "./switch";
