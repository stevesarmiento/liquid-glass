/**
 * What the glass-look button, dropdown and dialog share: the glass node
 * that draws a surface as one body of glass, and the stage that keeps it in
 * step with its element, the page behind it, and a press.
 *
 * None of this is React: a press is drawn by writing styles from the shared
 * frame loop, so it never re-renders the component.
 */

import {
  GLASS_SURFACE_PRESS_MOTION,
  createGlassNode,
  createGlassSurfacePressMachine,
  glassSurfacePressRadius,
  glassThumbTint,
  parseCssColor,
  warmGlassSurface,
  type GlassCanvasSource,
  type GlassSurfaceAppearance,
  type GlassSurfaceDraw,
  type GlassSurfaceLook,
  type GlassSurfaceMaterial,
  type GlassSurfacePressFrame,
  type GlassSurfacePressMachine,
  type GlassThumbTint,
  type GlassTint,
  type GlassTintInput,
  type GlassTintName,
  type LensParams,
} from "liquid-glass";

import type { GlassBackdrop } from "./backdrop";
import { glassSourcePad } from "./glassSourcePad";
import { resolveSurfaceLook, type GlassSurfaceLookProp } from "./surfaceLook";
import {
  backdropSliceKey,
  createThumbLensLoop,
  paintThumbSurface,
  placeBox,
  prefersReducedMotion,
  readBackdropSlice,
  readThumbSurface,
  whenBackdropReady,
  type ThumbBackdropSlice,
  type ThumbBox,
  type ThumbSurface,
} from "./thumbLens";

const linear = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** Text at or above this relative luminance counts as light (white is 1, mid grey 0.18). */
const LIGHT_TEXT_FROM = 0.4;

/**
 * Which glass carries text of this CSS colour legibly: dark glass under
 * light text, light glass under dark text. Light glass when the colour
 * cannot be read (a named colour, none at all).
 */
export function appearanceForText(color: string | null | undefined): GlassSurfaceAppearance {
  const parsed = color ? parseCssColor(color) : null;
  if (!parsed) return "light";
  const [r, g, b] = parsed;
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return luminance >= LIGHT_TEXT_FROM ? "dark" : "light";
}

/** The colour of the text an element carries, as computed. "" where styles cannot be read. */
export function readTextColor(element: HTMLElement): string {
  return typeof getComputedStyle === "function" ? getComputedStyle(element).color.trim() : "";
}

export const surfaceGlassClassName = "lgds-surface-glass";

/**
 * The stylesheet of the glass's element. Two classes, to outweigh the
 * engine's `.lg-glass-node { inset: 0 }`: this node is placed by the frame
 * loop, and its drawing reaches past its box (the hairline, the shadow).
 */
export const surfaceGlassGlobalCss = `
  .${surfaceGlassClassName}.lg-glass-node {
    position: absolute;
    inset: auto;
    z-index: 0;
    overflow: visible;
    pointer-events: none;
  }
`;

type TintProp = GlassTintName | GlassTintInput | GlassTint;

/** The scene behind a surface: its element's box and `pad` px around it. */
export interface SurfaceGlassScene {
  /** The element's own size, CSS px. */
  width: number;
  height: number;
  /** Whole px drawn around the element: what the frost and a press reach. */
  pad: number;
  /** Changes whenever the scene would draw something else. */
  version: string;
}

export interface SurfaceGlass {
  /** The element the glass is drawn in. Put it inside the surface's element. */
  readonly element: HTMLSpanElement;
  /** Draws the body at `box` (the element's px) with this corner radius. False where glass cannot be drawn. */
  show(box: ThumbBox, radius: number, surface: GlassSurfaceDraw, scene: SurfaceGlassScene): boolean;
  /** The tint of the element that stands in where glass cannot be drawn, and its class. */
  standIn(tint: TintProp, className?: string): void;
  /** Has the next `show` draw again although nothing it is given changed. */
  invalidate(): void;
  destroy(): void;
}

