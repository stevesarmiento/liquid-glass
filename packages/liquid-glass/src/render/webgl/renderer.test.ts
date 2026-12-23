import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { clampLensScales } from "../../engine/map-slope";
import { MERGED_ALPHA_DISTANCE_RANGE } from "../../engine/merged";
import { computeDomeConstants, generateDisplacementMap } from "../../engine/ts-engine";
import type { DisplacementMap } from "../../engine/types";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../../scene/perf-stats";
import {
  beginResources,
  createResources,
  createWebglGlassRenderer,
  deleteResources,
  drawGlassPass,
  sceneBlur,
  type WebglGlassDrawInput,
} from "./renderer";
import { computeFitTransform, createBlurredScene, planBlur } from "./blur";
import { NEUTRAL_DISPLACEMENT_MAP } from "../contract";
import {
  GLASS_THUMB_LOOK_KEYS,
  THUMB_REST_RIM,
  glassThumbLook,
  type GlassThumbLens,
  type GlassThumbLook,
} from "../../thumb/look";
import { resolveThumbOptics } from "../../thumb/optics";
import type { GlassThumbTint } from "../../thumb/tint";
import {
  GLASS_SURFACE_LOOK_KEYS,
  glassSurfaceLook,
  surfaceBlurRadiusPx,
  surfaceFrostGamma,
  type GlassSurfaceDraw,
  type GlassSurfaceLook,
} from "../../surface/look";
import { glassUniformNames } from "./glass-programs";
import { createStubGl as createSharedStubGl, dataUploads, lastUniform, sceneUploads } from "./test-stub-gl";

/**
 * Minimal hand-rolled WebGL2 stub: records call names so tests can assert the
 * renderer's behavior without a real GL context (jsdom has none).
 */
function createStubGl() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (..._args: unknown[]) => {
      calls.push(name);
    };
  const constants = [
    "VERTEX_SHADER",
    "FRAGMENT_SHADER",
    "COMPILE_STATUS",
    "LINK_STATUS",
    "ARRAY_BUFFER",
    "STATIC_DRAW",
    "FLOAT",
    "TEXTURE_2D",
    "TEXTURE0",
    "TEXTURE1",
    "TEXTURE_MIN_FILTER",
    "TEXTURE_MAG_FILTER",
    "TEXTURE_WRAP_S",
    "TEXTURE_WRAP_T",
    "LINEAR",
    "CLAMP_TO_EDGE",
    "RGBA",
    "UNSIGNED_BYTE",
    "FRAMEBUFFER",
    "COLOR_ATTACHMENT0",
    "TRIANGLE_STRIP",
    "BLEND",
    "COLOR_BUFFER_BIT",
    "UNPACK_FLIP_Y_WEBGL",
    "UNPACK_PREMULTIPLY_ALPHA_WEBGL",
  ] as const;
  const gl: Record<string, unknown> = {};
  constants.forEach((name, index) => {
    gl[name] = index + 1;
  });
  Object.assign(gl, {
    createShader: () => ({}),
    shaderSource: record("shaderSource"),
    compileShader: record("compileShader"),
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    deleteShader: record("deleteShader"),
    createProgram: () => ({}),
    attachShader: record("attachShader"),
    linkProgram: record("linkProgram"),
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    deleteProgram: record("deleteProgram"),
    createBuffer: () => ({}),
    bindBuffer: record("bindBuffer"),
    bufferData: record("bufferData"),
    deleteBuffer: record("deleteBuffer"),
    createVertexArray: () => ({}),
    bindVertexArray: record("bindVertexArray"),
    deleteVertexArray: record("deleteVertexArray"),
    enableVertexAttribArray: record("enableVertexAttribArray"),
    vertexAttribPointer: record("vertexAttribPointer"),
    createTexture: () => ({}),
    bindTexture: record("bindTexture"),
    texParameteri: record("texParameteri"),
    texImage2D: record("texImage2D"),
    deleteTexture: record("deleteTexture"),
    pixelStorei: record("pixelStorei"),
    activeTexture: record("activeTexture"),
    createFramebuffer: () => ({}),
    bindFramebuffer: record("bindFramebuffer"),
    framebufferTexture2D: record("framebufferTexture2D"),
    deleteFramebuffer: record("deleteFramebuffer"),
    useProgram: record("useProgram"),
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    // Record uniform writes with their target name and values so tests can
    // assert specific uniforms (e.g. u_maskMode, the chrome uniforms).
    uniform1i: recordUniform("uniform1i", calls),
    uniform1f: recordUniform("uniform1f", calls),
    uniform2f: recordUniform("uniform2f", calls),
    uniform3f: recordUniform("uniform3f", calls),
    uniform4f: recordUniform("uniform4f", calls),
    uniform1fv: record("uniform1fv"),
    viewport: record("viewport"),
    disable: record("disable"),
    drawArrays: record("drawArrays"),
    clearColor: record("clearColor"),
    clear: record("clear"),
    isContextLost: () => false,
    getExtension: (name: string) =>
      name === "WEBGL_lose_context" ? { loseContext: record("loseContext") } : null,
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls };
}

function recordUniform(name: string, calls: string[]) {
  return (location: { name?: string } | null, ...values: number[]) => {
    calls.push(`${name}:${location?.name ?? "?"}=${values.join(",")}`);
  };
}

function createStubCanvas(gl: WebGL2RenderingContext | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  vi.spyOn(canvas, "getContext").mockImplementation((type: string) =>
    type === "webgl2" ? (gl as never) : null,
  );
  return canvas;
}

function makeMap(size = 4): DisplacementMap {
  return { width: size, height: size, rgba: new Uint8ClampedArray(size * size * 4).fill(128) };
}

function makeDrawInput(overrides: Partial<WebglGlassDrawInput> = {}): WebglGlassDrawInput {
  const lens = normalizeLensParams({ width: 32, height: 20, radius: 8, mapSize: 16 });
  const scene = document.createElement("canvas");
  scene.width = 64;
  scene.height = 48;
  return {
    scene,
    sceneKey: "scene-a",
    map: makeMap(),
    lens,
    geometry: { left: 10, top: 6, width: lens.width, height: lens.height, radius: lens.radius },
    sceneWidth: 64,
    sceneHeight: 48,
    pixelRatio: 1,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createWebglGlassRenderer", () => {
  it("returns null when getContext returns null (jsdom default)", () => {
    const canvas = document.createElement("canvas");
    expect(createWebglGlassRenderer(canvas)).toBeNull();
  });

  it("returns null when getContext returns a non-WebGL2 object", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue({
      clearRect: () => undefined,
      putImageData: () => undefined,
    } as unknown as CanvasRenderingContext2D);
    expect(createWebglGlassRenderer(canvas)).toBeNull();
  });

  it("creates a renderer over a WebGL2-like context and draws", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    expect(renderer).not.toBeNull();
    renderer?.render(makeDrawInput());

    // Blit + glass passes at minimum (blur 2.4 adds two more).
    expect(calls.filter((name) => name === "drawArrays").length).toBeGreaterThanOrEqual(2);
    // Scene and map textures uploaded.
    expect(calls.filter((name) => name === "texImage2D").length).toBeGreaterThanOrEqual(2);
    renderer?.destroy();
  });

  it("writes unclamped u_chromaScale for a defaults-look map (no-fold clamp is a no-op)", () => {
    const { gl, calls } = createStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl));
    const lens = normalizeLensParams();
    const map = generateDisplacementMap(lens);

    renderer?.render(
      makeDrawInput({
        map,
        lens,
        geometry: { left: 0, top: 0, width: lens.width, height: lens.height, radius: lens.radius },
      }),
    );

    const base = Math.max(lens.scaleX, lens.scaleY);
    expect(calls).toContain(
      `uniform3f:u_chromaScale=${base * (1 + 0.2 * lens.chroma)},${base * (1 + 0.1 * lens.chroma)},${base}`,
    );
    renderer?.destroy();
  });

  it("clamps u_chromaScale for a folding lens (no-fold clamp)", () => {
    const { gl, calls } = createStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl));
    const lens = normalizeLensParams({ width: 36, height: 22, radius: 11, mapSize: 128 });
    const map = generateDisplacementMap(lens);

    renderer?.render(
      makeDrawInput({
        map,
        lens,
        geometry: { left: 0, top: 0, width: lens.width, height: lens.height, radius: lens.radius },
      }),
    );

    const clamped = clampLensScales(map, lens, { strength: 1 });
    expect(clamped.scaleX).toBeLessThan(lens.scaleX);
    const base = Math.max(clamped.scaleX, clamped.scaleY);
    expect(calls).toContain(
      `uniform3f:u_chromaScale=${base * (1 + 0.2 * lens.chroma)},${base * (1 + 0.1 * lens.chroma)},${base}`,
    );
    renderer?.destroy();
  });

  it("draws a map-mask input with the merged program and a rect one with the rect program", () => {
    const { gl, drawTargets, drawKinds } = createSharedStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl));
    /** The kind of the program the last draw to the canvas used. */
    const lastGlassKind = () => drawKinds[drawTargets.lastIndexOf(null)];

    // Non-square merged map: upload path uses map.width/height directly.
    const map: DisplacementMap = {
      width: 8,
      height: 4,
      rgba: new Uint8ClampedArray(8 * 4 * 4).fill(128),
    };
    renderer?.render(makeDrawInput({ map, maskMode: "map" }));
    expect(lastGlassKind()).toBe("merged");

    renderer?.render(makeDrawInput());
    expect(lastGlassKind()).toBe("rect");

    renderer?.render(makeDrawInput({ maskMode: "rect" }));
    expect(lastGlassKind()).toBe("rect");
    renderer?.destroy();
  });

  it("sets the chrome uniforms from the draw input in map mode", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    renderer?.render(
      makeDrawInput({
        maskMode: "map",
        alphaDistRange: 24,
        lensRects: [
          { x: 30, y: 40, halfW: 30, halfH: 30 },
          { x: 90, y: 40, halfW: 20, halfH: 25 },
        ],
        chrome: {
          tint: [0.1, 0.2, 0.3, 0.4],
          border: [0.5, 0.6, 0.7, 0.8],
          borderWidth: 1.5,
          highlight: [1, 0.9, 0.8],
          highlightStrength: 0.35,
          lightDir: [0, -1],
          highlightSpread: 0.68,
          highlightCore: 0.36,
          highlightAniso: [1.16, 0.74],
          glowColor: [1, 0.95, 0.9, 0.62],
          glowAnchor: [0.24, -0.2],
          glowRadii: [1.16, 0.74],
          glowRotation: -0.1745,
          saturation: 1.22,
          shadowColor: [0, 0.1, 0.2, 0.28],
          shadowOffset: [0, 11],
          shadowBlur: 29,
        },
      }),
    );

    expect(calls).toContain("uniform1f:u_alphaDistRange=24");
    expect(calls).toContain("uniform4f:u_tintColor=0.1,0.2,0.3,0.4");
    expect(calls).toContain("uniform4f:u_borderColor=0.5,0.6,0.7,0.8");
    expect(calls).toContain("uniform1f:u_borderWidth=1.5");
    expect(calls).toContain("uniform3f:u_highlightColor=1,0.9,0.8");
    expect(calls).toContain("uniform1f:u_highlightStrength=0.35");
    expect(calls).toContain("uniform2f:u_lightDir=0,-1");
    expect(calls).toContain("uniform1f:u_highlightSpread=0.68");
    expect(calls).toContain("uniform1f:u_highlightCore=0.36");
    expect(calls).toContain("uniform2f:u_highlightAniso=1.16,0.74");
    // Interior glow: per-lens rects (center + half size) and glow params.
    expect(calls).toContain("uniform1i:u_glassLensCount=2");
    expect(calls).toContain("uniform4f:u_glassLensRect[0]=30,40,30,30");
    expect(calls).toContain("uniform4f:u_glassLensRect[1]=90,40,20,25");
    expect(calls).toContain("uniform4f:u_glassLensRect[2]=0,0,0,0");
    expect(calls).toContain("uniform4f:u_glassLensRect[3]=0,0,0,0");
    expect(calls).toContain("uniform4f:u_glowColor=1,0.95,0.9,0.62");
    expect(calls).toContain("uniform2f:u_glowAnchor=0.24,-0.2");
    expect(calls).toContain("uniform2f:u_glowRadii=1.16,0.74");
    expect(calls).toContain("uniform1f:u_glowRotation=-0.1745");
    expect(calls).toContain("uniform1f:u_saturation=1.22");
    expect(calls).toContain("uniform4f:u_shadowColor=0,0.1,0.2,0.28");
    expect(calls).toContain("uniform2f:u_shadowOffset=0,11");
    expect(calls).toContain("uniform1f:u_shadowBlur=29");
    renderer?.destroy();
  });

  it("a rect draw sets none of the chrome uniforms: its program has none", () => {
    const { gl, uniformCalls } = createSharedStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl));

    // Chrome given with a rect mask is ignored, as it always was.
    renderer?.render(
      makeDrawInput({
        chrome: {
          tint: [0.1, 0.2, 0.3, 0.4],
          border: [0.5, 0.6, 0.7, 0.8],
          borderWidth: 2,
          highlight: [1, 1, 1],
          highlightStrength: 0.5,
          lightDir: [0, -1],
        },
      }),
    );

    const glass = uniformCalls.filter((call) => call.program?.kind === "rect").map((call) => call.name);
    expect(glass.sort()).toEqual(
      [
        "u_scene",
        "u_map",
        "u_sceneSize",
        "u_sceneUv",
        "u_viewportOrigin",
        "u_viewportSize",
        "u_outputRect",
        "u_lensOrigin",
        "u_lensSize",
        "u_ratio",
        "u_chromaScale",
        "u_radius",
      ].sort(),
    );
    renderer?.destroy();
  });

  it("a merged draw sets no rect radius: its program has none", () => {
    const { gl, uniformCalls } = createSharedStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl));
    renderer?.render(makeDrawInput({ maskMode: "map" }));
    const glass = uniformCalls.filter((call) => call.program?.kind === "merged").map((call) => call.name);
    expect(glass).not.toContain("u_radius");
    expect(glass).toHaveLength(38);
    expect(new Set(glass).size).toBe(38);
    renderer?.destroy();
  });

  it("defaults the chrome uniforms of a merged draw without chrome to inert no-ops", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    renderer?.render(makeDrawInput({ maskMode: "map" }));

    // Zero alphas / zero strength / saturation 1 make the chrome a no-op in
    // the shader.
    expect(calls).toContain(`uniform1f:u_alphaDistRange=${MERGED_ALPHA_DISTANCE_RANGE}`);
    expect(calls).toContain("uniform4f:u_tintColor=0,0,0,0");
    expect(calls).toContain("uniform4f:u_borderColor=0,0,0,0");
    expect(calls).toContain("uniform1f:u_borderWidth=0");
    expect(calls).toContain("uniform3f:u_highlightColor=1,1,1");
    expect(calls).toContain("uniform1f:u_highlightStrength=0");
    expect(calls).toContain("uniform2f:u_lightDir=0,-1");
    expect(calls).toContain("uniform1f:u_highlightSpread=0");
    expect(calls).toContain("uniform1f:u_highlightCore=0");
    expect(calls).toContain("uniform2f:u_highlightAniso=1,1");
    // Interior glow stays inert: no lens rects, transparent glow color.
    expect(calls).toContain("uniform1i:u_glassLensCount=0");
    for (let i = 0; i < 4; i += 1) expect(calls).toContain(`uniform4f:u_glassLensRect[${i}]=0,0,0,0`);
    expect(calls).toContain("uniform4f:u_glowColor=0,0,0,0");
    expect(calls).toContain("uniform2f:u_glowAnchor=0.5,0.5");
    expect(calls).toContain("uniform2f:u_glowRadii=1,1");
    expect(calls).toContain("uniform1f:u_glowRotation=0");
    expect(calls).toContain("uniform1f:u_saturation=1");
    expect(calls).toContain("uniform1f:u_innerBrightness=0");
    expect(calls).toContain("uniform4f:u_innerLight=0,0,0,0");
    expect(calls).toContain("uniform2f:u_innerLightPos=0,0");
    expect(calls).toContain("uniform1f:u_innerLightRadius=110");
    expect(calls).toContain("uniform4f:u_shadowColor=0,0,0,0");
    expect(calls).toContain("uniform2f:u_shadowOffset=0,0");
    expect(calls).toContain("uniform1f:u_shadowBlur=0");
    renderer?.destroy();
  });

  it("tells the glass pass where the scene sits in its blurred texture", () => {
    const { gl, calls } = createStubGl();
    const renderer = createWebglGlassRenderer(createStubCanvas(gl))!;
    const base = makeDrawInput();

    // Light blur: the texture is the scene.
    renderer.render({ ...base, lens: { ...base.lens, blur: 2 } });
    expect(calls.filter((call) => call.startsWith("uniform4f:u_sceneUv="))).toEqual(["uniform4f:u_sceneUv=1,1,0,0"]);

    // Heavy blur: the scene is the inner cells of a padded grid.
    renderer.render({ ...base, sceneKey: "heavy", lens: { ...base.lens, blur: 12 } });
    const plan = planBlur(64, 48, 12);
    expect(plan.padX).toBeGreaterThan(0);
    expect(calls).toContain(
      `uniform4f:u_sceneUv=${[
        plan.innerWidth / plan.width,
        plan.innerHeight / plan.height,
        plan.padX / plan.width,
        plan.padY / plan.height,
      ].join(",")}`,
    );
    renderer.destroy();
  });

  it("caches the blurred scene by sceneKey and re-blurs when it changes", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);
    const input = makeDrawInput();

    renderer?.render(input);
    const drawsAfterFirst = calls.filter((name) => name === "drawArrays").length;

    renderer?.render(input);
    const drawsAfterSecond = calls.filter((name) => name === "drawArrays").length;
    // Cached: only the glass pass runs again.
    expect(drawsAfterSecond - drawsAfterFirst).toBe(1);

    renderer?.render({ ...input, sceneKey: "scene-b" });
    const drawsAfterThird = calls.filter((name) => name === "drawArrays").length;
    expect(drawsAfterThird - drawsAfterSecond).toBeGreaterThan(1);
    renderer?.destroy();
  });

  it("re-blurs every render when no sceneKey is provided", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);
    const input = makeDrawInput({ sceneKey: undefined });

    renderer?.render(input);
    const drawsAfterFirst = calls.filter((name) => name === "drawArrays").length;
    renderer?.render(input);
    const drawsAfterSecond = calls.filter((name) => name === "drawArrays").length;

    expect(drawsAfterSecond - drawsAfterFirst).toBe(drawsAfterFirst);
    renderer?.destroy();
  });

  it("stops rendering and reports loss after webglcontextlost", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const renderer = createWebglGlassRenderer(canvas, { onContextLost, onContextRestored });

    expect(renderer?.isContextLost()).toBe(false);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(renderer?.isContextLost()).toBe(true);
    expect(onContextLost).toHaveBeenCalledTimes(1);

    const drawsBefore = calls.filter((name) => name === "drawArrays").length;
    renderer?.render(makeDrawInput());
    expect(calls.filter((name) => name === "drawArrays").length).toBe(drawsBefore);

    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(renderer?.isContextLost()).toBe(false);
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    renderer?.render(makeDrawInput());
    expect(calls.filter((name) => name === "drawArrays").length).toBeGreaterThan(drawsBefore);
    renderer?.destroy();
  });

  it("disposes all GL resources on destroy and is idempotent", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    renderer?.destroy();
    expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
    expect(calls.filter((name) => name === "deleteTexture").length).toBe(4);
    expect(calls.filter((name) => name === "deleteFramebuffer").length).toBe(2);
    expect(calls.filter((name) => name === "deleteBuffer").length).toBe(1);
    expect(calls.filter((name) => name === "deleteVertexArray").length).toBe(1);
    expect(calls.filter((name) => name === "loseContext").length).toBe(1);

    const total = calls.length;
    renderer?.destroy();
    expect(calls.length).toBe(total);
    expect(renderer?.isContextLost()).toBe(true);

    // Render after destroy is a no-op.
    renderer?.render(makeDrawInput());
    expect(calls.length).toBe(total);
  });
});

