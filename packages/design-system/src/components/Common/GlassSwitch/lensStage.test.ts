import {
  GLASS_SWITCH_THUMB_MOTION,
  glassCubicBezier,
  glassThumbLensRect,
  glassThumbLook,
  glassThumbTint,
  glassTicker,
  type GlassCanvasSource,
  type GlassNodeOptions,
} from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSwitchLensStage, type SwitchLensConfig, type SwitchLensStage } from "./lensStage";
import { getBackdropImage } from "../../../lib/backdrop";
import { continuousCapsulePath, traceContinuousCapsule } from "../../../lib/continuousCapsule";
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

const CONTROL = { left: 200, top: 40, width: 68, height: 36 };
const CONFIG: SwitchLensConfig = {
  thumbWidth: 36,
  thumbHeight: 26,
  thumbInsetX: 5,
  trackInsetX: 3,
  trackHeight: 30,
  trackColor: "rgb(120, 120, 128)",
  fillColor: "rgb(52, 199, 89)",
  look: undefined,
  optics: undefined,
  sourceZoom: 1,
  tint: undefined,
  deformation: true,
  backdrop: undefined,
  renderer: "auto",
};
/** Where the md thumb rests: off, on, and how far down. */
const OFF = 5;
const ON = 68 - 5 - 36;
const TOP = (36 - 26) / 2;

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let stages: SwitchLensStage[];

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
  stage: SwitchLensStage;
  control: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  face: HTMLElement;
  paint: HTMLElement;
}

function setup(
  options: {
    checked?: boolean;
    config?: Partial<SwitchLensConfig>;
    rect?: typeof CONTROL;
    prepare?: (control: HTMLElement, parent: HTMLElement) => void;
  } = {},
): Setup {
  const parent = document.createElement("div");
  // A div, not a button: jsdom gives a bare button the browser's own grey, which the styled one resets.
  const control = document.createElement("div");
  const track = document.createElement("span");
  const fill = document.createElement("span");
  const face = document.createElement("span");
  const paint = document.createElement("span");
  track.append(fill);
  face.append(paint);
  control.append(track, face);
  parent.append(control);
  document.body.append(parent);
  place(control, options.rect ?? CONTROL);
  options.prepare?.(control, parent);
  const stage = createSwitchLensStage(
    { control, track, fill, face, paint },
    { ...CONFIG, ...options.config },
    options.checked ?? false,
  );
  stages.push(stage);
  return { stage, control, track, fill, face, paint };
}

const node = () => last(glass.nodes);
const updates = (of = node()) =>
  of.calls.filter((call) => call[0] === "update").map((call) => call[1] as Partial<GlassNodeOptions>);
const box = (element: HTMLElement) => ({
  left: parseFloat(element.style.left),
  top: parseFloat(element.style.top),
  width: parseFloat(element.style.width),
  height: parseFloat(element.style.height),
});
const capsule = (width: number, height: number) => `path("${continuousCapsulePath(width, height)}")`;
const numbers = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
/** The outline is traced from the box before it is rounded for CSS: equal to within that rounding. */
function expectCapsule(path: string, width: number, height: number): void {
  const expected = numbers(capsule(width, height));
  const actual = numbers(path);
  expect(path.replace(/-?\d+(\.\d+)?/g, "#")).toBe(capsule(width, height).replace(/-?\d+(\.\d+)?/g, "#"));
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => expect(Math.abs(value - expected[index]!)).toBeLessThan(0.005));
}

