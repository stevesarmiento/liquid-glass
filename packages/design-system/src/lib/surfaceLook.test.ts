import { GLASS_SURFACE_LOOK_KEYS, glassSurfaceLook, type GlassSurfaceLook } from "liquid-glass";
import { describe, expect, it } from "vitest";

import { resolveSurfaceLook, surfaceColor, type SurfaceLookContext } from "./surfaceLook";

/** A button's box: a control, which casts the tight shadow. */
const BOX: SurfaceLookContext = { width: 104, height: 38 };
/** A dialog's: a panel, which casts the soft one. */
const PANEL: SurfaceLookContext = { width: 420, height: 300 };

describe("resolveSurfaceLook", () => {
  it("has no numbers for the classic look", () => {
    expect(resolveSurfaceLook("classic", BOX)).toBeNull();
    expect(
      resolveSurfaceLook("classic", {
        ...PANEL,
        appearance: "dark",
        material: "clear",
        color: "#ff0000",
        lens: { chroma: 2 },
        surfaceBlur: 4,
      }),
    ).toBeNull();
  });

  it.each([[undefined], ["glass" as const], [{}]])(
    "is the library's regular light glass for surfaceLook=%j and a bare box",
    (look) => {
      expect(resolveSurfaceLook(look, BOX)).toEqual(glassSurfaceLook({ width: 104, height: 38 }));
      expect(resolveSurfaceLook(look, BOX)).toEqual(
        glassSurfaceLook({ material: "regular", appearance: "light", width: 104, height: 38 }),
      );
    },
  );

  it("holds the look's numbers and nothing else", () => {
    const look = resolveSurfaceLook(
      { material: "clear", appearance: "dark", tintAmount: 0.8, frost: 3 },
      { ...BOX, color: "#ff0000", lens: { width: 40, radius: 9, chroma: 1 }, surfaceBlur: 2 },
    )!;
    expect(Object.keys(look).sort()).toEqual([...GLASS_SURFACE_LOOK_KEYS].sort());
    for (const key of GLASS_SURFACE_LOOK_KEYS) expect(typeof look[key], key).toBe("number");
  });

  describe("what the component brings", () => {
    it("starts from the component's material and the page's appearance", () => {
      for (const material of ["regular", "clear"] as const) {
        for (const appearance of ["light", "dark"] as const) {
          for (const look of [undefined, "glass" as const, {}]) {
            expect(resolveSurfaceLook(look, { ...BOX, material, appearance })).toEqual(
              glassSurfaceLook({ material, appearance, width: 104, height: 38 }),
            );
          }
        }
      }
      // The four are four different looks.
      const looks = (["regular", "clear"] as const).flatMap((material) =>
        (["light", "dark"] as const).map((appearance) =>
          JSON.stringify(resolveSurfaceLook("glass", { ...BOX, material, appearance })),
        ),
      );
      expect(new Set(looks).size).toBe(4);
    });

    it("casts the shadow of its size: the shorter side decides", () => {
      const control = resolveSurfaceLook("glass", BOX)!;
      const panel = resolveSurfaceLook("glass", PANEL)!;
      expect(panel).toEqual(glassSurfaceLook({ width: 420, height: 300 }));
      expect(panel.shadow).toBeGreaterThan(control.shadow);
      expect(panel.shadowBlur).toBeGreaterThan(control.shadowBlur);
      // Whichever side is the shorter.
      expect(resolveSurfaceLook("glass", { width: 300, height: 100 })).toEqual(
        glassSurfaceLook({ width: 300, height: 100 }),
      );
      expect(resolveSurfaceLook("glass", { width: 100, height: 300 })).toEqual(
        glassSurfaceLook({ width: 100, height: 300 }),
      );
      expect(resolveSurfaceLook("glass", { width: 300, height: 100 })!.shadow).toBeLessThan(panel.shadow);
      expect(resolveSurfaceLook("glass", { width: 300, height: 100 })!.shadow).toBeGreaterThan(
        resolveSurfaceLook("glass", { width: 300, height: 80 })!.shadow,
      );
      expect(resolveSurfaceLook("glass", { width: 100, height: 300 })!.shadow).toBeGreaterThan(
        resolveSurfaceLook("glass", { width: 80, height: 300 })!.shadow,
      );
    });

    it("casts the deep shadow, and frosts clear glass, when it floats", () => {
      const floating = resolveSurfaceLook("glass", { ...BOX, floating: true })!;
      expect(floating).toEqual(glassSurfaceLook({ width: 104, height: 38, floating: true }));
      expect(floating.shadowBlur).toBe(48);
      expect(resolveSurfaceLook("glass", { ...BOX, floating: false })).toEqual(
        resolveSurfaceLook("glass", BOX),
      );
      expect(resolveSurfaceLook("glass", { ...BOX, floating: false })!.shadowBlur).toBeLessThan(48);

      const clear = resolveSurfaceLook("glass", { ...BOX, material: "clear", floating: true })!;
      expect(clear.frost).toBe(3);
      expect(resolveSurfaceLook("glass", { ...BOX, material: "clear" })!.frost).toBe(0);
    });

    it("lays the component's colour over the face, as much as it is told", () => {
      const look = resolveSurfaceLook("glass", { ...BOX, color: "#1a88f8", colorAmount: 0.6 })!;
      expect(look).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        tintColorR: 0x1a / 255,
        tintColorG: 0x88 / 255,
        tintColorB: 0xf8 / 255,
        tintColor: 0.6,
      });
      // All of it when it is not told how much.
      expect(resolveSurfaceLook("glass", { ...BOX, color: "rgb(255, 0, 0)" })).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        tintColorR: 1,
        tintColorG: 0,
        tintColorB: 0,
        tintColor: 1,
      });
    });

    it("has no colour over the face without one, or with none of it", () => {
      const plain = glassSurfaceLook({ width: 104, height: 38 });
      expect(plain.tintColor).toBe(0);
      for (const context of [
        { color: null },
        { color: undefined },
        { color: "" },
        { color: "tomato" },
        { color: "#1a88f8", colorAmount: 0 },
        { colorAmount: 1 },
      ]) {
        expect(resolveSurfaceLook("glass", { ...BOX, ...context }), JSON.stringify(context)).toEqual(plain);
      }
    });

    it("adds the component's surface blur to the frost", () => {
      const plain = glassSurfaceLook({ width: 104, height: 38 });
      expect(plain.blur).toBe(0);
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: 4 })).toEqual({ ...plain, blur: 4 });
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: "6px" })).toEqual({ ...plain, blur: 6 });
      for (const none of [undefined, null, 0, -2, "1rem", Number.NaN]) {
        expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: none }), String(none)).toEqual(plain);
      }
    });

    it("lays the component's lens over the look: what the two share, and only what the lens says", () => {
      const lens = {
        width: 44,
        height: 30,
        radius: 9,
        mapSize: 64,
        scaleX: 14,
        scaleY: 9,
        chroma: 2,
        glow: 0.4,
        edge: 0.2,
        blur: 1.5,
        depth: 18,
        dome: 40,
        splay: 0.5,
        glowSpread: 0.3,
        glowExponent: 2,
        edgeExponent: 0.9,
        specularRotation: 110,
        maxSlope: 3,
      };
      const { width: _width, height: _height, radius: _radius, mapSize: _mapSize, ...optics } = lens;
      for (const look of [undefined, "glass" as const, {}]) {
        for (const appearance of ["light", "dark"] as const) {
          expect(resolveSurfaceLook(look, { ...BOX, appearance, lens })).toEqual({
            ...glassSurfaceLook({ appearance, width: 104, height: 38 }),
            ...optics,
          });
        }
      }
      expect(resolveSurfaceLook("glass", { ...BOX, lens: { chroma: 3 } })).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        chroma: 3,
      });
      for (const none of [undefined, null, {}, { width: 40, height: 20, radius: 6 }]) {
        expect(resolveSurfaceLook("glass", { ...BOX, lens: none })).toEqual(
          glassSurfaceLook({ width: 104, height: 38 }),
        );
      }
      // A lens value that is not a number says nothing.
      expect(resolveSurfaceLook("glass", { ...BOX, lens: { chroma: Number.NaN, scaleY: 7 } })).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        scaleY: 7,
      });
    });

    it("puts the lens's blur over the surface blur, and keeps the surface blur without it", () => {
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: 4, lens: { blur: 1.5 } })!.blur).toBe(1.5);
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: 4, lens: { blur: 0 } })!.blur).toBe(0);
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: 4, lens: { chroma: 1 } })!.blur).toBe(4);
      expect(resolveSurfaceLook("glass", { ...BOX, surfaceBlur: 4, lens: { blur: Number.NaN } })!.blur).toBe(
        4,
      );
    });
  });

  describe("a settings object", () => {
    it("lays its numbers over the look", () => {
      expect(resolveSurfaceLook({ frost: 2, shadow: 0, hairline: 0.9 }, BOX)).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        frost: 2,
        shadow: 0,
        hairline: 0.9,
      });
      expect(resolveSurfaceLook({ pull: 0.1 }, { ...PANEL, appearance: "dark", material: "clear" })).toEqual({
        ...glassSurfaceLook({ material: "clear", appearance: "dark", width: 420, height: 300 }),
        pull: 0.1,
      });
    });

    it("can replace every number of the look", () => {
      const every = {} as GlassSurfaceLook;
      GLASS_SURFACE_LOOK_KEYS.forEach((key, index) => {
        every[key] = index + 0.25;
      });
      expect(
        resolveSurfaceLook(every, {
          ...BOX,
          color: "#ff0000",
          lens: { chroma: 9, blur: 9 },
          surfaceBlur: 9,
        }),
      ).toEqual(every);
    });

    it("starts from the material, the appearance and the tint amount it names, whatever the component's", () => {
      expect(
        resolveSurfaceLook({ material: "clear", veil: 1 } as never, { ...BOX, material: "regular" }),
      ).toEqual(glassSurfaceLook({ material: "clear", width: 104, height: 38 }));
      expect(resolveSurfaceLook({ material: "regular" }, { ...BOX, material: "clear" })).toEqual(
        glassSurfaceLook({ material: "regular", width: 104, height: 38 }),
      );
      expect(resolveSurfaceLook({ appearance: "dark", sheen: 0.5 }, { ...BOX, appearance: "light" })).toEqual(
        {
          ...glassSurfaceLook({ appearance: "dark", width: 104, height: 38 }),
          sheen: 0.5,
        },
      );
      expect(resolveSurfaceLook({ appearance: "light" }, { ...BOX, appearance: "dark" })).toEqual(
        glassSurfaceLook({ appearance: "light", width: 104, height: 38 }),
      );
      for (const tintAmount of [0, 0.2, 1]) {
        const tinted = resolveSurfaceLook({ tintAmount }, { ...BOX, appearance: "dark" });
        expect(tinted).toEqual(glassSurfaceLook({ appearance: "dark", width: 104, height: 38, tintAmount }));
        expect(tinted).not.toEqual(glassSurfaceLook({ appearance: "dark", width: 104, height: 38 }));
      }
    });

    it("keeps the component's material and appearance where it names none", () => {
      expect(
        resolveSurfaceLook({ frost: 1 }, { ...BOX, material: "clear", appearance: "dark", floating: true }),
      ).toEqual({
        ...glassSurfaceLook({
          material: "clear",
          appearance: "dark",
          width: 104,
          height: 38,
          floating: true,
        }),
        frost: 1,
      });
      expect(
        resolveSurfaceLook(
          { material: undefined, appearance: undefined, tintAmount: undefined },
          { ...BOX, material: "clear", appearance: "dark" },
        ),
      ).toEqual(glassSurfaceLook({ material: "clear", appearance: "dark", width: 104, height: 38 }));
    });

    it("puts its own numbers over the component's colour, surface blur and lens", () => {
      const look = resolveSurfaceLook(
        { tintColor: 0.3, tintColorG: 0.5, blur: 2, chroma: 0.5, frost: 7 },
        { ...BOX, color: "#ff0000", surfaceBlur: 4, lens: { blur: 1.5, chroma: 3, scaleX: 12 } },
      );
      expect(look).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        // The colour's own red and blue, the settings' green and strength.
        tintColorR: 1,
        tintColorG: 0.5,
        tintColorB: 0,
        tintColor: 0.3,
        blur: 2,
        chroma: 0.5,
        scaleX: 12,
        frost: 7,
      });
    });

    it("keeps what is under a setting that is not a number, and leaves what it was given alone", () => {
      const settings = {
        chroma: Number.NaN,
        scaleX: undefined,
        glow: Infinity,
        blur: -Infinity,
        tintColor: "0.2",
        frost: null,
        sheen: 0.2,
      };
      const context = {
        ...BOX,
        color: "#00ff00",
        colorAmount: 0.5,
        surfaceBlur: 4,
        lens: { chroma: 3, scaleX: 12, glow: 0.7 },
      };
      const look = resolveSurfaceLook(settings as never, context);
      expect(look).toEqual({
        ...glassSurfaceLook({ width: 104, height: 38 }),
        tintColorR: 0,
        tintColorG: 1,
        tintColorB: 0,
        tintColor: 0.5,
        blur: 4,
        chroma: 3,
        scaleX: 12,
        glow: 0.7,
        sheen: 0.2,
      });
      expect(settings).toEqual({
        chroma: Number.NaN,
        scaleX: undefined,
        glow: Infinity,
        blur: -Infinity,
        tintColor: "0.2",
        frost: null,
        sheen: 0.2,
      });
      expect(context.lens).toEqual({ chroma: 3, scaleX: 12, glow: 0.7 });
    });

    it("takes a zero, and a negative number, as a number", () => {
      const look = resolveSurfaceLook(
        { blur: 0, chroma: 0, tintColor: 0, scaleX: -8 },
        { ...BOX, color: "#ff0000", surfaceBlur: 4, lens: { chroma: 3 } },
      )!;
      expect(look.blur).toBe(0);
      expect(look.chroma).toBe(0);
      expect(look.tintColor).toBe(0);
      expect(look.scaleX).toBe(-8);
    });

    it("ignores a setting the look does not have", () => {
      expect(resolveSurfaceLook({ growX: 0.3, width: 900, floating: 1 } as never, BOX)).toEqual(
        glassSurfaceLook({ width: 104, height: 38 }),
      );
    });
  });

  it("gives a fresh object every time", () => {
    const first = resolveSurfaceLook("glass", BOX)!;
    first.frost = 99;
    expect(resolveSurfaceLook("glass", BOX)!.frost).toBe(glassSurfaceLook({ width: 104, height: 38 }).frost);
  });
});

