import {
  GLASS_SLIDER_THUMB_MOTION,
  glassThumbLensRect,
  glassThumbLook,
  glassThumbTint,
  glassTicker,
  type GlassCanvasSource,
  type GlassNodeOptions,
} from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSliderLensStage, type SliderLensConfig, type SliderLensStage } from "./lensStage";
import { getBackdropImage } from "../../../lib/backdrop";
import { resetReducedMotionForTests, thumbLensPad } from "../../../lib/thumbLens";

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

/**
 * The stage on real elements, a frame clock the test turns by hand, and a
 * glass node that writes down what it is told instead of drawing (jsdom has
 * no canvas). The thumb's machine is the library's real one.
 */

const glass = vi.hoisted(() => ({
  nodes: [] as Array<{
    options: Record<string, unknown>;
    element: HTMLSpanElement;
    refracting: boolean;
    destroyed: boolean;
    calls: Array<[string, unknown?]>;
  }>,
  refracting: true,
}));

vi.mock("liquid-glass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass")>();
  return {
    ...actual,
    createGlassNode: (options: Record<string, unknown>) => {
      const element = document.createElement("span");
      element.className = String(options.className);
      const node = {
        options,
        element,
        refracting: glass.refracting,
        destroyed: false,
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
          node.destroyed = true;
          element.remove();
        },
      };
      glass.nodes.push(node);
      return node;
    },
  };
});

const CONTROL = { left: 100, top: 40, width: 220, height: 38 };
const CONFIG: SliderLensConfig = {
  thumbWidth: 40,
  thumbHeight: 26,
  trackHeight: 8,
  trackColor: "rgb(120, 120, 128)",
  fillColor: "rgb(0, 122, 255)",
  look: undefined,
  optics: undefined,
  sourceZoom: 1,
  tint: undefined,
  deformation: true,
  lag: true,
  backdrop: undefined,
  renderer: "auto",
};
/** How far the md thumb's left edge travels, and how far down it sits. */
const RAIL = 220 - 40;
const TOP = (38 - 26) / 2;
/** `clientX` of a point `x` px into the slider. */
const at = (x: number) => CONTROL.left + x;

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let stages: SliderLensStage[];

function frame(count = 1, ms = 16): void {
  for (let i = 0; i < count; i += 1) {
    clock += ms;
    const pending = Array.from(frames.values());
    frames.clear();
    for (const callback of pending) callback(clock);
  }
}

/** Runs frames until the stage has gone back to sleep. */
function settle(limit = 600): number {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    frame();
    ran += 1;
  }
  expect(frames.size, "the stage never came to rest").toBe(0);
  return ran;
}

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

