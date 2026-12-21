import type { WebglGlassDrawInput, WebglGlassSceneSource } from "../contract";
import { addGlassStageTime, glassNow } from "../../scene/perf-stats";

/**
 * The blur stage of the WebGL glass pipeline: turns a scene source (image,
 * canvas, bitmap) into a `BlurredScene` — a texture covering the whole scene
 * that the glass pass reads the backdrop from. Shared by the standalone
 * renderer and the compositor.
 *
 * Three passes:
 *
 * 1. **Downsample.** The source is fitted (cover/fill) into a grid of CELLS
 *    rather than device pixels. A blurred picture holds no detail finer than
 *    its blur, so the grid can be coarse: a cell is `sigma / 2.5` device
 *    pixels, up to 4, small enough that no cell can be told apart once the
 *    glass pass reads the grid back bilinearly. Each cell is a tent-weighted
 *    average of the source around it, as wide as the spacing between cells.
 *    (A plain per-cell box average is not enough: hard stripes near the
 *    grid's own frequency fold into slow moiré that the blur then cannot
 *    remove. The tent cuts that fold-over more than ten times.)
 *
 *    The grid is padded with cells beyond the scene, filled from the scene's
 *    edge pixels, as far as the blur reaches: what lies past an edge is then
 *    the edge PIXEL repeated — as at full resolution — not a whole edge cell.
 *    (A source finer than the scene has no edge pixels to repeat until it is
 *    resampled, so that case takes one more pass: to scene resolution first,
 *    then to the grid.)
 *
 *    Blurs with a sigma under 5 device pixels are not downsampled at all (a
 *    cell would be under two pixels: little to save, and resampling by a
 *    ratio that close to one blurs unevenly). There a cell is a device pixel,
 *    the tent is the plain bilinear copy, and there is no padding.
 * 2. **Horizontal** and 3. **vertical** Gaussian over the cell grid, 3 sigma
 *    a side. Adjacent texels are read two at a time through bilinear
 *    filtering: 4 fetches a side while the cell follows the blur (sigma is
 *    2.5 cells), up to 16 once the cell stops at 4 pixels — on a grid with a
 *    sixteenth of the pixels. The full-resolution kernel this replaces took
 *    up to 65 fetches per pixel and skipped pixels (stride) for large blurs.
 *
 * Measured on an M4 in Chrome, cost follows the number of render passes far
 * more than the number of fetches, with one exception: many fetches per
 * pixel into a very small target are slow. That is what caps the cell at 4
 * pixels (16 downsample fetches per cell) rather than letting it grow with
 * the blur (256 at 16 pixels, which cost more than the blur it saved).
 *
 * The Gaussian is variance-matched to the CPU path's box blur
 * (`boxMatchedSigma`), less what the downsample and the bilinear read
 * already blur.
 *
 * Every texture read in a loop uses `textureLod(.., 0.0)`: an implicit-
 * derivative `texture()` inside a loop makes Direct3D compilers unroll it.
 */

/**
 * Device pixels of sigma per cell. At this ratio the cell grid's Nyquist
 * limit sits where the Gaussian has long since removed everything
 * (attenuation e^-31), and bilinear reconstruction is within about half an
 * 8-bit level of the full-resolution blur.
 */
const SIGMAS_PER_CELL = 1 / 2.5;
/** Smallest cell, device pixels, worth downsampling to; below it the grid stays at device resolution. */
const MIN_DOWNSAMPLE_CELL_PX = 2;
/** The Gaussian is cut off at this many sigmas (as the full-resolution kernel was). */
const SUPPORT_SIGMAS = 3;
/**
 * A source this many texels per scene pixel or finer is first resampled to
 * scene resolution when the grid is padded (see `prepareBlurredScene`).
 * Under it the single-pass shortcut is off by less than a level.
 */
const RESAMPLE_ABOVE = 1.25;
/**
 * Largest cell, device pixels, the blur asks for by itself. Cells only get
 * bigger than this when a huge blur (sigma over ~43 device pixels) would
 * otherwise need more than `MAX_BLUR_PAIRS`.
 */
const MAX_CELL_PX = 4;
/**
 * Bilinear (two-texel) fetches per axis the downsample pass may spend on one
 * cell; its tent can reach this many source texels either side of the cell.
 * Far more than a 4-pixel cell needs: the rest is for sources larger than
 * the scene (a photo fitted into a small box) and for the huge blurs above.
 */
export const MAX_DOWNSAMPLE_PAIRS = 16;

/** Bilinear (two-texel) fetches a side the blur shader supports. */
export const MAX_BLUR_PAIRS = 16;

/**
 * Maximum kernel taps (center + one side) of the full-resolution kernel
 * `gaussianBlurKernel` builds.
 */
