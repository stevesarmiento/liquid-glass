import {
  GLASS_BUTTON_SIZE_PRESETS,
  GLASS_SURFACE_LOOK_KEYS,
  defaultTheme,
  glassSurfaceLook,
  resolveSurfaceLook,
} from "@liquid-glass/design-system";
import { GLASS_THUMB_OPTICS_KEYS, LENS_PARAM_LIMITS, parseCssColor } from "liquid-glass";
import { describe, expect, it } from "vitest";

import { LOOK_CONTROL_GROUPS } from "./lookLabSettings";
import {
  SURFACE_APPEARANCES,
  SURFACE_COMPONENT_CHOICE,
  SURFACE_CONTROL_GROUPS,
  SURFACE_KINDS,
  SURFACE_MATERIALS,
  SURFACE_TINT_AMOUNT,
  changedSurfaceKeys,
  clampSurfaceValue,
  defaultSurfaceLabSettings,
  formatSurfaceSettings,
  parseSurfaceLabSettings,
  surfaceLabLookProp,
  surfaceLabSurface,
  surfaceLookValue,
  surfaceSettingCount,
  surfaceTintAmount,
  withSurfaceAppearance,
  withSurfaceMaterial,
  withSurfaceTintAmount,
  withSurfaceValue,
  type SurfaceLabEntry,
  type SurfaceLabSurface,
} from "./surfaceLabSettings";

const controls = SURFACE_CONTROL_GROUPS.flatMap((group) => group.controls);
const optics: string[] = [...GLASS_THUMB_OPTICS_KEYS];

const button = (entry: SurfaceLabEntry = { moved: {} }) => surfaceLabSurface("button", entry);
const menu = (entry: SurfaceLabEntry = { moved: {} }) => surfaceLabSurface("menu", entry);
const dialog = (entry: SurfaceLabEntry = { moved: {} }) => surfaceLabSurface("dialog", entry);

