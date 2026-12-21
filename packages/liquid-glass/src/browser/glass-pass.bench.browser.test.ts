import { it } from "vitest";

import { createBlurredScene, prepareBlurredScene } from "../render/webgl/blur";
import {
  createLinearMapTexture,
  createResources,
  drawGlassPass,
  getWebgl2Context,
  uploadMapTexture,
  type WebglGlassDrawInput,
} from "../render/webgl/renderer";
import { GLASS_PROGRAM_KINDS } from "../render/webgl/shaders";
import { makeMergedInput, makeRectInput } from "./fixtures";

/**
 * Cost of one glass pass (not an assertion suite): run with
 * `bun run bench:browser glass-pass`. A browser's clock is too coarse to
 * time one pass (0.1 ms in Chrome, 1 ms in Safari and Firefox), so this
 * times a tight loop of real `drawGlassPass` calls and divides.
 *
 * - `issue`: main-thread time to issue one pass (uniforms, binds, the draw
 *   call).
 * - `total`: the same plus what the GPU process and the GPU still had to do
 *   when the loop ended (the run ends with a readback that waits for them).
 *
 * "canvas left bound" rows draw the way the compositor does within a flush:
 * every pass after the first is told the canvas is still the draw target.
 * The other rows bind it for every pass, which is what a lone renderer does;
 * in Firefox that bind is most of the pass.
 *
 * What moves these numbers: uniforms sent per pass (most are skipped when
 * unchanged), which program the pass uses, and how many times the shader
 * reads the scene (once at chroma 0, three times otherwise).
 */

const DRAWS = 4000;
const RUNS = 5;

function measure(label: string, inputs: WebglGlassDrawInput[], size: number, leaveBound = false): string {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const gl = getWebgl2Context(canvas);
  if (!gl) throw new Error("WebGL2 unavailable in the test browser");
  const resources = createResources(gl, GLASS_PROGRAM_KINDS);
  const prepared = inputs.map((input) => {
    const pixelRatio = input.pixelRatio ?? 1;
    const sceneW = Math.round(input.sceneWidth * pixelRatio);
    const sceneH = Math.round(input.sceneHeight * pixelRatio);
    const scene = createBlurredScene(gl);
    prepareBlurredScene(
      gl,
      resources.blur,
      resources.vao,
      scene,
      input,
      sceneW,
      sceneH,
      Math.round(input.lens.blur * pixelRatio),
      pixelRatio,
    );
    const mapTexture = createLinearMapTexture(gl);
    uploadMapTexture(gl, mapTexture, input.map);
    const viewport = input.viewport ?? { left: 0, top: 0, width: input.sceneWidth, height: input.sceneHeight };
    return {
      input,
      viewport,
      outW: Math.round(viewport.width * pixelRatio),
      outH: Math.round(viewport.height * pixelRatio),
      target: { scene, mapTexture, originX: 0, originY: 0 },
    };
  });
  const pixel = new Uint8Array(4);
  const waitForGpu = (): void => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  const run = (): { issue: number; total: number } => {
    waitForGpu();
    const started = performance.now();
    for (let draw = 0; draw < DRAWS; draw += 1) {
      const pass = prepared[draw % prepared.length];
      drawGlassPass(gl, resources, pass.input, pass.viewport, pass.outW, pass.outH, {
        ...pass.target,
        canvasBound: leaveBound && draw > 0,
      });
    }
    const issued = performance.now() - started;
    waitForGpu();
    // Microseconds per pass.
    return { issue: (issued / DRAWS) * 1000, total: ((performance.now() - started) / DRAWS) * 1000 };
  };
  run();
  const runs = Array.from({ length: RUNS }, run).sort((a, b) => a.total - b.total);
  const median = runs[Math.floor(RUNS / 2)];
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return (
    `${label.padEnd(36)} issue ${median.issue.toFixed(1).padStart(6)} us   total ${median.total.toFixed(1).padStart(6)} us` +
    `   (best total ${runs[0].total.toFixed(1)})`
  );
}

it("glass pass, tight loop", () => {
  const pills = (lens: { chroma?: number } = {}): WebglGlassDrawInput[] =>
    Array.from({ length: 12 }, (_, index) =>
      makeRectInput({ pixelRatio: 2, seed: index, lensX: 20 + index, lens }),
    );
  const panel = (lens: { chroma?: number } = {}): WebglGlassDrawInput[] => [
    makeRectInput({
      lens: { width: 320, height: 200, radius: 40, mapSize: 512, ...lens },
      sceneWidth: 400,
      sceneHeight: 260,
      pixelRatio: 3,
    }),
  ];
  // The first measurement of a page runs slow whatever it is: throw one away.
  measure("warm-up", pills(), 256);
  const rows = [
    measure("12 pills @2x, canvas left bound", pills(), 256, true),
    measure("1 merged menu @2x, canvas left bound", [makeMergedInput({ pixelRatio: 2 })], 1024, true),
    measure("12 pills @2x", pills(), 256),
    measure("12 pills @2x, chroma 0", pills({ chroma: 0 }), 256),
    measure("1 pill @2x, same input", [makeRectInput({ pixelRatio: 2 })], 256),
    measure("1 merged menu @2x", [makeMergedInput({ pixelRatio: 2 })], 1024),
    measure("1 panel 320x200 @3x", panel(), 1024),
    measure("1 panel 320x200 @3x, chroma 0", panel({ chroma: 0 }), 1024),
  ];
  console.log(`\nGLASS PASS (median of ${RUNS} runs of ${DRAWS} passes, microseconds per pass)\n${rows.join("\n")}\n`);
}, 600_000);
