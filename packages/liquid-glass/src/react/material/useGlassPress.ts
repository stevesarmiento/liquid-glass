import {
  type FocusEventHandler,
  type KeyboardEventHandler,
  type PointerEventHandler,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  PRESS_HOLD_MS,
  PRESS_TWEEN_IN_MS,
  PRESS_TWEEN_OUT_MS,
} from "../../motion/constants";
import {
  boostGlassLens,
  createGlassPressMachine,
  createGlassPressTween,
  isGlassActivationKey,
  type GlassBoostableLens,
  type GlassLensBoost,
  type GlassPressMachine,
  type GlassPressTween,
} from "../../motion/press";

import { prefersReducedMotion, safeReleasePointerCapture, safeSetPointerCapture } from "./shared";

export { isGlassActivationKey, type GlassBoostableLens, type GlassLensBoost };

export interface GlassPressOptions {
  /** Hold duration after release before the pressed cue relaxes. Defaults to 320ms. */
  holdMs?: number;
  /** Press tween attack duration. Defaults to 150ms. */
  tweenInMs?: number;
  /** Press tween release duration. Defaults to 260ms. */
  tweenOutMs?: number;
  /**
   * Gates the press-side `handlers` (pointer down, key down, the pointer-up
   * hold). Release-side handlers stay live so an in-flight press always
   * resolves. The imperative methods are never gated — callers that drive
   * them own their own gating.
   */
  disabled?: boolean;
  /**
   * Externally forces the pressed state (e.g. an `active` prop holding the
   * pressed look for demos). OR-ed with the internal press state; `progress`
   * tweens the combined value.
   */
  forcePressed?: boolean;
  /**
   * When false, `progress` snaps to 0/1 with `pressed` instead of tweening —
   * no rAF, no per-frame re-renders. For consumers that only need the
   * hold/release state machine. Defaults to true.
   */
  tween?: boolean;
}

/**
 * Spreadable press handlers for button-like controls: pointer-capture safety,
 * Space/Enter parity with pointer presses, and the hold-release timer.
 * Composable — call them from your own handlers alongside user callbacks.
 */
export interface GlassPressHandlers<T extends Element = Element> {
  onPointerDown: PointerEventHandler<T>;
  onPointerUp: PointerEventHandler<T>;
  onPointerCancel: PointerEventHandler<T>;
  onLostPointerCapture: PointerEventHandler<T>;
  onKeyDown: KeyboardEventHandler<T>;
  onKeyUp: KeyboardEventHandler<T>;
  onBlur: FocusEventHandler<T>;
}

export interface GlassPress<T extends Element = Element> {
  /** Raw pressed state (includes the post-release hold and `forcePressed`). */
  pressed: boolean;
  /**
   * Tweened 0..1 press progress (rAF, ease-out cubic). Jumps instantly under
   * `prefers-reduced-motion`, or when `tween: false`.
   */
  progress: number;
  /** Ready-made handlers for the simple button-like case. */
  handlers: GlassPressHandlers<T>;
  /** Enters the pressed state and cancels any pending hold-release. */
  press(): void;
  /** Enters the pressed state now and auto-releases after `holdMs`. */
  holdRelease(): void;
  /**
   * Releases only when no hold-release timer is pending (lost-pointer-capture
   * semantics: a completed press keeps its hold). Returns true if it released.
   */
  releaseIfIdle(): boolean;
  /** Releases immediately and clears any pending hold-release. */
  cancel(): void;
  /**
   * Derives progress-boosted optics from resting lens params: lens scale and
   * glow rise with `progress` so a press intensifies the refraction instead
   * of swapping maps. With default boosts this matches the glass pressed cue
   * (scale ×1.15, +0.45 glow, capped at 2).
   */
  boostLens<L extends GlassBoostableLens>(lens: L, boost?: GlassLensBoost): L;
}

