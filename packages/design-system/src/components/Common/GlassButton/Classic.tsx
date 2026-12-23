import {
  type CSSProperties,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type PointerEventHandler,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  resolveGlassTint,
  type GlassCanvasSource,
  type GlassTintInput,
  type GlassTintName
} from "liquid-glass";
import {
  GlassNode,
  GlassPressEffects,
  glassMotion,
  isGlassActivationKey,
  useGlassGrab,
  useGlassPress
} from "liquid-glass/react";

import {
  ButtonRoot,
  FaceReplica,
  GrabLayer,
  Label,
  Lens,
  LensSourceBackground,
  Spinner,
  buttonGlobalCss,
  glassContentClassName,
  glassNodeClassName,
  glassSurfaceClassName
} from "./styles";
import type { GlassButtonProps } from "./types";
import { GLASS_BUTTON_SIZE_PRESETS } from "../sizes";
import {
  computeCoverSlice,
  drawRoundedRect,
  getCanvasBackgroundColor,
  isTransparentCssColor
} from "../../../lib/canvas";
import {
  findAncestorBackdropImage,
  getBackdropImage,
  isBackdropImageReady,
  peekBackdropImage,
  type AutoGlassBackdrop,
  type EffectiveGlassBackdrop,
} from "../../../lib/backdrop";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import useGlassTheme from "../../../hooks/useGlassTheme";
import useCanvasSourceStyles from "../../../hooks/useCanvasSourceStyles";

/**
 * Press, glow and grab tuning (hold and tween times, pressed optics, press
 * growth, grab reach) lives in liquid-glass's motion constants — one place
 * for every control, shared with the dropdown's trigger so the two cannot
 * drift apart. The press growth is applied as a CSS var on the button root
 * so pointer, keyboard, and the `active` prop all grow identically.
 */
const {
  BUTTON_GRAB_MAX_PX,
  BUTTON_GRAB_TRANSLATE_FACTOR,
  BUTTON_PRESS_EXPOSURE,
  BUTTON_PRESS_GLOW_BOOST,
  BUTTON_PRESS_GLOW_STEPS,
  BUTTON_PRESS_HOLD_MS,
  BUTTON_PRESS_MAX_GLOW,
  BUTTON_PRESS_MAX_SATURATION,
  BUTTON_PRESS_OPTICS_SCALE,
  BUTTON_PRESS_SATURATION_BOOST,
  BUTTON_PRESS_SCALE_BOOST,
  BUTTON_PRESS_TWEEN_IN_MS,
  BUTTON_PRESS_TWEEN_OUT_MS
} = glassMotion;


