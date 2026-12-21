import { clampLensScales, clampMergedScales } from "../../engine/map-slope";
import { MERGED_ALPHA_DISTANCE_RANGE } from "../../engine/merged";
import type { DisplacementMap } from "../../engine/types";
import type { WebglGlassDrawInput, WebglGlassViewport } from "../contract";
import {
  addGlassStageTime,
  countBlurCache,
  countGlassDraw,
  glassNow,
  glassWebglContextCreated,
  glassWebglContextDestroyed,
  glassWebglContextLost,
} from "../../scene/perf-stats";
import { CANVAS_STRENGTH } from "../cpu/render-utils";
import {
  BLUR_FRAGMENT_SHADER_SOURCE,
  DOWNSAMPLE_FRAGMENT_SHADER_SOURCE,
  blurredSceneMatches,
  createBlurStage,
  createBlurredScene,
  createLinearTexture,
  deleteBlurStage,
  deleteBlurredScene,
  prepareBlurredScene,
  type BlurStage,
  type BlurredScene,
} from "./blur";
import { beginProgramBuild, pollUntil } from "./programs";
import { GLASS_FRAGMENT_SHADER_SOURCE, GLASS_VERTEX_SHADER_SOURCE } from "./shaders";

/**
 * GPU renderer for the glass lens. Mirrors the CPU canvas path
 * (controller.ts / local-canvas.ts) pixel math on the GPU:
 *
 * - the displacement map is uploaded as an RGBA texture (LINEAR,
 *   CLAMP_TO_EDGE) and decoded exactly like `sampleGlassChannel`
 * - the scene is blurred with a separable Gaussian on a grid coarser than
 *   the device pixels when the blur is wide enough to hide it (the CPU path
 *   uses a single box blur; the Gaussian is variance-matched via
 *   `boxMatchedSigma`, which looks slightly smoother)
 * - the blurred scene is cached keyed by `sceneKey` + size + blur, like the
 *   CPU path caches blurred pixels (the blur stage itself lives in blur.ts)
 * - the shader programs build without stalling the main thread where the
 *   browser allows it (see programs.ts); until they are done the renderer
 *   is not ready (`isReady()`), and a `render()` waits for them
 *
 * The module makes no DOM assumptions beyond the canvas it is given, so it is
 * SSR-safe to import (no GL or window access at module scope).
 */

export type {
  WebglGlassChrome,
  WebglGlassDrawInput,
  WebglGlassLensRect,
  WebglGlassSceneSource,
  WebglGlassViewport,
} from "../contract";

export interface WebglGlassRendererOptions {
  /** Overrides window.devicePixelRatio (clamped to [1, 3]). */
  pixelRatio?: number;
  /**
   * Called when the GL context is lost, or when the shader programs turn
   * out not to build (`isContextLost()` then stays true); callers should
   * fall back to CPU.
   */
  onContextLost?: () => void;
  /** Called when the GL context is restored and resources were rebuilt. */
  onContextRestored?: () => void;
  /**
   * Called once when a renderer that was created not yet ready (see
   * `isReady`) becomes ready. Not called when the renderer was ready from
   * the start, nor when a `render()` waited for it.
   */
  onReady?: () => void;
}

export interface WebglGlassRenderer {
  readonly canvas: HTMLCanvasElement;
  isContextLost(): boolean;
  /**
   * False while the shader programs are still building (Chrome and Safari
   * build them in the background) and while the context is lost. A
   * `render()` before then waits for the programs, which stalls the main
   * thread for as long as they take; to avoid that, draw from `onReady`.
   */
  isReady(): boolean;
  render(input: WebglGlassDrawInput): void;
  clear(): void;
  destroy(): void;
}

const REQUIRED_GL_METHODS = [
  "createShader",
  "shaderSource",
  "compileShader",
  "createProgram",
  "attachShader",
  "linkProgram",
  "createTexture",
  "bindTexture",
  "texImage2D",
  "texParameteri",
  "createFramebuffer",
  "bindFramebuffer",
  "framebufferTexture2D",
  "createBuffer",
  "bindBuffer",
  "bufferData",
  "createVertexArray",
  "bindVertexArray",
  "enableVertexAttribArray",
  "vertexAttribPointer",
  "getUniformLocation",
  "useProgram",
  "uniform1fv",
  "viewport",
  "drawArrays",
] as const;

