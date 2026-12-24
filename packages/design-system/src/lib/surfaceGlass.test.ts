import {
  GLASS_SURFACE_PRESS_MOTION,
  createGlassSurfacePressMachine,
  glassSurfaceLook,
  glassSurfacePressRadius,
  glassThumbTint,
  glassTicker,
  type GlassCanvasSource,
  type GlassNodeOptions,
  type GlassSurfaceLook,
  type GlassSurfacePressFrame,
} from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getBackdropImage } from "./backdrop";
import {
  appearanceForText,
  createSurfaceGlass,
  createSurfaceStage,
  readTextColor,
  surfaceFaceTransform,
  surfaceGlassClassName,
  surfaceGlassGlobalCss,
  surfaceGlassPad,
  surfacePressOverhang,
  type SurfaceBody,
  type SurfaceShape,
  type SurfaceStage,
  type SurfaceStageConfig,
  type SurfaceStageMotion,
} from "./surfaceGlass";
import { resolveSurfaceLook } from "./surfaceLook";
import { prefersReducedMotion, resetReducedMotionForTests } from "./thumbLens";

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

/**
 * The stage on real elements, a frame clock the test turns by hand, and a
 * glass node that writes down what it is told instead of drawing (jsdom has
 * no canvas). The press machine is the library's real one, behind a wrapper
 * that writes down what the stage tells it and the frames it gives back.
 */

interface FakeNode {
  options: Record<string, unknown>;
  element: HTMLSpanElement;
  refracting: boolean;
  destroyed: boolean;
  calls: Array<[string, unknown?]>;
}

interface MachineRecord {
  options: { reducedMotion?: () => boolean };
  calls: Array<[string, ...unknown[]]>;
  frames: GlassSurfacePressFrame[];
}

const glass = vi.hoisted(() => ({
  nodes: [] as FakeNode[],
  machines: [] as MachineRecord[],
  refracting: true,
  warmed: 0,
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
    warmGlassSurface: () => {
      glass.warmed += 1;
    },
    createGlassSurfacePressMachine: (options: { reducedMotion?: () => boolean } = {}) => {
      const machine = actual.createGlassSurfacePressMachine(options);
      const record: MachineRecord = { options, calls: [], frames: [] };
      glass.machines.push(record);
      return {
        get pressed() {
          return machine.pressed;
        },
        size(width: number, height: number) {
          record.calls.push(["size", width, height]);
          machine.size(width, height);
        },
        press() {
          record.calls.push(["press"]);
          machine.press();
        },
        move(point: { x: number; y: number }) {
          record.calls.push(["move", point]);
          machine.move(point);
        },
        release() {
          record.calls.push(["release"]);
          machine.release();
        },
        advance(dt: number) {
          record.calls.push(["advance", dt]);
          const frame = machine.advance(dt);
          record.frames.push(frame);
          return frame;
        },
      };
    },
  };
});

type Rect = { left: number; top: number; width: number; height: number };

const HOST: Rect = { left: 200, top: 40, width: 120, height: 44 };
const CONFIG: SurfaceStageConfig = {
  look: undefined,
  material: "regular",
  floating: false,
  color: null,
  colorAmount: 1,
  radius: 12,
  optics: undefined,
  surfaceBlur: undefined,
  tint: undefined,
  standInTint: "frost",
  standInClassName: "stand-in",
  backdrop: undefined,
  renderer: "auto",
  reach: 0,
  scene: undefined,
  presses: true,
  enabled: true,
  held: false,
};
/** The look of the host above, on a page whose text cannot be read: regular light glass. */
const LOOK = glassSurfaceLook({ material: "regular", appearance: "light", width: 120, height: 44 });
/** Regular glass's frost (10 px, three sigmas of it), a press's reach, and 2 px: 30 + 62.2 + 2, whole px. */
const PAD = 95;
/** The same without a press. */
const STILL_PAD = 32;

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let stages: SurfaceStage[];
let viewport: { width: number; height: number };

function frame(count = 1, ms = 16): void {
  for (let i = 0; i < count; i += 1) {
    clock += ms;
    const pending = Array.from(frames.values());
    frames.clear();
    for (const callback of pending) callback(clock);
  }
}

/** Runs frames until the stage has gone back to sleep. */
function settle(limit = 900): number {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    frame();
    ran += 1;
  }
  expect(frames.size, "the stage never came to rest").toBe(0);
  return ran;
}

