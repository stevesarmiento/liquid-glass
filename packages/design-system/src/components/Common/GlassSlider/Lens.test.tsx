import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GLASS_SLIDER_THUMB_MOTION, glassThumbLensRect, glassThumbLook, glassTicker } from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassSlider from "./index";
import type { GlassSliderProps } from "./types";
import { GLASS_SLIDER_SIZE_PRESETS } from "../sizes";
import { resetReducedMotionForTests } from "../../../lib/thumbLens";

/**
 * The slider as an app renders it, through its public entry, with the
 * library's real thumb machine and glass node. jsdom has no layout, canvas
 * or PointerEvent: the control's box is stubbed before the render (so the
 * stage measures it at mount), canvases have no context, and pointer events
 * are plain events with the fields the handlers read. Frames and the clock
 * are turned by hand.
 */

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let rect = { left: 100, top: 40, width: 220, height: 38 };
/** The md thumb, and how far its left edge travels in a 220 px slider. */
const THUMB = GLASS_SLIDER_SIZE_PRESETS.md.lens.width;
const RAIL = 220 - THUMB;
/** The `clientX` that puts the thumb's centre at `ratio` of the rail. */
const xAt = (ratio: number) => rect.left + THUMB / 2 + ratio * RAIL;

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let clock: number;
let errors: unknown[][];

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
function settle(limit = 800): void {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    flushFrames();
    ran += 1;
  }
  expect(frames.size, "the slider never came to rest").toBe(0);
}

/** Time passing with nothing drawn. */
function wait(ms: number): void {
  clock += ms;
}

function pointer(
  element: Element,
  type: string,
  clientX: number,
  init: { pointerId?: number; button?: number } = {},
): void {
  act(() => {
    element.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        clientX,
        clientY: rect.top + 10,
        button: init.button ?? 0,
        pointerId: init.pointerId ?? 1,
      }),
    );
  });
}