function decoded(url: string, width = 400, height = 200): HTMLImageElement {
  const image = getBackdropImage(url);
  Object.defineProperty(image, "complete", { configurable: true, value: true });
  Object.defineProperty(image, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(image, "naturalHeight", { configurable: true, value: height });
  return image;
}

function reduceMotion(): void {
  resetReducedMotionForTests();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

interface Setup {
  stage: SliderLensStage;
  control: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  face: HTMLElement;
}

function setup(
  options: {
    fraction?: number;
    config?: Partial<SliderLensConfig>;
    rect?: typeof CONTROL;
    prepare?: (control: HTMLElement, parent: HTMLElement) => void;
  } = {},
): Setup {
  const parent = document.createElement("div");
  const control = document.createElement("span");
  const track = document.createElement("span");
  const fill = document.createElement("span");
  const face = document.createElement("span");
  track.append(fill);
  control.append(track, face);
  parent.append(control);
  document.body.append(parent);
  place(control, options.rect ?? CONTROL);
  options.prepare?.(control, parent);
  const stage = createSliderLensStage(
    { control, track, fill, face },
    { ...CONFIG, ...options.config },
    options.fraction ?? 0,
  );
  stages.push(stage);
  return { stage, control, track, fill, face };
}

const rtl = (control: HTMLElement) => {
  control.style.direction = "rtl";
};
const node = () => last(glass.nodes);
const updates = (of = node()) =>
  of.calls.filter((call) => call[0] === "update").map((call) => call[1] as Partial<GlassNodeOptions>);
const box = (element: HTMLElement) => ({
  left: parseFloat(element.style.left),
  top: parseFloat(element.style.top),
  width: parseFloat(element.style.width),
  height: parseFloat(element.style.height),
});
const centre = (element: HTMLElement) => box(element).left + box(element).width / 2;
const trackOf = ({ track }: Setup) => ({
  left: parseFloat(track.style.left),
  right: parseFloat(track.style.right),
  top: parseFloat(track.style.top),
  height: parseFloat(track.style.height),
});
const RESTING_TRACK = { left: 20, right: 20, top: 15, height: 8 };

beforeEach(() => {
  glass.nodes.length = 0;
  glass.refracting = true;
  stages = [];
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
  for (const stage of stages) stage.destroy();
  expect(glassTicker.size, "a stage left something in the frame loop").toBe(0);
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetReducedMotionForTests();
});

describe("the first paint", () => {
  it("has the thumb at rest where the value puts it, before any frame", () => {
    const s = setup({ fraction: 0.25 });
    expect(box(s.face)).toEqual({ left: 45, top: TOP, width: 40, height: 26 });
    expect(s.face.style.opacity).toBe("1");
    // The track runs between the thumb's two end centres; the fill reaches the thumb's centre.
    expect(trackOf(s)).toEqual(RESTING_TRACK);
    expect(s.fill.style.width).toBe("45px");
    expect(frames.size).toBe(0);
    expect(glassTicker.size).toBe(0);
  });

  it("spans the rail from the first value to the last", () => {
    const first = setup({ fraction: 0 });
    expect(box(first.face).left).toBe(0);
    expect(first.fill.style.width).toBe("0px");
    const last = setup({ fraction: 1 });
    expect(box(last.face).left).toBe(RAIL);
    expect(last.fill.style.width).toBe("180px");
  });

  it("keeps a fraction outside 0..1 on the rail", () => {
    expect(box(setup({ fraction: -3 }).face).left).toBe(0);
    expect(box(setup({ fraction: 7 }).face).left).toBe(RAIL);
  });

  it("puts the lens's element in the control, last, and draws nothing with it", () => {
    const { control } = setup({ fraction: 0.5 });
    expect(glass.nodes).toHaveLength(1);
    expect(control.lastElementChild).toBe(node().element);
    expect(node().options).toMatchObject({ className: "lgds-thumb-lens", renderer: "auto" });
    expect(node().calls).toEqual([]);
  });

  it("follows the sizes it is given", () => {
    const s = setup({
      fraction: 0.5,
      rect: { left: 0, top: 0, width: 320, height: 52 },
      config: { thumbWidth: 54, thumbHeight: 34, trackHeight: 11 },
    });
    expect(box(s.face)).toEqual({ left: 133, top: 9, width: 54, height: 34 });
    expect(trackOf(s)).toEqual({ left: 27, right: 27, top: 20.5, height: 11 });
    expect(s.fill.style.width).toBe("133px");
  });

  it("mirrors in a right-to-left slider", () => {
    const s = setup({ fraction: 0.25, prepare: rtl });
    expect(box(s.face).left).toBe(RAIL - 45);
    // The fill is still a quarter of the rail; its stylesheet anchors it to the right.
    expect(s.fill.style.width).toBe("45px");
    expect(trackOf(s)).toEqual(RESTING_TRACK);
  });

  it("is safe with no width: nothing to place, nothing to press", () => {
    const s = setup({ fraction: 0.5, rect: { left: 0, top: 0, width: 0, height: 0 } });
    expect(s.fill.style.width).toBe("0px");
    expect(s.face.style.left).toBe("");
    expect(s.stage.press(10, clock)).toBeNull();
    expect(s.stage.pressing).toBe(false);
    expect(s.stage.drag(50)).toBeNull();
    s.stage.hold(true, clock);
    settle();
    expect(node().calls).toEqual([]);
    for (const value of Object.values(trackOf(s))) expect(Number.isFinite(value)).toBe(true);

    place(s.control, CONTROL);
    s.stage.hold(false, clock);
    settle();
    expect(box(s.face)).toEqual({ left: 90, top: TOP, width: 40, height: 26 });
    expect(s.fill.style.width).toBe("90px");
  });

  it("is safe when the thumb is wider than the slider", () => {
    const s = setup({ fraction: 0.5, rect: { left: 0, top: 0, width: 30, height: 38 } });
    expect(box(s.face).left).toBe(0);
    expect(s.fill.style.width).toBe("0px");
    expect(s.stage.press(15, clock)).toBeNull();
    expect(s.stage.pressing).toBe(false);
  });

  it("uses the layout size rather than the size on screen", () => {
    const s = setup({
      fraction: 1,
      rect: { left: 100, top: 40, width: 440, height: 76 },
      prepare: (control) => {
        Object.defineProperty(control, "offsetWidth", { configurable: true, value: 220 });
        Object.defineProperty(control, "offsetHeight", { configurable: true, value: 38 });
      },
    });
    expect(box(s.face)).toEqual({ left: RAIL, top: TOP, width: 40, height: 26 });
    // A press is read in layout px too: twice as far on screen.
    expect(s.stage.press(at(2 * 65), clock)).toBe(0.25);
  });
});

describe("setFraction", () => {
  it("moves the resting thumb at once, without waiting for a frame", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.setFraction(0.75);
    expect(box(s.face).left).toBe(135);
    expect(s.fill.style.width).toBe("135px");
    // Then one frame, and back to sleep with the thumb where it was put.
    expect(glassTicker.size).toBe(1);
    settle();
    expect(box(s.face)).toEqual({ left: 135, top: TOP, width: 40, height: 26 });
    expect(s.face.style.opacity).toBe("1");
  });

  it("does nothing for the value it already has", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.setFraction(0.25);
    expect(glassTicker.size).toBe(0);
    s.stage.setFraction(1);
    settle();
    s.stage.setFraction(5);
    expect(glassTicker.size).toBe(0);
  });

  it("keeps the thumb on the rail", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.setFraction(9);
    expect(box(s.face).left).toBe(RAIL);
    settle();
    s.stage.setFraction(-9);
    expect(box(s.face).left).toBe(0);
    expect(s.fill.style.width).toBe("0px");
    settle();
  });

  it("lets a held thumb travel to the new value instead of jumping", () => {
    const s = setup({ fraction: 0 });
    expect(s.stage.press(at(110), clock)).toBe(0.5);
    s.stage.setFraction(0.5);
    frame(2);
    // Under way: the thumb and the fill are both still nearer the start than the value.
    const early = centre(s.face);
    expect(early).toBeGreaterThan(20);
    expect(early).toBeLessThan(65);
    expect(parseFloat(s.fill.style.width)).toBeGreaterThan(0);
    expect(parseFloat(s.fill.style.width)).toBeLessThan(45);
    settle();
    expect(centre(s.face)).toBeCloseTo(110, 1);
    expect(parseFloat(s.fill.style.width)).toBeCloseTo(90, 1);
  });
});

