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
import {
  addGlassProgram,
  createGlassPrograms,
  deleteGlassPrograms,
  glassProgramsSettled,
  requestGlassProgram,
  requireGlassProgram,
  setUniform1f,
  setUniform1i,
  setUniform2f,
  setUniform3f,
  setUniform4f,
  type GlassProgram,
  type GlassPrograms,
} from "./glass-programs";
import { beginProgramBuild, pollUntil } from "./programs";
import { surfaceBlurRadiusPx, surfaceFrostGamma } from "../../surface/look";
import { THUMB_REST_RIM } from "../../thumb/look";
import { resolveThumbOptics, thumbBlur, thumbChroma, type ThumbOpticsLook } from "../../thumb/optics";
import type { GlassThumbTint } from "../../thumb/tint";
import {
  GLASS_VERTEX_SHADER_SOURCE,
  drawProgramKind,
  glassFragmentSource,
  glassProgramKind,
  type GlassProgramKind,
} from "./shaders";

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
 * - the glass pass has one program per mask mode, built when first needed
 *   (see glass-programs.ts): `prepare()` says whether a draw can go ahead
 *   without waiting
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
   * Called when a renderer that was created not yet ready (see `isReady`)
   * becomes ready, and when a program that `prepare()` started building is
   * done. Not called when the renderer was ready from the start, nor when a
   * `render()` waited instead.
   */
  onReady?: () => void;
  /**
   * The mask mode of the draws to expect (default `"rect"`). The glass pass
   * has one shader program per mask mode; this one is built with the
   * renderer, the other the first time a draw needs it.
   */
  maskMode?: "rect" | "map";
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
  /**
   * Whether a `render()` with this mask mode can go ahead without waiting.
   * If its shader program is not built yet this starts building it and
   * returns false; `onReady` is called once it is done. Where the browser
   * cannot build in the background the program is built here, on the spot.
   */
  prepare(maskMode?: "rect" | "map"): boolean;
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

/** @internal Shared with the glass compositor (glass-compositor.ts). */
export interface GlResources {
  /** The glass pass's programs, one per mask mode (see glass-programs.ts). */
  glass: GlassPrograms;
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
  /**
   * The canvas is already the draw target: the last thing to touch this
   * context's framebuffer binding was another glass pass. The pass then
   * leaves the binding alone. Binding the canvas again is not free
   * everywhere: in Firefox each bind makes the next draw about 40
   * microseconds dearer, more than the rest of the pass put together.
   */
  canvasBound?: boolean;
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
  /** Stops waiting for a glass program that `prepare()` started building. */
  let stopProgramPolling: (() => void) | null = null;
  const loseContextExt = safeGetLoseContextExtension(gl);
  const firstKind = glassProgramKind(options.maskMode);

  /** The shader programs did not build: report it the way a lost context is reported. */
  const fail = (): void => {
    if (failed) return;
    failed = true;
    options.onContextLost?.();
  };

