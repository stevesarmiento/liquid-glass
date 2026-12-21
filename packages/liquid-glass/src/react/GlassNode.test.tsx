import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import { resolveNodeLens } from "../node/derive";
import type { GlassNodePaint } from "../node/painter";
import { resetGlassQualityForTests, setGlassQualityOverride } from "../scene/quality";
import { GlassNode, type GlassNodeProps } from "./GlassNode";

// What GlassNode asks the shared painter for. The painter itself, and the
// pixels, are covered by node/painter.test.ts and the real-browser suite.
const fakes = vi.hoisted(() => ({
  painters: [] as Array<{
    onFallback: () => void;
    webglOk: boolean;
    paintWebgl: ReturnType<typeof vi.fn>;
    paintCpu: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../node/painter", () => ({
  createGlassNodePainter: (options: { onFallback: () => void }) => {
    const painter = {
      onFallback: options.onFallback,
      webglOk: true,
      paintWebgl: vi.fn(() => painter.webglOk),
      paintCpu: vi.fn(),
      release: vi.fn(),
    };
    fakes.painters.push(painter);
    return painter;
  },
}));

const drawSource = vi.fn();
const BASE: GlassNodeProps = {
  lens: { width: 64, height: 40, radius: 20 },
  sourceWidth: 240,
  sourceHeight: 80,
  lensX: 88,
  lensY: 20,
  drawSource,
  sourceVersion: 1,
  // The canvas path whatever the browser.
  renderer: "webgl",
};

describe("GlassNode and the shared painter", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    fakes.painters.length = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    act(() => resetGlassQualityForTests());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  const render = (props: Partial<GlassNodeProps> = {}) =>
    act(() => {
      root.render(<GlassNode {...BASE} {...props} />);
    });
  const painter = () => fakes.painters[fakes.painters.length - 1];
  const webglPaints = () => painter().paintWebgl.mock.calls as Array<[HTMLCanvasElement, GlassNodePaint]>;
  const cpuPaints = () => painter().paintCpu.mock.calls as Array<[HTMLCanvasElement, GlassNodePaint]>;
  const lastWebgl = () => webglPaints()[webglPaints().length - 1][1];

  it("paints its canvas from its props", () => {
    render({ sourceZoom: 0.8 });

    expect(fakes.painters).toHaveLength(1);
    expect(webglPaints()).toHaveLength(1);
    const [canvas, paint] = webglPaints()[0];
    expect(canvas).toBe(host.querySelector("canvas.lg-glass-node__canvas"));
    expect(paint.lens).toEqual(resolveNodeLens(BASE.lens, 0, window.devicePixelRatio || 1));
    expect(paint.mapLens).toBe(paint.lens);
    expect(paint).toMatchObject({
      sourceWidth: 240,
      sourceHeight: 80,
      lensX: 88,
      lensY: 20,
      source: drawSource,
      sourceZoom: 0.8,
      // Names the content, so a moved lens does not redraw or re-blur the scene.
      sceneKey: "v:1|88,20|z:0.8",
    });
  });

  it("has no scene key without a source version", () => {
    render({ sourceVersion: undefined });

    expect(lastWebgl().sceneKey).toBeUndefined();
  });

  it("keeps one painter across renders, and releases it on unmount", () => {
    render();
    render({ lensX: 100 });

    expect(fakes.painters).toHaveLength(1);
    expect(webglPaints()).toHaveLength(2);
    expect(painter().release).not.toHaveBeenCalled();

    act(() => root.render(null));
    expect(painter().release).toHaveBeenCalledTimes(1);
  });

  it("follows the quality governor: a smaller map at level 1, no chroma at level 2", () => {
    render({ lens: { width: 320, height: 200, radius: 20, chroma: 0.6 } });
    const full = lastWebgl().lens.mapSize;
    expect(lastWebgl().lens.chroma).toBe(0.6);

    act(() => setGlassQualityOverride(1));
    expect(lastWebgl().lens.mapSize).toBe(full / 2);
    expect(lastWebgl().lens.chroma).toBe(0.6);

    act(() => setGlassQualityOverride(2));
    expect(lastWebgl().lens.mapSize).toBe(full / 2);
    expect(lastWebgl().lens.chroma).toBe(0);
  });

  it("ignores the governor with adaptiveQuality off", () => {
    act(() => setGlassQualityOverride(2));

    render({ adaptiveQuality: false, lens: { width: 64, height: 40, radius: 20, chroma: 0.6 } });

    expect(lastWebgl().lens.chroma).toBe(0.6);
  });

  it("looks the map up at a coarser size during a resize burst", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sized = (width: number) => ({ lens: { width, height: 40, radius: 20 } });
    render();
    render(sized(70));
    expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
    vi.advanceTimersByTime(16);

    render(sized(78));

    expect(lastWebgl().lens.width).toBe(78);
    expect(lastWebgl().mapLens).toEqual(
      normalizeLensParams({
        ...lastWebgl().lens,
        width: quantizeLensSizeUp(78),
        height: quantizeLensSizeUp(40),
      }),
    );

    // Settled: one more draw, at the exact size.
    const paints = webglPaints().length;
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(webglPaints()).toHaveLength(paints + 1);
    expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
  });

  it("takes the next draw to the CPU when the GPU cannot draw, and stays there", () => {
    render();
    painter().webglOk = false;

    render({ lensX: 100 });

    expect(webglPaints()).toHaveLength(2);
    expect(cpuPaints()).toHaveLength(1);
    expect(cpuPaints()[0][1].lensX).toBe(100);

    painter().webglOk = true;
    render({ lensX: 110 });
    expect(webglPaints()).toHaveLength(2);
    expect(cpuPaints()).toHaveLength(2);
  });

  it("redraws on the CPU when the compositor fails for good later on", () => {
    render();

    act(() => painter().onFallback());

    expect(cpuPaints()).toHaveLength(1);
  });

  it('renderer "canvas" draws on the CPU only', () => {
    render({ renderer: "canvas" });

    expect(cpuPaints()).toHaveLength(1);
    expect(webglPaints()).toHaveLength(0);
  });
});
