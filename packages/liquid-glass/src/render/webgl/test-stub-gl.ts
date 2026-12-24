import { vi } from "vitest";

/**
 * Minimal hand-rolled WebGL2 stub for tests: records call names so suites can
 * assert renderer/compositor behavior without a real GL context (jsdom has
 * none). Mirrors the stub in webgl-renderer.test.ts.
 */
export interface StubGlOptions {
  /** Expose `EXT_disjoint_timer_query_webgl2` and the query methods. */
  timerQueries?: boolean;
  /** Expose `KHR_parallel_shader_compile`; the test then says when the programs are done (`compile.complete`). */
  parallelCompile?: boolean;
}

/** `KHR_parallel_shader_compile`'s `COMPLETION_STATUS_KHR`. */
const COMPLETION_STATUS_KHR = 0x91b1;

/** What a stub program was built to do, told from its fragment shader. */
export type StubProgramKind = "rect" | "merged" | "thumb" | "surface" | "downsample" | "blur" | "other";

export interface StubProgram {
  /** 1 for the first program created, and so on. */
  id: number;
  /** Source of the fragment shader attached to it. */
  fragment: string;
  kind: StubProgramKind;
  deleted: boolean;
}

function kindOfFragment(source: string): StubProgramKind {
  if (source.includes("#define MERGED 1\n")) return "merged";
  if (source.includes("#define MERGED 0\n")) return "rect";
  if (source.includes("#define MAX_DOWNSAMPLE_PAIRS ")) return "downsample";
  if (source.includes("#define MAX_BLUR_PAIRS ")) return "blur";
  // The thumb and the surface programs are one file: both hold composeThumb and
  // composeSurface, and the flag at the top says which of the two is compiled.
  if (source.includes("#define SURFACE 1\n")) return "surface";
  if (source.includes("#define SURFACE 0\n")) return "thumb";
  return "other";
}

