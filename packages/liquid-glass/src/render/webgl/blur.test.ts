import { describe, expect, it } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import type { WebglGlassDrawInput } from "../contract";
import {
  BLUR_FRAGMENT_SHADER_SOURCE,
  DOWNSAMPLE_FRAGMENT_SHADER_SOURCE,
  MAX_BLUR_PAIRS,
  MAX_BLUR_TAPS,
  MAX_DOWNSAMPLE_PAIRS,
  blurredSceneMatches,
  boxMatchedSigma,
  computeFitTransform,
  createBlurStage,
  createBlurredScene,
  deleteBlurStage,
  deleteBlurredScene,
  downsampleTent,
  gaussianBlurKernel,
  linearBlurKernel,
  planBlur,
  prepareBlurredScene,
  type LinearBlurKernel,
} from "./blur";
import { createStubGl, lastUniform, sceneUploads, textureAllocations } from "./test-stub-gl";

/** The whole-texel weights a bilinear-tap kernel stands for: index = distance from the centre. */
function expand(kernel: LinearBlurKernel): number[] {
  const weights = [kernel.weights[0]];
  for (let i = 1; i < kernel.taps; i += 1) {
    const near = Math.floor(kernel.offsets[i]);
    const far = near + 1;
    const toFar = kernel.offsets[i] - near;
    // An offset exactly on a texel is that texel alone.
    const nearIndex = toFar === 0 ? near : near;
    weights[nearIndex] = (weights[nearIndex] ?? 0) + kernel.weights[i] * (1 - toFar);
    if (toFar > 0) weights[far] = (weights[far] ?? 0) + kernel.weights[i] * toFar;
  }
  return weights;
}

const sum = (weights: number[]) => weights[0] + 2 * weights.slice(1).reduce((total, w) => total + w, 0);
const variance = (weights: number[]) =>
  2 * weights.reduce((total, w, distance) => total + w * distance * distance, 0);

describe("gaussianBlurKernel", () => {
  it("returns an identity kernel for radius 0", () => {
    expect(gaussianBlurKernel(0)).toEqual({ weights: [1], stride: 1, taps: 1 });
  });

  it("produces normalized symmetric weights", () => {
    const kernel = gaussianBlurKernel(6);
    const total = kernel.weights[0] + 2 * kernel.weights.slice(1).reduce((acc, w) => acc + w, 0);
    expect(total).toBeCloseTo(1, 6);
  });

  it("produces monotonically decreasing weights", () => {
    const kernel = gaussianBlurKernel(8);
    for (let i = 1; i < kernel.weights.length; i += 1) {
      expect(kernel.weights[i]).toBeLessThan(kernel.weights[i - 1]);
    }
  });

  it("never exceeds MAX_BLUR_TAPS, striding for very large blurs", () => {
    const kernel = gaussianBlurKernel(384);
    expect(kernel.taps).toBeLessThanOrEqual(MAX_BLUR_TAPS);
    expect(kernel.weights.length).toBe(kernel.taps);
    expect(kernel.stride).toBeGreaterThan(1);
  });

  it("matches the box-blur variance via boxMatchedSigma", () => {
    // box variance = r(r+1)/3
    expect(boxMatchedSigma(3) ** 2).toBeCloseTo(4, 6);
    expect(boxMatchedSigma(0)).toBe(0);
    expect(boxMatchedSigma(-5)).toBe(0);
  });
});

describe("linearBlurKernel", () => {
  it("is the identity for no blur", () => {
    for (const sigma of [0, -1, Number.NaN]) {
      const kernel = linearBlurKernel(sigma);
      expect(kernel.taps).toBe(1);
      expect(kernel.reach).toBe(0);
      expect(kernel.weights[0]).toBe(1);
      expect(kernel.offsets[0]).toBe(0);
    }
  });

  it("always fills arrays of the shader's uniform size, zero past the taps in use", () => {
    for (const sigma of [0, 0.8, 2.5, 7, 40]) {
      const kernel = linearBlurKernel(sigma);
      expect(kernel.offsets.length).toBe(MAX_BLUR_PAIRS + 1);
      expect(kernel.weights.length).toBe(MAX_BLUR_PAIRS + 1);
      for (let i = kernel.taps; i <= MAX_BLUR_PAIRS; i += 1) {
        expect(kernel.weights[i]).toBe(0);
        expect(kernel.offsets[i]).toBe(0);
      }
    }
  });

  it("is normalized", () => {
    for (const sigma of [0.3, 0.82, 1.41, 2.5, 3.16, 4.9, 7.2, 10.6]) {
      const kernel = linearBlurKernel(sigma);
      let total = kernel.weights[0];
      for (let i = 1; i < kernel.taps; i += 1) total += 2 * kernel.weights[i];
      expect(total).toBeCloseTo(1, 5);
    }
  });

  it("reaches 3 sigma, two texels per fetch", () => {
    expect(linearBlurKernel(0.82)).toMatchObject({ reach: 3, taps: 3 }); // texels 1-2, then 3 alone
    expect(linearBlurKernel(1.41)).toMatchObject({ reach: 5, taps: 4 });
    expect(linearBlurKernel(2.5)).toMatchObject({ reach: 8, taps: 5 });
    expect(linearBlurKernel(2.45)).toMatchObject({ reach: 8, taps: 5 });
    expect(linearBlurKernel(4.9)).toMatchObject({ reach: 15, taps: 9 });
    // Even a sliver of blur reads the neighbouring texel.
    expect(linearBlurKernel(0.1)).toMatchObject({ reach: 1, taps: 2 });
  });

  it("puts each fetch between the two texels it stands for, nearer the heavier one", () => {
    const kernel = linearBlurKernel(2.5);
    for (let i = 1; i < kernel.taps; i += 1) {
      const near = 2 * i - 1;
      expect(kernel.offsets[i]).toBeGreaterThan(near);
      expect(kernel.offsets[i]).toBeLessThan(near + 1);
      // A Gaussian falls with distance, so the nearer texel weighs more.
      expect(kernel.offsets[i] - near).toBeLessThan(0.5);
    }
  });

  it("leaves an unpaired last texel exactly on its centre", () => {
    const kernel = linearBlurKernel(0.82); // reach 3: pairs (1,2) and (3)
    expect(kernel.offsets[2]).toBe(3);
  });

  it("stands for exactly the whole-texel Gaussian the full-resolution kernel used", () => {
    // Radii whose full-resolution kernel is not strided.
    for (const radius of [1, 2, 3, 5, 7, 8, 10]) {
      const full = gaussianBlurKernel(radius);
      expect(full.stride).toBe(1);
      const expanded = expand(linearBlurKernel(boxMatchedSigma(radius)));
      expect(expanded.length).toBe(full.weights.length);
      full.weights.forEach((weight, index) => {
        expect(expanded[index]).toBeCloseTo(weight, 6);
      });
    }
  });

  it("carries the variance it was asked for (less the 3 sigma cut-off)", () => {
    for (const sigma of [1, 1.41, 2.45, 3.16, 4.9, 8, 10.6]) {
      const weights = expand(linearBlurKernel(sigma));
      expect(sum(weights)).toBeCloseTo(1, 5);
      const ratio = variance(weights) / (sigma * sigma);
      // Cutting a Gaussian at 3 sigma keeps about 97% of its variance.
      expect(ratio).toBeGreaterThan(0.93);
      expect(ratio).toBeLessThan(1.01);
    }
  });

  it("never needs more fetches than the shader has, cutting the tail instead", () => {
    const kernel = linearBlurKernel(100);
    expect(kernel.taps).toBe(MAX_BLUR_PAIRS + 1);
    expect(kernel.reach).toBe(MAX_BLUR_PAIRS * 2);
    expect(sum(expand(kernel))).toBeCloseTo(1, 5);
  });

  it("honours a smaller pair budget, and ignores a larger one", () => {
    expect(linearBlurKernel(10, 4)).toMatchObject({ taps: 5, reach: 8 });
    expect(linearBlurKernel(10, 0)).toMatchObject({ taps: 2, reach: 2 });
    expect(linearBlurKernel(100, 999).taps).toBe(MAX_BLUR_PAIRS + 1);
  });
});

