/**
 * The library's own lens, laid over a thumb: the displacement field and the
 * light that `generateDisplacementMap` (src/engine/ts-engine.ts) bakes into
 * a map, worked out at a point instead. A thumb changes size on every frame
 * of its lift, so it has no map to look up; the numbers are `LensParams`
 * all the same, and a test holds this file to the engine's map.
 *
 * `thumb.frag.glsl` has the same math (`opticsAt`): keep the two in step.
 */

import { LENS_PARAM_LIMITS } from "../engine/defaults";
import { clampScalesForMap } from "../engine/map-slope";
import { computeDomeConstants, domeGradient, roundedRectSdf } from "../engine/ts-engine";
import type { GlassThumbLook } from "./look";

/** The numbers of a look that belong to the library's lens. */
export type ThumbOpticsLook = Pick<
  GlassThumbLook,
  | "scaleX"
  | "scaleY"
  | "chroma"
  | "glow"
  | "edge"
  | "depth"
  | "dome"
  | "splay"
  | "glowSpread"
  | "glowExponent"
  | "edgeExponent"
  | "specularRotation"
  | "maxSlope"
>;

/** A lens box: half its width and height, and its corner radius. */
export interface ThumbOpticsBox {
  hx: number;
  hy: number;
  radius: number;
}

/** The library's lens over one thumb box, ready to be worked out point by point. */
export interface ThumbOptics {
  halfW: number;
  halfH: number;
  radius: number;
  /** The displacement along x and y, px, after the fold cap. */
  scaleX: number;
  scaleY: number;
  depth: number;
  /** 1 when the bend is left pointing straight out from the centre. */
  splay: number;
  /** The dome's radius along x and y; 0 for a flat ramp. Then what its slope is multiplied by. */
  domeRx: number;
  domeRy: number;
  domeScaleX: number;
  domeScaleY: number;
  glow: number;
  edge: number;
  /** Where along the light's axis the glow starts, and over how much it rises. */
  glowThreshold: number;
  glowRange: number;
  glowExponent: number;
  edgeExponent: number;
  /** The light's axis, a unit vector. */
  lightX: number;
  lightY: number;
}

/** The furthest the lens's light takes a pixel towards white (the engine's `specularAlpha`). */
export const THUMB_OPTICS_LIGHT = 0.52;

/** Red and green are looked up this much further along the bend per unit of chroma; blue not at all. */
export const THUMB_CHROMA_RED = 0.2;
export const THUMB_CHROMA_GREEN = 0.1;

/** `tanh` of anything past this is 1 in single precision; the GPU must not be asked for more. */
const ERF_REACH = 10;

/**
 * The fold cap measures the field's slope the way the engine measures a
 * map's: between neighbours on a grid this many cells across.
 */
const FOLD_GRID = 128;

const limited = (key: keyof ThumbOpticsLook, value: number, max = Infinity): number => {
  const limit = LENS_PARAM_LIMITS[key];
  return Math.min(Math.max(value, limit.min), Math.min(limit.max, max));
};

/** A look's colour separation, inside `LensParams.chroma`'s range. */
export function thumbChroma(look: Pick<GlassThumbLook, "chroma">): number {
  return Number.isFinite(look.chroma) ? limited("chroma", look.chroma) : 0;
}

/** A look's blur, CSS px, inside `LensParams.blur`'s range. */
export function thumbBlur(look: Pick<GlassThumbLook, "blur">): number {
  const { min, max } = LENS_PARAM_LIMITS.blur;
  return Number.isFinite(look.blur) ? Math.min(Math.max(look.blur, min), max) : 0;
}

const lastResolved = new Map<string, ThumbOptics | null>();
const REMEMBERED = 16;

/**
 * The library's lens for this look over this box. Null when the look leaves
 * it off (no displacement, no glow, no edge): the thumb is then drawn
 * exactly as it is without it. Remembers its last answers: a thumb held
 * still asks for the same one every frame.
 */
