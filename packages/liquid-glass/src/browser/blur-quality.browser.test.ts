import { describe, expect, it } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { NEUTRAL_DISPLACEMENT_MAP } from "../render/contract";
import { boxMatchedSigma, planBlur } from "../render/webgl/blur";
import type { WebglGlassDrawInput } from "../render/webgl/renderer";
import { glassSurfaceLook, surfaceBlurRadiusPx, surfaceFrostGamma } from "../surface/look";
import {
  BLUR_PROBE_RATIOS,
  BLUR_PROBE_SIZES,
  makeBlurProbeInput,
  makeScene,
  makeSolidScene,
} from "./fixtures";
import {
  blurError,
  idealFit,
  idealGaussianBlur,
  targetSigma,
  type BlurError,
  type FloatGrid,
} from "./ideal-blur";
import { createGlassCompositor } from "../render/compositor";
import { diffPixels, pixelAt, readCanvas, type PixelGrid } from "./pixels";
import { renderReference } from "./reference";

/**
 * The blur stage downsamples and takes shortcuts; these tests hold it to the
 * blur it stands in for: an exact Gaussian of the same sigma computed on the
 * CPU in floating point, edges repeated. The scene is deliberately harsh
 * (hard 4 px stripes, 3 px lines, saturated discs), where a cheap
 * downsample shows up as moiré and a wrong edge rule as a bright or dark rim.
 *
 * Errors are in 8-bit levels over RGB, across the WHOLE image, edges
 * included. The floor is about 0.25 mean / 1 max: the output is 8-bit and
 * the blur runs through two 8-bit intermediate buffers.
 */

/** Everything is held to this, whatever the blur and pixel ratio. */
const MAX_MEAN_ERROR = 0.5;
const MAX_PEAK_ERROR = 3;

function probeError(input: WebglGlassDrawInput, blur: number, pixelRatio: number): BlurError {
  const ideal = idealGaussianBlur(readCanvas(input.scene as HTMLCanvasElement), targetSigma(blur, pixelRatio));
  return blurError(ideal, renderReference(input));
}

function expectClose(error: BlurError, label: string, mean = MAX_MEAN_ERROR, peak = MAX_PEAK_ERROR): void {
  expect(error.mean, `${label}: mean error ${error.mean.toFixed(3)} (max ${error.max.toFixed(1)})`).toBeLessThanOrEqual(mean);
  expect(error.max, `${label}: peak error ${error.max.toFixed(1)} (mean ${error.mean.toFixed(3)})`).toBeLessThanOrEqual(peak);
}

describe("blur quality — against an exact Gaussian", () => {
  for (const pixelRatio of BLUR_PROBE_RATIOS) {
    for (const blur of BLUR_PROBE_SIZES) {
      it(`blur ${blur} at ${pixelRatio}x`, () => {
        const input = makeBlurProbeInput({ blur, pixelRatio });
        expectClose(probeError(input, blur, pixelRatio), `blur ${blur} @${pixelRatio}x`);
      });
    }
  }

  it("no blur is an exact copy of the scene", () => {
    for (const pixelRatio of BLUR_PROBE_RATIOS) {
      const input = makeBlurProbeInput({ blur: 0, pixelRatio });
      const error = probeError(input, 0, pixelRatio);
      expect(error.max, `@${pixelRatio}x`).toBe(0);
    }
  });

  it("every blur between the sizes above, in small steps (no bad spot at a threshold)", () => {
    // Crosses the full-resolution -> cell-grid switch (sigma 5) and the
    // point where cells stop growing (sigma 10) at 2x.
    const worst = { mean: 0, max: 0, at: 0 };
    for (let blur = 0.5; blur <= 16; blur += 0.5) {
      const input = makeBlurProbeInput({ blur, pixelRatio: 2, sceneWidth: 160, sceneHeight: 80, seed: 2 });
      const error = probeError(input, blur, 2);
      if (error.mean > worst.mean) Object.assign(worst, { mean: error.mean, at: blur });
      worst.max = Math.max(worst.max, error.max);
      expectClose(error, `blur ${blur}`);
    }
    expect(worst.mean).toBeGreaterThan(0); // the loop really measured something
  });

  it("other scenes and awkward sizes", () => {
    const cases: Array<[string, Parameters<typeof makeBlurProbeInput>[0]]> = [
      ["another scene", { blur: 12, pixelRatio: 2, seed: 7 }],
      ["odd size, cells differ per axis", { blur: 12, pixelRatio: 2, sceneWidth: 237, sceneHeight: 113, seed: 3 }],
      ["fractional device size", { blur: 8, pixelRatio: 1.5, sceneWidth: 201, sceneHeight: 77, seed: 4 }],
      ["scene smaller than the blur", { blur: 12, pixelRatio: 2, sceneWidth: 20, sceneHeight: 12, seed: 5 }],
      ["one cell high", { blur: 6, pixelRatio: 1, sceneWidth: 200, sceneHeight: 2, seed: 6 }],
      ["tall and narrow", { blur: 4, pixelRatio: 3, sceneWidth: 24, sceneHeight: 180, seed: 8 }],
      ["large panel", { blur: 12, pixelRatio: 2, sceneWidth: 520, sceneHeight: 360, seed: 9 }],
    ];
    for (const [label, options] of cases) {
      const input = makeBlurProbeInput(options);
      expectClose(probeError(input, options.blur, options.pixelRatio ?? 1), label);
    }
  });

  it("a very large blur (cells past four pixels) stays accurate", () => {
    // Sigma ~74 device pixels: beyond what 4-pixel cells and 16 fetches a side reach.
    const input = makeBlurProbeInput({ blur: 64, pixelRatio: 2, sceneWidth: 300, sceneHeight: 200, seed: 1 });
    expectClose(probeError(input, 64, 2), "blur 64 @2x", 0.6, 3);
  });
});

