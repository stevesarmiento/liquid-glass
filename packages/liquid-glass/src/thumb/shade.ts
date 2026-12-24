/**
 * The thumb pass, one pixel at a time: what `thumb.frag.glsl` computes on
 * the GPU, in TypeScript. The CPU canvas draws with it when there is no
 * WebGL2, and the tests hold the shader to it.
 *
 * Ported from unzoid/liquid-glass's `glass.frag.glsl` (`composeThumb` and
 * what it calls), MIT, © 2026 Glass HQ, © 2026 unzoid; see
 * THIRD_PARTY_NOTICES.md. Names follow that shader so the two can be read
 * side by side. Keep this file and `thumb.frag.glsl` in step.
 *
 * Coordinates are CSS px in the scene the lens sits in, y down.
 *
 * Not ported: the library's own lens (`./optics`), which a look can lay
 * over the thumb's, the colour separation along the whole bend, and a glass
 * tint (`./tint`).
 */

import { THUMB_REST_RIM, thumbFit, type GlassThumbLens } from "./look";
import {
  THUMB_CHROMA_GREEN,
  THUMB_CHROMA_RED,
  resolveThumbOptics,
  thumbChroma,
  thumbOpticsAt,
  type ThumbOptics,
} from "./optics";
import { thumbGlowAt } from "./tint";

/** Reads the scene behind the glass at a CSS position: straight RGB, 0..1, into `out`. */
export type ThumbSceneSampler = (x: number, y: number, out: Float32Array) => void;

/** The lens box in the scene: its centre, half size and corner radius. */
export interface ThumbShape {
  cx: number;
  cy: number;
  hx: number;
  hy: number;
  radius: number;
}

const SQUIRCLE = 0.8125;
const HALF_PI = 1.5707963;
const QUARTER_PI = 0.7853982;
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;
const BEVEL = 1.2;
const SHADE_DEPTH = 18;
const SHEEN_DEPTH = 6;
const SHADE = 0.019;
/** The hairline sits within the measured diameter. */
const EDGE_INSET = 0.5;

const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** The integral of a unit Gaussian up to `x` (0 far left, 1 far right). */
export function gaussianEdge(x: number): number {
  const a = Math.abs(x) * 0.70710678;
  const t = 1 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  const e = 1 - 1 / (t * t * t * t);
  return 0.5 * (1 + Math.sign(x) * e);
}

/**
 * A corner's transition of smoothing `s`, at polar angle `psi` from the
 * edge's own axis: rho / r in `out[0]` and its derivative with psi in
 * `out[1]`. psi runs from the arc's end (pi/2 - pi/4 s) to the edge
 * (pi/2 + atan s).
 */
function transition(s: number, psi: number, out: Float64Array): void {
  const pa = HALF_PI - QUARTER_PI * s;
  out[0] = 1;
  out[1] = 0;
  if (s >= 1e-3 && psi > pa) {
    const span = HALF_PI + Math.atan(s) - pa;
    const invSpan = 1 / span;
    const root = Math.sqrt(1 + s * s);
    const m1 = s * root * span;
    const s2 = s * s;
    const k1 = s2 * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
    const k2 = s2 * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
    const u = clamp((psi - pa) * invSpan, 0, 1);
    const u2 = u * u;
    const v = 1 - u;
    const rootMinus1 = root - 1;
    const hermite = 1 + u2 * ((3 - 2 * u) * rootMinus1 + (u - 1) * m1);
    const dHermite = u * (6 * v * rootMinus1 + (3 * u - 2) * m1);
    const bump = u2 * v * v;
    const dBump = 2 * u * v * v - 2 * u2 * v;
    out[0] = hermite + k1 * bump + k2 * bump * u;
    out[1] = (dHermite + k1 * dBump + k2 * (dBump * u + bump)) * invSpan;
  }
}

/** The signed distance to a shape (negative inside) and the outward normal of its nearest edge. */
export interface ThumbField {
  d: number;
  nx: number;
  ny: number;
  /** The corner radius the shape really has (never more than its half short side). */
  r: number;
}

const scratchCurve = new Float64Array(2);

/**
 * Signed distance to the shape, and (when `field` is given) the outward
 * normal of its nearest edge. Exact along the straight edges; in a corner,
 * the distance to the curve along its normal, to first order, and never
 * deeper than the nearest edge's line.
 */