export const MAX_BLUR_TAPS = 33;

/**
 * Downsample pass: fits the source into the cell grid. Each cell is the
 * average of the source texels around its centre, weighted by a tent that
 * reaches `u_reach` texels either side (the spacing between cells, and never
 * less than one texel, where the tent IS bilinear filtering). Texels are read
 * two at a time: a pair's weights are folded into one bilinear fetch placed
 * between them. `u_cells` cells cover the scene, with `u_pad` more on every
 * side; reads are clamped to `u_borderMin`..`u_borderMax`, the scene's
 * outermost pixels in source texels.
 */
export const DOWNSAMPLE_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_cells;
uniform vec2 u_pad;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec2 u_sourceSize;
uniform vec2 u_borderMin;
uniform vec2 u_borderMax;
uniform vec2 u_reach;
uniform vec2 u_pairs;
out vec4 o_color;

// Tent weight of the texel with index \`texel\` (its centre is half a texel on).
float tent(float texel, float centre, float reach) {
  return max(0.0, 1.0 - abs(texel + 0.5 - centre) / reach);
}

void main() {
  // Cell centre in source texels, from the exact pixel centre. The first
  // u_pad cells lie before the scene's edge (and as many after its far edge).
  vec2 centre = (((gl_FragCoord.xy - u_pad) / u_cells) * u_uvScale + u_uvOffset) * u_sourceSize;
  // First texel the tent can touch.
  vec2 first = floor(centre - u_reach + 0.5);
  int pairsX = int(u_pairs.x);
  int pairsY = int(u_pairs.y);
  vec4 acc = vec4(0.0);
  float total = 0.0;
  for (int j = 0; j < ${MAX_DOWNSAMPLE_PAIRS}; j += 1) {
    if (j >= pairsY) break;
    float y = first.y + float(j) * 2.0;
    float nearY = tent(y, centre.y, u_reach.y);
    float farY = tent(y + 1.0, centre.y, u_reach.y);
    float weightY = nearY + farY;
    if (weightY <= 0.0) continue;
    // Reads past the scene's border pixels land on them (edge repeat).
    float v = clamp(y + 0.5 + farY / weightY, u_borderMin.y, u_borderMax.y) / u_sourceSize.y;
    for (int i = 0; i < ${MAX_DOWNSAMPLE_PAIRS}; i += 1) {
      if (i >= pairsX) break;
      float x = first.x + float(i) * 2.0;
      float nearX = tent(x, centre.x, u_reach.x);
      float farX = tent(x + 1.0, centre.x, u_reach.x);
      float weightX = nearX + farX;
      if (weightX <= 0.0) continue;
      float u = clamp(x + 0.5 + farX / weightX, u_borderMin.x, u_borderMax.x) / u_sourceSize.x;
      acc += textureLod(u_source, vec2(u, v), 0.0) * (weightX * weightY);
      total += weightX * weightY;
    }
  }
  o_color = acc / max(total, 1e-6);
}
`;

/**
 * One direction of the separable Gaussian over the cell grid. Output pixel
 * (x, y) reads source texel (x, y) and its neighbours along `u_direction`;
 * `u_offsets[i]` (in texels) sits between two texels so one bilinear fetch
 * reads both with the right weights. Coordinates are clamped to
 * `u_uvMin`..`u_uvMax`, the centres of the outermost texels in use, which is
 * CLAMP_TO_EDGE for a source that only fills part of its texture (the shared
 * scratch buffer).
 */
export const BLUR_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_texel;
uniform vec2 u_uvMin;
uniform vec2 u_uvMax;
uniform vec2 u_direction;
uniform float u_offsets[${MAX_BLUR_PAIRS + 1}];
uniform float u_weights[${MAX_BLUR_PAIRS + 1}];
uniform int u_taps;
out vec4 o_color;
void main() {
  vec2 uv = gl_FragCoord.xy * u_texel;
  vec4 acc = textureLod(u_source, uv, 0.0) * u_weights[0];
  for (int i = 1; i < ${MAX_BLUR_PAIRS + 1}; i += 1) {
    if (i >= u_taps) break;
    vec2 offset = u_direction * u_offsets[i];
    acc += (
      textureLod(u_source, clamp(uv + offset, u_uvMin, u_uvMax), 0.0) +
      textureLod(u_source, clamp(uv - offset, u_uvMin, u_uvMax), 0.0)
    ) * u_weights[i];
  }
  o_color = acc;
}
`;

export interface GaussianBlurKernel {
  /**
   * Normalized weights; `weights[0]` is the center tap and `weights[i]`
   * applies symmetrically at `±i * stride` pixels.
   */
  weights: number[];
  /** Pixel distance between adjacent taps (>1 only for very large blurs). */
  stride: number;
  /** Number of weights (center + one side); always <= MAX_BLUR_TAPS. */
  taps: number;
}