/**
 * Tweens 0..1 toward the pressed state with rAF so pressed cues are fluid
 * instead of a one-frame swap. Jumps instantly under reduced motion. When
 * `enabled` is false the tween is bypassed entirely (the caller derives the
 * snapped value), so no per-frame state updates occur.
 */
function usePressProgress(pressed: boolean, inMs: number, outMs: number, enabled: boolean): number {
  const [progress, setProgress] = useState(pressed ? 1 : 0);
  const tweenRef = useRef<GlassPressTween | null>(null);
  tweenRef.current ??= createGlassPressTween(pressed ? 1 : 0);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;

    const tween = tweenRef.current as GlassPressTween;
    const target = pressed ? 1 : 0;
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    tween.stop();
    if (tween.value === target) return undefined;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
      tween.snap(target);
      setProgress(target);
      return undefined;
    }

    tween.retarget(target, performance.now(), inMs, outMs);
    const step = (now: number) => {
      const running = tween.step(now);
      setProgress(tween.value);
      frameRef.current = running ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);

    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [enabled, inMs, outMs, pressed]);

  return progress;
}

/**
 * The glass press state machine: pressed state with a post-release hold (the
 * material stays excited for `holdMs` after a release), a rAF press tween for
 * fluid optics, and a progress-scaled lens boost.
 *
 * Two ways to consume it:
 * - Spread-style via `handlers` for button-like controls — pointer capture,
 *   Space/Enter parity, and the hold-release timer are wired up.
 * - Imperatively via `press`/`holdRelease`/`releaseIfIdle`/`cancel` for
 *   controls with their own gesture handling (drags, custom click logic).
 */
export function useGlassPress<T extends Element = Element>(
  options: GlassPressOptions = {},
): GlassPress<T> {
  const {
    tweenInMs = PRESS_TWEEN_IN_MS,
    tweenOutMs = PRESS_TWEEN_OUT_MS,
    forcePressed = false,
    tween = true,
  } = options;

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [isPressed, setIsPressed] = useState(false);

  const methods = useMemo(() => {
    const machine: GlassPressMachine = createGlassPressMachine({
      holdMs: () => optionsRef.current.holdMs ?? PRESS_HOLD_MS,
      onChange: setIsPressed,
    });
    const { cancel, holdRelease, press, releaseIfIdle } = machine;

    const handlers: GlassPressHandlers<T> = {
      onPointerDown(event) {
        if (optionsRef.current.disabled) return;
        press();
        safeSetPointerCapture(event.currentTarget, event.pointerId);
      },
      onPointerUp(event) {
        if (!optionsRef.current.disabled) {
          holdRelease();
        }
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      },
      onPointerCancel(event) {
        cancel();
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      },
      onLostPointerCapture() {
        releaseIfIdle();
      },
      onKeyDown(event) {
        if (optionsRef.current.disabled || event.repeat || !isGlassActivationKey(event.key)) return;
        press();
      },
      onKeyUp(event) {
        // Deliberately not gated on `disabled`: key events never reach truly
        // disabled controls, and soft-disabled states (e.g. loading) still
        // resolve an in-flight press with the hold cue.
        if (isGlassActivationKey(event.key)) holdRelease();
      },
      onBlur() {
        cancel();
      },
    };

    return { cancel, dispose: machine.dispose, handlers, holdRelease, press, releaseIfIdle };
  }, []);

  useEffect(() => () => methods.dispose(), [methods]);

  const pressed = isPressed || forcePressed;
  const tweenedProgress = usePressProgress(pressed, tweenInMs, tweenOutMs, tween);
  const progress = tween ? tweenedProgress : pressed ? 1 : 0;

  return {
    pressed,
    progress,
    handlers: methods.handlers,
    press: methods.press,
    holdRelease: methods.holdRelease,
    releaseIfIdle: methods.releaseIfIdle,
    cancel: methods.cancel,
    boostLens<L extends GlassBoostableLens>(lens: L, boost?: GlassLensBoost): L {
      return boostGlassLens(lens, progress, boost);
    },
  };
}