interface GlassUniforms {
  scene: WebGLUniformLocation | null;
  map: WebGLUniformLocation | null;
  sceneSize: WebGLUniformLocation | null;
  sceneUv: WebGLUniformLocation | null;
  viewportOrigin: WebGLUniformLocation | null;
  viewportSize: WebGLUniformLocation | null;
  outputRect: WebGLUniformLocation | null;
  lensOrigin: WebGLUniformLocation | null;
  lensSize: WebGLUniformLocation | null;
  radius: WebGLUniformLocation | null;
  ratio: WebGLUniformLocation | null;
  chromaScale: WebGLUniformLocation | null;
  maskMode: WebGLUniformLocation | null;
  alphaDistRange: WebGLUniformLocation | null;
  tintColor: WebGLUniformLocation | null;
  borderColor: WebGLUniformLocation | null;
  borderWidth: WebGLUniformLocation | null;
  highlightColor: WebGLUniformLocation | null;
  highlightStrength: WebGLUniformLocation | null;
  lightDir: WebGLUniformLocation | null;
  highlightSpread: WebGLUniformLocation | null;
  highlightCore: WebGLUniformLocation | null;
  highlightAniso: WebGLUniformLocation | null;
  glassLensCount: WebGLUniformLocation | null;
  glassLensRect: Array<WebGLUniformLocation | null>;
  glowColor: WebGLUniformLocation | null;
  glowAnchor: WebGLUniformLocation | null;
  glowRadii: WebGLUniformLocation | null;
  glowRotation: WebGLUniformLocation | null;
  saturation: WebGLUniformLocation | null;
  innerBrightness: WebGLUniformLocation | null;
  innerLight: WebGLUniformLocation | null;
  innerLightPos: WebGLUniformLocation | null;
  innerLightRadius: WebGLUniformLocation | null;
  shadowColor: WebGLUniformLocation | null;
  shadowOffset: WebGLUniformLocation | null;
  shadowBlur: WebGLUniformLocation | null;
}

/** @internal Shared with the glass compositor (glass-compositor.ts). */
export interface GlResources {
  glassProgram: WebGLProgram;
  glassUniforms: GlassUniforms;
  quadBuffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  /** The blur program and its shared scratch objects (see blur.ts). */
  blur: BlurStage;
  /** The blurred scene the glass pass reads by default. */
  scene: BlurredScene;
  mapTexture: WebGLTexture;
  /** The map currently uploaded to `mapTexture`. */
  uploadedMap: DisplacementMap | null;
}

/** Where a glass pass draws, and what it reads. Everything defaults to the renderer's own. */
export interface GlassPassTarget {
  /** Displacement-map texture (default: `r.mapTexture`). */
  mapTexture?: WebGLTexture;
  /** Blurred scene to read the backdrop from (default: `r.scene`). */
  scene?: BlurredScene;
  /** Bottom-left corner of the output rectangle, GL window coordinates (y up), device pixels. */
  originX?: number;
  originY?: number;
}

