import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { clampLensScales } from "../../engine/map-slope";
import { MERGED_ALPHA_DISTANCE_RANGE } from "../../engine/merged";
import { generateDisplacementMap } from "../../engine/ts-engine";
import type { DisplacementMap } from "../../engine/types";
import { createWebglGlassRenderer, type WebglGlassDrawInput } from "./renderer";
import { BLUR_FRAGMENT_SHADER_SOURCE, planBlur } from "./blur";
import { GLASS_FRAGMENT_SHADER_SOURCE, GLASS_VERTEX_SHADER_SOURCE } from "./shaders";
import { createStubGl as createSharedStubGl } from "./test-stub-gl";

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

describe("shader sources", () => {
  it("declares the expected uniforms in the glass fragment shader", () => {
    for (const uniform of [
      "u_scene",
      "u_map",
      "u_sceneSize",
      "u_sceneUv",
      "u_viewportOrigin",
      "u_viewportSize",
      "u_lensOrigin",
      "u_lensSize",
      "u_radius",
      "u_ratio",
      "u_chromaScale",
      "u_maskMode",
      "u_alphaDistRange",
      "u_tintColor",
      "u_borderColor",
      "u_borderWidth",
      "u_highlightColor",
      "u_highlightStrength",
      "u_lightDir",
      "u_highlightSpread",
      "u_highlightCore",
      "u_highlightAniso",
      "u_glassLensCount",
      "u_glassLensRect",
      "u_glowColor",
      "u_glowAnchor",
      "u_glowRadii",
      "u_glowRotation",
      "u_saturation",
      "u_shadowColor",
      "u_shadowOffset",
      "u_shadowBlur",
    ]) {
      expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain(`uniform`);
      expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain(uniform);
    }
    expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain("roundedRectSdf");
    // Specular math matches render-utils specularAlpha.
    expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain("min(0.52, spec * 0.52)");
    // Per-channel chroma sampling of the blurred scene.
    expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain("u_chromaScale.r");
    expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain("u_chromaScale.g");
    expect(GLASS_FRAGMENT_SHADER_SOURCE).toContain("u_chromaScale.b");
  });

  it("targets GLSL ES 3.00 (WebGL2)", () => {
    expect(GLASS_VERTEX_SHADER_SOURCE.startsWith("#version 300 es")).toBe(true);
    expect(GLASS_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es")).toBe(true);
    expect(BLUR_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es")).toBe(true);
  });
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

  it("sets u_maskMode to 1 for map coverage and 0 for the rect mask", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    // Non-square merged map: upload path uses map.width/height directly.
    const map: DisplacementMap = {
      width: 8,
      height: 4,
      rgba: new Uint8ClampedArray(8 * 4 * 4).fill(128),
    };
    renderer?.render(makeDrawInput({ map, maskMode: "map" }));
    expect(calls).toContain("uniform1i:u_maskMode=1");

    renderer?.render(makeDrawInput());
    expect(calls).toContain("uniform1i:u_maskMode=0");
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

    expect(calls).toContain("uniform1i:u_maskMode=1");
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

  it("defaults chrome uniforms to inert no-ops in rect mode", () => {
    const { gl, calls } = createStubGl();
    const canvas = createStubCanvas(gl);
    const renderer = createWebglGlassRenderer(canvas);

    renderer?.render(makeDrawInput());

    expect(calls).toContain("uniform1i:u_maskMode=0");
    // Zero alphas / zero strength / saturation 1 make the chrome a no-op in
    // the shader (the rect-mask output stays bit-identical to pre-chrome).
    expect(calls).toContain(`uniform1f:u_alphaDistRange=${MERGED_ALPHA_DISTANCE_RANGE}`);
    expect(calls).toContain("uniform4f:u_tintColor=0,0,0,0");
    expect(calls).toContain("uniform4f:u_borderColor=0,0,0,0");
    expect(calls).toContain("uniform1f:u_borderWidth=0");
    expect(calls).toContain("uniform1f:u_highlightStrength=0");
    expect(calls).toContain("uniform2f:u_lightDir=0,-1");
    expect(calls).toContain("uniform1f:u_highlightSpread=0");
    expect(calls).toContain("uniform1f:u_highlightCore=0");
    expect(calls).toContain("uniform2f:u_highlightAniso=1,1");
    // Interior glow stays inert: no lens rects, transparent glow color.
    expect(calls).toContain("uniform1i:u_glassLensCount=0");
    expect(calls).toContain("uniform4f:u_glassLensRect[0]=0,0,0,0");
    expect(calls).toContain("uniform4f:u_glowColor=0,0,0,0");
    expect(calls).toContain("uniform2f:u_glowAnchor=0.5,0.5");
    expect(calls).toContain("uniform2f:u_glowRadii=1,1");
    expect(calls).toContain("uniform1f:u_glowRotation=0");
    expect(calls).toContain("uniform1f:u_saturation=1");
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

  it("every scene read in the glass shader goes through that mapping", () => {
    const reads = GLASS_FRAGMENT_SHADER_SOURCE.match(/texture\(u_scene,[^;]*;/g) ?? [];
    expect(reads.length).toBe(3);
    for (const read of reads) expect(read).toContain("* u_sceneUv.xy + u_sceneUv.zw");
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