/**
 * Gaussian sigma whose variance matches a single box-blur pass of the given
 * radius (box variance = r(r+1)/3), so the GPU Gaussian carries the same
 * visual blur weight as the CPU path's `boxBlurRgba`.
 */
export function boxMatchedSigma(radiusPx: number): number {
  const r = Math.max(0, radiusPx);
  return Math.sqrt((r * (r + 1)) / 3);
}

/**
 * Build a normalized separable Gaussian kernel for a CPU-box-radius worth of
 * blur. For very large radii the taps are strided (and resolved smoothly by
 * LINEAR texture filtering) so the kernel never exceeds `maxTaps` weights.
 */
export function gaussianBlurKernel(radiusPx: number, maxTaps: number = MAX_BLUR_TAPS): GaussianBlurKernel {
  const sigma = boxMatchedSigma(radiusPx);
  if (sigma <= 0) return { weights: [1], stride: 1, taps: 1 };

  const support = Math.max(1, Math.ceil(sigma * 3));
  const stride = Math.max(1, Math.ceil(support / (maxTaps - 1)));
  const side = Math.min(maxTaps - 1, Math.max(1, Math.round(support / stride)));
  const weights: number[] = [];
  for (let i = 0; i <= side; i += 1) {
    const x = i * stride;
    weights.push(Math.exp(-(x * x) / (2 * sigma * sigma)));
  }
  let total = weights[0];
  for (let i = 1; i < weights.length; i += 1) total += 2 * weights[i];
  for (let i = 0; i < weights.length; i += 1) weights[i] /= total;

  return { weights, stride, taps: weights.length };
}

/**
 * A Gaussian read through bilinear filtering: fetch `i >= 1` sits `offsets[i]`
 * texels either side of the centre, between two texels, and stands for both
 * of them (the pair's combined weight, at their weighted mean position).
 */
export interface LinearBlurKernel {
  /** Fetch positions in texels; `offsets[0]` is 0 (the centre texel). */
  offsets: Float32Array;
  /** Normalized weights; `weights[i]` applies at both `+offsets[i]` and `-offsets[i]`. */
  weights: Float32Array;
  /** Fetches in use (centre + one side); always <= MAX_BLUR_PAIRS + 1. */
  taps: number;
  /** Texels the kernel reaches either side of the centre. */
  reach: number;
}

/**
 * Build the bilinear-tap Gaussian for a sigma given in texels. The discrete
 * weights are the ones `gaussianBlurKernel` uses (sampled at whole texels,
 * cut off at 3 sigma); neighbours (1,2), (3,4), ... are then merged.
 */
export function linearBlurKernel(sigmaTexels: number, maxPairs: number = MAX_BLUR_PAIRS): LinearBlurKernel {
  const offsets = new Float32Array(MAX_BLUR_PAIRS + 1);
  const weights = new Float32Array(MAX_BLUR_PAIRS + 1);
  const pairs = Math.max(1, Math.min(MAX_BLUR_PAIRS, Math.floor(maxPairs)));
  if (!(sigmaTexels > 0)) {
    weights[0] = 1;
    return { offsets, weights, taps: 1, reach: 0 };
  }
  const side = Math.min(pairs * 2, Math.max(1, Math.ceil(sigmaTexels * SUPPORT_SIGMAS)));
  const discrete: number[] = [];
  let total = 0;
  for (let i = 0; i <= side; i += 1) {
    const weight = Math.exp(-(i * i) / (2 * sigmaTexels * sigmaTexels));
    discrete.push(weight);
    total += i === 0 ? weight : 2 * weight;
  }
  weights[0] = discrete[0] / total;
  let taps = 1;
  for (let i = 1; i <= side; i += 2) {
    const near = discrete[i];
    const far = i + 1 <= side ? discrete[i + 1] : 0;
    const pair = near + far;
    weights[taps] = pair / total;
    offsets[taps] = (i * near + (i + 1) * far) / pair;
    taps += 1;
  }
  return { offsets, weights, taps, reach: side };
}

/** How a scene of a given size and blur is laid out on the cell grid. */
export interface BlurPlan {
  /** Size of the blurred-scene texture, in cells, padding included. */
  width: number;
  height: number;
  /** Cells that cover the scene itself. */
  innerWidth: number;
  innerHeight: number;
  /** Cells of padding before and after the scene, along each axis. */
  padX: number;
  padY: number;
  /** Device pixels one cell covers along each axis (>= 1). */
  cellWidth: number;
  cellHeight: number;
  /** The Gaussian along each axis, in cells; null when there is no blur. */
  kernelX: LinearBlurKernel | null;
  kernelY: LinearBlurKernel | null;
}

