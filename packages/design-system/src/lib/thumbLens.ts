/**
 * What the lens-look switch and slider share: the frame loop a thumb runs
 * on while it moves, the glass node that draws its lens, and the surface
 * behind the control that the lens bends.
 *
 * None of this is React: the thumb is moved by writing styles from the
 * shared frame loop, so a drag or a spring never re-renders the component.
 */

import {
  createGlassNode,
  glassThumbLensRect,
  glassTicker,
  type GlassCanvasSource,
  type GlassThumbFrame,
  type GlassThumbKind,
  type GlassThumbLook,
  type GlassThumbTint,
} from "liquid-glass";

import {
  findAncestorBackdropImage,
  getBackdropImage,
  isBackdropImageReady,
  peekBackdropImage,
  type EffectiveGlassBackdrop,
  type GlassBackdrop,
} from "./backdrop";
import { computeCoverSlice, getCanvasBackgroundColor, type CoverSlice } from "./canvas";

let motionQuery: MediaQueryList | null | undefined;

/** Whether the person asked for reduced motion. Read when motion starts, so it follows changes. */
export function prefersReducedMotion(): boolean {
  if (typeof matchMedia !== "function") return false;
  if (motionQuery === undefined) {
    try {
      motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
    } catch {
      motionQuery = null;
    }
  }
  return motionQuery?.matches ?? false;
}

/** Forgets the cached media query. Tests replace `matchMedia` between cases. */
export function resetReducedMotionForTests(): void {
  motionQuery = undefined;
}

/** The first frame after a rest advances by one 60 Hz frame. */
const FIRST_FRAME_SECONDS = 1 / 60;
/** A frame that took longer than this advances by this much: a stall is not a jump. */
const LONGEST_FRAME_SECONDS = 0.05;

export interface ThumbLensLoopHandlers {
  /**
   * Advances by `dt` seconds to time `now` (ms, the frame's clock). Returns
   * whether anything is still moving. Must not touch the DOM.
   */
  step(dt: number, now: number): boolean;
  /** Measures the DOM, before `draw`. `first` on the first frame after a rest. */
  read?(first: boolean): void;
  /** Writes styles and draws. */
  draw(): void;
}

export interface ThumbLensLoop {
  /** Runs frames until `step` says nothing moves. Safe to call at any time. */
  wake(): void;
  stop(): void;
  readonly awake: boolean;
}

/**
 * A thumb's place in the shared frame loop: asleep at rest, woken by input,
 * layout and new props, asleep again once a frame reports nothing moving.
 */
export function createThumbLensLoop(handlers: ThumbLensLoopHandlers): ThumbLensLoop {
  let leave: (() => void) | null = null;
  let last: number | null = null;
  let moving = false;
  /** Woken since the last step: that step did not see what changed. */
  let woken = false;
  let first = true;

  const stop = (): void => {
    leave?.();
    leave = null;
  };

  return {
    get awake() {
      return leave !== null;
    },
    wake() {
      woken = true;
      if (leave) return;
      last = null;
      first = true;
      leave = glassTicker.add({
        motion(tick) {
          const dt =
            last === null
              ? FIRST_FRAME_SECONDS
              : Math.min(Math.max(0, tick.time - last) / 1000, LONGEST_FRAME_SECONDS);
          last = tick.time;
          woken = false;
          moving = handlers.step(dt, tick.time);
        },
        read() {
          handlers.read?.(first);
          first = false;
        },
        draw() {
          handlers.draw();
          if (!moving && !woken) stop();
        },
      });
    },
    stop,
  };
}

export interface ThumbBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The scene under the thumb: the control's box and `pad` px around it. */
export interface ThumbLensScene {
  /** The control's own size, CSS px. */
  width: number;
  height: number;
  /** Whole px drawn around the control, so the lens has something to bend at its rim. */
  pad: number;
  /** Changes whenever the scene would draw something else. */
  version: string;
  /** How much the scene is enlarged about the lens's centre. 1 (not at all) when left out. */
  zoom?: number;
}

export interface ThumbLensShown {
  /** The lens's box, in the control's px. The resting thumb's face is fitted to it. */
  box: ThumbBox;
  /** How opaque the resting thumb's face is this frame. */
  faceOpacity: number;
}

