import { afterEach, describe, expect, it } from "vitest";

import { createGlassCompositor, type GlassCompositor } from "../render/compositor";
import type { WebglGlassDrawInput } from "../render/webgl/renderer";
import { pixelGuardFixtures } from "./fixtures";
import { describePixels, diffPixels, readCanvas, type PixelGrid } from "./pixels";
import { renderReference } from "./reference";

/**
 * Pixel guard. The standalone renderer is the reference path; the shared
 * compositor must produce the SAME pixels for the same draw input — not
 * close, identical. Both run one shader on one GPU, and the glass pass takes
 * its coordinates from the exact pixel position, so where a draw sits in the
 * shared canvas cannot change it. Any "pixel-neutral" change to the
 * compositor has to keep this suite green.
 *
 * (A difference of one step in a few antialiased edge pixels means a draw
 * has started to depend on its position again; anything larger is a real
 * rendering change.)
 *
 * Both kinds of shared canvas are covered: the default (an OffscreenCanvas,
 * snapshotted once per flush) and a DOM canvas (copied from directly), which
 * is what browsers without WebGL2 on OffscreenCanvas get.
 */

const SHARED_CANVAS_KINDS: Array<[string, () => GlassCompositor | null]> = [
  ["offscreen shared canvas (default)", () => createGlassCompositor()],
  ["DOM shared canvas", () => createGlassCompositor({ canvas: document.createElement("canvas") })],
];

let compositor: GlassCompositor | null = null;

afterEach(() => {
  compositor?.destroy();
  compositor = null;
});

async function renderThroughCompositor(input: WebglGlassDrawInput): Promise<PixelGrid> {
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  // The shader programs build in the background in Chrome and Safari.
  expect(await compositor.whenReady()).toBe(true);
  const target = document.createElement("canvas");
  const instance = compositor.register({ canvas: target });
  expect(instance.update(input)).toBe(true);
  // Draws are batched into a microtask at the end of the task.
  await Promise.resolve();
  // A compositor starts with the rect program only. The first merged shape
  // starts the merged program's build and is drawn when that is done;
  // flush() waits for it. For rect shapes there is nothing left to flush.
  compositor.flush();
  const pixels = readCanvas(target);
  instance.destroy();
  return pixels;
}

for (const [kind, create] of SHARED_CANVAS_KINDS) {
  describe(`pixel guard: compositor matches the reference renderer — ${kind}`, () => {
    for (const [label, build] of pixelGuardFixtures()) {
      it(label, async () => {
        compositor = create();
        const input = build();
        const expected = renderReference(input);
        const actual = await renderThroughCompositor(input);

        // The reference itself must be real glass, not an empty buffer.
        const content = describePixels(expected);
        expect(content.opaqueShare).toBeGreaterThan(0.1);
        expect(content.distinctColors).toBeGreaterThan(8);

        const diff = diffPixels(expected, actual, 0);
        expect(diff.sameSize).toBe(true);
        expect(
          diff.firstBad,
          `first differing pixel (maxDelta ${diff.maxDelta}, ${diff.overTolerance} pixels)`,
        ).toBeNull();
        expect(diff.maxDelta).toBe(0);
      });
    }
  });
}