/** Where the element is on screen. */
function place(element: Element, rect: Rect): void {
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

/** The element's size as laid out. */
function layout(element: Element, width: number, height: number): void {
  Object.defineProperty(element, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(element, "offsetHeight", { configurable: true, value: height });
}

/** Both: an element that is on screen as it is laid out. */
function box(element: Element, rect: Rect): void {
  place(element, rect);
  layout(element, rect.width, rect.height);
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
  stage: SurfaceStage;
  host: HTMLElement;
  parent: HTMLElement;
  face: HTMLElement;
}

function setup(
  options: {
    config?: Partial<SurfaceStageConfig>;
    rect?: Rect;
    /** The host's size as laid out, when it is not its size on screen. */
    size?: { width: number; height: number };
    face?: boolean;
    motion?: SurfaceStageMotion;
    prepare?: (host: HTMLElement, parent: HTMLElement, face: HTMLElement) => void;
  } = {},
): Setup {
  const parent = document.createElement("div");
  // A div, not a button: jsdom gives a bare button the browser's own grey and its own text colour.
  const host = document.createElement("div");
  const face = document.createElement("span");
  host.append(face);
  parent.append(host);
  document.body.append(parent);
  const rect = options.rect ?? HOST;
  place(host, rect);
  layout(host, options.size?.width ?? rect.width, options.size?.height ?? rect.height);
  options.prepare?.(host, parent, face);
  const stage = createSurfaceStage(
    { host, face: options.face === false ? null : face, motion: options.motion },
    { ...CONFIG, ...options.config },
  );
  stages.push(stage);
  return { stage, host, parent, face };
}

const node = () => last(glass.nodes);
const machine = () => last(glass.machines);
const updates = (of = node()) =>
  of.calls.filter((call) => call[0] === "update").map((call) => call[1] as Partial<GlassNodeOptions>);
/** What the node was told to draw, one for every time the body was shown. */
const shows = (of = node()) => updates(of).filter((update) => "lens" in update);
/** What it was told about the element that stands in for the glass. */
const standIns = (of = node()) => updates(of).filter((update) => "tint" in update);
const shown = (of = node()) => last(shows(of));
const placed = (element: HTMLElement) => ({
  left: parseFloat(element.style.left),
  top: parseFloat(element.style.top),
  width: parseFloat(element.style.width),
  height: parseFloat(element.style.height),
});
const machineCalls = (name: string) => machine().calls.filter((call) => call[0] === name);
const round = (value: number) => Math.round(value * 1000) / 1000;

function recorder() {
  const calls: string[] = [];
  const ctx = {
    set fillStyle(value: string) {
      calls.push(`fillStyle ${value}`);
    },
    fillRect: (...values: number[]) => calls.push(`fillRect ${values.join(" ")}`),
    strokeRect: (...values: number[]) => calls.push(`strokeRect ${values.join(" ")}`),
    drawImage: (image: HTMLImageElement, ...values: number[]) =>
      calls.push(`drawImage ${image.src.split("/").pop()} ${values.join(" ")}`),
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    translate: (x: number, y: number) => calls.push(`translate ${x} ${y}`),
  };
  return { calls, ctx: ctx as unknown as CanvasRenderingContext2D };
}

/** Has the node's source draw a scene of this size, and says what it drew. */
function paint(width: number, height: number, of = node()): string[] {
  const { calls, ctx } = recorder();
  (of.options.drawSource as GlassCanvasSource)({
    ctx,
    metrics: { sourceWidth: width, sourceHeight: height },
  } as Parameters<GlassCanvasSource>[0]);
  return calls;
}

beforeEach(() => {
  glass.nodes.length = 0;
  glass.machines.length = 0;
  glass.refracting = true;
  glass.warmed = 0;
  stages = [];
  frames = new Map();
  frameId = 0;
  clock = 1000;
  viewport = { width: window.innerWidth, height: window.innerHeight };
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
  window.innerWidth = viewport.width;
  window.innerHeight = viewport.height;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetReducedMotionForTests();
});

describe("appearanceForText", () => {
  /** Relative luminance, as sRGB and WCAG define it, of channels 0..255. */
  const luminance = (r: number, g: number, b: number): number => {
    const linear = (channel: number): number => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };

  it("is dark glass under light text", () => {
    for (const color of [
      "#fff",
      "#ffffff",
      "rgb(255, 255, 255)",
      "#f4f5f7",
      "rgba(255, 255, 255, 0.9)",
      "#ffd60a",
    ]) {
      expect(appearanceForText(color), color).toBe("dark");
    }
  });

  it("is light glass under dark text", () => {
    for (const color of ["#000", "#111827", "rgb(43, 47, 67)", "#1a88f8", "#777777", "rgb(119, 119, 119)"]) {
      expect(appearanceForText(color), color).toBe("light");
    }
  });

  it("turns at a relative luminance of 0.4: between #a9a9a9 and #aaaaaa", () => {
    expect(luminance(169, 169, 169)).toBeLessThan(0.4);
    expect(luminance(170, 170, 170)).toBeGreaterThan(0.4);
    expect(appearanceForText("#a9a9a9")).toBe("light");
    expect(appearanceForText("#aaaaaa")).toBe("dark");
    expect(appearanceForText("rgb(169, 169, 169)")).toBe("light");
    expect(appearanceForText("rgb(170, 170, 170)")).toBe("dark");
  });

  it("weighs green most and blue least", () => {
    expect(appearanceForText("#00ff00")).toBe("dark");
    expect(appearanceForText("#ff0000")).toBe("light");
    expect(appearanceForText("#0000ff")).toBe("light");
    expect(appearanceForText("#ff00ff")).toBe("light");
    expect(appearanceForText("#ffff00")).toBe("dark");
    expect(appearanceForText("#00ffff")).toBe("dark");
  });

  it("takes the colour as it is, whatever its alpha", () => {
    expect(appearanceForText("rgba(255, 255, 255, 0.1)")).toBe("dark");
    expect(appearanceForText("rgba(0, 0, 0, 0.1)")).toBe("light");
    expect(appearanceForText("#ffffff00")).toBe("dark");
  });

  it("counts every channel for its share of the luminance, right up to the turn", () => {
    // For two channels as given, the third that puts the colour exactly on the turn; a little
    // more of it is light text, a little less dark. Channels may be fractions of a step.
    const cases: Array<[which: 0 | 1 | 2, a: number, b: number]> = [
      // Green found, for a red and a blue from the toe of the curve to its top.
      [1, 0, 0],
      [1, 5, 0],
      [1, 10, 0],
      [1, 15, 0],
      [1, 30, 0],
      [1, 255, 0],
      [1, 0, 8],
      [1, 0, 15],
      [1, 0, 255],
      [1, 200, 200],
      // Red found, and blue found, on a green that leaves them room.
      [0, 150, 0],
      [0, 150, 12],
      [0, 160, 255],
      [2, 100, 175],
      [2, 8, 185],
    ];
    for (const [which, a, b] of cases) {
      const channels = (value: number): [number, number, number] =>
        which === 0 ? [value, a, b] : which === 1 ? [a, value, b] : [a, b, value];
      expect(luminance(...channels(0)), `${which} ${a} ${b}`).toBeLessThan(0.4);
      expect(luminance(...channels(255)), `${which} ${a} ${b}`).toBeGreaterThan(0.4);
      let low = 0;
      let high = 255;
      for (let i = 0; i < 60; i += 1) {
        const mid = (low + high) / 2;
        if (luminance(...channels(mid)) < 0.4) low = mid;
        else high = mid;
      }
      const css = (value: number) => `rgb(${channels(value).join(", ")})`;
      expect(appearanceForText(css(high + 1e-4)), css(high + 1e-4)).toBe("dark");
      expect(appearanceForText(css(high - 1e-4)), css(high - 1e-4)).toBe("light");
    }
  });

  it("is light glass when the colour cannot be read", () => {
    for (const color of [
      undefined,
      null,
      "",
      "white",
      "canvastext",
      "hsl(0 0% 100%)",
      "#12",
      "currentColor",
    ]) {
      expect(appearanceForText(color), String(color)).toBe("light");
    }
  });
});

describe("readTextColor", () => {
  it("is the element's own colour, as computed", () => {
    const element = document.createElement("div");
    document.body.append(element);
    element.style.color = "#ffffff";
    expect(readTextColor(element)).toBe("rgb(255, 255, 255)");
    element.style.color = "rgba(17, 24, 39, 0.5)";
    expect(readTextColor(element)).toBe("rgba(17, 24, 39, 0.5)");
  });

  it("is the colour the element inherits", () => {
    const parent = document.createElement("div");
    const element = document.createElement("div");
    parent.append(element);
    document.body.append(parent);
    parent.style.color = "rgb(1, 2, 3)";
    expect(readTextColor(element)).toBe("rgb(1, 2, 3)");
  });

  it("has no space around it", () => {
    const element = document.createElement("div");
    vi.stubGlobal("getComputedStyle", () => ({ color: "  rgb(1, 2, 3)\n" }));
    expect(readTextColor(element)).toBe("rgb(1, 2, 3)");
  });

  it("asks for the styles of the element it is given", () => {
    const element = document.createElement("div");
    const asked: Element[] = [];
    vi.stubGlobal("getComputedStyle", (of: Element) => {
      asked.push(of);
      return { color: "rgb(9, 9, 9)" };
    });
    expect(readTextColor(element)).toBe("rgb(9, 9, 9)");
    expect(asked).toEqual([element]);
  });

  it("is nothing where styles cannot be read", () => {
    vi.stubGlobal("getComputedStyle", undefined);
    expect(readTextColor(document.createElement("div"))).toBe("");
  });
});

describe("the glass's element", () => {
  it("has a class of its own", () => {
    expect(surfaceGlassClassName).toBe("lgds-surface-glass");
  });

  it("is placed by the frame loop, under the content, without clipping what it draws past its box", () => {
    const css = surfaceGlassGlobalCss.replace(/\s+/g, " ").trim();
    // Two classes, to outweigh the engine's own rule for a glass node.
    expect(css.startsWith(".lgds-surface-glass.lg-glass-node {")).toBe(true);
    expect(css).toContain("position: absolute;");
    expect(css).toContain("inset: auto;");
    expect(css).toContain("z-index: 0;");
    expect(css).toContain("overflow: visible;");
    expect(css).toContain("pointer-events: none;");
    // Unlike a thumb's lens, it is never hidden.
    expect(css).not.toContain("visibility");
  });
});

describe("createSurfaceGlass", () => {
  const draw: GlassCanvasSource = () => undefined;
  const look = glassSurfaceLook();
  const scene = { width: 120, height: 44, pad: 30, version: "v1" };

  it("makes a glass node with nothing to draw from yet", () => {
    const made = createSurfaceGlass(draw, "webgl");
    expect(glass.nodes).toHaveLength(1);
    expect(made.element).toBe(node().element);
    expect(node().options).toEqual({
      className: "lgds-surface-glass",
      lens: { width: 1, height: 1, radius: 0.5 },
      sourceWidth: 0,
      sourceHeight: 0,
      lensX: 0,
      lensY: 0,
      drawSource: draw,
      sourceVersion: "",
      renderer: "webgl",
    });
    expect(node().calls).toEqual([]);
  });

  it("lets the node choose how to draw when it is not told", () => {
    createSurfaceGlass(draw);
    expect(node().options.renderer).toBe("auto");
    createSurfaceGlass(draw, "canvas");
    expect(node().options.renderer).toBe("canvas");
  });

  it("shows the body: places the element at the box and has the node draw it there, in this frame", () => {
    const made = createSurfaceGlass(draw);
    const surface = { look, light: 0.4 };
    made.show({ left: -6, top: -3.5, width: 132, height: 51 }, 14, surface, scene);
    expect(placed(made.element)).toEqual({ left: -6, top: -3.5, width: 132, height: 51 });
    expect(node().calls).toEqual([
      [
        "update",
        {
          lens: { width: 132, height: 51, radius: 14 },
          // The scene starts `pad` px up and left of the element.
          lensX: -6 + 30,
          lensY: -3.5 + 30,
          sourceWidth: 120 + 60,
          sourceHeight: 44 + 60,
          sourceVersion: "v1",
          surface,
        },
      ],
      ["flush"],
    ]);
    expect((node().calls[0]![1] as GlassNodeOptions).surface).toBe(surface);
  });

  it("places the element to the thousandth of a px", () => {
    const made = createSurfaceGlass(draw);
    made.show({ left: 1.23456, top: -0.0004, width: 100.0006, height: 40 }, 8, { look }, scene);
    expect(made.element.style.left).toBe("1.235px");
    expect(made.element.style.top).toBe("0px");
    expect(made.element.style.width).toBe("100.001px");
    expect(made.element.style.height).toBe("40px");
    // The node gets the box as it is.
    expect(shown().lens).toEqual({ width: 100.0006, height: 40, radius: 8 });
    expect(shown().lensX).toBe(1.23456 + 30);
    expect(shown().lensY).toBe(-0.0004 + 30);
  });

  it("says whether the node drew glass", () => {
    const made = createSurfaceGlass(draw);
    expect(made.show({ left: 0, top: 0, width: 120, height: 44 }, 8, { look }, scene)).toBe(true);
    node().refracting = false;
    expect(made.show({ left: 0, top: 0, width: 120, height: 44 }, 8, { look }, scene)).toBe(false);
  });

  it("gives the node a lens of at least a px, and nothing to draw from, for a body with no size", () => {
    const made = createSurfaceGlass(draw);
    made.show({ left: 0, top: 0, width: 0, height: 0 }, 0, { look }, scene);
    expect(shown().lens).toEqual({ width: 1, height: 1, radius: 0 });
    expect(shown().sourceWidth).toBe(0);
    expect(shown().sourceHeight).toBe(0);

    made.show({ left: 0, top: 0, width: 0.4, height: 0.25 }, 0.1, { look }, scene);
    expect(shown().lens).toEqual({ width: 1, height: 1, radius: 0.1 });
    // A sliver is still a body.
    expect(shown().sourceWidth).toBe(180);
    expect(shown().sourceHeight).toBe(104);

    // And an element a px across, or less, is still an element.
    made.show({ left: 0, top: 0, width: 1, height: 1 }, 0, { look }, { ...scene, width: 1, height: 1 });
    expect(shown().sourceWidth).toBe(61);
    expect(shown().sourceHeight).toBe(61);
    made.show({ left: 0, top: 0, width: 1, height: 1 }, 0, { look }, { ...scene, width: 0.5, height: 0.25 });
    expect(shown().sourceWidth).toBe(60.5);
    expect(shown().sourceHeight).toBe(60.25);
  });

  it.each([
    ["the body has no width", { left: 0, top: 0, width: 0, height: 44 }, scene],
    ["the body has no height", { left: 0, top: 0, width: 120, height: 0 }, scene],
    ["the body's width is less than none", { left: 0, top: 0, width: -3, height: 44 }, scene],
    ["the element has no width", { left: 0, top: 0, width: 120, height: 44 }, { ...scene, width: 0 }],
    ["the element has no height", { left: 0, top: 0, width: 120, height: 44 }, { ...scene, height: 0 }],
    [
      "the element's height is less than none",
      { left: 0, top: 0, width: 120, height: 44 },
      { ...scene, height: -1 },
    ],
  ])("has nothing to draw from while %s", (_name, body, around) => {
    const made = createSurfaceGlass(draw);
    made.show(body, 8, { look }, around);
    expect(shown().sourceWidth).toBe(0);
    expect(shown().sourceHeight).toBe(0);
    // It is placed and told its version all the same.
    expect(shown().lensX).toBe(30);
    expect(shown().sourceVersion).toBe("v1");
    expect(node().calls.map((call) => call[0])).toEqual(["update", "flush"]);
  });

  it("draws from the element's box and the pad around it, whatever the body's size", () => {
    const made = createSurfaceGlass(draw);
    made.show({ left: 10, top: 20, width: 300, height: 200 }, 8, { look }, { ...scene, pad: 7 });
    expect(shown().sourceWidth).toBe(120 + 14);
    expect(shown().sourceHeight).toBe(44 + 14);
    expect(shown().lensX).toBe(17);
    expect(shown().lensY).toBe(27);
  });

  it("gives the stand-in its tint and its class", () => {
    const made = createSurfaceGlass(draw);
    made.standIn("frost", "my-surface");
    made.standIn({ color: "#1a88f8", opacity: 0.26 });
    expect(node().calls).toEqual([
      ["update", { tint: "frost", surfaceClassName: "my-surface" }],
      ["update", { tint: { color: "#1a88f8", opacity: 0.26 }, surfaceClassName: undefined }],
    ]);
  });

  it("invalidates and destroys its node", () => {
    const made = createSurfaceGlass(draw);
    made.invalidate();
    expect(node().calls).toEqual([["invalidate"]]);
    expect(node().destroyed).toBe(false);
    made.destroy();
    expect(node().destroyed).toBe(true);
  });
});

describe("surfacePressOverhang", () => {
  const M = GLASS_SURFACE_PRESS_MOTION;

  it("is half the most a press grows, the furthest a pull carries an edge, and 3 px", () => {
    expect(surfacePressOverhang()).toBeCloseTo(
      (M.measuredSize * (M.scale - 1)) / 2 + M.pullLimit * (M.drift + 0.5) + 3,
      9,
    );
    // With the press's numbers as they are: 8 + 51.2 + 3.
    expect(surfacePressOverhang()).toBeCloseTo(62.2, 9);
  });

  it("is as far as a pressed surface gets past its box, and not much further", () => {
    const furthest = (width: number, height: number, toward: { x: number; y: number }): number => {
      const press = createGlassSurfacePressMachine();
      press.size(width, height);
      press.press();
      press.move({ x: width / 2 + toward.x * 5000, y: height / 2 + toward.y * 5000 });
      let reach = 0;
      for (let i = 0; i < 600; i += 1) {
        const { body } = press.advance(1 / 120);
        reach = Math.max(reach, -body.x, -body.y, body.x + body.width - width, body.y + body.height - height);
      }
      return reach;
    };
    let most = 0;
    for (const [width, height] of [
      [90, 70],
      [300, 300],
      [400, 90],
      [120, 44],
      [44, 44],
      [20, 20],
    ] as const) {
      for (const toward of [
        { x: 1, y: 0 },
        { x: -1, y: 0 },
        { x: 0, y: 1 },
        { x: 0, y: -1 },
        { x: 1, y: 1 },
        { x: -1, y: -1 },
      ]) {
        const reach = furthest(width, height, toward);
        expect(reach, `${width}x${height} toward ${toward.x},${toward.y}`).toBeLessThanOrEqual(
          surfacePressOverhang(),
        );
        most = Math.max(most, reach);
      }
    }
    expect(most).toBeGreaterThan(surfacePressOverhang() - 6);
  });
});

describe("surfaceGlassPad", () => {
  const none = { frost: 0, blur: 0, scaleX: 0, scaleY: 0, chroma: 0 };

  it("is 2 px for sharp glass that stays where it is", () => {
    expect(surfaceGlassPad(none, false)).toBe(2);
  });

  it("has three sigmas of the frost, and of the look's own blur", () => {
    expect(surfaceGlassPad({ ...none, frost: 10 }, false)).toBe(32);
    expect(surfaceGlassPad({ ...none, blur: 4 }, false)).toBe(14);
    expect(surfaceGlassPad({ ...none, frost: 10, blur: 4 }, false)).toBe(44);
  });

  it("counts a frost or a blur of less than none as none", () => {
    expect(surfaceGlassPad({ ...none, frost: -10, blur: 4 }, false)).toBe(14);
    expect(surfaceGlassPad({ ...none, frost: 10, blur: -4 }, false)).toBe(32);
    expect(surfaceGlassPad({ ...none, frost: -10, blur: -4 }, false)).toBe(2);
  });

  it("has what the library's lens looks up past the rim: half a negative scale, more with chroma, and 4 px", () => {
    expect(surfaceGlassPad({ ...none, scaleX: -20 }, false)).toBe(10 + 4 + 2);
    expect(surfaceGlassPad({ ...none, scaleY: -30 }, false)).toBe(15 + 4 + 2);
    expect(surfaceGlassPad({ ...none, scaleX: -20, scaleY: -30 }, false)).toBe(15 + 4 + 2);
    expect(surfaceGlassPad({ ...none, scaleX: -20, chroma: 1 }, false)).toBe(12 + 4 + 2);
    // A lens that magnifies looks inward: nothing.
    expect(surfaceGlassPad({ ...none, scaleX: 20, scaleY: 30, chroma: 1 }, false)).toBe(2);
    // The look's blur is counted once, with the frost.
    expect(surfaceGlassPad({ ...none, scaleX: -20, blur: 2 }, false)).toBe(6 + 10 + 4 + 2);
  });

  it("has where a press can take the surface, when it can be pressed", () => {
    expect(surfaceGlassPad(none, true)).toBe(Math.ceil(surfacePressOverhang() + 2));
    expect(surfaceGlassPad(none, true)).toBe(65);
    expect(surfaceGlassPad({ ...none, frost: 10 }, true)).toBe(95);
    expect(surfaceGlassPad({ ...none, frost: 10, scaleX: -20 }, true)).toBe(109);
  });

  it("is whole px, rounded up", () => {
    expect(surfaceGlassPad({ ...none, frost: 0.1 }, false)).toBe(3);
    expect(surfaceGlassPad({ ...none, frost: 1 / 3 }, false)).toBe(3);
    expect(surfaceGlassPad({ ...none, frost: 0.34 }, false)).toBe(4);
  });

  it("is 2 px when the look's numbers are not numbers", () => {
    expect(surfaceGlassPad({ ...none, frost: Number.NaN }, true)).toBe(2);
    expect(surfaceGlassPad({ ...none, blur: Infinity }, true)).toBe(2);
    expect(surfaceGlassPad({ ...none, scaleX: -Infinity }, false)).toBe(2);
  });

  it("is the pad of the looks the library gives", () => {
    expect(surfaceGlassPad(glassSurfaceLook({ material: "regular" }), true)).toBe(PAD);
    expect(surfaceGlassPad(glassSurfaceLook({ material: "regular" }), false)).toBe(STILL_PAD);
    expect(surfaceGlassPad(glassSurfaceLook({ material: "clear" }), false)).toBe(2);
    expect(surfaceGlassPad(glassSurfaceLook({ material: "clear", floating: true }), false)).toBe(11);
  });
});

describe("surfaceFaceTransform", () => {
  it("is nothing for a body that is the box", () => {
    expect(surfaceFaceTransform({ x: 0, y: 0, width: 120, height: 44 }, 120, 44)).toBe("");
  });

  it("grows the content with the body, about its centre", () => {
    expect(surfaceFaceTransform({ x: -12, y: -4.4, width: 144, height: 52.8 }, 120, 44)).toBe(
      "translate3d(0px, 0px, 0) scale(1.2, 1.2)",
    );
    expect(surfaceFaceTransform({ x: -30, y: 11, width: 180, height: 22 }, 120, 44)).toBe(
      "translate3d(0px, 0px, 0) scale(1.5, 0.5)",
    );
  });

  it("moves the content by as much as the body's centre has moved", () => {
    expect(surfaceFaceTransform({ x: 10, y: -5, width: 120, height: 44 }, 120, 44)).toBe(
      "translate3d(10px, -5px, 0) scale(1, 1)",
    );
    // Grown by 24 and 8.8, about a centre 7 px right and 3 px up.
    expect(surfaceFaceTransform({ x: -5, y: -7.4, width: 144, height: 52.8 }, 120, 44)).toBe(
      "translate3d(7px, -3px, 0) scale(1.2, 1.2)",
    );
  });

  it("is a transform as soon as one of the four differs", () => {
    expect(surfaceFaceTransform({ x: 1, y: 0, width: 120, height: 44 }, 120, 44)).toBe(
      "translate3d(1px, 0px, 0) scale(1, 1)",
    );
    expect(surfaceFaceTransform({ x: 0, y: 1, width: 120, height: 44 }, 120, 44)).toBe(
      "translate3d(0px, 1px, 0) scale(1, 1)",
    );
    expect(surfaceFaceTransform({ x: -6, y: 0, width: 132, height: 44 }, 120, 44)).toBe(
      "translate3d(0px, 0px, 0) scale(1.1, 1)",
    );
    expect(surfaceFaceTransform({ x: 0, y: -11, width: 120, height: 66 }, 120, 44)).toBe(
      "translate3d(0px, 0px, 0) scale(1, 1.5)",
    );
  });

  it("counts to the thousandth, and takes less than half of one for rest", () => {
    expect(surfaceFaceTransform({ x: 0.0004, y: -0.0004, width: 120, height: 44 }, 120, 44)).toBe("");
    expect(surfaceFaceTransform({ x: -0.02, y: -0.005, width: 120.04, height: 44.01 }, 120, 44)).toBe("");
    expect(surfaceFaceTransform({ x: 0.0006, y: 0, width: 120, height: 44 }, 120, 44)).toBe(
      "translate3d(0.001px, 0px, 0) scale(1, 1)",
    );
    expect(surfaceFaceTransform({ x: 1.23456, y: 2.34567, width: 133.3333, height: 50 }, 120, 44)).toBe(
      "translate3d(7.901px, 5.346px, 0) scale(1.111, 1.136)",
    );
  });

  it("fits content laid out in a box a px across, or less", () => {
    expect(surfaceFaceTransform({ x: -0.5, y: -0.5, width: 2, height: 2 }, 1, 1)).toBe(
      "translate3d(0px, 0px, 0) scale(2, 2)",
    );
    expect(surfaceFaceTransform({ x: 0, y: 0, width: 1, height: 1 }, 0.5, 0.25)).toBe(
      "translate3d(0.25px, 0.375px, 0) scale(2, 4)",
    );
  });

  it("is nothing for a box with no size", () => {
    const body = { x: 5, y: 5, width: 50, height: 50 };
    for (const [width, height] of [
      [0, 44],
      [120, 0],
      [0, 0],
      [-120, 44],
      [120, -44],
      [Number.NaN, 44],
      [120, Number.NaN],
    ] as const) {
      expect(surfaceFaceTransform(body, width, height), `${width} x ${height}`).toBe("");
    }
  });
});

describe("the first paint", () => {
  it.each([["webgl" as const], ["canvas" as const], ["auto" as const]])(
    "makes its glass for the %s renderer when that is what it is given",
    (renderer) => {
      setup({ config: { renderer } });
      expect(glass.nodes).toHaveLength(1);
      expect(node().options.renderer).toBe(renderer);
    },
  );

  it("puts the glass first in the host, under what the host holds", () => {
    const { host, face } = setup();
    expect(glass.nodes).toHaveLength(1);
    expect(host.firstElementChild).toBe(node().element);
    expect(node().element.nextElementSibling).toBe(face);
    expect(host.children).toHaveLength(2);
    expect(node().options).toMatchObject({
      className: "lgds-surface-glass",
      renderer: "auto",
      sourceWidth: 0,
      sourceHeight: 0,
    });
  });

  it("draws the host's box as one body of glass at once, before any frame", () => {
    setup();
    expect(node().calls.map((call) => call[0])).toEqual(["update", "update", "flush"]);
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 120, height: 44 });
    expect(shows()).toHaveLength(1);
    expect(shown()).toEqual({
      lens: { width: 120, height: 44, radius: 12 },
      lensX: PAD,
      lensY: PAD,
      sourceWidth: 120 + PAD * 2,
      sourceHeight: 44 + PAD * 2,
      sourceVersion: `#ffffff||120x44|${PAD}`,
      // No press light, all of the body, and no tint.
      surface: { look: LOOK, light: 0 },
    });
    // Nothing moves: no frame was asked for.
    expect(frames.size).toBe(0);
    expect(glassTicker.size).toBe(0);
    expect(machineCalls("advance")).toEqual([]);
  });

  it("gets the page ready to draw a surface", () => {
    expect(glass.warmed).toBe(0);
    setup();
    expect(glass.warmed).toBe(1);
  });

  it("gives the stand-in its tint and class, before the body is drawn", () => {
    setup({ config: { standInTint: { color: "#1a88f8", opacity: 0.26 }, standInClassName: "my-face" } });
    expect(node().calls[0]).toEqual([
      "update",
      { tint: { color: "#1a88f8", opacity: 0.26 }, surfaceClassName: "my-face" },
    ]);
    expect(standIns()).toHaveLength(1);
  });

  it("rounds the corners as it is told, and no more than half the shorter side", () => {
    setup({ config: { radius: 8 } });
    expect(shown().lens!.radius).toBe(8);
    setup({ config: { radius: 999 } });
    expect(shown().lens!.radius).toBe(22);
    setup({ config: { radius: 999 }, rect: { left: 0, top: 0, width: 30, height: 44 } });
    expect(shown().lens!.radius).toBe(15);
  });

  it("uses the layout size rather than the size on screen", () => {
    setup({ rect: { left: 140, top: 18, width: 240, height: 88 }, size: { width: 120, height: 44 } });
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 120, height: 44 });
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().sourceWidth).toBe(120 + PAD * 2);
    expect(shown().sourceHeight).toBe(44 + PAD * 2);
    expect(shown().surface!.look).toEqual(LOOK);
  });

  it("tells the press its size at rest", () => {
    setup({ rect: { left: 140, top: 18, width: 240, height: 88 }, size: { width: 120, height: 44 } });
    expect(machine().calls).toEqual([["size", 120, 44]]);
  });

  it("has nothing to draw from while the host has no size", () => {
    const { stage, host, face } = setup({ rect: { left: 0, top: 0, width: 0, height: 0 } });
    expect(shown().lens).toEqual({ width: 1, height: 1, radius: 0 });
    expect(shown().sourceWidth).toBe(0);
    expect(shown().sourceHeight).toBe(0);
    expect(face.style.transform).toBe("");

    // Once it has one, a wake draws it.
    box(host, HOST);
    stage.wake();
    frame();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().sourceWidth).toBe(120 + PAD * 2);
    expect(glassTicker.size).toBe(0);
  });

  it("draws the look of the host's size", () => {
    setup({ rect: { left: 0, top: 0, width: 420, height: 300 } });
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ width: 420, height: 300 }));
    expect(shown().surface!.look.shadow).toBeGreaterThan(LOOK.shadow);
    setup({ rect: { left: 0, top: 0, width: 420, height: 100 } });
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ width: 420, height: 100 }));
    setup({ rect: { left: 0, top: 0, width: 100, height: 300 } });
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ width: 100, height: 300 }));
  });

  it("draws nothing for a look that has no numbers (the classic one, which the types refuse)", () => {
    const { stage } = setup({ config: { look: "classic" as never, held: true } });
    expect(shows()).toEqual([]);
    expect(stage.look({ width: 10, height: 10, floating: false })).toBeNull();
    settle();
    expect(shows()).toEqual([]);
  });

  it("works without a face", () => {
    const { stage, face } = setup({ face: false });
    stage.press();
    settle();
    expect(shown().lens!.width).toBeGreaterThan(120);
    expect(face.style.transform).toBe("");
    expect(() => stage.destroy()).not.toThrow();
  });

  it("takes no face for none", () => {
    const host = document.createElement("div");
    document.body.append(host);
    box(host, HOST);
    const stage = createSurfaceStage({ host }, CONFIG);
    stages.push(stage);
    stage.press();
    settle();
    expect(shown().lens!.width).toBeGreaterThan(120);
    stage.destroy();
  });
});

