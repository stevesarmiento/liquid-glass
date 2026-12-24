import { afterEach, describe, expect, it, vi } from "vitest";

import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../../scene/perf-stats";
import {
  addGlassProgram,
  createGlassProgram,
  createGlassPrograms,
  deleteGlassPrograms,
  glassProgramsSettled,
  glassUniformNames,
  requestGlassProgram,
  requireGlassProgram,
  setUniform1f,
  setUniform1i,
  setUniform2f,
  setUniform3f,
  setUniform4f,
  type GlassProgram,
} from "./glass-programs";
import { GLASS_PROGRAM_KINDS, glassFragmentSource, type GlassProgramKind } from "./shaders";
import { createStubGl } from "./test-stub-gl";

afterEach(() => {
  vi.restoreAllMocks();
  resetGlassPerfCounters();
});

/** A program of the given kind over a stub context, with the uniform log cleared. */
function makeProgram(kind: "rect" | "merged" = "merged") {
  const stub = createStubGl();
  const program = createGlassProgram(stub.gl, kind, stub.gl.createProgram()!);
  stub.uniformCalls.length = 0;
  return { ...stub, program };
}

describe("glassUniformNames", () => {
  it("gives the rect program 12 uniforms and the merged one 38, sharing 11", () => {
    const rect = glassUniformNames("rect");
    const merged = glassUniformNames("merged");
    expect(rect).toHaveLength(12);
    expect(merged).toHaveLength(38);
    expect(new Set(rect).size).toBe(12);
    expect(new Set(merged).size).toBe(38);
    const shared = rect.filter((name) => merged.includes(name));
    expect(shared).toHaveLength(11);
    expect(rect.filter((name) => !merged.includes(name))).toEqual(["u_radius"]);
  });

  it("gives the thumb program 28: the scene's 6, which it shares with the other two, and 22 of its own", () => {
    const thumb = glassUniformNames("thumb");
    expect(thumb).toHaveLength(28);
    expect(new Set(thumb).size).toBe(28);
    const scene = [
      "u_scene",
      "u_sceneSize",
      "u_sceneUv",
      "u_viewportOrigin",
      "u_viewportSize",
      "u_outputRect",
    ];
    for (const kind of ["rect", "merged"] as const) {
      expect(thumb.filter((name) => glassUniformNames(kind).includes(name))).toEqual(scene);
    }
    expect(thumb.filter((name) => !scene.includes(name))).toEqual([
      "u_box",
      "u_corner",
      "u_state",
      "u_pinch",
      "u_rim",
      "u_face",
      "u_lighting",
      "u_shadow",
      "u_edge",
      "u_rest",
      "u_opticsMode",
      "u_optics",
      "u_opticsDome",
      "u_opticsLight",
      "u_opticsLightShape",
      "u_tintMode",
      "u_tintFill",
      "u_tintBorder",
      "u_tintGlow",
      "u_tintGlowBox",
      "u_tintGlowShape",
      "u_tintShadow",
    ]);
  });

  it("gives the surface program 28 too: the thumb's without three that are only a thumb's, and three of its own", () => {
    const surface = glassUniformNames("surface");
    const thumb = glassUniformNames("thumb");
    expect(surface).toHaveLength(28);
    expect(new Set(surface).size).toBe(28);
    const scene = [
      "u_scene",
      "u_sceneSize",
      "u_sceneUv",
      "u_viewportOrigin",
      "u_viewportSize",
      "u_outputRect",
    ];
    for (const kind of ["rect", "merged"] as const) {
      expect(surface.filter((name) => glassUniformNames(kind).includes(name))).toEqual(scene);
    }
    expect(surface.filter((name) => !scene.includes(name))).toEqual([
      "u_box",
      "u_corner",
      "u_state",
      "u_lighting",
      "u_shadow",
      "u_edge",
      "u_rest",
      "u_opticsMode",
      "u_optics",
      "u_opticsDome",
      "u_opticsLight",
      "u_opticsLightShape",
      "u_tintMode",
      "u_tintFill",
      "u_tintBorder",
      "u_tintGlow",
      "u_tintGlowBox",
      "u_tintGlowShape",
      "u_tintShadow",
      "u_tone",
      "u_colour",
      "u_cast",
    ]);
    // 25 it shares with the thumb program, in the thumb's order.
    expect(surface.filter((name) => thumb.includes(name))).toEqual(
      thumb.filter((name) => !["u_pinch", "u_rim", "u_face"].includes(name)),
    );
    expect(thumb.filter((name) => !surface.includes(name))).toEqual(["u_pinch", "u_rim", "u_face"]);
    expect(surface.filter((name) => !thumb.includes(name))).toEqual(["u_tone", "u_colour", "u_cast"]);
    // The thumb program has none of the surface's.
    for (const kind of ["rect", "merged", "thumb"] as const) {
      for (const name of ["u_tone", "u_colour", "u_cast"]) {
        expect(glassUniformNames(kind) as readonly string[], `${kind}: ${name}`).not.toContain(name);
      }
    }
  });

  it("hands out a list of its own each time: changing one changes no program", () => {
    for (const kind of GLASS_PROGRAM_KINDS) {
      const names = glassUniformNames(kind) as string[];
      const length = names.length;
      names.push("u_not_a_uniform");
      expect(glassUniformNames(kind), kind).toHaveLength(length);
    }
  });
});

