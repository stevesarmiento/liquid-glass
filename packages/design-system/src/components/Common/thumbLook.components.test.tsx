import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GLASS_THUMB_LENS_LOOKS, resolveThumbLook } from "../../lib/thumbLook";
import { GLASS_SLIDER_SIZE_PRESETS, GLASS_SWITCH_SIZE_PRESETS } from "./sizes";

/**
 * The thumb looks, through the two components that take them. GlassNode is
 * replaced by a recorder, and the control is given a size at mount, so the
 * pressed thumb mounts and what it is handed can be read.
 */

const nodes: Array<Record<string, unknown>> = [];

vi.mock("liquid-glass/react", async (original) => ({
  ...(await original<typeof import("liquid-glass/react")>()),
  GlassNode: (props: Record<string, unknown>) => {
    nodes.push(props);
    return null;
  },
}));

const { default: GlassSwitch } = await import("./GlassSwitch");
const { default: GlassSlider } = await import("./GlassSlider");
const switchStyles = await import("./GlassSwitch/styles");
const sliderStyles = await import("./GlassSlider/styles");
const { glassMotion } = await import("liquid-glass/react");

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const RECT = {
  left: 0,
  top: 0,
  width: 220,
  height: 40,
  right: 220,
  bottom: 40,
  x: 0,
  y: 0,
  toJSON: () => ({}),
};
const THUMB_VARS = [
  "--lgds-thumb-outer",
  "--lgds-thumb-inner",
  "--lgds-thumb-surface-bg",
  "--lgds-thumb-surface-border",
  "--lgds-thumb-surface-shadow",
];

