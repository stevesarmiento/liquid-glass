import { type PointerEventHandler, type RefObject, useEffect, useMemo, useRef } from "react";

import {
  GRAB_STRETCH_FACTOR,
  GRAB_TRANSLATE_FACTOR,
  GRAB_VOLUME_CONSERVATION,
} from "../../motion/constants";
import {
  computeGrabTransform,
  createGlassGrabMachine,
  type GlassGrabMachine,
  type GlassGrabMotionOptions,
  type GlassGrabTransform,
} from "../../motion/grab";
import { glassTicker } from "../../motion/ticker";

import { prefersReducedMotion, safeReleasePointerCapture, safeSetPointerCapture } from "./shared";

export { computeGrabTransform, type GlassGrabTransform };

export interface GlassGrabOptions extends GlassGrabMotionOptions {
  /**
   * Stretch applied per px of deflection relative to the element size (mean
   * of width and height). Defaults to 0.5 (~6% at maxPx for button-sized
   * elements); the resulting stretch is always capped at 8%.
   */
  stretchFactor?: number;
  /**
   * Cross-axis counter-scale per unit of stretch, so the material reads as
   * conserving volume. Defaults to 0.65.
   */
  volumeConservation?: number;
  /** Fraction of the deflection applied as translation. Defaults to 0.45. */
  translateFactor?: number;
  /**
   * Called once per frame with the spring-tracked, rubberbanded deflection
   * vector — lets consumers drive non-DOM material (e.g. lens geometry)
   * instead of, or in addition to, the DOM transform. Emits a final `(0, 0)`
   * when the deformation settles or is canceled, so consumers can reset.
   */
  onDeflection?(dx: number, dy: number): void;
  /**
   * When false, the hook never writes a DOM transform — `onDeflection` is the
   * only output. Defaults to true.
   */
  applyTransform?: boolean;
}

/**
 * Spreadable pointer handlers for the simple case: pointer capture via the
 * pressed element, press-origin tracking, spring feeding. Composable — call
 * them from your own handlers alongside other material handlers.
 */
export interface GlassGrabHandlers {
  onPointerDown: PointerEventHandler<Element>;
  onPointerMove: PointerEventHandler<Element>;
  onPointerUp: PointerEventHandler<Element>;
  onPointerCancel: PointerEventHandler<Element>;
  onLostPointerCapture: PointerEventHandler<Element>;
}

export interface GlassGrabHandle {
  /** Ready-made pointer handlers (capture, origin tracking, spring feed). */
  handlers: GlassGrabHandlers;
  /**
   * Imperative mode: begins a grab anchored at the given client coordinates.
   * Latches `enabled`/reduced-motion; while either vetoes, the grab is inert.
   */
  grab(originX: number, originY: number): void;
  /** Feeds the current pointer position; the deflection is pointer − origin, rubberbanded. */
  pull(clientX: number, clientY: number): void;
  /** Retargets (0, 0) underdamped — the bounce — then clears on settle. */
  release(): void;
  /** Immediately stops the simulation, clears inline styles, and emits a final (0, 0). */
  cancel(): void;
  /** True between grab and settle/cancel while the deformation may run. */
  readonly active: boolean;
}

/**
 * Grabbable material: press-and-drag on an anchored glass element does not
 * move it — it elastically deforms it. The deflection vector (pointer −
 * origin) runs through the same rubberband curve the slider/switch use at
 * their apexes, a per-axis spring pair tracks it stiffly during the drag, and
 * release retargets (0, 0) underdamped so the material snaps back with a
 * bounce.
 *
 * Output is a DOM transform on `targetRef` (translate toward the pull,
 * stretch along it, constrict across it — volume conservation), and/or the
 * raw deflection via `onDeflection` for consumers that deform non-DOM
 * material (canvas lenses, merged maps). All per-frame work is imperative —
 * no React state. Honors `prefers-reduced-motion` (latched per grab; fully
 * inert), and clears inline styles on settle, cancel, and unmount. When
 * `applyTransform` is on, the target element must own no other inline
 * transform.
 */