export function createStubGl(options: StubGlOptions = {}) {
  const calls: string[] = [];
  /** Arguments of every `gl.viewport` call, in order. */
  const viewports: number[][] = [];
  /** Arguments of every `gl.texImage2D` call, in order. */
  const texImages: unknown[][] = [];
  /** Every texture handed out, and every one deleted, in order. */
  const textures = { created: [] as object[], deleted: [] as object[] };
  /** Textures that were bound after they had been deleted (always a bug). */
  const staleBinds: object[] = [];
  /** Every program created, in order. */
  const programs: StubProgram[] = [];
  let currentProgram: StubProgram | null = null;
  /** Every uniform upload, in order: the uniform's name, the values given, and the program in use. */
  const uniformCalls: Array<{ name: string; values: unknown[]; program: StubProgram | null }> = [];
  const uniform =
    (call: string) =>
    (location: { name: string } | null, ...values: unknown[]) => {
      calls.push(call);
      uniformCalls.push({ name: location?.name ?? "", values, program: currentProgram });
    };
  /** The framebuffer each `gl.drawArrays` call drew into, in order (null = the canvas). */
  const drawTargets: Array<object | null> = [];
  /** The kind of the program each `gl.drawArrays` call drew with, in order. */
  const drawKinds: Array<StubProgramKind | null> = [];
  let boundFramebuffer: object | null = null;
  /** Timer-query state the test can steer. */
  const timer = {
    resultAvailable: true,
    disjoint: false,
    resultNanoseconds: 2_000_000,
    created: 0,
    begun: 0,
    ended: 0,
    deleted: 0,
  };
  /** Shader-build state the test can steer, and what was asked about it. */
  const compile = {
    /** What `COMPLETION_STATUS_KHR` answers (with `parallelCompile`). */
    complete: false,
    /** What `COMPILE_STATUS` answers. */
    compileOk: true,
    /** What `LINK_STATUS` answers. */
    linkOk: true,
    /** Times `COMPILE_STATUS` or `LINK_STATUS` was asked for: in a browser each one waits for the build. */
    statusQueries: 0,
    /** Times `COMPLETION_STATUS_KHR` was asked for (never waits). */
    completionQueries: 0,
    /** The type of every shader created, in order. */
    shaderTypes: [] as number[],
  };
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
    "QUERY_RESULT",
    "QUERY_RESULT_AVAILABLE",
  ] as const;
  const gl: Record<string, unknown> = {};
  constants.forEach((name, index) => {
    gl[name] = index + 1;
  });
  let contextLost = false;
  Object.assign(gl, {
    createShader: (type: number) => {
      compile.shaderTypes.push(type);
      return { type, source: "" };
    },
    shaderSource: (shader: { source: string }, source: string) => {
      calls.push("shaderSource");
      shader.source = source;
    },
    compileShader: record("compileShader"),
    getShaderParameter: () => {
      compile.statusQueries += 1;
      return compile.compileOk;
    },
    getShaderInfoLog: () => "shader log",
    deleteShader: record("deleteShader"),
    createProgram: () => {
      const program: StubProgram = { id: programs.length + 1, fragment: "", kind: "other", deleted: false };
      programs.push(program);
      return program;
    },
    attachShader: (program: StubProgram, shader: { type: number; source: string }) => {
      calls.push("attachShader");
      if (shader.type === gl.FRAGMENT_SHADER) {
        program.fragment = shader.source;
        program.kind = kindOfFragment(shader.source);
      }
    },
    linkProgram: record("linkProgram"),
    getProgramParameter: (_program: unknown, name: number) => {
      if (name === COMPLETION_STATUS_KHR) {
        compile.completionQueries += 1;
        return compile.complete;
      }
      compile.statusQueries += 1;
      return compile.linkOk;
    },
    getProgramInfoLog: () => "program log",
    flush: record("flush"),
    deleteProgram: (program: StubProgram | null) => {
      calls.push("deleteProgram");
      if (program) program.deleted = true;
    },
    createBuffer: () => ({}),
    bindBuffer: record("bindBuffer"),
    bufferData: record("bufferData"),
    deleteBuffer: record("deleteBuffer"),
    createVertexArray: () => ({}),
    bindVertexArray: record("bindVertexArray"),
    deleteVertexArray: record("deleteVertexArray"),
    enableVertexAttribArray: record("enableVertexAttribArray"),
    vertexAttribPointer: record("vertexAttribPointer"),
    createTexture: () => {
      const texture = { id: textures.created.length + 1 };
      textures.created.push(texture);
      return texture;
    },
    bindTexture: (_target: number, texture: object | null) => {
      calls.push("bindTexture");
      if (texture && textures.deleted.includes(texture)) staleBinds.push(texture);
    },
    texParameteri: record("texParameteri"),
    texImage2D: (...args: unknown[]) => {
      calls.push("texImage2D");
      texImages.push(args);
    },
    deleteTexture: (texture: object) => {
      calls.push("deleteTexture");
      textures.deleted.push(texture);
    },
    pixelStorei: record("pixelStorei"),
    activeTexture: record("activeTexture"),
    createFramebuffer: () => ({}),
    bindFramebuffer: (_target: number, framebuffer: object | null) => {
      calls.push("bindFramebuffer");
      boundFramebuffer = framebuffer;
    },
    framebufferTexture2D: record("framebufferTexture2D"),
    deleteFramebuffer: record("deleteFramebuffer"),
    useProgram: (program: StubProgram | null) => {
      calls.push("useProgram");
      currentProgram = program;
    },
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    uniform1i: uniform("uniform1i"),
    uniform1f: uniform("uniform1f"),
    uniform2f: uniform("uniform2f"),
    uniform3f: uniform("uniform3f"),
    uniform4f: uniform("uniform4f"),
    uniform1fv: uniform("uniform1fv"),
    viewport: (...args: number[]) => {
      calls.push("viewport");
      viewports.push(args);
    },
    disable: record("disable"),
    drawArrays: () => {
      calls.push("drawArrays");
      drawTargets.push(boundFramebuffer);
      drawKinds.push(currentProgram?.kind ?? null);
    },
    clearColor: record("clearColor"),
    clear: record("clear"),
    isContextLost: () => contextLost,
    getExtension: (name: string) => {
      calls.push(`getExtension:${name}`);
      if (name === "WEBGL_lose_context") return { loseContext: record("loseContext") };
      if (name === "KHR_parallel_shader_compile" && options.parallelCompile) {
        return { COMPLETION_STATUS_KHR };
      }
      if (name === "EXT_disjoint_timer_query_webgl2" && options.timerQueries) {
        return { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
      }
      return null;
    },
  });
  if (options.timerQueries) {
    Object.assign(gl, {
      createQuery: () => {
        timer.created += 1;
        return { id: timer.created };
      },
      beginQuery: () => {
        calls.push("beginQuery");
        timer.begun += 1;
      },
      endQuery: () => {
        calls.push("endQuery");
        timer.ended += 1;
      },
      deleteQuery: () => {
        calls.push("deleteQuery");
        timer.deleted += 1;
      },
      getQueryParameter: (_query: unknown, name: number) =>
        name === gl.QUERY_RESULT_AVAILABLE ? timer.resultAvailable : timer.resultNanoseconds,
      getParameter: (name: number) => (name === 0x8fbb ? timer.disjoint : null),
    });
  }
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    calls,
    viewports,
    texImages,
    textures,
    staleBinds,
    drawTargets,
    drawKinds,
    programs,
    uniformCalls,
    timer,
    compile,
    setContextLost(value: boolean) {
      contextLost = value;
    },
  };
}

