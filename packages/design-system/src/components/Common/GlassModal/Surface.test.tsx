import { act, createRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  glassTicker,
  type GlassCanvasSource,
  type GlassDialogFrame,
  type GlassDialogMotion,
} from "liquid-glass";
import type { GlassNodeProps } from "liquid-glass/react";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassModal, { DEFAULT_MODAL_GLASS_SETTINGS } from "./index";
import { MODAL_SCRIM_COLOR, glassNodeClassName, glassSurfaceClassName } from "./styles";
import type { GlassModalProps } from "./types";
import {
  surfaceGlassClassName,
  type SurfaceBody,
  type SurfaceStage,
  type SurfaceStageConfig,
  type SurfaceStageElements,
} from "../../../lib/surfaceGlass";
import { resetReducedMotionForTests } from "../../../lib/thumbLens";

/**
 * The modal in its glass look, through its public entry.
 *
 * Most of it runs against a stage that writes down what it is told: the
 * test then turns the stage's frames itself, by calling the `motion` hooks
 * the modal gave it. The dialog's motion is the library's real one, behind
 * a wrapper that notes how it is aimed and can be told what to answer (for
 * the edges of what the modal writes). The last blocks run on the real
 * stage, in jsdom: no layout, no canvas, no WebGL, so the glass node shows
 * its stand-in. The classic look's glass node is a mark of where it is, with
 * its props noted.
 */

interface StageRecord {
  elements: SurfaceStageElements;
  initial: SurfaceStageConfig;
  configs: SurfaceStageConfig[];
  /** Everything the modal called, in order. */
  calls: string[];
  destroyed: boolean;
}

interface MotionRecord {
  aims: Array<[boolean, boolean | undefined]>;
  advances: number[];
  frames: Array<[number, number, number]>;
  real: GlassDialogMotion;
}

const lab = vi.hoisted(() => ({
  /** False: the real stage. */
  fakeStage: true,
  stages: [] as StageRecord[],
  motions: [] as MotionRecord[],
  /** What the motions answer in place of the real one's answers. */
  script: null as null | { view: GlassDialogFrame; moving: boolean },
  /** The props of every render of the classic look's glass node. */
  nodes: [] as GlassNodeProps[],
  /** What was made, in order: a "stage", an "observer" of some element's size. */
  made: [] as string[],
}));

vi.mock("liquid-glass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass")>();
  return {
    ...actual,
    createGlassDialogMotion: (): GlassDialogMotion => {
      const real = actual.createGlassDialogMotion();
      const record: MotionRecord = { aims: [], advances: [], frames: [], real };
      lab.motions.push(record);
      return {
        get opening() {
          return real.opening;
        },
        aim(opening, instant) {
          record.aims.push([opening, instant]);
          real.aim(opening, instant);
        },
        advance(dt) {
          record.advances.push(dt);
          const moving = real.advance(dt);
          return lab.script ? lab.script.moving : moving;
        },
        frame(width, height, radius) {
          record.frames.push([width, height, radius]);
          return lab.script ? lab.script.view : real.frame(width, height, radius);
        },
      };
    },
  };
});

vi.mock("liquid-glass/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass/react")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    // The classic look's node, as a mark of where it is and what it was given: jsdom cannot
    // make the displacement map's image the real one starts with.
    GlassNode: (props: GlassNodeProps) => {
      lab.nodes.push(props);
      return createElement("span", { className: props.className });
    },
  };
});

vi.mock("../../../lib/surfaceGlass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/surfaceGlass")>();
  return {
    ...actual,
    createSurfaceStage: (elements: SurfaceStageElements, config: SurfaceStageConfig): SurfaceStage => {
      if (!lab.fakeStage) return actual.createSurfaceStage(elements, config);
      const record: StageRecord = { elements, initial: config, configs: [], calls: [], destroyed: false };
      lab.stages.push(record);
      lab.made.push("stage");
      return {
        pressed: false,
        configure(next) {
          record.configs.push(next);
          record.calls.push("configure");
        },
        press() {
          record.calls.push("press");
        },
        move() {
          record.calls.push("move");
        },
        release() {
          record.calls.push("release");
        },
        wake() {
          record.calls.push("wake");
        },
        look() {
          record.calls.push("look");
          return null;
        },
        destroy() {
          record.calls.push("destroy");
          record.destroyed = true;
        },
      };
    },
  };
});

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

const PORTAL_ID = "__LGDS_GLASS_MODAL_PORTAL__";
/** Where the modal is on the page: jsdom lays nothing out. A size of 0: not measured. */
let rect: { left: number; top: number; width: number; height: number };
/** The modal's box at rest, as the stage hands it to `shape`. */
const RESTING: SurfaceBody = { x: 0, y: 0, width: 380, height: 240 };

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let errors: unknown[][];
let images: HTMLImageElement[];

function flushFrames(count = 1, ms = 16): void {
  act(() => {
    for (let i = 0; i < count; i += 1) {
      clock += ms;
      const pending = Array.from(frames.values());
      frames.clear();
      for (const callback of pending) callback(clock);
    }
  });
}

/** Runs frames until nothing asks for another. */
function settle(limit = 1200): void {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    flushFrames();
    ran += 1;
  }
  expect(frames.size, "the modal never came to rest").toBe(0);
}