/**
 * Lays a `sceneW` x `sceneH` device-pixel scene out for a blur of
 * `blurRadiusPx` (a CPU-box radius, device pixels): how coarse the cell grid
 * may be, how far it is padded, and what Gaussian to run over it.
 */
export function planBlur(sceneW: number, sceneH: number, blurRadiusPx: number): BlurPlan {
  const sigma = boxMatchedSigma(blurRadiusPx);
  const fullResolution = {
    width: sceneW,
    height: sceneH,
    innerWidth: sceneW,
    innerHeight: sceneH,
    padX: 0,
    padY: 0,
    cellWidth: 1,
    cellHeight: 1,
  };
  if (sigma <= 0) return { ...fullResolution, kernelX: null, kernelY: null };

  // As coarse as the blur hides, up to the cap...
  let cell = Math.min(MAX_CELL_PX, sigma * SIGMAS_PER_CELL);
  // ...unless the blur is so large that the kernel would not fit otherwise.
  cell = Math.max(cell, (sigma * SUPPORT_SIGMAS) / (MAX_BLUR_PAIRS * 2));
  if (cell < MIN_DOWNSAMPLE_CELL_PX) {
    const kernel = linearBlurKernel(sigma);
    return { ...fullResolution, kernelX: kernel, kernelY: kernel };
  }

  // The inner grid covers the scene exactly, so cells may be a little
  // narrower than asked, and differently so along each axis.
  const innerWidth = Math.max(1, Math.ceil(sceneW / cell));
  const innerHeight = Math.max(1, Math.ceil(sceneH / cell));
  const cellWidth = sceneW / innerWidth;
  const cellHeight = sceneH / innerHeight;
  const kernelX = linearBlurKernel(gridSigma(sigma, cellWidth));
  const kernelY = linearBlurKernel(gridSigma(sigma, cellHeight));
  // Pad as far as the kernel reaches, plus the cell the bilinear read of the
  // scene's very edge leans on.
  const padX = kernelX.reach + 1;
  const padY = kernelY.reach + 1;
  return {
    width: innerWidth + padX * 2,
    height: innerHeight + padY * 2,
    innerWidth,
    innerHeight,
    padX,
    padY,
    cellWidth,
    cellHeight,
    kernelX,
    kernelY,
  };
}

/**
 * The Gaussian's sigma on the grid, in cells. The downsample tent and the
 * bilinear read of the grid each blur by a variance of about (cell^2 - 1)/6
 * device pixels (nothing at one pixel per cell, where the full-resolution
 * path this replaces did the same); the Gaussian is narrowed by that much so
 * the total stays `sigma`.
 */
function gridSigma(sigma: number, cell: number): number {
  const variance = Math.max(sigma * sigma - (cell * cell - 1) / 3, 0);
  return Math.sqrt(variance) / cell;
}

interface DownsampleUniforms {
  source: WebGLUniformLocation | null;
  cells: WebGLUniformLocation | null;
  pad: WebGLUniformLocation | null;
  uvScale: WebGLUniformLocation | null;
  uvOffset: WebGLUniformLocation | null;
  sourceSize: WebGLUniformLocation | null;
  borderMin: WebGLUniformLocation | null;
  borderMax: WebGLUniformLocation | null;
  reach: WebGLUniformLocation | null;
  pairs: WebGLUniformLocation | null;
}

interface BlurUniforms {
  source: WebGLUniformLocation | null;
  texel: WebGLUniformLocation | null;
  uvMin: WebGLUniformLocation | null;
  uvMax: WebGLUniformLocation | null;
  direction: WebGLUniformLocation | null;
  offsets: WebGLUniformLocation | null;
  weights: WebGLUniformLocation | null;
  taps: WebGLUniformLocation | null;
}

/** What identifies the contents of a blurred scene, for cache checks. */
export interface BlurredSceneKey {
  sceneKey: string | null;
  sceneWidth: number;
  sceneHeight: number;
  blurRadiusPx: number;
}

/**
 * A scene fitted and blurred, ready for the glass pass to read. The texture
 * holds the whole scene at whatever resolution the blur allowed, possibly
 * with padding around it: scene uv (0..1) maps into it as
 * `uv * uvScale + uvOffset`. `key` is what the texture currently holds
 * (callers compare it to skip a re-blur).
 */
export interface BlurredScene {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  /** Allocated size, in cells (0 until first prepared). */
  width: number;
  height: number;
  /** Where the scene sits in the texture. */
  uvScale: [number, number];
  uvOffset: [number, number];
  key: BlurredSceneKey;
}