describe("createGlassProgram", () => {
  it.each(GLASS_PROGRAM_KINDS)("looks up exactly the uniforms of the %s kind", (kind) => {
    const { gl } = createStubGl();
    const asked: string[] = [];
    const lookup = vi.spyOn(gl, "getUniformLocation").mockImplementation((_program, name) => {
      asked.push(name);
      return { name } as unknown as WebGLUniformLocation;
    });
    const handle = gl.createProgram()!;
    const program = createGlassProgram(gl, kind, handle);
    expect(asked.sort()).toEqual([...glassUniformNames(kind)].sort());
    expect(lookup.mock.calls.every(([target]) => target === handle)).toBe(true);
    expect(program.kind).toBe(kind);
    expect(program.program).toBe(handle);
    // The other kind's uniforms have no location here.
    expect(program.locations.filter(Boolean)).toHaveLength(glassUniformNames(kind).length);
  });

  it("starts with no value recorded for any uniform", () => {
    const { program } = makeProgram();
    expect(program.values.every((value) => Number.isNaN(value))).toBe(true);
  });

  it("gives a surface program a place for its own three uniforms, and none for the thumb's three", () => {
    const stub = createStubGl();
    const surface = createGlassProgram(stub.gl, "surface", stub.gl.createProgram()!);
    const thumb = createGlassProgram(stub.gl, "thumb", stub.gl.createProgram()!);
    const located = (program: GlassProgram) =>
      program.locations.filter(Boolean).map((location) => (location as unknown as { name: string }).name);
    expect(located(surface).sort()).toEqual([...glassUniformNames("surface")].sort());
    expect(located(thumb).sort()).toEqual([...glassUniformNames("thumb")].sort());
    // One slot per uniform across all kinds: the two programs agree on where each shared one is.
    expect(surface.locations).toHaveLength(thumb.locations.length);
    surface.locations.forEach((location, slot) => {
      const other = thumb.locations[slot] as unknown as { name: string } | null;
      if (location && other) expect((location as unknown as { name: string }).name).toBe(other.name);
    });
    expect(surface.values).toHaveLength(surface.locations.length * 4);
  });
});