/** Holds the thumb lifted until it has stopped moving. */
function lift({ stage }: Setup): void {
  stage.machine.hold(true, clock);
  stage.wake();
  settle();
}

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
  it("has the thumb at rest on the off side, before any frame", () => {
    const { control, track, fill, face, paint } = setup();
    expect(box(face)).toEqual({ left: OFF, top: TOP, width: 36, height: 26 });
    expect(face.style.opacity).toBe("1");
    expect(paint.style.clipPath).toBe(capsule(36, 26));
    expect(track.style.clipPath).toBe(capsule(68 - 6, 30));
    expect(fill.style.opacity).toBe("0");
    expect(control.hasAttribute("data-lifted")).toBe(false);
    // Nothing moves: no frame was asked for.
    expect(frames.size).toBe(0);
    expect(glassTicker.size).toBe(0);
  });

  it("has it on the on side, in the fill colour, when the switch starts checked", () => {
    const { fill, face } = setup({ checked: true });
    expect(box(face)).toEqual({ left: ON, top: TOP, width: 36, height: 26 });
    expect(fill.style.opacity).toBe("1");
  });

  it("puts the lens's element in the switch, after the face, and draws nothing with it", () => {
    const { control, face } = setup();
    expect(glass.nodes).toHaveLength(1);
    expect(control.lastElementChild).toBe(node().element);
    expect(face.nextElementSibling).toBe(node().element);
    expect(node().options).toMatchObject({ className: "lgds-thumb-lens", renderer: "auto" });
    expect(node().calls).toEqual([]);
    expect(node().element.style.visibility).toBe("");
  });

  it("follows the sizes it is given", () => {
    const { track, face, paint } = setup({
      rect: { left: 0, top: 0, width: 116, height: 52 },
      checked: true,
      config: { thumbWidth: 64, thumbHeight: 38, thumbInsetX: 7, trackInsetX: 5, trackHeight: 42 },
    });
    expect(box(face)).toEqual({ left: 116 - 7 - 64, top: 7, width: 64, height: 38 });
    expect(paint.style.clipPath).toBe(capsule(64, 38));
    expect(track.style.clipPath).toBe(capsule(106, 42));
  });

  it("mirrors in a right-to-left switch", () => {
    const rtl = (control: HTMLElement) => {
      control.style.direction = "rtl";
    };
    expect(box(setup({ prepare: rtl }).face).left).toBe(ON);
    expect(box(setup({ prepare: rtl, checked: true }).face).left).toBe(OFF);
  });

  it("waits for a size before it places the thumb", () => {
    const { control, track, fill, face, paint, stage } = setup({
      rect: { left: 0, top: 0, width: 0, height: 0 },
    });
    expect(fill.style.opacity).toBe("0");
    expect(track.style.clipPath).toBe(capsule(0, 30));
    expect(face.style.left).toBe("");
    expect(paint.style.clipPath).toBe("");

    // Lifting it draws nothing either.
    stage.machine.hold(true, clock);
    stage.wake();
    settle();
    expect(node().calls).toEqual([]);

    place(control, CONTROL);
    stage.configure(CONFIG);
    expect(track.style.clipPath).toBe(capsule(62, 30));
    // Still held: placed as the lens, and drawn.
    expect(box(face).width).toBeGreaterThan(36);
    expect(updates().length).toBeGreaterThan(0);
    stage.machine.hold(false, clock);
    settle();
    expect(box(face)).toEqual({ left: OFF, top: TOP, width: 36, height: 26 });
  });

  it("uses the layout size rather than the size on screen", () => {
    const { face, track } = setup({
      checked: true,
      rect: { left: 200, top: 40, width: 136, height: 72 },
      prepare: (control) => {
        Object.defineProperty(control, "offsetWidth", { configurable: true, value: 68 });
        Object.defineProperty(control, "offsetHeight", { configurable: true, value: 36 });
      },
    });
    expect(box(face)).toEqual({ left: ON, top: TOP, width: 36, height: 26 });
    expect(track.style.clipPath).toBe(capsule(62, 30));
  });
});

describe("pointerX", () => {
  it("is px from the switch's left edge", () => {
    const { stage } = setup();
    expect(stage.pointerX(200)).toBe(0);
    expect(stage.pointerX(234)).toBe(34);
    expect(stage.pointerX(190)).toBe(-10);
  });

  it("is in layout px under a scaled ancestor", () => {
    const { stage } = setup({
      rect: { left: 200, top: 40, width: 136, height: 72 },
      prepare: (control) => {
        Object.defineProperty(control, "offsetWidth", { configurable: true, value: 68 });
        Object.defineProperty(control, "offsetHeight", { configurable: true, value: 36 });
      },
    });
    expect(stage.pointerX(200 + 136)).toBe(68);
    expect(stage.pointerX(200 + 68)).toBe(34);
  });

  it("reads where the switch is now, not where it was measured", () => {
    const { stage, control } = setup();
    place(control, { ...CONTROL, left: 50 });
    expect(stage.pointerX(84)).toBe(34);
  });
});