describe("what the config says about the look", () => {
  const lookOf = (config: Partial<SurfaceStageConfig>, prepare?: (host: HTMLElement) => void) => {
    setup({ config, prepare });
    return shown().surface!.look;
  };

  it("draws the material it is given", () => {
    expect(lookOf({ material: "clear" })).toEqual(
      glassSurfaceLook({ material: "clear", width: 120, height: 44 }),
    );
    expect(lookOf({ material: "regular" })).toEqual(LOOK);
  });

  it("casts the deep shadow when it floats", () => {
    expect(lookOf({ floating: true })).toEqual(glassSurfaceLook({ width: 120, height: 44, floating: true }));
    expect(lookOf({ floating: true }).shadowBlur).toBe(48);
    expect(lookOf({ floating: false }).shadowBlur).toBeLessThan(48);
  });

  it("lays the colour over the face, as much of it as it is told", () => {
    expect(lookOf({ color: "#1a88f8", colorAmount: 0.6 })).toEqual({
      ...LOOK,
      tintColorR: 0x1a / 255,
      tintColorG: 0x88 / 255,
      tintColorB: 0xf8 / 255,
      tintColor: 0.6,
    });
    expect(lookOf({ color: null, colorAmount: 0.6 })).toEqual(LOOK);
  });

  it("lays the component's lens and its surface blur into the look", () => {
    expect(lookOf({ optics: { chroma: 2, scaleX: 14, radius: 30, width: 9 } })).toEqual({
      ...LOOK,
      chroma: 2,
      scaleX: 14,
    });
    expect(lookOf({ surfaceBlur: 4 })).toEqual({ ...LOOK, blur: 4 });
    expect(lookOf({ surfaceBlur: "6px", optics: { blur: 1.5 } })).toEqual({ ...LOOK, blur: 1.5 });
  });

  it("puts a settings object's numbers over all of that", () => {
    expect(
      lookOf({
        look: { frost: 3, chroma: 0.5, material: "clear", appearance: "dark" },
        material: "regular",
        optics: { chroma: 2, scaleY: 9 },
      }),
    ).toEqual({
      ...glassSurfaceLook({ material: "clear", appearance: "dark", width: 120, height: 44 }),
      frost: 3,
      chroma: 0.5,
      scaleY: 9,
    });
    expect(lookOf({ look: "glass" })).toEqual(LOOK);
  });

  it("is dark glass under light text, the host's own or what it inherits", () => {
    const dark = glassSurfaceLook({ appearance: "dark", width: 120, height: 44 });
    expect(
      lookOf({}, (host) => {
        host.style.color = "#ffffff";
      }),
    ).toEqual(dark);
    expect(
      lookOf({}, (host) => {
        host.parentElement!.style.color = "rgb(244, 245, 247)";
      }),
    ).toEqual(dark);
    expect(
      lookOf({}, (host) => {
        host.style.color = "#111827";
      }),
    ).toEqual(LOOK);
    expect(dark).not.toEqual(LOOK);
  });

  it("reads the text's colour from the host, not from what is on it", () => {
    setup({
      prepare: (host, _parent, face) => {
        host.style.color = "#111827";
        face.style.color = "#ffffff";
      },
    });
    expect(shown().surface!.look).toEqual(LOOK);
  });

  it("keeps the appearance a settings object names, whatever the text", () => {
    expect(
      lookOf({ look: { appearance: "light" } }, (host) => {
        host.style.color = "#ffffff";
      }),
    ).toEqual(LOOK);
  });

  it("looks at the text's colour again each time it wakes", () => {
    const { stage, host } = setup();
    expect(shown().surface!.look).toEqual(LOOK);
    host.style.color = "#ffffff";
    stage.wake();
    frame();
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ appearance: "dark", width: 120, height: 44 }));
  });
});

