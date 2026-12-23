/**
 * A glass surface under a press (a button, a row, an action): it grows,
 * keeping its proportions, a light gathers in it, and a finger dragged
 * outside pulls it after itself through a rubber band. A quick tap still
 * shows the whole growth before it falls back.
 *
 * Growth is proportional up to a fixed pixel limit, independent of the drag.
 *
 * Free of React and the DOM: tell it of presses and where the pointer is,
 * step it with frame deltas, read a frame.
 *
 * Ported from unzoid/liquid-glass (MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md): its `motion/press.ts`, with the press light of
 * its `motion/lift.ts`, the pull of its `motion/stretch.ts` and the pull on
 * a rect of its `core/rubber-band.ts`. The springs, the rubber band and the
 * lift are the thumb's (`../thumb/spring`, `../thumb/motion`): the same math.
 */

import {
  THUMB_TUNED_HZ,
  createLift,
  liftMoving,
  liftPress,
  liftRelease,
  stepLift,
  type LiftSprings,
} from "../thumb/motion";
import {
  createThumbSpring,
  rubberBand,
  springSet,
  springTo,
  stepRate,
  stepSpring,
  type ThumbSpring,
  type ThumbSpringParams,
} from "../thumb/spring";

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Every number the press uses. Springs are (dampingRatio, response seconds). */
export const SURFACE_PRESS = {
  /** The growth: proportional on a compact control, capped for a long capsule. */
  lift: {
    rise: { dampingRatio: 0.54, response: 0.18 },
    fall: { dampingRatio: 0.45, response: 0.3 },
    fallsIfPeakedOnRelease: true,
  } satisfies LiftSprings,
  // The gallery's 90 x 70 flex control holds at about 106 x 82.
  scale: 1 + 16 / 90,
  measuredSize: 90,
  /** Furthest a pull can move an edge of a surface of its own, px. */
  pullLimit: 32,
  /** The same for an action sharing a larger surface (a row, a toolbar item), px. */
  actionLimit: 4,
  /** How far the pressed surface travels with the pull, as a share of it. */
  drift: 1.1,
  /** Every button grows by at least this much, px across its width. */
  minimumGrow: 5.5,
  /** The pull while the pointer is down, and once it is let go. */
  follow: { dampingRatio: 0.82, response: 0.14 },
  settle: { dampingRatio: 0.62, response: 0.33 },
  /** The light a press gathers in glass. Stepped in 1/120 s slices so it reads the same at any rate. */
  light: {
    rise: { dampingRatio: 0.8, response: 0.18 },
    fall: { dampingRatio: 1, response: 0.44 },
    slice: 1 / THUMB_TUNED_HZ,
    /** Below this the light is gone. */
    gone: 0.001,
    restValue: 5e-4,
    restRate: 0.005,
  },
  /** Pulling glass past its edge with a finger. */
  stretch: {
    /** Furthest the pull can move an edge, px, unless told otherwise. */
    limit: 32,
    /** (A floating bar's, across its length. A press has its own limits.) */
    crossLimit: 12,
    /** (A floating bar's: it travels as well as lengthening toward the pointer. A press has its own.) */
    drift: 1.1,
    resistance: 0.12,
    /** How much a pull along one axis squeezes the other. */
    squeeze: 0.38,
    /** (A segmented control's.) */
    segmentLimit: 6,
  },
} as const;

const config = SURFACE_PRESS;
const { light: pressLight, stretch } = SURFACE_PRESS;

/** A rect by its top-left corner, px. */
export interface SurfacePressRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A rect by its centre, px. */
export interface SurfacePressBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const fromBox = (box: SurfacePressBox): SurfacePressRect => ({
  x: box.x - box.width / 2,
  y: box.y - box.height / 2,
  width: box.width,
  height: box.height,
});

// ---------------------------------------------------------------------------
// Press light
// ---------------------------------------------------------------------------

type LightState =
  | { readonly phase: "idle" }
  | { readonly phase: "rising" }
  | { readonly phase: "full" }
  | { readonly phase: "finishing" }
  | { readonly phase: "lingering"; readonly wait: number; readonly waitRate: number }
  | { readonly phase: "falling" };

