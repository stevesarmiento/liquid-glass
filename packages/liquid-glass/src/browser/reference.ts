import {
  createWebglGlassRenderer,
  type WebglGlassDrawInput,
  type WebglGlassRenderer,
} from "../render/webgl/renderer";
import { readCanvas, type PixelGrid } from "./pixels";

let reference: WebglGlassRenderer | null = null;

/**
 * Renders a draw input through the standalone WebGL renderer (its own canvas,
 * its own context). This is the reference every other path is compared with.
 *
 * One renderer serves every call: browsers cap live WebGL contexts and evict
 * the OLDEST when the cap is hit (WebKit at 16), so a fresh context per
 * reference would end up killing the context of the compositor under test.
 * If this one is evicted instead, it is simply rebuilt.
 */
export function renderReference(input: WebglGlassDrawInput): PixelGrid {
  if (!reference || reference.isContextLost()) {
    reference?.destroy();
    reference = createWebglGlassRenderer(document.createElement("canvas"));
  }
  if (!reference) throw new Error("WebGL2 unavailable in the test browser");
  // No scene key: never serve one fixture another fixture's cached blur.
  reference.render({ ...input, sceneKey: undefined });
  return readCanvas(reference.canvas);
}