describe("the glass tint", () => {
  it("draws the glass untinted when it is given none", () => {
    setup();
    expect("tint" in shown().surface!).toBe(false);
  });

  it("goes over the glass, as a thumb draws it", () => {
    setup({ config: { tint: "rose" } });
    expect(shown().surface!.tint).toEqual(glassThumbTint("rose"));
    expect(shown().surface).toEqual({ look: LOOK, light: 0, tint: glassThumbTint("rose") });
    setup({ config: { tint: { color: "#1a88f8", opacity: 0.4 } } });
    expect(shown().surface!.tint).toEqual(glassThumbTint({ color: "#1a88f8", opacity: 0.4 }));
    expect(glassThumbTint({ color: "#1a88f8", opacity: 0.4 })).not.toEqual(glassThumbTint("rose"));
  });

  it("is not the stand-in's tint", () => {
    setup({ config: { tint: undefined, standInTint: "rose" } });
    expect("tint" in shown().surface!).toBe(false);
    expect(standIns()).toEqual([{ tint: "rose", surfaceClassName: "stand-in" }]);
  });

  it("draws no tint for a name that is not a tint's", () => {
    setup({ config: { tint: "no-such-tint" as never } });
    expect("tint" in shown().surface!).toBe(false);
  });

  it("draws a new one at once, before any frame, and none again without it", () => {
    const { stage } = setup();
    stage.configure({ ...CONFIG, tint: "rose" });
    expect(shown().surface!.tint).toEqual(glassThumbTint("rose"));
    stage.configure(CONFIG);
    expect("tint" in shown().surface!).toBe(false);
    settle();
  });
});

describe("how much scene is drawn around the host", () => {
  const padOf = (config: Partial<SurfaceStageConfig>) => {
    setup({ config });
    return shown().lensX as number;
  };

  it("is the look's pad, with a press's reach when it can be pressed", () => {
    expect(padOf({})).toBe(PAD);
    expect(padOf({ presses: false })).toBe(STILL_PAD);
    expect(padOf({ material: "clear", presses: false })).toBe(2);
    expect(padOf({ look: { frost: 4 }, presses: false })).toBe(14);
    expect(padOf({ surfaceBlur: 2, presses: false })).toBe(STILL_PAD + 6);
    expect(padOf({ optics: { scaleX: -20 }, presses: false })).toBe(STILL_PAD + 14);
  });

  it("does not depend on whether a press is let in right now", () => {
    expect(padOf({ enabled: false })).toBe(PAD);
  });

  it("has the component's reach on top, in whole px", () => {
    expect(padOf({ reach: 40 })).toBe(PAD + 40);
    expect(padOf({ reach: 7.2 })).toBe(PAD + 8);
    expect(padOf({ reach: 40, presses: false })).toBe(STILL_PAD + 40);
  });

  it("takes a reach that is less than none, or not a number, for none", () => {
    expect(padOf({ reach: -30 })).toBe(PAD);
    expect(padOf({ reach: Number.NaN })).toBe(PAD);
    expect(padOf({ reach: -0.5 })).toBe(PAD);
  });

  it("is in the scene's size, where the body is in it, and its version", () => {
    setup({ config: { reach: 10, presses: false } });
    const pad = STILL_PAD + 10;
    expect(shown()).toMatchObject({
      lensX: pad,
      lensY: pad,
      sourceWidth: 120 + pad * 2,
      sourceHeight: 44 + pad * 2,
      sourceVersion: `#ffffff||120x44|${pad}`,
    });
  });
});

describe("a press", () => {
  it("grows the body and lights it up, a frame at a time, as the library's press has it", () => {
    const { stage } = setup();
    expect(stage.pressed).toBe(false);
    stage.press();
    expect(stage.pressed).toBe(true);
    expect(machineCalls("press")).toHaveLength(1);
    // Nothing is drawn until the frame.
    expect(shows()).toHaveLength(1);
    expect(glassTicker.size).toBe(1);

    frame(8);
    expect(shows()).toHaveLength(9);
    expect(machine().frames).toHaveLength(8);
    machine().frames.forEach((pressed, index) => {
      const drawn = shows()[index + 1]!;
      expect(drawn.lens).toEqual({
        width: pressed.body.width,
        height: pressed.body.height,
        radius: glassSurfacePressRadius(pressed, 12),
      });
      expect(drawn.lensX).toBe(pressed.body.x + PAD);
      expect(drawn.lensY).toBe(pressed.body.y + PAD);
      expect(drawn.surface).toEqual({ look: LOOK, light: pressed.light });
      // The scene stays the host's.
      expect(drawn.sourceWidth).toBe(120 + PAD * 2);
      expect(drawn.sourceHeight).toBe(44 + PAD * 2);
      expect(drawn.sourceVersion).toBe(`#ffffff||120x44|${PAD}`);
    });
    const now = last(machine().frames);
    expect(now.body.width).toBeGreaterThan(121);
    expect(now.body.x).toBeLessThan(0);
    expect(now.light).toBeGreaterThan(0.1);
    expect(placed(node().element)).toEqual({
      left: round(now.body.x),
      top: round(now.body.y),
      width: round(now.body.width),
      height: round(now.body.height),
    });
    // The corners keep their shape as the body grows.
    expect(shown().lens!.radius).toBeCloseTo(12 * now.scale, 9);
    expect(shown().lens!.radius).toBeGreaterThan(12);
  });

  it("steps the press by the time between frames", () => {
    const { stage } = setup();
    stage.press();
    frame(1, 500);
    frame(1, 16);
    frame(1, 8);
    frame(1, 33);
    expect(machineCalls("advance").map((call) => call[1])).toEqual([1 / 60, 0.016, 0.008, 0.033]);
  });

  it("stays grown and lit, asleep, for as long as it is held", () => {
    const { stage, face } = setup();
    stage.press();
    const ran = settle();
    expect(ran).toBeGreaterThan(10);
    expect(stage.pressed).toBe(true);
    expect(glassTicker.size).toBe(0);
    const held = last(machine().frames);
    expect(held.moving).toBe(false);
    expect(shown().surface!.light).toBeCloseTo(1, 2);
    // A 120 px surface grows by the most a press grows anything: 16 px across.
    expect(shown().lens!.width).toBeCloseTo(136, 1);
    expect(shown().lens!.height).toBeCloseTo((44 * 136) / 120, 1);
    expect(shown().lensX as number).toBeCloseTo(PAD - 8, 1);
    expect(face.style.transform).toBe(surfaceFaceTransform(held.body, 120, 44));
  });

  it("falls back to the host's box, unlit, after the release", () => {
    const { stage, face } = setup();
    stage.press();
    settle();
    stage.release();
    expect(stage.pressed).toBe(false);
    expect(machineCalls("release")).toHaveLength(1);
    expect(glassTicker.size).toBe(1);
    settle();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().lensX).toBe(PAD);
    expect(shown().lensY).toBe(PAD);
    expect(shown().surface).toEqual({ look: LOOK, light: 0 });
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 120, height: 44 });
    expect(face.style.transform).toBe("");
  });

  it.each([
    ["a button's", { left: 200, top: 40, width: 120, height: 44 }],
    ["a host a px wide", { left: 200, top: 40, width: 1, height: 44 }],
    ["a host a px high", { left: 200, top: 40, width: 120, height: 1 }],
    ["a dot's", { left: 200, top: 40, width: 1, height: 1 }],
  ])(
    "draws the body where the press has it in every frame of a press and its release, on %s box",
    (_name, rect) => {
      const { stage } = setup({ rect });
      const pad = shown().lensX as number;
      stage.press();
      stage.move(rect.left + rect.width + 40, rect.top - 30);
      frame(40);
      stage.release();
      settle();
      const drawn = shows().slice(1);
      expect(drawn).toHaveLength(machine().frames.length);
      expect(drawn.length).toBeGreaterThan(60);
      // On the way back the growth rings below rest; on a host this small that can leave the press
      // with a body of no size, or less. Then the host's own box is drawn.
      let sizeless = 0;
      let shrunk = 0;
      machine().frames.forEach((pressed, index) => {
        const label = `frame ${index}`;
        const none = pressed.body.width <= 0 || pressed.body.height <= 0;
        const body = none ? { x: 0, y: 0, width: rect.width, height: rect.height } : pressed.body;
        if (none) sizeless += 1;
        else if (pressed.body.width < 1 || pressed.body.height < 1) shrunk += 1;
        expect(drawn[index]!.lensX, label).toBe(body.x + pad);
        expect(drawn[index]!.lensY, label).toBe(body.y + pad);
        expect(drawn[index]!.lens, label).toEqual({
          width: Math.max(1, body.width),
          height: Math.max(1, body.height),
          radius: none ? Math.min(12, rect.width / 2, rect.height / 2) : glassSurfacePressRadius(pressed, 12),
        });
        expect(drawn[index]!.surface!.light, label).toBe(pressed.light);
      });
      if (rect.width === 1) expect(sizeless).toBeGreaterThan(0);
      if (rect.width === 1 || rect.height === 1) expect(shrunk).toBeGreaterThan(0);
      if (rect.width > 1 && rect.height > 1) expect(sizeless + shrunk).toBe(0);
      // Back where it began.
      expect(placed(node().element)).toEqual({ left: 0, top: 0, width: rect.width, height: rect.height });
    },
  );

  it("shows a quick tap: the frames go on after the release", () => {
    const { stage } = setup();
    stage.press();
    frame();
    stage.release();
    const ran = settle();
    expect(ran).toBeGreaterThan(20);
    expect(Math.max(...shows().map((drawn) => drawn.surface!.light ?? 0))).toBeGreaterThan(0.9);
    expect(shown().surface!.light).toBe(0);
  });

  it("does nothing on a release without a press", () => {
    const { stage } = setup();
    stage.release();
    expect(machine().calls).toEqual([["size", 120, 44]]);
    expect(glassTicker.size).toBe(0);
  });

  it("presses the machine once, however often it is told", () => {
    const { stage } = setup();
    stage.press();
    stage.press();
    expect(machineCalls("press")).toHaveLength(1);
    stage.release();
    stage.release();
    expect(machineCalls("release")).toHaveLength(1);
    settle();
  });

  it("is refused while presses are not let in, and where the surface is not one that presses", () => {
    for (const config of [{ enabled: false }, { presses: false }, { presses: false, enabled: false }]) {
      const { stage, face } = setup({ config });
      stage.press();
      expect(stage.pressed, JSON.stringify(config)).toBe(false);
      expect(machineCalls("press")).toEqual([]);
      // Not even a frame.
      expect(glassTicker.size).toBe(0);
      stage.move(0, 0);
      expect(machineCalls("move")).toEqual([]);
      expect(face.style.transform).toBe("");
    }
  });

  it("leaves out the growth under reduced motion, and still lights up", () => {
    reduceMotion();
    const { stage, face } = setup();
    expect(machine().options.reducedMotion).toBe(prefersReducedMotion);
    stage.press();
    stage.move(HOST.left + 500, HOST.top + 22);
    settle();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().lensX).toBe(PAD);
    expect(shown().surface!.light).toBeCloseTo(1, 2);
    expect(face.style.transform).toBe("");
  });

  it("keeps a host with no width where it is, whatever the press does", () => {
    const { stage } = setup({ rect: { left: 200, top: 40, width: 0, height: 44 } });
    stage.press();
    stage.move(200, 40 + 600);
    settle();
    expect(last(machine().frames).body.height).toBeGreaterThan(45);
    expect(shown().lens).toEqual({ width: 1, height: 44, radius: 0 });
    expect(shown().lensY).toBe(PAD);
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 0, height: 44 });
  });

  it("keeps a host with no height where it is, whatever the press does", () => {
    const { stage } = setup({ rect: { left: 200, top: 40, width: 120, height: 0 } });
    stage.press();
    settle();
    expect(last(machine().frames).body.width).toBeGreaterThan(130);
    expect(shown().lens).toEqual({ width: 120, height: 1, radius: 0 });
    expect(shown().lensX).toBe(PAD);
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 120, height: 0 });
  });
});

