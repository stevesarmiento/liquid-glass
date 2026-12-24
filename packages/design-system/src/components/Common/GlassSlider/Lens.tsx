import {
  type ChangeEvent,
  type CSSProperties,
  type PointerEventHandler,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { glassThumbOpticsFromLens, warmGlassThumb } from "liquid-glass";
import { sliderPercent, sliderValueAt } from "liquid-glass/react";

import { LensControl, LensFace, LensFill, LensTrack } from "./lensStyles";
import { createSliderLensStage, type SliderLensConfig, type SliderLensStage } from "./lensStage";
import { Header, Input, LabelText, SliderContainer, ValueText } from "./styles";
import type { GlassSliderProps } from "./types";
import { GLASS_SLIDER_SIZE_PRESETS } from "../sizes";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import { safeReleasePointerCapture, safeSetPointerCapture } from "../../../lib/pointer";
import { thumbLensGlobalCss } from "../../../lib/thumbLens";
import { thumbBlurFromSurface } from "../../../lib/thumbLook";
import useGlassTheme from "../../../hooks/useGlassTheme";

// useLayoutEffect warns during a server render; the stage needs the DOM anyway.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * The slider in the lens look: a white thumb that lifts into a lens while it
 * is held, squashes with its speed and wobbles when it stops. The thumb's
 * machine and its drawing are liquid-glass's port of unzoid/liquid-glass;
 * this component gives them our sizes, colours, range input and props, and
 * stays out of the way while the thumb moves (the frame loop writes styles;
 * React renders only when the value changes).
 */
const GlassSliderLens = ({
  active,
  className,
  glassBackdrop,
  controlHeight,
  defaultValue,
  disabled = false,
  fillColor,
  glassLens,
  glassSourceZoom,
  id,
  label,
  max = DEFAULT_MAX,
  min = DEFAULT_MIN,
  onChange,
  onLostPointerCapture,
  onPointerCancel,
  onPointerDown,
  onPointerUp,
  onValueChange,
  renderer,
  showValue = false,
  size = "md",
  sliderWidth,
  step,
  style,
  thumbLook,
  trackColor,
  trackHeight,
  value,
  valueFormatter,
  glassSurfaceBlur,
  glassTint,
  materialDeformation = true,
  materialLag = true,
  // The lens has no displacement map for an engine to work out; and not for the input.
  engineMode: _engineMode,
  ...props
}: GlassSliderProps) => {
  useGlobalCssOnce("lgds-thumb-lens", thumbLensGlobalCss);
  const theme = useGlassTheme();
  const resolvedFillColor = String(fillColor ?? theme.component.accent);
  const resolvedTrackColor = String(trackColor ?? theme.component.track);
  const generatedId = useId();
  const inputId = id ?? generatedId;

  const controlRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const faceRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<SliderLensStage | null>(null);
  /** The pointer whose press is in progress. */
  const pointerRef = useRef<number | null>(null);
  const skipDispatchedInputRef = useRef(false);

  const isControlled = value !== undefined;
  const initialValue = defaultValue ?? min;
  const [uncontrolledValue, setUncontrolledValue] = useState(initialValue);
  // Counts the changes a controlled slider has reported: see `applyValue`.
  const [reported, setReported] = useState(0);
  const currentValue = isControlled ? value : uncontrolledValue;
  // The value the thumb is at, ahead of React: set on every change, synced from props after.
  const currentValueRef = useRef(currentValue);
  currentValueRef.current = currentValue;

  const valuePercent = sliderPercent(currentValue, min, max);
  const valueRatio = valuePercent / 100;
  const sizePreset = GLASS_SLIDER_SIZE_PRESETS[size];
  const thumbWidth = glassLens?.width ?? sizePreset.lens.width;
  const thumbHeight = glassLens?.height ?? sizePreset.lens.height;
  const formattedValue = valueFormatter ? valueFormatter(currentValue) : currentValue;
  const formattedValueText =
    valueFormatter && (typeof formattedValue === "string" || typeof formattedValue === "number")
      ? String(formattedValue)
      : undefined;
  const resolvedControlHeight = controlHeight ?? Math.max(sizePreset.controlHeight, thumbHeight);
  const resolvedSliderWidthValue = sliderWidth ?? sizePreset.sliderWidth;
  const resolvedSliderWidth =
    typeof resolvedSliderWidthValue === "number"
      ? `${resolvedSliderWidthValue}px`
      : String(resolvedSliderWidthValue);
  const resolvedTrackHeight = trackHeight ?? sizePreset.trackHeight;

  const config: SliderLensConfig = {
    thumbWidth,
    thumbHeight,
    trackHeight: resolvedTrackHeight,
    trackColor: resolvedTrackColor,
    fillColor: resolvedFillColor,
    look: thumbLook,
    // The surface's blur is the lens's, unless `glassLens` gives one of its own.
    optics: { ...thumbBlurFromSurface(glassSurfaceBlur), ...glassThumbOpticsFromLens(glassLens) },
    sourceZoom: glassSourceZoom ?? 1,
    tint: glassTint,
    deformation: materialDeformation,
    lag: materialLag,
    backdrop: glassBackdrop,
    // The DOM-clone path has no thumb pass: it draws like "auto".
    renderer: renderer === "canvas" || renderer === "webgl" ? renderer : "auto",
  };
  // What the stage was last given, by content: a new settings object with the same numbers is no change.
  // (The backdrop goes in by its image: its anchor is an element, which has no content to compare.)
  const configKey = JSON.stringify([{ ...config, backdrop: undefined }, glassBackdrop?.image ?? null]);
  const configRef = useRef(config);
  configRef.current = config;
  const ratioRef = useRef(valueRatio);
  ratioRef.current = valueRatio;

  useIsomorphicLayoutEffect(() => {
    const control = controlRef.current;
    const track = trackRef.current;
    const fill = fillRef.current;
    const face = faceRef.current;
    if (!control || !track || !fill || !face) return undefined;
    const stage = createSliderLensStage({ control, track, fill, face }, configRef.current, ratioRef.current);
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
    stageRef.current?.setFraction(valueRatio);
  }, [valueRatio, reported]);

  useIsomorphicLayoutEffect(() => {
    stageRef.current?.hold(active === true && !disabled, now());
  }, [active, disabled]);

  const applyValue = (nextValue: number) => {
    if (nextValue === currentValueRef.current) return false;

    currentValueRef.current = nextValue;
    // Move the thumb now: React catches up with the next render.
    stageRef.current?.setFraction(sliderPercent(nextValue, min, max) / 100);
    if (!isControlled) setUncontrolledValue(nextValue);
    // A controlled slider's owner may decline the change, or clamp it. Render again either
    // way, so the thumb (moved above) and the value it is compared with go back to the prop.
    else setReported((count) => count + 1);
    onValueChange?.(nextValue);

    return true;
  };

  const dispatchInputChange = (nextValue: number) => {
    const input = inputRef.current;
    if (!input) return;

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    skipDispatchedInputRef.current = true;
    valueSetter?.call(input, String(nextValue));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    skipDispatchedInputRef.current = false;
  };

  const seek = (fraction: number) => {
    const nextValue = sliderValueAt(fraction, min, max, step);
    if (applyValue(nextValue)) dispatchInputChange(nextValue);
  };

  const release = () => {
    pointerRef.current = null;
    stageRef.current?.release(now());
  };

  // Disabled in the middle of a drag: no pointer event is owed any more.
  useIsomorphicLayoutEffect(() => {
    if (!disabled) return;
    pointerRef.current = null;
    stageRef.current?.release(now());
  }, [disabled]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextValue = event.currentTarget.valueAsNumber;
    if (!skipDispatchedInputRef.current) applyValue(nextValue);
    onChange?.(event);
  };

  const handlePointerDown: PointerEventHandler<HTMLSpanElement> = (event) => {
    onPointerDown?.(event as never);
    const stage = stageRef.current;
    if (disabled || !stage || event.button !== 0 || pointerRef.current !== null || stage.pressing) return;

    // Keep focus on the range input, and no text selection while dragging.
    event.preventDefault();
    // A pointer press focuses the input without the keyboard's focus ring.
    inputRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    const target = stage.press(event.clientX, now());
    if (!stage.pressing) return;
    pointerRef.current = event.pointerId;
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    if (target !== null) seek(target);
  };

  const handlePointerMove: PointerEventHandler<HTMLSpanElement> = (event) => {
    const stage = stageRef.current;
    if (!stage || disabled || event.pointerId !== pointerRef.current) return;
    const fraction = stage.drag(event.clientX);
    if (fraction !== null) seek(fraction);
  };

  const handlePointerUp: PointerEventHandler<HTMLSpanElement> = (event) => {
    if (event.pointerId === pointerRef.current) {
      release();
      safeReleasePointerCapture(event.currentTarget, event.pointerId);
    }
    onPointerUp?.(event as never);
  };

  const handlePointerCancel: PointerEventHandler<HTMLSpanElement> = (event) => {
    if (event.pointerId === pointerRef.current) {
      release();
      safeReleasePointerCapture(event.currentTarget, event.pointerId);
    }
    onPointerCancel?.(event as never);
  };

  const handleLostPointerCapture: PointerEventHandler<HTMLSpanElement> = (event) => {
    if (event.pointerId === pointerRef.current) release();
    onLostPointerCapture?.(event as never);
  };

  return (
    <SliderContainer
      $disabled={disabled}
      $sliderWidth={resolvedSliderWidth}
      className={className}
      data-thumb-look="lens"
      htmlFor={inputId}
      style={
        {
          "--lgds-slider-percent": `${valuePercent}%`,
          "--lgds-slider-ratio": valueRatio,
          "--lgds-slider-hit-area": `${resolvedControlHeight}px`,
          "--lgds-slider-lens-height": `${thumbHeight}px`,
          "--lgds-slider-lens-width": `${thumbWidth}px`,
          "--lgds-slider-fill-bg": resolvedFillColor,
          "--lgds-slider-track-height": `${resolvedTrackHeight}px`,
          "--lgds-slider-track-bg": resolvedTrackColor,
          "--lgds-slider-text": theme.component.text,
          "--lgds-slider-muted": theme.component.textMuted,
          ...style,
        } as CSSProperties
      }
    >
      {(label || showValue) && (
        <Header>
          {label && <LabelText>{label}</LabelText>}
          {showValue && <ValueText>{formattedValue}</ValueText>}
        </Header>
      )}
      <LensControl
        $disabled={disabled}
        ref={controlRef}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        <LensTrack aria-hidden="true" ref={trackRef}>
          <LensFill ref={fillRef} />
        </LensTrack>
        {/* The lens's own element is added here by the stage, over the face. */}
        <LensFace aria-hidden="true" ref={faceRef} />
        <Input
          {...props}
          aria-valuetext={props["aria-valuetext"] ?? formattedValueText}
          disabled={disabled}
          id={inputId}
          max={max}
          min={min}
          onChange={handleChange}
          ref={inputRef}
          step={step}
          type="range"
          value={currentValue}
        />
      </LensControl>
    </SliderContainer>
  );
};

GlassSliderLens.displayName = "GlassSliderLens";

export default GlassSliderLens;
