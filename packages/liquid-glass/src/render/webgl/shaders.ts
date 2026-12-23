/// <reference path="../shaders/glsl.d.ts" />
import glassFragment from "../shaders/glass.frag.glsl?raw";
import quadVertex from "../shaders/quad.vert.glsl?raw";
import thumbFragment from "../shaders/thumb.frag.glsl?raw";
import { shaderSource } from "../shaders/source";

/**
 * Shader sources for the WebGL2 glass pass (the blur stage's shaders and
 * kernel math live in `blur.ts`). The GLSL itself is in `../shaders/`.
 *
 * Everything in this module is free of WebGL calls so it can be unit-tested
 * under jsdom, where no real GL context exists.
 *
 * The fragment shader (`glass.frag.glsl`) mirrors the CPU canvas path
 * (`render-utils.ts`) and the reverse-engineered original's WebGL2 refraction
 * shader (docs/reverse-engineering.md, "WebGL Canvas Layer"):
 *
 * - displacement decode: `(map.rg - 0.5) * ratio`, anisotropy split out of a
 *   shared base scale exactly like `sampleGlassChannel`
 * - per-channel chroma multipliers: R `1 + 0.2 * chroma`, G `1 + 0.1 * chroma`,
 *   B base: three reads of the *blurred* scene, or one when the three scales
 *   are equal (chroma 0)
 * - specular from the map's B channel, matching `specularAlpha`:
 *   `min(0.52, max(0, b*255 - 128) / 127 * 0.52)` mixed toward white
 * - premultiplied-alpha output
 *
 * It is compiled into two programs (`GlassProgramKind`), one per mask mode,
 * so each holds only what its draws use:
 *
 * - **rect**: a rounded-rect mask via the same SDF as the engine's
 *   `roundedRectSdf`, with a one-pixel antialiased edge (the CPU path uses a
 *   binary inside test). No chrome.
 * - **merged**: the mask is a signed distance decoded from the displacement
 *   map's alpha channel (merged multi-lens maps encode
 *   `alpha = 0.5 - d / (2 * u_alphaDistRange)`, see
 *   MERGED_ALPHA_DISTANCE_RANGE in src/engine/merged.ts; LINEAR sampling
 *   resolves the band smoothly). Coverage is rebuilt with screen-space AA
 *   from that distance, and the same SDF drives the glass "chrome": backdrop
 *   saturation, tint fill, a per-lens interior highlight glow (replicating
 *   the CSS chrome's `radial-gradient(ellipse W H at X Y, HL 0%, HL core,
 *   transparent spread)` background layer plus its blurred `::before`
 *   hot-spot), border band, an angular-profile rim highlight
 *   (spread/core/anisotropy-driven, mirroring the CSS radial-gradient
 *   highlight), and a drop shadow composited under the blob from the same
 *   alpha band sampled at the shadow offset, so the chrome merges with the
 *   metaball blob instead of being drawn as separate DOM.
 *
 * One program used to do both, picking by a uniform. Measured on an M4 (much
 * the same in Chrome, Safari and Firefox), the rect program fills a pixel in
 * about four fifths of the time that shader took in rect mode, and in two
 * thirds with chroma 0; it compiles in three quarters of the time, and has
 * 12 uniforms where that one had 40. The merged program gains little (a few
 * percent of fill): it is the same work minus the unused rect mask.
 *
 * A third program, **thumb** (`thumb.frag.glsl`), draws the lifted thumb of
 * a switch or a slider. It reads no displacement map: the bend, the
 * lighting, the hairline and the shadow all come from the signed distance
 * of one rounded shape (see `src/thumb/`).
 *
 * A fourth, **surface**, is the same file compiled with `SURFACE`: a
 * button, a menu or a dialog as one body of glass over a frosted scene
 * (see `src/surface/`).
 */

/** Which glass program a draw uses: one per mask mode, and one for thumbs. */
export type GlassProgramKind = "rect" | "merged" | "thumb" | "surface";

export const GLASS_PROGRAM_KINDS: readonly GlassProgramKind[] = ["rect", "merged", "thumb", "surface"];

/** The program a draw with this mask mode uses (`"map"` is the merged multi-lens mask). */
export function glassProgramKind(maskMode: "rect" | "map" | undefined): GlassProgramKind {
  return maskMode === "map" ? "merged" : "rect";
}

/**
 * The program a draw uses: the thumb program when it carries a thumb, the
 * surface program when it carries a surface, else by its mask mode.
 */
export function drawProgramKind(input: {
  maskMode?: "rect" | "map";
  thumb?: unknown;
  surface?: unknown;
}): GlassProgramKind {
  if (input.thumb) return "thumb";
  return input.surface ? "surface" : glassProgramKind(input.maskMode);
}

/** The one vertex shader every program shares: a quad over the whole viewport. */
export const GLASS_VERTEX_SHADER_SOURCE = shaderSource(quadVertex);

const GLASS_FRAGMENT_SHADER_SOURCES: Record<GlassProgramKind, string> = {
  rect: shaderSource(glassFragment, { MERGED: false }),
  merged: shaderSource(glassFragment, { MERGED: true }),
  thumb: shaderSource(thumbFragment, { SURFACE: false }),
  surface: shaderSource(thumbFragment, { SURFACE: true }),
};

/** The glass fragment shader as the program of this kind compiles it. */
export function glassFragmentSource(kind: GlassProgramKind): string {
  return GLASS_FRAGMENT_SHADER_SOURCES[kind];
}