describe("planBlur", () => {
  it("is a plain scene-sized copy without blur", () => {
    expect(planBlur(480, 240, 0)).toEqual({
      width: 480,
      height: 240,
      innerWidth: 480,
      innerHeight: 240,
      padX: 0,
      padY: 0,
      cellWidth: 1,
      cellHeight: 1,
      kernelX: null,
      kernelY: null,
    });
  });

  it("keeps small blurs at device resolution, unpadded", () => {
    // Radius 8 is a sigma of 4.9: a cell would be under two pixels.
    for (const radius of [1, 2, 5, 7, 8]) {
      const plan = planBlur(480, 240, radius);
      expect(plan).toMatchObject({ width: 480, height: 240, padX: 0, padY: 0, cellWidth: 1, cellHeight: 1 });
      expect(plan.kernelX).toBe(plan.kernelY);
      // ...with exactly the kernel of that sigma, in pixels.
      expect(plan.kernelX!.reach).toBe(Math.ceil(boxMatchedSigma(radius) * 3));
    }
  });

  it("starts downsampling once a cell is worth two pixels", () => {
    const below = planBlur(480, 240, 8); // sigma 4.90 -> cell 1.96
    const above = planBlur(480, 240, 9); // sigma 5.48 -> cell 2.19
    expect(below.cellWidth).toBe(1);
    expect(above.cellWidth).toBeGreaterThanOrEqual(2);
    expect(above.cellWidth).toBeLessThanOrEqual(boxMatchedSigma(9) / 2.5);
    expect(above.innerWidth).toBe(Math.ceil(480 / (boxMatchedSigma(9) / 2.5)));
  });

  it("sizes cells at sigma / 2.5, which keeps the kernel at four fetches a side", () => {
    for (const radius of [9, 10, 12, 14, 16]) {
      const sigma = boxMatchedSigma(radius);
      const plan = planBlur(1200, 800, radius);
      expect(plan.cellWidth).toBeLessThanOrEqual(sigma / 2.5 + 1e-9);
      expect(plan.cellWidth).toBeGreaterThan((sigma / 2.5) * 0.98);
      expect(plan.kernelX!.reach).toBe(8);
      expect(plan.kernelX!.taps).toBe(5);
    }
  });

  it("stops growing cells at four pixels and widens the kernel instead", () => {
    const plan = planBlur(1200, 800, 36); // sigma 21.1
    expect(plan.cellWidth).toBe(4);
    expect(plan.cellHeight).toBe(4);
    expect(plan.innerWidth).toBe(300);
    expect(plan.innerHeight).toBe(200);
    expect(plan.kernelX!.reach).toBe(Math.ceil((Math.sqrt(21.0713 ** 2 - 5) / 4) * 3));
    expect(plan.kernelX!.taps).toBeLessThanOrEqual(MAX_BLUR_PAIRS + 1);
  });

  it("lets cells grow past four pixels only when the kernel would not fit", () => {
    const sigma = boxMatchedSigma(384); // 222
    const plan = planBlur(2000, 1200, 384);
    expect(plan.cellWidth).toBeGreaterThan(4);
    expect(plan.cellWidth).toBeLessThanOrEqual((sigma * 3) / (MAX_BLUR_PAIRS * 2) + 1e-9);
    expect(plan.kernelX!.taps).toBe(MAX_BLUR_PAIRS + 1);
    expect(plan.kernelX!.reach).toBeLessThanOrEqual(MAX_BLUR_PAIRS * 2);
  });

  it("pads the grid as far as the kernel reaches, plus one cell", () => {
    for (const radius of [9, 16, 36, 96, 384]) {
      const plan = planBlur(700, 300, radius);
      expect(plan.padX).toBe(plan.kernelX!.reach + 1);
      expect(plan.padY).toBe(plan.kernelY!.reach + 1);
      expect(plan.width).toBe(plan.innerWidth + plan.padX * 2);
      expect(plan.height).toBe(plan.innerHeight + plan.padY * 2);
    }
  });

  it("covers the scene exactly, so each axis gets its own cell size", () => {
    const plan = planBlur(701, 333, 16); // sigma 9.52 -> cell 3.81
    expect(plan.innerWidth * plan.cellWidth).toBeCloseTo(701, 9);
    expect(plan.innerHeight * plan.cellHeight).toBeCloseTo(333, 9);
    expect(plan.cellWidth).not.toBe(plan.cellHeight);
    expect(plan.cellWidth).toBeLessThanOrEqual(boxMatchedSigma(16) / 2.5);
    expect(plan.cellHeight).toBeLessThanOrEqual(boxMatchedSigma(16) / 2.5);
  });

  it("keeps the total blur at sigma: Gaussian plus what the tent and the bilinear read add", () => {
    for (const radius of [9, 12, 16, 24, 36, 60]) {
      const sigma = boxMatchedSigma(radius);
      const plan = planBlur(1200, 800, radius);
      const cell = plan.cellWidth;
      const gaussian = variance(expand(plan.kernelX!)) * cell * cell;
      const total = gaussian + (cell * cell - 1) / 3;
      // The 3 sigma cut-off costs the Gaussian part ~3% of its variance.
      expect(total / (sigma * sigma)).toBeGreaterThan(0.95);
      expect(total / (sigma * sigma)).toBeLessThan(1.01);
    }
  });

  it("makes a large blur's texture a small fraction of the scene", () => {
    const plan = planBlur(1200, 800, 24); // a 12 px blur at 2x
    expect(plan.width * plan.height).toBeLessThan(1200 * 800 * 0.1);
  });

  it("handles scenes smaller than a cell", () => {
    const plan = planBlur(3, 1, 36);
    expect(plan.innerWidth).toBe(1);
    expect(plan.innerHeight).toBe(1);
    expect(plan.cellWidth).toBe(3);
    expect(plan.cellHeight).toBe(1);
    // A one-pixel-high axis is not downsampled, so its kernel is in pixels.
    expect(plan.kernelY!.reach).toBeGreaterThan(plan.kernelX!.reach);
    expect(plan.kernelY!.taps).toBeLessThanOrEqual(MAX_BLUR_PAIRS + 1);
  });

  it("holds its invariants across the whole range of sizes and blurs", () => {
    for (const [width, height] of [
      [1, 1],
      [7, 300],
      [63, 34],
      [480, 240],
      [1179, 2556],
      [4096, 4096],
    ]) {
      for (let radius = 0; radius <= 400; radius += radius < 40 ? 1 : 17) {
        const plan = planBlur(width, height, radius);
        const label = `${width}x${height} r${radius}`;
        expect(Number.isInteger(plan.width) && plan.width >= 1, label).toBe(true);
        expect(Number.isInteger(plan.height) && plan.height >= 1, label).toBe(true);
        expect(plan.cellWidth, label).toBeGreaterThanOrEqual(1);
        expect(plan.cellHeight, label).toBeGreaterThanOrEqual(1);
        expect(plan.innerWidth * plan.cellWidth, label).toBeCloseTo(width, 6);
        expect(plan.innerHeight * plan.cellHeight, label).toBeCloseTo(height, 6);
        // Never bigger than the scene plus its padding.
        expect(plan.innerWidth, label).toBeLessThanOrEqual(width);
        expect(plan.innerHeight, label).toBeLessThanOrEqual(height);
        if (radius === 0) {
          expect(plan.kernelX, label).toBeNull();
          continue;
        }
        for (const kernel of [plan.kernelX!, plan.kernelY!]) {
          expect(kernel.taps, label).toBeLessThanOrEqual(MAX_BLUR_PAIRS + 1);
          expect(kernel.taps, label).toBeGreaterThanOrEqual(2);
          expect(sum(expand(kernel)), label).toBeCloseTo(1, 5);
        }
      }
    }
  });
});