/**
 * A press light gathers in the glass under a finger and fades out after the
 * release. A short tap lingers at full brightness for about one rise time,
 * so it is visible at all.
 */
export interface PressLight {
  state: LightState;
  value: number;
  rate: number;
}

export const createPressLight = (): PressLight => ({ state: { phase: "idle" }, value: 0, rate: 0 });

export const lightPressed = (light: PressLight): boolean =>
  light.state.phase === "rising" || light.state.phase === "full";

export function lightPress(light: PressLight): void {
  light.state = { phase: "rising" };
}

export function lightRelease(light: PressLight): void {
  if (light.state.phase === "rising") light.state = { phase: "finishing" };
  else if (light.state.phase === "full") light.state = { phase: "lingering", wait: 0, waitRate: 0 };
}

export function lightMoving(light: PressLight): boolean {
  switch (light.state.phase) {
    case "rising":
    case "full":
      return Math.abs(light.value - 1) > pressLight.restValue || Math.abs(light.rate) > pressLight.restRate;
    case "lingering":
      return true;
    case "idle":
    case "finishing":
    case "falling":
      return light.value > 0;
  }
}

/** Rise towards full; true once there. */
const rise = (light: PressLight, dt: number): boolean => {
  const next = stepRate(light.value, light.rate, 1, pressLight.rise, dt);
  light.value = next.value;
  light.rate = next.rate;
  return light.value >= 1;
};

function sliceLight(light: PressLight, dt: number): void {
  const { state } = light;
  switch (state.phase) {
    case "idle":
      return;
    case "rising":
      if (rise(light, dt)) light.state = { phase: "full" };
      return;
    case "full":
      rise(light, dt);
      return;
    case "finishing":
      if (light.value <= 0) {
        light.state = { phase: "idle" };
        return;
      }
      if (rise(light, dt)) light.state = { phase: "falling" };
      return;
    case "lingering": {
      rise(light, dt);
      const wait = stepRate(state.wait, state.waitRate, 1, pressLight.rise, dt);
      light.state =
        wait.value >= 1
          ? { phase: "falling" }
          : { phase: "lingering", wait: wait.value, waitRate: wait.rate };
      return;
    }
    case "falling": {
      const next = stepRate(light.value, light.rate, 0, pressLight.fall, dt);
      const gone = next.value <= pressLight.gone;
      light.value = gone ? 0 : next.value;
      light.rate = gone ? 0 : next.rate;
      if (gone) light.state = { phase: "idle" };
      return;
    }
  }
}

/** The light is an explicit integrator, so it is stepped in fixed slices to read the same at any rate. */
export function stepLight(light: PressLight, dt: number): void {
  for (let left = dt; left > 0; left -= pressLight.slice) sliceLight(light, Math.min(pressLight.slice, left));
}

// ---------------------------------------------------------------------------
// Pull
// ---------------------------------------------------------------------------

/**
 * How far a point outside a rect pulls it, per axis, through the rubber
 * band: zero inside, and a resisted offset towards the point outside.
 */
export function rubberBandPull(
  point: { readonly x: number; readonly y: number },
  rect: SurfacePressRect,
  limit: number,
  resistance: number,
  verticalLimit = limit,
): { x: number; y: number } {
  const dx =
    point.x < rect.x ? point.x - rect.x : point.x > rect.x + rect.width ? point.x - rect.x - rect.width : 0;
  const dy =
    point.y < rect.y ? point.y - rect.y : point.y > rect.y + rect.height ? point.y - rect.y - rect.height : 0;
  return { x: rubberBand(dx, limit, resistance), y: rubberBand(dy, verticalLimit, resistance) };
}

/**
 * Glass that a finger pulls past its edge. The pull is a rubber band towards
 * the finger, carried by springs so it eases in and snaps back; the glass
 * grows towards the finger by the pull and squeezes across it, as a drop of
 * liquid would.
 */
export interface Pull {
  readonly x: ThumbSpring;
  readonly y: ThumbSpring;
}

export const createPull = (): Pull => ({ x: createThumbSpring(0), y: createThumbSpring(0) });