describe("blur — flat colour and brightness", () => {
  it("a flat colour stays exactly that colour at every blur", () => {
    const colour: [number, number, number] = [37, 142, 211];
    for (const pixelRatio of [1, 2, 3]) {
      for (const blur of [0, 0.5, 2.4, 6, 12, 32, 128]) {
        const scene = makeSolidScene(120 * pixelRatio, 60 * pixelRatio, `rgb(${colour.join(",")})`);
        const output = renderReference(makeBlurProbeInput({ blur, pixelRatio, sceneWidth: 120, sceneHeight: 60, scene }));
        let worst = 0;
        for (let i = 0; i < output.data.length; i += 4) {
          for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(output.data[i + c] - colour[c]));
        }
        // Weights that did not sum to one would tint or dim the whole image.
        expect(worst, `blur ${blur} @${pixelRatio}x`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("keeps the scene's overall brightness", () => {
    for (const blur of [2.4, 12, 32]) {
      const input = makeBlurProbeInput({ blur, pixelRatio: 2 });
      const scene = readCanvas(input.scene as HTMLCanvasElement);
      const ideal = idealGaussianBlur(scene, targetSigma(blur, 2));
      const output = renderReference(input);
      let expected = 0;
      let actual = 0;
      for (let i = 0; i < ideal.length; i += 4) {
        expected += ideal[i] + ideal[i + 1] + ideal[i + 2];
        actual += output.data[i] + output.data[i + 1] + output.data[i + 2];
      }
      expect(actual / expected, `blur ${blur}`).toBeGreaterThan(0.998);
      expect(actual / expected, `blur ${blur}`).toBeLessThan(1.002);
    }
  });
});

describe("blur — edges", () => {
  /** A black scene with a one-pixel white frame: the worst case for an edge rule. */
  function framedScene(width: number, height: number): HTMLCanvasElement {
    const canvas = makeSolidScene(width, height, "#000");
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, 1);
    ctx.fillRect(0, height - 1, width, 1);
    ctx.fillRect(0, 0, 1, height);
    ctx.fillRect(width - 1, 0, 1, height);
    return canvas;
  }

  it("repeats the edge PIXEL past the scene, not an averaged edge cell", () => {
    for (const blur of [2.4, 6, 12, 32]) {
      const scene = framedScene(320, 160);
      const input = makeBlurProbeInput({ blur, pixelRatio: 2, sceneWidth: 160, sceneHeight: 80, scene });
      const output = renderReference(input);
      const ideal = idealGaussianBlur(readCanvas(scene), targetSigma(blur, 2));
      expectClose(blurError(ideal, output), `frame, blur ${blur}`);
      // With the white frame repeated outwards, the blurred edge is much
      // brighter than a one-pixel line could make it: about half white.
      const edge = pixelAt(output, 0, 80)[0];
      expect(edge, `blur ${blur}: left edge`).toBeGreaterThan(60);
      expect(Math.abs(edge - ideal[(80 * 320 + 0) * 4]), `blur ${blur}: left edge vs ideal`).toBeLessThanOrEqual(2);
    }
  });

  it("corners and all four edges agree with the exact blur", () => {
    const scene = makeScene(240, 160, 4);
    const input = makeBlurProbeInput({ blur: 10, pixelRatio: 2, sceneWidth: 120, sceneHeight: 80, scene });
    const output = renderReference(input);
    const ideal = idealGaussianBlur(readCanvas(scene), targetSigma(10, 2));
    const spots: Array<[number, number]> = [
      [0, 0],
      [239, 0],
      [0, 159],
      [239, 159],
      [120, 0],
      [120, 159],
      [0, 80],
      [239, 80],
    ];
    for (const [x, y] of spots) {
      const actual = pixelAt(output, x, y);
      for (let c = 0; c < 3; c += 1) {
        expect(Math.abs(actual[c] - ideal[(y * 240 + x) * 4 + c]), `(${x}, ${y}) channel ${c}`).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe("blur — fitting the source", () => {
  function fitError(
    source: HTMLCanvasElement,
    sceneWidth: number,
    sceneHeight: number,
    blur: number,
    fit: "cover" | "fill",
  ): BlurError {
    const pixelRatio = 2;
    const input: WebglGlassDrawInput = {
      ...makeBlurProbeInput({ blur, pixelRatio, sceneWidth, sceneHeight, scene: source }),
      fit,
    };
    const fitted = idealFit(readCanvas(source), sceneWidth * pixelRatio, sceneHeight * pixelRatio, fit, blur * pixelRatio);
    return blurError(idealGaussianBlur(fitted, targetSigma(blur, pixelRatio)), renderReference(input));
  }

  // Against "fit to scene resolution with a tent, then blur exactly". The
  // cell grid takes its tent straight from the source instead, which is the
  // same thing to within a level or two on this scene.
  const cases: Array<[string, () => HTMLCanvasElement, number, number, "cover" | "fill"]> = [
    ["source twice the scene (fill)", () => makeScene(480, 240, 1), 120, 60, "fill"],
    ["source 3.3x the scene (fill)", () => makeScene(792, 396, 2), 120, 60, "fill"],
    ["source half the scene (fill)", () => makeScene(120, 60, 3), 120, 60, "fill"],
    ["source stretched unevenly (fill)", () => makeScene(300, 300, 4), 150, 50, "fill"],
    ["wide source covering a tall scene", () => makeScene(600, 200, 5), 80, 120, "cover"],
    ["tall source covering a wide scene", () => makeScene(200, 600, 6), 160, 60, "cover"],
    ["small source covering a larger scene", () => makeScene(90, 70, 7), 120, 60, "cover"],
  ];

  for (const [label, source, width, height, fit] of cases) {
    it(`${label}: unblurred`, () => {
      expectClose(fitError(source(), width, height, 0, fit), label, 0.6, 3);
    });
    it(`${label}: lightly blurred`, () => {
      expectClose(fitError(source(), width, height, 2, fit), label, 0.6, 3);
    });
    it(`${label}: heavily blurred`, () => {
      expectClose(fitError(source(), width, height, 12, fit), label, 0.8, 4);
    });
  }

  it("a source at device resolution is copied exactly, whatever the fit", () => {
    for (const fit of ["fill", "cover"] as const) {
      const source = makeScene(240, 120, 9);
      const input: WebglGlassDrawInput = {
        ...makeBlurProbeInput({ blur: 0, pixelRatio: 2, sceneWidth: 120, sceneHeight: 60, scene: source }),
        fit,
      };
      const error = blurError(Float32Array.from(readCanvas(source).data), renderReference(input));
      expect(error.max, fit).toBe(0);
    }
  });
});

describe("blur — sharing the scratch buffer", () => {
  const isBlack = (grid: PixelGrid) => {
    for (let i = 0; i < grid.data.length; i += 4) {
      if (grid.data[i] !== 0 || grid.data[i + 1] !== 0 || grid.data[i + 2] !== 0) return false;
    }
    return true;
  };

  it("a small scene blurred after a large bright one picks up none of its pixels", () => {
    for (const blur of [2, 12]) {
      // Fills the shared scratch buffer, and its unused corner, with white.
      renderReference(
        makeBlurProbeInput({ blur, pixelRatio: 2, sceneWidth: 300, sceneHeight: 200, scene: makeSolidScene(600, 400, "#fff") }),
      );
      for (const [width, height] of [
        [40, 30],
        [299, 10],
        [10, 199],
      ]) {
        const output = renderReference(
          makeBlurProbeInput({
            blur,
            pixelRatio: 2,
            sceneWidth: width,
            sceneHeight: height,
            scene: makeSolidScene(width * 2, height * 2, "#000"),
          }),
        );
        expect(isBlack(output), `blur ${blur}, ${width}x${height} after a white 300x200`).toBe(true);
      }
    }
  });

  it("comes out bit-identical however large the scratch buffer has grown", async () => {
    for (const blur of [2.4, 12]) {
      const input = makeBlurProbeInput({ blur, pixelRatio: 3, sceneWidth: 240, sceneHeight: 120, seed: 3 });
      // A new compositor has a new GL context: its scratch buffer just fits.
      const compositor = createGlassCompositor();
      if (!compositor) throw new Error("compositor unavailable in the test browser");
      const target = document.createElement("canvas");
      compositor.register({ canvas: target }).update(input);
      compositor.flush();
      const fresh = readCanvas(target);
      compositor.destroy();

      // The reference renderer's has been grown by a far larger scene.
      renderReference(makeBlurProbeInput({ blur: 2, pixelRatio: 2, sceneWidth: 900, sceneHeight: 700 }));
      const grown = renderReference(input);
      const diff = diffPixels(fresh, grown, 0);
      expect(diff.sameSize).toBe(true);
      expect(diff.firstBad, `blur ${blur}: ${diff.overTolerance} pixels differ by up to ${diff.maxDelta}`).toBeNull();
    }
  });

  it("scenes of different sizes and blurs drawn in turn all stay accurate", () => {
    const sequence: Array<Parameters<typeof makeBlurProbeInput>[0]> = [
      { blur: 2.4, pixelRatio: 2, sceneWidth: 240, sceneHeight: 120, seed: 1 },
      { blur: 12, pixelRatio: 2, sceneWidth: 60, sceneHeight: 200, seed: 2 },
      { blur: 2.4, pixelRatio: 3, sceneWidth: 63, sceneHeight: 34, seed: 3 },
      { blur: 6, pixelRatio: 1, sceneWidth: 400, sceneHeight: 40, seed: 4 },
      { blur: 1.2, pixelRatio: 2, sceneWidth: 30, sceneHeight: 30, seed: 5 },
      { blur: 12, pixelRatio: 2, sceneWidth: 240, sceneHeight: 120, seed: 6 },
    ];
    for (let round = 0; round < 2; round += 1) {
      for (const options of round === 0 ? sequence : [...sequence].reverse()) {
        const input = makeBlurProbeInput(options);
        expectClose(
          probeError(input, options.blur, options.pixelRatio ?? 1),
          `round ${round}: ${options.sceneWidth}x${options.sceneHeight} blur ${options.blur}`,
        );
      }
    }
  });
});

describe("blur — averaged in a gamma (the scene behind a frosted surface)", () => {
  /**
   * A draw that shows a frosted scene and nothing else: a surface of clear glass (no tone) with
   * no hairline and no shadow, square, whose box reaches 40 px past the scene on every side, so
   * the rim's bend and the shade inside the edge stay outside the picture. What comes out is
   * what the surface pass reads from the blur stage, raised to the inverse of the gamma.
   */
  function makeFrostProbeInput(options: {
    frost: number;
    gamma: number;
    pixelRatio: number;
    sceneWidth?: number;
    sceneHeight?: number;
    seed?: number;
    scene?: HTMLCanvasElement;
  }): WebglGlassDrawInput {
    const { pixelRatio } = options;
    const sceneWidth = options.sceneWidth ?? 240;
    const sceneHeight = options.sceneHeight ?? 120;
    const look = {
      ...glassSurfaceLook({ material: "clear" }),
      frost: options.frost,
      frostGamma: options.gamma,
      smoothing: 0,
      hairline: 0,
      shadow: 0,
    };
    const width = sceneWidth + 80;
    const height = sceneHeight + 80;
    return {
      scene:
        options.scene ??
        makeScene(
          Math.round(sceneWidth * pixelRatio),
          Math.round(sceneHeight * pixelRatio),
          options.seed ?? 0,
        ),
      map: NEUTRAL_DISPLACEMENT_MAP,
      // The lens's own blur is not a surface's: the look's frost is.
      lens: normalizeLensParams({ width, height, radius: 0, blur: 0 }),
      geometry: { left: -40, top: -40, width, height, radius: 0 },
      sceneWidth,
      sceneHeight,
      viewport: { left: 0, top: 0, width: sceneWidth, height: sceneHeight },
      fit: "fill",
      pixelRatio,
      surface: { look },
    };
  }

  /** `grid` with its colour raised to `power` (alpha as it is), in floating point. */
  function raised(grid: PixelGrid | FloatGrid, power: number): FloatGrid {
    const data = new Float32Array(grid.data.length);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = i % 4 === 3 ? grid.data[i] : Math.pow(grid.data[i] / 255, power) * 255;
    }
    return { width: grid.width, height: grid.height, data };
  }

  /** The exact frost: each colour raised to the gamma, an exact Gaussian of that, and the inverse power. */
  function idealFrost(scene: PixelGrid | FloatGrid, sigma: number, gamma: number): Float32Array {
    const blurred = idealGaussianBlur(raised(scene, gamma), sigma);
    return raised({ width: scene.width, height: scene.height, data: blurred }, 1 / gamma).data;
  }

  /** The sigma, in scene pixels, the blur stage aims for behind this draw, and whether it downsamples for it. */
  function frostPlan(input: WebglGlassDrawInput): { sigma: number; gamma: number; downsampled: boolean } {
    const pixelRatio = input.pixelRatio ?? 1;
    const look = input.surface!.look;
    const radius = surfaceBlurRadiusPx(look, pixelRatio);
    const plan = planBlur(
      Math.round(input.sceneWidth * pixelRatio),
      Math.round(input.sceneHeight * pixelRatio),
      radius,
    );
    return {
      sigma: boxMatchedSigma(radius),
      gamma: surfaceFrostGamma(look, pixelRatio),
      downsampled: plan.padX > 0,
    };
  }

  function frostError(input: WebglGlassDrawInput): { error: BlurError; plain: BlurError } {
    const { sigma, gamma } = frostPlan(input);
    const scene = readCanvas(input.scene as HTMLCanvasElement);
    const output = renderReference(input);
    return {
      error: blurError(idealFrost(scene, sigma, gamma), output),
      // How far the same picture is from the scene averaged as plain colour.
      plain: blurError(idealGaussianBlur(scene, sigma), output),
    };
  }

  // Light glass averages in 1.4, dark glass in 0.8. Frosts of 10 CSS px (regular glass: always
  // on a cell grid) and of 1.5 (too small to be downsampled at any of these pixel ratios).
  for (const pixelRatio of BLUR_PROBE_RATIOS) {
    for (const gamma of [1.4, 0.8]) {
      it(`a frost of 10 px in gamma ${gamma} at ${pixelRatio}x, downsampled`, () => {
        const input = makeFrostProbeInput({ frost: 10, gamma, pixelRatio });
        expect(frostPlan(input)).toMatchObject({ gamma, downsampled: true });
        const { error, plain } = frostError(input);
        expectClose(error, `frost 10, gamma ${gamma} @${pixelRatio}x`);
        // The gamma is what makes it close: the plain average is several levels off everywhere.
        expect(plain.mean).toBeGreaterThan(6 * MAX_MEAN_ERROR);
      });

      it(`a frost of 1.5 px in gamma ${gamma} at ${pixelRatio}x, at device resolution`, () => {
        const input = makeFrostProbeInput({ frost: 1.5, gamma, pixelRatio });
        expect(frostPlan(input)).toMatchObject({ gamma, downsampled: false });
        const { error, plain } = frostError(input);
        expectClose(error, `frost 1.5, gamma ${gamma} @${pixelRatio}x`);
        expect(plain.mean).toBeGreaterThan(3 * MAX_MEAN_ERROR);
      });

      // The source is raised to the gamma as it is read, texel by texel, before it is fitted
      // to the scene; under a heavy frost that fit is a pass of its own, and the pass after it
      // must not raise what it reads again.
      for (const frost of [10, 1.5]) {
        it(`a source four times finer than the scene, frost ${frost} px in gamma ${gamma} at ${pixelRatio}x`, () => {
          const sceneW = 120 * pixelRatio;
          const sceneH = 60 * pixelRatio;
          const source = makeScene(sceneW * 4, sceneH * 4, 2);
          const input = makeFrostProbeInput({
            frost,
            gamma,
            pixelRatio,
            sceneWidth: 120,
            sceneHeight: 60,
            scene: source,
          });
          const plan = frostPlan(input);
          expect(plan).toMatchObject({ gamma, downsampled: frost === 10 });
          // The gamma-averaged fit to scene resolution, then the exact blur, then the inverse power.
          const powered = raised(readCanvas(source), gamma) as unknown as PixelGrid;
          const fitted = idealFit(powered, sceneW, sceneH, "fill");
          const blurred = idealGaussianBlur(fitted, plan.sigma);
          const ideal = raised({ width: sceneW, height: sceneH, data: blurred }, 1 / gamma).data;
          const output = renderReference(input);
          expect([output.width, output.height]).toEqual([sceneW, sceneH]);
          // As for a fitted source without a gamma (see "fitting the source").
          expectClose(blurError(ideal, output), `finer source, frost ${frost}, gamma ${gamma}`, 0.6, 3);
          // Raised twice, or not at all, it would be far off: the plain fit and blur is.
          const plain = idealGaussianBlur(idealFit(readCanvas(source), sceneW, sceneH, "fill"), plan.sigma);
          expect(blurError(plain, output).mean).toBeGreaterThan(1.5);
        });
      }
    }
  }

  it("a gamma of 1 is the plain blur: the same picture a lens with that blur reads", () => {
    for (const pixelRatio of BLUR_PROBE_RATIOS) {
      const scene = makeScene(240 * pixelRatio, 120 * pixelRatio, 5);
      const input = makeFrostProbeInput({ frost: 10, gamma: 1, pixelRatio, scene });
      const { sigma, gamma } = frostPlan(input);
      expect(gamma).toBe(1);
      const output = renderReference(input);
      expectClose(blurError(idealGaussianBlur(readCanvas(scene), sigma), output), `gamma 1 @${pixelRatio}x`);
      // A lens whose blur comes to the same radius in scene pixels reads the very same texture.
      const radius = surfaceBlurRadiusPx(input.surface!.look, pixelRatio);
      const lens = renderReference(makeBlurProbeInput({ blur: radius / pixelRatio, pixelRatio, scene }));
      const diff = diffPixels(lens, output, 1);
      expect(diff.sameSize).toBe(true);
      expect(diff.firstBad, `@${pixelRatio}x: up to ${diff.maxDelta} apart`).toBeNull();
    }
  });

  it("a flat colour stays that colour in any gamma", () => {
    const colour: [number, number, number] = [37, 142, 211];
    for (const pixelRatio of [1, 2, 3]) {
      for (const gamma of [1.4, 0.8, 2.5, 0.25]) {
        for (const frost of [1.5, 10]) {
          const scene = makeSolidScene(120 * pixelRatio, 60 * pixelRatio, `rgb(${colour.join(",")})`);
          const output = renderReference(
            makeFrostProbeInput({ frost, gamma, pixelRatio, sceneWidth: 120, sceneHeight: 60, scene }),
          );
          let worst = 0;
          for (let i = 0; i < output.data.length; i += 4) {
            for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(output.data[i + c] - colour[c]));
            expect(output.data[i + 3]).toBe(255);
          }
          // The power and its inverse meet again, to what 8 bits in between allow.
          expect(worst, `frost ${frost}, gamma ${gamma} @${pixelRatio}x`).toBeLessThanOrEqual(2);
        }
      }
    }
  });

  it("leans to the lighter detail above 1 and to the darker below it", () => {
    // Hard black and white stripes, 4 px each: any average of them is the stripes' mix.
    const scene = makeSolidScene(240, 120, "#000");
    const ctx = scene.getContext("2d")!;
    ctx.fillStyle = "#fff";
    for (let x = 0; x < 240; x += 8) ctx.fillRect(x, 0, 4, 120);
    const middle = (gamma: number): number => {
      const output = renderReference(
        makeFrostProbeInput({ frost: 10, gamma, pixelRatio: 2, sceneWidth: 120, sceneHeight: 60, scene }),
      );
      return pixelAt(output, 120, 60)[0];
    };
    // Half white: 0.5 ^ (1 / gamma).
    expect(Math.abs(middle(1) - 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(middle(1.4) - 255 * Math.pow(0.5, 1 / 1.4))).toBeLessThanOrEqual(2);
    expect(Math.abs(middle(0.8) - 255 * Math.pow(0.5, 1 / 0.8))).toBeLessThanOrEqual(2);
    expect(middle(1.4)).toBeGreaterThan(middle(1) + 20);
    expect(middle(0.8)).toBeLessThan(middle(1) - 15);
  });
});