describe("press", () => {
  it("on the thumb grabs it: no value to seek to", () => {
    const s = setup({ fraction: 0.25 });
    expect(s.stage.pressing).toBe(false);
    expect(s.stage.press(at(65), clock)).toBeNull();
    expect(s.stage.pressing).toBe(true);
    settle();
    // Lifted where it was.
    expect(centre(s.face)).toBeCloseTo(65, 2);
    expect(box(s.face).width).toBeGreaterThan(40);
    expect(s.fill.style.width).toBe("45px");
  });

  it("reaches a little past a thumb's edge, and no further", () => {
    // The md thumb is 40 wide: its half is 20, the reach 22.
    for (const [offset, grabbed] of [
      [-22, true],
      [22, true],
      [19, true],
      [-23, false],
      [23, false],
    ] as const) {
      const s = setup({ fraction: 0.5 });
      const sought = s.stage.press(at(110 + offset), clock);
      expect(sought === null, `a press ${offset}px from the centre`).toBe(grabbed);
      if (!grabbed) expect(sought).toBeCloseTo(0.5 + offset / RAIL, 9);
    }
  });

  it("grabs a wide thumb anywhere on it", () => {
    const config = { thumbWidth: 80 };
    // Rail 140; at a half the thumb spans 70..150.
    expect(setup({ fraction: 0.5, config }).stage.press(at(72), clock)).toBeNull();
    expect(setup({ fraction: 0.5, config }).stage.press(at(149), clock)).toBeNull();
    expect(setup({ fraction: 0.5, config }).stage.press(at(152), clock)).toBeCloseTo(112 / 140, 9);
  });

  it("on the bare track says where to seek: the thumb's centre under the pointer", () => {
    expect(setup().stage.press(at(110), clock)).toBe(0.5);
    expect(setup().stage.press(at(200), clock)).toBe(1);
    expect(setup().stage.press(at(155), clock)).toBe(0.75);
    // Past the last place the thumb's centre can be.
    expect(setup().stage.press(at(219), clock)).toBe(1);
    expect(setup({ fraction: 1 }).stage.press(at(3), clock)).toBe(0);
    expect(setup({ fraction: 1 }).stage.press(at(20), clock)).toBe(0);
  });

  it("reads right to left", () => {
    expect(setup({ prepare: rtl }).stage.press(at(65), clock)).toBe(0.75);
    expect(setup({ prepare: rtl }).stage.press(at(20), clock)).toBe(1);
    // The thumb of a zero value rests at the right end.
    expect(setup({ prepare: rtl }).stage.press(at(200), clock)).toBeNull();
    expect(setup({ prepare: rtl, fraction: 1 }).stage.press(at(200), clock)).toBe(0);
  });

  it("does not change the thumb's place by itself", () => {
    const s = setup({ fraction: 0.25 });
    expect(s.stage.press(at(155), clock)).toBe(0.75);
    settle();
    // The value is the caller's to set.
    expect(centre(s.face)).toBeCloseTo(65, 2);
  });

  it("takes one press at a time", () => {
    const s = setup({ fraction: 0.25 });
    expect(s.stage.press(at(65), clock)).toBeNull();
    expect(s.stage.press(at(155), clock)).toBeNull();
    // The first press is still the one being dragged.
    expect(s.stage.drag(at(65 + 18))).toBeCloseTo(0.35, 9);
  });

  it("measures the slider again, in case it moved or changed", () => {
    const s = setup();
    place(s.control, { left: 0, top: 0, width: 400, height: 38 });
    expect(s.stage.press(200, clock)).toBe(0.5);
  });

  it("lifts the thumb into the lens", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.press(at(110), clock);
    frame(3);
    expect(box(s.face).width).toBeGreaterThan(40);
    expect(Number(s.face.style.opacity)).toBeLessThan(1);
    expect(node().element.style.visibility).toBe("visible");
    expect(box(node().element)).toEqual(box(s.face));
    settle();

    const look = glassThumbLook("slider", "light");
    const rect = glassThumbLensRect({ width: 40, height: 26 }, { progress: 1, stretch: 0 }, "slider", look);
    const held = box(s.face);
    expect(held.left).toBeCloseTo(90 + rect.x, 2);
    expect(held.top).toBeCloseTo(TOP + rect.y, 2);
    expect(held.width).toBeCloseTo(rect.width, 2);
    expect(held.height).toBeCloseTo(rect.height, 2);
    expect(Number(s.face.style.opacity)).toBeCloseTo(0, 2);

    const latest = last(updates());
    const pad = thumbLensPad("slider", { width: 40, height: 26 }, look);
    expect(latest.sourceWidth).toBe(220 + pad * 2);
    expect(latest.sourceHeight).toBe(38 + pad * 2);
    expect(latest.lensX).toBeCloseTo(held.left + pad, 2);
    expect(latest.lensY).toBeCloseTo(held.top + pad, 2);
    expect(latest.thumb).toMatchObject({ kind: "slider", look });
    expect(latest.thumb!.lift).toBeCloseTo(1, 3);
  });

  it("keeps the face when the node draws no glass", () => {
    glass.refracting = false;
    const s = setup({ fraction: 0.5 });
    s.stage.press(at(110), clock);
    settle();
    expect(s.face.style.opacity).toBe("1");
    expect(box(s.face).width).toBeGreaterThan(40);
    expect(node().element.style.visibility).toBe("");
  });

  it("is lifted at once under reduced motion", () => {
    reduceMotion();
    const s = setup({ fraction: 0.5 });
    s.stage.press(at(110), clock);
    frame();
    expect(last(updates()).thumb!.lift).toBe(1);
    expect(frames.size).toBe(0);
    s.stage.release(clock);
    frame();
    expect(box(s.face)).toEqual({ left: 90, top: TOP, width: 40, height: 26 });
    expect(frames.size).toBe(0);
  });
});

