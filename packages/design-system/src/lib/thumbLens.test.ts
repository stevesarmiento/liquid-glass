import {
  glassThumbLensRect,
  glassThumbLook,
  glassThumbTint,
  glassTicker,
  type GlassNodeOptions,
} from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getBackdropImage, peekBackdropImage } from "./backdrop";
import { computeCoverSlice } from "./canvas";
import {
  backdropSliceKey,
  createThumbLens,
  createThumbLensLoop,
  paintThumbSurface,
  placeBox,
  prefersReducedMotion,
  readBackdropSlice,
  readThumbSurface,
  resetReducedMotionForTests,
  thumbLensClassName,
  thumbLensGlobalCss,
  thumbLensPad,
  traceRoundedBox,
  whenBackdropReady,
  type ThumbBackdropSlice,
} from "./thumbLens";

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

/** The glass nodes `createThumbLens` made, each writing down what it was told. */
const glass = vi.hoisted(() => ({
  nodes: [] as Array<{
    options: Record<string, unknown>;
    element: HTMLSpanElement;
    refracting: boolean;
    calls: Array<[string, unknown?]>;
  }>,
}));

vi.mock("liquid-glass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass")>();
  return {
    ...actual,
    createGlassNode: (options: Record<string, unknown>) => {
      const node = {
        options,
        element: document.createElement("span"),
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
          node.calls.push(["destroy"]);
        },
      };
      glass.nodes.push(node);
      return node;
    },
  };
});

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;

/** Runs the next frame, `ms` after the last one. */
function frame(ms = 16): void {
  clock += ms;
  const pending = Array.from(frames.values());
  frames.clear();
  for (const callback of pending) callback(clock);
}

