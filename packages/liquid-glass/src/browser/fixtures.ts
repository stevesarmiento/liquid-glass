import { normalizeLensParams } from "../engine/defaults";
import { MERGED_ALPHA_DISTANCE_RANGE, generateMergedDisplacementMap } from "../engine/merged";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import type { LensParams } from "../engine/types";
import type { WebglGlassChrome, WebglGlassDrawInput } from "../render/webgl/renderer";

/**
 * Deterministic draw inputs for the real-browser suites. Everything is built
 * from the TS engine (no WASM load, no network) so a fixture is the same
 * bytes on every run.
 */

const engine = createTsLiquidGlassEngine();

/** A busy, deterministic scene: gradient, hard stripes, and saturated discs. */
export function makeScene(width: number, height: number, seed = 0): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, `hsl(${(seed * 67) % 360} 80% 55%)`);
  gradient.addColorStop(0.5, `hsl(${(seed * 67 + 120) % 360} 70% 40%)`);
  gradient.addColorStop(1, `hsl(${(seed * 67 + 240) % 360} 85% 65%)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  for (let x = (seed * 5) % 16; x < width; x += 16) ctx.fillRect(x, 0, 4, height);
  ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
  for (let y = (seed * 3) % 22; y < height; y += 22) ctx.fillRect(0, y, width, 3);
  const discs = ["#ff2d55", "#34c759", "#0a84ff", "#ffd60a"];
  discs.forEach((color, index) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(
      ((index + 1) * width) / (discs.length + 1),
      height / 2 + (index % 2 === 0 ? -1 : 1) * (height / 5),
      Math.max(3, Math.min(width, height) / 7),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  });
  return canvas;
}

/** A flat, single-colour scene (for "which instance is this?" assertions). */
export function makeSolidScene(width: number, height: number, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

export interface RectFixtureOptions {
  lens?: Partial<LensParams>;
  sceneWidth?: number;
  sceneHeight?: number;
  lensX?: number;
  lensY?: number;
  pixelRatio?: number;
  /** "lens" (default) outputs just the lens box; "scene" outputs the whole scene. */
  viewport?: "lens" | "scene";
  sceneKey?: string;
  seed?: number;
  scene?: HTMLCanvasElement;
}

/** Single-lens (rounded-rect mask) draw input, as GlassNode builds it. */
export function makeRectInput(options: RectFixtureOptions = {}): WebglGlassDrawInput {
  const pixelRatio = options.pixelRatio ?? 1;
  const sceneWidth = options.sceneWidth ?? 240;
  const sceneHeight = options.sceneHeight ?? 120;
  const lens = normalizeLensParams({ width: 96, height: 56, radius: 28, mapSize: 128, ...options.lens });
  const lensX = options.lensX ?? Math.round((sceneWidth - lens.width) / 2);
  const lensY = options.lensY ?? Math.round((sceneHeight - lens.height) / 2);
  const scene =
    options.scene ??
    makeScene(Math.round(sceneWidth * pixelRatio), Math.round(sceneHeight * pixelRatio), options.seed ?? 0);
  return {
    scene,
    sceneKey: options.sceneKey,
    map: engine.generateDisplacementMap(lens),
    lens,
    geometry: { left: lensX, top: lensY, width: lens.width, height: lens.height, radius: lens.radius },
    sceneWidth,
    sceneHeight,
    viewport:
      options.viewport === "scene"
        ? { left: 0, top: 0, width: sceneWidth, height: sceneHeight }
        : { left: lensX, top: lensY, width: lens.width, height: lens.height },
    fit: "fill",
    pixelRatio,
  };
}

export const FIXTURE_CHROME: WebglGlassChrome = {
  tint: [0.2, 0.6, 0.9, 0.18],
  border: [1, 1, 1, 0.5],
  borderWidth: 1.5,
  highlight: [1, 1, 1],
  highlightStrength: 0.6,
  lightDir: [-0.5, -0.866],
  highlightSpread: 0.6,
  highlightCore: 0.2,
  highlightAniso: [1, 0.8],
  glowColor: [1, 1, 1, 0.35],
  glowAnchor: [0.24, -0.2],
  glowRadii: [0.9, 0.7],
  glowRotation: 0.3,
  saturation: 1.4,
  innerBrightness: 0.08,
  innerLight: [1, 0.95, 0.9, 0.25],
  innerLightPos: [40, 30],
  innerLightRadius: 90,
  shadowColor: [0, 0, 0, 0.3],
  shadowOffset: [0, 8],
  shadowBlur: 20,
};

export interface MergedFixtureOptions {
  regionWidth?: number;
  regionHeight?: number;
  pixelRatio?: number;
  chrome?: WebglGlassChrome | null;
  sceneKey?: string;
  seed?: number;
  lens?: Partial<LensParams>;
}

/** Two-lens merged ("liquid blend") draw input, as GlassDropdown builds it. */
export function makeMergedInput(options: MergedFixtureOptions = {}): WebglGlassDrawInput {
  const pixelRatio = options.pixelRatio ?? 1;
  const regionWidth = options.regionWidth ?? 260;
  const regionHeight = options.regionHeight ?? 180;
  const lens = normalizeLensParams({ width: 110, height: 70, radius: 30, mapSize: 256, ...options.lens });
  const lenses = [
    { x: regionWidth * 0.36, y: regionHeight * 0.42, width: 110, height: 70, radius: 30 },
    { x: regionWidth * 0.62, y: regionHeight * 0.58, width: 90, height: 60, radius: 26 },
  ];
  const map = generateMergedDisplacementMap({ regionWidth, regionHeight, lenses, blend: 40, lens });
  const chrome = options.chrome === null ? undefined : (options.chrome ?? FIXTURE_CHROME);
  return {
    scene: makeScene(
      Math.round(regionWidth * pixelRatio),
      Math.round(regionHeight * pixelRatio),
      options.seed ?? 3,
    ),
    sceneKey: options.sceneKey,
    map,
    lens,
    geometry: { left: 0, top: 0, width: regionWidth, height: regionHeight, radius: 0 },
    sceneWidth: regionWidth,
    sceneHeight: regionHeight,
    fit: "fill",
    pixelRatio,
    maskMode: "map",
    chrome,
    lensRects: lenses.map((entry) => ({
      x: entry.x,
      y: entry.y,
      halfW: entry.width / 2,
      halfH: entry.height / 2,
    })),
    alphaDistRange: MERGED_ALPHA_DISTANCE_RANGE,
  };
}

export interface BlurProbeOptions {
  /** Lens blur, CSS px. */
  blur: number;
  pixelRatio?: number;
  sceneWidth?: number;
  sceneHeight?: number;
  seed?: number;
  scene?: HTMLCanvasElement;
}

/**
 * A draw input that shows the blurred scene and nothing else: a neutral
 * displacement map (no refraction, no specular), square corners, no chrome,
 * and a viewport that covers the whole scene. What comes out is exactly what
 * the glass pass reads from the blur stage, so blur can be measured alone.
 */
export function makeBlurProbeInput(options: BlurProbeOptions): WebglGlassDrawInput {
  const pixelRatio = options.pixelRatio ?? 1;
  const sceneWidth = options.sceneWidth ?? 240;
  const sceneHeight = options.sceneHeight ?? 120;
  const lens = normalizeLensParams({
    width: sceneWidth,
    height: sceneHeight,
    radius: 0,
    mapSize: 16,
    blur: options.blur,
    chroma: 0,
    // A "neutral" map texel is 128/255, not exactly one half; zero scale
    // makes the displacement exactly zero anyway.
    scaleX: 0,
    scaleY: 0,
  });
  const neutral = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < neutral.length; i += 4) {
    neutral[i] = 128;
    neutral[i + 1] = 128;
    neutral[i + 2] = 128;
    neutral[i + 3] = 255;
  }
  return {
    scene:
      options.scene ??
      makeScene(Math.round(sceneWidth * pixelRatio), Math.round(sceneHeight * pixelRatio), options.seed ?? 0),
    map: { width: 16, height: 16, rgba: neutral },
    lens,
    geometry: { left: 0, top: 0, width: sceneWidth, height: sceneHeight, radius: 0 },
    sceneWidth,
    sceneHeight,
    viewport: { left: 0, top: 0, width: sceneWidth, height: sceneHeight },
    fit: "fill",
    pixelRatio,
  };
}

/** Blur sizes that matter: off, sub-pixel, the component defaults, a modal, and very large. */
export const BLUR_PROBE_SIZES = [0, 0.5, 1.2, 2.4, 6, 12, 32] as const;
export const BLUR_PROBE_RATIOS = [1, 2, 3] as const;

/** The blur-probe matrix: [label, input factory]. */
export function blurProbeFixtures(): Array<[string, () => WebglGlassDrawInput]> {
  const fixtures: Array<[string, () => WebglGlassDrawInput]> = [];
  for (const pixelRatio of BLUR_PROBE_RATIOS) {
    for (const blur of BLUR_PROBE_SIZES) {
      fixtures.push([`blur ${blur} @${pixelRatio}x`, () => makeBlurProbeInput({ blur, pixelRatio })]);
    }
  }
  return fixtures;
}

/** The canonical pixel-guard matrix: [label, input factory]. */
export function pixelGuardFixtures(): Array<[string, () => WebglGlassDrawInput]> {
  return [
    ["default pill @1x", () => makeRectInput()],
    ["default pill @2x", () => makeRectInput({ pixelRatio: 2 })],
    ["default pill @3x", () => makeRectInput({ pixelRatio: 3 })],
    ["slider thumb 63x34", () => makeRectInput({ lens: { width: 63, height: 34, radius: 17, mapSize: 64 }, sceneWidth: 244, sceneHeight: 44, pixelRatio: 2 })],
    ["no blur", () => makeRectInput({ lens: { blur: 0 }, pixelRatio: 2 })],
    ["heavy blur 8", () => makeRectInput({ lens: { blur: 8 }, pixelRatio: 2 })],
    ["very heavy blur 24", () => makeRectInput({ lens: { blur: 24 } })],
    // Blurs heavy enough for the padded cell grid, where the lens can reach its edge.
    ["heavy blur, lens at scene edge", () => makeRectInput({ lens: { blur: 12 }, lensX: 0, lensY: 0, pixelRatio: 2 })],
    ["heavy blur, whole-scene viewport", () => makeRectInput({ lens: { blur: 12 }, viewport: "scene", pixelRatio: 3 })],
    ["heavy blur, strong refraction past the edge", () => makeRectInput({ lens: { blur: 10, scaleX: 120, scaleY: 120 }, lensX: 150, lensY: 70, pixelRatio: 2 })],
    ["no chroma", () => makeRectInput({ lens: { chroma: 0 }, pixelRatio: 2 })],
    ["strong chroma", () => makeRectInput({ lens: { chroma: 2 }, pixelRatio: 2 })],
    ["square corners", () => makeRectInput({ lens: { radius: 0 } })],
    ["circle", () => makeRectInput({ lens: { width: 64, height: 64, radius: 32 }, sceneWidth: 120, sceneHeight: 120, pixelRatio: 2 })],
    ["demagnify (negative scale)", () => makeRectInput({ lens: { scaleX: -24, scaleY: -24 }, pixelRatio: 2 })],
    ["lens at scene edge", () => makeRectInput({ lensX: 0, lensY: 0, pixelRatio: 2 })],
    ["fractional lens position", () => makeRectInput({ lensX: 33.4, lensY: 17.6, pixelRatio: 2 })],
    ["whole-scene viewport", () => makeRectInput({ viewport: "scene", pixelRatio: 2 })],
    ["large panel 320x200", () => makeRectInput({ lens: { width: 320, height: 200, radius: 40, mapSize: 512 }, sceneWidth: 400, sceneHeight: 260 })],
    ["merged blob + chrome @1x", () => makeMergedInput()],
    ["merged blob + chrome @2x", () => makeMergedInput({ pixelRatio: 2 })],
    ["merged blob, no chrome", () => makeMergedInput({ chrome: null })],
  ];
}
