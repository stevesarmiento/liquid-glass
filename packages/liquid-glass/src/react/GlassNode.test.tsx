import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import { resolveNodeLens } from "../node/derive";
import type { GlassNodePaint } from "../node/painter";
import { resolveGlassTint, withTintBackgroundAlpha } from "../render/tints";
import { resetGlassQualityForTests, setGlassQualityOverride } from "../scene/quality";
import { glassSurfaceLook, type GlassSurfaceDraw } from "../surface/look";
import { glassThumbTint } from "../thumb/tint";
import { GlassNode, type GlassNodeProps } from "./GlassNode";

// What GlassNode asks the shared painter for. The painter itself, and the
// pixels, are covered by node/painter.test.ts and the real-browser suite.
const fakes = vi.hoisted(() => ({
  painters: [] as Array<{
    onFallback: () => void;
    /** Glass lands in the canvas: what the compositor says when it copies a draw in. */
    onDraw: () => void;
    webglOk: boolean;
    paintWebgl: ReturnType<typeof vi.fn>;
    paintCpu: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  }>,
  mapUrls: 0,
  /** The page is still building the program a draw needs: draws are queued, and land later. */
  building: false,
}));

vi.mock("../node/painter", () => ({
  createGlassNodePainter: (options: { onFallback: () => void; onDraw?: () => void }) => {
    const painter = {
      onFallback: options.onFallback,
      onDraw: () => options.onDraw?.(),
      webglOk: true,
      // A draw lands at once, unless the page is still building the program it needs.
      paintWebgl: vi.fn(() => {
        if (painter.webglOk && !fakes.building) options.onDraw?.();
        return painter.webglOk;
      }),
      paintCpu: vi.fn(() => options.onDraw?.()),
      release: vi.fn(),
    };
    fakes.painters.push(painter);
    return painter;
  },
}));