describe("building the shader programs in the background", () => {
  const draws = (calls: string[]) => calls.filter((name) => name === "drawArrays").length;

  function setup(options: Parameters<typeof createWebglGlassRenderer>[1] = {}) {
    vi.useFakeTimers();
    const stub = createSharedStubGl({ parallelCompile: true });
    const canvas = createStubCanvas(stub.gl);
    const onReady = vi.fn();
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const renderer = createWebglGlassRenderer(canvas, { onReady, onContextLost, onContextRestored, ...options })!;
    return { ...stub, canvas, renderer, onReady, onContextLost, onContextRestored };
  }

  it("is created without waiting for the programs", () => {
    const { renderer, compile, onReady } = setup();
    expect(renderer).not.toBeNull();
    expect(renderer.isReady()).toBe(false);
    expect(renderer.isContextLost()).toBe(false);
    // Nothing was asked that would wait for the compiler.
    expect(compile.statusQueries).toBe(0);
    expect(onReady).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it("stays not ready, without ever waiting, for as long as the programs take", () => {
    const { renderer, compile, onReady } = setup();
    vi.advanceTimersByTime(2000);
    expect(renderer.isReady()).toBe(false);
    expect(compile.statusQueries).toBe(0);
    expect(compile.completionQueries).toBeGreaterThan(3);
    expect(onReady).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it("becomes ready and calls onReady once when the programs are done", () => {
    const { renderer, compile, onReady } = setup();
    vi.advanceTimersByTime(20);
    compile.complete = true;
    vi.advanceTimersByTime(4);
    expect(renderer.isReady()).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(onReady).toHaveBeenCalledTimes(1);
    // The poll is over.
    expect(vi.getTimerCount()).toBe(0);
    renderer.destroy();
  });

  it("draws normally once ready", () => {
    const { renderer, compile, calls } = setup();
    compile.complete = true;
    vi.advanceTimersByTime(0);
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBeGreaterThanOrEqual(2);
    renderer.destroy();
  });

  it("render() before the programs are done waits for them and draws", () => {
    const { renderer, compile, calls, onReady } = setup();
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBeGreaterThanOrEqual(2);
    expect(renderer.isReady()).toBe(true);
    // It had to ask for the real status: one read per program.
    expect(compile.statusQueries).toBe(3);
    // The caller that waited needs no callback, and the poll is over.
    vi.advanceTimersByTime(1000);
    expect(onReady).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    renderer.destroy();
  });

  it("clear() before the programs are done neither waits nor draws", () => {
    const { renderer, compile, calls } = setup();
    renderer.clear();
    expect(calls).not.toContain("clear");
    expect(compile.statusQueries).toBe(0);
    expect(renderer.isReady()).toBe(false);
    renderer.destroy();
  });

  it("programs that fail to build report it as a loss, so the owner falls back", () => {
    const { renderer, compile, calls, onReady, onContextLost } = setup();
    compile.linkOk = false;
    compile.complete = true;
    vi.advanceTimersByTime(0);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(onReady).not.toHaveBeenCalled();
    expect(renderer.isContextLost()).toBe(true);
    expect(renderer.isReady()).toBe(false);
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBe(0);
    // The failed programs were released, not leaked.
    expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
    renderer.destroy();
  });

  it("a failure found by a waiting render() is reported the same way", () => {
    const { renderer, compile, calls, onContextLost } = setup();
    compile.linkOk = false;
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBe(0);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.isContextLost()).toBe(true);
    // A failed renderer does not start over on a restore.
    renderer.canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(renderer.isContextLost()).toBe(true);
    renderer.destroy();
  });

  it("a context lost while building stops the poll and reports the loss", () => {
    const { renderer, canvas, compile, onReady, onContextLost } = setup();
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.isContextLost()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    compile.complete = true;
    vi.advanceTimersByTime(1000);
    expect(onReady).not.toHaveBeenCalled();
    expect(renderer.isReady()).toBe(false);
    renderer.destroy();
  });

  it("a context that reads as lost before its event arrives is not mistaken for a finished build", () => {
    const { renderer, compile, calls, setContextLost, onReady, onContextLost } = setup();
    compile.complete = true;
    setContextLost(true);
    vi.advanceTimersByTime(40);
    // Not finished, and not failed: the loss event decides what happens next.
    expect(onReady).not.toHaveBeenCalled();
    expect(onContextLost).not.toHaveBeenCalled();
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBe(0);
    renderer.destroy();
  });

  it("a restored context builds again in the background and reports back when it is usable", () => {
    const { renderer, canvas, compile, calls, onReady, onContextRestored } = setup();
    compile.complete = true;
    vi.advanceTimersByTime(0);
    expect(onReady).toHaveBeenCalledTimes(1);

    canvas.dispatchEvent(new Event("webglcontextlost"));
    compile.complete = false;
    const queries = compile.statusQueries;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    // Rebuilding: still reported lost, nothing waited for, nothing drawn.
    expect(renderer.isContextLost()).toBe(true);
    expect(onContextRestored).not.toHaveBeenCalled();
    expect(compile.statusQueries).toBe(queries);
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBe(0);

    compile.complete = true;
    vi.advanceTimersByTime(4);
    expect(renderer.isContextLost()).toBe(false);
    expect(renderer.isReady()).toBe(true);
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    // onReady is about creation only.
    expect(onReady).toHaveBeenCalledTimes(1);
    renderer.render(makeDrawInput());
    expect(draws(calls)).toBeGreaterThanOrEqual(2);
    renderer.destroy();
  });

  it("a second loss during the rebuild abandons that build too", () => {
    const { renderer, canvas, compile, onContextRestored } = setup();
    compile.complete = true;
    vi.advanceTimersByTime(0);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    compile.complete = false;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    canvas.dispatchEvent(new Event("webglcontextlost"));
    compile.complete = true;
    vi.advanceTimersByTime(1000);
    expect(onContextRestored).not.toHaveBeenCalled();
    expect(renderer.isContextLost()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    renderer.destroy();
  });

  it("destroy() while building releases the programs and stops the poll", () => {
    const { renderer, compile, calls, onReady } = setup();
    renderer.destroy();
    expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
    expect(calls.filter((name) => name === "deleteShader").length).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
    compile.complete = true;
    vi.advanceTimersByTime(1000);
    expect(onReady).not.toHaveBeenCalled();
    expect(renderer.isReady()).toBe(false);
  });

  it("destroy() after a background build releases everything a blocking one would", () => {
    const { renderer, compile, calls } = setup();
    compile.complete = true;
    vi.advanceTimersByTime(0);
    renderer.destroy();
    expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
    expect(calls.filter((name) => name === "deleteTexture").length).toBe(4);
    expect(calls.filter((name) => name === "deleteFramebuffer").length).toBe(2);
    expect(calls.filter((name) => name === "deleteBuffer").length).toBe(1);
    expect(calls.filter((name) => name === "deleteVertexArray").length).toBe(1);
  });

  describe("where the browser cannot report progress", () => {
    it("is ready on return, as before, and needs no onReady", () => {
      vi.useFakeTimers();
      const { gl, compile } = createSharedStubGl();
      const onReady = vi.fn();
      const renderer = createWebglGlassRenderer(createStubCanvas(gl), { onReady })!;
      expect(renderer.isReady()).toBe(true);
      // One status read per program, not one per shader as well.
      expect(compile.statusQueries).toBe(3);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(onReady).not.toHaveBeenCalled();
      renderer.destroy();
    });

    it("returns null when the programs do not build", () => {
      const { gl, compile, calls } = createSharedStubGl();
      compile.linkOk = false;
      expect(createWebglGlassRenderer(createStubCanvas(gl))).toBeNull();
      expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
    });

    it("isReady() is false while the context is lost and true again once restored", () => {
      const { gl } = createSharedStubGl();
      const canvas = createStubCanvas(gl);
      const renderer = createWebglGlassRenderer(canvas)!;
      canvas.dispatchEvent(new Event("webglcontextlost"));
      expect(renderer.isReady()).toBe(false);
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(renderer.isReady()).toBe(true);
      renderer.destroy();
      expect(renderer.isReady()).toBe(false);
    });
  });

  it("releases the programs when the rest of the resources cannot be created", () => {
    const { gl, calls } = createSharedStubGl();
    (gl as unknown as { createBuffer: () => unknown }).createBuffer = () => null;
    expect(createWebglGlassRenderer(createStubCanvas(gl))).toBeNull();
    expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
  });
});

describe("one glass program per mask mode", () => {
  /** Kinds of the programs created so far, in order. */
  const kinds = (programs: Array<{ kind: string }>) => programs.map((program) => program.kind);

  function setup(parallelCompile: boolean, options: Parameters<typeof createWebglGlassRenderer>[1] = {}) {
    vi.useFakeTimers();
    const stub = createSharedStubGl({ parallelCompile });
    const canvas = createStubCanvas(stub.gl);
    const onReady = vi.fn();
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const renderer = createWebglGlassRenderer(canvas, { onReady, onContextLost, onContextRestored, ...options })!;
    /** Kinds of the programs the canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    return { ...stub, canvas, renderer, onReady, onContextLost, onContextRestored, glassDraws };
  }

  describe("what is built with the renderer", () => {
    it("builds the rect program by default, and not the merged one", () => {
      const { renderer, programs } = setup(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      renderer.destroy();
    });

    it("builds the merged program instead when told to expect map masks", () => {
      const { renderer, programs } = setup(false, { maskMode: "map" });
      expect(kinds(programs)).toEqual(["downsample", "blur", "merged"]);
      renderer.destroy();
    });

    it("an explicit rect mask mode is the default", () => {
      const { renderer, programs } = setup(false, { maskMode: "rect" });
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      renderer.destroy();
    });

    it("issues that first program together with the blur programs, to build side by side", () => {
      const { renderer, programs, compile } = setup(true, { maskMode: "map" });
      expect(kinds(programs)).toEqual(["downsample", "blur", "merged"]);
      // One vertex shader shared by the three.
      expect(compile.shaderTypes).toHaveLength(4);
      expect(compile.statusQueries).toBe(0);
      renderer.destroy();
    });

    it("builds the same first program again after a restored context", () => {
      const { renderer, programs, canvas } = setup(false, { maskMode: "map" });
      canvas.dispatchEvent(new Event("webglcontextlost"));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(kinds(programs)).toEqual(["downsample", "blur", "merged", "downsample", "blur", "merged"]);
      renderer.destroy();
    });
  });

  describe("a glass program wanted while the first ones are still building", () => {
    const begin = (kinds?: Parameters<typeof beginResources>[1]) => {
      const stub = createSharedStubGl({ parallelCompile: true });
      const build = beginResources(stub.gl as unknown as WebGL2RenderingContext, kinds);
      return { ...stub, build, gl: stub.gl as unknown as WebGL2RenderingContext };
    };

    it("is started at once, alongside them, without waiting for anything", () => {
      const { build, programs, compile } = begin();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      build.wantGlassProgram("merged");
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(compile.statusQueries).toBe(0);
      expect(build.isComplete()).toBe(false);
      build.cancel();
    });

    it("is started once however often it is wanted", () => {
      const { build, programs } = begin();
      for (let i = 0; i < 5; i += 1) build.wantGlassProgram("merged");
      expect(programs).toHaveLength(4);
      build.cancel();
    });

    it("is not started again when the build already has it", () => {
      const first = begin();
      first.build.wantGlassProgram("rect");
      expect(first.programs).toHaveLength(3);
      first.build.cancel();

      const both = begin(["rect", "merged"]);
      both.build.wantGlassProgram("merged");
      both.build.wantGlassProgram("rect");
      expect(both.programs).toHaveLength(4);
      both.build.cancel();
    });

    it("comes with the resources: built if it is done by then, still building if not", () => {
      const done = begin();
      done.build.wantGlassProgram("merged");
      done.compile.complete = true;
      const resources = done.build.finish();
      expect(Object.keys(resources.glass.ready)).toEqual(["rect"]);
      expect(Object.keys(resources.glass.building)).toEqual(["merged"]);
      // No second build when a draw then asks for it.
      expect(done.programs).toHaveLength(4);
      deleteResources(done.gl, resources);
      expect(done.programs.every((program) => program.deleted)).toBe(true);
    });

    it("does not hold up the first programs: they are complete without it", () => {
      const { build, compile } = begin();
      build.wantGlassProgram("merged");
      compile.complete = true;
      expect(build.isComplete()).toBe(true);
      build.cancel();
    });

    it("is released when the build is cancelled, and wanting one afterwards starts nothing", () => {
      const { build, programs } = begin();
      build.wantGlassProgram("merged");
      build.cancel();
      expect(programs.every((program) => program.deleted)).toBe(true);
      build.wantGlassProgram("merged");
      expect(programs).toHaveLength(4);
    });

    it("is released when the first programs turn out not to build", () => {
      const { build, programs, compile } = begin();
      build.wantGlassProgram("merged");
      compile.linkOk = false;
      compile.complete = true;
      expect(() => build.finish()).toThrow();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });

    it("starts nothing once the resources have been handed over", () => {
      const { build, programs, compile, gl } = begin();
      compile.complete = true;
      const resources = build.finish();
      build.wantGlassProgram("merged");
      expect(programs).toHaveLength(3);
      deleteResources(gl, resources);
    });

    it("never throws, even when the program cannot be started", () => {
      const { build, gl } = begin();
      (gl as unknown as { createProgram: () => null }).createProgram = () => null;
      expect(() => build.wantGlassProgram("merged")).not.toThrow();
      build.cancel();
    });

    it("prepare() for the other mode while the renderer builds starts that mode's program too", () => {
      const { renderer, programs, compile, onReady, glassDraws } = setup(true);
      expect(renderer.prepare("map")).toBe(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(renderer.prepare("map")).toBe(false);
      expect(renderer.prepare("rect")).toBe(false);
      expect(programs).toHaveLength(4);
      expect(compile.statusQueries).toBe(0);

      compile.complete = true;
      vi.advanceTimersByTime(4);
      expect(onReady).toHaveBeenCalledTimes(1);
      // Both are there on the first ask.
      expect(renderer.prepare("map")).toBe(true);
      expect(renderer.prepare("rect")).toBe(true);
      expect(programs).toHaveLength(4);
      renderer.render(makeDrawInput({ maskMode: "map" }));
      expect(glassDraws()).toEqual(["merged"]);
      renderer.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });
  });

  describe("the other program, where the browser cannot build in the background", () => {
    it("is built by the first render that needs it, and drawn with", () => {
      const { renderer, programs, glassDraws } = setup(false);
      renderer.render(makeDrawInput());
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      renderer.render(makeDrawInput({ maskMode: "map" }));
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(glassDraws()).toEqual(["rect", "merged"]);
      renderer.destroy();
    });

    it("is built once, however often the two mask modes alternate", () => {
      const { renderer, programs, glassDraws } = setup(false);
      for (let i = 0; i < 3; i += 1) {
        renderer.render(makeDrawInput({ maskMode: "map" }));
        renderer.render(makeDrawInput());
      }
      expect(programs).toHaveLength(4);
      expect(glassDraws()).toEqual(["merged", "rect", "merged", "rect", "merged", "rect"]);
      renderer.destroy();
    });

    it("prepare() builds it on the spot and says yes", () => {
      const { renderer, programs, onReady } = setup(false);
      expect(renderer.prepare("map")).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      // Nothing was waited for in the background, so there is nothing to announce.
      vi.advanceTimersByTime(1000);
      expect(onReady).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      renderer.destroy();
    });

    it("is released with the renderer", () => {
      const { renderer, programs } = setup(false);
      renderer.render(makeDrawInput({ maskMode: "map" }));
      renderer.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });
  });

  describe("prepare()", () => {
    /** A renderer whose first programs are built, in a browser that builds in the background. */
    function ready(options: Parameters<typeof createWebglGlassRenderer>[1] = {}) {
      const context = setup(true, options);
      context.compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(context.renderer.isReady()).toBe(true);
      context.onReady.mockClear();
      context.compile.complete = false;
      context.compile.statusQueries = 0;
      return context;
    }

    it("says yes for the program the renderer was built with, and builds nothing", () => {
      const { renderer, programs } = ready();
      expect(renderer.prepare("rect")).toBe(true);
      expect(renderer.prepare()).toBe(true);
      expect(programs).toHaveLength(3);
      expect(vi.getTimerCount()).toBe(0);
      renderer.destroy();
    });

    it("says no for the other program, and starts building it without waiting", () => {
      const { renderer, programs, compile } = ready();
      expect(renderer.prepare("map")).toBe(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(compile.statusQueries).toBe(0);
      renderer.destroy();
    });

    it("starts one build however often it is asked", () => {
      const { renderer, programs, compile } = ready();
      for (let i = 0; i < 6; i += 1) expect(renderer.prepare("map")).toBe(false);
      vi.advanceTimersByTime(500);
      expect(renderer.prepare("map")).toBe(false);
      expect(programs).toHaveLength(4);
      expect(compile.statusQueries).toBe(0);
      // One poll, not one per call.
      expect(vi.getTimerCount()).toBe(1);
      renderer.destroy();
    });

    it("calls onReady once when that program is done, and then says yes", () => {
      const { renderer, compile, onReady, glassDraws } = ready();
      expect(renderer.prepare("map")).toBe(false);
      vi.advanceTimersByTime(40);
      expect(onReady).not.toHaveBeenCalled();
      compile.complete = true;
      vi.advanceTimersByTime(4);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(renderer.prepare("map")).toBe(true);
      // Reading the status of a finished program does not wait.
      expect(compile.statusQueries).toBe(1);
      renderer.render(makeDrawInput({ maskMode: "map" }));
      expect(glassDraws()).toEqual(["merged"]);
      vi.advanceTimersByTime(1000);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      renderer.destroy();
    });

    it("leaves the program already built usable meanwhile", () => {
      const { renderer, glassDraws, compile } = ready();
      expect(renderer.prepare("map")).toBe(false);
      expect(renderer.prepare("rect")).toBe(true);
      renderer.render(makeDrawInput());
      expect(glassDraws()).toEqual(["rect"]);
      // Drawing with the ready program waited for nothing.
      expect(compile.statusQueries).toBe(0);
      renderer.destroy();
    });

    it("says no while the renderer itself is still building, and starts nothing for the mode it was created for", () => {
      const { renderer, programs, onReady, compile } = setup(true);
      expect(renderer.prepare("rect")).toBe(false);
      expect(renderer.prepare()).toBe(false);
      expect(programs).toHaveLength(3);
      expect(compile.statusQueries).toBe(0);
      expect(onReady).not.toHaveBeenCalled();
      // No poll of its own either: the renderer's is already running.
      expect(vi.getTimerCount()).toBe(1);
      renderer.destroy();
    });

    it("says no after destroy and while the context is lost", () => {
      const { renderer, canvas, programs } = ready();
      canvas.dispatchEvent(new Event("webglcontextlost"));
      expect(renderer.prepare("rect")).toBe(false);
      expect(renderer.prepare("map")).toBe(false);
      renderer.destroy();
      expect(renderer.prepare("rect")).toBe(false);
      expect(programs).toHaveLength(3);
    });

    it("says no once a render() has found the context lost, before the browser reports it", () => {
      const { renderer, programs, setContextLost, glassDraws } = ready();
      setContextLost(true);
      renderer.render(makeDrawInput());
      expect(glassDraws()).toEqual([]);
      // The programs are still there, but nothing can be drawn with them.
      expect(renderer.prepare("rect")).toBe(false);
      expect(renderer.prepare("map")).toBe(false);
      expect(programs).toHaveLength(3);
      expect(vi.getTimerCount()).toBe(0);
      renderer.destroy();
    });

    it("a render() while the program is still building waits for it and draws", () => {
      const { renderer, compile, glassDraws, onReady } = ready();
      expect(renderer.prepare("map")).toBe(false);
      renderer.render(makeDrawInput({ maskMode: "map" }));
      expect(glassDraws()).toEqual(["merged"]);
      // It had to ask for the real status of that one program.
      expect(compile.statusQueries).toBe(1);
      expect(renderer.prepare("map")).toBe(true);
      // The poll finds nothing left to wait for and reports once.
      vi.advanceTimersByTime(1000);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      renderer.destroy();
    });

    it("a program that does not build is reported as a loss, so the owner falls back", () => {
      const { renderer, compile, onContextLost, onReady, glassDraws } = ready();
      expect(renderer.prepare("map")).toBe(false);
      compile.complete = true;
      compile.linkOk = false;
      vi.advanceTimersByTime(4);
      // The owner is told the wait is over; asking again finds the failure.
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(onContextLost).not.toHaveBeenCalled();
      expect(renderer.prepare("map")).toBe(false);
      expect(onContextLost).toHaveBeenCalledTimes(1);
      expect(renderer.isContextLost()).toBe(true);
      renderer.render(makeDrawInput());
      expect(glassDraws()).toEqual([]);
      // Reported once.
      expect(renderer.prepare("map")).toBe(false);
      expect(onContextLost).toHaveBeenCalledTimes(1);
      renderer.destroy();
    });

    it("a failure found by a waiting render() is reported the same way", () => {
      const { renderer, compile, onContextLost, glassDraws } = ready();
      compile.linkOk = false;
      renderer.render(makeDrawInput({ maskMode: "map" }));
      expect(glassDraws()).toEqual([]);
      expect(onContextLost).toHaveBeenCalledTimes(1);
      expect(renderer.isContextLost()).toBe(true);
      renderer.destroy();
    });

    it("a context lost while the program builds stops the poll; a restore builds the first program only", () => {
      const { renderer, canvas, compile, onReady, programs } = ready();
      expect(renderer.prepare("map")).toBe(false);
      canvas.dispatchEvent(new Event("webglcontextlost"));
      expect(vi.getTimerCount()).toBe(0);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(onReady).not.toHaveBeenCalled();
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      vi.advanceTimersByTime(0);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "downsample", "blur", "rect"]);
      // The merged program has to be asked for again.
      compile.complete = false;
      expect(renderer.prepare("map")).toBe(false);
      expect(programs).toHaveLength(8);
      renderer.destroy();
    });

    it("destroy() while the program builds releases it and stops the poll", () => {
      const { renderer, programs, compile, onReady } = ready();
      expect(renderer.prepare("map")).toBe(false);
      renderer.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(onReady).not.toHaveBeenCalled();
    });
  });
});

describe("uniforms are only sent when they change", () => {
  function setup() {
    const stub = createSharedStubGl();
    const canvas = createStubCanvas(stub.gl);
    const renderer = createWebglGlassRenderer(canvas)!;
    /** Names of the glass-pass uniforms sent since the last call. */
    const sent = () => {
      const names = stub.uniformCalls
        .filter((call) => call.program?.kind === "rect" || call.program?.kind === "merged")
        .map((call) => call.name);
      stub.uniformCalls.length = 0;
      return names.sort();
    };
    return { ...stub, canvas, renderer, sent };
  }

  it("the first draw sends every uniform of its program", () => {
    const { renderer, sent } = setup();
    renderer.render(makeDrawInput());
    expect(sent()).toHaveLength(12);
    renderer.destroy();
  });

  it("an identical second draw sends none, and still draws", () => {
    const { renderer, sent, drawKinds } = setup();
    const input = makeDrawInput();
    renderer.render(input);
    sent();
    const drawsBefore = drawKinds.length;
    renderer.render(input);
    expect(sent()).toEqual([]);
    expect(drawKinds.length).toBe(drawsBefore + 1);
    expect(drawKinds[drawKinds.length - 1]).toBe("rect");
    renderer.destroy();
  });

  it("a lens that only moved sends its origin and nothing else", () => {
    const { renderer, sent } = setup();
    const input = makeDrawInput();
    renderer.render(input);
    sent();
    renderer.render({ ...input, geometry: { ...input.geometry, left: input.geometry.left + 3 } });
    expect(sent()).toEqual(["u_lensOrigin"]);
    renderer.destroy();
  });

  it("a changed radius or chroma sends just what depends on it", () => {
    const { renderer, sent } = setup();
    const lens = normalizeLensParams({ width: 32, height: 20, radius: 8, mapSize: 16, chroma: 0.35 });
    const map = generateDisplacementMap(lens);
    const input = makeDrawInput({ lens, map, mapLens: lens });
    renderer.render(input);
    sent();
    renderer.render({ ...input, geometry: { ...input.geometry, radius: 4 } });
    expect(sent()).toEqual(["u_radius"]);
    renderer.render({ ...input, geometry: { ...input.geometry, radius: 4 }, lens: { ...lens, chroma: 0.5 } });
    // (The no-fold clamp takes chroma into account, so the axis ratio may move with it.)
    const afterChroma = sent();
    expect(afterChroma).toContain("u_chromaScale");
    expect(afterChroma.filter((name) => name !== "u_chromaScale" && name !== "u_ratio")).toEqual([]);
    renderer.destroy();
  });

  it("chroma 0 gives the shader three equal scales, which is what makes it read the scene once", () => {
    const { renderer, uniformCalls } = setup();
    const lens = normalizeLensParams({ width: 32, height: 20, radius: 8, mapSize: 16, chroma: 0 });
    renderer.render(makeDrawInput({ lens, map: generateDisplacementMap(lens) }));
    const [r, g, b] = lastUniform(uniformCalls, "u_chromaScale") as number[];
    expect(r).toBeGreaterThan(0);
    expect(g).toBe(r);
    expect(b).toBe(r);
    renderer.destroy();
  });

  it("any chroma gives it three different scales", () => {
    const { renderer, uniformCalls } = setup();
    const lens = normalizeLensParams({ width: 32, height: 20, radius: 8, mapSize: 16, chroma: 0.01 });
    renderer.render(makeDrawInput({ lens, map: generateDisplacementMap(lens) }));
    const [r, g, b] = lastUniform(uniformCalls, "u_chromaScale") as number[];
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    renderer.destroy();
  });

  it("each program remembers its own values across draws with the other", () => {
    const { renderer, sent } = setup();
    const rect = makeDrawInput();
    const merged = makeDrawInput({ maskMode: "map" });
    renderer.render(rect);
    renderer.render(merged);
    expect(sent()).toHaveLength(12 + 38);
    renderer.render(rect);
    renderer.render(merged);
    renderer.render(rect);
    expect(sent()).toEqual([]);
    renderer.destroy();
  });

  it("a merged draw whose chrome changed sends only the changed part", () => {
    const { renderer, sent } = setup();
    const chrome = {
      tint: [0.1, 0.2, 0.3, 0.4] as [number, number, number, number],
      border: [0.5, 0.6, 0.7, 0.8] as [number, number, number, number],
      borderWidth: 1.5,
      highlight: [1, 0.9, 0.8] as [number, number, number],
      highlightStrength: 0.35,
      lightDir: [0, -1] as [number, number],
    };
    const input = makeDrawInput({ maskMode: "map", chrome });
    renderer.render(input);
    sent();
    renderer.render({ ...input, chrome: { ...chrome, innerBrightness: 0.2, innerLightPos: [12, 9] } });
    expect(sent()).toEqual(["u_innerBrightness", "u_innerLightPos"]);
    renderer.destroy();
  });

  it("sends everything again to the programs of a restored context", () => {
    const { renderer, canvas, sent } = setup();
    const input = makeDrawInput();
    renderer.render(input);
    sent();
    canvas.dispatchEvent(new Event("webglcontextlost"));
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    renderer.render(input);
    expect(sent()).toHaveLength(12);
    renderer.destroy();
  });

  it("binds the canvas for every pass of its own (only a caller that knows better may skip it)", () => {
    const { renderer, calls } = setup();
    const input = makeDrawInput();
    renderer.render(input);
    const before = calls.filter((name) => name === "bindFramebuffer").length;
    renderer.render(input);
    expect(calls.filter((name) => name === "bindFramebuffer").length).toBe(before + 1);
    renderer.destroy();
  });
});

describe("a thumb draw", () => {
  /**
   * A look whose every number is different, so each uniform component says where it came from.
   * All but its blur, which is off: these draws read the scene as it is.
   */
  const look = {
    ...Object.fromEntries(GLASS_THUMB_LOOK_KEYS.map((key, index) => [key, (index + 1) / 64])),
    blur: 0,
  } as unknown as GlassThumbLook;
  /** What the engine makes of the look's dome over a lens of this half size. */
  const domeOf = (halfW: number, halfH: number): number[] => {
    const dome = computeDomeConstants(look.dome, halfW, halfH);
    return [dome.rx, dome.ry, dome.scaleX, dome.scaleY];
  };
  const thumbOf = (overrides: Partial<GlassThumbLens> = {}): GlassThumbLens => ({
    kind: "switch",
    lift: 0.75,
    alpha: 0.5,
    look,
    ...overrides,
  });
  /** A 50 x 33 lens at (35, 23.5) in a 120 x 80 scene, drawn into the 84 x 67 box around it. */
  const thumbInput = (overrides: Partial<WebglGlassDrawInput> = {}): WebglGlassDrawInput => {
    const lens = normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16 });
    return makeDrawInput({
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens,
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      viewport: { left: 18, top: 6, width: 84, height: 67 },
      thumb: thumbOf(),
      ...overrides,
    });
  };

  function setup(parallelCompile = false, options: Parameters<typeof createWebglGlassRenderer>[1] = {}) {
    const stub = createSharedStubGl({ parallelCompile });
    const canvas = createStubCanvas(stub.gl);
    const onContextLost = vi.fn();
    const renderer = createWebglGlassRenderer(canvas, { onContextLost, ...options })!;
    /** Kinds of the programs the canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    /** The uniforms sent to the thumb program since the last call, by name. */
    const sent = () => {
      const entries = stub.uniformCalls
        .filter((call) => call.program?.kind === "thumb")
        .map((call) => [call.name, call.values] as const);
      stub.uniformCalls.length = 0;
      return Object.fromEntries(entries);
    };
    return { ...stub, canvas, renderer, onContextLost, glassDraws, sent };
  }

  it("is drawn with the thumb program, built by the first draw that needs it and only once", () => {
    const { renderer, programs, glassDraws } = setup();
    const kinds = () => programs.map((program) => program.kind);
    expect(kinds()).toEqual(["downsample", "blur", "rect"]);

    renderer.render(thumbInput());
    expect(kinds()).toEqual(["downsample", "blur", "rect", "thumb"]);
    expect(glassDraws()).toEqual(["thumb"]);

    renderer.render(thumbInput({ thumb: thumbOf({ lift: 1 }) }));
    renderer.render(makeDrawInput());
    renderer.render(thumbInput());
    expect(kinds()).toEqual(["downsample", "blur", "rect", "thumb"]);
    expect(glassDraws()).toEqual(["thumb", "thumb", "rect", "thumb"]);

    renderer.destroy();
    expect(programs.every((program) => program.deleted)).toBe(true);
  });

  it("is a thumb draw whatever mask mode comes with it", () => {
    const { renderer, programs, glassDraws } = setup();
    renderer.render(thumbInput({ maskMode: "map" }));
    renderer.render(thumbInput({ maskMode: "rect" }));
    expect(glassDraws()).toEqual(["thumb", "thumb"]);
    // The merged program was never needed.
    expect(programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "thumb"]);
    renderer.destroy();
  });

  it("sends the thumb program its box, its state and the look's numbers", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput());

    expect(sent()).toEqual({
      u_scene: [0],
      u_sceneSize: [120, 80],
      u_sceneUv: [1, 1, 0, 0],
      u_viewportOrigin: [18, 6],
      u_viewportSize: [84, 67],
      u_outputRect: [0, 0, 84, 67],
      // The lens's centre and half size.
      u_box: [60, 40, 25, 16.5],
      // Radius, corner smoothing, CSS px per output pixel.
      u_corner: [16.5, look.smoothing, 1],
      // Lift, opacity, 1 for a switch, dark.
      u_state: [0.75, 0.5, 1, look.dark],
      u_pinch: [look.pinchX, look.pinchY, look.squeeze, look.enter],
      u_rim: [look.rimBand, look.rimBend, look.dispersion, look.reflect],
      u_face: [look.veil, look.vivid, look.shoulderShade, look.endShade],
      u_lighting: [look.shine, look.sheen, look.hairline, look.hairlineCap],
      u_shadow: [look.shadow, look.shadowOffset, look.shadowBlur, look.shadowWidth],
      u_edge: [look.hairlineWidth, look.rimShade],
      u_rest: [15, 1 / 3, 2.5, 0.22],
      // The library's own lens is on, with the look's colour separation.
      u_opticsMode: [1, look.chroma],
      u_optics: [look.scaleX, look.scaleY, look.depth, look.splay],
      u_opticsDome: domeOf(25, 16.5),
      // Glow, edge, then where the glow starts along the light's axis and over how much it rises.
      u_opticsLight: [look.glow, look.edge, (1 - look.glowSpread) * Math.SQRT2, look.glowSpread * Math.SQRT2],
      u_opticsLightShape: [
        look.glowExponent,
        look.edgeExponent,
        Math.cos((look.specularRotation * Math.PI) / 180),
        Math.sin((look.specularRotation * Math.PI) / 180),
      ],
      // No tint: off, at a saturation that changes nothing.
      u_tintMode: [0, 1],
    });
    renderer.destroy();
  });

  /** A tint whose every number is different. */
  const tint: GlassThumbTint = {
    fill: [0.11, 0.12, 0.13, 0.14],
    saturation: 1.5,
    border: [0.21, 0.22, 0.23, 0.24],
    glow: [0.31, 0.32, 0.33, 0.34],
    glowAnchor: [0.41, 0.42],
    glowRadii: [0.43, 0.44],
    glowCore: 0.51,
    glowSpread: 0.52,
    glowRotation: 0.6,
    shadow: [0.71, 0.72, 0.73],
    shadowScale: 0.74,
  };

  it("sends a tint to the thumb program: its colours, its highlight's place and shape, its shadow", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ tint }) }));
    const uniforms = sent();
    expect(uniforms.u_tintMode).toEqual([1, 1.5]);
    expect(uniforms.u_tintFill).toEqual([0.11, 0.12, 0.13, 0.14]);
    expect(uniforms.u_tintBorder).toEqual([0.21, 0.22, 0.23, 0.24]);
    expect(uniforms.u_tintGlow).toEqual([0.31, 0.32, 0.33, 0.34]);
    // The highlight's centre and radii, then its core, its spread and its rotation as a cosine and a sine.
    expect(uniforms.u_tintGlowBox).toEqual([0.41, 0.42, 0.43, 0.44]);
    expect(uniforms.u_tintGlowShape).toEqual([0.51, 0.52, Math.cos(0.6), Math.sin(0.6)]);
    expect(uniforms.u_tintShadow).toEqual([0.71, 0.72, 0.73, 0.74]);
    renderer.destroy();
  });

  it.each([undefined, null])("sends nothing of a tint that is %s but that it is off", (none) => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ tint: none }) }));
    const uniforms = sent();
    expect(uniforms.u_tintMode).toEqual([0, 1]);
    for (const name of ["u_tintFill", "u_tintBorder", "u_tintGlow", "u_tintGlowBox", "u_tintGlowShape", "u_tintShadow"]) {
      expect(name in uniforms, name).toBe(false);
    }
    renderer.destroy();
  });

  it("turns a tint off again when the next draw has none", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ tint }) }));
    sent();
    renderer.render(thumbInput({ thumb: thumbOf() }));
    expect(sent()).toEqual({ u_tintMode: [0, 1] });
    // And on again: only the switch is sent, the tint itself is still what the program holds.
    renderer.render(thumbInput({ thumb: thumbOf({ tint }) }));
    expect(sent()).toEqual({ u_tintMode: [1, 1.5] });
    renderer.destroy();
  });

  it.each([
    ["switch", "light"],
    ["switch", "dark"],
    ["slider", "light"],
    ["slider", "dark"],
  ] as const)("leaves the library's lens off for the default %s look on a %s surface", (kind, appearance) => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ kind, look: glassThumbLook(kind, appearance) }) }));
    const uniforms = sent();
    expect(uniforms.u_opticsMode).toEqual([0, 0]);
    // Nothing of the lens is sent: the shader does not read it.
    for (const name of ["u_optics", "u_opticsDome", "u_opticsLight", "u_opticsLightShape"]) {
      expect(name in uniforms, name).toBe(false);
    }
    renderer.destroy();
  });

  it.each([
    ["a displacement along x", { scaleX: 6 }],
    ["a displacement along y", { scaleY: -6 }],
    ["a glow", { glow: 0.4 }],
    ["an edge", { edge: 0.4 }],
  ])("turns the library's lens on for %s alone", (_name, overrides) => {
    const { renderer, sent } = setup();
    const defaults = glassThumbLook("slider");
    renderer.render(thumbInput({ thumb: thumbOf({ kind: "slider", look: { ...defaults, ...overrides } }) }));
    const uniforms = sent();
    expect(uniforms.u_opticsMode).toEqual([1, 0]);
    expect(uniforms.u_optics.slice(2)).toEqual([defaults.depth, defaults.splay]);
    expect(uniforms.u_opticsLight.slice(0, 2)).toEqual([
      "glow" in overrides ? 0.4 : 0,
      "edge" in overrides ? 0.4 : 0,
    ]);
    renderer.destroy();
  });

  it("sends the colour separation without the lens: it follows the thumb's own bend too", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ look: { ...glassThumbLook("switch"), chroma: 0.75 } }) }));
    const uniforms = sent();
    expect(uniforms.u_opticsMode).toEqual([0, 0.75]);
    expect("u_optics" in uniforms).toBe(false);
    renderer.destroy();
  });

  it.each([
    [500, 8],
    [-3, 0],
    [Number.NaN, 0],
  ])("holds the colour separation to the range LensParams gives it: %s is sent as %s", (chroma, sentAs) => {
    const { renderer, sent } = setup();
    // Something else first, so the value under test is a change and is sent.
    renderer.render(thumbInput({ thumb: thumbOf({ look: { ...glassThumbLook("switch"), chroma: 1.5 } }) }));
    sent();
    renderer.render(thumbInput({ thumb: thumbOf({ look: { ...glassThumbLook("switch"), chroma } }) }));
    expect(sent().u_opticsMode).toEqual([0, sentAs]);
    renderer.destroy();
  });

  it("sends the displacement as the fold cap leaves it", () => {
    const { renderer, sent } = setup();
    const steep = { ...glassThumbLook("slider"), scaleX: 60, scaleY: 60, depth: 3 };
    renderer.render(thumbInput({ thumb: thumbOf({ kind: "slider", look: steep }) }));
    const capped = sent().u_optics;
    expect(capped[0]).toBeGreaterThan(0);
    expect(capped[0]).toBeLessThan(60);
    expect(capped[1]).toBeGreaterThan(0);
    expect(capped[1]).toBeLessThan(60);

    // With the cap out of the way the look's own numbers go through.
    renderer.render(thumbInput({ thumb: thumbOf({ kind: "slider", look: { ...steep, maxSlope: 100 } }) }));
    expect(sent().u_optics.slice(0, 2)).toEqual([60, 60]);
    renderer.destroy();
  });

  it("measures the fold over the lens's own corners: a squarer box is capped differently", () => {
    const { renderer, sent } = setup();
    const steep = { ...glassThumbLook("slider"), scaleX: 60, scaleY: 60, depth: 3 };
    const scalesAt = (radius: number) => {
      renderer.render(
        thumbInput({
          thumb: thumbOf({ kind: "slider", look: steep }),
          geometry: { left: 35, top: 23.5, width: 50, height: 33, radius },
        }),
      );
      return sent().u_optics.slice(0, 2);
    };
    const round = scalesAt(16.5);
    const square = scalesAt(2);
    expect(square).not.toEqual(round);
    for (const [radius, scales] of [
      [16.5, round],
      [2, square],
    ] as const) {
      const optics = resolveThumbOptics(steep, { hx: 25, hy: 16.5, radius })!;
      expect(scales).toEqual([optics.scaleX, optics.scaleY]);
    }
    renderer.destroy();
  });

  it("sends every uniform the thumb program has, and only those", () => {
    const { renderer, sent, uniformCalls } = setup();
    renderer.render(thumbInput({ thumb: thumbOf({ tint }) }));
    const names = uniformCalls.filter((call) => call.program?.kind === "thumb").map((call) => call.name);
    expect([...names].sort()).toEqual([...glassUniformNames("thumb")].sort());
    // Every look number went somewhere, and the resting rim is the shared one.
    const values = Object.values(sent()).flat();
    // (The growth sizes the lens before the draw; the blur goes to the blur pass; the dome, the
    // glow's spread, the light's angle and the fold cap reach the shader worked out.)
    const elsewhere = ["growX", "growY", "blur", "dome", "glowSpread", "specularRotation", "maxSlope"];
    for (const key of GLASS_THUMB_LOOK_KEYS.filter((name) => !elsewhere.includes(name))) {
      expect(values, key).toContain(look[key]);
    }
    expect(Object.values(THUMB_REST_RIM).every((value) => values.includes(value))).toBe(true);
    renderer.destroy();
  });

  it("says a slider is not a switch, and takes the default looks as they are", () => {
    const { renderer, sent } = setup();
    const slider = glassThumbLook("slider", "dark");
    renderer.render(thumbInput({ thumb: { kind: "slider", lift: 1, alpha: 1, look: slider } }));
    const uniforms = sent();
    expect(uniforms.u_state).toEqual([1, 1, 0, 1]);
    expect(uniforms.u_rim).toEqual([0.16, 0.26, 0.03, 1]);
    expect(uniforms.u_shadow).toEqual([0.33, 19, 9, 15]);
    expect(uniforms.u_edge).toEqual([0.85, 0.07]);
    expect(uniforms.u_lighting).toEqual([0.22, 0.0825, 0.34, 0]);
    renderer.destroy();
  });

  it("never lets the corner radius exceed half the lens's short side, or go below 0", () => {
    const { renderer, sent } = setup();
    const geometry = { left: 35, top: 23.5, width: 50, height: 33, radius: 400 };
    renderer.render(thumbInput({ geometry }));
    expect(sent().u_corner).toEqual([16.5, look.smoothing, 1]);
    renderer.render(thumbInput({ geometry: { ...geometry, width: 20 } }));
    expect(sent().u_corner).toEqual([10, look.smoothing, 1]);
    renderer.render(thumbInput({ geometry: { ...geometry, radius: -4 } }));
    expect(sent().u_corner).toEqual([0, look.smoothing, 1]);
    renderer.destroy();
  });

  it("tells the shader how many CSS px an output pixel is", () => {
    const { renderer, sent, canvas } = setup();
    renderer.render(thumbInput({ pixelRatio: 2 }));
    const uniforms = sent();
    expect(canvas.width).toBe(168);
    expect(canvas.height).toBe(134);
    expect(uniforms.u_outputRect).toEqual([0, 0, 168, 134]);
    expect(uniforms.u_corner).toEqual([16.5, look.smoothing, 0.5]);
    // The scene and the lens stay in CSS px.
    expect(uniforms.u_sceneSize).toEqual([120, 80]);
    expect(uniforms.u_box).toEqual([60, 40, 25, 16.5]);
    renderer.destroy();
  });

  it("draws over the whole scene when no viewport is given", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput({ viewport: undefined }));
    const uniforms = sent();
    expect(uniforms.u_viewportOrigin).toEqual([0, 0]);
    expect(uniforms.u_viewportSize).toEqual([120, 80]);
    expect(uniforms.u_corner).toEqual([16.5, look.smoothing, 1]);
    renderer.destroy();
  });

  it("uploads no displacement map, and touches none of the map's uniforms", () => {
    const { renderer, texImages, uniformCalls } = setup();
    renderer.render(thumbInput());
    renderer.render(thumbInput({ map: makeMap(8), sceneKey: "other" }));

    expect(dataUploads(texImages)).toHaveLength(0);
    expect(sceneUploads(texImages)).toHaveLength(2);
    const names = new Set(uniformCalls.map((call) => call.name));
    for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
      expect(names.has(name), name).toBe(false);
    }
    renderer.destroy();
  });

  it("leaves the map a lens uploaded in place: the lens after a thumb uploads nothing again", () => {
    const { renderer, texImages } = setup();
    const lensInput = makeDrawInput();
    renderer.render(lensInput);
    expect(dataUploads(texImages)).toHaveLength(1);

    renderer.render(thumbInput());
    renderer.render(lensInput);
    expect(dataUploads(texImages)).toHaveLength(1);
    renderer.destroy();
  });

  it("reads the scene sharp unless its look asks for a blur, however much the lens asks for", () => {
    const { renderer, drawKinds, sent } = setup();
    const base = thumbInput();
    const blurry = { ...base.lens, blur: 12 };

    renderer.render({ ...base, lens: blurry });
    expect(drawKinds).not.toContain("blur");
    expect(drawKinds[drawKinds.length - 1]).toBe("thumb");
    // The texture is the scene itself, unpadded.
    expect(sent().u_sceneUv).toEqual([1, 1, 0, 0]);

    // The look's blur is what blurs it, into a padded grid.
    drawKinds.length = 0;
    renderer.render(thumbInput({ thumb: thumbOf({ look: { ...look, blur: 4 } }), sceneKey: "blurred" }));
    expect(drawKinds).toContain("blur");
    expect(drawKinds[drawKinds.length - 1]).toBe("thumb");
    expect(sent().u_sceneUv).not.toEqual([1, 1, 0, 0]);

    // The same input as a lens does blur, into a padded grid.
    drawKinds.length = 0;
    renderer.render({ ...base, lens: blurry, thumb: undefined, sceneKey: "lens" });
    expect(drawKinds).toContain("blur");
    renderer.destroy();
  });

  it("keeps the scene it prepared for as long as the scene key holds, whatever the lens does", () => {
    const { renderer, texImages, drawKinds } = setup();
    renderer.render(thumbInput());
    const draws = drawKinds.length;
    expect(sceneUploads(texImages)).toHaveLength(1);

    // The lens lifts, grows and moves over the same scene: one glass pass each.
    renderer.render(thumbInput({ thumb: thumbOf({ lift: 1 }) }));
    renderer.render(thumbInput({ geometry: { left: 40, top: 20, width: 52, height: 34, radius: 17 } }));
    renderer.render(thumbInput({ lens: { ...thumbInput().lens, blur: 30 } }));
    expect(sceneUploads(texImages)).toHaveLength(1);
    expect(drawKinds.length).toBe(draws + 3);

    renderer.render(thumbInput({ sceneKey: "changed" }));
    expect(sceneUploads(texImages)).toHaveLength(2);
    renderer.destroy();
  });

  it("does not share a prepared scene with a blurred lens of the same key", () => {
    const { renderer, texImages } = setup();
    const base = thumbInput();
    renderer.render(base);
    // The same scene key, but this one wants the scene blurred.
    renderer.render({ ...base, thumb: undefined, lens: { ...base.lens, blur: 12 } });
    expect(sceneUploads(texImages)).toHaveLength(2);
    renderer.destroy();
  });

  it("sends only what changed between two thumb draws", () => {
    const { renderer, sent } = setup();
    renderer.render(thumbInput());
    sent();

    renderer.render(thumbInput());
    expect(sent()).toEqual({});

    // The lens lifts.
    renderer.render(thumbInput({ thumb: thumbOf({ lift: 1, alpha: 1 }) }));
    expect(sent()).toEqual({ u_state: [1, 1, 1, look.dark] });

    // It moves and grows.
    renderer.render(
      thumbInput({
        thumb: thumbOf({ lift: 1, alpha: 1 }),
        geometry: { left: 40, top: 23.5, width: 52, height: 33, radius: 16.5 },
      }),
    );
    // The dome is fitted to the lens, so it follows the box.
    expect(sent()).toEqual({ u_box: [66, 40, 26, 16.5], u_opticsDome: domeOf(26, 16.5) });

    // One number of the look changes.
    renderer.render(
      thumbInput({
        thumb: thumbOf({ lift: 1, alpha: 1, look: { ...look, veil: 0.9 } }),
        geometry: { left: 40, top: 23.5, width: 52, height: 33, radius: 16.5 },
      }),
    );
    expect(sent()).toEqual({ u_face: [0.9, look.vivid, look.shoulderShade, look.endShade] });
    renderer.destroy();
  });

  it("keeps the lens programs' uniforms apart from its own", () => {
    const { renderer, uniformCalls } = setup();
    const lensInput = makeDrawInput();
    renderer.render(lensInput);
    renderer.render(thumbInput());
    uniformCalls.length = 0;

    // Back to the lens, unchanged: nothing to send to either program.
    renderer.render(lensInput);
    expect(uniformCalls.filter((call) => call.program?.kind === "rect")).toEqual([]);
    expect(uniformCalls.filter((call) => call.program?.kind === "thumb")).toEqual([]);
    renderer.destroy();
  });

  it("draws one quad per thumb draw, and counts it", () => {
    const { renderer, drawKinds, drawTargets } = setup();
    renderer.render(thumbInput());
    const before = drawKinds.length;
    renderer.render(thumbInput({ thumb: thumbOf({ lift: 0.2 }) }));
    expect(drawKinds.slice(before)).toEqual(["thumb"]);
    expect(drawTargets[drawTargets.length - 1]).toBeNull();
    renderer.destroy();
  });

  it("times its glass pass like every other draw", () => {
    const { renderer } = setup();
    resetGlassPerfCounters();
    renderer.render(thumbInput());
    expect(getGlassPerfSnapshot().stages.glass.count).toBe(1);
    renderer.render(thumbInput({ thumb: thumbOf({ lift: 0.2 }) }));
    renderer.render(makeDrawInput());
    expect(getGlassPerfSnapshot().stages.glass.count).toBe(3);
    renderer.destroy();
  });

  it("a thumb program that does not build is reported as a loss, so the owner falls back", () => {
    const { renderer, compile, onContextLost, glassDraws } = setup();
    compile.linkOk = false;
    renderer.render(thumbInput());
    expect(glassDraws()).toEqual([]);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.isContextLost()).toBe(true);
    renderer.destroy();
  });

  it("where builds run in the background, a first thumb draw waits for its program and draws", () => {
    vi.useFakeTimers();
    const { renderer, compile, programs, glassDraws } = setup(true);
    compile.complete = true;
    vi.advanceTimersByTime(0);
    expect(renderer.isReady()).toBe(true);
    compile.complete = false;

    renderer.render(thumbInput());

    expect(programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "thumb"]);
    expect(glassDraws()).toEqual(["thumb"]);
    renderer.destroy();
  });
});