describe("downsampleTent", () => {
  const same = { width: 480, height: 240 };

  it("is plain bilinear filtering when the grid is the source", () => {
    expect(downsampleTent([1, 1], same, 480, 240)).toEqual({ reachX: 1, reachY: 1, pairsX: 1, pairsY: 1 });
  });

  it("is plain bilinear filtering when the source is magnified", () => {
    expect(downsampleTent([1, 1], { width: 100, height: 50 }, 480, 240)).toEqual({
      reachX: 1,
      reachY: 1,
      pairsX: 1,
      pairsY: 1,
    });
  });

  it("reaches one cell spacing, in source texels", () => {
    // 4-pixel cells over a source at device resolution.
    expect(downsampleTent([1, 1], same, 120, 60)).toEqual({ reachX: 4, reachY: 4, pairsX: 4, pairsY: 4 });
    // Fractional spacing rounds the pair count up.
    expect(downsampleTent([1, 1], same, 200, 100)).toMatchObject({ reachX: 2.4, pairsX: 3, pairsY: 3 });
  });

  it("widens for a source larger than the scene", () => {
    // A 1200-texel photo filling a 480-pixel scene at one cell per pixel.
    expect(downsampleTent([1, 1], { width: 1200, height: 600 }, 480, 240)).toMatchObject({
      reachX: 2.5,
      reachY: 2.5,
      pairsX: 3,
      pairsY: 3,
    });
  });

  it("counts only the part of the source the fit shows", () => {
    // Cover fit showing half the source's width.
    const tent = downsampleTent([0.5, 1], { width: 960, height: 240 }, 480, 240);
    expect(tent.reachX).toBe(1);
    expect(tent.reachY).toBe(1);
    // A mirrored fit is as wide as an upright one.
    expect(downsampleTent([-1, 1], same, 120, 60).reachX).toBe(4);
  });

  it("stops at the widest tent the shader has", () => {
    const tent = downsampleTent([1, 1], { width: 8000, height: 8000 }, 100, 100);
    expect(tent).toEqual({
      reachX: MAX_DOWNSAMPLE_PAIRS,
      reachY: MAX_DOWNSAMPLE_PAIRS,
      pairsX: MAX_DOWNSAMPLE_PAIRS,
      pairsY: MAX_DOWNSAMPLE_PAIRS,
    });
  });

  it("survives an empty source", () => {
    expect(downsampleTent([1, 1], { width: 0, height: 0 }, 10, 10)).toEqual({
      reachX: 1,
      reachY: 1,
      pairsX: 1,
      pairsY: 1,
    });
  });
});

describe("computeFitTransform", () => {
  it("fill stretches the whole source over the scene", () => {
    expect(computeFitTransform("fill", { width: 300, height: 100 }, 480, 240, 6)).toEqual({
      uvScale: [1, 1],
      uvOffset: [0, 0],
    });
  });

  it("cover scales to cover and centres, oversized by four times the bleed", () => {
    // 400x400 source into a 200x100 scene, no bleed: scale 0.5, draws 200x200.
    const fit = computeFitTransform("cover", { width: 400, height: 400 }, 200, 100, 0);
    expect(fit.uvScale[0]).toBeCloseTo(1, 9);
    expect(fit.uvScale[1]).toBeCloseTo(0.5, 9);
    expect(fit.uvOffset[0]).toBeCloseTo(0, 9);
    expect(fit.uvOffset[1]).toBeCloseTo(0.25, 9);
    // With a bleed of 5 the draw is 220 wide: the scene shows 200/220 of it.
    const bled = computeFitTransform("cover", { width: 400, height: 400 }, 200, 100, 5);
    expect(bled.uvScale[0]).toBeCloseTo(200 / 220, 9);
    expect(bled.uvOffset[0]).toBeCloseTo(10 / 220, 9);
  });

  it("falls back to fill for a source without a size (an image still loading)", () => {
    expect(computeFitTransform("cover", { width: 0, height: 0 }, 200, 100, 0)).toEqual({
      uvScale: [1, 1],
      uvOffset: [0, 0],
    });
  });
});

