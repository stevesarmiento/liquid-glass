import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createGlassNode, type GlassNodeHandle, type GlassNodeOptions } from "../node/glass-node";
import { GlassNode } from "../react/GlassNode";
import type { GlassCanvasSource } from "../render/cpu/local-canvas";
import { preloadLiquidGlass } from "../scene/preload";
import { resetGlassQualityForTests, setGlassQualityOverride } from "../scene/quality";
import { glassThumbLook, type GlassThumbLens } from "../thumb";
import { makeScene } from "./fixtures";
import { diffPixels, readCanvas } from "./pixels";

/**
 * `createGlassNode` against the React `GlassNode`, in a real browser: the
 * same options must give the same element and the same pixels, at the start
 * and after every change. The two share their maths and their painter; this
 * is what keeps the wiring around them from drifting apart.
 */

const nextFrames = (count: number) =>
  new Promise<void>((resolve) => {
    let left = count;
    const step = () => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const scenes = new Map<number, HTMLCanvasElement>();
/** A busy scene, drawn at the node's source size; `seed` picks which. */
const sourceFor =
  (seed: number): GlassCanvasSource =>
  ({ ctx, metrics }) => {
    let scene = scenes.get(seed);
    if (!scene) scenes.set(seed, (scene = makeScene(240, 80, seed)));
    ctx.drawImage(scene, 0, 0, metrics.sourceWidth, metrics.sourceHeight);
  };

const BASE: GlassNodeOptions = {
  lens: { width: 64, height: 40, radius: 20 },
  sourceWidth: 240,
  sourceHeight: 80,
  lensX: 88,
  lensY: 20,
  drawSource: sourceFor(1),
  sourceVersion: 1,
};

interface Pair {
  react: HTMLElement;
  vanilla: HTMLElement;
  update(next: Partial<GlassNodeOptions>): Promise<void>;
}

describe("createGlassNode matches the React GlassNode", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  let node: GlassNodeHandle | null = null;

  // The page's shader programs build in the background, and a node shows
  // its surface alone until they are there. Have them built before the
  // first comparison, so every test compares refracted pixels.
  beforeAll(async () => {
    await preloadLiquidGlass();
  });

  afterEach(() => {
    flushSync(() => root?.unmount());
    root = null;
    node?.destroy();
    node = null;
    host?.remove();
    host = null;
    resetGlassQualityForTests();
  });

  /** Both nodes drawn and their compositor flush done. */
  const settled = async () => {
    await nextFrames(2);
    await Promise.resolve();
  };

  async function mount(options: GlassNodeOptions): Promise<Pair> {
    host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;display:flex;gap:16px";
    const reactHost = document.createElement("div");
    const vanillaHost = document.createElement("div");
    host.append(reactHost, vanillaHost);
    document.body.append(host);

    let current = { ...options };
    const reactRoot = createRoot(reactHost);
    root = reactRoot;
    const render = () => flushSync(() => reactRoot.render(createElement(GlassNode, current)));
    render();
    const vanilla = createGlassNode(current);
    node = vanilla;
    vanillaHost.append(vanilla.element);
    await settled();

    return {
      react: reactHost.firstElementChild as HTMLElement,
      vanilla: vanilla.element,
      async update(next) {
        current = { ...current, ...next };
        render();
        vanilla.update(next);
        await settled();
      },
    };
  }

  /** An element's inline style as a map, so declaration order does not matter. */
  function styleOf(element: HTMLElement): Record<string, string> {
    const out: Record<string, string> = {};
    for (let i = 0; i < element.style.length; i += 1) {
      const name = element.style.item(i);
      out[name] = element.style.getPropertyValue(name).trim();
    }
    return out;
  }

  function describeElement(element: Element): unknown {
    return {
      tag: element.tagName,
      className: element.className,
      ariaHidden: element.getAttribute("aria-hidden"),
      style: styleOf(element as HTMLElement),
      size: element instanceof HTMLCanvasElement ? [element.width, element.height] : null,
      children: Array.from(element.children, describeElement),
    };
  }

  function expectSame(pair: Pair, expectCanvas: boolean): void {
    expect(describeElement(pair.vanilla)).toEqual(describeElement(pair.react));
    const reactCanvas = pair.react.querySelector("canvas");
    const vanillaCanvas = pair.vanilla.querySelector("canvas");
    expect(Boolean(reactCanvas)).toBe(expectCanvas);
    expect(Boolean(vanillaCanvas)).toBe(expectCanvas);
    if (!reactCanvas || !vanillaCanvas) return;

    const expected = readCanvas(reactCanvas);
    const actual = readCanvas(vanillaCanvas);
    // Not a blank canvas on both sides.
    let lit = 0;
    for (let i = 3; i < expected.data.length; i += 4) if (expected.data[i] > 0) lit += 1;
    expect(lit).toBeGreaterThan(expected.data.length / 8);
    const diff = diffPixels(expected, actual, 0);
    expect(diff.sameSize).toBe(true);
    expect(diff.overTolerance, JSON.stringify(diff.firstBad)).toBe(0);
  }

  it.each([
    ["on the GPU", {}],
    ["on the CPU canvas", { renderer: "canvas" as const }],
    ["asked for WebGL by name", { renderer: "webgl" as const }],
    [
      "with a named tint, a tone, extra classes and a surface blur",
      {
        tint: "aqua" as const,
        surfaceTone: "dark" as const,
        className: "thumb",
        surfaceClassName: "thumb-surface",
        surfaceBlur: 4,
      },
    ],
    ["with a custom tint", { tint: { color: "#6fd7d0", opacity: 0.3, highlightOpacity: 0.6 } }],
    ["with a zoomed-out source", { sourceZoom: 0.8 }],
    [
      "with a pinned map size, chroma and blur",
      {
        lens: { width: 96, height: 48, radius: 18, mapSize: 128, chroma: 0.8, blur: 6 },
      },
    ],
    ["with no source version", { sourceVersion: undefined }],
    ["with default lens and tint", { lens: undefined }],
  ])("%s", async (_name, options) => {
    const pair = await mount({ ...BASE, ...options });

    expectSame(pair, true);
  });

  it.each([
    ["disabled", { disabled: true }],
    ["with nothing to draw from", { sourceWidth: 0 }],
  ])("%s: the surface alone", async (_name, options) => {
    const pair = await mount({ ...BASE, ...options });

    expectSame(pair, false);
  });

  it.each([1, 2, 3] as const)("at quality level %i", async (level) => {
    setGlassQualityOverride(level);

    const pair = await mount(BASE);

    expectSame(pair, level < 3);
  });

  it("through a run of changes", async () => {
    const pair = await mount(BASE);
    expectSame(pair, true);

    // The lens slides.
    await pair.update({ lensX: 120 });
    expectSame(pair, true);
    await pair.update({ lensX: 12, lensY: 30 });
    expectSame(pair, true);

    // The content changes.
    await pair.update({ drawSource: sourceFor(4), sourceVersion: 2 });
    expectSame(pair, true);

    // The optics change (a press): same map size, new scales.
    await pair.update({ lens: { width: 64, height: 40, radius: 20, scaleX: 70, scaleY: 70, glow: 0.4 } });
    expectSame(pair, true);

    // The tint changes: no redraw, new surface.
    await pair.update({ tint: "rose" });
    expectSame(pair, true);

    // Off and on again.
    await pair.update({ disabled: true });
    expectSame(pair, false);
    await pair.update({ disabled: false });
    expectSame(pair, true);

    // To the CPU and back.
    await pair.update({ renderer: "canvas" });
    expectSame(pair, true);
    await pair.update({ renderer: "auto" });
    expectSame(pair, true);
  });

  it("through a resize burst, once it has settled", async () => {
    const pair = await mount(BASE);

    for (const width of [70, 78, 86, 94, 102]) {
      await pair.update({ lens: { width, height: 40, radius: 20 } });
    }
    // Past the settle time: both are back on the exact-size map.
    await wait(200);
    await settled();

    expectSame(pair, true);
  });

  it("when the quality level changes under them", async () => {
    const pair = await mount(BASE);

    setGlassQualityOverride(2);
    await settled();
    expectSame(pair, true);

    setGlassQualityOverride(3);
    await settled();
    expectSame(pair, false);

    setGlassQualityOverride(null);
    await settled();
    expectSame(pair, true);
  });
});

describe("a thumb node while the page is at a lower quality level", () => {
  const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
  let node: GlassNodeHandle | null = null;

  beforeAll(async () => {
    await preloadLiquidGlass();
  });

  afterEach(() => {
    node?.destroy();
    node = null;
    resetGlassQualityForTests();
  });

  it.each([
    ["on the GPU", {}],
    ["on the CPU canvas", { renderer: "canvas" as const }],
  ])("draws the same lens at every level, %s", async (_name, extra) => {
    const handle = createGlassNode({ ...BASE, ...extra, thumb });
    node = handle;
    handle.element.style.cssText = "position:fixed;left:40px;top:40px";
    document.body.append(handle.element);
    await nextFrames(2);

    const canvas = handle.element.querySelector("canvas");
    if (!canvas) throw new Error("the thumb has no canvas at full quality");
    const litPixels = (): number => {
      const { data } = readCanvas(canvas);
      let lit = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) lit += 1;
      return lit;
    };
    // The thumb's program is built when the first thumb asks for it, in the
    // background: the draw waits for it.
    for (let tries = 0; tries < 150 && litPixels() === 0; tries += 1) await nextFrames(2);
    const full = readCanvas(canvas);
    expect(litPixels()).toBeGreaterThan(full.data.length / 16);

    for (const level of [1, 2, 3] as const) {
      setGlassQualityOverride(level);
      // A press goes on: the lens is asked to draw again at this level.
      handle.invalidate();
      await nextFrames(2);

      expect(handle.refracting).toBe(true);
      expect(handle.element.querySelector("canvas")).toBe(canvas);
      const diff = diffPixels(full, readCanvas(canvas), 0);
      expect(diff.sameSize).toBe(true);
      expect(diff.overTolerance, `level ${level}: ${JSON.stringify(diff.firstBad)}`).toBe(0);
    }
  });
});
