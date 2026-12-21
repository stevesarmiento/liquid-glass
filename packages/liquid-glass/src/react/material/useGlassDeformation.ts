import { type RefObject, useEffect, useMemo, useRef } from "react";

import {
  GLASS_DEFORMATION_RELEASE_SPRING,
  GLASS_DEFORMATION_TRACK_SPRING,
} from "../../motion/constants";
import {
  computeDeformationTransform,
  createGlassDeformationMachine,
  createGlassPointerVelocityTracker,
  type GlassDeformationMachine,
  type GlassDeformationOptions,
  type GlassPointerVelocityTracker,
} from "../../motion/deformation";
import { glassTicker } from "../../motion/ticker";

import { prefersReducedMotion } from "./shared";

export {
  GLASS_DEFORMATION_RELEASE_SPRING,
  GLASS_DEFORMATION_TRACK_SPRING,
  createGlassPointerVelocityTracker,
  type GlassDeformationOptions,
  type GlassPointerVelocityTracker,
};

export interface GlassDeformationHandle {
  /**
   * Call per pointer sample (or imperatively) while the material is under
   * tension. `px` is the signed pull in px before the rubberband curve —
   * e.g. the pointer's overshoot past a clamp point (0 while inside the
   * range), or a fixed press depth. The first call after release/cancel
   * begins a new deformation: it latches `enabled`/reduced-motion and starts
   * stepping with the tracking spring.
   *
   * `velocity` optionally feeds the lag stretch with an instantaneous pointer
   * velocity sample in px/ms (see `createGlassPointerVelocityTracker`); the
   * hook smooths and decays it internally.
   */
  setPull(px: number, velocity?: number): void;
  /** Call on pointerup/cancel/lostcapture: retargets 0 underdamped (the bounce). */
  release(): void;
  /** Immediately stops the simulation and clears the inline transform. */
  cancel(): void;
}

/**
 * Imperative material-deformation driver for glass elements (thumbs, knobs,
 * whole controls). Steps a damped spring on the shared frame loop and writes
 * `transform`/`transform-origin` directly on the target element — no React
 * state per frame. In "pull" mode the transform stretches the element away
 * from an anchor on the side opposite the pull while constricting it on the
 * cross axis, so the glass reads as liquid under tension; in "press" mode it
 * compresses the element around its center instead.
 *
 * Honors `prefers-reduced-motion` (latched per deformation), and clears the
 * inline transform on settle, cancel, and unmount. The target element must
 * own no other inline transform.
 */
export function useGlassDeformation<T extends HTMLElement>(
  targetRef: RefObject<T | null>,
  options: GlassDeformationOptions = {},
): GlassDeformationHandle {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const machineRef = useRef<GlassDeformationMachine | null>(null);
  machineRef.current ??= createGlassDeformationMachine({
    options: () => optionsRef.current,
    reducedMotion: prefersReducedMotion,
  });

  const handle = useMemo<GlassDeformationHandle>(() => {
    const machine = machineRef.current as GlassDeformationMachine;
    /** Leaves the shared frame loop; null while not on it. */
    let leave: (() => void) | null = null;
    /** Whether this frame's step left the material in motion. */
    let moving = false;
    /** The element's extent along the axis, measured this frame. */
    let sizePx = 0;

    const clearTransform = () => {
      const element = targetRef.current;
      if (!element) return;
      element.style.transform = "";
      element.style.transformOrigin = "";
    };

    const stopLoop = () => {
      leave?.();
      leave = null;
    };

    const startLoop = () => {
      leave ??= glassTicker.add({
        motion(tick) {
          moving = machine.step(tick.delta);
        },
        read() {
          const element = targetRef.current;
          if (!moving || !element) return;
          const { axis, sizePx: fixed } = optionsRef.current;
          sizePx = fixed ?? (axis === "y" ? element.offsetHeight : element.offsetWidth);
        },
        draw() {
          if (!moving) {
            stopLoop();
            clearTransform();
            return;
          }
          const element = targetRef.current;
          if (!element) return;
          const { axis, mode, volumeConservation } = optionsRef.current;
          const mapped = computeDeformationTransform(machine.position, {
            axis,
            mode,
            volumeConservation,
            sizePx,
          });
          element.style.transformOrigin = mapped.transformOrigin;
          element.style.transform = mapped.transform;
        },
      });
    };

    return {
      setPull(px: number, velocity?: number) {
        if (machine.setPull(px, velocity)) startLoop();
      },
      release() {
        if (machine.release()) startLoop();
      },
      cancel() {
        machine.cancel();
        stopLoop();
        clearTransform();
      },
    };
  }, [targetRef]);

  useEffect(() => () => handle.cancel(), [handle]);

  return handle;
}
