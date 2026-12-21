import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { createTsLiquidGlassEngine, mapKey } from "../../engine/ts-engine";
import type { LensGeometry, LensParams } from "../../engine/types";
import { getGlassPerfSnapshot } from "../perf-stats";
import { normalizeOptions, type NormalizedControllerState } from "./state";
import { createSvgPass, type SvgPassInput } from "./svg-pass";

// Every map gets its own URL, so a test can tell which map the filter shows
// and which URLs were let go.
const png = vi.hoisted(() => ({ made: [] as string[], revoked: [] as string[] }));
vi.mock("../../render/svg/png", () => ({
  displacementMapToPngBlobUrl: () => {
    const url = `blob:map-${png.made.length + 1}`;
    png.made.push(url);
    return url;
  },
  revokeMapBlobUrl: (url: string) => {
    png.revoked.push(url);
  },
}));

const engine = createTsLiquidGlassEngine();
const LENS = normalizeLensParams({ width: 120, height: 80, radius: 24, mapSize: 32 });

describe("createSvgPass", () => {
  let container: HTMLDivElement;
  let source: HTMLDivElement;
  let target: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    png.made.length = 0;
    png.revoked.length = 0;
    container = document.createElement("div");
    source = document.createElement("div");
    target = document.createElement("div");
    container.append(source, target);
    document.body.append(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  function stateFor(
    options: Partial<Parameters<typeof normalizeOptions>[0]> = {},
  ): NormalizedControllerState {
    return normalizeOptions({ container, source, target, engine, safariRefresh: false, ...options });
  }

  function geometryFor(
    lens: LensParams,
    x = 0.5,
    y = 0.5,
    mode: "source" | "target" = "source",
  ): LensGeometry {
    return engine.computeLensGeometry({
      containerWidth: 400,
      containerHeight: 300,
      x,
      y,
      unit: "normalized",
      mode,
      lens,
    });
  }

  /** One apply for `lens`, with a real map; `mapVersion` as the map source would give it. */
  function input(overrides: Partial<SvgPassInput> = {}): SvgPassInput {
    const lens = overrides.lens ?? LENS;
    return {
      state: stateFor(),
      targetElement: source,
      lens,
      geometry: geometryFor(lens),
      key: mapKey(lens),
      map: engine.generateDisplacementMap(lens),
      mapVersion: 1,
      ...overrides,
    };
  }

  const filterOf = (svg: SVGSVGElement) => svg.querySelector("filter")!;
  const hrefOf = (svg: SVGSVGElement) => svg.querySelector("feImage")!.getAttribute("href");

  it("builds the filter under the base id, in an svg the caller places", () => {
    const pass = createSvgPass("lg");

    expect(pass.svg.isConnected).toBe(false);
    expect(filterOf(pass.svg).id).toBe("lg");
  });

  it("points the filter at the lens and puts it on the element", () => {
    const pass = createSvgPass("lg");
    const geometry = geometryFor(LENS);

    const writes = pass.apply(input({ geometry }));

    const filter = filterOf(pass.svg);
    expect(filter.getAttribute("x")).toBe(String(geometry.filterX));
    expect(filter.getAttribute("y")).toBe(String(geometry.filterY));
    expect(filter.getAttribute("width")).toBe(String(geometry.filterWidth));
    expect(filter.getAttribute("height")).toBe(String(geometry.filterHeight));
    const mapImage = pass.svg.querySelector("feImage")!;
    expect(mapImage.getAttribute("x")).toBe(String(geometry.left));
    expect(mapImage.getAttribute("y")).toBe(String(geometry.top));
    expect(mapImage.getAttribute("width")).toBe(String(geometry.width));
    expect(mapImage.getAttribute("height")).toBe(String(geometry.height));
    expect(hrefOf(pass.svg)).toBe("blob:map-1");
    expect(source.style.filter).toBe(`url(#${filter.id})`);
    expect(writes).toBeGreaterThan(0);
  });

  it("an apply with nothing changed writes nothing and counts no draw", () => {
    const pass = createSvgPass("lg");
    const first = input();
    pass.apply(first);
    const draws = getGlassPerfSnapshot().draws.svg;
    const setAttribute = vi.spyOn(Element.prototype, "setAttribute");
    const getAttribute = vi.spyOn(Element.prototype, "getAttribute");

    expect(pass.apply(first)).toBe(0);

    expect(setAttribute).not.toHaveBeenCalled();
    // Not even read back: the geometry is skipped on its key.
    expect(getAttribute).not.toHaveBeenCalled();
    expect(png.made).toHaveLength(1);
    expect(getGlassPerfSnapshot().draws.svg).toBe(draws);
    setAttribute.mockRestore();
    getAttribute.mockRestore();
  });

  it("counts one draw for an apply that changed the filter", () => {
    const pass = createSvgPass("lg");
    const before = getGlassPerfSnapshot().draws.svg;

    pass.apply(input());
    expect(getGlassPerfSnapshot().draws.svg - before).toBe(1);

    pass.apply(input({ geometry: geometryFor(LENS, 0.25, 0.5) }));
    expect(getGlassPerfSnapshot().draws.svg - before).toBe(2);
  });

  it.each([
    ["blur", { blur: 9 }],
    ["chroma", { chroma: 0.9 }],
    ["scaleX", { scaleX: 61 }],
    ["scaleY", { scaleY: 61 }],
    ["glow", { glow: 0.9 }],
    ["edge", { edge: 0.9 }],
  ] as const)("a change of %s alone rewrites the filter", (_name, change) => {
    const pass = createSvgPass("lg");
    const base = input();
    pass.apply(base);
    const before = filterOf(pass.svg).outerHTML;

    // Same map (these do not shape it), same geometry: only the optics moved.
    pass.apply({ ...base, lens: { ...LENS, ...change } });

    expect(filterOf(pass.svg).outerHTML).not.toBe(before);
  });

  describe("the map URL", () => {
    it("is made once per map, not once per apply", () => {
      const pass = createSvgPass("lg");
      const base = input();

      pass.apply(base);
      pass.apply({ ...base, geometry: geometryFor(LENS, 0.3, 0.5) });
      pass.apply({ ...base, geometry: geometryFor(LENS, 0.4, 0.5) });

      expect(png.made).toEqual(["blob:map-1"]);
      expect(hrefOf(pass.svg)).toBe("blob:map-1");
    });

    it("is replaced when the map changes, and the old one let go five seconds later", () => {
      const pass = createSvgPass("lg");
      pass.apply(input());

      const bigger = { ...LENS, width: 160 };
      pass.apply(input({ lens: bigger, mapVersion: 2 }));

      expect(hrefOf(pass.svg)).toBe("blob:map-2");
      // Still fetchable while a decode of the old filter may be in flight.
      vi.advanceTimersByTime(4999);
      expect(png.revoked).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(png.revoked).toEqual(["blob:map-1"]);
    });

    it("is not made while there is no map yet", () => {
      const pass = createSvgPass("lg");

      pass.apply(input({ map: null, mapVersion: 0 }));

      expect(png.made).toEqual([]);
      expect(hrefOf(pass.svg)).toBeNull();
      // The geometry is still set, so the lens is in place when the map lands.
      expect(filterOf(pass.svg).getAttribute("width")).not.toBeNull();
    });

    it("is let go on destroy, and the svg removed", () => {
      const pass = createSvgPass("lg");
      container.append(pass.svg);
      pass.apply(input());

      pass.destroy();

      expect(png.revoked).toEqual(["blob:map-1"]);
      expect(pass.svg.isConnected).toBe(false);
      // Once only.
      pass.destroy();
      expect(png.revoked).toEqual(["blob:map-1"]);
    });

    it("destroy before any map revokes nothing", () => {
      const pass = createSvgPass("lg");

      pass.destroy();

      expect(png.revoked).toEqual([]);
    });
  });

  describe("the filter id", () => {
    it("is the base id until a map arrives, then carries the map's version", () => {
      const pass = createSvgPass("lg");

      pass.apply(input({ map: null, mapVersion: 0 }));
      expect(filterOf(pass.svg).id).toBe("lg");
      expect(source.style.filter).toBe("url(#lg)");

      pass.apply(input({ mapVersion: 1 }));
      expect(filterOf(pass.svg).id).toBe("lg-1");
      expect(source.style.filter).toBe("url(#lg-1)");

      pass.apply(input({ lens: { ...LENS, width: 160 }, mapVersion: 2 }));
      expect(filterOf(pass.svg).id).toBe("lg-2");
      expect(source.style.filter).toBe("url(#lg-2)");
    });

    it("stays put when only the lens moves and Safari refresh is off", () => {
      const pass = createSvgPass("lg");
      const base = input();
      pass.apply(base);

      pass.apply({ ...base, lens: { ...LENS, chroma: 0.9 } });

      expect(filterOf(pass.svg).id).toBe("lg-1");
    });

    it("with Safari refresh, cycles when only filter primitives changed", () => {
      const pass = createSvgPass("lg");
      const base = input({ state: stateFor({ safariRefresh: true }) });
      // The first apply moves the filter region too, so it is not a refresh.
      pass.apply(base);
      expect(filterOf(pass.svg).id).toBe("lg-1");

      pass.apply({ ...base, lens: { ...LENS, chroma: 0.9 } });
      expect(filterOf(pass.svg).id).toBe("lg-2");
      expect(source.style.filter).toBe("url(#lg-2)");

      // Nothing changed: no cycle.
      pass.apply({ ...base, lens: { ...LENS, chroma: 0.9 } });
      expect(filterOf(pass.svg).id).toBe("lg-2");
    });

    it("with Safari refresh, does not cycle when the filter region moved", () => {
      const pass = createSvgPass("lg");
      const base = input({ state: stateFor({ safariRefresh: true }) });
      pass.apply(base);

      // In target mode the filter region follows the lens.
      pass.apply({ ...base, geometry: geometryFor(LENS, 0.2, 0.5, "target") });

      expect(filterOf(pass.svg).id).toBe("lg-1");
    });
  });

  describe("the elements", () => {
    it("un-hides the target, which an image-scene lens had hidden", () => {
      const pass = createSvgPass("lg");
      target.style.visibility = "hidden";

      pass.apply(input());

      expect(target.style.visibility).toBe("");
    });

    it("in source mode, takes the filter off the target", () => {
      const pass = createSvgPass("lg");
      target.style.filter = "url(#old)";

      pass.apply(input({ state: stateFor({ mode: "source" }), targetElement: source }));

      expect(source.style.filter).toBe("url(#lg-1)");
      expect(target.style.filter).toBe("");
    });

    it("in target mode, takes the filter off the source", () => {
      const pass = createSvgPass("lg");
      source.style.filter = "url(#old)";

      pass.apply(input({ state: stateFor({ mode: "target" }), targetElement: target }));

      expect(target.style.filter).toBe("url(#lg-1)");
      expect(source.style.filter).toBe("");
    });

    it("leaves the filtered element alone when it is also the inactive one", () => {
      const pass = createSvgPass("lg");

      // Target mode with no target: the source carries the filter.
      pass.apply(input({ state: stateFor({ mode: "target", target: undefined }), targetElement: source }));

      expect(source.style.filter).toBe("url(#lg-1)");
    });

    it("counts each DOM write once", () => {
      const pass = createSvgPass("lg");
      const base = input();
      pass.apply(base);

      // Moving the lens sideways over a source: the feImage x, nothing else.
      const moved = geometryFor(LENS, 0.25, 0.5);
      expect(moved.top).toBe(base.geometry.top);
      expect(moved.filterX).toBe(base.geometry.filterX);
      expect(pass.apply({ ...base, geometry: moved })).toBe(1);
    });
  });
});