describe("surfaceColor", () => {
  it("is the colour's channels, 0..1, at full strength", () => {
    expect(surfaceColor("#ff0000")).toEqual({ tintColorR: 1, tintColorG: 0, tintColorB: 0, tintColor: 1 });
    expect(surfaceColor("rgb(0, 255, 0)")).toEqual({
      tintColorR: 0,
      tintColorG: 1,
      tintColorB: 0,
      tintColor: 1,
    });
    expect(surfaceColor("#1a88f8")).toEqual({
      tintColorR: 0x1a / 255,
      tintColorG: 0x88 / 255,
      tintColorB: 0xf8 / 255,
      tintColor: 1,
    });
    expect(surfaceColor("#000")).toEqual({ tintColorR: 0, tintColorG: 0, tintColorB: 0, tintColor: 1 });
  });

  it("is as strong as the amount times the colour's own alpha", () => {
    expect(surfaceColor("#ff0000", 0.25).tintColor).toBe(0.25);
    expect(surfaceColor("rgba(255, 0, 0, 0.5)").tintColor).toBe(0.5);
    expect(surfaceColor("rgba(255, 0, 0, 0.5)", 1).tintColor).toBe(0.5);
    expect(surfaceColor("rgba(255, 0, 0, 0.5)", 0.5).tintColor).toBe(0.25);
    expect(surfaceColor("#ff000080", 0.5).tintColor).toBeCloseTo((0x80 / 255) * 0.5, 12);
    // The colour itself is not dimmed by either.
    expect(surfaceColor("rgba(255, 0, 0, 0.5)", 0.5)).toEqual({
      tintColorR: 1,
      tintColorG: 0,
      tintColorB: 0,
      tintColor: 0.25,
    });
  });

  it("is never more than all of it", () => {
    expect(surfaceColor("#ff0000", 2).tintColor).toBe(1);
    expect(surfaceColor("rgba(255, 0, 0, 0.5)", 4).tintColor).toBe(1);
    expect(surfaceColor("rgba(255, 0, 0, 0.5)", 1.5).tintColor).toBe(0.75);
    expect(surfaceColor("#ff0000", Infinity).tintColor).toBe(1);
  });

  it("is nothing for none of it", () => {
    for (const amount of [0, -0.5, -Infinity, Number.NaN]) {
      expect(surfaceColor("#ff0000", amount), String(amount)).toEqual({});
    }
    expect(surfaceColor("rgba(255, 0, 0, 0)")).toEqual({});
    expect(surfaceColor("rgba(255, 0, 0, 0)", 5)).toEqual({});
    expect(surfaceColor("#ff000000")).toEqual({});
  });

  it("is nothing for no colour, or one that cannot be read", () => {
    for (const color of [undefined, null, "", "red", "transparent", "hsl(0 100% 50%)", "#12", "rgb(1, 2)"]) {
      expect(surfaceColor(color), String(color)).toEqual({});
      expect(surfaceColor(color, 1), String(color)).toEqual({});
    }
  });
});