describe("uniform setters", () => {
  it("send a value the first time, zero included", () => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform1f(gl, program, "u_borderWidth", 0);
    setUniform1i(gl, program, "u_glassLensCount", 0);
    setUniform2f(gl, program, "u_ratio", 0, 0);
    setUniform3f(gl, program, "u_highlightColor", 0, 0, 0);
    setUniform4f(gl, program, "u_tintColor", 0, 0, 0, 0);
    expect(uniformCalls.map((call) => [call.name, call.values])).toEqual([
      ["u_borderWidth", [0]],
      ["u_glassLensCount", [0]],
      ["u_ratio", [0, 0]],
      ["u_highlightColor", [0, 0, 0]],
      ["u_tintColor", [0, 0, 0, 0]],
    ]);
  });

  it("use the GL call that matches the uniform's type", () => {
    const { gl, program, calls } = makeProgram();
    setUniform1i(gl, program, "u_scene", 0);
    setUniform1f(gl, program, "u_saturation", 1);
    setUniform2f(gl, program, "u_lensSize", 1, 2);
    setUniform3f(gl, program, "u_chromaScale", 1, 2, 3);
    setUniform4f(gl, program, "u_outputRect", 1, 2, 3, 4);
    expect(calls.filter((name) => name.startsWith("uniform"))).toEqual([
      "uniform1i",
      "uniform1f",
      "uniform2f",
      "uniform3f",
      "uniform4f",
    ]);
  });

  it("skip the GL call when the program already holds the value", () => {
    const { gl, program, uniformCalls } = makeProgram();
    for (let i = 0; i < 3; i += 1) {
      setUniform1i(gl, program, "u_map", 1);
      setUniform1f(gl, program, "u_saturation", 1.4);
      setUniform2f(gl, program, "u_lensSize", 96, 56);
      setUniform3f(gl, program, "u_chromaScale", 21, 20, 19);
      setUniform4f(gl, program, "u_outputRect", 0, 0, 192, 112);
    }
    expect(uniformCalls).toHaveLength(5);
  });

  it.each([
    ["first", [9, 2, 3, 4]],
    ["second", [1, 9, 3, 4]],
    ["third", [1, 2, 9, 4]],
    ["fourth", [1, 2, 3, 9]],
  ] as const)("send again when only the %s component changed", (_which, next) => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform4f(gl, program, "u_outputRect", 1, 2, 3, 4);
    setUniform4f(gl, program, "u_outputRect", next[0], next[1], next[2], next[3]);
    expect(uniformCalls.map((call) => call.values)).toEqual([[1, 2, 3, 4], [...next]]);
    // And the new value is what is remembered.
    setUniform4f(gl, program, "u_outputRect", next[0], next[1], next[2], next[3]);
    expect(uniformCalls).toHaveLength(2);
  });

  it.each([
    ["first", [9, 2, 3]],
    ["second", [1, 9, 3]],
    ["third", [1, 2, 9]],
  ] as const)("send a vec3 again when only the %s component changed", (_which, next) => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform3f(gl, program, "u_chromaScale", 1, 2, 3);
    setUniform3f(gl, program, "u_chromaScale", next[0], next[1], next[2]);
    expect(uniformCalls.map((call) => call.values)).toEqual([[1, 2, 3], [...next]]);
    setUniform3f(gl, program, "u_chromaScale", next[0], next[1], next[2]);
    expect(uniformCalls).toHaveLength(2);
  });

  it.each([
    ["first", [9, 2]],
    ["second", [1, 9]],
  ] as const)("send a vec2 again when only the %s component changed", (_which, next) => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform2f(gl, program, "u_ratio", 1, 2);
    setUniform2f(gl, program, "u_ratio", next[0], next[1]);
    expect(uniformCalls.map((call) => call.values)).toEqual([[1, 2], [...next]]);
    setUniform2f(gl, program, "u_ratio", next[0], next[1]);
    expect(uniformCalls).toHaveLength(2);
  });

  it("send a value again after it changed and changed back", () => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform1f(gl, program, "u_saturation", 1);
    setUniform1f(gl, program, "u_saturation", 2);
    setUniform1f(gl, program, "u_saturation", 1);
    setUniform1i(gl, program, "u_glassLensCount", 2);
    setUniform1i(gl, program, "u_glassLensCount", 0);
    setUniform1i(gl, program, "u_glassLensCount", 2);
    expect(uniformCalls.map((call) => call.values[0])).toEqual([1, 2, 1, 2, 0, 2]);
  });

  it("keep each uniform's record apart", () => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform2f(gl, program, "u_lensOrigin", 5, 6);
    setUniform2f(gl, program, "u_lensSize", 5, 6);
    setUniform2f(gl, program, "u_viewportOrigin", 5, 6);
    expect(uniformCalls.map((call) => call.name)).toEqual(["u_lensOrigin", "u_lensSize", "u_viewportOrigin"]);
    // The four lens rects are four uniforms.
    setUniform4f(gl, program, "u_glassLensRect[0]", 1, 1, 1, 1);
    setUniform4f(gl, program, "u_glassLensRect[1]", 1, 1, 1, 1);
    setUniform4f(gl, program, "u_glassLensRect[0]", 1, 1, 1, 1);
    expect(uniformCalls).toHaveLength(5);
  });

  it("keep each program's record apart", () => {
    const stub = createStubGl();
    const a = createGlassProgram(stub.gl, "rect", stub.gl.createProgram()!);
    const b = createGlassProgram(stub.gl, "rect", stub.gl.createProgram()!);
    setUniform1f(stub.gl, a, "u_radius", 12);
    setUniform1f(stub.gl, b, "u_radius", 12);
    setUniform1f(stub.gl, a, "u_radius", 12);
    expect(stub.uniformCalls).toHaveLength(2);
  });

  it("always send NaN (it equals nothing, as before the record existed)", () => {
    const { gl, program, uniformCalls } = makeProgram();
    setUniform1f(gl, program, "u_saturation", Number.NaN);
    setUniform1f(gl, program, "u_saturation", Number.NaN);
    expect(uniformCalls).toHaveLength(2);
  });

  it("send to the location the uniform has in this program", () => {
    const stub = createStubGl();
    const program = createGlassProgram(stub.gl, "rect", stub.gl.createProgram()!);
    setUniform1f(stub.gl, program, "u_radius", 3);
    expect(stub.uniformCalls[0].name).toBe("u_radius");
  });

  it("send the surface program's own uniforms to their own places, each remembered apart", () => {
    const stub = createStubGl();
    const program = createGlassProgram(stub.gl, "surface", stub.gl.createProgram()!);
    stub.uniformCalls.length = 0;
    for (let i = 0; i < 2; i += 1) {
      setUniform4f(stub.gl, program, "u_tone", 1, 2, 3, 4);
      setUniform4f(stub.gl, program, "u_colour", 1, 2, 3, 4);
      setUniform4f(stub.gl, program, "u_cast", 1, 2, 3, 4);
      // One the thumb program has too, with another meaning here.
      setUniform4f(stub.gl, program, "u_state", 1, 2, 3, 4);
      setUniform2f(stub.gl, program, "u_edge", 1, 2);
    }
    expect(stub.uniformCalls.map((call) => [call.name, call.values])).toEqual([
      ["u_tone", [1, 2, 3, 4]],
      ["u_colour", [1, 2, 3, 4]],
      ["u_cast", [1, 2, 3, 4]],
      ["u_state", [1, 2, 3, 4]],
      ["u_edge", [1, 2]],
    ]);
    setUniform4f(stub.gl, program, "u_cast", 1, 2, 3, 5);
    expect(stub.uniformCalls).toHaveLength(6);
    expect(stub.uniformCalls[5]).toMatchObject({ name: "u_cast", values: [1, 2, 3, 5] });
  });
});