describe("drag", () => {
  it("is nothing without a press", () => {
    const s = setup({ fraction: 0.5 });
    expect(s.stage.drag(at(10))).toBeNull();
    expect(glassTicker.size).toBe(0);
  });

  it("moves the value by how far the pointer moved along the rail", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.press(at(65), clock);
    expect(s.stage.drag(at(65))).toBe(0.25);
    expect(s.stage.drag(at(65 + 90))).toBe(0.75);
    expect(s.stage.drag(at(65 - 18))).toBeCloseTo(0.15, 9);
  });

  it("keeps the thumb under the place it was grabbed by", () => {
    const s = setup({ fraction: 0.25 });
    // Ten px right of its centre.
    expect(s.stage.press(at(75), clock)).toBeNull();
    expect(s.stage.drag(at(75))).toBe(0.25);
    expect(s.stage.drag(at(75 + 36))).toBeCloseTo(0.45, 9);
  });

  it("carries on from where a press on the track sought to", () => {
    const s = setup();
    expect(s.stage.press(at(110), clock)).toBe(0.5);
    expect(s.stage.drag(at(128))).toBeCloseTo(0.6, 9);
  });

  it("stops at the two ends", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.press(at(65), clock);
    expect(s.stage.drag(at(5000))).toBe(1);
    expect(s.stage.drag(at(-5000))).toBe(0);
    expect(s.stage.drag(at(200))).toBe(1);
    expect(s.stage.drag(at(20))).toBe(0);
  });

  it("reads right to left", () => {
    const s = setup({ fraction: 0.25, prepare: rtl });
    // The thumb's centre is at 220 - 65.
    expect(s.stage.press(at(155), clock)).toBeNull();
    expect(s.stage.drag(at(155 - 90))).toBe(0.75);
    expect(s.stage.drag(at(155 + 18))).toBeCloseTo(0.15, 9);
    expect(s.stage.drag(at(-400))).toBe(1);
  });

  it("is read in layout px under a scaled ancestor", () => {
    const s = setup({
      fraction: 0.25,
      rect: { left: 100, top: 40, width: 440, height: 76 },
      prepare: (control) => {
        Object.defineProperty(control, "offsetWidth", { configurable: true, value: 220 });
        Object.defineProperty(control, "offsetHeight", { configurable: true, value: 38 });
      },
    });
    s.stage.press(at(130), clock);
    expect(s.stage.drag(at(130 + 180))).toBe(0.75);
  });
});

describe("a pull past an end", () => {
  const { pullLimit, trackSqueeze } = GLASS_SLIDER_THUMB_MOTION;

  /** Grabs the thumb and drags `distance` px from where it is, the way the component does. */
  function pull(s: Setup, from: number, distance: number): void {
    expect(s.stage.press(at(from), clock)).toBeNull();
    const next = s.stage.drag(at(from + distance));
    s.stage.setFraction(next!);
    settle();
  }

  it("stretches the track towards the pull and thins it", () => {
    const s = setup({ fraction: 1 });
    pull(s, 200, 60);
    const track = trackOf(s);
    // The far end goes with the thumb; the near end stays.
    expect(track.left).toBe(20);
    expect(track.right).toBeLessThan(20);
    expect(track.right).toBeGreaterThanOrEqual(20 - pullLimit);
    const stretched = 20 - track.right;
    expect(track.height).toBeCloseTo(8 * (1 - (stretched / pullLimit) * trackSqueeze), 2);
    expect(track.height).toBeLessThan(8);
    // Thinner about the same centre line.
    expect(track.top + track.height / 2).toBeCloseTo(19, 2);
    // The fill reaches the stretched end, and the thumb is past its last place.
    expect(parseFloat(s.fill.style.width)).toBeCloseTo(180 + stretched, 2);
    expect(centre(s.face)).toBeCloseTo(200 + stretched, 1);
  });

  it("gives less the harder it is pulled, and never more than the limit", () => {
    const reach = (distance: number) => {
      const s = setup({ fraction: 1 });
      pull(s, 200, distance);
      return { stretched: 20 - trackOf(s).right, height: trackOf(s).height };
    };
    const little = reach(10);
    const more = reach(60);
    const far = reach(100000);
    expect(little.stretched).toBeGreaterThan(0);
    expect(more.stretched).toBeGreaterThan(little.stretched);
    expect(far.stretched).toBeGreaterThan(more.stretched);
    expect(far.stretched).toBeLessThanOrEqual(pullLimit);
    // Less than the pointer moved.
    expect(little.stretched).toBeLessThan(10);
    expect(more.height).toBeLessThan(little.height);
    expect(far.height).toBeGreaterThanOrEqual(8 * (1 - trackSqueeze) - 0.001);
    expect(far.height).toBeCloseTo(8 * (1 - trackSqueeze), 1);
  });

  it("stretches the near end for a pull past the start, and leaves nothing filled", () => {
    const s = setup({ fraction: 0 });
    pull(s, 20, -60);
    const track = trackOf(s);
    expect(track.right).toBe(20);
    expect(track.left).toBeLessThan(20);
    expect(track.left).toBeGreaterThanOrEqual(20 - pullLimit);
    expect(track.height).toBeLessThan(8);
    expect(s.fill.style.width).toBe("0px");
    expect(centre(s.face)).toBeCloseTo(track.left, 1);
  });

  it("does not stretch for a drag that stays on the rail", () => {
    const s = setup({ fraction: 0.5 });
    pull(s, 110, 60);
    expect(trackOf(s)).toEqual(RESTING_TRACK);
    expect(centre(s.face)).toBeCloseTo(170, 1);
  });

  it("mirrors right to left: past the last value is to the left", () => {
    const s = setup({ fraction: 1, prepare: rtl });
    pull(s, 20, -60);
    const track = trackOf(s);
    expect(track.right).toBe(20);
    expect(track.left).toBeLessThan(20);
    expect(parseFloat(s.fill.style.width)).toBeCloseTo(180 + (20 - track.left), 2);
    expect(centre(s.face)).toBeCloseTo(track.left, 1);
  });

  it("springs back when the pointer comes back, or lets go", () => {
    const s = setup({ fraction: 1 });
    pull(s, 200, 60);
    s.stage.drag(at(200));
    settle();
    expect(trackOf(s)).toEqual(RESTING_TRACK);

    s.stage.drag(at(260));
    settle();
    expect(trackOf(s).right).toBeLessThan(20);
    s.stage.release(clock);
    settle();
    expect(trackOf(s)).toEqual(RESTING_TRACK);
    expect(s.fill.style.width).toBe("180px");
    expect(box(s.face)).toEqual({ left: RAIL, top: TOP, width: 40, height: 26 });
  });

  it("does not pull under reduced motion", () => {
    reduceMotion();
    const s = setup({ fraction: 1 });
    pull(s, 200, 60);
    expect(trackOf(s)).toEqual(RESTING_TRACK);
    expect(s.fill.style.width).toBe("180px");
  });
});