export function thumbShapeDistance(
  shape: ThumbShape,
  smoothing: number,
  px: number,
  py: number,
  field?: ThumbField,
  /** How deep the rim's bend runs, px: the normal leans over about a third of it. */
  bezel: number = THUMB_REST_RIM.bezel,
): number {
  const relX = px - shape.cx;
  const relY = py - shape.cy;
  const hx = shape.hx;
  const hy = shape.hy;
  const r = Math.min(shape.radius, Math.min(hx, hy));
  const most = SQUIRCLE * clamp(smoothing, 0, 1);
  // Smoothing along the horizontal edge (it eases into the top or bottom) and the vertical one.
  const sTop = r > 1e-3 ? clamp(hx / r - 1, 0, most) : 0;
  const sSide = r > 1e-3 ? clamp(hy / r - 1, 0, most) : 0;
  const sideX = relX < 0 ? -1 : 1;
  const sideY = relY < 0 ? -1 : 1;
  const qx = relX * sideX - (hx - r);
  const qy = relY * sideY - (hy - r);
  const edge = Math.max(qx, qy) - r;
  const span = Math.hypot(qx, qy);
  let d = edge;
  let nx = 0;
  let ny = -1;
  // The corner lies between the rays (1, -sSide) and (-sTop, 1).
  const inCurve = r > 1e-3 && span > 1e-4 && qy >= -sSide * qx && qx >= -sTop * qy;
  if (inCurve) {
    const ux = qx / span;
    const uy = qy / span;
    if (sTop < 1e-3 && sSide < 1e-3) {
      // Circular on both sides, the curve is the arc itself.
      nx = ux * sideX;
      ny = uy * sideY;
      d = Math.max(span - r, edge);
    } else {
      const phi = Math.atan2(qy, qx);
      // The top's transition is measured from the x axis, the side's (mirrored) from the y axis.
      const useTop = phi > QUARTER_PI;
      transition(useTop ? sTop : sSide, useTop ? phi : HALF_PI - phi, scratchCurve);
      const rho = r * scratchCurve[0];
      const slope = (useTop ? scratchCurve[1] : -scratchCurve[1]) / scratchCurve[0];
      const invStretch = 1 / Math.sqrt(1 + slope * slope);
      nx = (ux - slope * -uy) * invStretch * sideX;
      ny = (uy - slope * ux) * invStretch * sideY;
      d = Math.max((span - rho) * invStretch, edge);
    }
  } else if (field) {
    if (Math.max(qx, qy) > 0) {
      // Beside one straight edge.
      nx = qx > qy ? sideX : 0;
      ny = qx > qy ? 0 : sideY;
    } else {
      // Along the straight edges, lean towards every edge that is nearly as close, so the bend
      // turns smoothly around tight corners instead of folding along the diagonal.
      const lean = Math.max(bezel * 0.35, 1);
      const most2 = Math.max(qx, qy);
      const wx = Math.exp((qx - most2) / lean) * sideX;
      const wy = Math.exp((qy - most2) / lean) * sideY;
      const length = Math.hypot(wx, wy);
      nx = wx / length;
      ny = wy / length;
    }
  }
  if (field) {
    field.d = d;
    field.nx = nx;
    field.ny = ny;
    field.r = r;
  }
  return d;
}

/** A soft pixel footprint: 1 inside, 0 outside, a ramp across the edge. */
export function coverage(d: number, pixel: number): number {
  return 1 - smoothstep(-0.8 * pixel, 0.8 * pixel, d);
}

/**
 * Coverage of a thin stroke that fades from the boundary toward positive d:
 * the average of three nested strokes, less the silhouette, so the stroke
 * never overlaps the opposite side.
 */
export function rimCoverage(d: number, width: number, pixel: number): number {
  let stroke = 0;
  if (d > -0.8 * pixel && d < width + 0.8 * pixel) {
    const inner = coverage(d - width * 0.173, pixel);
    const middle = coverage(d - width * 0.5, pixel);
    const outer = coverage(d - width * 0.827, pixel);
    stroke = Math.max((7 * (inner + outer) + 16 * middle) / 30 - coverage(d, pixel), 0);
  }
  return stroke;
}

/** How far the resting rim pulls a point inward, `within` px inside an edge of this corner radius. */
function rimPull(within: number, radius: number): number {
  const band = clamp(THUMB_REST_RIM.bezel, 1, radius);
  const depth = clamp(within / band, 0, 1);
  return depth < 1 ? radius * THUMB_REST_RIM.pull * Math.pow(1 - depth, THUMB_REST_RIM.falloff) : 0;
}

