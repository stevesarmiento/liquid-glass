import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassSwitch from "./index";
import { GLASS_SWITCH_SIZE_PRESETS } from "../sizes";

/**
 * jsdom has no layout, ResizeObserver or PointerEvent. The control measures 0
 * at mount, so the glass face never mounts; the rect the pointer handlers
 * read is stubbed afterwards. These tests pin the tap/drag gesture, the
 * pointer → knob mapping and the apex deformation.
 */

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const CONTROL = { left: 200, top: 40, width: 64, height: 34 };
const PRESET = GLASS_SWITCH_SIZE_PRESETS.md;
const KNOB = PRESET.lens.width;
const INSET = PRESET.thumbInsetX;
const TRAVEL = Math.max(1, CONTROL.width - INSET * 2 - KNOB);
/** The clientX that puts the knob's centre at `ratio` of its travel. */
const xAt = (ratio: number) => CONTROL.left + INSET + KNOB / 2 + ratio * TRAVEL;

let frameQueue: Map<number, FrameRequestCallback>;
let frameId: number;
let frameTime: number;

function flushFrames(count: number, dtMs = 16): void {
  act(() => {
    for (let i = 0; i < count; i += 1) {
      frameTime += dtMs;
      const pending = Array.from(frameQueue.values());
      frameQueue.clear();
      for (const callback of pending) callback(frameTime);
    }
  });
}

function pointer(element: Element, type: string, clientX: number): void {
  act(() => {
    element.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        clientX,
        clientY: CONTROL.top + 10,
        button: 0,
        pointerId: 1,
      }),
    );
  });
}

