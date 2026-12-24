import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  GLASS_SURFACE_PRESS_MOTION,
  MERGED_ALPHA_DISTANCE_RANGE,
  createGlassMenuMorph,
  createGlassSurfacePressMachine,
  generateMergedDisplacementMap,
  getSharedGlassCompositor,
  getSharedLiquidGlassEngine,
  glassTicker,
  mergedMapKey,
  mixGlassSurfaceLook,
  normalizeLensParams,
  parseCssColor,
  resolveGlassTint,
  type DisplacementMap,
  type GlassCompositorInstance,
  type GlassMenuFrame,
  type GlassMenuMorph,
  type GlassPanelRect,
  type GlassSurfaceLook,
  type GlassSurfacePressFrame,
  type GlassTint,
  type LensParams,
  type MergedLensShape,
  type MergedMapInput,
  type ResolvedLensParams,
  type WebglGlassChrome
} from "liquid-glass";
import {
  createSpring,
  glassMotion,
  isGlassActivationKey,
  useGlassGrab,
  useGlassPress,
  type GlassPress,
  type Spring
} from "liquid-glass/react";

import {
  DropdownRoot,
  GooCanvas,
  Menu,
  MenuItem,
  MenuItemIcon,
  MenuItemLabel,
  TriggerButton,
  TriggerIcon,
  TriggerIconInner
} from "./styles";
import type { GlassDropdownItem, GlassDropdownPlacement, GlassDropdownProps } from "./types";
import { computeCoverSlice, getCanvasBackgroundColor } from "../../../lib/canvas";
import { useGlobalCssOnce } from "../../../lib/globalCss";
import { safeReleasePointerCapture, safeSetPointerCapture } from "../../../lib/pointer";
import {
  createSurfaceStage,
  surfaceFaceTransform,
  surfaceGlassGlobalCss,
  type SurfaceStage,
  type SurfaceStageConfig
} from "../../../lib/surfaceGlass";
import { createThumbLensLoop } from "../../../lib/thumbLens";
import useGlassTheme from "../../../hooks/useGlassTheme";

/**
 * The glass look (see `surfaceLook`): how far a bouncing menu can reach past
 * where it comes to rest, px, and the press of a row, which gives a little
 * and follows the pointer a few px (the reference's "row" press).
 */
const SURFACE_MENU_OVERSHOOT = 16;
const SURFACE_ROW_PRESS_SCALE = 0.98;

// useLayoutEffect warns during a server render; the stage needs the DOM anyway.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const setStyle = (element: HTMLElement, name: "opacity" | "transform" | "filter" | "clipPath", value: string) => {
  if (element.style[name] !== value) element.style[name] = value;
};

/**
 * Writes where the menu's content is, as the glass grows into the menu and
 * back: faded, scaled about the middle of its top edge, blurred, and clipped
 * to the glass. The clip is given in the content's own px, so it is the
 * glass's box taken back through the transform written with it.
 */
function writeMenuContent(menu: HTMLElement, view: GlassMenuFrame, panel: GlassPanelRect, opening: boolean): void {
  const { alpha, blur } = view.content;
  const still =
    Math.abs(view.content.scale - 1) < 0.0005 && Math.abs(view.content.x) < 0.05 && Math.abs(view.content.y) < 0.05;
  const scale = still ? 1 : view.content.scale;
  const x = still ? 0 : view.content.x;
  const y = still ? 0 : view.content.y;
  setStyle(menu, "transform", still ? "" : `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`);
  setStyle(menu, "opacity", alpha >= 0.999 ? "" : String(Math.round(alpha * 1000) / 1000));
  setStyle(menu, "filter", blur > 0 ? `blur(${blur}px)` : "");
  if (view.grown >= 0.998 && opening) {
    setStyle(menu, "clipPath", "");
    return;
  }
  const width = view.body.width / scale;
  const height = view.body.height / scale;
  const left = panel.width / 2 + (view.content.x - x - view.body.width / 2) / scale;
  const top = (view.content.y - y) / scale;
  const px = (value: number): string => `${value.toFixed(2)}px`;
  setStyle(
    menu,
    "clipPath",
    `inset(${px(top)} ${px(panel.width - left - width)} ${px(panel.height - top - height)} ${px(left)} round ${px(view.radius / scale)})`
  );
}

/** The press of one row at a time: it gives a little and follows the pointer a few px. */
function createRowPress() {
  const machine = createGlassSurfacePressMachine({
    scale: SURFACE_ROW_PRESS_SCALE,
    pullLimit: GLASS_SURFACE_PRESS_MOTION.actionLimit,
    reducedMotion: prefersReducedMotion
  });
  let row: HTMLElement | null = null;
  let width = 0;
  let height = 0;
  let left = 0;
  let top = 0;
  let frame: GlassSurfacePressFrame | null = null;
  const loop = createThumbLensLoop({
    step(dt) {
      frame = machine.advance(dt);
      return frame.moving;
    },
    draw() {
      if (!row || !frame) return;
      setStyle(row, "transform", surfaceFaceTransform(frame.body, width, height));
    }
  });
  const leave = () => {
    if (row) setStyle(row, "transform", "");
    row = null;
  };
  return {
    press(element: HTMLElement, clientX: number, clientY: number) {
      if (row !== element) leave();
      row = element;
      const rect = element.getBoundingClientRect();
      width = element.offsetWidth;
      height = element.offsetHeight;
      left = rect.left;
      top = rect.top;
      machine.size(width, height);
      machine.press();
      machine.move({ x: clientX - left, y: clientY - top });
      loop.wake();
    },
    move(clientX: number, clientY: number) {
      if (!machine.pressed) return;
      machine.move({ x: clientX - left, y: clientY - top });
      loop.wake();
    },
    release() {
      if (!machine.pressed) return;
      machine.release();
      loop.wake();
    },
    destroy() {
      loop.stop();
      leave();
    }
  };
}

/**
 * Region margin around the final trigger+menu bounds, in px. Equal to the
 * merged map's signed-distance band so the shader's drop shadow (whose
 * offset + blur are capped to this band, see chromeForTint) never clips at
 * the region edge, and so the goo neck has room to bulge.
 */
const REGION_MARGIN = MERGED_ALPHA_DISTANCE_RANGE;
/** Open-menu corner radius the menu lens settles into. */
const MENU_RADIUS = 18;
/** Default open menu inset from the trigger's top edge. */
const MENU_INSET = 0;
/** Collapsed menu-lens size as a fraction of the trigger diameter. */
const COLLAPSED_LENS_FRACTION = 0.6;
/**
 * Motion tuning lives in liquid-glass's motion constants (glassMotion):
 *
 * - The open/close morph: an underdamped open spring (the menu pops out of
 *   the trigger like liquid), a critically damped close, the item reveal
 *   point and the overshoot clamp.
 * - The trigger's press: the BUTTON_* set, the very numbers GlassButton
 *   uses, so the trigger has full interaction parity with a standalone glass
 *   button. The trigger cannot mount a GlassButton (its glass face IS lens
 *   L0 of the merged goo canvas — that would be double glass), so the same
 *   material APIs are wired straight into the goo's draw inputs instead.
 * - Press illumination, expressed in the glass itself (shader chrome — NEVER
 *   a DOM overlay, which would stay a rigid circle while the goo deforms): a
 *   uniform brightness lift across the blob. `pressHighlight` picks the
 *   intensity, not the mechanism. (Uniform only: the old pointer-anchored
 *   light was removed — a cursor-following glow reads as a hover effect, and
 *   press is the only state cue.)
 * - Press growth, expressed in the merged map: lens L0 grows uniformly along
 *   the press tween (the canvas-painted face must not DOM-scale), and the
 *   icon span scales with it.
 * - Grab-the-material on the OPEN menu and on the TRIGGER: press-and-drag
 *   does not move either, it elastically deforms the actual lens. The
 *   rubberbanded deflection from useGlassGrab feeds the merged-map inputs
 *   per frame — the lens shifts toward the pull and grows along the pulled
 *   axes, so the goo neck reacts physically — and the content on the glass
 *   (menu items, trigger icon) gets a lighter parallax translate.
 */