/** Time passing for the modal's timers (its focus, its exit). */
function wait(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function reduceMotion(): void {
  resetReducedMotionForTests();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

function keydown(target: EventTarget, key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** A canvas context that notes what is filled. */
function fakeContext() {
  const fills: Array<[string, number, number, number, number]> = [];
  const ctx = {
    fillStyle: "",
    fillRect(x: number, y: number, width: number, height: number) {
      fills.push([ctx.fillStyle, x, y, width, height]);
    },
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    rect: () => undefined,
    clip: () => undefined,
    drawImage: () => undefined,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

function draw(source: GlassCanvasSource, width: number, height: number) {
  const { ctx, fills } = fakeContext();
  source({ ctx, metrics: { sourceWidth: width, sourceHeight: height } } as Parameters<GlassCanvasSource>[0]);
  return fills;
}

describe("GlassModal, glass look", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    lab.fakeStage = true;
    lab.stages = [];
    lab.motions = [];
    lab.script = null;
    lab.nodes = [];
    lab.made = [];
    rect = { left: 200, top: 100, width: 380, height: 240 };
    frames = new Map();
    frameId = 0;
    clock = 5000;
    errors = [];
    images = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          lab.made.push("observer");
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frameId += 1;
      frames.set(frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
    const RealImage = Image;
    vi.stubGlobal("Image", function () {
      const image = new RealImage();
      images.push(image);
      return image;
    });
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          ...rect,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          x: rect.left,
          y: rect.top,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => rect.width);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => rect.height);
    resetReducedMotionForTests();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    mounted = true;
  });

  afterEach(() => {
    unmount();
    expect(glassTicker.size, "the modal left something in the frame loop").toBe(0);
    expect(errors, "something was logged as an error").toEqual([]);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetReducedMotionForTests();
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
  });

  function show(ui: ReactElement): void {
    act(() => root.render(ui));
  }
  function render(props: Partial<GlassModalProps> = {}): void {
    show(
      <GlassModal header="Settings" isVisible {...props}>
        <p>Body</p>
      </GlassModal>,
    );
  }
  /** Shown after it was mounted hidden, the way an app opens it: the dialog is measured then. */
  function open(props: Partial<GlassModalProps> = {}): void {
    render({ ...props, isVisible: false });
    render(props);
  }
  function unmount(): void {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
  }

  const portal = (id = PORTAL_ID) => document.getElementById(id);
  const modal = () => portal()?.firstElementChild as HTMLElement | null;
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const backdrop = () => modal()!.firstElementChild as HTMLButtonElement;
  const content = () => dialog()!.lastElementChild as HTMLElement;
  const closeButton = () => dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close modal"]');
  const classicNode = () => document.querySelector(`.${glassNodeClassName}`);

  const stage = () => last(lab.stages);
  const motion = () => last(lab.motions);
  /** The config the stage has now. */
  const config = () => (stage().configs.length > 0 ? last(stage().configs) : stage().initial);
  const step = (dt = 1 / 60) => stage().elements.motion!.step(dt);
  const shape = (resting: SurfaceBody = RESTING, radius = 22) =>
    stage().elements.motion!.shape(resting, radius);
  /** The styles the frames write. */
  const written = () => ({
    scrim: backdrop().style.opacity,
    transform: content().style.transform,
    opacity: content().style.opacity,
    filter: content().style.filter,
  });
  /** A view of the motion, where only what a test is about is not at rest. */
  function script(
    over: Partial<Omit<GlassDialogFrame, "content">> & { content?: Partial<GlassDialogFrame["content"]> },
  ): GlassDialogFrame {
    const { content: inside, ...rest } = over;
    const view: GlassDialogFrame = {
      body: { x: 10, y: 20, width: 360, height: 200 },
      radius: 20,
      alpha: 0.5,
      scrim: 0.5,
      still: false,
      ...rest,
      content: { y: 4, scale: 0.9, blur: 0, ...inside },
    };
    lab.script = { view, moving: true };
    return view;
  }

  describe("which look", () => {
    it("is the glass by default: one stage on the dialog, moved by the modal's own motion", () => {
      render();
      expect(modal()!.getAttribute("data-look")).toBe("glass");
      expect(lab.stages).toHaveLength(1);
      expect(stage().elements.host).toBe(dialog());
      expect(stage().elements.face).toBeUndefined();
      expect(stage().elements.motion).toBeDefined();
      expect(stage().initial.look).toBeUndefined();
      expect(lab.motions).toHaveLength(1);
    });

    it("draws its glass on the stage, in place of the glass node of the classic look", () => {
      open();
      expect(lab.nodes).toEqual([]);
      expect(classicNode()).toBeNull();
      // The layer it was in is still there, empty.
      expect(dialog()!.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
      expect(dialog()!.firstElementChild!.childElementCount).toBe(0);
    });

    it.each([["glass" as const], [{ frost: 3 }], [{}]])(
      "is the glass for surfaceLook=%j, which the stage is given",
      (surfaceLook) => {
        render({ surfaceLook });
        expect(modal()!.getAttribute("data-look")).toBe("glass");
        expect(lab.stages).toHaveLength(1);
        expect(stage().initial.look).toBe(surfaceLook);
        expect(lab.nodes).toEqual([]);
      },
    );

    it("does not pass surfaceLook on to the DOM", () => {
      render({ surfaceLook: { frost: 3 } });
      expect(document.body.innerHTML.toLowerCase()).not.toContain("surfacelook");
      expect(document.body.innerHTML).not.toContain("[object Object]");
    });

    it("puts the stylesheet of the glass's element in the page", () => {
      render();
      const style = document.head.querySelector('style[data-lgds-global="lgds-surface-glass"]');
      expect(style?.textContent).toContain(`.${surfaceGlassClassName}.lg-glass-node`);
      expect(document.head.querySelector('style[data-lgds-global="lgds-modal"]')).not.toBeNull();
    });

    it("has no CSS animation of its own: the frames move it, from nothing", () => {
      render();
      expect(getComputedStyle(modal()!).animation).toBe("none");
      expect(getComputedStyle(modal()!).visibility).toBe("visible");
      // Nothing of the scrim or of the content until a frame says how much.
      expect(getComputedStyle(backdrop()).opacity).toBe("0");
      expect(getComputedStyle(content()).opacity).toBe("0");
      expect(getComputedStyle(dialog()!).overflow).toBe("visible");
    });

    it("carries the rules of the glass look: nothing of the classic look's coming and going", () => {
      render();
      // jsdom's cascade knows no media queries and does not weigh selectors: read the rules themselves.
      const rules = Array.from(document.styleSheets).flatMap(
        (sheet) => Array.from(sheet.cssRules) as CSSStyleRule[],
      );
      const rule = (element: Element, selector: (name: string) => string) =>
        rules.find((candidate) =>
          element.className.split(" ").some((name) => candidate.selectorText === selector(name)),
        )!.style;
      const whole = rule(modal()!, (name) => `.${name}[data-look="glass"]`);
      expect([whole.animation, whole.opacity, whole.visibility]).toEqual(["none", "1", "visible"]);
      expect(rule(backdrop(), (name) => `[data-look="glass"]>.${name}`).opacity).toBe("0");
      const surface = rule(dialog()!, (name) => `[data-look="glass"] .${name}`);
      expect([surface.overflow, surface.animation]).toEqual(["visible", "none"]);
      const inside = rule(content(), (name) => `[data-look="glass"] .${name}`);
      expect([inside.getPropertyValue("border-radius"), inside.animation, inside.opacity]).toEqual([
        "inherit",
        "none",
        "0",
      ]);
    });
  });

  describe("the classic look, as it was", () => {
    it("has no mark of the glass look, no stage and no motion", () => {
      render({ surfaceLook: "classic" });
      expect(modal()!.hasAttribute("data-look")).toBe(false);
      expect(lab.stages).toEqual([]);
      expect(lab.motions).toEqual([]);
      expect(dialog()).not.toBeNull();
      expect(backdrop().style.opacity).toBe("");
      expect(content().style.opacity).toBe("");
      expect(getComputedStyle(content()).opacity).not.toBe("0");
    });

    it("renders its glass node, over the measured dialog", () => {
      const glassDrawSource: GlassCanvasSource = () => undefined;
      open({ surfaceLook: "classic", glassDrawSource, renderer: "canvas", glassLens: { depth: 30 } });
      expect(classicNode()).not.toBeNull();
      expect(dialog()!.firstElementChild!.contains(classicNode())).toBe(true);
      expect(last(lab.nodes)).toMatchObject({
        className: glassNodeClassName,
        drawSource: glassDrawSource,
        engineMode: "auto",
        lens: { ...DEFAULT_MODAL_GLASS_SETTINGS.lens, width: 380, height: 240, depth: 30 },
        lensX: 200,
        lensY: 100,
        renderer: "canvas",
        sourceWidth: window.innerWidth,
        sourceHeight: window.innerHeight,
        surfaceBlur: 0,
        surfaceClassName: glassSurfaceClassName,
        surfaceTone: "clear",
        tint: "clear",
      });
    });

    it("has no glass node before the dialog is measured", () => {
      rect = { left: 0, top: 0, width: 0, height: 0 };
      open({ surfaceLook: "classic" });
      expect(dialog()).not.toBeNull();
      expect(lab.nodes).toEqual([]);
      expect(classicNode()).toBeNull();
    });

    it("closes and leaves as it did", () => {
      const onClose = vi.fn();
      render({ surfaceLook: "classic", onClose });
      keydown(window, "Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      render({ surfaceLook: "classic", onClose, isVisible: false });
      expect(dialog()).not.toBeNull();
      wait(220);
      expect(dialog()).toBeNull();
      expect(lab.stages).toEqual([]);
    });
  });

  describe("changing look", () => {
    it("swaps the stage for the glass node, and back", () => {
      open({ surfaceLook: "classic" });
      expect(classicNode()).not.toBeNull();

      render();
      expect(modal()!.getAttribute("data-look")).toBe("glass");
      expect(classicNode()).toBeNull();
      expect(lab.stages).toHaveLength(1);
      expect(stage().destroyed).toBe(false);
      expect(motion().aims).toEqual([[true, false]]);

      render({ surfaceLook: "classic" });
      expect(modal()!.hasAttribute("data-look")).toBe(false);
      expect(stage().destroyed).toBe(true);
      expect(last(stage().calls)).toBe("destroy");
      expect(classicNode()).not.toBeNull();

      render({ surfaceLook: { frost: 2 } });
      expect(lab.stages).toHaveLength(2);
      expect(stage().destroyed).toBe(false);
      expect(stage().initial.look).toEqual({ frost: 2 });
      expect(lab.motions).toHaveLength(2);
    });

    // DISCREPANCY: GlassModal/index.tsx, the cleanup of the stage's layout effect (`return () => {
    // stageRef.current = null; dialogMotionRef.current = null; stage.destroy(); }`) leaves the
    // styles its frames wrote on the backdrop and on the content (the dropdown's cleanup takes
    // its own back). A modal whose look becomes "classic" before it has finished opening keeps
    // the last frame's inline styles for as long as it is open: switched right after it mounts,
    // the classic modal has no scrim (the backdrop stays at `opacity: 0`) and its content stays
    // 8 px low at 0.88 of its size (and at `opacity: 0` where the CSS animation does not run).
    it("takes back what its frames wrote when the look becomes the classic one", () => {
      render();
      // The first frame of the way in.
      shape();
      expect(written()).toEqual({
        scrim: "0",
        transform: "translate3d(0, 8.00px, 0) scale(0.8800)",
        opacity: "0",
        filter: "",
      });
      render({ surfaceLook: "classic" });
      expect(stage().destroyed).toBe(true);
      expect(written()).toEqual({ scrim: "", transform: "", opacity: "", filter: "" });
    });
  });

  describe("what the stage is told", () => {
    it("is a floating panel of regular glass that does not press, looking through the page under the scrim", () => {
      render();
      expect(config()).toEqual({
        look: undefined,
        material: "regular",
        floating: true,
        color: null,
        colorAmount: 1,
        radius: 22,
        optics: undefined,
        surfaceBlur: undefined,
        tint: undefined,
        standInTint: "clear",
        standInClassName: glassSurfaceClassName,
        backdrop: undefined,
        renderer: "auto",
        reach: 16,
        scene: { draw: expect.any(Function), version: "0", dim: MODAL_SCRIM_COLOR },
        presses: false,
        enabled: false,
        held: false,
      });
      expect(MODAL_SCRIM_COLOR).toBe("rgba(15, 23, 42, 0.28)");
    });

    it("takes its corner radius from the modal's lens", () => {
      render({ glassSettings: { lens: { radius: 30 } } });
      expect(config().radius).toBe(30);
      render({ glassSettings: { lens: { radius: 30 } }, glassLens: { radius: 12 } });
      expect(config().radius).toBe(12);
      expect(dialog()!.style.getPropertyValue("--lgds-modal-radius")).toBe("12px");
    });

    it.each([
      [{}, undefined],
      [{ glassSettings: { tint: "smoke" as const } }, undefined],
      [{ glassSettings: { lens: { scaleX: 10, depth: 5 } } }, { scaleX: 10, depth: 5 }],
      [{ glassLens: { scaleX: 20 } }, { scaleX: 20 }],
      [{ glassLens: {} }, {}],
      [
        { glassSettings: { lens: { scaleX: 10, depth: 5 } }, glassLens: { scaleX: 20, chroma: 0.3 } },
        { scaleX: 20, depth: 5, chroma: 0.3 },
      ],
    ])("lays only the lens the caller gives over the look: %j", (props, optics) => {
      render(props);
      expect(config().optics).toEqual(optics);
    });

    it.each([
      [{}, undefined],
      [{ glassSurfaceBlur: 6 }, 6],
      [{ glassSettings: { surfaceBlur: 4 } }, 4],
      [{ glassSurfaceBlur: 0, glassSettings: { surfaceBlur: 4 } }, 0],
      [{ glassSurfaceBlur: "8px", glassSettings: { surfaceBlur: 4 } }, "8px"],
    ])("takes the caller's blur, the prop over the settings: %j", (props, surfaceBlur) => {
      render(props);
      expect(config().surfaceBlur).toBe(surfaceBlur);
    });

    it.each([
      [{}, undefined, "clear"],
      [{ glassTint: "smoke" as const }, "smoke", "smoke"],
      [{ glassSettings: { tint: "frost" as const } }, "frost", "frost"],
      [{ glassTint: "smoke" as const, glassSettings: { tint: "frost" as const } }, "smoke", "smoke"],
    ])(
      "lays a tint over the glass only when one is given, and tints the stand-in anyway: %j",
      (props, tint, standIn) => {
        render(props);
        expect(config().tint).toBe(tint);
        expect(config().standInTint).toBe(standIn);
      },
    );

    it.each([
      [undefined, "auto"],
      ["auto" as const, "auto"],
      ["canvas" as const, "canvas"],
      ["webgl" as const, "webgl"],
      // The DOM-clone path cannot draw a body of glass.
      ["svg" as const, "auto"],
    ])("draws with renderer=%j as %j", (renderer, expected) => {
      render({ renderer });
      expect(config().renderer).toBe(expected);
    });

    it("looks through the caller's drawing of the page when there is one", () => {
      const glassDrawSource: GlassCanvasSource = () => undefined;
      render({ glassDrawSource });
      expect(config().scene).toEqual({ draw: glassDrawSource, version: "0", dim: MODAL_SCRIM_COLOR });
      expect(config().scene!.draw).toBe(glassDrawSource);
    });

    it("looks through the backgrounds of the page otherwise", () => {
      const page = document.createElement("div");
      page.setAttribute("data-lgds-glass-source", "");
      page.style.backgroundColor = "rgb(10, 20, 30)";
      document.body.append(page);
      render();
      const fills = draw(config().scene!.draw, 800, 600);
      // The whole viewport first, then each background where its element is.
      expect(fills[0].slice(1)).toEqual([0, 0, 800, 600]);
      expect(fills).toContainEqual(["rgb(10, 20, 30)", 200, 100, 380, 240]);
    });

    it("is told again only when something it is told changes", () => {
      const glassDrawSource: GlassCanvasSource = () => undefined;
      const props = (): Partial<GlassModalProps> => ({
        glassDrawSource,
        glassLens: { scaleX: 20 },
        glassSettings: { lens: { depth: 4 }, tint: { color: "#102030", opacity: 0.2 } },
        surfaceLook: { frost: 3 },
        style: { color: "red" },
      });
      render(props());
      expect(stage().configs).toEqual([]);
      // The same things, in new objects.
      render(props());
      render({ ...props(), closeLabel: "Shut", footer: <button type="button">Save</button>, width: 420 });
      expect(stage().configs).toEqual([]);

      render({ ...props(), glassLens: { scaleX: 21 } });
      expect(stage().configs).toHaveLength(1);
      expect(config().optics).toEqual({ depth: 4, scaleX: 21 });

      render({ ...props(), glassTint: "smoke" });
      expect(stage().configs).toHaveLength(2);
      expect(config().tint).toBe("smoke");

      render({ ...props(), surfaceLook: { frost: 4 } });
      expect(stage().configs).toHaveLength(3);
      expect(config().look).toEqual({ frost: 4 });

      render({ ...props(), renderer: "canvas" });
      expect(stage().configs).toHaveLength(4);
      expect(config().renderer).toBe("canvas");
    });

    it("is told when the stand-in's own tint is asked for by name: it lies over the glass from then on", () => {
      render();
      expect(config().tint).toBeUndefined();
      render({ glassTint: "clear" });
      expect(stage().configs).toHaveLength(1);
      expect(config().tint).toBe("clear");
      expect(config().standInTint).toBe("clear");
      render({ glassSettings: { tint: "clear" } });
      expect(stage().configs).toHaveLength(1);
      render({});
      expect(stage().configs).toHaveLength(2);
      expect(config().tint).toBeUndefined();
    });

    it("is told of another drawing of the page, and not of the same one again", () => {
      const first: GlassCanvasSource = () => undefined;
      const second: GlassCanvasSource = () => undefined;
      render({ glassDrawSource: first });
      render({ glassDrawSource: first });
      expect(stage().configs).toEqual([]);
      render({ glassDrawSource: second });
      expect(stage().configs).toHaveLength(1);
      expect(config().scene!.draw).toBe(second);
      render({});
      expect(stage().configs).toHaveLength(2);
      expect(config().scene!.draw).not.toBe(second);
      render({ glassSourceSelector: "#page" });
      expect(stage().configs).toHaveLength(3);
    });

    it("is told again when an image of the page arrives: the scene has another version", () => {
      const page = document.createElement("div");
      page.setAttribute("data-lgds-glass-source", "");
      page.style.backgroundImage = "url(/images/page-a.jpg)";
      document.body.append(page);
      render();
      const before = config().scene!;
      draw(before.draw, 800, 600);
      expect(images).toHaveLength(1);
      expect(stage().configs).toEqual([]);

      act(() => {
        images[0].dispatchEvent(new Event("load"));
      });
      expect(stage().configs).toHaveLength(1);
      expect(config().scene!.version).toBe("1");
      expect(config().scene!.draw).not.toBe(before.draw);
      expect(config().scene!.dim).toBe(MODAL_SCRIM_COLOR);
    });

    it("is told of a new version of the scene even when the same caller still draws it", () => {
      const page = document.createElement("div");
      page.setAttribute("data-lgds-glass-source", "");
      page.style.backgroundImage = "url(/images/page-b.jpg)";
      document.body.append(page);
      render();
      draw(config().scene!.draw, 800, 600);
      expect(images).toHaveLength(1);
      // From here the caller draws the page; the image the modal asked for is still on its way.
      const glassDrawSource: GlassCanvasSource = () => undefined;
      render({ glassDrawSource });
      expect(stage().configs).toHaveLength(1);
      act(() => {
        images[0].dispatchEvent(new Event("load"));
      });
      expect(stage().configs).toHaveLength(2);
      expect(config().scene).toEqual({ draw: glassDrawSource, version: "1", dim: MODAL_SCRIM_COLOR });
    });

    it("is told again when the theme's text changes colour: light glass or dark", () => {
      const themed = (modalText: string) => (
        <ThemeProvider theme={{ component: { modalText } }}>
          <GlassModal isVisible>Body</GlassModal>
        </ThemeProvider>
      );
      show(themed("#ffffff"));
      show(themed("#ffffff"));
      expect(stage().configs).toEqual([]);
      show(themed("#101010"));
      expect(stage().configs).toHaveLength(1);
      expect(dialog()!.style.getPropertyValue("--lgds-modal-text")).toBe("#101010");
    });

    it("has the props of the moment when it is made, however they changed while the modal was away", () => {
      render({ isVisible: false, glassTint: "smoke" });
      render({ isVisible: false, glassTint: "frost", renderer: "webgl" });
      expect(lab.stages).toEqual([]);
      render({ isVisible: true, glassTint: "frost", renderer: "webgl" });
      expect(stage().initial).toMatchObject({ tint: "frost", standInTint: "frost", renderer: "webgl" });
      expect(stage().configs).toEqual([]);
    });
  });

  describe("when it is there", () => {
    it("has no stage while it is not visible", () => {
      render({ isVisible: false });
      expect(dialog()).toBeNull();
      expect(lab.stages).toEqual([]);
      expect(lab.motions).toEqual([]);
    });

    it("makes its stage when it becomes visible, aimed to open, and wakes it", () => {
      render({ isVisible: false });
      render({ isVisible: true });
      expect(lab.stages).toHaveLength(1);
      expect(stage().elements.host).toBe(dialog());
      expect(motion().aims).toEqual([[true, false]]);
      expect(stage().calls).toEqual(["wake"]);
    });

    it("makes its stage before the page is painted: ahead of what waits for the paint", () => {
      open();
      // The dialog is measured in an effect, after the paint; the stage is there by then.
      expect(lab.made).toEqual(["stage", "observer"]);
    });

    it("is open at once under reduced motion", () => {
      reduceMotion();
      render();
      expect(motion().aims).toEqual([[true, true]]);
      expect(shape()).toBeNull();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
      expect(step()).toBe(false);
    });

    it("is aimed to close when it stops being visible, and keeps its stage until it has left", () => {
      render();
      render({ isVisible: false });
      expect(motion().aims).toEqual([
        [true, false],
        [false, false],
      ]);
      expect(stage().calls).toEqual(["wake", "wake"]);
      wait(219);
      expect(dialog()).not.toBeNull();
      expect(stage().destroyed).toBe(false);
      wait(1);
      expect(dialog()).toBeNull();
      expect(stage().destroyed).toBe(true);
      expect(stage().calls).toEqual(["wake", "wake", "destroy"]);
    });

    it("closes at once under reduced motion", () => {
      render();
      reduceMotion();
      render({ isVisible: false });
      expect(motion().aims).toEqual([
        [true, false],
        [false, true],
      ]);
    });

    it("turns round when it is shown again before it has left", () => {
      render();
      render({ isVisible: false });
      wait(100);
      render({ isVisible: true });
      expect(motion().aims).toEqual([
        [true, false],
        [false, false],
        [true, false],
      ]);
      expect(stage().calls).toEqual(["wake", "wake", "wake"]);
      wait(500);
      expect(dialog()).not.toBeNull();
      expect(lab.stages).toHaveLength(1);
      expect(stage().destroyed).toBe(false);
    });

    it("is aimed where the modal is going when its stage is made on the way out", () => {
      open({ surfaceLook: "classic" });
      render({ surfaceLook: "classic", isVisible: false });
      wait(100);
      // The glass look arrives while the modal is leaving.
      render({ isVisible: false });
      expect(lab.stages).toHaveLength(1);
      expect(motion().aims).toEqual([[false, false]]);
      wait(120);
      expect(dialog()).toBeNull();
      expect(stage().destroyed).toBe(true);
    });

    it("is aimed once when its stage is made as the modal starts to leave", () => {
      open({ surfaceLook: "classic" });
      // The glass look arrives with the news that the modal is closing.
      render({ isVisible: false });
      expect(motion().aims).toEqual([[false, false]]);
      expect(stage().calls).toEqual(["wake"]);
    });

    it("is not aimed again, nor woken, by a render that neither shows nor hides it", () => {
      render();
      render({ closeLabel: "Shut" });
      render({ width: 500 });
      expect(motion().aims).toEqual([[true, false]]);
      expect(stage().calls).toEqual(["wake"]);
    });

    it("starts again from nothing each time it comes back", () => {
      render();
      render({ isVisible: false });
      wait(220);
      render({ isVisible: true });
      expect(lab.stages).toHaveLength(2);
      expect(lab.motions).toHaveLength(2);
      expect(lab.stages[0].destroyed).toBe(true);
      expect(stage().destroyed).toBe(false);
      expect(stage().elements.host).toBe(dialog());
      expect(motion().aims).toEqual([[true, false]]);
      expect(lab.motions[0].aims).toEqual([
        [true, false],
        [false, false],
      ]);
    });

    it("leaves the stage it destroyed alone", () => {
      render({ glassTint: "frost" });
      const record = stage();
      render({ glassTint: "frost", isVisible: false });
      wait(220);
      const calls = record.calls.length;
      expect(last(record.calls)).toBe("destroy");
      // New props while it is away, and for the classic look when it is back.
      render({ glassTint: "smoke", isVisible: false });
      render({ glassTint: "clear", isVisible: true, surfaceLook: "classic" });
      render({ glassTint: "frost", isVisible: false, surfaceLook: "classic" });
      expect(record.calls).toHaveLength(calls);
      expect(lab.motions).toHaveLength(1);
      expect(motion().aims).toHaveLength(2);
    });

    it("destroys its stage when it unmounts", () => {
      render();
      const record = stage();
      unmount();
      expect(record.destroyed).toBe(true);
      expect(record.calls.filter((call) => call === "destroy")).toHaveLength(1);
    });
  });

  describe("a frame", () => {
    it("advances the motion by the frame's seconds, and says whether it still moves", () => {
      render();
      expect(step(0.004)).toBe(true);
      expect(motion().advances).toEqual([0.004]);
      script({});
      lab.script!.moving = false;
      expect(step(0.02)).toBe(false);
      expect(motion().advances).toEqual([0.004, 0.02]);
    });

    it("asks the motion for a dialog of the size and corner radius the stage has it at", () => {
      render();
      shape({ x: 0, y: 0, width: 380, height: 240 }, 22);
      shape({ x: 0, y: 0, width: 300, height: 500 }, 9);
      expect(motion().frames).toEqual([
        [380, 240, 22],
        [300, 500, 9],
      ]);
    });

    it("is the motion's body, radius and alpha while it moves", () => {
      render();
      const view = script({ body: { x: 19, y: 16, width: 342, height: 216 }, radius: 19.8, alpha: 0.42 });
      expect(shape()).toEqual({ body: view.body, radius: 19.8, alpha: 0.42 });
    });

    it("leaves the glass where the dialog is once it is open and at rest", () => {
      render();
      script({ still: true, alpha: 1, scrim: 1, content: { y: 0, scale: 1, blur: 0 } });
      expect(shape()).toBeNull();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
    });

    it.each([
      [1, "1"],
      [0.4567, "0.457"],
      [0.12345, "0.123"],
      [0.0004, "0"],
      [0, "0"],
    ])("lays as much of the scrim as the motion says: %d", (scrim, opacity) => {
      render();
      script({ scrim });
      shape();
      expect(written().scrim).toBe(opacity);
    });

    it.each([
      [1, "1"],
      [0.4567, "0.457"],
      [0.12345, "0.123"],
      [0.0004, "0"],
      [0, "0"],
    ])("shows as much of the content as there is of the dialog: %d", (alpha, opacity) => {
      render();
      script({ alpha, scrim: 0.75 });
      shape();
      expect(written().opacity).toBe(opacity);
      expect(written().scrim).toBe("0.75");
    });

    it("moves the content down and scales it with the glass", () => {
      render();
      script({ content: { y: 3.456, scale: 0.91234 } });
      shape();
      expect(written().transform).toBe("translate3d(0, 3.46px, 0) scale(0.9123)");
      script({ content: { y: -1.5, scale: 1.02 } });
      shape();
      expect(written().transform).toBe("translate3d(0, -1.50px, 0) scale(1.0200)");
      // At rest it is where the layout has it, whatever is left of the motion.
      script({ still: true, content: { y: 0.01, scale: 1.0001 } });
      shape();
      expect(written().transform).toBe("");
    });

    it("blurs the content by the motion's blur, and not at all without one", () => {
      render();
      script({ content: { blur: 2 } });
      shape();
      expect(written().filter).toBe("blur(2px)");
      script({ content: { blur: 1 } });
      shape();
      expect(written().filter).toBe("blur(1px)");
      script({ content: { blur: 0 } });
      shape();
      expect(written().filter).toBe("");
    });

    it("writes only what changes", () => {
      render();
      const writes = vi.spyOn(CSSStyleDeclaration.prototype, "opacity", "set");
      script({ alpha: 0.4, scrim: 0.3 });
      shape();
      expect(writes.mock.calls.length).toBe(2);
      shape();
      shape();
      expect(writes.mock.calls.length).toBe(2);
      script({ alpha: 0.4, scrim: 0.35 });
      shape();
      expect(writes.mock.calls.length).toBe(3);
    });

    it("springs up from nothing to the dialog at rest, the scrim with it", () => {
      render();
      const first = shape() as { body: SurfaceBody; radius: number; alpha: number };
      // 0.88 of its size, 8 px below its place, with none of it there yet.
      expect(first.body.width).toBeCloseTo(380 * 0.88, 6);
      expect(first.body.height).toBeCloseTo(240 * 0.88, 6);
      expect(first.body.x).toBeCloseTo((380 * 0.12) / 2, 6);
      expect(first.body.y).toBeCloseTo((240 * 0.12) / 2 + 8, 6);
      expect(first.radius).toBeCloseTo(22 * 0.88, 6);
      expect(first.alpha).toBe(0);
      expect(written()).toEqual({
        scrim: "0",
        transform: "translate3d(0, 8.00px, 0) scale(0.8800)",
        opacity: "0",
        filter: "",
      });

      let blurred = 0;
      let ran = 0;
      while (step() && ran < 2000) {
        ran += 1;
        const result = shape();
        const expected = motion().real.frame(380, 240, 22);
        expect(result).toEqual(
          expected.still ? null : { body: expected.body, radius: expected.radius, alpha: expected.alpha },
        );
        if (written().filter !== "") blurred += 1;
      }
      expect(ran).toBeGreaterThan(10);
      expect(ran).toBeLessThan(2000);
      expect(blurred).toBeGreaterThan(0);
      expect(shape()).toBeNull();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
    });

    it("fades away, a little smaller and lower, when it closes", () => {
      render();
      let ran = 0;
      while (step() && ran < 2000) ran += 1;
      shape();
      render({ isVisible: false });
      ran = 0;
      while (step() && ran < 2000) {
        ran += 1;
        shape();
        expect(written().filter).toBe("");
      }
      expect(ran).toBeGreaterThan(3);
      // Gone before the modal is taken away.
      expect(ran).toBeLessThan(220 / (1000 / 60));
      const result = shape() as { body: SurfaceBody; alpha: number };
      expect(result.alpha).toBeLessThan(0.01);
      expect(result.body.width).toBeLessThan(380);
      expect(result.body.width).toBeGreaterThan(380 * 0.9);
      expect(Number(written().opacity)).toBeLessThan(0.01);
      expect(Number(written().scrim)).toBeLessThan(0.01);
      expect(written().transform).toMatch(/^translate3d\(0, [1-4]\.\d\dpx, 0\) scale\(0\.9\d+\)$/);
    });
  });

  describe("the dialog, as in the classic look", () => {
    beforeEach(() => {
      lab.fakeStage = false;
    });

    it("renders into its portal, as a modal dialog named by its header", () => {
      render();
      expect(host.innerHTML).toBe("");
      expect(portal()!.parentElement).toBe(document.body);
      expect(portal()!.contains(dialog())).toBe(true);
      expect(dialog()!.getAttribute("aria-modal")).toBe("true");
      const title = document.getElementById(dialog()!.getAttribute("aria-labelledby")!);
      expect(title!.textContent).toBe("Settings");
      expect(dialog()!.textContent).toContain("Body");
    });

    it("renders into the portal it is given", () => {
      render({ portalId: "custom-portal" });
      expect(portal("custom-portal")!.contains(dialog())).toBe(true);
      expect(portal()).toBeNull();
    });

    it("locks the page's scroll while it is there", () => {
      render();
      expect(document.body.style.overflow).toBe("hidden");
      render({ isVisible: false });
      wait(220);
      expect(document.body.style.overflow).toBe("");
    });

    it("takes focus when it opens, and gives it back when it has left", () => {
      const opener = document.createElement("button");
      document.body.append(opener);
      opener.focus();
      render();
      wait(0);
      expect(document.activeElement).toBe(dialog());
      render({ isVisible: false });
      wait(220);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it("focuses what it is told to", () => {
      const initialFocusRef = createRef<HTMLButtonElement>();
      render({
        initialFocusRef,
        footer: (
          <button ref={initialFocusRef} type="button">
            Save
          </button>
        ),
      });
      wait(0);
      expect(document.activeElement!.textContent).toBe("Save");
    });

    it("asks to close on Escape, on the backdrop and on the close button", () => {
      const onClose = vi.fn();
      render({ onClose });
      keydown(window, "Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      keydown(dialog()!, "Escape");
      expect(onClose).toHaveBeenCalledTimes(2);
      act(() => backdrop().click());
      expect(onClose).toHaveBeenCalledTimes(3);
      act(() => closeButton()!.click());
      expect(onClose).toHaveBeenCalledTimes(4);
      expect(backdrop().getAttribute("aria-label")).toBe("Close modal");
      expect(backdrop().hasAttribute("aria-hidden")).toBe(false);
      expect(backdrop().tabIndex).toBe(-1);
    });

    it("does not ask to close once it is closing", () => {
      const onClose = vi.fn();
      render({ onClose });
      render({ onClose, isVisible: false });
      keydown(window, "Escape");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("cannot be dismissed when it is not dismissible: it gives a little instead", () => {
      const onClose = vi.fn();
      render({ onClose, dismissible: false });
      expect(closeButton()).toBeNull();
      expect(backdrop().getAttribute("aria-hidden")).toBe("true");
      expect(backdrop().hasAttribute("aria-label")).toBe(false);

      keydown(window, "Escape");
      expect(onClose).not.toHaveBeenCalled();
      expect(dialog()!.style.getPropertyValue("--lgds-modal-scale")).toBe("0.98");
      wait(80);
      expect(dialog()!.style.getPropertyValue("--lgds-modal-scale")).toBe("1");

      act(() => backdrop().click());
      expect(onClose).not.toHaveBeenCalled();
      expect(dialog()!.style.getPropertyValue("--lgds-modal-scale")).toBe("0.98");
      wait(80);
    });

    it("keeps Tab inside the dialog", () => {
      render({
        footer: (
          <>
            <button type="button">Cancel</button>
            <button type="button">Save</button>
          </>
        ),
      });
      wait(0);
      const [close, cancel, save] = Array.from(dialog()!.querySelectorAll("button"));
      expect(close).toBe(closeButton());

      // From the dialog itself: to the first.
      expect(keydown(dialog()!, "Tab").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
      // In the middle: the browser's own.
      act(() => cancel.focus());
      expect(keydown(cancel, "Tab").defaultPrevented).toBe(false);
      expect(keydown(cancel, "Tab", true).defaultPrevented).toBe(false);
      // Past the last: round to the first.
      act(() => save.focus());
      expect(keydown(save, "Tab").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
      // Back from the first: round to the last.
      expect(keydown(close, "Tab", true).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(save);
      // From outside the dialog (the page behind it): back in.
      act(() => (document.activeElement as HTMLElement).blur());
      expect(keydown(window, "Tab").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(close);
    });

    it("keeps keys pressed in the dialog from the page behind it", () => {
      const heard = vi.fn();
      window.addEventListener("keydown", heard);
      render();
      keydown(content(), "a");
      expect(heard).not.toHaveBeenCalled();
      window.removeEventListener("keydown", heard);
    });

    it("holds itself back when it is stacked under another", () => {
      render({ stackedOffset: true });
      expect(dialog()!.style.getPropertyValue("--lgds-modal-scale")).toBe("0.94");
    });
  });

  describe("on the real stage, in jsdom", () => {
    beforeEach(() => {
      lab.fakeStage = false;
    });

    const glass = () => dialog()?.querySelector<HTMLElement>(`.${surfaceGlassClassName}`) ?? null;
    const box = (element: HTMLElement) => ({
      left: parseFloat(element.style.left),
      top: parseFloat(element.style.top),
      width: parseFloat(element.style.width),
      height: parseFloat(element.style.height),
    });

    it("puts its glass first in the dialog, as the stand-in where glass cannot be drawn", () => {
      render();
      expect(dialog()!.firstElementChild).toBe(glass());
      expect(document.querySelectorAll(`.${surfaceGlassClassName}`)).toHaveLength(1);
      expect(glass()!.classList.contains("lg-glass-node")).toBe(true);
      const standIn = glass()!.querySelector<HTMLElement>(".lg-glass-surface")!;
      expect(standIn.classList.contains(glassSurfaceClassName)).toBe(true);
      // Shown: nothing took its place.
      expect(standIn.style.display).toBe("");
      expect(classicNode()).toBeNull();
    });

    it("starts from nothing, below its place and small", () => {
      render();
      expect(written()).toEqual({
        scrim: "0",
        transform: "translate3d(0, 8.00px, 0) scale(0.8800)",
        opacity: "0",
        filter: "",
      });
      expect(box(glass()!).width).toBeCloseTo(380 * 0.88, 2);
      expect(box(glass()!).height).toBeCloseTo(240 * 0.88, 2);
      expect(frames.size).toBeGreaterThan(0);
    });

    it("opens to the whole dialog, with its content and its scrim there", () => {
      render();
      flushFrames(6);
      expect(Number(written().opacity)).toBeGreaterThan(0);
      expect(Number(written().opacity)).toBeLessThan(1);
      expect(Number(written().scrim)).toBeGreaterThan(0);
      expect(written().transform).not.toBe("");
      settle();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 380, height: 240 });
    });

    it("is there at once under reduced motion", () => {
      reduceMotion();
      render();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 380, height: 240 });
      settle();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
    });

    it("fades out and is taken away, glass and all", () => {
      render();
      settle();
      render({ isVisible: false });
      // 220 ms of frames: the way out.
      flushFrames(13);
      expect(Number(written().opacity)).toBeLessThan(0.01);
      expect(Number(written().scrim)).toBeLessThan(0.01);
      wait(220);
      expect(dialog()).toBeNull();
      expect(document.querySelector(`.${surfaceGlassClassName}`)).toBeNull();
      expect(glassTicker.size).toBe(0);
      expect(frames.size).toBe(0);
    });

    it("opens again after it has left, and again while it is leaving", () => {
      render();
      settle();
      render({ isVisible: false });
      wait(220);
      render({ isVisible: true });
      expect(written().opacity).toBe("0");
      settle();
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });

      render({ isVisible: false });
      flushFrames(5);
      expect(Number(written().opacity)).toBeLessThan(1);
      render({ isVisible: true });
      settle();
      wait(500);
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 380, height: 240 });
    });

    it("keeps its glass through new props, and swaps it for the classic node and back", () => {
      open();
      settle();
      const element = glass()!;
      render({ glassTint: "smoke", glassLens: { radius: 30 } });
      settle();
      expect(glass()).toBe(element);
      expect(written()).toEqual({ scrim: "1", transform: "", opacity: "1", filter: "" });

      render({ surfaceLook: "classic" });
      expect(element.isConnected).toBe(false);
      expect(glass()).toBeNull();
      expect(classicNode()).not.toBeNull();
      render();
      expect(glass()).not.toBeNull();
      expect(classicNode()).toBeNull();
      settle();
    });

    it("takes its glass away when it unmounts", () => {
      render();
      flushFrames(3);
      unmount();
      expect(document.querySelector(`.${surfaceGlassClassName}`)).toBeNull();
      expect(glassTicker.size).toBe(0);
    });
  });
});