describe("GlassSwitch", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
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
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function render(ui: React.ReactElement) {
    // Mount without layout (so the glass face stays unmounted), then give
    // the pointer handlers a rect to read.
    vi.restoreAllMocks();
    act(() => root.render(ui));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ ...CONTROL, right: CONTROL.left + CONTROL.width, bottom: CONTROL.top + CONTROL.height, x: CONTROL.left, y: CONTROL.top, toJSON: () => ({}) }) as DOMRect,
    );
  }

  const control = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const container = () => control().parentElement as HTMLElement;
  /** 0 (off) … 1 (on): where the knob is drawn. */
  const knob = () => Number(container().style.getPropertyValue("--lgds-switch-color-opacity"));
  const deform = () => control().querySelector<HTMLElement>('[aria-hidden="true"]')!.lastElementChild as HTMLElement;
  const click = () => act(() => control().click());

  it("a tap toggles, reports the change and mirrors it into the hidden checkbox", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);
    expect(control().getAttribute("aria-checked")).toBe("false");

    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointerup", xAt(0));
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(control().getAttribute("aria-checked")).toBe("true");
    expect(checkbox().checked).toBe(true);

    click();
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(knob()).toBe(0);
  });

  it("a wobble under 4px is still a tap", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(0) + 3.9);
    expect(knob()).toBe(0);
    pointer(control(), "pointerup", xAt(0) + 3.9);
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it("a drag moves the knob with the pointer and settles on the nearer side", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);

    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(0.25));
    expect(knob()).toBeCloseTo(0.25, 6);
    pointer(control(), "pointermove", xAt(0.7));
    expect(knob()).toBeCloseTo(0.7, 6);
    pointer(control(), "pointerup", xAt(0.7));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(knob()).toBe(1);
    // The click the browser sends after the drag must not toggle it back.
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(control().getAttribute("aria-checked")).toBe("true");
    // …and the next real tap works again.
    pointer(control(), "pointerdown", xAt(1));
    pointer(control(), "pointerup", xAt(1));
    click();
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });

  it("a drag released on the side it started from changes nothing", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch defaultChecked onCheckedChange={onCheckedChange} />);
    pointer(control(), "pointerdown", xAt(1));
    pointer(control(), "pointermove", xAt(0.6));
    pointer(control(), "pointerup", xAt(0.6));
    click();
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(knob()).toBe(1);
  });

  it("exactly half way counts as on", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(0.5));
    pointer(control(), "pointerup", xAt(0.5));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it("clamps the knob to its travel", () => {
    render(<GlassSwitch />);
    pointer(control(), "pointerdown", xAt(0.5));
    pointer(control(), "pointermove", CONTROL.left + 4000);
    expect(knob()).toBe(1);
    pointer(control(), "pointermove", CONTROL.left - 4000);
    expect(knob()).toBe(0);
  });

  it("a cancelled drag snaps back without toggling", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(0.9));
    pointer(control(), "pointercancel", xAt(0.9));
    expect(knob()).toBe(0);
    expect(onCheckedChange).not.toHaveBeenCalled();
    // The gesture is over: later moves are ignored, a tap toggles.
    pointer(control(), "pointermove", xAt(0.9));
    expect(knob()).toBe(0);
    click();
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it("the browser's own sequence after a drag (up, capture lost, click) toggles once", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);

    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(1));
    pointer(control(), "pointerup", xAt(1));
    // Releasing the capture fires this before the click arrives.
    pointer(control(), "lostpointercapture", xAt(1));
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);

    // Only that one click is swallowed.
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(2);
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });

  it("a drag interrupted by losing the pointer snaps back, and the next click counts", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch onCheckedChange={onCheckedChange} />);

    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(1));
    expect(knob()).toBe(1);

    pointer(control(), "lostpointercapture", xAt(1));
    expect(knob()).toBe(0);
    expect(onCheckedChange).not.toHaveBeenCalled();

    // The press is over: the knob no longer follows the pointer…
    pointer(control(), "pointermove", xAt(1));
    expect(knob()).toBe(0);
    // …and the drag left nothing to swallow.
    click();
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it("losing focus mid-press ends it: the knob stops following", () => {
    render(<GlassSwitch />);

    pointer(control(), "pointerdown", xAt(0));
    act(() => {
      control().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    pointer(control(), "pointermove", xAt(1));
    expect(knob()).toBe(0);
  });

  it("the held knob swells: ×1.5 wide, ×1.85 tall", () => {
    render(<GlassSwitch />);
    const width = () => container().style.getPropertyValue("--lgds-switch-lens-width");
    const height = () => container().style.getPropertyValue("--lgds-switch-lens-height");
    expect(width()).toBe(`${KNOB}px`);
    expect(height()).toBe(`${PRESET.lens.height}px`);

    pointer(control(), "pointerdown", xAt(0));
    expect(width()).toBe(`${KNOB * 1.5}px`);
    expect(height()).toBe(`${PRESET.lens.height * 1.85}px`);
  });

  it("a controlled switch reports the change but shows only what it is given", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
    click();
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(control().getAttribute("aria-checked")).toBe("false");
  });

  it("does nothing while disabled", () => {
    const onCheckedChange = vi.fn();
    render(<GlassSwitch disabled onCheckedChange={onCheckedChange} />);
    // (A disabled button receives no pointer-up from the browser.)
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(1));
    click();
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(knob()).toBe(0);
  });

  it("pulling past an end stretches the knob toward the pull; release bounces back and clears", () => {
    render(<GlassSwitch />);
    const wrapper = deform();
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(1) + 60);
    flushFrames(40);
    // 60px past the on end, rubberbanded: 6·60/(60+60) = 3px → translate 1.65px.
    expect(Number(/translateX\(([-\d.]+)px\)/.exec(wrapper.style.transform)?.[1])).toBeCloseTo(3 * 0.55, 2);
    expect(wrapper.style.transformOrigin).toBe("left center");

    pointer(control(), "pointermove", xAt(0) - 60);
    flushFrames(40);
    expect(Number(/translateX\(([-\d.]+)px\)/.exec(wrapper.style.transform)?.[1])).toBeCloseTo(-3 * 0.55, 2);

    pointer(control(), "pointerup", xAt(0) - 60);
    flushFrames(400);
    expect(wrapper.style.transform).toBe("");
    expect(frameQueue.size).toBe(0);
  });

  it("inside the travel the knob is not stretched", () => {
    render(<GlassSwitch />);
    pointer(control(), "pointerdown", xAt(0));
    pointer(control(), "pointermove", xAt(0.6));
    flushFrames(30);
    expect(deform().style.transform).toMatch(/^translateX\(0px\) scaleX\(1\) scaleY\(1\)$/);
  });
});
