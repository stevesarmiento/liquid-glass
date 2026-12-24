/**
 * The moving parts of the lens-look switch, outside React: the thumb's
 * machine, the frame loop it runs on, and the styles and the scene that
 * follow from each frame. The component hands it elements and props and
 * forwards presses; nothing here re-renders it.
 */

import {
  GLASS_SWITCH_THUMB_MOTION,
  createGlassThumbSwitchMachine,
  glassCubicBezier,
  glassThumbTint,
  type GlassCanvasSource,
  type GlassThumbLook,
  type GlassThumbTint,
  type GlassTint,
  type GlassTintInput,
  type GlassTintName,
  type LensParams,
  type GlassThumbSwitchFrame,
  type GlassThumbSwitchMachine,
} from "liquid-glass";

import type { GlassBackdrop } from "../../../lib/backdrop";
import { continuousCapsulePath, traceContinuousCapsule } from "../../../lib/continuousCapsule";
import {
  backdropSliceKey,
  createThumbLens,
  createThumbLensLoop,
  paintThumbSurface,
  placeBox,
  prefersReducedMotion,
  readBackdropSlice,
  readThumbSurface,
  thumbLensPad,
  whenBackdropReady,
  type ThumbBackdropSlice,
  type ThumbBox,
  type ThumbSurface,
} from "../../../lib/thumbLens";
import { resolveThumbLook, surfaceAppearance, type GlassThumbLookProp } from "../../../lib/thumbLook";

export interface SwitchLensConfig {
  /** The resting thumb, px. */
  thumbWidth: number;
  thumbHeight: number;
  /** From the control's edge to the resting thumb, px. */
  thumbInsetX: number;
  /** From the control's edge to the track, px. */
  trackInsetX: number;
  trackHeight: number;
  trackColor: string;
  fillColor: string;
  look: GlassThumbLookProp | undefined;
  /** The control's `glassLens`: what it says about displacement, chroma, light and blur goes into the look. */
  optics: Partial<LensParams> | undefined;
  /** How much the scene behind the lens is enlarged about it. 1: not at all. */
  sourceZoom: number;
  /** The control's `glassTint`: over the lens when there is one. */
  tint: GlassTintName | GlassTintInput | GlassTint | undefined;
  /** False keeps the lens's shape still: no stretch, no pull past an end. */
  deformation: boolean;
  backdrop: GlassBackdrop | undefined;
  renderer: "auto" | "canvas" | "webgl";
}

export interface SwitchLensElements {
  /** The switch itself: the box everything is placed in. */
  control: HTMLElement;
  track: HTMLElement;
  /** The "on" colour over the track; its opacity is how far on the switch shows. */
  fill: HTMLElement;
  /** The resting thumb: holds its shadow. */
  face: HTMLElement;
  /** The white of the resting thumb, clipped to its outline. */
  paint: HTMLElement;
}

export interface SwitchLensStage {
  readonly machine: GlassThumbSwitchMachine;
  /** New props. */
  configure(config: SwitchLensConfig): void;
  /** `clientX` of a pointer, as px from the switch's left edge. */
  pointerX(clientX: number): number;
  /** Something changed (a press, the checked state): run frames until it settles. */
  wake(): void;
  destroy(): void;
}

const { colorSeconds, colorCurve } = GLASS_SWITCH_THUMB_MOTION;