describe("GlassSlider, lens look", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    rect = { left: 100, top: 40, width: 220, height: 38 };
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
    resetReducedMotionForTests();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    mounted = true;
  });

  afterEach(() => {
    unmount();
    host.remove();
    expect(glassTicker.size, "the slider left something in the frame loop").toBe(0);
    expect(errors, "something was logged as an error").toEqual([]);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetReducedMotionForTests();
  });

  function render(ui: React.ReactElement): void {
    act(() => root.render(ui));
  }
  function unmount(): void {
    if (!mounted) return;
    mounted = false;
    act(() => root.unmount());
  }

  const input = () => host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const control = () => input().parentElement as HTMLElement;
  const container = () => host.querySelector("label") as HTMLLabelElement;
  const track = () => control().children[0] as HTMLElement;
  const fill = () => track().firstElementChild as HTMLElement;
  const face = () => control().children[1] as HTMLElement;
  const lens = () => control().querySelector<HTMLElement>(".lgds-thumb-lens");
  const cssVar = (name: string) => container().style.getPropertyValue(name);
  const percent = () => cssVar("--lgds-slider-percent");
  const centre = () => parseFloat(face().style.left) + parseFloat(face().style.width) / 2;
  const lifted = () => parseFloat(face().style.width) > THUMB + 0.5;
  const restingAt = (ratio: number) => `${Math.round(ratio * RAIL * 1000) / 1000}px`;

  /** What the keyboard does to a range input: sets its value and fires `input`. */
  function type(value: number): void {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), String(value));
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  describe("which look", () => {
    it("is the lens by default", () => {
      render(<GlassSlider />);
      expect(container().getAttribute("data-thumb-look")).toBe("lens");
      expect(lens()).not.toBeNull();
      expect(control().lastElementChild).toBe(lens());
    });

    it.each([["lens" as const], [{ growX: 0.2 }], [{}]])("is the lens for thumbLook=%j", (thumbLook) => {
      render(<GlassSlider thumbLook={thumbLook} />);
      expect(container().getAttribute("data-thumb-look")).toBe("lens");
      expect(lens()).not.toBeNull();
    });

    it("is the classic one when asked for", () => {
      render(<GlassSlider thumbLook="classic" />);
      expect(input()).not.toBeNull();
      expect(host.querySelector("[data-thumb-look]")).toBeNull();
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
    });

    it.each([["classic" as const], ["lens" as const], [{ growX: 0.2 }]])(
      "does not pass thumbLook=%j on to the DOM",
      (thumbLook) => {
        render(<GlassSlider thumbLook={thumbLook} />);
        expect(host.innerHTML.toLowerCase()).not.toContain("thumblook");
        expect(host.innerHTML).not.toContain("[object Object]");
      },
    );

    it("changes look when the prop does, keeping nothing of the other", () => {
      render(<GlassSlider defaultValue={40} thumbLook="classic" />);
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
      render(<GlassSlider defaultValue={40} />);
      expect(lens()).not.toBeNull();
      expect(input().value).toBe("40");
      render(<GlassSlider defaultValue={40} thumbLook="classic" />);
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
      expect(glassTicker.size).toBe(0);
    });

    it("takes the look's settings: a lens told not to grow stays the thumb's size", () => {
      render(<GlassSlider active defaultValue={50} thumbLook={{ growX: 0, growY: 0 }} />);
      settle();
      expect(parseFloat(face().style.width)).toBeCloseTo(40, 2);
      expect(parseFloat(face().style.height)).toBeCloseTo(26, 2);

      render(<GlassSlider active defaultValue={50} />);
      settle();
      const grown = glassThumbLensRect(
        { width: 40, height: 26 },
        { progress: 1, stretch: 0 },
        "slider",
        glassThumbLook("slider"),
      );
      expect(parseFloat(face().style.width)).toBeCloseTo(grown.width, 2);
      expect(parseFloat(face().style.height)).toBeCloseTo(grown.height, 2);
      expect(grown.width).toBeGreaterThan(55);
    });
  });

  describe("the range input", () => {
    it("is a range from 0 to 100 that starts at its minimum", () => {
      render(<GlassSlider />);
      expect(input().min).toBe("0");
      expect(input().max).toBe("100");
      expect(input().value).toBe("0");
      expect(input().hasAttribute("step")).toBe(false);
      expect(percent()).toBe("0%");
      expect(cssVar("--lgds-slider-ratio")).toBe("0");
    });

    it("takes its range, step and starting value", () => {
      render(<GlassSlider defaultValue={15} max={20} min={10} step={0.5} />);
      expect(input().min).toBe("10");
      expect(input().max).toBe("20");
      expect(input().step).toBe("0.5");
      expect(input().value).toBe("15");
      expect(percent()).toBe("50%");
      expect(cssVar("--lgds-slider-ratio")).toBe("0.5");
      expect(face().style.left).toBe(restingAt(0.5));
    });

    it("starts at the minimum of the range it is given", () => {
      render(<GlassSlider max={20} min={10} />);
      expect(input().value).toBe("10");
      expect(face().style.left).toBe("0px");
    });

    it("is labelled by the label it sits in", () => {
      render(<GlassSlider id="volume" label="Volume" />);
      expect(input().id).toBe("volume");
      expect(container().htmlFor).toBe("volume");
      expect(container().textContent).toBe("Volume");
      expect(container().contains(input())).toBe(true);
    });

    it("makes up an id when it is given none", () => {
      render(<GlassSlider label="Volume" />);
      expect(input().id).not.toBe("");
      expect(container().htmlFor).toBe(input().id);
    });

    it("shows its value when asked to, formatted", () => {
      render(<GlassSlider defaultValue={40} label="Volume" showValue />);
      expect(container().textContent).toBe("Volume40");
      render(
        <GlassSlider defaultValue={40} label="Volume" showValue valueFormatter={(value) => `${value}%`} />,
      );
      expect(container().textContent).toBe("Volume40%");
      render(<GlassSlider defaultValue={40} showValue />);
      expect(container().textContent).toBe("40");
    });

    it("has no header without a label or a value to show", () => {
      render(<GlassSlider defaultValue={40} />);
      expect(container().textContent).toBe("");
      expect(container().firstElementChild).toBe(control());
    });

    it("reads the formatted value out, when it is text", () => {
      render(<GlassSlider defaultValue={40} />);
      expect(input().hasAttribute("aria-valuetext")).toBe(false);
      render(<GlassSlider defaultValue={40} valueFormatter={(value) => `${value} percent`} />);
      expect(input().getAttribute("aria-valuetext")).toBe("40 percent");
      render(<GlassSlider defaultValue={40} valueFormatter={(value) => value * 2} />);
      expect(input().getAttribute("aria-valuetext")).toBe("80");
      // Something that is not text cannot be read out.
      render(<GlassSlider defaultValue={40} showValue valueFormatter={(value) => <b>{value}</b>} />);
      expect(input().hasAttribute("aria-valuetext")).toBe(false);
      expect(container().querySelector("b")!.textContent).toBe("40");
    });

    it("prefers the aria-valuetext it is given", () => {
      render(<GlassSlider aria-valuetext="loud" defaultValue={40} valueFormatter={(value) => `${value}%`} />);
      expect(input().getAttribute("aria-valuetext")).toBe("loud");
    });

    it("keeps the formatted value up to date", () => {
      render(<GlassSlider defaultValue={40} showValue valueFormatter={(value) => `${value}%`} />);
      type(55);
      expect(input().getAttribute("aria-valuetext")).toBe("55%");
      expect(container().textContent).toBe("55%");
    });

    it("passes other input props to the input, and decorates nothing for assistive technology", () => {
      render(<GlassSlider aria-label="Volume" data-testid="vol" name="volume" />);
      expect(input().getAttribute("aria-label")).toBe("Volume");
      expect(input().getAttribute("data-testid")).toBe("vol");
      expect(input().name).toBe("volume");
      expect(track().getAttribute("aria-hidden")).toBe("true");
      expect(face().getAttribute("aria-hidden")).toBe("true");
    });

    it("is safe with a range that has no room", () => {
      render(<GlassSlider max={5} min={5} />);
      expect(percent()).toBe("0%");
      expect(face().style.left).toBe("0px");
      pointer(control(), "pointerdown", xAt(0.8));
      pointer(control(), "pointerup", xAt(0.8));
      expect(input().value).toBe("5");
      settle();
    });
  });

  describe("a change made on the input (the keyboard)", () => {
    it("moves the value, the thumb and the fill", () => {
      const onValueChange = vi.fn();
      const onChange = vi.fn();
      render(<GlassSlider defaultValue={10} onChange={onChange} onValueChange={onValueChange} />);
      type(30);
      expect(input().value).toBe("30");
      expect(onValueChange.mock.calls).toEqual([[30]]);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(percent()).toBe("30%");
      // The resting thumb is there at once.
      expect(face().style.left).toBe(restingAt(0.3));
      expect(fill().style.width).toBe(restingAt(0.3));
      settle();
      expect(face().style.left).toBe(restingAt(0.3));
      expect(lifted()).toBe(false);
    });

    it("gives onChange the event, with the new value", () => {
      const values: number[] = [];
      render(<GlassSlider onChange={(event) => values.push(event.currentTarget.valueAsNumber)} />);
      type(12);
      type(13);
      expect(values).toEqual([12, 13]);
    });

    it("asks a controlled slider's owner, and shows what the owner says", () => {
      const onValueChange = vi.fn();
      const Owner = () => {
        const [value, setValue] = useState(20);
        return (
          <GlassSlider
            onValueChange={(next) => {
              onValueChange(next);
              setValue(next);
            }}
            value={value}
          />
        );
      };
      render(<Owner />);
      type(60);
      expect(onValueChange.mock.calls).toEqual([[60]]);
      expect(input().value).toBe("60");
      expect(percent()).toBe("60%");
      expect(face().style.left).toBe(restingAt(0.6));
    });
  });

  describe("a pointer press", () => {
    it("on the track seeks there", () => {
      const onValueChange = vi.fn();
      const onChange = vi.fn();
      render(<GlassSlider defaultValue={10} onChange={onChange} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.8));
      expect(onValueChange.mock.calls).toEqual([[80]]);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(input().value).toBe("80");
      expect(percent()).toBe("80%");
      // The thumb goes there lifted, and comes down there.
      flushFrames(3);
      expect(lifted()).toBe(true);
      settle();
      expect(centre()).toBeCloseTo(20 + 0.8 * RAIL, 1);
      pointer(control(), "pointerup", xAt(0.8));
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(restingAt(0.8));
      expect(fill().style.width).toBe(restingAt(0.8));
      expect(face().style.opacity).toBe("1");
    });

    it("on the thumb changes nothing until it is dragged", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      // Ten px right of the thumb's centre.
      pointer(control(), "pointerdown", xAt(0.5) + 10);
      flushFrames(5);
      expect(lifted()).toBe(true);
      expect(onValueChange).not.toHaveBeenCalled();
      expect(input().value).toBe("50");

      pointer(control(), "pointermove", xAt(0.5) + 10 + 18);
      expect(onValueChange.mock.calls).toEqual([[60]]);
      pointer(control(), "pointerup", xAt(0.5) + 28);
      settle();
      expect(face().style.left).toBe(restingAt(0.6));
    });

    it("follows the drag, reporting each new value once", () => {
      const onValueChange = vi.fn();
      const onChange = vi.fn();
      render(<GlassSlider onChange={onChange} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.2));
      pointer(control(), "pointermove", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.501));
      pointer(control(), "pointermove", xAt(0.3));
      expect(onValueChange.mock.calls).toEqual([[20], [50], [30]]);
      expect(onChange).toHaveBeenCalledTimes(3);
      expect(input().value).toBe("30");
      pointer(control(), "pointerup", xAt(0.3));
      // The release itself changes nothing.
      expect(onValueChange).toHaveBeenCalledTimes(3);
    });

    it("snaps to the step", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} step={10} />);
      pointer(control(), "pointerdown", xAt(0.47));
      pointer(control(), "pointermove", xAt(0.52));
      pointer(control(), "pointermove", xAt(0.56));
      expect(onValueChange.mock.calls).toEqual([[50], [60]]);
      pointer(control(), "pointerup", xAt(0.56));
      settle();
      // The thumb rests on the value, not under the pointer.
      expect(face().style.left).toBe(restingAt(0.6));
    });

    it("maps the rail onto the range, in fractional steps too", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider max={20} min={10} onValueChange={onValueChange} step={0.5} />);
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.63));
      pointer(control(), "pointermove", xAt(1));
      expect(onValueChange.mock.calls).toEqual([[15], [16.5], [20]]);
      expect(input().value).toBe("20");
    });

    it("stops at the ends of the range, however far the pointer goes", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointermove", xAt(1) + 500);
      pointer(control(), "pointermove", xAt(1) + 900);
      pointer(control(), "pointermove", xAt(0) - 500);
      expect(onValueChange.mock.calls).toEqual([[100], [0]]);
    });

    it("stretches the track towards a pull past the end, and lets it back", () => {
      const { pullLimit } = GLASS_SLIDER_THUMB_MOTION;
      render(<GlassSlider defaultValue={100} />);
      expect(track().style.right).toBe("20px");
      pointer(control(), "pointerdown", xAt(1));
      pointer(control(), "pointermove", xAt(1) + 80);
      settle();
      const right = parseFloat(track().style.right);
      expect(right).toBeLessThan(20);
      expect(right).toBeGreaterThanOrEqual(20 - pullLimit);
      expect(track().style.left).toBe("20px");
      expect(parseFloat(track().style.height)).toBeLessThan(8);
      expect(parseFloat(fill().style.width)).toBeCloseTo(RAIL + 20 - right, 2);
      expect(input().value).toBe("100");

      pointer(control(), "pointerup", xAt(1) + 80);
      settle();
      expect(track().style.right).toBe("20px");
      expect(track().style.height).toBe("8px");
      expect(fill().style.width).toBe("180px");
      expect(face().style.left).toBe("180px");
    });

    it("glides to a first press on the bare track instead of jumping there", () => {
      render(<GlassSlider defaultValue={0} />);
      pointer(control(), "pointerdown", xAt(1));
      expect(input().value).toBe("100");
      flushFrames(2);
      // The value is there already; the thumb is on its way.
      expect(centre()).toBeLessThan(xAt(0.5) - rect.left);
      pointer(control(), "pointerup", xAt(1));
      settle();
      expect(face().style.left).toBe(restingAt(1));
    });

    it.each([["pointercancel"], ["lostpointercapture"]])(
      "takes a press from another pointer after %s",
      (ending) => {
        render(<GlassSlider defaultValue={50} />);
        pointer(control(), "pointerdown", xAt(0.5), { pointerId: 1 });
        pointer(control(), ending, xAt(0.5), { pointerId: 1 });
        pointer(control(), "pointerdown", xAt(0.5), { pointerId: 2 });
        pointer(control(), "pointermove", xAt(0.8), { pointerId: 2 });
        expect(input().value).toBe("80");
        pointer(control(), "pointerup", xAt(0.8), { pointerId: 2 });
        settle();
      },
    );

    it("puts the lens's stylesheet in the page", () => {
      render(<GlassSlider />);
      const styles = document.head.querySelectorAll('style[data-lgds-global="lgds-thumb-lens"]');
      expect(styles).toHaveLength(1);
      expect(styles[0]!.textContent).toContain(".lgds-thumb-lens");
    });

    it("takes a press from another pointer after it was disabled in the middle of a drag", () => {
      render(<GlassSlider defaultValue={50} />);
      pointer(control(), "pointerdown", xAt(0.5), { pointerId: 1 });
      render(<GlassSlider defaultValue={50} disabled />);
      render(<GlassSlider defaultValue={50} />);
      pointer(control(), "pointerdown", xAt(0.5), { pointerId: 2 });
      pointer(control(), "pointermove", xAt(0.8), { pointerId: 2 });
      expect(input().value).toBe("80");
      pointer(control(), "pointerup", xAt(0.8), { pointerId: 2 });
      settle();
    });

    it("fires the browser's input event once for each change of value, and not for a move within a step", () => {
      render(<GlassSlider defaultValue={50} step={10} />);
      const heard: string[] = [];
      input().addEventListener("input", () => heard.push(input().value));
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.52));
      pointer(control(), "pointermove", xAt(0.53));
      expect(heard).toEqual([]);
      pointer(control(), "pointermove", xAt(0.7));
      pointer(control(), "pointermove", xAt(0.71));
      expect(heard).toEqual(["70"]);
      pointer(control(), "pointerup", xAt(0.71));
      settle();
    });

    it("lets go when the press is cancelled or its capture lost, keeping the value", () => {
      for (const ending of ["pointercancel", "lostpointercapture"]) {
        const onValueChange = vi.fn();
        render(<GlassSlider key={ending} defaultValue={50} onValueChange={onValueChange} />);
        pointer(control(), "pointerdown", xAt(0.5));
        pointer(control(), "pointermove", xAt(0.7));
        flushFrames(5);
        expect(lifted()).toBe(true);
        pointer(control(), ending, xAt(0.7));
        settle();
        expect(lifted()).toBe(false);
        expect(input().value).toBe("70");
        // Whatever still arrives from that pointer is nobody's.
        pointer(control(), "pointermove", xAt(0.2));
        pointer(control(), "pointerup", xAt(0.2));
        expect(onValueChange.mock.calls).toEqual([[70]]);
        expect(frames.size).toBe(0);
      }
    });

    it("follows one pointer: a second one neither seeks nor releases", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointerdown", xAt(0.9), { pointerId: 2 });
      pointer(control(), "pointermove", xAt(0.1), { pointerId: 2 });
      pointer(control(), "pointerup", xAt(0.1), { pointerId: 2 });
      expect(onValueChange).not.toHaveBeenCalled();
      settle();
      expect(lifted()).toBe(true);
      pointer(control(), "pointermove", xAt(0.6));
      expect(onValueChange.mock.calls).toEqual([[60]]);
      pointer(control(), "pointerup", xAt(0.6));
      settle();
      expect(lifted()).toBe(false);
    });

    it("ignores the other mouse buttons, and moves without a press", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      settle();
      pointer(control(), "pointerdown", xAt(0.9), { button: 2 });
      pointer(control(), "pointermove", xAt(0.1));
      expect(onValueChange).not.toHaveBeenCalled();
      expect(frames.size).toBe(0);
    });

    it("keeps the page from selecting text, and puts focus on the input", () => {
      render(<GlassSlider />);
      const event = Object.assign(new Event("pointerdown", { bubbles: true, cancelable: true }), {
        clientX: xAt(0.5),
        clientY: 50,
        button: 0,
        pointerId: 1,
      });
      act(() => {
        control().dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input());
    });

    it("reads the pointer from where the slider is now", () => {
      render(<GlassSlider />);
      rect = { ...rect, left: 0 };
      pointer(control(), "pointerdown", 20 + 0.25 * RAIL);
      expect(input().value).toBe("25");
    });

    it("reads right to left", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} />);
      control().style.direction = "rtl";
      pointer(control(), "pointerdown", xAt(0.25));
      pointer(control(), "pointermove", xAt(0.1));
      expect(onValueChange.mock.calls).toEqual([[75], [90]]);
      pointer(control(), "pointerup", xAt(0.1));
      settle();
      // 90% of the way from the right.
      expect(face().style.left).toBe(restingAt(0.1));
      expect(fill().style.width).toBe(restingAt(0.9));
    });

    it("passes the pointer events on to the handlers it was given", () => {
      const seen: string[] = [];
      const log = (name: string) => () => {
        seen.push(name);
      };
      render(
        <GlassSlider
          onLostPointerCapture={log("lost")}
          onPointerCancel={log("cancel")}
          onPointerDown={log("down")}
          onPointerUp={log("up")}
        />,
      );
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointerup", xAt(0.5));
      pointer(control(), "lostpointercapture", xAt(0.5));
      pointer(control(), "pointercancel", xAt(0.5));
      expect(seen).toEqual(["down", "up", "lost", "cancel"]);
    });

    it("submits its value like a range input", () => {
      render(
        <form>
          <GlassSlider defaultValue={10} name="volume" />
        </form>,
      );
      const form = host.querySelector("form")!;
      expect(new FormData(form).get("volume")).toBe("10");
      pointer(control(), "pointerdown", xAt(0.8));
      pointer(control(), "pointerup", xAt(0.8));
      expect(new FormData(form).get("volume")).toBe("80");
    });
  });

  describe("controlled", () => {
    it("reports the value but shows only what it is given", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} value={25} />);
      pointer(control(), "pointerdown", xAt(0.8));
      expect(onValueChange).toHaveBeenLastCalledWith(80);
      expect(percent()).toBe("25%");
      expect(input().value).toBe("25");
      settle();
      // Held where the value is, not where the pointer asked to go.
      expect(lifted()).toBe(true);
      expect(centre()).toBeCloseTo(20 + 0.25 * RAIL, 1);
      pointer(control(), "pointermove", xAt(0.6));
      pointer(control(), "pointerup", xAt(0.6));
      settle();
      expect(face().style.left).toBe(restingAt(0.25));
      expect(fill().style.width).toBe(restingAt(0.25));
    });

    it("stays at the value its owner clamps it to", () => {
      const Owner = () => {
        const [value, setValue] = useState(40);
        return <GlassSlider onValueChange={(next) => setValue(Math.min(next, 50))} value={value} />;
      };
      render(<Owner />);
      pointer(control(), "pointerdown", xAt(0.4));
      pointer(control(), "pointermove", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.7));
      pointer(control(), "pointermove", xAt(0.9));
      expect(input().value).toBe("50");
      pointer(control(), "pointerup", xAt(0.9));
      settle();
      expect(face().style.left).toBe(restingAt(0.5));
      expect(fill().style.width).toBe(restingAt(0.5));
    });

    it("stays put when its owner declines a change made on the input", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} value={25} />);
      type(60);
      expect(onValueChange.mock.calls).toEqual([[60]]);
      expect(input().value).toBe("25");
      // Back where the value is by the next frame: before anything is painted.
      flushFrames();
      expect(face().style.left).toBe(restingAt(0.25));
      expect(fill().style.width).toBe(restingAt(0.25));
      // Declined, not forgotten: the same request is reported again.
      type(60);
      expect(onValueChange.mock.calls).toEqual([[60], [60]]);
      settle();
      expect(face().style.left).toBe(restingAt(0.25));
    });

    it("reports a value its owner declined again when the pointer comes back to it", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} value={25} />);
      pointer(control(), "pointerdown", xAt(0.8));
      pointer(control(), "pointermove", xAt(0.8));
      pointer(control(), "pointermove", xAt(0.25));
      pointer(control(), "pointermove", xAt(0.8));
      // 25 is where it already is: nothing to report.
      expect(onValueChange.mock.calls).toEqual([[80], [80], [80]]);
      pointer(control(), "pointerup", xAt(0.8));
      settle();
    });

    it("follows its owner through a drag", () => {
      const onValueChange = vi.fn();
      const Owner = () => {
        const [value, setValue] = useState(20);
        return (
          <GlassSlider
            onValueChange={(next) => {
              onValueChange(next);
              setValue(next);
            }}
            value={value}
          />
        );
      };
      render(<Owner />);
      pointer(control(), "pointerdown", xAt(0.2));
      pointer(control(), "pointermove", xAt(0.45));
      pointer(control(), "pointermove", xAt(0.7));
      expect(onValueChange.mock.calls).toEqual([[45], [70]]);
      expect(input().value).toBe("70");
      expect(percent()).toBe("70%");
      pointer(control(), "pointerup", xAt(0.7));
      settle();
      expect(face().style.left).toBe(restingAt(0.7));
    });

    it("moves when the prop changes by itself, without reporting it", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider onValueChange={onValueChange} value={25} />);
      render(<GlassSlider onValueChange={onValueChange} value={75} />);
      expect(input().value).toBe("75");
      expect(face().style.left).toBe(restingAt(0.75));
      expect(fill().style.width).toBe(restingAt(0.75));
      expect(onValueChange).not.toHaveBeenCalled();
      settle();
    });

    it("keeps a value outside the range on the rail", () => {
      render(<GlassSlider value={250} />);
      expect(percent()).toBe("100%");
      expect(face().style.left).toBe("180px");
      render(<GlassSlider value={-40} />);
      expect(face().style.left).toBe("0px");
      settle();
    });
  });

  describe("disabled", () => {
    it("takes no press", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={10} disabled onValueChange={onValueChange} />);
      settle();
      expect(input().disabled).toBe(true);
      pointer(control(), "pointerdown", xAt(0.9));
      pointer(control(), "pointermove", xAt(0.2));
      pointer(control(), "pointerup", xAt(0.2));
      expect(onValueChange).not.toHaveBeenCalled();
      expect(input().value).toBe("10");
      expect(frames.size).toBe(0);
      expect(lifted()).toBe(false);
    });

    it("drops a drag it is disabled in the middle of", () => {
      const onValueChange = vi.fn();
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.6));
      flushFrames(5);
      expect(lifted()).toBe(true);

      render(<GlassSlider defaultValue={50} disabled onValueChange={onValueChange} />);
      settle();
      expect(lifted()).toBe(false);
      pointer(control(), "pointermove", xAt(0.9));
      pointer(control(), "pointerup", xAt(0.9));
      expect(onValueChange.mock.calls).toEqual([[60]]);
      expect(input().value).toBe("60");

      // Enabled again, it takes a new press.
      render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
      pointer(control(), "pointerdown", xAt(0.2));
      expect(input().value).toBe("20");
    });

    it("still shows the value it is given", () => {
      render(<GlassSlider disabled value={30} />);
      expect(face().style.left).toBe(restingAt(0.3));
      render(<GlassSlider disabled value={70} />);
      expect(face().style.left).toBe(restingAt(0.7));
      settle();
    });
  });

  describe("active", () => {
    it("holds the thumb lifted with nothing pressing it", () => {
      render(<GlassSlider active defaultValue={50} />);
      settle();
      expect(lifted()).toBe(true);
      expect(centre()).toBeCloseTo(110, 1);
      flushFrames(20);
      expect(lifted()).toBe(true);

      render(<GlassSlider active={false} defaultValue={50} />);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(restingAt(0.5));
    });

    it("stays lifted through a drag and after it", () => {
      render(<GlassSlider active defaultValue={50} />);
      settle();
      pointer(control(), "pointerdown", xAt(0.5));
      pointer(control(), "pointermove", xAt(0.7));
      pointer(control(), "pointerup", xAt(0.7));
      settle();
      expect(lifted()).toBe(true);
      expect(input().value).toBe("70");
      expect(centre()).toBeCloseTo(20 + 0.7 * RAIL, 1);
    });

    it("does not lift a disabled slider", () => {
      render(<GlassSlider active disabled />);
      settle();
      expect(lifted()).toBe(false);
      render(<GlassSlider active />);
      settle();
      expect(lifted()).toBe(true);
      render(<GlassSlider active disabled />);
      settle();
      expect(lifted()).toBe(false);
    });
  });

  describe("geometry", () => {
    it("places the face, the track and the fill itself, at mount", () => {
      render(<GlassSlider defaultValue={25} />);
      expect(face().style.left).toBe("45px");
      expect(face().style.top).toBe("6px");
      expect(face().style.width).toBe("40px");
      expect(face().style.height).toBe("26px");
      expect(face().style.opacity).toBe("1");
      expect(track().style.left).toBe("20px");
      expect(track().style.right).toBe("20px");
      expect(track().style.top).toBe("15px");
      expect(track().style.height).toBe("8px");
      expect(fill().style.width).toBe("45px");
      // Nothing moves.
      settle();
      expect(face().style.left).toBe("45px");
    });

    it.each(["sm", "md", "lg", "xl"] as const)("has the %s preset's sizes", (size) => {
      const preset = GLASS_SLIDER_SIZE_PRESETS[size];
      rect = { left: 0, top: 0, width: preset.sliderWidth, height: preset.controlHeight };
      render(<GlassSlider defaultValue={100} size={size} />);
      const { width, height } = preset.lens;
      expect(face().style.width).toBe(`${width}px`);
      expect(face().style.height).toBe(`${height}px`);
      expect(face().style.left).toBe(`${preset.sliderWidth - width}px`);
      expect(face().style.top).toBe(`${(preset.controlHeight - height) / 2}px`);
      expect(track().style.left).toBe(`${width / 2}px`);
      expect(track().style.right).toBe(`${width / 2}px`);
      expect(track().style.height).toBe(`${preset.trackHeight}px`);
      expect(fill().style.width).toBe(`${preset.sliderWidth - width}px`);
      // And the same numbers for the stylesheet, which draws the first paint.
      expect(cssVar("--lgds-slider-lens-width")).toBe(`${width}px`);
      expect(cssVar("--lgds-slider-lens-height")).toBe(`${height}px`);
      expect(cssVar("--lgds-slider-track-height")).toBe(`${preset.trackHeight}px`);
      expect(cssVar("--lgds-slider-hit-area")).toBe(`${preset.controlHeight}px`);
    });

    it("re-places everything when the size changes", () => {
      render(<GlassSlider defaultValue={100} />);
      rect = { left: 0, top: 0, width: 320, height: 52 };
      render(<GlassSlider defaultValue={100} size="xl" />);
      expect(face().style.width).toBe("54px");
      expect(face().style.left).toBe(`${320 - 54}px`);
      expect(track().style.left).toBe("27px");
      expect(track().style.height).toBe("11px");
      settle();
    });

    it("takes a thumb size from glassLens", () => {
      render(<GlassSlider defaultValue={50} glassLens={{ width: 30, height: 20 }} />);
      expect(face().style.width).toBe("30px");
      expect(face().style.height).toBe("20px");
      expect(face().style.left).toBe("95px");
      expect(face().style.top).toBe("9px");
      expect(track().style.left).toBe("15px");
      expect(cssVar("--lgds-slider-lens-width")).toBe("30px");
      expect(cssVar("--lgds-slider-lens-height")).toBe("20px");
    });

    it("is at least as tall as its thumb, or as tall as it is told", () => {
      render(<GlassSlider glassLens={{ height: 50 }} />);
      expect(cssVar("--lgds-slider-hit-area")).toBe("50px");
      render(<GlassSlider controlHeight={60} glassLens={{ height: 50 }} />);
      expect(cssVar("--lgds-slider-hit-area")).toBe("60px");
      render(<GlassSlider controlHeight={20} />);
      expect(cssVar("--lgds-slider-hit-area")).toBe("20px");
      settle();
    });

    it("takes a track height", () => {
      render(<GlassSlider trackHeight={4} />);
      expect(cssVar("--lgds-slider-track-height")).toBe("4px");
      expect(track().style.height).toBe("4px");
      expect(track().style.top).toBe("17px");
    });

    it("takes its colours, or the theme's", () => {
      render(<GlassSlider />);
      expect(cssVar("--lgds-slider-fill-bg")).not.toBe("");
      expect(cssVar("--lgds-slider-track-bg")).not.toBe("");
      render(<GlassSlider fillColor="rgb(1, 2, 3)" trackColor="rgb(4, 5, 6)" />);
      expect(cssVar("--lgds-slider-fill-bg")).toBe("rgb(1, 2, 3)");
      expect(cssVar("--lgds-slider-track-bg")).toBe("rgb(4, 5, 6)");
      settle();
    });

    it("takes a width, in px or as written", () => {
      const width = () => getComputedStyle(container()).width;
      render(<GlassSlider />);
      expect(width()).toBe("220px");
      render(<GlassSlider sliderWidth={300} />);
      expect(width()).toBe("300px");
      render(<GlassSlider sliderWidth="100%" />);
      expect(width()).toBe("100%");
    });

    it("puts className and style on the container, over its own variables", () => {
      render(
        <GlassSlider className="mine" style={{ marginTop: 4, ["--lgds-slider-fill-bg" as string]: "red" }} />,
      );
      expect(container().classList.contains("mine")).toBe(true);
      expect(container().style.marginTop).toBe("4px");
      expect(cssVar("--lgds-slider-fill-bg")).toBe("red");
    });

    it("does not run frames for a render that changes nothing it draws", () => {
      const settings = () => ({ growX: 0.3 });
      render(<GlassSlider label="a" thumbLook={settings()} />);
      settle();
      render(<GlassSlider label="b" thumbLook={settings()} />);
      expect(frames.size).toBe(0);
      render(<GlassSlider label="b" thumbLook={{ growX: 0.31 }} />);
      expect(frames.size).toBe(1);
      settle();
    });
  });

  describe("props that tune the glass", () => {
    // (An engine mode means nothing to the lens look; "blue" is no tint's name, so no tint.)
    const classicOnly = {
      engineMode: "ts",
      glassSurfaceBlur: 4,
      glassTint: "blue",
      materialDeformation: false,
      materialLag: 0.5,
    } as unknown as Partial<GlassSliderProps>;

    it("are accepted and never reach the DOM", () => {
      render(<GlassSlider {...classicOnly} />);
      const html = host.innerHTML.toLowerCase();
      for (const name of Object.keys(classicOnly)) expect(html).not.toContain(name.toLowerCase());
      // React says so when a prop it does not know reaches an element.
      expect(errors).toEqual([]);
      pointer(control(), "pointerdown", xAt(0.5));
      expect(input().value).toBe("50");
    });

    it("do not reach the DOM for the slider's own props either", () => {
      render(
        <GlassSlider
          glassBackdrop={{ image: "/slider-backdrop.png" }}
          renderer="canvas"
          showValue
          valueFormatter={(value) => `${value}`}
        />,
      );
      const html = host.innerHTML.toLowerCase();
      for (const name of [
        "renderer",
        "glassbackdrop",
        "slider-backdrop",
        "showvalue",
        "valueformatter",
        "onvaluechange",
      ]) {
        expect(html).not.toContain(name);
      }
      expect(errors).toEqual([]);
    });
  });

  describe("renderer", () => {
    it("keeps one lens element through a change of renderer", () => {
      render(<GlassSlider renderer="canvas" />);
      const first = lens();
      render(<GlassSlider renderer="webgl" />);
      expect(control().querySelectorAll(".lgds-thumb-lens")).toHaveLength(1);
      expect(lens()).not.toBe(first);
      expect(first!.isConnected).toBe(false);
      settle();
    });

    it("draws the SVG renderer's slider like the automatic one", () => {
      render(<GlassSlider />);
      const first = lens();
      render(<GlassSlider renderer="svg" />);
      expect(lens()).toBe(first);
    });
  });

  describe("unmounting", () => {
    it("takes the lens with it and asks for no more frames", () => {
      render(<GlassSlider defaultValue={50} />);
      pointer(control(), "pointerdown", xAt(0.5));
      flushFrames(3);
      expect(glassTicker.size).toBeGreaterThan(0);
      const element = lens()!;
      unmount();
      expect(element.isConnected).toBe(false);
      expect(glassTicker.size).toBe(0);
      flushFrames(3);
      expect(frames.size).toBe(0);
    });

    it("cleans up at rest too", () => {
      render(<GlassSlider defaultValue={50} />);
      unmount();
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
      expect(glassTicker.size).toBe(0);
      expect(frames.size).toBe(0);
    });
  });
});