/** The button as it was before the glass-surface look: a clear pill over a displacement map. */
const GlassButtonClassic = ({
  active,
  children,
  className,
  disabled = false,
  engineMode = "auto",
  fullWidth = false,
  glassBackdrop,
  glassLens,
  glassSurfaceBlur = 0,
  glassTint,
  loading = false,
  onBlur,
  onClick,
  onKeyDown,
  onKeyUp,
  onLostPointerCapture,
  onPointerCancel,
  onPointerDown,
  onPointerUp,
  pressHighlight = "natural",
  renderer,
  size = "md",
  style,
  type = "button",
  variant = "glass",
  ...props
}: GlassButtonProps) => {
  useGlobalCssOnce("lgds-button", buttonGlobalCss);
  const theme = useGlassTheme();
  const controlRef = useRef<HTMLButtonElement>(null);
  const grabRef = useRef<HTMLSpanElement>(null);
  const [controlSize, setControlSize] = useState({ height: 0, width: 0 });
  // Bumped when the backdrop image finishes loading; flows into the lens
  // sourceVersion (and, on the backdrop path, produces a fresh drawSource
  // closure) so the lens repaints with the image without remounting.
  const [backdropLoadVersion, setBackdropLoadVersion] = useState(0);
  // Ancestor background-image discovery: image backdrops are dynamic when
  // the image is an ANCESTOR's CSS background (sibling layers still need the
  // glassBackdrop prop — visual stacking is not DOM ancestry).
  const [autoBackdrop, setAutoBackdrop] = useState<AutoGlassBackdrop | null>(null);
  const effectiveBackdrop: EffectiveGlassBackdrop | undefined =
    glassBackdrop ?? autoBackdrop ?? undefined;
  const sizePreset = GLASS_BUTTON_SIZE_PRESETS[size];
  const restingLens = {
    ...sizePreset.lens,
    ...glassLens
  };
  const isInteractive = !disabled && !loading;
  // The glass face is always on: it renders whenever the button is measured.
  // While disabled or loading, refraction is turned off (GlassNode `disabled`)
  // to save work and keep the spinner/label readable; the surface chrome stays
  // but is dimmed.
  const canRenderGlass = controlSize.width > 0 && controlSize.height > 0;
  const refractGlass = isInteractive;
  // Press machinery comes from the material layer: pointer/keyboard parity,
  // pointer-capture safety, the post-release hold, and the rAF press tween.
  const press = useGlassPress<HTMLButtonElement>({
    disabled: !isInteractive,
    forcePressed: active === true,
    holdMs: BUTTON_PRESS_HOLD_MS,
    tweenInMs: BUTTON_PRESS_TWEEN_IN_MS,
    tweenOutMs: BUTTON_PRESS_TWEEN_OUT_MS
  });
  const pressProgress = press.progress;
  // Pressing does not remount the lens; it tweens boosted optics from the
  // resting preset so state transitions are fluid (a hard param swap reads as
  // a one-frame refraction snap). The glow term is quantized so the tween
  // rides the global map cache instead of generating a map per frame.
  const lens = press.boostLens(restingLens, {
    scale: BUTTON_PRESS_OPTICS_SCALE,
    glow: BUTTON_PRESS_GLOW_BOOST,
    maxGlow: BUTTON_PRESS_MAX_GLOW,
    glowSteps: BUTTON_PRESS_GLOW_STEPS
  });
  // Grab deformation rides its OWN wrapper (GrabLayer) around the lens, so
  // its spring transform composes by nesting with the root press scale.
  // Pointer-only by design — keyboard activation grows but never grabs.
  const grab = useGlassGrab(grabRef, {
    enabled: isInteractive,
    maxPx: BUTTON_GRAB_MAX_PX,
    translateFactor: BUTTON_GRAB_TRANSLATE_FACTOR
  });
  // The SVG source replica cannot reproduce the live cover slice (it would
  // need scroll-synced rect measurements), so a backdrop upgrades "auto" to
  // the pixel path: WebGL first, CPU canvas fallback. Explicit choices win.
  const resolvedRenderer =
    effectiveBackdrop && (renderer === undefined || renderer === "auto") ? "webgl" : renderer;

  // The button has no CSS face — variants are expressed entirely through the
  // glass material's tint. An explicit glassTint prop wins over the variant.
  const variantTint: GlassTintName | GlassTintInput =
    variant === "tinted"
      ? { color: theme.component.accent, opacity: 0.26, borderOpacity: 0.5 }
      : variant === "glass"
        ? "frost"
        : "clear";
  const effectiveTint = glassTint ?? variantTint;

  // No hover treatment by design: the glass face rests until pressed (the
  // old hover glow — denser/saturated tint — read as noise). Press remains
  // the only state cue.
  const baseSurfaceTint = useMemo(
    () => resolveGlassTint(effectiveTint),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- value identity
    [JSON.stringify(effectiveTint)]
  );
  // Pressing surges saturation along the same tween as the bloom/optics.
  const surfaceTint =
    pressProgress > 0
      ? {
          ...baseSurfaceTint,
          saturation: Math.min(
            BUTTON_PRESS_MAX_SATURATION,
            baseSurfaceTint.saturation * (1 + BUTTON_PRESS_SATURATION_BOOST * pressProgress)
          )
        }
      : baseSurfaceTint;

  // Style sampling is hoisted out of the draw path: drawSource runs per draw
  // (every press-tween frame), and computed-style reads there can force
  // style/layout flushes. The sampled key also feeds sourceVersion so theme/
  // CSS changes still repaint.
  const sourceStyles = useCanvasSourceStyles(
    controlRef,
    (control) => ({
      faceColor: getComputedStyle(control).backgroundColor.trim(),
      sourceBackground: getCanvasBackgroundColor(control.parentElement)
    }),
    [theme, variant, disabled, loading, controlSize.width, controlSize.height]
  );

  // Content version of the lens source. With a backdrop the cover slice is
  // sampled from live layout rects at draw time (scroll/layout shifts change
  // the pixels without any prop changing), so that path deliberately keeps
  // legacy identity keying — sourceVersion stays undefined.
  const sourceVersion = effectiveBackdrop
    ? undefined
    : `${backdropLoadVersion}|${sourceStyles.key}|${restingLens.radius}`;

  const drawSource: GlassCanvasSource = ({ ctx, metrics }) => {
    const control = controlRef.current;
    const styles = sourceStyles.get();
    const sourceBackground =
      styles?.sourceBackground ?? getCanvasBackgroundColor(control?.parentElement ?? null);

    ctx.fillStyle = sourceBackground;
    ctx.fillRect(0, 0, metrics.sourceWidth, metrics.sourceHeight);

    if (effectiveBackdrop && control) {
      const image = peekBackdropImage(effectiveBackdrop.image);
      if (isBackdropImageReady(image)) {
        const anchorElement =
          effectiveBackdrop.anchorElement ??
          effectiveBackdrop.anchor?.current ??
          (control.offsetParent as HTMLElement | null) ??
          control;
        // Rects are sampled at draw time so the slice tracks the live layout:
        // CSS cover scale around the anchor, translated by the button's offset
        // within it.
        const slice = computeCoverSlice({
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          anchor: anchorElement.getBoundingClientRect(),
          target: control.getBoundingClientRect()
        });
        ctx.drawImage(image, slice.x, slice.y, slice.width, slice.height);
      }
    }

    // Transparent/ghost faces skip the fill so the backdrop shows through the
    // refraction fully.
    const faceColor = styles?.faceColor ?? "";
    if (faceColor && !isTransparentCssColor(faceColor)) {
      drawRoundedRect(ctx, 0, 0, metrics.sourceWidth, metrics.sourceHeight, lens.radius);
      ctx.fillStyle = faceColor;
      ctx.fill();
    }

    // Deliberately NOT painting the label into the refraction source: the
    // label is content ON the glass, not behind it — the real DOM label
    // renders crisp above the lens (Label z-index > Lens). Refraction only
    // applies to the backdrop + face material.
  };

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
    // Drop any in-flight grab (and its inline transform) if the button is
    // disabled mid-press.
    if (!isInteractive) grab.cancel();
  }, [grab, isInteractive]);

  const backdropImageUrl = effectiveBackdrop?.image;

  useEffect(() => {
    if (!backdropImageUrl || typeof window === "undefined") return undefined;

    const image = getBackdropImage(backdropImageUrl);
    if (image.complete && image.naturalWidth > 0) return undefined;

    const handleLoad = () => setBackdropLoadVersion((version) => version + 1);
    image.addEventListener("load", handleLoad);

    return () => image.removeEventListener("load", handleLoad);
  }, [backdropImageUrl]);

  const handleClick: MouseEventHandler<HTMLButtonElement> = (event) => {
    if (loading) {
      event.preventDefault();
      return;
    }

    onClick?.(event);
  };

  const handlePointerDown: PointerEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onPointerDown(event);
    // The grab anchors at the press origin; the button itself never moves, so
    // engaging it costs nothing until the pointer actually drags.
    grab.handlers.onPointerDown(event);
    onPointerDown?.(event);
  };

  const handlePointerUp: PointerEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onPointerUp(event);
    grab.handlers.onPointerUp(event);
    onPointerUp?.(event);
  };

  const handlePointerCancel: PointerEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onPointerCancel(event);
    grab.handlers.onPointerCancel(event);
    onPointerCancel?.(event);
  };

  const handleLostPointerCapture: PointerEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onLostPointerCapture(event);
    grab.handlers.onLostPointerCapture(event);
    onLostPointerCapture?.(event);
  };

  const handleKeyDown: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onKeyDown(event);
    onKeyDown?.(event);
  };

  const handleKeyUp: KeyboardEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onKeyUp(event);
    onKeyUp?.(event);
  };

  const handleBlur: FocusEventHandler<HTMLButtonElement> = (event) => {
    press.handlers.onBlur(event);
    onBlur?.(event);
  };

  return (
    <ButtonRoot
      {...props}
      $fullWidth={fullWidth}
      $variant={variant}
      aria-busy={loading ? true : props["aria-busy"]}
      className={className}
      disabled={disabled}
      onBlur={handleBlur}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onLostPointerCapture={handleLostPointerCapture}
      onPointerCancel={handlePointerCancel}
      onPointerDown={handlePointerDown}
      onPointerMove={(event) => {
        grab.handlers.onPointerMove(event);
        props.onPointerMove?.(event);
      }}
      onPointerUp={handlePointerUp}
      ref={controlRef}
      style={
        {
          "--lgds-button-accent": theme.component.accent,
          "--lgds-button-font-size": `${sizePreset.fontSize}px`,
          "--lgds-button-height": `${sizePreset.height}px`,
          "--lgds-button-padding-x": `${sizePreset.paddingX}px`,
          // Whole-button press growth, riding the rAF press tween exactly.
          "--lgds-button-press-scale": 1 + BUTTON_PRESS_SCALE_BOOST * pressProgress,
          "--lgds-button-radius": `${lens.radius}px`,
          "--lgds-button-text": theme.component.buttonText,
          ...style
        } as CSSProperties
      }
      type={type}
    >
      <Label>
        {loading && <Spinner aria-hidden="true" />}
        <span>{children}</span>
      </Label>
      <GrabLayer aria-hidden="true" data-lgds-button-grab="" ref={grabRef}>
        <Lens $active={canRenderGlass} $dimmed={!refractGlass}>
          {canRenderGlass && (
            <GlassNode
              className={glassNodeClassName}
              contentClassName={glassContentClassName}
              disabled={!refractGlass}
              drawSource={drawSource}
              engineMode={engineMode}
              sourceVersion={sourceVersion}
              lens={{ ...lens, width: controlSize.width, height: controlSize.height }}
              lensX={0}
              lensY={0}
              renderer={resolvedRenderer}
              sourceChildren={
                // Face material only — the label stays out of the refraction
                // source so text renders crisp above the glass.
                <>
                  <LensSourceBackground />
                  <FaceReplica aria-hidden="true" />
                </>
              }
              sourceHeight={controlSize.height}
              sourceWidth={controlSize.width}
              surfaceBlur={glassSurfaceBlur}
              surfaceClassName={glassSurfaceClassName}
              surfaceTone="clear"
              tint={surfaceTint}
            />
          )}
          {/* Additive press layer is opt-in: the default "natural" press cue
              is the glass itself — boosted optics and saturation riding the
              same tween. Additive = a hot overexposure bloom only (the
              cursor-following hover light was removed by design — the press
              flash carries the state, not pointer position). */}
          {pressHighlight === "additive" && (
            <GlassPressEffects exposure={BUTTON_PRESS_EXPOSURE} glowIntensity={0} progress={pressProgress} />
          )}
        </Lens>
      </GrabLayer>
    </ButtonRoot>
  );
};

GlassButtonClassic.displayName = "GlassButtonClassic";

export default GlassButtonClassic;
