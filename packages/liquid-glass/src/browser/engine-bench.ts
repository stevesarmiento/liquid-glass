/**
 * TS-versus-WASM engine benchmark core, shared by `bun run bench:engine`
 * (JavaScriptCore, via Bun) and the real-browser bench (V8, via Chrome).
 *
 * Measures displacement-map generation through the PUBLIC engine wrappers,
 * so the WASM numbers include the real boundary cost (argument
 * deserialisation and the buffer copies), at the map sizes glass actually
 * uses. Reports microseconds per map and the WASM/TS ratio.
 */
import { normalizeLensParams } from "../engine/defaults";
import { generateMergedDisplacementMap } from "../engine/merged";
import { compareMapBytes } from "../engine/parity";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import type { LensParams, MergedMapInput } from "../engine/types";
import { createWasmLiquidGlassEngine } from "../engine/wasm-engine";

interface Case {
  label: string;
  lens: Partial<LensParams>;
}

const SINGLE: Case[] = [
  { label: "thumb 63x34   map 32", lens: { width: 63, height: 34, radius: 17, mapSize: 32 } },
  { label: "thumb 63x34   map 64", lens: { width: 63, height: 34, radius: 17, mapSize: 64 } },
  { label: "pill 96x56    map 128", lens: { width: 96, height: 56, radius: 28, mapSize: 128 } },
  { label: "default       map 256", lens: { mapSize: 256 } },
  { label: "panel 320x200 map 512", lens: { width: 320, height: 200, radius: 40, mapSize: 512 } },
  { label: "scene lens    map 1024", lens: { width: 420, height: 280, radius: 60, mapSize: 1024 } },
];

const MERGED: Array<{ label: string; input: MergedMapInput }> = [128, 256, 512].map((mapSize) => ({
  label: `merged 2 lenses map ${mapSize}`,
  input: {
    regionWidth: 260,
    regionHeight: 180,
    blend: 40,
    lens: { mapSize },
    lenses: [
      { x: 94, y: 76, width: 110, height: 70, radius: 30 },
      { x: 161, y: 104, width: 90, height: 60, radius: 26 },
    ],
  },
}));

/** Median microseconds per call, timing batches so sub-ms calls are measurable. */
function measure(run: () => void): number {
  // Warm up the JIT / wasm tiering.
  for (let i = 0; i < 20; i += 1) run();
  let batch = 1;
  for (;;) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i += 1) run();
    if (performance.now() - t0 > 5 || batch >= 4096) break;
    batch *= 2;
  }
  const samples: number[] = [];
  for (let sample = 0; sample < 15; sample += 1) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i += 1) run();
    samples.push(((performance.now() - t0) * 1000) / batch);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

function row(label: string, ts: number, wasm: number, maxDelta: number): string {
  const ratio = wasm / ts;
  const verdict = ratio < 0.9 ? "wasm faster" : ratio > 1.1 ? "ts faster" : "same";
  return (
    `${label.padEnd(26)} ts ${ts.toFixed(1).padStart(9)} µs   wasm ${wasm.toFixed(1).padStart(9)} µs   ` +
    `wasm/ts ${ratio.toFixed(2).padStart(5)}  (${verdict}; max byte delta ${maxDelta})`
  );
}

/**
 * Runs the benchmark and returns one formatted line per case. Throws if the
 * WASM engine cannot load or disagrees with the TS engine beyond the parity
 * tolerance, so a stale or missing build is never mistaken for a result.
 */
export async function runEngineBench(): Promise<string[]> {
  const ts = createTsLiquidGlassEngine();
  const wasm = createWasmLiquidGlassEngine();
  await wasm.ready;

  const lines: string[] = [];
  for (const { label, lens } of SINGLE) {
    const params = normalizeLensParams(lens);
    const parity = compareMapBytes(
      ts.generateDisplacementMap(params).rgba,
      wasm.generateDisplacementMap(params).rgba,
    );
    if (!parity.equal) throw new Error(`parity failure for ${label}: max delta ${parity.maxDelta}`);
    lines.push(
      row(
        label,
        measure(() => ts.generateDisplacementMap(params)),
        measure(() => wasm.generateDisplacementMap(params)),
        parity.maxDelta,
      ),
    );
  }
  for (const { label, input } of MERGED) {
    const parity = compareMapBytes(
      generateMergedDisplacementMap(input).rgba,
      wasm.generateMergedDisplacementMap!(input).rgba,
    );
    if (!parity.equal) throw new Error(`parity failure for ${label}: max delta ${parity.maxDelta}`);
    lines.push(
      row(
        label,
        measure(() => generateMergedDisplacementMap(input)),
        measure(() => wasm.generateMergedDisplacementMap!(input)),
        parity.maxDelta,
      ),
    );
  }
  return lines;
}
