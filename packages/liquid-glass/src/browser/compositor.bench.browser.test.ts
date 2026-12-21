import { it } from "vitest";

import { createGlassCompositor } from "../render/compositor";
import type { WebglGlassDrawInput } from "../render/webgl/renderer";
import { makeMergedInput, makeRectInput, makeScene } from "./fixtures";

/**
 * Compositor throughput benchmark (not an assertion suite): run with
 * `bun run bench:compositor`. Reports wall-clock ms per frame for N glass
 * instances updated in the same task, including the GPU work (the run ends
 * with a readback that waits for everything queued).
 *
 * "static" frames reuse the scene (blur cache can hit); "moving" frames bump
 * the scene key every frame, like a slider drag repainting its source.
 */

interface Scenario {
  label: string;
  instances: number;
  build: (index: number) => WebglGlassDrawInput;
}

const FRAMES = 120;
const WARMUP = 20;

const scenarios: Scenario[] = [
  { label: "1 pill 96x56 @2x", instances: 1, build: () => makeRectInput({ pixelRatio: 2 }) },
  { label: "4 pills 96x56 @2x", instances: 4, build: (i) => makeRectInput({ pixelRatio: 2, seed: i }) },
  { label: "12 pills 96x56 @2x", instances: 12, build: (i) => makeRectInput({ pixelRatio: 2, seed: i }) },
  { label: "24 pills 96x56 @2x", instances: 24, build: (i) => makeRectInput({ pixelRatio: 2, seed: i }) },
  {
    label: "12 thumbs 63x34 @2x",
    instances: 12,
    build: (i) =>
      makeRectInput({
        lens: { width: 63, height: 34, radius: 17, mapSize: 64 },
        sceneWidth: 244,
        sceneHeight: 44,
        pixelRatio: 2,
        seed: i,
      }),
  },
  { label: "1 merged menu 260x180 @2x", instances: 1, build: () => makeMergedInput({ pixelRatio: 2 }) },
  {
    label: "4 panels 320x200 @2x",
    instances: 4,
    build: (i) =>
      makeRectInput({
        lens: { width: 320, height: 200, radius: 40, mapSize: 512 },
        sceneWidth: 400,
        sceneHeight: 260,
        pixelRatio: 2,
        seed: i,
      }),
  },
];

function waitForGpu(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d")!;
  ctx.getImageData(0, 0, 1, 1);
}

async function runScenario(scenario: Scenario, moving: boolean): Promise<{ submit: number; total: number }> {
  const compositor = createGlassCompositor();
  if (!compositor) throw new Error("compositor unavailable");
  const targets = Array.from({ length: scenario.instances }, () => document.createElement("canvas"));
  const instances = targets.map((canvas) => compositor.register({ canvas }));
  const inputs = targets.map((_, index) => scenario.build(index));
  // Two alternating scenes per instance so "moving" frames really re-upload.
  const altScenes = inputs.map((input, index) => {
    const scene = input.scene as HTMLCanvasElement;
    return makeScene(scene.width, scene.height, index + 11);
  });

  let submit = 0;
  let started = 0;
  for (let frame = 0; frame < FRAMES + WARMUP; frame += 1) {
    if (frame === WARMUP) {
      waitForGpu(targets[0]);
      submit = 0;
      started = performance.now();
    }
    const t0 = performance.now();
    for (let i = 0; i < instances.length; i += 1) {
      const base = inputs[i];
      instances[i].update(
        moving
          ? { ...base, scene: frame % 2 === 0 ? base.scene : altScenes[i], sceneKey: `f${frame}` }
          : { ...base, sceneKey: "static" },
      );
    }
    // One task per frame, like a rAF tick: lets a batching compositor flush.
    await Promise.resolve();
    submit += performance.now() - t0;
  }
  waitForGpu(targets[0]);
  const total = performance.now() - started;
  compositor.destroy();
  return { submit: submit / FRAMES, total: total / FRAMES };
}

it("compositor throughput", async () => {
  const rows: string[] = [];
  for (const scenario of scenarios) {
    for (const moving of [false, true]) {
      // Best of 3 to shed scheduler noise.
      let best = { submit: Infinity, total: Infinity };
      for (let run = 0; run < 3; run += 1) {
        const result = await runScenario(scenario, moving);
        if (result.total < best.total) best = result;
      }
      rows.push(
        `${scenario.label.padEnd(28)} ${(moving ? "moving" : "static").padEnd(7)} ` +
          `submit ${best.submit.toFixed(3).padStart(7)} ms/frame   total ${best.total.toFixed(3).padStart(7)} ms/frame`,
      );
    }
  }
  console.log(`\nCOMPOSITOR BENCH (${FRAMES} frames, best of 3)\n${rows.join("\n")}\n`);
}, 120_000);