/** Pull towards a point (rubber-banded outside `rect`, zero inside). */
export function pullToward(
  pull: Pull,
  point: { readonly x: number; readonly y: number },
  rect: SurfacePressRect,
  params: ThumbSpringParams,
  limit: number = stretch.limit,
  crossLimit = limit,
): void {
  const target = rubberBandPull(point, rect, limit, stretch.resistance, crossLimit);
  if (target.x !== pull.x.target || pull.x.active) springTo(pull.x, target.x, params);
  if (target.y !== pull.y.target || pull.y.active) springTo(pull.y, target.y, params);
}

export function pullRelease(pull: Pull, params: ThumbSpringParams): void {
  springTo(pull.x, 0, params);
  springTo(pull.y, 0, params);
}

// Pull is in CSS pixels. Stop below visible displacement and speed instead
// of keeping the scene awake for the last thousandths of a pixel.
function stepAxis(axis: ThumbSpring, dt: number): void {
  if (stepSpring(axis, dt) && Math.abs(axis.value - axis.target) < 0.005 && Math.abs(axis.velocity) < 0.1)
    springSet(axis, axis.target);
}

export function stepPull(pull: Pull, dt: number): void {
  stepAxis(pull.x, dt);
  stepAxis(pull.y, dt);
}

export const pullMoving = (pull: Pull): boolean => pull.x.active || pull.y.active;

/**
 * `rect` scaled by (sx, sy) about its centre, grown towards the pull by the
 * pull's length and squeezed across it: a pull of p along x makes it
 * 1 / (1 + squeeze · |p| / width) as tall. The box comes back by its centre.
 */
export function stretchedBox(
  rect: SurfacePressRect,
  pull: Pull,
  sx: number,
  sy: number,
  drift = 0.5,
  verticalDrift = 0.5,
): SurfacePressBox {
  const px = pull.x.value;
  const py = pull.y.value;
  const squeezeX = 1 / (1 + (Math.abs(py) / Math.max(rect.height, 1e-6)) * stretch.squeeze);
  const squeezeY = 1 / (1 + (Math.abs(px) / Math.max(rect.width, 1e-6)) * stretch.squeeze);
  return {
    x: rect.x + rect.width / 2 + px * drift,
    y: rect.y + rect.height / 2 + py * verticalDrift,
    width: (rect.width * sx + Math.abs(px)) * squeezeX,
    height: (rect.height * sy + Math.abs(py)) * squeezeY,
  };
}

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

/** The full-press scale for a surface `width` px wide. */
export function surfacePressScale(width: number): number {
  if (!(width > 0)) return 1;
  const grow = clamp(
    width * (config.scale - 1),
    config.minimumGrow,
    config.measuredSize * (config.scale - 1),
  );
  return 1 + grow / width;
}

/** What a pressed surface looks like this frame. */
export interface GlassSurfacePressFrame {
  /**
   * The surface's box this frame, px, in the surface's own space (0, 0 is
   * its top-left corner at rest): grown about its centre by `scale`, carried
   * and lengthened towards the pull, squeezed across it.
   */
  readonly body: SurfacePressRect;
  /**
   * The growth alone, as a factor of the surface's size at rest: 1 at rest,
   * the full-press scale while held. It rings a little past both on the way.
   */
  readonly scale: number;
  /**
   * The light the press gathers in the glass (`GlassSurfaceDraw.light`): 0
   * at rest, 1 while held. It passes 1 by under a thousandth as it arrives.
   */
  readonly light: number;
  /** How far the pointer pulls the surface past its edges, px on each axis (signed). */
  readonly pull: { readonly x: number; readonly y: number };
  /** How far the growth has risen: 0 at rest, 1 at full press (it rings past both). */
  readonly lift: number;
  /** False once nothing is moving: the next frame would be the same. */
  readonly moving: boolean;
}

export interface GlassSurfacePressMachine {
  /** The surface's own size at rest, in its px. */
  size(width: number, height: number): void;
  /** A press began: a pointer went down on the surface, or a key that activates it. */
  press(): void;
  /** Where the pointer is now, in the surface's px (0, 0 is its top-left corner at rest). */
  move(point: { readonly x: number; readonly y: number }): void;
  /** The press ended, however it did: let go, cancelled, or the surface was disabled. */
  release(): void;
  /** Advances by `dt` seconds. */
  advance(dt: number): GlassSurfacePressFrame;
  /** A press is in progress (`press` was called and `release` has not been). */
  readonly pressed: boolean;
}

