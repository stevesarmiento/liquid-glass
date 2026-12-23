/**
 * The moving parts of the lens-look slider, outside React: the thumb's
 * machine, the frame loop it runs on, and the styles and the scene that
 * follow from each frame. The component hands it elements and props and
 * forwards presses; nothing here re-renders it.
 */

import {
  GLASS_SLIDER_THUMB_MOTION,
  createGlassThumbSliderMachine,
  glassThumbTint,
  type GlassCanvasSource,
  type GlassThumbLook,
  type GlassThumbTint,
  type GlassTint,
  type GlassTintInput,
  type GlassTintName,
  type LensParams,
  type GlassThumbSliderFrame,
} from "liquid-glass";

import type { GlassBackdrop } from "../../../lib/backdrop";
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
  traceRoundedBox,
  whenBackdropReady,
  type ThumbBackdropSlice,
  type ThumbBox,
  type ThumbSurface,
} from "../../../lib/thumbLens";
import { resolveThumbLook, surfaceAppearance, type GlassThumbLookProp } from "../../../lib/thumbLook";

export interface SliderLensConfig {
  /** The resting thumb, px. */
  thumbWidth: number;
  thumbHeight: number;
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
  /** False leaves out what follows the thumb's speed. */
  lag: boolean;
  backdrop: GlassBackdrop | undefined;
  renderer: "auto" | "canvas" | "webgl";
}

export interface SliderLensElements {
  /** The slider's control: the box everything is placed in. */
  control: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  /** The resting thumb. */
  face: HTMLElement;
}

export interface SliderLensStage {
  /** New props. */
  configure(config: SliderLensConfig): void;
  /** Where the value puts the thumb, 0..1. */
  setFraction(fraction: number): void;
  /**
   * A press at `clientX`. On the thumb it grabs it where it is and returns
   * null; on the bare track it returns the fraction to seek to. Also null
   * when the press cannot start (no room to travel, or one is in progress).
   */
  press(clientX: number, now: number): number | null;
  /** The fraction the press has been dragged to, 0..1; null without a press. */
  drag(clientX: number): number | null;
  release(now: number): void;
  /** Keeps the thumb lifted with nothing pressing it (the `active` prop). */
  hold(held: boolean, now: number): void;
  readonly pressing: boolean;
  wake(): void;
  destroy(): void;
}

const { pullLimit, trackSqueeze } = GLASS_SLIDER_THUMB_MOTION;
/** A press this close to the thumb's centre grabs it, however small the thumb. */
const GRAB_REACH = 22;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const px = (value: number): string => `${Math.round(value * 1000) / 1000}px`;