const {
  BUTTON_PRESS_GLOW_BOOST,
  BUTTON_PRESS_HOLD_MS,
  BUTTON_PRESS_MAX_GLOW,
  BUTTON_PRESS_MAX_SATURATION,
  BUTTON_PRESS_OPTICS_SCALE,
  BUTTON_PRESS_SATURATION_BOOST,
  BUTTON_PRESS_TWEEN_IN_MS,
  BUTTON_PRESS_TWEEN_OUT_MS,
  DROPDOWN_CLOSE_HIDE_MS,
  DROPDOWN_CLOSE_SPRING,
  DROPDOWN_ITEM_REVEAL_PROGRESS,
  DROPDOWN_MAX_LENS_PROGRESS,
  DROPDOWN_MENU_GRAB_CENTER_FACTOR,
  DROPDOWN_MENU_GRAB_CONTENT_FACTOR,
  DROPDOWN_MENU_GRAB_ENGAGE_PX,
  DROPDOWN_MENU_GRAB_MAX_PX,
  DROPDOWN_MENU_GRAB_SIZE_FACTOR,
  DROPDOWN_OPEN_SETTLE_EPSILON,
  DROPDOWN_OPEN_SPRING,
  DROPDOWN_PRESS_BRIGHTNESS,
  DROPDOWN_PRESS_FACE_SCALE,
  DROPDOWN_PRESS_ICON_SCALE,
  DROPDOWN_PRESS_SQUISH_X,
  DROPDOWN_PRESS_SQUISH_Y,
  DROPDOWN_TRIGGER_GRAB_CENTER_FACTOR,
  DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR,
  DROPDOWN_TRIGGER_GRAB_MAX_PX,
  DROPDOWN_TRIGGER_GRAB_SIZE_FACTOR
} = glassMotion;

/**
 * Resting optics for the merged map. Tuned for the dropdown's scale: a
 * shallow dome and gentle displacement so menu text behind the goo stays
 * readable while the rim still reads as glass. mapSize 192 keeps per-frame
 * regeneration sub-millisecond during the morph.
 */
export const DEFAULT_DROPDOWN_OPTICS: Partial<LensParams> = {
  depth: 14,
  dome: 40,
  scaleX: 14,
  scaleY: 12,
  chroma: 0.5,
  glow: 0.5,
  edge: 0.6,
  blur: 1.2,
  mapSize: 192
};

/**
 * Local copy of the controller's chromeForTint mapping (controller.ts):
 * fill from `background`, 1px border band from `border`, rim highlight from
 * `highlight` (alpha = strength, floored so presets keep a subtle top rim),
 * interior glow from the highlight gradient fields, saturation, and the CSS
 * reference shadow (0 18px 48px) scaled uniformly so |offset| + blur fits the
 * map's ±MERGED_ALPHA_DISTANCE_RANGE alpha band exactly.
 */
const MIN_RIM_STRENGTH = 0.18;
const CSS_SHADOW_OFFSET_Y = 18;
const CSS_SHADOW_BLUR = 48;
const MERGED_SHADOW_SCALE = MERGED_ALPHA_DISTANCE_RANGE / (CSS_SHADOW_OFFSET_Y + CSS_SHADOW_BLUR);

function chromeForTint(tint: GlassTint): WebglGlassChrome {
  const highlight = parseCssColor(tint.highlight);
  const shadow = parseCssColor(tint.shadow);
  return {
    tint: parseCssColor(tint.background) ?? [0, 0, 0, 0],
    border: parseCssColor(tint.border) ?? [0, 0, 0, 0],
    // Match the CSS chrome's `border: 1px solid` (GlassButton, single-lens
    // draggable). The shader AA softens both edges of the band, so anything
    // wider reads visibly fatter than the CSS border.
    borderWidth: 1,
    highlight: highlight ? [highlight[0], highlight[1], highlight[2]] : [1, 1, 1],
    highlightStrength: Math.max(highlight ? highlight[3] : 0, MIN_RIM_STRENGTH),
    lightDir: rotateDir(lightDirFromHighlight(tint.highlightX, tint.highlightY), tint.highlightRotation),
    highlightSpread: tint.highlightSpread,
    highlightCore: tint.highlightCore,
    highlightAniso: [tint.highlightWidth, tint.highlightHeight],
    glowColor: highlight ?? [1, 1, 1, 0],
    glowAnchor: [tint.highlightX, tint.highlightY],
    glowRadii: [tint.highlightWidth, tint.highlightHeight],
    glowRotation: (tint.highlightRotation * Math.PI) / 180,
    saturation: tint.saturation,
    shadowColor: shadow ?? [0, 0, 0, 0],
    shadowOffset: [0, CSS_SHADOW_OFFSET_Y * MERGED_SHADOW_SCALE],
    shadowBlur: CSS_SHADOW_BLUR * MERGED_SHADOW_SCALE
  };
}

function lightDirFromHighlight(highlightX: number, highlightY: number): [number, number] {
  const dx = highlightX - 0.5;
  const dy = highlightY - 0.5;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 0.05) return [0, -1];
  return [dx / length, dy / length];
}

function rotateDir(dir: [number, number], degrees: number): [number, number] {
  if (!Number.isFinite(degrees) || degrees === 0) return dir;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [dir[0] * cos - dir[1] * sin, dir[0] * sin + dir[1] * cos];
}

/** Backdrop images are cached per URL so N dropdowns share one decode. */
const backdropImageCache = new Map<string, HTMLImageElement>();

const getBackdropImage = (url: string): HTMLImageElement => {
  let image = backdropImageCache.get(url);
  if (!image) {
    image = new Image();
    image.decoding = "async";
    image.src = url;
    backdropImageCache.set(url, image);
  }
  return image;
};

const isBackdropImageReady = (image: HTMLImageElement | undefined): image is HTMLImageElement =>
  Boolean(image && image.complete && image.naturalWidth > 0);

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Final-layout geometry, all in px. Region coords are root-local. */
interface DropdownLayout {
  region: { left: number; top: number; width: number; height: number };
  /** Trigger circle center, in region px. */
  trigger: { cx: number; cy: number };
  /** Open menu rect (root-local left/top) + its center in region px. */
  menu: { left: number; top: number; width: number; height: number; cx: number; cy: number };
}

