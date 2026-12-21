import { type RefObject, useEffect, useMemo, useRef } from "react";

import {
  FIRST_FRAME_MS,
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
   * the rAF loop with the tracking spring.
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

interface DeformationLoop {
  machine: GlassDeformationMachine;
  rafId: number | null;
  lastFrameTime: number | null;
}

/**
 * Imperative material-deformation driver for glass elements (thumbs, knobs,
 * whole controls). Runs a damped spring per rAF and writes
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

  const loopRef = useRef<DeformationLoop | null>(null);
  loopRef.current ??= {
    machine: createGlassDeformationMachine({
      options: () => optionsRef.current,
      reducedMotion: prefersReducedMotion,
    }),
    rafId: null,
    lastFrameTime: null,
  };

  const handle = useMemo<GlassDeformationHandle>(() => {
    const loop = loopRef.current as DeformationLoop;
    const { machine } = loop;

    const clearTransform = () => {
      const element = targetRef.current;
      if (!element) return;
      element.style.transform = "";
      element.style.transformOrigin = "";
    };

    const applyTransform = (deformationPx: number) => {
      const element = targetRef.current;
      if (!element) return;

      const { axis, mode, volumeConservation, sizePx } = optionsRef.current;
      const mapped = computeDeformationTransform(deformationPx, {
        axis,
        mode,
        volumeConservation,
        sizePx: sizePx ?? (axis === "y" ? element.offsetHeight : element.offsetWidth),
      });
      element.style.transformOrigin = mapped.transformOrigin;
      element.style.transform = mapped.transform;
    };

    const tick = (frameTime: number) => {
      loop.rafId = null;
      const dt = loop.lastFrameTime === null ? FIRST_FRAME_MS : frameTime - loop.lastFrameTime;
      loop.lastFrameTime = frameTime;

      if (!machine.step(dt)) {
        clearTransform();
        return;
      }
      applyTransform(machine.position);
      loop.rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (loop.rafId !== null) return;
      loop.lastFrameTime = null;
      loop.rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (loop.rafId === null) return;
      cancelAnimationFrame(loop.rafId);
      loop.rafId = null;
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
