import { describe, expect, it } from "vitest";

import { declaredUniforms, preprocess } from "../shaders/test-preprocess";
import { BLUR_FRAGMENT_SHADER_SOURCE, DOWNSAMPLE_FRAGMENT_SHADER_SOURCE } from "./blur";
import { glassUniformNames } from "./glass-programs";
import {
  GLASS_PROGRAM_KINDS,
  GLASS_VERTEX_SHADER_SOURCE,
  drawProgramKind,
  glassFragmentSource,
  glassProgramKind,
} from "./shaders";

/** The two programs that bend the scene through a displacement map. */
const MAP_KINDS = ["rect", "merged"] as const;

/** The two programs that draw one rounded shape from its signed distance: one file, compiled two ways. */
const SHAPE_KINDS = ["thumb", "surface"] as const;

/** A (preprocessed) source without its comments: what the compiler reads. */
const withoutComments = (source: string): string =>
  source
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");

describe("the test preprocessor", () => {
  it("keeps the branch a flag selects, and drops the directives", () => {
    const source = "#version 300 es\n#define A 1\n#line 1\nbefore\n#if A\nyes\n#else\nno\n#endif\nafter\n";
    expect(preprocess(source)).toBe("before\nyes\nafter\n");
    expect(preprocess(source.replace("A 1", "A 0"))).toBe("before\nno\nafter\n");
  });

  it("understands #if !NAME and nesting", () => {
    const source = "#define A 1\n#define B 0\n#if !B\nouter\n#if A\ninner\n#endif\n#else\nnever\n#if A\nnever\n#endif\n#endif\n";
    expect(preprocess(source)).toBe("outer\ninner\n");
  });

  it("rejects what it cannot evaluate, and unbalanced blocks", () => {
    expect(() => preprocess("#if A\n#endif\n")).toThrow(/undefined name/);
    expect(() => preprocess("#define A 1\n#if A\n")).toThrow(/without a matching #endif/);
    expect(() => preprocess("#endif\n")).toThrow(/without a matching #if/);
    expect(() => preprocess("#else\n")).toThrow(/without a matching #if/);
    expect(() => preprocess("#define A 1\n#if A\n#else\n#else\n#endif\n")).toThrow(/without a matching #if/);
    expect(() => preprocess("#define A 1\n#if A == 1\n#endif\n")).toThrow(/does not understand/);
    expect(() => preprocess("#ifdef A\n#endif\n")).toThrow(/does not understand/);
  });

  it("lists declared uniforms, expanding arrays", () => {
    const source = "uniform vec2 u_a;\n  uniform float u_b[3];\nuniform float u_c[N + 1];\n// uniform vec4 u_not;\n";
    expect(declaredUniforms(source, { N: 1 })).toEqual(["u_a", "u_b[0]", "u_b[1]", "u_b[2]", "u_c[0]", "u_c[1]"]);
    expect(() => declaredUniforms("uniform float u_c[N + 1];")).toThrow(/Cannot size/);
  });
});

describe("glassProgramKind", () => {
  it("maps the mask mode of a draw to its program", () => {
    expect(glassProgramKind("map")).toBe("merged");
    expect(glassProgramKind("rect")).toBe("rect");
    expect(glassProgramKind(undefined)).toBe("rect");
  });

  it("covers every kind", () => {
    expect([...GLASS_PROGRAM_KINDS].sort()).toEqual(["merged", "rect", "surface", "thumb"]);
    expect(new Set(GLASS_PROGRAM_KINDS).size).toBe(4);
  });

  it("never answers with the thumb program: a mask mode does not say a draw is a thumb", () => {
    for (const mode of ["map", "rect", undefined] as const) expect(glassProgramKind(mode)).not.toBe("thumb");
  });

  it("never answers with the surface program either: a mask mode does not say a draw is a surface", () => {
    for (const mode of ["map", "rect", undefined] as const)
      expect(glassProgramKind(mode)).not.toBe("surface");
  });
});

describe("drawProgramKind", () => {
  it("goes by the mask mode of a draw that carries no thumb", () => {
    expect(drawProgramKind({})).toBe("rect");
    expect(drawProgramKind({ maskMode: "rect" })).toBe("rect");
    expect(drawProgramKind({ maskMode: "map" })).toBe("merged");
    expect(drawProgramKind({ maskMode: "map", thumb: undefined })).toBe("merged");
    expect(drawProgramKind({ thumb: null })).toBe("rect");
  });

  it("is the thumb program for a draw that carries a thumb, whatever its mask mode", () => {
    const thumb = { kind: "switch", lift: 0, alpha: 0 };
    expect(drawProgramKind({ thumb })).toBe("thumb");
    expect(drawProgramKind({ maskMode: "rect", thumb })).toBe("thumb");
    expect(drawProgramKind({ maskMode: "map", thumb })).toBe("thumb");
  });

  it("is the surface program for a draw that carries a surface, whatever its mask mode", () => {
    const surface = { look: {} };
    expect(drawProgramKind({ surface })).toBe("surface");
    expect(drawProgramKind({ maskMode: "rect", surface })).toBe("surface");
    expect(drawProgramKind({ maskMode: "map", surface })).toBe("surface");
  });

  it("goes by the mask mode of a draw whose surface is not there", () => {
    expect(drawProgramKind({ surface: undefined })).toBe("rect");
    expect(drawProgramKind({ surface: null })).toBe("rect");
    expect(drawProgramKind({ maskMode: "map", surface: undefined })).toBe("merged");
    expect(drawProgramKind({ maskMode: "map", surface: null, thumb: null })).toBe("merged");
  });

  it("is the thumb program for a draw that carries both a thumb and a surface: the thumb wins", () => {
    const thumb = { kind: "switch", lift: 0, alpha: 0 };
    const surface = { look: {} };
    expect(drawProgramKind({ thumb, surface })).toBe("thumb");
    expect(drawProgramKind({ maskMode: "map", thumb, surface })).toBe("thumb");
    expect(drawProgramKind({ maskMode: "rect", surface, thumb })).toBe("thumb");
    // A thumb that is not there leaves the surface.
    expect(drawProgramKind({ thumb: null, surface })).toBe("surface");
    expect(drawProgramKind({ thumb: undefined, surface, maskMode: "map" })).toBe("surface");
  });
});

describe("glass shader sources", () => {
  it("target GLSL ES 3.00 (WebGL2), with the kind's flag defined before the body", () => {
    expect(GLASS_VERTEX_SHADER_SOURCE.startsWith("#version 300 es\n#line 1\n")).toBe(true);
    expect(glassFragmentSource("rect").startsWith("#version 300 es\n#define MERGED 0\n#line 1\n")).toBe(true);
    expect(glassFragmentSource("merged").startsWith("#version 300 es\n#define MERGED 1\n#line 1\n")).toBe(true);
    // The thumb program is a file of its own, which is also the surface program's: its own flag.
    expect(glassFragmentSource("thumb").startsWith("#version 300 es\n#define SURFACE 0\n#line 1\n")).toBe(
      true,
    );
    expect(glassFragmentSource("surface").startsWith("#version 300 es\n#define SURFACE 1\n#line 1\n")).toBe(
      true,
    );
    expect(BLUR_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es\n")).toBe(true);
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es\n")).toBe(true);
  });

  it("are one file compiled two ways: the kinds differ only in the flag", () => {
    const rect = glassFragmentSource("rect");
    const merged = glassFragmentSource("merged");
    expect(rect).not.toBe(merged);
    expect(rect.replace("#define MERGED 0\n", "#define MERGED 1\n")).toBe(merged);
  });

  it("the thumb and the surface programs are one file compiled two ways too: they differ only in the flag", () => {
    const thumb = glassFragmentSource("thumb");
    const surface = glassFragmentSource("surface");
    expect(thumb).not.toBe(surface);
    expect(thumb.replace("#define SURFACE 0\n", "#define SURFACE 1\n")).toBe(surface);
    // And what the compiler is left with is not the same program.
    expect(preprocess(thumb)).not.toBe(preprocess(surface));
  });

  it("hand back the same string every time (it is the program's identity in caches)", () => {
    for (const kind of GLASS_PROGRAM_KINDS) expect(glassFragmentSource(kind)).toBe(glassFragmentSource(kind));
  });

  it("are four different programs", () => {
    const sources = GLASS_PROGRAM_KINDS.map((kind) => glassFragmentSource(kind));
    expect(new Set(sources).size).toBe(4);
    // The thumb program is not the glass file with another flag.
    expect(glassFragmentSource("thumb")).not.toContain("MERGED");
    // Nor is the surface program, and the glass file knows nothing of their flag.
    expect(glassFragmentSource("surface")).not.toContain("MERGED");
    for (const kind of MAP_KINDS) expect(glassFragmentSource(kind)).not.toContain("SURFACE");
  });

  it.each(GLASS_PROGRAM_KINDS)("the %s program declares exactly the uniforms the renderer sets for it", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    expect(declaredUniforms(effective).sort()).toEqual([...glassUniformNames(kind)].sort());
  });

  it.each(GLASS_PROGRAM_KINDS)("the %s program uses every uniform it declares", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    const body = effective
      .split("\n")
      .filter((line) => !/^\s*uniform\s/.test(line) && !/^\s*\/\//.test(line))
      .join("\n");
    for (const name of declaredUniforms(effective)) {
      const base = name.replace(/\[\d+\]$/, "");
      expect(body, `${kind}: ${base}`).toMatch(new RegExp(`\\b${base}\\b`));
    }
  });

  it("the rect program has the rounded-rect mask and none of the chrome", () => {
    const rect = preprocess(glassFragmentSource("rect"));
    expect(rect).toContain("roundedRectSdf");
    expect(rect).toContain("uniform float u_radius;");
    for (const name of ["u_alphaDistRange", "u_tintColor", "u_shadowColor", "u_glowColor", "u_borderColor", "dFdx"]) {
      expect(rect, name).not.toContain(name);
    }
    // One read of the map: the merged program's second one is for the shadow.
    expect(rect.match(/texture\(u_map,/g)).toHaveLength(1);
    // Premultiplied output, nothing under the glass.
    expect(rect).toContain("o_color = vec4(color * mask, mask);");
    // Outside the mask it writes transparent black.
    expect(rect).toContain("o_color = vec4(0.0);");
  });

  it("the merged program has the distance mask and the chrome, and no rect mask", () => {
    const merged = preprocess(glassFragmentSource("merged"));
    expect(merged).not.toContain("roundedRectSdf");
    expect(merged).not.toContain("u_radius");
    expect(merged).toContain("u_alphaDistRange");
    expect(merged.match(/texture\(u_map,/g)).toHaveLength(2);
    expect(merged).toContain("o_color = vec4(color * mask + u_shadowColor.rgb * shadowAlpha * (1.0 - mask), outAlpha);");
  });

  it("no program picks its mask at run time any more", () => {
    for (const kind of GLASS_PROGRAM_KINDS) expect(glassFragmentSource(kind)).not.toContain("u_maskMode");
  });

  it.each(MAP_KINDS)("the %s program keeps the specular and chroma math of the CPU path", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    // Specular math matches render-utils specularAlpha.
    expect(effective).toContain("min(0.52, spec * 0.52)");
    // Per-channel chroma sampling of the blurred scene.
    expect(effective).toContain("displacement * u_chromaScale.r)).r;");
    expect(effective).toContain("displacement * u_chromaScale.g)).g;");
    expect(effective).toContain("displacement * u_chromaScale.b)).b;");
  });

  it.each(MAP_KINDS)("the %s program reads the scene once when the three chroma scales are equal", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    const start = effective.indexOf("if (u_chromaScale.r == u_chromaScale.b) {");
    expect(start).toBeGreaterThan(-1);
    const otherwise = effective.indexOf("} else {", start);
    const end = effective.indexOf("\n  }\n", otherwise);
    const single = effective.slice(start, otherwise);
    const triple = effective.slice(otherwise, end);
    expect(single.match(/texture\(u_scene,/g)).toHaveLength(1);
    expect(single).toContain("displacement * u_chromaScale.b)).rgb;");
    expect(triple.match(/texture\(u_scene,/g)).toHaveLength(3);
    // The scene is read nowhere else.
    expect(effective.match(/texture\(u_scene,/g)).toHaveLength(4);
  });

  it.each(MAP_KINDS)("every scene read of the %s program goes through the blur stage's mapping", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    const reads = effective.match(/texture\(u_scene,[^;]*;/g) ?? [];
    expect(reads).toHaveLength(4);
    for (const read of reads) expect(read).toMatch(/^texture\(u_scene, sceneUv\(/);
    expect(effective).toContain("return clamp(cssPos / u_sceneSize, 0.0, 1.0) * u_sceneUv.xy + u_sceneUv.zw;");
  });

  it.each(GLASS_PROGRAM_KINDS)("the %s program takes its position from the pixel, not a varying", (kind) => {
    const effective = preprocess(glassFragmentSource(kind));
    expect(effective).toContain("vec2 uv = (gl_FragCoord.xy - u_outputRect.xy) / u_outputRect.zw;");
    expect(effective).not.toContain("v_uv");
  });

  describe("the thumb program", () => {
    const thumb = preprocess(glassFragmentSource("thumb"));

    it("declares the scene's uniforms and its own, and none of the displacement map's", () => {
      const declared = declaredUniforms(thumb);
      expect(declared).toEqual([
        "u_scene",
        "u_sceneSize",
        "u_sceneUv",
        "u_viewportOrigin",
        "u_viewportSize",
        "u_outputRect",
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
      expect(glassUniformNames("thumb")).toEqual(declared);
      for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
        expect(thumb, name).not.toContain(name);
      }
    });

    it("shares the scene's uniforms with the map programs, and nothing else", () => {
      const scene = glassUniformNames("thumb").slice(0, 6);
      for (const kind of MAP_KINDS) {
        const names = glassUniformNames(kind);
        expect(names.slice(0, 6)).toEqual(scene);
        expect(names.filter((name) => glassUniformNames("thumb").includes(name))).toEqual(scene);
      }
    });

    it("reads the scene in one place, unblurred, through the same mapping as the blur stage", () => {
      // One sampling function: every tap of the face, the rim and the fringe goes through it.
      expect(thumb.match(/texture(Lod)?\(u_scene,/g)).toHaveLength(1);
      expect(thumb).toContain(
        "vec2 uv = clamp(cssPos / u_sceneSize, 0.0, 1.0) * u_sceneUv.xy + u_sceneUv.zw;",
      );
      // The base level, whatever the texture holds: nothing here softens the scene.
      expect(thumb).toContain("return textureLod(u_scene, uv, 0.0).rgb;");
    });

    it("names nothing with a word GLSL ES 3.00 keeps for itself", () => {
      // A reserved word as a name is a compile error on a real GPU, and nothing here compiles.
      const reserved = [
        "attribute", "varying", "coherent", "volatile", "restrict", "readonly", "writeonly", "resource",
        "atomic_uint", "noperspective", "patch", "sample", "subroutine", "common", "partition", "active",
        "asm", "class", "union", "enum", "typedef", "template", "this", "goto", "inline", "noinline",
        "public", "static", "extern", "external", "interface", "long", "short", "double", "half", "fixed",
        "unsigned", "superp", "input", "output", "sizeof", "cast", "namespace", "using", "filter",
      ];
      const declared = [
        ...thumb.matchAll(/\b(?:float|int|bool|vec[234]|mat[234]|Corner)\s+([A-Za-z_]\w*)\s*(?=[=;,(){])/g),
      ].map((match) => match[1]);
      expect(declared.length).toBeGreaterThan(100);
      expect(declared.filter((name) => reserved.includes(name))).toEqual([]);
    });

    it("writes premultiplied colour", () => {
      expect(thumb).toContain("out vec4 o_color;");
      expect(thumb).toContain("o_color = composeThumb(cssPos);");
    });

    it("has none of the surface program's own code", () => {
      const code = withoutComments(thumb);
      for (const name of ["composeSurface", "vec3 face(", "u_tone", "u_colour", "u_cast", "SURFACE"]) {
        expect(code, name).not.toContain(name);
      }
      // It never undoes a gamma: the scene it reads was averaged as plain colour.
      expect(code).not.toContain("pow(frost");
      // What it has in the surface's place.
      for (const name of ["vec4 composeThumb(", "vec3 thumbFace(", "u_pinch", "u_rim", "u_face"]) {
        expect(code, name).toContain(name);
      }
    });

    it("keeps the notice of where it was ported from", () => {
      const source = glassFragmentSource("thumb");
      expect(source).toContain("Ported from unzoid/liquid-glass");
      expect(source).toContain("MIT");
      expect(source).toContain("2026 Glass HQ");
      expect(source).toContain("2026 unzoid");
      expect(source).toContain("THIRD_PARTY_NOTICES.md");
    });
  });

  describe("the surface program", () => {
    const surface = preprocess(glassFragmentSource("surface"));
    const code = withoutComments(surface);

    it("declares the scene's uniforms and its own, and none of the displacement map's", () => {
      const declared = declaredUniforms(surface);
      expect(declared).toEqual([
        "u_scene",
        "u_sceneSize",
        "u_sceneUv",
        "u_viewportOrigin",
        "u_viewportSize",
        "u_outputRect",
        "u_box",
        "u_corner",
        "u_state",
        "u_tone",
        "u_colour",
        "u_cast",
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
      // Exactly the ones the renderer looks up and sets for it (in its own order).
      expect([...glassUniformNames("surface")].sort()).toEqual([...declared].sort());
      expect(new Set(declared).size).toBe(declared.length);
      for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
        expect(surface, name).not.toContain(name);
      }
    });

    it("shares the scene's uniforms with the map programs, and nothing else", () => {
      const scene = glassUniformNames("surface").slice(0, 6);
      expect(scene).toEqual(glassUniformNames("thumb").slice(0, 6));
      for (const kind of MAP_KINDS) {
        const names = glassUniformNames(kind);
        expect(names.filter((name) => glassUniformNames("surface").includes(name))).toEqual(scene);
      }
    });

    it("shares every uniform with the thumb program but three each way", () => {
      const thumb = declaredUniforms(preprocess(glassFragmentSource("thumb")));
      const declared = declaredUniforms(surface);
      expect(thumb.filter((name) => !declared.includes(name))).toEqual(["u_pinch", "u_rim", "u_face"]);
      expect(declared.filter((name) => !thumb.includes(name))).toEqual(["u_tone", "u_colour", "u_cast"]);
    });

    it("has none of the thumb program's own code", () => {
      for (const name of ["composeThumb", "thumbFace", "u_pinch", "u_rim", "u_face", "SURFACE"]) {
        expect(code, name).not.toContain(name);
      }
      // What it has in the thumb's place.
      for (const name of ["vec4 composeSurface(", "vec3 face(", "u_tone", "u_colour", "u_cast"]) {
        expect(code, name).toContain(name);
      }
    });

    it("is the same shape, lighting, hairline, lens and tint code as the thumb program", () => {
      const thumb = withoutComments(preprocess(glassFragmentSource("thumb")));
      for (const shared of [
        "float shapeDistance(vec2 p, out vec2 normal, out float radius) {",
        "float shapeDistanceOnly(vec2 p) {",
        "float gaussianEdge(float x) {",
        "float coverage(float d) {",
        "float rimCoverage(float d, float width) {",
        "vec3 finish(vec3 seen, vec2 n, float d) {",
        "float hairline(vec2 p, vec2 n, float d) {",
        "float rimPull(float within, float radius) {",
        "vec3 opticsAt(vec2 rel, float radius) {",
        "float tintGlowAt(vec2 rel) {",
      ]) {
        expect(code, shared).toContain(shared);
        expect(thumb, shared).toContain(shared);
      }
      // Everything up to the scene read is the thumb program's, line for line (but the three uniforms).
      const upTo = (source: string) =>
        source
          .slice(0, source.indexOf("vec3 sharpAt("))
          .split("\n")
          .filter((line) => !/^uniform vec4 u_(tone|colour|cast|pinch|rim|face);/.test(line));
      expect(upTo(code)).toEqual(upTo(thumb));
    });

    it("reads the scene in one place, through the same mapping as the blur stage, and undoes the frost's gamma", () => {
      // One sampling function: every tap of the face, the rim, the fringe and the hairline goes through it.
      expect(code.match(/texture(Lod)?\(u_scene,/g)).toHaveLength(1);
      expect(code).toContain(
        "vec2 uv = clamp(cssPos / u_sceneSize, 0.0, 1.0) * u_sceneUv.xy + u_sceneUv.zw;",
      );
      // The base level, whatever the texture holds.
      expect(code).toContain("vec3 frost = textureLod(u_scene, uv, 0.0).rgb;");
      // Raised to the inverse of the power it was averaged in; left alone when that is 1.
      expect(code).toContain("return u_edge.y == 1.0 ? frost : pow(frost, vec3(u_edge.y));");
      // The thumb program reads the same texel and returns it as it is.
      expect(code).not.toContain("return textureLod(u_scene, uv, 0.0).rgb;");
    });

    it("names nothing with a word GLSL ES 3.00 keeps for itself", () => {
      // A reserved word as a name is a compile error on a real GPU, and nothing here compiles:
      // `cast` for the surface's shadow was caught that way.
      const reserved = [
        "attribute varying coherent volatile restrict readonly writeonly resource atomic_uint",
        "noperspective patch sample subroutine common partition active asm class union enum typedef",
        "template this goto inline noinline public static extern external interface long short double",
        "half fixed unsigned superp input output sizeof cast namespace using filter",
      ].flatMap((words) => words.split(" "));
      expect(reserved).toHaveLength(45);
      const declared = [
        ...surface.matchAll(/\b(?:float|int|bool|vec[234]|mat[234]|Corner)\s+([A-Za-z_]\w*)\s*(?=[=;,(){])/g),
      ].map((match) => match[1]);
      expect(declared.length).toBeGreaterThan(100);
      expect(declared.filter((name) => reserved.includes(name))).toEqual([]);
      // The surface's own names are among the ones checked.
      for (const name of [
        "face",
        "composeSurface",
        "castDistance",
        "thrown",
        "toned",
        "u_cast",
        "u_colour",
      ]) {
        expect(declared, name).toContain(name);
      }
      // No reserved word stands alone anywhere in the code either (a struct member, a label).
      for (const word of reserved) {
        expect(code, word).not.toMatch(new RegExp(`(?<![\\w.])${word}(?!\\w)`));
      }
    });

    it("writes premultiplied colour", () => {
      expect(surface).toContain("out vec4 o_color;");
      expect(surface).toContain("o_color = composeSurface(cssPos);");
      expect(code.match(/o_color = /g)).toHaveLength(1);
      // The body's colour is weighed by its coverage, over the shade around it.
      expect(code).toContain("result.rgb += seen * cover;");
    });

    it("keeps the notice of where it was ported from", () => {
      const source = glassFragmentSource("surface");
      expect(source).toContain("Ported from unzoid/liquid-glass");
      expect(source).toContain("MIT");
      expect(source).toContain("2026 Glass HQ");
      expect(source).toContain("2026 unzoid");
      expect(source).toContain("THIRD_PARTY_NOTICES.md");
      // The compiler's copy keeps it too, and says which of the two passes this one is.
      expect(surface).toContain("Ported from unzoid/liquid-glass");
      expect(surface).toContain("src/surface/shade.ts");
    });
  });

  it.each(SHAPE_KINDS)("the %s program keeps every #if on the one flag, and balanced", (kind) => {
    const source = glassFragmentSource(kind);
    const directives = source.split("\n").filter((line) => line.trim().startsWith("#"));
    expect(directives.slice(0, 3)).toEqual([
      "#version 300 es",
      `#define SURFACE ${kind === "surface" ? 1 : 0}`,
      "#line 1",
    ]);
    const conditionals = directives.slice(3);
    expect(conditionals.filter((line) => line.startsWith("#if"))).toEqual(Array(4).fill("#if SURFACE"));
    expect(conditionals.filter((line) => line === "#else")).toHaveLength(4);
    expect(conditionals.filter((line) => line === "#endif")).toHaveLength(4);
    expect(conditionals).toHaveLength(12);
    // Nothing of a branch that was not chosen is left, and no directive at all.
    expect(preprocess(source)).not.toMatch(/^\s*#/m);
  });
});
