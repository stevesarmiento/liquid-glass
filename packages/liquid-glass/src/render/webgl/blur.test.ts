import { describe, expect, it } from "vitest";

import {
  BLUR_FRAGMENT_SHADER_SOURCE,
  MAX_BLUR_TAPS,
  boxMatchedSigma,
  gaussianBlurKernel,
} from "./blur";

describe("gaussianBlurKernel", () => {
  it("returns an identity kernel for radius 0", () => {
    expect(gaussianBlurKernel(0)).toEqual({ weights: [1], stride: 1, taps: 1 });
  });

  it("produces normalized symmetric weights", () => {
    const kernel = gaussianBlurKernel(6);
    const total = kernel.weights[0] + 2 * kernel.weights.slice(1).reduce((sum, w) => sum + w, 0);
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
  });
});

describe("blur shader source", () => {
  it("declares the blur kernel array sized to MAX_BLUR_TAPS", () => {
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain(`u_kernel[${MAX_BLUR_TAPS}]`);
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain("u_direction");
    expect(BLUR_FRAGMENT_SHADER_SOURCE).toContain("u_taps");
  });

  it("targets GLSL ES 3.00 (WebGL2)", () => {
    expect(BLUR_FRAGMENT_SHADER_SOURCE.startsWith("#version 300 es")).toBe(true);
  });
});
