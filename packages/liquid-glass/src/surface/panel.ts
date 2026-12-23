/**
 * How a panel of glass arrives and leaves: a dialog that springs up out of
 * nothing, and a menu that grows out of the button that opens it. No DOM:
 * each machine is aimed, advanced by a frame's seconds, and asked where the
 * glass and its content are.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md): the dialog from `react/dialog.tsx`, the menu from
 * `motion/menu.ts`. One thing is not as there: their menu is a second body
 * of glass that melts out of the button's, which needs bodies that merge.
 * This library draws one body, so here the button's own body grows into the
 * menu, on the same springs.
 */

import {
  createThumbSpring,
  springSet,
  springTo,
  stepSpring,
  type ThumbSpring,
  type ThumbSpringParams,
} from "../thumb/spring";

/** A box in the px of whatever it is measured in. */
export interface GlassPanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

/**
 * The blur of content that is fading in, whole px: a blurred layer is drawn
 * again only when its radius changes, so it changes a few times in a fade,
 * not every frame. None for content too faint to see.
 */
export function panelContentBlur(radius: number, alpha: number): number {
  if (alpha < 0.01) return 0;
  const px = Math.round(radius);
  return px > 0 ? px : 0;
}

// ---------------------------------------------------------------------------
// The dialog.

export const DIALOG_MOTION = {
  scaleOpen: { dampingRatio: 0.72, response: 0.34 },
  scaleClose: { dampingRatio: 0.96, response: 0.19 },
  shiftOpen: { dampingRatio: 0.82, response: 0.32 },
  shiftClose: { dampingRatio: 0.96, response: 0.19 },
  alphaOpen: { dampingRatio: 1, response: 0.16 },
  alphaClose: { dampingRatio: 1, response: 0.135 },
  scrimOpen: { dampingRatio: 1, response: 0.22 },
  scrimClose: { dampingRatio: 1, response: 0.15 },
  /** The size it starts from, and the size it leaves at. */
  scaleFrom: 0.88,
  scaleExit: 0.91,
  /** How far below its place it starts, and leaves, px. */
  shiftFrom: 8,
  shiftExit: 4,
  /** The blur of its content while there is none of it yet, px. */
  blur: 3.2,
  /** A dialog on its way out is gone once it and its scrim are this faint. */
  gone: 0.008,
} as const satisfies Record<string, ThumbSpringParams | number>;

export interface GlassDialogFrame {
  /** The glass, in the dialog's own px (its box at rest is 0, 0, width, height). */
  body: GlassPanelRect;
  radius: number;
  /** How much of the dialog there is, 0..1: the glass and its content alike. */
  alpha: number;
  /** How much of the scrim behind it, 0..1. */
  scrim: number;
  /** Its content: moved down by `y` px, scaled about its centre, and blurred by `blur` px. */
  content: { y: number; scale: number; blur: number };
  /** Open and at rest: everything is where the layout has it. */
  still: boolean;
}

export interface GlassDialogMotion {
  /** Opens or closes from wherever it is. `instant` (reduced motion) puts it at the end. */
  aim(opening: boolean, instant?: boolean): void;
  /** Advances by `dt` seconds. False once there is nothing left to draw differently. */
  advance(dt: number): boolean;
  /** Where a dialog of this size and corner radius is now. */
  frame(width: number, height: number, radius: number): GlassDialogFrame;
  /** The last aim was to open. */
  readonly opening: boolean;
}

