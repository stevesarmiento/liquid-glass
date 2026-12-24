import { afterEach, describe, expect, it, vi } from "vitest";

import { glassUniformNames } from "../render/webgl/glass-programs";
import {
  createWebglGlassRenderer,
  type WebglGlassDrawInput,
  type WebglGlassRenderer,
} from "../render/webgl/renderer";
import { GLASS_PROGRAM_KINDS, GLASS_VERTEX_SHADER_SOURCE, glassFragmentSource } from "../render/webgl/shaders";
import { FIXTURE_CHROME, makeMergedInput, makeRectInput, makeScene } from "./fixtures";
import { describePixels, diffPixels, readCanvas, type PixelGrid } from "./pixels";

/**
 * The glass pass's two shader programs on a real GPU and a real GLSL
 * compiler: both build, every uniform the renderer sets is one the compiled
 * program kept, the one-read path taken at chroma 0 agrees with the
 * three-read path, and skipping unchanged uniforms never leaves a stale one
 * behind.
 */

const renderers: WebglGlassRenderer[] = [];

function makeRenderer(options: Parameters<typeof createWebglGlassRenderer>[1] = {}): WebglGlassRenderer {
  const renderer = createWebglGlassRenderer(document.createElement("canvas"), options);
  if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
  renderers.push(renderer);
  return renderer;
}

/** Draws `input` with a renderer that has drawn nothing else: no uniform it sets can be left over from another draw. */
function drawFresh(input: WebglGlassDrawInput): PixelGrid {
  const renderer = makeRenderer();
  renderer.render({ ...input, sceneKey: undefined });
  const pixels = readCanvas(renderer.canvas);
  renderers.splice(renderers.indexOf(renderer), 1);
  renderer.destroy();
  return pixels;
}

function expectSamePixels(expected: PixelGrid, actual: PixelGrid, label: string): void {
  const diff = diffPixels(expected, actual, 0);
  expect(diff.sameSize, `${label}: size`).toBe(true);
  expect(
    diff.firstBad,
    `${label}: first differing pixel (maxDelta ${diff.maxDelta}, ${diff.overTolerance} pixels)`,
  ).toBeNull();
}

function expectRealGlass(pixels: PixelGrid, label: string): void {
  const content = describePixels(pixels);
  expect(content.opaqueShare, `${label}: opaque share`).toBeGreaterThan(0.1);
  expect(content.distinctColors, `${label}: distinct colours`).toBeGreaterThan(8);
}

afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy();
  vi.restoreAllMocks();
});

describe("glass programs on this browser's compiler", () => {
  for (const kind of GLASS_PROGRAM_KINDS) {
    it(`the ${kind} program compiles and links cleanly, and keeps every uniform the renderer sets`, () => {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2")!;
      const compile = (type: number, source: string): WebGLShader => {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        expect(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader) ?? "").toBe(true);
        // A clean build says nothing: no warnings either.
        expect(gl.getShaderInfoLog(shader) ?? "").toBe("");
        return shader;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, compile(gl.VERTEX_SHADER, GLASS_VERTEX_SHADER_SOURCE));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, glassFragmentSource(kind)));
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? "").toBe(true);

      // What the compiler kept. A uniform the shader declares but that does
      // not reach the output is dropped here, and setting it does nothing.
      const active = new Set<string>();
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
      for (let index = 0; index < count; index += 1) {
        const info = gl.getActiveUniform(program, index)!;
        const base = info.name.replace(/\[0\]$/, "");
        if (info.size === 1) active.add(base);
        else for (let element = 0; element < info.size; element += 1) active.add(`${base}[${element}]`);
      }
      const expected = glassUniformNames(kind);
      expect([...active].sort()).toEqual([...expected].sort());
      for (const name of expected) {
        expect(gl.getUniformLocation(program, name), name).not.toBeNull();
      }
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    });
  }
});

