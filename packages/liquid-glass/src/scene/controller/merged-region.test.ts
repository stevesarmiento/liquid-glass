import { describe, expect, it } from "vitest";

import { normalizeLensParams } from "../../engine/defaults";
import { layoutMergedLenses } from "./merged-region";
import type { NormalizedLensInstance } from "./state";

const lens = normalizeLensParams({ width: 100, height: 60, radius: 20, mapSize: 128 });

function at(
  x: number,
  y: number,
  unit: "px" | "normalized" = "px",
  size = { width: 100, height: 60, radius: 20 },
): NormalizedLensInstance {
  return { position: { x, y, unit }, ...size };
}

function layout(lenses: NormalizedLensInstance[], margin = 10, container = { width: 400, height: 300 }) {
  return layoutMergedLenses({
    containerWidth: container.width,
    containerHeight: container.height,
    lenses,
    lens,
    blend: 24,
    margin,
  });
}

describe("layoutMergedLenses", () => {
  it("bounds every lens box, grown by the margin", () => {
    // Boxes: x 100..200, y 120..180 and x 210..310, y 140..200.
    const { geometry } = layout([at(150, 150), at(260, 170)]);

    expect(geometry).toEqual({ left: 90, top: 110, width: 230, height: 100, radius: 0 });
  });

  it("places each lens inside the region, keeping its own size", () => {
    const { input, lensRects, centers } = layout([
      at(150, 150),
      at(260, 170, "px", { width: 40, height: 30, radius: 6 }),
    ]);

    expect(centers).toEqual([
      { cx: 150, cy: 150 },
      { cx: 260, cy: 170 },
    ]);
    expect(input).toEqual({
      regionWidth: 200,
      regionHeight: 85,
      blend: 24,
      lens,
      lenses: [
        { x: 60, y: 40, width: 100, height: 60, radius: 20 },
        { x: 170, y: 60, width: 40, height: 30, radius: 6 },
      ],
    });
    expect(lensRects).toEqual([
      { x: 60, y: 40, halfW: 50, halfH: 30 },
      { x: 170, y: 60, halfW: 20, halfH: 15 },
    ]);
  });

  it("reads normalized positions against the container", () => {
    const { centers } = layout([at(0.25, 0.5, "normalized"), at(300, 60)]);

    expect(centers).toEqual([
      { cx: 100, cy: 150 },
      { cx: 300, cy: 60 },
    ]);
  });

  it("keeps sub-pixel centres", () => {
    expect(layout([at(150.25, 150.75), at(260, 170)]).centers[0]).toEqual({ cx: 150.25, cy: 150.75 });
  });

  it("clamps the region to the container on every side", () => {
    // Top-left overhang: starts at 0, and the lens sits where it really is.
    const topLeft = layout([at(20, 10), at(120, 60)], 30);
    expect(topLeft.geometry).toMatchObject({ left: 0, top: 0, width: 200, height: 120 });
    expect(topLeft.input.lenses[0]).toMatchObject({ x: 20, y: 10 });

    // Bottom-right overhang: ends at the container's edge.
    const bottomRight = layout([at(380, 290), at(300, 240)], 30);
    expect(bottomRight.geometry).toMatchObject({ left: 220, top: 180, width: 180, height: 120 });
  });

  it("is never smaller than 1px, even off the container", () => {
    const { geometry } = layout([at(900, 900), at(1000, 950)], 0);

    expect(geometry.width).toBe(1);
    expect(geometry.height).toBe(1);
  });

  it("treats an unmeasured container as 1px", () => {
    const result = layout([at(0.5, 0.5, "normalized"), at(0.5, 0.5, "normalized")], 10, {
      width: 0,
      height: 0,
    });

    expect(result.centers[0]).toEqual({ cx: 0.5, cy: 0.5 });
    expect(result.geometry).toMatchObject({ left: 0, top: 0, width: 1, height: 1 });
  });

  it("grows with the margin on both sides", () => {
    const narrow = layout([at(200, 150), at(220, 150)], 0).geometry;
    const wide = layout([at(200, 150), at(220, 150)], 25).geometry;

    expect(wide.left).toBe(narrow.left - 25);
    expect(wide.top).toBe(narrow.top - 25);
    expect(wide.width).toBe(narrow.width + 50);
    expect(wide.height).toBe(narrow.height + 50);
  });
});
