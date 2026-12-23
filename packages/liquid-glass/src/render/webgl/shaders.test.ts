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
    expect([...GLASS_PROGRAM_KINDS].sort()).toEqual(["merged", "rect", "thumb"]);
  });

  it("never answers with the thumb program: a mask mode does not say a draw is a thumb", () => {
    for (const mode of ["map", "rect", undefined] as const) expect(glassProgramKind(mode)).not.toBe("thumb");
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
});

describe("glass shader sources", () => {
  it("target GLSL ES 3.00 (WebGL2), with the kind's flag defined before the body", () => {
    expect(GLASS_VERTEX_SHADER_SOURCE.startsWith("#version 300 es\n#line 1\n")).toBe(true);
    expect(glassFragmentSource("rect").startsWith("#version 300 es\n#define MERGED 0\n#line 1\n")).toBe(true);
    expect(glassFragmentSource("merged").startsWith("#version 300 es\n#define MERGED 1\n#line 1\n")).toBe(true);
    // The thumb program is a file of its own: no flag.
    expect(glassFragmentSource("thumb").startsWith("#version 300 es\n#line 1\n")).toBe(true);
    expect(BLUR_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es\n")).toBe(true);
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es\n")).toBe(true);
  });

  it("are one file compiled two ways: the kinds differ only in the flag", () => {
    const rect = glassFragmentSource("rect");
    const merged = glassFragmentSource("merged");
    expect(rect).not.toBe(merged);
    expect(rect.replace("#define MERGED 0\n", "#define MERGED 1\n")).toBe(merged);
  });

  it("hand back the same string every time (it is the program's identity in caches)", () => {
    for (const kind of GLASS_PROGRAM_KINDS) expect(glassFragmentSource(kind)).toBe(glassFragmentSource(kind));
  });

  it("are three different programs", () => {
    const sources = GLASS_PROGRAM_KINDS.map((kind) => glassFragmentSource(kind));
    expect(new Set(sources).size).toBe(3);
    // The thumb program is not the glass file with another flag.
    expect(glassFragmentSource("thumb")).not.toContain("MERGED");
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

    it("keeps the notice of where it was ported from", () => {
      const source = glassFragmentSource("thumb");
      expect(source).toContain("Ported from unzoid/liquid-glass");
      expect(source).toContain("MIT");
      expect(source).toContain("2026 Glass HQ");
      expect(source).toContain("2026 unzoid");
      expect(source).toContain("THIRD_PARTY_NOTICES.md");
    });
  });
});