/** The linked programs the blur stage runs (vertex shader: the fullscreen quad). */
export interface BlurPrograms {
  /** Fragment shader: DOWNSAMPLE_FRAGMENT_SHADER_SOURCE. */
  downsample: WebGLProgram;
  /** Fragment shader: BLUR_FRAGMENT_SHADER_SOURCE. */
  blur: WebGLProgram;
}

/** The blur programs and the scratch objects every blurred scene shares. */
export interface BlurStage {
  downsampleProgram: WebGLProgram;
  downsampleUniforms: DownsampleUniforms;
  blurProgram: WebGLProgram;
  blurUniforms: BlurUniforms;
  /** The raw scene source is uploaded here. */
  sourceTexture: WebGLTexture;
  /**
   * Holds the horizontal blur pass. Grow-only, in powers of two: a scene uses
   * its corner, so differently sized instances share it without reallocating.
   */
  scratchTexture: WebGLTexture;
  scratchFbo: WebGLFramebuffer;
  scratchWidth: number;
  scratchHeight: number;
}

function requireResource<T>(resource: T | null, label: string): T {
  if (!resource) throw new Error(`Could not create WebGL ${label}`);
  return resource;
}

/** A LINEAR, CLAMP_TO_EDGE texture (left bound to TEXTURE_2D). */
export function createLinearTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = requireResource(gl.createTexture(), "texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function createTarget(gl: WebGL2RenderingContext): { texture: WebGLTexture; fbo: WebGLFramebuffer } {
  const texture = createLinearTexture(gl);
  const fbo = requireResource(gl.createFramebuffer(), "framebuffer");
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  return { texture, fbo };
}

