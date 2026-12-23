import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createGlassNode, type GlassNodeHandle, type GlassNodeOptions } from "../node/glass-node";
import { GlassNode } from "../react/GlassNode";
import { resetSharedGlassCompositorForTests } from "../render/compositor";
import type { GlassCanvasSource } from "../render/cpu/local-canvas";
import { preloadLiquidGlass } from "../scene/preload";
import { resetGlassQualityForTests, setGlassQualityOverride } from "../scene/quality";
import { surfaceViewport } from "../surface/geometry";
import { glassSurfaceLook, surfaceBleed, type GlassSurfaceDraw } from "../surface/look";
import { glassThumbLook, type GlassThumbLens } from "../thumb";
import { makeScene } from "./fixtures";
import { diffPixels, readCanvas, type PixelGrid } from "./pixels";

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

describe("createGlassNode matches the React GlassNode, as one body of glass", () => {
  const surface: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 64, height: 40 }) };
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  let node: GlassNodeHandle | null = null;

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

  const litPixels = (canvas: HTMLCanvasElement | null): number => {
    if (!canvas || canvas.width === 0 || canvas.height === 0) return 0;
    const { data } = readCanvas(canvas);
    let lit = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) lit += 1;
    return lit;
  };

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

  it.each([
    ["on the GPU", {}],
    ["on the CPU canvas", { renderer: "canvas" as const }],
  ])("%s, through a run of changes", async (_name, extra) => {
    host = document.createElement("div");
    host.style.cssText = "position:fixed;left:40px;top:40px;display:flex;gap:160px";
    const reactHost = document.createElement("div");
    const vanillaHost = document.createElement("div");
    for (const each of [reactHost, vanillaHost])
      each.style.cssText = "position:relative;width:64px;height:40px";
    host.append(reactHost, vanillaHost);
    document.body.append(host);

    let current: GlassNodeOptions = { ...BASE, ...extra, surface };
    const reactRoot = createRoot(reactHost);
    root = reactRoot;
    const render = () => flushSync(() => reactRoot.render(createElement(GlassNode, current)));
    render();
    const vanilla = createGlassNode(current);
    node = vanilla;
    vanillaHost.append(vanilla.element);
    const react = () => reactHost.firstElementChild as HTMLElement;

    /** Both drawn; `glass` says whether each is to show glass in its canvas. */
    const same = async (glass: boolean) => {
      await nextFrames(2);
      // The surface's program is built when the first surface asks for it, in the background.
      for (let tries = 0; glass && tries < 150; tries += 1) {
        const lit = [react(), vanilla.element].every((each) => litPixels(each.querySelector("canvas")) > 0);
        if (lit) break;
        await nextFrames(2);
      }
      expect(describeElement(vanilla.element)).toEqual(describeElement(react()));
      const reactCanvas = react().querySelector("canvas");
      const vanillaCanvas = vanilla.element.querySelector("canvas");
      expect(Boolean(reactCanvas)).toBe(glass);
      expect(Boolean(vanillaCanvas)).toBe(glass);
      if (!reactCanvas || !vanillaCanvas) return;
      // The same place on the page, relative to each node.
      const offset = (canvas: HTMLCanvasElement) => {
        const rect = canvas.getBoundingClientRect();
        const parent = canvas.parentElement!.getBoundingClientRect();
        return [rect.left - parent.left, rect.top - parent.top, rect.width, rect.height];
      };
      expect(offset(vanillaCanvas)).toEqual(offset(reactCanvas));
      const expected = readCanvas(reactCanvas);
      expect(litPixels(reactCanvas)).toBeGreaterThan(expected.data.length / 4 / 8);
      const diff = diffPixels(expected, readCanvas(vanillaCanvas), 0);
      expect(diff.sameSize).toBe(true);
      expect(diff.overTolerance, JSON.stringify(diff.firstBad)).toBe(0);
    };
    const update = (next: Partial<GlassNodeOptions>) => {
      current = { ...current, ...next };
      render();
      vanilla.update(next);
    };

    await same(true);
    // Both hide the element that stands in for the glass.
    for (const element of [react(), vanilla.element]) {
      expect(getComputedStyle(element.querySelector(".lg-glass-node__surface")!).display).toBe("none");
    }

    // A press gathers light; the box moves; the content changes.
    update({ surface: { ...surface, light: 1 } });
    await same(true);
    update({ lensX: 120, lensY: 30 });
    await same(true);
    update({ drawSource: sourceFor(4), sourceVersion: 2 });
    await same(true);

    // Off and on again: the element stands in meanwhile.
    update({ disabled: true });
    await same(false);
    for (const element of [react(), vanilla.element]) {
      expect(getComputedStyle(element.querySelector(".lg-glass-node__surface")!).display).not.toBe("none");
    }
    update({ disabled: false });
    await same(true);

    // The page steps its quality down: a surface is drawn all the same.
    setGlassQualityOverride(3);
    await same(true);
    setGlassQualityOverride(null);

    // Back to a lens, and to a surface.
    update({ surface: undefined });
    await same(true);
    update({ surface });
    await same(true);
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

describe("a surface node", () => {
  /** A button, 120 x 48 in the middle of the 240 x 80 scene. */
  const BOX = { left: 60, top: 16, width: 120, height: 48 };
  const OPTIONS: GlassNodeOptions = {
    ...BASE,
    lens: { width: BOX.width, height: BOX.height, radius: 16 },
    lensX: BOX.left,
    lensY: BOX.top,
  };
  const regular: GlassSurfaceDraw = { look: glassSurfaceLook({ width: BOX.width, height: BOX.height }) };
  /** The same node as clear glass: nothing frosts the scene, and nothing tones it. */
  const clear: GlassSurfaceDraw = {
    look: { ...glassSurfaceLook({ material: "clear", width: BOX.width, height: BOX.height }), frost: 0 },
  };
  const BACKENDS = [
    ["on the GPU", {}],
    ["on the CPU canvas", { renderer: "canvas" as const }],
  ] as const;
  let node: GlassNodeHandle | null = null;

  beforeAll(async () => {
    await preloadLiquidGlass();
  });

  afterEach(() => {
    node?.destroy();
    node = null;
    resetGlassQualityForTests();
  });

  /** The pixel ratio a node draws at. */
  const ratio = () => Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  const litPixels = (canvas: HTMLCanvasElement): number => {
    if (canvas.width === 0 || canvas.height === 0) return 0;
    const { data } = readCanvas(canvas);
    let lit = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) lit += 1;
    return lit;
  };

  async function mount(
    options: GlassNodeOptions,
  ): Promise<{ handle: GlassNodeHandle; canvas: HTMLCanvasElement }> {
    const handle = createGlassNode(options);
    node = handle;
    handle.element.style.cssText = `position:fixed;left:40px;top:40px;width:${BOX.width}px;height:${BOX.height}px`;
    document.body.append(handle.element);
    await nextFrames(2);
    const canvas = handle.element.querySelector("canvas");
    if (!canvas) throw new Error("the node has no canvas");
    // The surface's program is built when the first surface asks for it, in
    // the background: the draw waits for it.
    for (let tries = 0; tries < 150 && litPixels(canvas) === 0; tries += 1) await nextFrames(2);
    return { handle, canvas };
  }

  const standInOf = (handle: GlassNodeHandle) =>
    handle.element.querySelector<HTMLElement>(".lg-glass-node__surface")!;
  /** Where the canvas lies on the page, relative to the node. */
  const placeOf = (handle: GlassNodeHandle, canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    const parent = handle.element.getBoundingClientRect();
    return {
      left: rect.left - parent.left,
      top: rect.top - parent.top,
      width: rect.width,
      height: rect.height,
    };
  };

  interface Region {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }
  /** The canvas pixels of the box's inside, `insetX` and `insetY` CSS px in from its edges. */
  function inside(canvas: HTMLCanvasElement, insetX: number, insetY = insetX): Region {
    const scale = canvas.width / parseFloat(canvas.style.width);
    const left = -parseFloat(canvas.style.left || "0");
    const top = -parseFloat(canvas.style.top || "0");
    return {
      x0: Math.ceil((left + insetX) * scale),
      y0: Math.ceil((top + insetY) * scale),
      x1: Math.floor((left + BOX.width - insetX) * scale),
      y1: Math.floor((top + BOX.height - insetY) * scale),
    };
  }
  const luma = (grid: PixelGrid, x: number, y: number): number => {
    const i = (y * grid.width + x) * 4;
    return 0.2126 * grid.data[i] + 0.7152 * grid.data[i + 1] + 0.0722 * grid.data[i + 2];
  };
  /** The least alpha in a region. */
  function leastAlpha(grid: PixelGrid, region: Region): number {
    let least = 255;
    for (let y = region.y0; y < region.y1; y += 1) {
      for (let x = region.x0; x < region.x1; x += 1)
        least = Math.min(least, grid.data[(y * grid.width + x) * 4 + 3]);
    }
    return least;
  }
  /** How much one pixel differs from the next along a row, on average: the detail in a picture. */
  function detail(grid: PixelGrid, region: Region): number {
    let sum = 0;
    let count = 0;
    for (let y = region.y0; y < region.y1; y += 1) {
      for (let x = region.x0; x < region.x1 - 1; x += 1) {
        sum += Math.abs(luma(grid, x + 1, y) - luma(grid, x, y));
        count += 1;
      }
    }
    return sum / count;
  }
  function meanLuma(grid: PixelGrid, region: Region): number {
    let sum = 0;
    let count = 0;
    for (let y = region.y0; y < region.y1; y += 1) {
      for (let x = region.x0; x < region.x1; x += 1) {
        sum += luma(grid, x, y);
        count += 1;
      }
    }
    return sum / count;
  }

  it.each(BACKENDS)("is drawn past its box by the look's bleed, %s", async (_name, extra) => {
    const { handle, canvas } = await mount({ ...OPTIONS, ...extra, surface: regular });
    const bleed = surfaceBleed(regular.look);
    const viewport = surfaceViewport(BOX, regular.look, ratio());

    // Larger than the box by the bleed on every side, on whole device pixels.
    expect(bleed).toBeGreaterThan(2);
    expect(canvas.style.width).toBe(`${viewport.width}px`);
    expect(canvas.style.height).toBe(`${viewport.height}px`);
    expect(canvas.width).toBe(viewport.pixelWidth);
    expect(canvas.height).toBe(viewport.pixelHeight);
    expect(viewport.width).toBeGreaterThanOrEqual(BOX.width + 2 * bleed);
    expect(viewport.width).toBeLessThan(BOX.width + 2 * bleed + 2);
    expect(viewport.height).toBeGreaterThanOrEqual(BOX.height + 2 * bleed);
    // Placed at the negative offset, its corners square: the hairline and the shadow are not clipped.
    expect(canvas.style.left).toBe(`${viewport.left - BOX.left}px`);
    expect(canvas.style.top).toBe(`${viewport.top - BOX.top}px`);
    expect(viewport.left - BOX.left).toBeLessThanOrEqual(-bleed);
    expect(viewport.left - BOX.left).toBeGreaterThan(-bleed - 1);
    expect(getComputedStyle(canvas).borderRadius).toBe("0px");
    const place = placeOf(handle, canvas);
    expect(place.left).toBeCloseTo(viewport.left - BOX.left, 3);
    expect(place.top).toBeCloseTo(viewport.top - BOX.top, 3);
    expect(place.width).toBeCloseTo(viewport.width, 3);
    expect(place.height).toBeCloseTo(viewport.height, 3);

    // All of it is in the canvas: the element that stands in is not shown.
    expect(getComputedStyle(standInOf(handle)).display).toBe("none");
    expect(handle.refracting).toBe(true);

    // Inside the box: opaque glass, edge to edge (the corners are rounded, so in two bands).
    const grid = readCanvas(canvas);
    expect(leastAlpha(grid, inside(canvas, 16, 1))).toBe(255);
    expect(leastAlpha(grid, inside(canvas, 1, 16))).toBe(255);
    // Past it: the faint shadow at most, and nothing at the canvas's corner.
    const scale = canvas.width / viewport.width;
    const boxCorner = inside(canvas, 0);
    const alphaAt = (x: number, y: number) => grid.data[(y * grid.width + x) * 4 + 3];
    expect(alphaAt(0, 0)).toBeLessThan(16);
    expect(alphaAt(Math.floor(boxCorner.x0 - 4 * scale), Math.floor(grid.height / 2))).toBeLessThan(128);
    // The rounded corner cuts the box's own corner off.
    expect(alphaAt(boxCorner.x0, boxCorner.y0)).toBeLessThan(128);
  });

  it.each(BACKENDS)("shows the scene through, frosted, %s", async (_name, extra) => {
    const { handle, canvas } = await mount({ ...OPTIONS, ...extra, surface: regular });
    // Clear of the rim, where the glass bends what is behind it.
    const face = inside(canvas, regular.look.bezel + 1);
    const frosted = readCanvas(canvas);

    handle.update({ surface: clear });
    await nextFrames(3);
    const sharp = readCanvas(canvas);

    // Clear glass shows the scene as it is: its stripes and discs, pixel to pixel.
    expect(detail(sharp, face)).toBeGreaterThan(8);
    // Regular glass shows the same scene with far less of that detail…
    expect(detail(frosted, face)).toBeLessThan(detail(sharp, face) / 4);
    // …but it is the scene all the same, not a flat fill: its colours change across the face.
    const third = Math.floor((face.x1 - face.x0) / 3);
    const leftThird = meanLuma(frosted, { ...face, x1: face.x0 + third });
    const rightThird = meanLuma(frosted, { ...face, x0: face.x1 - third });
    expect(Math.abs(leftThird - rightThird)).toBeGreaterThan(2);
  });

  it.each(BACKENDS)("changes the picture with the light of a press, %s", async (_name, extra) => {
    const { handle, canvas } = await mount({ ...OPTIONS, ...extra, surface: regular });
    const face = inside(canvas, 2, 2);
    const resting = readCanvas(canvas);

    handle.update({ surface: { ...regular, light: 1 } });
    await nextFrames(3);
    const pressed = readCanvas(canvas);

    // Same canvas, same place: only the glass is lighter.
    expect(pressed.width).toBe(resting.width);
    expect(pressed.height).toBe(resting.height);
    expect(meanLuma(pressed, face)).toBeGreaterThan(meanLuma(resting, face) + 8);
    const diff = diffPixels(resting, pressed, 2);
    expect(diff.overTolerance).toBeGreaterThan((BOX.width * BOX.height * ratio() * ratio()) / 2);

    // And the light going out gives the first picture back.
    handle.update({ surface: { ...regular, light: 0 } });
    await nextFrames(3);
    const back = diffPixels(resting, readCanvas(canvas), 0);
    expect(back.overTolerance, JSON.stringify(back.firstBad)).toBe(0);
  });

  it.each(BACKENDS)("goes back to a lens on the box without the surface, %s", async (_name, extra) => {
    const { handle, canvas } = await mount({ ...OPTIONS, ...extra, surface: regular });
    const asSurface = readCanvas(canvas);
    const placed = { left: canvas.style.left, top: canvas.style.top, width: canvas.style.width };

    handle.update({ surface: undefined });
    await nextFrames(3);

    // The same canvas, on the box and of its size, clipped to its corners again.
    expect(handle.element.querySelector("canvas")).toBe(canvas);
    expect(canvas.style.left).toBe("");
    expect(canvas.style.top).toBe("");
    expect(canvas.style.borderRadius).toBe("");
    expect(canvas.style.width).toBe(`${BOX.width}px`);
    expect(canvas.style.height).toBe(`${BOX.height}px`);
    expect(canvas.width).toBe(Math.round(BOX.width * ratio()));
    expect(canvas.height).toBe(Math.round(BOX.height * ratio()));
    const place = placeOf(handle, canvas);
    expect(place.left).toBeCloseTo(0, 3);
    expect(place.top).toBeCloseTo(0, 3);
    expect(place.width).toBeCloseTo(BOX.width, 3);
    // A lens, lit edge to edge, with the node's own surface over it again.
    const asLens = readCanvas(canvas);
    expect(litPixels(canvas)).toBeGreaterThan((asLens.width * asLens.height) / 2);
    expect(getComputedStyle(standInOf(handle)).display).not.toBe("none");
    expect(handle.refracting).toBe(true);

    // And to the surface again: placed as before, the same picture.
    handle.update({ surface: regular });
    await nextFrames(3);
    expect({ left: canvas.style.left, top: canvas.style.top, width: canvas.style.width }).toEqual(placed);
    expect(getComputedStyle(standInOf(handle)).display).toBe("none");
    const again = diffPixels(asSurface, readCanvas(canvas), 0);
    expect(again.sameSize).toBe(true);
    expect(again.overTolerance, JSON.stringify(again.firstBad)).toBe(0);
  });

  it.each(BACKENDS)("lets its element stand in while it is disabled, %s", async (_name, extra) => {
    const { handle } = await mount({ ...OPTIONS, ...extra, surface: regular, tint: "aqua" });

    handle.update({ disabled: true });
    await nextFrames(2);
    expect(handle.element.querySelector("canvas")).toBeNull();
    const standIn = standInOf(handle);
    expect(getComputedStyle(standIn).display).not.toBe("none");
    // On the box, with something to see.
    const rect = standIn.getBoundingClientRect();
    expect(rect.width).toBeCloseTo(BOX.width, 3);
    expect(rect.height).toBeCloseTo(BOX.height, 3);

    handle.update({ disabled: false });
    await nextFrames(3);
    const canvas = handle.element.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(getComputedStyle(standIn).display).toBe("none");
    expect(litPixels(canvas!)).toBeGreaterThan(BOX.width * BOX.height * 0.8);
  });

  // The first surface on a page waits for its program (a couple of frames in Chrome, some thirty
  // in headless WebKit; Firefox builds it on the spot). Its element stands in until the glass lands.
  it("shows its element until the glass is there, on a page whose surface program is not built yet", async () => {
    resetSharedGlassCompositorForTests();
    await preloadLiquidGlass();
    const handle = createGlassNode({ ...OPTIONS, surface: regular });
    node = handle;
    handle.element.style.cssText = `position:fixed;left:40px;top:40px;width:${BOX.width}px;height:${BOX.height}px`;
    document.body.append(handle.element);
    const canvas = handle.element.querySelector("canvas")!;

    for (let frame = 1; frame <= 300; frame += 1) {
      await nextFrames(1);
      if (litPixels(canvas) > 0) break;
      // A frame with nothing in the canvas yet: the element is what there is to see.
      expect(getComputedStyle(standInOf(handle)).display, `frame ${frame}`).not.toBe("none");
    }
    expect(litPixels(canvas)).toBeGreaterThan(0);
    expect(getComputedStyle(standInOf(handle)).display).toBe("none");
  });
});