describe("thumbLook on GlassSwitch and GlassSlider", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    nodes.length = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => RECT as DOMRect);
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

  const render = (ui: React.ReactElement) => act(() => root.render(ui));
  const node = () => nodes[nodes.length - 1];
  const lens = () => node().lens as Record<string, number>;
  const switchRoot = () => host.querySelector('[role="switch"]')!.parentElement as HTMLElement;
  const sliderRoot = () => host.querySelector("label") as HTMLElement;

  const SWITCH_LENS = GLASS_SWITCH_SIZE_PRESETS.md.lens;
  const SWITCH_PRESSED = {
    width: SWITCH_LENS.width * glassMotion.SWITCH_ACTIVE_LENS_SCALE_X,
    height: SWITCH_LENS.height * glassMotion.SWITCH_ACTIVE_LENS_SCALE_Y,
  };
  const SLIDER_LENS = GLASS_SLIDER_SIZE_PRESETS.md.lens;
  const SLIDER_PRESSED = {
    width: SLIDER_LENS.width * glassMotion.SLIDER_ACTIVE_LENS_SCALE,
    height: SLIDER_LENS.height * glassMotion.SLIDER_ACTIVE_LENS_SCALE,
  };

  describe("without a look, or with the classic one", () => {
    it.each([undefined, "classic" as const])("the switch is drawn as it always was (%s)", (look) => {
      render(<GlassSwitch active thumbLook={look} />);
      for (const name of THUMB_VARS) expect(switchRoot().style.getPropertyValue(name)).toBe("");
      expect(lens()).toMatchObject({
        scaleX: SWITCH_LENS.scaleX,
        scaleY: SWITCH_LENS.scaleY,
        depth: SWITCH_LENS.depth,
        glow: SWITCH_LENS.glow,
        edge: SWITCH_LENS.edge,
        maxSlope: SWITCH_LENS.maxSlope,
      });
      expect(node().sourceZoom).toBe(1);
    });

    it.each([undefined, "classic" as const])("the slider is drawn as it always was (%s)", (look) => {
      render(<GlassSlider active thumbLook={look} />);
      for (const name of THUMB_VARS) expect(sliderRoot().style.getPropertyValue(name)).toBe("");
      expect(lens()).toMatchObject({
        scaleX: SLIDER_LENS.scaleX,
        scaleY: SLIDER_LENS.scaleY,
        depth: SLIDER_LENS.depth,
        glow: SLIDER_LENS.glow,
        edge: SLIDER_LENS.edge,
      });
      expect(node().sourceZoom).toBe(1);
    });

    it("the styles fall back to the classic values when no look sets the properties", () => {
      for (const styles of [switchStyles, sliderStyles]) {
        const css = "switchGlobalCss" in styles ? styles.switchGlobalCss : styles.sliderGlobalCss;
        const flat = css.replace(/\s+/g, " ");
        expect(flat).toContain(
          "background: var( --lgds-thumb-surface-bg, radial-gradient(ellipse var(--lg-glass-highlight-width)",
        );
        expect(flat).toContain("var(--lg-glass-bg) );");
        expect(flat).toContain("border-color: var(--lgds-thumb-surface-border, var(--lg-glass-border));");
        expect(flat).toContain(
          "box-shadow: var( --lgds-thumb-surface-shadow, 0 10px 28px var(--lg-glass-shadow), inset 0 1px 0 var(--lg-glass-highlight), inset 0 -1px 0 rgba(0, 0, 0, 0.16) );",
        );
      }
    });

    it("the pressed thumb's own rules fall back to the classic values too", () => {
      render(
        <>
          <GlassSwitch active />
          <GlassSlider active />
        </>,
      );
      // styled-components writes its rules as text in the test environment.
      const sheet = Array.from(document.querySelectorAll("style"))
        .map((element) => element.textContent ?? "")
        .join("\n")
        .replace(/\s+/g, " ");
      // Every rule that reads one of the two properties (the switch's thumb
      // and the slider's, once per state they were drawn in) carries the
      // classic value as its fallback.
      const inner =
        /box-shadow: ?var\( ?--lgds-thumb-inner, ?inset 1px 0 0 rgba\(59, ?130, ?246, ?0\.44\), ?inset -1px 0 0 rgba\(100, ?116, ?139, ?0\.14\), ?inset 0 0 0 1px rgba\(148, ?163, ?184, ?0\.18\) ?\)/g;
      const innerUses = sheet.match(/--lgds-thumb-inner/g)?.length ?? 0;
      expect(innerUses).toBeGreaterThanOrEqual(2);
      expect(sheet.match(inner)).toHaveLength(innerUses);
      const outerUses = sheet.match(/--lgds-thumb-outer/g)?.length ?? 0;
      expect(outerUses).toBeGreaterThanOrEqual(2);
      expect(sheet.match(/box-shadow: ?var\(--lgds-thumb-outer, ?none\)/g)).toHaveLength(outerUses);
      // Both controls are in there.
      expect(sheet).toContain("--lgds-switch-lens-radius");
      expect(sheet).toContain("--lgds-slider-lens-radius");
    });
  });

  describe('with "lens"', () => {
    it("the switch gets the switch lens, sized for its pressed thumb", () => {
      render(<GlassSwitch active thumbLook="lens" />);
      const look = resolveThumbLook("lens", "switch", SWITCH_PRESSED)!;
      expect(lens()).toMatchObject(look.lens);
      expect(lens().scaleX).toBeLessThan(0);
      expect(node().sourceZoom).toBe(GLASS_THUMB_LENS_LOOKS.switch.sourceZoom);
      for (const [name, value] of Object.entries(look.style)) {
        expect(switchRoot().style.getPropertyValue(name)).toBe(value);
      }
      // Its size and shape are still the preset's.
      expect(lens().width).toBeCloseTo(SWITCH_PRESSED.width, 10);
      expect(lens().height).toBeCloseTo(SWITCH_PRESSED.height, 10);
      expect(lens().radius).toBe(SWITCH_LENS.radius);
    });

    it("the slider gets the slider lens, sized for its pressed thumb", () => {
      render(<GlassSlider active thumbLook="lens" />);
      const look = resolveThumbLook("lens", "slider", SLIDER_PRESSED)!;
      expect(lens()).toMatchObject(look.lens);
      expect(lens().scaleX).toBeGreaterThan(0);
      expect(node().sourceZoom).toBe(1);
      for (const [name, value] of Object.entries(look.style)) {
        expect(sliderRoot().style.getPropertyValue(name)).toBe(value);
      }
    });

    it("the two controls do not share a lens", () => {
      render(<GlassSwitch active thumbLook="lens" />);
      const switchLens = { ...lens() };
      render(<GlassSlider active thumbLook="lens" />);
      expect(Math.sign(lens().scaleX)).not.toBe(Math.sign(switchLens.scaleX));
    });

    it("the look follows the size", () => {
      render(<GlassSwitch active size="xl" thumbLook="lens" />);
      const preset = GLASS_SWITCH_SIZE_PRESETS.xl.lens;
      const look = resolveThumbLook("lens", "switch", {
        width: preset.width * glassMotion.SWITCH_ACTIVE_LENS_SCALE_X,
        height: preset.height * glassMotion.SWITCH_ACTIVE_LENS_SCALE_Y,
      })!;
      expect(lens()).toMatchObject(look.lens);
      expect(Math.abs(lens().scaleX)).toBeGreaterThan(
        Math.abs(resolveThumbLook("lens", "switch", SWITCH_PRESSED)!.lens.scaleX!),
      );
    });
  });

  describe("with settings of its own", () => {
    const settings = { ...GLASS_THUMB_LENS_LOOKS.switch, scaleX: 1.5, sourceZoom: 0.7, hairline: 0.9 };

    it("both controls use them as given", () => {
      render(<GlassSwitch active thumbLook={settings} />);
      expect(lens()).toMatchObject(resolveThumbLook(settings, "switch", SWITCH_PRESSED)!.lens);
      expect(node().sourceZoom).toBe(0.7);
      expect(switchRoot().style.getPropertyValue("--lgds-thumb-outer")).toContain("rgba(0, 0, 0, 0.9)");

      render(<GlassSlider active thumbLook={settings} />);
      expect(lens()).toMatchObject(resolveThumbLook(settings, "slider", SLIDER_PRESSED)!.lens);
      expect(node().sourceZoom).toBe(0.7);
      expect(sliderRoot().style.getPropertyValue("--lgds-thumb-outer")).toContain("rgba(0, 0, 0, 0.9)");
    });
  });

  describe("what still wins over a look", () => {
    it("glassLens overrides the look's optics, and its size is what the look is sized for", () => {
      render(<GlassSwitch active glassLens={{ scaleX: 7, height: 40 }} thumbLook="lens" />);
      expect(lens().scaleX).toBe(7);
      const look = resolveThumbLook("lens", "switch", {
        width: SWITCH_PRESSED.width,
        height: 40 * glassMotion.SWITCH_ACTIVE_LENS_SCALE_Y,
      })!;
      expect(lens().scaleY).toBeCloseTo(look.lens.scaleY!, 10);

      render(<GlassSlider active glassLens={{ depth: 3, width: 80 }} thumbLook="lens" />);
      expect(lens().depth).toBe(3);
      expect(lens().width).toBeCloseTo(80 * glassMotion.SLIDER_ACTIVE_LENS_SCALE, 10);
    });

    it("a glassLens width that becomes the short side is what the look is sized for", () => {
      render(<GlassSwitch active glassLens={{ width: 10 }} thumbLook="lens" />);
      const narrow = resolveThumbLook("lens", "switch", {
        width: 10 * glassMotion.SWITCH_ACTIVE_LENS_SCALE_X,
        height: SWITCH_PRESSED.height,
      })!;
      expect(lens().scaleY).toBeCloseTo(narrow.lens.scaleY!, 10);
      expect(lens().scaleY).not.toBeCloseTo(
        resolveThumbLook("lens", "switch", SWITCH_PRESSED)!.lens.scaleY!,
        3,
      );

      render(<GlassSlider active glassLens={{ width: 10 }} thumbLook="lens" />);
      const narrowSlider = resolveThumbLook("lens", "slider", {
        width: 10 * glassMotion.SLIDER_ACTIVE_LENS_SCALE,
        height: SLIDER_PRESSED.height,
      })!;
      expect(lens().scaleY).toBeCloseTo(narrowSlider.lens.scaleY!, 10);
      expect(lens().scaleY).not.toBeCloseTo(
        resolveThumbLook("lens", "slider", SLIDER_PRESSED)!.lens.scaleY!,
        3,
      );
    });

    it("glassSourceZoom overrides the look's zoom", () => {
      render(<GlassSwitch active glassSourceZoom={0.5} thumbLook="lens" />);
      expect(node().sourceZoom).toBe(0.5);
      render(<GlassSlider active glassSourceZoom={0.5} thumbLook="lens" />);
      expect(node().sourceZoom).toBe(0.5);
    });

    it("the style prop overrides a property the look set", () => {
      const style = { "--lgds-thumb-outer": "none" } as React.CSSProperties;
      render(<GlassSwitch active style={style} thumbLook="lens" />);
      expect(switchRoot().style.getPropertyValue("--lgds-thumb-outer")).toBe("none");
      render(<GlassSlider active style={style} thumbLook="lens" />);
      expect(sliderRoot().style.getPropertyValue("--lgds-thumb-outer")).toBe("none");
    });
  });

  it("the look is not passed on to the DOM", () => {
    render(
      <>
        <GlassSwitch thumbLook="lens" />
        <GlassSlider thumbLook="lens" />
      </>,
    );
    expect(host.querySelector("[thumblook], [thumbLook]")).toBeNull();
  });
});
