import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { glassThumbLensRect, glassThumbLook, glassTicker } from "liquid-glass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import GlassSwitch from "./index";
import type { GlassSwitchProps } from "./types";
import { GLASS_SWITCH_SIZE_PRESETS } from "../sizes";
import { continuousCapsulePath } from "../../../lib/continuousCapsule";
import { resetReducedMotionForTests } from "../../../lib/thumbLens";

/**
 * The switch as an app renders it, through its public entry, with the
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

const MD = GLASS_SWITCH_SIZE_PRESETS.md;
let rect = { left: 200, top: 40, width: 68, height: 36 };
/** Where the md thumb rests in a 68 px switch. */
const OFF = "5px";
const ON = "27px";
/** `clientX` of a point `x` px into the switch. */
const at = (x: number) => rect.left + x;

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
  expect(frames.size, "the switch never came to rest").toBe(0);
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

function key(element: Element, type: "keydown" | "keyup", value: string, repeat = false): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent(type, { key: value, repeat, bubbles: true, cancelable: true }));
  });
}

describe("GlassSwitch, lens look", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mounted: boolean;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    rect = { left: 200, top: 40, width: 68, height: 36 };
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
    expect(glassTicker.size, "the switch left something in the frame loop").toBe(0);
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

  const control = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const container = () => control().parentElement as HTMLElement;
  const track = () => control().children[0] as HTMLElement;
  const fill = () => track().firstElementChild as HTMLElement;
  const face = () => control().children[1] as HTMLElement;
  const facePaint = () => face().firstElementChild as HTMLElement;
  const lens = () => control().querySelector<HTMLElement>(".lgds-thumb-lens");
  const checked = () => control().getAttribute("aria-checked");
  const lifted = () => control().hasAttribute("data-lifted");
  const cssVar = (name: string) => container().style.getPropertyValue(name);
  const click = () => act(() => control().click());
  const capsule = (width: number, height: number) => `path("${continuousCapsulePath(width, height)}")`;

  /** A press and release in one place, the way a mouse click arrives: without the click itself. */
  function tap(x = 15): void {
    pointer(control(), "pointerdown", at(x));
    pointer(control(), "pointerup", at(x));
  }

  describe("which look", () => {
    it("is the lens by default", () => {
      render(<GlassSwitch />);
      expect(container().getAttribute("data-thumb-look")).toBe("lens");
      expect(lens()).not.toBeNull();
      // The lens's element is the stage's, placed over the face.
      expect(control().lastElementChild).toBe(lens());
      expect(control().children).toHaveLength(3);
    });

    it.each([["lens" as const], [{ growX: 0.2 }], [{}]])("is the lens for thumbLook=%j", (thumbLook) => {
      render(<GlassSwitch thumbLook={thumbLook} />);
      expect(container().getAttribute("data-thumb-look")).toBe("lens");
      expect(lens()).not.toBeNull();
    });

    it("is the classic one when asked for", () => {
      render(<GlassSwitch thumbLook="classic" />);
      expect(control()).not.toBeNull();
      expect(host.querySelector("[data-thumb-look]")).toBeNull();
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
    });

    it.each([["classic" as const], ["lens" as const], [{ growX: 0.2 }]])(
      "does not pass thumbLook=%j on to the DOM",
      (thumbLook) => {
        render(<GlassSwitch thumbLook={thumbLook} />);
        expect(host.innerHTML.toLowerCase()).not.toContain("thumblook");
        expect(host.innerHTML).not.toContain("[object Object]");
      },
    );

    it("changes look when the prop does, keeping nothing of the other", () => {
      render(<GlassSwitch defaultChecked thumbLook="classic" />);
      expect(lens()).toBeNull();
      render(<GlassSwitch defaultChecked />);
      expect(lens()).not.toBeNull();
      expect(checked()).toBe("true");
      render(<GlassSwitch defaultChecked thumbLook="classic" />);
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
      expect(glassTicker.size).toBe(0);
    });

    it("takes the look's settings: a lens told not to grow stays the thumb's size", () => {
      render(<GlassSwitch active thumbLook={{ growX: 0, growY: 0 }} />);
      settle();
      expect(lifted()).toBe(true);
      expect(parseFloat(face().style.width)).toBeCloseTo(36, 2);
      expect(parseFloat(face().style.height)).toBeCloseTo(26, 2);

      render(<GlassSwitch active />);
      settle();
      const grown = glassThumbLensRect(
        { width: 36, height: 26 },
        { progress: 1, stretch: 0 },
        "switch",
        glassThumbLook("switch"),
      );
      expect(parseFloat(face().style.width)).toBeCloseTo(grown.width, 2);
      expect(parseFloat(face().style.height)).toBeCloseTo(grown.height, 2);
      expect(grown.width).toBeGreaterThan(50);
    });
  });

  describe("what assistive technology sees", () => {
    it("is one switch button, with the checkbox out of the way", () => {
      render(<GlassSwitch aria-label="Notifications" />);
      expect(host.querySelectorAll('[role="switch"]')).toHaveLength(1);
      expect(control().tagName).toBe("BUTTON");
      expect(control().getAttribute("type")).toBe("button");
      expect(control().getAttribute("aria-label")).toBe("Notifications");
      expect(control().hasAttribute("aria-labelledby")).toBe(false);
      expect(checked()).toBe("false");
      expect(checkbox().getAttribute("aria-hidden")).toBe("true");
      expect(checkbox().tabIndex).toBe(-1);
      // The moving parts are decoration.
      expect(track().getAttribute("aria-hidden")).toBe("true");
      expect(face().getAttribute("aria-hidden")).toBe("true");
    });

    it("is named by its label", () => {
      render(<GlassSwitch aria-label="ignored" id="wifi" label="Wi-Fi" />);
      expect(control().getAttribute("aria-labelledby")).toBe("wifi-label");
      expect(control().hasAttribute("aria-label")).toBe(false);
      expect(host.querySelector("#wifi-label")!.textContent).toBe("Wi-Fi");
      expect(checkbox().id).toBe("wifi");
    });

    it("makes up an id when it is given none", () => {
      render(<GlassSwitch label="Wi-Fi" />);
      const id = checkbox().id;
      expect(id).not.toBe("");
      expect(control().getAttribute("aria-labelledby")).toBe(`${id}-label`);
      expect(document.getElementById(`${id}-label`)!.textContent).toBe("Wi-Fi");
    });

    it("says whether it is on", () => {
      render(<GlassSwitch defaultChecked />);
      expect(checked()).toBe("true");
      expect(checkbox().checked).toBe(true);
      click();
      expect(checked()).toBe("false");
      expect(checkbox().checked).toBe(false);
    });
  });

  describe("a click (the keyboard's, or assistive technology's)", () => {
    it("toggles an uncontrolled switch", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      click();
      expect(checked()).toBe("true");
      expect(checkbox().checked).toBe(true);
      expect(cssVar("--lgds-switch-color-opacity")).toBe("1");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      click();
      expect(checked()).toBe("false");
      expect(cssVar("--lgds-switch-color-opacity")).toBe("0");
      expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
    });

    it("slides the thumb across and turns the track on", () => {
      render(<GlassSwitch />);
      expect(face().style.left).toBe(OFF);
      click();
      flushFrames(2);
      expect(parseFloat(face().style.left)).toBeGreaterThan(5);
      settle();
      expect(face().style.left).toBe(ON);
      expect(fill().style.opacity).toBe("1");
      // A click does not lift the thumb.
      expect(lifted()).toBe(false);
    });

    it("asks a controlled switch's owner, and shows what the owner says", () => {
      const onCheckedChange = vi.fn();
      const Owner = () => {
        const [on, setOn] = useState(false);
        return (
          <GlassSwitch
            checked={on}
            onCheckedChange={(next) => {
              onCheckedChange(next);
              setOn(next);
            }}
          />
        );
      };
      render(<Owner />);
      click();
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      expect(checked()).toBe("true");
      expect(checkbox().checked).toBe(true);
      settle();
      expect(face().style.left).toBe(ON);
    });

    it("leaves a controlled switch alone when its owner declines", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
      click();
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      expect(checked()).toBe("false");
      expect(checkbox().checked).toBe(false);
      settle();
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("0");
    });

    it("follows a controlled prop that changes by itself", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
      render(<GlassSwitch checked onCheckedChange={onCheckedChange} />);
      expect(checked()).toBe("true");
      expect(checkbox().checked).toBe(true);
      settle();
      expect(face().style.left).toBe(ON);
      expect(fill().style.opacity).toBe("1");
      // Nobody toggled it.
      expect(onCheckedChange).not.toHaveBeenCalled();
    });

    it("does nothing when a handler has prevented it", () => {
      render(
        <div onClickCapture={(event) => event.preventDefault()}>
          <GlassSwitch />
        </div>,
      );
      click();
      expect(checked()).toBe("false");
    });

    it("toggles when the checkbox itself is clicked", () => {
      const onCheckedChange = vi.fn();
      const onChange = vi.fn();
      const onClick = vi.fn();
      render(<GlassSwitch onChange={onChange} onCheckedChange={onCheckedChange} onClick={onClick} />);
      act(() => checkbox().click());
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onClick).toHaveBeenCalledTimes(1);
    });
  });

  describe("a pointer press", () => {
    it("toggles on a tap, once: the click that follows is that tap's own", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      tap();
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      wait(30);
      click();
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
    });

    it("swallows only that one click", () => {
      render(<GlassSwitch />);
      tap();
      click();
      expect(checked()).toBe("true");
      click();
      expect(checked()).toBe("false");
    });

    it("lets a click half a second later toggle again", () => {
      render(<GlassSwitch />);
      tap();
      wait(499);
      click();
      expect(checked()).toBe("true");

      tap();
      expect(checked()).toBe("false");
      wait(500);
      click();
      expect(checked()).toBe("true");
    });

    it("toggles a switch that is on, too, wherever it is tapped", () => {
      for (const x of [10, 34, 60]) {
        render(<GlassSwitch key={`on-${x}`} defaultChecked />);
        tap(x);
        expect(checked(), `tapped at ${x}`).toBe("false");
        render(<GlassSwitch key={`off-${x}`} />);
        tap(x);
        expect(checked(), `tapped at ${x}`).toBe("true");
      }
    });

    it("lifts the thumb while it is held and lets it down after", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      expect(lifted()).toBe(false);
      flushFrames(3);
      expect(lifted()).toBe(true);
      expect(parseFloat(face().style.width)).toBeGreaterThan(36);
      settle();
      // Held: still up, still off.
      expect(lifted()).toBe(true);
      expect(checked()).toBe("false");

      pointer(control(), "pointerup", at(15));
      expect(checked()).toBe("true");
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(ON);
      expect(face().style.width).toBe("36px");
      expect(face().style.height).toBe("26px");
      expect(face().style.opacity).toBe("1");
      expect(fill().style.opacity).toBe("1");
    });

    it("lands on the side the thumb was dragged to", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(30));
      // Not there yet: nothing is decided until the release.
      expect(onCheckedChange).not.toHaveBeenCalled();
      pointer(control(), "pointermove", at(55));
      flushFrames(10);
      expect(parseFloat(face().style.left) + parseFloat(face().style.width) / 2).toBeGreaterThan(34);
      pointer(control(), "pointerup", at(55));
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      settle();
      expect(face().style.left).toBe(ON);

      // And back.
      wait(600);
      pointer(control(), "pointerdown", at(55));
      pointer(control(), "pointermove", at(12));
      pointer(control(), "pointerup", at(12));
      expect(checked()).toBe("false");
      expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
    });

    it("stays where it was when the thumb is dragged out and brought back", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(60));
      pointer(control(), "pointermove", at(18));
      pointer(control(), "pointerup", at(18));
      expect(checked()).toBe("false");
      expect(onCheckedChange).not.toHaveBeenCalled();
      // That drag's click must not toggle either.
      click();
      expect(checked()).toBe("false");
      settle();
      expect(face().style.left).toBe(OFF);
    });

    it("takes a move smaller than the slop for a tap", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(18));
      pointer(control(), "pointerup", at(18));
      expect(checked()).toBe("true");
    });

    it("reads the pointer from where the switch is now", () => {
      render(<GlassSwitch />);
      rect = { ...rect, left: 20 };
      pointer(control(), "pointerdown", 20 + 15);
      pointer(control(), "pointermove", 20 + 55);
      pointer(control(), "pointerup", 20 + 55);
      expect(checked()).toBe("true");
    });

    it("does not toggle when the press is cancelled", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(55));
      flushFrames(5);
      pointer(control(), "pointercancel", at(55));
      expect(checked()).toBe("false");
      // The release that may still arrive is nobody's.
      pointer(control(), "pointerup", at(55));
      expect(checked()).toBe("false");
      expect(onCheckedChange).not.toHaveBeenCalled();
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(OFF);
    });

    it("does not toggle when the pointer's capture is lost", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch defaultChecked onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(55));
      flushFrames(5);
      pointer(control(), "lostpointercapture", at(55));
      pointer(control(), "pointerup", at(55));
      expect(checked()).toBe("true");
      expect(onCheckedChange).not.toHaveBeenCalled();
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(ON);
    });

    it("toggles once when the capture is lost after the release, as browsers report it", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      tap();
      pointer(control(), "lostpointercapture", at(15));
      click();
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
    });

    it("follows one pointer: a second one neither presses nor releases", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointerdown", at(55), { pointerId: 2 });
      pointer(control(), "pointermove", at(60), { pointerId: 2 });
      pointer(control(), "pointerup", at(60), { pointerId: 2 });
      pointer(control(), "pointercancel", at(60), { pointerId: 2 });
      expect(checked()).toBe("false");
      flushFrames(3);
      expect(lifted()).toBe(true);
      pointer(control(), "pointerup", at(15));
      expect(checked()).toBe("true");
    });

    it("ignores the other mouse buttons", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15), { button: 2 });
      flushFrames(3);
      expect(lifted()).toBe(false);
      pointer(control(), "pointerup", at(15), { button: 2 });
      expect(checked()).toBe("false");
    });

    it("springs a controlled switch back when its owner declines", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(58));
      flushFrames(20);
      expect(parseFloat(face().style.left) + parseFloat(face().style.width) / 2).toBeGreaterThan(34);
      pointer(control(), "pointerup", at(58));
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      expect(checked()).toBe("false");
      expect(checkbox().checked).toBe(false);
      settle();
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("0");
      expect(lifted()).toBe(false);
    });

    it("lands a controlled switch whose owner agrees", () => {
      const Owner = () => {
        const [on, setOn] = useState(true);
        return <GlassSwitch checked={on} onCheckedChange={setOn} />;
      };
      render(<Owner />);
      tap(55);
      expect(checked()).toBe("false");
      settle();
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("0");
    });

    it("passes the pointer events on to the handlers it was given", () => {
      const seen: string[] = [];
      const log = (name: string) => () => {
        seen.push(name);
      };
      render(
        <GlassSwitch
          onLostPointerCapture={log("lost")}
          onPointerCancel={log("cancel")}
          onPointerDown={log("down")}
          onPointerUp={log("up")}
        />,
      );
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointerup", at(15));
      pointer(control(), "lostpointercapture", at(15));
      pointer(control(), "pointercancel", at(15));
      expect(seen).toEqual(["down", "up", "lost", "cancel"]);
      expect(control().hasAttribute("onpointerdown")).toBe(false);
    });
  });

  describe("change events and forms", () => {
    it("reports each toggle once, to onCheckedChange and to the native onChange", () => {
      const onCheckedChange = vi.fn();
      const changes: boolean[] = [];
      render(
        <GlassSwitch
          onChange={(event) => {
            changes.push(event.currentTarget.checked);
          }}
          onCheckedChange={onCheckedChange}
        />,
      );
      tap();
      click();
      expect(changes).toEqual([true]);
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      wait(600);
      click();
      expect(changes).toEqual([true, false]);
      expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
    });

    it("fires the browser's own change event, for listeners outside React", () => {
      const heard: boolean[] = [];
      render(<GlassSwitch name="wifi" />);
      host.addEventListener("change", (event) => {
        heard.push((event.target as HTMLInputElement).checked);
      });
      tap();
      expect(heard).toEqual([true]);
    });

    it("does not report a click's mirror as a click on the switch", () => {
      const onClick = vi.fn();
      const outer = vi.fn();
      render(
        <div onClick={outer}>
          <GlassSwitch onClick={onClick} />
        </div>,
      );
      click();
      expect(onClick).not.toHaveBeenCalled();
      // The one click the user made, and not the checkbox's.
      expect(outer).toHaveBeenCalledTimes(1);
    });

    it("submits like a checkbox", () => {
      render(
        <form>
          <GlassSwitch name="notifications" value="yes" />
        </form>,
      );
      const form = host.querySelector("form")!;
      expect(checkbox().name).toBe("notifications");
      expect(new FormData(form).get("notifications")).toBeNull();
      tap();
      expect(new FormData(form).get("notifications")).toBe("yes");
      wait(600);
      click();
      expect(new FormData(form).get("notifications")).toBeNull();
    });

    it("passes other input props to the checkbox, and none of its own", () => {
      render(<GlassSwitch data-testid="wifi" required title="Wi-Fi" />);
      expect(checkbox().getAttribute("data-testid")).toBe("wifi");
      expect(checkbox().required).toBe(true);
      expect(checkbox().title).toBe("Wi-Fi");
    });
  });

  describe("disabled", () => {
    it("takes no click and no press", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch disabled onCheckedChange={onCheckedChange} />);
      expect(control().disabled).toBe(true);
      expect(checkbox().disabled).toBe(true);
      click();
      pointer(control(), "pointerdown", at(15));
      flushFrames(3);
      expect(lifted()).toBe(false);
      pointer(control(), "pointermove", at(55));
      pointer(control(), "pointerup", at(55));
      key(control(), "keydown", " ");
      flushFrames(3);
      expect(lifted()).toBe(false);
      expect(checked()).toBe("false");
      expect(onCheckedChange).not.toHaveBeenCalled();
      expect(frames.size).toBe(0);
    });

    it("drops a press it is disabled in the middle of", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      pointer(control(), "pointermove", at(55));
      flushFrames(5);
      expect(lifted()).toBe(true);

      render(<GlassSwitch disabled onCheckedChange={onCheckedChange} />);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(OFF);
      pointer(control(), "pointerup", at(55));
      expect(checked()).toBe("false");
      expect(onCheckedChange).not.toHaveBeenCalled();

      // Enabled again, it takes a new press.
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      tap();
      expect(checked()).toBe("true");
    });

    it("still shows the state it is given", () => {
      render(<GlassSwitch checked disabled />);
      expect(checked()).toBe("true");
      expect(face().style.left).toBe(ON);
      render(<GlassSwitch checked={false} disabled />);
      settle();
      expect(face().style.left).toBe(OFF);
    });
  });

  describe("the keyboard", () => {
    it.each([[" "], ["Enter"]])("lifts the thumb while %j is held", (name) => {
      render(<GlassSwitch />);
      key(control(), "keydown", name);
      flushFrames(3);
      expect(lifted()).toBe(true);
      settle();
      expect(lifted()).toBe(true);
      // The key's click is what toggles: holding it does not.
      expect(checked()).toBe("false");
      key(control(), "keyup", name);
      settle();
      expect(lifted()).toBe(false);
      expect(checked()).toBe("false");
    });

    it("toggles on the click the key makes", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} />);
      key(control(), "keydown", " ");
      flushFrames(4);
      key(control(), "keyup", " ");
      click();
      expect(checked()).toBe("true");
      expect(onCheckedChange.mock.calls).toEqual([[true]]);
      settle();
      expect(face().style.left).toBe(ON);
      expect(lifted()).toBe(false);
    });

    it("does not lift for other keys, or let them release", () => {
      render(<GlassSwitch />);
      settle();
      key(control(), "keydown", "a");
      key(control(), "keydown", "Tab");
      expect(frames.size).toBe(0);
      key(control(), "keydown", " ");
      settle();
      key(control(), "keyup", "a");
      settle();
      expect(lifted()).toBe(true);
      key(control(), "keyup", " ");
      settle();
      expect(lifted()).toBe(false);
    });

    it("takes a held key's repeats for the same press", () => {
      render(<GlassSwitch />);
      key(control(), "keydown", " ");
      key(control(), "keydown", " ", true);
      key(control(), "keydown", " ", true);
      settle();
      key(control(), "keyup", " ");
      settle();
      expect(lifted()).toBe(false);
    });

    it("lets go when the switch loses focus with the key down", () => {
      render(<GlassSwitch />);
      key(control(), "keydown", "Enter");
      settle();
      expect(lifted()).toBe(true);
      act(() => {
        control().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      settle();
      expect(lifted()).toBe(false);
    });

    it("leaves a pointer's press alone", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      key(control(), "keydown", " ");
      key(control(), "keyup", " ");
      settle();
      expect(lifted()).toBe(true);
      pointer(control(), "pointerup", at(15));
      expect(checked()).toBe("true");
    });

    it("passes key events on to the handlers it was given", () => {
      const onKeyDown = vi.fn();
      const onKeyUp = vi.fn();
      render(<GlassSwitch onKeyDown={onKeyDown} onKeyUp={onKeyUp} />);
      key(control(), "keydown", "a");
      key(control(), "keyup", "a");
      expect(onKeyDown).toHaveBeenCalledTimes(1);
      expect(onKeyUp).toHaveBeenCalledTimes(1);
    });
  });

  describe("active", () => {
    it("holds the thumb lifted with nothing pressing it", () => {
      render(<GlassSwitch active />);
      settle();
      expect(lifted()).toBe(true);
      expect(checked()).toBe("false");
      flushFrames(20);
      expect(lifted()).toBe(true);

      render(<GlassSwitch active={false} />);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.width).toBe("36px");
    });

    it("still toggles, and stays lifted through it", () => {
      render(<GlassSwitch active />);
      settle();
      tap();
      expect(checked()).toBe("true");
      settle();
      expect(lifted()).toBe(true);
      expect(parseFloat(face().style.left) + parseFloat(face().style.width) / 2).toBeCloseTo(27 + 18, 1);
    });

    it("does not lift a disabled switch", () => {
      render(<GlassSwitch active disabled />);
      settle();
      expect(lifted()).toBe(false);
      render(<GlassSwitch active />);
      settle();
      expect(lifted()).toBe(true);
      render(<GlassSwitch active disabled />);
      settle();
      expect(lifted()).toBe(false);
    });
  });

  describe("geometry", () => {
    it("places the face, the track and the fill itself, at mount", () => {
      render(<GlassSwitch />);
      expect(face().style.left).toBe(OFF);
      expect(face().style.top).toBe("5px");
      expect(face().style.width).toBe("36px");
      expect(face().style.height).toBe("26px");
      expect(face().style.opacity).toBe("1");
      expect(facePaint().style.clipPath).toBe(capsule(36, 26));
      expect(track().style.clipPath).toBe(capsule(68 - MD.trackInsetX * 2, 30));
      expect(fill().style.opacity).toBe("0");
      // Nothing moves: one frame to be sure of it, and none after.
      flushFrames();
      expect(frames.size).toBe(0);
      expect(face().style.left).toBe(OFF);
    });

    it("starts on the on side when it starts checked", () => {
      render(<GlassSwitch defaultChecked />);
      expect(face().style.left).toBe(ON);
      expect(fill().style.opacity).toBe("1");
      expect(cssVar("--lgds-switch-color-opacity")).toBe("1");
    });

    it.each(["sm", "md", "lg", "xl"] as const)("has the %s preset's sizes", (size) => {
      const preset = GLASS_SWITCH_SIZE_PRESETS[size];
      rect = { left: 0, top: 0, width: preset.switchWidth, height: preset.controlHeight };
      render(<GlassSwitch defaultChecked size={size} />);
      const { width, height } = preset.lens;
      expect(face().style.width).toBe(`${width}px`);
      expect(face().style.height).toBe(`${height}px`);
      expect(face().style.left).toBe(`${preset.switchWidth - preset.thumbInsetX - width}px`);
      expect(face().style.top).toBe(`${(preset.controlHeight - height) / 2}px`);
      expect(facePaint().style.clipPath).toBe(capsule(width, height));
      expect(track().style.clipPath).toBe(
        capsule(preset.switchWidth - preset.trackInsetX * 2, preset.trackHeight),
      );
      // And the same numbers for the stylesheet, which draws the first paint.
      expect(cssVar("--lgds-switch-thumb-width")).toBe(`${width}px`);
      expect(cssVar("--lgds-switch-thumb-height")).toBe(`${height}px`);
      expect(cssVar("--lgds-switch-thumb-inset-x")).toBe(`${preset.thumbInsetX}px`);
      expect(cssVar("--lgds-switch-track-inset-x")).toBe(`${preset.trackInsetX}px`);
      expect(cssVar("--lgds-switch-track-height")).toBe(`${preset.trackHeight}px`);
      expect(cssVar("--lgds-switch-hit-area")).toBe(`${preset.controlHeight}px`);
    });

    it("re-places everything when the size changes", () => {
      render(<GlassSwitch defaultChecked />);
      rect = { left: 0, top: 0, width: 98, height: 44 };
      render(<GlassSwitch defaultChecked size="lg" />);
      expect(face().style.width).toBe("54px");
      expect(face().style.left).toBe(`${98 - 6 - 54}px`);
      expect(track().style.clipPath).toBe(capsule(90, 36));
      settle();
    });

    it("takes a thumb size from glassLens", () => {
      render(<GlassSwitch glassLens={{ width: 30, height: 22 }} />);
      expect(face().style.width).toBe("30px");
      expect(face().style.height).toBe("22px");
      expect(face().style.top).toBe("7px");
      expect(cssVar("--lgds-switch-thumb-width")).toBe("30px");
      expect(cssVar("--lgds-switch-thumb-height")).toBe("22px");
      expect(facePaint().style.clipPath).toBe(capsule(30, 22));
    });

    it("is at least as tall as its thumb, or as tall as it is told", () => {
      render(<GlassSwitch glassLens={{ height: 50 }} />);
      expect(cssVar("--lgds-switch-hit-area")).toBe("50px");
      render(<GlassSwitch controlHeight={60} glassLens={{ height: 50 }} />);
      expect(cssVar("--lgds-switch-hit-area")).toBe("60px");
      render(<GlassSwitch controlHeight={20} />);
      expect(cssVar("--lgds-switch-hit-area")).toBe("20px");
      settle();
    });

    it("takes a track height", () => {
      render(<GlassSwitch trackHeight={18} />);
      expect(cssVar("--lgds-switch-track-height")).toBe("18px");
      expect(track().style.clipPath).toBe(capsule(62, 18));
    });

    it("takes its colours, or the theme's", () => {
      render(<GlassSwitch />);
      expect(cssVar("--lgds-switch-fill-bg")).not.toBe("");
      expect(cssVar("--lgds-switch-track-bg")).not.toBe("");
      render(<GlassSwitch fillColor="rgb(1, 2, 3)" trackColor="rgb(4, 5, 6)" />);
      expect(cssVar("--lgds-switch-fill-bg")).toBe("rgb(1, 2, 3)");
      expect(cssVar("--lgds-switch-track-bg")).toBe("rgb(4, 5, 6)");
      settle();
    });

    it("takes a width, in px or as written", () => {
      const width = () => getComputedStyle(container()).getPropertyValue("--lgds-switch-width").trim();
      render(<GlassSwitch />);
      expect(width()).toBe("68px");
      render(<GlassSwitch switchWidth={120} />);
      expect(width()).toBe("120px");
      render(<GlassSwitch switchWidth="10rem" />);
      expect(width()).toBe("10rem");
    });

    it("puts className and style on the container, over its own variables", () => {
      render(
        <GlassSwitch className="mine" style={{ marginTop: 4, ["--lgds-switch-fill-bg" as string]: "red" }} />,
      );
      expect(container().classList.contains("mine")).toBe(true);
      expect(container().style.marginTop).toBe("4px");
      expect(cssVar("--lgds-switch-fill-bg")).toBe("red");
    });

    it("does not run frames for a render that changes nothing it draws", () => {
      const settings = () => ({ growX: 0.3 });
      render(<GlassSwitch label="a" thumbLook={settings()} />);
      settle();
      // New objects with the same content, and a new label.
      render(<GlassSwitch label="b" thumbLook={settings()} />);
      expect(frames.size).toBe(0);
      render(<GlassSwitch label="b" thumbLook={{ growX: 0.31 }} />);
      expect(frames.size).toBe(1);
      settle();
    });

    it("mirrors right to left", () => {
      render(<GlassSwitch />);
      control().style.direction = "rtl";
      // Any change to what it draws has it measure again.
      render(<GlassSwitch trackHeight={28} />);
      settle();
      expect(face().style.left).toBe(ON);

      // On is to the left.
      pointer(control(), "pointerdown", at(55));
      pointer(control(), "pointermove", at(12));
      pointer(control(), "pointerup", at(12));
      expect(checked()).toBe("true");
      settle();
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("1");
    });
  });

  describe("props that tune the glass", () => {
    // (An engine mode means nothing to the lens look; "blue" is no tint's name, so no tint.)
    const classicOnly = {
      engineMode: "ts",
      glassSurfaceBlur: 4,
      glassTint: "blue",
      materialDeformation: false,
    } as unknown as Partial<GlassSwitchProps>;

    it("are accepted and never reach the DOM", () => {
      render(<GlassSwitch {...classicOnly} />);
      const html = host.innerHTML.toLowerCase();
      for (const name of Object.keys(classicOnly)) expect(html).not.toContain(name.toLowerCase());
      // React says so when a prop it does not know reaches an element.
      expect(errors).toEqual([]);
      tap();
      expect(checked()).toBe("true");
    });

    it("do not reach the DOM for renderer or glassBackdrop either", () => {
      render(<GlassSwitch glassBackdrop={{ image: "/switch-backdrop.png" }} renderer="canvas" />);
      const html = host.innerHTML.toLowerCase();
      expect(html).not.toContain("renderer");
      expect(html).not.toContain("glassbackdrop");
      expect(html).not.toContain("switch-backdrop");
      expect(errors).toEqual([]);
    });
  });

  describe("renderer", () => {
    it("keeps one lens element through a change of renderer", () => {
      render(<GlassSwitch renderer="canvas" />);
      const first = lens();
      render(<GlassSwitch renderer="webgl" />);
      expect(control().querySelectorAll(".lgds-thumb-lens")).toHaveLength(1);
      expect(lens()).not.toBe(first);
      expect(first!.isConnected).toBe(false);
      settle();
    });

    it("draws the SVG renderer's switch like the automatic one", () => {
      render(<GlassSwitch />);
      const first = lens();
      render(<GlassSwitch renderer="svg" />);
      expect(lens()).toBe(first);
    });
  });

  describe("after it has come to rest", () => {
    // At mount the switch runs a frame. These start from a switch that is asleep, so that
    // whatever happens next has to wake it by itself.
    function resting(ui: React.ReactElement): void {
      render(ui);
      settle();
      expect(frames.size).toBe(0);
    }

    it("slides to a controlled prop that changes", () => {
      resting(<GlassSwitch checked={false} />);
      render(<GlassSwitch checked />);
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(face().style.left).toBe(ON);
      expect(fill().style.opacity).toBe("1");
    });

    it("lands a press that was held until the thumb stopped moving", () => {
      resting(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      settle();
      expect(lifted()).toBe(true);
      pointer(control(), "pointerup", at(15));
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(ON);
    });

    it("follows a drag that starts after the thumb stopped moving", () => {
      resting(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      settle();
      const before = parseFloat(face().style.left);
      pointer(control(), "pointermove", at(40));
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(parseFloat(face().style.left)).toBeGreaterThan(before + 5);
      pointer(control(), "pointerup", at(40));
      settle();
    });

    it("lets the thumb down when a press held that long is cancelled", () => {
      resting(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      settle();
      expect(lifted()).toBe(true);
      pointer(control(), "pointercancel", at(15));
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(OFF);
    });

    it("lets the thumb down, where it was, when the owner declines a tap held that long", () => {
      const onCheckedChange = vi.fn();
      resting(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
      pointer(control(), "pointerdown", at(15));
      settle();
      pointer(control(), "pointerup", at(15));
      expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(lifted()).toBe(false);
      expect(face().style.left).toBe(OFF);
    });

    it("lets the thumb down when a held key is released", () => {
      resting(<GlassSwitch />);
      key(control(), "keydown", " ");
      settle();
      expect(lifted()).toBe(true);
      key(control(), "keyup", " ");
      expect(frames.size).toBeGreaterThan(0);
      settle();
      expect(lifted()).toBe(false);
    });
  });

  describe("a press that ends without a toggle", () => {
    it("leaves the thumb where it was when a key is let go on a switch whose owner declines", () => {
      const onCheckedChange = vi.fn();
      render(<GlassSwitch checked={false} onCheckedChange={onCheckedChange} />);
      key(control(), "keydown", "Enter");
      settle();
      key(control(), "keyup", "Enter");
      click();
      expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
      settle();
      expect(checked()).toBe("false");
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("0");
    });

    it("leaves the thumb where it was when focus is lost with the key down", () => {
      render(<GlassSwitch />);
      key(control(), "keydown", "Enter");
      settle();
      act(() => {
        control().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      settle();
      expect(checked()).toBe("false");
      expect(face().style.left).toBe(OFF);
      expect(fill().style.opacity).toBe("0");
    });

    it.each([["pointercancel"], ["lostpointercapture"]])(
      "takes a press from another pointer after %s",
      (ending) => {
        render(<GlassSwitch />);
        pointer(control(), "pointerdown", at(15), { pointerId: 1 });
        pointer(control(), ending, at(15), { pointerId: 1 });
        expect(checked()).toBe("false");
        wait(600);
        pointer(control(), "pointerdown", at(15), { pointerId: 2 });
        pointer(control(), "pointerup", at(15), { pointerId: 2 });
        expect(checked()).toBe("true");
        settle();
      },
    );

    it("keeps a pointer's press through a loss of focus", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
      settle();
      act(() => {
        control().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      settle();
      expect(lifted()).toBe(true);
      pointer(control(), "pointerup", at(15));
      expect(checked()).toBe("true");
      settle();
    });

    it("takes a press from another pointer after it was disabled in the middle of one", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15), { pointerId: 1 });
      render(<GlassSwitch disabled />);
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15), { pointerId: 2 });
      pointer(control(), "pointerup", at(15), { pointerId: 2 });
      expect(checked()).toBe("true");
      settle();
    });
  });

  describe("the checkbox, after the switch has mirrored a toggle to it", () => {
    it("still reports a click made on it directly", () => {
      const onCheckedChange = vi.fn();
      const onClick = vi.fn();
      render(<GlassSwitch onCheckedChange={onCheckedChange} onClick={onClick} />);
      click();
      expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
      const clicksSoFar = onClick.mock.calls.length;
      act(() => checkbox().click());
      expect(onCheckedChange).toHaveBeenCalledTimes(2);
      expect(onCheckedChange).toHaveBeenLastCalledWith(false);
      expect(onClick.mock.calls.length).toBe(clicksSoFar + 1);
      expect(checked()).toBe("false");
      settle();
    });
  });

  describe("the lens's stylesheet", () => {
    it("is in the page once a switch has rendered", () => {
      render(<GlassSwitch />);
      const styles = document.head.querySelectorAll('style[data-lgds-global="lgds-thumb-lens"]');
      expect(styles).toHaveLength(1);
      expect(styles[0]!.textContent).toContain(".lgds-thumb-lens");
    });
  });

  describe("unmounting", () => {
    it("takes the lens with it and asks for no more frames", () => {
      render(<GlassSwitch />);
      pointer(control(), "pointerdown", at(15));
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
      render(<GlassSwitch defaultChecked />);
      unmount();
      expect(host.querySelector(".lgds-thumb-lens")).toBeNull();
      expect(glassTicker.size).toBe(0);
      expect(frames.size).toBe(0);
    });
  });
});