describe("a press", () => {
  it("lifts the thumb into the lens while it is held", () => {
    const s = setup();
    s.stage.machine.press(s.stage.pointerX(CONTROL.left + 20), clock);
    s.stage.wake();
    expect(glassTicker.size).toBe(1);
    frame(3);

    expect(s.control.hasAttribute("data-lifted")).toBe(true);
    const early = box(s.face);
    expect(early.width).toBeGreaterThan(36);
    expect(early.height).toBeGreaterThan(26);
    expect(Number(s.face.style.opacity)).toBeLessThan(1);
    expect(node().element.style.visibility).toBe("visible");
    expect(box(node().element)).toEqual(early);
    expectCapsule(s.paint.style.clipPath, early.width, early.height);

    settle();
    // Held: fully lifted, at rest, and still off.
    const look = glassThumbLook("switch", "light");
    const rect = glassThumbLensRect({ width: 36, height: 26 }, { progress: 1, stretch: 0 }, "switch", look);
    const held = box(s.face);
    expect(held.left).toBeCloseTo(OFF + rect.x, 2);
    expect(held.top).toBeCloseTo(TOP + rect.y, 2);
    expect(held.width).toBeCloseTo(rect.width, 2);
    expect(held.height).toBeCloseTo(rect.height, 2);
    expect(Number(s.face.style.opacity)).toBeCloseTo(0, 2);
    expect(s.control.hasAttribute("data-lifted")).toBe(true);
    expect(s.fill.style.opacity).toBe("0");
    expect(s.stage.machine.pressed).toBe(true);
  });

  it("tells the node what to draw: the lens over the padded scene", () => {
    const s = setup();
    lift(s);
    const latest = last(updates());
    const pad = thumbLensPad("switch", { width: 36, height: 26 }, glassThumbLook("switch", "light"));
    const held = box(s.face);
    expect(latest.lens!.width).toBeCloseTo(held.width, 2);
    expect(latest.lens!.height).toBeCloseTo(held.height, 2);
    expect(latest.lens!.radius).toBeCloseTo(held.height / 2, 2);
    expect(latest.lensX).toBeCloseTo(held.left + pad, 2);
    expect(latest.lensY).toBeCloseTo(held.top + pad, 2);
    expect(latest.sourceWidth).toBe(68 + pad * 2);
    expect(latest.sourceHeight).toBe(36 + pad * 2);
    expect(latest.thumb).toMatchObject({ kind: "switch", look: glassThumbLook("switch", "light") });
    expect(latest.thumb!.lift).toBeCloseTo(1, 3);
    expect(latest.thumb!.alpha).toBeCloseTo(1, 3);
    // Every update is drawn in its own frame.
    const kinds = node().calls.map((call) => call[0]);
    expect(kinds.filter((kind) => kind === "update")).toHaveLength(
      kinds.filter((kind) => kind === "flush").length,
    );
    expect(last(kinds)).toBe("flush");
  });

  it("comes back down to the face, and to rest, after the release", () => {
    const s = setup();
    s.stage.machine.press(20, clock);
    s.stage.wake();
    frame(20);
    expect(s.stage.machine.release(true, clock)).toBe(true);
    s.stage.machine.setChecked(true);
    s.stage.wake();
    settle();

    expect(s.control.hasAttribute("data-lifted")).toBe(false);
    expect(s.face.style.opacity).toBe("1");
    expect(node().element.style.visibility).toBe("");
    expect(box(s.face)).toEqual({ left: ON, top: TOP, width: 36, height: 26 });
    expect(s.paint.style.clipPath).toBe(capsule(36, 26));
    expect(s.fill.style.opacity).toBe("1");
    expect(glassTicker.size).toBe(0);
  });

  it("slides the thumb with a drag, and shows the side it would land on", () => {
    const s = setup();
    s.stage.machine.press(20, clock);
    s.stage.wake();
    frame(15);
    const before = box(s.face);
    s.stage.machine.drag(50);
    s.stage.wake();
    frame(15);
    const dragged = box(s.face);
    expect(dragged.left + dragged.width / 2).toBeGreaterThan(before.left + before.width / 2 + 5);
    // Past the middle: the track is already turning on, though nothing is committed.
    expect(Number(s.fill.style.opacity)).toBeGreaterThan(0);

    s.stage.machine.drag(22);
    s.stage.wake();
    frame(40);
    expect(Number(s.fill.style.opacity)).toBe(0);
    expect(s.stage.machine.release(true, clock)).toBe(false);
    s.stage.wake();
    settle();
    expect(box(s.face)).toEqual({ left: OFF, top: TOP, width: 36, height: 26 });
  });

  it("keeps the face, at the lens's size, when the node draws no glass", () => {
    glass.refracting = false;
    const s = setup();
    lift(s);
    expect(s.control.hasAttribute("data-lifted")).toBe(true);
    expect(s.face.style.opacity).toBe("1");
    expect(box(s.face).width).toBeGreaterThan(36);
    expect(node().element.style.visibility).toBe("");
  });

  it("stays lifted, asleep, for as long as it is held", () => {
    const s = setup({ checked: true });
    lift(s);
    expect(frames.size).toBe(0);
    expect(s.control.hasAttribute("data-lifted")).toBe(true);
    frame(10);
    expect(s.control.hasAttribute("data-lifted")).toBe(true);

    s.stage.machine.hold(false, clock);
    s.stage.wake();
    settle();
    expect(s.control.hasAttribute("data-lifted")).toBe(false);
    expect(box(s.face)).toEqual({ left: ON, top: TOP, width: 36, height: 26 });
  });
});