beforeEach(() => {
  glass.nodes.length = 0;
  frames = new Map();
  frameId = 0;
  clock = 1000;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frameId += 1;
    frames.set(frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  resetReducedMotionForTests();
});

afterEach(() => {
  expect(glassTicker.size, "a test left something in the frame loop").toBe(0);
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetReducedMotionForTests();
});

describe("createThumbLensLoop", () => {
  function logged(moving: () => boolean, onRead?: () => void) {
    const log: string[] = [];
    const loop = createThumbLensLoop({
      step(dt, now) {
        log.push(`step ${Math.round(dt * 1e6) / 1e6} ${now}`);
        return moving();
      },
      read(first) {
        log.push(`read ${first}`);
        onRead?.();
      },
      draw() {
        log.push("draw");
      },
    });
    return { log, loop };
  }

  it("is asleep until it is woken: no frame is asked for", () => {
    const { log, loop } = logged(() => true);
    expect(loop.awake).toBe(false);
    expect(frames.size).toBe(0);
    expect(glassTicker.size).toBe(0);
    frame();
    expect(log).toEqual([]);
  });

  it("steps, then reads, then draws, once a frame", () => {
    const { log, loop } = logged(() => true);
    loop.wake();
    expect(loop.awake).toBe(true);
    expect(log).toEqual([]);
    frame();
    expect(log).toEqual(["step 0.016667 1016", "read true", "draw"]);
    frame();
    expect(log.slice(3)).toEqual(["step 0.016 1032", "read false", "draw"]);
    loop.stop();
  });

  it("advances by one 60 Hz frame first, then by the time between frames", () => {
    const { log, loop } = logged(() => true);
    loop.wake();
    // However long the rest was, and whatever the loop's own clock says.
    frame(500);
    frame(8);
    frame(33);
    expect(log.filter((line) => line.startsWith("step"))).toEqual([
      "step 0.016667 1500",
      "step 0.008 1508",
      "step 0.033 1541",
    ]);
    loop.stop();
  });

  it("takes a stalled frame for a twentieth of a second, and a clock that ran back for none", () => {
    const { log, loop } = logged(() => true);
    loop.wake();
    frame();
    frame(50);
    frame(51);
    frame(4000);
    frame(-30);
    expect(log.filter((line) => line.startsWith("step")).map((line) => line.split(" ")[1])).toEqual([
      "0.016667",
      "0.05",
      "0.05",
      "0.05",
      "0",
    ]);
    loop.stop();
  });

  it("goes back to sleep after the frame whose step says nothing moves", () => {
    let moving = true;
    const { log, loop } = logged(() => moving);
    loop.wake();
    frame();
    frame();
    moving = false;
    frame();
    // That frame is still read and drawn: it is the one that shows the rest.
    expect(log.slice(-3)).toEqual(["step 0.016 1048", "read false", "draw"]);
    expect(loop.awake).toBe(false);
    expect(frames.size).toBe(0);
    expect(glassTicker.size).toBe(0);
    frame();
    expect(log).toHaveLength(9);
  });

  it("starts over after a rest: a first frame again", () => {
    let moving = false;
    const { log, loop } = logged(() => moving);
    loop.wake();
    frame();
    expect(loop.awake).toBe(false);
    moving = true;
    loop.wake();
    frame(700);
    frame(16);
    expect(log.slice(3)).toEqual([
      "step 0.016667 1716",
      "read true",
      "draw",
      "step 0.016 1732",
      "read false",
      "draw",
    ]);
    loop.stop();
  });

  it("runs one more frame when it is woken after the step of a frame", () => {
    let wakeInRead = true;
    const holder: { loop?: ReturnType<typeof createThumbLensLoop> } = {};
    const { log, loop } = logged(
      () => false,
      () => {
        if (wakeInRead) holder.loop?.wake();
        wakeInRead = false;
      },
    );
    holder.loop = loop;
    loop.wake();
    frame();
    // The step that said "nothing moves" had not seen what the wake was about.
    expect(loop.awake).toBe(true);
    frame();
    expect(loop.awake).toBe(false);
    expect(log.filter((line) => line === "draw")).toHaveLength(2);
  });

  it("lets a wake between frames be seen by the next step", () => {
    const { log, loop } = logged(() => false);
    loop.wake();
    loop.wake();
    // Woken twice, in the loop once.
    expect(glassTicker.size).toBe(1);
    frame();
    expect(loop.awake).toBe(false);
    expect(log.filter((line) => line === "draw")).toHaveLength(1);
  });

  it("stops at once when told to, and can be woken again", () => {
    const { log, loop } = logged(() => true);
    loop.wake();
    frame();
    loop.stop();
    expect(loop.awake).toBe(false);
    expect(glassTicker.size).toBe(0);
    frame();
    expect(log).toHaveLength(3);
    loop.stop();
    loop.wake();
    frame();
    expect(log.slice(3)).toEqual(["step 0.016667 1048", "read true", "draw"]);
    loop.stop();
  });

  it("needs no read handler", () => {
    const steps: number[] = [];
    let draws = 0;
    const loop = createThumbLensLoop({
      step(dt) {
        steps.push(dt);
        return false;
      },
      draw() {
        draws += 1;
      },
    });
    loop.wake();
    frame();
    expect(steps).toHaveLength(1);
    expect(draws).toBe(1);
    expect(loop.awake).toBe(false);
  });
});

describe("placeBox", () => {
  /** Something with a style that counts what is written to it. */
  function counted() {
    const values: Record<string, string> = { left: "", top: "", width: "", height: "" };
    const writes: string[] = [];
    const style = {};
    for (const name of Object.keys(values)) {
      Object.defineProperty(style, name, {
        get: () => values[name],
        set: (value: string) => {
          values[name] = value;
          writes.push(`${name}=${value}`);
        },
      });
    }
    return { element: { style } as unknown as HTMLElement, values, writes };
  }

  it("writes the box in px, to a thousandth", () => {
    const { element, values } = counted();
    placeBox(element, { left: 12, top: -4.5, width: 59.4, height: 42.90004 });
    expect(values).toEqual({ left: "12px", top: "-4.5px", width: "59.4px", height: "42.9px" });
    placeBox(element, { left: 1.23456, top: 0, width: 1 / 3, height: 2 / 3 });
    expect(values).toEqual({ left: "1.235px", top: "0px", width: "0.333px", height: "0.667px" });
  });

  it("writes only what changed", () => {
    const { element, writes } = counted();
    placeBox(element, { left: 1, top: 2, width: 3, height: 4 });
    expect(writes).toEqual(["left=1px", "top=2px", "width=3px", "height=4px"]);
    writes.length = 0;
    placeBox(element, { left: 1, top: 2, width: 3, height: 4 });
    // Closer than a thousandth of a pixel is the same place.
    placeBox(element, { left: 1.0001, top: 2, width: 3, height: 4 });
    expect(writes).toEqual([]);
    placeBox(element, { left: 1, top: 2.5, width: 3, height: 4 });
    expect(writes).toEqual(["top=2.5px"]);
    writes.length = 0;
    placeBox(element, { left: 9, top: 2.5, width: 3, height: 8 });
    expect(writes).toEqual(["left=9px", "height=8px"]);
  });

  it("works on a real element", () => {
    const element = document.createElement("span");
    placeBox(element, { left: 5, top: 6, width: 7, height: 8 });
    expect(element.style.left).toBe("5px");
    expect(element.style.top).toBe("6px");
    expect(element.style.width).toBe("7px");
    expect(element.style.height).toBe("8px");
  });
});

describe("thumbLensPad", () => {
  it("is room for the lifted lens: a quarter more than its height, and its overhang", () => {
    // Switch md: 36 x 26 grows to 59.4 x 42.9. 42.9 * 1.25 + 11.7 = 65.3.
    expect(thumbLensPad("switch", { width: 36, height: 26 }, glassThumbLook("switch"))).toBe(66);
    // Slider md: 40 x 26 grows to 62.7 x 41.2. 41.17 * 1.25 + 11.35 = 62.8.
    expect(thumbLensPad("slider", { width: 40, height: 26 }, glassThumbLook("slider"))).toBe(63);
  });

  it("is a whole number of pixels, and at least two", () => {
    for (const kind of ["switch", "slider"] as const) {
      for (const thumb of [
        { width: 28, height: 20 },
        { width: 37, height: 24 },
        { width: 64, height: 38 },
        { width: 33.3, height: 21.7 },
      ]) {
        const pad = thumbLensPad(kind, thumb, glassThumbLook(kind));
        expect(Number.isInteger(pad)).toBe(true);
        expect(pad).toBeGreaterThanOrEqual(2);
        // Never less than the lens it has to hold.
        const lens = glassThumbLensRect(thumb, { progress: 1, stretch: 0 }, kind, glassThumbLook(kind));
        expect(pad).toBeGreaterThanOrEqual(lens.height);
      }
    }
    expect(thumbLensPad("switch", { width: 0, height: 0 }, { growX: 0, growY: 0 })).toBe(2);
    expect(thumbLensPad("slider", { width: 1, height: 1 }, { growX: 0, growY: 0 })).toBe(2);
  });

  it("grows with the lens", () => {
    const thumb = { width: 36, height: 26 };
    const base = thumbLensPad("switch", thumb, { growX: 0.45, growY: 0.325 });
    expect(thumbLensPad("switch", thumb, { growX: 0.9, growY: 0.325 })).toBeGreaterThan(base);
    expect(thumbLensPad("switch", thumb, { growX: 0.45, growY: 0.65 })).toBeGreaterThan(base);
    expect(thumbLensPad("switch", thumb, { growX: 0, growY: 0 })).toBe(Math.ceil(26 * 1.25));
    expect(thumbLensPad("switch", { width: 72, height: 52 }, { growX: 0.45, growY: 0.325 })).toBeGreaterThan(
      base,
    );
  });

  it("is still a number when the look is not", () => {
    for (const bad of [Number.NaN, Infinity]) {
      expect(thumbLensPad("switch", { width: 36, height: 26 }, { growX: bad, growY: 0.3 })).toBe(2);
      expect(thumbLensPad("slider", { width: 36, height: 26 }, { growX: 0.3, growY: bad })).toBe(2);
    }
    expect(thumbLensPad("slider", { width: 36, height: 26 }, { growX: 0.3, growY: -Infinity })).toBe(2);
    expect(thumbLensPad("switch", { width: Number.NaN, height: 26 }, { growX: 0.4, growY: 0.3 })).toBe(2);
    expect(thumbLensPad("switch", { width: 36, height: Number.NaN }, { growX: 0.4, growY: 0.3 })).toBe(2);
    // A lens with no width overhangs nothing: what is left is its height.
    expect(thumbLensPad("switch", { width: 36, height: 26 }, { growX: -Infinity, growY: 0.3 })).toBe(52);
  });
});

describe("traceRoundedBox", () => {
  function recorder() {
    const calls: Array<[string, ...number[]]> = [];
    const ctx = {
      beginPath: () => calls.push(["begin"]),
      moveTo: (x: number, y: number) => calls.push(["move", x, y]),
      lineTo: (x: number, y: number) => calls.push(["line", x, y]),
      arc: (x: number, y: number, r: number, from: number, to: number) =>
        calls.push(["arc", x, y, r, from, to]),
      closePath: () => calls.push(["close"]),
    };
    return { calls, ctx };
  }

  it("is one closed path: four edges and four quarter circles, clockwise from the top", () => {
    const { calls, ctx } = recorder();
    traceRoundedBox(ctx, 10, 20, 100, 40, 8);
    expect(calls).toEqual([
      ["begin"],
      ["move", 18, 20],
      ["line", 102, 20],
      ["arc", 102, 28, 8, -Math.PI / 2, 0],
      ["line", 110, 52],
      ["arc", 102, 52, 8, 0, Math.PI / 2],
      ["line", 18, 60],
      ["arc", 18, 52, 8, Math.PI / 2, Math.PI],
      ["line", 10, 28],
      ["arc", 18, 28, 8, Math.PI, Math.PI * 1.5],
      ["close"],
    ]);
  });

  it("keeps the radius to half the short side, like CSS", () => {
    const wide = recorder();
    traceRoundedBox(wide.ctx, 0, 0, 280, 6, 999);
    expect(wide.calls.filter((call) => call[0] === "arc").map((call) => call[3])).toEqual([3, 3, 3, 3]);
    expect(wide.calls[1]).toEqual(["move", 3, 0]);

    const narrow = recorder();
    traceRoundedBox(narrow.ctx, 0, 0, 4, 6, 3);
    expect(narrow.calls.filter((call) => call[0] === "arc").map((call) => call[3])).toEqual([2, 2, 2, 2]);
  });

  it("has square corners for no radius, and none below zero", () => {
    for (const radius of [0, -5]) {
      const { calls, ctx } = recorder();
      traceRoundedBox(ctx, 1, 2, 10, 20, radius);
      expect(calls.filter((call) => call[0] === "arc").map((call) => call[3])).toEqual([0, 0, 0, 0]);
      expect(calls[1]).toEqual(["move", 1, 2]);
      expect(calls[2]).toEqual(["line", 11, 2]);
    }
  });

  it("is a point for a box with no size", () => {
    const { calls, ctx } = recorder();
    traceRoundedBox(ctx, 5, 6, -10, -20, 4);
    for (const call of calls) {
      for (const value of call.slice(1) as number[]) expect(Number.isFinite(value)).toBe(true);
    }
    expect(calls[1]).toEqual(["move", 5, 6]);
    expect(calls.filter((call) => call[0] === "line").every((call) => call[1] === 5 && call[2] === 6)).toBe(
      true,
    );
    expect(last(calls)).toEqual(["close"]);
  });
});

/** Gives an element a place on the page. */
function place(element: Element, rect: { left: number; top: number; width: number; height: number }): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({}),
    }),
  });
}