describe("the pointer of a press", () => {
  it("is told to the press in the host's px", () => {
    const { stage } = setup();
    stage.press();
    stage.move(HOST.left + 30, HOST.top + 7);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 7 }]]);
    stage.move(HOST.left - 80, HOST.top + 300);
    expect(last(machineCalls("move"))).toEqual(["move", { x: -80, y: 300 }]);
    settle();
  });

  it("pulls the body after it, past the host's edge", () => {
    const { stage, face } = setup();
    stage.press();
    stage.move(HOST.left + 120 + 400, HOST.top + 22);
    settle();
    const held = last(machine().frames);
    expect(held.pull.x).toBeGreaterThan(10);
    // Longer toward the pointer, and carried that way.
    expect(shown().lens!.width).toBeGreaterThan(140);
    expect(shown().lensX as number).toBeGreaterThan(PAD);
    expect(placed(node().element).left).toBeGreaterThan(0);
    expect(face.style.transform).toBe(surfaceFaceTransform(held.body, 120, 44));
    expect(face.style.transform).toMatch(/^translate3d\(\d/);
  });

  it("is in layout px under a scaled ancestor", () => {
    const { stage } = setup({
      rect: { left: 100, top: 20, width: 240, height: 88 },
      size: { width: 120, height: 44 },
    });
    stage.press();
    stage.move(100 + 60, 20 + 22);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 11 }]]);
    settle();
  });

  it("reads where the host is now, not where it was measured", () => {
    const { stage, host } = setup();
    stage.press();
    place(host, { ...HOST, left: 50, top: 10 });
    stage.move(80, 15);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 5 }]]);
    settle();
  });

  it("is in screen px while the host has no size in layout, or none on screen", () => {
    const first = setup({
      rect: { left: 10, top: 20, width: 100, height: 40 },
      size: { width: 0, height: 0 },
    });
    first.stage.press();
    first.stage.move(40, 25);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 5 }]]);

    const second = setup({
      rect: { left: 10, top: 20, width: 0, height: 0 },
      size: { width: 100, height: 40 },
    });
    second.stage.press();
    second.stage.move(40, 25);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 5 }]]);
    settle();
  });

  it("takes the scale from the widths alone: a host with no height is scaled all the same", () => {
    const { stage } = setup({
      rect: { left: 10, top: 20, width: 200, height: 0 },
      size: { width: 100, height: 0 },
    });
    stage.press();
    stage.move(70, 26);
    expect(machineCalls("move")).toEqual([["move", { x: 30, y: 3 }]]);
    settle();
  });

  it("takes the scale of a host a px wide, in layout or on screen", () => {
    const thin = setup({ rect: { left: 10, top: 20, width: 2, height: 80 }, size: { width: 1, height: 40 } });
    thin.stage.press();
    thin.stage.move(40, 30);
    expect(machineCalls("move")).toEqual([["move", { x: 15, y: 5 }]]);

    const shrunk = setup({
      rect: { left: 10, top: 20, width: 1, height: 20 },
      size: { width: 2, height: 40 },
    });
    shrunk.stage.press();
    shrunk.stage.move(40, 30);
    expect(machineCalls("move")).toEqual([["move", { x: 60, y: 20 }]]);
    settle();
  });

  it("wakes the frames", () => {
    const { stage } = setup();
    stage.press();
    settle();
    expect(glassTicker.size).toBe(0);
    stage.move(HOST.left + 900, HOST.top);
    expect(glassTicker.size).toBe(1);
    settle();
  });

  it("is ignored while there is no press of the stage's own", () => {
    const { stage } = setup();
    stage.move(HOST.left + 900, HOST.top);
    expect(machineCalls("move")).toEqual([]);
    expect(glassTicker.size).toBe(0);

    stage.press();
    stage.release();
    stage.move(HOST.left + 900, HOST.top);
    expect(machineCalls("move")).toEqual([]);
    settle();

    // Held from outside, with no pointer of its own.
    const held = setup({ config: { held: true } });
    settle();
    held.stage.move(HOST.left + 900, HOST.top);
    expect(machineCalls("move")).toEqual([]);
    expect(glassTicker.size).toBe(0);
  });
});

describe("held from outside", () => {
  it("is pressed from the start, and says it has no press of its own", () => {
    const { stage } = setup({ config: { held: true } });
    expect(stage.pressed).toBe(false);
    expect(machine().calls).toEqual([["size", 120, 44], ["press"]]);
    // The first paint is the host's box; the frames grow it.
    expect(shows()).toHaveLength(1);
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(glassTicker.size).toBe(1);
    settle();
    expect(shown().lens!.width).toBeCloseTo(136, 1);
    expect(shown().surface!.light).toBeCloseTo(1, 2);
  });

  it("is let go when it is no longer held", () => {
    const { stage } = setup({ config: { held: true } });
    settle();
    stage.configure({ ...CONFIG, held: false });
    expect(machineCalls("release")).toHaveLength(1);
    settle();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().surface!.light).toBe(0);
  });

  it("is pressed when it becomes held", () => {
    const { stage } = setup();
    stage.configure({ ...CONFIG, held: true });
    expect(machineCalls("press")).toHaveLength(1);
    expect(stage.pressed).toBe(false);
    settle();
    expect(shown().lens!.width).toBeCloseTo(136, 1);
  });

  it("holds through a press of the stage's own and its release", () => {
    const { stage } = setup({ config: { held: true } });
    stage.press();
    expect(stage.pressed).toBe(true);
    expect(machineCalls("press")).toHaveLength(1);
    stage.release();
    expect(stage.pressed).toBe(false);
    expect(machineCalls("release")).toEqual([]);
    settle();
    expect(shown().lens!.width).toBeCloseTo(136, 1);
  });

  it("keeps a press of the stage's own when the hold ends", () => {
    const { stage } = setup({ config: { held: true } });
    stage.press();
    stage.configure({ ...CONFIG, held: false });
    expect(machineCalls("release")).toEqual([]);
    expect(stage.pressed).toBe(true);
    stage.release();
    expect(machineCalls("release")).toHaveLength(1);
    settle();
  });

  it("holds although presses are not let in", () => {
    setup({ config: { held: true, enabled: false } });
    expect(machineCalls("press")).toHaveLength(1);
    settle();
    expect(shown().lens!.width).toBeCloseTo(136, 1);
  });

  it("does not hold a surface that does not press", () => {
    const { stage } = setup({ config: { held: true, presses: false } });
    expect(machineCalls("press")).toEqual([]);
    expect(glassTicker.size).toBe(0);
    stage.press();
    expect(machineCalls("press")).toEqual([]);
    expect(stage.pressed).toBe(false);
  });
});