describe("release", () => {
  it("lets the thumb down where the value is, and comes to rest", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.press(at(65), clock);
    s.stage.setFraction(s.stage.drag(at(155))!);
    frame(30);
    s.stage.release(clock);
    expect(s.stage.pressing).toBe(false);
    settle();
    expect(box(s.face)).toEqual({ left: 135, top: TOP, width: 40, height: 26 });
    expect(s.face.style.opacity).toBe("1");
    expect(node().element.style.visibility).toBe("");
    expect(s.fill.style.width).toBe("135px");
    expect(glassTicker.size).toBe(0);
  });

  it("is nothing without a press", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.release(clock);
    expect(glassTicker.size).toBe(0);
  });

  it("frees the stage for the next press", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.press(at(65), clock);
    s.stage.release(clock);
    expect(s.stage.drag(at(100))).toBeNull();
    expect(s.stage.press(at(155), clock)).toBe(0.75);
  });
});

describe("hold", () => {
  const lifted = (s: Setup) => box(s.face).width > 40.5;

  it("keeps the thumb lifted with nothing pressing it", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    expect(s.stage.pressing).toBe(false);
    settle();
    expect(lifted(s)).toBe(true);
    expect(centre(s.face)).toBeCloseTo(110, 2);
    // Asleep, and still up.
    frame(10);
    expect(lifted(s)).toBe(true);

    s.stage.hold(false, clock);
    settle();
    expect(box(s.face)).toEqual({ left: 90, top: TOP, width: 40, height: 26 });
  });

  it("does nothing when told what it already knows", () => {
    const s = setup();
    s.stage.hold(false, clock);
    expect(glassTicker.size).toBe(0);
    s.stage.hold(true, clock);
    settle();
    s.stage.hold(true, clock);
    expect(glassTicker.size).toBe(0);
  });

  it("outlasts a press: the release leaves it lifted", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    s.stage.press(at(110), clock);
    s.stage.setFraction(s.stage.drag(at(146))!);
    s.stage.release(clock);
    settle();
    expect(lifted(s)).toBe(true);
    expect(centre(s.face)).toBeCloseTo(146, 1);
  });

  it("ended during a press, waits for the release", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    s.stage.press(at(110), clock);
    settle();
    s.stage.hold(false, clock);
    settle();
    expect(lifted(s)).toBe(true);
    s.stage.release(clock);
    settle();
    expect(lifted(s)).toBe(false);
  });

  it("moves with the value while it is held", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.hold(true, clock);
    settle();
    s.stage.setFraction(0.75);
    settle();
    expect(lifted(s)).toBe(true);
    expect(centre(s.face)).toBeCloseTo(155, 1);
    expect(parseFloat(s.fill.style.width)).toBeCloseTo(135, 1);
  });
});

