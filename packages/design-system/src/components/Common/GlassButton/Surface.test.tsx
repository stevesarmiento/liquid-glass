import * as React from "react";
import { act, useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { glassTicker } from "liquid-glass";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassButton from "./index";
import { buttonGlobalCss } from "./styles";
import GlassButtonSurface, { TINTED_BUTTON_COLOR_AMOUNT } from "./Surface";
import type { GlassButtonProps } from "./types";
import { GLASS_BUTTON_SIZE_PRESETS } from "../sizes";
import defaultTheme from "../../../constants/defaultTheme";
import {
  surfaceGlassGlobalCss,
  type SurfaceStageConfig,
  type SurfaceStageElements,
} from "../../../lib/surfaceGlass";
import { resetReducedMotionForTests } from "../../../lib/thumbLens";

/**
 * The button in the glass look, through its public entry. Most of these
 * tests give it a stage that writes down what it is told, to see what the
 * component makes of its props and its events; the last ones give it the
 * real stage, press machine and glass node. jsdom has no layout, canvas or
 * PointerEvent: boxes are stubbed, canvases have no context (so the node
 * shows its stand-in), and pointer events are plain events with the fields
 * the handlers read. Frames and the clock are turned by hand.
 */

interface FakeStage {
  elements: SurfaceStageElements;
  initial: SurfaceStageConfig;
  calls: Array<[string, ...unknown[]]>;
  destroyed: number;
}

const stageMock = vi.hoisted(() => ({
  real: false,
  stages: [] as FakeStage[],
}));

/** The global stylesheets asked for, by id: they are injected once a page, so the page cannot say who asked. */
const sheets = vi.hoisted(() => ({ asked: [] as Array<[string, string]> }));

vi.mock("../../../lib/globalCss", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/globalCss")>();
  return {
    ...actual,
    useGlobalCssOnce: (id: string, cssText: string) => {
      sheets.asked.push([id, cssText]);
      actual.useGlobalCssOnce(id, cssText);
    },
  };
});

vi.mock("../../../lib/surfaceGlass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/surfaceGlass")>();
  return {
    ...actual,
    createSurfaceStage: (elements: SurfaceStageElements, config: SurfaceStageConfig) => {
      if (stageMock.real) return actual.createSurfaceStage(elements, config);
      const stage: FakeStage = { elements, initial: config, calls: [], destroyed: 0 };
      stageMock.stages.push(stage);
      return {
        pressed: false,
        configure: (next: SurfaceStageConfig) => stage.calls.push(["configure", next]),
        press: () => stage.calls.push(["press"]),
        move: (x: number, y: number) => stage.calls.push(["move", x, y]),
        release: () => stage.calls.push(["release"]),
        wake: () => stage.calls.push(["wake"]),
        look: () => null,
        destroy: () => {
          stage.destroyed += 1;
        },
      };
    },
  };
});

/** React's `<Activity>` (19.2 and later): hides a tree, taking its effects down and keeping its DOM. */
const Activity = (React as unknown as Record<string, unknown>).Activity as
  | ((props: { mode: "visible" | "hidden"; children: ReactNode }) => ReactElement)
  | undefined;

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const ACCENT = defaultTheme.component.accent;
const MD = GLASS_BUTTON_SIZE_PRESETS.md;
/** What a plain `<GlassButton>` gives its stage. */
const PLAIN: SurfaceStageConfig = {
  look: undefined,
  material: "regular",
  floating: false,
  color: null,
  colorAmount: TINTED_BUTTON_COLOR_AMOUNT,
  radius: MD.radius,
  optics: undefined,
  surfaceBlur: undefined,
  tint: undefined,
  standInTint: "frost",
  standInClassName: "lgds-button__lens-glass",
  backdrop: undefined,
  renderer: "auto",
  reach: 0,
  scene: undefined,
  presses: true,
  enabled: true,
  held: false,
};

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let errors: unknown[][];
/** Pointer capture, as a browser keeps it: jsdom has none. */
let capture: { held: Set<number>; set: number[]; released: number[]; on: Element[] };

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
function settle(limit = 900): void {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    flushFrames();
    ran += 1;
  }
  expect(frames.size, "the button never came to rest").toBe(0);
}

function pointer(
  element: Element,
  type: string,
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {},
): Event {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    clientX: init.clientX ?? 250,
    clientY: init.clientY ?? 60,
    button: init.button ?? 0,
    pointerId: init.pointerId ?? 1,
  });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

function key(element: Element, type: "keydown" | "keyup", value: string, repeat = false): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent(type, { key: value, repeat, bubbles: true, cancelable: true }));
  });
}

