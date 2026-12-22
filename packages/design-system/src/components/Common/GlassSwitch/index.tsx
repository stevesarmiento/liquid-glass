import {
  type ChangeEvent,
  type CSSProperties,
  type InputHTMLAttributes,
  type MouseEventHandler,
  type PointerEventHandler,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type GlassCanvasSource } from "liquid-glass";
import {
  GlassNode,
  createGlassSwitchGesture,
  glassMotion,
  switchCheckedAt,
  trackPointer,
  useGlassDeformation,
  useGlassPress,
  type GlassSwitchGesture,
} from "liquid-glass/react";

import {
  Control,
  Fill,
  Input,
  LabelText,
  Lens,
  LensDeform,
  LensSourceBackground,
  Rail,
  SwitchContainer,
  Thumb,
  Track,
  Visual,
  glassContentClassName,
  glassNodeClassName,
  glassSurfaceClassName,
  switchGlobalCss,
} from "./styles";
import type { GlassSwitchProps } from "./types";
import { GLASS_SWITCH_SIZE_PRESETS } from "../sizes";
import { computeCoverSlice, drawRoundedRect, getCanvasBackgroundColor } from "../../../lib/canvas";
import {
  findAncestorBackdropImage,
  getBackdropImage,
  isBackdropImageReady,
  peekBackdropImage,
  type AutoGlassBackdrop,
  type EffectiveGlassBackdrop,
} from "../../../lib/backdrop";
import { glassSourcePad } from "../../../lib/glassSourcePad";
import { resolveThumbLook } from "../../../lib/thumbLook";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import { safeReleasePointerCapture, safeSetPointerCapture } from "../../../lib/pointer";
import useGlassTheme from "../../../hooks/useGlassTheme";
import useCanvasSourceStyles from "../../../hooks/useCanvasSourceStyles";

// Motion tuning (hold time, drag threshold, deformation reach, active swell)
// lives in liquid-glass's motion constants: glassMotion.SWITCH_*.

const SwitchVisual = ({ inert = false }: { inert?: boolean }) => (
  <Visual aria-hidden={inert ? "true" : undefined}>
    <Track>
      <Fill />
    </Track>
  </Visual>
);