/** The values of the last upload of the uniform called `name` (undefined if never set). */
export function lastUniform(
  uniformCalls: ReadonlyArray<{ name: string; values: unknown[] }>,
  name: string,
): unknown[] | undefined {
  for (let i = uniformCalls.length - 1; i >= 0; i -= 1) {
    if (uniformCalls[i].name === name) return uniformCalls[i].values;
  }
  return undefined;
}

/** `texImage2D` calls that upload a scene source (the 6-argument form). */
export function sceneUploads(texImages: unknown[][]): unknown[][] {
  return texImages.filter((args) => args.length === 6);
}

/** `texImage2D` calls that only allocate storage (the 9-argument form with null data). */
export function textureAllocations(texImages: unknown[][]): unknown[][] {
  return texImages.filter((args) => args.length === 9 && args[8] === null);
}

/** `texImage2D` calls that upload pixel data (a displacement map). */
export function dataUploads(texImages: unknown[][]): unknown[][] {
  return texImages.filter((args) => args.length === 9 && args[8] !== null);
}

/** A jsdom canvas whose getContext("webgl2") hands out the given stub GL. */
export function createStubGlCanvas(gl: WebGL2RenderingContext): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  vi.spyOn(canvas, "getContext").mockImplementation((type: string) =>
    type === "webgl2" ? (gl as never) : null,
  );
  return canvas;
}

/** A jsdom canvas with a recording 2D context (blit target). */
export function createStub2dCanvas(onDrawImage?: () => void): {
  canvas: HTMLCanvasElement;
  drawImageCalls: unknown[][];
  /** `globalCompositeOperation` at the time of each `drawImage`. */
  compositeAtDraw: string[];
  clearRect: ReturnType<typeof vi.fn>;
} {
  const canvas = document.createElement("canvas");
  const drawImageCalls: unknown[][] = [];
  const compositeAtDraw: string[] = [];
  const clearRect = vi.fn();
  let composite = "source-over";
  const ctx2d = {
    canvas,
    clearRect,
    get globalCompositeOperation() {
      return composite;
    },
    set globalCompositeOperation(value: string) {
      composite = value;
    },
    drawImage: (...args: unknown[]) => {
      drawImageCalls.push(args);
      compositeAtDraw.push(composite);
      onDrawImage?.();
    },
  } as unknown as CanvasRenderingContext2D;
  // A real canvas resets its context state when resized; mirror that so tests
  // catch a compositor that forgets to re-apply "copy".
  for (const axis of ["width", "height"] as const) {
    let value = axis === "width" ? 300 : 150;
    Object.defineProperty(canvas, axis, {
      configurable: true,
      get: () => value,
      set: (next: number) => {
        value = next;
        composite = "source-over";
      },
    });
  }
  vi.spyOn(canvas, "getContext").mockImplementation((type: string) =>
    type === "2d" ? (ctx2d as never) : null,
  );
  return { canvas, drawImageCalls, compositeAtDraw, clearRect };
}