describe("configure", () => {
  it("draws the new config at once, before any frame, and then runs a frame", () => {
    const { stage } = setup();
    const before = node().calls.length;
    stage.configure({
      ...CONFIG,
      radius: 20,
      material: "clear",
      standInTint: "clear",
      standInClassName: "other",
    });
    expect(node().calls.slice(before)).toEqual([
      ["update", { tint: "clear", surfaceClassName: "other" }],
      ["invalidate"],
      [
        "update",
        {
          lens: { width: 120, height: 44, radius: 20 },
          // Clear glass has no frost to reach for: a press's reach and 2 px.
          lensX: 65,
          lensY: 65,
          sourceWidth: 120 + 130,
          sourceHeight: 44 + 130,
          sourceVersion: "#ffffff||120x44|65",
          surface: { look: glassSurfaceLook({ material: "clear", width: 120, height: 44 }), light: 0 },
        },
      ],
      ["flush"],
    ]);
    expect(glassTicker.size).toBe(1);
    settle();
  });

  it("measures the host again", () => {
    const { stage, host } = setup();
    box(host, { left: 10, top: 10, width: 300, height: 200 });
    stage.configure(CONFIG);
    expect(shown().lens).toEqual({ width: 300, height: 200, radius: 12 });
    expect(shown().sourceWidth).toBe(300 + PAD * 2);
    expect(shown().sourceVersion).toBe(`#ffffff||300x200|${PAD}`);
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ width: 300, height: 200 }));
    expect(last(machineCalls("size"))).toEqual(["size", 300, 200]);
    settle();
  });

  it("looks again at what is behind the host and at its text", () => {
    const { stage, host, parent } = setup();
    parent.style.backgroundColor = "rgb(21, 23, 28)";
    host.style.color = "#ffffff";
    stage.configure(CONFIG);
    expect(shown().sourceVersion).toBe(`rgb(21, 23, 28)||120x44|${PAD}`);
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ appearance: "dark", width: 120, height: 44 }));
    settle();
  });

  it("lets go of a press in progress when presses are no longer let in", () => {
    const { stage } = setup();
    stage.press();
    settle();
    stage.configure({ ...CONFIG, enabled: false });
    expect(stage.pressed).toBe(false);
    expect(machineCalls("release")).toHaveLength(1);
    settle();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });

    // It is gone for good: letting presses in again does not bring it back.
    stage.configure(CONFIG);
    expect(stage.pressed).toBe(false);
    expect(machineCalls("press")).toHaveLength(1);
    stage.move(HOST.left + 900, HOST.top);
    expect(machineCalls("move")).toEqual([]);
    settle();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
  });

  it("lets go of a press in progress when the surface stops being one that presses", () => {
    const { stage } = setup();
    stage.press();
    stage.configure({ ...CONFIG, presses: false });
    expect(stage.pressed).toBe(false);
    expect(machineCalls("release")).toHaveLength(1);
    stage.configure(CONFIG);
    expect(stage.pressed).toBe(false);
    expect(machineCalls("press")).toHaveLength(1);
    settle();
  });

  it("keeps a press in progress through a config that still lets presses in", () => {
    const { stage } = setup();
    stage.press();
    settle();
    stage.configure({ ...CONFIG, radius: 20 });
    expect(stage.pressed).toBe(true);
    expect(machineCalls("release")).toEqual([]);
    // Drawn at once where the press has it, with the new corners.
    const held = last(machine().frames);
    expect(shown().lens).toEqual({
      width: held.body.width,
      height: held.body.height,
      radius: glassSurfacePressRadius(held, 20),
    });
    settle();
  });

  it("lets a press in again once it is told to", () => {
    const { stage } = setup({ config: { enabled: false } });
    stage.press();
    expect(stage.pressed).toBe(false);
    stage.configure(CONFIG);
    stage.press();
    expect(stage.pressed).toBe(true);
    settle();
    expect(shown().lens!.width).toBeCloseTo(136, 1);
  });

  it("keeps the same glass when the renderer is the same", () => {
    const { stage } = setup();
    stage.configure({ ...CONFIG, radius: 3 });
    expect(glass.nodes).toHaveLength(1);
    expect(node().destroyed).toBe(false);
    settle();
  });

  it("replaces the glass when the renderer changes", () => {
    const { stage, host, face } = setup();
    const first = glass.nodes[0]!;
    const drawnByFirst = shows(first).length;
    stage.configure({ ...CONFIG, renderer: "canvas", standInTint: "rose" });
    expect(glass.nodes).toHaveLength(2);
    expect(first.destroyed).toBe(true);
    expect(first.element.isConnected).toBe(false);
    expect(node().options.renderer).toBe("canvas");
    expect(node().options.drawSource).toBe(first.options.drawSource);
    // The new one is where the old one was, and is the one that is told everything.
    expect(host.firstElementChild).toBe(node().element);
    expect(node().element.nextElementSibling).toBe(face);
    expect(host.querySelectorAll(".lgds-surface-glass")).toHaveLength(1);
    expect(standIns()).toEqual([{ tint: "rose", surfaceClassName: "stand-in" }]);
    expect(shows()).toHaveLength(1);
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });

    stage.press();
    settle();
    expect(shows(first)).toHaveLength(drawnByFirst);
    expect(shown().lens!.width).toBeCloseTo(136, 1);

    stage.destroy();
    expect(node().destroyed).toBe(true);
  });
});

describe("the face", () => {
  it("is left alone at rest", () => {
    const { stage, face } = setup({
      prepare: (_host, _parent, label) => {
        label.style.transform = "rotate(3deg)";
      },
    });
    expect(face.style.transform).toBe("rotate(3deg)");
    stage.wake();
    frame();
    expect(face.style.transform).toBe("rotate(3deg)");
    stage.configure(CONFIG);
    settle();
    expect(face.style.transform).toBe("rotate(3deg)");
    stage.destroy();
    expect(face.style.transform).toBe("rotate(3deg)");
  });

  it("grows and moves with the pressed body, frame by frame", () => {
    const { stage, face } = setup();
    stage.press();
    stage.move(HOST.left - 300, HOST.top + 22);
    const seen = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      frame();
      const pressed = last(machine().frames);
      expect(face.style.transform).toBe(surfaceFaceTransform(pressed.body, 120, 44));
      seen.add(face.style.transform);
    }
    expect(seen.size).toBe(12);
    expect(face.style.transform).toMatch(
      /^translate3d\(-\d+(\.\d+)?px, -?\d+(\.\d+)?px, 0\) scale\(1\.\d+, [01]\.\d+\)$/,
    );
  });

  it("is written only when it changes", () => {
    const { stage, face } = setup();
    stage.press();
    settle();
    const held = face.style.transform;
    expect(held).not.toBe("");
    // Something else moves the face; a frame in which the press has not moved leaves it.
    face.style.transform = "none";
    stage.wake();
    frame();
    expect(face.style.transform).toBe("none");
    stage.release();
    settle();
    expect(face.style.transform).toBe("");
  });

  it("is fitted to the layout size under a scaled ancestor", () => {
    const { stage, face } = setup({
      rect: { left: 100, top: 20, width: 240, height: 88 },
      size: { width: 120, height: 44 },
    });
    stage.press();
    settle();
    expect(face.style.transform).toBe(surfaceFaceTransform(last(machine().frames).body, 120, 44));
    expect(face.style.transform).toMatch(/scale\(1\.13\d?, 1\.13\d?\)$/);
  });

  it("is put back when the stage is destroyed in the middle of a press", () => {
    const { stage, face } = setup();
    stage.press();
    frame(6);
    expect(face.style.transform).not.toBe("");
    stage.destroy();
    expect(face.style.transform).toBe("");
  });
});

describe("a component's own motion of the glass", () => {
  function moving(shape: (pressed: SurfaceBody, radius: number) => SurfaceShape | null, steps = 0) {
    const log: Array<[string, ...unknown[]]> = [];
    let left = steps;
    const motion: SurfaceStageMotion = {
      step(dt) {
        log.push(["step", dt]);
        left -= 1;
        return left > 0;
      },
      shape(pressed, radius) {
        log.push(["shape", pressed, radius]);
        return shape(pressed, radius);
      },
    };
    return { log, motion, more: (count: number) => (left = count) };
  }

  it("is asked where the glass is at the first paint, given where the press has it", () => {
    const { log, motion } = moving(() => null);
    setup({ motion });
    expect(log).toEqual([["shape", { x: 0, y: 0, width: 120, height: 44 }, 12]]);
    // Null: there.
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(shown().surface).toEqual({ look: LOOK, light: 0 });
  });

  it("puts the glass where it says, with its corners", () => {
    const { motion } = moving(() => ({ body: { x: -40, y: 10, width: 260, height: 180 }, radius: 28 }));
    setup({ motion });
    expect(shown().lens).toEqual({ width: 260, height: 180, radius: 28 });
    expect(shown().lensX).toBe(PAD - 40);
    expect(shown().lensY).toBe(PAD + 10);
    expect(placed(node().element)).toEqual({ left: -40, top: 10, width: 260, height: 180 });
    // The scene is still the host's, and all of the glass is there.
    expect(shown().sourceWidth).toBe(120 + PAD * 2);
    expect(shown().sourceHeight).toBe(44 + PAD * 2);
    expect(shown().surface).toEqual({ look: LOOK, light: 0 });
  });

  it("can take the corners to nothing", () => {
    const { motion } = moving((pressed) => ({ body: pressed, radius: 0 }));
    setup({ motion });
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 0 });
  });

  it("says how much of the glass there is, down to none", () => {
    let alpha: number | undefined = 0.25;
    const { motion } = moving((pressed, radius) => ({ body: pressed, radius, alpha }));
    const { stage } = setup({ motion });
    expect(shown().surface).toEqual({ look: LOOK, light: 0, alpha: 0.25 });
    alpha = 0;
    stage.wake();
    frame();
    expect(shown().surface).toEqual({ look: LOOK, light: 0, alpha: 0 });
    alpha = undefined;
    stage.wake();
    frame();
    expect("alpha" in shown().surface!).toBe(false);
  });

  it("can draw another look for the frame, and the host's own without one", () => {
    const other = glassSurfaceLook({ material: "clear", width: 300, height: 200, floating: true });
    let look: GlassSurfaceLook | null | undefined = other;
    const { motion } = moving((pressed, radius) => ({ body: pressed, radius, look }));
    const { stage } = setup({ motion });
    expect(shown().surface!.look).toBe(other);
    look = null;
    stage.wake();
    frame();
    expect(shown().surface!.look).toEqual(LOOK);
    look = undefined;
    stage.wake();
    frame();
    expect(shown().surface!.look).toEqual(LOOK);
  });

  it("is stepped every frame by the frame's time, before it is asked for the shape", () => {
    const { log, motion } = moving(() => null, 3);
    const { stage } = setup({ motion });
    log.length = 0;
    stage.wake();
    frame(1, 400);
    frame(1, 16);
    frame(1, 33);
    expect(log.map((entry) => entry[0])).toEqual(["step", "shape", "step", "shape", "step", "shape"]);
    expect(log.filter((entry) => entry[0] === "step").map((entry) => entry[1])).toEqual([
      1 / 60,
      0.016,
      0.033,
    ]);
  });

  it("keeps the frames coming for as long as it moves, with no press at all", () => {
    const { log, motion, more } = moving(() => null, 40);
    const { stage } = setup({ motion });
    stage.wake();
    expect(settle()).toBe(40);
    expect(log.filter((entry) => entry[0] === "step")).toHaveLength(40);
    expect(machine().frames.every((pressed) => !pressed.moving)).toBe(true);

    more(5);
    stage.wake();
    expect(settle()).toBe(5);
  });

  it("does not stop a press's frames by standing still", () => {
    const { motion } = moving(() => null);
    const { stage } = setup({ motion });
    stage.press();
    expect(settle()).toBeGreaterThan(10);
    expect(shown().lens!.width).toBeCloseTo(136, 1);
  });

  it("is told where the press has the body, and its corners, each frame", () => {
    const { log, motion } = moving((pressed, radius) => ({
      body: { x: pressed.x - 10, y: pressed.y, width: pressed.width + 20, height: pressed.height },
      radius: radius + 1,
    }));
    const { stage } = setup({ motion });
    stage.press();
    frame(6);
    const pressed = last(machine().frames);
    expect(last(log)).toEqual(["shape", pressed.body, glassSurfacePressRadius(pressed, 12)]);
    expect(shown().lens).toEqual({
      width: pressed.body.width + 20,
      height: pressed.body.height,
      radius: glassSurfacePressRadius(pressed, 12) + 1,
    });
    expect(shown().lensX).toBe(pressed.body.x - 10 + PAD);
    expect(shown().surface!.light).toBe(pressed.light);
  });

  it("does not move the face: that follows the press alone", () => {
    const { motion } = moving(() => ({ body: { x: -40, y: 10, width: 260, height: 180 }, radius: 28 }));
    const { stage, face } = setup({ motion });
    expect(face.style.transform).toBe("");
    stage.wake();
    frame();
    expect(face.style.transform).toBe("");

    stage.press();
    settle();
    expect(shown().lens).toEqual({ width: 260, height: 180, radius: 28 });
    expect(face.style.transform).toBe(surfaceFaceTransform(last(machine().frames).body, 120, 44));
    expect(face.style.transform).toMatch(/^translate3d\(0px, 0px, 0\) scale\(1\.13/);
  });

  it("is asked again when the stage is configured", () => {
    const { log, motion } = moving(() => null);
    const { stage } = setup({ motion });
    log.length = 0;
    stage.configure({ ...CONFIG, radius: 30 });
    expect(log).toEqual([["shape", { x: 0, y: 0, width: 120, height: 44 }, 22]]);
    settle();
  });
});

