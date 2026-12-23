import {
  type ChangeEvent,
  type CSSProperties,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type PointerEventHandler,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { glassThumbOpticsFromLens, warmGlassThumb } from "liquid-glass";

import { LensControl, LensFace, LensFacePaint, LensFill, LensTrack } from "./lensStyles";
import { createSwitchLensStage, type SwitchLensConfig, type SwitchLensStage } from "./lensStage";
import { Input, LabelText, SwitchContainer } from "./styles";
import type { GlassSwitchProps } from "./types";
import { GLASS_SWITCH_SIZE_PRESETS } from "../sizes";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import { safeReleasePointerCapture, safeSetPointerCapture } from "../../../lib/pointer";
import { thumbLensGlobalCss } from "../../../lib/thumbLens";
import { thumbBlurFromSurface } from "../../../lib/thumbLook";
import useGlassTheme from "../../../hooks/useGlassTheme";

// useLayoutEffect warns during a server render; the stage needs the DOM anyway.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** A click this soon after a pointer release is that press's own click, already acted on. */
const CLICK_WAIT_MS = 500;

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * The switch in the lens look: a white thumb that lifts into a lens while it
 * is held. The thumb's machine and its drawing are liquid-glass's port of
 * unzoid/liquid-glass; this component gives them our sizes, colours, form
 * semantics and props, and stays out of the way while the thumb moves (the
 * frame loop writes styles; React renders only when the value changes).
 */
const GlassSwitchLens = ({
  active,
  glassBackdrop,
  checked,
  className,
  controlHeight,
  defaultChecked = false,
  disabled = false,
  fillColor,
  glassLens,
  glassSourceZoom,
  id,
  label,
  onBlur,
  onChange,
  onCheckedChange,
  onClick,
  onKeyDown,
  onKeyUp,
  onLostPointerCapture,
  onPointerCancel,
  onPointerDown,
  onPointerUp,
  renderer,
  size = "md",
  style,
  switchWidth,
  thumbLook,
  trackColor,
  trackHeight,
  glassSurfaceBlur,
  glassTint,
  materialDeformation = true,
  // The lens has no displacement map for an engine to work out; and not for the input.
  engineMode: _engineMode,
  ...props
}: GlassSwitchProps) => {
  useGlobalCssOnce("lgds-thumb-lens", thumbLensGlobalCss);
  const theme = useGlassTheme();
  const resolvedFillColor = String(fillColor ?? theme.component.accent);
  const resolvedTrackColor = String(trackColor ?? theme.component.track);
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const labelId = label ? `${inputId}-label` : undefined;

  const controlRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const faceRef = useRef<HTMLSpanElement>(null);
  const paintRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<SwitchLensStage | null>(null);
  /** The pointer whose press is in progress. */
  const pointerRef = useRef<number | null>(null);
  /** When the last pointer press ended: its click must not toggle again. */
  const releasedAtRef = useRef(-Infinity);
  // True while the hidden checkbox is being clicked on the user's behalf.
  const mirroringRef = useRef(false);

  const isControlled = checked !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked);
  const currentChecked = isControlled ? checked : uncontrolledChecked;

  const sizePreset = GLASS_SWITCH_SIZE_PRESETS[size];
  const resolvedTrackHeight = trackHeight ?? sizePreset.trackHeight;
  const thumbWidth = glassLens?.width ?? sizePreset.lens.width;
  const thumbHeight = glassLens?.height ?? sizePreset.lens.height;
  const resolvedControlHeight = controlHeight ?? Math.max(sizePreset.controlHeight, thumbHeight);
  const resolvedSwitchWidthValue = switchWidth ?? sizePreset.switchWidth;
  const resolvedSwitchWidth =
    typeof resolvedSwitchWidthValue === "number"
      ? `${resolvedSwitchWidthValue}px`
      : String(resolvedSwitchWidthValue);

  const config: SwitchLensConfig = {
    thumbWidth,
    thumbHeight,
    thumbInsetX: sizePreset.thumbInsetX,
    trackInsetX: sizePreset.trackInsetX,
    trackHeight: resolvedTrackHeight,
    trackColor: resolvedTrackColor,
    fillColor: resolvedFillColor,
    look: thumbLook,
    // The surface's blur is the lens's, unless `glassLens` gives one of its own.
    optics: { ...thumbBlurFromSurface(glassSurfaceBlur), ...glassThumbOpticsFromLens(glassLens) },
    sourceZoom: glassSourceZoom ?? 1,
    tint: glassTint,
    deformation: materialDeformation,
    backdrop: glassBackdrop,
    // The DOM-clone path has no thumb pass: it draws like "auto".
    renderer: renderer === "canvas" || renderer === "webgl" ? renderer : "auto",
  };
  // What the stage was last given, by content: a new settings object with the same numbers is no change.
  // (The backdrop goes in by its image: its anchor is an element, which has no content to compare.)
  const configKey = JSON.stringify([{ ...config, backdrop: undefined }, glassBackdrop?.image ?? null]);
  const configRef = useRef(config);
  configRef.current = config;
  const checkedRef = useRef(currentChecked);
  checkedRef.current = currentChecked;

  useIsomorphicLayoutEffect(() => {
    const control = controlRef.current;
    const track = trackRef.current;
    const fill = fillRef.current;
    const face = faceRef.current;
    const paint = paintRef.current;
    if (!control || !track || !fill || !face || !paint) return undefined;
    const stage = createSwitchLensStage(
      { control, track, fill, face, paint },
      configRef.current,
      checkedRef.current,
    );
    stageRef.current = stage;
    // Have the lens's program built before the first press needs it.
    warmGlassThumb();
    return () => {
      stageRef.current = null;
      stage.destroy();
    };
  }, []);

  const configuredRef = useRef(configKey);
  useIsomorphicLayoutEffect(() => {
    if (configuredRef.current === configKey) return;
    configuredRef.current = configKey;
    stageRef.current?.configure(configRef.current);
  }, [configKey]);

  useIsomorphicLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.machine.setChecked(currentChecked);
    stage.wake();
  }, [currentChecked]);

  useIsomorphicLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.machine.hold(active === true && !disabled, now());
    stage.wake();
  }, [active, disabled]);

  /**
   * Passes a toggle made on the visible control to the hidden checkbox, by
   * clicking it. A click is the only thing React turns into `onChange` for a
   * checkbox, and it makes the browser fire its own `input` and `change`
   * events too. The click itself goes no further than the checkbox: see
   * `handleInputClick`.
   */
  const mirrorToHiddenInput = (nextChecked: boolean) => {
    const input = inputRef.current;
    if (!input || input.checked === nextChecked) return;

    mirroringRef.current = true;
    try {
      input.click();
    } finally {
      mirroringRef.current = false;
    }
  };

  const applyChecked = (nextChecked: boolean) => {
    if (nextChecked === currentChecked) return;
    if (!isControlled) setUncontrolledChecked(nextChecked);
    onCheckedChange?.(nextChecked);
    mirrorToHiddenInput(nextChecked);
  };

  /** Ends the press in progress. With `commit` the switch lands where the press took it. */
  const release = (commit: boolean) => {
    const stage = stageRef.current;
    if (!stage?.machine.dragging) return;
    const result = stage.machine.release(commit, now());
    if (result !== null) {
      applyChecked(result);
      // A controlled switch may decline the change: follow the prop until it updates.
      if (isControlled) stage.machine.setChecked(checked);
    }
    releasedAtRef.current = now();
    stage.wake();
  };

  // Disabled in the middle of a press: no pointer event is owed any more.
  useIsomorphicLayoutEffect(() => {
    if (!disabled) return;
    pointerRef.current = null;
    const stage = stageRef.current;
    if (!stage?.machine.dragging) return;
    stage.machine.release(false, now());
    stage.wake();
  }, [disabled]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextChecked = event.currentTarget.checked;
    // A mirrored toggle has already been applied and reported.
    if (!mirroringRef.current) {
      if (!isControlled) setUncontrolledChecked(nextChecked);
      onCheckedChange?.(nextChecked);
    }
    onChange?.(event);
  };

  const handleInputClick: MouseEventHandler<HTMLInputElement> = (event) => {
    // The click that mirrors a toggle is not a click anyone made.
    if (mirroringRef.current) {
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  const handleControlClick: MouseEventHandler<HTMLButtonElement> = (event) => {
    // A pointer press has already decided; keyboard and assistive clicks toggle here.
    const follows = now() - releasedAtRef.current < CLICK_WAIT_MS;
    releasedAtRef.current = -Infinity;
    if (follows || event.defaultPrevented) return;
    applyChecked(!currentChecked);
  };

  const handlePointerDown: PointerEventHandler<HTMLButtonElement> = (event) => {
    onPointerDown?.(event as never);
    const stage = stageRef.current;
    if (disabled || !stage || event.button !== 0 || pointerRef.current !== null) return;
    if (stage.machine.dragging) return;
    stage.machine.press(stage.pointerX(event.clientX), now());
    stage.wake();
    pointerRef.current = event.pointerId;
    safeSetPointerCapture(event.currentTarget, event.pointerId);
  };

  const handlePointerMove: PointerEventHandler<HTMLButtonElement> = (event) => {
    const stage = stageRef.current;
    if (!stage || event.pointerId !== pointerRef.current) return;
    stage.machine.drag(stage.pointerX(event.clientX));
    stage.wake();
  };

  const handlePointerUp: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (event.pointerId === pointerRef.current) {
      pointerRef.current = null;
      release(true);
      safeReleasePointerCapture(event.currentTarget, event.pointerId);
    }
    onPointerUp?.(event as never);
  };

  const handlePointerCancel: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (event.pointerId === pointerRef.current) {
      pointerRef.current = null;
      release(false);
      safeReleasePointerCapture(event.currentTarget, event.pointerId);
    }
    onPointerCancel?.(event as never);
  };

  const handleLostPointerCapture: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (event.pointerId === pointerRef.current) {
      pointerRef.current = null;
      release(false);
    }
    onLostPointerCapture?.(event as never);
  };

  const handleKeyDown: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    // The thumb lifts while the key is held, like a press.
    const stage = stageRef.current;
    if (
      stage &&
      !disabled &&
      !event.repeat &&
      (event.key === " " || event.key === "Enter") &&
      !stage.machine.dragging
    ) {
      stage.machine.press(0, now());
      stage.wake();
    }
    onKeyDown?.(event);
  };

  const handleKeyUp: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    const stage = stageRef.current;
    if (
      stage?.machine.dragging &&
      pointerRef.current === null &&
      (event.key === " " || event.key === "Enter")
    ) {
      stage.machine.release(false, now());
      stage.wake();
    }
    onKeyUp?.(event);
  };

  const handleControlBlur: FocusEventHandler<HTMLButtonElement> = () => {
    const stage = stageRef.current;
    if (stage?.machine.dragging && pointerRef.current === null) {
      stage.machine.release(false, now());
      stage.wake();
    }
  };

  return (
    <SwitchContainer
      $disabled={disabled}
      $switchWidth={resolvedSwitchWidth}
      className={className}
      data-thumb-look="lens"
      style={
        {
          "--lgds-switch-hit-area": `${resolvedControlHeight}px`,
          "--lgds-switch-color-opacity": currentChecked ? 1 : 0,
          "--lgds-switch-fill-bg": resolvedFillColor,
          "--lgds-switch-track-height": `${resolvedTrackHeight}px`,
          "--lgds-switch-track-bg": resolvedTrackColor,
          "--lgds-switch-thumb-inset-x": `${sizePreset.thumbInsetX}px`,
          "--lgds-switch-thumb-width": `${thumbWidth}px`,
          "--lgds-switch-thumb-height": `${thumbHeight}px`,
          "--lgds-switch-track-inset-x": `${sizePreset.trackInsetX}px`,
          "--lgds-switch-text": theme.component.text,
          "--lgds-switch-muted": theme.component.textMuted,
          ...style,
        } as CSSProperties
      }
    >
      <LensControl
        $disabled={disabled}
        aria-checked={currentChecked}
        aria-label={label ? undefined : props["aria-label"]}
        aria-labelledby={labelId}
        disabled={disabled}
        onBlur={handleControlBlur}
        onClick={handleControlClick}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        ref={controlRef}
        role="switch"
        type="button"
      >
        <LensTrack aria-hidden="true" ref={trackRef}>
          <LensFill ref={fillRef} />
        </LensTrack>
        {/* The lens's own element is added here by the stage, over the face. */}
        <LensFace aria-hidden="true" ref={faceRef}>
          <LensFacePaint ref={paintRef} />
        </LensFace>
      </LensControl>
      {/*
        The hidden checkbox only mirrors form semantics (name/value submission and
        native change events). The button above already exposes the switch role, so
        the input is removed from both the tab order and the accessibility tree to
        avoid duplicate announcements and a second tab stop.
      */}
      <Input
        {...props}
        aria-hidden="true"
        checked={currentChecked}
        disabled={disabled}
        id={inputId}
        onBlur={onBlur}
        onChange={handleChange}
        onClick={handleInputClick}
        ref={inputRef}
        tabIndex={-1}
        type="checkbox"
      />
      {label && <LabelText id={labelId}>{label}</LabelText>}
    </SwitchContainer>
  );
};

GlassSwitchLens.displayName = "GlassSwitchLens";

export default GlassSwitchLens;
