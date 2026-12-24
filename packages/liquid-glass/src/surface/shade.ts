/**
 * The surface pass, one pixel at a time: the TypeScript twin of the
 * `SURFACE` variant of `src/render/shaders/thumb.frag.glsl` (composeSurface).
 * Used to draw surfaces without WebGL2, and as the oracle the shader is
 * tested against.
 *
 * Ported from unzoid/liquid-glass's glass.frag.glsl (groundAt and bodyColor
 * for a lone body, and what they call), MIT, © 2026 Glass HQ, © 2026 unzoid;
 * see THIRD_PARTY_NOTICES.md. Names follow that shader.
 *
 * Not ported, and off unless asked for: the library's own lens
 * (../thumb/optics.ts), its colour separation, and a glass tint
 * (../thumb/tint.ts), laid over the surface as they are over a thumb.
 *
 * Coordinates are CSS px in the scene, y down.
 */

import {
  THUMB_CHROMA_GREEN,
  THUMB_CHROMA_RED,
  resolveThumbOptics,
  thumbChroma,
  thumbOpticsAt,
  type ThumbOptics,
} from "../thumb/optics";
import {
  coverage,
  gaussianEdge,
  rimCoverage,
  smoothstep,
  thumbShapeDistance,
  type ThumbField,
  type ThumbSceneSampler,
  type ThumbShape,
} from "../thumb/shade";
import { thumbGlowAt } from "../thumb/tint";
import type { GlassSurfaceDraw, GlassSurfaceLook } from "./look";

const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;
const BEVEL = 1.2;
const SHADE_DEPTH = 18;
const SHEEN_DEPTH = 6;
const SHADE = 0.019;

const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** How far the rim pulls a point inward, `within` px inside an edge of this corner radius. */
export function surfaceRimPull(
  look: Pick<GlassSurfaceLook, "bezel" | "pull" | "falloff">,
  within: number,
  radius: number,
): number {
  const band = clamp(look.bezel, 1, radius);
  const depth = clamp(within / band, 0, 1);
  // Past the band the pull is 0: the whole interior. Never outward, and never a falloff
  // under 0.5 (the limits the look is drawn with).
  return depth < 1 ? radius * Math.max(0, look.pull) * Math.pow(1 - depth, Math.max(0.5, look.falloff)) : 0;
}

const sampled = new Float32Array(3);
const ours = new Float64Array(3);
const scratchField: ThumbField = { d: 0, nx: 0, ny: -1, r: 0 };

/**
 * Shades one pixel of the surface pass. `out` receives premultiplied RGBA
 * in 0..1: the glass inside the shape; outside, the hairline (black) and
 * the shadow (black, or a tint's colour) with the alpha that darkens
 * whatever is behind by the right amount, so the result can sit over the
 * live page.
 *
 * `sample` reads the backdrop as the glass sees it: frosted. `pixel` is the
 * size of one output pixel in CSS px (1 / the pixel ratio). The light comes
 * from straight above.
 */