export function resolveThumbOptics(look: ThumbOpticsLook, box: ThumbOpticsBox): ThumbOptics | null {
  const key = [
    box.hx,
    box.hy,
    box.radius,
    look.scaleX,
    look.scaleY,
    look.chroma,
    look.glow,
    look.edge,
    look.depth,
    look.dome,
    look.splay,
    look.glowSpread,
    look.glowExponent,
    look.edgeExponent,
    look.specularRotation,
    look.maxSlope,
  ].join("|");
  const known = lastResolved.get(key);
  if (known !== undefined) return known;
  const resolved = buildThumbOptics(look, box);
  if (lastResolved.size >= REMEMBERED) lastResolved.delete(lastResolved.keys().next().value as string);
  lastResolved.set(key, resolved);
  return resolved;
}

function buildThumbOptics(look: ThumbOpticsLook, box: ThumbOpticsBox): ThumbOptics | null {
  for (const value of Object.values(look)) if (!Number.isFinite(value)) return null;
  if (!(box.hx > 0) || !(box.hy > 0)) return null;
  const scaleX = limited("scaleX", look.scaleX);
  const scaleY = limited("scaleY", look.scaleY);
  const glow = limited("glow", look.glow);
  const edge = limited("edge", look.edge);
  if (scaleX === 0 && scaleY === 0 && glow === 0 && edge === 0) return null;

  const halfW = box.hx;
  const halfH = box.hy;
  const minSide = 2 * Math.min(halfW, halfH);
  const dome = limited("dome", look.dome);
  const constants = dome > 0 ? computeDomeConstants(dome, halfW, halfH) : null;
  const glowSpread = limited("glowSpread", look.glowSpread);
  const rotation = (limited("specularRotation", look.specularRotation) * Math.PI) / 180;
  const optics: ThumbOptics = {
    halfW,
    halfH,
    radius: Math.min(Math.max(0, box.radius), halfW, halfH),
    scaleX,
    scaleY,
    depth: limited("depth", look.depth, minSide),
    splay: limited("splay", look.splay),
    domeRx: constants ? constants.rx : 0,
    domeRy: constants ? constants.ry : 0,
    domeScaleX: constants ? constants.scaleX : 0,
    domeScaleY: constants ? constants.scaleY : 0,
    glow,
    edge,
    glowThreshold: (1 - glowSpread) * Math.SQRT2,
    glowRange: glowSpread * Math.SQRT2,
    glowExponent: limited("glowExponent", look.glowExponent),
    edgeExponent: limited("edgeExponent", look.edgeExponent),
    lightX: Math.cos(rotation),
    lightY: Math.sin(rotation),
  };

  if (scaleX !== 0 || scaleY !== 0) {
    const capped = clampScalesForMap({
      texelSlope: thumbOpticsSlope(optics),
      mapWidth: FOLD_GRID,
      mapHeight: FOLD_GRID,
      spanWidth: 2 * halfW,
      spanHeight: 2 * halfH,
      scaleX,
      scaleY,
      chroma: thumbChroma(look),
      maxSlope: limited("maxSlope", look.maxSlope),
    });
    optics.scaleX = capped.scaleX;
    optics.scaleY = capped.scaleY;
  }
  return optics;
}

/** Forgets the remembered answers. Tests count the work a new one takes. */
export function resetThumbOpticsForTests(): void {
  lastResolved.clear();
}

const field = new Float64Array(4);

/**
 * The lens at a point (px from the box's centre). `out[0]` and `out[1]`:
 * the share of the displacement there, -1..1 along x and y (what a map
 * holds in its red and green, about one half). `out[2]`: the light, 0..1.
 * `out[3]`: 1 inside the lens, 0 outside, where the rest is 0.
 */