/** A set over a stub context, and how many programs were created through it. */
function makeSet(parallelCompile: boolean) {
  const stub = createStubGl({ parallelCompile });
  return { ...stub, set: createGlassPrograms() };
}

describe("requestGlassProgram, where the browser cannot build in the background", () => {
  it("builds the program on the spot and returns it", () => {
    const { gl, set, programs } = makeSet(false);
    const program = requestGlassProgram(gl, set, "merged") as GlassProgram;
    expect(program.kind).toBe("merged");
    expect(programs).toHaveLength(1);
    expect(programs[0].kind).toBe("merged");
    expect(set.ready.merged).toBe(program);
    expect(set.building.merged).toBeUndefined();
  });

  it("returns the same program from then on without building again", () => {
    const { gl, set, programs, compile } = makeSet(false);
    const first = requestGlassProgram(gl, set, "rect");
    const queries = compile.statusQueries;
    expect(requestGlassProgram(gl, set, "rect")).toBe(first);
    expect(requireGlassProgram(gl, set, "rect")).toBe(first);
    expect(programs).toHaveLength(1);
    expect(compile.statusQueries).toBe(queries);
  });

  it("builds each kind once", () => {
    const { gl, set, programs } = makeSet(false);
    const rect = requestGlassProgram(gl, set, "rect");
    const merged = requestGlassProgram(gl, set, "merged");
    expect(rect).not.toBe(merged);
    expect(programs.map((program) => program.kind)).toEqual(["rect", "merged"]);
  });

  it("builds the thumb program like the other two, from its own fragment shader", () => {
    const { gl, set, programs } = makeSet(false);
    const thumb = requestGlassProgram(gl, set, "thumb") as GlassProgram;
    expect(thumb.kind).toBe("thumb");
    expect(programs.map((program) => program.kind)).toEqual(["thumb"]);
    expect(set.ready.thumb).toBe(thumb);
    expect(set.ready.rect).toBeUndefined();
    expect(requireGlassProgram(gl, set, "thumb")).toBe(thumb);
    // The other two are still built when asked for.
    requestGlassProgram(gl, set, "rect");
    requestGlassProgram(gl, set, "merged");
    expect(programs.map((program) => program.kind)).toEqual(["thumb", "rect", "merged"]);
    // And all three are released together.
    deleteGlassPrograms(gl, set);
    expect(programs.map((program) => program.deleted)).toEqual([true, true, true]);
  });

  it("builds the surface program like the other three, from its own fragment shader", () => {
    const { gl, set, programs } = makeSet(false);
    const surface = requestGlassProgram(gl, set, "surface") as GlassProgram;
    expect(surface.kind).toBe("surface");
    expect(programs.map((program) => program.kind)).toEqual(["surface"]);
    expect(programs[0].fragment).toBe(glassFragmentSource("surface"));
    expect(surface.program).toBe(programs[0]);
    expect(set.ready.surface).toBe(surface);
    expect(set.ready.thumb).toBeUndefined();
    expect(requireGlassProgram(gl, set, "surface")).toBe(surface);
    expect(requestGlassProgram(gl, set, "surface")).toBe(surface);
    expect(programs).toHaveLength(1);
    // The thumb program is the same file, and still a program of its own.
    const thumb = requestGlassProgram(gl, set, "thumb") as GlassProgram;
    expect(thumb).not.toBe(surface);
    expect(thumb.program).not.toBe(surface.program);
    expect(programs[1].fragment).toBe(glassFragmentSource("thumb"));
    requestGlassProgram(gl, set, "rect");
    requestGlassProgram(gl, set, "merged");
    expect(programs.map((program) => program.kind)).toEqual(["surface", "thumb", "rect", "merged"]);
    // And all four are released together.
    deleteGlassPrograms(gl, set);
    expect(programs.map((program) => program.deleted)).toEqual([true, true, true, true]);
    expect(set.ready).toEqual({});
  });

  it.each(GLASS_PROGRAM_KINDS)(
    "builds the %s program from that kind's fragment source, and no other",
    (kind) => {
      const { gl, set, programs } = makeSet(false);
      const program = requireGlassProgram(gl, set, kind);
      expect(program.kind).toBe(kind);
      expect(programs).toHaveLength(1);
      expect(programs[0].fragment).toBe(glassFragmentSource(kind));
      expect(programs[0].kind).toBe(kind);
      const others = GLASS_PROGRAM_KINDS.filter((other): other is GlassProgramKind => other !== kind);
      for (const other of others) expect(set.ready[other], other).toBeUndefined();
    },
  );

  it("counts the build in the perf snapshot", () => {
    const { gl, set } = makeSet(false);
    resetGlassPerfCounters();
    requestGlassProgram(gl, set, "merged");
    expect(getGlassPerfSnapshot().programs.builds).toBe(1);
  });
});

