import { MERGED_ALPHA_DISTANCE_RANGE } from "../../engine/merged";
import { parseCssColor, type GlassTint } from "../../render/tints";
import type { WebglGlassChrome } from "../../render/webgl/renderer";

/**
 * The glass chrome of merged lenses (fill, border, rim highlight, interior
 * glow, saturation, drop shadow), worked out from a resolved tint.
 */

/**
 * CSS reference for the merged chrome's drop shadow: the playground's
 * `.glassChrome` uses `box-shadow: 0 18px 48px <tint shadow>`.
 */
const CSS_SHADOW_OFFSET_Y = 18;
const CSS_SHADOW_BLUR = 48;
/**
 * The shader reads the shadow's distance from the merged map's alpha band,
 * which saturates at ±MERGED_ALPHA_DISTANCE_RANGE px from the blob edge —
 * beyond it the decoded distance is constant and the shadow would clip into a
 * hard-edged ring. Scale the CSS geometry (offset 18px + blur 48px = 66px of
 * extent) uniformly so |offset| + blur fits the band exactly: with a 40px
 * band that yields ≈10.9px offset and ≈29.1px blur.
 */
const MERGED_SHADOW_SCALE = MERGED_ALPHA_DISTANCE_RANGE / (CSS_SHADOW_OFFSET_Y + CSS_SHADOW_BLUR);
const MERGED_SHADOW_OFFSET: [number, number] = [0, CSS_SHADOW_OFFSET_Y * MERGED_SHADOW_SCALE];
const MERGED_SHADOW_BLUR = CSS_SHADOW_BLUR * MERGED_SHADOW_SCALE;
/**
 * Subtle top-rim fallback: presets ship transparent highlights (opacity 0),
 * but the CSS chrome's bright border still catches light at the top, so the
 * shader rim keeps a faint floor instead of going fully flat.
 */
const MIN_RIM_STRENGTH = 0.18;

/**
 * CSS-space unit vector from the element center toward the tint's highlight
 * position. Highlight positions are fractions of the element (0.5, 0.5 =
 * center); a near-center highlight has no meaningful direction, so default to
 * top-light (0, -1).
 */
function lightDirFromHighlight(highlightX: number, highlightY: number): [number, number] {
  const dx = highlightX - 0.5;
  const dy = highlightY - 0.5;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 0.05) return [0, -1];
  return [dx / length, dy / length];
}

/**
 * Rotates a CSS-space direction by `degrees` (clockwise on screen, matching
 * the CSS chrome's `transform: rotate(var(--glass-highlight-rotation))`).
 */
function rotateDir(dir: [number, number], degrees: number): [number, number] {
  if (!Number.isFinite(degrees) || degrees === 0) return dir;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [dir[0] * cos - dir[1] * sin, dir[0] * sin + dir[1] * cos];
}

/** Everything about a tint the chrome depends on, as one string. */
export function chromeKey(tint: GlassTint): string {
  return [
    tint.background,
    tint.border,
    tint.highlight,
    tint.highlightX,
    tint.highlightY,
    tint.highlightRotation,
    tint.highlightSpread,
    tint.highlightCore,
    tint.highlightWidth,
    tint.highlightHeight,
    tint.shadow,
    tint.saturation,
  ].join("|");
}

/**
 * Chrome uniforms for the merged renderers, derived from the resolved
 * tint: fill from `background`, border from `border` (1px band), rim
 * highlight from `highlight` (its alpha is the strength, floored at
 * MIN_RIM_STRENGTH so presets keep a subtle top rim), the lobe shape from
 * highlightSpread/Core/Width/Height, the light direction from the
 * highlight position (center → highlight, top-light fallback) rotated by
 * highlightRotation, backdrop saturation from `saturation`, and the drop
 * shadow color from `shadow` with the CSS-derived (band-capped) geometry.
 */
export function chromeFromTint(tint: GlassTint): WebglGlassChrome {
  const highlight = parseCssColor(tint.highlight);
  const shadow = parseCssColor(tint.shadow);
  return {
    tint: parseCssColor(tint.background) ?? [0, 0, 0, 0],
    border: parseCssColor(tint.border) ?? [0, 0, 0, 0],
    // Match the CSS chrome's `border: 1px solid` (single-lens mode). The
    // shader AA softens both edges of the band, so anything wider reads
    // visibly fatter than the CSS border it replaces.
    borderWidth: 1,
    highlight: highlight ? [highlight[0], highlight[1], highlight[2]] : [1, 1, 1],
    highlightStrength: Math.max(highlight ? highlight[3] : 0, MIN_RIM_STRENGTH),
    lightDir: rotateDir(lightDirFromHighlight(tint.highlightX, tint.highlightY), tint.highlightRotation),
    highlightSpread: tint.highlightSpread,
    highlightCore: tint.highlightCore,
    highlightAniso: [tint.highlightWidth, tint.highlightHeight],
    // Interior glow (the CSS chrome's radial-gradient background layer +
    // blurred ::before hot-spot): color straight from `highlight` (alpha =
    // highlightOpacity, NOT floored — presets with transparent highlights
    // get no interior wash), anchored/sized by the highlight fractions of
    // each lens box, hot-spot rotated by highlightRotation. The gradient
    // stops reuse highlightCore/Spread via the uniforms above.
    glowColor: highlight ?? [1, 1, 1, 0],
    glowAnchor: [tint.highlightX, tint.highlightY],
    glowRadii: [tint.highlightWidth, tint.highlightHeight],
    glowRotation: (tint.highlightRotation * Math.PI) / 180,
    saturation: tint.saturation,
    shadowColor: shadow ?? [0, 0, 0, 0],
    shadowOffset: MERGED_SHADOW_OFFSET,
    shadowBlur: MERGED_SHADOW_BLUR,
  };
}

/** How far the chrome's drop shadow reaches past the blob, in px (0 without one). */
export function chromeShadowReach(chrome: WebglGlassChrome | undefined): number {
  return chrome && chrome.shadowColor && chrome.shadowColor[3] > 0
    ? Math.hypot(chrome.shadowOffset?.[0] ?? 0, chrome.shadowOffset?.[1] ?? 0) + (chrome.shadowBlur ?? 0)
    : 0;
}

export interface ChromeCache {
  /**
   * The chrome for this tint, or undefined without one. Parsed once per tint
   * and handed back by identity after that, so merged drag frames never
   * re-parse CSS colour strings.
   */
  resolve(tint: GlassTint | undefined): WebglGlassChrome | undefined;
  /**
   * Names what the last `resolve` returned: the chrome's key, or "" for no
   * chrome. Part of the merged draw key, so taking the tint away redraws.
   */
  readonly key: string;
}

export function createChromeCache(): ChromeCache {
  let cached: { key: string; chrome: WebglGlassChrome } | null = null;
  let key = "";

  return {
    resolve(tint) {
      if (!tint) {
        // The parsed chrome stays cached for when the tint comes back.
        key = "";
        return undefined;
      }
      key = chromeKey(tint);
      if (cached?.key !== key) cached = { key, chrome: chromeFromTint(tint) };
      return cached.chrome;
    },
    get key() {
      return key;
    },
  };
}