describe("the scene the lens bends", () => {
  function recorder() {
    const calls: string[] = [];
    const round = (value: number) => Math.round(value * 1000) / 1000;
    const ctx = {
      set fillStyle(value: string) {
        calls.push(`fillStyle ${value}`);
      },
      fillRect: (...values: number[]) => calls.push(`fillRect ${values.join(" ")}`),
      drawImage: (image: HTMLImageElement, ...values: number[]) =>
        calls.push(`drawImage ${image.src.split("/").pop()} ${values.join(" ")}`),
      beginPath: () => calls.push("begin"),
      moveTo: (x: number, y: number) => calls.push(`move ${round(x)} ${round(y)}`),
      lineTo: () => undefined,
      arc: (_x: number, _y: number, radius: number) => {
        if (last(calls) !== `radius ${round(radius)}`) calls.push(`radius ${round(radius)}`);
      },
      closePath: () => calls.push("close"),
      fill: () => calls.push("fill"),
      save: () => calls.push("save"),
      clip: () => calls.push("clip"),
      restore: () => calls.push("restore"),
    };
    return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
  }
  const paint = (width = 346, height = 164) => {
    const { calls, ctx } = recorder();
    (node().options.drawSource as GlassCanvasSource)({
      ctx,
      metrics: { sourceWidth: width, sourceHeight: height },
    } as Parameters<GlassCanvasSource>[0]);
    return calls;
  };
  const pad = thumbLensPad("slider", { width: 40, height: 26 }, glassThumbLook("slider", "light"));

  it("is the page's colour with the track on it, when nothing is filled", () => {
    setup({ fraction: 0 });
    expect(paint()).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 346 164",
      "begin",
      // A pill: the track's box inside the pad, rounded by half its height.
      `move ${pad + 20 + 4} ${pad + 15}`,
      "radius 4",
      "close",
      "fillStyle rgb(120, 120, 128)",
      "fill",
    ]);
  });

  it("has the fill over the track up to the thumb, cut off by the track", () => {
    setup({ fraction: 0.25 });
    expect(paint().slice(8)).toEqual([
      "save",
      "clip",
      "begin",
      `move ${pad + 20 + 4} ${pad + 15}`,
      "radius 4",
      "close",
      "fillStyle rgb(0, 122, 255)",
      "fill",
      "restore",
    ]);
  });

  it("fills from the right in a right-to-left slider", () => {
    setup({ fraction: 0.25, prepare: rtl });
    // 45 px of fill ending at the track's right end.
    expect(paint().slice(10, 12)).toEqual(["begin", `move ${pad + 200 - 45 + 4} ${pad + 15}`]);
  });

  it("draws the track stretched and thinned while it is pulled", () => {
    const s = setup({ fraction: 1 });
    s.stage.press(at(200), clock);
    s.stage.drag(at(400));
    settle();
    const track = trackOf(s);
    expect(track.height).toBeLessThan(8);
    const calls = paint();
    // Written to the styles to a thousandth of a px.
    const [x, y] = calls[3]!.split(" ").slice(1).map(Number);
    expect(calls[3]!.startsWith("move ")).toBe(true);
    expect(x).toBeCloseTo(pad + 20 + track.height / 2, 2);
    expect(y).toBeCloseTo(pad + track.top, 2);
    expect(Number(calls[4]!.split(" ")[1])).toBeCloseTo(track.height / 2, 2);
    // Filled to its stretched end.
    expect(calls.slice(8, 10)).toEqual(["save", "clip"]);
  });

  it("is drawn again when the thumb moves, and not when it does not", () => {
    const s = setup({ fraction: 0.25 });
    s.stage.hold(true, clock);
    settle();
    const versions = () => updates().map((update) => update.sourceVersion);
    const resting = last(versions());
    s.stage.wake();
    frame(3);
    expect(last(versions())).toBe(resting);
    s.stage.setFraction(0.5);
    settle();
    expect(last(versions())).not.toBe(resting);
  });

  it("takes the colour behind the slider, and the look that suits it", () => {
    const s = setup({
      fraction: 0.5,
      prepare: (_control, parent) => {
        parent.style.backgroundColor = "rgb(21, 23, 28)";
      },
    });
    expect(paint()[0]).toBe("fillStyle rgb(21, 23, 28)");
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "dark"));
  });

  it("looks again at what is behind it each time it wakes", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "light"));
    s.control.parentElement!.style.backgroundColor = "rgb(0, 0, 0)";
    s.stage.wake();
    frame();
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "dark"));
  });

  it("uses the look it is given over the one the surface suggests", () => {
    const s = setup({ fraction: 0.5, config: { look: { appearance: "dark", growX: 0, growY: 0 } } });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("slider", "dark"), growX: 0, growY: 0 });
    expect(box(s.face).width).toBeCloseTo(40, 2);
    expect(box(s.face).height).toBeCloseTo(26, 2);
  });

  it("draws an image behind the slider while the thumb is lifted", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-slider.png", 400, 200);
    const s = setup({
      fraction: 0.5,
      config: { backdrop: { image: "/stage-slider.png", anchor: { current: section } } },
    });
    expect(paint().some((call) => call.startsWith("drawImage"))).toBe(false);
    s.stage.hold(true, clock);
    settle();
    expect(paint()[2]).toBe(`drawImage stage-slider.png ${-(100 - pad)} ${-(40 - pad)} 800 400`);
    const version = last(updates()).sourceVersion;

    place(s.control, { ...CONTROL, top: 10 });
    s.stage.wake();
    frame();
    expect(paint()[2]).toBe(`drawImage stage-slider.png ${-(100 - pad)} ${-(10 - pad)} 800 400`);
    expect(last(updates()).sourceVersion).not.toBe(version);
  });

  it("wakes when an image it was waiting for arrives, until it is destroyed", () => {
    const { stage } = setup({ config: { backdrop: { image: "/stage-slider-late.png" } } });
    expect(glassTicker.size).toBe(0);
    getBackdropImage("/stage-slider-late.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(1);
    settle();

    stage.configure({ ...CONFIG, backdrop: { image: "/stage-slider-later.png" } });
    settle();
    stage.destroy();
    getBackdropImage("/stage-slider-later.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
  });
});

describe("configure", () => {
  it("places the thumb and the track again for new sizes, at once", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.configure({ ...CONFIG, thumbWidth: 34, thumbHeight: 22, trackHeight: 7 });
    expect(box(s.face)).toEqual({ left: 93, top: 8, width: 34, height: 22 });
    expect(trackOf(s)).toEqual({ left: 17, right: 17, top: 15.5, height: 7 });
    expect(s.fill.style.width).toBe("93px");
    expect(node().calls).toContainEqual(["invalidate"]);
    expect(glassTicker.size).toBe(1);
    settle();
  });

  it("measures the slider again", () => {
    const s = setup({ fraction: 0.25 });
    place(s.control, { ...CONTROL, width: 320 });
    s.stage.configure(CONFIG);
    expect(box(s.face).left).toBe(70);
    s.control.style.direction = "rtl";
    s.stage.configure(CONFIG);
    expect(box(s.face).left).toBe(280 - 70);
    settle();
  });

  it("keeps the same lens when the renderer is the same", () => {
    const { stage } = setup();
    stage.configure({ ...CONFIG, fillColor: "rgb(1, 2, 3)" });
    expect(glass.nodes).toHaveLength(1);
    expect(node().destroyed).toBe(false);
    settle();
  });

  it("replaces the lens when the renderer changes", () => {
    const { stage, control } = setup({ fraction: 0.5 });
    const first = node();
    stage.configure({ ...CONFIG, renderer: "webgl" });
    expect(glass.nodes).toHaveLength(2);
    expect(first.destroyed).toBe(true);
    expect(first.element.isConnected).toBe(false);
    expect(node().options.renderer).toBe("webgl");
    expect(control.lastElementChild).toBe(node().element);
    expect(control.querySelectorAll(".lgds-thumb-lens")).toHaveLength(1);

    stage.hold(true, clock);
    settle();
    expect(updates(first)).toHaveLength(0);
    expect(updates().length).toBeGreaterThan(0);
  });

  it("draws the new colours", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    const version = last(updates()).sourceVersion;
    s.stage.configure({ ...CONFIG, fillColor: "rgb(9, 9, 9)" });
    settle();
    expect(last(updates()).sourceVersion).not.toBe(version);
    expect(String(last(updates()).sourceVersion)).toContain("rgb(9, 9, 9)");
  });
});

