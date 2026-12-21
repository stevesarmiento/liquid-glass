import { glassNow, noteGlassProgramBuild } from "../../scene/perf-stats";

/**
 * Building shader programs without stalling the main thread.
 *
 * `compileShader` and `linkProgram` return at once; the browser does the work
 * elsewhere. What stalls is ASKING how it went: `COMPILE_STATUS` and
 * `LINK_STATUS` wait for the answer. So a build here
 *
 * 1. issues every compile and link first and asks for nothing, which lets
 *    the browser build the programs side by side. Asking after each shader,
 *    as this code used to, made them queue up behind one another.
 * 2. where the browser has `KHR_parallel_shader_compile` (Chrome, Safari),
 *    enables it first, then polls `COMPLETION_STATUS_KHR`, which never
 *    waits, and only reads the real status once that says done.
 * 3. elsewhere (Firefox), reads the status straight away, as before.
 *
 * Main-thread time of a cold build, measured on an M4 in freshly launched
 * browsers (`bun run bench:browser startup` reports it):
 *
 *              asking after each shader   1 alone   1 and 2
 *   Chrome     6 to 10 ms                 3 to 4    about 1, usable after 5 to 6
 *   Safari     6 to 11 ms                 4         about 1, usable after 6
 *   Firefox    10 to 18 ms                9 to 11   (no extension)
 *
 * That machine compiles these shaders in a few milliseconds. Where the
 * compiler is slow (Direct3D, older phones) the wait in the first two
 * columns is tenths of a second; the last column stays where it is.
 */

/** `KHR_parallel_shader_compile`'s enum, in case the extension object omits it. */
const COMPLETION_STATUS_KHR = 0x91b1;

export interface ProgramBuild {
  /** Whether the browser can say when the programs are done without waiting for them. */
  readonly parallel: boolean;
  /**
   * True once nothing is gained by waiting longer: every program is built,
   * or the browser cannot tell. Never waits. False while the context is lost
   * (a lost context finishes nothing).
   */
  isComplete(): boolean;
  /**
   * The linked programs, in the order their fragment sources were given.
   * Waits for any that are still building. Throws if one failed, after
   * releasing everything.
   */
  finish(): WebGLProgram[];
  /** Releases everything the build created. */
  cancel(): void;
}

/**
 * Starts compiling and linking one program per fragment source, all sharing
 * one vertex shader. Throws if the context cannot even create the objects.
 */