export interface ThumbLens {
  /** The element the lens is drawn in. Put it inside the control. */
  readonly element: HTMLSpanElement;
  /**
   * Shows the lens of this frame around the resting thumb at `thumb` (the
   * control's px), under `tint` when there is one.
   */
  show(
    thumb: ThumbBox,
    frame: GlassThumbFrame,
    look: GlassThumbLook,
    scene: ThumbLensScene,
    tint?: GlassThumbTint | null,
  ): ThumbLensShown;
  /** Has the next `show` draw again although nothing it is given changed. */
  invalidate(): void;
  destroy(): void;
}

/** Below this much lift there is no lens to draw: the thumb is its face. */
const LIFTED_ABOVE = 0.001;

export const thumbLensClassName = "lgds-thumb-lens";

/**
 * The stylesheet of the lens's element. Two classes, to outweigh the
 * engine's `.lg-glass-node { inset: 0 }`: this node is placed by the frame
 * loop, and its drawing reaches past its box.
 */
export const thumbLensGlobalCss = `
  .${thumbLensClassName}.lg-glass-node {
    position: absolute;
    inset: auto;
    z-index: 3;
    overflow: visible;
    pointer-events: none;
    visibility: hidden;
  }
`;

const px = (value: number): string => `${Math.round(value * 1000) / 1000}px`;

/** Writes a box as `left`, `top`, `width` and `height`, skipping what is already there. */
export function placeBox(element: HTMLElement, box: ThumbBox): void {
  const { style } = element;
  const left = px(box.left);
  const top = px(box.top);
  const width = px(box.width);
  const height = px(box.height);
  if (style.left !== left) style.left = left;
  if (style.top !== top) style.top = top;
  if (style.width !== width) style.width = width;
  if (style.height !== height) style.height = height;
}

/**
 * The lens of one thumb: a glass node in thumb mode, moved and resized every
 * frame of a press, hidden at rest.
 */
export function createThumbLens(
  kind: GlassThumbKind,
  drawSource: GlassCanvasSource,
  renderer: "auto" | "canvas" | "webgl" = "auto",
): ThumbLens {
  const node = createGlassNode({
    className: thumbLensClassName,
    lens: { width: 1, height: 1, radius: 0.5 },
    // Nothing to draw from until the first press.
    sourceWidth: 0,
    sourceHeight: 0,
    lensX: 0,
    lensY: 0,
    drawSource,
    sourceVersion: "",
    renderer,
  });
  let visible = false;
  const setVisible = (next: boolean): void => {
    if (next === visible) return;
    visible = next;
    node.element.style.visibility = next ? "visible" : "";
  };

  return {
    element: node.element,
    show(thumb, frame, look, scene, tint) {
      const rect = glassThumbLensRect(thumb, frame, kind, look);
      const box = {
        left: thumb.left + rect.x,
        top: thumb.top + rect.y,
        width: rect.width,
        height: rect.height,
      };
      if (!(frame.progress > LIFTED_ABOVE) || scene.width <= 0 || scene.height <= 0) {
        setVisible(false);
        return { box, faceOpacity: 1 };
      }
      node.update({
        lens: { width: box.width, height: box.height, radius: Math.min(box.width, box.height) / 2 },
        lensX: box.left + scene.pad,
        lensY: box.top + scene.pad,
        sourceWidth: scene.width + scene.pad * 2,
        sourceHeight: scene.height + scene.pad * 2,
        sourceVersion: scene.version,
        sourceZoom: scene.zoom ?? 1,
        thumb: tint
          ? { kind, lift: frame.progress, alpha: frame.progress, look, tint }
          : { kind, lift: frame.progress, alpha: frame.progress, look },
      });
      // Draw in this frame, with the styles written around this call.
      node.flush();
      if (!node.refracting) {
        // No glass (reduced transparency): the thumb stays its face.
        setVisible(false);
        return { box, faceOpacity: 1 };
      }
      placeBox(node.element, box);
      setVisible(true);
      return { box, faceOpacity: 1 - frame.progress };
    },
    invalidate() {
      node.invalidate();
    },
    destroy() {
      node.destroy();
    },
  };
}