describe("requestGlassProgram, where the browser builds in the background", () => {
  it("starts the build and returns null without waiting for it", () => {
    const { gl, set, programs, compile, calls } = makeSet(true);
    expect(requestGlassProgram(gl, set, "merged")).toBeNull();
    expect(programs).toHaveLength(1);
    expect(programs[0].kind).toBe("merged");
    expect(calls).toContain("linkProgram");
    // Nothing that waits for the compiler was asked.
    expect(compile.statusQueries).toBe(0);
    expect(set.ready.merged).toBeUndefined();
  });

  it("does not start a second build while the first is going on", () => {
    const { gl, set, programs, compile } = makeSet(true);
    for (let i = 0; i < 5; i += 1) expect(requestGlassProgram(gl, set, "merged")).toBeNull();
    expect(programs).toHaveLength(1);
    expect(compile.statusQueries).toBe(0);
  });

  it("returns the program once the browser says it is done", () => {
    const { gl, set, programs, compile } = makeSet(true);
    requestGlassProgram(gl, set, "merged");
    compile.complete = true;
    const program = requestGlassProgram(gl, set, "merged") as GlassProgram;
    expect(program.kind).toBe("merged");
    expect(program.program).toBe(programs[0]);
    expect(set.building.merged).toBeUndefined();
    expect(programs).toHaveLength(1);
    // The one status read happened after completion, so it did not wait.
    expect(compile.statusQueries).toBe(1);
  });

  it("starts the surface program's build without waiting, and hands it over once it is done", () => {
    const { gl, set, programs, compile } = makeSet(true);
    expect(requestGlassProgram(gl, set, "surface")).toBeNull();
    expect(requestGlassProgram(gl, set, "surface")).toBeNull();
    expect(programs.map((program) => program.kind)).toEqual(["surface"]);
    expect(compile.statusQueries).toBe(0);
    expect(glassProgramsSettled(set)).toBe(false);
    // The thumb program is not the one being built.
    expect(set.building.thumb).toBeUndefined();
    compile.complete = true;
    const surface = requestGlassProgram(gl, set, "surface") as GlassProgram;
    expect(surface.kind).toBe("surface");
    expect(surface.program).toBe(programs[0]);
    expect(programs).toHaveLength(1);
    expect(set.building.surface).toBeUndefined();
  });

  it("builds one kind while the other is already in use", () => {
    const { gl, set, compile } = makeSet(true);
    compile.complete = true;
    const rect = requestGlassProgram(gl, set, "rect");
    expect(rect).not.toBeNull();
    compile.complete = false;
    expect(requestGlassProgram(gl, set, "merged")).toBeNull();
    // The ready kind is unaffected.
    expect(requestGlassProgram(gl, set, "rect")).toBe(rect);
  });
});