const GlassSwitch = ({
  active,
  glassBackdrop,
  glassSourceZoom: glassSourceZoomProp,
  checked,
  className,
  controlHeight,
  defaultChecked = false,
  disabled = false,
  engineMode = "auto",
  fillColor,
  glassLens,
  glassSurfaceBlur = 0,
  glassTint,
  id,
  label,
  materialDeformation = true,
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
  ...props
}: GlassSwitchProps) => {
  useGlobalCssOnce("lgds-switch", switchGlobalCss);
  const theme = useGlassTheme();
  const resolvedFillColor = fillColor ?? theme.component.accent;
  const resolvedTrackColor = trackColor ?? theme.component.track;
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const labelId = label ? `${inputId}-label` : undefined;
  const controlRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const deformRef = useRef<HTMLSpanElement>(null);
  // Tap vs drag, and the click a drag must swallow: the gesture machine.
  const gestureRef = useRef<GlassSwitchGesture | null>(null);
  if (gestureRef.current === null) gestureRef.current = createGlassSwitchGesture();
  const gesture = gestureRef.current;
  // True while the hidden checkbox is being clicked on the user's behalf.
  const mirroringRef = useRef(false);
  const isControlled = checked !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked);
  const [controlSize, setControlSize] = useState({ height: 0, width: 0 });
  const [, setBackdropLoadVersion] = useState(0);
  // Ancestor background-image discovery: image backdrops are dynamic when
  // the image is an ANCESTOR's CSS background (sibling layers still need the
  // glassBackdrop prop — visual stacking is not DOM ancestry).
  const [autoBackdrop, setAutoBackdrop] = useState<AutoGlassBackdrop | null>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const currentChecked = isControlled ? checked : uncontrolledChecked;
  const checkedRatio = currentChecked ? 1 : 0;
  const visualRatio = dragRatio ?? checkedRatio;
  const sizePreset = GLASS_SWITCH_SIZE_PRESETS[size];
  const trackInsetX = sizePreset.trackInsetX;
  const thumbInsetX = sizePreset.thumbInsetX;
  // A thumb look is sized for the pressed thumb; without one nothing is added.
  const look = resolveThumbLook(thumbLook, "switch", {
    width: (glassLens?.width ?? sizePreset.lens.width) * glassMotion.SWITCH_ACTIVE_LENS_SCALE_X,
    height: (glassLens?.height ?? sizePreset.lens.height) * glassMotion.SWITCH_ACTIVE_LENS_SCALE_Y,
  });
  const glassSourceZoom = glassSourceZoomProp ?? look?.sourceZoom ?? 1;
  const lens = {
    ...sizePreset.lens,
    ...look?.lens,
    ...glassLens,
  };
  // The press state machine (pressed + post-release hold) comes from the
  // material layer; the switch drives it imperatively from its own gesture
  // handlers, so the tween is skipped (only the boolean is consumed).
  const press = useGlassPress({
    forcePressed: active === true,
    holdMs: glassMotion.SWITCH_PRESS_HOLD_MS,
    tween: false,
  });
  const isActive = press.pressed;
  const resolvedControlHeight = controlHeight ?? Math.max(sizePreset.controlHeight, lens.height);
  const resolvedSwitchWidthValue = switchWidth ?? sizePreset.switchWidth;
  const resolvedSwitchWidth =
    typeof resolvedSwitchWidthValue === "number"
      ? `${resolvedSwitchWidthValue}px`
      : String(resolvedSwitchWidthValue);
  const resolvedTrackHeight = trackHeight ?? sizePreset.trackHeight;
  const canRenderGlass = !disabled && isActive && controlSize.width > 0 && controlSize.height > 0;
  const deformation = useGlassDeformation(deformRef, {
    enabled: materialDeformation && !disabled,
    sizePx: lens.width,
    maxPx: glassMotion.SWITCH_DEFORMATION_MAX_PX,
    falloffPx: glassMotion.SWITCH_DEFORMATION_FALLOFF_PX,
  });
  const lensGeometry = useMemo(() => {
    const availableWidth = Math.max(0, controlSize.width - thumbInsetX * 2);
    const travel = Math.max(0, availableWidth - lens.width);
    const lensX = thumbInsetX + travel * visualRatio;
    const lensY = Math.max(0, (controlSize.height - lens.height) / 2);

    return {
      lensTravelCenterX: thumbInsetX + travel / 2,
      lensX,
      lensY,
    };
  }, [controlSize.height, controlSize.width, lens.height, lens.width, thumbInsetX, visualRatio]);
  // Active thumb swell, per axis: height grows past the track (the press
  // flourish) while width swells only modestly so the active thumb stays
  // capsule-shaped instead of ballooning wide.
  const renderedLensWidth = isActive
    ? lens.width * glassMotion.SWITCH_ACTIVE_LENS_SCALE_X
    : lens.width;
  const renderedLensHeight = isActive
    ? lens.height * glassMotion.SWITCH_ACTIVE_LENS_SCALE_Y
    : lens.height;
  const renderedLensX = lensGeometry.lensX - (renderedLensWidth - lens.width) / 2;
  const renderedLensY = lensGeometry.lensY - (renderedLensHeight - lens.height) / 2;
  // Demagnifying lenses sample beyond the control; pad the source world so
  // the rim shows backdrop, not the clone's edge. The active thumb overhangs
  // the control (SWITCH_ACTIVE_LENS_SCALE_X/Y), so the pad also covers that overhang.
  const lensOverhang = Math.max(
    0,
    -renderedLensX,
    -renderedLensY,
    renderedLensX + renderedLensWidth - controlSize.width,
    renderedLensY + renderedLensHeight - controlSize.height,
  );
  const zoomReach =
    glassSourceZoom < 1
      ? (1 / Math.max(0.05, glassSourceZoom) - 1) * (Math.max(renderedLensWidth, renderedLensHeight) / 2)
      : 0;
  const sourcePad = glassSourcePad(lens, lensOverhang, zoomReach);
  const lensSourceX =
    lensGeometry.lensTravelCenterX + (lensGeometry.lensX - lensGeometry.lensTravelCenterX) * 0.55;

  // Style sampling hoisted out of the draw path: the switch's drawSource runs
  // per DRAG FRAME, and getCanvasBackgroundColor walks every ancestor calling
  // getComputedStyle each time. Sampled once per deps change instead.
  const sourceStyles = useCanvasSourceStyles(
    controlRef,
    (control) => {
      const hostStyle = getComputedStyle(control);
      return {
        trackColor: hostStyle.getPropertyValue("--lgds-switch-track-bg").trim() || resolvedTrackColor,
        fillColor: hostStyle.getPropertyValue("--lgds-switch-fill-bg").trim() || resolvedFillColor,
        sourceBackground: getCanvasBackgroundColor(control),
      };
    },
    [theme, resolvedTrackColor, resolvedFillColor, controlSize.width, controlSize.height],
  );

  // Drag repaints are preserved by construction: visualRatio changes per drag
  // frame, theme/CSS changes flow through the sampled style key.
  const effectiveBackdrop: EffectiveGlassBackdrop | undefined =
    glassBackdrop ?? autoBackdrop ?? undefined;
  // With a backdrop the cover slice is sampled from live layout rects at
  // draw time, so that path keeps closure-identity keying (button pattern).
  const sourceVersion = effectiveBackdrop
    ? undefined
    : `${visualRatio}|${sourceStyles.key}|${resolvedTrackHeight}|${trackInsetX}|${sourcePad}|${glassSourceZoom}`;
  // Backdrop refraction needs pixel sampling; the DOM-clone SVG path cannot
  // draw the image, so backdrop forces the canvas/webgl path (like GlassButton).
  const resolvedRenderer =
    effectiveBackdrop && (renderer === undefined || renderer === "auto") ? "webgl" : renderer;

  const drawSource: GlassCanvasSource = ({ ctx, metrics }) => {
    const styles = sourceStyles.get();
    const trackColor = styles?.trackColor ?? resolvedTrackColor;
    const fillColor = styles?.fillColor ?? resolvedFillColor;
    const sourceBackground = styles?.sourceBackground ?? "#ffffff";
    // Track coordinates live in control space, offset by the source pad
    // (vertical centering is pad-invariant since padding is symmetric).
    const trackLeft = sourcePad + trackInsetX;
    const trackWidth = Math.max(0, metrics.sourceWidth - trackLeft * 2);
    const trackTop = metrics.sourceHeight / 2 - resolvedTrackHeight / 2;

    ctx.fillStyle = sourceBackground;
    ctx.fillRect(0, 0, metrics.sourceWidth, metrics.sourceHeight);
    const control = controlRef.current;
    if (effectiveBackdrop && control) {
      const image = peekBackdropImage(effectiveBackdrop.image);
      if (isBackdropImageReady(image)) {
        const anchorElement =
          effectiveBackdrop.anchorElement ??
          effectiveBackdrop.anchor?.current ??
          (control.offsetParent as HTMLElement | null) ??
          control;
        const rect = control.getBoundingClientRect();
        // Target = the PADDED source box, so the demagnify surround shows
        // real backdrop instead of the flat fill.
        const slice = computeCoverSlice({
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          anchor: anchorElement.getBoundingClientRect(),
          target: { left: rect.left - sourcePad, top: rect.top - sourcePad }
        });
        ctx.drawImage(image, slice.x, slice.y, slice.width, slice.height);
      }
    }
    drawRoundedRect(ctx, trackLeft, trackTop, trackWidth, resolvedTrackHeight, resolvedTrackHeight / 2);
    ctx.fillStyle = trackColor;
    ctx.fill();
    ctx.globalAlpha = visualRatio;
    drawRoundedRect(ctx, trackLeft, trackTop, trackWidth, resolvedTrackHeight, resolvedTrackHeight / 2);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.globalAlpha = 1;
  };

  const backdropImageUrl = effectiveBackdrop?.image;
  useEffect(() => {
    if (!backdropImageUrl || typeof window === "undefined") return undefined;
    const image = getBackdropImage(backdropImageUrl);
    if (image.complete && image.naturalWidth > 0) return undefined;
    const handleLoad = () => setBackdropLoadVersion((version) => version + 1);
    image.addEventListener("load", handleLoad);
    return () => image.removeEventListener("load", handleLoad);
  }, [backdropImageUrl]);

  useEffect(() => {
    const control = controlRef.current;
    if (!control) return undefined;

    const updateSize = () => {
      const rect = control.getBoundingClientRect();
      setControlSize({ height: rect.height, width: rect.width });
      const discovered = findAncestorBackdropImage(control);
      setAutoBackdrop((previous) =>
        previous?.image === discovered?.image && previous?.anchorElement === discovered?.anchorElement
          ? previous
          : discovered,
      );
    };
    updateSize();

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(control);

    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    // Drop any in-flight deformation (and its inline transform) if the
    // switch is disabled mid-drag or the feature is switched off.
    if (disabled || !materialDeformation) deformation.cancel();
  }, [deformation, disabled, materialDeformation]);

  /**
   * Passes a toggle made on the visible control to the hidden checkbox, by
   * clicking it. A click is the only thing React turns into `onChange` for a
   * checkbox (a dispatched "change" event is ignored, which left `onChange`
   * and any `<form onChange>` silent), and it makes the browser fire its own
   * `input` and `change` events too. The click itself goes no further than
   * the checkbox: see `handleInputClick`.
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

    if (!isControlled) {
      setUncontrolledChecked(nextChecked);
    }

    onCheckedChange?.(nextChecked);
    mirrorToHiddenInput(nextChecked);
  };

  const getPointerPosition = (clientX: number) => {
    const control = controlRef.current;
    if (!control) return { overshootPx: 0, ratio: checkedRatio };

    const rect = control.getBoundingClientRect();
    // overshootPx is the signed px past the knob's clamp point: negative
    // pulls past the off end, positive pulls past the on end, 0 inside.
    return trackPointer(clientX, {
      left: rect.left,
      width: rect.width,
      thumbWidth: lens.width,
      insetPx: thumbInsetX,
    });
  };

  const getPointerRatio = (clientX: number) => getPointerPosition(clientX).ratio;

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
    // The click that mirrors a toggle is not a click anyone made: the tap
    // has already been seen as a click on the control, so it stops here.
    if (mirroringRef.current) {
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  const handleControlClick: MouseEventHandler<HTMLButtonElement> = (event) => {
    if (gesture.swallowClick()) {
      event.preventDefault();
      return;
    }

    press.holdRelease();
    applyChecked(!currentChecked);
  };

  const handlePointerDown: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (disabled) return;

    gesture.down(event.clientX);
    press.press();
    setDragRatio(null);

    safeSetPointerCapture(event.currentTarget, event.pointerId);

    onPointerDown?.(event as never);
  };

  const handlePointerMove: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (!gesture.active || disabled) return;

    event.preventDefault();

    if (gesture.move(event.clientX)) {
      const { overshootPx, ratio } = getPointerPosition(event.clientX);
      deformation.setPull(overshootPx);
      setDragRatio(ratio);
    }
  };

  const handlePointerUp: PointerEventHandler<HTMLButtonElement> = (event) => {
    const nextRatio = getPointerRatio(event.clientX);
    const isDragGesture = gesture.up(event.clientX);

    setDragRatio(null);
    deformation.release();

    if (isDragGesture) {
      event.preventDefault();
      applyChecked(switchCheckedAt(nextRatio));
    }

    press.holdRelease();

    safeReleasePointerCapture(event.currentTarget, event.pointerId);

    onPointerUp?.(event as never);
  };

  const handlePointerCancel: PointerEventHandler<HTMLButtonElement> = (event) => {
    gesture.cancel();
    press.cancel();
    setDragRatio(null);
    deformation.release();
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    onPointerCancel?.(event as never);
  };

  const handleLostPointerCapture: PointerEventHandler<HTMLButtonElement> = (event) => {
    deformation.release();

    // A completed press keeps its post-release hold; only an interrupted
    // capture (no hold pending) clears the pressed look immediately.
    const released = press.releaseIfIdle();
    gesture.lostCapture(released);
    if (released) setDragRatio(null);

    onLostPointerCapture?.(event as never);
  };

  const handleBlur: InputHTMLAttributes<HTMLInputElement>["onBlur"] = (event) => {
    press.cancel();
    setDragRatio(null);
    deformation.release();
    onBlur?.(event);
  };

  return (
    <SwitchContainer
      $disabled={disabled}
      $switchWidth={resolvedSwitchWidth}
      className={className}
      style={
        {
          "--lgds-switch-hit-area": `${resolvedControlHeight}px`,
          "--lgds-switch-lens-height": `${renderedLensHeight}px`,
          "--lgds-switch-lens-left": `${renderedLensX}px`,
          "--lgds-switch-lens-radius": `${lens.radius}px`,
          "--lgds-switch-lens-top": `${renderedLensY}px`,
          "--lgds-switch-lens-width": `${renderedLensWidth}px`,
          "--lgds-switch-color-opacity": visualRatio,
          "--lgds-switch-fill-bg": resolvedFillColor,
          "--lgds-switch-track-height": `${resolvedTrackHeight}px`,
          "--lgds-switch-track-bg": resolvedTrackColor,
          "--lgds-switch-thumb-inset-x": `${thumbInsetX}px`,
          "--lgds-switch-track-inset-x": `${trackInsetX}px`,
          "--lgds-switch-text": theme.component.text,
          "--lgds-switch-muted": theme.component.textMuted,
          ...look?.style,
          ...style,
        } as CSSProperties
      }
    >
      <Control
        $disabled={disabled}
        aria-checked={currentChecked}
        aria-label={label ? undefined : props["aria-label"]}
        aria-labelledby={labelId}
        disabled={disabled}
        onBlur={() => {
          gesture.blur();
          press.cancel();
          setDragRatio(null);
          deformation.release();
        }}
        onClick={handleControlClick}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        ref={controlRef}
        role="switch"
        type="button"
      >
        <Rail aria-hidden="true">
          <SwitchVisual inert />
          {/*
            The deformation wrapper owns the lens position; the rAF spring
            writes transform/transform-origin on it imperatively so the whole
            knob — refraction canvas included — stretches as one liquid body.
          */}
          <LensDeform $active={canRenderGlass} ref={deformRef}>
            <Lens $active={canRenderGlass}>
              {canRenderGlass ? (
                <GlassNode
                  className={glassNodeClassName}
                  contentClassName={glassContentClassName}
                  drawSource={drawSource}
                  engineMode={engineMode}
                  sourceVersion={sourceVersion}
                  lens={{ ...lens, width: renderedLensWidth, height: renderedLensHeight }}
                  lensX={lensSourceX - (renderedLensWidth - lens.width) / 2 + sourcePad}
                  lensY={renderedLensY + sourcePad}
                  renderer={resolvedRenderer}
                  sourceZoom={glassSourceZoom}
                  sourceChildren={
                    effectiveBackdrop ? undefined : (
                      <>
                        <LensSourceBackground />
                      <span
                        style={{
                          position: "absolute",
                          left: sourcePad,
                          top: sourcePad,
                          width: controlSize.width,
                          height: controlSize.height,
                        }}
                      >
                          <SwitchVisual inert />
                        </span>
                      </>
                    )
                  }
                  sourceHeight={controlSize.height + sourcePad * 2}
                  sourceWidth={controlSize.width + sourcePad * 2}
                  surfaceClassName={glassSurfaceClassName}
                  surfaceBlur={glassSurfaceBlur}
                  surfaceTone="clear"
                  tint={glassTint}
                />
              ) : (
                <Thumb />
              )}
            </Lens>
          </LensDeform>
        </Rail>
      </Control>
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
        onBlur={handleBlur}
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

GlassSwitch.displayName = "GlassSwitch";

export default GlassSwitch;