export function createWebglGlassRenderer(
  canvas: HTMLCanvasElement,
  options: WebglGlassRendererOptions = {},
): WebglGlassRenderer | null {
  const gl = getWebgl2Context(canvas);
  if (!gl) return null;

  let destroyed = false;
  let contextLost = false;
  /** The shader programs did not build: this renderer will never draw. */
  let failed = false;
  let resources: GlResources | null = null;
  /** A build still in progress, and what to do once it is usable. */
  let pending: { build: PendingResources; whenBuilt: () => void } | null = null;
  let stopPolling: (() => void) | null = null;
  const loseContextExt = safeGetLoseContextExtension(gl);

  /**
   * Starts building the GL resources. Where the browser can report progress
   * the build goes on in the background and `whenBuilt` runs once it is
   * usable; elsewhere it is done (and `whenBuilt` has run) on return. Throws
   * when the build cannot start, or fails on the spot.
   */
  const beginBuild = (whenBuilt: () => void): void => {
    const build = beginResources(gl);
    if (!build.parallel) {
      resources = build.finish();
      whenBuilt();
      return;
    }
    pending = { build, whenBuilt };
    stopPolling = pollUntil(() => {
      if (!build.isComplete()) return false;
      if (settle()) whenBuilt();
      return true;
    });
  };

  /** Turns a build in progress into resources, waiting for it if it must. False when there are none to use. */
  const settle = (): boolean => {
    if (!pending) return resources !== null;
    const { build } = pending;
    pending = null;
    stopPolling?.();
    stopPolling = null;
    try {
      resources = build.finish();
      return true;
    } catch {
      resources = null;
      failed = true;
      options.onContextLost?.();
      return false;
    }
  };

  const dropBuild = (): void => {
    stopPolling?.();
    stopPolling = null;
    pending = null;
  };

  const onContextLost = (event: Event): void => {
    glassWebglContextLost();
    event.preventDefault?.();
    contextLost = true;
    // All GL objects are invalid after a loss; drop them so a restore rebuilds.
    resources = null;
    dropBuild();
    options.onContextLost?.();
  };
  const onContextRestored = (): void => {
    if (destroyed || failed) return;
    dropBuild();
    try {
      beginBuild(() => {
        contextLost = false;
        options.onContextRestored?.();
      });
    } catch {
      contextLost = true;
      resources = null;
    }
  };

  canvas.addEventListener("webglcontextlost", onContextLost, false);
  canvas.addEventListener("webglcontextrestored", onContextRestored, false);

  let created = false;
  try {
    beginBuild(() => {
      // Ready on return from the factory needs no callback.
      if (created) options.onReady?.();
    });
    created = true;
  } catch {
    canvas.removeEventListener("webglcontextlost", onContextLost, false);
    canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
    return null;
  }

  glassWebglContextCreated();

  return {
    canvas,
    isContextLost() {
      return contextLost || destroyed || failed;
    },
    isReady() {
      return resources !== null && !destroyed && !contextLost;
    },
    render(input) {
      if (destroyed || contextLost || failed) return;
      if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
        contextLost = true;
        return;
      }
      // Asked to draw before the programs are done: wait for them here.
      if (!settle() || !resources) return;
      const r = resources;
      const pixelRatio = clampPixelRatio(input.pixelRatio ?? options.pixelRatio ?? defaultPixelRatio());
      const sceneW = Math.max(1, Math.round(input.sceneWidth * pixelRatio));
      const sceneH = Math.max(1, Math.round(input.sceneHeight * pixelRatio));
      const viewport = input.viewport ?? {
        left: 0,
        top: 0,
        width: input.sceneWidth,
        height: input.sceneHeight,
      };
      const outW = Math.max(1, Math.round(viewport.width * pixelRatio));
      const outH = Math.max(1, Math.round(viewport.height * pixelRatio));
      if (canvas.width !== outW || canvas.height !== outH) {
        canvas.width = outW;
        canvas.height = outH;
      }

      // Match the CPU path: blur radius in device pixels.
      const blurRadiusPx = Math.round(Math.max(0, input.lens.blur) * pixelRatio);
      const key = {
        sceneKey: input.sceneKey ?? null,
        sceneWidth: sceneW,
        sceneHeight: sceneH,
        blurRadiusPx,
      };
      const cacheValid = blurredSceneMatches(r.scene, key);
      countBlurCache(cacheValid);
      if (!cacheValid) {
        prepareBlurredScene(gl, r.blur, r.vao, r.scene, input, sceneW, sceneH, blurRadiusPx, pixelRatio);
        r.scene.key = key;
      }

      if (r.uploadedMap !== input.map) {
        uploadMapTexture(gl, r.mapTexture, input.map);
        r.uploadedMap = input.map;
      }

      drawGlassPass(gl, r, input, viewport, outW, outH);
      countGlassDraw("webgl");
    },
    clear() {
      if (destroyed || contextLost || !resources) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      glassWebglContextDestroyed();
      canvas.removeEventListener("webglcontextlost", onContextLost, false);
      canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
      pending?.build.cancel();
      dropBuild();
      if (resources) {
        deleteResources(gl, resources);
        resources = null;
      }
      try {
        loseContextExt?.loseContext();
      } catch {
        // Already lost — nothing to release.
      }
    },
  };
}