/** Marks a backdrop image as decoded, `width` x `height`. */
function decoded(url: string, width = 400, height = 200): HTMLImageElement {
  const image = getBackdropImage(url);
  Object.defineProperty(image, "complete", { configurable: true, value: true });
  Object.defineProperty(image, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(image, "naturalHeight", { configurable: true, value: height });
  return image;
}

describe("readThumbSurface", () => {
  function nested(...styles: Array<Partial<CSSStyleDeclaration>>): HTMLElement[] {
    const elements: HTMLElement[] = [];
    let parent: HTMLElement = document.body;
    for (const style of styles) {
      const element = document.createElement("div");
      Object.assign(element.style, style);
      parent.append(element);
      parent = element;
      elements.push(element);
    }
    return elements;
  }

  it("is white with no backdrop when nothing behind the control says otherwise", () => {
    const [control] = nested({});
    expect(readThumbSurface(control!)).toEqual({ background: "#ffffff", backdrop: undefined });
  });

  it("takes the first opaque colour up the tree", () => {
    const [, , control] = nested(
      { backgroundColor: "rgb(1, 2, 3)" },
      { backgroundColor: "rgb(21, 23, 28)" },
      {},
    );
    expect(readThumbSurface(control!).background).toBe("rgb(21, 23, 28)");
  });

  it("finds an ancestor's background image, and starts loading it", () => {
    const [section, , control] = nested({ backgroundImage: 'url("/surface-found.png")' }, {}, {});
    expect(peekBackdropImage("/surface-found.png")).toBeUndefined();
    const surface = readThumbSurface(control!);
    expect(surface.backdrop).toEqual({ image: "/surface-found.png", anchorElement: section });
    expect(surface.background).toBe("#ffffff");
    expect(peekBackdropImage("/surface-found.png")).toBeInstanceOf(HTMLImageElement);
  });

  it("does not look past an opaque colour for an image: it is covered", () => {
    const [, , control] = nested(
      { backgroundImage: 'url("/surface-covered.png")' },
      { backgroundColor: "rgb(10, 10, 10)" },
      {},
    );
    expect(readThumbSurface(control!)).toEqual({ background: "rgb(10, 10, 10)", backdrop: undefined });
    expect(peekBackdropImage("/surface-covered.png")).toBeUndefined();
  });

  it("uses the declared backdrop rather than one it could find", () => {
    const [, control] = nested({ backgroundImage: 'url("/surface-ancestor.png")' }, {});
    const declared = { image: "/surface-declared.png" };
    const surface = readThumbSurface(control!, declared);
    expect(surface.backdrop).toBe(declared);
    expect(peekBackdropImage("/surface-declared.png")).toBeInstanceOf(HTMLImageElement);
    expect(peekBackdropImage("/surface-ancestor.png")).toBeUndefined();
  });
});

describe("whenBackdropReady", () => {
  it("has nothing to wait for without a backdrop", () => {
    const ready = vi.fn();
    const stop = whenBackdropReady(undefined, ready);
    expect(() => stop()).not.toThrow();
    expect(ready).not.toHaveBeenCalled();
  });

  it("calls back once the image has loaded, and only once", () => {
    const ready = vi.fn();
    whenBackdropReady({ image: "/ready-later.png" }, ready);
    const image = getBackdropImage("/ready-later.png");
    expect(ready).not.toHaveBeenCalled();
    image.dispatchEvent(new Event("load"));
    expect(ready).toHaveBeenCalledTimes(1);
    image.dispatchEvent(new Event("load"));
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when told to", () => {
    const ready = vi.fn();
    const stop = whenBackdropReady({ image: "/ready-never.png" }, ready);
    stop();
    getBackdropImage("/ready-never.png").dispatchEvent(new Event("load"));
    expect(ready).not.toHaveBeenCalled();
  });

  it("does not wait for an image that can already be drawn", () => {
    const image = decoded("/ready-already.png");
    const listen = vi.spyOn(image, "addEventListener");
    const ready = vi.fn();
    const stop = whenBackdropReady({ image: "/ready-already.png" }, ready);
    expect(listen).not.toHaveBeenCalled();
    image.dispatchEvent(new Event("load"));
    expect(ready).not.toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
  });

  it("waits for one that is complete but broken", () => {
    const image = getBackdropImage("/ready-broken.png");
    Object.defineProperty(image, "complete", { configurable: true, value: true });
    const ready = vi.fn();
    whenBackdropReady({ image: "/ready-broken.png" }, ready);
    image.dispatchEvent(new Event("load"));
    expect(ready).toHaveBeenCalledTimes(1);
  });
});

describe("readBackdropSlice", () => {
  function scene() {
    const anchor = document.createElement("section");
    const control = document.createElement("div");
    anchor.append(control);
    document.body.append(anchor);
    place(anchor, { left: 20, top: 100, width: 800, height: 300 });
    place(control, { left: 320, top: 240, width: 68, height: 36 });
    return { anchor, control };
  }

  it("is nothing without a backdrop, or before its image can be drawn", () => {
    const { anchor, control } = scene();
    expect(readBackdropSlice(control, undefined, 40)).toBeNull();
    // Never asked for.
    expect(readBackdropSlice(control, { image: "/slice-unknown.png", anchorElement: anchor }, 40)).toBeNull();
    // Asked for, still loading.
    getBackdropImage("/slice-loading.png");
    expect(readBackdropSlice(control, { image: "/slice-loading.png", anchorElement: anchor }, 40)).toBeNull();
  });

  it("places the image as CSS cover would on the anchor, seen from the padded scene", () => {
    const { anchor, control } = scene();
    const image = decoded("/slice-ready.png", 400, 200);
    const slice = readBackdropSlice(control, { image: "/slice-ready.png", anchorElement: anchor }, 40);
    expect(slice).toEqual({
      ...computeCoverSlice({
        imageWidth: 400,
        imageHeight: 200,
        anchor: { left: 20, top: 100, width: 800, height: 300 },
        target: { left: 320 - 40, top: 240 - 40 },
      }),
      image,
    });
    // 400 x 200 covering 800 x 300 is 800 x 400, centred: 50 px hang over the top.
    expect(slice).toMatchObject({ x: 20 - 280, y: 50 - 200, width: 800, height: 400 });
  });

  it("moves with the pad", () => {
    const { anchor, control } = scene();
    decoded("/slice-pad.png");
    const backdrop = { image: "/slice-pad.png", anchorElement: anchor };
    const near = readBackdropSlice(control, backdrop, 0)!;
    const far = readBackdropSlice(control, backdrop, 25)!;
    expect(far.x - near.x).toBe(25);
    expect(far.y - near.y).toBe(25);
    expect(far.width).toBe(near.width);
  });

  it("anchors on the element found, then the one referred to, then the offset parent, then itself", () => {
    const { anchor, control } = scene();
    decoded("/slice-anchor.png", 100, 100);
    const other = document.createElement("div");
    place(other, { left: 0, top: 0, width: 1000, height: 1000 });

    const found = readBackdropSlice(
      control,
      { image: "/slice-anchor.png", anchorElement: anchor, anchor: { current: other } },
      0,
    )!;
    expect(found.width).toBe(800);
    const referred = readBackdropSlice(
      control,
      { image: "/slice-anchor.png", anchor: { current: other } },
      0,
    )!;
    expect(referred.width).toBe(1000);
    Object.defineProperty(control, "offsetParent", { configurable: true, value: anchor });
    const parent = readBackdropSlice(control, { image: "/slice-anchor.png", anchor: { current: null } }, 0)!;
    expect(parent.width).toBe(800);
    Object.defineProperty(control, "offsetParent", { configurable: true, value: null });
    const self = readBackdropSlice(control, { image: "/slice-anchor.png" }, 0)!;
    // Covering its own 68 x 36 box, from its own corner.
    expect(self).toMatchObject({ x: 0, y: -16, width: 68, height: 68 });
  });
});

describe("backdropSliceKey", () => {
  const slice = (over: Partial<ThumbBackdropSlice> = {}): ThumbBackdropSlice => ({
    x: -10,
    y: -20,
    width: 800,
    height: 400,
    image: decoded("/key-a.png"),
    ...over,
  });

  it("is empty for no slice", () => {
    expect(backdropSliceKey(null)).toBe("");
  });

  it("is the same for the same slice, and for one closer than a hundredth of a pixel", () => {
    expect(backdropSliceKey(slice())).toBe(backdropSliceKey(slice()));
    expect(backdropSliceKey(slice({ x: -10.001 }))).toBe(backdropSliceKey(slice()));
    expect(backdropSliceKey(slice())).not.toBe("");
  });

  it("changes when the image moves, is resized or is another one", () => {
    const base = backdropSliceKey(slice());
    expect(backdropSliceKey(slice({ x: -10.5 }))).not.toBe(base);
    expect(backdropSliceKey(slice({ y: -19 }))).not.toBe(base);
    expect(backdropSliceKey(slice({ width: 801 }))).not.toBe(base);
    expect(backdropSliceKey(slice({ height: 399 }))).not.toBe(base);
    expect(backdropSliceKey(slice({ image: decoded("/key-b.png") }))).not.toBe(base);
  });
});

describe("paintThumbSurface", () => {
  function recorder() {
    const calls: string[] = [];
    const ctx = {
      set fillStyle(value: string) {
        calls.push(`fillStyle ${value}`);
      },
      fillRect: (...values: number[]) => calls.push(`fillRect ${values.join(" ")}`),
      drawImage: (image: HTMLImageElement, ...values: number[]) =>
        calls.push(`drawImage ${image.src.split("/").pop()} ${values.join(" ")}`),
    };
    return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
  }

  it("fills the whole scene with the colour when there is no image", () => {
    const { calls, ctx } = recorder();
    paintThumbSurface(ctx, 200, 120, "rgb(21, 23, 28)", null);
    expect(calls).toEqual(["fillStyle rgb(21, 23, 28)", "fillRect 0 0 200 120"]);
  });

  it("draws the image over the colour, where the slice says", () => {
    const { calls, ctx } = recorder();
    paintThumbSurface(ctx, 200, 120, "#ffffff", {
      x: -260,
      y: -150,
      width: 800,
      height: 400,
      image: decoded("/paint.png"),
    });
    expect(calls).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 200 120",
      "drawImage paint.png -260 -150 800 400",
    ]);
  });
});

