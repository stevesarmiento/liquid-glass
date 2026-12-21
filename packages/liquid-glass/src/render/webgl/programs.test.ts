import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../../scene/perf-stats";
import { beginProgramBuild, pollUntil } from "./programs";
import { createStubGl } from "./test-stub-gl";

const VERTEX = "vertex source";
const FRAGMENTS = ["fragment a", "fragment b", "fragment c"];
const count = (calls: string[], name: string) => calls.filter((call) => call === name).length;

beforeEach(() => {
  resetGlassPerfCounters();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("beginProgramBuild", () => {
  it("issues every compile and link before asking how any of them went", () => {
    const { gl, calls, compile } = createStubGl();
    beginProgramBuild(gl, VERTEX, FRAGMENTS);
    expect(count(calls, "compileShader")).toBe(4);
    expect(count(calls, "linkProgram")).toBe(3);
    // Asking is what waits; nothing has been asked yet.
    expect(compile.statusQueries).toBe(0);
    expect(compile.completionQueries).toBe(0);
  });

  it("compiles the shared vertex shader once", () => {
    const { gl, calls, compile } = createStubGl();
    beginProgramBuild(gl, VERTEX, FRAGMENTS);
    expect(compile.shaderTypes.filter((type) => type === gl.VERTEX_SHADER).length).toBe(1);
    expect(compile.shaderTypes.filter((type) => type === gl.FRAGMENT_SHADER).length).toBe(3);
    // Each program gets the vertex shader and its own fragment shader.
    expect(count(calls, "attachShader")).toBe(6);
  });

  it("returns the programs in the order of their fragment sources", () => {
    const { gl } = createStubGl();
    const created: object[] = [];
    (gl as unknown as { createProgram: () => object }).createProgram = () => {
      const program = { id: created.length };
      created.push(program);
      return program;
    };
    expect(beginProgramBuild(gl, VERTEX, FRAGMENTS).finish()).toEqual(created);
  });

  describe("without KHR_parallel_shader_compile", () => {
    it("cannot tell when the programs are done, so says there is nothing to wait for", () => {
      const { gl, compile } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(build.parallel).toBe(false);
      expect(build.isComplete()).toBe(true);
      expect(compile.completionQueries).toBe(0);
    });

    it("does not flush: nothing is waiting on the GPU process", () => {
      const { gl, calls } = createStubGl();
      beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(count(calls, "flush")).toBe(0);
    });

    it("finish() reads one link status per program and releases the shaders", () => {
      const { gl, calls, compile } = createStubGl();
      const programs = beginProgramBuild(gl, VERTEX, FRAGMENTS).finish();
      expect(programs.length).toBe(3);
      // Link status only: a linked program's shaders compiled.
      expect(compile.statusQueries).toBe(3);
      expect(count(calls, "deleteShader")).toBe(4);
      expect(count(calls, "deleteProgram")).toBe(0);
    });
  });

  describe("with KHR_parallel_shader_compile", () => {
    it("reports parallel and hands the work to the GPU process at once", () => {
      const { gl, calls } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(build.parallel).toBe(true);
      expect(count(calls, "flush")).toBe(1);
    });

    it("enables the extension before it compiles anything", () => {
      // Enabled after the compiles were issued, Safari builds them in the
      // foreground and the first completion query waits for all of them.
      const { gl, calls } = createStubGl({ parallelCompile: true });
      beginProgramBuild(gl, VERTEX, FRAGMENTS);
      const enabled = calls.indexOf("getExtension:KHR_parallel_shader_compile");
      expect(enabled).toBeGreaterThanOrEqual(0);
      expect(enabled).toBeLessThan(calls.indexOf("compileShader"));
      expect(enabled).toBeLessThan(calls.indexOf("linkProgram"));
      // Once: not again per poll.
      expect(count(calls, "getExtension:KHR_parallel_shader_compile")).toBe(1);
    });

    it("isComplete() follows the completion status and never asks for the real one", () => {
      const { gl, compile } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(build.isComplete()).toBe(false);
      expect(build.isComplete()).toBe(false);
      compile.complete = true;
      expect(build.isComplete()).toBe(true);
      expect(compile.statusQueries).toBe(0);
    });

    it("asks about every program on every poll, not only up to the first unfinished one", () => {
      const { gl, compile } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      build.isComplete();
      expect(compile.completionQueries).toBe(3);
      build.isComplete();
      expect(compile.completionQueries).toBe(6);
    });

    it("is complete only when every program is", () => {
      const { gl } = createStubGl({ parallelCompile: true });
      const done = new Set<unknown>();
      const stub = gl as unknown as { getProgramParameter: (program: unknown, name: number) => boolean };
      const original = stub.getProgramParameter;
      stub.getProgramParameter = (program, name) => (name === 0x91b1 ? done.has(program) : original(program, name));
      const { build, programs } = beginProgramBuildWithKnownPrograms(gl);
      expect(build.isComplete()).toBe(false);
      done.add(programs[0]);
      expect(build.isComplete()).toBe(false);
      done.add(programs[2]);
      expect(build.isComplete()).toBe(false);
      done.add(programs[1]);
      expect(build.isComplete()).toBe(true);
    });

    it("finish() before the programs are done still returns them (it waits)", () => {
      const { gl, compile } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(build.isComplete()).toBe(false);
      expect(build.finish().length).toBe(3);
      expect(compile.statusQueries).toBe(3);
    });

    it("uses the standard enum when the extension object does not carry it", () => {
      const { gl, compile } = createStubGl();
      (gl as unknown as { getExtension: (name: string) => unknown }).getExtension = (name) =>
        name === "KHR_parallel_shader_compile" ? {} : null;
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(build.parallel).toBe(true);
      compile.complete = true;
      expect(build.isComplete()).toBe(true);
      expect(compile.completionQueries).toBe(3);
    });

    it("treats a getExtension that throws as no extension", () => {
      const { gl } = createStubGl();
      (gl as unknown as { getExtension: () => unknown }).getExtension = () => {
        throw new Error("no extensions");
      };
      expect(beginProgramBuild(gl, VERTEX, FRAGMENTS).parallel).toBe(false);
    });
  });

  describe("failures", () => {
    it("a program that does not link throws its log and releases everything", () => {
      const { gl, calls, compile } = createStubGl();
      compile.linkOk = false;
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(() => build.finish()).toThrow("Program link failed: program log");
      expect(count(calls, "deleteProgram")).toBe(3);
      expect(count(calls, "deleteShader")).toBe(4);
    });

    it("names the shader when it is the compile that failed", () => {
      const { gl, compile } = createStubGl();
      compile.linkOk = false;
      compile.compileOk = false;
      expect(() => beginProgramBuild(gl, VERTEX, FRAGMENTS).finish()).toThrow("Shader compile failed: shader log");
    });

    it("a failed build stays failed", () => {
      const { gl, compile } = createStubGl();
      compile.linkOk = false;
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(() => build.finish()).toThrow();
      compile.linkOk = true;
      expect(() => build.finish()).toThrow();
    });

    it("throws and releases what it made when a shader cannot be created", () => {
      const { gl, calls } = createStubGl();
      let created = 0;
      (gl as unknown as { createShader: () => unknown }).createShader = () => {
        created += 1;
        // The vertex shader and the first fragment shader exist; the next does not.
        return created <= 2 ? {} : null;
      };
      expect(() => beginProgramBuild(gl, VERTEX, FRAGMENTS)).toThrow("createShader failed");
      expect(count(calls, "deleteShader")).toBe(2);
      expect(count(calls, "deleteProgram")).toBe(1);
    });

    it("throws and releases what it made when a program cannot be created", () => {
      const { gl, calls } = createStubGl();
      let created = 0;
      (gl as unknown as { createProgram: () => unknown }).createProgram = () => {
        created += 1;
        return created <= 1 ? {} : null;
      };
      expect(() => beginProgramBuild(gl, VERTEX, FRAGMENTS)).toThrow("createProgram failed");
      expect(count(calls, "deleteProgram")).toBe(1);
      // Vertex, first fragment, second fragment.
      expect(count(calls, "deleteShader")).toBe(3);
    });

    it("does not count a build that failed", () => {
      const { gl, compile } = createStubGl();
      compile.linkOk = false;
      expect(() => beginProgramBuild(gl, VERTEX, FRAGMENTS).finish()).toThrow();
      expect(getGlassPerfSnapshot().programs.builds).toBe(0);
    });
  });

  describe("a lost context", () => {
    it("is never complete: a lost context finishes nothing", () => {
      const { gl, compile, setContextLost } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      compile.complete = true;
      setContextLost(true);
      expect(build.isComplete()).toBe(false);
      setContextLost(false);
      expect(build.isComplete()).toBe(true);
    });

    it("is not a build error: every status reads false on a lost context", () => {
      const { gl, compile, setContextLost } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      compile.linkOk = false;
      setContextLost(true);
      expect(build.finish().length).toBe(3);
    });

    it("lost between the status read and its answer is not a build error either", () => {
      const { gl, compile, setContextLost } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      const stub = gl as unknown as { getProgramParameter: (program: unknown, name: number) => boolean };
      stub.getProgramParameter = () => {
        // The context dies while the status is being read.
        setContextLost(true);
        return false;
      };
      compile.linkOk = false;
      expect(build.finish().length).toBe(3);
    });
  });

  describe("cancel and repeat", () => {
    it("cancel() releases the shaders and the programs", () => {
      const { gl, calls } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      build.cancel();
      expect(count(calls, "deleteProgram")).toBe(3);
      expect(count(calls, "deleteShader")).toBe(4);
      build.cancel();
      expect(count(calls, "deleteProgram")).toBe(3);
    });

    it("a cancelled build cannot be finished", () => {
      const { gl } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      build.cancel();
      expect(() => build.finish()).toThrow("cancelled");
    });

    it("cancel() after finish() leaves the programs with their owner", () => {
      const { gl, calls } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      build.finish();
      build.cancel();
      expect(count(calls, "deleteProgram")).toBe(0);
    });

    it("finish() twice hands out the same programs and asks nothing more", () => {
      const { gl, calls, compile } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      const first = build.finish();
      const queries = compile.statusQueries;
      expect(build.finish()).toEqual(first);
      expect(compile.statusQueries).toBe(queries);
      expect(count(calls, "deleteShader")).toBe(4);
      expect(build.isComplete()).toBe(true);
    });

    it("survives deletes that throw on a dead context", () => {
      const { gl } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      (gl as unknown as { deleteShader: () => void }).deleteShader = () => {
        throw new Error("context is gone");
      };
      expect(() => build.cancel()).not.toThrow();
    });
  });

  describe("perf snapshot", () => {
    it("counts a finished build once, with whether it could wait in the background", () => {
      const { gl } = createStubGl();
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      expect(getGlassPerfSnapshot().programs.builds).toBe(0);
      build.finish();
      build.finish();
      const { programs } = getGlassPerfSnapshot();
      expect(programs.builds).toBe(1);
      expect(programs.parallel).toBe(false);
      expect(programs.blockedMs).toBeGreaterThanOrEqual(0);
      expect(programs.readyMs).toBeGreaterThanOrEqual(programs.blockedMs);

      const parallel = createStubGl({ parallelCompile: true });
      beginProgramBuild(parallel.gl, VERTEX, FRAGMENTS).finish();
      expect(getGlassPerfSnapshot().programs.builds).toBe(2);
      expect(getGlassPerfSnapshot().programs.parallel).toBe(true);
    });

    it("counts the time the programs took in the background as ready time, not blocked time", () => {
      vi.useFakeTimers();
      const { gl } = createStubGl({ parallelCompile: true });
      const build = beginProgramBuild(gl, VERTEX, FRAGMENTS);
      vi.advanceTimersByTime(80);
      build.finish();
      const { programs } = getGlassPerfSnapshot();
      expect(programs.readyMs).toBeGreaterThanOrEqual(80);
      expect(programs.blockedMs).toBeLessThan(80);
    });

    it("keeps the totals across builds and clears them on reset, but not the capability", () => {
      const { gl } = createStubGl({ parallelCompile: true });
      beginProgramBuild(gl, VERTEX, FRAGMENTS).finish();
      beginProgramBuild(gl, VERTEX, FRAGMENTS).finish();
      expect(getGlassPerfSnapshot().programs.builds).toBe(2);
      resetGlassPerfCounters();
      expect(getGlassPerfSnapshot().programs).toEqual({ builds: 0, parallel: true, blockedMs: 0, readyMs: 0 });
    });
  });
});

/** A build whose programs the test can tell apart. */
function beginProgramBuildWithKnownPrograms(gl: WebGL2RenderingContext) {
  const programs: object[] = [];
  const stub = gl as unknown as { createProgram: () => object };
  stub.createProgram = () => {
    const program = { id: programs.length };
    programs.push(program);
    return program;
  };
  return { build: beginProgramBuild(gl, VERTEX, FRAGMENTS), programs };
}

describe("pollUntil", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("never calls the step in the task that started it", () => {
    const step = vi.fn(() => true);
    pollUntil(step);
    expect(step).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("keeps calling until the step returns true, then stops for good", () => {
    let calls = 0;
    pollUntil(() => {
      calls += 1;
      return calls === 4;
    });
    vi.advanceTimersByTime(1000);
    expect(calls).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("polls every 4 ms at first", () => {
    const step = vi.fn(() => false);
    const stop = pollUntil(step);
    vi.advanceTimersByTime(0);
    expect(step).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4);
    expect(step).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(40);
    expect(step).toHaveBeenCalledTimes(12);
    stop();
  });

  it("slows down to every 16 ms for a build that takes long", () => {
    const step = vi.fn(() => false);
    const stop = pollUntil(step);
    vi.advanceTimersByTime(400);
    const before = step.mock.calls.length;
    vi.advanceTimersByTime(160);
    expect(step.mock.calls.length - before).toBe(10);
    stop();
  });

  it("the returned function stops it", () => {
    const step = vi.fn(() => false);
    const stop = pollUntil(step);
    vi.advanceTimersByTime(8);
    const calls = step.mock.calls.length;
    stop();
    vi.advanceTimersByTime(1000);
    expect(step.mock.calls.length).toBe(calls);
    expect(vi.getTimerCount()).toBe(0);
    // Stopping twice is harmless.
    stop();
  });

  it("can be stopped before its first call", () => {
    const step = vi.fn(() => false);
    pollUntil(step)();
    vi.advanceTimersByTime(1000);
    expect(step).not.toHaveBeenCalled();
  });

  it("a step that stops the poll itself is not scheduled again", () => {
    let stop: () => void = () => undefined;
    const step = vi.fn(() => {
      stop();
      return false;
    });
    stop = pollUntil(step);
    vi.advanceTimersByTime(1000);
    expect(step).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