describe("the track's colour", () => {
  const { colorSeconds, colorCurve } = GLASS_SWITCH_THUMB_MOTION;
  const shown = (mix: number) => String(Math.round(mix * 1000) / 1000);

  it("eases to the fill over the colour time, along the colour curve", () => {
    const { stage, fill } = setup();
    stage.machine.setChecked(true);
    stage.wake();
    // The frame that sees the change starts the clock.
    frame(1, 50);
    expect(fill.style.opacity).toBe("0");

    let elapsed = 0;
    let previous = 0;
    for (let i = 0; i < 7; i += 1) {
      frame(1, 50);
      elapsed += 0.05;
      expect(fill.style.opacity).toBe(shown(glassCubicBezier(colorCurve, elapsed / colorSeconds)));
      expect(Number(fill.style.opacity)).toBeGreaterThan(previous);
      expect(Number(fill.style.opacity)).toBeLessThan(1);
      previous = Number(fill.style.opacity);
    }
    // 0.35 s in. Two more frames are past the 0.4 s.
    frame(2, 50);
    expect(fill.style.opacity).toBe("1");
    settle();
    expect(fill.style.opacity).toBe("1");
  });

  it("eases back to the track colour the same way", () => {
    const { stage, fill } = setup({ checked: true });
    stage.machine.setChecked(false);
    stage.wake();
    frame(1, 50);
    expect(fill.style.opacity).toBe("1");
    frame(4, 50);
    expect(fill.style.opacity).toBe(shown(1 - glassCubicBezier(colorCurve, 0.2 / colorSeconds)));
    frame(5, 50);
    expect(fill.style.opacity).toBe("0");
  });

  it("turns round from where it is when the switch flips back mid-change", () => {
    const { stage, fill } = setup();
    stage.machine.setChecked(true);
    stage.wake();
    frame(1, 50);
    frame(3, 50);
    const reached = Number(fill.style.opacity);
    expect(reached).toBeGreaterThan(0);
    expect(reached).toBeLessThan(1);

    stage.machine.setChecked(false);
    frame(1, 50);
    // No jump on the frame that turns it round.
    expect(Number(fill.style.opacity)).toBe(reached);
    frame(4, 50);
    const after = Number(fill.style.opacity);
    expect(after).toBeLessThan(reached);
    expect(after).toBeCloseTo(reached * (1 - glassCubicBezier(colorCurve, 0.5)), 2);
    frame(5, 50);
    expect(fill.style.opacity).toBe("0");
  });

  it("keeps the frames coming until the colour is there, even when the thumb is not moving", () => {
    const { stage, fill } = setup();
    stage.machine.setChecked(true, false);
    stage.wake();
    frame(1, 50);
    // The thumb jumped (not animated); the colour still takes its time.
    expect(fill.style.opacity).toBe("0");
    expect(frames.size).toBe(1);
    frame(4, 50);
    expect(Number(fill.style.opacity)).toBeGreaterThan(0);
    expect(Number(fill.style.opacity)).toBeLessThan(1);
    settle();
    expect(fill.style.opacity).toBe("1");
  });

  it("jumps under reduced motion, with the thumb", () => {
    reduceMotion();
    const { stage, fill, face, control } = setup();
    stage.machine.setChecked(true);
    stage.wake();
    frame();
    expect(fill.style.opacity).toBe("1");
    expect(box(face)).toEqual({ left: ON, top: TOP, width: 36, height: 26 });
    expect(control.hasAttribute("data-lifted")).toBe(false);
    expect(frames.size).toBe(0);
  });
});

