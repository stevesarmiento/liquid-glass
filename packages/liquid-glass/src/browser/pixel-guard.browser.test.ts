import { afterEach, describe, expect, it } from "vitest";

import { createGlassCompositor, type GlassCompositor } from "../render/compositor";
import { createWebglGlassRenderer, type WebglGlassDrawInput } from "../render/webgl/renderer";
import { pixelGuardFixtures } from "./fixtures";
import { describePixels, diffPixels, readCanvas, type PixelGrid } from "./pixels";

/**
 * Pixel guard. The standalone renderer is the reference path; the shared
 * compositor must produce the same pixels for the same draw input, within one
 * channel step. Any "pixel-neutral" change to the compositor has to keep this
 * suite green.
 */

function renderReference(input: WebglGlassDrawInput): PixelGrid {
  const canvas = document.createElement("canvas");
  const renderer = createWebglGlassRenderer(canvas);
  if (!renderer) throw new Error("WebGL2 unavailable in the test browser");
  renderer.render(input);
  const pixels = readCanvas(canvas);
  renderer.destroy();
  return pixels;
}

let compositor: GlassCompositor | null = null;

afterEach(() => {
  compositor?.destroy();
  compositor = null;
});

async function renderThroughCompositor(input: WebglGlassDrawInput): Promise<PixelGrid> {
  compositor ??= createGlassCompositor();
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  const target = document.createElement("canvas");
  const instance = compositor.register({ canvas: target });
  expect(instance.update(input)).toBe(true);
  // Harmless today (update draws synchronously); required once draws batch.
  await Promise.resolve();
  const pixels = readCanvas(target);
  instance.destroy();
  return pixels;
}

describe("pixel guard: compositor matches the reference renderer", () => {
  for (const [label, build] of pixelGuardFixtures()) {
    it(label, async () => {
      const input = build();
      const expected = renderReference(input);
      const actual = await renderThroughCompositor(input);

      // The reference itself must be real glass, not an empty buffer.
      const content = describePixels(expected);
      expect(content.opaqueShare).toBeGreaterThan(0.1);
      expect(content.distinctColors).toBeGreaterThan(8);

      const diff = diffPixels(expected, actual, 1);
      expect(diff.sameSize).toBe(true);
      expect(diff.firstBad, `first pixel over tolerance (maxDelta ${diff.maxDelta})`).toBeNull();
      expect(diff.maxDelta).toBeLessThanOrEqual(1);
    });
  }
});