describe("a surface draw", () => {
  /**
   * A look whose every number is different, so each uniform component says where it came from.
   * All but its frost and its blur, which are off (these draws read the scene as it is), and its
   * falloff, which the pass holds to 0.5 and up.
   */
  const look = {
    ...Object.fromEntries(GLASS_SURFACE_LOOK_KEYS.map((key, index) => [key, (index + 1) / 64])),
    frost: 0,
    blur: 0,
    falloff: 2.25,
  } as unknown as GlassSurfaceLook;
  /** The same look over a frosted scene: a Gaussian of 10 px, a box of 17 at 1x, averaged in 1.4. */
  const frosted: GlassSurfaceLook = { ...look, frost: 10, frostGamma: 1.4 };
  /** What the engine makes of the look's dome over a box of this half size. */
  const domeOf = (halfW: number, halfH: number): number[] => {
    const dome = computeDomeConstants(look.dome, halfW, halfH);
    return [dome.rx, dome.ry, dome.scaleX, dome.scaleY];
  };
  const surfaceOf = (overrides: Partial<GlassSurfaceDraw> = {}): GlassSurfaceDraw => ({
    look,
    alpha: 0.5,
    light: 0.75,
    ...overrides,
  });
  /** A 50 x 33 surface at (35, 23.5) in a 120 x 80 scene, drawn into the 84 x 67 box around it. */
  const surfaceInput = (overrides: Partial<WebglGlassDrawInput> = {}): WebglGlassDrawInput => {
    const lens = normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16 });
    return makeDrawInput({
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens,
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      viewport: { left: 18, top: 6, width: 84, height: 67 },
      surface: surfaceOf(),
      ...overrides,
    });
  };
  const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };

  function setup(parallelCompile = false, options: Parameters<typeof createWebglGlassRenderer>[1] = {}) {
    const stub = createSharedStubGl({ parallelCompile });
    const canvas = createStubCanvas(stub.gl);
    const onContextLost = vi.fn();
    const renderer = createWebglGlassRenderer(canvas, { onContextLost, ...options })!;
    /** Kinds of the programs the canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    /** The uniforms sent to the surface program since the last call, by name. */
    const sent = () => {
      const entries = stub.uniformCalls
        .filter((call) => call.program?.kind === "surface")
        .map((call) => [call.name, call.values] as const);
      stub.uniformCalls.length = 0;
      return Object.fromEntries(entries);
    };
    /** The gamma each downsample pass was given since the last `sent()`, in order. */
    const gammas = () =>
      stub.uniformCalls.filter((call) => call.name === "u_gamma").map((call) => call.values[0]);
    return { ...stub, canvas, renderer, onContextLost, glassDraws, sent, gammas };
  }

  it("is drawn with the surface program, built by the first draw that needs it and only once", () => {
    const { renderer, programs, glassDraws } = setup();
    const kinds = () => programs.map((program) => program.kind);
    expect(kinds()).toEqual(["downsample", "blur", "rect"]);

    renderer.render(surfaceInput());
    expect(kinds()).toEqual(["downsample", "blur", "rect", "surface"]);
    expect(glassDraws()).toEqual(["surface"]);

    renderer.render(surfaceInput({ surface: surfaceOf({ light: 1 }) }));
    renderer.render(makeDrawInput());
    renderer.render(surfaceInput());
    expect(kinds()).toEqual(["downsample", "blur", "rect", "surface"]);
    expect(glassDraws()).toEqual(["surface", "surface", "rect", "surface"]);

    // The thumb program is the same file and a program of its own, built when a thumb comes.
    renderer.render(surfaceInput({ surface: undefined, thumb }));
    renderer.render(surfaceInput());
    expect(kinds()).toEqual(["downsample", "blur", "rect", "surface", "thumb"]);
    expect(glassDraws().slice(4)).toEqual(["thumb", "surface"]);

    renderer.destroy();
    expect(programs.every((program) => program.deleted)).toBe(true);
  });

  it("is a surface draw whatever mask mode comes with it", () => {
    const { renderer, programs, glassDraws } = setup();
    renderer.render(surfaceInput({ maskMode: "map" }));
    renderer.render(surfaceInput({ maskMode: "rect" }));
    expect(glassDraws()).toEqual(["surface", "surface"]);
    // The merged program was never needed.
    expect(programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "surface"]);
    renderer.destroy();
  });

  it("is a thumb draw when it carries a thumb as well: the surface is not drawn, nor its frost applied", () => {
    const { renderer, programs, glassDraws, drawKinds, gammas } = setup();
    renderer.render(surfaceInput({ thumb, surface: surfaceOf({ look: frosted }) }));
    expect(glassDraws()).toEqual(["thumb"]);
    expect(programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "thumb"]);
    // The scene is the thumb's: sharp, averaged as plain colour.
    expect(drawKinds).toEqual(["downsample", "thumb"]);
    expect(gammas()).toEqual([1]);
    renderer.destroy();
  });

  it("sends the surface program its box, its state and the look's numbers", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput());

    expect(sent()).toEqual({
      u_scene: [0],
      u_sceneSize: [120, 80],
      u_sceneUv: [1, 1, 0, 0],
      u_viewportOrigin: [18, 6],
      u_viewportSize: [84, 67],
      u_outputRect: [0, 0, 84, 67],
      // The box's centre and half size.
      u_box: [60, 40, 25, 16.5],
      // Radius, corner smoothing, CSS px per output pixel.
      u_corner: [16.5, look.smoothing, 1],
      // How far towards white the press's light goes, opacity, dim.
      u_state: [0.75 * look.pressLight, 0.5, look.dim, 0],
      u_tone: [look.lift, look.gain, look.curve, look.saturation],
      u_colour: [look.tintColorR, look.tintColorG, look.tintColorB, look.tintColor],
      // The shadow's offset, its sigma (half its CSS blur) and its spread.
      u_cast: [look.shadowX, look.shadowY, look.shadowBlur / 2, look.shadowSpread],
      u_lighting: [look.shine, look.sheen, look.hairline, look.hairlineCap],
      // The shadow's strength alone.
      u_shadow: [look.shadow, 0, 0, 0],
      // The hairline's width; no frost, so no gamma to undo.
      u_edge: [look.hairlineWidth, 1],
      u_rest: [look.bezel, look.pull, 2.25, look.dispersion],
      // The library's own lens is on, with the look's colour separation.
      u_opticsMode: [1, look.chroma],
      u_optics: [look.scaleX, look.scaleY, look.depth, look.splay],
      u_opticsDome: domeOf(25, 16.5),
      // Glow, edge, then where the glow starts along the light's axis and over how much it rises.
      u_opticsLight: [look.glow, look.edge, (1 - look.glowSpread) * Math.SQRT2, look.glowSpread * Math.SQRT2],
      u_opticsLightShape: [
        look.glowExponent,
        look.edgeExponent,
        Math.cos((look.specularRotation * Math.PI) / 180),
        Math.sin((look.specularRotation * Math.PI) / 180),
      ],
      // No tint: off, at a saturation that changes nothing.
      u_tintMode: [0, 1],
    });
    renderer.destroy();
  });

  it.each([
    ["no light at all", undefined, 0],
    ["no press", 0, 0],
    ["half a press", 0.5, 0.5],
    ["a whole press", 1, 1],
    ["more than a whole press", 3, 1],
    ["less than none", -2, 0],
  ])("holds the press's light to 0..1 before the look scales it: %s", (_name, light, held) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ light }) }));
    expect(sent().u_state).toEqual([held * look.pressLight, 0.5, look.dim, 0]);
    renderer.destroy();
  });

  it.each([
    ["a whole body when none is given", undefined, 1],
    ["nothing of it", 0, 0],
    ["a third of it", 0.35, 0.35],
    ["all of it", 1, 1],
  ])("sends how much of the body is there: %s", (_name, alpha, sentAs) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ alpha }) }));
    expect(sent().u_state).toEqual([0.75 * look.pressLight, sentAs, look.dim, 0]);
    renderer.destroy();
  });

  it.each([
    [-0.5, 0],
    [0, 0],
    [0.4, 0.4],
    [1, 1],
    [7, 1],
  ])("holds the dim to 0..1: %s is sent as %s", (dim, sentAs) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, dim } }) }));
    expect(sent().u_state).toEqual([0.75 * look.pressLight, 0.5, sentAs, 0]);
    renderer.destroy();
  });

  it.each([
    [-0.3, 0],
    [0, 0],
    [0.6, 0.6],
    [2, 2],
  ])("never sends an outward pull: %s is sent as %s", (pull, sentAs) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, pull } }) }));
    expect(sent().u_rest).toEqual([look.bezel, sentAs, 2.25, look.dispersion]);
    renderer.destroy();
  });

  it.each([
    [-3, 0.5],
    [0, 0.5],
    [0.49, 0.5],
    [0.5, 0.5],
    [0.51, 0.51],
    [1.2, 1.2],
    [9, 9],
  ])("never sends a falloff under 0.5: %s is sent as %s", (falloff, sentAs) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, falloff } }) }));
    expect(sent().u_rest).toEqual([look.bezel, look.pull, sentAs, look.dispersion]);
    renderer.destroy();
  });

  it.each([
    [-1, 0],
    [0, 0],
    [0.6, 0.6],
    [1, 1],
    [4, 1],
  ])("holds the bend's colour split to 0..1: %s is sent as %s", (dispersion, sentAs) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, dispersion } }) }));
    expect(sent().u_rest).toEqual([look.bezel, look.pull, 2.25, sentAs]);
    renderer.destroy();
  });

  it("sends the shadow's blur as the sigma it is twice of, and the rest of the shadow as it is", () => {
    const { renderer, sent } = setup();
    const cast = { shadow: 0.7, shadowX: -5, shadowY: 9, shadowBlur: 14, shadowSpread: 2 };
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, ...cast } }) }));
    const uniforms = sent();
    expect(uniforms.u_cast).toEqual([-5, 9, 7, 2]);
    expect(uniforms.u_shadow).toEqual([0.7, 0, 0, 0]);
    // A hard shadow has no sigma.
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, ...cast, shadowBlur: 0 } }) }));
    expect(sent()).toEqual({ u_cast: [-5, 9, 0, 2] });
    renderer.destroy();
  });

  /** A tint whose every number is different. */
  const tint: GlassThumbTint = {
    fill: [0.11, 0.12, 0.13, 0.14],
    saturation: 1.5,
    border: [0.21, 0.22, 0.23, 0.24],
    glow: [0.31, 0.32, 0.33, 0.34],
    glowAnchor: [0.41, 0.42],
    glowRadii: [0.43, 0.44],
    glowCore: 0.51,
    glowSpread: 0.52,
    glowRotation: 0.6,
    shadow: [0.71, 0.72, 0.73],
    shadowScale: 0.74,
  };

  it("sends a tint to the surface program: its colours, its highlight's place and shape, its shadow", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ tint }) }));
    const uniforms = sent();
    expect(uniforms.u_tintMode).toEqual([1, 1.5]);
    expect(uniforms.u_tintFill).toEqual([0.11, 0.12, 0.13, 0.14]);
    expect(uniforms.u_tintBorder).toEqual([0.21, 0.22, 0.23, 0.24]);
    expect(uniforms.u_tintGlow).toEqual([0.31, 0.32, 0.33, 0.34]);
    // The highlight's centre and radii, then its core, its spread and its rotation as a cosine and a sine.
    expect(uniforms.u_tintGlowBox).toEqual([0.41, 0.42, 0.43, 0.44]);
    expect(uniforms.u_tintGlowShape).toEqual([0.51, 0.52, Math.cos(0.6), Math.sin(0.6)]);
    expect(uniforms.u_tintShadow).toEqual([0.71, 0.72, 0.73, 0.74]);
    // The tint is laid over the look: nothing of the look is sent any differently.
    const { renderer: plain, sent: sentPlain } = setup();
    plain.render(surfaceInput());
    const untinted = sentPlain();
    for (const name of Object.keys(untinted).filter((key) => key !== "u_tintMode")) {
      expect(uniforms[name], name).toEqual(untinted[name]);
    }
    plain.destroy();
    renderer.destroy();
  });

  it.each([undefined, null])("sends nothing of a tint that is %s but that it is off", (none) => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ tint: none }) }));
    const uniforms = sent();
    expect(uniforms.u_tintMode).toEqual([0, 1]);
    for (const name of [
      "u_tintFill",
      "u_tintBorder",
      "u_tintGlow",
      "u_tintGlowBox",
      "u_tintGlowShape",
      "u_tintShadow",
    ]) {
      expect(name in uniforms, name).toBe(false);
    }
    renderer.destroy();
  });

  it("turns a tint off again when the next draw has none", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ tint }) }));
    sent();
    renderer.render(surfaceInput({ surface: surfaceOf() }));
    expect(sent()).toEqual({ u_tintMode: [0, 1] });
    // And on again: only the switch is sent, the tint itself is still what the program holds.
    renderer.render(surfaceInput({ surface: surfaceOf({ tint }) }));
    expect(sent()).toEqual({ u_tintMode: [1, 1.5] });
    renderer.destroy();
  });

  it.each([
    ["regular", "light"],
    ["regular", "dark"],
    ["clear", "light"],
    ["clear", "dark"],
  ] as const)(
    "leaves the library's lens off for the default %s look on a %s page",
    (material, appearance) => {
      const { renderer, sent } = setup();
      const defaults = glassSurfaceLook({ material, appearance, width: 50, height: 33 });
      renderer.render(surfaceInput({ surface: surfaceOf({ look: defaults }) }));
      const uniforms = sent();
      expect(uniforms.u_opticsMode).toEqual([0, 0]);
      // Nothing of the lens is sent: the shader does not read it.
      for (const name of ["u_optics", "u_opticsDome", "u_opticsLight", "u_opticsLightShape"]) {
        expect(name in uniforms, name).toBe(false);
      }
      renderer.destroy();
    },
  );

  it.each([
    ["a displacement along x", { scaleX: 6 }],
    ["a displacement along y", { scaleY: -6 }],
    ["a glow", { glow: 0.4 }],
    ["an edge", { edge: 0.4 }],
  ])("turns the library's lens on for %s alone", (_name, overrides) => {
    const { renderer, sent } = setup();
    const defaults = glassSurfaceLook({ material: "clear", width: 50, height: 33 });
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...defaults, ...overrides } }) }));
    const uniforms = sent();
    expect(uniforms.u_opticsMode).toEqual([1, 0]);
    expect(uniforms.u_optics.slice(2)).toEqual([defaults.depth, defaults.splay]);
    expect(uniforms.u_opticsLight.slice(0, 2)).toEqual([
      "glow" in overrides ? 0.4 : 0,
      "edge" in overrides ? 0.4 : 0,
    ]);
    renderer.destroy();
  });

  it("sends the colour separation without the lens: it follows the surface's own bend too", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...glassSurfaceLook(), chroma: 0.75 } }) }));
    const uniforms = sent();
    expect(uniforms.u_opticsMode).toEqual([0, 0.75]);
    expect("u_optics" in uniforms).toBe(false);
    renderer.destroy();
  });

  it.each([
    [500, 8],
    [-3, 0],
    [Number.NaN, 0],
  ])("holds the colour separation to the range LensParams gives it: %s is sent as %s", (chroma, sentAs) => {
    const { renderer, sent } = setup();
    // Something else first, so the value under test is a change and is sent.
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...glassSurfaceLook(), chroma: 1.5 } }) }));
    sent();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...glassSurfaceLook(), chroma } }) }));
    expect(sent().u_opticsMode).toEqual([0, sentAs]);
    renderer.destroy();
  });

  it("sends the displacement as the fold cap leaves it", () => {
    const { renderer, sent } = setup();
    const steep = { ...glassSurfaceLook({ material: "clear" }), scaleX: 60, scaleY: 60, depth: 3 };
    renderer.render(surfaceInput({ surface: surfaceOf({ look: steep }) }));
    const capped = sent().u_optics;
    expect(capped[0]).toBeGreaterThan(0);
    expect(capped[0]).toBeLessThan(60);
    expect(capped[1]).toBeGreaterThan(0);
    expect(capped[1]).toBeLessThan(60);

    // With the cap out of the way the look's own numbers go through.
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...steep, maxSlope: 100 } }) }));
    expect(sent().u_optics.slice(0, 2)).toEqual([60, 60]);
    renderer.destroy();
  });

  it("measures the fold over the surface's own corners: a squarer box is capped differently", () => {
    const { renderer, sent } = setup();
    const steep = { ...glassSurfaceLook({ material: "clear" }), scaleX: 60, scaleY: 60, depth: 3 };
    const scalesAt = (radius: number) => {
      renderer.render(
        surfaceInput({
          surface: surfaceOf({ look: steep }),
          geometry: { left: 35, top: 23.5, width: 50, height: 33, radius },
        }),
      );
      return sent().u_optics.slice(0, 2);
    };
    const round = scalesAt(16.5);
    const square = scalesAt(2);
    expect(square).not.toEqual(round);
    for (const [radius, scales] of [
      [16.5, round],
      [2, square],
    ] as const) {
      const optics = resolveThumbOptics(steep, { hx: 25, hy: 16.5, radius })!;
      expect(scales).toEqual([optics.scaleX, optics.scaleY]);
    }
    renderer.destroy();
  });

  it.each([1, 2, 3])(
    "fits a covering scene with the bleed of the lens's blur in scene pixels, frosted or not, at %sx",
    (pixelRatio) => {
      const { renderer, uniformCalls } = setup();
      const lens = normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16, blur: 6 });
      // The scene is a 64 x 48 canvas: it covers the 120 x 80 scene with its top and bottom cut.
      const fit = computeFitTransform(
        "cover",
        { width: 64, height: 48 },
        120 * pixelRatio,
        80 * pixelRatio,
        6 * pixelRatio,
      );
      expect(fit.uvScale[1]).toBeLessThan(1);
      for (const surface of [surfaceOf({ look: frosted }), surfaceOf()]) {
        uniformCalls.length = 0;
        renderer.render(surfaceInput({ lens, fit: "cover", pixelRatio, surface }));
        expect(lastUniform(uniformCalls, "u_uvScale")).toEqual(fit.uvScale);
        expect(lastUniform(uniformCalls, "u_uvOffset")).toEqual(fit.uvOffset);
      }
      // The same share of the scene at every pixel ratio.
      expect(fit).toEqual(computeFitTransform("cover", { width: 64, height: 48 }, 120, 80, 6));
      renderer.destroy();
    },
  );

  it("fits the library's lens to the surface's box: its half size and its corner radius", () => {
    const { renderer, sent } = setup();
    const lensed = {
      ...glassSurfaceLook({ material: "clear" }),
      scaleX: 12,
      scaleY: 12,
      dome: 60,
      depth: 40,
    };
    const draw = (width: number, height: number) =>
      surfaceInput({
        surface: surfaceOf({ look: lensed }),
        geometry: { left: 20, top: 10, width, height, radius: 8 },
      });
    renderer.render(draw(80, 40));
    const wide = sent();
    const dome = computeDomeConstants(60, 40, 20);
    expect(wide.u_opticsDome).toEqual([dome.rx, dome.ry, dome.scaleX, dome.scaleY]);
    // The depth is held to the box's short side.
    expect(wide.u_optics[2]).toBe(40);
    renderer.render(draw(80, 24));
    const flat = sent();
    const flatter = computeDomeConstants(60, 40, 12);
    expect(flat.u_opticsDome).toEqual([flatter.rx, flatter.ry, flatter.scaleX, flatter.scaleY]);
    expect(flat.u_optics[2]).toBe(24);
    renderer.destroy();
  });

  it("sends every uniform the surface program has, and only those", () => {
    const { renderer, sent, uniformCalls } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ tint }) }));
    const names = uniformCalls.filter((call) => call.program?.kind === "surface").map((call) => call.name);
    expect([...names].sort()).toEqual([...glassUniformNames("surface")].sort());
    // Each once.
    expect(new Set(names).size).toBe(names.length);
    // Every look number went somewhere.
    const values = Object.values(sent()).flat();
    // (The frost and its gamma go to the blur pass, as does the blur; the press's light is weighed by
    // the press and the shadow's blur halved; the dome, the glow's spread, the light's angle and the
    // fold cap reach the shader worked out.)
    const elsewhere = [
      "frost",
      "frostGamma",
      "blur",
      "pressLight",
      "shadowBlur",
      "dome",
      "glowSpread",
      "specularRotation",
      "maxSlope",
    ];
    for (const key of GLASS_SURFACE_LOOK_KEYS.filter((name) => !elsewhere.includes(name))) {
      expect(values, key).toContain(look[key]);
    }
    expect(values).toContain(0.75 * look.pressLight);
    expect(values).toContain(look.shadowBlur / 2);
    // Nothing of a thumb's.
    for (const name of ["u_pinch", "u_rim", "u_face"]) expect(names, name).not.toContain(name);
    renderer.destroy();
  });

  it("takes the default looks as they are", () => {
    const { renderer, sent } = setup();
    const dark = glassSurfaceLook({ appearance: "dark", width: 50, height: 33 });
    renderer.render(surfaceInput({ surface: { look: dark, light: 1 } }));
    let uniforms = sent();
    expect(uniforms.u_state).toEqual([0.18, 1, 0, 0]);
    expect(uniforms.u_tone).toEqual([20 / 255, 0.86, 0.42, 1.28]);
    expect(uniforms.u_colour).toEqual([1, 1, 1, 0]);
    expect(uniforms.u_cast).toEqual([0, 7, 2.2, 0]);
    expect(uniforms.u_lighting).toEqual([0.275, 0.0825, 0.46, 0]);
    expect(uniforms.u_shadow).toEqual([0.012, 0, 0, 0]);
    // Dark glass's frost is averaged in 0.8.
    expect(uniforms.u_edge).toEqual([0.85, 1 / 0.8]);
    expect(uniforms.u_rest).toEqual([15, 1 / 3, 2.5, 0]);
    expect(uniforms.u_corner).toEqual([16.5, 1, 1]);
    expect(uniforms.u_opticsMode).toEqual([0, 0]);
    expect(uniforms.u_tintMode).toEqual([0, 1]);

    // A clear floating panel on a light page, at rest.
    const panel = glassSurfaceLook({ material: "clear", floating: true, width: 50, height: 33 });
    renderer.render(surfaceInput({ surface: { look: panel }, sceneKey: "panel" }));
    uniforms = sent();
    expect(uniforms.u_state).toEqual([0, 1, 0, 0]);
    expect(uniforms.u_tone).toEqual([0, 1, 0, 1]);
    expect(uniforms.u_cast).toEqual([0, 8, 24, 0]);
    expect(uniforms.u_lighting).toEqual([0.165, 0.099, 0.34, 0.3]);
    expect(uniforms.u_shadow).toEqual([0.12, 0, 0, 0]);
    expect(uniforms.u_edge).toEqual([0.85, 1 / 1.4]);
    expect(uniforms.u_rest).toEqual([15, 1 / 3, 2.5, 0.22]);
    renderer.destroy();
  });

  it("never lets the corner radius exceed half the box's short side, or go below 0", () => {
    const { renderer, sent } = setup();
    const geometry = { left: 35, top: 23.5, width: 50, height: 33, radius: 400 };
    renderer.render(surfaceInput({ geometry }));
    expect(sent().u_corner).toEqual([16.5, look.smoothing, 1]);
    renderer.render(surfaceInput({ geometry: { ...geometry, width: 20 } }));
    expect(sent().u_corner).toEqual([10, look.smoothing, 1]);
    renderer.render(surfaceInput({ geometry: { ...geometry, radius: -4 } }));
    expect(sent().u_corner).toEqual([0, look.smoothing, 1]);
    renderer.destroy();
  });

  it("tells the shader how many CSS px an output pixel is", () => {
    const { renderer, sent, canvas } = setup();
    renderer.render(surfaceInput({ pixelRatio: 2 }));
    const uniforms = sent();
    expect(canvas.width).toBe(168);
    expect(canvas.height).toBe(134);
    expect(uniforms.u_outputRect).toEqual([0, 0, 168, 134]);
    expect(uniforms.u_corner).toEqual([16.5, look.smoothing, 0.5]);
    // The scene and the box stay in CSS px.
    expect(uniforms.u_sceneSize).toEqual([120, 80]);
    expect(uniforms.u_box).toEqual([60, 40, 25, 16.5]);
    renderer.destroy();
  });

  it("draws over the whole scene when no viewport is given", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput({ viewport: undefined }));
    const uniforms = sent();
    expect(uniforms.u_viewportOrigin).toEqual([0, 0]);
    expect(uniforms.u_viewportSize).toEqual([120, 80]);
    expect(uniforms.u_corner).toEqual([16.5, look.smoothing, 1]);
    renderer.destroy();
  });

  it("uploads no displacement map, and touches none of the map's uniforms", () => {
    const { renderer, texImages, uniformCalls } = setup();
    renderer.render(surfaceInput());
    renderer.render(surfaceInput({ map: makeMap(8), sceneKey: "other" }));

    expect(dataUploads(texImages)).toHaveLength(0);
    expect(sceneUploads(texImages)).toHaveLength(2);
    const names = new Set(uniformCalls.map((call) => call.name));
    for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
      expect(names.has(name), name).toBe(false);
    }
    renderer.destroy();
  });

  it("leaves the map a lens uploaded in place: the lens after a surface uploads nothing again", () => {
    const { renderer, texImages } = setup();
    const lensInput = makeDrawInput();
    renderer.render(lensInput);
    expect(dataUploads(texImages)).toHaveLength(1);

    renderer.render(surfaceInput());
    renderer.render(lensInput);
    expect(dataUploads(texImages)).toHaveLength(1);

    // And a lens that comes after a surface with another map does upload its own.
    const other = makeDrawInput({ map: makeMap(8) });
    renderer.render(surfaceInput({ map: other.map }));
    expect(dataUploads(texImages)).toHaveLength(1);
    renderer.render(other);
    expect(dataUploads(texImages)).toHaveLength(2);
    renderer.destroy();
  });

  it("reads the scene sharp unless its look frosts it, however much the lens asks for", () => {
    const { renderer, drawKinds, sent, gammas } = setup();
    const base = surfaceInput();
    const blurry = { ...base.lens, blur: 12 };

    renderer.render({ ...base, lens: blurry });
    expect(drawKinds).toEqual(["downsample", "surface"]);
    // Averaged as plain colour, whatever gamma the look names: nothing is averaged.
    expect(gammas()).toEqual([1]);
    // The texture is the scene itself, unpadded.
    expect(sent().u_sceneUv).toEqual([1, 1, 0, 0]);

    // The same input as a lens does blur, into a padded grid.
    drawKinds.length = 0;
    renderer.render({ ...base, lens: blurry, surface: undefined, sceneKey: "lens" });
    expect(drawKinds).toContain("blur");
    renderer.destroy();
  });

  it.each([1, 2, 3])(
    "frosts the scene by the radius and in the gamma sceneBlur gives, at %sx",
    (pixelRatio) => {
      const { renderer, drawKinds, sent, gammas, uniformCalls } = setup();
      const input = surfaceInput({ surface: surfaceOf({ look: frosted }), pixelRatio });
      const { blurRadiusPx, gamma } = sceneBlur(input, pixelRatio);
      expect(blurRadiusPx).toBe([17, 34, 51][pixelRatio - 1]);
      expect(gamma).toBe(1.4);

      renderer.render(input);

      expect(drawKinds).toEqual(["downsample", "blur", "blur", "surface"]);
      // The one downsample pass raises the scene to the gamma...
      expect(gammas()).toEqual([1.4]);
      // ...the blur is the plan for that radius...
      const plan = planBlur(120 * pixelRatio, 80 * pixelRatio, blurRadiusPx);
      expect(plan.padX).toBeGreaterThan(0);
      expect(lastUniform(uniformCalls, "u_taps")).toEqual([plan.kernelY!.taps]);
      expect(lastUniform(uniformCalls, "u_weights")![0]).toEqual(plan.kernelY!.weights);
      expect(lastUniform(uniformCalls, "u_cells")).toEqual([plan.innerWidth, plan.innerHeight]);
      const uniforms = sent();
      expect(uniforms.u_sceneUv).toEqual([
        plan.innerWidth / plan.width,
        plan.innerHeight / plan.height,
        plan.padX / plan.width,
        plan.padY / plan.height,
      ]);
      // ...and the surface pass is told the power that undoes the gamma.
      expect(uniforms.u_edge).toEqual([look.hairlineWidth, 1 / 1.4]);
      renderer.destroy();
    },
  );

  it.each([
    ["light glass's 1.4", { frost: 10, frostGamma: 1.4 }, 1.4],
    ["dark glass's 0.8", { frost: 10, frostGamma: 0.8 }, 0.8],
    ["plain averaging", { frost: 10, frostGamma: 1 }, 1],
    ["none, where nothing is frosted", { frost: 0, frostGamma: 1.4 }, 1],
    ["the look's, for the library's blur alone", { frost: 0, blur: 5, frostGamma: 1.4 }, 1.4],
    ["4 for anything past it", { frost: 10, frostGamma: 9 }, 4],
    ["0.25 for anything under it", { frost: 10, frostGamma: 0.1 }, 0.25],
    ["plain averaging for a gamma that is not a number", { frost: 10, frostGamma: Number.NaN }, 1],
    ["plain averaging for a gamma of 0", { frost: 10, frostGamma: 0 }, 1],
    ["plain averaging for a gamma under 0", { frost: 10, frostGamma: -1.4 }, 1],
  ])("undoes the gamma the scene was averaged in: %s", (_name, overrides, gamma) => {
    const { renderer, sent, gammas } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, ...overrides } }) }));
    // What the blur stage was told, and its inverse to the surface pass.
    expect(gammas()).toEqual([gamma]);
    expect(sent().u_edge).toEqual([look.hairlineWidth, 1 / gamma]);
    renderer.destroy();
  });

  it("undoes the gamma of the scene it reads, which is 1 for a scene that names none", () => {
    const stub = createSharedStubGl();
    const r = createResources(stub.gl);
    const viewport = { left: 18, top: 6, width: 84, height: 67 };
    const edge = () => lastUniform(stub.uniformCalls, "u_edge");

    // A scene prepared without a gamma: plain colour.
    const plain = createBlurredScene(stub.gl);
    plain.key = { sceneKey: "plain", sceneWidth: 120, sceneHeight: 80, blurRadiusPx: 17 };
    drawGlassPass(stub.gl, r, surfaceInput({ surface: surfaceOf({ look: frosted }) }), viewport, 84, 67, {
      scene: plain,
    });
    expect(edge()).toEqual([look.hairlineWidth, 1]);

    // The scene's own gamma, not the look's: the pass undoes what was done to the texture it reads.
    const dark = createBlurredScene(stub.gl);
    dark.key = { ...plain.key, sceneKey: "dark", gamma: 0.8 };
    drawGlassPass(stub.gl, r, surfaceInput({ surface: surfaceOf({ look: frosted }) }), viewport, 84, 67, {
      scene: dark,
    });
    expect(edge()).toEqual([look.hairlineWidth, 1 / 0.8]);

    // And by default the renderer's own scene.
    r.scene.key = { ...plain.key, sceneKey: "own", gamma: 2 };
    drawGlassPass(stub.gl, r, surfaceInput({ surface: surfaceOf({ look: frosted }) }), viewport, 84, 67);
    expect(edge()).toEqual([look.hairlineWidth, 0.5]);
    deleteResources(stub.gl, r);
  });

  it("keeps the scene it prepared for as long as the scene key, the frost and its gamma hold", () => {
    const { renderer, texImages, drawKinds } = setup();
    const draw = (surface: Partial<GlassSurfaceDraw> = {}, overrides: Partial<WebglGlassDrawInput> = {}) =>
      renderer.render(surfaceInput({ surface: surfaceOf({ look: frosted, ...surface }), ...overrides }));
    draw();
    const draws = drawKinds.length;
    expect(sceneUploads(texImages)).toHaveLength(1);

    // The surface is pressed, fades, moves, grows, is toned, tinted and lit differently over the
    // same scene: one glass pass each.
    draw({ light: 1 });
    draw({ alpha: 1 });
    draw({}, { geometry: { left: 40, top: 20, width: 52, height: 34, radius: 17 } });
    draw({}, { lens: { ...surfaceInput().lens, blur: 30 } });
    draw({ look: { ...frosted, lift: 0.9, shine: 0.9, shadowBlur: 30, dim: 0.5, tintColor: 1 } });
    draw({ tint });
    // A frost that comes to the same radius, and the same gamma said twice.
    draw({ look: { ...frosted, frost: 10.1 } });
    draw({ look: { ...frosted, frostGamma: 1.4 } });
    expect(sceneUploads(texImages)).toHaveLength(1);
    expect(drawKinds.length).toBe(draws + 8);
    expect(drawKinds.slice(draws).every((kind) => kind === "surface")).toBe(true);

    // More frost: blurred again.
    draw({ look: { ...frosted, frost: 14 } });
    expect(sceneUploads(texImages)).toHaveLength(2);
    draw({ look: { ...frosted, frost: 14 }, light: 0 });
    expect(sceneUploads(texImages)).toHaveLength(2);
    // The same frost in another gamma: blurred again.
    draw({ look: { ...frosted, frost: 14, frostGamma: 0.8 } });
    expect(sceneUploads(texImages)).toHaveLength(3);
    draw({ look: { ...frosted, frost: 14, frostGamma: 0.8 }, alpha: 0.2 });
    expect(sceneUploads(texImages)).toHaveLength(3);
    // The library's blur over the frost: blurred again.
    draw({ look: { ...frosted, frost: 14, frostGamma: 0.8, blur: 6 } });
    expect(sceneUploads(texImages)).toHaveLength(4);
    // And a new scene.
    draw({ look: { ...frosted, frost: 14, frostGamma: 0.8, blur: 6 } }, { sceneKey: "changed" });
    expect(sceneUploads(texImages)).toHaveLength(5);
    renderer.destroy();
  });

  it("keeps a scene that is not frosted whatever gamma the look names", () => {
    const { renderer, texImages } = setup();
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, frostGamma: 1.4 } }) }));
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, frostGamma: 0.8 } }) }));
    renderer.render(surfaceInput({ surface: surfaceOf({ look: { ...look, frostGamma: 3 } }) }));
    expect(sceneUploads(texImages)).toHaveLength(1);
    renderer.destroy();
  });

  it("does not share a frosted scene with a lens blurred as much: the lens's is averaged as plain colour", () => {
    const { renderer, texImages, gammas } = setup();
    const base = surfaceInput({ surface: surfaceOf({ look: frosted }) });
    // The same scene key and the same radius of 17.
    const lens = { ...base, surface: undefined, lens: { ...base.lens, blur: 17 } };
    expect(sceneBlur(lens, 1).blurRadiusPx).toBe(sceneBlur(base, 1).blurRadiusPx);

    renderer.render(base);
    renderer.render(lens);
    expect(sceneUploads(texImages)).toHaveLength(2);
    renderer.render(base);
    expect(sceneUploads(texImages)).toHaveLength(3);
    expect(gammas()).toEqual([1.4, 1, 1.4]);

    // A surface frosted in plain colour does share it.
    const plain = surfaceInput({ surface: surfaceOf({ look: { ...frosted, frostGamma: 1 } }) });
    renderer.render(plain);
    renderer.render(lens);
    renderer.render(plain);
    expect(sceneUploads(texImages)).toHaveLength(4);
    renderer.destroy();
  });

  it("does not share a prepared scene with a thumb or a lens of the same key that reads it sharp", () => {
    const { renderer, texImages } = setup();
    const base = surfaceInput({ surface: surfaceOf({ look: frosted }) });
    renderer.render(base);
    renderer.render({ ...base, surface: undefined, thumb });
    expect(sceneUploads(texImages)).toHaveLength(2);
    // An unfrosted surface reads the thumb's sharp scene as it is.
    renderer.render(surfaceInput());
    expect(sceneUploads(texImages)).toHaveLength(2);
    renderer.destroy();
  });

  it("sends only what changed between two surface draws", () => {
    const { renderer, sent } = setup();
    renderer.render(surfaceInput());
    sent();

    renderer.render(surfaceInput());
    expect(sent()).toEqual({});

    // The surface is pressed.
    renderer.render(surfaceInput({ surface: surfaceOf({ light: 1, alpha: 1 }) }));
    expect(sent()).toEqual({ u_state: [look.pressLight, 1, look.dim, 0] });

    // It moves and grows.
    const pressed = surfaceOf({ light: 1, alpha: 1 });
    const geometry = { left: 40, top: 23.5, width: 52, height: 33, radius: 16.5 };
    renderer.render(surfaceInput({ surface: pressed, geometry }));
    // The dome is fitted to the box, so it follows it.
    expect(sent()).toEqual({ u_box: [66, 40, 26, 16.5], u_opticsDome: domeOf(26, 16.5) });

    // One number of the look changes: each goes with its own uniform.
    renderer.render(surfaceInput({ surface: { ...pressed, look: { ...look, lift: 0.9 } }, geometry }));
    expect(sent()).toEqual({ u_tone: [0.9, look.gain, look.curve, look.saturation] });
    renderer.render(surfaceInput({ surface: { ...pressed, look: { ...look, tintColor: 0.9 } }, geometry }));
    expect(sent()).toEqual({
      u_tone: [look.lift, look.gain, look.curve, look.saturation],
      u_colour: [look.tintColorR, look.tintColorG, look.tintColorB, 0.9],
    });
    renderer.render(
      surfaceInput({ surface: { ...pressed, look: { ...look, shadowSpread: 0.9 } }, geometry }),
    );
    expect(sent()).toEqual({
      u_colour: [look.tintColorR, look.tintColorG, look.tintColorB, look.tintColor],
      u_cast: [look.shadowX, look.shadowY, look.shadowBlur / 2, 0.9],
    });

    // The scene is frosted: where it sits in its texture, and the gamma to undo.
    renderer.render(surfaceInput({ surface: { ...pressed, look: frosted }, geometry }));
    const plan = planBlur(120, 80, 17);
    expect(sent()).toEqual({
      u_sceneUv: [
        plan.innerWidth / plan.width,
        plan.innerHeight / plan.height,
        plan.padX / plan.width,
        plan.padY / plan.height,
      ],
      u_cast: [look.shadowX, look.shadowY, look.shadowBlur / 2, look.shadowSpread],
      u_edge: [look.hairlineWidth, 1 / 1.4],
    });
    renderer.destroy();
  });

  it("keeps the lens programs' and the thumb program's uniforms apart from its own", () => {
    const { renderer, uniformCalls } = setup();
    const lensInput = makeDrawInput();
    // The thumb program has the same uniforms by name, with other meanings and other values.
    const thumbInput = surfaceInput({ surface: undefined, thumb });
    renderer.render(lensInput);
    renderer.render(thumbInput);
    renderer.render(surfaceInput());
    const byKind = (kind: string) => uniformCalls.filter((call) => call.program?.kind === kind);
    expect(lastUniform(byKind("thumb"), "u_state")).toEqual([1, 1, 1, 0]);
    expect(lastUniform(byKind("surface"), "u_state")).toEqual([0.75 * look.pressLight, 0.5, look.dim, 0]);
    // Nothing of the surface's went to the thumb program, nor the other way.
    for (const name of ["u_tone", "u_colour", "u_cast"]) {
      expect(
        byKind("thumb").some((call) => call.name === name),
        name,
      ).toBe(false);
    }
    for (const name of ["u_pinch", "u_rim", "u_face"]) {
      expect(
        byKind("surface").some((call) => call.name === name),
        name,
      ).toBe(false);
    }
    uniformCalls.length = 0;

    // Round again, unchanged: nothing to send to any of the three.
    renderer.render(lensInput);
    renderer.render(thumbInput);
    renderer.render(surfaceInput());
    renderer.render(thumbInput);
    expect(byKind("rect")).toEqual([]);
    expect(byKind("thumb")).toEqual([]);
    expect(byKind("surface")).toEqual([]);
    renderer.destroy();
  });

  it("draws one quad per surface draw, and counts it", () => {
    const { renderer, drawKinds, drawTargets } = setup();
    renderer.render(surfaceInput());
    const before = drawKinds.length;
    resetGlassPerfCounters();
    renderer.render(surfaceInput({ surface: surfaceOf({ light: 0.2 }) }));
    expect(drawKinds.slice(before)).toEqual(["surface"]);
    expect(drawTargets[drawTargets.length - 1]).toBeNull();
    const counted = getGlassPerfSnapshot();
    expect(counted.draws.webgl).toBe(1);
    // The scene was there already.
    expect(counted.blur).toEqual({ cacheHits: 1, cacheMisses: 0 });
    renderer.destroy();
  });

  it("times its glass pass like every other draw", () => {
    const { renderer } = setup();
    resetGlassPerfCounters();
    renderer.render(surfaceInput());
    expect(getGlassPerfSnapshot().stages.glass.count).toBe(1);
    expect(getGlassPerfSnapshot().stages.blur.count).toBe(1);
    renderer.render(surfaceInput({ surface: surfaceOf({ light: 0.2 }) }));
    renderer.render(makeDrawInput());
    expect(getGlassPerfSnapshot().stages.glass.count).toBe(3);
    renderer.destroy();
  });

  it("a surface program that does not build is reported as a loss, so the owner falls back", () => {
    const { renderer, compile, onContextLost, glassDraws, texImages } = setup();
    compile.linkOk = false;
    renderer.render(surfaceInput());
    expect(glassDraws()).toEqual([]);
    // Found before anything was done for the draw.
    expect(sceneUploads(texImages)).toHaveLength(0);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.isContextLost()).toBe(true);
    renderer.destroy();
  });

  it("where builds run in the background, a first surface draw waits for its program and draws", () => {
    vi.useFakeTimers();
    const { renderer, compile, programs, glassDraws } = setup(true);
    compile.complete = true;
    vi.advanceTimersByTime(0);
    expect(renderer.isReady()).toBe(true);
    compile.complete = false;

    renderer.render(surfaceInput());

    expect(programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "surface"]);
    expect(glassDraws()).toEqual(["surface"]);
    renderer.destroy();
  });

  it("can be among the programs a build starts with, or be wanted while they build", () => {
    const first = createSharedStubGl({ parallelCompile: true });
    const withIt = beginResources(first.gl, ["surface"]);
    expect(first.programs.map((program) => program.kind)).toEqual(["downsample", "blur", "surface"]);
    withIt.wantGlassProgram("surface");
    expect(first.programs).toHaveLength(3);
    const resources = withIt.finish();
    expect(resources.glass.ready.surface?.kind).toBe("surface");
    expect(resources.glass.ready.surface?.program).toBe(first.programs[2]);
    deleteResources(first.gl, resources);

    const later = createSharedStubGl({ parallelCompile: true });
    const build = beginResources(later.gl);
    build.wantGlassProgram("surface");
    build.wantGlassProgram("surface");
    expect(later.programs.map((program) => program.kind)).toEqual(["downsample", "blur", "rect", "surface"]);
    expect(later.compile.statusQueries).toBe(0);
    build.cancel();
    expect(later.programs.every((program) => program.deleted)).toBe(true);
  });
});