describe("the scene the lens bends", () => {
  function recorder() {
    const calls: string[] = [];
    let alpha = 1;
    const ctx = {
      set fillStyle(value: string) {
        calls.push(`fillStyle ${value}`);
      },
      set globalAlpha(value: number) {
        alpha = value;
        calls.push(`alpha ${Math.round(value * 1000) / 1000}`);
      },
      get globalAlpha() {
        return alpha;
      },
      fillRect: (...values: number[]) => calls.push(`fillRect ${values.join(" ")}`),
      drawImage: (image: HTMLImageElement, ...values: number[]) =>
        calls.push(`drawImage ${image.src.split("/").pop()} ${values.join(" ")}`),
      beginPath: () => calls.push("begin"),
      moveTo: (x: number, y: number) => calls.push(`move ${x} ${y}`),
      lineTo: () => undefined,
      bezierCurveTo: () => undefined,
      closePath: () => calls.push("close"),
      fill: () => calls.push("fill"),
    };
    return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
  }
  const paint = (width: number, height: number) => {
    const { calls, ctx } = recorder();
    (node().options.drawSource as GlassCanvasSource)({
      ctx,
      metrics: { sourceWidth: width, sourceHeight: height },
    } as Parameters<GlassCanvasSource>[0]);
    return calls;
  };
  const pad = thumbLensPad("switch", { width: 36, height: 26 }, glassThumbLook("switch", "light"));

  it("is the page's colour with the track on it, off", () => {
    setup();
    expect(paint(200, 168)).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 200 168",
      "begin",
      // The track, inset from the switch and centred in it, inside the pad.
      `move ${pad + 3} ${pad + 3 + 15}`,
      "close",
      "fillStyle rgb(120, 120, 128)",
      "fill",
    ]);
  });

  it("has the fill colour over the track when on, and part of it on the way", () => {
    const { stage } = setup({ checked: true });
    expect(paint(200, 168).slice(-6)).toEqual([
      "fillStyle rgb(120, 120, 128)",
      "fill",
      "alpha 1",
      "fillStyle rgb(52, 199, 89)",
      "fill",
      "alpha 1",
    ]);

    stage.machine.setChecked(false);
    stage.wake();
    frame(1, 50);
    frame(4, 50);
    const part = Math.round((1 - glassCubicBezier(GLASS_SWITCH_THUMB_MOTION.colorCurve, 0.5)) * 1000) / 1000;
    expect(paint(200, 168).slice(-4)).toEqual([
      `alpha ${part}`,
      "fillStyle rgb(52, 199, 89)",
      "fill",
      "alpha 1",
    ]);
  });

  it("is drawn again when what it shows changes, and not when it does not", () => {
    const s = setup();
    lift(s);
    const versions = () => updates().map((update) => update.sourceVersion);
    const resting = last(versions());
    s.stage.wake();
    frame(3);
    expect(last(versions())).toBe(resting);

    s.stage.machine.setChecked(true);
    s.stage.wake();
    frame(6, 50);
    expect(last(versions())).not.toBe(resting);
    const mid = last(versions());
    settle();
    expect(last(versions())).not.toBe(mid);
  });

  it("takes the colour behind the switch, and the look that suits it", () => {
    const s = setup({
      prepare: (_control, parent) => {
        parent.style.backgroundColor = "rgb(21, 23, 28)";
      },
    });
    expect(paint(10, 10)[0]).toBe("fillStyle rgb(21, 23, 28)");
    lift(s);
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "dark"));
  });

  it("looks again at what is behind it each time it wakes", () => {
    const s = setup();
    lift(s);
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "light"));
    s.control.parentElement!.style.backgroundColor = "rgb(0, 0, 0)";
    s.stage.wake();
    frame();
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "dark"));
    expect(paint(10, 10)[0]).toBe("fillStyle rgb(0, 0, 0)");
  });

  it("uses the look it is given over the one the surface suggests", () => {
    const s = setup({ config: { look: { appearance: "dark", growX: 0, growY: 0 } } });
    lift(s);
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("switch", "dark"), growX: 0, growY: 0 });
    // A lens that does not grow is the thumb's own size.
    expect(box(s.face).width).toBeCloseTo(36, 2);
    expect(box(s.face).height).toBeCloseTo(26, 2);
    expect(box(s.face).left).toBeCloseTo(OFF, 2);
  });

  it("draws an image behind the switch while the thumb is lifted", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-switch.png", 400, 200);
    const s = setup({ config: { backdrop: { image: "/stage-switch.png", anchor: { current: section } } } });
    // At rest the lens is not drawn, so the image is not placed.
    expect(paint(200, 168).some((call) => call.startsWith("drawImage"))).toBe(false);

    lift(s);
    const reach = thumbLensPad("switch", { width: 36, height: 26 }, glassThumbLook("switch", "light"));
    expect(paint(200, 168).slice(0, 3)).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 200 168",
      `drawImage stage-switch.png ${-(200 - reach)} ${-(40 - reach)} 800 400`,
    ]);
    const version = last(updates()).sourceVersion;

    // Scrolled: the image is somewhere else in the scene, which is a new scene.
    place(s.control, { ...CONTROL, top: 10 });
    s.stage.wake();
    frame();
    expect(paint(200, 168)[2]).toBe(`drawImage stage-switch.png ${-(200 - reach)} ${-(10 - reach)} 800 400`);
    expect(last(updates()).sourceVersion).not.toBe(version);
  });

  it("wakes when an image it was waiting for arrives", () => {
    const { stage } = setup({ config: { backdrop: { image: "/stage-switch-late.png" } } });
    expect(glassTicker.size).toBe(0);
    getBackdropImage("/stage-switch-late.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(1);
    settle();

    stage.configure({ ...CONFIG, backdrop: { image: "/stage-switch-later.png" } });
    settle();
    stage.destroy();
    getBackdropImage("/stage-switch-later.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
  });
});