describe("one scene read when chroma is 0", () => {
  // Chroma this small still takes the three-read path (the three scales
  // differ) but moves each read by under a hundredth of a pixel.
  const BARELY = 1e-4;
  const cases: Array<[string, (chroma: number) => WebglGlassDrawInput]> = [
    ["rect @2x", (chroma) => makeRectInput({ pixelRatio: 2, seed: 21, lens: { chroma } })],
    ["rect, blurred @1x", (chroma) => makeRectInput({ pixelRatio: 1, seed: 22, lens: { chroma, blur: 6 } })],
    ["merged + chrome @2x", (chroma) => makeMergedInput({ pixelRatio: 2, lens: { chroma } })],
    ["merged, no chrome @1x", (chroma) => makeMergedInput({ pixelRatio: 1, chrome: null, lens: { chroma } })],
  ];

  for (const [label, build] of cases) {
    it(`${label}: agrees with the three-read path at a chroma too small to see`, () => {
      const single = drawFresh(build(0));
      const triple = drawFresh(build(BARELY));
      expectRealGlass(single, label);
      const diff = diffPixels(triple, single, 2);
      expect(diff.sameSize).toBe(true);
      expect(diff.overTolerance, `maxDelta ${diff.maxDelta}`).toBe(0);
    });

    it(`${label}: is not what real chroma gives (the comparison above can tell them apart)`, () => {
      const single = drawFresh(build(0));
      const fringed = drawFresh(build(0.6));
      expect(diffPixels(fringed, single, 2).overTolerance).toBeGreaterThan(50);
    });
  }

  it("samples the scene texture as often as before for a shape with chroma", () => {
    // The three reads are still three: red, green and blue come from
    // different places, so a scene of grey stripes comes out fringed where
    // the lens bends it (towards its rim).
    const scene = document.createElement("canvas");
    scene.width = 480;
    scene.height = 240;
    const context = scene.getContext("2d")!;
    context.fillStyle = "black";
    context.fillRect(0, 0, 480, 240);
    context.fillStyle = "white";
    for (let x = 0; x < 480; x += 24) context.fillRect(x, 0, 8, 240);
    const input = (chroma: number): WebglGlassDrawInput => ({
      ...makeRectInput({ pixelRatio: 2, lens: { chroma } }),
      scene,
    });
    const coloured = (pixels: PixelGrid): number => {
      let count = 0;
      for (let offset = 0; offset < pixels.data.length; offset += 4) {
        const [r, g, b, a] = pixels.data.subarray(offset, offset + 4);
        if (a > 0 && (Math.abs(r - g) > 24 || Math.abs(g - b) > 24)) count += 1;
      }
      return count;
    };
    // Grey in, grey out when every channel is read from the same place.
    expect(coloured(drawFresh(input(0)))).toBe(0);
    expect(coloured(drawFresh(input(1)))).toBeGreaterThan(20);
  });
});

describe("the three reads of a shape with chroma", () => {
  // Red is read 1 + 0.2 * chroma times as far from the pixel as blue, green
  // 1 + 0.1 * chroma times. So each channel of a draw with chroma is that
  // channel of a draw without it whose lens bends that much more: the one
  // read at chroma 0, three times over.
  //
  // The no-fold guard is taken out of the picture (`maxSlope` far above
  // anything a map reaches): it limits how far a lens bends by its red
  // read, so with it a lens bent 1.08 times as far is not simply the green
  // read of the original.
  const CHROMA = 0.8;
  const NO_GUARD = 1e6;
  const cases: Array<[string, () => WebglGlassDrawInput]> = [
    [
      "rect @2x",
      () =>
        makeRectInput({
          pixelRatio: 2,
          seed: 51,
          lens: { chroma: CHROMA, scaleX: 24, scaleY: 24, maxSlope: NO_GUARD },
        }),
    ],
    [
      "rect, blurred @1x",
      () =>
        makeRectInput({
          pixelRatio: 1,
          seed: 52,
          lens: { chroma: CHROMA, scaleX: 24, scaleY: 18, blur: 5, maxSlope: NO_GUARD },
        }),
    ],
    [
      "merged, no chrome @2x",
      () => makeMergedInput({ pixelRatio: 2, chrome: null, lens: { chroma: CHROMA, maxSlope: NO_GUARD } }),
    ],
  ];
  const channels: Array<[string, number, number]> = [
    ["red", 0, 1 + 0.2 * CHROMA],
    ["green", 1, 1 + 0.1 * CHROMA],
    ["blue", 2, 1],
  ];

  for (const [label, build] of cases) {
    it(`${label}: each channel is the one read of a chroma-0 draw at that channel's reach`, () => {
      const input = build();
      const withChroma = drawFresh(input);
      expectRealGlass(withChroma, label);
      const reads = channels.map(([, , reach]) =>
        // Same map, same shape: only how far the lens bends changes.
        drawFresh({
          ...input,
          lens: { ...input.lens, chroma: 0, scaleX: input.lens.scaleX * reach, scaleY: input.lens.scaleY * reach },
        }),
      );
      channels.forEach(([name, channel], index) => {
        const single = reads[index];
        expect([single.width, single.height]).toEqual([withChroma.width, withChroma.height]);
        let worst = 0;
        let compared = 0;
        for (let offset = 0; offset < withChroma.data.length; offset += 4) {
          // Fully inside the shape, where the colour is the backdrop's.
          if (withChroma.data[offset + 3] !== 255 || single.data[offset + 3] !== 255) continue;
          compared += 1;
          worst = Math.max(worst, Math.abs(withChroma.data[offset + channel] - single.data[offset + channel]));
        }
        expect(compared, `${name}: pixels compared`).toBeGreaterThan(1000);
        expect(worst, `${name}: largest difference`).toBeLessThanOrEqual(1);
      });
      // And the three reaches really differ: red is not blue's read.
      expect(diffPixels(reads[0], reads[2], 1).overTolerance).toBeGreaterThan(50);
      expect(diffPixels(reads[1], reads[2], 1).overTolerance).toBeGreaterThan(20);
    });
  }
});