const sampleA = new Float32Array(3);
const sampleB = new Float32Array(3);
const ours = new Float64Array(3);
const scratchField: ThumbField = { d: 0, nx: 0, ny: -1, r: 0 };

/**
 * Shades one pixel of the thumb pass. `out` receives premultiplied RGBA in
 * 0..1: opaque glass inside the lens; outside, black with the alpha of the
 * hairline and the shadow, so the result can sit over the live page.
 *
 * `pixel` is the size of one output pixel in CSS px (1 / the pixel ratio).
 * The light comes from straight above.
 */
export function shadeThumbPixel(
  px: number,
  py: number,
  shape: ThumbShape,
  lens: GlassThumbLens,
  pixel: number,
  sample: ThumbSceneSampler,
  out: Float32Array,
  optics: ThumbOptics | null = resolveThumbOptics(lens.look, shape),
): void {
  const look = lens.look;
  const tint = lens.tint ?? null;
  const toggle = lens.kind === "switch";
  const dark = look.dark;
  const lightX = 0;
  const lightY = -1;
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  // A resting lens draws nothing beyond its own box and hairline.
  if (lens.lift <= 0) {
    const outX = Math.abs(px - shape.cx) - shape.hx;
    const outY = Math.abs(py - shape.cy) - shape.hy;
    if (Math.max(outX, outY) > look.hairlineWidth + 2 * pixel + 0.0625) return;
  }

  const f = scratchField;
  thumbShapeDistance(shape, look.smoothing, px, py, f);
  const d = f.d + EDGE_INSET;
  const nx = f.nx;
  const ny = f.ny;
  const alpha = clamp(lens.alpha, 0, 1);
  const cover = coverage(d, pixel) * alpha;
  const halfMin = Math.max(Math.min(shape.hx, shape.hy), 1);
  const fit = thumbFit(halfMin);
  const lift = clamp(lens.lift, 0, 1);

  // A lifted lens casts a soft ring of shadow just past its edge, and a hairline around it so
  // it floats clear on light and dark backdrops alike.
  let shade = 0;
  // How much of that is the ring's: a tint colours the ring, not the hairline over it.
  let ring = 0;
  if (lift > 0 && cover < 1) {
    const sigma = Math.max(look.shadowBlur * fit, 1e-3);
    const drop = thumbShapeDistance(shape, look.smoothing, px, py - look.shadowOffset * fit);
    const width = Math.min(look.shadowWidth * fit, halfMin * 0.9);
    const thrown = gaussianEdge((drop + width) / sigma) - gaussianEdge(drop / sigma);
    const strength = tint ? look.shadow * tint.shadowScale : look.shadow;
    shade = clamp(strength * lift * alpha * thrown * (1 - cover), 0, 1);
    const weight = 1.45 + 0.6 * Math.abs(ny);
    // The outer hairline: darken only the part of the pixel it occupies.
    let hair = 0;
    const band = rimCoverage(d, look.hairlineWidth, pixel);
    if (band > 0) {
      const flank = 1 - Math.abs(ny);
      const strength = look.hairline * mix(look.hairlineCap, 1, flank);
      sample(px, py, sampleA);
      const luma = sampleA[0] * LUMA_R + sampleA[1] * LUMA_G + sampleA[2] * LUMA_B;
      hair = band * Math.min(strength / Math.max(luma, 0.35), 0.9);
    }
    const line = Math.min(weight * hair, 0.95) * alpha;
    ring = shade * (1 - line);
    shade += line * (1 - shade);
  }
  // Around the lens: black, or the tint's shadow colour under a black hairline.
  if (tint) {
    out[0] = tint.shadow[0] * ring;
    out[1] = tint.shadow[1] * ring;
    out[2] = tint.shadow[2] * ring;
  }

  if (cover <= 0) {
    out[3] = shade;
    return;
  }

  const within = Math.max(-d, 0);
  const size = 2 * halfMin;
  // At rest a thumb bends like a body; lifted it bends like a lens.
  const bodyPull = rimPull(within, Math.max(Math.min(f.r, halfMin), 1));
  let lensShiftX: number;
  let lensShiftY: number;
  let dispersion = 0;
  if (toggle) {
    // At the shoulders the track pinches inward. Ease back to the original
    // sample at the boundary, where the rails meet the undistorted track.
    const depth = clamp(within / halfMin, 0, 1);
    const enter = smoothstep(0, look.enter, depth);
    const bend = (1 - depth) * (1 - depth);
    lensShiftX = nx * look.pinchX * size * bend;
    lensShiftY = ny * look.pinchY * size * bend;
    // The long axis also contracts through the centre. This keeps the end
    // of the track round where the glass normal points straight up or down.
    lensShiftX += look.squeeze * (px - shape.cx);
    lensShiftX *= enter;
    lensShiftY *= enter;
  } else {
    // Hard and only at the very rim, with colour fringes there.
    const lensBand = Math.max(look.rimBand * size, 1);
    const t = clamp(within / lensBand, 0, 1);
    const lensCurve = 1 - Math.sqrt(Math.max(t * (2 - t), 0));
    lensShiftX = -nx * look.rimBend * size * lensCurve;
    lensShiftY = -ny * look.rimBend * size * lensCurve;
    dispersion = look.dispersion * size * lensCurve * lensCurve;
  }
  let shiftX = mix(-nx * bodyPull, lensShiftX, lift);
  let shiftY = mix(-ny * bodyPull, lensShiftY, lift);
  let light = 0;
  if (optics) {
    // The library's own lens comes in over the thumb's as the thumb lifts.
    thumbOpticsAt(optics, px - shape.cx, py - shape.cy, ours);
    shiftX += ours[0] * lift;
    shiftY += ours[1] * lift;
    light = ours[2] * lift;
  }
  const atX = px + shiftX;
  const atY = py + shiftY;
  const split = mix(THUMB_REST_RIM.dispersion * bodyPull, dispersion, lift);
  const fringed = !toggle && Math.abs(split) > 0.01;
  const chroma = thumbChroma(look);
  let r: number;
  let g: number;
  let b: number;
  if (chroma > 0) {
    // Red and green are looked up further along the whole bend than blue.
    const fringeX = fringed ? nx * split : 0;
    const fringeY = fringed ? ny * split : 0;
    const red = 1 + THUMB_CHROMA_RED * chroma;
    const green = 1 + THUMB_CHROMA_GREEN * chroma;
    sample(px + shiftX * red - fringeX, py + shiftY * red - fringeY, sampleA);
    r = sampleA[0];
    sample(px + shiftX * green, py + shiftY * green, sampleA);
    g = sampleA[1];
    sample(atX + fringeX, atY + fringeY, sampleA);
    b = sampleA[2];
  } else if (fringed) {
    sample(atX - nx * split, atY - ny * split, sampleA);
    r = sampleA[0];
    sample(atX, atY, sampleA);
    g = sampleA[1];
    sample(atX + nx * split, atY + ny * split, sampleA);
    b = sampleA[2];
  } else {
    sample(atX, atY, sampleA);
    r = sampleA[0];
    g = sampleA[1];
    b = sampleA[2];
  }

  if (light > 0) {
    r = mix(r, 1, light);
    g = mix(g, 1, light);
    b = mix(b, 1, light);
  }

  if (tint) {
    // The body of the glass: what is seen through it saturated, the fill over that, the
    // tint's highlight over the fill. The thumb's own lighting falls on the result.
    const luma = r * LUMA_R + g * LUMA_G + b * LUMA_B;
    r = clamp(mix(luma, r, tint.saturation), 0, 1);
    g = clamp(mix(luma, g, tint.saturation), 0, 1);
    b = clamp(mix(luma, b, tint.saturation), 0, 1);
    r = mix(r, tint.fill[0], tint.fill[3]);
    g = mix(g, tint.fill[1], tint.fill[3]);
    b = mix(b, tint.fill[2], tint.fill[3]);
    if (tint.glow[3] > 0) {
      const amount = thumbGlowAt(tint, px - shape.cx, py - shape.cy, shape.hx, shape.hy) * tint.glow[3];
      r = mix(r, tint.glow[0], amount);
      g = mix(g, tint.glow[1], amount);
      b = mix(b, tint.glow[2], amount);
    }
  }

  // The face: the whole of it catches light. Keep saturated fills vivid through the glass,
  // with a soft band of shade under the lit shoulder and at the ends.
  {
    const depth = within / halfMin;
    const facing = nx * lightX + ny * lightY;
    const flank = 1 - Math.abs(facing);
    const shoulder = smoothstep(0, 0.5, depth) * (1 - smoothstep(0.5, 0.94, depth));
    let shoulderShade = Math.max(facing, 0) * shoulder;
    const ends = flank * (1 - smoothstep(0.16, 0.56, depth));
    const luma = r * LUMA_R + g * LUMA_G + b * LUMA_B;
    r = mix(r, 1, look.veil) + look.vivid * (r - luma);
    g = mix(g, 1, look.veil) + look.vivid * (g - luma);
    b = mix(b, 1, look.veil) + look.vivid * (b - luma);
    if (toggle) {
      // Let dark backdrops keep their reflected light between the rail and rim.
      shoulderShade *= smoothstep(0.08, 0.26, r * LUMA_R + g * LUMA_G + b * LUMA_B);
    }
    const keep = 1 - look.shoulderShade * shoulderShade - look.endShade * ends;
    r = Math.max(Math.min(r, 1) * keep - 0.032 * shoulderShade, 0);
    g = Math.max(Math.min(g, 1) * keep - 0.032 * shoulderShade, 0);
    b = Math.max(Math.min(b, 1) * keep - 0.032 * shoulderShade, 0);
  }

  if (toggle && within < 1.2 + pixel) {
    // The rim reflects the backdrop beside it, sampled apart from the transmitted image.
    const bevel = rimCoverage(-d, 1.2, pixel) / Math.max(coverage(d, pixel), 1e-4);
    // Interpolate the light caught by the two shoulders along the flatter
    // edge. Follow the local colour again as the rim turns around each end.
    const reach = Math.max(0.28 * size * Math.abs(ny), pixel);
    const x = px - shape.cx;
    const y = py - ny * (0.135 * size);
    sample(Math.min(px, shape.cx - reach), y, sampleA);
    sample(Math.max(px, shape.cx + reach), y, sampleB);
    const across = smoothstep(-reach, reach, x);
    const amount = bevel * Math.abs(ny) * lift * look.reflect;
    r = mix(r, mix(sampleA[0], sampleB[0], across), amount);
    g = mix(g, mix(sampleA[1], sampleB[1], across), amount);
    b = mix(b, mix(sampleA[2], sampleB[2], across), amount);
  }

  // The lighting on the face: a faint shade inside the lit edge and along the flanks, a sheen
  // screen-blended just inside the top and bottom, and two thin specular rims on the bevel.
  if (d > -SHADE_DEPTH) {
    const facing = nx * lightX + ny * lightY;
    const alignment = Math.abs(facing);
    // Only one of the opposing lights contributes at a time.
    const shine = alignment * alignment * alignment;
    const flank = 1 - alignment;
    const bump = smoothstep(0, 7, within) * (1 - smoothstep(7, SHADE_DEPTH, within));
    const flankBand = 1 - smoothstep(5, 17, within);
    const keep = 1 - (SHADE * Math.max(facing, 0) * bump + SHADE * flank * flankBand);
    const bevel = rimCoverage(-d, 0.85 * BEVEL, pixel) / Math.max(coverage(d, pixel), 1e-4);
    const gleam = look.shine * shine * bevel;
    const carried = 1 - clamp(within / SHEEN_DEPTH, 0, 1);
    const sheen = look.sheen * shine * carried;
    r *= keep;
    g *= keep;
    b *= keep;
    r = Math.min(r + (1 - r) * sheen + gleam, 1);
    g = Math.min(g + (1 - g) * sheen + gleam, 1);
    b = Math.min(b + (1 - b) * sheen + gleam, 1);
  }

  if (tint && tint.border[3] > 0) {
    // The tint's border: a band 1 px wide just inside the edge, over the lighting.
    // No more than the whole of what the lens covers (the division can round past it).
    const band = Math.min(1, rimCoverage(-d, 1, pixel) / Math.max(coverage(d, pixel), 1e-4));
    const amount = band * tint.border[3];
    r = mix(r, tint.border[0], amount);
    g = mix(g, tint.border[1], amount);
    b = mix(b, tint.border[2], amount);
  }

  // The outermost pixel of the face is a touch darker.
  const rim = rimCoverage(-d, pixel * 0.9, pixel) / Math.max(coverage(d, pixel), 1e-4);
  const rimKeep = 1 - rim * mix(look.rimShade, look.rimShade * (1 - Math.abs(ny)), dark);
  r *= rimKeep;
  g *= rimKeep;
  b *= rimKeep;

  out[0] = r * cover + out[0] * (1 - cover);
  out[1] = g * cover + out[1] * (1 - cover);
  out[2] = b * cover + out[2] * (1 - cover);
  out[3] = cover + shade * (1 - cover);
}