describe("sceneBlur", () => {
  const lens = normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16, blur: 2.4 });
  const thumbOf = (blur: number): GlassThumbLens => ({
    kind: "slider",
    lift: 1,
    alpha: 1,
    look: { ...glassThumbLook("slider"), blur },
  });
  const surfaceOf = (overrides: Partial<GlassSurfaceLook> = {}): GlassSurfaceDraw => ({
    look: { ...glassSurfaceLook({ width: 120, height: 44 }), ...overrides },
  });

  it("is a lens's blur in scene pixels, averaged as plain colour", () => {
    expect(sceneBlur({ lens }, 1)).toEqual({ blurRadiusPx: 2, gamma: 1 });
    expect(sceneBlur({ lens }, 2)).toEqual({ blurRadiusPx: 5, gamma: 1 });
    expect(sceneBlur({ lens }, 3)).toEqual({ blurRadiusPx: 7, gamma: 1 });
    expect(sceneBlur({ lens: { ...lens, blur: 12 } }, 1.5)).toEqual({ blurRadiusPx: 18, gamma: 1 });
    expect(sceneBlur({ lens: { ...lens, blur: 0 } }, 3)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    // Never negative.
    expect(sceneBlur({ lens: { ...lens, blur: -6 } }, 2)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    // A thumb or a surface that is not there changes nothing.
    expect(sceneBlur({ lens, thumb: undefined, surface: undefined }, 2)).toEqual({
      blurRadiusPx: 5,
      gamma: 1,
    });
    expect(sceneBlur({ lens, surface: null as never }, 2)).toEqual({ blurRadiusPx: 5, gamma: 1 });
  });

  it("is a thumb's look's blur, whatever the lens asks for: none by default", () => {
    const blurry = { ...lens, blur: 12 };
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(0) }, 2)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    const defaults: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
    expect(sceneBlur({ lens: blurry, thumb: defaults }, 3)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(4) }, 1)).toEqual({ blurRadiusPx: 4, gamma: 1 });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(4) }, 2)).toEqual({ blurRadiusPx: 8, gamma: 1 });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(2.4) }, 3)).toEqual({ blurRadiusPx: 7, gamma: 1 });
    // Held to the range LensParams gives a blur.
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(500) }, 2)).toEqual({ blurRadiusPx: 256, gamma: 1 });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(-3) }, 2)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(Number.NaN) }, 2)).toEqual({ blurRadiusPx: 0, gamma: 1 });
  });

  it("is a surface's frost, as the box of the same variance, in the look's gamma", () => {
    const blurry = { ...lens, blur: 12 };
    // Regular glass: a Gaussian of 10 CSS px, averaged in 1.4 on a light page and 0.8 on a dark one.
    expect(sceneBlur({ lens: blurry, surface: surfaceOf() }, 1)).toEqual({ blurRadiusPx: 17, gamma: 1.4 });
    expect(sceneBlur({ lens: blurry, surface: surfaceOf() }, 2)).toEqual({ blurRadiusPx: 34, gamma: 1.4 });
    expect(sceneBlur({ lens: blurry, surface: surfaceOf() }, 3)).toEqual({ blurRadiusPx: 51, gamma: 1.4 });
    const dark: GlassSurfaceDraw = { look: glassSurfaceLook({ appearance: "dark", width: 120, height: 44 }) };
    expect(sceneBlur({ lens, surface: dark }, 2)).toEqual({ blurRadiusPx: 34, gamma: 0.8 });
    // The very numbers the surface's own module gives.
    for (const pixelRatio of [1, 1.5, 2, 3]) {
      for (const surface of [surfaceOf(), dark, surfaceOf({ frost: 3.3, blur: 2 })]) {
        expect(sceneBlur({ lens: blurry, surface }, pixelRatio)).toEqual({
          blurRadiusPx: surfaceBlurRadiusPx(surface.look, pixelRatio),
          gamma: surfaceFrostGamma(surface.look, pixelRatio),
        });
      }
    }
  });

  it("is nothing, in plain colour, for a surface that is not frosted, whatever the lens asks for", () => {
    const blurry = { ...lens, blur: 12 };
    const clear: GlassSurfaceDraw = { look: glassSurfaceLook({ material: "clear", width: 120, height: 44 }) };
    expect(clear.look.frostGamma).toBe(1.4);
    expect(sceneBlur({ lens: blurry, surface: clear }, 2)).toEqual({ blurRadiusPx: 0, gamma: 1 });
    expect(sceneBlur({ lens: blurry, surface: surfaceOf({ frost: 0 }) }, 3)).toEqual({
      blurRadiusPx: 0,
      gamma: 1,
    });
    // A frost too faint to reach a pixel.
    expect(sceneBlur({ lens: blurry, surface: surfaceOf({ frost: 0.3 }) }, 1)).toEqual({
      blurRadiusPx: 0,
      gamma: 1,
    });
    // At 3x the same frost reaches one, and is averaged in the look's gamma from there.
    expect(sceneBlur({ lens: blurry, surface: surfaceOf({ frost: 0.3 }) }, 3)).toEqual({
      blurRadiusPx: 1,
      gamma: 1.4,
    });
  });

  it("adds the look's own blur to the frost, and takes the gamma for that blur alone too", () => {
    // A box of 10 scene pixels at 2x has the variance of a Gaussian of 6.06: a box of 10 again.
    expect(sceneBlur({ lens, surface: surfaceOf({ frost: 0, blur: 5 }) }, 2)).toEqual({
      blurRadiusPx: 10,
      gamma: 1.4,
    });
    // Variances add: 20 px of frost and a box of 10 at 2x.
    expect(sceneBlur({ lens, surface: surfaceOf({ blur: 5 }) }, 2)).toEqual({ blurRadiusPx: 36, gamma: 1.4 });
  });

  it("holds the gamma to 0.25..4, and to 1 when it is not a usable number", () => {
    const gammaOf = (frostGamma: number) => sceneBlur({ lens, surface: surfaceOf({ frostGamma }) }, 2).gamma;
    expect(gammaOf(2.5)).toBe(2.5);
    expect(gammaOf(9)).toBe(4);
    expect(gammaOf(0.1)).toBe(0.25);
    expect(gammaOf(0)).toBe(1);
    expect(gammaOf(-2)).toBe(1);
    expect(gammaOf(Number.NaN)).toBe(1);
    expect(gammaOf(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("is the thumb's when a draw carries both: the surface's frost and gamma are not used", () => {
    const blurry = { ...lens, blur: 12 };
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(0), surface: surfaceOf() }, 2)).toEqual({
      blurRadiusPx: 0,
      gamma: 1,
    });
    expect(sceneBlur({ lens: blurry, thumb: thumbOf(4), surface: surfaceOf() }, 2)).toEqual({
      blurRadiusPx: 8,
      gamma: 1,
    });
    // And the surface's once the thumb is gone.
    expect(sceneBlur({ lens: blurry, thumb: undefined, surface: surfaceOf() }, 2)).toEqual({
      blurRadiusPx: 34,
      gamma: 1.4,
    });
  });
});