export function createBlurStage(gl: WebGL2RenderingContext, programs: BlurPrograms): BlurStage {
  const sourceTexture = createLinearTexture(gl);
  const scratch = createTarget(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {
    downsampleProgram: programs.downsample,
    downsampleUniforms: {
      source: gl.getUniformLocation(programs.downsample, "u_source"),
      cells: gl.getUniformLocation(programs.downsample, "u_cells"),
      uvScale: gl.getUniformLocation(programs.downsample, "u_uvScale"),
      uvOffset: gl.getUniformLocation(programs.downsample, "u_uvOffset"),
      pad: gl.getUniformLocation(programs.downsample, "u_pad"),
      sourceSize: gl.getUniformLocation(programs.downsample, "u_sourceSize"),
      borderMin: gl.getUniformLocation(programs.downsample, "u_borderMin"),
      borderMax: gl.getUniformLocation(programs.downsample, "u_borderMax"),
      reach: gl.getUniformLocation(programs.downsample, "u_reach"),
      pairs: gl.getUniformLocation(programs.downsample, "u_pairs"),
    },
    blurProgram: programs.blur,
    blurUniforms: {
      source: gl.getUniformLocation(programs.blur, "u_source"),
      texel: gl.getUniformLocation(programs.blur, "u_texel"),
      uvMin: gl.getUniformLocation(programs.blur, "u_uvMin"),
      uvMax: gl.getUniformLocation(programs.blur, "u_uvMax"),
      direction: gl.getUniformLocation(programs.blur, "u_direction"),
      offsets: gl.getUniformLocation(programs.blur, "u_offsets"),
      weights: gl.getUniformLocation(programs.blur, "u_weights"),
      taps: gl.getUniformLocation(programs.blur, "u_taps"),
    },
    sourceTexture,
    scratchTexture: scratch.texture,
    scratchFbo: scratch.fbo,
    scratchWidth: 0,
    scratchHeight: 0,
  };
}

export function deleteBlurStage(gl: WebGL2RenderingContext, stage: BlurStage): void {
  gl.deleteProgram(stage.downsampleProgram);
  gl.deleteProgram(stage.blurProgram);
  gl.deleteTexture(stage.sourceTexture);
  gl.deleteTexture(stage.scratchTexture);
  gl.deleteFramebuffer(stage.scratchFbo);
}

export function createBlurredScene(gl: WebGL2RenderingContext): BlurredScene {
  const target = createTarget(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {
    texture: target.texture,
    fbo: target.fbo,
    width: 0,
    height: 0,
    uvScale: [1, 1],
    uvOffset: [0, 0],
    key: { sceneKey: null, sceneWidth: 0, sceneHeight: 0, blurRadiusPx: -1 },
  };
}

export function deleteBlurredScene(gl: WebGL2RenderingContext, scene: BlurredScene): void {
  gl.deleteTexture(scene.texture);
  gl.deleteFramebuffer(scene.fbo);
}

/** Whether `scene` already holds exactly this content. A null `sceneKey` never matches. */
export function blurredSceneMatches(scene: BlurredScene, key: BlurredSceneKey): boolean {
  return (
    key.sceneKey !== null &&
    scene.key.sceneKey === key.sceneKey &&
    scene.key.sceneWidth === key.sceneWidth &&
    scene.key.sceneHeight === key.sceneHeight &&
    scene.key.blurRadiusPx === key.blurRadiusPx
  );
}

function allocate(gl: WebGL2RenderingContext, texture: WebGLTexture, width: number, height: number): void {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
}

/**
 * Uploads `input.scene`, fits it into `target` and blurs it by
 * `blurRadiusPx` (a CPU-box radius, device pixels). `sceneW` x `sceneH` is
 * the scene in device pixels; `target` ends up `planBlur`'s size in cells,
 * with `uvScale`/`uvOffset` saying where the scene sits in it. `vao` is the
 * fullscreen-quad vertex array. Does not touch `target.key`.
 */
export function prepareBlurredScene(
  gl: WebGL2RenderingContext,
  stage: BlurStage,
  vao: WebGLVertexArrayObject,
  target: BlurredScene,
  input: WebglGlassDrawInput,
  sceneW: number,
  sceneH: number,
  blurRadiusPx: number,
  pixelRatio: number,
): void {
  const startedAt = glassNow();
  // Upload the raw scene source.
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, stage.sourceTexture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.scene);

  const plan = planBlur(sceneW, sceneH, blurRadiusPx);
  const { width, height } = plan;
  if (target.width !== width || target.height !== height) {
    allocate(gl, target.texture, width, height);
    target.width = width;
    target.height = height;
  }
  target.uvScale = [plan.innerWidth / width, plan.innerHeight / height];
  target.uvOffset = [plan.padX / width, plan.padY / height];

  const source = sceneSourceSize(input.scene);
  const fit = input.fit ?? (isImageElement(input.scene) ? "cover" : "fill");
  // Match the CPU path's drawCoverImage bleed: blur (CSS) * pixelRatio.
  const fitTransform = computeFitTransform(fit, source, sceneW, sceneH, Math.max(0, input.lens.blur) * pixelRatio);

  gl.bindVertexArray(vao);
  gl.disable(gl.BLEND);
  gl.useProgram(stage.downsampleProgram);
  gl.uniform1i(stage.downsampleUniforms.source, 0);

  const downsampled = plan.padX > 0;
  // Source texels under one device pixel of the scene, as a tent.
  const perPixel = downsampleTent(fitTransform.uvScale, source, sceneW, sceneH);
  if (downsampled && Math.max(perPixel.reachX, perPixel.reachY) > RESAMPLE_ABOVE) {
    // The source is finer than the scene (a photo fitted into a small box).
    // The grid's edge rule needs the scene's edge PIXELS, which do not exist
    // yet, so make them first: source -> scene resolution (in the scratch
    // buffer), then scene -> cell grid.
    growScratch(gl, stage, sceneW, sceneH);
    runDownsamplePass(gl, stage, {
      sourceTexture: stage.sourceTexture,
      sourceWidth: source.width,
      sourceHeight: source.height,
      targetFbo: stage.scratchFbo,
      width: sceneW,
      height: sceneH,
      cellsX: sceneW,
      cellsY: sceneH,
      padX: 0,
      padY: 0,
      uvScale: fitTransform.uvScale,
      uvOffset: fitTransform.uvOffset,
      border: null,
    });
    runDownsamplePass(gl, stage, {
      sourceTexture: stage.scratchTexture,
      sourceWidth: stage.scratchWidth,
      sourceHeight: stage.scratchHeight,
      targetFbo: target.fbo,
      width,
      height,
      cellsX: plan.innerWidth,
      cellsY: plan.innerHeight,
      padX: plan.padX,
      padY: plan.padY,
      // The scene is the corner of the scratch buffer.
      uvScale: [sceneW / stage.scratchWidth, sceneH / stage.scratchHeight],
      uvOffset: [0, 0],
      border: { minX: 0.5, minY: 0.5, maxX: sceneW - 0.5, maxY: sceneH - 0.5 },
    });
  } else {
    // The scene's outermost device pixels, as source texel coordinates.
    const edge = (axis: 0 | 1, pixels: number, size: number, pixel: number): number =>
      (((pixel + 0.5) / pixels) * fitTransform.uvScale[axis] + fitTransform.uvOffset[axis]) * size;
    runDownsamplePass(gl, stage, {
      sourceTexture: stage.sourceTexture,
      sourceWidth: source.width,
      sourceHeight: source.height,
      targetFbo: target.fbo,
      width,
      height,
      cellsX: plan.innerWidth,
      cellsY: plan.innerHeight,
      padX: plan.padX,
      padY: plan.padY,
      uvScale: fitTransform.uvScale,
      uvOffset: fitTransform.uvOffset,
      // Only a padded grid reads past the scene. At device resolution every
      // cell is a scene pixel, free to read the source around itself.
      border: downsampled
        ? {
            minX: edge(0, sceneW, source.width, 0),
            minY: edge(1, sceneH, source.height, 0),
            maxX: edge(0, sceneW, source.width, sceneW - 1),
            maxY: edge(1, sceneH, source.height, sceneH - 1),
          }
        : null,
    });
  }

  if (plan.kernelX && plan.kernelY) {
    growScratch(gl, stage, width, height);
    gl.useProgram(stage.blurProgram);
    gl.uniform1i(stage.blurUniforms.source, 0);
    // Pass 2: horizontal, target -> scratch corner.
    runBlurPass(gl, stage, {
      sourceTexture: target.texture,
      sourceWidth: width,
      sourceHeight: height,
      targetFbo: stage.scratchFbo,
      width,
      height,
      horizontal: true,
      kernel: plan.kernelX,
    });
    // Pass 3: vertical, scratch corner -> target (the blurred scene ends there).
    runBlurPass(gl, stage, {
      sourceTexture: stage.scratchTexture,
      sourceWidth: stage.scratchWidth,
      sourceHeight: stage.scratchHeight,
      targetFbo: target.fbo,
      width,
      height,
      horizontal: false,
      kernel: plan.kernelY,
    });
  }
  addGlassStageTime("blur", glassNow() - startedAt);
}

/**
 * The scratch buffer only ever grows; a scene uses its corner. Its sides are
 * powers of two: a texel coordinate divided by such a size, and multiplied
 * back by the GPU, is exact, so what a scene reads from its corner does not
 * depend on how large the buffer has grown. (With any other size the
 * coordinates round differently and the odd pixel comes out a level off.)
 */
function growScratch(gl: WebGL2RenderingContext, stage: BlurStage, width: number, height: number): void {
  if (stage.scratchWidth >= width && stage.scratchHeight >= height) return;
  stage.scratchWidth = Math.max(stage.scratchWidth, nextPowerOfTwo(width));
  stage.scratchHeight = Math.max(stage.scratchHeight, nextPowerOfTwo(height));
  allocate(gl, stage.scratchTexture, stage.scratchWidth, stage.scratchHeight);
}

function nextPowerOfTwo(value: number): number {
  let power = 1;
  while (power < value) power *= 2;
  return power;
}

interface DownsamplePass {
  sourceTexture: WebGLTexture;
  /** Allocated size of `sourceTexture`, texels. */
  sourceWidth: number;
  sourceHeight: number;
  targetFbo: WebGLFramebuffer;
  /** Size drawn: `cellsX + 2 * padX` by `cellsY + 2 * padY`. */
  width: number;
  height: number;
  /** Cells that cover the scene, and the cells of padding around them. */
  cellsX: number;
  cellsY: number;
  padX: number;
  padY: number;
  /** Scene uv -> source uv. */
  uvScale: readonly [number, number];
  uvOffset: readonly [number, number];
  /** The scene's outermost pixel centres in source texels, to clamp reads to; null = no clamp. */
  border: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

/** Far outside any texture: a clamp to this range does nothing. */
const NO_BORDER = 1e9;

/** Assumes the downsample program is in use and its `u_source` set. */
function runDownsamplePass(gl: WebGL2RenderingContext, stage: BlurStage, pass: DownsamplePass): void {
  const uniforms = stage.downsampleUniforms;
  const size = { width: pass.sourceWidth, height: pass.sourceHeight };
  const tent = downsampleTent(pass.uvScale, size, pass.cellsX, pass.cellsY);
  gl.bindFramebuffer(gl.FRAMEBUFFER, pass.targetFbo);
  gl.viewport(0, 0, pass.width, pass.height);
  gl.bindTexture(gl.TEXTURE_2D, pass.sourceTexture);
  gl.uniform2f(uniforms.cells, pass.cellsX, pass.cellsY);
  gl.uniform2f(uniforms.pad, pass.padX, pass.padY);
  gl.uniform2f(uniforms.uvScale, pass.uvScale[0], pass.uvScale[1]);
  gl.uniform2f(uniforms.uvOffset, pass.uvOffset[0], pass.uvOffset[1]);
  gl.uniform2f(uniforms.sourceSize, pass.sourceWidth, pass.sourceHeight);
  gl.uniform2f(uniforms.borderMin, pass.border?.minX ?? -NO_BORDER, pass.border?.minY ?? -NO_BORDER);
  gl.uniform2f(uniforms.borderMax, pass.border?.maxX ?? NO_BORDER, pass.border?.maxY ?? NO_BORDER);
  gl.uniform2f(uniforms.reach, tent.reachX, tent.reachY);
  gl.uniform2f(uniforms.pairs, tent.pairsX, tent.pairsY);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

interface BlurPass {
  sourceTexture: WebGLTexture;
  /** Allocated size of `sourceTexture`; the scene fills its `width` x `height` corner. */
  sourceWidth: number;
  sourceHeight: number;
  targetFbo: WebGLFramebuffer;
  width: number;
  height: number;
  horizontal: boolean;
  kernel: LinearBlurKernel;
}

function runBlurPass(gl: WebGL2RenderingContext, stage: BlurStage, pass: BlurPass): void {
  const uniforms = stage.blurUniforms;
  const texelX = 1 / pass.sourceWidth;
  const texelY = 1 / pass.sourceHeight;
  gl.bindFramebuffer(gl.FRAMEBUFFER, pass.targetFbo);
  gl.viewport(0, 0, pass.width, pass.height);
  gl.bindTexture(gl.TEXTURE_2D, pass.sourceTexture);
  gl.uniform2f(uniforms.texel, texelX, texelY);
  // Centres of the outermost texels the scene occupies.
  gl.uniform2f(uniforms.uvMin, 0.5 * texelX, 0.5 * texelY);
  gl.uniform2f(uniforms.uvMax, (pass.width - 0.5) * texelX, (pass.height - 0.5) * texelY);
  gl.uniform2f(uniforms.direction, pass.horizontal ? texelX : 0, pass.horizontal ? 0 : texelY);
  gl.uniform1fv(uniforms.offsets, pass.kernel.offsets);
  gl.uniform1fv(uniforms.weights, pass.kernel.weights);
  gl.uniform1i(uniforms.taps, pass.kernel.taps);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/**
 * The downsample tent for a grid of `width` x `height` cells over the scene: how many source
 * texels it reaches either side of a cell centre, and how many texel pairs
 * that takes, per axis.
 *
 * The reach is the spacing between cells in source texels, so neighbouring
 * tents overlap half-way and every texel counts equally; never under one
 * texel (plain bilinear filtering, also when the source is magnified). A
 * source more than `MAX_DOWNSAMPLE_PAIRS` texels per cell (a very large
 * image under a very large blur) is sampled with the widest tent available,
 * which skips texels between cells — still far better filtered than the
 * single bilinear read it replaces.
 */
export function downsampleTent(
  uvScale: readonly [number, number],
  source: { width: number; height: number },
  width: number,
  height: number,
): { reachX: number; reachY: number; pairsX: number; pairsY: number } {
  const reachX = tentReach((Math.abs(uvScale[0]) / width) * source.width);
  const reachY = tentReach((Math.abs(uvScale[1]) / height) * source.height);
  // A tent reaching r texels either side touches at most ceil(2r) texels.
  return { reachX, reachY, pairsX: Math.ceil(reachX), pairsY: Math.ceil(reachY) };
}

function tentReach(texelsPerCell: number): number {
  if (!(texelsPerCell > 1)) return 1;
  return Math.min(MAX_DOWNSAMPLE_PAIRS, texelsPerCell);
}

/**
 * How scene uv (0..1) maps into the source texture: `uv * uvScale +
 * uvOffset`. "fill" stretches the source over the scene; "cover" scales it
 * to cover the scene and centres it, oversized by four times `bleedPx`.
 */
export function computeFitTransform(
  fit: "cover" | "fill",
  source: { width: number; height: number },
  sceneW: number,
  sceneH: number,
  bleedPx: number,
): { uvScale: [number, number]; uvOffset: [number, number] } {
  if (fit === "fill" || source.width <= 0 || source.height <= 0) {
    return { uvScale: [1, 1], uvOffset: [0, 0] };
  }
  // Same cover math as the CPU path's drawCoverImage (bleed * 4 oversize).
  const scale = Math.max(
    (sceneW + bleedPx * 4) / source.width,
    (sceneH + bleedPx * 4) / source.height,
  );
  const drawW = source.width * scale;
  const drawH = source.height * scale;
  const offsetX = (sceneW - drawW) / 2;
  const offsetY = (sceneH - drawH) / 2;
  return {
    uvScale: [sceneW / drawW, sceneH / drawH],
    uvOffset: [-offsetX / drawW, -offsetY / drawH],
  };
}

function sceneSourceSize(scene: WebglGlassSceneSource): { width: number; height: number } {
  if (isImageElement(scene)) {
    return { width: scene.naturalWidth, height: scene.naturalHeight };
  }
  return { width: scene.width, height: scene.height };
}

function isImageElement(scene: WebglGlassSceneSource): scene is HTMLImageElement {
  return typeof HTMLImageElement !== "undefined" && scene instanceof HTMLImageElement;
}