export function createSwitchLensStage(
  elements: SwitchLensElements,
  initial: SwitchLensConfig,
  checked: boolean,
): SwitchLensStage {
  const { control, track, fill, face, paint } = elements;
  let config = initial;
  const machine = createGlassThumbSwitchMachine(checked, {
    reducedMotion: prefersReducedMotion,
    deformation: () => config.deformation,
  });

  // Layout, in the control's own px.
  let width = 0;
  let height = 0;
  let rtl = false;
  /** Screen px per layout px: 1 unless an ancestor is scaled. */
  let scale = 1;

  let surface: ThumbSurface = { background: "#ffffff", backdrop: undefined };
  let look: GlassThumbLook = resolveThumbLook(
    config.look,
    "switch",
    "light",
    config.optics,
  ) as GlassThumbLook;
  let tint: GlassThumbTint | null = glassThumbTint(config.tint);
  let slice: ThumbBackdropSlice | null = null;
  let stopWaiting: () => void = () => undefined;

  /** How far "on" the track shows, 0..1, and the change it is in the middle of. */
  let mix = checked ? 1 : 0;
  let mixTo = mix;
  let tween: { from: number; elapsed: number } | null = null;

  // At rest: only its position and its lift are read before the first frame.
  let frame: GlassThumbSwitchFrame = machine.advance(0, 0);
  /** What the styles last written came from. */
  const applied = { fill: "", clip: "", paint: "", opacity: "", lifted: false };

  const pad = (): number =>
    thumbLensPad("switch", { width: config.thumbWidth, height: config.thumbHeight }, look);

  const drawSource: GlassCanvasSource = ({ ctx, metrics }) => {
    const reach = pad();
    paintThumbSurface(ctx, metrics.sourceWidth, metrics.sourceHeight, surface.background, slice);
    const trackWidth = Math.max(0, width - config.trackInsetX * 2);
    const x = reach + config.trackInsetX;
    const y = reach + (height - config.trackHeight) / 2;
    traceContinuousCapsule(ctx, x, y, trackWidth, config.trackHeight);
    ctx.fillStyle = config.trackColor;
    ctx.fill();
    if (mix > 0) {
      ctx.globalAlpha = mix;
      ctx.fillStyle = config.fillColor;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  };

  let lens = createThumbLens("switch", drawSource, config.renderer);
  control.append(lens.element);

  const measure = (): void => {
    const rect = control.getBoundingClientRect();
    width = control.offsetWidth || rect.width;
    height = control.offsetHeight || rect.height;
    scale = width > 0 && rect.width > 0 ? rect.width / width : 1;
    rtl = typeof getComputedStyle === "function" && getComputedStyle(control).direction === "rtl";
    machine.layout({
      width,
      travel: Math.max(0, width - config.thumbInsetX * 2 - config.thumbWidth),
      rtl,
    });
  };

  /** Reads what is behind the switch, and with it which look to draw. */
  const sample = (): void => {
    surface = readThumbSurface(control, config.backdrop);
    look = resolveThumbLook(
      config.look,
      "switch",
      surfaceAppearance(surface.background),
      config.optics,
    ) as GlassThumbLook;
    tint = glassThumbTint(config.tint);
    stopWaiting();
    stopWaiting = whenBackdropReady(surface.backdrop, () => loop.wake());
  };

  /** The thumb at rest where the machine has it, in the control's px. */
  const restingThumb = (): ThumbBox => {
    const travel = Math.max(0, width - config.thumbInsetX * 2 - config.thumbWidth);
    const off = rtl ? width - config.thumbInsetX - config.thumbWidth : config.thumbInsetX;
    return {
      // From the position rather than the frame's offset: the layout may be newer than the frame.
      left: off + frame.position * travel * (rtl ? -1 : 1),
      top: (height - config.thumbHeight) / 2,
      width: config.thumbWidth,
      height: config.thumbHeight,
    };
  };

  const draw = (): void => {
    const fillOpacity = String(Math.round(mix * 1000) / 1000);
    if (fillOpacity !== applied.fill) {
      applied.fill = fillOpacity;
      fill.style.opacity = fillOpacity;
    }
    const clip = `path("${continuousCapsulePath(Math.max(0, width - config.trackInsetX * 2), config.trackHeight)}")`;
    if (clip !== applied.clip) {
      applied.clip = clip;
      track.style.clipPath = clip;
    }
    if (width <= 0 || height <= 0) return;

    const reach = pad();
    const shown = lens.show(
      restingThumb(),
      frame,
      look,
      {
        width,
        height,
        pad: reach,
        version: [
          Math.round(mix * 1000),
          config.trackColor,
          config.fillColor,
          surface.background,
          width,
          height,
          reach,
          config.trackInsetX,
          config.trackHeight,
          backdropSliceKey(slice),
        ].join("|"),
        zoom: config.sourceZoom,
      },
      tint,
    );
    placeBox(face, shown.box);
    const outline = `path("${continuousCapsulePath(shown.box.width, shown.box.height)}")`;
    if (outline !== applied.paint) {
      applied.paint = outline;
      paint.style.clipPath = outline;
    }
    const opacity = String(Math.round(shown.faceOpacity * 1000) / 1000);
    if (opacity !== applied.opacity) {
      applied.opacity = opacity;
      face.style.opacity = opacity;
    }
    const lifted = frame.progress > 0;
    if (lifted !== applied.lifted) {
      applied.lifted = lifted;
      control.toggleAttribute("data-lifted", lifted);
    }
  };

  const loop = createThumbLensLoop({
    step(dt, now) {
      frame = machine.advance(dt, now);
      const target = frame.on ? 1 : 0;
      if (target !== mixTo) {
        mixTo = target;
        tween = prefersReducedMotion() ? null : { from: mix, elapsed: 0 };
        if (!tween) mix = target;
      } else if (tween) {
        tween.elapsed += dt;
        const t = Math.min(1, tween.elapsed / colorSeconds);
        mix = tween.from + (mixTo - tween.from) * glassCubicBezier(colorCurve, t);
        if (t >= 1) {
          mix = mixTo;
          tween = null;
        }
      }
      return frame.moving || tween !== null;
    },
    read(first) {
      if (first) {
        measure();
        sample();
      }
      // An image behind the switch sits wherever the page has scrolled it to.
      slice = frame.progress > 0 ? readBackdropSlice(control, surface.backdrop, pad()) : null;
    },
    draw,
  });

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    // A frame that wakes measures the switch first.
    observer = new ResizeObserver(() => loop.wake());
    observer.observe(control);
  }

  // The first paint, before any frame: the thumb at rest on its side.
  measure();
  sample();
  draw();

  return {
    machine,
    configure(next) {
      const previous = config;
      config = next;
      if (previous.renderer !== next.renderer) {
        lens.destroy();
        lens = createThumbLens("switch", drawSource, next.renderer);
        control.append(lens.element);
      }
      measure();
      sample();
      lens.invalidate();
      draw();
      loop.wake();
    },
    pointerX(clientX) {
      // Where the switch is now: the page may have scrolled since the last measure.
      return (clientX - control.getBoundingClientRect().left) / scale;
    },
    wake() {
      loop.wake();
    },
    destroy() {
      loop.stop();
      observer?.disconnect();
      stopWaiting();
      lens.destroy();
    },
  };
}