/** @internal Shared with the glass compositor. */
export function getWebgl2Context(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): WebGL2RenderingContext | null {
  if (typeof canvas.getContext !== "function") return null;
  let gl: unknown = null;
  try {
    gl = (canvas as HTMLCanvasElement).getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
  } catch {
    return null;
  }
  return isWebgl2Like(gl) ? (gl as WebGL2RenderingContext) : null;
}

/**
 * Validates that the returned object actually looks like a WebGL2 context.
 * jsdom and canvas mocks can return null or 2D-ish stubs for "webgl2".
 */
function isWebgl2Like(gl: unknown): boolean {
  if (!gl || typeof gl !== "object") return false;
  const candidate = gl as Record<string, unknown>;
  return REQUIRED_GL_METHODS.every((method) => typeof candidate[method] === "function");
}

/** @internal Shared with the glass compositor. */
export function safeGetLoseContextExtension(gl: WebGL2RenderingContext): { loseContext(): void } | null {
  try {
    return (gl.getExtension?.("WEBGL_lose_context") as { loseContext(): void } | null) ?? null;
  } catch {
    return null;
  }
}

/** @internal GL resources whose shader programs may still be building. */
export interface PendingResources {
  /** Whether the browser can say when the programs are done without waiting for them. */
  readonly parallel: boolean;
  /** True once `finish()` would not wait (or the browser cannot tell). Never waits. */
  isComplete(): boolean;
  /** The resources. Waits for programs still building; throws if one failed. */
  finish(): GlResources;
  /** Releases what the build created. */
  cancel(): void;
}

/**
 * @internal Shared with the glass compositor. Starts compiling the three
 * shader programs and returns at once; nothing else is created until
 * `finish()`. Throws when the context cannot even create the shaders.
 */
export function beginResources(gl: WebGL2RenderingContext): PendingResources {
  const build = beginProgramBuild(gl, GLASS_VERTEX_SHADER_SOURCE, [
    DOWNSAMPLE_FRAGMENT_SHADER_SOURCE,
    BLUR_FRAGMENT_SHADER_SOURCE,
    GLASS_FRAGMENT_SHADER_SOURCE,
  ]);
  return {
    parallel: build.parallel,
    isComplete: () => build.isComplete(),
    finish() {
      const [downsampleProgram, blurProgram, glassProgram] = build.finish();
      try {
        return assembleResources(gl, downsampleProgram, blurProgram, glassProgram);
      } catch (error) {
        // Nothing else would ever release the programs.
        try {
          for (const program of [downsampleProgram, blurProgram, glassProgram]) gl.deleteProgram(program);
        } catch {
          // Lost context — nothing to release.
        }
        throw error;
      }
    },
    cancel: () => build.cancel(),
  };
}

/** @internal Shared with the glass compositor. Builds the resources, waiting for the shader programs. */
export function createResources(gl: WebGL2RenderingContext): GlResources {
  return beginResources(gl).finish();
}