export function createSliderLensStage(
  elements: SliderLensElements,
  initial: SliderLensConfig,
  fraction: number,
): SliderLensStage {
  const { control, track, fill, face } = elements;
  let config = initial;
  const machine = createGlassThumbSliderMachine({
    reducedMotion: prefersReducedMotion,
    deformation: () => config.deformation,
    lag: () => config.lag,
  });

  // Layout, in the control's own px.
  let width = 0;
  let height = 0;
  let rtl = false;
  /** Screen px per layout px: 1 unless an ancestor is scaled. */
  let scale = 1;

  let target = clamp01(fraction);
  /** How far the pointer is past an end, px along the value's direction. */
  let excess = 0;
  let grab: { x: number; fraction: number; width: number } | null = null;
  let held = false;

  let surface: ThumbSurface = { background: "#ffffff", backdrop: undefined };
  let look: GlassThumbLook = resolveThumbLook(
    config.look,
    "slider",
    "light",
    config.optics,
  ) as GlassThumbLook;
  let tint: GlassThumbTint | null = glassThumbTint(config.tint);
  let slice: ThumbBackdropSlice | null = null;
  let stopWaiting: () => void = () => undefined;

  let frame: GlassThumbSliderFrame | null = null;
  /** Where the thumb is shown, 0..1: the frame's place while it moves, the value's at rest. */
  let position = target;
  let pull = 0;
  const applied = { trackLeft: "", trackRight: "", trackTop: "", trackHeight: "", fill: "", opacity: "" };

  /** How far the thumb's left edge travels. */
  const rail = (): number => Math.max(0, width - config.thumbWidth);
  const pad = (): number =>
    thumbLensPad("slider", { width: config.thumbWidth, height: config.thumbHeight }, look);

  /** The track's box this frame, in the control's px: stretched towards a pull, and thinned by it. */
  const trackBox = (): ThumbBox => {
    const strain = Math.min(1, Math.abs(pull) / pullLimit);
    const thickness = config.trackHeight * (1 - strain * trackSqueeze);
    // A pull past the far end stretches that end; past the near end, the near one.
    const visualPull = rtl ? -pull : pull;
    const left = config.thumbWidth / 2 + Math.min(0, visualPull);
    const right = width - config.thumbWidth / 2 + Math.max(0, visualPull);
    return { left, top: (height - thickness) / 2, width: Math.max(0, right - left), height: thickness };
  };

  /** How much of the track is filled, px from its starting end. */
  const fillWidth = (): number => position * rail() + Math.max(0, pull);

  const restingThumb = (): ThumbBox => {
    const along = position * rail() + pull;
    return {
      left: rtl ? rail() - along : along,
      top: (height - config.thumbHeight) / 2,
      width: config.thumbWidth,
      height: config.thumbHeight,
    };
  };

  const drawSource: GlassCanvasSource = ({ ctx, metrics }) => {
    const reach = pad();
    paintThumbSurface(ctx, metrics.sourceWidth, metrics.sourceHeight, surface.background, slice);
    const box = trackBox();
    const x = reach + box.left;
    const y = reach + box.top;
    traceRoundedBox(ctx, x, y, box.width, box.height, box.height / 2);
    ctx.fillStyle = config.trackColor;
    ctx.fill();
    const filled = Math.min(box.width, fillWidth());
    if (filled > 0) {
      // The fill is rounded on its own, and cut off by the track around it.
      ctx.save();
      ctx.clip();
      traceRoundedBox(ctx, rtl ? x + box.width - filled : x, y, filled, box.height, box.height / 2);
      ctx.fillStyle = config.fillColor;
      ctx.fill();
      ctx.restore();
    }
  };

  let lens = createThumbLens("slider", drawSource, config.renderer);
  control.append(lens.element);

  const measure = (): void => {
    const rect = control.getBoundingClientRect();
    width = control.offsetWidth || rect.width;
    height = control.offsetHeight || rect.height;
    scale = width > 0 && rect.width > 0 ? rect.width / width : 1;
    rtl = typeof getComputedStyle === "function" && getComputedStyle(control).direction === "rtl";
  };

  /** Reads what is behind the slider, and with it which look to draw. */
  const sample = (): void => {
    surface = readThumbSurface(control, config.backdrop);
    look = resolveThumbLook(
      config.look,
      "slider",
      surfaceAppearance(surface.background),
      config.optics,
    ) as GlassThumbLook;
    tint = glassThumbTint(config.tint);
    stopWaiting();
    stopWaiting = whenBackdropReady(surface.backdrop, () => loop.wake());
  };

  const draw = (): void => {
    const box = trackBox();
    const trackLeft = px(box.left);
    const trackRight = px(width - box.left - box.width);
    const trackTop = px(box.top);
    const trackHeight = px(box.height);
    if (trackLeft !== applied.trackLeft) track.style.left = applied.trackLeft = trackLeft;
    if (trackRight !== applied.trackRight) track.style.right = applied.trackRight = trackRight;
    if (trackTop !== applied.trackTop) track.style.top = applied.trackTop = trackTop;
    if (trackHeight !== applied.trackHeight) track.style.height = applied.trackHeight = trackHeight;
    const filled = px(Math.min(box.width, fillWidth()));
    if (filled !== applied.fill) fill.style.width = applied.fill = filled;
    if (width <= 0 || height <= 0) return;

    const reach = pad();
    const shown = lens.show(
      restingThumb(),
      frame ?? { progress: 0, stretch: 0, lensOffset: 0, moving: false },
      look,
      {
        width,
        height,
        pad: reach,
        version: [
          Math.round(position * rail() * 100),
          Math.round(pull * 100),
          config.trackColor,
          config.fillColor,
          surface.background,
          width,
          height,
          reach,
          config.thumbWidth,
          config.trackHeight,
          rtl,
          backdropSliceKey(slice),
        ].join("|"),
        zoom: config.sourceZoom,
      },
      tint,
    );
    placeBox(face, shown.box);
    const opacity = String(Math.round(shown.faceOpacity * 1000) / 1000);
    if (opacity !== applied.opacity) face.style.opacity = applied.opacity = opacity;
  };

  const loop = createThumbLensLoop({
    step(dt, now) {
      const railWidth = rail();
      frame = machine.advance(dt, now, target * railWidth, excess);
      // The thumb follows the machine while anything moves, and the value itself at rest.
      position =
        railWidth > 0 && (machine.pressed || frame.moving) ? clamp01(frame.position / railWidth) : target;
      pull = frame.pull;
      return frame.moving;
    },
    read(first) {
      if (first) {
        measure();
        sample();
      }
      // An image behind the slider sits wherever the page has scrolled it to.
      slice = frame && frame.progress > 0 ? readBackdropSlice(control, surface.backdrop, pad()) : null;
    },
    draw,
  });

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    // A frame that wakes measures the slider first.
    observer = new ResizeObserver(() => loop.wake());
    observer.observe(control);
  }

  // The first paint, before any frame: the thumb at rest where the value puts it.
  measure();
  sample();
  draw();

  const pointerX = (clientX: number): number => (clientX - control.getBoundingClientRect().left) / scale;

  /**
   * Tells a machine that has never run where the thumb rests. Its first frame
   * takes the thumb's place as given; seated, a first press on the track
   * travels there from the resting place like every later one.
   */
  const seat = (now: number): void => {
    if (!frame) frame = machine.advance(0, now, target * rail(), 0);
  };

  return {
    get pressing() {
      return grab !== null;
    },
    configure(next) {
      const previous = config;
      config = next;
      if (previous.renderer !== next.renderer) {
        lens.destroy();
        lens = createThumbLens("slider", drawSource, next.renderer);
        control.append(lens.element);
      }
      measure();
      sample();
      lens.invalidate();
      draw();
      loop.wake();
    },
    setFraction(next) {
      const clamped = clamp01(next);
      if (clamped === target) return;
      target = clamped;
      // At rest the thumb is where the value is, this frame.
      if (!loop.awake) {
        position = target;
        draw();
      }
      loop.wake();
    },
    press(clientX, now) {
      if (grab) return null;
      measure();
      const railWidth = rail();
      if (railWidth <= 0) return null;
      const x = pointerX(clientX);
      const thumb = restingThumb();
      const onThumb = Math.abs(x - thumb.left - thumb.width / 2) <= Math.max(GRAB_REACH, thumb.width / 2);
      const railLeft = config.thumbWidth / 2;
      const along = rtl ? railLeft + railWidth - x : x - railLeft;
      // Grabbing the edge of the thumb must not change the value; a press
      // on the bare track seeks straight to it.
      grab = {
        x,
        fraction: onThumb ? position : along / railWidth,
        width: rtl ? -railWidth : railWidth,
      };
      seat(now);
      machine.press(now, rtl);
      loop.wake();
      return onThumb ? null : clamp01(along / railWidth);
    },
    drag(clientX) {
      if (!grab) return null;
      const next = grab.fraction + (pointerX(clientX) - grab.x) / grab.width;
      excess = (next - clamp01(next)) * Math.abs(grab.width);
      loop.wake();
      return clamp01(next);
    },
    release(now) {
      if (!grab) return;
      grab = null;
      excess = 0;
      if (!held) machine.release(now);
      loop.wake();
    },
    hold(next, now) {
      if (next === held) return;
      held = next;
      if (held) machine.press(now, rtl);
      else if (!grab) machine.release(now);
      loop.wake();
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