/** The glass of one surface: a glass node in surface mode, placed every frame it is shown. */
export function createSurfaceGlass(
  drawSource: GlassCanvasSource,
  renderer: "auto" | "canvas" | "webgl" = "auto",
): SurfaceGlass {
  const node = createGlassNode({
    className: surfaceGlassClassName,
    lens: { width: 1, height: 1, radius: 0.5 },
    // Nothing to draw from until the element is measured.
    sourceWidth: 0,
    sourceHeight: 0,
    lensX: 0,
    lensY: 0,
    drawSource,
    sourceVersion: "",
    renderer,
  });

  return {
    element: node.element,
    show(box, radius, surface, scene) {
      placeBox(node.element, box);
      const drawable = scene.width > 0 && scene.height > 0 && box.width > 0 && box.height > 0;
      node.update({
        lens: { width: Math.max(1, box.width), height: Math.max(1, box.height), radius },
        lensX: box.left + scene.pad,
        lensY: box.top + scene.pad,
        sourceWidth: drawable ? scene.width + scene.pad * 2 : 0,
        sourceHeight: drawable ? scene.height + scene.pad * 2 : 0,
        sourceVersion: scene.version,
        surface,
      });
      // Draw in this frame, with the styles written around this call.
      node.flush();
      return node.refracting;
    },
    standIn(tint, className) {
      node.update({ tint, surfaceClassName: className });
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
 * How far a pressed surface can reach past its box at rest, px: its growth
 * and its pull, as the press machine limits them.
 */
export function surfacePressOverhang(): number {
  const { measuredSize, scale, pullLimit, drift } = GLASS_SURFACE_PRESS_MOTION;
  return (measuredSize * (scale - 1)) / 2 + pullLimit * (drift + 0.5) + 3;
}

/**
 * How much scene to draw around a surface: what its frost blurs in from
 * outside, what the library's lens looks up past the rim, and where a press
 * can take it.
 */
export function surfaceGlassPad(
  look: Pick<GlassSurfaceLook, "frost" | "blur" | "scaleX" | "scaleY" | "chroma">,
  pressable: boolean,
): number {
  const frost = 3 * (Math.max(0, look.frost) + Math.max(0, look.blur));
  const lens = glassSourcePad({ scaleX: look.scaleX, scaleY: look.scaleY, chroma: look.chroma });
  const pad = frost + lens + (pressable ? surfacePressOverhang() : 0) + 2;
  return Number.isFinite(pad) ? Math.ceil(pad) : 2;
}

/** The transform that fits content laid out in a `width` × `height` box to the pressed body. "" at rest. */
export function surfaceFaceTransform(
  body: GlassSurfacePressFrame["body"],
  width: number,
  height: number,
): string {
  if (!(width > 0) || !(height > 0)) return "";
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const dx = round(body.x + (body.width - width) / 2);
  const dy = round(body.y + (body.height - height) / 2);
  const sx = round(body.width / width);
  const sy = round(body.height / height);
  if (dx === 0 && dy === 0 && sx === 1 && sy === 1) return "";
  return `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
}

export interface SurfaceStageConfig {
  /** The look, never "classic": a component with that look has no stage. */
  look: Exclude<GlassSurfaceLookProp, "classic"> | undefined;
  /** The component's material when the look names none. */
  material: GlassSurfaceMaterial;
  /** Glass that floats above the content (a menu, a dialog): the deep shadow. */
  floating: boolean;
  /** A CSS colour laid over the face, and how much of it. */
  color: string | null;
  colorAmount: number;
  /** The corner radius at rest, px. */
  radius: number;
  /** The component's `glassLens`: what it says about displacement, chroma, light and blur goes into the look. */
  optics: Partial<LensParams> | undefined;
  /** The component's `glassSurfaceBlur`. */
  surfaceBlur: number | string | undefined;
  /** The component's `glassTint`: over the glass when there is one. */
  tint: TintProp | undefined;
  /** The tint, and the class, of the element that stands in where glass cannot be drawn. */
  standInTint: TintProp;
  standInClassName: string | undefined;
  backdrop: GlassBackdrop | undefined;
  renderer: "auto" | "canvas" | "webgl";
  /**
   * How far past its element's box the glass can be drawn, px, when the
   * component moves it there (a button that grows into a menu). 0 for glass
   * that stays where its element is.
   */
  reach: number;
  /** The page behind the surface, drawn by the component. Without it: the colour and the image found behind it. */
  scene: SurfaceStageScene | undefined;
  /** The surface grows, lights up and is pulled under a press (a button does, a panel does not). */
  presses: boolean;
  /** False: presses are refused, and one in progress is let go (disabled, loading). */
  enabled: boolean;
  /** Pressed from outside (a button's `active`), for as long as it is true. */
  held: boolean;
}

/** A page drawn by the component for its glass to look through. */
export interface SurfaceStageScene {
  /**
   * Draws the page in viewport px: the context's origin is the viewport's
   * top left corner, and `metrics.sourceWidth` × `sourceHeight` its size.
   */
  draw: GlassCanvasSource;
  /** Changes whenever `draw` would draw something else. */
  version: string;
  /** A CSS colour laid over what `draw` drew: a scrim between the page and the glass. */
  dim: string | null;
}

/** A box in the px of the surface's element; its own box is 0, 0, width, height. */
export type SurfaceBody = GlassSurfacePressFrame["body"];

/** Where a component has its glass this frame. */
export interface SurfaceShape {
  body: SurfaceBody;
  radius: number;
  /** How much of the glass there is, 0..1. 1 without it. */
  alpha?: number;
  /** The look this frame, when it is not the element's own (see `SurfaceStage.look`). */
  look?: GlassSurfaceLook | null;
}

/** A component's own motion of its glass, run in the stage's frames. */
export interface SurfaceStageMotion {
  /** Advances by `dt` seconds. True while it still moves. Must not touch the DOM. */
  step(dt: number): boolean;
  /**
   * Where the glass is this frame, given where a press has it (`pressed`,
   * with its corner radius). Null: there. Also the place for the component
   * to write the styles of what moves with the glass.
   */
  shape(pressed: SurfaceBody, radius: number): SurfaceShape | null;
}

export interface SurfaceStageElements {
  /** The surface's element: the box the glass is drawn for, and what the glass is put in. */
  host: HTMLElement;
  /** What lies on the glass (a label): it grows and moves with a press. */
  face?: HTMLElement | null;
  /** The component's own motion of the glass. */
  motion?: SurfaceStageMotion;
}

export interface SurfaceStage {
  /** New props. */
  configure(config: SurfaceStageConfig): void;
  /** A press began (a pointer went down, a key that activates). Nothing when presses are refused. */
  press(): void;
  /** Where the pointer of a press is now, in client px. */
  move(clientX: number, clientY: number): void;
  /** The press ended, however it did. */
  release(): void;
  /** A press from `press` is in progress (not one held from outside). */
  readonly pressed: boolean;
  /** Something changed: run frames until it settles. */
  wake(): void;
  /**
   * The look of this surface at another size, or floating: for a component
   * that draws its glass somewhere its element is not. Null before the
   * surface has been read.
   */
  look(size: { width: number; height: number; floating: boolean }): GlassSurfaceLook | null;
  destroy(): void;
}

const REST: GlassSurfacePressFrame = {
  body: { x: 0, y: 0, width: 0, height: 0 },
  scale: 1,
  light: 0,
  pull: { x: 0, y: 0 },
  lift: 0,
  moving: false,
};

/**
 * Keeps one surface's glass drawn: measures its element, reads what is
 * behind it, steps its press, and draws the body where the press has it.
 */
export function createSurfaceStage(
  elements: SurfaceStageElements,
  initial: SurfaceStageConfig,
): SurfaceStage {
  const { host, face = null, motion } = elements;
  let config = initial;
  const machine: GlassSurfacePressMachine = createGlassSurfacePressMachine({
    reducedMotion: prefersReducedMotion,
  });
  /** Pressed by `press` and not let go, and pressed by `held`: the machine is down while either is. */
  let pointerDown = false;
  let holding = false;

  // Layout, in the host's own px.
  let width = 0;
  let height = 0;
  /** Screen px per layout px: 1 unless an ancestor is scaled. */
  let scale = 1;

  let surface: ThumbSurface = { background: "#ffffff", backdrop: undefined };
  let look: GlassSurfaceLook | null = null;
  let tint: GlassThumbTint | null = null;
  let pad = 2;
  let slice: ThumbBackdropSlice | null = null;
  let stopWaiting: () => void = () => undefined;
  let frame: GlassSurfacePressFrame = REST;
  let appliedFace = "";
  /** The surface moved or changed size while frames were running: the next one measures again. */
  let stale = false;
  /** Which glass carries the surface's text. */
  let appearance: GlassSurfaceAppearance = "light";
  /** Where the host's box is in the viewport, were it not transformed, and the viewport's size. */
  let origin = { left: 0, top: 0 };
  let viewport = { width: 0, height: 0 };

  const drawSource: GlassCanvasSource = (input) => {
    const { ctx, metrics } = input;
    const scene = config.scene;
    if (!scene) {
      paintThumbSurface(ctx, metrics.sourceWidth, metrics.sourceHeight, surface.background, slice);
      return;
    }
    paintThumbSurface(ctx, metrics.sourceWidth, metrics.sourceHeight, surface.background, null);
    ctx.save();
    // The component draws in viewport px; this canvas starts `pad` px up and left of the host.
    ctx.translate(pad - origin.left, pad - origin.top);
    scene.draw({
      ...input,
      metrics: { ...metrics, sourceWidth: viewport.width, sourceHeight: viewport.height },
    });
    if (scene.dim) {
      ctx.fillStyle = scene.dim;
      ctx.fillRect(0, 0, viewport.width, viewport.height);
    }
    ctx.restore();
  };
  let glass = createSurfaceGlass(drawSource, config.renderer);
  host.prepend(glass.element);

  const measure = (): void => {
    width = host.offsetWidth;
    height = host.offsetHeight;
    const rect = host.getBoundingClientRect();
    scale = width > 0 && rect.width > 0 ? rect.width / width : 1;
    // A host scaled about its centre is laid out around the same centre.
    origin = {
      left: Math.round(rect.left + rect.width / 2 - width / 2),
      top: Math.round(rect.top + rect.height / 2 - height / 2),
    };
    viewport =
      typeof window === "undefined"
        ? { width: 0, height: 0 }
        : { width: window.innerWidth, height: window.innerHeight };
    machine.size(width, height);
  };

  const lookFor = (size: { width: number; height: number; floating: boolean }): GlassSurfaceLook | null =>
    resolveSurfaceLook(config.look, {
      width: size.width,
      height: size.height,
      appearance,
      material: config.material,
      floating: size.floating,
      color: config.color,
      colorAmount: config.colorAmount,
      lens: config.optics,
      surfaceBlur: config.surfaceBlur,
    });

  /** Reads what is behind the surface, and with it which look to draw. */
  const sample = (): void => {
    surface = readThumbSurface(host, config.backdrop);
    // A component that draws the page draws its images too.
    if (config.scene) surface = { background: surface.background, backdrop: undefined };
    appearance = appearanceForText(readTextColor(host));
    look = lookFor({ width, height, floating: config.floating });
    tint = config.tint === undefined ? null : glassThumbTint(config.tint);
    pad = (look ? surfaceGlassPad(look, config.presses) : 2) + Math.max(0, Math.ceil(config.reach) || 0);
    glass.standIn(config.standInTint, config.standInClassName);
    stopWaiting();
    stopWaiting = whenBackdropReady(surface.backdrop, () => loop.wake());
  };

  const syncPress = (): void => {
    const down = config.presses && ((config.enabled && pointerDown) || holding);
    if (down && !machine.pressed) machine.press();
    else if (!down && machine.pressed) machine.release();
  };

  const draw = (): void => {
    if (!look) return;
    const resting = frame.body.width <= 0 || frame.body.height <= 0;
    const pressed = resting ? { x: 0, y: 0, width, height } : frame.body;
    const pressedRadius = resting
      ? Math.min(config.radius, width / 2, height / 2)
      : glassSurfacePressRadius(frame, config.radius);
    const shape = motion?.shape(pressed, pressedRadius) ?? null;
    const body = shape?.body ?? pressed;
    const draw: GlassSurfaceDraw = { look: shape?.look ?? look, light: frame.light };
    if (shape?.alpha !== undefined) draw.alpha = shape.alpha;
    if (tint) draw.tint = tint;
    const scene = config.scene
      ? `${config.scene.version}|${config.scene.dim ?? ""}|${origin.left},${origin.top}|${viewport.width}x${viewport.height}`
      : backdropSliceKey(slice);
    glass.show(
      { left: body.x, top: body.y, width: body.width, height: body.height },
      shape?.radius ?? pressedRadius,
      draw,
      { width, height, pad, version: `${surface.background}|${scene}|${width}x${height}|${pad}` },
    );
    if (face) {
      const transform = surfaceFaceTransform(pressed, width, height);
      if (transform !== appliedFace) {
        appliedFace = transform;
        face.style.transform = transform;
      }
    }
  };

  const loop = createThumbLensLoop({
    step(dt) {
      frame = machine.advance(dt);
      const moving = motion?.step(dt) ?? false;
      return frame.moving || moving;
    },
    read(first) {
      if (first || stale) {
        stale = false;
        const before = `${width}x${height}`;
        measure();
        sample();
        // This frame's step came before the measure: where the press has the body is for the old size.
        if (before !== `${width}x${height}`) frame = machine.advance(0);
      }
      // An image behind the surface sits wherever the page has scrolled it to.
      slice = readBackdropSlice(host, surface.backdrop, pad);
    },
    draw,
  });

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    // A frame that wakes measures the surface first.
    observer = new ResizeObserver(() => {
      stale = true;
      loop.wake();
    });
    observer.observe(host);
  }
  // The page moving under the glass (a scroll, a resize) moves what it shows.
  const moved = (): void => {
    if (!surface.backdrop && !config.scene) return;
    stale = true;
    loop.wake();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("scroll", moved, { capture: true, passive: true });
    window.addEventListener("resize", moved, { passive: true });
  }

  // The first paint, before any frame.
  warmGlassSurface();
  holding = config.held;
  measure();
  sample();
  slice = readBackdropSlice(host, surface.backdrop, pad);
  syncPress();
  draw();
  if (machine.pressed) loop.wake();

  return {
    get pressed() {
      return pointerDown;
    },
    configure(next) {
      const previous = config;
      config = next;
      if (previous.renderer !== next.renderer) {
        glass.destroy();
        glass = createSurfaceGlass(drawSource, next.renderer);
        host.prepend(glass.element);
      }
      holding = next.held;
      if (!next.presses || !next.enabled) pointerDown = false;
      syncPress();
      measure();
      sample();
      glass.invalidate();
      draw();
      loop.wake();
    },
    press() {
      if (!config.presses || !config.enabled) return;
      pointerDown = true;
      syncPress();
      loop.wake();
    },
    move(clientX, clientY) {
      if (!pointerDown) return;
      // Where the surface is now: the page may have scrolled since the last measure.
      const rect = host.getBoundingClientRect();
      machine.move({ x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale });
      loop.wake();
    },
    release() {
      if (!pointerDown) return;
      pointerDown = false;
      syncPress();
      loop.wake();
    },
    wake() {
      loop.wake();
    },
    look(size) {
      return look ? lookFor(size) : null;
    },
    destroy() {
      loop.stop();
      observer?.disconnect();
      stopWaiting();
      if (typeof window !== "undefined") {
        window.removeEventListener("scroll", moved, { capture: true });
        window.removeEventListener("resize", moved);
      }
      glass.destroy();
      if (face && appliedFace) face.style.transform = "";
    },
  };
}