export function thumbOpticsField(o: ThumbOptics, x: number, y: number, out: Float64Array): void {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  const outer = roundedRectSdf(x, y, o.halfW, o.halfH, o.radius);
  if (outer >= 0) return;
  out[3] = 1;

  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const baseX = Math.min(Math.max(x / o.halfW, -1), 1);
  const baseY = Math.min(Math.max(y / o.halfH, -1), 1);
  let gx = o.domeRx > 0 ? Math.sign(x) * domeGradient(ax, o.domeRx, o.domeScaleX) : baseX;
  let gy = o.domeRy > 0 ? Math.sign(y) * domeGradient(ay, o.domeRy, o.domeScaleY) : baseY;

  if (o.splay < 0.999) {
    // Near an edge the bend turns to face it, keeping its length.
    const minHalf = Math.max(1, Math.min(o.halfW, o.halfH));
    const edgeX = Math.max(0, 1 - (o.halfW - ax) / minHalf) * (1 - o.splay);
    const edgeY = Math.max(0, 1 - (o.halfH - ay) / minHalf) * (1 - o.splay);
    const before = Math.hypot(gx, gy);
    gx *= 1 - edgeY;
    gy *= 1 - edgeX;
    const after = Math.hypot(gx, gy);
    if (after > 0.001) {
      gx *= before / after;
      gy *= before / after;
    }
  }

  // The displacement falls away over `depth` px in from the edge.
  const innerHalfW = Math.max(0, o.halfW - o.depth);
  const innerHalfH = Math.max(0, o.halfH - o.depth);
  const innerRadius = Math.max(0, Math.min(o.radius, innerHalfW, innerHalfH));
  const inner = roundedRectSdf(x, y, innerHalfW, innerHalfH, innerRadius);
  const invSigma = o.depth > 0 ? 1 / (o.depth * Math.SQRT2) : 1e6;
  const reach = Math.min(Math.max(1.7724538509 * inner * invSigma, -ERF_REACH), ERF_REACH);
  const falloff = 0.5 * (1 + Math.tanh(reach));
  // A map's byte holds no more than the whole bend either way; a steep dome asks for more.
  out[0] = Math.min(Math.max(gx * falloff, -1), 1);
  out[1] = Math.min(Math.max(gy * falloff, -1), 1);

  const axis = Math.abs(baseX * o.lightX + baseY * o.lightY);
  let light = 0;
  if (o.glow > 0) {
    const t = Math.min(Math.max((axis - o.glowThreshold) / o.glowRange, 0), 1);
    light += o.glow * Math.pow(t, o.glowExponent) * falloff;
  }
  if (o.edge > 0) {
    light += o.edge * Math.max(0, 1 + outer / 3) * Math.pow(axis, o.edgeExponent);
  }
  out[2] = Math.min(1, light);
}

/**
 * What the lens does to a pixel (px from the box's centre): `out[0]` and
 * `out[1]` are how far the scene is looked up from there, px; `out[2]` is
 * how far towards white its light takes the pixel.
 */
export function thumbOpticsAt(o: ThumbOptics, x: number, y: number, out: Float64Array): void {
  thumbOpticsField(o, x, y, field);
  out[0] = -0.5 * field[0] * o.scaleX;
  out[1] = -0.5 * field[1] * o.scaleY;
  out[2] = THUMB_OPTICS_LIGHT * field[2];
}

/**
 * The steepest change of the field between neighbouring cells inside the
 * lens, per cell: exactly what `computeLensMapTexelSlope` reads off the
 * engine's map of `FOLD_GRID` texels a side, without making the map. The
 * field mirrors about both axes, so one quadrant and the cells across its
 * inner edges are enough.
 */
export function thumbOpticsSlope(o: ThumbOptics): { x: number; y: number } {
  const half = FOLD_GRID / 2;
  const cells = half + 1;
  const along = new Float64Array(cells * cells);
  const across = new Float64Array(cells * cells);
  const inside = new Uint8Array(cells * cells);
  const at = new Float64Array(4);
  for (let py = 0; py < cells; py += 1) {
    const y = ((py + 0.5) / FOLD_GRID) * (2 * o.halfH) - o.halfH;
    for (let px = 0; px < cells; px += 1) {
      const x = ((px + 0.5) / FOLD_GRID) * (2 * o.halfW) - o.halfW;
      thumbOpticsField(o, x, y, at);
      const index = py * cells + px;
      // What the map's bytes hold, rounded as they are: the engine's cap reads bytes.
      along[index] = Math.round((0.5 - 0.5 * at[0]) * 255) / 255;
      across[index] = Math.round((0.5 - 0.5 * at[1]) * 255) / 255;
      inside[index] = at[3];
    }
  }
  let maxX = 0;
  let maxY = 0;
  for (let py = 0; py < cells; py += 1) {
    for (let px = 0; px < cells; px += 1) {
      const index = py * cells + px;
      if (!inside[index]) continue;
      if (px + 1 < cells && inside[index + 1]) {
        maxX = Math.max(maxX, Math.abs(along[index + 1] - along[index]));
      }
      if (py + 1 < cells && inside[index + cells]) {
        maxY = Math.max(maxY, Math.abs(across[index + cells] - across[index]));
      }
    }
  }
  return { x: maxX, y: maxY };
}