describe("reads that leave the scene", () => {
  // A scene that is black, then ramps to white over its last 40 CSS pixels.
  // Blurred wide, the texture keeps cells beyond the scene's edge (the blur
  // needs them), and they hold what lies further along the ramp: white.
  const rampScene = (): HTMLCanvasElement => {
    const scene = document.createElement("canvas");
    scene.width = 480;
    scene.height = 240;
    const context = scene.getContext("2d")!;
    const ramp = context.createLinearGradient(400, 0, 480, 0);
    ramp.addColorStop(0, "black");
    ramp.addColorStop(1, "white");
    context.fillStyle = "black";
    context.fillRect(0, 0, 480, 240);
    context.fillStyle = ramp;
    context.fillRect(400, 0, 80, 240);
    return scene;
  };
  // The whole lens hangs past the scene's right edge: every read is outside.
  const overhang = (chroma: number): WebglGlassDrawInput => ({
    ...makeRectInput({
      pixelRatio: 2,
      lensX: 250,
      // No highlight: the colour is the backdrop's alone.
      lens: { chroma, blur: 12, glow: 0, edge: 0 },
    }),
    scene: rampScene(),
  });
  const greys = (pixels: PixelGrid): { low: number; high: number; count: number } => {
    let low = 255;
    let high = 0;
    let count = 0;
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      if (pixels.data[offset + 3] !== 255) continue;
      count += 1;
      for (let channel = 0; channel < 3; channel += 1) {
        low = Math.min(low, pixels.data[offset + channel]);
        high = Math.max(high, pixels.data[offset + channel]);
      }
    }
    return { low, high, count };
  };

  for (const [label, chroma] of [
    ["one read (chroma 0)", 0],
    ["three reads", 1],
  ] as const) {
    it(`${label}: see the scene's edge, the same everywhere, not what the blur keeps beyond it`, () => {
      const { low, high, count } = greys(drawFresh(overhang(chroma)));
      expect(count).toBeGreaterThan(5000);
      // One colour: every read was brought back to the same edge.
      expect(high - low).toBeLessThanOrEqual(2);
      // The edge of a blurred ramp: bright, but short of the white beyond.
      expect(high).toBeLessThan(245);
      expect(low).toBeGreaterThan(150);
    });
  }
});