describe("createThumbLens", () => {
  const drawSource = () => undefined;
  const look = glassThumbLook("switch");
  const thumb = { left: 5, top: 5, width: 36, height: 26 };
  const scene = { width: 68, height: 36, pad: 40, version: "v1" };
  const lifted = { progress: 0.5, stretch: 0.02, moving: true };
  const node = () => last(glass.nodes);
  const updates = () =>
    node()
      .calls.filter((call) => call[0] === "update")
      .map((call) => call[1] as Partial<GlassNodeOptions>);

  it("makes one glass node that has nothing to draw from yet", () => {
    const lens = createThumbLens("switch", drawSource);
    expect(glass.nodes).toHaveLength(1);
    expect(node().options).toMatchObject({
      className: thumbLensClassName,
      sourceWidth: 0,
      sourceHeight: 0,
      drawSource,
      renderer: "auto",
    });
    expect(node().options.sourceVersion).toBeDefined();
    expect(lens.element).toBe(node().element);
    expect(node().calls).toEqual([]);
  });

  it("passes the renderer on", () => {
    createThumbLens("slider", drawSource, "canvas");
    expect(node().options.renderer).toBe("canvas");
    createThumbLens("slider", drawSource, "webgl");
    expect(node().options.renderer).toBe("webgl");
  });

  it("has a stylesheet that places the node itself and lets it draw past its box", () => {
    expect(thumbLensGlobalCss).toContain(`.${thumbLensClassName}.lg-glass-node`);
    expect(thumbLensGlobalCss).toMatch(/inset:\s*auto/);
    expect(thumbLensGlobalCss).toMatch(/overflow:\s*visible/);
    expect(thumbLensGlobalCss).toMatch(/pointer-events:\s*none/);
    expect(thumbLensGlobalCss).toMatch(/visibility:\s*hidden/);
  });

  it("draws nothing at rest: the thumb is its face, at its own box", () => {
    const lens = createThumbLens("switch", drawSource);
    for (const progress of [0, 0.001, -1, Number.NaN]) {
      const shown = lens.show(thumb, { progress, stretch: 0, moving: false }, look, scene);
      expect(shown.faceOpacity).toBe(1);
      if (progress === 0) expect(shown.box).toEqual(thumb);
    }
    expect(node().calls).toEqual([]);
    expect(lens.element.style.visibility).toBe("");
  });

  it("draws the scene as it is unless it is told to zoom it", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.show(thumb, lifted, look, scene);
    expect(last(updates()).sourceZoom).toBe(1);
    lens.show(thumb, lifted, look, { ...scene, zoom: 0.8 });
    expect(last(updates()).sourceZoom).toBe(0.8);
    lens.show(thumb, lifted, look, { ...scene, zoom: 1.25 });
    expect(last(updates()).sourceZoom).toBe(1.25);
    lens.show(thumb, lifted, look, { ...scene, zoom: undefined });
    expect(last(updates()).sourceZoom).toBe(1);
  });

  it("draws the lens under a tint when it is given one, and says nothing of a tint otherwise", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.show(thumb, lifted, look, scene);
    expect(last(updates()).thumb).toEqual({ kind: "switch", lift: 0.5, alpha: 0.5, look });
    expect("tint" in last(updates()).thumb!).toBe(false);
    const tint = glassThumbTint("rose");
    lens.show(thumb, lifted, look, scene, tint);
    expect(last(updates()).thumb).toEqual({ kind: "switch", lift: 0.5, alpha: 0.5, look, tint });
    expect(last(updates()).thumb!.tint).toBe(tint);
    lens.show(thumb, lifted, look, scene, null);
    expect("tint" in last(updates()).thumb!).toBe(false);
  });

  it("draws nothing over a scene with no size", () => {
    const lens = createThumbLens("switch", drawSource);
    expect(lens.show(thumb, lifted, look, { ...scene, width: 0 }).faceOpacity).toBe(1);
    expect(lens.show(thumb, lifted, look, { ...scene, height: 0 }).faceOpacity).toBe(1);
    expect(node().calls).toEqual([]);
    expect(lens.element.style.visibility).toBe("");
  });

  it("gives the node the lens of the frame, then has it drawn in that frame", () => {
    const lens = createThumbLens("switch", drawSource);
    const rect = glassThumbLensRect(thumb, lifted, "switch", look);
    const shown = lens.show(thumb, lifted, look, scene);

    expect(shown.box).toEqual({ left: 5 + rect.x, top: 5 + rect.y, width: rect.width, height: rect.height });
    // Bigger than the thumb, around the same centre.
    expect(shown.box.width).toBeGreaterThan(thumb.width);
    expect(shown.box.height).toBeGreaterThan(thumb.height);
    expect(shown.box.left + shown.box.width / 2).toBeCloseTo(5 + 18, 9);
    expect(shown.box.top + shown.box.height / 2).toBeCloseTo(5 + 13, 9);

    expect(node().calls.map((call) => call[0])).toEqual(["update", "flush"]);
    expect(updates()[0]).toEqual({
      lens: { width: rect.width, height: rect.height, radius: rect.height / 2 },
      lensX: shown.box.left + 40,
      lensY: shown.box.top + 40,
      sourceWidth: 68 + 80,
      sourceHeight: 36 + 80,
      sourceVersion: "v1",
      sourceZoom: 1,
      thumb: { kind: "switch", lift: 0.5, alpha: 0.5, look },
    });
  });

  it("rounds the lens by half its short side, whichever that is", () => {
    const lens = createThumbLens("slider", drawSource);
    const tall = { left: 0, top: 0, width: 10, height: 40 };
    lens.show(tall, { progress: 1, stretch: 0, moving: false }, { ...look, growX: 0, growY: 0 }, scene);
    expect(updates()[0]!.lens).toEqual({ width: 10, height: 40, radius: 5 });
    expect(updates()[0]!.thumb).toMatchObject({ kind: "slider", lift: 1, alpha: 1 });
  });

  it("shifts the lens by the frame's offset, and not the scene", () => {
    const lens = createThumbLens("slider", drawSource);
    const still = lens.show(thumb, { progress: 1, stretch: 0, moving: true }, look, scene).box;
    const shifted = lens.show(
      thumb,
      { progress: 1, stretch: 0, lensOffset: 3, moving: true },
      look,
      scene,
    ).box;
    expect(shifted.left - still.left).toBeCloseTo(3, 9);
    expect(shifted.top).toBe(still.top);
    expect(updates()[1]!.lensX! - updates()[0]!.lensX!).toBeCloseTo(3, 9);
    expect(updates()[1]!.sourceWidth).toBe(updates()[0]!.sourceWidth);
  });

  it("shows the lens at its box and fades the face out as it lifts", () => {
    const lens = createThumbLens("switch", drawSource);
    const shown = lens.show(thumb, lifted, look, scene);
    expect(shown.faceOpacity).toBe(0.5);
    expect(lens.element.style.visibility).toBe("visible");
    expect(parseFloat(lens.element.style.left)).toBeCloseTo(shown.box.left, 3);
    expect(parseFloat(lens.element.style.top)).toBeCloseTo(shown.box.top, 3);
    expect(parseFloat(lens.element.style.width)).toBeCloseTo(shown.box.width, 3);
    expect(parseFloat(lens.element.style.height)).toBeCloseTo(shown.box.height, 3);

    expect(lens.show(thumb, { progress: 1, stretch: 0, moving: false }, look, scene).faceOpacity).toBe(0);
    expect(lens.show(thumb, { progress: 0.25, stretch: 0, moving: true }, look, scene).faceOpacity).toBe(
      0.75,
    );
  });

  it("hides again once the thumb is back at rest", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.show(thumb, lifted, look, scene);
    expect(lens.element.style.visibility).toBe("visible");
    const shown = lens.show(thumb, { progress: 0, stretch: 0, moving: false }, look, scene);
    expect(lens.element.style.visibility).toBe("");
    expect(shown.faceOpacity).toBe(1);
    // Nothing more was asked of the node.
    expect(node().calls.map((call) => call[0])).toEqual(["update", "flush"]);
  });

  it("keeps the face when the node draws no glass", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.show(thumb, lifted, look, scene);
    node().refracting = false;
    const shown = lens.show(thumb, { progress: 0.8, stretch: 0, moving: true }, look, scene);
    // Still asked to draw (it may be able to again), still grown: only not shown.
    expect(node().calls.map((call) => call[0])).toEqual(["update", "flush", "update", "flush"]);
    expect(shown.faceOpacity).toBe(1);
    expect(shown.box.width).toBeGreaterThan(thumb.width);
    expect(lens.element.style.visibility).toBe("");

    node().refracting = true;
    expect(
      lens.show(thumb, { progress: 0.8, stretch: 0, moving: true }, look, scene).faceOpacity,
    ).toBeCloseTo(0.2, 9);
    expect(lens.element.style.visibility).toBe("visible");
  });

  it("passes a new scene version and size on", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.show(thumb, lifted, look, scene);
    lens.show(thumb, lifted, look, { width: 100, height: 50, pad: 10, version: "v2" });
    expect(updates()[1]).toMatchObject({ sourceWidth: 120, sourceHeight: 70, sourceVersion: "v2" });
    expect(updates()[1]!.lensX! - updates()[0]!.lensX!).toBeCloseTo(-30, 9);
  });

  it("forwards invalidate and destroy", () => {
    const lens = createThumbLens("switch", drawSource);
    lens.invalidate();
    lens.destroy();
    expect(node().calls).toEqual([["invalidate"], ["destroy"]]);
  });
});