function computeLayout(
  triggerSize: number,
  menuWidth: number,
  menuHeight: number,
  inset: number,
  placement: GlassDropdownPlacement
): DropdownLayout {
  const menuLeft =
    placement === "bottom"
      ? (triggerSize - menuWidth) / 2
      : placement === "bottom-end"
        ? triggerSize - menuWidth
        : 0;
  const menuTop = inset;
  const left = Math.min(0, menuLeft) - REGION_MARGIN;
  const top = -REGION_MARGIN;
  const right = Math.max(triggerSize, menuLeft + menuWidth) + REGION_MARGIN;
  const bottom = menuTop + menuHeight + REGION_MARGIN;

  return {
    region: { left, top, width: right - left, height: bottom - top },
    trigger: { cx: triggerSize / 2 - left, cy: triggerSize / 2 - top },
    menu: {
      left: menuLeft,
      top: menuTop,
      width: menuWidth,
      height: menuHeight,
      cx: menuLeft + menuWidth / 2 - left,
      cy: menuTop + menuHeight / 2 - top
    }
  };
}

/**
 * The morph: L0 is the trigger circle (constant), L1 is the menu lens
 * animated by open progress p. At p=0 the menu lens sits fully inside the
 * trigger circle, where the merged generator's overlap-aware blend
 * attenuation collapses the smooth-min to a clean union — the blob IS the
 * circle. As p grows the lens drops into the open menu rect, which overlaps
 * the trigger so the settled menu visually absorbs/replaces the button
 * instead of leaving a separate trigger bubble above it.
 *
 * `pressProgress` squishes L0 in the map itself (height −2.5%, width +1% at
 * full press, radius pinned to the squashed height so the lens stays a
 * capsule): the actual glass deforms under the finger, not a DOM transform.
 *
 * `grabDx`/`grabDy` (the rubberbanded grab deflection) deform L1 the same
 * way: its center shifts toward the pull and it grows along the pulled axes,
 * so dragging the open menu stretches the actual lens — and the goo neck —
 * instead of moving the panel.
 *
 * `triggerGrabDx`/`triggerGrabDy` apply the identical treatment to L0: a
 * press-and-drag on the trigger stretches the trigger glass itself (radius
 * pinned to the deformed shape so it stays a capsule).
 */
function lensesAt(
  p: number,
  layout: DropdownLayout,
  triggerSize: number,
  pressProgress: number,
  grabDx: number,
  grabDy: number,
  triggerGrabDx: number,
  triggerGrabDy: number
): MergedLensShape[] {
  const collapsed = triggerSize * COLLAPSED_LENS_FRACTION;
  // Uniform press growth (GlassButton's press scale-up) along the tween;
  // DROPDOWN_PRESS_FACE_SCALE > 1 makes (1 - (1 - s) * p) an expansion.
  const pressedSize = triggerSize * (1 - (1 - DROPDOWN_PRESS_FACE_SCALE) * pressProgress);
  const squishedHeight = pressedSize * (1 - DROPDOWN_PRESS_SQUISH_Y * pressProgress);
  const triggerWidth =
    pressedSize * (1 + DROPDOWN_PRESS_SQUISH_X * pressProgress) +
    Math.abs(triggerGrabDx) * DROPDOWN_TRIGGER_GRAB_SIZE_FACTOR;
  const triggerHeight = squishedHeight + Math.abs(triggerGrabDy) * DROPDOWN_TRIGGER_GRAB_SIZE_FACTOR;
  return [
    {
      x: layout.trigger.cx + triggerGrabDx * DROPDOWN_TRIGGER_GRAB_CENTER_FACTOR,
      y: layout.trigger.cy + triggerGrabDy * DROPDOWN_TRIGGER_GRAB_CENTER_FACTOR,
      width: triggerWidth,
      height: triggerHeight,
      radius: Math.min(triggerWidth, triggerHeight) / 2
    },
    {
      x: lerp(layout.trigger.cx, layout.menu.cx, p) + grabDx * DROPDOWN_MENU_GRAB_CENTER_FACTOR,
      y: lerp(layout.trigger.cy, layout.menu.cy, p) + grabDy * DROPDOWN_MENU_GRAB_CENTER_FACTOR,
      width: Math.max(
        1,
        lerp(collapsed, layout.menu.width, p) + Math.abs(grabDx) * DROPDOWN_MENU_GRAB_SIZE_FACTOR
      ),
      height: Math.max(
        1,
        lerp(collapsed, layout.menu.height, p) + Math.abs(grabDy) * DROPDOWN_MENU_GRAB_SIZE_FACTOR
      ),
      radius: Math.max(0, lerp(triggerSize / 2, MENU_RADIUS, p))
    }
  ];
}

const DefaultTriggerIcon = () => (
  <svg aria-hidden="true" fill="currentColor" height="20" viewBox="0 0 20 20" width="20">
    <circle cx="4.25" cy="10" r="1.75" />
    <circle cx="10" cy="10" r="1.75" />
    <circle cx="15.75" cy="10" r="1.75" />
  </svg>
);

/** Per-instance imperative goo machinery — never touches React state. */
interface GooState {
  /** Shared-compositor registration for the goo canvas. */
  renderer: GlassCompositorInstance | null;
  scene: HTMLCanvasElement | null;
  sceneKey: string;
  sceneScale: number;
  spring: Spring;
  /** Leaves the shared frame loop; null while the morph is not running. */
  leaveLoop: (() => void) | null;
  itemsShown: boolean;
  mapKey: string | null;
  map: DisplacementMap | null;
  /** Rubberbanded grab deflection (px), fed by useGlassGrab's onDeflection. */
  grabDx: number;
  grabDy: number;
  /** Trigger grab deflection (px) — deforms lens L0 the way grabDx/Dy deform L1. */
  triggerGrabDx: number;
  triggerGrabDy: number;
  /** Last pointer position in region px (null until the pointer visits). */
}

/** Everything drawFrame needs, refreshed every render (latest-ref pattern). */
interface DrawInput {
  layout: DropdownLayout | null;
  optics: ResolvedLensParams;
  /** Chrome derived from the resting tint. */
  restingChrome: WebglGlassChrome;
  blend: number;
  triggerSize: number;
  /** Tweened 0..1 press progress from useGlassPress. */
  pressProgress: number;
  /** Latest progress-closing boostLens from useGlassPress. */
  boostLens: GlassPress["boostLens"];
  backdropUrl: string | undefined;
  anchor: RefObject<HTMLElement | null> | undefined;
  engineMode: NonNullable<GlassDropdownProps["engineMode"]>;
  pressHighlight: NonNullable<GlassDropdownProps["pressHighlight"]>;
}