describe("configure", () => {
  it("places the thumb and the track again for new sizes, at once", () => {
    const { stage, face, track, paint } = setup({ checked: true });
    stage.configure({
      ...CONFIG,
      thumbWidth: 30,
      thumbHeight: 20,
      thumbInsetX: 4,
      trackInsetX: 2,
      trackHeight: 24,
    });
    expect(box(face)).toEqual({ left: 68 - 4 - 30, top: 8, width: 30, height: 20 });
    expect(paint.style.clipPath).toBe(capsule(30, 20));
    expect(track.style.clipPath).toBe(capsule(64, 24));
    expect(node().calls).toContainEqual(["invalidate"]);
    // And runs a frame, in case something is mid-flight.
    expect(glassTicker.size).toBe(1);
    settle();
  });

  it("measures the switch again", () => {
    const { stage, control, face, track } = setup({ checked: true });
    place(control, { ...CONTROL, width: 98 });
    stage.configure(CONFIG);
    expect(box(face).left).toBe(98 - 5 - 36);
    expect(track.style.clipPath).toBe(capsule(92, 30));
    control.style.direction = "rtl";
    stage.configure(CONFIG);
    expect(box(face).left).toBe(OFF);
    settle();
  });

  it("keeps the same lens when the renderer is the same", () => {
    const { stage } = setup();
    stage.configure({ ...CONFIG, trackColor: "rgb(1, 2, 3)" });
    expect(glass.nodes).toHaveLength(1);
    expect(node().destroyed).toBe(false);
    settle();
  });

  it("replaces the lens when the renderer changes", () => {
    const { stage, control } = setup();
    const first = node();
    stage.configure({ ...CONFIG, renderer: "canvas" });
    expect(glass.nodes).toHaveLength(2);
    expect(first.destroyed).toBe(true);
    expect(first.element.isConnected).toBe(false);
    expect(node().options.renderer).toBe("canvas");
    expect(control.lastElementChild).toBe(node().element);
    expect(control.querySelectorAll(".lgds-thumb-lens")).toHaveLength(1);

    // The new one is the one that draws.
    stage.machine.hold(true, clock);
    settle();
    expect(updates(first)).toHaveLength(0);
    expect(updates().length).toBeGreaterThan(0);
  });

  it("draws the new colours", () => {
    const s = setup();
    lift(s);
    const version = last(updates()).sourceVersion;
    s.stage.configure({ ...CONFIG, trackColor: "rgb(1, 2, 3)" });
    settle();
    expect(last(updates()).sourceVersion).not.toBe(version);
    s.stage.configure({ ...CONFIG, trackColor: "rgb(1, 2, 3)", fillColor: "rgb(9, 9, 9)" });
    settle();
    expect(String(last(updates()).sourceVersion)).toContain("rgb(9, 9, 9)");
  });
});

describe("resizing", () => {
  it("follows the switch's size when the browser reports a change", () => {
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
    const { stage, control, face, track } = setup({ checked: true });
    expect(observed).toEqual([control]);

    place(control, { ...CONTROL, width: 98 });
    report();
    // Read now, written in the next frame.
    expect(box(face).left).toBe(ON);
    frame();
    expect(box(face).left).toBe(98 - 5 - 36);
    expect(track.style.clipPath).toBe(capsule(92, 30));
    settle();

    stage.destroy();
    expect(disconnected).toBe(1);
  });

  it("works where there is no ResizeObserver", () => {
    expect(typeof ResizeObserver).toBe("undefined");
    const { stage, face } = setup();
    expect(box(face).left).toBe(OFF);
    expect(() => stage.destroy()).not.toThrow();
  });
});