describe("blur shader sources", () => {
  const sources = { downsample: DOWNSAMPLE_FRAGMENT_SHADER_SOURCE, blur: BLUR_FRAGMENT_SHADER_SOURCE };

  it("target GLSL ES 3.00 (WebGL2)", () => {
    for (const source of Object.values(sources)) {
      expect(source.startsWith("#version 300 es")).toBe(true);
      expect(source).toContain("precision highp float;");
    }
  });

  it("size the kernel arrays and loops from the pair limits", () => {
    // The limits reach the shaders as #defines, so they cannot drift from
    // the kernels built in TypeScript.
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain(`#define MAX_BLUR_PAIRS ${MAX_BLUR_PAIRS}\n`);
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain("u_offsets[MAX_BLUR_PAIRS + 1]");
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain("u_weights[MAX_BLUR_PAIRS + 1]");
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain("i <= MAX_BLUR_PAIRS;");
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE).toContain(`#define MAX_DOWNSAMPLE_PAIRS ${MAX_DOWNSAMPLE_PAIRS}\n`);
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE).toContain("i < MAX_DOWNSAMPLE_PAIRS;");
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE).toContain("j < MAX_DOWNSAMPLE_PAIRS;");
  });

  it("never sample with implicit derivatives (every read is inside a loop or beside one)", () => {
    for (const source of Object.values(sources)) {
      expect(source).toContain("textureLod(");
      expect(source).not.toMatch(/\btexture\(/);
    }
  });

  it("take their position from the pixel centre, not an interpolated varying", () => {
    for (const source of Object.values(sources)) {
      expect(source).toContain("gl_FragCoord");
      expect(source).not.toContain("v_uv");
    }
  });

  it("declare every uniform the stage looks up, and look up every uniform they declare", () => {
    const stub = createStubGl();
    const looked = { downsample: new Set<string>(), blur: new Set<string>() };
    const programs = { downsample: { id: "downsample" }, blur: { id: "blur" } };
    (stub.gl as unknown as { getUniformLocation: (program: { id: string }, name: string) => unknown }).getUniformLocation =
      (program, name) => {
        looked[program.id as "downsample" | "blur"].add(name);
        return { name };
      };
    createBlurStage(stub.gl, programs as unknown as { downsample: WebGLProgram; blur: WebGLProgram });
    for (const key of ["downsample", "blur"] as const) {
      const declared = new Set(
        [...sources[key].matchAll(/^uniform\s+\S+\s+(\w+)/gm)].map((match) => match[1]),
      );
      expect([...looked[key]].sort()).toEqual([...declared].sort());
    }
  });

  it("the downsample takes a gamma, which the blur passes know nothing of", () => {
    expect(DOWNSAMPLE_FRAGMENT_SHADER_SOURCE).toContain("\nuniform float u_gamma;\n");
    expect(BLUR_FRAGMENT_SHADER_SOURCE).not.toContain("u_gamma");
    expect(BLUR_FRAGMENT_SHADER_SOURCE).not.toMatch(/\bpow\(/);
    // And the stage looks it up in the downsample program only.
    const stub = createStubGl();
    const asked: Array<[string, string]> = [];
    (
      stub.gl as unknown as { getUniformLocation: (program: { id: string }, name: string) => unknown }
    ).getUniformLocation = (program, name) => {
      asked.push([program.id, name]);
      return { name };
    };
    createBlurStage(stub.gl, {
      downsample: { id: "downsample" } as unknown as WebGLProgram,
      blur: { id: "blur" } as unknown as WebGLProgram,
    });
    expect(asked.filter(([, name]) => name === "u_gamma")).toEqual([["downsample", "u_gamma"]]);
  });

  it("the downsample raises each fetch to the gamma before weighing it, and only when the gamma is not 1", () => {
    const code = DOWNSAMPLE_FRAGMENT_SHADER_SOURCE.split("\n")
      .map((line) => line.replace(/\/\/.*$/, "").trim())
      .filter(Boolean);
    const fetch = code.indexOf("vec4 texel = textureLod(u_source, vec2(u, v), 0.0);");
    expect(fetch).toBeGreaterThan(-1);
    // The three lines of a fetch, in this order: read, raise, weigh.
    expect(code.slice(fetch, fetch + 3)).toEqual([
      "vec4 texel = textureLod(u_source, vec2(u, v), 0.0);",
      "if (u_gamma != 1.0) texel.rgb = pow(texel.rgb, vec3(u_gamma));",
      "acc += texel * (weightX * weightY);",
    ]);
    // One fetch in the whole shader, so every texel that is averaged went through it.
    expect(code.join("\n").match(/textureLod\(/g)).toHaveLength(1);
    // The colour only: alpha is averaged as it is. Nothing else in the shader is a power,
    // and the gamma is used nowhere else (the average itself is not raised back).
    expect(code.join("\n").match(/\bpow\(/g)).toHaveLength(1);
    expect(code.join("\n").match(/\bu_gamma\b/g)).toHaveLength(3);
    expect(code.join("\n")).not.toMatch(/texel\.(a|rgba|w)\b/);
  });
});

describe("blurredSceneMatches", () => {
  const scene = () => {
    const stub = createStubGl();
    const made = createBlurredScene(stub.gl);
    made.key = { sceneKey: "k", sceneWidth: 10, sceneHeight: 20, blurRadiusPx: 3 };
    return made;
  };

  it("matches only the exact content", () => {
    const key = { sceneKey: "k", sceneWidth: 10, sceneHeight: 20, blurRadiusPx: 3 };
    expect(blurredSceneMatches(scene(), key)).toBe(true);
    expect(blurredSceneMatches(scene(), { ...key, sceneKey: "other" })).toBe(false);
    expect(blurredSceneMatches(scene(), { ...key, sceneWidth: 11 })).toBe(false);
    expect(blurredSceneMatches(scene(), { ...key, sceneHeight: 21 })).toBe(false);
    expect(blurredSceneMatches(scene(), { ...key, blurRadiusPx: 4 })).toBe(false);
  });

  it("never matches an unkeyed scene, and a fresh scene matches nothing", () => {
    const fresh = createBlurredScene(createStubGl().gl);
    expect(blurredSceneMatches(fresh, fresh.key)).toBe(false);
    const keyless = scene();
    keyless.key.sceneKey = null;
    expect(blurredSceneMatches(keyless, { ...keyless.key })).toBe(false);
  });

  it("takes a key without a gamma as averaged in plain colour: gamma 1", () => {
    const key = { sceneKey: "k", sceneWidth: 10, sceneHeight: 20, blurRadiusPx: 3 };
    // The scene has none either.
    expect(blurredSceneMatches(scene(), { ...key, gamma: 1 })).toBe(true);
    expect(blurredSceneMatches(scene(), { ...key, gamma: undefined })).toBe(true);
    const plain = scene();
    plain.key = { ...key, gamma: 1 };
    expect(blurredSceneMatches(plain, key)).toBe(true);
    expect(blurredSceneMatches(plain, { ...key, gamma: 1 })).toBe(true);
  });

  it("does not match a scene averaged in another gamma", () => {
    const key = { sceneKey: "k", sceneWidth: 10, sceneHeight: 20, blurRadiusPx: 3 };
    // A plain scene is not a frosted one...
    expect(blurredSceneMatches(scene(), { ...key, gamma: 1.4 })).toBe(false);
    expect(blurredSceneMatches(scene(), { ...key, gamma: 0.8 })).toBe(false);
    // ...nor a frosted one a plain one, or one frosted in another gamma.
    const frosted = scene();
    frosted.key = { ...key, gamma: 1.4 };
    expect(blurredSceneMatches(frosted, key)).toBe(false);
    expect(blurredSceneMatches(frosted, { ...key, gamma: 1 })).toBe(false);
    expect(blurredSceneMatches(frosted, { ...key, gamma: 0.8 })).toBe(false);
    expect(blurredSceneMatches(frosted, { ...key, gamma: 1.4 })).toBe(true);
    // The gamma is one more thing to match, not the only one.
    expect(blurredSceneMatches(frosted, { ...key, gamma: 1.4, blurRadiusPx: 4 })).toBe(false);
    expect(blurredSceneMatches(frosted, { ...key, gamma: 1.4, sceneKey: "other" })).toBe(false);
    frosted.key = { ...key, gamma: 1.4, sceneKey: null };
    expect(blurredSceneMatches(frosted, { ...key, gamma: 1.4, sceneKey: null })).toBe(false);
  });
});

describe("prepareBlurredScene", () => {
  function setup() {
    const stub = createStubGl();
    const stage = createBlurStage(stub.gl, {
      downsample: { id: "downsample" } as unknown as WebGLProgram,
      blur: { id: "blur" } as unknown as WebGLProgram,
    });
    const vao = {} as WebGLVertexArrayObject;
    const prepare = (
      target: ReturnType<typeof createBlurredScene>,
      options: {
        width: number;
        height: number;
        blur: number;
        pixelRatio?: number;
        source?: [number, number];
        fit?: "cover" | "fill";
        /** The power the scene is averaged in; left out, the call is made without one. */
        gamma?: number;
      },
    ) => {
      const pixelRatio = options.pixelRatio ?? 1;
      const scene = document.createElement("canvas");
      scene.width = options.source?.[0] ?? Math.round(options.width * pixelRatio);
      scene.height = options.source?.[1] ?? Math.round(options.height * pixelRatio);
      const lens = normalizeLensParams({ width: 20, height: 20, radius: 4, mapSize: 16, blur: options.blur });
      const input: WebglGlassDrawInput = {
        scene,
        map: { width: 4, height: 4, rgba: new Uint8ClampedArray(64) },
        lens,
        geometry: { left: 0, top: 0, width: 20, height: 20, radius: 4 },
        sceneWidth: options.width,
        sceneHeight: options.height,
        fit: options.fit,
        pixelRatio,
      };
      const sceneW = Math.round(options.width * pixelRatio);
      const sceneH = Math.round(options.height * pixelRatio);
      const radius = Math.round(options.blur * pixelRatio);
      if (options.gamma === undefined) {
        prepareBlurredScene(stub.gl, stage, vao, target, input, sceneW, sceneH, radius, pixelRatio);
      } else {
        prepareBlurredScene(
          stub.gl,
          stage,
          vao,
          target,
          input,
          sceneW,
          sceneH,
          radius,
          pixelRatio,
          options.gamma,
        );
      }
      return { plan: planBlur(sceneW, sceneH, radius), scene };
    };
    return { ...stub, stage, prepare, uniform: (name: string) => lastUniform(stub.uniformCalls, name) };
  }

  it("without blur: uploads, and copies in one pass straight into the target", () => {
    const { gl, prepare, drawTargets, texImages, stage, uniform } = setup();
    const target = createBlurredScene(gl);
    const { scene } = prepare(target, { width: 64, height: 48, blur: 0 });

    expect(sceneUploads(texImages).map((args) => args[5])).toEqual([scene]);
    expect(drawTargets).toEqual([target.fbo]);
    expect(target).toMatchObject({ width: 64, height: 48, uvScale: [1, 1], uvOffset: [0, 0] });
    // The scratch buffer is not needed, so it is not allocated.
    expect(stage.scratchWidth).toBe(0);
    expect(textureAllocations(texImages).map((args) => [args[3], args[4]])).toEqual([[64, 48]]);
    // One cell per pixel, one bilinear read per cell. Nothing reads past the
    // scene at device resolution, so there is no clamp.
    expect(uniform("u_cells")).toEqual([64, 48]);
    expect(uniform("u_pad")).toEqual([0, 0]);
    expect(uniform("u_reach")).toEqual([1, 1]);
    expect(uniform("u_pairs")).toEqual([1, 1]);
    expect(uniform("u_sourceSize")).toEqual([64, 48]);
    expect(uniform("u_borderMin")).toEqual([-1e9, -1e9]);
    expect(uniform("u_borderMax")).toEqual([1e9, 1e9]);
  });

  it("small blur: downsample into the target, across into the scratch, down into the target", () => {
    const { gl, prepare, drawTargets, stage, uniform, uniformCalls } = setup();
    const target = createBlurredScene(gl);
    const { plan } = prepare(target, { width: 64, height: 48, blur: 2 });

    expect(drawTargets).toEqual([target.fbo, stage.scratchFbo, target.fbo]);
    expect(target).toMatchObject({ width: 64, height: 48, uvScale: [1, 1], uvOffset: [0, 0] });
    // The scratch buffer comes in powers of two.
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([64, 64]);
    expect(uniform("u_taps")).toEqual([plan.kernelY!.taps]);
    expect(uniform("u_weights")![0]).toEqual(plan.kernelY!.weights);
    expect(uniform("u_offsets")![0]).toEqual(plan.kernelY!.offsets);
    // Horizontal first, then vertical, each one texel of its source per step.
    const directions = uniformCalls.filter((call) => call.name === "u_direction").map((call) => call.values);
    expect(directions).toEqual([
      [1 / 64, 0],
      [0, 1 / 64],
    ]);
  });

  it("large blur: the target is the padded cell grid, and says where the scene sits in it", () => {
    const { gl, prepare, drawTargets, stage, uniform } = setup();
    const target = createBlurredScene(gl);
    const { plan } = prepare(target, { width: 240, height: 120, blur: 12, pixelRatio: 2 });

    expect(plan.cellWidth).toBeGreaterThan(1);
    expect(drawTargets).toEqual([target.fbo, stage.scratchFbo, target.fbo]);
    expect([target.width, target.height]).toEqual([plan.width, plan.height]);
    expect(target.width).toBeLessThan(480 / 2);
    expect(target.uvScale).toEqual([plan.innerWidth / plan.width, plan.innerHeight / plan.height]);
    expect(target.uvOffset).toEqual([plan.padX / plan.width, plan.padY / plan.height]);
    // Scene uv 0..1 lands exactly on the inner cells.
    expect(target.uvOffset[0] + target.uvScale[0]).toBeCloseTo(1 - plan.padX / plan.width, 12);
    expect(uniform("u_cells")).toEqual([plan.innerWidth, plan.innerHeight]);
    expect(uniform("u_pad")).toEqual([plan.padX, plan.padY]);
    expect(uniform("u_reach")).toEqual([plan.cellWidth, plan.cellHeight]);
    expect(uniform("u_pairs")).toEqual([Math.ceil(plan.cellWidth), Math.ceil(plan.cellHeight)]);
    // Reads past the scene land on its outermost device pixels.
    expect(uniform("u_borderMin")).toEqual([0.5, 0.5]);
    expect(uniform("u_borderMax")).toEqual([479.5, 239.5]);
  });

  it("clamps each blur pass to the part of its source the scene occupies", () => {
    const { gl, prepare, stage, uniformCalls } = setup();
    // A big scene first, so the scratch buffer is larger than the next scene.
    prepare(createBlurredScene(gl), { width: 300, height: 200, blur: 2 });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([512, 256]);
    uniformCalls.length = 0;
    prepare(createBlurredScene(gl), { width: 64, height: 48, blur: 2 });

    const values = (name: string) =>
      uniformCalls.filter((call) => call.name === name).map((call) => call.values as number[]);
    const expectPairs = (name: string, expected: number[][]) => {
      const actual = values(name);
      expect(actual.length, name).toBe(expected.length);
      expected.forEach((pair, pass) => {
        expect(actual[pass][0], `${name} pass ${pass} x`).toBeCloseTo(pair[0], 12);
        expect(actual[pass][1], `${name} pass ${pass} y`).toBeCloseTo(pair[1], 12);
      });
    };
    // Horizontal pass reads the 64x48 target; vertical reads the 512x256 scratch.
    expectPairs("u_texel", [
      [1 / 64, 1 / 48],
      [1 / 512, 1 / 256],
    ]);
    expectPairs("u_uvMin", [
      [0.5 / 64, 0.5 / 48],
      [0.5 / 512, 0.5 / 256],
    ]);
    // Never past the scene's last texel, wherever the texture ends.
    expectPairs("u_uvMax", [
      [63.5 / 64, 47.5 / 48],
      [63.5 / 512, 47.5 / 256],
    ]);
    expectPairs("u_direction", [
      [1 / 64, 0],
      [0, 1 / 256],
    ]);
  });

  it("grows the scratch buffer per axis, in powers of two, and never shrinks it", () => {
    const { gl, prepare, stage, texImages } = setup();
    prepare(createBlurredScene(gl), { width: 200, height: 40, blur: 2 });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([256, 64]);
    prepare(createBlurredScene(gl), { width: 50, height: 120, blur: 2 });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([256, 128]);
    const before = texImages.length;
    // Anything that fits is drawn without touching the scratch allocation.
    const small = createBlurredScene(gl);
    prepare(small, { width: 30, height: 30, blur: 2 });
    prepare(small, { width: 30, height: 30, blur: 2 });
    prepare(createBlurredScene(gl), { width: 256, height: 128, blur: 2 });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([256, 128]);
    // Since `before`: 3 uploads, and the allocations of 2 new targets (the
    // re-prepared one kept its size) — none for the scratch buffer.
    expect(sceneUploads(texImages.slice(before)).length).toBe(3);
    expect(textureAllocations(texImages.slice(before)).map((args) => [args[3], args[4]])).toEqual([
      [30, 30],
      [256, 128],
    ]);
    // One pixel more than fits doubles that side.
    prepare(createBlurredScene(gl), { width: 257, height: 10, blur: 2 });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([512, 128]);
  });

  it("sizes the scratch buffer so texel coordinates are exact", () => {
    const { gl, prepare, stage } = setup();
    for (const [width, height] of [
      [1, 1],
      [63, 34],
      [300, 200],
      [1179, 700],
    ]) {
      prepare(createBlurredScene(gl), { width, height, blur: 2 });
      for (const side of [stage.scratchWidth, stage.scratchHeight]) {
        expect(Number.isInteger(Math.log2(side)), `${side}`).toBe(true);
      }
      expect(stage.scratchWidth).toBeGreaterThanOrEqual(width);
      expect(stage.scratchHeight).toBeGreaterThanOrEqual(height);
      // Never more than double what is needed.
      expect(stage.scratchWidth).toBeLessThan(Math.max(2, 1179 * 2));
    }
  });

  it("reallocates a target only when its grid changes", () => {
    const { gl, prepare, texImages } = setup();
    const target = createBlurredScene(gl);
    prepare(target, { width: 64, height: 48, blur: 2 });
    const before = textureAllocations(texImages).length;
    prepare(target, { width: 64, height: 48, blur: 2 });
    prepare(target, { width: 64, height: 48, blur: 3 }); // same full-resolution grid
    expect(textureAllocations(texImages).length).toBe(before);
    prepare(target, { width: 64, height: 48, blur: 12 }); // now a cell grid
    expect(textureAllocations(texImages).length).toBe(before + 1);
    expect(target.width).not.toBe(64);
    prepare(target, { width: 64, height: 48, blur: 0 }); // and back
    expect([target.width, target.height]).toEqual([64, 48]);
    expect(target.uvScale).toEqual([1, 1]);
    expect(target.uvOffset).toEqual([0, 0]);
  });

  it("widens the tent for a source larger than the scene", () => {
    const { gl, prepare, uniform, drawTargets } = setup();
    const target = createBlurredScene(gl);
    prepare(target, { width: 100, height: 50, blur: 0, source: [400, 200] });
    expect(drawTargets).toEqual([target.fbo]);
    expect(uniform("u_sourceSize")).toEqual([400, 200]);
    expect(uniform("u_reach")).toEqual([4, 4]);
    expect(uniform("u_pairs")).toEqual([4, 4]);
    // Still unclamped: an edge pixel averages the source around itself.
    expect(uniform("u_borderMin")).toEqual([-1e9, -1e9]);
  });

  it("applies a cover fit to the downsample", () => {
    const { gl, prepare, uniform } = setup();
    // 400x400 source covering a 200x100 scene: the middle half of its height.
    prepare(createBlurredScene(gl), { width: 200, height: 100, blur: 0, source: [400, 400], fit: "cover" });
    const scale = uniform("u_uvScale") as number[];
    const offset = uniform("u_uvOffset") as number[];
    expect(scale[0]).toBeCloseTo(1, 9);
    expect(scale[1]).toBeCloseTo(0.5, 9);
    expect(offset[1]).toBeCloseTo(0.25, 9);
  });

  it("clamps a padded grid to the scene's outermost pixels, in source texels", () => {
    const { gl, prepare, uniform, drawTargets, stage } = setup();
    const target = createBlurredScene(gl);
    // A source at half the scene's resolution, cover-fitted, heavily blurred.
    prepare(target, { width: 200, height: 100, blur: 12, source: [100, 100], fit: "cover" });
    // Still one downsample pass: a coarser source needs no resampling first.
    expect(drawTargets).toEqual([target.fbo, stage.scratchFbo, target.fbo]);
    const min = uniform("u_borderMin") as number[];
    const max = uniform("u_borderMax") as number[];
    const scale = uniform("u_uvScale") as number[];
    const offset = uniform("u_uvOffset") as number[];
    // Centre of scene pixel 0 and of the last one, mapped into the source.
    expect(min[0]).toBeCloseTo(((0.5 / 200) * scale[0] + offset[0]) * 100, 9);
    expect(min[1]).toBeCloseTo(((0.5 / 100) * scale[1] + offset[1]) * 100, 9);
    expect(max[0]).toBeCloseTo(((199.5 / 200) * scale[0] + offset[0]) * 100, 9);
    expect(max[1]).toBeCloseTo(((99.5 / 100) * scale[1] + offset[1]) * 100, 9);
    expect(min[0]).toBeGreaterThan(0);
    expect(max[0]).toBeLessThan(100);
  });

  it("a finer source under a heavy blur is resampled to scene resolution first", () => {
    const { gl, prepare, drawTargets, stage, uniformCalls } = setup();
    const target = createBlurredScene(gl);
    const { plan } = prepare(target, { width: 100, height: 50, blur: 12, source: [400, 200] });
    expect(plan.padX).toBeGreaterThan(0);

    // source -> scratch (scene resolution) -> target grid -> scratch -> target.
    expect(drawTargets).toEqual([stage.scratchFbo, target.fbo, stage.scratchFbo, target.fbo]);
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([128, 64]);

    const values = (name: string) => uniformCalls.filter((call) => call.name === name).map((call) => call.values);
    // First: the photo's 4 texels per pixel, unclamped, one cell per scene pixel.
    // Second: the scene in the scratch buffer's corner into the padded grid,
    // clamped to the scene's own outermost pixels.
    expect(values("u_sourceSize")).toEqual([
      [400, 200],
      [128, 64],
    ]);
    expect(values("u_cells")).toEqual([
      [100, 50],
      [plan.innerWidth, plan.innerHeight],
    ]);
    expect(values("u_pad")).toEqual([
      [0, 0],
      [plan.padX, plan.padY],
    ]);
    expect(values("u_reach")).toEqual([
      [4, 4],
      [plan.cellWidth, plan.cellHeight],
    ]);
    expect(values("u_borderMin")).toEqual([
      [-1e9, -1e9],
      [0.5, 0.5],
    ]);
    expect(values("u_borderMax")).toEqual([
      [1e9, 1e9],
      [99.5, 49.5],
    ]);
    // The scene is the 100 x 50 corner of the 128 x 64 scratch buffer.
    expect(values("u_uvScale")[1]).toEqual([100 / 128, 50 / 64]);
  });

  it("the resample reads only the scene's corner of a larger scratch buffer", () => {
    const { gl, prepare, stage, uniformCalls } = setup();
    prepare(createBlurredScene(gl), { width: 300, height: 200, blur: 2 });
    uniformCalls.length = 0;
    prepare(createBlurredScene(gl), { width: 100, height: 50, blur: 12, source: [400, 200] });
    expect([stage.scratchWidth, stage.scratchHeight]).toEqual([512, 256]);
    const values = (name: string) => uniformCalls.filter((call) => call.name === name).map((call) => call.values as number[]);
    // Scene uv 0..1 spans 100/512 by 50/256 of the scratch texture...
    expect(values("u_uvScale")[1]).toEqual([100 / 512, 50 / 256]);
    expect(values("u_sourceSize")[1]).toEqual([512, 256]);
    // ...and reads stop at the scene's last pixel, not the texture's.
    expect(values("u_borderMax")[1]).toEqual([99.5, 49.5]);
  });

  it("does not resample a source that is only marginally finer than the scene", () => {
    const { gl, prepare, drawTargets, stage } = setup();
    const target = createBlurredScene(gl);
    // 1.2 texels per pixel: rounding differences, not a photo.
    prepare(target, { width: 100, height: 50, blur: 12, source: [120, 60] });
    expect(drawTargets).toEqual([target.fbo, stage.scratchFbo, target.fbo]);
  });

  it("does not resample at device resolution, however fine the source", () => {
    const { gl, prepare, drawTargets, stage } = setup();
    const target = createBlurredScene(gl);
    prepare(target, { width: 100, height: 50, blur: 2, source: [800, 400] });
    expect(drawTargets).toEqual([target.fbo, stage.scratchFbo, target.fbo]);
  });

  it("does not touch the target's key", () => {
    const { gl, prepare } = setup();
    const target = createBlurredScene(gl);
    const key = target.key;
    prepare(target, { width: 64, height: 48, blur: 2 });
    expect(target.key).toBe(key);
    prepare(target, { width: 64, height: 48, blur: 2, gamma: 1.4 });
    expect(target.key).toBe(key);
    expect("gamma" in target.key).toBe(false);
  });

  describe("the gamma the scene is averaged in", () => {
    /** The gamma each downsample pass was given, in order. */
    const gammas = (uniformCalls: ReadonlyArray<{ name: string; values: unknown[] }>) =>
      uniformCalls.filter((call) => call.name === "u_gamma").map((call) => call.values);

    it.each([
      ["no blur", { width: 64, height: 48, blur: 0 }, 1],
      ["a small blur, at device resolution", { width: 64, height: 48, blur: 2 }, 3],
      ["a large blur, on a cell grid", { width: 240, height: 120, blur: 12, pixelRatio: 2 }, 3],
      ["a coarser source under a heavy blur", { width: 200, height: 100, blur: 12, source: [100, 100] }, 3],
    ] as const)("is 1 unless one is given: %s", (_name, options, passes) => {
      const { gl, prepare, uniformCalls, drawTargets, calls } = setup();
      prepare(createBlurredScene(gl), {
        ...options,
        source: "source" in options ? [...options.source] : undefined,
      });
      expect(drawTargets).toHaveLength(passes);
      // One downsample pass, told to average plain colour.
      expect(gammas(uniformCalls)).toEqual([[1]]);
      expect(calls.filter((call) => call === "uniform1f")).toHaveLength(1);
    });

    it.each([
      ["no blur", { width: 64, height: 48, blur: 0 }],
      ["a small blur, at device resolution", { width: 64, height: 48, blur: 2 }],
      ["a large blur, on a cell grid", { width: 240, height: 120, blur: 12, pixelRatio: 2 }],
      ["a finer source at device resolution", { width: 100, height: 50, blur: 2, source: [800, 400] }],
      [
        "a marginally finer source under a heavy blur",
        { width: 100, height: 50, blur: 12, source: [120, 60] },
      ],
    ] as const)("goes to the one pass that reads the source: %s", (_name, options) => {
      const { gl, prepare, uniformCalls } = setup();
      prepare(createBlurredScene(gl), {
        ...options,
        source: "source" in options ? [...options.source] : undefined,
        gamma: 1.4,
      });
      expect(gammas(uniformCalls)).toEqual([[1.4]]);
    });

    it("is sent as it is given, above 1 or below, and again for every scene", () => {
      const { gl, prepare, uniformCalls } = setup();
      const target = createBlurredScene(gl);
      prepare(target, { width: 64, height: 48, blur: 2, gamma: 0.8 });
      prepare(target, { width: 64, height: 48, blur: 2, gamma: 0.8 });
      prepare(target, { width: 64, height: 48, blur: 2, gamma: 2.5 });
      // Nothing is remembered: the next scene without one is plain again.
      prepare(target, { width: 64, height: 48, blur: 2 });
      prepare(target, { width: 64, height: 48, blur: 2, gamma: 1 });
      expect(gammas(uniformCalls)).toEqual([[0.8], [0.8], [2.5], [1], [1]]);
    });

    it("of a finer source resampled first goes to the first pass only: the second reads what is already raised", () => {
      const { gl, prepare, drawTargets, stage, uniformCalls } = setup();
      const target = createBlurredScene(gl);
      prepare(target, { width: 100, height: 50, blur: 12, source: [400, 200], gamma: 1.4 });
      // source -> scratch (scene resolution) -> target grid -> scratch -> target.
      expect(drawTargets).toEqual([stage.scratchFbo, target.fbo, stage.scratchFbo, target.fbo]);
      expect(gammas(uniformCalls)).toEqual([[1.4], [1]]);
      // Each is sent with its own pass: after that pass's other uniforms, before the next's.
      const order = uniformCalls
        .map((call) => call.name)
        .filter((name) => name === "u_gamma" || name === "u_cells");
      expect(order).toEqual(["u_cells", "u_gamma", "u_cells", "u_gamma"]);

      // Without a gamma both passes average plain colour.
      uniformCalls.length = 0;
      prepare(target, { width: 100, height: 50, blur: 12, source: [400, 200] });
      expect(gammas(uniformCalls)).toEqual([[1], [1]]);
    });

    it("changes nothing else about how the scene is prepared", () => {
      const plain = setup();
      const frosted = setup();
      for (const options of [
        { width: 64, height: 48, blur: 0 },
        { width: 64, height: 48, blur: 2 },
        { width: 240, height: 120, blur: 12, pixelRatio: 2 },
        { width: 100, height: 50, blur: 12, source: [400, 200] as [number, number] },
      ]) {
        const a = createBlurredScene(plain.gl);
        const b = createBlurredScene(frosted.gl);
        plain.prepare(a, options);
        frosted.prepare(b, { ...options, gamma: 1.4 });
        expect([b.width, b.height, b.uvScale, b.uvOffset]).toEqual([
          a.width,
          a.height,
          a.uvScale,
          a.uvOffset,
        ]);
      }
      const others = (calls: ReadonlyArray<{ name: string; values: unknown[] }>) =>
        calls.filter((call) => call.name !== "u_gamma").map((call) => [call.name, call.values]);
      expect(others(frosted.uniformCalls)).toEqual(others(plain.uniformCalls));
      expect(frosted.calls).toEqual(plain.calls);
      expect(frosted.drawTargets).toHaveLength(plain.drawTargets.length);
    });
  });

  it("releases what it created", () => {
    const { gl, stage, textures, calls } = setup();
    const scene = createBlurredScene(gl);
    deleteBlurredScene(gl, scene);
    deleteBlurStage(gl, stage);
    expect(textures.deleted.length).toBe(textures.created.length);
    expect(calls.filter((call) => call === "deleteProgram").length).toBe(2);
    expect(calls.filter((call) => call === "deleteFramebuffer").length).toBe(2);
  });
});
