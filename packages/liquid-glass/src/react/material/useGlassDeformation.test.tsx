import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  useGlassDeformation,
  type GlassDeformationHandle,
  type GlassDeformationOptions,
} from "./useGlassDeformation";

function Harness({
  options,
  onRender,
  target,
}: {
  options?: GlassDeformationOptions;
  onRender: (handle: GlassDeformationHandle) => void;
  target: { current: HTMLElement | null };
}) {
  onRender(useGlassDeformation(target, options));
  return null;
}

/** Manual rAF queue, so the spring is stepped with explicit frame times. */
let frameQueue: Map<number, FrameRequestCallback>;
let frameId: number;
let frameTime: number;

function flushFrames(count: number, dtMs = 16): void {
  for (let i = 0; i < count; i += 1) {
    frameTime += dtMs;
    const pending = Array.from(frameQueue.values());
    frameQueue.clear();
    for (const callback of pending) callback(frameTime);
  }
}

/** Reads `translateX(…px) scaleX(…) scaleY(…)` (or the Y form) back into numbers. */
function parse(transform: string): { translate: number; scaleX: number; scaleY: number } {
  const translate = /translate[XY]\(([-\d.e]+)px\)/.exec(transform);
  const scaleX = /scaleX\(([-\d.e]+)\)/.exec(transform);
  const scaleY = /scaleY\(([-\d.e]+)\)/.exec(transform);
  return {
    translate: translate ? Number(translate[1]) : 0,
    scaleX: Number(scaleX?.[1]),
    scaleY: Number(scaleY?.[1]),
  };
}

describe("useGlassDeformation", () => {
  let host: HTMLDivElement;
  let root: Root;
  let element: HTMLDivElement;
  let target: { current: HTMLElement | null };
  let latest: GlassDeformationHandle;

  const mount = (options?: GlassDeformationOptions) => {
    act(() => {
      root.render(<Harness onRender={(handle) => (latest = handle)} options={options} target={target} />);
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    frameQueue = new Map();
    frameId = 0;
    frameTime = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frameId += 1;
      frameQueue.set(frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frameQueue.delete(id);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    element = document.createElement("div");
    Object.defineProperty(element, "offsetWidth", { value: 100, configurable: true });
    Object.defineProperty(element, "offsetHeight", { value: 40, configurable: true });
    document.body.append(element);
    target = { current: element };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    element.remove();
    vi.unstubAllGlobals();
  });

  it("writes nothing and runs no frames until pulled", () => {
    mount();
    expect(frameQueue.size).toBe(0);
    expect(element.style.transform).toBe("");
  });

  it("stretches toward the pull, measured against the element's width", () => {
    mount();
    latest.setPull(80);
    flushFrames(120);
    // Rubberbanded to 5px: translate 5·0.55, stretch 5/100·0.9.
    const { translate, scaleX, scaleY } = parse(element.style.transform);
    expect(translate).toBeCloseTo(2.75, 2);
    expect(scaleX).toBeCloseTo(1.045, 3);
    expect(scaleY).toBeCloseTo(1 - 0.045 * 0.65, 3);
    expect(element.style.transformOrigin).toBe("left center");
  });

  it("measures the height on the y axis, or uses sizePx when given", () => {
    mount({ axis: "y" });
    latest.setPull(80);
    flushFrames(120);
    expect(parse(element.style.transform).scaleY).toBeCloseTo(1 + (5 / 40) * 0.9, 3);
    expect(element.style.transformOrigin).toBe("center top");
    latest.cancel();

    mount({ axis: "y", sizePx: 200 });
    latest.setPull(80);
    flushFrames(120);
    expect(parse(element.style.transform).scaleY).toBeCloseTo(1 + (5 / 200) * 0.9, 3);
  });

  it("press mode squishes around the centre without translating", () => {
    mount({ mode: "press" });
    latest.setPull(80);
    flushFrames(120);
    expect(element.style.transform).not.toContain("translate");
    expect(parse(element.style.transform).scaleX).toBeCloseTo(1 - 0.045, 3);
    expect(element.style.transformOrigin).toBe("center");
  });

  it("release bounces past rest, then clears the inline styles and stops its frames", () => {
    mount();
    latest.setPull(400);
    flushFrames(120);
    latest.release();

    let sawOvershoot = false;
    for (let i = 0; i < 400 && frameQueue.size > 0; i += 1) {
      flushFrames(1);
      if (element.style.transformOrigin === "right center") sawOvershoot = true;
    }
    expect(sawOvershoot).toBe(true);
    expect(element.style.transform).toBe("");
    expect(element.style.transformOrigin).toBe("");
    expect(frameQueue.size).toBe(0);
  });

  it("keeps one frame loop however often it is pulled", () => {
    mount();
    for (let i = 0; i < 10; i += 1) latest.setPull(i * 10);
    expect(frameQueue.size).toBe(1);
    flushFrames(3);
    latest.release();
    latest.release();
    expect(frameQueue.size).toBe(1);
  });

  it("cancel stops at once and clears the inline styles", () => {
    mount();
    latest.setPull(400);
    flushFrames(30);
    expect(element.style.transform).not.toBe("");
    latest.cancel();
    expect(element.style.transform).toBe("");
    expect(element.style.transformOrigin).toBe("");
    expect(frameQueue.size).toBe(0);
  });

  it("does nothing while disabled", () => {
    mount({ enabled: false });
    latest.setPull(400);
    latest.release();
    expect(frameQueue.size).toBe(0);
    expect(element.style.transform).toBe("");
  });

  it("is inert under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    mount();
    latest.setPull(400);
    expect(frameQueue.size).toBe(0);
    expect(element.style.transform).toBe("");
  });

  it("reads its options live", () => {
    mount({ maxPx: 10 });
    latest.setPull(80);
    flushFrames(120);
    const before = parse(element.style.transform).translate;
    mount({ maxPx: 20 });
    flushFrames(120);
    expect(parse(element.style.transform).translate).toBeCloseTo(before * 2, 2);
  });

  it("clears the inline transform and its frame on unmount", () => {
    mount();
    latest.setPull(400);
    flushFrames(30);
    act(() => root.render(null));
    expect(element.style.transform).toBe("");
    expect(frameQueue.size).toBe(0);
  });

  it("survives a missing target element", () => {
    target.current = null;
    mount();
    latest.setPull(400);
    flushFrames(10);
    latest.release();
    flushFrames(400);
    latest.cancel();
    expect(frameQueue.size).toBe(0);
  });
});