describe("resizing, wake and destroy", () => {
  it("follows the slider's size when the browser reports a change", () => {
    const observed: Element[] = [];
    let report: () => void = () => undefined;
    let disconnected = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          report = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          disconnected += 1;
        }
      },
    );
    const s = setup({ fraction: 0.5 });
    expect(observed).toEqual([s.control]);

    place(s.control, { ...CONTROL, width: 320 });
    report();
    expect(box(s.face).left).toBe(90);
    frame();
    expect(box(s.face).left).toBe(140);
    expect(s.fill.style.width).toBe("140px");
    settle();

    s.stage.destroy();
    expect(disconnected).toBe(1);
  });

  it("works where there is no ResizeObserver", () => {
    expect(typeof ResizeObserver).toBe("undefined");
    const { stage } = setup();
    expect(() => stage.destroy()).not.toThrow();
  });

  it("runs one frame and sleeps when nothing is going on", () => {
    const { stage } = setup();
    stage.wake();
    expect(glassTicker.size).toBe(1);
    frame();
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("stops in the middle of a move, and takes the lens with it", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.press(at(110), clock);
    frame(5);
    const left = box(s.face);
    s.stage.destroy();
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
    expect(node().destroyed).toBe(true);
    expect(s.control.querySelector(".lgds-thumb-lens")).toBeNull();
    frame(5);
    expect(box(s.face)).toEqual(left);
  });
});

describe("a stage that has never run a frame", () => {
  it("travels from where the thumb rests on its very first press on the track", () => {
    const s = setup({ fraction: 0.25 });
    expect(frames.size).toBe(0);
    expect(s.stage.press(at(200), clock)).toBe(1);
    s.stage.setFraction(1);
    frame(1);
    // One frame in, it has left 0.25 (45 px along the rail) and is nowhere near 180.
    expect(box(s.face).left + box(s.face).width / 2 - 20).toBeGreaterThan(44);
    expect(box(s.face).left + box(s.face).width / 2 - 20).toBeLessThan(90);
    settle();
    expect(centre(s.face)).toBeCloseTo(200, 1);
  });

  it("is held up where the value is, and travels from there when the value changes", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    expect(centre(s.face)).toBeCloseTo(110, 1);
    s.stage.setFraction(1);
    frame(2);
    expect(centre(s.face)).toBeLessThan(160);
    settle();
    expect(centre(s.face)).toBeCloseTo(200, 1);
  });

  it("measures the slider again when it wakes, where nothing reports a change of size", () => {
    expect(typeof ResizeObserver).toBe("undefined");
    const s = setup({ fraction: 1 });
    expect(box(s.face).left).toBe(RAIL);
    place(s.control, { ...CONTROL, width: 320 });
    s.stage.wake();
    frame();
    expect(box(s.face).left).toBe(320 - 40);
    settle();
  });
});

describe("letting go", () => {
  it("lets the thumb finish its way to the value when it is let go early", () => {
    const s = setup({ fraction: 0 });
    expect(s.stage.press(at(200), clock)).toBe(1);
    s.stage.setFraction(1);
    frame(2);
    s.stage.release(clock);
    frame(1);
    // Still under way: it has not jumped to the value because the pointer went.
    expect(centre(s.face)).toBeLessThan(150);
    settle();
    expect(box(s.face)).toEqual({ left: RAIL, top: TOP, width: 40, height: 26 });
  });

  it("drops a pull past the end even while the thumb is held up", () => {
    const s = setup({ fraction: 1 });
    s.stage.hold(true, clock);
    settle();
    expect(s.stage.press(at(200), clock)).toBeNull();
    s.stage.drag(at(260));
    settle();
    expect(trackOf(s).right).toBeLessThan(20);
    s.stage.release(clock);
    settle();
    // Held up still, and no longer pulled.
    expect(box(s.face).width).toBeGreaterThan(40.5);
    expect(trackOf(s)).toEqual(RESTING_TRACK);
  });
});

describe("configure, while the thumb is held up", () => {
  it("looks again at what is behind the slider, at once", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    (s.control.parentElement as HTMLElement).style.backgroundColor = "rgb(10, 10, 10)";
    s.stage.configure({ ...CONFIG });
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "dark"));
    settle();
  });

  it("draws a new look at once, before any frame", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    s.stage.configure({ ...CONFIG, look: { growX: 0, growY: 0 } });
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("slider", "light"), growX: 0, growY: 0 });
    expect(box(s.face).width).toBeCloseTo(40, 2);
    settle();
  });
});

