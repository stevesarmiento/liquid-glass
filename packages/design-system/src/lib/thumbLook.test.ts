import { describe, expect, it } from "vitest";

import {
  GLASS_THUMB_LENS_LOOKS,
  resolveThumbLook,
  thumbLookSettings,
  type GlassThumbLookSettings,
} from "./thumbLook";

const SIZE = { width: 60, height: 40 };
const custom = (overrides: Partial<GlassThumbLookSettings>): GlassThumbLookSettings => ({
  ...GLASS_THUMB_LENS_LOOKS.switch,
  ...overrides,
});

describe("thumbLookSettings", () => {
  it("the classic look, named or left out, has no settings", () => {
    expect(thumbLookSettings(undefined, "switch")).toBeNull();
    expect(thumbLookSettings("classic", "switch")).toBeNull();
    expect(thumbLookSettings("classic", "slider")).toBeNull();
  });

  it('"lens" is that kind of control\'s own lens', () => {
    expect(thumbLookSettings("lens", "switch")).toBe(GLASS_THUMB_LENS_LOOKS.switch);
    expect(thumbLookSettings("lens", "slider")).toBe(GLASS_THUMB_LENS_LOOKS.slider);
  });

  it("a settings object is used as given, whatever the control", () => {
    const settings = custom({ scaleX: 2 });
    expect(thumbLookSettings(settings, "switch")).toBe(settings);
    expect(thumbLookSettings(settings, "slider")).toBe(settings);
  });
});

describe("the two lenses", () => {
  it("the switch's draws what is under it smaller, right into the middle", () => {
    const { scaleX, scaleY, depth } = GLASS_THUMB_LENS_LOOKS.switch;
    expect(scaleX).toBeLessThan(0);
    expect(scaleY).toBeLessThan(0);
    expect(depth).toBeGreaterThanOrEqual(0.4);
  });

  it("the slider's leaves the middle alone and bends in a narrow band at the rim", () => {
    const { scaleX, scaleY, depth, sourceZoom } = GLASS_THUMB_LENS_LOOKS.slider;
    expect(scaleX).toBeGreaterThan(0);
    expect(scaleY).toBeGreaterThan(0);
    expect(depth).toBeLessThanOrEqual(0.2);
    expect(sourceZoom).toBe(1);
  });

  it("only the switch's rim takes the colour of its track", () => {
    expect(GLASS_THUMB_LENS_LOOKS.switch.reflect).toBeGreaterThan(0);
    expect(GLASS_THUMB_LENS_LOOKS.slider.reflect).toBe(0);
  });

  it("have the same settings", () => {
    expect(Object.keys(GLASS_THUMB_LENS_LOOKS.slider)).toEqual(Object.keys(GLASS_THUMB_LENS_LOOKS.switch));
  });
});