describe("look(size)", () => {
  it("is the surface's look at another size, or floating", () => {
    const { stage } = setup({
      config: {
        look: { sheen: 0.5 },
        material: "clear",
        color: "#1a88f8",
        colorAmount: 0.6,
        optics: { chroma: 2 },
        surfaceBlur: 3,
      },
      prepare: (host) => {
        host.style.color = "#ffffff";
      },
    });
    const context = {
      appearance: "dark" as const,
      material: "clear" as const,
      color: "#1a88f8",
      colorAmount: 0.6,
      lens: { chroma: 2 },
      surfaceBlur: 3,
    };
    const menu = stage.look({ width: 240, height: 320, floating: true });
    expect(menu).toEqual(
      resolveSurfaceLook({ sheen: 0.5 }, { ...context, width: 240, height: 320, floating: true }),
    );
    expect(menu).toMatchObject({ sheen: 0.5, chroma: 2, blur: 3, tintColor: 0.6, shadowBlur: 48, frost: 3 });
    expect(menu).not.toEqual(shown().surface!.look);

    // The shorter side decides how soft the shadow is, whichever side that is.
    for (const [width, height] of [
      [400, 100],
      [100, 400],
      [400, 150],
      [150, 400],
    ] as const) {
      expect(stage.look({ width, height, floating: false })).toEqual(
        resolveSurfaceLook({ sheen: 0.5 }, { ...context, width, height, floating: false }),
      );
    }
    expect(stage.look({ width: 400, height: 100, floating: false })).not.toEqual(
      stage.look({ width: 400, height: 150, floating: false }),
    );
    expect(stage.look({ width: 100, height: 400, floating: false })).not.toEqual(
      stage.look({ width: 150, height: 400, floating: false }),
    );
    // At the host's own size it is the look the host is drawn with.
    expect(stage.look({ width: 120, height: 44, floating: false })).toEqual(shown().surface!.look);
  });

  it("does not float because the surface does", () => {
    const { stage } = setup({ config: { floating: true } });
    expect(stage.look({ width: 120, height: 44, floating: false })).toEqual(LOOK);
    expect(stage.look({ width: 120, height: 44, floating: true })).toEqual(shown().surface!.look);
  });

  it("follows the config", () => {
    const { stage } = setup();
    expect(stage.look({ width: 200, height: 200, floating: true })).toEqual(
      glassSurfaceLook({ width: 200, height: 200, floating: true }),
    );
    stage.configure({ ...CONFIG, material: "clear" });
    expect(stage.look({ width: 200, height: 200, floating: true })).toEqual(
      glassSurfaceLook({ material: "clear", width: 200, height: 200, floating: true }),
    );
    settle();
  });
});

describe("what is behind the surface", () => {
  it("is the colour behind the host, where there is no image", () => {
    setup();
    expect(paint(310, 234)).toEqual(["fillStyle #ffffff", "fillRect 0 0 310 234"]);

    setup({
      prepare: (_host, parent) => {
        parent.style.backgroundColor = "rgb(21, 23, 28)";
      },
    });
    expect(paint(100, 50)).toEqual(["fillStyle rgb(21, 23, 28)", "fillRect 0 0 100 50"]);
    expect(shown().sourceVersion).toBe(`rgb(21, 23, 28)||120x44|${PAD}`);
  });

  it("looks again at the colour each time it wakes", () => {
    const { stage, parent } = setup();
    parent.style.backgroundColor = "rgb(1, 2, 3)";
    stage.wake();
    frame();
    expect(paint(10, 10)[0]).toBe("fillStyle rgb(1, 2, 3)");
    expect(shown().sourceVersion).toBe(`rgb(1, 2, 3)||120x44|${PAD}`);
  });

  it("has the image behind the host, where it falls in the scene, from the first paint", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    const image = decoded("/stage-surface.png", 400, 200);
    setup({ config: { backdrop: { image: "/stage-surface.png", anchor: { current: section } } } });
    expect(paint(310, 234)).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 310 234",
      // The image covers the section; the scene starts `pad` px up and left of the host.
      `drawImage stage-surface.png ${-(200 - PAD)} ${-(40 - PAD)} 800 400`,
    ]);
    expect(shown().sourceVersion).toBe(
      `#ffffff|${image.src}@${-(200 - PAD)},${-(40 - PAD)},800,400|120x44|${PAD}`,
    );
  });

  it("places the image by the pad it draws with", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-surface-pad.png", 400, 200);
    setup({
      config: {
        backdrop: { image: "/stage-surface-pad.png", anchor: { current: section } },
        presses: false,
        reach: 10,
      },
    });
    expect(paint(1, 1)[2]).toBe(`drawImage stage-surface-pad.png ${-(200 - 42)} ${-(40 - 42)} 800 400`);
  });

  it("follows the image as the page scrolls under the host", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-surface-scroll.png", 400, 200);
    const { host } = setup({
      config: { backdrop: { image: "/stage-surface-scroll.png", anchor: { current: section } } },
    });
    const version = shown().sourceVersion;
    place(host, { ...HOST, top: 10 });
    window.dispatchEvent(new Event("scroll"));
    expect(glassTicker.size).toBe(1);
    frame();
    expect(paint(1, 1)[2]).toBe(`drawImage stage-surface-scroll.png ${-(200 - PAD)} ${-(10 - PAD)} 800 400`);
    expect(shown().sourceVersion).not.toBe(version);
    expect(glassTicker.size).toBe(0);

    // A resize moves it too.
    place(host, { ...HOST, left: 100, top: 10 });
    window.dispatchEvent(new Event("resize"));
    expect(glassTicker.size).toBe(1);
    frame();
    expect(paint(1, 1)[2]).toBe(`drawImage stage-surface-scroll.png ${-(100 - PAD)} ${-(10 - PAD)} 800 400`);
  });

  it("hears a scroll of anything on the page", () => {
    const section = document.createElement("section");
    document.body.append(section);
    decoded("/stage-surface-inner.png", 400, 200);
    setup({ config: { backdrop: { image: "/stage-surface-inner.png", anchor: { current: section } } } });
    // A scroll does not bubble: it is heard on its way down.
    section.dispatchEvent(new Event("scroll"));
    expect(glassTicker.size).toBe(1);
    settle();
  });

  it("places the image every frame of a press, where the host is by then", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-surface-frames.png", 400, 200);
    const { stage, host } = setup({
      config: { backdrop: { image: "/stage-surface-frames.png", anchor: { current: section } } },
    });
    stage.press();
    frame(3);
    place(host, { ...HOST, top: 25 });
    frame();
    expect(paint(1, 1)[2]).toBe(`drawImage stage-surface-frames.png ${-(200 - PAD)} ${-(25 - PAD)} 800 400`);
    expect(String(shown().sourceVersion)).toContain(`,${-(25 - PAD)},800,400`);
    settle();
  });

  it("does not wake for a scroll or a resize with a plain colour behind it", () => {
    setup();
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("listens to scrolls and resizes without holding them up", () => {
    const add = vi.spyOn(window, "addEventListener");
    setup();
    const heard = add.mock.calls.filter(([type]) => type === "scroll" || type === "resize");
    expect(heard.map(([type, , options]) => [type, options])).toEqual([
      ["scroll", { capture: true, passive: true }],
      ["resize", { passive: true }],
    ]);
  });

  it("wakes when an image it was waiting for arrives", () => {
    const { stage } = setup({ config: { backdrop: { image: "/stage-surface-late.png" } } });
    expect(glassTicker.size).toBe(0);
    getBackdropImage("/stage-surface-late.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(1);
    settle();

    // It stops waiting for an image it no longer shows, and for any once it is destroyed.
    stage.configure({ ...CONFIG, backdrop: { image: "/stage-surface-later.png" } });
    settle();
    getBackdropImage("/stage-surface-late.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
    stage.destroy();
    getBackdropImage("/stage-surface-later.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
  });

  it("stops waiting for an image that has not arrived when it is given another", () => {
    const { stage } = setup({ config: { backdrop: { image: "/stage-surface-never.png" } } });
    stage.configure({ ...CONFIG, backdrop: { image: "/stage-surface-instead.png" } });
    settle();
    getBackdropImage("/stage-surface-never.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
    getBackdropImage("/stage-surface-instead.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(1);
    settle();

    // And for any, when it is given none.
    stage.configure({ ...CONFIG, backdrop: { image: "/stage-surface-nor-this.png" } });
    stage.configure(CONFIG);
    settle();
    getBackdropImage("/stage-surface-nor-this.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
  });

  it("draws the image once it has arrived", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    setup({ config: { backdrop: { image: "/stage-surface-arrives.png", anchor: { current: section } } } });
    expect(paint(1, 1)).toHaveLength(2);
    decoded("/stage-surface-arrives.png", 400, 200).dispatchEvent(new Event("load"));
    frame();
    expect(paint(1, 1)[2]).toBe(`drawImage stage-surface-arrives.png ${-(200 - PAD)} ${-(40 - PAD)} 800 400`);
  });
});

describe("a page drawn by the component", () => {
  const scene = (dim: string | null = null, version = "v1") => ({
    draw: vi.fn<GlassCanvasSource>(({ ctx }) => ctx.strokeRect(1, 2, 3, 4)),
    version,
    dim,
  });

  beforeEach(() => {
    window.innerWidth = 1280;
    window.innerHeight = 720;
  });

  it("is drawn in viewport px, over the colour behind the host", () => {
    const page = scene();
    setup({ config: { scene: page } });
    const { calls, ctx } = recorder();
    const input = {
      ctx,
      metrics: { sourceWidth: 310, sourceHeight: 234, pixelRatio: 2, lensX: 5 },
      extra: "kept",
    } as unknown as Parameters<GlassCanvasSource>[0];
    (node().options.drawSource as GlassCanvasSource)(input);
    expect(calls).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 310 234",
      "save",
      // The canvas starts `pad` px up and left of the host, which is at 200, 40 in the viewport.
      `translate ${PAD - 200} ${PAD - 40}`,
      "strokeRect 1 2 3 4",
      "restore",
    ]);
    expect(page.draw).toHaveBeenCalledTimes(1);
    // What it is given is the node's input, with the viewport for the size to draw.
    expect(page.draw.mock.calls[0]![0]).toEqual({
      ctx,
      metrics: { sourceWidth: 1280, sourceHeight: 720, pixelRatio: 2, lensX: 5 },
      extra: "kept",
    });
    expect(page.draw.mock.calls[0]![0].ctx).toBe(ctx);
    // The node's own input is left as it was.
    expect(input.metrics.sourceWidth).toBe(310);
  });

  it("has the dim laid over it, across the viewport", () => {
    setup({ config: { scene: scene("rgba(0, 0, 0, 0.3)") } });
    expect(paint(310, 234)).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 310 234",
      "save",
      `translate ${PAD - 200} ${PAD - 40}`,
      "strokeRect 1 2 3 4",
      "fillStyle rgba(0, 0, 0, 0.3)",
      "fillRect 0 0 1280 720",
      "restore",
    ]);
    setup({ config: { scene: scene("") } });
    expect(paint(310, 234)).not.toContain("fillRect 0 0 1280 720");
  });

  it("is not drawn until the node asks", () => {
    const page = scene();
    const { stage } = setup({ config: { scene: page } });
    stage.wake();
    frame();
    expect(page.draw).not.toHaveBeenCalled();
  });

  it("is placed by the pad it is drawn with", () => {
    setup({ config: { scene: scene(), presses: false, reach: 10 } });
    expect(paint(1, 1)[3]).toBe(`translate ${42 - 200} ${42 - 40}`);
  });

  it("is placed where the host is laid out, to the px: about the centre of a scaled host", () => {
    setup({
      config: { scene: scene() },
      rect: { left: 150.4, top: 29.6, width: 240, height: 88 },
      size: { width: 120, height: 44 },
    });
    // 150.4 + 120 - 60, and 29.6 + 44 - 22, rounded.
    expect(paint(1, 1)[3]).toBe(`translate ${PAD - 210} ${PAD - 52}`);
    expect(shown().sourceVersion).toBe(`#ffffff|v1||210,52|1280x720|120x44|${PAD}`);

    // To the nearest px, either way.
    setup({
      config: { scene: scene() },
      rect: { left: 150.6, top: 29.4, width: 240, height: 88 },
      size: { width: 120, height: 44 },
    });
    expect(paint(1, 1)[3]).toBe(`translate ${PAD - 211} ${PAD - 51}`);
    expect(shown().sourceVersion).toBe(`#ffffff|v1||211,51|1280x720|120x44|${PAD}`);
  });

  it("is drawn over the colour behind the host, whatever that is", () => {
    setup({
      config: { scene: scene() },
      prepare: (_host, parent) => {
        parent.style.backgroundColor = "rgb(21, 23, 28)";
      },
    });
    expect(paint(310, 234).slice(0, 2)).toEqual(["fillStyle rgb(21, 23, 28)", "fillRect 0 0 310 234"]);
    expect(shown().sourceVersion).toBe(`rgb(21, 23, 28)|v1||200,40|1280x720|120x44|${PAD}`);
  });

  it("is a new scene when its version, its dim, the host's place or the viewport changes", () => {
    const { stage, host } = setup({ config: { scene: scene("rgba(0, 0, 0, 0.3)", "v7") } });
    expect(shown().sourceVersion).toBe(`#ffffff|v7|rgba(0, 0, 0, 0.3)|200,40|1280x720|120x44|${PAD}`);

    stage.configure({ ...CONFIG, scene: scene(null, "v8") });
    expect(shown().sourceVersion).toBe(`#ffffff|v8||200,40|1280x720|120x44|${PAD}`);

    place(host, { ...HOST, left: 210, top: 45 });
    window.innerWidth = 800;
    window.innerHeight = 600;
    stage.configure({ ...CONFIG, scene: scene(null, "v8") });
    expect(shown().sourceVersion).toBe(`#ffffff|v8||210,45|800x600|120x44|${PAD}`);
    expect(paint(1, 1)[3]).toBe(`translate ${PAD - 210} ${PAD - 45}`);
    settle();
  });

  it("follows the page as it scrolls or is resized under the host", () => {
    const page = scene();
    const { host } = setup({ config: { scene: page } });
    place(host, { ...HOST, top: 10 });
    window.dispatchEvent(new Event("scroll"));
    expect(glassTicker.size).toBe(1);
    // Read in the frame, not in the event.
    expect(paint(1, 1)[3]).toBe(`translate ${PAD - 200} ${PAD - 40}`);
    frame();
    expect(paint(1, 1)[3]).toBe(`translate ${PAD - 200} ${PAD - 10}`);
    expect(shown().sourceVersion).toBe(`#ffffff|v1||200,10|1280x720|120x44|${PAD}`);
    expect(glassTicker.size).toBe(0);

    window.innerWidth = 900;
    window.dispatchEvent(new Event("resize"));
    expect(glassTicker.size).toBe(1);
    frame();
    expect(shown().sourceVersion).toBe(`#ffffff|v1||200,10|900x720|120x44|${PAD}`);
    const { calls, ctx } = recorder();
    (node().options.drawSource as GlassCanvasSource)({
      ctx,
      metrics: { sourceWidth: 1, sourceHeight: 1 },
    } as Parameters<GlassCanvasSource>[0]);
    expect(calls).toContain("strokeRect 1 2 3 4");
    expect(last(page.draw.mock.calls)[0].metrics.sourceWidth).toBe(900);
  });

  it("follows a scroll in the middle of a run of frames", () => {
    const { stage, host } = setup({ config: { scene: scene() } });
    stage.press();
    frame(3);
    place(host, { ...HOST, top: 10 });
    frame();
    // Nothing said the page moved.
    expect(shown().sourceVersion).toBe(`#ffffff|v1||200,40|1280x720|120x44|${PAD}`);
    window.dispatchEvent(new Event("scroll"));
    frame();
    expect(shown().sourceVersion).toBe(`#ffffff|v1||200,10|1280x720|120x44|${PAD}`);
    settle();
  });

  it("draws its own images: one declared behind the surface is left out", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-surface-scene.png", 400, 200);
    setup({
      config: {
        scene: scene(),
        backdrop: { image: "/stage-surface-scene.png", anchor: { current: section } },
      },
    });
    expect(paint(310, 234).some((call) => call.startsWith("drawImage"))).toBe(false);
    expect(shown().sourceVersion).toBe(`#ffffff|v1||200,40|1280x720|120x44|${PAD}`);
  });

  it("does not wait for an image behind the surface", () => {
    setup({ config: { scene: scene(), backdrop: { image: "/stage-surface-scene-late.png" } } });
    getBackdropImage("/stage-surface-scene-late.png").dispatchEvent(new Event("load"));
    expect(glassTicker.size).toBe(0);
  });

  it("gives way to the colour and the image again once there is no scene", () => {
    const section = document.createElement("section");
    place(section, { left: 0, top: 0, width: 800, height: 400 });
    decoded("/stage-surface-back.png", 400, 200);
    const backdrop = { image: "/stage-surface-back.png", anchor: { current: section } };
    const { stage } = setup({ config: { scene: scene(), backdrop } });
    stage.configure({ ...CONFIG, backdrop });
    // The image is placed in the frame.
    frame();
    expect(paint(1, 1)).toEqual([
      "fillStyle #ffffff",
      "fillRect 0 0 1 1",
      `drawImage stage-surface-back.png ${-(200 - PAD)} ${-(40 - PAD)} 800 400`,
    ]);
    settle();
  });
});