describe("the control's own lens settings", () => {
  const optics = { scaleX: 14, scaleY: 9, chroma: 2, glow: 0.4, blur: 1.5, splay: 0.5 };

  it("draws the default look when it is given none", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "light"));
    expect(last(updates()).sourceZoom).toBe(1);
  });

  it("lays them over the look the lens is drawn with", () => {
    const s = setup({ fraction: 0.5, config: { optics: { ...optics, width: 44, height: 30 } } });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("slider", "light"), ...optics });
  });

  it("keeps them on the look of a dark surface", () => {
    const s = setup({ fraction: 0.5, config: { optics } });
    (s.control.parentElement as HTMLElement).style.backgroundColor = "rgb(10, 10, 10)";
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("slider", "dark"), ...optics });
  });

  it("puts the numbers of a settings object over them", () => {
    const s = setup({ fraction: 0.5, config: { optics, look: { chroma: 0.25, veil: 0.4 } } });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.look).toEqual({
      ...glassThumbLook("slider", "light"),
      ...optics,
      chroma: 0.25,
      veil: 0.4,
    });
  });

  it("does not change how far the lens grows, or how much scene is drawn around it", () => {
    const plain = setup({ fraction: 0.5 });
    plain.stage.hold(true, clock);
    settle();
    const before = last(updates());
    const s = setup({ fraction: 0.5, config: { optics } });
    s.stage.hold(true, clock);
    settle();
    const after = last(updates());
    expect(after.lens).toEqual(before.lens);
    expect([after.sourceWidth, after.sourceHeight, after.lensX, after.lensY]).toEqual([
      before.sourceWidth,
      before.sourceHeight,
      before.lensX,
      before.lensY,
    ]);
  });

  it("draws new ones at once, before any frame, and goes back to the default without them", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    const before = updates().length;
    s.stage.configure({ ...CONFIG, optics: { chroma: 3 } });
    expect(updates().length).toBeGreaterThan(before);
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("slider", "light"), chroma: 3 });
    s.stage.configure({ ...CONFIG });
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "light"));
    settle();
  });

  it("zooms the scene behind the lens as it is told", () => {
    const s = setup({ fraction: 0.5, config: { sourceZoom: 0.8 } });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).sourceZoom).toBe(0.8);
    s.stage.configure({ ...CONFIG, sourceZoom: 1.3 });
    expect(last(updates()).sourceZoom).toBe(1.3);
    settle();
  });
});

describe("the control's tint", () => {
  it("draws the lens untinted when it is given none", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    expect("tint" in last(updates()).thumb!).toBe(false);
  });

  it("goes over the lens, as a thumb draws it", () => {
    const s = setup({ fraction: 0.5, config: { tint: "rose" } });
    s.stage.hold(true, clock);
    settle();
    expect(last(updates()).thumb!.tint).toEqual(glassThumbTint("rose"));
    expect(last(updates()).thumb!.tint!.fill).toEqual([1, 125 / 255, 157 / 255, 0.15]);
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("slider", "light"));
  });

  it("draws a new one at once, before any frame, and none again without it", () => {
    const s = setup({ fraction: 0.5 });
    s.stage.hold(true, clock);
    settle();
    const before = updates().length;
    s.stage.configure({ ...CONFIG, tint: { color: "#0000ff", opacity: 0.5 } });
    expect(updates().length).toBeGreaterThan(before);
    expect(last(updates()).thumb!.tint).toMatchObject({ fill: [0, 0, 1, 0.5] });
    s.stage.configure({ ...CONFIG });
    expect("tint" in last(updates()).thumb!).toBe(false);
    settle();
  });
});

describe("told not to deform, or not to lag", () => {
  /** Presses at `from` px and drags `distance` px further, past an end. */
  const pull = (s: Setup, from: number, distance: number): void => {
    expect(s.stage.press(at(from), clock)).toBeNull();
    const next = s.stage.drag(at(from + distance));
    s.stage.setFraction(next!);
    settle();
  };
  /** The widest and the narrowest the lens gets while the held thumb is thrown along the track. */
  const widths = (config: Partial<SliderLensConfig>) => {
    const s = setup({ fraction: 0.2, config });
    s.stage.hold(true, clock);
    settle();
    const rest = box(s.face).width;
    s.stage.setFraction(0.9);
    const seen: number[] = [];
    for (let i = 0; i < 90; i += 1) {
      frame();
      seen.push(box(s.face).width);
    }
    settle();
    return { rest, widest: Math.max(...seen), narrowest: Math.min(...seen) };
  };

  it("the lens keeps its shape while the thumb is thrown along the track", () => {
    const loose = widths({});
    expect(loose.widest).toBeGreaterThan(loose.rest + 1);
    for (const config of [{ deformation: false }, { lag: false }, { deformation: false, lag: false }]) {
      const stiff = widths(config);
      expect(stiff.rest).toBeCloseTo(loose.rest, 3);
      expect(stiff.widest).toBeCloseTo(stiff.rest, 3);
      expect(stiff.narrowest).toBeCloseTo(stiff.rest, 3);
    }
  });

  it("without deformation the track is not pulled past its end; without lag it still is", () => {
    const stiff = setup({ fraction: 1, config: { deformation: false } });
    pull(stiff, 200, 60);
    expect(trackOf(stiff)).toEqual(RESTING_TRACK);
    const lagless = setup({ fraction: 1, config: { lag: false } });
    pull(lagless, 200, 60);
    expect(trackOf(lagless).right).toBeLessThan(20);
    for (const s of [stiff, lagless]) s.stage.release(clock);
    settle();
  });

  it("follows the props as they change", () => {
    const s = setup({ fraction: 1 });
    s.stage.configure({ ...CONFIG, deformation: false });
    pull(s, 200, 60);
    expect(trackOf(s)).toEqual(RESTING_TRACK);
    s.stage.configure({ ...CONFIG });
    s.stage.drag(at(261));
    settle();
    expect(trackOf(s).right).toBeLessThan(20);
    s.stage.release(clock);
    settle();
  });
});