const GlassDropdown = ({
  blend = 36,
  className,
  defaultOpen = false,
  engineMode = "auto",
  gap = MENU_INSET,
  glassBackdrop,
  glassLens,
  glassTint,
  icon,
  items,
  label = "Open menu",
  materialDeformation = true,
  menuWidth = 224,
  onOpenChange,
  onSelect,
  open,
  placement = "bottom-start",
  pressHighlight = "natural",
  surfaceLook,
  triggerSize = 48
}: GlassDropdownProps) => {
  useGlobalCssOnce("lgds-surface-glass", surfaceGlassGlobalCss);
  const theme = useGlassTheme();
  // The glass look draws one body of glass in place of the goo, on the
  // surface stage (see the "glass look" block below); everything about the
  // goo is then inert, as it is when the goo cannot run.
  const surfaceLooks = surfaceLook !== "classic";
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusRef = useRef<"first" | "last" | null>(null);

  const isControlled = open !== undefined;
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = isControlled ? open : internalOpen;

  const [menuHeight, setMenuHeight] = useState(0);
  // True after the open transition starts; flips back after the close
  // animation so the fading items stay visible while the goo is reabsorbed.
  const [menuVisible, setMenuVisible] = useState(isOpen);
  // WebGL2 missing (or context lost): plain CSS-animated panel, no goo.
  const [gooUnavailable, setGooUnavailable] = useState(false);
  // Bumped when the renderer mounts / backdrop finishes decoding, so the
  // static-draw effect repaints without remounting anything.
  const [gooVersion, setGooVersion] = useState(0);

  const wantsGoo = Boolean(glassBackdrop) && !surfaceLooks;
  const gooActive = wantsGoo && !gooUnavailable;

  const resolvedTint = useMemo(() => resolveGlassTint(glassTint ?? "frost"), [glassTint]);
  // No hover treatment by design (matches GlassButton): the glass rests
  // until pressed.
  const restingChrome = useMemo(() => chromeForTint(resolvedTint), [resolvedTint]);
  const optics = useMemo(
    () => normalizeLensParams({ ...DEFAULT_DROPDOWN_OPTICS, ...glassLens }),
    [glassLens]
  );
  const layout = useMemo(
    () =>
      menuHeight > 0 ? computeLayout(triggerSize, menuWidth, menuHeight, gap, placement) : null,
    [gap, menuHeight, menuWidth, placement, triggerSize]
  );

  // Press machinery from the material layer: pointer/keyboard parity,
  // pointer-capture safety, the post-release hold, and the rAF press tween.
  // The spreadable handlers compose with the trigger's menu semantics — menu
  // intent stays in onClick/onKeyDown, the press handlers only excite the
  // material — so both pointer and keyboard activation get press visuals.
  const press = useGlassPress<HTMLButtonElement>({
    holdMs: BUTTON_PRESS_HOLD_MS,
    tweenInMs: BUTTON_PRESS_TWEEN_IN_MS,
    tweenOutMs: BUTTON_PRESS_TWEEN_OUT_MS
  });
  const pressProgress = press.progress;

  const gooRef = useRef<GooState | null>(null);
  if (gooRef.current === null) {
    gooRef.current = {
      renderer: null,
      scene: null,
      sceneKey: "",
      sceneScale: 1,
      spring: createSpring(isOpen ? DROPDOWN_CLOSE_SPRING : DROPDOWN_OPEN_SPRING),
      leaveLoop: null,
      itemsShown: false,
      mapKey: null,
      map: null,
      grabDx: 0,
      grabDy: 0,
      triggerGrabDx: 0,
      triggerGrabDy: 0,
    };
    gooRef.current.spring.position = isOpen ? 1 : 0;
    gooRef.current.spring.target = isOpen ? 1 : 0;
  }

  const drawInputRef = useRef<DrawInput>(null as unknown as DrawInput);
  drawInputRef.current = {
    layout,
    optics,
    restingChrome,
    blend,
    triggerSize,
    pressProgress,
    boostLens: press.boostLens,
    backdropUrl: glassBackdrop?.image,
    anchor: glassBackdrop?.anchor,
    engineMode,
    pressHighlight
  };

  /** Re-slices the backdrop into the scratch scene canvas (cover-aligned). */
  const refreshScene = useCallback(() => {
    const goo = gooRef.current!;
    const root = rootRef.current;
    const input = drawInputRef.current;
    if (!root || !input.layout || !input.backdropUrl) return;

    if (!goo.scene) goo.scene = document.createElement("canvas");
    const region = input.layout.region;
    const scale = clamp(
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
      1,
      2
    );
    goo.sceneScale = scale;
    goo.scene.width = Math.max(1, Math.round(region.width * scale));
    goo.scene.height = Math.max(1, Math.round(region.height * scale));
    const ctx = goo.scene.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const rootRect = root.getBoundingClientRect();
    const regionRect = { left: rootRect.left + region.left, top: rootRect.top + region.top };

    ctx.fillStyle = getCanvasBackgroundColor(root.parentElement);
    ctx.fillRect(0, 0, region.width, region.height);

    const image = backdropImageCache.get(input.backdropUrl);
    let imageKey = "pending";
    if (isBackdropImageReady(image)) {
      const anchorElement =
        input.anchor?.current ?? (root.offsetParent as HTMLElement | null) ?? root;
      const slice = computeCoverSlice({
        imageWidth: image.naturalWidth,
        imageHeight: image.naturalHeight,
        anchor: anchorElement.getBoundingClientRect(),
        target: regionRect
      });
      ctx.drawImage(image, slice.x, slice.y, slice.width, slice.height);
      imageKey = `${image.naturalWidth}x${image.naturalHeight}`;
    }

    goo.sceneKey = [
      input.backdropUrl,
      imageKey,
      Math.round(regionRect.left),
      Math.round(regionRect.top),
      Math.round(region.width),
      Math.round(region.height),
      scale
    ].join("|");
  }, []);

  /** One merged-map + WebGL pass at the spring's current progress. */
  const drawFrame = useCallback(() => {
    const goo = gooRef.current!;
    const input = drawInputRef.current;
    if (!goo.renderer || !goo.scene || !input.layout) return;

    const p = clamp(goo.spring.position, 0, DROPDOWN_MAX_LENS_PROGRESS);
    const pressP = clamp(input.pressProgress, 0, 1);
    const layoutNow = input.layout;
    const lenses = lensesAt(
      p,
      layoutNow,
      input.triggerSize,
      pressP,
      goo.grabDx,
      goo.grabDy,
      goo.triggerGrabDx,
      goo.triggerGrabDy
    );
    // Pressing boosts the goo's SHARED optics along the press tween — the
    // whole connected blob breathes, which is correct: it is one piece of
    // glass. The boosted glow and squished L0 are map inputs, so press-tween
    // frames regenerate the merged map (the same bounded burst GlassButton
    // pays); settled frames stay fully cached.
    const lensParams: LensParams =
      pressP > 0
        ? input.boostLens(input.optics, {
            scale: BUTTON_PRESS_OPTICS_SCALE,
            glow: BUTTON_PRESS_GLOW_BOOST,
            maxGlow: BUTTON_PRESS_MAX_GLOW
          })
        : input.optics;
    const mergedInput: MergedMapInput = {
      regionWidth: layoutNow.region.width,
      regionHeight: layoutNow.region.height,
      blend: input.blend,
      lens: lensParams,
      lenses
    };
    // mergedMapKey quantizes lens offsets to 1px, so the map regenerates per
    // morph frame (wasm/ts are sub-ms at mapSize 192) and is fully cached
    // while settled at p=0 / p=1.
    const key = mergedMapKey(mergedInput);
    if (key !== goo.mapKey || !goo.map) {
      const engine = getSharedLiquidGlassEngine({ mode: input.engineMode });
      goo.map = engine.generateMergedDisplacementMap
        ? engine.generateMergedDisplacementMap(mergedInput)
        : generateMergedDisplacementMap(mergedInput);
      goo.mapKey = key;
    }

    // Chrome is render-pass uniforms only (never in the map key): the press
    // saturation surge rides the same tween as the optics boost and bloom.
    let chrome = input.restingChrome;
    if (pressP > 0) {
      chrome = {
        ...chrome,
        saturation: Math.min(
          BUTTON_PRESS_MAX_SATURATION,
          (chrome.saturation ?? 1) * (1 + BUTTON_PRESS_SATURATION_BOOST * pressP)
        ),
        // Press illumination in the glass itself: the whole blob brightens
        // uniformly ("the light turns on"), clipped by the blob SDF so it
        // morphs with the deformed trigger — unlike a DOM overlay.
        // pressHighlight only changes the grade: additive = the hot,
        // bloom-like value; natural = the subtler material response.
        // Deliberately NO pointer-anchored light: a cursor-following glow
        // reads as a hover effect, and press is the only state cue.
        innerBrightness: DROPDOWN_PRESS_BRIGHTNESS[input.pressHighlight] * pressP
      };
    }

    goo.renderer.update({
      scene: goo.scene,
      sceneKey: goo.sceneKey,
      map: goo.map,
      lens: lensParams,
      geometry: {
        left: 0,
        top: 0,
        width: layoutNow.region.width,
        height: layoutNow.region.height,
        radius: 0
      },
      sceneWidth: layoutNow.region.width,
      sceneHeight: layoutNow.region.height,
      fit: "fill",
      pixelRatio: goo.sceneScale,
      maskMode: "map",
      chrome,
      lensRects: lenses.map((lens) => ({
        x: lens.x,
        y: lens.y,
        halfW: lens.width / 2,
        halfH: lens.height / 2
      })),
      alphaDistRange: MERGED_ALPHA_DISTANCE_RANGE
    });
  }, []);

  const stopLoop = useCallback(() => {
    const goo = gooRef.current!;
    goo.leaveLoop?.();
    goo.leaveLoop = null;
  }, []);

  // Open-morph animation on the shared frame loop: the spring advances in the
  // motion pass, one draw follows in the draw pass; it leaves the loop once
  // the spring settles. (The hover chrome cross-fade was removed by design —
  // press is the only state cue, matching GlassButton.)
  const startLoop = useCallback(() => {
    const goo = gooRef.current!;
    goo.leaveLoop ??= glassTicker.add({
      motion(tick) {
        goo.spring.step(tick.delta);
      },
      draw() {
        if (
          !goo.itemsShown &&
          goo.spring.target === 1 &&
          goo.spring.position >= DROPDOWN_ITEM_REVEAL_PROGRESS
        ) {
          goo.itemsShown = true;
          menuRef.current?.setAttribute("data-open", "true");
        }
        if (goo.spring.isSettled(DROPDOWN_OPEN_SETTLE_EPSILON)) {
          goo.spring.position = goo.spring.target;
          goo.spring.velocity = 0;
          stopLoop();
        }
        drawFrame();
      }
    });
  }, [drawFrame, stopLoop]);

  // Grab-the-material on the open menu. The transform pipeline is off
  // (applyTransform: false): the spring-tracked deflection is a DRAW INPUT —
  // it deforms lens L1 in the merged map (center + size, see lensesAt) and
  // gives the menu content a lighter parallax translate. onDeflection runs
  // once per frame in the shared loop's draw pass, so calling drawFrame here IS the
  // frame request; deflection changes the lens geometry, so the map
  // regenerates per grab frame (the same bounded cost as the open morph) and
  // is fully cached again once the release bounce settles and the final
  // (0, 0) lands.
  const menuGrab = useGlassGrab(menuRef, {
    applyTransform: false,
    // The glass look has no lens to deform: its rows are pressed instead.
    enabled: materialDeformation && !surfaceLooks,
    maxPx: DROPDOWN_MENU_GRAB_MAX_PX,
    onDeflection: (dx, dy) => {
      const goo = gooRef.current!;
      goo.grabDx = dx;
      goo.grabDy = dy;
      if (!gooActive) return;
      const menu = menuRef.current;
      if (menu) {
        // Inline transform is safe here: the goo path never styles the menu's
        // transform (the CSS open/close transform exists only in fallback
        // mode, where this branch is not reached). Cleared by the settle /
        // cancel (0, 0).
        menu.style.transform =
          dx === 0 && dy === 0
            ? ""
            : `translate(${dx * DROPDOWN_MENU_GRAB_CONTENT_FACTOR}px, ${dy * DROPDOWN_MENU_GRAB_CONTENT_FACTOR}px)`;
      }
      drawFrame();
    }
  });

  // Grab-the-material on the trigger — same GlassButton elasticity, expressed
  // in the goo. Unlike the menu, the trigger CAN use the hook's pointer-
  // capture handlers (it is a single button; capture cannot retarget a click
  // away from anything), so the gesture wiring is the simple spreadable kind,
  // composed into the trigger's pointer handlers alongside the press
  // machinery — exactly how GlassButton layers press + grab. The deflection
  // is a draw input (deforms L0 in the merged map); the icon gets a lighter
  // parallax on its own inner span, whose transform this hook never shares
  // with the press scale (that lives on TriggerIcon — they compose by
  // nesting, the same two-writer rule as GlassButton's GrabLayer/Lens).
  const triggerIconParallaxRef = useRef<HTMLSpanElement>(null);
  const triggerGrab = useGlassGrab(triggerRef, {
    applyTransform: false,
    enabled: materialDeformation && gooActive,
    maxPx: DROPDOWN_TRIGGER_GRAB_MAX_PX,
    onDeflection: (dx, dy) => {
      const goo = gooRef.current!;
      goo.triggerGrabDx = dx;
      goo.triggerGrabDy = dy;
      const parallax = triggerIconParallaxRef.current;
      if (parallax) {
        parallax.style.transform =
          dx === 0 && dy === 0
            ? ""
            : `translate(${dx * DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR}px, ${dy * DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR}px)`;
      }
      if (gooActive) drawFrame();
    }
  });

  /**
   * Menu grab gesture. Tracked at the document level instead of with pointer
   * capture: capturing on the menu would retarget the release away from the
   * item under the pointer and break plain item clicks. A press only becomes
   * a grab after >DROPDOWN_MENU_GRAB_ENGAGE_PX of travel, so taps stay pure clicks;
   * once engaged, the release must not select whatever item it lands on —
   * the click that follows pointerup is suppressed.
   */
  const menuGrabGestureRef = useRef<{
    pointerId: number | null;
    originX: number;
    originY: number;
    engaged: boolean;
  } | null>(null);
  const suppressItemClickRef = useRef(false);
  const detachMenuGrabListenersRef = useRef<(() => void) | null>(null);

  const endMenuGrabGesture = useCallback(
    (releaseDeformation: boolean) => {
      detachMenuGrabListenersRef.current?.();
      detachMenuGrabListenersRef.current = null;
      menuGrabGestureRef.current = null;
      // release() bounces back through the underdamped spring; cancel() snaps
      // (close/unmount — the morph owns the lens again). Both no-op when the
      // deformation never engaged.
      if (releaseDeformation) menuGrab.release();
      else menuGrab.cancel();
    },
    [menuGrab]
  );

  const handleMenuPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isOpen || event.button > 0 || menuGrabGestureRef.current !== null) return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;

    const gesture = {
      pointerId: typeof event.pointerId === "number" ? event.pointerId : null,
      originX: event.clientX,
      originY: event.clientY,
      engaged: false
    };
    menuGrabGestureRef.current = gesture;
    // The glass look: the row under the pointer gives, and follows it a little.
    const rowPress = surfaceLooks && materialDeformation ? rowPressRef.current : null;
    const row =
      rowPress && event.target instanceof Element
        ? event.target.closest<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
        : null;
    if (row) rowPress?.press(row, event.clientX, event.clientY);

    const samePointer = (e: PointerEvent) =>
      gesture.pointerId === null ||
      typeof e.pointerId !== "number" ||
      e.pointerId === gesture.pointerId;
    const handleMove = (e: PointerEvent) => {
      if (!samePointer(e) || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      rowPress?.move(e.clientX, e.clientY);
      if (!gesture.engaged) {
        const travel = Math.hypot(e.clientX - gesture.originX, e.clientY - gesture.originY);
        if (travel <= DROPDOWN_MENU_GRAB_ENGAGE_PX) return;
        gesture.engaged = true;
        // A drag is not a tap, regardless of whether the deformation itself
        // runs (reduced motion latches it inert).
        suppressItemClickRef.current = true;
        menuGrab.grab(gesture.originX, gesture.originY);
      }
      menuGrab.pull(e.clientX, e.clientY);
    };
    const handleEnd = (e: PointerEvent) => {
      if (!samePointer(e)) return;
      rowPress?.release();
      endMenuGrabGesture(true);
      // The suppression flag is consumed by the click that immediately
      // follows pointerup; clear it on the next task in case the release
      // landed off any item and no click fires.
      window.setTimeout(() => {
        suppressItemClickRef.current = false;
      }, 0);
    };
    document.addEventListener("pointermove", handleMove);
    document.addEventListener("pointerup", handleEnd);
    document.addEventListener("pointercancel", handleEnd);
    detachMenuGrabListenersRef.current = () => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", handleEnd);
      document.removeEventListener("pointercancel", handleEnd);
    };
  };

  // Closing (or unmounting) mid-grab drops the gesture and snaps the
  // deformation: the close morph owns the lens from here. The cancel emits a
  // final (0, 0), which also clears the content parallax transform.
  useEffect(() => {
    if (!isOpen) endMenuGrabGesture(false);
  }, [endMenuGrabGesture, isOpen]);

  useEffect(() => () => endMenuGrabGesture(false), [endMenuGrabGesture]);

  // Renderer lifecycle: a registration on the page's shared glass compositor
  // (one WebGL2 context for ALL glass, instead of a dropdown-owned context).
  // WebGL2 unavailable (e.g. jsdom, old browsers) or a permanent compositor
  // failure downgrades to the CSS fallback. Transient context losses are
  // handled inside the compositor: the canvas keeps its last blitted pixels
  // and is re-rendered automatically on restore. The canvas only mounts once
  // the menu is measured (`hasLayout`), so that flip is a dependency.
  const hasLayout = layout !== null;
  useEffect(() => {
    if (!wantsGoo || !hasLayout) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const compositor = getSharedGlassCompositor();
    const instance = compositor?.register({
      canvas,
      onFallback: () => setGooUnavailable(true)
    });
    if (!instance) {
      setGooUnavailable(true);
      return undefined;
    }
    gooRef.current!.renderer = instance;
    setGooVersion((version) => version + 1);

    return () => {
      stopLoop();
      gooRef.current!.renderer = null;
      instance.destroy();
    };
  }, [hasLayout, stopLoop, wantsGoo]);

  // Backdrop decode → repaint (same module-level cache pattern as GlassButton).
  const backdropUrl = glassBackdrop?.image;
  useEffect(() => {
    if (!backdropUrl || typeof window === "undefined") return undefined;
    const image = getBackdropImage(backdropUrl);
    if (image.complete && image.naturalWidth > 0) return undefined;
    const handleLoad = () => setGooVersion((version) => version + 1);
    image.addEventListener("load", handleLoad);
    return () => image.removeEventListener("load", handleLoad);
  }, [backdropUrl]);

  // Menu measurement: the menu DOM always exists (hidden while closed) so the
  // final layout — and with it the CONSTANT region size — is known up front.
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return undefined;
    const measure = () => setMenuHeight(menu.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(menu);
    return () => observer.disconnect();
  }, []);

  // Static repaint whenever the inputs of the settled frame change (mount,
  // tint/optics/layout/backdrop props, renderer (re)init, backdrop decode).
  useEffect(() => {
    if (!gooActive || !layout) return;
    refreshScene();
    drawFrame();
  }, [
    backdropUrl,
    blend,
    drawFrame,
    gooActive,
    gooVersion,
    layout,
    optics,
    refreshScene,
    restingChrome
  ]);

  // Press-driven repaints: the tweened progress rides drawInputRef like
  // blend/layout do; this effect only requests frames. The press boost is a
  // map input (regen burst bounded by the tween — see drawFrame); the scene
  // slice is untouched, so no refreshScene here.
  useEffect(() => {
    if (!gooActive || !layout) return;
    drawFrame();
  }, [drawFrame, gooActive, layout, pressProgress]);

  // Re-slice on viewport resize (anchor/region rects move under cover math).
  useEffect(() => {
    if (!gooActive || typeof window === "undefined") return undefined;
    const handleResize = () => {
      refreshScene();
      drawFrame();
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [drawFrame, gooActive, refreshScene]);

  // Open/close transition: retarget the spring and run the rAF morph. All
  // per-frame work is imperative — this effect is the only React render the
  // animation costs.
  const previousOpenRef = useRef(isOpen);
  useEffect(() => {
    const goo = gooRef.current!;
    const changed = previousOpenRef.current !== isOpen;
    previousOpenRef.current = isOpen;

    goo.spring.setConfig(isOpen ? DROPDOWN_OPEN_SPRING : DROPDOWN_CLOSE_SPRING);
    goo.spring.target = isOpen ? 1 : 0;

    const reduceMotion = prefersReducedMotion();
    if (isOpen) {
      setMenuVisible(true);
      if (gooActive) refreshScene();
      // Reveal items immediately when there is no morph to wait for (CSS
      // fallback, reduced motion, or mounting already open); otherwise the
      // rAF loop flips data-open once the goo crosses the reveal progress.
      if (reduceMotion || !gooActive || goo.spring.position >= DROPDOWN_ITEM_REVEAL_PROGRESS) {
        goo.itemsShown = true;
        menuRef.current?.setAttribute("data-open", "true");
      }
    } else {
      goo.itemsShown = false;
      menuRef.current?.setAttribute("data-open", "false");
    }

    if (!gooActive || reduceMotion) {
      stopLoop();
      goo.spring.position = goo.spring.target;
      goo.spring.velocity = 0;
      if (gooActive) drawFrame();
    } else {
      startLoop();
    }

    if (!isOpen && changed) {
      if (reduceMotion) {
        setMenuVisible(false);
        return undefined;
      }
      const timer = window.setTimeout(() => setMenuVisible(false), DROPDOWN_CLOSE_HIDE_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [drawFrame, gooActive, isOpen, refreshScene, startLoop, stopLoop]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  // ── The glass look ────────────────────────────────────────────────────
  // One body of glass on the surface stage: the button's, which a morph
  // (liquid-glass's port of the reference's menu motion) grows into the menu.
  // All of it runs in the stage's frames and writes styles; React renders
  // only when the menu opens or closes.
  const stageRef = useRef<SurfaceStage | null>(null);
  const morphRef = useRef<GlassMenuMorph | null>(null);
  morphRef.current ??= createGlassMenuMorph();
  const rowPressRef = useRef<ReturnType<typeof createRowPress> | null>(null);
  /** The pointer whose press of the trigger is in progress. */
  const triggerPointerRef = useRef<number | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const surfaceReach = layout
    ? Math.max(
        0,
        -layout.menu.left,
        -layout.menu.top,
        layout.menu.left + layout.menu.width - triggerSize,
        layout.menu.top + layout.menu.height - triggerSize
      ) + SURFACE_MENU_OVERSHOOT
    : 0;
  const surfaceConfig: SurfaceStageConfig = {
    look: surfaceLook === "classic" ? undefined : surfaceLook,
    material: "regular",
    floating: false,
    color: null,
    colorAmount: 1,
    radius: triggerSize / 2,
    // Only what the caller asks for: the default optics are the classic look's.
    optics: glassLens,
    surfaceBlur: undefined,
    tint: glassTint,
    standInTint: glassTint ?? "frost",
    standInClassName: undefined,
    backdrop: glassBackdrop,
    renderer: "auto",
    reach: surfaceReach,
    scene: undefined,
    presses: true,
    // An open menu lies over its button.
    enabled: !isOpen,
    held: false
  };
  // By content, as the button's: the backdrop goes in by its image, and the text's colour too,
  // which decides between light and dark glass.
  const surfaceConfigKey = JSON.stringify([
    { ...surfaceConfig, backdrop: undefined },
    glassBackdrop?.image ?? null,
    theme.component.buttonText
  ]);
  const surfaceConfigRef = useRef(surfaceConfig);
  surfaceConfigRef.current = surfaceConfig;
  /** The looks the glass goes between, for the config and the menu's size they were worked out for. */
  const morphLooksRef = useRef<{ key: string; closed: GlassSurfaceLook; open: GlassSurfaceLook } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const root = rootRef.current;
    if (!surfaceLooks || !root) return undefined;
    const morph = morphRef.current!;
    // The stage draws once while it is being made, before there is a stage to ask for a look.
    let made: SurfaceStage | null = null;
    const stage: SurfaceStage = createSurfaceStage(
      {
        host: root,
        face: triggerIconParallaxRef.current,
        motion: {
          step: (dt) => morph.advance(dt),
          shape(pressed, radius) {
            const at = layoutRef.current;
            const menu = menuRef.current;
            if (!at || !menu) return null;
            const panel = { x: at.menu.left, y: at.menu.top, width: at.menu.width, height: at.menu.height };
            const view = morph.frame({ button: pressed, panel, radius: MENU_RADIUS });
            writeMenuContent(menu, view, panel, morph.opening);
            const icon = triggerIconParallaxRef.current;
            if (icon) setStyle(icon, "opacity", view.face >= 0.999 ? "" : String(Math.round(view.face * 1000) / 1000));
            // Still the button: the press has it.
            if (view.grown <= 0) return null;
            const key = `${panel.width}x${panel.height}|${pressed.width}x${pressed.height}`;
            let looks = morphLooksRef.current;
            if (made && (!looks || looks.key !== key)) {
              const closed = made.look({ width: root.offsetWidth, height: root.offsetHeight, floating: false });
              const open = made.look({ width: panel.width, height: panel.height, floating: true });
              looks = closed && open ? { key, closed, open } : null;
              morphLooksRef.current = looks;
            }
            return {
              body: view.body,
              radius: view.grown < 1e-4 ? radius : view.radius,
              look: looks ? mixGlassSurfaceLook(looks.closed, looks.open, view.grown) : null
            };
          }
        }
      },
      surfaceConfigRef.current
    );
    // (A menu that is open already is drawn again, with its looks, when the effect below aims it.)
    made = stage;
    stageRef.current = stage;
    const rowPress = createRowPress();
    rowPressRef.current = rowPress;
    return () => {
      stageRef.current = null;
      rowPressRef.current = null;
      triggerPointerRef.current = null;
      morphLooksRef.current = null;
      rowPress.destroy();
      stage.destroy();
      const menu = menuRef.current;
      if (menu) for (const name of ["opacity", "transform", "filter", "clipPath"] as const) setStyle(menu, name, "");
      const icon = triggerIconParallaxRef.current;
      if (icon) setStyle(icon, "opacity", "");
    };
  }, [surfaceLooks]);

  const surfaceConfiguredRef = useRef(surfaceConfigKey);
  useIsomorphicLayoutEffect(() => {
    if (surfaceConfiguredRef.current === surfaceConfigKey) return;
    surfaceConfiguredRef.current = surfaceConfigKey;
    morphLooksRef.current = null;
    stageRef.current?.configure(surfaceConfigRef.current);
  }, [surfaceConfigKey]);

  // The first aim puts a menu that mounts open there at once.
  const surfaceAimedRef = useRef(false);
  useIsomorphicLayoutEffect(() => {
    if (!surfaceLooks) {
      surfaceAimedRef.current = false;
      return;
    }
    morphRef.current!.aim(isOpen, !surfaceAimedRef.current || prefersReducedMotion());
    surfaceAimedRef.current = true;
    if (!isOpen) rowPressRef.current?.release();
    stageRef.current?.wake();
  }, [isOpen, surfaceLooks]);

  // A menu that was measured after it was aimed is drawn where it now is.
  useIsomorphicLayoutEffect(() => {
    if (surfaceLooks && layout) stageRef.current?.wake();
  }, [layout, surfaceLooks]);

  const endTriggerPress = (pointerId: number) => {
    if (triggerPointerRef.current !== pointerId) return;
    triggerPointerRef.current = null;
    const trigger = triggerRef.current;
    if (trigger) safeReleasePointerCapture(trigger, pointerId);
    stageRef.current?.release();
  };

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, [setOpen]);

  // Focus the first/last item once an open requested by keyboard lands.
  useEffect(() => {
    if (!isOpen || pendingFocusRef.current === null) return undefined;
    const intent = pendingFocusRef.current;
    pendingFocusRef.current = null;
    const timer = window.setTimeout(() => {
      const enabled = itemRefs.current.filter(
        (element): element is HTMLButtonElement =>
          element !== null && element.getAttribute("aria-disabled") !== "true"
      );
      const target = intent === "first" ? enabled[0] : enabled[enabled.length - 1];
      target?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  // Click-outside closes (no focus steal).
  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root || !(event.target instanceof Node) || root.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isOpen, setOpen]);

  const handleTriggerClick = () => {
    if (isOpen) {
      setOpen(false);
      return;
    }
    setOpen(true);
  };

  const enabledIndexes = useMemo(
    () => items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0),
    [items]
  );

  const focusItemAt = (index: number) => {
    itemRefs.current[index]?.focus({ preventScroll: true });
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!surfaceLooks) press.handlers.onKeyDown(event);
    else if (!event.repeat && isGlassActivationKey(event.key)) stageRef.current?.press();
    if (event.key === "ArrowDown" || (!isOpen && isGlassActivationKey(event.key))) {
      event.preventDefault();
      if (isOpen) {
        focusItemAt(enabledIndexes[0] ?? -1);
        return;
      }
      pendingFocusRef.current = "first";
      setOpen(true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (isOpen) {
        focusItemAt(enabledIndexes[enabledIndexes.length - 1] ?? -1);
        return;
      }
      pendingFocusRef.current = "last";
      setOpen(true);
    } else if (event.key === "Escape" && isOpen) {
      setOpen(false);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === "Tab") {
      // Let the browser move focus; the menu just closes behind it.
      setOpen(false);
      return;
    }
    if (enabledIndexes.length === 0) return;

    const activeIndex = itemRefs.current.findIndex((element) => element === document.activeElement);
    const activePosition = enabledIndexes.indexOf(activeIndex);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = enabledIndexes[(activePosition + 1) % enabledIndexes.length];
      focusItemAt(next);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const previous =
        activePosition === -1
          ? enabledIndexes[enabledIndexes.length - 1]
          : enabledIndexes[(activePosition - 1 + enabledIndexes.length) % enabledIndexes.length];
      focusItemAt(previous);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItemAt(enabledIndexes[0]);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItemAt(enabledIndexes[enabledIndexes.length - 1]);
    }
  };

  const handleItemClick = (item: GlassDropdownItem) => (event: MouseEvent<HTMLButtonElement>) => {
    if (suppressItemClickRef.current) {
      // This click is the tail of a menu grab (>3px drag), not a tap.
      suppressItemClickRef.current = false;
      event.preventDefault();
      return;
    }
    if (item.disabled) {
      event.preventDefault();
      return;
    }
    item.onSelect?.();
    onSelect?.(item);
    closeAndRestoreFocus();
  };

  const region = layout?.region;
  const menuLayoutStyle: CSSProperties = layout
    ? { left: layout.menu.left, top: layout.menu.top, width: layout.menu.width }
    : { left: 0, top: gap, width: menuWidth };
  // The glass look scales the menu's content about the middle of its top edge.
  if (surfaceLooks) menuLayoutStyle.transformOrigin = "50% 0%";

  return (
    <DropdownRoot
      className={className}
      ref={rootRef}
      style={
        {
          "--lgds-dropdown-accent": theme.component.accent,
          "--lgds-dropdown-text": theme.component.buttonText,
          "--lgds-dropdown-trigger-size": `${triggerSize}px`,
          "--lgds-dropdown-menu-radius": `${MENU_RADIUS}px`,
          "--lgds-dropdown-menu-origin": `${triggerSize / 2 - (layout?.menu.left ?? 0)}px ${
            triggerSize / 2 - (layout?.menu.top ?? gap)
          }px`,
          "--lgds-dropdown-tint-bg": resolvedTint.background,
          "--lgds-dropdown-tint-border": resolvedTint.border,
          "--lgds-dropdown-tint-shadow": resolvedTint.shadow,
          "--lgds-dropdown-saturation": resolvedTint.saturation,
          // The glass look reads its text's colour here, to be light glass or dark; and its glass
          // lies under everything in the dropdown, so a menu that is out is lifted whole over
          // what is beside it (another dropdown's button).
          ...(surfaceLooks ? { color: "var(--lgds-dropdown-text)", zIndex: menuVisible ? 5 : undefined } : null)
        } as CSSProperties
      }
    >
      {wantsGoo && !gooUnavailable && region && (
        <GooCanvas
          aria-hidden="true"
          ref={canvasRef}
          style={{
            left: region.left,
            top: region.top,
            width: region.width,
            height: region.height
          }}
        />
      )}
      <TriggerButton
        $fallback={!gooActive && !surfaceLooks}
        aria-controls={menuId}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label={label}
        data-lgds-dropdown-look={surfaceLooks ? "glass" : undefined}
        onBlur={(event) => {
          if (!surfaceLooks) press.handlers.onBlur(event);
          else if (triggerPointerRef.current === null) stageRef.current?.release();
        }}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        onKeyUp={(event) => {
          if (!surfaceLooks) press.handlers.onKeyUp(event);
          else if (isGlassActivationKey(event.key) && triggerPointerRef.current === null) {
            stageRef.current?.release();
          }
        }}
        onLostPointerCapture={(event) => {
          if (surfaceLooks) return endTriggerPress(event.pointerId);
          press.handlers.onLostPointerCapture(event);
          triggerGrab.handlers.onLostPointerCapture(event);
        }}
        onPointerCancel={(event) => {
          if (surfaceLooks) return endTriggerPress(event.pointerId);
          press.handlers.onPointerCancel(event);
          triggerGrab.handlers.onPointerCancel(event);
        }}
        onPointerDown={(event) => {
          if (surfaceLooks) {
            const stage = stageRef.current;
            if (!stage || event.button !== 0 || isOpen) return;
            triggerPointerRef.current = event.pointerId;
            // The glass follows the pointer past the button's edge: keep its moves coming here.
            safeSetPointerCapture(event.currentTarget, event.pointerId);
            stage.press();
            stage.move(event.clientX, event.clientY);
            return;
          }
          press.handlers.onPointerDown(event);
          // The grab anchors at the press origin; the trigger never moves, so
          // engaging it costs nothing until the pointer actually drags.
          triggerGrab.handlers.onPointerDown(event);
        }}
        onPointerMove={(event) => {
          // Press illumination is uniform (no pointer-anchored light — a
          // cursor-following glow reads as hover), so plain pointer movement
          // never redraws chrome; the grab spring drives its own frames.
          if (surfaceLooks) {
            if (triggerPointerRef.current === event.pointerId) {
              stageRef.current?.move(event.clientX, event.clientY);
            }
            return;
          }
          triggerGrab.handlers.onPointerMove(event);
        }}
        onPointerUp={(event) => {
          if (surfaceLooks) return endTriggerPress(event.pointerId);
          press.handlers.onPointerUp(event);
          triggerGrab.handlers.onPointerUp(event);
        }}
        ref={triggerRef}
        type="button"
      >
        {/* No DOM press layer: a DOM overlay stays a rigid circle while the
            goo grows/stretches, so BOTH press-highlight modes render in the
            shader chrome (uniform innerBrightness, see drawFrame) and morph
            with the glass. */}
        <TriggerIcon
          aria-hidden="true"
          style={
            // The glass look moves and fades the icon from its frames, on the span inside.
            surfaceLooks
              ? undefined
              : {
                  opacity: menuVisible ? 0 : 1,
                  transform: `scale(${1 - (1 - DROPDOWN_PRESS_ICON_SCALE) * pressProgress})`
                }
          }
        >
          {/* Grab parallax rides its own nested span: the press scale owns
              TriggerIcon's inline transform, and the spring writes here per
              frame (no CSS transition — it would lag the spring). */}
          <TriggerIconInner ref={triggerIconParallaxRef}>
            {icon ?? <DefaultTriggerIcon />}
          </TriggerIconInner>
        </TriggerIcon>
      </TriggerButton>
      {/* data-open is constant in JSX so React never rewrites it: the
          open/close effect and the rAF loop own the attribute imperatively
          (item stagger is pure CSS keyed off it — no per-frame JS). */}
      <Menu
        $fallback={!gooActive && !surfaceLooks}
        $interactive={isOpen}
        $visible={menuVisible}
        aria-label={label}
        data-look={surfaceLooks ? "glass" : undefined}
        data-open="false"
        id={menuId}
        onKeyDown={handleMenuKeyDown}
        onPointerDown={handleMenuPointerDown}
        ref={menuRef}
        role="menu"
        style={menuLayoutStyle}
      >
        {items.map((item, index) => (
          <MenuItem
            aria-disabled={item.disabled ? "true" : undefined}
            key={item.id}
            onClick={handleItemClick(item)}
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            role="menuitem"
            style={{ "--lgds-dropdown-item-index": index } as CSSProperties}
            tabIndex={-1}
            type="button"
          >
            {item.icon && <MenuItemIcon aria-hidden="true">{item.icon}</MenuItemIcon>}
            <MenuItemLabel>{item.label}</MenuItemLabel>
          </MenuItem>
        ))}
      </Menu>
    </DropdownRoot>
  );
};

GlassDropdown.displayName = "GlassDropdown";

export default GlassDropdown;
