import {
  type CSSProperties,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type PointerEventHandler,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import type { GlassTintInput, GlassTintName } from "liquid-glass";
import { isGlassActivationKey } from "liquid-glass/react";

import { ButtonRoot, Label, Spinner, buttonGlobalCss, glassSurfaceClassName } from "./styles";
import type { GlassButtonProps } from "./types";
import { GLASS_BUTTON_SIZE_PRESETS } from "../sizes";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import { safeReleasePointerCapture, safeSetPointerCapture } from "../../../lib/pointer";
import {
  createSurfaceStage,
  surfaceGlassGlobalCss,
  type SurfaceStage,
  type SurfaceStageConfig,
} from "../../../lib/surfaceGlass";
import useGlassTheme from "../../../hooks/useGlassTheme";

// useLayoutEffect warns during a server render; the stage needs the DOM anyway.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** How much of the accent a tinted button lays over its glass, 0..1. */
export const TINTED_BUTTON_COLOR_AMOUNT = 1;

/**
 * The button in the glass look: one body of glass that grows, lights up and
 * is pulled toward the pointer while it is pressed. The drawing and the
 * press are liquid-glass's port of unzoid/liquid-glass; this component
 * gives them our sizes, variants, colours and props, and stays out of the
 * way during a press (the frame loop writes styles; React does not render).
 */
const GlassButtonSurface = ({
  active,
  children,
  className,
  disabled = false,
  fullWidth = false,
  glassBackdrop,
  glassLens,
  glassSurfaceBlur,
  glassTint,
  loading = false,
  onBlur,
  onClick,
  onKeyDown,
  onKeyUp,
  onLostPointerCapture,
  onPointerCancel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  renderer,
  size = "md",
  style,
  surfaceLook,
  type = "button",
  variant = "glass",
  // A body of glass has no displacement map for an engine to work out, and its
  // press lights the glass itself: neither is for the button element.
  engineMode: _engineMode,
  pressHighlight: _pressHighlight,
  ...props
}: GlassButtonProps) => {
  useGlobalCssOnce("lgds-button", buttonGlobalCss);
  useGlobalCssOnce("lgds-surface-glass", surfaceGlassGlobalCss);
  const theme = useGlassTheme();
  const controlRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<SurfaceStage | null>(null);
  /** The pointer whose press is in progress. */
  const pointerRef = useRef<number | null>(null);

  const sizePreset = GLASS_BUTTON_SIZE_PRESETS[size];
  const radius = glassLens?.radius ?? sizePreset.lens.radius;
  const accent = theme.component.accent;
  const text = theme.component.buttonText;

  // Where glass cannot be drawn the button keeps the face it had before this look.
  const standInTint: GlassTintName | GlassTintInput =
    variant === "tinted"
      ? { color: accent, opacity: 0.26, borderOpacity: 0.5 }
      : variant === "glass"
        ? "frost"
        : "clear";

  const config: SurfaceStageConfig = {
    look: surfaceLook === "classic" ? undefined : surfaceLook,
    // A ghost button is clear glass: nothing frosted, nothing toned.
    material: variant === "ghost" ? "clear" : "regular",
    floating: false,
    color: variant === "tinted" ? accent : null,
    colorAmount: TINTED_BUTTON_COLOR_AMOUNT,
    radius,
    // Only what the caller asks for: the size presets' optics are the classic look's.
    optics: glassLens,
    surfaceBlur: glassSurfaceBlur,
    tint: glassTint,
    standInTint: glassTint ?? standInTint,
    standInClassName: glassSurfaceClassName,
    backdrop: glassBackdrop,
    // The DOM-clone path cannot draw a body of glass: it draws like "auto".
    renderer: renderer === "canvas" || renderer === "webgl" ? renderer : "auto",
    reach: 0,
    scene: undefined,
    presses: true,
    enabled: !disabled && !loading,
    held: active === true,
  };
  // What the stage was last given, by content: a new settings object with the same numbers is no change.
  // (The backdrop goes in by its image: its anchor is an element, which has no content to compare. The
  // label's colour goes in too: it decides between light and dark glass.)
  const configKey = JSON.stringify([
    { ...config, backdrop: undefined },
    glassBackdrop?.image ?? null,
    text,
    size,
  ]);
  const configRef = useRef(config);
  configRef.current = config;

  useIsomorphicLayoutEffect(() => {
    const control = controlRef.current;
    if (!control) return undefined;
    const stage = createSurfaceStage({ host: control, face: labelRef.current }, configRef.current);
    stageRef.current = stage;
    return () => {
      stageRef.current = null;
      pointerRef.current = null;
      stage.destroy();
    };
  }, []);

  const configuredRef = useRef(configKey);
  useIsomorphicLayoutEffect(() => {
    if (configuredRef.current === configKey) return;
    configuredRef.current = configKey;
    stageRef.current?.configure(configRef.current);
  }, [configKey]);

  const endPointer = (pointerId: number) => {
    if (pointerRef.current !== pointerId) return;
    pointerRef.current = null;
    const control = controlRef.current;
    if (control) safeReleasePointerCapture(control, pointerId);
    stageRef.current?.release();
  };

  const handleClick: MouseEventHandler<HTMLButtonElement> = (event) => {
    if (loading) {
      event.preventDefault();
      return;
    }

    onClick?.(event);
  };

  const handlePointerDown: PointerEventHandler<HTMLButtonElement> = (event) => {
    onPointerDown?.(event);
    const stage = stageRef.current;
    if (!stage || event.defaultPrevented || event.button !== 0 || disabled || loading) return;
    pointerRef.current = event.pointerId;
    // The glass follows the pointer past the button's edge: keep its moves coming here.
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    stage.press();
    stage.move(event.clientX, event.clientY);
  };

  const handlePointerMove: PointerEventHandler<HTMLButtonElement> = (event) => {
    if (pointerRef.current === event.pointerId) stageRef.current?.move(event.clientX, event.clientY);
    onPointerMove?.(event);
  };

  const handlePointerUp: PointerEventHandler<HTMLButtonElement> = (event) => {
    endPointer(event.pointerId);
    onPointerUp?.(event);
  };

  const handlePointerCancel: PointerEventHandler<HTMLButtonElement> = (event) => {
    endPointer(event.pointerId);
    onPointerCancel?.(event);
  };

  const handleLostPointerCapture: PointerEventHandler<HTMLButtonElement> = (event) => {
    endPointer(event.pointerId);
    onLostPointerCapture?.(event);
  };

  const handleKeyDown: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    onKeyDown?.(event);
    // A key held down repeats: the press began with the first.
    if (!event.defaultPrevented && !event.repeat && isGlassActivationKey(event.key)) {
      stageRef.current?.press();
    }
  };

  const handleKeyUp: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    // A pointer that is still down keeps its press.
    if (isGlassActivationKey(event.key) && pointerRef.current === null) stageRef.current?.release();
    onKeyUp?.(event);
  };

  const handleBlur: FocusEventHandler<HTMLButtonElement> = (event) => {
    // Its key will be let go somewhere else.
    if (pointerRef.current === null) stageRef.current?.release();
    onBlur?.(event);
  };

  return (
    <ButtonRoot
      {...props}
      $fullWidth={fullWidth}
      $variant={variant}
      aria-busy={loading ? true : props["aria-busy"]}
      className={className}
      data-lgds-button-look="glass"
      disabled={disabled}
      onBlur={handleBlur}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onLostPointerCapture={handleLostPointerCapture}
      onPointerCancel={handlePointerCancel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={controlRef}
      style={
        {
          "--lgds-button-accent": accent,
          "--lgds-button-font-size": `${sizePreset.fontSize}px`,
          "--lgds-button-height": `${sizePreset.height}px`,
          "--lgds-button-padding-x": `${sizePreset.paddingX}px`,
          "--lgds-button-radius": `${radius}px`,
          "--lgds-button-text": text,
          ...style,
        } as CSSProperties
      }
      type={type}
    >
      <Label data-lgds-button-face="" ref={labelRef}>
        {loading && <Spinner aria-hidden="true" />}
        <span>{children}</span>
      </Label>
    </ButtonRoot>
  );
};

GlassButtonSurface.displayName = "GlassButtonSurface";

export default GlassButtonSurface;
