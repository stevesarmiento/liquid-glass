/// <reference path="../shaders/glsl.d.ts" />
import glassFragment from "../shaders/glass.frag.glsl?raw";
import quadVertex from "../shaders/quad.vert.glsl?raw";
import { shaderSource } from "../shaders/source";

/**
 * Shader sources for the WebGL2 glass pass (the blur stage's shaders and
 * kernel math live in `blur.ts`). The GLSL itself is in `../shaders/`.
 *
 * Everything in this module is free of WebGL calls so it can be unit-tested
 * under jsdom, where no real GL context exists.
 *
 * The fragment shader (`glass.frag.glsl`) mirrors the CPU canvas path (`render-utils.ts`) and the
 * reverse-engineered original's WebGL2 refraction shader
 * (docs/reverse-engineering.md, "WebGL Canvas Layer"):
 *
 * - displacement decode: `(map.rg - 0.5) * ratio`, anisotropy split out of a
 *   shared base scale exactly like `sampleGlassChannel`
 * - per-channel chroma multipliers: R `1 + 0.2 * chroma`, G `1 + 0.1 * chroma`,
 *   B base — three samples of the *blurred* scene
 * - specular from the map's B channel, matching `specularAlpha`:
 *   `min(0.52, max(0, b*255 - 128) / 127 * 0.52)` mixed toward white
 * - rounded-rect mask via the same SDF as the engine's `roundedRectSdf`, with
 *   a one-pixel antialiased edge (the CPU path uses a binary inside test)
 * - `u_maskMode == 1` skips the rect SDF and instead decodes a signed
 *   distance from the displacement map's alpha channel (merged multi-lens
 *   maps encode `alpha = 0.5 - d / (2 * u_alphaDistRange)`, see
 *   MERGED_ALPHA_DISTANCE_RANGE in src/engine/merged.ts; LINEAR sampling
 *   resolves the band smoothly). Coverage is rebuilt with screen-space AA
 *   from that distance, and the same SDF drives the glass "chrome": backdrop
 *   saturation, tint fill, a per-lens interior highlight glow (replicating
 *   the CSS chrome's `radial-gradient(ellipse W H at X Y, HL 0%, HL core,
 *   transparent spread)` background layer plus its blurred `::before`
 *   hot-spot), border band, an angular-profile rim highlight
 *   (spread/core/anisotropy-driven, mirroring the CSS radial-gradient
 *   highlight), and a drop shadow composited under the blob from the same
 *   alpha band sampled at the shadow offset — so the chrome merges with the
 *   metaball blob instead of being drawn as separate DOM. In mode 0 the
 *   chrome uniforms default to no-ops (zero alphas, saturation 1, zero lens
 *   count) and the output is bit-identical to the pre-chrome shader.
 * - premultiplied-alpha output
 */

/** The one vertex shader every program shares: a quad over the whole viewport. */
export const GLASS_VERTEX_SHADER_SOURCE = shaderSource(quadVertex);

export const GLASS_FRAGMENT_SHADER_SOURCE = shaderSource(glassFragment);