/** Focus leaving the element, the way React hears it. */
function blur(element: Element): void {
  act(() => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("GlassButton, glass look", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;

  beforeEach(() => {
    stageMock.real = false;
    stageMock.stages.length = 0;
    sheets.asked.length = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    frames = new Map();
    frameId = 0;
    clock = 5000;
    errors = [];
    capture = { held: new Set(), set: [], released: [], on: [] };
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
    Object.assign(HTMLElement.prototype, {
      setPointerCapture(this: Element, id: number) {
        capture.held.add(id);
        capture.set.push(id);
        capture.on.push(this);
      },
      releasePointerCapture(this: Element, id: number) {
        capture.held.delete(id);
        capture.released.push(id);
        capture.on.push(this);
      },
      hasPointerCapture(id: number) {
        return capture.held.has(id);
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
    expect(glassTicker.size, "the button left something in the frame loop").toBe(0);
    expect(errors, "something was logged as an error").toEqual([]);
    const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
    delete prototype.setPointerCapture;
    delete prototype.releasePointerCapture;
    delete prototype.hasPointerCapture;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetReducedMotionForTests();
  });

  function render(ui: ReactElement): void {
    act(() => root.render(ui));
  }
  function unmount(): void {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
  }

  const button = () => host.querySelector<HTMLButtonElement>("button")!;
  const label = () => host.querySelector<HTMLElement>("[data-lgds-button-face]")!;
  const stage = () => stageMock.stages[stageMock.stages.length - 1]!;
  const calls = (name?: string) => stage().calls.filter((call) => name === undefined || call[0] === name);
  /** What the stage was told after it was made: the configs of every `configure`. */
  const configured = () => calls("configure").map((call) => call[1] as SurfaceStageConfig);
  /** What the button gives the stage it is mounted with. */
  const configOf = (props: Partial<GlassButtonProps>): SurfaceStageConfig => {
    render(<GlassButton {...props}>Save</GlassButton>);
    const config = stage().initial;
    unmount();
    root = createRoot(host);
    mounted = true;
    return config;
  };

  describe("which look", () => {
    it("is glass by default: one body of glass under the label, and no layers of the classic look", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(button().getAttribute("data-lgds-button-look")).toBe("glass");
      expect(host.querySelector("[data-lgds-button-grab]")).toBeNull();
      // The button holds its label; the stage puts the glass in.
      expect(button().children).toHaveLength(1);
      expect(button().firstElementChild).toBe(label());
      expect(stageMock.stages).toHaveLength(1);
      expect(stage().elements.host).toBe(button());
      expect(stage().elements.face).toBe(label());
      expect(stage().elements.motion).toBeUndefined();
    });

    it.each([["glass" as const], [{ frost: 4 }], [{}]])("is glass for surfaceLook=%j", (surfaceLook) => {
      render(<GlassButton surfaceLook={surfaceLook}>Save</GlassButton>);
      expect(button().getAttribute("data-lgds-button-look")).toBe("glass");
      expect(host.querySelector("[data-lgds-button-grab]")).toBeNull();
      expect(stageMock.stages).toHaveLength(1);
    });

    it("is the classic one when asked for, with no stage", () => {
      render(<GlassButton surfaceLook="classic">Save</GlassButton>);
      expect(button()).not.toBeNull();
      expect(host.querySelector("[data-lgds-button-look]")).toBeNull();
      expect(host.querySelector("[data-lgds-button-grab]")).not.toBeNull();
      expect(stageMock.stages).toHaveLength(0);
    });

    it("changes look when the prop does, keeping nothing of the other", () => {
      render(<GlassButton surfaceLook="classic">Save</GlassButton>);
      render(<GlassButton>Save</GlassButton>);
      expect(button().getAttribute("data-lgds-button-look")).toBe("glass");
      expect(host.querySelector("[data-lgds-button-grab]")).toBeNull();
      expect(stageMock.stages).toHaveLength(1);
      render(<GlassButton surfaceLook="classic">Save</GlassButton>);
      expect(host.querySelector("[data-lgds-button-look]")).toBeNull();
      expect(stage().destroyed).toBe(1);
      expect(stageMock.stages).toHaveLength(1);
    });

    it.each([["classic" as const], ["glass" as const], [{ frost: 4 }]])(
      "does not pass surfaceLook=%j, the engine mode or the press highlight on to the DOM",
      (surfaceLook) => {
        render(
          <GlassButton
            active
            engineMode="auto"
            fullWidth
            glassLens={{ chroma: 1 }}
            glassSurfaceBlur={2}
            glassTint="rose"
            pressHighlight="additive"
            renderer="canvas"
            surfaceLook={surfaceLook}
          >
            Save
          </GlassButton>,
        );
        const html = host.innerHTML.toLowerCase();
        for (const name of [
          "surfacelook",
          "enginemode",
          "presshighlight",
          "glasslens",
          "glasstint",
          "fullwidth",
        ]) {
          expect(html, name).not.toContain(name);
        }
        expect(html).not.toContain("[object object]");
      },
    );

    it("gives the button element only what a button takes", () => {
      render(
        <GlassButton
          active
          engineMode="auto"
          glassBackdrop={{ image: "/a.png" }}
          glassLens={{ chroma: 1 }}
          glassSurfaceBlur={2}
          glassTint="rose"
          loading={false}
          pressHighlight="additive"
          renderer="webgl"
          size="lg"
          surfaceLook={{ frost: 4 }}
          variant="tinted"
        >
          Save
        </GlassButton>,
      );
      expect(
        Array.from(button().attributes)
          .map((attribute) => attribute.name)
          .sort(),
      ).toEqual(["class", "data-lgds-button-look", "style", "type"]);
    });
  });

  describe("the element", () => {
    it("is a button of type button, with its children in the label", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(button().tagName).toBe("BUTTON");
      expect(button().getAttribute("type")).toBe("button");
      expect(button().disabled).toBe(false);
      expect(button().hasAttribute("aria-busy")).toBe(false);
      expect(label().textContent).toBe("Save");
      expect(label().children).toHaveLength(1);
      expect(label().firstElementChild!.tagName).toBe("SPAN");
    });

    it("takes a type, a class, and whatever else a button takes", () => {
      render(
        <GlassButton aria-label="Save it" className="mine" data-test="x" id="save" type="submit">
          Save
        </GlassButton>,
      );
      expect(button().getAttribute("type")).toBe("submit");
      expect(button().classList.contains("mine")).toBe(true);
      expect(button().getAttribute("aria-label")).toBe("Save it");
      expect(button().getAttribute("data-test")).toBe("x");
      expect(button().id).toBe("save");
      // Still the glass look, whatever was spread on it.
      expect(button().getAttribute("data-lgds-button-look")).toBe("glass");
    });

    it("carries its size, its corners and its colours as CSS variables", () => {
      render(<GlassButton>Save</GlassButton>);
      const style = button().style;
      expect(style.getPropertyValue("--lgds-button-accent")).toBe(ACCENT);
      expect(style.getPropertyValue("--lgds-button-font-size")).toBe(`${MD.fontSize}px`);
      expect(style.getPropertyValue("--lgds-button-height")).toBe(`${MD.height}px`);
      expect(style.getPropertyValue("--lgds-button-padding-x")).toBe(`${MD.paddingX}px`);
      expect(style.getPropertyValue("--lgds-button-radius")).toBe(`${MD.radius}px`);
      expect(style.getPropertyValue("--lgds-button-text")).toBe(defaultTheme.component.buttonText);
    });

    it.each([["sm" as const], ["md" as const], ["lg" as const], ["xl" as const]])(
      "is the %s size when asked",
      (size) => {
        const preset = GLASS_BUTTON_SIZE_PRESETS[size];
        render(<GlassButton size={size}>Save</GlassButton>);
        const style = button().style;
        expect(style.getPropertyValue("--lgds-button-font-size")).toBe(`${preset.fontSize}px`);
        expect(style.getPropertyValue("--lgds-button-height")).toBe(`${preset.height}px`);
        expect(style.getPropertyValue("--lgds-button-padding-x")).toBe(`${preset.paddingX}px`);
        expect(style.getPropertyValue("--lgds-button-radius")).toBe(`${preset.radius}px`);
        expect(stage().initial.radius).toBe(preset.radius);
      },
    );

    it("lets the caller's style go over its own", () => {
      render(
        <GlassButton style={{ "--lgds-button-height": "60px", marginTop: 4 } as React.CSSProperties}>
          Save
        </GlassButton>,
      );
      expect(button().style.getPropertyValue("--lgds-button-height")).toBe("60px");
      expect(button().style.marginTop).toBe("4px");
      expect(button().style.getPropertyValue("--lgds-button-radius")).toBe(`${MD.radius}px`);
    });

    it("takes its colours from the theme", () => {
      render(
        <ThemeProvider theme={{ component: { accent: "#ff0000", buttonText: "#111827" } }}>
          <GlassButton>Save</GlassButton>
        </ThemeProvider>,
      );
      expect(button().style.getPropertyValue("--lgds-button-accent")).toBe("#ff0000");
      expect(button().style.getPropertyValue("--lgds-button-text")).toBe("#111827");
    });

    it("puts its own and the glass's stylesheets in the page", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(sheets.asked).toEqual([
        ["lgds-button", buttonGlobalCss],
        ["lgds-surface-glass", surfaceGlassGlobalCss],
      ]);
      expect(document.head.querySelector('style[data-lgds-global="lgds-button"]')?.textContent).toBe(
        buttonGlobalCss,
      );
      const sheet = document.head.querySelector('style[data-lgds-global="lgds-surface-glass"]');
      expect(sheet?.textContent).toBe(surfaceGlassGlobalCss);
      expect(sheet?.textContent).toContain(".lgds-surface-glass.lg-glass-node");
    });

    it("is as wide as its content, or as its container when asked", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(getComputedStyle(button()).width).toBe("auto");
      render(<GlassButton fullWidth={false}>Save</GlassButton>);
      expect(getComputedStyle(button()).width).toBe("auto");
      render(<GlassButton fullWidth>Save</GlassButton>);
      expect(getComputedStyle(button()).width).toBe("100%");
    });

    it.each([["glass" as const], ["tinted" as const], ["ghost" as const]])(
      "has its label in the theme's text colour as a %s button",
      (variant) => {
        render(<GlassButton variant={variant}>Save</GlassButton>);
        expect(getComputedStyle(button()).getPropertyValue("--lgds-button-label")).toBe(
          "var(--lgds-button-text)",
        );
      },
    );

    it("is named for the dev tools", () => {
      expect(GlassButtonSurface.displayName).toBe("GlassButtonSurface");
    });
  });

  describe("what the stage is given", () => {
    it("is regular glass that presses, for a plain button", () => {
      expect(configOf({})).toEqual(PLAIN);
      expect(configOf({ variant: "glass" })).toEqual(PLAIN);
    });

    it("is clear glass for a ghost button", () => {
      expect(configOf({ variant: "ghost" })).toEqual({ ...PLAIN, material: "clear", standInTint: "clear" });
    });

    it("is regular glass under the theme's accent for a tinted button", () => {
      expect(TINTED_BUTTON_COLOR_AMOUNT).toBe(1);
      expect(configOf({ variant: "tinted" })).toEqual({
        ...PLAIN,
        color: ACCENT,
        colorAmount: TINTED_BUTTON_COLOR_AMOUNT,
        standInTint: { color: ACCENT, opacity: 0.26, borderOpacity: 0.5 },
      });

      render(
        <ThemeProvider theme={{ component: { accent: "#ff0000" } }}>
          <GlassButton variant="tinted">Save</GlassButton>
        </ThemeProvider>,
      );
      expect(stage().initial.color).toBe("#ff0000");
      expect(stage().initial.standInTint).toEqual({ color: "#ff0000", opacity: 0.26, borderOpacity: 0.5 });
    });

    it("has no colour over glass that is not tinted, whatever the accent", () => {
      render(
        <ThemeProvider theme={{ component: { accent: "#ff0000" } }}>
          <GlassButton variant="ghost">Save</GlassButton>
        </ThemeProvider>,
      );
      expect(stage().initial.color).toBeNull();
      expect(stage().initial.standInTint).toBe("clear");
    });

    it("is never handed the classic look: rendered with it directly, the surface is still glass", () => {
      render(<GlassButtonSurface surfaceLook="classic">Save</GlassButtonSurface>);
      expect(button().getAttribute("data-lgds-button-look")).toBe("glass");
      expect(stage().initial).toEqual(PLAIN);
      expect(host.innerHTML.toLowerCase()).not.toContain("surfacelook");
    });

    it("has the look as it is given, and none for the default", () => {
      const settings = { frost: 4, material: "clear" as const };
      expect(configOf({ surfaceLook: settings }).look).toBe(settings);
      expect(configOf({ surfaceLook: "glass" }).look).toBe("glass");
      expect(configOf({}).look).toBeUndefined();
    });

    it("has the caller's lens as its optics, and only that: not the size's own", () => {
      const lens = { chroma: 2, scaleX: 14 };
      expect(configOf({ glassLens: lens }).optics).toBe(lens);
      for (const size of ["sm", "md", "lg", "xl"] as const) {
        expect(configOf({ size }).optics, size).toBeUndefined();
      }
    });

    it("rounds the corners by the lens's radius, else by the size's", () => {
      expect(configOf({ glassLens: { radius: 6 } }).radius).toBe(6);
      expect(configOf({ glassLens: { radius: 0 } }).radius).toBe(0);
      expect(configOf({ glassLens: { radius: 6 }, size: "xl" }).radius).toBe(6);
      expect(configOf({ glassLens: { chroma: 1 }, size: "xl" }).radius).toBe(26);
      expect(configOf({ size: "sm" }).radius).toBe(15);
      expect(configOf({ size: "md" }).radius).toBe(19);
      expect(configOf({ size: "lg" }).radius).toBe(22);

      render(<GlassButton glassLens={{ radius: 6 }}>Save</GlassButton>);
      expect(button().style.getPropertyValue("--lgds-button-radius")).toBe("6px");
    });

    it("has the surface blur as it is given", () => {
      expect(configOf({ glassSurfaceBlur: 4 }).surfaceBlur).toBe(4);
      expect(configOf({ glassSurfaceBlur: "6px" }).surfaceBlur).toBe("6px");
      expect(configOf({ glassSurfaceBlur: 0 }).surfaceBlur).toBe(0);
    });

    it("lays the caller's tint over the glass, and over the stand-in instead of the variant's", () => {
      expect(configOf({ glassTint: "rose" })).toEqual({ ...PLAIN, tint: "rose", standInTint: "rose" });
      const tint = { color: "#00c454", opacity: 0.4 };
      const tinted = configOf({ glassTint: tint, variant: "tinted" });
      expect(tinted.tint).toBe(tint);
      expect(tinted.standInTint).toBe(tint);
      expect(tinted.color).toBe(ACCENT);
      expect(configOf({ glassTint: "rose", variant: "ghost" }).standInTint).toBe("rose");
    });

    it("has the backdrop as it is given", () => {
      const backdrop = { image: "/hero.png", anchor: { current: null } };
      expect(configOf({ glassBackdrop: backdrop }).backdrop).toBe(backdrop);
    });

    it.each([
      ["canvas", "canvas"],
      ["webgl", "webgl"],
      ["auto", "auto"],
      ["svg", "auto"],
      ["dom", "auto"],
      [undefined, "auto"],
    ])("draws with renderer=%j as %j", (renderer, drawn) => {
      expect(configOf({ renderer: renderer as GlassButtonProps["renderer"] }).renderer).toBe(drawn);
    });

    it("lets presses in unless it is disabled or loading", () => {
      expect(configOf({}).enabled).toBe(true);
      expect(configOf({ disabled: false, loading: false }).enabled).toBe(true);
      expect(configOf({ disabled: true }).enabled).toBe(false);
      expect(configOf({ loading: true }).enabled).toBe(false);
      expect(configOf({ disabled: true, loading: true }).enabled).toBe(false);
      // It is still a surface that presses.
      expect(configOf({ disabled: true }).presses).toBe(true);
    });

    it("is held for as long as it is active", () => {
      expect(configOf({ active: true }).held).toBe(true);
      expect(configOf({ active: false }).held).toBe(false);
      expect(configOf({}).held).toBe(false);
      expect(configOf({ active: "yes" as never }).held).toBe(false);
      // Held although presses are not let in.
      expect(configOf({ active: true, disabled: true })).toMatchObject({ held: true, enabled: false });
    });

    it("is the same whatever the size, but for the corners", () => {
      const { radius: _radius, ...rest } = PLAIN;
      for (const size of ["sm", "lg", "xl"] as const) {
        expect(configOf({ size })).toEqual({ ...rest, radius: GLASS_BUTTON_SIZE_PRESETS[size].radius });
      }
    });
  });

  describe("when the stage is made and told", () => {
    it("is made once, by the time the parent's layout effects run, and kept across renders", () => {
      const seen: number[] = [];
      function Parent({ children }: { children: string }) {
        useLayoutEffect(() => {
          seen.push(stageMock.stages.length);
        }, []);
        return <GlassButton>{children}</GlassButton>;
      }
      render(<Parent>Save</Parent>);
      expect(seen).toEqual([1]);
      render(<Parent>Saved</Parent>);
      render(<Parent>Save again</Parent>);
      expect(stageMock.stages).toHaveLength(1);
      expect(stage().destroyed).toBe(0);
      expect(label().textContent).toBe("Save again");
    });

    it("is not told again by a render with the same props", () => {
      const props: Partial<GlassButtonProps> = {
        glassSurfaceBlur: 2,
        glassTint: "rose",
        size: "lg",
        variant: "tinted",
      };
      render(<GlassButton {...props}>Save</GlassButton>);
      render(<GlassButton {...props}>Save</GlassButton>);
      render(<GlassButton {...props}>Saved</GlassButton>);
      render(
        <GlassButton {...props} aria-label="Save" className="other" onClick={() => undefined}>
          Saved
        </GlassButton>,
      );
      expect(stage().calls).toEqual([]);
    });

    it("is not told again by a new object with the same content", () => {
      render(
        <GlassButton
          glassBackdrop={{ image: "/hero.png", anchor: { current: null } }}
          glassLens={{ chroma: 2, radius: 9 }}
          glassTint={{ color: "#00c454", opacity: 0.4 }}
          surfaceLook={{ frost: 4, appearance: "dark" }}
        >
          Save
        </GlassButton>,
      );
      render(
        <GlassButton
          glassBackdrop={{ image: "/hero.png", anchor: { current: document.body } }}
          glassLens={{ chroma: 2, radius: 9 }}
          glassTint={{ color: "#00c454", opacity: 0.4 }}
          surfaceLook={{ frost: 4, appearance: "dark" }}
        >
          Save
        </GlassButton>,
      );
      expect(stage().calls).toEqual([]);
    });

    it.each<[string, Partial<GlassButtonProps>, Partial<SurfaceStageConfig>]>([
      ["the variant", { variant: "ghost" }, { material: "clear", standInTint: "clear" }],
      ["the size", { size: "xl" }, { radius: 26 }],
      ["disabled", { disabled: true }, { enabled: false }],
      ["loading", { loading: true }, { enabled: false }],
      ["active", { active: true }, { held: true }],
      ["the look", { surfaceLook: { frost: 4 } }, { look: { frost: 4 } }],
      ["the lens", { glassLens: { chroma: 2 } }, { optics: { chroma: 2 } }],
      ["the lens's radius", { glassLens: { radius: 7 } }, { optics: { radius: 7 }, radius: 7 }],
      ["the surface blur", { glassSurfaceBlur: 3 }, { surfaceBlur: 3 }],
      ["the tint", { glassTint: "rose" }, { tint: "rose", standInTint: "rose" }],
      ["the renderer", { renderer: "canvas" }, { renderer: "canvas" }],
      ["the backdrop's image", { glassBackdrop: { image: "/b.png" } }, { backdrop: { image: "/b.png" } }],
    ])(
      "is told once, by the time the parent's layout effects run, when %s changes",
      (_name, props, change) => {
        const seen: number[] = [];
        function Parent(given: Partial<GlassButtonProps>) {
          useLayoutEffect(() => {
            seen.push(configured().length);
          });
          return <GlassButton {...given}>Save</GlassButton>;
        }
        render(<Parent />);
        render(<Parent {...props} />);
        expect(configured()).toEqual([{ ...PLAIN, ...change }]);
        expect(seen).toEqual([0, 1]);
        render(<Parent {...props} />);
        expect(configured()).toHaveLength(1);
        // And once more when it changes back.
        render(<Parent />);
        expect(configured()).toHaveLength(2);
        expect(configured()[1]).toEqual(PLAIN);
        expect(stageMock.stages).toHaveLength(1);
      },
    );

    it("is told the config of the render it is told in", () => {
      render(<GlassButton>Save</GlassButton>);
      render(
        <GlassButton active size="sm" variant="ghost">
          Save
        </GlassButton>,
      );
      render(<GlassButton variant="tinted">Save</GlassButton>);
      expect(configured()).toEqual([
        { ...PLAIN, held: true, radius: 15, material: "clear", standInTint: "clear" },
        { ...PLAIN, color: ACCENT, standInTint: { color: ACCENT, opacity: 0.26, borderOpacity: 0.5 } },
      ]);
    });

    it("is told when the backdrop's image changes, and not when only its anchor does", () => {
      const first = { image: "/a.png", anchor: { current: null } };
      render(<GlassButton glassBackdrop={first}>Save</GlassButton>);
      render(
        <GlassButton glassBackdrop={{ image: "/a.png", anchor: { current: document.body } }}>
          Save
        </GlassButton>,
      );
      expect(stage().calls).toEqual([]);
      const second = { image: "/b.png", anchor: { current: null } };
      render(<GlassButton glassBackdrop={second}>Save</GlassButton>);
      expect(configured()).toHaveLength(1);
      expect(configured()[0]!.backdrop).toBe(second);
      render(<GlassButton>Save</GlassButton>);
      expect(configured()).toHaveLength(2);
      expect(configured()[1]!.backdrop).toBeUndefined();
    });

    it("is told when a backdrop goes, even one with no image to name", () => {
      render(<GlassButton glassBackdrop={{ image: "" }}>Save</GlassButton>);
      render(<GlassButton>Save</GlassButton>);
      expect(configured()).toEqual([PLAIN]);
    });

    it("is told when the label's colour changes: it decides between light and dark glass", () => {
      const themed = (buttonText: string) => (
        <ThemeProvider theme={{ component: { buttonText } }}>
          <GlassButton>Save</GlassButton>
        </ThemeProvider>
      );
      render(themed("#ffffff"));
      render(themed("#ffffff"));
      expect(stage().calls).toEqual([]);
      render(themed("#111827"));
      expect(configured()).toEqual([PLAIN]);
    });

    it("is told when the size changes although the corners stay: the box is another", () => {
      render(
        <GlassButton glassLens={{ radius: 8 }} size="md">
          Save
        </GlassButton>,
      );
      render(
        <GlassButton glassLens={{ radius: 8 }} size="lg">
          Save
        </GlassButton>,
      );
      expect(configured()).toEqual([{ ...PLAIN, radius: 8, optics: { radius: 8 } }]);
    });

    it("is destroyed when the button unmounts, once", () => {
      render(<GlassButton>Save</GlassButton>);
      const made = stage();
      expect(made.destroyed).toBe(0);
      unmount();
      expect(made.destroyed).toBe(1);
      expect(stageMock.stages).toHaveLength(1);
    });
  });

  describe("a pointer", () => {
    it("presses where it goes down, and keeps its moves coming to the button", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { pointerId: 7, clientX: 231, clientY: 52 });
      expect(stage().calls).toEqual([["press"], ["move", 231, 52]]);
      expect(capture.set).toEqual([7]);
      expect(capture.on).toEqual([button()]);
    });

    it("captures the pointer on the button, wherever on it the press lands", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(label().firstElementChild!, "pointerdown", { pointerId: 7 });
      expect(stage().calls.map((call) => call[0])).toEqual(["press", "move"]);
      expect(capture.set).toEqual([7]);
      pointer(label(), "pointerup", { pointerId: 7 });
      expect(capture.released).toEqual([7]);
      // Taken and let go on the button itself, not on the part of it that was hit.
      expect(capture.on).toEqual([button(), button()]);
    });

    it("moves the press with the pointer that began it", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { pointerId: 7 });
      pointer(button(), "pointermove", { pointerId: 7, clientX: 300, clientY: 90 });
      pointer(button(), "pointermove", { pointerId: 7, clientX: -40, clientY: 12 });
      expect(calls("move").slice(1)).toEqual([
        ["move", 300, 90],
        ["move", -40, 12],
      ]);
    });

    it("ignores the moves of another pointer, and moves with no press", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointermove", { pointerId: 7, clientX: 300 });
      expect(stage().calls).toEqual([]);
      pointer(button(), "pointerdown", { pointerId: 7 });
      pointer(button(), "pointermove", { pointerId: 8, clientX: 300 });
      expect(calls("move")).toHaveLength(1);
    });

    it.each([["pointerup"], ["pointercancel"], ["lostpointercapture"]])("lets go on %s, once", (type) => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { pointerId: 7 });
      expect(capture.held.has(7)).toBe(true);
      pointer(button(), type, { pointerId: 7 });
      expect(calls("release")).toHaveLength(1);
      expect(capture.released).toEqual([7]);
      // However the same press is reported to end again.
      pointer(button(), "pointerup", { pointerId: 7 });
      pointer(button(), "pointercancel", { pointerId: 7 });
      pointer(button(), "lostpointercapture", { pointerId: 7 });
      expect(calls("release")).toHaveLength(1);
      // And its moves are no longer the press's.
      pointer(button(), "pointermove", { pointerId: 7, clientX: 300 });
      expect(calls("move")).toHaveLength(1);
    });

    it.each([["pointerup"], ["pointercancel"], ["lostpointercapture"]])(
      "does not let go on the %s of another pointer",
      (type) => {
        render(<GlassButton>Save</GlassButton>);
        pointer(button(), "pointerdown", { pointerId: 7 });
        pointer(button(), type, { pointerId: 8 });
        expect(calls("release")).toEqual([]);
        expect(capture.released).toEqual([]);
        pointer(button(), "pointermove", { pointerId: 7, clientX: 300 });
        expect(calls("move")).toHaveLength(2);
      },
    );

    it("does not let go for an end with no press", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerup");
      pointer(button(), "pointercancel");
      pointer(button(), "lostpointercapture");
      expect(stage().calls).toEqual([]);
    });

    it("presses again after a press has ended", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { pointerId: 7 });
      pointer(button(), "pointerup", { pointerId: 7 });
      pointer(button(), "pointerdown", { pointerId: 9 });
      pointer(button(), "pointerup", { pointerId: 9 });
      expect(stage().calls.map((call) => call[0])).toEqual([
        "press",
        "move",
        "release",
        "press",
        "move",
        "release",
      ]);
      expect(capture.set).toEqual([7, 9]);
      expect(capture.released).toEqual([7, 9]);
    });

    it("presses with the main button only", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { button: 1 });
      pointer(button(), "pointerdown", { button: 2 });
      pointer(button(), "pointermove");
      expect(stage().calls).toEqual([]);
      expect(capture.set).toEqual([]);
    });

    it("does not press when the caller's handler prevented it", () => {
      const onPointerDown = vi.fn((event: React.PointerEvent) => event.preventDefault());
      render(<GlassButton onPointerDown={onPointerDown}>Save</GlassButton>);
      pointer(button(), "pointerdown");
      pointer(button(), "pointermove");
      expect(onPointerDown).toHaveBeenCalledTimes(1);
      expect(stage().calls).toEqual([]);
      expect(capture.set).toEqual([]);
    });

    it.each([
      ["disabled", { disabled: true }],
      ["loading", { loading: true }],
    ])("does not press while %s", (_name, props) => {
      render(<GlassButton {...props}>Save</GlassButton>);
      pointer(button(), "pointerdown");
      pointer(button(), "pointermove", { clientX: 300 });
      pointer(button(), "pointerup");
      expect(stage().calls).toEqual([]);
      expect(capture.set).toEqual([]);
    });

    it("calls the caller's handlers as well, with the event", () => {
      const handlers = {
        onPointerDown: vi.fn(),
        onPointerMove: vi.fn(),
        onPointerUp: vi.fn(),
        onPointerCancel: vi.fn(),
        onLostPointerCapture: vi.fn(),
      };
      render(<GlassButton {...handlers}>Save</GlassButton>);
      pointer(button(), "pointerdown", { pointerId: 7 });
      pointer(button(), "pointermove", { pointerId: 7 });
      // Another pointer's too: they are the caller's to see.
      pointer(button(), "pointermove", { pointerId: 8 });
      pointer(button(), "pointerup", { pointerId: 7 });
      pointer(button(), "pointercancel", { pointerId: 7 });
      pointer(button(), "lostpointercapture", { pointerId: 7 });
      expect(handlers.onPointerDown).toHaveBeenCalledTimes(1);
      expect(handlers.onPointerMove).toHaveBeenCalledTimes(2);
      expect(handlers.onPointerUp).toHaveBeenCalledTimes(1);
      expect(handlers.onPointerCancel).toHaveBeenCalledTimes(1);
      expect(handlers.onLostPointerCapture).toHaveBeenCalledTimes(1);
      expect(handlers.onPointerDown.mock.calls[0]![0].pointerId).toBe(7);
      expect(handlers.onPointerUp.mock.calls[0]![0].target).toBe(button());
      // The press went on as it would without them.
      expect(stage().calls.map((call) => call[0])).toEqual(["press", "move", "move", "release"]);
    });

    it("lets the caller see the press end before its own handler runs", () => {
      const order: string[] = [];
      render(
        <GlassButton
          onPointerDown={() => order.push(`down ${calls("press").length}`)}
          onPointerMove={() => order.push(`move ${calls("move").length}`)}
          onPointerUp={() => order.push(`up ${calls("release").length}`)}
        >
          Save
        </GlassButton>,
      );
      pointer(button(), "pointerdown");
      pointer(button(), "pointermove");
      pointer(button(), "pointerup");
      // The caller's down handler runs first, so that it can prevent the press.
      expect(order).toEqual(["down 0", "move 2", "up 1"]);
    });

    it("forgets its pointer when it unmounts", () => {
      render(<GlassButton>Save</GlassButton>);
      const made = stage();
      const element = button();
      pointer(element, "pointerdown", { pointerId: 7 });
      unmount();
      expect(made.destroyed).toBe(1);
      // An end that arrives late lets nothing go.
      element.dispatchEvent(Object.assign(new Event("pointerup", { bubbles: true }), { pointerId: 7 }));
      expect(made.calls.filter((call) => call[0] === "release")).toEqual([]);
    });
  });

  describe.skipIf(!Activity)("hidden by React, with its effects taken down and its element kept", () => {
    const view = (mode: "visible" | "hidden") => {
      const Hides = Activity!;
      return (
        <Hides mode={mode}>
          <GlassButton>Save</GlassButton>
        </Hides>
      );
    };

    it("destroys its stage, and makes a new one when it is shown again", () => {
      render(view("visible"));
      const first = stage();
      render(view("hidden"));
      expect(first.destroyed).toBe(1);
      expect(stageMock.stages).toHaveLength(1);
      render(view("visible"));
      expect(stageMock.stages).toHaveLength(2);
      expect(stage().destroyed).toBe(0);
      expect(stage().elements.host).toBe(button());
      expect(stage().initial).toEqual(PLAIN);
    });

    it("tells the stage it destroyed nothing more: a focused button that is hidden loses focus", () => {
      render(view("visible"));
      const first = stage();
      key(button(), "keydown", " ");
      expect(first.calls).toEqual([["press"]]);
      render(view("hidden"));
      blur(button());
      key(button(), "keyup", " ");
      key(button(), "keydown", "Enter");
      key(button(), "keyup", "Enter");
      expect(first.calls).toEqual([["press"]]);
      expect(stageMock.stages).toHaveLength(1);
    });

    it("forgets the pointer that was pressing it", () => {
      render(view("visible"));
      pointer(button(), "pointerdown", { pointerId: 7 });
      render(view("hidden"));
      blur(button());
      render(view("visible"));
      expect(stage().calls).toEqual([]);
      // The pointer of before no longer keeps a key's press from ending.
      key(button(), "keydown", " ");
      key(button(), "keyup", " ");
      expect(stage().calls).toEqual([["press"], ["release"]]);
      key(button(), "keydown", " ");
      blur(button());
      expect(stage().calls).toEqual([["press"], ["release"], ["press"], ["release"]]);
      // And its own moves and end are nobody's.
      pointer(button(), "pointermove", { pointerId: 7 });
      pointer(button(), "pointerup", { pointerId: 7 });
      expect(stage().calls).toHaveLength(4);
    });
  });

  describe("the keyboard", () => {
    it.each([[" "], ["Enter"], ["Spacebar"]])(
      "presses on %j going down, and lets go when it comes up",
      (value) => {
        render(<GlassButton>Save</GlassButton>);
        key(button(), "keydown", value);
        expect(stage().calls).toEqual([["press"]]);
        key(button(), "keyup", value);
        expect(stage().calls).toEqual([["press"], ["release"]]);
      },
    );

    it("does not press on any other key", () => {
      render(<GlassButton>Save</GlassButton>);
      for (const value of ["a", "Tab", "Escape", "ArrowDown", "Shift"]) {
        key(button(), "keydown", value);
        key(button(), "keyup", value);
      }
      expect(stage().calls).toEqual([]);
    });

    it("presses once for a key that is held down and repeats", () => {
      render(<GlassButton>Save</GlassButton>);
      key(button(), "keydown", " ");
      key(button(), "keydown", " ", true);
      key(button(), "keydown", " ", true);
      expect(calls("press")).toHaveLength(1);
      // A repeat alone is no press either.
      key(button(), "keyup", " ");
      key(button(), "keydown", "Enter", true);
      expect(calls("press")).toHaveLength(1);
    });

    it("does not press when the caller's handler prevented it", () => {
      const onKeyDown = vi.fn((event: React.KeyboardEvent) => event.preventDefault());
      render(<GlassButton onKeyDown={onKeyDown}>Save</GlassButton>);
      key(button(), "keydown", " ");
      expect(onKeyDown).toHaveBeenCalledTimes(1);
      expect(stage().calls).toEqual([]);
    });

    it("keeps a pointer's press when a key comes up", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown");
      key(button(), "keydown", " ");
      key(button(), "keyup", " ");
      key(button(), "keyup", "Enter");
      expect(calls("release")).toEqual([]);
      pointer(button(), "pointerup");
      expect(calls("release")).toHaveLength(1);
      // With the pointer up, a key lets go again.
      key(button(), "keyup", " ");
      expect(calls("release")).toHaveLength(2);
    });

    it("lets go when the button loses focus: its key will come up somewhere else", () => {
      const onBlur = vi.fn();
      render(<GlassButton onBlur={onBlur}>Save</GlassButton>);
      key(button(), "keydown", " ");
      blur(button());
      expect(stage().calls).toEqual([["press"], ["release"]]);
      expect(onBlur).toHaveBeenCalledTimes(1);
    });

    it("keeps a pointer's press when the button loses focus", () => {
      const onBlur = vi.fn();
      render(<GlassButton onBlur={onBlur}>Save</GlassButton>);
      pointer(button(), "pointerdown");
      blur(button());
      expect(calls("release")).toEqual([]);
      expect(onBlur).toHaveBeenCalledTimes(1);
      pointer(button(), "pointerup");
      blur(button());
      expect(calls("release")).toHaveLength(2);
    });

    it("calls the caller's key handlers as well", () => {
      const onKeyDown = vi.fn();
      const onKeyUp = vi.fn();
      render(
        <GlassButton onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
          Save
        </GlassButton>,
      );
      key(button(), "keydown", "Enter");
      key(button(), "keyup", "Enter");
      key(button(), "keydown", "a");
      key(button(), "keyup", "a");
      expect(onKeyDown).toHaveBeenCalledTimes(2);
      expect(onKeyUp).toHaveBeenCalledTimes(2);
      expect(onKeyDown.mock.calls[0]![0].key).toBe("Enter");
      expect(onKeyUp.mock.calls[1]![0].key).toBe("a");
      expect(stage().calls).toEqual([["press"], ["release"]]);
    });
  });

  describe("a click", () => {
    it("reaches the caller", () => {
      const onClick = vi.fn();
      render(<GlassButton onClick={onClick}>Save</GlassButton>);
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        button().dispatchEvent(event);
      });
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onClick.mock.calls[0]![0].target).toBe(button());
      expect(event.defaultPrevented).toBe(false);
    });

    it("does not need a handler", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(() => act(() => button().click())).not.toThrow();
    });

    it("comes after a press and its release, like any click", () => {
      const onClick = vi.fn();
      render(<GlassButton onClick={onClick}>Save</GlassButton>);
      pointer(button(), "pointerdown");
      pointer(button(), "pointerup");
      act(() => button().click());
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(stage().calls.map((call) => call[0])).toEqual(["press", "move", "release"]);
    });

    it("does nothing on a disabled button", () => {
      const onClick = vi.fn();
      render(
        <GlassButton disabled onClick={onClick}>
          Save
        </GlassButton>,
      );
      expect(button().disabled).toBe(true);
      act(() => button().click());
      expect(onClick).not.toHaveBeenCalled();
    });
  });

  describe("loading", () => {
    it("shows a spinner before the label's text, and says it is busy", () => {
      render(<GlassButton loading>Save</GlassButton>);
      expect(button().getAttribute("aria-busy")).toBe("true");
      expect(label().children).toHaveLength(2);
      const spinner = label().firstElementChild!;
      expect(spinner.getAttribute("aria-hidden")).toBe("true");
      expect(spinner.textContent).toBe("");
      expect(label().lastElementChild!.textContent).toBe("Save");
      // It is not disabled: it keeps its place in the tab order.
      expect(button().disabled).toBe(false);
    });

    it("has no spinner, and is not busy, when it is not loading", () => {
      render(<GlassButton loading={false}>Save</GlassButton>);
      expect(button().hasAttribute("aria-busy")).toBe(false);
      expect(label().children).toHaveLength(1);
      expect(label().querySelector('[aria-hidden="true"]')).toBeNull();
    });

    it("keeps the caller's aria-busy when it is not loading, and says busy when it is", () => {
      render(<GlassButton aria-busy="true">Save</GlassButton>);
      expect(button().getAttribute("aria-busy")).toBe("true");
      render(<GlassButton aria-busy={false}>Save</GlassButton>);
      expect(button().getAttribute("aria-busy")).toBe("false");
      render(
        <GlassButton aria-busy={false} loading>
          Save
        </GlassButton>,
      );
      expect(button().getAttribute("aria-busy")).toBe("true");
    });

    it("swallows clicks", () => {
      const onClick = vi.fn();
      render(
        <GlassButton loading onClick={onClick}>
          Save
        </GlassButton>,
      );
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      act(() => {
        button().dispatchEvent(event);
      });
      expect(onClick).not.toHaveBeenCalled();
      // A submit button would not submit either.
      expect(event.defaultPrevented).toBe(true);

      render(<GlassButton onClick={onClick}>Save</GlassButton>);
      act(() => button().click());
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("tells the stage to let go of a press when it starts", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown");
      render(<GlassButton loading>Save</GlassButton>);
      expect(configured()).toEqual([{ ...PLAIN, enabled: false }]);
    });
  });

  describe("with the real stage and glass node", () => {
    const BOX = { left: 200, top: 40, width: 104, height: 38 };
    const glassElement = () => button().querySelector<HTMLElement>(".lgds-surface-glass");
    const standIn = () => glassElement()!.querySelector<HTMLElement>(".lg-glass-surface")!;
    const scaleOf = (transform: string) => Number(/scale\(([\d.]+),/.exec(transform)?.[1]);

    beforeEach(() => {
      stageMock.real = true;
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        () =>
          ({
            ...BOX,
            right: BOX.left + BOX.width,
            bottom: BOX.top + BOX.height,
            x: BOX.left,
            y: BOX.top,
            toJSON: () => ({}),
          }) as DOMRect,
      );
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(BOX.width);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(BOX.height);
    });

    it("mounts with its glass under the label, as large as the button", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(stageMock.stages).toHaveLength(0);
      expect(button().children).toHaveLength(2);
      expect(button().firstElementChild).toBe(glassElement());
      expect(button().lastElementChild).toBe(label());
      expect(glassElement()!.classList.contains("lg-glass-node")).toBe(true);
      expect(glassElement()!.style.left).toBe("0px");
      expect(glassElement()!.style.top).toBe("0px");
      expect(glassElement()!.style.width).toBe("104px");
      expect(glassElement()!.style.height).toBe("38px");
      expect(label().style.transform).toBe("");
      // Nothing moves: no frame was asked for.
      expect(glassTicker.size).toBe(0);
    });

    it("shows the stand-in where glass cannot be drawn, with the face the button had", () => {
      render(<GlassButton>Save</GlassButton>);
      expect(standIn().classList.contains("lgds-button__lens-glass")).toBe(true);
      const frost = standIn().getAttribute("style");

      render(<GlassButton glassTint="rose">Save</GlassButton>);
      settle();
      expect(standIn().classList.contains("lgds-button__lens-glass")).toBe(true);
      expect(standIn().getAttribute("style")).not.toBe(frost);
    });

    it.each([["glass" as const], ["tinted" as const], ["ghost" as const]])(
      "mounts and unmounts the %s variant in every size without a complaint",
      (variant) => {
        for (const size of ["sm", "md", "lg", "xl"] as const) {
          render(
            <GlassButton size={size} variant={variant}>
              Save
            </GlassButton>,
          );
          settle();
          expect(glassElement()).not.toBeNull();
        }
        unmount();
        expect(host.querySelector(".lgds-surface-glass")).toBeNull();
      },
    );

    it("grows the label with the glass under a pointer's press, and puts it back after", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { clientX: 250, clientY: 60 });
      expect(glassTicker.size).toBe(1);
      flushFrames(8);
      expect(label().style.transform).toMatch(/^translate3d\(.+\) scale\(1\.\d+, 1\.\d+\)$/);
      expect(scaleOf(label().style.transform)).toBeGreaterThan(1.02);
      expect(parseFloat(glassElement()!.style.width)).toBeGreaterThan(106);

      settle();
      // Held: a 104 px button grows by 16 px across.
      expect(scaleOf(label().style.transform)).toBeCloseTo(120 / 104, 2);
      expect(parseFloat(glassElement()!.style.width)).toBeCloseTo(120, 1);

      pointer(button(), "pointerup");
      settle();
      expect(label().style.transform).toBe("");
      expect(glassElement()!.style.width).toBe("104px");
      expect(glassElement()!.style.left).toBe("0px");
    });

    it("pulls the label and the glass after a pointer dragged past the edge", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown", { clientX: 250, clientY: 60 });
      pointer(button(), "pointermove", { clientX: BOX.left + BOX.width + 300, clientY: 60 });
      settle();
      expect(label().style.transform).toMatch(/^translate3d\(\d+(\.\d+)?px, /);
      expect(parseFloat(/translate3d\(([\d.]+)px/.exec(label().style.transform)![1]!)).toBeGreaterThan(5);
      expect(parseFloat(glassElement()!.style.width)).toBeGreaterThan(122);
      pointer(button(), "pointercancel");
      settle();
      expect(label().style.transform).toBe("");
    });

    it("presses from the keyboard", () => {
      render(<GlassButton>Save</GlassButton>);
      key(button(), "keydown", " ");
      settle();
      expect(scaleOf(label().style.transform)).toBeCloseTo(120 / 104, 2);
      key(button(), "keyup", " ");
      settle();
      expect(label().style.transform).toBe("");
    });

    it("stays pressed for as long as it is active", () => {
      render(<GlassButton active>Save</GlassButton>);
      settle();
      expect(scaleOf(label().style.transform)).toBeCloseTo(120 / 104, 2);
      render(<GlassButton active={false}>Save</GlassButton>);
      settle();
      expect(label().style.transform).toBe("");
    });

    it.each([
      ["disabled", { disabled: true }],
      ["loading", { loading: true }],
    ])("does not move under a press while %s", (_name, props) => {
      render(<GlassButton {...props}>Save</GlassButton>);
      pointer(button(), "pointerdown");
      key(button(), "keydown", "Enter");
      flushFrames(10);
      expect(label().style.transform).toBe("");
      expect(glassElement()!.style.width).toBe("104px");
      settle();
    });

    it("lets go of a press when it starts loading", () => {
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointerdown");
      settle();
      expect(label().style.transform).not.toBe("");
      render(<GlassButton loading>Save</GlassButton>);
      settle();
      expect(label().style.transform).toBe("");
      // The pointer still down brings nothing back when loading ends.
      render(<GlassButton>Save</GlassButton>);
      pointer(button(), "pointermove", { clientX: 900 });
      settle();
      expect(label().style.transform).toBe("");
    });

    it("keeps the same glass across renders, and a new one for another renderer", () => {
      render(<GlassButton>Save</GlassButton>);
      const first = glassElement();
      render(<GlassButton variant="ghost">Save</GlassButton>);
      expect(glassElement()).toBe(first);
      render(
        <GlassButton renderer="canvas" variant="ghost">
          Save
        </GlassButton>,
      );
      expect(glassElement()).not.toBe(first);
      expect(button().querySelectorAll(".lgds-surface-glass")).toHaveLength(1);
      expect(button().firstElementChild).toBe(glassElement());
      settle();
    });

    it("takes its glass and its frames with it when it unmounts in the middle of a press", () => {
      render(<GlassButton>Save</GlassButton>);
      const face = label();
      pointer(button(), "pointerdown");
      flushFrames(5);
      expect(face.style.transform).not.toBe("");
      unmount();
      expect(glassTicker.size).toBe(0);
      expect(frames.size).toBe(0);
      expect(face.style.transform).toBe("");
      expect(host.querySelector(".lgds-surface-glass")).toBeNull();
    });
  });
});