describe("requireGlassProgram", () => {
  it("waits for a build that is still going on", () => {
    const { gl, set, programs, compile } = makeSet(true);
    expect(requestGlassProgram(gl, set, "merged")).toBeNull();
    const program = requireGlassProgram(gl, set, "merged");
    expect(program.program).toBe(programs[0]);
    // It read the link status without the browser having said "done".
    expect(compile.statusQueries).toBe(1);
    expect(programs).toHaveLength(1);
    expect(set.ready.merged).toBe(program);
  });

  it("starts the build itself when nothing asked for the kind before", () => {
    const { gl, set, programs } = makeSet(true);
    const program = requireGlassProgram(gl, set, "rect");
    expect(program.kind).toBe("rect");
    expect(programs).toHaveLength(1);
  });
});

describe("glassProgramsSettled", () => {
  it("is true with nothing building", () => {
    const { set } = makeSet(true);
    expect(glassProgramsSettled(set)).toBe(true);
  });

  it("is false while a build is going on, true once the browser is done, and never waits", () => {
    const { gl, set, compile } = makeSet(true);
    requestGlassProgram(gl, set, "merged");
    expect(glassProgramsSettled(set)).toBe(false);
    expect(glassProgramsSettled(set)).toBe(false);
    compile.complete = true;
    expect(glassProgramsSettled(set)).toBe(true);
    expect(compile.statusQueries).toBe(0);
    // Settled does not mean collected: the next request picks it up.
    expect(set.ready.merged).toBeUndefined();
    expect(requestGlassProgram(gl, set, "merged")).not.toBeNull();
    expect(glassProgramsSettled(set)).toBe(true);
  });
});

