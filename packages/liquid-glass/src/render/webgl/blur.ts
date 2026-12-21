import type { WebglGlassDrawInput, WebglGlassSceneSource } from "../contract";
import { addGlassStageTime, glassNow } from "../../scene/perf-stats";

/**
 * The blur stage of the WebGL glass pipeline: turns a scene source (image,
 * canvas, bitmap) into a `BlurredScene` — a scene-sized texture the glass
 * pass reads the backdrop from. Shared by the standalone renderer and the
 * compositor.
 *
 * The scene is fitted (cover/fill) into the target, then blurred with a
 * two-pass separable Gaussian that is variance-matched to the CPU path's box
 * blur (`boxMatchedSigma`).
 */

/** Maximum kernel taps (center + one side) the blur shader supports. */
export const MAX_BLUR_TAPS = 33;

/**
 * Separable Gaussian blur / blit pass. With `u_taps == 1` and a zero
 * `u_direction` this acts as a plain copy with the `u_uvScale`/`u_uvOffset`
 * fit transform applied (used to cover/fill the scene source into the
 * scene-sized framebuffer before blurring).
 */
export const BLUR_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec2 u_direction;
uniform float u_kernel[${MAX_BLUR_TAPS}];
uniform int u_taps;
in vec2 v_uv;
out vec4 o_color;
void main() {
  vec2 baseUv = v_uv * u_uvScale + u_uvOffset;
  vec4 acc = texture(u_source, baseUv) * u_kernel[0];
  for (int i = 1; i < ${MAX_BLUR_TAPS}; i += 1) {
    if (i >= u_taps) break;
    vec2 offset = u_direction * float(i);
    acc += (texture(u_source, baseUv + offset) + texture(u_source, baseUv - offset)) * u_kernel[i];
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

const COPY_KERNEL: GaussianBlurKernel = { weights: [1], stride: 1, taps: 1 };

interface BlurUniforms {
  source: WebGLUniformLocation | null;
  uvScale: WebGLUniformLocation | null;
  uvOffset: WebGLUniformLocation | null;
  direction: WebGLUniformLocation | null;
  kernel: WebGLUniformLocation | null;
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
 * A scene fitted and blurred, ready for the glass pass to read. `key` is
 * what the texture currently holds (callers compare it to skip a re-blur).
 */
export interface BlurredScene {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  /** Allocated size, device pixels (0 until first prepared). */
  width: number;
  height: number;
  key: BlurredSceneKey;
}

/** The blur program and the scratch objects every blurred scene shares. */
export interface BlurStage {
  program: WebGLProgram;
  uniforms: BlurUniforms;
  /** The raw scene source is uploaded here. */
  sourceTexture: WebGLTexture;
  /** Holds the first (horizontal) blur pass. */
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

/** `program` is the linked blur program (vertex: fullscreen quad, fragment: BLUR_FRAGMENT_SHADER_SOURCE). */
export function createBlurStage(gl: WebGL2RenderingContext, program: WebGLProgram): BlurStage {
  const sourceTexture = createLinearTexture(gl);
  const scratch = createTarget(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {
    program,
    uniforms: {
      source: gl.getUniformLocation(program, "u_source"),
      uvScale: gl.getUniformLocation(program, "u_uvScale"),
      uvOffset: gl.getUniformLocation(program, "u_uvOffset"),
      direction: gl.getUniformLocation(program, "u_direction"),
      kernel: gl.getUniformLocation(program, "u_kernel"),
      taps: gl.getUniformLocation(program, "u_taps"),
    },
    sourceTexture,
    scratchTexture: scratch.texture,
    scratchFbo: scratch.fbo,
    scratchWidth: 0,
    scratchHeight: 0,
  };
}

export function deleteBlurStage(gl: WebGL2RenderingContext, stage: BlurStage): void {
  gl.deleteProgram(stage.program);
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
 * Uploads `input.scene`, fits it into `target` at `sceneW` × `sceneH` device
 * pixels and blurs it by `blurRadiusPx` (a CPU-box radius, device pixels).
 * `vao` is the fullscreen-quad vertex array. Does not touch `target.key`.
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

  // (Re)allocate the target and the scratch buffer when the size changes.
  if (target.width !== sceneW || target.height !== sceneH) {
    allocate(gl, target.texture, sceneW, sceneH);
    target.width = sceneW;
    target.height = sceneH;
  }
  if (stage.scratchWidth !== sceneW || stage.scratchHeight !== sceneH) {
    allocate(gl, stage.scratchTexture, sceneW, sceneH);
    stage.scratchWidth = sceneW;
    stage.scratchHeight = sceneH;
  }

  const fit = input.fit ?? (isImageElement(input.scene) ? "cover" : "fill");
  // Match the CPU path's drawCoverImage bleed: blur (CSS) * pixelRatio.
  const fitTransform = computeFitTransform(
    fit,
    sceneSourceSize(input.scene),
    sceneW,
    sceneH,
    Math.max(0, input.lens.blur) * pixelRatio,
  );

  gl.useProgram(stage.program);
  gl.bindVertexArray(vao);
  gl.disable(gl.BLEND);

  // Pass 0: fit-blit the source into the scene-sized target.
  runBlurPass(gl, stage, {
    sourceTexture: stage.sourceTexture,
    targetFbo: target.fbo,
    width: sceneW,
    height: sceneH,
    uvScale: fitTransform.uvScale,
    uvOffset: fitTransform.uvOffset,
    direction: [0, 0],
    kernel: COPY_KERNEL,
  });

  if (blurRadiusPx > 0) {
    const kernel = gaussianBlurKernel(blurRadiusPx);
    // Pass 1: horizontal blur target -> scratch.
    runBlurPass(gl, stage, {
      sourceTexture: target.texture,
      targetFbo: stage.scratchFbo,
      width: sceneW,
      height: sceneH,
      uvScale: [1, 1],
      uvOffset: [0, 0],
      direction: [kernel.stride / sceneW, 0],
      kernel,
    });
    // Pass 2: vertical blur scratch -> target (the blurred scene ends there).
    runBlurPass(gl, stage, {
      sourceTexture: stage.scratchTexture,
      targetFbo: target.fbo,
      width: sceneW,
      height: sceneH,
      uvScale: [1, 1],
      uvOffset: [0, 0],
      direction: [0, kernel.stride / sceneH],
      kernel,
    });
  }
  addGlassStageTime("blur", glassNow() - startedAt);
}

interface BlurPass {
  sourceTexture: WebGLTexture;
  targetFbo: WebGLFramebuffer;
  width: number;
  height: number;
  uvScale: [number, number];
  uvOffset: [number, number];
  direction: [number, number];
  kernel: GaussianBlurKernel;
}

function runBlurPass(gl: WebGL2RenderingContext, stage: BlurStage, pass: BlurPass): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, pass.targetFbo);
  gl.viewport(0, 0, pass.width, pass.height);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, pass.sourceTexture);
  gl.uniform1i(stage.uniforms.source, 0);
  gl.uniform2f(stage.uniforms.uvScale, pass.uvScale[0], pass.uvScale[1]);
  gl.uniform2f(stage.uniforms.uvOffset, pass.uvOffset[0], pass.uvOffset[1]);
  gl.uniform2f(stage.uniforms.direction, pass.direction[0], pass.direction[1]);
  gl.uniform1fv(stage.uniforms.kernel, Float32Array.from(pass.kernel.weights));
  gl.uniform1i(stage.uniforms.taps, pass.kernel.taps);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function computeFitTransform(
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