describe("the surface lab's controls", () => {
  it("has one slider for every number of the look, and no other", () => {
    expect(controls.map((entry) => entry.key).sort()).toEqual([...GLASS_SURFACE_LOOK_KEYS].sort());
  });

  it("is grouped like the look lists its numbers, and in its order", () => {
    expect(SURFACE_CONTROL_GROUPS.map((group) => group.title)).toEqual([
      "Shape",
      "What is behind",
      "The rim's bend",
      "The face",
      "Light",
      "Outline and shadow",
      "Our lens: bend",
      "Our lens: light and blur",
    ]);
    const keys = (title: string) =>
      SURFACE_CONTROL_GROUPS.find((group) => group.title === title)!.controls.map((entry) => entry.key);
    expect(keys("Shape")).toEqual(["smoothing"]);
    expect(keys("What is behind")).toEqual(["frost", "frostGamma", "dim"]);
    expect(keys("The rim's bend")).toEqual(["bezel", "pull", "falloff", "dispersion"]);
    expect(keys("The face")).toEqual([
      "lift",
      "gain",
      "curve",
      "saturation",
      "tintColorR",
      "tintColorG",
      "tintColorB",
      "tintColor",
    ]);
    expect(keys("Light")).toEqual(["shine", "sheen", "pressLight"]);
    expect(keys("Outline and shadow")).toEqual([
      "hairline",
      "hairlineCap",
      "hairlineWidth",
      "shadow",
      "shadowX",
      "shadowY",
      "shadowBlur",
      "shadowSpread",
    ]);
    // What is not the library's own lens comes first, as the look lists it.
    expect(controls.map((entry) => entry.key).filter((key) => !optics.includes(key))).toEqual(
      GLASS_SURFACE_LOOK_KEYS.filter((key) => !optics.includes(key)),
    );
  });

  it("says what every slider is and what it does, over a range that has a width", () => {
    for (const entry of [...controls, SURFACE_TINT_AMOUNT]) {
      expect(entry.label, entry.label).toMatch(/^\S/);
      expect(entry.hint, entry.label).toMatch(/^\S/);
      expect(entry.max, entry.label).toBeGreaterThan(entry.min);
    }
    expect(new Set(controls.map((entry) => entry.label)).size).toBe(controls.length);
  });

  it("can reach the shipped value of every number, whatever the surface", () => {
    const boxes = [
      ...Object.values(GLASS_BUTTON_SIZE_PRESETS).map((preset) => ({
        width: preset.lens.width,
        height: preset.height,
      })),
      { width: 48, height: 48 },
      { width: 224, height: 200 },
      { width: 640, height: 480 },
    ];
    let checked = 0;
    for (const material of SURFACE_MATERIALS) {
      for (const appearance of SURFACE_APPEARANCES) {
        for (const floating of [false, true]) {
          for (const tintAmount of [undefined, 0, 0.25, 0.5, 1]) {
            for (const box of boxes) {
              const look = glassSurfaceLook({ material, appearance, floating, tintAmount, ...box });
              const where = `${material}.${appearance}.${floating}.${tintAmount}.${box.width}x${box.height}`;
              for (const entry of controls) {
                expect(look[entry.key], `${where}.${entry.key}`).toBeGreaterThanOrEqual(entry.min);
                expect(look[entry.key], `${where}.${entry.key}`).toBeLessThanOrEqual(entry.max);
                checked += 1;
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(2 * 2 * 2 * 5 * boxes.length * GLASS_SURFACE_LOOK_KEYS.length);
  });

  it("gives every number of the look's own a range the glass can draw", () => {
    const ranges = Object.fromEntries(
      controls
        .filter((entry) => !optics.includes(entry.key))
        .map((entry) => [entry.key, [entry.min, entry.max]]),
    );
    expect(ranges).toEqual({
      smoothing: [0, 1],
      frost: [0, 40],
      // What the pass holds the gamma to.
      frostGamma: [0.25, 4],
      dim: [0, 1],
      // The pass keeps the rim at least 1 px deep, and its falloff at 0.5 or more.
      bezel: [1, 60],
      pull: [0, 1],
      falloff: [0.5, 8],
      dispersion: [0, 1],
      lift: [0, 1],
      gain: [0, 2],
      curve: [0, 1],
      saturation: [0, 3],
      tintColorR: [0, 1],
      tintColorG: [0, 1],
      tintColorB: [0, 1],
      tintColor: [0, 1],
      shine: [0, 1],
      sheen: [0, 0.5],
      pressLight: [0, 1],
      hairline: [0, 1],
      hairlineCap: [0, 1],
      hairlineWidth: [0, 3],
      shadow: [0, 1],
      // A shadow can fall to any side, and be shrunk as well as grown.
      shadowX: [-40, 40],
      shadowY: [-40, 40],
      shadowBlur: [0, 96],
      shadowSpread: [-20, 40],
    });
  });

  it("covers the button, the menu and the dialog, both materials and both appearances", () => {
    expect(SURFACE_KINDS).toEqual(["button", "menu", "dialog"]);
    expect(SURFACE_MATERIALS).toEqual(["regular", "clear"]);
    expect(SURFACE_APPEARANCES).toEqual(["light", "dark"]);
  });
});

describe("the library's own lens in the surface lab", () => {
  const ours = SURFACE_CONTROL_GROUPS.filter((group) => group.title.startsWith("Our lens"));
  const oursControls = ours.flatMap((group) => group.controls);

  it("has the thumb lab's sliders for it, after the look's: same keys, labels, hints and ranges", () => {
    expect(ours).toEqual(LOOK_CONTROL_GROUPS.filter((group) => group.title.startsWith("Our lens")));
    expect(ours.map((group) => group.title)).toEqual(["Our lens: bend", "Our lens: light and blur"]);
    expect(SURFACE_CONTROL_GROUPS.slice(-2)).toEqual(ours);
    expect(oursControls.map((entry) => entry.key).sort()).toEqual([...GLASS_THUMB_OPTICS_KEYS].sort());
    // Just what a slider is: nothing of the thumb lab's own comes along.
    for (const entry of oursControls) {
      expect(Object.keys(entry).sort()).toEqual(["hint", "key", "label", "max", "min"]);
    }
  });

  it("is off as shipped, on every kind", () => {
    for (const kind of SURFACE_KINDS) {
      const look = glassSurfaceLook(surfaceLabSurface(kind, { moved: {} }));
      for (const key of ["scaleX", "scaleY", "chroma", "glow", "edge", "blur"] as const) {
        expect(look[key], `${kind}.${key}`).toBe(0);
      }
    }
  });

  it("never lets a slider leave the range the library itself keeps", () => {
    for (const entry of oursControls) {
      const limit = LENS_PARAM_LIMITS[entry.key as keyof typeof LENS_PARAM_LIMITS];
      expect(entry.min, entry.key).toBeGreaterThanOrEqual(limit.min);
      expect(entry.max, entry.key).toBeLessThanOrEqual(limit.max);
    }
  });
});

describe("surfaceLabSurface", () => {
  it("is what each component picks until the lab chooses", () => {
    expect(button()).toEqual({
      material: "regular",
      appearance: "dark",
      width: 104,
      height: 38,
      floating: false,
      tintAmount: undefined,
    });
    expect(menu()).toEqual({
      material: "regular",
      appearance: "dark",
      width: 224,
      height: 200,
      floating: true,
      tintAmount: undefined,
    });
    expect(dialog()).toEqual({
      material: "regular",
      appearance: "light",
      width: 380,
      height: 240,
      floating: true,
      tintAmount: undefined,
    });
  });

  it("takes what the lab chose over the component's choice", () => {
    expect(button({ moved: {}, material: "clear" })).toMatchObject({ material: "clear", appearance: "dark" });
    expect(button({ moved: {}, appearance: "light" })).toMatchObject({
      material: "regular",
      appearance: "light",
    });
    expect(dialog({ moved: {}, appearance: "dark", tintAmount: 0.8 })).toMatchObject({
      appearance: "dark",
      tintAmount: 0.8,
      floating: true,
    });
  });

  it("knows the component's choice as the default theme makes it: dark glass under light text", () => {
    const luminance = (color: string): number => {
      const [r, g, b] = parseCssColor(color)!;
      return 0.2126 * r ** 2.2 + 0.7152 * g ** 2.2 + 0.0722 * b ** 2.2;
    };
    const glassUnder = (color: string) => (luminance(color) >= 0.4 ? "dark" : "light");
    expect(SURFACE_COMPONENT_CHOICE.button.appearance).toBe(glassUnder(defaultTheme.component.buttonText));
    expect(SURFACE_COMPONENT_CHOICE.menu.appearance).toBe(glassUnder(defaultTheme.component.buttonText));
    expect(SURFACE_COMPONENT_CHOICE.dialog.appearance).toBe(glassUnder(defaultTheme.component.modalText));
    for (const kind of SURFACE_KINDS) expect(SURFACE_COMPONENT_CHOICE[kind].material).toBe("regular");
  });

  it("gives every size of button the one look, and floating glass its own shadow", () => {
    for (const preset of Object.values(GLASS_BUTTON_SIZE_PRESETS)) {
      expect(
        glassSurfaceLook({ ...button(), width: preset.lens.width, height: preset.height }),
        `${preset.height}`,
      ).toEqual(glassSurfaceLook(button()));
    }
    expect(glassSurfaceLook(menu())).toEqual(glassSurfaceLook({ ...menu(), width: 999, height: 999 }));
    expect(glassSurfaceLook(menu()).shadow).toBeGreaterThan(glassSurfaceLook(button()).shadow);
    expect(glassSurfaceLook(dialog()).shadowBlur).toBe(48);
  });

  it("is the surface the components resolve their own look for", () => {
    const sameAs = (surface: SurfaceLabSurface) =>
      resolveSurfaceLook("glass", {
        width: surface.width,
        height: surface.height,
        appearance: surface.appearance,
        material: surface.material,
        floating: surface.floating,
      });
    for (const surface of [button(), menu(), dialog()]) {
      expect(glassSurfaceLook(surface)).toEqual(sameAs(surface));
    }
  });
});

describe("clampSurfaceValue", () => {
  it("keeps a value inside its slider's range", () => {
    expect(clampSurfaceValue("hairline", 0.4)).toBe(0.4);
    expect(clampSurfaceValue("hairline", 7)).toBe(1);
    expect(clampSurfaceValue("hairline", -7)).toBe(0);
    expect(clampSurfaceValue("frost", 99)).toBe(40);
    expect(clampSurfaceValue("bezel", 0)).toBe(1);
    expect(clampSurfaceValue("shadowY", -99)).toBe(-40);
    expect(clampSurfaceValue("shadowSpread", -99)).toBe(-20);
    expect(clampSurfaceValue("chroma", 99)).toBe(8);
    expect(clampSurfaceValue("splay", 0)).toBe(0.001);
  });

  it("is no setting when it is not a number", () => {
    for (const bad of [undefined, null, "0.5", Number.NaN, Infinity, -Infinity, {}, [1]]) {
      expect(clampSurfaceValue("frost", bad)).toBeUndefined();
    }
  });

  it("leaves a number it has no slider for as it is", () => {
    expect(clampSurfaceValue("gleam" as never, 500)).toBe(500);
  });
});

describe("the choices: material, appearance and tint amount", () => {
  const moved = { frost: 4 };

  it("records a material or an appearance, and forgets one that is not known", () => {
    expect(withSurfaceMaterial({ moved }, "clear")).toStrictEqual({ moved, material: "clear" });
    expect(withSurfaceMaterial({ moved, material: "clear" }, "regular")).toStrictEqual({
      moved,
      material: "regular",
    });
    for (const none of [undefined, null, "", "frosted", 1, "light"]) {
      expect(withSurfaceMaterial({ moved, material: "clear", tintAmount: 0.2 }, none)).toStrictEqual({
        moved,
        tintAmount: 0.2,
      });
    }
    expect(withSurfaceAppearance({ moved }, "dark")).toStrictEqual({ moved, appearance: "dark" });
    expect(withSurfaceAppearance({ moved, appearance: "dark" }, "light")).toStrictEqual({
      moved,
      appearance: "light",
    });
    for (const none of [undefined, null, "", "auto", 0, "clear"]) {
      expect(withSurfaceAppearance({ moved, appearance: "dark", material: "clear" }, none)).toStrictEqual({
        moved,
        material: "clear",
      });
    }
  });

  it("does not touch what it was given", () => {
    const entry: SurfaceLabEntry = { moved, material: "clear", appearance: "dark", tintAmount: 0.2 };
    const before = structuredClone(entry);
    withSurfaceMaterial(entry, undefined);
    withSurfaceAppearance(entry, "light");
    withSurfaceTintAmount(entry, 0.9);
    expect(entry).toStrictEqual(before);
  });

  it("keeps the tint amount inside 0..1, and forgets it on the look's own or when it is no number", () => {
    expect(SURFACE_TINT_AMOUNT.base).toBe(0.5);
    expect([SURFACE_TINT_AMOUNT.min, SURFACE_TINT_AMOUNT.max]).toEqual([0, 1]);
    expect(withSurfaceTintAmount({ moved }, 0.7)).toStrictEqual({ moved, tintAmount: 0.7 });
    expect(withSurfaceTintAmount({ moved }, 0)).toStrictEqual({ moved, tintAmount: 0 });
    expect(withSurfaceTintAmount({ moved }, 7)).toStrictEqual({ moved, tintAmount: 1 });
    expect(withSurfaceTintAmount({ moved }, -7)).toStrictEqual({ moved, tintAmount: 0 });
    expect(withSurfaceTintAmount({ moved, tintAmount: 0.7 }, 0.5)).toStrictEqual({ moved });
    for (const bad of [undefined, null, "0.7", Number.NaN, Infinity]) {
      expect(withSurfaceTintAmount({ moved, tintAmount: 0.7, material: "clear" }, bad)).toStrictEqual({
        moved,
        material: "clear",
      });
    }
    expect(surfaceTintAmount({ moved })).toBe(0.5);
    expect(surfaceTintAmount({ moved, tintAmount: 0 })).toBe(0);
    expect(surfaceTintAmount({ moved, tintAmount: 0.9 })).toBe(0.9);
    // The look's own amount is the one the library takes when it is given none.
    expect(glassSurfaceLook({ tintAmount: SURFACE_TINT_AMOUNT.base })).toEqual(glassSurfaceLook({}));
  });
});

describe("parseSurfaceLabSettings", () => {
  it("gives the shipped look for nothing, for rubbish and for the wrong shape", () => {
    for (const text of [
      null,
      undefined,
      "",
      "{",
      "null",
      "7",
      '"glass"',
      "[]",
      '{"button":7,"menu":null,"dialog":"glass"}',
      '{"button":{"moved":7},"menu":{"moved":null},"dialog":{"moved":"x"}}',
    ]) {
      expect(parseSurfaceLabSettings(text), String(text)).toStrictEqual(defaultSurfaceLabSettings());
    }
  });

  it("keeps what it knows, clamps the numbers, and drops the rest", () => {
    const parsed = parseSurfaceLabSettings(
      JSON.stringify({
        button: {
          moved: { frost: 4, hairline: 9, gleam: 0.4, lift: "0.3", shadow: null, growX: 0.5 },
          material: "clear",
          appearance: "sepia",
          tintAmount: 3,
          floating: true,
        },
        menu: { moved: { shadowY: -99 }, material: "glass", appearance: "light", tintAmount: "0.2" },
        // Numbers outside `moved` are not settings.
        dialog: { frost: 4, tintAmount: 0.5 },
        switch: { moved: { frost: 1 } },
      }),
    );
    // Strictly: what was dropped is not there at all, not there as undefined.
    expect(parsed).toStrictEqual({
      button: { moved: { frost: 4, hairline: 1 }, material: "clear", tintAmount: 1 },
      menu: { moved: { shadowY: -40 }, appearance: "light" },
      dialog: { moved: {} },
    });
  });

  it("gives a fresh object every time", () => {
    const a = defaultSurfaceLabSettings();
    a.button.moved.frost = 3;
    a.menu.material = "clear";
    expect(defaultSurfaceLabSettings()).toStrictEqual({
      button: { moved: {} },
      menu: { moved: {} },
      dialog: { moved: {} },
    });
    expect(parseSurfaceLabSettings(null).button).not.toBe(parseSurfaceLabSettings(null).button);
  });

  it("reads back what it wrote", () => {
    const settings = {
      button: { moved: { frost: 3.5, shadowBlur: 12 }, material: "clear" as const },
      menu: { moved: { scaleX: -12 }, appearance: "light" as const, tintAmount: 0.75 },
      dialog: { moved: { lift: 0.25 }, material: "regular" as const, appearance: "dark" as const },
    };
    expect(parseSurfaceLabSettings(JSON.stringify(settings))).toStrictEqual(settings);
  });

  it("reads back every number of the look, for every kind", () => {
    // Each a quarter of the way along its slider.
    const moved = Object.fromEntries(
      controls.map((entry) => [entry.key, entry.min + (entry.max - entry.min) / 4]),
    );
    expect(Object.keys(moved).sort()).toEqual([...GLASS_SURFACE_LOOK_KEYS].sort());
    const settings = { button: { moved }, menu: { moved }, dialog: { moved } };
    expect(parseSurfaceLabSettings(JSON.stringify(settings))).toStrictEqual(settings);
  });
});

describe("surfaceLookValue and withSurfaceValue", () => {
  it("shows the default for the surface until a number is moved", () => {
    const light = glassSurfaceLook(dialog());
    const dark = glassSurfaceLook(dialog({ moved: {}, appearance: "dark" }));
    expect(dark.lift).not.toBe(light.lift);
    expect(surfaceLookValue(dialog(), {}, "lift")).toBe(light.lift);
    expect(surfaceLookValue(dialog({ moved: {}, appearance: "dark" }), {}, "lift")).toBe(dark.lift);
    expect(surfaceLookValue(dialog(), { lift: 0.9 }, "lift")).toBe(0.9);
    expect(surfaceLookValue(dialog(), { lift: 0 }, "lift")).toBe(0);
  });

  it("takes the default of its own material, tint amount and kind", () => {
    const clear = button({ moved: {}, material: "clear" });
    expect(surfaceLookValue(button(), {}, "frost")).toBe(10);
    expect(surfaceLookValue(clear, {}, "frost")).toBe(0);
    expect(surfaceLookValue(clear, {}, "dispersion")).toBe(0.22);
    expect(surfaceLookValue(button(), {}, "dispersion")).toBe(0);
    // Clear glass that floats carries text: a little frost.
    expect(surfaceLookValue(menu({ moved: {}, material: "clear" }), {}, "frost")).toBe(3);
    // More tint: more frost.
    expect(surfaceLookValue(button({ moved: {}, tintAmount: 1 }), {}, "frost")).toBe(14);
    expect(surfaceLookValue(button({ moved: {}, tintAmount: 0 }), {}, "frost")).toBe(6);
    // A button rests, a menu floats.
    expect(surfaceLookValue(button(), {}, "shadowBlur")).toBeCloseTo(4.4);
    expect(surfaceLookValue(menu(), {}, "shadowBlur")).toBe(48);
  });

  it("records a moved number, clamped, without touching what it was given", () => {
    const moved = { lift: 0.2 };
    const next = withSurfaceValue(button(), moved, "frost", 500);
    expect(next).toStrictEqual({ lift: 0.2, frost: 40 });
    expect(moved).toStrictEqual({ lift: 0.2 });
    expect(withSurfaceValue(button(), next, "frost", 2)).toStrictEqual({ lift: 0.2, frost: 2 });
  });

  it("forgets a number put back on the default for this surface", () => {
    expect(withSurfaceValue(button(), { frost: 3, lift: 0.2 }, "frost", 10)).toStrictEqual({ lift: 0.2 });
    // Clear glass's default is another number: on regular glass it is a setting.
    const clear = button({ moved: {}, material: "clear" });
    expect(withSurfaceValue(button(), {}, "frost", 0)).toStrictEqual({ frost: 0 });
    expect(withSurfaceValue(clear, { frost: 3 }, "frost", 0)).toStrictEqual({});
    expect(withSurfaceValue(clear, {}, "frost", 10)).toStrictEqual({ frost: 10 });
    // So is the other appearance's, and the other kind's.
    const dark = glassSurfaceLook(dialog({ moved: {}, appearance: "dark" })).lift;
    expect(withSurfaceValue(dialog(), {}, "lift", dark)).toStrictEqual({ lift: dark });
    expect(withSurfaceValue(dialog({ moved: {}, appearance: "dark" }), {}, "lift", dark)).toStrictEqual({});
    expect(withSurfaceValue(button(), {}, "shadowBlur", 48)).toStrictEqual({ shadowBlur: 48 });
    expect(withSurfaceValue(menu(), { shadowBlur: 4 }, "shadowBlur", 48)).toStrictEqual({});
    // And the default at another tint amount.
    expect(withSurfaceValue(button({ moved: {}, tintAmount: 1 }), {}, "frost", 10)).toStrictEqual({
      frost: 10,
    });
    expect(withSurfaceValue(button({ moved: {}, tintAmount: 1 }), { frost: 2 }, "frost", 14)).toStrictEqual(
      {},
    );
  });

  it("forgets a number that is not one", () => {
    expect(withSurfaceValue(button(), { lift: 0.2 }, "lift", Number.NaN)).toStrictEqual({});
    expect(withSurfaceValue(button(), { lift: 0.2 }, "frost", "1")).toStrictEqual({ lift: 0.2 });
  });

  it("treats the library's own lens like any other number of the look", () => {
    const moved = withSurfaceValue(menu(), {}, "chroma", 2);
    expect(moved).toStrictEqual({ chroma: 2 });
    expect(withSurfaceValue(menu(), moved, "chroma", 0)).toStrictEqual({});
    expect(withSurfaceValue(menu(), {}, "scaleX", -500)).toStrictEqual({ scaleX: -60 });
    expect(surfaceLookValue(dialog(), {}, "splay")).toBe(glassSurfaceLook(dialog()).splay);
  });
});

describe("what was set: the count, the prop and the snippet", () => {
  it("lists what was moved in the look's own order", () => {
    expect(changedSurfaceKeys({})).toEqual([]);
    expect(changedSurfaceKeys({ shadow: 0.2, scaleX: 4, frost: 5 })).toEqual(["frost", "shadow", "scaleX"]);
    expect(changedSurfaceKeys({ lift: 0 })).toEqual(["lift"]);
    expect(changedSurfaceKeys({ lift: undefined, shadow: 0.2 })).toEqual(["shadow"]);
  });

  it("counts the moved numbers and the choices", () => {
    expect(surfaceSettingCount({ moved: {} })).toBe(0);
    expect(surfaceSettingCount({ moved: { frost: 2, lift: 0 } })).toBe(2);
    expect(surfaceSettingCount({ moved: {}, material: "regular" })).toBe(1);
    expect(surfaceSettingCount({ moved: {}, appearance: "light" })).toBe(1);
    expect(surfaceSettingCount({ moved: {}, tintAmount: 0 })).toBe(1);
    expect(
      surfaceSettingCount({ moved: { frost: 2 }, material: "clear", appearance: "dark", tintAmount: 0.2 }),
    ).toBe(4);
    expect(surfaceSettingCount({ moved: { frost: undefined }, material: undefined })).toBe(0);
  });

  it("hands a component the plain glass look when nothing was set", () => {
    expect(surfaceLabLookProp({ moved: {} })).toBe("glass");
    expect(surfaceLabLookProp({ moved: { frost: undefined }, tintAmount: undefined })).toBe("glass");
  });

  it("hands a component only what was set otherwise", () => {
    expect(surfaceLabLookProp({ moved: { frost: 2 } })).toStrictEqual({ frost: 2 });
    expect(surfaceLabLookProp({ moved: {}, material: "clear" })).toStrictEqual({ material: "clear" });
    expect(surfaceLabLookProp({ moved: {}, appearance: "light" })).toStrictEqual({ appearance: "light" });
    expect(surfaceLabLookProp({ moved: {}, tintAmount: 0 })).toStrictEqual({ tintAmount: 0 });
    expect(
      surfaceLabLookProp({
        moved: { shadow: 0, frost: 2, lift: undefined },
        material: "regular",
        appearance: "dark",
        tintAmount: 0.8,
      }),
    ).toStrictEqual({ material: "regular", appearance: "dark", tintAmount: 0.8, frost: 2, shadow: 0 });
  });

  it("makes the component draw what the sliders show", () => {
    const entry: SurfaceLabEntry = { moved: { frost: 2, shadowY: 20 }, material: "clear", tintAmount: 0.8 };
    const surface = dialog(entry);
    const drawn = resolveSurfaceLook(surfaceLabLookProp(entry), {
      width: surface.width,
      height: surface.height,
      floating: surface.floating,
      // What the component brings; the entry's own choices go over it.
      appearance: SURFACE_COMPONENT_CHOICE.dialog.appearance,
      material: SURFACE_COMPONENT_CHOICE.dialog.material,
    })!;
    for (const key of GLASS_SURFACE_LOOK_KEYS) {
      expect(surfaceLookValue(surface, entry.moved, key), key).toBe(drawn[key]);
    }
    expect(drawn.frost).toBe(2);
    expect(drawn.lift).toBe(0);
  });

  it("is the plain glass look in code when nothing was set", () => {
    expect(formatSurfaceSettings({ moved: {} })).toBe('surfaceLook="glass"');
  });

  it("is an object of only what was set otherwise: the choices, then the numbers in the look's order", () => {
    expect(formatSurfaceSettings({ moved: { shadow: 0.25, frost: 0.123456 } })).toBe(
      "surfaceLook={{\n  frost: 0.1235,\n  shadow: 0.25,\n}}",
    );
    expect(formatSurfaceSettings({ moved: {}, material: "clear" })).toBe(
      'surfaceLook={{\n  material: "clear",\n}}',
    );
    expect(formatSurfaceSettings({ moved: {}, appearance: "dark" })).toBe(
      'surfaceLook={{\n  appearance: "dark",\n}}',
    );
    expect(formatSurfaceSettings({ moved: {}, tintAmount: 0.123456 })).toBe(
      "surfaceLook={{\n  tintAmount: 0.1235,\n}}",
    );
    expect(
      formatSurfaceSettings({
        moved: { scaleX: 12, lift: 0, frost: 4 },
        tintAmount: 0.7,
        appearance: "light",
        material: "regular",
      }),
    ).toBe(
      'surfaceLook={{\n  material: "regular",\n  appearance: "light",\n  tintAmount: 0.7,\n  frost: 4,\n  lift: 0,\n  scaleX: 12,\n}}',
    );
  });
});