describe("resizing", () => {
  function observing() {
    const observed: Element[] = [];
    const state = { report: () => undefined as void, disconnected: 0 };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          state.report = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          state.disconnected += 1;
        }
      },
    );
    return { observed, state };
  }

  it("measures the host in the next frame when the browser reports a change", () => {
    const { observed, state } = observing();
    const { stage, host } = setup();
    expect(observed).toEqual([host]);

    box(host, { ...HOST, width: 300, height: 200 });
    state.report();
    // Read and drawn in the next frame.
    expect(shows()).toHaveLength(1);
    expect(glassTicker.size).toBe(1);
    frame();
    expect(shows()).toHaveLength(2);
    expect(shown().sourceWidth).toBe(300 + PAD * 2);
    expect(shown().sourceHeight).toBe(200 + PAD * 2);
    expect(shown().sourceVersion).toBe(`#ffffff||300x200|${PAD}`);
    expect(shown().surface!.look).toEqual(glassSurfaceLook({ width: 300, height: 200 }));
    expect(last(machineCalls("size"))).toEqual(["size", 300, 200]);
    expect(glassTicker.size).toBe(0);

    stage.destroy();
    expect(state.disconnected).toBe(1);
  });

  // DISCREPANCY: surfaceGlass.ts:464-474 (the loop) with :435-436 (draw). A frame steps the press
  // (`frame = machine.advance(dt)`, with the size the machine had) BEFORE it measures the host
  // (`read`: `measure()` tells the machine the new size), and `draw` takes the body from that
  // frame. So the frame that follows a change of size draws the body at the OLD size, in a scene
  // of the new one, and, nothing moving, the loop goes to sleep: the glass keeps the old size
  // until something else wakes it. A button whose label grows from "Save" to "Saving changes"
  // keeps a glass the width of "Save" until it is next pressed.
  it("draws the body at the host's new size when the browser reports a change", () => {
    const { state } = observing();
    const { host } = setup();
    box(host, { ...HOST, width: 300, height: 200 });
    state.report();
    frame();
    expect(glassTicker.size).toBe(0);
    expect(shown().lens).toEqual({ width: 300, height: 200, radius: 12 });
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 300, height: 200 });
  });

  // DISCREPANCY: the same, where nothing reports the change (surfaceGlass.ts:464-474).
  it("draws the body at the host's new size on the first frame after a rest", () => {
    const { stage, host } = setup();
    box(host, { ...HOST, width: 300, height: 200 });
    stage.wake();
    frame();
    expect(glassTicker.size).toBe(0);
    expect(shown().lens).toEqual({ width: 300, height: 200, radius: 12 });
  });

  it("has the body at the new size once another frame has run", () => {
    const { state } = observing();
    const { stage, host } = setup();
    box(host, { ...HOST, width: 300, height: 200 });
    state.report();
    frame();
    stage.wake();
    frame();
    expect(shown().lens).toEqual({ width: 300, height: 200, radius: 12 });
    expect(placed(node().element)).toEqual({ left: 0, top: 0, width: 300, height: 200 });
  });

  it("measures again in the middle of a run of frames, when the browser reports a change", () => {
    const { state } = observing();
    const { stage, host } = setup();
    stage.press();
    // The first frame of a run measures.
    frame(3);
    expect(machineCalls("size")).toHaveLength(2);
    box(host, { ...HOST, width: 300, height: 200 });
    frame();
    // Nothing said the host changed: a frame of a run does not measure.
    expect(shown().sourceWidth).toBe(120 + PAD * 2);
    expect(machineCalls("size")).toHaveLength(2);

    state.report();
    frame();
    expect(shown().sourceWidth).toBe(300 + PAD * 2);
    expect(machineCalls("size")).toHaveLength(3);

    // Once: the frames after it do not measure either.
    box(host, { ...HOST, width: 500, height: 200 });
    frame(3);
    expect(shown().sourceWidth).toBe(300 + PAD * 2);
    expect(machineCalls("size")).toHaveLength(3);
    // By now the press has the body at the size that was measured.
    expect(shown().lens!.width).toBeGreaterThan(300);
    settle();
  });

  it("measures on the first frame after a rest, where nothing reports a change", () => {
    const { stage, host } = setup();
    box(host, { ...HOST, width: 300, height: 200 });
    stage.wake();
    frame();
    expect(shown().sourceWidth).toBe(300 + PAD * 2);
    expect(shown().sourceVersion).toBe(`#ffffff||300x200|${PAD}`);
    expect(last(machineCalls("size"))).toEqual(["size", 300, 200]);
  });

  it("works where there is no ResizeObserver", () => {
    expect(typeof ResizeObserver).toBe("undefined");
    const { stage } = setup();
    expect(shown().lens).toEqual({ width: 120, height: 44, radius: 12 });
    expect(() => stage.destroy()).not.toThrow();
  });
});

describe("wake and destroy", () => {
  it("runs one frame and sleeps when nothing is going on", () => {
    const { stage } = setup();
    stage.wake();
    expect(glassTicker.size).toBe(1);
    frame();
    expect(shows()).toHaveLength(2);
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("stops in the middle of a press, and takes the glass with it", () => {
    const { stage, host } = setup();
    stage.press();
    frame(5);
    const drawn = shows().length;
    stage.destroy();
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
    expect(node().destroyed).toBe(true);
    expect(host.querySelector(".lgds-surface-glass")).toBeNull();
    frame(3);
    expect(shows()).toHaveLength(drawn);
  });

  it("stops listening to the page", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const page = { draw: () => undefined, version: "v1", dim: null };
    const { stage, host } = setup({ config: { scene: page } });
    const listener = (type: string) => add.mock.calls.find((call) => call[0] === type)![1];
    stage.destroy();
    expect(remove.mock.calls.filter(([type]) => type === "scroll" || type === "resize")).toEqual([
      ["scroll", listener("scroll"), { capture: true }],
      ["resize", listener("resize")],
    ]);

    // And so a page that moves afterwards wakes nothing.
    window.dispatchEvent(new Event("scroll"));
    host.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(glassTicker.size).toBe(0);
    expect(frames.size).toBe(0);
  });
});