// The SVG path's map image needs a 2D context, which jsdom does not have.
vi.mock("../render/svg/map-url-cache", () => ({
  getCachedDisplacementMapPngUrl: () => {
    fakes.mapUrls += 1;
    return "data:image/png;base64,AAAA";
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
    fakes.mapUrls = 0;
    fakes.building = false;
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

  describe("a surface", () => {
    const surface: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 64, height: 40 }) };
    const lit = (light: number): GlassSurfaceDraw => ({ ...surface, light });
    const SAFARI =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    const canvasOf = () => host.querySelector("canvas.lg-glass-node__canvas");
    /** The node's surface element: what stands in where glass cannot be drawn. */
    const standIn = () => host.querySelector<HTMLElement>(".lg-glass-node__surface")!;
    const background = () => standIn().style.getPropertyValue("--lg-glass-bg");
    /** The page's reduced-transparency setting, and the listeners that follow it. */
    const stubTransparency = (reduced: boolean) => {
      const listeners: Array<(event: MediaQueryListEvent) => void> = [];
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: reduced && query.includes("prefers-reduced-transparency"),
        media: query,
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          listeners.push(listener);
        },
        removeEventListener: () => undefined,
      }));
      return (matches: boolean) =>
        act(() => {
          for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
        });
    };
    let userAgent: ReturnType<typeof vi.spyOn> | null = null;
    const onSafari = () => {
      userAgent = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(SAFARI);
    };

    afterEach(() => {
      userAgent?.mockRestore();
      userAgent = null;
    });

    it("is handed to the painter with every draw", () => {
      render({ surface });

      expect(webglPaints()).toHaveLength(1);
      expect(lastWebgl().surface).toBe(surface);
      // The scene is keyed without the box's place: it is the same wherever the box is in it.
      expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");
      expect(lastWebgl().lens).toEqual(resolveNodeLens(BASE.lens, 0, window.devicePixelRatio || 1));

      render({ surface, lensX: 100 });
      expect(webglPaints()).toHaveLength(2);
      expect(lastWebgl().surface).toBe(surface);
      expect(lastWebgl().sceneKey).toBe("v:1|0,0|z:1");

      // Zoomed, by the box's centre: the zoom is about it.
      render({ surface, lensX: 100, sourceZoom: 0.8 });
      expect(lastWebgl().sceneKey).toBe("v:1|132,40|z:0.8");
      // And a lens node goes by its corner, as ever.
      render({ lensX: 100, sourceZoom: 0.8 });
      expect(lastWebgl().sceneKey).toBe("v:1|100,20|z:0.8");
    });

    it("a node without one hands none on", () => {
      render();

      expect(lastWebgl().surface).toBeUndefined();
    });

    describe("the canvas renderer", () => {
      it('is used with renderer "svg": the SVG filter has no such pass', () => {
        render({ surface, renderer: "svg" });

        expect(canvasOf()).not.toBeNull();
        expect(host.querySelector("svg")).toBeNull();
        // One draw, into that canvas, on the GPU or the CPU.
        const paints = [...webglPaints(), ...cpuPaints()];
        expect(paints).toHaveLength(1);
        expect(paints[0][0]).toBe(canvasOf());
        expect(paints[0][1].surface).toBe(surface);
        // No map image is made for a filter that is not there.
        expect(fakes.mapUrls).toBe(0);
      });

      it('without a surface, renderer "svg" paints nothing in a canvas', () => {
        render({ renderer: "svg" });

        expect(canvasOf()).toBeNull();
        expect(fakes.painters).toHaveLength(0);
      });

      it.each([
        ["on Safari", true, "svg" as const],
        ["on Safari, left to choose", true, "auto" as const],
        ["elsewhere", false, "svg" as const],
        ["elsewhere, left to choose", false, "auto" as const],
      ])("is used %s when sourceChildren are given too", (_name, safari, renderer) => {
        if (safari) onSafari();
        render({ surface, renderer, sourceChildren: <i className="live" /> });

        expect(canvasOf()).not.toBeNull();
        // None of the SVG path: no filter, no live copy of the children.
        expect(host.querySelector("svg")).toBeNull();
        expect(host.querySelector(".lg-glass-node__content")).toBeNull();
        expect(host.querySelector(".live")).toBeNull();
        const paints = [...webglPaints(), ...cpuPaints()];
        expect(paints).toHaveLength(1);
        expect(paints[0][0]).toBe(canvasOf());
        expect(paints[0][1].surface).toBe(surface);
        expect(standIn().style.display).toBe("none");
        expect(fakes.mapUrls).toBe(0);
      });

      it("without a surface, sourceChildren go through the SVG filter where it is the one to use", () => {
        render({ renderer: "auto", sourceChildren: <i className="live" /> });

        expect(canvasOf()).toBeNull();
        expect(host.querySelector("svg filter")).not.toBeNull();
        expect(host.querySelector(".lg-glass-node__content .live")).not.toBeNull();
        expect(host.querySelector("svg feImage")?.getAttribute("href")).toBe("data:image/png;base64,AAAA");
        expect(fakes.mapUrls).toBe(1);
        expect(fakes.painters).toHaveLength(0);
      });

      it("without a surface, Safari left to choose already draws a canvas source in the canvas", () => {
        onSafari();
        render({ renderer: "auto", sourceChildren: <i className="live" /> });

        expect(canvasOf()).not.toBeNull();
        expect(host.querySelector(".live")).toBeNull();
        expect(lastWebgl().surface).toBeUndefined();
        expect(standIn().style.display).toBe("");
      });

      it("goes back to the SVG filter when the surface is taken away", () => {
        const sourceChildren = <i className="live" />;
        render({ surface, renderer: "auto", sourceChildren });
        expect(canvasOf()).not.toBeNull();

        render({ renderer: "auto", sourceChildren });

        expect(canvasOf()).toBeNull();
        expect(host.querySelector(".lg-glass-node__content .live")).not.toBeNull();
        expect(standIn().style.display).toBe("");
      });

      it('draws on the GPU with "auto" and "webgl", and on the CPU alone with "canvas"', () => {
        render({ surface, renderer: "auto" });
        expect(webglPaints()).toHaveLength(1);
        render({ surface, renderer: "webgl" });
        expect(webglPaints()).toHaveLength(1);
        expect(cpuPaints()).toHaveLength(0);

        render({ surface, renderer: "canvas" });
        expect(webglPaints()).toHaveLength(1);
        expect(cpuPaints()).toHaveLength(1);
        expect(cpuPaints()[0][1].surface).toBe(surface);
      });
    });

    describe("needs drawSource", () => {
      it("without one nothing is drawn, and the element stands in", () => {
        render({ surface, drawSource: undefined });

        expect(canvasOf()).toBeNull();
        expect(fakes.painters).toHaveLength(0);
        expect(standIn().style.display).toBe("");
      });

      it("sourceChildren alone do not bring the SVG filter back", () => {
        render({ surface, drawSource: undefined, renderer: "auto", sourceChildren: <i className="live" /> });

        expect(canvasOf()).toBeNull();
        expect(host.querySelector("svg")).toBeNull();
        expect(host.querySelector(".live")).toBeNull();
        expect(fakes.painters).toHaveLength(0);
        expect(standIn().style.display).toBe("");
      });

      it("is drawn, and the element hidden, once one is given", () => {
        render({ surface, drawSource: undefined });

        render({ surface });

        expect(webglPaints()).toHaveLength(1);
        expect(lastWebgl().surface).toBe(surface);
        expect(standIn().style.display).toBe("none");
      });
    });

    describe("the quality governor", () => {
      it("keeps drawing at every quality level, with the lens it was given", () => {
        const lens = { width: 320, height: 200, radius: 20, chroma: 0.6 };
        render({ surface, lens, tint: "aqua" });
        const { mapSize } = lastWebgl().lens;

        for (const level of [1, 2, 3] as const) {
          act(() => setGlassQualityOverride(level));
          // A change of level is no reason to draw.
          expect(webglPaints()).toHaveLength(level);
          render({ surface: lit(level / 4), lens, tint: "aqua" });

          expect(canvasOf()).not.toBeNull();
          expect(webglPaints()).toHaveLength(level + 1);
          expect(lastWebgl().surface).toEqual(lit(level / 4));
          expect(lastWebgl().lens.mapSize).toBe(mapSize);
          expect(lastWebgl().lens.chroma).toBe(0.6);
          expect(standIn().style.display).toBe("none");
          expect(background()).toBe(resolveGlassTint("aqua").background);
        }
      });

      it("a surface mounted while the page is already at level 3 is drawn all the same", () => {
        act(() => setGlassQualityOverride(3));

        render({ surface });

        expect(webglPaints()).toHaveLength(1);
        expect(standIn().style.display).toBe("none");
      });

      it("goes back to the page's quality level when the surface is taken away", () => {
        act(() => setGlassQualityOverride(3));
        render({ surface, tint: "aqua" });

        render({ tint: "aqua" });
        expect(canvasOf()).toBeNull();
        expect(standIn().style.display).toBe("");
        expect(background()).toBe(withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background);

        render({ surface, tint: "aqua" });
        expect(canvasOf()).not.toBeNull();
        expect(standIn().style.display).toBe("none");
        expect(lastWebgl().surface).toBe(surface);
      });

      it("the lens that takes its place is stepped down as the level says", () => {
        const lens = { width: 64, height: 40, radius: 20, chroma: 0.6 };
        act(() => setGlassQualityOverride(2));
        render({ surface, lens });
        expect(lastWebgl().lens.chroma).toBe(0.6);

        render({ lens });

        expect(lastWebgl().surface).toBeUndefined();
        expect(lastWebgl().lens.chroma).toBe(0);
      });
    });

    describe("redrawing", () => {
      it("redraws when the surface's light, alpha, look or tint changes", () => {
        render({ surface });

        render({ surface: lit(0.5) });
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface?.light).toBe(0.5);

        render({ surface: { ...lit(0.5), alpha: 0.5 } });
        expect(webglPaints()).toHaveLength(3);
        expect(lastWebgl().surface?.alpha).toBe(0.5);

        const frosted = { ...surface.look, frost: 4 };
        render({ surface: { ...lit(0.5), alpha: 0.5, look: frosted } });
        expect(webglPaints()).toHaveLength(4);
        expect(lastWebgl().surface?.look.frost).toBe(4);

        const tint = glassThumbTint("rose");
        render({ surface: { ...lit(0.5), alpha: 0.5, look: frosted, tint } });
        expect(webglPaints()).toHaveLength(5);
        expect(lastWebgl().surface?.tint).toBe(tint);
      });

      it("does not redraw for a surface that says the same thing in a new object", () => {
        render({ surface });

        render({ surface: { ...surface, look: { ...surface.look } } });
        render({ surface: JSON.parse(JSON.stringify(surface)) as GlassSurfaceDraw });

        expect(webglPaints()).toHaveLength(1);
      });

      it("hands the newest surface on with the next draw, whatever brought it about", () => {
        render({ surface });
        const copy = { ...surface, look: { ...surface.look } };
        render({ surface: copy });
        expect(webglPaints()).toHaveLength(1);

        render({ surface: copy, lensX: 100 });

        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toBe(copy);
      });

      it("redraws as a lens when the surface is taken away, and as a surface when one is given", () => {
        render({ surface });

        render();
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toBeUndefined();
        expect(standIn().style.display).toBe("");

        render({ surface });
        expect(webglPaints()).toHaveLength(3);
        expect(lastWebgl().surface).toBe(surface);
        expect(standIn().style.display).toBe("none");
      });

      it("never quantizes the lens while the box grows: there is no map to save", () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
        render({ surface });

        for (const width of [70, 78, 86]) {
          render({ surface, lens: { width, height: 40, radius: 20 } });
          vi.advanceTimersByTime(16);
          expect(lastWebgl().lens.width).toBe(width);
          expect(lastWebgl().mapLens).toBe(lastWebgl().lens);
        }
        expect(webglPaints()).toHaveLength(4);
        // No settle waiting to redraw.
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        expect(webglPaints()).toHaveLength(4);
      });

      it("draws each size of a growing box as it comes", () => {
        render({ surface });

        for (const width of [70, 78, 86]) {
          render({ surface, lens: { width, height: 40, radius: 20 } });
          expect(lastWebgl().lens).toMatchObject({ width, height: 40, radius: 20 });
          expect(lastWebgl().surface).toBe(surface);
        }
        expect(webglPaints()).toHaveLength(4);
      });

      it("takes the next draw to the CPU with the surface when the GPU cannot draw, and stays there", () => {
        render({ surface });
        painter().webglOk = false;

        render({ surface: lit(1) });

        expect(webglPaints()).toHaveLength(2);
        expect(cpuPaints()).toHaveLength(1);
        expect(cpuPaints()[0][1].surface).toEqual(lit(1));
        expect(standIn().style.display).toBe("none");

        painter().webglOk = true;
        render({ surface: lit(0.5) });
        expect(webglPaints()).toHaveLength(2);
        expect(cpuPaints()).toHaveLength(2);
        expect(cpuPaints()[1][1].surface).toEqual(lit(0.5));
      });

      it("redraws on the CPU with the surface when the compositor fails for good later on", () => {
        render({ surface });

        act(() => painter().onFallback());

        expect(cpuPaints()).toHaveLength(1);
        expect(cpuPaints()[0][1].surface).toBe(surface);
      });
    });

    describe("the element that stands in for it", () => {
      it("is shown until the glass is in the canvas: the first surface on a page waits for its program", () => {
        fakes.building = true;
        render({ surface });
        expect(webglPaints()).toHaveLength(1);
        expect(standIn().style.display).toBe("");
        // Other changes while it waits leave it there.
        render({ surface: lit(0.5) });
        expect(standIn().style.display).toBe("");

        act(() => painter().onDraw());
        expect(standIn().style.display).toBe("none");
        // And it stays away from then on, whatever is drawn next.
        render({ surface: lit(1) });
        expect(standIn().style.display).toBe("none");
      });

      it("waits again for the glass after the node was off", () => {
        render({ surface });
        expect(standIn().style.display).toBe("none");
        render({ surface, disabled: true });
        fakes.building = true;
        render({ surface });
        expect(standIn().style.display).toBe("");
        act(() => painter().onDraw());
        expect(standIn().style.display).toBe("none");
      });

      it("goes the moment the glass lands, ahead of the render that records it", () => {
        fakes.building = true;
        render({ surface });
        const element = standIn();

        act(() => {
          painter().onDraw();
          // Not rendered again yet, and already away: the element and the glass never both show nothing.
          expect(element.style.display).toBe("none");
        });
        expect(standIn()).toBe(element);
        expect(element.style.display).toBe("none");
      });

      it("comes back if the node goes off in the same breath as its glass lands", () => {
        fakes.building = true;
        render({ surface });

        act(() => {
          painter().onDraw();
          render({ surface, disabled: true });
        });
        expect(standIn().style.display).toBe("");
      });

      it("a lens's glass landing leaves an element its owner hid alone", () => {
        render();
        standIn().style.display = "none";
        act(() => painter().onDraw());
        render({ lensX: 3 });
        // Put back only because nothing says it should be hidden: the node owns that style.
        expect(standIn().style.display).toBe("");
      });

      it("waits again for the glass of a surface that was taken away and given back", () => {
        render({ surface });
        render();
        fakes.building = true;
        render({ surface });
        expect(standIn().style.display).toBe("");
        act(() => painter().onDraw());
        expect(standIn().style.display).toBe("none");
      });

      it("waits for a surface's glass, not a lens's: a lens draw that lands hides nothing", () => {
        render();
        act(() => painter().onDraw());
        expect(standIn().style.display).toBe("");

        fakes.building = true;
        render({ surface });
        expect(standIn().style.display).toBe("");
        act(() => painter().onDraw());
        expect(standIn().style.display).toBe("none");
      });

      it("is hidden while the glass is drawn: a surface is all in the canvas", () => {
        render({ surface });

        expect(standIn().style.display).toBe("none");
        // Still there, after the canvas, styled as ever.
        expect(Array.from(host.firstElementChild!.children, (child) => child.tagName)).toEqual([
          "CANVAS",
          "DIV",
        ]);
        expect(standIn().style.borderRadius).toBe("20px");
      });

      it("a node without a surface shows it", () => {
        render();

        expect(standIn().style.display).toBe("");
      });

      it.each([
        ["disabled", { disabled: true }],
        ["with no source width", { sourceWidth: 0 }],
        ["with no source height", { sourceHeight: 0 }],
      ])("is shown %s: no glass can be drawn, so it stands in, with the node's tint", (_name, props) => {
        render({ surface, tint: "aqua", ...props });

        expect(standIn().style.display).toBe("");
        expect(background()).toBe(resolveGlassTint("aqua").background);
        expect(canvasOf()).toBeNull();
        expect(fakes.painters).toHaveLength(0);
      });

      it("follows disabled: shown while the node is off, hidden again once it draws", () => {
        render({ surface });

        render({ surface, disabled: true });
        expect(standIn().style.display).toBe("");
        expect(canvasOf()).toBeNull();

        render({ surface });
        expect(standIn().style.display).toBe("none");
        expect(canvasOf()).not.toBeNull();
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toBe(surface);
      });

      it("is shown under reduced transparency, with the more opaque fill", () => {
        stubTransparency(true);

        render({ surface, tint: "aqua" });

        expect(standIn().style.display).toBe("");
        expect(background()).toBe(withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background);
        expect(canvasOf()).toBeNull();
        expect(fakes.painters).toHaveLength(0);
      });

      it("follows the transparency setting when it changes", () => {
        const setReduced = stubTransparency(false);
        render({ surface, tint: "aqua" });
        expect(standIn().style.display).toBe("none");

        setReduced(true);
        expect(standIn().style.display).toBe("");
        expect(background()).toBe(withTintBackgroundAlpha(resolveGlassTint("aqua"), 0.85).background);
        expect(canvasOf()).toBeNull();

        setReduced(false);
        expect(standIn().style.display).toBe("none");
        expect(background()).toBe(resolveGlassTint("aqua").background);
        expect(webglPaints()).toHaveLength(2);
        expect(lastWebgl().surface).toBe(surface);
      });

      it("stays hidden under reduced transparency when the node is told not to mind it", () => {
        stubTransparency(true);

        render({ surface, respectReducedTransparency: false });

        expect(standIn().style.display).toBe("none");
        expect(lastWebgl().surface).toBe(surface);
      });
    });
  });
});