describe("resolveThumbLook", () => {
  it("sets nothing for the classic look", () => {
    expect(resolveThumbLook(undefined, "switch", SIZE)).toBeNull();
    expect(resolveThumbLook("classic", "slider", SIZE)).toBeNull();
  });

  it("turns the optics' shares into px of the thumb's SHORT side", () => {
    const look = resolveThumbLook(
      custom({ scaleX: -0.5, scaleY: 0.25, depth: 0.5, dome: 0.1, blur: 0.05 }),
      "switch",
      SIZE,
    )!;
    expect(look.lens).toMatchObject({ scaleX: -20, scaleY: 10, depth: 20, dome: 4, blur: 2 });
    // The same thumb turned on its side has the same short side.
    const turned = resolveThumbLook(custom({ scaleX: -0.5 }), "switch", { width: 40, height: 60 })!;
    expect(turned.lens.scaleX).toBe(-20);
  });

  it("scales with the thumb: twice the size, twice the px", () => {
    const small = resolveThumbLook("lens", "switch", { width: 30, height: 20 })!;
    const large = resolveThumbLook("lens", "switch", { width: 60, height: 40 })!;
    for (const key of ["scaleX", "scaleY", "depth"] as const) {
      expect(large.lens[key]).toBeCloseTo(small.lens[key]! * 2, 10);
    }
  });

  it("passes the settings that are not lengths through unchanged", () => {
    const look = resolveThumbLook(
      custom({ chroma: 0.7, splay: 0.3, maxSlope: 9, sourceZoom: 0.8 }),
      "switch",
      SIZE,
    )!;
    expect(look.lens).toMatchObject({ chroma: 0.7, splay: 0.3, maxSlope: 9 });
    expect(look.sourceZoom).toBe(0.8);
  });

  it("turns the map's own highlight off: the finish lights the thumb", () => {
    expect(resolveThumbLook("lens", "switch", SIZE)!.lens).toMatchObject({ glow: 0, edge: 0 });
    expect(resolveThumbLook("lens", "slider", SIZE)!.lens).toMatchObject({ glow: 0, edge: 0 });
  });

  it("never asks the engine for a negative depth, dome, blur or fringe", () => {
    const look = resolveThumbLook(custom({ depth: -1, dome: -1, blur: -1, chroma: -1 }), "switch", SIZE)!;
    expect(look.lens).toMatchObject({ depth: 0, dome: 0, blur: 0, chroma: 0 });
  });

  it("a thumb with no size yet still resolves", () => {
    const look = resolveThumbLook(custom({ scaleX: -0.5, shadowOffset: 0.5 }), "switch", {
      width: 0,
      height: 0,
    })!;
    expect(look.lens.scaleX).toBe(-0.5);
    expect(look.style["--lgds-thumb-outer"]).toContain("0 0.5px ");
  });

  describe("the finish", () => {
    const style = (overrides: Partial<GlassThumbLookSettings>) =>
      resolveThumbLook(custom(overrides), "switch", SIZE)!.style;

    it("draws the hairline outside the thumb, then the shadow under it", () => {
      const outer = style({
        hairline: 0.5,
        hairlineWidth: 0.85,
        shadow: 0.2,
        shadowOffset: 0.25,
        shadowBlur: 0.5,
      })["--lgds-thumb-outer"];
      expect(outer).toBe("0 0 0 0.85px rgba(0, 0, 0, 0.5), 0 10px 20px rgba(0, 0, 0, 0.2)");
    });

    it("lights the top edge, the bottom one less, then the track's colour, then the shade", () => {
      const inner = style({ gleam: 0.5, reflect: 0.3, shade: 0.2, shadeDepth: 0.25 })["--lgds-thumb-inner"];
      expect(inner).toBe(
        [
          "inset 0 1px 0.5px rgba(255, 255, 255, 0.5)",
          "inset 0 -1px 0.5px rgba(255, 255, 255, 0.35)",
          "inset 0 0 0 1.2px color-mix(in srgb, var(--lgds-thumb-accent, transparent) 30%, transparent)",
          "inset 0 0 10px rgba(0, 0, 0, 0.2)",
        ].join(", "),
      );
    });

    it("writes lengths to a hundredth of a px, not as the arithmetic left them", () => {
      // 0.1 x 3 is 0.30000000000000004; a third of 40 is 13.333...
      const third = resolveThumbLook(custom({ shadowBlur: 0.1, shadowOffset: 1 / 3 }), "switch", {
        width: 3,
        height: 3,
      })!;
      expect(third.style["--lgds-thumb-outer"]).toContain("0 1px 0.3px rgba");
      expect(style({ shadowOffset: 1 / 3, shadeDepth: 1 / 3 })["--lgds-thumb-outer"]).toContain("0 13.33px ");
      expect(style({ shadeDepth: 1 / 3 })["--lgds-thumb-inner"]).toContain("inset 0 0 13.33px ");
    });

    it("veils the face and takes the classic surface's border and shadow away", () => {
      expect(style({ veil: 0.08 })).toMatchObject({
        "--lgds-thumb-surface-bg": "rgba(255, 255, 255, 0.08)",
        "--lgds-thumb-surface-border": "transparent",
        "--lgds-thumb-surface-shadow": "none",
      });
    });

    it("keeps strengths within 0..1 and lengths at 0 or more", () => {
      const over = style({ hairline: 4, gleam: 4, reflect: 4, shade: 4, veil: 4, shadow: 4 });
      expect(over["--lgds-thumb-outer"]).toContain("rgba(0, 0, 0, 1), ");
      expect(over["--lgds-thumb-inner"]).toContain("rgba(255, 255, 255, 1)");
      expect(over["--lgds-thumb-inner"]).toContain("rgba(255, 255, 255, 0.7)");
      expect(over["--lgds-thumb-inner"]).toContain(" 100%, transparent)");
      expect(over["--lgds-thumb-surface-bg"]).toBe("rgba(255, 255, 255, 1)");

      const under = style({
        hairline: -1,
        hairlineWidth: -2,
        gleam: -1,
        reflect: -1,
        shade: -1,
        shadeDepth: -1,
        veil: -1,
        shadow: -1,
        shadowBlur: -1,
      });
      expect(under["--lgds-thumb-outer"]).toBe("0 0 0 0px rgba(0, 0, 0, 0), 0 8.8px 0px rgba(0, 0, 0, 0)");
      expect(under["--lgds-thumb-inner"]).toContain(" 0%, transparent)");
      expect(under["--lgds-thumb-inner"]).toContain("inset 0 0 0px rgba(0, 0, 0, 0)");
      expect(under["--lgds-thumb-surface-bg"]).toBe("rgba(255, 255, 255, 0)");
    });

    it("a setting that is not a number counts as none", () => {
      const broken = style({ hairline: Number.NaN, shadeDepth: Number.NaN });
      expect(broken["--lgds-thumb-outer"]).toContain("rgba(0, 0, 0, 0), ");
      expect(broken["--lgds-thumb-inner"]).toContain("inset 0 0 0px ");
    });

    it("sets exactly the five properties the thumb's styles read", () => {
      expect(Object.keys(resolveThumbLook("lens", "slider", SIZE)!.style).sort()).toEqual([
        "--lgds-thumb-inner",
        "--lgds-thumb-outer",
        "--lgds-thumb-surface-bg",
        "--lgds-thumb-surface-border",
        "--lgds-thumb-surface-shadow",
      ]);
    });
  });
});