describe("wake and destroy", () => {
  it("runs one frame and sleeps when nothing is going on", () => {
    const { stage } = setup();
    stage.wake();
    expect(glassTicker.size).toBe(1);
    frame();
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("stops in the middle of a move, and takes the lens with it", () => {
    const s = setup();
    s.stage.machine.press(20, clock);
    s.stage.wake();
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

describe("how far things go", () => {
  it("moves the thumb as many px as the pointer that drags it", () => {
    const s = setup();
    s.stage.machine.press(20, clock);
    s.stage.wake();
    settle();
    const centre = () => box(s.face).left + box(s.face).width / 2;
    const held = centre();
    for (const x of [26, 30, 38]) {
      s.stage.machine.drag(x);
      s.stage.wake();
      settle();
      expect(centre()).toBeCloseTo(held + (x - 20), 1);
    }
    s.stage.machine.release(false, clock);
    s.stage.wake();
    settle();
  });

  it("moves it the other way in a right-to-left switch", () => {
    const s = setup({ prepare: (control) => (control.style.direction = "rtl") });
    s.stage.machine.press(50, clock);
    s.stage.wake();
    settle();
    const centre = () => box(s.face).left + box(s.face).width / 2;
    const held = centre();
    s.stage.machine.drag(40);
    s.stage.wake();
    settle();
    expect(centre()).toBeCloseTo(held - 10, 1);
    s.stage.machine.release(false, clock);
    s.stage.wake();
    settle();
  });

  it("draws the track where the switch has it: inset at both ends, as high as it is told", () => {
    setup();
    const pad = thumbLensPad("switch", { width: 36, height: 26 }, glassThumbLook("switch", "light"));
    const record = () => {
      const calls: string[] = [];
      const round = (values: number[]) => values.map((value) => Math.round(value * 1000) / 1000).join(" ");
      const ctx = {
        fillStyle: "",
        globalAlpha: 1,
        fillRect: () => undefined,
        fill: () => undefined,
        beginPath: () => calls.push("begin"),
        moveTo: (...values: number[]) => calls.push(`move ${round(values)}`),
        lineTo: (...values: number[]) => calls.push(`line ${round(values)}`),
        bezierCurveTo: (...values: number[]) => calls.push(`curve ${round(values)}`),
        closePath: () => calls.push("close"),
      };
      return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
    };
    const drawn = record();
    (node().options.drawSource as GlassCanvasSource)({
      ctx: drawn.ctx,
      metrics: { sourceWidth: 200, sourceHeight: 168 },
    } as Parameters<GlassCanvasSource>[0]);
    const expected = record();
    // 68 wide less 3 at each end, 30 high, centred in 36.
    traceContinuousCapsule(expected.ctx, pad + 3, pad + 3, 62, 30);
    expect(expected.calls.length).toBeGreaterThan(4);
    expect(drawn.calls).toEqual(expected.calls);
  });
});

describe("what a wake looks at again", () => {
  it("measures the switch, where nothing reports a change of size", () => {
    expect(typeof ResizeObserver).toBe("undefined");
    const { stage, control, face, track } = setup({ checked: true });
    place(control, { ...CONTROL, width: 98 });
    stage.wake();
    frame();
    expect(box(face).left).toBe(98 - 5 - 36);
    expect(track.style.clipPath).toBe(capsule(92, 30));
    settle();
  });
});

describe("configure, while the thumb is held up", () => {
  it("draws the new look at once, before any frame", () => {
    const s = setup();
    lift(s);
    const before = updates().length;
    s.stage.configure({ ...CONFIG, look: { growX: 0, growY: 0, veil: 0.4 } });
    expect(updates().length).toBeGreaterThan(before);
    expect(last(updates()).thumb!.look).toEqual({
      ...glassThumbLook("switch", "light"),
      growX: 0,
      growY: 0,
      veil: 0.4,
    });
    expect(box(s.face).width).toBeCloseTo(36, 2);
    settle();
  });

  it("looks again at what is behind the switch, at once", () => {
    const s = setup();
    lift(s);
    (s.control.parentElement as HTMLElement).style.backgroundColor = "rgb(10, 10, 10)";
    s.stage.configure({ ...CONFIG });
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "dark"));
    settle();
  });
});

describe("the control's own lens settings", () => {
  const optics = { scaleX: 14, scaleY: 9, chroma: 2, glow: 0.4, blur: 1.5, splay: 0.5 };

  it("draws the default look when it is given none", () => {
    const s = setup();
    lift(s);
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "light"));
    expect(last(updates()).sourceZoom).toBe(1);
  });

  it("lays them over the look the lens is drawn with", () => {
    const s = setup({ config: { optics: { ...optics, width: 44, height: 30 } } });
    lift(s);
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("switch", "light"), ...optics });
  });

  it("keeps them on the look of a dark surface", () => {
    const s = setup({ config: { optics } });
    (s.control.parentElement as HTMLElement).style.backgroundColor = "rgb(10, 10, 10)";
    lift(s);
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("switch", "dark"), ...optics });
  });

  it("puts the numbers of a settings object over them", () => {
    const s = setup({ config: { optics, look: { chroma: 0.25, veil: 0.4 } } });
    lift(s);
    expect(last(updates()).thumb!.look).toEqual({
      ...glassThumbLook("switch", "light"),
      ...optics,
      chroma: 0.25,
      veil: 0.4,
    });
  });

  it("does not change how far the lens grows, or how much scene is drawn around it", () => {
    const plain = setup();
    lift(plain);
    const before = last(updates());
    const s = setup({ config: { optics } });
    lift(s);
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
    const s = setup();
    lift(s);
    const before = updates().length;
    s.stage.configure({ ...CONFIG, optics: { chroma: 3 } });
    expect(updates().length).toBeGreaterThan(before);
    expect(last(updates()).thumb!.look).toEqual({ ...glassThumbLook("switch", "light"), chroma: 3 });
    s.stage.configure({ ...CONFIG });
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "light"));
    settle();
  });

  it("zooms the scene behind the lens as it is told", () => {
    const s = setup({ config: { sourceZoom: 0.8 } });
    lift(s);
    expect(last(updates()).sourceZoom).toBe(0.8);
    s.stage.configure({ ...CONFIG, sourceZoom: 1.3 });
    expect(last(updates()).sourceZoom).toBe(1.3);
    settle();
  });
});

