import { it } from "vitest";

import { createGlassCompositor } from "../render/compositor";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { makeRectInput } from "./fixtures";

/**
 * Startup benchmark (not an assertion suite): run with
 * `bun run bench:browser startup`. Reports what creating the shared
 * compositor costs the main thread and how long until it can draw.
 *
 * The first row is a cold start: the first GL context and the first shader
 * compile of a freshly launched browser. Later rows find the browser's
 * shader caches warm, as a second visit would.
 *
 * - `create`: main-thread time inside `createGlassCompositor()`.
 * - `longest stall`: the longest the main thread went without running a
 *   timer between creation and the first frame (1 ms timer; under 5 ms is
 *   timer granularity, not a stall).
 * - `first frame`: time from creation until an instance updated at creation
 *   has its pixels.
 * - `programs`: the build as the perf snapshot reports it.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function measure(wait: boolean): Promise<string> {
  resetGlassPerfCounters();
  let longestStall = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longestStall = Math.max(longestStall, now - last);
    last = now;
  }, 1);
  await sleep(20);
  longestStall = 0;
  last = performance.now();

  const startedAt = performance.now();
  const compositor = createGlassCompositor();
  if (!compositor) throw new Error("compositor unavailable");
  const created = performance.now() - startedAt;
  const target = document.createElement("canvas");
  compositor.register({ canvas: target }).update(makeRectInput({ pixelRatio: 2 }));
  if (wait) compositor.flush();
  else await compositor.whenReady();
  // Let the queued draw (if it was not the flush) and one more timer run.
  await sleep(0);
  target.getContext("2d")!.getImageData(0, 0, 1, 1);
  const firstFrame = performance.now() - startedAt;
  longestStall = Math.max(longestStall, performance.now() - last);
  clearInterval(beat);
  const { programs } = getGlassPerfSnapshot();
  compositor.destroy();
  return (
    `create ${created.toFixed(1).padStart(5)} ms | longest stall ${longestStall.toFixed(1).padStart(5)} ms | ` +
    `first frame ${firstFrame.toFixed(1).padStart(6)} ms | programs: blocked ${programs.blockedMs.toFixed(1)} ms, ` +
    `ready after ${programs.readyMs.toFixed(1)} ms, parallel ${programs.parallel}`
  );
}

it("startup cost", async () => {
  const rows: string[] = [];
  rows.push(`cold, background build      ${await measure(false)}`);
  rows.push(`warm, background build      ${await measure(false)}`);
  rows.push(`warm, background build      ${await measure(false)}`);
  rows.push(`warm, flush() waits         ${await measure(true)}`);
  rows.push(`warm, flush() waits         ${await measure(true)}`);
  console.log(`\nSTARTUP\n${rows.join("\n")}\n`);
}, 60_000);