function assembleResources(
  gl: WebGL2RenderingContext,
  downsampleProgram: WebGLProgram,
  blurProgram: WebGLProgram,
  glassProgram: WebGLProgram,
): GlResources {
  const quadBuffer = requireResource(gl.createBuffer(), "buffer");
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const vao = requireResource(gl.createVertexArray(), "vertex array");
  gl.bindVertexArray(vao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const mapTexture = createLinearTexture(gl);
  const blur = createBlurStage(gl, { downsample: downsampleProgram, blur: blurProgram });
  const scene = createBlurredScene(gl);

  return {
    glassProgram,
    glassUniforms: {
      scene: gl.getUniformLocation(glassProgram, "u_scene"),
      map: gl.getUniformLocation(glassProgram, "u_map"),
      sceneSize: gl.getUniformLocation(glassProgram, "u_sceneSize"),
      sceneUv: gl.getUniformLocation(glassProgram, "u_sceneUv"),
      viewportOrigin: gl.getUniformLocation(glassProgram, "u_viewportOrigin"),
      viewportSize: gl.getUniformLocation(glassProgram, "u_viewportSize"),
      outputRect: gl.getUniformLocation(glassProgram, "u_outputRect"),
      lensOrigin: gl.getUniformLocation(glassProgram, "u_lensOrigin"),
      lensSize: gl.getUniformLocation(glassProgram, "u_lensSize"),
      radius: gl.getUniformLocation(glassProgram, "u_radius"),
      ratio: gl.getUniformLocation(glassProgram, "u_ratio"),
      chromaScale: gl.getUniformLocation(glassProgram, "u_chromaScale"),
      maskMode: gl.getUniformLocation(glassProgram, "u_maskMode"),
      alphaDistRange: gl.getUniformLocation(glassProgram, "u_alphaDistRange"),
      tintColor: gl.getUniformLocation(glassProgram, "u_tintColor"),
      borderColor: gl.getUniformLocation(glassProgram, "u_borderColor"),
      borderWidth: gl.getUniformLocation(glassProgram, "u_borderWidth"),
      highlightColor: gl.getUniformLocation(glassProgram, "u_highlightColor"),
      highlightStrength: gl.getUniformLocation(glassProgram, "u_highlightStrength"),
      lightDir: gl.getUniformLocation(glassProgram, "u_lightDir"),
      highlightSpread: gl.getUniformLocation(glassProgram, "u_highlightSpread"),
      highlightCore: gl.getUniformLocation(glassProgram, "u_highlightCore"),
      highlightAniso: gl.getUniformLocation(glassProgram, "u_highlightAniso"),
      glassLensCount: gl.getUniformLocation(glassProgram, "u_glassLensCount"),
      glassLensRect: [0, 1, 2, 3].map((i) =>
        gl.getUniformLocation(glassProgram, `u_glassLensRect[${i}]`),
      ),
      glowColor: gl.getUniformLocation(glassProgram, "u_glowColor"),
      glowAnchor: gl.getUniformLocation(glassProgram, "u_glowAnchor"),
      glowRadii: gl.getUniformLocation(glassProgram, "u_glowRadii"),
      glowRotation: gl.getUniformLocation(glassProgram, "u_glowRotation"),
      saturation: gl.getUniformLocation(glassProgram, "u_saturation"),
      innerBrightness: gl.getUniformLocation(glassProgram, "u_innerBrightness"),
      innerLight: gl.getUniformLocation(glassProgram, "u_innerLight"),
      innerLightPos: gl.getUniformLocation(glassProgram, "u_innerLightPos"),
      innerLightRadius: gl.getUniformLocation(glassProgram, "u_innerLightRadius"),
      shadowColor: gl.getUniformLocation(glassProgram, "u_shadowColor"),
      shadowOffset: gl.getUniformLocation(glassProgram, "u_shadowOffset"),
      shadowBlur: gl.getUniformLocation(glassProgram, "u_shadowBlur"),
    },
    quadBuffer,
    vao,
    blur,
    scene,
    mapTexture,
    uploadedMap: null,
  };
}

/** @internal Shared with the glass compositor. */
export function deleteResources(gl: WebGL2RenderingContext, r: GlResources): void {
  try {
    deleteBlurStage(gl, r.blur);
    gl.deleteProgram(r.glassProgram);
    gl.deleteBuffer(r.quadBuffer);
    gl.deleteVertexArray(r.vao);
    gl.deleteTexture(r.mapTexture);
    deleteBlurredScene(gl, r.scene);
  } catch {
    // Deleting on a lost context is a no-op; ignore.
  }
}

function requireResource<T>(resource: T | null, label: string): T {
  if (!resource) throw new Error(`Could not create WebGL ${label}`);
  return resource;
}

/** @internal Shared with the glass compositor. */
export function uploadMapTexture(gl: WebGL2RenderingContext, texture: WebGLTexture, map: DisplacementMap): void {
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    map.width,
    map.height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array(map.rgba.buffer, map.rgba.byteOffset, map.rgba.byteLength),
  );
}