describe("a glass program that does not build", () => {
  it("throws from the request that finds out", () => {
    const { gl, set, compile } = makeSet(false);
    compile.linkOk = false;
    compile.compileOk = false;
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow(/Shader compile failed/);
    expect(set.ready.merged).toBeUndefined();
    expect(set.building.merged).toBeUndefined();
  });

  it("throws again on every later request, without building again", () => {
    const { gl, set, compile, programs } = makeSet(false);
    compile.linkOk = false;
    expect(() => requireGlassProgram(gl, set, "merged")).toThrow(/Program link failed/);
    const queries = compile.statusQueries;
    // Even if the compiler would now succeed.
    compile.linkOk = true;
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow(/did not build/);
    expect(() => requireGlassProgram(gl, set, "merged")).toThrow(/did not build/);
    expect(programs).toHaveLength(1);
    expect(compile.statusQueries).toBe(queries);
  });

  it("releases what the failed build created", () => {
    const { gl, set, compile, programs } = makeSet(false);
    compile.linkOk = false;
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow();
    expect(programs[0].deleted).toBe(true);
  });

  it("leaves the other kind usable", () => {
    const { gl, set, compile } = makeSet(false);
    compile.linkOk = false;
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow();
    compile.linkOk = true;
    expect(requestGlassProgram(gl, set, "rect")).not.toBeNull();
  });

  it("a surface program that does not build is remembered, and leaves the thumb program usable", () => {
    const { gl, set, compile, programs } = makeSet(false);
    compile.linkOk = false;
    expect(() => requestGlassProgram(gl, set, "surface")).toThrow(/Program link failed/);
    expect(programs[0].deleted).toBe(true);
    compile.linkOk = true;
    expect(() => requireGlassProgram(gl, set, "surface")).toThrow(/The surface glass program did not build/);
    expect(programs).toHaveLength(1);
    expect(set.ready.surface).toBeUndefined();
    expect((requestGlassProgram(gl, set, "thumb") as GlassProgram).kind).toBe("thumb");
  });

  it("is found when a background build completes", () => {
    const { gl, set, compile } = makeSet(true);
    expect(requestGlassProgram(gl, set, "merged")).toBeNull();
    compile.complete = true;
    compile.linkOk = false;
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow(/Program link failed/);
    expect(() => requestGlassProgram(gl, set, "merged")).toThrow(/did not build/);
  });

  it("marks the kind failed when the context cannot even create the shaders", () => {
    const { gl, set } = makeSet(false);
    const create = vi.spyOn(gl, "createShader").mockReturnValue(null);
    expect(() => requestGlassProgram(gl, set, "rect")).toThrow(/createShader failed/);
    create.mockRestore();
    expect(() => requestGlassProgram(gl, set, "rect")).toThrow(/did not build/);
  });
});

describe("addGlassProgram", () => {
  it("makes a program built elsewhere the set's program of that kind", () => {
    const { gl, set, programs } = makeSet(true);
    const handle = gl.createProgram()!;
    addGlassProgram(gl, set, "rect", handle);
    const program = requestGlassProgram(gl, set, "rect") as GlassProgram;
    expect(program.program).toBe(handle);
    expect(program.kind).toBe("rect");
    // Nothing was built for it.
    expect(programs).toHaveLength(1);
  });
});

describe("deleteGlassPrograms", () => {
  it("deletes every program that was built", () => {
    const { gl, set, programs } = makeSet(false);
    requestGlassProgram(gl, set, "rect");
    requestGlassProgram(gl, set, "merged");
    deleteGlassPrograms(gl, set);
    expect(programs.map((program) => program.deleted)).toEqual([true, true]);
    expect(set.ready).toEqual({});
  });

  it("cancels a build that is still going on, releasing its program", () => {
    const { gl, set, programs, compile } = makeSet(true);
    requestGlassProgram(gl, set, "merged");
    deleteGlassPrograms(gl, set);
    expect(programs[0].deleted).toBe(true);
    expect(set.building).toEqual({});
    expect(compile.statusQueries).toBe(0);
    expect(glassProgramsSettled(set)).toBe(true);
  });

  it("is harmless on an empty set", () => {
    const { gl, set } = makeSet(false);
    expect(() => deleteGlassPrograms(gl, set)).not.toThrow();
  });
});
