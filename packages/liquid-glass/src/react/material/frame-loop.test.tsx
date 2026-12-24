import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { glassTicker } from "../../motion/ticker";
import { noteGlassWork, resetGlassQualityForTests } from "../../scene/quality";

import { useGlassDeformation, type GlassDeformationHandle } from "./useGlassDeformation";
import { useGlassGrab, type GlassGrabHandle } from "./useGlassGrab";
import { useGlassPress, type GlassPress } from "./useGlassPress";

/**
 * The press tween, the deformation, the grab and the quality sampler used to
 * run a frame loop each. These tests pin what sharing one buys: one frame
 * request per frame, and every layout read of a frame before its first write.
 */

let frameQueue: Map<number, FrameRequestCallback>;
let frameId: number;
let frameTime: number;
let frameRequests: number;

function flushFrames(count: number, dtMs = 16): void {
  for (let i = 0; i < count; i += 1) {
    frameTime += dtMs;
    const pending = Array.from(frameQueue.values());
    frameQueue.clear();
    act(() => {
      for (const callback of pending) callback(frameTime);
    });
  }
}

interface Handles {
  press: GlassPress;
  deformA: GlassDeformationHandle;
  deformB: GlassDeformationHandle;
  grab: GlassGrabHandle;
}

function Harness({
  onRender,
  a,
  b,
  c,
}: {
  onRender: (handles: Handles) => void;
  a: { current: HTMLElement | null };
  b: { current: HTMLElement | null };
  c: { current: HTMLElement | null };
}) {
  const press = useGlassPress();
  const deformA = useGlassDeformation(a);
  const deformB = useGlassDeformation(b, { axis: "y" });
  const grab = useGlassGrab(c);
  onRender({ press, deformA, deformB, grab });
  return null;
}

describe("the shared frame loop", () => {
  let host: HTMLDivElement;
  let root: Root;
  let elements: HTMLDivElement[];
  let handles: Handles;
  /** Layout reads and style writes, in the order they happened. */
  let domLog: string[];

  const instrument = (element: HTMLDivElement, name: string) => {
    for (const property of ["offsetWidth", "offsetHeight"] as const) {
      Object.defineProperty(element, property, {
        configurable: true,
        get() {
          domLog.push(`read ${name}`);
          return 80;
        },
      });
    }
    const style = element.style;
    let transform = "";
    Object.defineProperty(style, "transform", {
      configurable: true,
      get: () => transform,
      set(value: string) {
        domLog.push(`write ${name}`);
        transform = value;
      },
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    frameQueue = new Map();
    frameId = 0;
    frameTime = 1000;
    frameRequests = 0;
    domLog = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frameRequests += 1;
      frameId += 1;
      frameQueue.set(frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frameQueue.delete(id);
    });
    vi.spyOn(performance, "now").mockImplementation(() => frameTime);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    elements = ["a", "b", "c"].map((name) => {
      const element = document.createElement("div");
      document.body.append(element);
      instrument(element, name);
      return element;
    });
    act(() => {
      root.render(
        <Harness
          a={{ current: elements[0]! }}
          b={{ current: elements[1]! }}
          c={{ current: elements[2]! }}
          onRender={(next) => (handles = next)}
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    resetGlassQualityForTests();
    host.remove();
    for (const element of elements) element.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(glassTicker.size).toBe(0);
  });

  const startEverything = () => {
    act(() => handles.press.press());
    handles.deformA.setPull(200);
    handles.deformB.setPull(-200);
    handles.grab.grab(0, 0);
    handles.grab.pull(300, 100);
    noteGlassWork();
  };

  it("asks for nothing while idle", () => {
    expect(frameRequests).toBe(0);
    expect(glassTicker.running).toBe(false);
  });

  it("asks for one frame per frame with a press, two deformations, a grab and the sampler running", () => {
    startEverything();
    expect(glassTicker.size).toBe(5);
    expect(frameRequests).toBe(1);
    expect(frameQueue.size).toBe(1);

    flushFrames(5);
    // One to start, one at the end of each frame.
    expect(frameRequests).toBe(6);
    expect(frameQueue.size).toBe(1);
  });

  it("does every layout read of a frame before its first style write", () => {
    startEverything();
    flushFrames(3);
    domLog = [];
    flushFrames(1);

    const firstWrite = domLog.findIndex((entry) => entry.startsWith("write"));
    const lastRead = domLog.map((entry) => entry.startsWith("read")).lastIndexOf(true);
    expect(firstWrite).toBeGreaterThan(-1);
    expect(lastRead).toBeGreaterThan(-1);
    expect(lastRead).toBeLessThan(firstWrite);
    // Each element was measured and written.
    expect(new Set(domLog)).toEqual(
      new Set(["read a", "read b", "read c", "write a", "write b", "write c"]),
    );
  });

  it("each hook leaves the loop when its motion ends; the loop stops with the last", () => {
    startEverything();
    flushFrames(30);
    // The press tween (150ms) has finished and left.
    expect(handles.press.progress).toBe(1);
    expect(glassTicker.size).toBe(4);

    handles.deformA.release();
    handles.deformB.cancel();
    handles.grab.release();
    expect(glassTicker.size).toBe(3);
    flushFrames(200);
    // Both bounces have settled; only the sampler is left, and it leaves
    // after its idle window.
    expect(glassTicker.size).toBe(0);
    expect(frameQueue.size).toBe(0);
    for (const element of elements) expect(element.style.transform).toBe("");
  });

  it("a deformation that restarts mid-frame keeps a single subscription", () => {
    handles.deformA.setPull(200);
    handles.deformA.release();
    handles.deformA.setPull(200);
    handles.deformA.setPull(100);
    expect(glassTicker.size).toBe(1);
    handles.deformA.cancel();
    handles.deformA.cancel();
    expect(glassTicker.size).toBe(0);
    expect(frameQueue.size).toBe(0);
  });

  it("the press tween never dips below rest when a frame's timestamp precedes the press", () => {
    const seen: number[] = [];
    // The press lands 6ms into the frame whose timestamp is `frameTime`.
    vi.spyOn(performance, "now").mockImplementation(() => frameTime + 6);
    act(() => handles.press.press());
    // That frame's callbacks still run, stamped before the press.
    const pending = Array.from(frameQueue.values());
    frameQueue.clear();
    act(() => {
      for (const callback of pending) callback(frameTime);
    });
    seen.push(handles.press.progress);
    for (let i = 0; i < 12; i += 1) {
      flushFrames(1);
      seen.push(handles.press.progress);
    }
    expect(seen[0]).toBe(0);
    expect(Math.min(...seen)).toBe(0);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(seen[seen.length - 1]).toBe(1);
  });
});