export function shadeSurfacePixel(
  px: number,
  py: number,
  shape: ThumbShape,
  surface: GlassSurfaceDraw,
  pixel: number,
  sample: ThumbSceneSampler,
  out: Float32Array,
  optics: ThumbOptics | null = resolveThumbOptics(surface.look, shape),
): void {
  const look = surface.look;
  const tint = surface.tint ?? null;
  const alpha = clamp(surface.alpha ?? 1, 0, 1);
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  // A lone body's distance is never less than how far the point is outside its box: beyond
  // the hairline only the shadow remains.
  const outX = Math.abs(px - shape.cx) - shape.hx;
  const outY = Math.abs(py - shape.cy) - shape.hy;
  const f = scratchField;
  let cover = 0;
  let hair = 0;
  if (Math.max(outX, outY) <= look.hairlineWidth + 2 * pixel + 0.0625) {
    thumbShapeDistance(shape, look.smoothing, px, py, f, look.bezel);
    cover = coverage(f.d, pixel) * alpha;
    // Darken only the part of the pixel occupied by the outer hairline.
    const band = rimCoverage(f.d, look.hairlineWidth, pixel);
    if (band > 0) {
      const flank = 1 - Math.abs(f.ny);
      const strength = look.hairline * mix(look.hairlineCap, 1, flank);
      sample(px, py, sampled);
      const luma = sampled[0] * LUMA_R + sampled[1] * LUMA_G + sampled[2] * LUMA_B;
      hair = band * Math.min(strength / Math.max(luma, 0.35), 0.9) * alpha;
    }
  }
  const d = f.d;
  const nx = f.nx;
  const ny = f.ny;

  // The shadow fills the remaining area outside both the face and the hairline.
  let thrown = 0;
  const strength = tint ? look.shadow * tint.shadowScale : look.shadow;
  if (strength > 0 && cover < 1) {
    const castDistance =
      thumbShapeDistance(shape, look.smoothing, px - look.shadowX, py - look.shadowY) - look.shadowSpread;
    const sigma = look.shadowBlur / 2;
    const shade = sigma > 0 ? 1 - gaussianEdge(castDistance / sigma) : coverage(castDistance, pixel);
    thrown = clamp((1 - cover - hair) * strength * shade * alpha, 0, 1);
  }
  // Around the glass: black, or the tint's shadow colour beside a black hairline.
  if (tint) {
    out[0] = tint.shadow[0] * thrown;
    out[1] = tint.shadow[1] * thrown;
    out[2] = tint.shadow[2] * thrown;
  }
  out[3] = cover + hair + thrown;
  if (cover <= 0) return;

  // The body. The rim bends what is behind it inward, red and blue apart.
  const within = Math.max(-d, 0);
  const radius = Math.max(Math.min(f.r, Math.min(shape.hx, shape.hy)), 1);
  const pull = surfaceRimPull(look, within, radius);
  const spread = (clamp(look.dispersion, 0, 1) * pull) / Math.max(radius * look.pull, 1e-3);
  let shiftX = -nx * pull;
  let shiftY = -ny * pull;
  let light = 0;
  if (optics) {
    // The library's own lens, over the surface's bend.
    thumbOpticsAt(optics, px - shape.cx, py - shape.cy, ours);
    shiftX += ours[0];
    shiftY += ours[1];
    light = ours[2];
  }
  const chroma = thumbChroma(look);
  let r: number;
  let g: number;
  let b: number;
  if (spread <= 1e-3 && chroma <= 0) {
    sample(px + shiftX, py + shiftY, sampled);
    r = sampled[0];
    g = sampled[1];
    b = sampled[2];
  } else {
    // Red is looked up short of the bend and blue past it; the library's colour separation
    // then takes red and green further along the whole bend.
    const red = 1 - spread + THUMB_CHROMA_RED * chroma;
    const green = 1 + THUMB_CHROMA_GREEN * chroma;
    const blue = 1 + spread;
    sample(px + shiftX * red, py + shiftY * red, sampled);
    r = sampled[0];
    sample(px + shiftX * green, py + shiftY * green, sampled);
    g = sampled[1];
    sample(px + shiftX * blue, py + shiftY * blue, sampled);
    b = sampled[2];
  }
  const kept = 1 - clamp(look.dim, 0, 1);
  r *= kept;
  g *= kept;
  b *= kept;

  // The face's tone: a milky lift of the darks and a gain on luma, then saturation around
  // the toned luma. Clear glass (no lift) is the identity.
  if (look.lift !== 0) {
    const l = r * LUMA_R + g * LUMA_G + b * LUMA_B;
    const toned = look.lift + l * (look.gain - look.curve * l);
    // Recover subtle colours lost to frost, easing off on vivid pixels before channels clip.
    const vivid = Math.max(r, g, b) - Math.min(r, g, b);
    const saturation = look.saturation * (1 - 0.38 * smoothstep(0.12, 0.72, vivid));
    r = clamp(toned + (r - l) * saturation, 0, 1);
    g = clamp(toned + (g - l) * saturation, 0, 1);
    b = clamp(toned + (b - l) * saturation, 0, 1);
  }

  // Coloured glass keeps some of the light and dark of what is behind it.
  if (look.tintColor > 0) {
    const share = 0.75 + 0.5 * (r * LUMA_R + g * LUMA_G + b * LUMA_B);
    r = mix(r, clamp(look.tintColorR * share, 0, 1), look.tintColor);
    g = mix(g, clamp(look.tintColorG * share, 0, 1), look.tintColor);
    b = mix(b, clamp(look.tintColorB * share, 0, 1), look.tintColor);
  }

  if (tint) {
    // A glass tint over the face: saturation, the fill, the highlight over the fill.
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

  // The library's lens's light, then the light a press gathers: both towards white.
  const lit = light + (1 - light) * clamp(surface.light ?? 0, 0, 1) * look.pressLight;
  if (lit > 0) {
    r += (1 - r) * lit;
    g += (1 - g) * lit;
    b += (1 - b) * lit;
  }

  // The lighting on the face: a faint shade inside the lit edge and along the flanks, a sheen
  // screen-blended just inside the top and bottom, and two thin specular rims on the bevel.
  if (d > -SHADE_DEPTH) {
    const facing = -ny;
    const alignment = Math.abs(facing);
    // Only one of the opposing lights contributes at a time.
    const shine = alignment * alignment * alignment;
    const flank = 1 - alignment;
    const bump = smoothstep(0, 7, within) * (1 - smoothstep(7, SHADE_DEPTH, within));
    const flankBand = 1 - smoothstep(5, 17, within);
    const keep = 1 - (SHADE * Math.max(facing, 0) * bump + SHADE * flank * flankBand);
    // Keep the highlight's weight relative to the covered part of the pixel.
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
    const band = Math.min(1, rimCoverage(-d, 1, pixel) / Math.max(coverage(d, pixel), 1e-4));
    const amount = band * tint.border[3];
    r = mix(r, tint.border[0], amount);
    g = mix(g, tint.border[1], amount);
    b = mix(b, tint.border[2], amount);
  }

  out[0] += r * cover;
  out[1] += g * cover;
  out[2] += b * cover;
}