export function useGlassGrab<T extends HTMLElement>(
  targetRef: RefObject<T | null>,
  options: GlassGrabOptions = {},
): GlassGrabHandle {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const machineRef = useRef<GlassGrabMachine | null>(null);
  machineRef.current ??= createGlassGrabMachine({
    options: () => optionsRef.current,
    reducedMotion: prefersReducedMotion,
  });

  const handle = useMemo<GlassGrabHandle>(() => {
    const machine = machineRef.current as GlassGrabMachine;
    const loop: {
      /** Leaves the shared frame loop; null while not on it. */
      leave: (() => void) | null;
      /** Pointer the handler-mode gesture is bound to. */
      pointerId: number | null;
    } = { leave: null, pointerId: null };
    /** Whether this frame's step left the material in motion. */
    let moving = false;
    /** Mean of the element's width and height, measured this frame. */
    let sizePx = 1;

    const clearTransform = () => {
      if (optionsRef.current.applyTransform === false) return;
      const element = targetRef.current;
      if (!element) return;
      element.style.transform = "";
      element.style.transformOrigin = "";
    };

    const emit = (dx: number, dy: number) => {
      const current = optionsRef.current;
      if (current.applyTransform !== false) {
        const element = targetRef.current;
        if (element) {
          const mapped = computeGrabTransform(dx, dy, {
            sizePx,
            stretchFactor: current.stretchFactor ?? GRAB_STRETCH_FACTOR,
            volumeConservation: current.volumeConservation ?? GRAB_VOLUME_CONSERVATION,
            translateFactor: current.translateFactor ?? GRAB_TRANSLATE_FACTOR,
          });
          if (mapped) {
            element.style.transform = mapped.transform;
            element.style.transformOrigin = mapped.transformOrigin;
          } else {
            element.style.transform = "";
            element.style.transformOrigin = "";
          }
        }
      }
      current.onDeflection?.(dx, dy);
    };

    const stopLoop = () => {
      loop.leave?.();
      loop.leave = null;
    };

    const startLoop = () => {
      loop.leave ??= glassTicker.add({
        motion(tick) {
          moving = machine.step(tick.delta);
        },
        read() {
          const element = targetRef.current;
          if (!moving || !element || optionsRef.current.applyTransform === false) return;
          sizePx = Math.max(1, (element.offsetWidth + element.offsetHeight) / 2);
        },
        draw() {
          if (!moving) {
            stopLoop();
            clearTransform();
            optionsRef.current.onDeflection?.(0, 0);
            return;
          }
          emit(machine.dx, machine.dy);
        },
      });
    };

    const grab = (originX: number, originY: number) => {
      if (machine.grab(originX, originY)) startLoop();
    };

    const pull = (clientX: number, clientY: number) => {
      machine.pull(clientX, clientY);
    };

    const release = () => {
      if (machine.release()) startLoop();
    };

    const cancel = () => {
      loop.pointerId = null;
      const wasActive = machine.cancel();
      stopLoop();
      clearTransform();
      if (wasActive) optionsRef.current.onDeflection?.(0, 0);
    };

    const handlers: GlassGrabHandlers = {
      onPointerDown(event) {
        if (event.button > 0) return;
        grab(event.clientX, event.clientY);
        if (!machine.active) return;
        loop.pointerId = typeof event.pointerId === "number" ? event.pointerId : null;
        safeSetPointerCapture(event.currentTarget, event.pointerId);
      },
      onPointerMove(event) {
        if (!machine.dragging) return;
        if (
          loop.pointerId !== null &&
          typeof event.pointerId === "number" &&
          event.pointerId !== loop.pointerId
        ) {
          return;
        }
        pull(event.clientX, event.clientY);
      },
      onPointerUp(event) {
        loop.pointerId = null;
        release();
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      },
      onPointerCancel(event) {
        loop.pointerId = null;
        release();
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      },
      onLostPointerCapture() {
        if (!machine.dragging) return;
        loop.pointerId = null;
        release();
      },
    };

    return {
      handlers,
      grab,
      pull,
      release,
      cancel,
      get active() {
        return machine.active;
      },
    };
  }, [targetRef]);

  useEffect(() => () => handle.cancel(), [handle]);

  return handle;
}