/**
 * @internal Shared with the glass compositor, which passes pooled map
 * textures instead of the per-renderer `r.mapTexture`, and an origin so many
 * instances can be drawn into separate regions of one canvas (see
 * `GlassPassTarget`). The pass fills exactly that `outW` × `outH` region and
 * nothing outside it.
 */
export function drawGlassPass(
  gl: WebGL2RenderingContext,
  r: GlResources,
  input: WebglGlassDrawInput,
  viewport: WebglGlassViewport,
  outW: number,
  outH: number,
  target: GlassPassTarget = {},
): void {
  const startedAt = glassNow();
  const originX = target.originX ?? 0;
  const originY = target.originY ?? 0;
  const lens = input.lens;
  const geometry = input.geometry;
  const strength = input.strength ?? CANVAS_STRENGTH;
  // No-fold guard (see engine/map-slope.ts): soft-limit the effective scales
  // so the map's measured slope never folds the backdrop. Memoized by map
  // identity — one WeakMap hit + a few float ops per draw.
  const clamped =
    input.maskMode === "map"
      ? clampMergedScales(input.map, lens, geometry.width, geometry.height, strength)
      : clampLensScales(input.map, lens, { strength, generatingLens: input.mapLens });
  const rawBaseScale = Math.max(Math.abs(clamped.scaleX), Math.abs(clamped.scaleY));
  const baseScale = rawBaseScale * strength;
  const ratioX = rawBaseScale > 0 ? clamped.scaleX / rawBaseScale : 0;
  const ratioY = rawBaseScale > 0 ? clamped.scaleY / rawBaseScale : 0;
  const radius = Math.max(0, Math.min(geometry.radius, geometry.width / 2, geometry.height / 2));

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(originX, originY, outW, outH);
  gl.disable(gl.BLEND);
  gl.useProgram(r.glassProgram);
  gl.bindVertexArray(r.vao);

  gl.activeTexture(gl.TEXTURE0);
  const scene = target.scene ?? r.scene;
  gl.bindTexture(gl.TEXTURE_2D, scene.texture);
  gl.uniform1i(r.glassUniforms.scene, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, target.mapTexture ?? r.mapTexture);
  gl.uniform1i(r.glassUniforms.map, 1);

  gl.uniform2f(r.glassUniforms.sceneSize, Math.max(1e-6, input.sceneWidth), Math.max(1e-6, input.sceneHeight));
  gl.uniform4f(
    r.glassUniforms.sceneUv,
    scene.uvScale[0],
    scene.uvScale[1],
    scene.uvOffset[0],
    scene.uvOffset[1],
  );
  gl.uniform2f(r.glassUniforms.viewportOrigin, viewport.left, viewport.top);
  gl.uniform2f(r.glassUniforms.viewportSize, viewport.width, viewport.height);
  gl.uniform4f(r.glassUniforms.outputRect, originX, originY, outW, outH);
  gl.uniform2f(r.glassUniforms.lensOrigin, geometry.left, geometry.top);
  gl.uniform2f(r.glassUniforms.lensSize, Math.max(1e-6, geometry.width), Math.max(1e-6, geometry.height));
  gl.uniform1f(r.glassUniforms.radius, radius);
  gl.uniform2f(r.glassUniforms.ratio, ratioX, ratioY);
  gl.uniform3f(
    r.glassUniforms.chromaScale,
    baseScale * (1 + 0.2 * lens.chroma),
    baseScale * (1 + 0.1 * lens.chroma),
    baseScale,
  );
  gl.uniform1i(r.glassUniforms.maskMode, input.maskMode === "map" ? 1 : 0);

  // Chrome uniforms: zero alphas / zero strength are exact no-ops in the
  // shader, so the rect-mask path stays byte-identical to the pre-chrome one.
  const chrome = input.chrome;
  gl.uniform1f(r.glassUniforms.alphaDistRange, input.alphaDistRange ?? MERGED_ALPHA_DISTANCE_RANGE);
  const tint = chrome?.tint ?? [0, 0, 0, 0];
  gl.uniform4f(r.glassUniforms.tintColor, tint[0], tint[1], tint[2], tint[3]);
  const border = chrome?.border ?? [0, 0, 0, 0];
  gl.uniform4f(r.glassUniforms.borderColor, border[0], border[1], border[2], border[3]);
  gl.uniform1f(r.glassUniforms.borderWidth, chrome?.borderWidth ?? 0);
  const highlight = chrome?.highlight ?? [1, 1, 1];
  gl.uniform3f(r.glassUniforms.highlightColor, highlight[0], highlight[1], highlight[2]);
  gl.uniform1f(r.glassUniforms.highlightStrength, chrome?.highlightStrength ?? 0);
  const lightDir = chrome?.lightDir ?? [0, -1];
  gl.uniform2f(r.glassUniforms.lightDir, lightDir[0], lightDir[1]);
  gl.uniform1f(r.glassUniforms.highlightSpread, chrome?.highlightSpread ?? 0);
  gl.uniform1f(r.glassUniforms.highlightCore, chrome?.highlightCore ?? 0);
  const aniso = chrome?.highlightAniso ?? [1, 1];
  gl.uniform2f(r.glassUniforms.highlightAniso, aniso[0], aniso[1]);
  // Interior glow: per-lens rects + gradient params. A zero lens count (or
  // zero glow alpha) keeps the glow loop inert; the shader only evaluates it
  // in mask mode 1 anyway.
  const lensRects = input.lensRects ?? [];
  const lensCount = Math.min(4, lensRects.length);
  gl.uniform1i(r.glassUniforms.glassLensCount, lensCount);
  for (let i = 0; i < 4; i += 1) {
    const rect = i < lensCount ? lensRects[i] : null;
    gl.uniform4f(
      r.glassUniforms.glassLensRect[i],
      rect?.x ?? 0,
      rect?.y ?? 0,
      rect?.halfW ?? 0,
      rect?.halfH ?? 0,
    );
  }
  const glowColor = chrome?.glowColor ?? [0, 0, 0, 0];
  gl.uniform4f(r.glassUniforms.glowColor, glowColor[0], glowColor[1], glowColor[2], glowColor[3]);
  const glowAnchor = chrome?.glowAnchor ?? [0.5, 0.5];
  gl.uniform2f(r.glassUniforms.glowAnchor, glowAnchor[0], glowAnchor[1]);
  const glowRadii = chrome?.glowRadii ?? [1, 1];
  gl.uniform2f(r.glassUniforms.glowRadii, glowRadii[0], glowRadii[1]);
  gl.uniform1f(r.glassUniforms.glowRotation, chrome?.glowRotation ?? 0);
  gl.uniform1f(r.glassUniforms.saturation, chrome?.saturation ?? 1);
  gl.uniform1f(r.glassUniforms.innerBrightness, chrome?.innerBrightness ?? 0);
  const innerLight = chrome?.innerLight ?? [0, 0, 0, 0];
  gl.uniform4f(r.glassUniforms.innerLight, innerLight[0], innerLight[1], innerLight[2], innerLight[3]);
  const innerLightPos = chrome?.innerLightPos ?? [0, 0];
  gl.uniform2f(r.glassUniforms.innerLightPos, innerLightPos[0], innerLightPos[1]);
  gl.uniform1f(r.glassUniforms.innerLightRadius, chrome?.innerLightRadius ?? 110);
  const shadowColor = chrome?.shadowColor ?? [0, 0, 0, 0];
  gl.uniform4f(r.glassUniforms.shadowColor, shadowColor[0], shadowColor[1], shadowColor[2], shadowColor[3]);
  const shadowOffset = chrome?.shadowOffset ?? [0, 0];
  gl.uniform2f(r.glassUniforms.shadowOffset, shadowOffset[0], shadowOffset[1]);
  gl.uniform1f(r.glassUniforms.shadowBlur, chrome?.shadowBlur ?? 0);

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  addGlassStageTime("glass", glassNow() - startedAt);
}

/** @internal Shared with the glass compositor. */
export function clampPixelRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.max(1, Math.min(ratio, 3));
}

/** @internal Shared with the glass compositor. */
export function defaultPixelRatio(): number {
  return typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
}

/** @internal Shared with the glass compositor. */
export function createLinearMapTexture(gl: WebGL2RenderingContext): WebGLTexture {
  return createLinearTexture(gl);
}
