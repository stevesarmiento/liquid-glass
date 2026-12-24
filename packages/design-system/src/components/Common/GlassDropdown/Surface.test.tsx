import { act, createRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  GLASS_SURFACE_PRESS_MOTION,
  createGlassSurfacePressMachine,
  glassMotion,
  glassTicker,
  mixGlassSurfaceLook,
  type GlassMenuFrame,
  type GlassMenuMorph,
  type GlassPanelRect,
  type GlassSurfaceLook,
  type GlassSurfacePressMachineOptions,
} from "liquid-glass";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassDropdown from "./index";
import type { GlassDropdownItem, GlassDropdownProps } from "./types";
import {
  surfaceFaceTransform,
  surfaceGlassClassName,
  type SurfaceBody,
  type SurfaceShape,
  type SurfaceStage,
  type SurfaceStageConfig,
  type SurfaceStageElements,
} from "../../../lib/surfaceGlass";
import { resolveSurfaceLook } from "../../../lib/surfaceLook";
import { resetReducedMotionForTests } from "../../../lib/thumbLens";

/**
 * The dropdown in its glass look, through its public entry.
 *
 * Most of it runs against a stage that writes down what it is told: the
 * test then turns the stage's frames itself, by calling the `motion` hooks
 * the dropdown gave it. The menu's morph is the library's real one, behind
 * a wrapper that notes how it is aimed and can be told what to answer (for
 * the edges of what the dropdown writes). The last blocks run on the real
 * stage, in jsdom: no layout, no canvas, no WebGL, so the glass node shows
 * its stand-in.
 */

interface StageRecord {
  elements: SurfaceStageElements;
  initial: SurfaceStageConfig;
  configs: SurfaceStageConfig[];
  /** Everything the dropdown called, in order. */
  calls: string[];
  looks: Array<{ width: number; height: number; floating: boolean }>;
  destroyed: boolean;
}

interface MorphRecord {
  aims: Array<[boolean, boolean | undefined]>;
  advances: number[];
  frames: Array<{ button: GlassPanelRect; panel: GlassPanelRect; radius: number }>;
  real: GlassMenuMorph;
}

const lab = vi.hoisted(() => ({
  /** False: the real stage. */
  fakeStage: true,
  stages: [] as StageRecord[],
  /** What the written-down stage answers `look` with. */
  look: (() => null) as (size: {
    width: number;
    height: number;
    floating: boolean;
  }) => GlassSurfaceLook | null,
  morphs: [] as MorphRecord[],
  /** What the morphs answer in place of the real one's answers. */
  script: null as null | { view: GlassMenuFrame; opening: boolean; moving: boolean },
  /** The options of every press machine made. */
  machines: [] as GlassSurfacePressMachineOptions[],
  /** How often the goo's compositor was asked for. */
  compositors: 0,
  /** A compositor for the goo, in place of the one jsdom cannot make. */
  compositor: null as null | { register(): { update(frame: unknown): void; destroy(): void } },
  /** What was made, in order: a "stage", an "observer" of some element's size. */
  made: [] as string[],
}));

vi.mock("liquid-glass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("liquid-glass")>();
  return {
    ...actual,
    createGlassMenuMorph: (): GlassMenuMorph => {
      const real = actual.createGlassMenuMorph();
      const record: MorphRecord = { aims: [], advances: [], frames: [], real };
      lab.morphs.push(record);
      return {
        get opening() {
          return lab.script ? lab.script.opening : real.opening;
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
        frame(at) {
          record.frames.push(at);
          return lab.script ? lab.script.view : real.frame(at);
        },
      };
    },
    createGlassSurfacePressMachine: (options: GlassSurfacePressMachineOptions = {}) => {
      lab.machines.push(options);
      return actual.createGlassSurfacePressMachine(options);
    },
    getSharedGlassCompositor: () => {
      lab.compositors += 1;
      if (lab.compositor) {
        return lab.compositor as unknown as ReturnType<typeof actual.getSharedGlassCompositor>;
      }
      return actual.getSharedGlassCompositor();
    },
  };
});

vi.mock("../../../lib/surfaceGlass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/surfaceGlass")>();
  return {
    ...actual,
    createSurfaceStage: (elements: SurfaceStageElements, config: SurfaceStageConfig): SurfaceStage => {
      if (!lab.fakeStage) return actual.createSurfaceStage(elements, config);
      const record: StageRecord = {
        elements,
        initial: config,
        configs: [],
        calls: [],
        looks: [],
        destroyed: false,
      };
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
        move(clientX, clientY) {
          record.calls.push(`move ${clientX},${clientY}`);
        },
        release() {
          record.calls.push("release");
        },
        wake() {
          record.calls.push("wake");
        },
        look(size) {
          record.looks.push(size);
          return lab.look(size);
        },
        destroy() {
          record.calls.push("destroy");
          record.destroyed = true;
        },
      };
    },
  };
});

const { DROPDOWN_PRESS_ICON_SCALE, DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR } = glassMotion;

const ITEMS: GlassDropdownItem[] = [
  { id: "profile", label: "Profile" },
  { id: "billing", label: "Billing" },
  { id: "archive", label: "Archive", disabled: true },
  { id: "logout", label: "Log out" },
];

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

/** Where the dropdown is on the page, and the sizes jsdom cannot lay out. */
const ROOT = { left: 300, top: 120, width: 48, height: 52 };
const ROW = { left: ROOT.left + 8, width: 208, height: 36 };
const rowTop = (index: number) => ROOT.top + 8 + index * ROW.height;
/** The menu's measured height. 0: not measured. */
let menuHeight: number;

function rectOf(element: Element): { left: number; top: number; width: number; height: number } {
  const role = element.getAttribute("role");
  if (role === "menu") return { left: ROOT.left, top: ROOT.top, width: 224, height: menuHeight };
  if (role === "menuitem") {
    const index = Array.from(element.parentElement?.children ?? []).indexOf(element);
    return { left: ROW.left, top: rowTop(index), width: ROW.width, height: ROW.height };
  }
  return ROOT;
}

/** The button's box at rest, as the stage hands it to `shape`. */
const BUTTON: SurfaceBody = { x: 0, y: 0, width: ROOT.width, height: ROOT.height };
/** The open menu's corner radius. */
const MENU_RADIUS = 18;

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let errors: unknown[][];
let observers: Array<{ callback: () => void; target: Element | null }>;
let captured: Set<number>;
let captures: string[];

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
  expect(frames.size, "the dropdown never came to rest").toBe(0);
}

async function flushTimers(ms = 5): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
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

function pointer(
  element: Element | Document,
  type: string,
  init: { x?: number; y?: number; button?: number; pointerId?: number } = {},
): void {
  act(() => {
    element.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        button: init.button ?? 0,
        clientX: init.x ?? 0,
        clientY: init.y ?? 0,
        pointerId: init.pointerId ?? 1,
      }),
    );
  });
}

function key(element: Element, type: "keydown" | "keyup", value: string, repeat = false): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent(type, { key: value, repeat, bubbles: true, cancelable: true }));
  });
}