  /**
   * Starts building the GL resources. Where the browser can report progress
   * the build goes on in the background and `whenBuilt` runs once it is
   * usable; elsewhere it is done (and `whenBuilt` has run) on return. Throws
   * when the build cannot start, or fails on the spot.
   */
  const beginBuild = (whenBuilt: () => void): void => {
    const build = beginResources(gl, [firstKind]);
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
      fail();
      return false;
    }
  };

  const dropBuild = (): void => {
    stopPolling?.();
    stopPolling = null;
    stopProgramPolling?.();
    stopProgramPolling = null;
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
    prepare(maskMode) {
      if (destroyed || failed) return false;
      if (!resources) {
        // The renderer itself is still building, and `onReady` is on its
        // way. A mode it was not created for has its program started now.
        pending?.build.wantGlassProgram(glassProgramKind(maskMode));
        return false;
      }
      if (contextLost) return false;
      const r = resources;
      try {
        if (requestGlassProgram(gl, r.glass, glassProgramKind(maskMode))) return true;
      } catch {
        fail();
        return false;
      }
      stopProgramPolling ??= pollUntil(() => {
        if (resources !== r) return true;
        if (!glassProgramsSettled(r.glass)) return false;
        stopProgramPolling = null;
        options.onReady?.();
        return true;
      });
      return false;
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
      // Likewise for this draw's glass program, if nothing built it yet.
      try {
        requireGlassProgram(gl, r.glass, drawProgramKind(input));
      } catch {
        fail();
        return;
      }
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

      // Match the CPU path: blur radius in device pixels. A thumb's is its look's (none by default).
      // A surface's is its frost, averaged in the look's gamma.
      const { blurRadiusPx, gamma } = sceneBlur(input, pixelRatio);
      const key = {
        sceneKey: input.sceneKey ?? null,
        sceneWidth: sceneW,
        sceneHeight: sceneH,
        blurRadiusPx,
        gamma,
      };
      const cacheValid = blurredSceneMatches(r.scene, key);
      countBlurCache(cacheValid);
      if (!cacheValid) {
        prepareBlurredScene(
          gl,
          r.blur,
          r.vao,
          r.scene,
          input,
          sceneW,
          sceneH,
          blurRadiusPx,
          pixelRatio,
          gamma,
        );
        r.scene.key = key;
      }

      if (!input.thumb && !input.surface && r.uploadedMap !== input.map) {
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
  /**
   * Says a draw of this kind is on its way. If the build was not started
   * with that kind's glass program, this starts it now, alongside the
   * others, so it does not have to start from nothing once they are done.
   * Never waits and never throws: a program that does not build is
   * reported by the draw that asks for it.
   */
  wantGlassProgram(kind: GlassProgramKind): void;
  /** Releases what the build created. */
  cancel(): void;
}

/**
 * @internal Shared with the glass compositor. Starts compiling the blur
 * stage's two programs and a glass program for each of `kinds`, and returns
 * at once; nothing else is created until `finish()`. Glass programs of other
 * kinds are built when a draw first needs one. Throws when the context
 * cannot even create the shaders.
 */
export function beginResources(
  gl: WebGL2RenderingContext,
  kinds: readonly GlassProgramKind[] = ["rect"],
): PendingResources {
  const glassKinds = [...new Set(kinds)];
  const build = beginProgramBuild(gl, GLASS_VERTEX_SHADER_SOURCE, [
    DOWNSAMPLE_FRAGMENT_SHADER_SOURCE,
    BLUR_FRAGMENT_SHADER_SOURCE,
    ...glassKinds.map(glassFragmentSource),
  ]);
  // Glass programs asked for while this build is going on. The ones it was
  // started with join them in `finish()`.
  const glass = createGlassPrograms();
  let over = false;
  return {
    parallel: build.parallel,
    isComplete: () => build.isComplete(),
    finish() {
      over = true;
      let programs: WebGLProgram[] = [];
      try {
        programs = build.finish();
        return assembleResources(gl, programs[0], programs[1], glass, glassKinds, programs.slice(2));
      } catch (error) {
        // Nothing else would ever release the programs.
        try {
          for (const program of programs) gl.deleteProgram(program);
        } catch {
          // Lost context — nothing to release.
        }
        deleteGlassPrograms(gl, glass);
        throw error;
      }
    },
    wantGlassProgram(kind) {
      if (over || glassKinds.includes(kind)) return;
      try {
        requestGlassProgram(gl, glass, kind);
      } catch {
        // Remembered in `glass`: the draw that needs it gets the error.
      }
    },
    cancel() {
      over = true;
      build.cancel();
      deleteGlassPrograms(gl, glass);
    },
  };
}

/** @internal Shared with the glass compositor. Builds the resources, waiting for the shader programs. */
export function createResources(
  gl: WebGL2RenderingContext,
  kinds: readonly GlassProgramKind[] = ["rect"],
): GlResources {
  return beginResources(gl, kinds).finish();
}

function assembleResources(
  gl: WebGL2RenderingContext,
  downsampleProgram: WebGLProgram,
  blurProgram: WebGLProgram,
  glass: GlassPrograms,
  glassKinds: readonly GlassProgramKind[],
  glassPrograms: readonly WebGLProgram[],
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
  glassKinds.forEach((kind, index) => addGlassProgram(gl, glass, kind, glassPrograms[index]));

  return { glass, quadBuffer, vao, blur, scene, mapTexture, uploadedMap: null };
}

/** @internal Shared with the glass compositor. */
export function deleteResources(gl: WebGL2RenderingContext, r: GlResources): void {
  try {
    deleteBlurStage(gl, r.blur);
    deleteGlassPrograms(gl, r.glass);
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

// Defaults for chrome a merged draw leaves out (allocated once, not per draw).
const NO_COLOR: readonly number[] = [0, 0, 0, 0];
const WHITE: readonly number[] = [1, 1, 1];
const LIGHT_FROM_ABOVE: readonly number[] = [0, -1];
const ONES: readonly number[] = [1, 1];
const CENTRE: readonly number[] = [0.5, 0.5];
const ORIGIN: readonly number[] = [0, 0];
const NO_LENS_RECTS: NonNullable<WebglGlassDrawInput["lensRects"]> = [];
const LENS_RECT_UNIFORMS = [
  "u_glassLensRect[0]",
  "u_glassLensRect[1]",
  "u_glassLensRect[2]",
  "u_glassLensRect[3]",
] as const;

/**
 * @internal Shared with the glass compositor, which passes pooled map
 * textures instead of the per-renderer `r.mapTexture`, and an origin so many
 * instances can be drawn into separate regions of one canvas (see
 * `GlassPassTarget`). The pass fills exactly that `outW` × `outH` region and
 * nothing outside it. Throws if the draw's glass program does not build.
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
  const geometry = input.geometry;
  const radius = Math.max(0, Math.min(geometry.radius, geometry.width / 2, geometry.height / 2));
  // Waits for the program if nothing built it yet; callers that must not
  // wait ask `requestGlassProgram` first.
  const p = requireGlassProgram(gl, r.glass, drawProgramKind(input));

  if (!target.canvasBound) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(originX, originY, outW, outH);
  gl.disable(gl.BLEND);
  gl.useProgram(p.program);
  gl.bindVertexArray(r.vao);

  gl.activeTexture(gl.TEXTURE0);
  const scene = target.scene ?? r.scene;
  gl.bindTexture(gl.TEXTURE_2D, scene.texture);

  // Every uniform goes through a setter that skips the GL call when the
  // program already holds the value (see glass-programs.ts).
  setUniform1i(gl, p, "u_scene", 0);
  setUniform2f(gl, p, "u_sceneSize", Math.max(1e-6, input.sceneWidth), Math.max(1e-6, input.sceneHeight));
  setUniform4f(gl, p, "u_sceneUv", scene.uvScale[0], scene.uvScale[1], scene.uvOffset[0], scene.uvOffset[1]);
  setUniform2f(gl, p, "u_viewportOrigin", viewport.left, viewport.top);
  setUniform2f(gl, p, "u_viewportSize", viewport.width, viewport.height);
  setUniform4f(gl, p, "u_outputRect", originX, originY, outW, outH);

  if (p.kind === "thumb" && input.thumb) {
    const thumb = input.thumb;
    const look = thumb.look;
    const halfW = geometry.width / 2;
    const halfH = geometry.height / 2;
    setUniform4f(gl, p, "u_box", geometry.left + halfW, geometry.top + halfH, halfW, halfH);
    // CSS px per output pixel: the width of the anti-aliasing ramp.
    setUniform3f(gl, p, "u_corner", radius, look.smoothing, viewport.width / outW);
    setUniform4f(gl, p, "u_state", thumb.lift, thumb.alpha, thumb.kind === "switch" ? 1 : 0, look.dark);
    setUniform4f(gl, p, "u_pinch", look.pinchX, look.pinchY, look.squeeze, look.enter);
    setUniform4f(gl, p, "u_rim", look.rimBand, look.rimBend, look.dispersion, look.reflect);
    setUniform4f(gl, p, "u_face", look.veil, look.vivid, look.shoulderShade, look.endShade);
    setUniform4f(gl, p, "u_lighting", look.shine, look.sheen, look.hairline, look.hairlineCap);
    setUniform4f(gl, p, "u_shadow", look.shadow, look.shadowOffset, look.shadowBlur, look.shadowWidth);
    setUniform2f(gl, p, "u_edge", look.hairlineWidth, look.rimShade);
    setUniform4f(
      gl,
      p,
      "u_rest",
      THUMB_REST_RIM.bezel,
      THUMB_REST_RIM.pull,
      THUMB_REST_RIM.falloff,
      THUMB_REST_RIM.dispersion,
    );
    setLensAndTintUniforms(gl, p, look, thumb.tint, halfW, halfH, radius);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    addGlassStageTime("glass", glassNow() - startedAt);
    return;
  }

  if (p.kind === "surface" && input.surface) {
    const surface = input.surface;
    const look = surface.look;
    const halfW = geometry.width / 2;
    const halfH = geometry.height / 2;
    setUniform4f(gl, p, "u_box", geometry.left + halfW, geometry.top + halfH, halfW, halfH);
    // CSS px per output pixel: the width of the anti-aliasing ramp.
    setUniform3f(gl, p, "u_corner", radius, look.smoothing, viewport.width / outW);
    const light = clamp01(surface.light ?? 0) * look.pressLight;
    setUniform4f(gl, p, "u_state", light, surface.alpha ?? 1, clamp01(look.dim), 0);
    setUniform4f(gl, p, "u_tone", look.lift, look.gain, look.curve, look.saturation);
    setUniform4f(gl, p, "u_colour", look.tintColorR, look.tintColorG, look.tintColorB, look.tintColor);
    setUniform4f(gl, p, "u_cast", look.shadowX, look.shadowY, look.shadowBlur / 2, look.shadowSpread);
    setUniform4f(gl, p, "u_lighting", look.shine, look.sheen, look.hairline, look.hairlineCap);
    setUniform4f(gl, p, "u_shadow", look.shadow, 0, 0, 0);
    // The scene holds the frost in the gamma it was averaged in: the shader undoes that.
    setUniform2f(gl, p, "u_edge", look.hairlineWidth, 1 / (scene.key.gamma ?? 1));
    // Never an outward pull, nor a falloff under 0.5 (src/surface/shade.ts holds them the same).
    setUniform4f(
      gl,
      p,
      "u_rest",
      look.bezel,
      Math.max(0, look.pull),
      Math.max(0.5, look.falloff),
      clamp01(look.dispersion),
    );
    setLensAndTintUniforms(gl, p, look, surface.tint, halfW, halfH, radius);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    addGlassStageTime("glass", glassNow() - startedAt);
    return;
  }

  const lens = input.lens;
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

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, target.mapTexture ?? r.mapTexture);
  setUniform1i(gl, p, "u_map", 1);
  setUniform2f(gl, p, "u_lensOrigin", geometry.left, geometry.top);
  setUniform2f(gl, p, "u_lensSize", Math.max(1e-6, geometry.width), Math.max(1e-6, geometry.height));
  setUniform2f(gl, p, "u_ratio", ratioX, ratioY);
  // Equal components (chroma 0) make the shader read the scene once
  // instead of three times.
  setUniform3f(
    gl,
    p,
    "u_chromaScale",
    baseScale * (1 + 0.2 * lens.chroma),
    baseScale * (1 + 0.1 * lens.chroma),
    baseScale,
  );

  if (p.kind === "rect") {
    setUniform1f(gl, p, "u_radius", radius);
  } else {
    // Chrome: zero alphas / zero strength are exact no-ops in the shader.
    const chrome = input.chrome;
    setUniform1f(gl, p, "u_alphaDistRange", input.alphaDistRange ?? MERGED_ALPHA_DISTANCE_RANGE);
    const tint = chrome?.tint ?? NO_COLOR;
    setUniform4f(gl, p, "u_tintColor", tint[0], tint[1], tint[2], tint[3]);
    const border = chrome?.border ?? NO_COLOR;
    setUniform4f(gl, p, "u_borderColor", border[0], border[1], border[2], border[3]);
    setUniform1f(gl, p, "u_borderWidth", chrome?.borderWidth ?? 0);
    const highlight = chrome?.highlight ?? WHITE;
    setUniform3f(gl, p, "u_highlightColor", highlight[0], highlight[1], highlight[2]);
    setUniform1f(gl, p, "u_highlightStrength", chrome?.highlightStrength ?? 0);
    const lightDir = chrome?.lightDir ?? LIGHT_FROM_ABOVE;
    setUniform2f(gl, p, "u_lightDir", lightDir[0], lightDir[1]);
    setUniform1f(gl, p, "u_highlightSpread", chrome?.highlightSpread ?? 0);
    setUniform1f(gl, p, "u_highlightCore", chrome?.highlightCore ?? 0);
    const aniso = chrome?.highlightAniso ?? ONES;
    setUniform2f(gl, p, "u_highlightAniso", aniso[0], aniso[1]);
    // Interior glow: per-lens rects + gradient params. A zero lens count (or
    // zero glow alpha) keeps the glow loop inert.
    const lensRects = input.lensRects ?? NO_LENS_RECTS;
    const lensCount = Math.min(4, lensRects.length);
    setUniform1i(gl, p, "u_glassLensCount", lensCount);
    for (let i = 0; i < 4; i += 1) {
      const rect = i < lensCount ? lensRects[i] : null;
      setUniform4f(gl, p, LENS_RECT_UNIFORMS[i], rect?.x ?? 0, rect?.y ?? 0, rect?.halfW ?? 0, rect?.halfH ?? 0);
    }
    const glowColor = chrome?.glowColor ?? NO_COLOR;
    setUniform4f(gl, p, "u_glowColor", glowColor[0], glowColor[1], glowColor[2], glowColor[3]);
    const glowAnchor = chrome?.glowAnchor ?? CENTRE;
    setUniform2f(gl, p, "u_glowAnchor", glowAnchor[0], glowAnchor[1]);
    const glowRadii = chrome?.glowRadii ?? ONES;
    setUniform2f(gl, p, "u_glowRadii", glowRadii[0], glowRadii[1]);
    setUniform1f(gl, p, "u_glowRotation", chrome?.glowRotation ?? 0);
    setUniform1f(gl, p, "u_saturation", chrome?.saturation ?? 1);
    setUniform1f(gl, p, "u_innerBrightness", chrome?.innerBrightness ?? 0);
    const innerLight = chrome?.innerLight ?? NO_COLOR;
    setUniform4f(gl, p, "u_innerLight", innerLight[0], innerLight[1], innerLight[2], innerLight[3]);
    const innerLightPos = chrome?.innerLightPos ?? ORIGIN;
    setUniform2f(gl, p, "u_innerLightPos", innerLightPos[0], innerLightPos[1]);
    setUniform1f(gl, p, "u_innerLightRadius", chrome?.innerLightRadius ?? 110);
    const shadowColor = chrome?.shadowColor ?? NO_COLOR;
    setUniform4f(gl, p, "u_shadowColor", shadowColor[0], shadowColor[1], shadowColor[2], shadowColor[3]);
    const shadowOffset = chrome?.shadowOffset ?? ORIGIN;
    setUniform2f(gl, p, "u_shadowOffset", shadowOffset[0], shadowOffset[1]);
    setUniform1f(gl, p, "u_shadowBlur", chrome?.shadowBlur ?? 0);
  }

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  addGlassStageTime("glass", glassNow() - startedAt);
}

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1);

/**
 * What the thumb and the surface programs share beyond their looks: the
 * library's own lens and a glass tint, for a box of this half size.
 */
function setLensAndTintUniforms(
  gl: WebGL2RenderingContext,
  p: GlassProgram,
  look: ThumbOpticsLook,
  tint: GlassThumbTint | null | undefined,
  halfW: number,
  halfH: number,
  radius: number,
): void {
  // The library's own lens over the look's (src/thumb/optics.ts). Off, the shader skips it.
  const optics = resolveThumbOptics(look, { hx: halfW, hy: halfH, radius });
  setUniform2f(gl, p, "u_opticsMode", optics ? 1 : 0, thumbChroma(look));
  if (optics) {
    setUniform4f(gl, p, "u_optics", optics.scaleX, optics.scaleY, optics.depth, optics.splay);
    setUniform4f(gl, p, "u_opticsDome", optics.domeRx, optics.domeRy, optics.domeScaleX, optics.domeScaleY);
    setUniform4f(gl, p, "u_opticsLight", optics.glow, optics.edge, optics.glowThreshold, optics.glowRange);
    setUniform4f(
      gl,
      p,
      "u_opticsLightShape",
      optics.glowExponent,
      optics.edgeExponent,
      optics.lightX,
      optics.lightY,
    );
  }
  // A glass tint over the lens (src/thumb/tint.ts). Without one the shader skips it.
  setUniform2f(gl, p, "u_tintMode", tint ? 1 : 0, tint ? tint.saturation : 1);
  if (tint) {
    setUniform4f(gl, p, "u_tintFill", tint.fill[0], tint.fill[1], tint.fill[2], tint.fill[3]);
    setUniform4f(gl, p, "u_tintBorder", tint.border[0], tint.border[1], tint.border[2], tint.border[3]);
    setUniform4f(gl, p, "u_tintGlow", tint.glow[0], tint.glow[1], tint.glow[2], tint.glow[3]);
    setUniform4f(
      gl,
      p,
      "u_tintGlowBox",
      tint.glowAnchor[0],
      tint.glowAnchor[1],
      tint.glowRadii[0],
      tint.glowRadii[1],
    );
    setUniform4f(
      gl,
      p,
      "u_tintGlowShape",
      tint.glowCore,
      tint.glowSpread,
      Math.cos(tint.glowRotation),
      Math.sin(tint.glowRotation),
    );
    setUniform4f(gl, p, "u_tintShadow", tint.shadow[0], tint.shadow[1], tint.shadow[2], tint.shadowScale);
  }
}

/**
 * What a draw's scene is blurred by: the box radius in scene pixels, and
 * the power it is averaged in. A lens's is its `blur`; a thumb's its
 * look's (none by default); a surface's its frost, in the look's gamma.
 */
export function sceneBlur(
  input: Pick<WebglGlassDrawInput, "lens" | "thumb" | "surface">,
  pixelRatio: number,
): { blurRadiusPx: number; gamma: number } {
  if (!input.thumb && input.surface) {
    return {
      blurRadiusPx: surfaceBlurRadiusPx(input.surface.look, pixelRatio),
      gamma: surfaceFrostGamma(input.surface.look, pixelRatio),
    };
  }
  const blur = input.thumb ? thumbBlur(input.thumb.look) : input.lens.blur;
  return { blurRadiusPx: Math.round(Math.max(0, blur) * pixelRatio), gamma: 1 };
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
