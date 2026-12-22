import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassSlider from "./Classic";
import { GLASS_SLIDER_SIZE_PRESETS } from "../sizes";

/**
 * jsdom has no layout, ResizeObserver or PointerEvent. The control measures 0
 * at mount, so the glass face never mounts; the rect the pointer handlers
 * read is stubbed afterwards. These tests pin the pointer → value mapping,
 * stepping, and the apex deformation.
 */

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const CONTROL = { left: 100, top: 40, width: 320, height: 34 };
const THUMB = GLASS_SLIDER_SIZE_PRESETS.md.lens.width;
const TRAVEL = CONTROL.width - THUMB;
/** The clientX that puts the thumb's centre at `ratio` of its travel. */
const xAt = (ratio: number) => CONTROL.left + THUMB / 2 + ratio * TRAVEL;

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

describe("GlassSlider", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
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

  const input = () => host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const control = () => input().parentElement as HTMLElement;
  const container = () => host.querySelector("label") as HTMLElement;
  const percent = () => container().style.getPropertyValue("--lgds-slider-percent");
  /** The deformation wrapper: the rail's last child, around the thumb's lens. */
  const deform = () => control().querySelector<HTMLElement>('[aria-hidden="true"]')!.lastElementChild as HTMLElement;

  it("renders the default value as a percentage of the range", () => {
    render(<GlassSlider defaultValue={30} max={50} min={10} />);
    expect(input().value).toBe("30");
    expect(percent()).toBe("50%");
  });

  it("a press puts the thumb's centre under the pointer", () => {
    const onValueChange = vi.fn();
    const onChange = vi.fn();
    render(<GlassSlider defaultValue={0} onChange={onChange} onValueChange={onValueChange} />);

    pointer(control(), "pointerdown", xAt(0.5));
    expect(onValueChange).toHaveBeenLastCalledWith(50);
    expect(input().value).toBe("50");
    expect(percent()).toBe("50%");
    // The native input event is dispatched so form libraries see the change.
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("a drag follows the pointer and snaps to the step", () => {
    const values: number[] = [];
    render(<GlassSlider defaultValue={0} max={10} onValueChange={(value) => values.push(value)} step={2.5} />);

    pointer(control(), "pointerdown", xAt(0));
    for (const ratio of [0.1, 0.2, 0.3, 0.49, 0.62, 0.9, 1]) pointer(control(), "pointermove", xAt(ratio));
    pointer(control(), "pointerup", xAt(1));
    // 0 → (0.1·10=1 → 0) → (2 → 2.5) → (3 → 2.5) → (4.9 → 5) → (6.2 → 5) → (9 → 10) → 10
    expect(values).toEqual([2.5, 5, 10]);
  });

  it("clamps at both ends of the travel", () => {
    const onValueChange = vi.fn();
    render(<GlassSlider defaultValue={40} max={80} min={20} onValueChange={onValueChange} />);

    pointer(control(), "pointerdown", CONTROL.left - 500);
    expect(onValueChange).toHaveBeenLastCalledWith(20);
    pointer(control(), "pointermove", CONTROL.left + CONTROL.width + 500);
    expect(onValueChange).toHaveBeenLastCalledWith(80);
    // Half a thumb inside either edge is still the end of the travel.
    pointer(control(), "pointermove", CONTROL.left + THUMB / 2 - 1);
    expect(onValueChange).toHaveBeenLastCalledWith(20);
    pointer(control(), "pointermove", CONTROL.left + CONTROL.width - THUMB / 2 + 1);
    expect(onValueChange).toHaveBeenLastCalledWith(80);
  });

  it("keeps the precision of decimal steps and honours step=any", () => {
    const stepped: number[] = [];
    render(<GlassSlider defaultValue={0} max={1} onValueChange={(value) => stepped.push(value)} step={0.1} />);
    pointer(control(), "pointerdown", xAt(0.3));
    pointer(control(), "pointermove", xAt(0.7));
    pointer(control(), "pointerup", xAt(0.7));
    expect(stepped).toEqual([0.3, 0.7]);

    const free: number[] = [];
    render(<GlassSlider key="any" defaultValue={0} max={1} onValueChange={(value) => free.push(value)} step="any" />);
    pointer(control(), "pointerdown", xAt(0.123456));
    expect(free[0]).toBeCloseTo(0.123456, 10);
  });

  it("does not report a value that did not change", () => {
    const onValueChange = vi.fn();
    render(<GlassSlider defaultValue={50} onValueChange={onValueChange} />);
    pointer(control(), "pointerdown", xAt(0.5));
    pointer(control(), "pointermove", xAt(0.501));
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("ignores moves without a press, and everything while disabled", () => {
    const onValueChange = vi.fn();
    render(<GlassSlider defaultValue={10} onValueChange={onValueChange} />);
    pointer(control(), "pointermove", xAt(0.9));
    expect(onValueChange).not.toHaveBeenCalled();

    render(<GlassSlider key="disabled" defaultValue={10} disabled onValueChange={onValueChange} />);
    pointer(control(), "pointerdown", xAt(0.9));
    pointer(control(), "pointermove", xAt(0.2));
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("a controlled slider reports the value but shows only what it is given", () => {
    const onValueChange = vi.fn();
    render(<GlassSlider onValueChange={onValueChange} value={25} />);
    pointer(control(), "pointerdown", xAt(0.8));
    expect(onValueChange).toHaveBeenLastCalledWith(80);
    expect(percent()).toBe("25%");
  });

  it("pulling past an end stretches the thumb toward the pull; release bounces back and clears", () => {
    render(<GlassSlider defaultValue={50} />);
    const wrapper = deform();
    pointer(control(), "pointerdown", xAt(1));
    flushFrames(10);
    // Inside the travel: no pull, so at most the (tiny) velocity lag.
    pointer(control(), "pointermove", xAt(1) + 160);
    flushFrames(40);
    // 160px past the end, rubberbanded: 10·160/(160+80) = 6.67px → translate 3.67px.
    const translate = Number(/translateX\(([-\d.]+)px\)/.exec(wrapper.style.transform)?.[1]);
    expect(translate).toBeCloseTo(6.6667 * 0.55, 2);
    expect(wrapper.style.transformOrigin).toBe("left center");

    pointer(control(), "pointermove", xAt(0) - 160);
    flushFrames(40);
    expect(Number(/translateX\(([-\d.]+)px\)/.exec(wrapper.style.transform)?.[1])).toBeCloseTo(-6.6667 * 0.55, 2);
    expect(wrapper.style.transformOrigin).toBe("right center");

    pointer(control(), "pointerup", xAt(0) - 160);
    flushFrames(400);
    expect(wrapper.style.transform).toBe("");
    expect(frameQueue.size).toBe(0);
  });

  it("materialDeformation={false} never transforms the thumb", () => {
    render(<GlassSlider defaultValue={50} materialDeformation={false} />);
    pointer(control(), "pointerdown", xAt(1) + 300);
    flushFrames(30);
    expect(deform().style.transform).toBe("");
  });

  it("swells the thumb while dragging and for 320ms after a keyboard change", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<GlassSlider defaultValue={50} />);
      const boxWidth = () => container().style.getPropertyValue("--lgds-slider-lens-box-width");
      expect(boxWidth()).toBe(`${THUMB}px`);

      pointer(control(), "pointerdown", xAt(0.5));
      expect(boxWidth()).toBe(`${THUMB * 1.16}px`);
      pointer(control(), "pointerup", xAt(0.5));
      expect(boxWidth()).toBe(`${THUMB}px`);

      act(() => {
        input().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
      });
      expect(boxWidth()).toBe(`${THUMB * 1.16}px`);
      act(() => {
        vi.advanceTimersByTime(319);
      });
      expect(boxWidth()).toBe(`${THUMB * 1.16}px`);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(boxWidth()).toBe(`${THUMB}px`);

      // Keys that do not change the value do not swell it.
      act(() => {
        input().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
      });
      expect(boxWidth()).toBe(`${THUMB}px`);
    } finally {
      vi.useRealTimers();
    }
  });
});