describe("GlassDropdown, glass look", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    lab.fakeStage = true;
    lab.stages = [];
    lab.morphs = [];
    lab.script = null;
    lab.machines = [];
    lab.compositors = 0;
    lab.compositor = null;
    lab.made = [];
    lab.look = (size) => resolveSurfaceLook(undefined, { ...size, material: "regular" });
    menuHeight = 160;
    frames = new Map();
    frameId = 0;
    clock = 5000;
    errors = [];
    observers = [];
    captured = new Set();
    captures = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry: { callback: () => void; target: Element | null };
        constructor(callback: () => void) {
          this.entry = { callback, target: null };
          observers.push(this.entry);
          lab.made.push("observer");
        }
        observe(target: Element): void {
          this.entry.target = target;
        }
        unobserve(): void {}
        disconnect(): void {
          this.entry.target = null;
        }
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
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const rect = rectOf(this);
      return {
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        x: rect.left,
        y: rect.top,
        toJSON: () => ({}),
      } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return rectOf(this).width;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return rectOf(this).height;
    });
    // jsdom has no pointer capture.
    Object.assign(HTMLElement.prototype, {
      setPointerCapture(this: HTMLElement, id: number) {
        captured.add(id);
        captures.push(`capture ${id} ${this.tagName.toLowerCase()}`);
      },
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture(id: number) {
        captured.delete(id);
        captures.push(`release ${id}`);
      },
    });
    resetReducedMotionForTests();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    mounted = true;
  });

  afterEach(() => {
    unmount();
    host.remove();
    expect(glassTicker.size, "the dropdown left something in the frame loop").toBe(0);
    expect(errors, "something was logged as an error").toEqual([]);
    for (const name of ["setPointerCapture", "hasPointerCapture", "releasePointerCapture"]) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetReducedMotionForTests();
    document.body.innerHTML = "";
  });

  function show(ui: ReactElement): void {
    act(() => root.render(ui));
  }
  function render(props: Partial<GlassDropdownProps> = {}): void {
    show(<GlassDropdown items={ITEMS} {...props} />);
  }
  function unmount(): void {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
  }

  const trigger = () => host.querySelector<HTMLButtonElement>("button[aria-haspopup='menu']")!;
  const dropdown = () => trigger().parentElement as HTMLElement;
  const menu = () => host.querySelector<HTMLElement>("[role='menu']")!;
  const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>("[role='menuitem']"));
  const iconOuter = () => trigger().firstElementChild as HTMLElement;
  const icon = () => iconOuter().firstElementChild as HTMLElement;
  const expanded = () => trigger().getAttribute("aria-expanded");
  const click = (element: HTMLElement) => act(() => element.click());

  const stage = () => last(lab.stages);
  const morph = () => last(lab.morphs);
  /** The config the stage has now. */
  const config = () => (stage().configs.length > 0 ? last(stage().configs) : stage().initial);
  const step = (dt = 1 / 60) => stage().elements.motion!.step(dt);
  const shape = (pressed: SurfaceBody = BUTTON, radius = 24) =>
    stage().elements.motion!.shape(pressed, radius);
  /** The menu's styles the frames write. */
  const written = () => ({
    transform: menu().style.transform,
    opacity: menu().style.opacity,
    filter: menu().style.filter,
    clipPath: menu().style.clipPath,
  });
  /** A menu resized after it was measured. */
  function resizeMenu(height: number): void {
    menuHeight = height;
    act(() => {
      for (const observer of observers) if (observer.target === menu()) observer.callback();
    });
  }
  /** A view of the morph, where only what a test is about is not at rest. */
  function view(
    over: Partial<Omit<GlassMenuFrame, "content">> & { content?: Partial<GlassMenuFrame["content"]> },
  ) {
    const { content, ...rest } = over;
    return {
      body: { x: 0, y: 0, width: 224, height: 160 },
      radius: MENU_RADIUS,
      grown: 1,
      face: 0,
      ...rest,
      content: { alpha: 1, scale: 1, x: 0, y: 0, blur: 0, ...content },
    } satisfies GlassMenuFrame;
  }
  function script(over: Parameters<typeof view>[0], opening = true): void {
    lab.script = { view: view(over), opening, moving: true };
  }

  describe("which look", () => {
    it("is the glass by default: one stage on the dropdown's own element, with the icon as its face", () => {
      render();
      expect(lab.stages).toHaveLength(1);
      expect(stage().elements.host).toBe(dropdown());
      expect(stage().elements.face).toBe(icon());
      expect(stage().elements.motion).toBeDefined();
      expect(menu().getAttribute("data-look")).toBe("glass");
      expect(trigger().getAttribute("data-lgds-dropdown-look")).toBe("glass");
      expect(stage().initial.look).toBeUndefined();
    });

    it.each([["glass" as const], [{ frost: 3 }], [{}]])(
      "is the glass for surfaceLook=%j, which the stage is given",
      (surfaceLook) => {
        render({ surfaceLook });
        expect(lab.stages).toHaveLength(1);
        expect(menu().getAttribute("data-look")).toBe("glass");
        expect(trigger().getAttribute("data-lgds-dropdown-look")).toBe("glass");
        expect(stage().initial.look).toBe(surfaceLook);
      },
    );

    it("is the classic one when asked for: no stage, no marks of the glass look", () => {
      render({ surfaceLook: "classic" });
      expect(lab.stages).toHaveLength(0);
      expect(menu().hasAttribute("data-look")).toBe(false);
      expect(trigger().hasAttribute("data-lgds-dropdown-look")).toBe(false);
      expect(dropdown().style.color).toBe("");
      expect(menu().style.transformOrigin).toBe("");
      // The morph is not aimed, the menu's rows are not pressed.
      expect(morph().aims).toEqual([]);
      expect(lab.machines).toEqual([]);
    });

    it("does not pass surfaceLook on to the DOM", () => {
      render({ surfaceLook: { frost: 3 } });
      expect(host.innerHTML.toLowerCase()).not.toContain("surfacelook");
      expect(host.innerHTML).not.toContain("[object Object]");
    });

    it("gives the dropdown its text's colour, which decides between light and dark glass", () => {
      render();
      expect(dropdown().style.color).toBe("var(--lgds-dropdown-text)");
    });

    it("scales the menu's content about the middle of its top edge", () => {
      render();
      expect(menu().style.transformOrigin).toBe("50% 0%");
      // Before the menu is measured, and after.
      menuHeight = 0;
      render({ gap: 6 });
      expect(menu().style.transformOrigin).toBe("50% 0%");
    });

    it("has no chrome of its own: the stand-in face of the classic look is off", () => {
      render();
      expect(getComputedStyle(trigger()).boxShadow).toBe("");
      expect(getComputedStyle(menu()).boxShadow).toBe("");

      render({ surfaceLook: "classic" });
      expect(getComputedStyle(trigger()).boxShadow).toContain("var(--lgds-dropdown-tint-shadow)");
      expect(getComputedStyle(menu()).boxShadow).toContain("var(--lgds-dropdown-tint-shadow)");
    });

    it("shows its rows as one with the menu: none comes in on its own, or waits for the menu to be open", () => {
      render();
      // jsdom's cascade does not weigh selectors: read the rules the menu's class brings.
      const rules = Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules) as CSSStyleRule[])
        .filter((rule) =>
          menu()
            .className.split(" ")
            .some((name) => rule.selectorText?.startsWith(`.${name}[`)),
        );
      const rule = (selector: string) =>
        rules.find((candidate) => candidate.selectorText.endsWith(selector))!;
      const all = rule('[data-look="glass"] [role="menuitem"]');
      expect(all.style.transform).toBe("none");
      expect(all.style.transition).toBe("background-color 140ms ease");
      expect(rule('[data-look="glass"] [role="menuitem"]:not([aria-disabled="true"])').style.opacity).toBe(
        "1",
      );
      expect(rows()[0].matches('[data-look="glass"] [role="menuitem"]:not([aria-disabled="true"])')).toBe(
        true,
      );
      expect(rows()[2].matches('[data-look="glass"] [role="menuitem"]:not([aria-disabled="true"])')).toBe(
        false,
      );
    });

    it("leaves the trigger icon's opacity and scale to the frames", () => {
      render({ defaultOpen: true });
      expect(iconOuter().getAttribute("style")).toBeNull();

      render({ defaultOpen: true, surfaceLook: "classic" });
      expect(iconOuter().style.opacity).toBe("0");
      expect(iconOuter().style.transform).toBe("scale(1)");
    });

    it("runs no goo: no canvas and no compositor, with a backdrop and a measured menu", () => {
      render({ glassBackdrop: { image: "/images/glass.jpg" } });
      expect(config().reach).toBeGreaterThan(0);
      expect(host.querySelector("canvas")).toBeNull();
      expect(lab.compositors).toBe(0);
      click(trigger());
      expect(host.querySelector("canvas")).toBeNull();
      expect(lab.compositors).toBe(0);

      // The classic look asks for the goo's compositor, which jsdom does not have.
      render({ glassBackdrop: { image: "/images/glass.jpg" }, surfaceLook: "classic" });
      expect(lab.compositors).toBeGreaterThan(0);
    });

    it("puts the stylesheet of the glass's element in the page", () => {
      render();
      const style = document.head.querySelector('style[data-lgds-global="lgds-surface-glass"]');
      expect(style?.textContent).toContain(`.${surfaceGlassClassName}.lg-glass-node`);
    });

    it("changes look when the prop does, keeping nothing of the other", () => {
      render({ defaultOpen: true, surfaceLook: "classic" });
      expect(lab.stages).toHaveLength(0);

      render({ defaultOpen: true });
      expect(lab.stages).toHaveLength(1);
      expect(stage().destroyed).toBe(false);
      expect(menu().getAttribute("data-look")).toBe("glass");
      expect(expanded()).toBe("true");
      // A menu that is open when the glass arrives is there at once.
      expect(morph().aims).toEqual([[true, true]]);
      // The stage was made with the props of the moment: it is not told them again.
      expect(stage().configs).toEqual([]);

      render({ defaultOpen: true, surfaceLook: "classic" });
      expect(stage().destroyed).toBe(true);
      expect(last(stage().calls)).toBe("destroy");
      expect(menu().hasAttribute("data-look")).toBe(false);
      expect(expanded()).toBe("true");

      // And again from nothing: the next glass has its own stage, and is aimed at once again.
      render({ defaultOpen: true });
      expect(lab.stages).toHaveLength(2);
      expect(stage().destroyed).toBe(false);
      expect(morph().aims).toEqual([
        [true, true],
        [true, true],
      ]);
    });

    it("leaves the stage it destroyed alone", () => {
      render({ glassTint: "frost" });
      const record = stage();
      render({ glassTint: "frost", surfaceLook: "classic" });
      const calls = record.calls.length;
      expect(last(record.calls)).toBe("destroy");
      // New props, a menu that opens and is measured again: none of it is the old stage's business.
      render({ glassTint: "smoke", surfaceLook: "classic" });
      click(trigger());
      resizeMenu(300);
      expect(record.calls).toHaveLength(calls);
    });

    it("forgets a press of the trigger that the look changed under", () => {
      render({ open: false });
      pointer(trigger(), "pointerdown", { x: ROOT.left + 20, y: ROOT.top + 20, pointerId: 7 });
      render({ open: false, surfaceLook: "classic" });
      render({ open: false });
      // The keyboard's press is not held back by a pointer that is no longer pressing.
      const before = stage().calls.length;
      key(trigger(), "keydown", "Enter");
      key(trigger(), "keyup", "Enter");
      expect(stage().calls.slice(before)).toEqual(["press", "release"]);
    });

    it("works its looks out anew on the stage it comes back with", () => {
      render();
      script({ grown: 0.5 });
      shape();
      expect(stage().looks).toHaveLength(2);
      render({ surfaceLook: "classic" });
      render();
      expect(lab.stages).toHaveLength(2);
      shape();
      expect(stage().looks).toEqual([
        { width: ROOT.width, height: ROOT.height, floating: false },
        { width: 224, height: 160, floating: true },
      ]);
    });

    it("takes back what its frames wrote when the look becomes the classic one", () => {
      render();
      click(trigger());
      for (let i = 0; i < 6; i += 1) step();
      shape();
      expect(written().transform).not.toBe("");
      expect(written().opacity).not.toBe("");
      expect(written().filter).not.toBe("");
      expect(written().clipPath).not.toBe("");
      expect(icon().style.opacity).not.toBe("");
      // A row held down as the look changes.
      pointer(rows()[0], "pointerdown", { x: ROW.left + 10, y: rowTop(0) + 5 });
      flushFrames(4);
      expect(rows()[0].style.transform).not.toBe("");

      render({ surfaceLook: "classic" });
      expect(stage().destroyed).toBe(true);
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      expect(icon().style.opacity).toBe("");
      expect(rows()[0].style.transform).toBe("");
      expect(glassTicker.size).toBe(0);
      expect(expanded()).toBe("true");
    });

    it("makes its stage before the page is painted: ahead of what waits for the paint", () => {
      render();
      // The menu is measured in an effect, after the paint; the stage is there by then.
      expect(lab.made).toEqual(["stage", "observer"]);
    });

    it("destroys its stage when it unmounts", () => {
      render();
      const record = stage();
      unmount();
      expect(record.destroyed).toBe(true);
      expect(record.calls.filter((call) => call === "destroy")).toHaveLength(1);
    });
  });

  describe("what the stage is told", () => {
    it("is a button of regular glass that presses, with nothing the caller did not ask for", () => {
      menuHeight = 0;
      render();
      expect(stage().initial).toEqual({
        look: undefined,
        material: "regular",
        floating: false,
        color: null,
        colorAmount: 1,
        radius: 24,
        optics: undefined,
        surfaceBlur: undefined,
        tint: undefined,
        standInTint: "frost",
        standInClassName: undefined,
        backdrop: undefined,
        renderer: "auto",
        // Not measured: nothing to reach for.
        reach: 0,
        scene: undefined,
        presses: true,
        enabled: true,
        held: false,
      });
      expect(stage().configs).toEqual([]);
    });

    it("takes the caller's lens, tint, backdrop and size", () => {
      const glassLens = { scaleX: 20, chroma: 0.4 };
      const glassBackdrop = { image: "/images/glass.jpg" };
      menuHeight = 0;
      render({ glassLens, glassTint: "smoke", glassBackdrop, triggerSize: 60 });
      expect(stage().initial).toMatchObject({
        radius: 30,
        optics: glassLens,
        tint: "smoke",
        standInTint: "smoke",
        backdrop: glassBackdrop,
      });
      expect(stage().initial.optics).toBe(glassLens);
      expect(stage().initial.backdrop).toBe(glassBackdrop);
    });

    it("is refused presses while the menu is open: it lies over its button", () => {
      render();
      expect(config().enabled).toBe(true);
      click(trigger());
      expect(config().enabled).toBe(false);
      click(trigger());
      expect(config().enabled).toBe(true);

      render({ open: true });
      expect(config().enabled).toBe(false);
    });

    it.each([
      // The menu, 224 x 160, hangs from the button's left edge: 176 px past its right edge.
      [{}, 176 + 16],
      // A short one reaches furthest to the right; a tall one furthest down.
      [{ menuHeight: 40 }, 176 + 16],
      [{ menuHeight: 500 }, 452 + 16],
      // From the button's right edge: 176 px past its left edge, and none past its right.
      [{ placement: "bottom-end" as const, menuHeight: 40 }, 176 + 16],
      // Centred: 88 px on either side, less than it hangs below (112 px).
      [{ placement: "bottom" as const }, 112 + 16],
      [{ placement: "bottom" as const, menuHeight: 100 }, 88 + 16],
      // Pushed down by the gap.
      [{ gap: 30, menuHeight: 200 }, 182 + 16],
      // Pulled up past the button's top edge.
      [{ gap: -300 }, 300 + 16],
      // A menu no larger than its button reaches nowhere, and can still bounce.
      [{ menuWidth: 40, menuHeight: 30 }, 16],
      [{ menuWidth: 20, menuHeight: 20, triggerSize: 64 }, 16],
      [{ triggerSize: 100 }, 124 + 16],
    ])("can be drawn as far as the menu reaches past the button, and 16 px more: %j", (given, reach) => {
      const { menuHeight: height, ...props } = given as Partial<GlassDropdownProps> & { menuHeight?: number };
      if (height !== undefined) menuHeight = height;
      render(props);
      expect(config().reach).toBe(reach);
    });

    it("is told again once the menu is measured, and when it is measured again", () => {
      menuHeight = 0;
      render();
      expect(stage().configs).toEqual([]);
      resizeMenu(160);
      expect(stage().configs).toHaveLength(1);
      expect(config().reach).toBe(192);
      resizeMenu(600);
      expect(stage().configs).toHaveLength(2);
      expect(config().reach).toBe(568);
    });

    it("is told again only when something it is told changes", () => {
      const props = (): Partial<GlassDropdownProps> => ({
        glassLens: { scaleX: 20 },
        glassTint: { color: "#102030", opacity: 0.2 },
        glassBackdrop: { image: "/images/glass.jpg" },
        surfaceLook: { frost: 3 },
      });
      render(props());
      const told = stage().configs.length;
      // The same things, in new objects.
      render(props());
      render({ ...props(), label: "Other", onSelect: () => undefined, items: ITEMS.slice(0, 2) });
      expect(stage().configs).toHaveLength(told);

      render({ ...props(), glassLens: { scaleX: 21 } });
      expect(stage().configs).toHaveLength(told + 1);
      expect(config().optics).toEqual({ scaleX: 21 });

      render({ ...props(), glassTint: "smoke" });
      expect(stage().configs).toHaveLength(told + 2);
      expect(config().tint).toBe("smoke");
      expect(config().standInTint).toBe("smoke");

      render({ ...props(), surfaceLook: { frost: 4 } });
      expect(stage().configs).toHaveLength(told + 3);
      expect(config().look).toEqual({ frost: 4 });

      render({ ...props(), triggerSize: 40 });
      expect(stage().configs).toHaveLength(told + 4);
      expect(config().radius).toBe(20);
    });

    it("is told of what it was told before, when that comes back", () => {
      render({ glassTint: "smoke" });
      const told = stage().configs.length;
      render({ glassTint: "frost" });
      render({ glassTint: "smoke" });
      expect(stage().configs).toHaveLength(told + 2);
      expect(config().tint).toBe("smoke");
    });

    it("is told of what it was made with, when that comes back", () => {
      // Not measured: what the stage is made with is what it is told from then on.
      menuHeight = 0;
      render({ glassTint: "smoke" });
      expect(stage().configs).toEqual([]);
      render({ glassTint: "frost" });
      render({ glassTint: "smoke" });
      expect(stage().configs.map((told) => told.tint)).toEqual(["frost", "smoke"]);
    });

    it("is told of another image behind it, and not of the same one again", () => {
      render({ glassBackdrop: { image: "/images/glass.jpg" } });
      const told = stage().configs.length;
      render({ glassBackdrop: { image: "/images/glass.jpg" } });
      expect(stage().configs).toHaveLength(told);

      render({ glassBackdrop: { image: "/images/other.jpg" } });
      expect(stage().configs).toHaveLength(told + 1);
      expect(config().backdrop).toEqual({ image: "/images/other.jpg" });

      render({});
      expect(stage().configs).toHaveLength(told + 2);
      expect(config().backdrop).toBeUndefined();

      // One with no image in it is still not none.
      render({ glassBackdrop: { image: "" } });
      expect(stage().configs).toHaveLength(told + 3);
      expect(config().backdrop).toEqual({ image: "" });
    });

    it("takes a backdrop anchored to an element React rendered", () => {
      const anchor = createRef<HTMLDivElement>();
      const ui = () => (
        <div ref={anchor}>
          <GlassDropdown glassBackdrop={{ image: "/images/glass.jpg", anchor }} items={ITEMS} />
        </div>
      );
      show(ui());
      // The element is there from the second render on, with React's own fields on it.
      expect(() => show(ui())).not.toThrow();
      expect(config().backdrop?.anchor).toBe(anchor);
    });

    it("is told again when the theme's text changes colour: light glass or dark", () => {
      const themed = (buttonText: string) => (
        <ThemeProvider theme={{ component: { buttonText } }}>
          <GlassDropdown items={ITEMS} />
        </ThemeProvider>
      );
      show(themed("#ffffff"));
      const told = stage().configs.length;
      show(themed("#ffffff"));
      expect(stage().configs).toHaveLength(told);
      show(themed("#101010"));
      expect(stage().configs).toHaveLength(told + 1);
      expect(dropdown().style.getPropertyValue("--lgds-dropdown-text")).toBe("#101010");
    });
  });

  describe("a press of the trigger", () => {
    const at = { x: ROOT.left + 30, y: ROOT.top + 12 };

    it("goes to the stage, which the pointer is kept for", () => {
      render();
      const before = stage().calls.length;
      pointer(trigger(), "pointerdown", { ...at, pointerId: 7 });
      expect(stage().calls.slice(before)).toEqual(["press", `move ${at.x},${at.y}`]);
      expect(captures).toEqual(["capture 7 button"]);
    });

    it("is the stage's alone: the classic look's press has no part in it", () => {
      reduceMotion();
      render({ open: false });
      pointer(trigger(), "pointerdown", at);
      pointer(trigger(), "pointermove", { x: at.x + 40, y: at.y });
      pointer(trigger(), "pointerup", { x: at.x + 40, y: at.y });
      expect(captures).toEqual(["capture 1 button", "release 1"]);
      // What the classic look shows of its own press: nothing was pressed there.
      render({ open: false, surfaceLook: "classic" });
      expect(iconOuter().style.transform).toBe("scale(1)");
    });

    it("leaves the classic look's press alone while it is held, too", () => {
      reduceMotion();
      render({ open: false });
      pointer(trigger(), "pointerdown", at);
      render({ open: false, surfaceLook: "classic" });
      expect(iconOuter().style.transform).toBe("scale(1)");
    });

    it("follows the pointer that pressed, and no other", () => {
      render();
      pointer(trigger(), "pointermove", { x: 1, y: 2, pointerId: 7 });
      pointer(trigger(), "pointerdown", { ...at, pointerId: 7 });
      const before = stage().calls.length;
      pointer(trigger(), "pointermove", { x: 400, y: 90, pointerId: 7 });
      pointer(trigger(), "pointermove", { x: 5, y: 6, pointerId: 8 });
      pointer(trigger(), "pointermove", { x: 410, y: 95, pointerId: 7 });
      expect(stage().calls.slice(before)).toEqual(["move 400,90", "move 410,95"]);
    });

    it.each([["pointerup"], ["pointercancel"], ["lostpointercapture"]])(
      "ends on %s of that pointer",
      (type) => {
        render();
        pointer(trigger(), "pointerdown", { ...at, pointerId: 7 });
        const before = stage().calls.length;
        pointer(trigger(), type, { pointerId: 8 });
        expect(stage().calls.slice(before)).toEqual([]);
        expect(captured.has(7)).toBe(true);

        pointer(trigger(), type, { pointerId: 7 });
        expect(stage().calls.slice(before)).toEqual(["release"]);
        expect(captures).toEqual(["capture 7 button", "release 7"]);
        // It is over: nothing follows, and it does not end twice.
        pointer(trigger(), "pointermove", { x: 400, y: 90, pointerId: 7 });
        pointer(trigger(), type, { pointerId: 7 });
        expect(stage().calls.slice(before)).toEqual(["release"]);
      },
    );

    it("is not one for another button of the mouse", () => {
      render();
      const before = stage().calls.length;
      pointer(trigger(), "pointerdown", { ...at, button: 2 });
      pointer(trigger(), "pointermove", { x: 400, y: 90 });
      pointer(trigger(), "pointerup");
      expect(stage().calls.slice(before)).toEqual([]);
      expect(captures).toEqual([]);
    });

    it("is not one while the menu is open", () => {
      render({ defaultOpen: true });
      const before = stage().calls.length;
      pointer(trigger(), "pointerdown", at);
      pointer(trigger(), "pointermove", { x: 400, y: 90 });
      pointer(trigger(), "pointerup");
      expect(stage().calls.slice(before)).toEqual([]);
      expect(captures).toEqual([]);
    });

    it("still opens the menu on the click that follows", () => {
      render();
      pointer(trigger(), "pointerdown", at);
      pointer(trigger(), "pointerup", at);
      click(trigger());
      expect(expanded()).toBe("true");
    });

    it.each([["Enter"], [" "], ["Spacebar"]])(
      "is one from the keyboard: %j presses, and lets go when it is let go",
      (name) => {
        render({ open: false });
        const before = stage().calls.length;
        key(trigger(), "keydown", name);
        expect(stage().calls.slice(before)).toEqual(["press"]);
        key(trigger(), "keydown", name, true);
        expect(stage().calls.slice(before)).toEqual(["press"]);
        key(trigger(), "keyup", name);
        expect(stage().calls.slice(before)).toEqual(["press", "release"]);
      },
    );

    it.each([["ArrowDown"], ["ArrowUp"], ["Escape"], ["a"], ["Tab"]])("is not one for %j", (name) => {
      render({ open: false });
      const before = stage().calls.length;
      key(trigger(), "keydown", name);
      key(trigger(), "keyup", name);
      expect(stage().calls.slice(before)).toEqual([]);
    });

    it("is let go when the trigger loses focus", () => {
      render({ open: false });
      act(() => trigger().focus());
      key(trigger(), "keydown", "Enter");
      const before = stage().calls.length;
      act(() => trigger().blur());
      expect(stage().calls.slice(before)).toEqual(["release"]);
    });

    it("is the pointer's while the pointer is down: a key let go, or focus lost, does not end it", () => {
      render({ open: false });
      act(() => trigger().focus());
      pointer(trigger(), "pointerdown", at);
      const before = stage().calls.length;
      key(trigger(), "keyup", "Enter");
      act(() => trigger().blur());
      expect(stage().calls.slice(before)).toEqual([]);
      pointer(trigger(), "pointerup");
      expect(stage().calls.slice(before)).toEqual(["release"]);
      // And the keyboard's again once it is up.
      key(trigger(), "keyup", " ");
      expect(stage().calls.slice(before)).toEqual(["release", "release"]);
    });
  });

  describe("where the morph is aimed", () => {
    it("is closed at once when it mounts closed, and the stage is woken", () => {
      menuHeight = 0;
      render();
      expect(morph().aims).toEqual([[false, true]]);
      expect(stage().calls).toEqual(["wake"]);
      // No row was pressed: there is nothing to let go.
      expect(frames.size).toBe(0);
    });

    it("is open at once when it mounts open", () => {
      render({ defaultOpen: true });
      expect(morph().aims).toEqual([[true, true]]);
      // Nothing to wait for: the first frame has the whole menu, and nothing is moving.
      expect(shape()).toEqual({
        body: { x: 0, y: 0, width: 224, height: 160 },
        radius: MENU_RADIUS,
        look: lab.look({ width: 224, height: 160, floating: true }),
      });
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      expect(icon().style.opacity).toBe("0");
      expect(step()).toBe(false);
    });

    it("opens and closes on its springs from then on, waking the stage each time", () => {
      render();
      const before = stage().calls.length;
      click(trigger());
      expect(morph().aims).toEqual([
        [false, true],
        [true, false],
      ]);
      // Told that it no longer presses, then woken.
      expect(stage().calls.slice(before)).toEqual(["configure", "wake"]);
      click(trigger());
      expect(morph().aims.slice(2)).toEqual([[false, false]]);
      expect(stage().calls.slice(before)).toEqual(["configure", "wake", "configure", "wake"]);
    });

    it("follows a controlled `open`", () => {
      render({ open: false });
      render({ open: true });
      render({ open: false });
      expect(morph().aims).toEqual([
        [false, true],
        [true, false],
        [false, false],
      ]);
    });

    it("is not aimed again by a render that neither opens nor closes it", () => {
      render();
      const wakes = stage().calls.filter((call) => call === "wake").length;
      render({ label: "Other" });
      render({ glassTint: "smoke" });
      expect(morph().aims).toEqual([[false, true]]);
      expect(stage().calls.filter((call) => call === "wake")).toHaveLength(wakes);
    });

    it("is there at once under reduced motion", () => {
      render();
      reduceMotion();
      click(trigger());
      click(trigger());
      expect(morph().aims).toEqual([
        [false, true],
        [true, true],
        [false, true],
      ]);
    });

    it("keeps one morph for as long as the dropdown is mounted", () => {
      render();
      click(trigger());
      render({ label: "Other" });
      click(trigger());
      expect(lab.morphs).toHaveLength(1);
    });

    it("wakes the stage when the menu is measured after it was aimed, and when it is measured again", () => {
      menuHeight = 0;
      render();
      expect(stage().calls).toEqual(["wake"]);
      resizeMenu(160);
      expect(stage().calls).toEqual(["wake", "configure", "wake"]);
      // Taller, and no further past the button than it is wide: nothing new for the stage but where it is.
      resizeMenu(200);
      expect(stage().calls).toEqual(["wake", "configure", "wake", "wake"]);
      // The same height again is no news.
      resizeMenu(200);
      expect(stage().calls).toHaveLength(4);
    });
  });

  describe("a frame", () => {
    it("advances the morph by the frame's seconds, and says whether it still moves", () => {
      render();
      expect(step(0.02)).toBe(false);
      click(trigger());
      expect(step(0.004)).toBe(true);
      expect(morph().advances).toEqual([0.02, 0.004]);
      lab.script = { view: view({}), opening: true, moving: false };
      expect(step(0.008)).toBe(false);
      expect(morph().advances).toEqual([0.02, 0.004, 0.008]);
    });

    it("has nothing to say, and writes nothing, before the menu is measured", () => {
      menuHeight = 0;
      render({ defaultOpen: true });
      expect(shape()).toBeNull();
      expect(morph().frames).toEqual([]);
      expect(stage().looks).toEqual([]);
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      expect(icon().style.opacity).toBe("");
    });

    it("asks the morph between the button as the press has it and the menu's box, with the menu's radius", () => {
      render({ placement: "bottom", gap: 6 });
      const pressed = { x: -3, y: -2, width: 54, height: 58 };
      shape(pressed, 27);
      expect(morph().frames).toEqual([
        { button: pressed, panel: { x: -88, y: 6, width: 224, height: 160 }, radius: MENU_RADIUS },
      ]);
      resizeMenu(90);
      shape(pressed, 27);
      expect(last(morph().frames).panel).toEqual({ x: -88, y: 6, width: 224, height: 90 });
    });

    it("leaves the glass to the press while it is still the button", () => {
      render();
      expect(shape()).toBeNull();
      // The menu's content is not there, and the icon is.
      expect(written().opacity).toBe("0");
      expect(icon().style.opacity).toBe("");
      expect(stage().looks).toEqual([]);

      script({ grown: 0, face: 1, content: { alpha: 0 } }, false);
      expect(shape()).toBeNull();
      script({ grown: 1e-9, face: 1, content: { alpha: 0 } }, false);
      expect(shape()).not.toBeNull();
    });

    it("is the morph's body once it grows, with the look between the button's and the floating menu's", () => {
      render({ placement: "bottom", gap: 6 });
      click(trigger());
      const panel = { x: -88, y: 6, width: 224, height: 160 };
      const closed = lab.look({ width: ROOT.width, height: ROOT.height, floating: false })!;
      const open = lab.look({ width: 224, height: 160, floating: true })!;
      expect(closed).not.toEqual(open);
      let grew = 0;
      for (let i = 0; i < 40; i += 1) {
        step();
        const result = shape() as SurfaceShape;
        const expected = morph().real.frame({ button: BUTTON, panel, radius: MENU_RADIUS });
        expect(expected.grown).toBeGreaterThan(0);
        expect(result.body).toEqual(expected.body);
        expect(result.radius).toBe(expected.radius);
        expect(result.look).toEqual(mixGlassSurfaceLook(closed, open, expected.grown));
        expect(result.alpha).toBeUndefined();
        if (expected.grown > 0.2 && expected.grown < 0.8) grew += 1;
      }
      expect(grew).toBeGreaterThan(2);
      // The looks were worked out once: at the element's size not floating, at the menu's floating.
      expect(stage().looks).toEqual([
        { width: ROOT.width, height: ROOT.height, floating: false },
        { width: 224, height: 160, floating: true },
      ]);
    });

    it("is the menu at rest in the end, and the button again after it closes", () => {
      render();
      click(trigger());
      let ran = 0;
      while (step() && ran < 2000) ran += 1;
      expect(ran).toBeGreaterThan(10);
      expect(ran).toBeLessThan(2000);
      const result = shape() as SurfaceShape;
      expect(result.body).toEqual({ x: 0, y: 0, width: 224, height: 160 });
      expect(result.radius).toBe(MENU_RADIUS);
      expect(result.look).toEqual(lab.look({ width: 224, height: 160, floating: true }));
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      expect(icon().style.opacity).toBe("0");

      click(trigger());
      ran = 0;
      while (step() && ran < 2000) ran += 1;
      expect(ran).toBeGreaterThan(10);
      expect(ran).toBeLessThan(2000);
      expect(shape()).toBeNull();
      expect(written().opacity).toBe("0");
      expect(icon().style.opacity).toBe("");
    });

    it("keeps the press's own radius while the glass has barely left the button", () => {
      render();
      script({ grown: 0.00005, radius: 11 });
      expect((shape(BUTTON, 27) as SurfaceShape).radius).toBe(27);
      script({ grown: 0.0001, radius: 11 });
      expect((shape(BUTTON, 27) as SurfaceShape).radius).toBe(11);
      script({ grown: 0.5, radius: 13 });
      expect((shape(BUTTON, 27) as SurfaceShape).radius).toBe(13);
    });

    it("works the looks out again for another size of menu or of button, and after the stage is told anew", () => {
      render();
      script({ grown: 0.5 });
      shape();
      shape();
      expect(stage().looks).toHaveLength(2);

      // The press grew the button.
      shape({ x: -2, y: -2, width: 52, height: 56 });
      expect(stage().looks).toHaveLength(4);
      shape({ x: -2, y: -2, width: 52, height: 57 });
      expect(stage().looks).toHaveLength(6);
      shape({ x: -3, y: -1, width: 52, height: 57 });
      expect(stage().looks).toHaveLength(6);
      shape({ x: -3, y: -1, width: 53, height: 57 });
      expect(stage().looks).toHaveLength(8);

      resizeMenu(200);
      shape({ x: -3, y: -1, width: 53, height: 57 });
      expect(stage().looks.slice(8)).toEqual([
        { width: ROOT.width, height: ROOT.height, floating: false },
        { width: 224, height: 200, floating: true },
      ]);

      // New props for the stage: a look may be another now.
      render({ glassLens: { scaleX: 30 } });
      shape({ x: -3, y: -1, width: 53, height: 57 });
      expect(stage().looks).toHaveLength(12);
      render({ menuWidth: 300 });
      shape({ x: -3, y: -1, width: 53, height: 57 });
      expect(last(stage().looks)).toEqual({ width: 300, height: 200, floating: true });
    });

    it("works the looks out again for a wider menu that reaches no further", () => {
      // Tall and centred: it reaches furthest downwards, whatever its width.
      menuHeight = 500;
      render({ placement: "bottom" });
      script({ grown: 0.5 });
      shape();
      const told = stage().configs.length;
      render({ placement: "bottom", menuWidth: 300 });
      expect(stage().configs).toHaveLength(told);
      shape();
      expect(stage().looks).toEqual([
        { width: ROOT.width, height: ROOT.height, floating: false },
        { width: 224, height: 500, floating: true },
        { width: ROOT.width, height: ROOT.height, floating: false },
        { width: 300, height: 500, floating: true },
      ]);
    });

    it("draws with the stage's own look until the stage can say what its looks are", () => {
      render();
      script({ grown: 0.5 });
      lab.look = () => null;
      expect((shape() as SurfaceShape).look).toBeNull();
      expect(stage().looks).toHaveLength(2);

      // Asked again the next frame.
      const open = resolveSurfaceLook(undefined, { width: 224, height: 160, floating: true })!;
      lab.look = (size) => (size.floating ? open : null);
      expect((shape() as SurfaceShape).look).toBeNull();
      expect(stage().looks).toHaveLength(4);
      lab.look = (size) => (size.floating ? null : open);
      expect((shape() as SurfaceShape).look).toBeNull();

      const closed = resolveSurfaceLook(undefined, { width: 48, height: 52, floating: false })!;
      lab.look = (size) => (size.floating ? open : closed);
      expect((shape() as SurfaceShape).look).toEqual(mixGlassSurfaceLook(closed, open, 0.5));
      expect(stage().looks).toHaveLength(8);
    });

    describe("the trigger's icon", () => {
      it.each([
        [1, ""],
        [0.999, ""],
        [0.9989, "0.999"],
        [0.5, "0.5"],
        [0.12345, "0.123"],
        [0.0004, "0"],
        [0, "0"],
      ])("is as much there as the button's face is: %d", (face, opacity) => {
        render();
        script({ grown: 0.5, face });
        shape();
        expect(icon().style.opacity).toBe(opacity);
        // On the span inside: the one the stage moves with a press.
        expect(iconOuter().style.opacity).toBe("");
      });
    });

    describe("the menu's content", () => {
      it.each([
        [1, ""],
        [0.999, ""],
        [0.9989, "0.999"],
        [0.4567, "0.457"],
        [0.0004, "0"],
        [0, "0"],
      ])("is as much there as the morph says: %d", (alpha, opacity) => {
        render();
        script({ grown: 0.5, content: { alpha } });
        shape();
        expect(written().opacity).toBe(opacity);
      });

      it("is blurred by the morph's blur, and not at all without one", () => {
        render();
        script({ grown: 0.5, content: { blur: 3 } });
        shape();
        expect(written().filter).toBe("blur(3px)");
        script({ grown: 0.5, content: { blur: 0 } });
        shape();
        expect(written().filter).toBe("");
      });

      it("is scaled and moved with the glass", () => {
        render();
        script({ grown: 0.5, content: { scale: 1.12345, x: 12.345, y: -3.2 } });
        shape();
        expect(written().transform).toBe("translate3d(12.35px, -3.20px, 0) scale(1.1235)");
      });

      it.each([
        [{ scale: 1.0004, x: 0.04, y: -0.04 }, ""],
        [{ scale: 0.9996, x: -0.04, y: 0.04 }, ""],
        [{ scale: 1.0006 }, "translate3d(0.00px, 0.00px, 0) scale(1.0006)"],
        [{ scale: 0.9994 }, "translate3d(0.00px, 0.00px, 0) scale(0.9994)"],
        [{ x: 0.06 }, "translate3d(0.06px, 0.00px, 0) scale(1.0000)"],
        [{ x: -0.06 }, "translate3d(-0.06px, 0.00px, 0) scale(1.0000)"],
        [{ y: 0.06 }, "translate3d(0.00px, 0.06px, 0) scale(1.0000)"],
        [{ y: -0.06 }, "translate3d(0.00px, -0.06px, 0) scale(1.0000)"],
        // Right at the edge of as good as there, and a hair past it.
        [{ x: 0.05 }, "translate3d(0.05px, 0.00px, 0) scale(1.0000)"],
        [{ y: 0.05 }, "translate3d(0.00px, 0.05px, 0) scale(1.0000)"],
        [{ x: 0.0502 }, "translate3d(0.05px, 0.00px, 0) scale(1.0000)"],
        [{ y: -0.0502 }, "translate3d(0.00px, -0.05px, 0) scale(1.0000)"],
        [{ scale: 1.000502 }, "translate3d(0.00px, 0.00px, 0) scale(1.0005)"],
        [{ scale: 1.00049 }, ""],
        [{ x: 0.0499, y: 0.0499 }, ""],
      ])("is left where the layout has it once it is as good as there: %j", (content, transform) => {
        render();
        script({ grown: 0.5, content });
        shape();
        expect(written().transform).toBe(transform);
      });

      it("is not clipped once the opening glass is the whole menu", () => {
        render();
        script({ grown: 0.998 }, true);
        shape();
        expect(written().clipPath).toBe("");
        script({ grown: 1.02 }, true);
        shape();
        expect(written().clipPath).toBe("");

        // Short of it, clipped.
        script({ grown: 0.9979 }, true);
        shape();
        expect(written().clipPath).toBe("inset(0.00px 0.00px 0.00px 0.00px round 18.00px)");
        // And on its way back, from the first frame.
        script({ grown: 1 }, false);
        shape();
        expect(written().clipPath).toBe("inset(0.00px 0.00px 0.00px 0.00px round 18.00px)");
      });

      it("is clipped to the glass, in the content's own px: the glass's box taken back through the transform", () => {
        render({ placement: "bottom", gap: 6 });
        // The glass, 120 x 90, scaled content pinned to the middle of its top edge.
        script({
          grown: 0.4,
          radius: 20,
          body: { x: -40, y: 4, width: 120, height: 90 },
          content: { scale: 1.1, x: 8, y: -2 },
        });
        shape();
        expect(written().transform).toBe("translate3d(8.00px, -2.00px, 0) scale(1.1000)");
        // 120 / 1.1 wide about the middle of 224, 90 / 1.1 tall from the top of 160, radius 20 / 1.1.
        expect(written().clipPath).toBe("inset(0.00px 57.45px 78.18px 57.45px round 18.18px)");

        script({
          grown: 0.4,
          radius: 20,
          body: { x: -40, y: 4, width: 120, height: 90 },
          content: { scale: 0.8, x: -30, y: 14 },
        });
        shape();
        expect(written().clipPath).toBe("inset(0.00px 37.00px 47.50px 37.00px round 25.00px)");
      });

      it("is clipped to where the glass is when the content is left where the layout has it", () => {
        render();
        // As good as there: the transform is dropped, the glass is still a hair off.
        script({
          grown: 0.9,
          radius: 20,
          body: { x: 12, y: 0, width: 200, height: 150 },
          content: { scale: 1.0003, x: 0.03, y: 0.04 },
        });
        shape();
        expect(written().transform).toBe("");
        expect(written().clipPath).toBe("inset(0.04px 11.97px 9.96px 12.03px round 20.00px)");
      });

      it("is clipped to the glass in every frame of the real morph, opening and closing", () => {
        render({ placement: "bottom", gap: 6 });
        const panel = { x: -88, y: 6, width: 224, height: 160 };
        let clipped = 0;
        const check = () => {
          const now = morph().real.frame({ button: BUTTON, panel, radius: MENU_RADIUS });
          const clip = /^inset\((.+)px (.+)px (.+)px (.+)px round (.+)px\)$/.exec(written().clipPath);
          if (!clip) {
            expect(written().clipPath).toBe("");
            expect(now.grown).toBeGreaterThanOrEqual(0.998);
            return;
          }
          clipped += 1;
          const [top, right, bottom, left, radius] = clip.slice(1).map(Number);
          const moved = /^translate3d\((.+)px, (.+)px, 0\) scale\((.+)\)$/.exec(written().transform);
          const [x, y, scale] = moved ? moved.slice(1).map(Number) : [0, 0, 1];
          // The clip's box, through the transform (about the middle of the top edge), in the dropdown's px.
          const through = {
            left: panel.x + panel.width / 2 + x + (left - panel.width / 2) * scale,
            right: panel.x + panel.width / 2 + x + (panel.width - right - panel.width / 2) * scale,
            top: panel.y + y + top * scale,
            bottom: panel.y + y + (panel.height - bottom) * scale,
          };
          expect(through.left).toBeCloseTo(now.body.x, 1);
          expect(through.right).toBeCloseTo(now.body.x + now.body.width, 1);
          expect(through.top).toBeCloseTo(now.body.y, 1);
          expect(through.bottom).toBeCloseTo(now.body.y + now.body.height, 1);
          expect(radius * scale).toBeCloseTo(now.radius, 1);
        };
        click(trigger());
        for (let i = 0; i < 60; i += 1) {
          step();
          shape();
          check();
        }
        expect(clipped).toBeGreaterThan(10);
        click(trigger());
        clipped = 0;
        for (let i = 0; i < 60; i += 1) {
          step();
          shape();
          check();
        }
        expect(clipped).toBe(60);
      });

      it("is written only when it changes", () => {
        render();
        const writes = vi.spyOn(CSSStyleDeclaration.prototype, "opacity", "set");
        script({ grown: 0.5, face: 0.5, content: { alpha: 0.4 } });
        shape();
        const once = writes.mock.calls.length;
        expect(once).toBeGreaterThan(0);
        shape();
        shape();
        expect(writes.mock.calls.length).toBe(once);
        script({ grown: 0.5, face: 0.5, content: { alpha: 0.6 } });
        shape();
        expect(writes.mock.calls.length).toBe(once + 1);
      });
    });
  });

  describe("a press of a row", () => {
    const middle = (index: number) => ({ x: ROW.left + ROW.width / 2, y: rowTop(index) + ROW.height / 2 });
    /** The row's transform as the library's press machine has it after the same frames. */
    function reference(run: (machine: ReturnType<typeof createGlassSurfacePressMachine>) => void): string {
      const machine = createGlassSurfacePressMachine({ scale: 0.98, pullLimit: 4 });
      machine.size(ROW.width, ROW.height);
      let body: SurfaceBody = { x: 0, y: 0, width: ROW.width, height: ROW.height };
      run({
        ...machine,
        advance(dt) {
          const frame = machine.advance(dt);
          body = frame.body;
          return frame;
        },
      });
      return surfaceFaceTransform(body, ROW.width, ROW.height);
    }
    /** `count` frames of 16 ms from rest. */
    const advance = (machine: { advance(dt: number): unknown }, count: number) => {
      machine.advance(1 / 60);
      for (let i = 1; i < count; i += 1) machine.advance(0.016);
    };

    it("is a press that gives a little and is pulled a few px: the reference's row", () => {
      render({ defaultOpen: true });
      expect(lab.machines).toHaveLength(1);
      expect(lab.machines[0]).toMatchObject({
        scale: 0.98,
        pullLimit: GLASS_SURFACE_PRESS_MOTION.actionLimit,
      });
      expect(GLASS_SURFACE_PRESS_MOTION.actionLimit).toBe(4);
      expect(lab.machines[0].reducedMotion?.()).toBe(false);
      reduceMotion();
      expect(lab.machines[0].reducedMotion?.()).toBe(true);
    });

    it("shrinks the row under the pointer about its middle", () => {
      render({ defaultOpen: true });
      pointer(rows()[1], "pointerdown", middle(1));
      expect(rows()[1].style.transform).toBe("");
      flushFrames(5);
      expect(rows()[1].style.transform).toBe(
        reference((machine) => {
          machine.press();
          machine.move({ x: ROW.width / 2, y: ROW.height / 2 });
          advance(machine, 5);
        }),
      );
      expect(rows()[1].style.transform).toMatch(/^translate3d\(0px, 0px, 0\) scale\(0\.9\d+, 0\.9\d+\)$/);
      settle();
      expect(rows()[1].style.transform).toBe("translate3d(0px, 0px, 0) scale(0.98, 0.98)");
      expect(rows()[0].style.transform).toBe("");
    });

    it("is pulled towards the pointer, by no more than a few px", () => {
      render({ defaultOpen: true });
      const from = { x: ROW.left + 20, y: rowTop(0) + 30 };
      pointer(rows()[0], "pointerdown", from);
      flushFrames(3);
      expect(rows()[0].style.transform).toBe(
        reference((machine) => {
          machine.press();
          machine.move({ x: 20, y: 30 });
          advance(machine, 3);
        }),
      );
      // At rest under the pointer: the next move starts it again.
      settle();
      pointer(document, "pointermove", { x: from.x + 400, y: from.y + 300 });
      flushFrames(120);
      const pulled = reference((machine) => {
        machine.press();
        machine.move({ x: 420, y: 330 });
        for (let i = 0; i < 600; i += 1) machine.advance(0.016);
      });
      expect(rows()[0].style.transform).toBe(pulled);
      const [dx, dy] = /^translate3d\((.+)px, (.+)px, 0\)/.exec(pulled)!.slice(1).map(Number);
      expect(dx).toBeGreaterThan(1);
      expect(dx).toBeLessThan(6);
      expect(dy).toBeGreaterThan(1);
      expect(dy).toBeLessThan(6);
    });

    it("takes the pointer's place from where the row is on the page, from the press on", () => {
      render({ defaultOpen: true });
      // Past its top left corner (a row drawn larger than it is laid out): pulled up and to the left.
      pointer(rows()[3], "pointerdown", { x: ROW.left - 50, y: rowTop(3) - 40 });
      settle();
      const first = reference((machine) => {
        machine.press();
        machine.move({ x: -50, y: -40 });
        for (let i = 0; i < 600; i += 1) machine.advance(0.016);
      });
      expect(rows()[3].style.transform).toBe(first);
      expect(first).toMatch(/^translate3d\(-\d\.\d+px, -\d\.\d+px, 0\)/);

      // Past the opposite corner: down and to the right.
      pointer(document, "pointermove", { x: ROW.left + ROW.width + 60, y: rowTop(3) + ROW.height + 50 });
      flushFrames(120);
      const second = reference((machine) => {
        machine.press();
        machine.move({ x: ROW.width + 60, y: ROW.height + 50 });
        for (let i = 0; i < 600; i += 1) machine.advance(0.016);
      });
      expect(rows()[3].style.transform).toBe(second);
      expect(second).toMatch(/^translate3d\(\d\.\d+px, \d\.\d+px, 0\)/);
    });

    it("keeps what is on a row that is pressed again before it has sprung back", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      settle();
      pointer(document, "pointerup", middle(0));
      flushFrames(2);
      const springing = rows()[0].style.transform;
      expect(springing).not.toBe("");
      pointer(rows()[0], "pointerdown", middle(0));
      expect(rows()[0].style.transform).toBe(springing);
      settle();
      expect(rows()[0].style.transform).toBe("translate3d(0px, 0px, 0) scale(0.98, 0.98)");
    });

    it("is the row's, whatever in the row is pressed", () => {
      render({ defaultOpen: true });
      pointer(rows()[1].firstElementChild!, "pointerdown", middle(1));
      settle();
      expect(rows()[1].style.transform).toBe("translate3d(0px, 0px, 0) scale(0.98, 0.98)");
    });

    it("springs back when the pointer is let go, and leaves nothing on the row", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      settle();
      pointer(document, "pointerup", middle(0));
      expect(frames.size).toBeGreaterThan(0);
      flushFrames(2);
      expect(rows()[0].style.transform).not.toBe("translate3d(0px, 0px, 0) scale(0.98, 0.98)");
      settle();
      expect(rows()[0].style.transform).toBe("");
      // Let go: the pointer is no longer followed.
      pointer(document, "pointermove", { x: 900, y: 900 });
      expect(frames.size).toBe(0);
    });

    it("springs back when the press is cancelled", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      settle();
      pointer(document, "pointercancel", middle(0));
      settle();
      expect(rows()[0].style.transform).toBe("");
    });

    it("is let go when the menu closes under it", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      settle();
      expect(rows()[0].style.transform).not.toBe("");
      key(menu(), "keydown", "Escape");
      expect(expanded()).toBe("false");
      settle();
      expect(rows()[0].style.transform).toBe("");
    });

    it("moves to another row, leaving nothing on the one before", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      flushFrames(4);
      expect(rows()[0].style.transform).not.toBe("");
      pointer(document, "pointerup", middle(0));
      // Before the first has sprung back.
      pointer(rows()[1], "pointerdown", middle(1));
      expect(rows()[0].style.transform).toBe("");
      settle();
      expect(rows()[0].style.transform).toBe("");
      expect(rows()[1].style.transform).toBe("translate3d(0px, 0px, 0) scale(0.98, 0.98)");
    });

    it("is not for a row that is disabled, nor for the menu around the rows", () => {
      render({ defaultOpen: true });
      pointer(rows()[2], "pointerdown", middle(2));
      // A tremor, and letting go: nothing was pressed, so nothing moves.
      pointer(document, "pointermove", { x: middle(2).x + 1, y: middle(2).y });
      expect(frames.size).toBe(0);
      pointer(document, "pointerup", { x: middle(2).x + 1, y: middle(2).y });
      expect(frames.size).toBe(0);

      pointer(menu(), "pointerdown", { x: ROOT.left + 2, y: ROOT.top + 2 });
      pointer(document, "pointermove", { x: ROOT.left + 3, y: ROOT.top + 2 });
      pointer(document, "pointerup", { x: ROOT.left + 3, y: ROOT.top + 2 });
      expect(frames.size).toBe(0);
      expect(rows().map((row) => row.style.transform)).toEqual(["", "", "", ""]);
    });

    it("is off with materialDeformation off", () => {
      render({ defaultOpen: true, materialDeformation: false });
      pointer(rows()[0], "pointerdown", middle(0));
      pointer(document, "pointermove", { x: 900, y: 900 });
      expect(frames.size).toBe(0);
      pointer(document, "pointerup");
      expect(rows()[0].style.transform).toBe("");
    });

    it("is not there in the classic look", () => {
      render({ defaultOpen: true, surfaceLook: "classic" });
      pointer(rows()[0], "pointerdown", middle(0));
      pointer(document, "pointermove", { x: middle(0).x + 1, y: middle(0).y });
      expect(frames.size).toBe(0);
      pointer(document, "pointerup");
      expect(rows()[0].style.transform).toBe("");
    });

    it("only lights up under reduced motion: the row keeps its place", () => {
      reduceMotion();
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", { x: ROW.left + 5, y: rowTop(0) + 5 });
      flushFrames(6);
      expect(rows()[0].style.transform).toBe("");
      pointer(document, "pointerup");
      settle();
      expect(rows()[0].style.transform).toBe("");
    });

    it("stops with the dropdown", () => {
      render({ defaultOpen: true });
      pointer(rows()[0], "pointerdown", middle(0));
      flushFrames(3);
      expect(glassTicker.size).toBe(1);
      unmount();
      expect(glassTicker.size).toBe(0);
    });
  });

  describe("the classic look, as it was", () => {
    /** The icon's scale under a full press. */
    const PRESSED = `scale(${1 - (1 - DROPDOWN_PRESS_ICON_SCALE) * 1})`;

    it("presses with its own machinery: the icon gives under the pointer", async () => {
      reduceMotion();
      render({ surfaceLook: "classic", open: false });
      expect(iconOuter().style.transform).toBe("scale(1)");
      expect(iconOuter().style.opacity).toBe("1");
      pointer(trigger(), "pointerdown", { x: ROOT.left + 20, y: ROOT.top + 20 });
      expect(PRESSED).not.toBe("scale(1)");
      expect(iconOuter().style.transform).toBe(PRESSED);
      pointer(trigger(), "pointermove", { x: ROOT.left + 22, y: ROOT.top + 20 });
      pointer(trigger(), "pointerup", { x: ROOT.left + 22, y: ROOT.top + 20 });
      expect(captures).toEqual(["capture 1 button", "release 1"]);
      // Held a moment after it is let go, then back.
      expect(iconOuter().style.transform).toBe(PRESSED);
      await flushTimers(150);
      expect(iconOuter().style.transform).toBe("scale(1)");
      expect(lab.stages).toEqual([]);
    });

    it("presses under a key, and lets go a moment after the key does", async () => {
      reduceMotion();
      render({ surfaceLook: "classic", open: false });
      key(trigger(), "keydown", "Enter");
      expect(iconOuter().style.transform).toBe(PRESSED);
      await flushTimers(150);
      expect(iconOuter().style.transform).toBe(PRESSED);
      key(trigger(), "keyup", "Enter");
      await flushTimers(150);
      expect(iconOuter().style.transform).toBe("scale(1)");
      expect(lab.stages).toEqual([]);
    });

    it("lets go of a key's press at once when the trigger loses focus", () => {
      reduceMotion();
      render({ surfaceLook: "classic", open: false });
      act(() => trigger().focus());
      key(trigger(), "keydown", " ");
      expect(iconOuter().style.transform).toBe(PRESSED);
      act(() => trigger().blur());
      expect(iconOuter().style.transform).toBe("scale(1)");
    });

    it.each([["pointercancel"], ["lostpointercapture"]])("ends its press on %s", (type) => {
      reduceMotion();
      render({ surfaceLook: "classic", open: false });
      pointer(trigger(), "pointerdown", { x: ROOT.left + 20, y: ROOT.top + 20 });
      expect(captured.has(1)).toBe(true);
      expect(iconOuter().style.transform).toBe(PRESSED);
      pointer(trigger(), type);
      if (type === "pointercancel") expect(captured.has(1)).toBe(false);
      expect(iconOuter().style.transform).toBe("scale(1)");
      expect(lab.stages).toEqual([]);
    });

    it("hides its icon behind the open menu", () => {
      render({ surfaceLook: "classic", open: false });
      expect(iconOuter().style.opacity).toBe("1");
      render({ surfaceLook: "classic", open: true });
      expect(iconOuter().style.opacity).toBe("0");
    });

    it("lets its goo be pulled by the trigger, where there is a compositor for it", () => {
      const drawn: unknown[] = [];
      lab.compositor = {
        register: () => ({ update: (frame) => drawn.push(frame), destroy: () => undefined }),
      };
      render({ surfaceLook: "classic", open: false, glassBackdrop: { image: "/images/glass.jpg" } });
      expect(host.querySelector("canvas")).not.toBeNull();
      expect(lab.stages).toEqual([]);

      const from = { x: ROOT.left + 24, y: ROOT.top + 26 };
      pointer(trigger(), "pointerdown", from);
      pointer(trigger(), "pointermove", { x: from.x + 60, y: from.y });
      flushFrames(40);
      // The icon rides a part of the way the glass is pulled, on the span inside.
      const pulled = /^translate\(([\d.]+)px, 0px\)$/.exec(icon().style.transform);
      expect(pulled, icon().style.transform).not.toBeNull();
      const dx = Number(pulled![1]) / DROPDOWN_TRIGGER_GRAB_CONTENT_FACTOR;
      expect(dx).toBeGreaterThan(1);
      expect(dx).toBeLessThanOrEqual(8);
      expect(drawn.length).toBeGreaterThan(0);

      pointer(trigger(), "pointerup", { x: from.x + 60, y: from.y });
      settle();
      expect(icon().style.transform).toBe("");
    });
  });

  describe("the menu, as in the classic look", () => {
    beforeEach(() => {
      lab.fakeStage = false;
    });

    it("renders a wired-up menu trigger (haspopup/expanded/controls/label)", () => {
      render({ label: "Open actions" });
      expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
      expect(expanded()).toBe("false");
      expect(trigger().getAttribute("aria-label")).toBe("Open actions");
      expect(menu().getAttribute("aria-label")).toBe("Open actions");
      expect(trigger().getAttribute("aria-controls")).toBe(menu().id);
      expect(rows()).toHaveLength(ITEMS.length);
      expect(rows()[2].getAttribute("aria-disabled")).toBe("true");
    });

    it("opens and closes on trigger clicks (uncontrolled)", () => {
      const onOpenChange = vi.fn();
      render({ onOpenChange });

      click(trigger());
      expect(expanded()).toBe("true");
      expect(menu().getAttribute("data-open")).toBe("true");
      expect(onOpenChange).toHaveBeenLastCalledWith(true);

      click(trigger());
      expect(expanded()).toBe("false");
      expect(menu().getAttribute("data-open")).toBe("false");
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
    });

    it("ArrowDown opens and focuses the first enabled item; ArrowUp the last", async () => {
      render();
      key(trigger(), "keydown", "ArrowDown");
      expect(expanded()).toBe("true");
      await flushTimers();
      expect(document.activeElement).toBe(rows()[0]);

      key(menu(), "keydown", "Escape");
      key(trigger(), "keydown", "ArrowUp");
      await flushTimers();
      expect(document.activeElement).toBe(rows()[3]);
    });

    it.each([["Enter"], [" "]])(
      "%j opens and focuses the first item, and letting go leaves it open",
      async (name) => {
        render();
        key(trigger(), "keydown", name);
        expect(expanded()).toBe("true");
        await flushTimers();
        expect(document.activeElement).toBe(rows()[0]);
        key(trigger(), "keyup", name);
        expect(expanded()).toBe("true");
      },
    );

    it("moves focus from the trigger into an open menu with the arrows", () => {
      render({ defaultOpen: true });
      key(trigger(), "keydown", "ArrowDown");
      expect(document.activeElement).toBe(rows()[0]);
      key(trigger(), "keydown", "ArrowUp");
      expect(document.activeElement).toBe(rows()[3]);
      key(trigger(), "keydown", "Escape");
      expect(expanded()).toBe("false");
    });

    it("cycles with ArrowDown/ArrowUp skipping disabled items, Home/End jump", async () => {
      render();
      key(trigger(), "keydown", "ArrowDown");
      await flushTimers();
      const items = rows();

      key(menu(), "keydown", "ArrowDown");
      expect(document.activeElement).toBe(items[1]);
      // items[2] is disabled: skipped.
      key(menu(), "keydown", "ArrowDown");
      expect(document.activeElement).toBe(items[3]);
      key(menu(), "keydown", "ArrowDown");
      expect(document.activeElement).toBe(items[0]);
      key(menu(), "keydown", "ArrowUp");
      expect(document.activeElement).toBe(items[3]);
      key(menu(), "keydown", "Home");
      expect(document.activeElement).toBe(items[0]);
      key(menu(), "keydown", "End");
      expect(document.activeElement).toBe(items[3]);
    });

    it("Escape closes and restores focus to the trigger", async () => {
      render();
      key(trigger(), "keydown", "ArrowDown");
      await flushTimers();

      key(menu(), "keydown", "Escape");
      expect(expanded()).toBe("false");
      expect(document.activeElement).toBe(trigger());
    });

    it("Tab closes without trapping focus", () => {
      render();
      click(trigger());
      key(menu(), "keydown", "Tab");
      expect(expanded()).toBe("false");
    });

    it("closes on outside pointerdown", () => {
      render();
      click(trigger());
      expect(expanded()).toBe("true");
      pointer(document.body, "pointerdown");
      expect(expanded()).toBe("false");
    });

    it("ignores pointerdown inside the menu, and on the glass itself", () => {
      render();
      click(trigger());
      pointer(rows()[0], "pointerdown", { x: ROW.left + 4, y: rowTop(0) + 4 });
      pointer(document, "pointerup");
      expect(expanded()).toBe("true");
      pointer(dropdown().querySelector(`.${surfaceGlassClassName}`)!, "pointerdown");
      expect(expanded()).toBe("true");
    });

    it("selecting an item fires callbacks, closes, and restores focus", () => {
      const onSelect = vi.fn();
      const itemSelect = vi.fn();
      const items: GlassDropdownItem[] = [
        { id: "one", label: "One", onSelect: itemSelect },
        { id: "two", label: "Two" },
      ];
      render({ items, onSelect });
      click(trigger());

      click(rows()[0]);
      expect(itemSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(items[0]);
      expect(expanded()).toBe("false");
      expect(document.activeElement).toBe(trigger());
    });

    it("does not select disabled items", () => {
      const onSelect = vi.fn();
      render({ onSelect });
      click(trigger());

      click(rows()[2]);
      expect(onSelect).not.toHaveBeenCalled();
      expect(expanded()).toBe("true");
    });

    it("controlled mode follows the open prop and only emits intents", () => {
      const onOpenChange = vi.fn();
      render({ onOpenChange, open: false });

      click(trigger());
      expect(onOpenChange).toHaveBeenLastCalledWith(true);
      // The parent has not flipped the prop: still closed.
      expect(expanded()).toBe("false");

      render({ onOpenChange, open: true });
      expect(expanded()).toBe("true");
      expect(menu().getAttribute("data-open")).toBe("true");

      click(rows()[0]);
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(expanded()).toBe("true");

      render({ onOpenChange, open: false });
      expect(expanded()).toBe("false");
    });

    it("respects defaultOpen, with the menu over the trigger", () => {
      render({ defaultOpen: true });
      expect(expanded()).toBe("true");
      expect(menu().getAttribute("data-open")).toBe("true");
      expect(menu().style.top).toBe("0px");
      expect(menu().style.left).toBe("0px");
      expect(menu().style.width).toBe("224px");
    });

    it("has no hover treatment: pointer enter and leave change nothing", () => {
      render();
      pointer(trigger(), "pointerover");
      pointer(trigger(), "pointerout");
      expect(trigger().getAttribute("data-hovered")).toBeNull();
      expect(expanded()).toBe("false");
    });

    it("a sub-3px press on an item stays a pure click and selects it", () => {
      const onSelect = vi.fn();
      render({ onSelect });
      click(trigger());
      const item = rows()[0];

      // Press with a tiny tremor (2px), below the engage threshold.
      pointer(item, "pointerdown", { x: 400, y: 150 });
      pointer(document, "pointermove", { x: 402, y: 150 });
      pointer(document, "pointerup", { x: 402, y: 150 });
      click(item);

      expect(onSelect).toHaveBeenCalledWith(ITEMS[0]);
      expect(expanded()).toBe("false");
    });

    it("a >3px drag on the menu is not a tap: the moved release does not select", async () => {
      const onSelect = vi.fn();
      render({ onSelect });
      click(trigger());
      const item = rows()[0];

      pointer(item, "pointerdown", { x: 400, y: 150 });
      pointer(document, "pointermove", { x: 420, y: 160 });
      pointer(document, "pointerup", { x: 420, y: 160 });
      // The browser still fires a click at the release point; it must be swallowed.
      click(item);

      expect(onSelect).not.toHaveBeenCalled();
      expect(expanded()).toBe("true");

      // The suppression is one-shot: a plain follow-up click selects normally.
      pointer(item, "pointerdown", { x: 400, y: 150 });
      pointer(document, "pointerup", { x: 400, y: 150 });
      click(item);
      expect(onSelect).toHaveBeenCalledWith(ITEMS[0]);
      await flushTimers();
    });

    it("lifts the whole dropdown over its neighbours while the menu is out, and not at rest", async () => {
      render();
      const root = trigger().parentElement as HTMLElement;
      expect(root.style.zIndex).toBe("");
      click(trigger());
      expect(root.style.zIndex).toBe("5");
      key(menu(), "keydown", "Escape");
      // Still out while it closes.
      expect(root.style.zIndex).toBe("5");
      await flushTimers(400);
      expect(root.style.zIndex).toBe("");
    });

    it("a drag on the menu's own padding moves nothing: there is no lens to deform, and no row under it", () => {
      render();
      click(trigger());
      const before = { frames: frames.size, ticking: glassTicker.size };
      const transform = menu().style.transform;

      pointer(menu(), "pointerdown", { x: 400, y: 150 });
      pointer(document, "pointermove", { x: 430, y: 150 });
      pointer(document, "pointermove", { x: 460, y: 170 });
      // The classic look's grab would have joined the frame loop by now.
      expect({ frames: frames.size, ticking: glassTicker.size }).toEqual(before);
      pointer(document, "pointerup", { x: 460, y: 170 });
      expect({ frames: frames.size, ticking: glassTicker.size }).toEqual(before);
      expect(menu().style.transform).toBe(transform);
    });

    it("closing mid-drag drops the gesture cleanly", () => {
      render();
      click(trigger());

      pointer(menu(), "pointerdown", { x: 400, y: 150 });
      pointer(document, "pointermove", { x: 430, y: 150 });
      key(menu(), "keydown", "Escape");
      expect(expanded()).toBe("false");

      // The document listeners are gone: later pointer traffic is inert.
      const before = frames.size;
      expect(() => {
        pointer(document, "pointermove", { x: 500, y: 300 });
        pointer(document, "pointerup", { x: 500, y: 300 });
      }).not.toThrow();
      expect(frames.size).toBe(before);
    });
  });

  describe("on the real stage, in jsdom", () => {
    beforeEach(() => {
      lab.fakeStage = false;
    });

    const glass = () => dropdown().querySelector<HTMLElement>(`.${surfaceGlassClassName}`);
    const box = (element: HTMLElement) => ({
      left: parseFloat(element.style.left),
      top: parseFloat(element.style.top),
      width: parseFloat(element.style.width),
      height: parseFloat(element.style.height),
    });

    it("puts its glass first in the dropdown, as the stand-in where glass cannot be drawn", () => {
      render();
      expect(dropdown().firstElementChild).toBe(glass());
      expect(dropdown().querySelectorAll(`.${surfaceGlassClassName}`)).toHaveLength(1);
      expect(glass()!.classList.contains("lg-glass-node")).toBe(true);
      // Its stand-in is shown: nothing took its place.
      expect(glass()!.querySelector<HTMLElement>(".lg-glass-surface")!.style.display).toBe("");
      settle();
      // The button's box.
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: ROOT.width, height: ROOT.height });
    });

    it("opens to the whole menu with its content there, and closes back to the button", () => {
      render();
      settle();
      expect(written().opacity).toBe("0");

      click(trigger());
      flushFrames(8);
      // On its way: larger than the button, with the content coming in.
      expect(box(glass()!).width).toBeGreaterThan(ROOT.width);
      expect(written().opacity).not.toBe("");
      expect(written().clipPath).toMatch(/^inset\(/);
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      expect(getComputedStyle(menu()).visibility).toBe("visible");
      expect(menu().getAttribute("data-open")).toBe("true");
      expect(icon().style.opacity).toBe("0");

      click(trigger());
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: ROOT.width, height: ROOT.height });
      expect(written().opacity).toBe("0");
      expect(icon().style.opacity).toBe("");
      expect(expanded()).toBe("false");
    });

    it("is the whole menu from the first frame when it mounts open", () => {
      render({ defaultOpen: true });
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
    });

    it("is there at once under reduced motion", () => {
      reduceMotion();
      render();
      click(trigger());
      flushFrames(1);
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
      expect(written()).toEqual({ transform: "", opacity: "", filter: "", clipPath: "" });
      click(trigger());
      flushFrames(1);
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: ROOT.width, height: ROOT.height });
      settle();
    });

    it("grows under a press of the trigger, with its icon, and comes back", () => {
      render({ open: false });
      settle();
      pointer(trigger(), "pointerdown", { x: ROOT.left + 24, y: ROOT.top + 26 });
      settle();
      expect(box(glass()!).width).toBeGreaterThan(ROOT.width + 2);
      expect(icon().style.transform).toMatch(/^translate3d\(.+\) scale\(1\.\d+, 1\.\d+\)$/);
      pointer(trigger(), "pointerup");
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: ROOT.width, height: ROOT.height });
      expect(icon().style.transform).toBe("");
    });

    it("lets a press go when the menu opens over the button", () => {
      render();
      settle();
      key(trigger(), "keydown", "Enter");
      expect(expanded()).toBe("true");
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
      expect(icon().style.transform).toBe("");
      key(trigger(), "keyup", "Enter");
      settle();
      expect(expanded()).toBe("true");
    });

    it("draws the menu where it is measured to be after it opened", () => {
      menuHeight = 0;
      render({ defaultOpen: true });
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: ROOT.width, height: ROOT.height });
      resizeMenu(120);
      settle();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 120 });
    });

    it("takes its glass away with it", () => {
      render();
      flushFrames(3);
      const element = glass()!;
      render({ surfaceLook: "classic" });
      expect(element.isConnected).toBe(false);
      expect(glass()).toBeNull();
      render();
      expect(glass()).not.toBeNull();
      expect(glass()).not.toBe(element);
      unmount();
      expect(document.querySelector(`.${surfaceGlassClassName}`)).toBeNull();
    });

    // DISCREPANCY: GlassDropdown/index.tsx, the stage's `shape` hook reads `stage.look(...)`
    // (the line `const closed = stage.look({ width: root.offsetWidth, ...`), and `createSurfaceStage`
    // draws once before it returns, so before `const stage` is assigned. At mount the menu is
    // not measured yet and `shape` leaves early; when the stage is made later with the morph
    // past 0 (the look comes back from "classic" after the menu was open in the glass look),
    // it throws "Cannot access 'stage' before initialization" in the layout effect, and React
    // takes the whole tree down.
    it("comes back from the classic look with the menu it had open", () => {
      render({ defaultOpen: true });
      settle();
      render({ defaultOpen: true, surfaceLook: "classic" });
      let thrown: unknown;
      try {
        render({ defaultOpen: true });
      } catch (error) {
        thrown = error;
      }
      // What the half-made stage left in the frame loop.
      flushFrames(3);
      errors.length = 0;
      expect(thrown).toBeUndefined();
      expect(host.querySelector("[role='menu']")).not.toBeNull();
      expect(box(glass()!)).toEqual({ left: 0, top: 0, width: 224, height: 160 });
    });
  });
});