describe("prefersReducedMotion", () => {
  function media(matches: boolean) {
    const query = { matches };
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal("matchMedia", matchMedia);
    return { query, matchMedia };
  }

  it("is false where there is no matchMedia", () => {
    expect(prefersReducedMotion()).toBe(false);
  });

  it("asks for the reduced-motion preference", () => {
    const { matchMedia } = media(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });

  it("asks once, and follows the answer as it changes", () => {
    const { query, matchMedia } = media(false);
    expect(prefersReducedMotion()).toBe(false);
    query.matches = true;
    expect(prefersReducedMotion()).toBe(true);
    query.matches = false;
    expect(prefersReducedMotion()).toBe(false);
    expect(matchMedia).toHaveBeenCalledTimes(1);
  });

  it("asks again after a reset", () => {
    media(true);
    expect(prefersReducedMotion()).toBe(true);
    const next = media(false);
    // Still the first answer: the query is kept.
    expect(prefersReducedMotion()).toBe(true);
    resetReducedMotionForTests();
    expect(prefersReducedMotion()).toBe(false);
    expect(next.matchMedia).toHaveBeenCalledTimes(1);
  });

  it("is false when the query cannot be made, and does not try again", () => {
    const matchMedia = vi.fn(() => {
      throw new Error("no");
    });
    vi.stubGlobal("matchMedia", matchMedia);
    expect(prefersReducedMotion()).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(matchMedia).toHaveBeenCalledTimes(1);
  });
});
