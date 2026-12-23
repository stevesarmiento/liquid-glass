import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { glassThumbLook, glassTicker, type GlassNodeOptions } from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassSlider from "./GlassSlider";
import GlassSwitch from "./GlassSwitch";
import { resetReducedMotionForTests } from "../../lib/thumbLens";

/**
 * The lens-look switch and slider through their public entries, with a
 * glass node that writes down what it is told instead of drawing: what the
 * `glassLens` and `glassSourceZoom` props do to the lens that is drawn.
 */

const glass = vi.hoisted(() => ({
  nodes: [] as Array<{ element: HTMLSpanElement; calls: Array<[string, unknown?]> }>,
}));

vi.mock("liquid-glass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass")>();
  return {
    ...actual,
    warmGlassThumb: () => undefined,
    createGlassNode: (options: Record<string, unknown>) => {
      const element = document.createElement("span");
      element.className = String(options.className);
      const node = {
        element,
        refracting: true,
        calls: [] as Array<[string, unknown?]>,
        update(next: unknown) {
          node.calls.push(["update", next]);
        },
        flush() {
          node.calls.push(["flush"]);
        },
        invalidate() {
          node.calls.push(["invalidate"]);
        },
        destroy() {
          element.remove();
        },
      };
      glass.nodes.push(node);
      return node;
    },
  };
});

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const RECT = { left: 100, top: 40, width: 220, height: 38 };

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let errors: unknown[][];
let host: HTMLDivElement;
let root: Root;

function settle(limit = 800): void {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    act(() => {
      clock += 16;
      const pending = Array.from(frames.values());
      frames.clear();
      for (const callback of pending) callback(clock);
    });
    ran += 1;
  }
  expect(frames.size, "the control never came to rest").toBe(0);
}

function render(ui: React.ReactElement): void {
  act(() => root.render(ui));
}

/** What the lens was last told to draw. */
function drawn(): Partial<GlassNodeOptions> {
  const updates = glass.nodes
    .flatMap((node) => node.calls)
    .filter((call) => call[0] === "update")
    .map((call) => call[1] as Partial<GlassNodeOptions>);
  expect(updates.length, "the lens was never drawn").toBeGreaterThan(0);
  return updates[updates.length - 1]!;
}

beforeEach(() => {
  glass.nodes.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  frames = new Map();
  frameId = 0;
  clock = 5000;
  errors = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frameId += 1;
    frames.set(frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args);
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        ...RECT,
        right: RECT.left + RECT.width,
        bottom: RECT.top + RECT.height,
        x: RECT.left,
        y: RECT.top,
        toJSON: () => ({}),
      }) as DOMRect,
  );
  resetReducedMotionForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  expect(glassTicker.size, "a control left something in the frame loop").toBe(0);
  expect(errors, "something was logged as an error").toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetReducedMotionForTests();
});

const optics = { scaleX: 14, scaleY: 9, depth: 18, splay: 0.5, chroma: 2, glow: 0.4, edge: 0.2, blur: 1.5 };

describe.each([
  ["GlassSwitch", "switch", GlassSwitch],
  ["GlassSlider", "slider", GlassSlider],
] as const)("%s, lens look, with the library's own lens settings", (_name, kind, Control) => {
  it("draws the default look, unzoomed, when it is given none", () => {
    render(<Control active />);
    settle();
    expect(drawn().thumb!.look).toEqual(glassThumbLook(kind, "light"));
    expect(drawn().sourceZoom).toBe(1);
  });

  it("draws the default look for a glassLens that only sizes the thumb", () => {
    render(<Control active glassLens={{ width: 44, height: 30, radius: 15 }} />);
    settle();
    expect(drawn().thumb!.look).toEqual(glassThumbLook(kind, "light"));
  });

  it("lays glassLens's optics over the look", () => {
    render(<Control active glassLens={optics} />);
    settle();
    expect(drawn().thumb).toMatchObject({ kind, look: { ...glassThumbLook(kind, "light"), ...optics } });
    expect(drawn().thumb!.lift).toBeCloseTo(1, 3);
  });

  it("puts a thumbLook settings object's numbers over glassLens's", () => {
    render(<Control active glassLens={optics} thumbLook={{ chroma: 0.25, veil: 0.4 }} />);
    settle();
    expect(drawn().thumb!.look).toEqual({
      ...glassThumbLook(kind, "light"),
      ...optics,
      chroma: 0.25,
      veil: 0.4,
    });
  });

  it("follows glassLens as it changes, and goes back to the default without it", () => {
    render(<Control active glassLens={{ chroma: 1 }} />);
    settle();
    expect(drawn().thumb!.look.chroma).toBe(1);
    render(<Control active glassLens={{ chroma: 3, splay: 0.2 }} />);
    settle();
    expect(drawn().thumb!.look).toEqual({ ...glassThumbLook(kind, "light"), chroma: 3, splay: 0.2 });
    render(<Control active />);
    settle();
    expect(drawn().thumb!.look).toEqual(glassThumbLook(kind, "light"));
  });

  it("does not run frames for a new glassLens with the same numbers", () => {
    render(<Control active glassLens={{ chroma: 1, scaleX: 8 }} />);
    settle();
    render(<Control active glassLens={{ chroma: 1, scaleX: 8 }} />);
    expect(frames.size).toBe(0);
    render(<Control active glassLens={{ chroma: 1, scaleX: 9 }} />);
    expect(frames.size).toBe(1);
    settle();
  });

  it("zooms the scene behind the lens by glassSourceZoom", () => {
    render(<Control active glassSourceZoom={0.8} />);
    settle();
    expect(drawn().sourceZoom).toBe(0.8);
    render(<Control active glassSourceZoom={1.2} />);
    settle();
    expect(drawn().sourceZoom).toBe(1.2);
    render(<Control active />);
    settle();
    expect(drawn().sourceZoom).toBe(1);
  });

  it("passes neither prop on to the DOM", () => {
    render(<Control active glassLens={optics} glassSourceZoom={0.8} />);
    settle();
    const html = host.innerHTML.toLowerCase();
    expect(html).not.toContain("glasslens");
    expect(html).not.toContain("glasssourcezoom");
  });
});