/**
 * How much scene to draw around a control for a thumb whose resting size is
 * `thumb`: room for the lifted lens to hang over the control's edge, be
 * pulled past its end, and still find something to bend at its rim.
 */
export function thumbLensPad(
  kind: GlassThumbKind,
  thumb: { width: number; height: number },
  look: Pick<GlassThumbLook, "growX" | "growY">,
): number {
  const lens = glassThumbLensRect(thumb, { progress: 1, stretch: 0 }, kind, look);
  const pad = lens.height * 1.25 + Math.max(0, (lens.width - thumb.width) / 2);
  return Number.isFinite(pad) ? Math.max(2, Math.ceil(pad)) : 2;
}

/** What is behind a control, as far as it can be found out. */
export interface ThumbSurface {
  /** The first opaque background colour up the tree; white when there is none. */
  background: string;
  /** An image behind the control: the declared one, else an ancestor's CSS background image. */
  backdrop: EffectiveGlassBackdrop | undefined;
}

/**
 * Reads the surface behind a control. Walks the ancestors and asks for
 * their computed styles, so call it when a press starts, not every frame.
 */
export function readThumbSurface(control: HTMLElement, declared?: GlassBackdrop): ThumbSurface {
  const backdrop: EffectiveGlassBackdrop | undefined =
    declared ?? findAncestorBackdropImage(control) ?? undefined;
  // Start loading it now; `whenBackdropReady` tells when it can be drawn.
  if (backdrop && typeof Image !== "undefined") getBackdropImage(backdrop.image);
  return { background: getCanvasBackgroundColor(control), backdrop };
}

/**
 * Calls `ready` once the backdrop's image can be drawn, unless it already
 * can. Returns a function that stops waiting.
 */
export function whenBackdropReady(
  backdrop: EffectiveGlassBackdrop | undefined,
  ready: () => void,
): () => void {
  if (!backdrop || typeof Image === "undefined") return () => undefined;
  const image = getBackdropImage(backdrop.image);
  if (image.complete && image.naturalWidth > 0) return () => undefined;
  image.addEventListener("load", ready, { once: true });
  return () => image.removeEventListener("load", ready);
}

export interface ThumbBackdropSlice extends CoverSlice {
  image: HTMLImageElement;
}

/**
 * Where the backdrop's image falls in the scene (the control's box grown by
 * `pad`), the way CSS would place it with `background-size: cover` on the
 * anchor. Null while there is nothing to draw. Reads layout.
 */
export function readBackdropSlice(
  control: HTMLElement,
  backdrop: EffectiveGlassBackdrop | undefined,
  pad: number,
): ThumbBackdropSlice | null {
  if (!backdrop) return null;
  const image = peekBackdropImage(backdrop.image);
  if (!isBackdropImageReady(image)) return null;
  const anchor =
    backdrop.anchorElement ??
    backdrop.anchor?.current ??
    (control.offsetParent as HTMLElement | null) ??
    control;
  const rect = control.getBoundingClientRect();
  const slice = computeCoverSlice({
    imageWidth: image.naturalWidth,
    imageHeight: image.naturalHeight,
    anchor: anchor.getBoundingClientRect(),
    target: { left: rect.left - pad, top: rect.top - pad },
  });
  return { ...slice, image };
}

/** A string that changes when the slice would be drawn elsewhere, or from another image. */
export function backdropSliceKey(slice: ThumbBackdropSlice | null): string {
  if (!slice) return "";
  const round = (value: number): number => Math.round(value * 100) / 100;
  return `${slice.image.src}@${round(slice.x)},${round(slice.y)},${round(slice.width)},${round(slice.height)}`;
}

/** Fills the scene with the surface: its colour, then its image if there is one. */
export function paintThumbSurface(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  background: string,
  slice: ThumbBackdropSlice | null,
): void {
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  if (slice) ctx.drawImage(slice.image, slice.x, slice.y, slice.width, slice.height);
}

/**
 * Traces a rounded rectangle the way CSS draws `border-radius`: circular
 * arcs, the radius no more than half of either side. A closed path, ready
 * to fill.
 */
export function traceRoundedBox(
  ctx: Pick<CanvasRenderingContext2D, "beginPath" | "moveTo" | "lineTo" | "arc" | "closePath">,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
  ctx.closePath();
}