describe("the control's tint", () => {
  it("draws the lens untinted when it is given none", () => {
    const s = setup();
    lift(s);
    expect("tint" in last(updates()).thumb!).toBe(false);
  });

  it("goes over the lens, as a thumb draws it", () => {
    const s = setup({ config: { tint: "rose" } });
    lift(s);
    expect(last(updates()).thumb!.tint).toEqual(glassThumbTint("rose"));
    expect(last(updates()).thumb!.tint!.fill).toEqual([1, 125 / 255, 157 / 255, 0.15]);
    // The look under it is still the default.
    expect(last(updates()).thumb!.look).toEqual(glassThumbLook("switch", "light"));
  });

  it("takes tint settings as well as a name", () => {
    const s = setup({ config: { tint: { color: "#0000ff", opacity: 0.5, shadowOpacity: 0.14 } } });
    lift(s);
    expect(last(updates()).thumb!.tint).toMatchObject({ fill: [0, 0, 1, 0.5], shadowScale: 0.5 });
  });

  it("draws a new one at once, before any frame, and none again without it", () => {
    const s = setup();
    lift(s);
    const before = updates().length;
    s.stage.configure({ ...CONFIG, tint: "aqua" });
    expect(updates().length).toBeGreaterThan(before);
    expect(last(updates()).thumb!.tint).toEqual(glassThumbTint("aqua"));
    s.stage.configure({ ...CONFIG, tint: "amber" });
    expect(last(updates()).thumb!.tint).toEqual(glassThumbTint("amber"));
    s.stage.configure({ ...CONFIG });
    expect("tint" in last(updates()).thumb!).toBe(false);
    settle();
  });
});

describe("told not to deform", () => {
  /** Drags the pressed thumb two travels past the on end and waits. */
  const pullPast = (s: Setup) => {
    s.stage.machine.press(10, clock);
    s.stage.wake();
    settle();
    s.stage.machine.drag(10 + 2 * (ON - OFF));
    s.stage.wake();
    settle();
  };
  const centre = (s: Setup) => box(s.face).left + box(s.face).width / 2;

  it("the thumb stops at the end of the track under a pointer that goes past it", () => {
    const loose = setup();
    pullPast(loose);
    const stiff = setup({ config: { deformation: false } });
    pullPast(stiff);
    // The on end's thumb is centred 18 px in from its left edge.
    expect(centre(stiff)).toBeCloseTo(ON + 18, 1);
    expect(centre(loose)).toBeGreaterThan(centre(stiff) + 4);
    // And the lens there is as wide as a lens at rest on the end: nothing stretched it.
    const still = setup({ checked: true });
    lift(still);
    expect(box(stiff.face).width).toBeCloseTo(box(still.face).width, 2);
    expect(box(loose.face).width).toBeGreaterThan(box(still.face).width + 1);
    for (const s of [loose, stiff]) {
      s.stage.machine.release(false, clock);
      s.stage.wake();
    }
    settle();
  });

  it("follows the prop as it changes", () => {
    const s = setup();
    s.stage.configure({ ...CONFIG, deformation: false });
    pullPast(s);
    expect(centre(s)).toBeCloseTo(ON + 18, 1);
    s.stage.configure({ ...CONFIG, deformation: true });
    s.stage.machine.drag(11 + 2 * (ON - OFF));
    s.stage.wake();
    settle();
    expect(centre(s)).toBeGreaterThan(ON + 18 + 4);
    s.stage.machine.release(false, clock);
    s.stage.wake();
    settle();
  });
});