describe("uniforms skipped as unchanged are still what the GPU has", () => {
  const sequence = (): Array<[string, WebglGlassDrawInput]> => [
    ["rect A", makeRectInput({ pixelRatio: 2, seed: 31 })],
    ["rect B (other lens)", makeRectInput({ pixelRatio: 2, seed: 31, lens: { chroma: 0, blur: 4, scaleX: 30 } })],
    ["rect A again", makeRectInput({ pixelRatio: 2, seed: 31 })],
    ["merged + chrome", makeMergedInput({ pixelRatio: 2 })],
    ["merged, no chrome", makeMergedInput({ pixelRatio: 2, chrome: null })],
    [
      "merged, other chrome",
      makeMergedInput({
        pixelRatio: 2,
        chrome: { ...FIXTURE_CHROME, tint: [0.9, 0.2, 0.1, 0.3], saturation: 0.4, shadowBlur: 6 },
      }),
    ],
    ["merged + chrome again", makeMergedInput({ pixelRatio: 2 })],
    ["rect C (other size)", makeRectInput({ pixelRatio: 1, seed: 32, lens: { width: 180, height: 44, radius: 22 } })],
    ["rect A a third time", makeRectInput({ pixelRatio: 2, seed: 31 })],
    ["merged @1x", makeMergedInput({ pixelRatio: 1 })],
  ];

  it("a long run of different draws through one renderer matches each drawn by a fresh one", () => {
    const steps = sequence();
    const fresh = steps.map(([, input]) => drawFresh(input));
    const renderer = makeRenderer();
    steps.forEach(([label, input], index) => {
      renderer.render({ ...input, sceneKey: undefined });
      expectRealGlass(fresh[index], label);
      expectSamePixels(fresh[index], readCanvas(renderer.canvas), label);
    });
  });

  it("the same run backwards", () => {
    const steps = sequence().reverse();
    const fresh = steps.map(([, input]) => drawFresh(input));
    const renderer = makeRenderer({ maskMode: "map" });
    steps.forEach(([label, input], index) => {
      renderer.render({ ...input, sceneKey: undefined });
      expectSamePixels(fresh[index], readCanvas(renderer.canvas), label);
    });
  });

  it("really does skip them: a repeated draw sends no uniform at all", () => {
    const sent: string[] = [];
    for (const name of ["uniform1i", "uniform1f", "uniform2f", "uniform3f", "uniform4f"] as const) {
      const original = WebGL2RenderingContext.prototype[name] as (...args: unknown[]) => void;
      vi.spyOn(WebGL2RenderingContext.prototype, name).mockImplementation(function (
        this: WebGL2RenderingContext,
        ...args: unknown[]
      ) {
        sent.push(name);
        original.apply(this, args);
      } as never);
    }
    const input = makeMergedInput({ pixelRatio: 2, sceneKey: "kept" });
    const expected = drawFresh(input);
    const renderer = makeRenderer();
    renderer.render(input);
    const first = sent.length;
    expect(first).toBeGreaterThanOrEqual(glassUniformNames("merged").length);
    sent.length = 0;
    renderer.render(input);
    expect(sent).toEqual([]);
    expectSamePixels(expected, readCanvas(renderer.canvas), "repeated draw");

    // One value moved: that uniform goes out, and nothing else.
    sent.length = 0;
    const moved = { ...input, chrome: { ...FIXTURE_CHROME, saturation: 0.25 } };
    renderer.render(moved);
    expect(sent).toEqual(["uniform1f"]);
    expectSamePixels(drawFresh(moved), readCanvas(renderer.canvas), "one value moved");
  });

  it("a restored context starts from nothing: every uniform is sent again", async () => {
    let rebuilt: () => void = () => undefined;
    const whenRebuilt = new Promise<void>((resolve) => {
      rebuilt = resolve;
    });
    const renderer = makeRenderer({ onContextRestored: () => rebuilt() });
    const canvas = renderer.canvas;
    const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
    const loseContext = gl.getExtension("WEBGL_lose_context")!;
    const rect = makeRectInput({ pixelRatio: 2, seed: 33 });
    const merged = makeMergedInput({ pixelRatio: 2 });
    const rectFresh = drawFresh(rect);
    const mergedFresh = drawFresh(merged);
    renderer.render(merged);
    renderer.render(rect);
    expectSamePixels(rectFresh, readCanvas(canvas), "before the loss");

    const lost = new Promise<void>((resolve) =>
      canvas.addEventListener("webglcontextlost", () => resolve(), { once: true }),
    );
    loseContext.loseContext();
    await lost;
    // Restoring is only allowed once the loss has been delivered.
    await new Promise((resolve) => setTimeout(resolve, 0));
    loseContext.restoreContext();
    // The restored context builds its programs again (in the background
    // where the browser can) before the renderer says it is back.
    await whenRebuilt;

    // Same inputs as before the loss: a cache that outlived the programs
    // would skip every uniform and draw with the new programs' zeros.
    renderer.render(rect);
    expectSamePixels(rectFresh, readCanvas(canvas), "rect after restore");
    renderer.render(merged);
    expectSamePixels(mergedFresh, readCanvas(canvas), "merged after restore");
  });
});

describe("scene size and chroma together", () => {
  it("a scene smaller than the lens region clamps the same way on both read paths", () => {
    // Reads that land outside the scene clamp to its edge. The one-read
    // path goes through the same helper as the three reads do.
    const build = (chroma: number): WebglGlassDrawInput => ({
      ...makeRectInput({ pixelRatio: 2, seed: 41, lens: { chroma, scaleX: 80, scaleY: 80 } }),
      scene: makeScene(64, 48, 5),
    });
    const single = drawFresh(build(0));
    const triple = drawFresh(build(1e-4));
    expectRealGlass(single, "small scene");
    expect(diffPixels(triple, single, 2).overTolerance).toBe(0);
  });
});