export function beginProgramBuild(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSources: readonly string[],
): ProgramBuild {
  const startedAt = glassNow();
  // Enabled BEFORE anything is compiled. Enabled afterwards, the programs
  // already issued are not built in the background: measured in Safari, the
  // first completion query then waits for the whole build (5 ms on an M4),
  // which is the stall this extension exists to avoid.
  const completionStatus = completionStatusEnum(gl);
  const parallel = completionStatus !== null;
  const shaders: WebGLShader[] = [];
  const programs: WebGLProgram[] = [];
  const fragments: WebGLShader[] = [];
  let state: "building" | "finished" | "released" = "building";

  const release = (): void => {
    try {
      for (const shader of shaders) gl.deleteShader(shader);
      for (const program of programs) gl.deleteProgram(program);
    } catch {
      // Deleting on a lost context is a no-op; ignore.
    }
    shaders.length = 0;
    programs.length = 0;
  };

  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("createShader failed");
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };

  let vertex: WebGLShader;
  try {
    vertex = compile(gl.VERTEX_SHADER, vertexSource);
    for (const source of fragmentSources) {
      const fragment = compile(gl.FRAGMENT_SHADER, source);
      fragments.push(fragment);
      const program = gl.createProgram();
      if (!program) throw new Error("createProgram failed");
      programs.push(program);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
    }
  } catch (error) {
    release();
    throw error;
  }

  // Hands the work to the GPU process now rather than whenever the browser
  // next flushes by itself: measured, the programs are ready several timer
  // ticks sooner.
  if (parallel && typeof gl.flush === "function") gl.flush();
  let blockedMs = glassNow() - startedAt;

  const isLost = (): boolean => typeof gl.isContextLost === "function" && gl.isContextLost();

  return {
    parallel,
    isComplete() {
      if (state !== "building") return true;
      if (isLost()) return false;
      if (completionStatus === null) return true;
      // Ask about every program each time, not only up to the first that is
      // not done: in Chrome an answer arrives a task after its question, so
      // asking one at a time would cost a task per program.
      const askedAt = glassNow();
      let complete = true;
      for (const program of programs) {
        if (!gl.getProgramParameter(program, completionStatus)) complete = false;
      }
      // Counted as main-thread time, so a browser where asking does wait
      // shows up in the perf snapshot.
      blockedMs += glassNow() - askedAt;
      return complete;
    },
    finish() {
      if (state === "released") throw new Error("Program build was cancelled");
      if (state === "finished") return [...programs];
      const finishStartedAt = glassNow();
      if (typeof gl.getProgramParameter === "function") {
        for (let i = 0; i < programs.length; i += 1) {
          if (gl.getProgramParameter(programs[i], gl.LINK_STATUS)) continue;
          // A lost context reports failure for everything; the caller's
          // restore handling deals with that, so it is not a build error.
          if (isLost()) break;
          const message = describeFailure(gl, programs[i], vertex, fragments[i]);
          state = "released";
          release();
          throw new Error(message);
        }
      }
      // The programs keep what they need of their shaders.
      try {
        for (const shader of shaders) gl.deleteShader(shader);
      } catch {
        // Lost context — nothing to release.
      }
      shaders.length = 0;
      state = "finished";
      blockedMs += glassNow() - finishStartedAt;
      noteGlassProgramBuild(parallel, blockedMs, glassNow() - startedAt);
      return [...programs];
    },
    cancel() {
      if (state !== "building") return;
      state = "released";
      release();
    },
  };
}

function completionStatusEnum(gl: WebGL2RenderingContext): number | null {
  if (typeof gl.getProgramParameter !== "function") return null;
  let extension: { COMPLETION_STATUS_KHR?: number } | null = null;
  try {
    extension =
      (gl.getExtension?.("KHR_parallel_shader_compile") as { COMPLETION_STATUS_KHR?: number } | null) ?? null;
  } catch {
    extension = null;
  }
  return extension ? (extension.COMPLETION_STATUS_KHR ?? COMPLETION_STATUS_KHR) : null;
}

/** Which stage failed, with the browser's log for it. */
function describeFailure(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  vertex: WebGLShader,
  fragment: WebGLShader,
): string {
  if (typeof gl.getShaderParameter === "function") {
    for (const shader of [vertex, fragment]) {
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        return `Shader compile failed: ${gl.getShaderInfoLog?.(shader) ?? ""}`;
      }
    }
  }
  return `Program link failed: ${gl.getProgramInfoLog?.(program) ?? ""}`;
}

/** How often a build in progress is asked whether it is done. */
const POLL_INTERVAL_MS = 4;
/** Builds still going after this long are asked less often. */
const SLOW_POLL_AFTER_MS = 250;
const SLOW_POLL_INTERVAL_MS = 16;

/**
 * Calls `step` from timer tasks until it returns true; the first call is in
 * a later task than this one. Returns a function that stops it.
 *
 * Timers rather than animation frames: a frame can be 16 ms away (30 in a
 * headless browser) when the programs are ready in 5, and frames stop in a
 * hidden tab.
 */
export function pollUntil(step: () => boolean): () => void {
  const startedAt = glassNow();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const tick = (): void => {
    timer = null;
    if (stopped || step() || stopped) return;
    timer = setTimeout(
      tick,
      glassNow() - startedAt < SLOW_POLL_AFTER_MS ? POLL_INTERVAL_MS : SLOW_POLL_INTERVAL_MS,
    );
  };
  timer = setTimeout(tick, 0);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}