export interface GlassSurfacePressMachineOptions {
  /** Scale at full press. Default: from the surface's width (`surfacePressScale`). */
  scale?: number;
  /**
   * Furthest the pull can move an edge, px (never more than 0.45 of the
   * surface's size on that axis). Default `SURFACE_PRESS.pullLimit`; an
   * action sharing a larger surface takes `SURFACE_PRESS.actionLimit`.
   */
  pullLimit?: number;
  /**
   * Asked whenever motion would start and every frame: true leaves out the
   * growth and the pull. The light still gathers and fades.
   */
  reducedMotion?: () => boolean;
  /**
   * Asked whenever the pointer moves and every frame: false keeps the
   * surface's shape and place (no pull towards the pointer, so no
   * lengthening, no squeeze and no travel). It still grows and lights up.
   * Not part of the port. Default: it deforms.
   */
  deformation?: () => boolean;
  /**
   * Asked whenever the pointer moves: false puts the pull where the pointer
   * has it at once, instead of trailing it on a spring. Let go, it still
   * springs back. Not part of the port. Default: it lags.
   */
  lag?: () => boolean;
}

export function createGlassSurfacePressMachine(
  options: GlassSurfacePressMachineOptions = {},
): GlassSurfacePressMachine {
  let rest: SurfacePressRect = { x: 0, y: 0, width: 0, height: 0 };
  const grow = createLift();
  const light = createPressLight();
  const pull = createPull();
  const limit = options.pullLimit ?? config.pullLimit;
  const reduced = (): boolean => options.reducedMotion?.() ?? false;
  const deforms = (): boolean => options.deformation?.() ?? true;
  const lags = (): boolean => options.lag?.() ?? true;

  return {
    get pressed() {
      return lightPressed(light);
    },
    size(width, height) {
      rest = { x: 0, y: 0, width, height };
    },
    press() {
      lightPress(light);
      if (!reduced()) liftPress(grow, config.lift);
    },
    move(point) {
      if (!lightPressed(light) || reduced() || !deforms()) return;
      pullToward(
        pull,
        point,
        rest,
        config.follow,
        Math.min(limit, rest.width * 0.45),
        Math.min(limit, rest.height * 0.45),
      );
      if (!lags()) {
        springSet(pull.x, pull.x.target);
        springSet(pull.y, pull.y.target);
      }
    },
    release() {
      if (lightPressed(light)) {
        liftRelease(grow, config.lift);
        pullRelease(pull, config.settle);
      }
      lightRelease(light);
    },
    advance(dt) {
      // (A frame of no finite length counts for nothing, rather than slicing the light for ever.)
      const seconds = Number.isFinite(dt) ? dt : 0;
      stepLight(light, seconds);
      if (reduced()) {
        springSet(pull.x, 0);
        springSet(pull.y, 0);
        springSet(grow.value, 0);
        grow.phase = "resting";
      } else {
        // Told not to deform, in the middle of a pull even: it springs back.
        if (!deforms()) pullRelease(pull, config.settle);
        stepLift(grow, seconds, config.lift);
        stepPull(pull, seconds);
      }
      const scale = 1 + ((options.scale ?? surfacePressScale(rest.width)) - 1) * grow.value.value;
      return {
        body: fromBox(stretchedBox(rest, pull, scale, scale, config.drift, config.drift)),
        scale,
        light: light.value,
        pull: { x: pull.x.value, y: pull.y.value },
        lift: grow.value.value,
        moving: lightMoving(light) || liftMoving(grow) || pullMoving(pull),
      };
    },
  };
}

/**
 * The corner radius of the pressed body: the surface's own (`radius`, px)
 * scaled with the growth so the shape is kept, and no more than fits the
 * body, as CSS fits a radius.
 */
export function surfacePressRadius(
  frame: Pick<GlassSurfacePressFrame, "body" | "scale">,
  radius: number,
): number {
  return Math.min(Math.max(0, radius * frame.scale), frame.body.width / 2, frame.body.height / 2);
}