export function createGlassDialogMotion(): GlassDialogMotion {
  const scale = createThumbSpring(DIALOG_MOTION.scaleFrom);
  const shift = createThumbSpring(DIALOG_MOTION.shiftFrom);
  const alpha = createThumbSpring(0);
  const scrim = createThumbSpring(0);
  const springs = [scale, shift, alpha, scrim];
  let opening = false;

  return {
    get opening() {
      return opening;
    },
    aim(open, instant = false) {
      opening = open;
      const m = DIALOG_MOTION;
      springTo(scale, open ? 1 : m.scaleExit, open ? m.scaleOpen : m.scaleClose);
      springTo(shift, open ? 0 : m.shiftExit, open ? m.shiftOpen : m.shiftClose);
      springTo(alpha, open ? 1 : 0, open ? m.alphaOpen : m.alphaClose);
      springTo(scrim, open ? 1 : 0, open ? m.scrimOpen : m.scrimClose);
      if (instant) for (const spring of springs) springSet(spring, spring.target);
    },
    advance(dt) {
      let moving = false;
      for (const spring of springs) moving = stepSpring(spring, dt) || moving;
      if (!opening && alpha.value <= DIALOG_MOTION.gone && scrim.value <= DIALOG_MOTION.gone) return false;
      return moving;
    },
    frame(width, height, radius) {
      const s = Math.max(0.01, scale.value);
      const y = shift.value;
      const a = clamp01(alpha.value);
      const still = opening && Math.abs(s - 1) < 0.0005 && Math.abs(y) < 0.05 && a >= 0.998;
      if (still) {
        return {
          body: { x: 0, y: 0, width, height },
          radius,
          alpha: 1,
          scrim: clamp01(scrim.value),
          content: { y: 0, scale: 1, blur: 0 },
          still,
        };
      }
      const bodyWidth = width * s;
      const bodyHeight = height * s;
      return {
        body: {
          x: (width - bodyWidth) / 2,
          y: (height - bodyHeight) / 2 + y,
          width: bodyWidth,
          height: bodyHeight,
        },
        radius: radius * s,
        alpha: a,
        scrim: clamp01(scrim.value),
        content: { y, scale: s, blur: opening ? panelContentBlur(DIALOG_MOTION.blur * (1 - a), a) : 0 },
        still,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// The menu.

export const MENU_MOTION = {
  open: { dampingRatio: 0.74, response: 0.36 },
  close: { dampingRatio: 0.86, response: 0.435 },
  corners: { dampingRatio: 0.92, response: 0.4 },
  contentScale: { dampingRatio: 0.76, response: 0.54 },
  labelOpen: { dampingRatio: 1, response: 0.28 },
  labelClose: { dampingRatio: 1, response: 0.114 },
  triggerOpen: { dampingRatio: 0.78, response: 0.165 },
  triggerClose: { dampingRatio: 0.66, response: 0.235 },
  /** The size its content starts from, and leaves at. */
  contentFrom: 1.24,
  contentExit: 0.86,
  /** How open the menu is before its corners start to square off. */
  cornersFrom: 0.78,
  /** How closed it is before the button's own face starts to come back. */
  triggerBelow: 0.44,
  /** The blur of its content while there is none of it yet, px. */
  blur: 3.4,
  /** A menu on its way back is the button again once it is this closed, and the button's face this near. */
  closed: 0.006,
  faceBack: 0.012,
} as const satisfies Record<string, ThumbSpringParams | number>;

export interface GlassMenuFrame {
  /** The glass, in the px `panel` and `button` were given in. */
  body: GlassPanelRect;
  radius: number;
  /** How far the button has grown into the menu: 0 the button, 1 the menu, past 1 while it bounces. */
  grown: number;
  /** How much of the button's own face (its icon) is left, 0..1. */
  face: number;
  /**
   * The menu's content: how much of it there is (0..1), its scale about the
   * middle of its top edge, how far that point is from where the layout has
   * it (`x`, `y`, px), and its blur (px).
   */
  content: { alpha: number; scale: number; x: number; y: number; blur: number };
}

export interface GlassMenuMorph {
  /** Opens or closes from wherever it is. `instant` (reduced motion) puts it at the end. */
  aim(opening: boolean, instant?: boolean): void;
  /** Advances by `dt` seconds. False once it has come to rest, open or closed. */
  advance(dt: number): boolean;
  /**
   * Where the glass is now, between the button's box and the open menu's, and
   * `radius`, the corner radius of the open menu.
   */
  frame(at: { button: GlassPanelRect; panel: GlassPanelRect; radius: number }): GlassMenuFrame;
  /** The last aim was to open. */
  readonly opening: boolean;
}

export function createGlassMenuMorph(): GlassMenuMorph {
  const open = createThumbSpring(0);
  const scale = createThumbSpring(MENU_MOTION.contentFrom);
  const round = createThumbSpring(1);
  const label = createThumbSpring(0);
  const trigger = createThumbSpring(1);
  let opening = false;

  /** Puts every spring where it is going. A menu that has closed is a new one: its content will come in from its full size again. */
  const land = (): void => {
    for (const spring of [open, scale, round, label, trigger]) springSet(spring, spring.target);
    if (!opening) springSet(scale, MENU_MOTION.contentFrom);
  };

  return {
    get opening() {
      return opening;
    },
    aim(toOpen, instant = false) {
      opening = toOpen;
      const m = MENU_MOTION;
      const end = toOpen ? 1 : 0;
      springTo(open, end, toOpen ? m.open : m.close);
      springTo(scale, toOpen ? 1 : m.contentExit, m.contentScale);
      springTo(round, 1 - end, m.corners);
      springTo(label, end, toOpen ? m.labelOpen : m.labelClose);
      springTo(trigger, 1 - end, toOpen ? m.triggerOpen : m.triggerClose);
      if (instant) land();
    },
    advance(dt) {
      const m = MENU_MOTION;
      const before = open.value;
      let moving = stepSpring(open, dt);
      moving = stepSpring(scale, dt) || moving;
      moving = stepSpring(label, dt) || moving;
      // A frame is split at each threshold, so a slow one cannot skip the start of the corners
      // squaring off, or bring the button's face back by a whole frame too much.
      const after = open.value;
      const elapsed = (threshold: number): number =>
        before === after ? dt : dt * clamp01((after - threshold) / (after - before));
      if (!opening || after > m.cornersFrom) {
        moving =
          stepSpring(round, !opening || before >= m.cornersFrom ? dt : elapsed(m.cornersFrom)) || moving;
      }
      if (opening || after < m.triggerBelow) {
        moving =
          stepSpring(trigger, opening || before <= m.triggerBelow ? dt : elapsed(m.triggerBelow)) || moving;
      }
      if (!opening && open.value <= m.closed && Math.abs(1 - trigger.value) < m.faceBack) {
        land();
        return false;
      }
      return moving;
    },
    frame({ button, panel, radius }) {
      const grown = Math.max(0, open.value);
      const width = Math.max(1, lerp(button.width, panel.width, grown));
      const height = Math.max(1, lerp(button.height, panel.height, grown));
      const x = lerp(button.x, panel.x, grown);
      const y = lerp(button.y, panel.y, grown);
      // A drop until its corners square off: as round as its shorter side allows.
      const pill = Math.min(width, height) / 2;
      const alpha = clamp01(label.value);
      return {
        body: { x, y, width, height },
        radius: lerp(Math.min(pill, radius), pill, clamp01(round.value)),
        grown,
        face: clamp01(trigger.value),
        content: {
          alpha,
          scale: scale.value,
          x: x + width / 2 - panel.x - panel.width / 2,
          y: y - panel.y,
          blur: opening ? panelContentBlur(MENU_MOTION.blur * (1 - alpha), alpha) : 0,
        },
      };
    },
  };
}
