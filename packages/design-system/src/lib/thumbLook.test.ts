import { GLASS_THUMB_LOOK_KEYS, glassThumbLook } from "liquid-glass";
import { describe, expect, it } from "vitest";

import { resolveThumbLook, surfaceAppearance } from "./thumbLook";

describe("resolveThumbLook", () => {
  it("has no numbers for the classic look", () => {
    expect(resolveThumbLook("classic", "switch")).toBeNull();
    expect(resolveThumbLook("classic", "slider", "dark")).toBeNull();
  });

  it("is the library's look for the surface when nothing, or the lens look, is asked for", () => {
    for (const kind of ["switch", "slider"] as const) {
      for (const surface of ["light", "dark"] as const) {
        expect(resolveThumbLook(undefined, kind, surface)).toEqual(glassThumbLook(kind, surface));
        expect(resolveThumbLook("lens", kind, surface)).toEqual(glassThumbLook(kind, surface));
        expect(resolveThumbLook({}, kind, surface)).toEqual(glassThumbLook(kind, surface));
      }
    }
  });

  it("takes a light surface when it is not told which", () => {
    expect(resolveThumbLook("lens", "switch")).toEqual(glassThumbLook("switch", "light"));
    expect(resolveThumbLook({ veil: 0.3 }, "slider")).toEqual({
      ...glassThumbLook("slider", "light"),
      veil: 0.3,
    });
  });

  it("differs between the two kinds and the two surfaces", () => {
    expect(resolveThumbLook("lens", "switch", "light")).not.toEqual(
      resolveThumbLook("lens", "slider", "light"),
    );
    expect(resolveThumbLook("lens", "switch", "light")).not.toEqual(
      resolveThumbLook("lens", "switch", "dark"),
    );
  });

  it("lays a settings object over the look of the surface", () => {
    const look = resolveThumbLook({ pinchX: 0.2, shadow: 0 }, "switch", "dark");
    expect(look).toEqual({ ...glassThumbLook("switch", "dark"), pinchX: 0.2, shadow: 0 });
  });

  it("starts from the appearance the settings name, whatever the surface", () => {
    const look = resolveThumbLook({ appearance: "dark", veil: 0.25 }, "slider", "light");
    expect(look).toEqual({ ...glassThumbLook("slider", "dark"), veil: 0.25 });
    expect(resolveThumbLook({ appearance: "light" }, "slider", "dark")).toEqual(
      glassThumbLook("slider", "light"),
    );
  });

  it("holds the look's numbers and nothing else", () => {
    const look = resolveThumbLook({ appearance: "dark", veil: 0.25 }, "switch", "light")!;
    expect(Object.keys(look).sort()).toEqual([...GLASS_THUMB_LOOK_KEYS].sort());
    expect("appearance" in look).toBe(false);
    for (const key of GLASS_THUMB_LOOK_KEYS) expect(typeof look[key]).toBe("number");
  });

  it("ignores a setting that is not a number, and leaves what it was given alone", () => {
    const settings = { veil: Number.NaN, shine: Infinity, sheen: 0.2 };
    const look = resolveThumbLook(settings, "switch", "light");
    expect(look).toEqual({ ...glassThumbLook("switch", "light"), sheen: 0.2 });
    expect(settings).toEqual({ veil: Number.NaN, shine: Infinity, sheen: 0.2 });
  });

  it("gives a fresh object every time", () => {
    const first = resolveThumbLook("lens", "switch")!;
    first.veil = 0.9;
    expect(resolveThumbLook("lens", "switch")!.veil).toBe(glassThumbLook("switch").veil);
  });
});

describe("surfaceAppearance", () => {
  it("is light on white and on pale colours", () => {
    for (const color of [
      "#fff",
      "#ffffff",
      "#f4f5f7",
      "rgb(255, 255, 255)",
      "rgb(244, 245, 247)",
      "#1a88f8",
    ]) {
      expect(surfaceAppearance(color), color).toBe("light");
    }
  });

  it("is dark on black and on deep colours", () => {
    for (const color of ["#000", "#000000", "#15171c", "rgb(21, 23, 28)", "rgba(21, 23, 28, 1)", "#2b2f43"]) {
      expect(surfaceAppearance(color), color).toBe("dark");
    }
  });

  it("turns dark just under mid grey", () => {
    // Relative luminance 0.18: #757575 is under it, #777777 over.
    expect(surfaceAppearance("#757575")).toBe("dark");
    expect(surfaceAppearance("#777777")).toBe("light");
    expect(surfaceAppearance("rgb(117, 117, 117)")).toBe("dark");
    expect(surfaceAppearance("rgb(119, 119, 119)")).toBe("light");
  });

  it("weighs green most and blue least", () => {
    expect(surfaceAppearance("#00ff00")).toBe("light");
    expect(surfaceAppearance("#ff0000")).toBe("light");
    expect(surfaceAppearance("#0000ff")).toBe("dark");
  });

  it("sees a see-through colour over white", () => {
    expect(surfaceAppearance("rgba(0, 0, 0, 0)")).toBe("light");
    expect(surfaceAppearance("rgba(0, 0, 0, 0.5)")).toBe("light");
    expect(surfaceAppearance("rgba(0, 0, 0, 0.9)")).toBe("dark");
    expect(surfaceAppearance("#00000019")).toBe("light");
    expect(surfaceAppearance("#000000f0")).toBe("dark");
    // A grey that is not black: 97/255 at 90% over white is still dark; at 50% it is not.
    expect(surfaceAppearance("rgba(97, 97, 97, 0.9)")).toBe("dark");
    expect(surfaceAppearance("rgba(97, 97, 97, 0.5)")).toBe("light");
  });

  it("is light when the colour cannot be read", () => {
    for (const color of [
      undefined,
      null,
      "",
      "black",
      "transparent",
      "linear-gradient(#000, #111)",
      "hsl(0 0% 0%)",
    ]) {
      expect(surfaceAppearance(color), String(color)).toBe("light");
    }
  });
});
