import { describe, expect, it } from "vitest";

import { continuousCapsule, continuousCapsulePath, traceContinuousCapsule } from "./continuousCapsule";

/** The last item (the build's `lib` has no `Array.prototype.at`). */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1] as T;
}

/** Every point of an outline: where it starts, then both control points and the end of each curve. */
function points(width: number, height: number, x = 0, y = 0): Array<[number, number]> {
  const capsule = continuousCapsule(width, height, x, y);
  const all: Array<[number, number]> = [[capsule.start[0], capsule.start[1]]];
  for (const curve of capsule.curves) {
    all.push([curve[0], curve[1]], [curve[2], curve[3]], [curve[4], curve[5]]);
  }
  return all;
}

/** Whether a point is in the list, to the thousandth of a pixel the path is written in. */
const has = (all: Array<[number, number]>, x: number, y: number): boolean =>
  all.some(([px, py]) => Math.abs(px - x) < 1e-3 && Math.abs(py - y) < 1e-3);

/** A canvas that writes down what is drawn on it, as SVG path commands. */
function recorder() {
  const calls: string[] = [];
  const n = (value: number): number => Math.round(value * 1000) / 1000;
  return {
    calls,
    ctx: {
      beginPath: () => calls.push("begin"),
      moveTo: (x: number, y: number) => calls.push(`M${n(x)} ${n(y)}`),
      lineTo: (x: number, y: number) => calls.push(`L${n(x)} ${n(y)}`),
      bezierCurveTo: (...values: number[]) => calls.push(`C${values.map(n).join(" ")}`),
      closePath: () => calls.push("Z"),
    },
  };
}

describe("continuousCapsule", () => {
  it("is eight curves that start and end in the middle of the left end", () => {
    const capsule = continuousCapsule(54, 24);
    expect(capsule.start).toEqual([0, 12]);
    expect(capsule.curves).toHaveLength(8);
    const last = capsule.curves[7]!;
    expect([last[4], last[5]]).toEqual([0, 12]);
  });

  it("joins every curve to the one before it, but for the two straight edges", () => {
    const capsule = continuousCapsule(54, 24);
    let at: readonly [number, number] = capsule.start;
    capsule.curves.forEach((curve, index) => {
      if (index === 2 || index === 6) {
        // The straight edge: same height, the far shoulder.
        expect(index === 2 ? at[1] : 24 - at[1]).toBe(0);
        expect(at[0]).toBeCloseTo(index === 2 ? 19.2 : 54 - 19.2, 9);
      }
      at = [curve[4], curve[5]];
    });
    // Curves that follow one another share their end: 0→1, 2→3→4→5, 6→7.
    expect(capsule.curves[0]![4]).toBeCloseTo(0.293 * 12, 9);
    expect(capsule.curves[3]![4]).toBe(54);
    expect(capsule.curves[3]![5]).toBe(12);
    expect(capsule.curves[5]![4]).toBeCloseTo(54 - 19.2, 9);
    expect(capsule.curves[5]![5]).toBe(24);
  });

  it("takes its radius from the height, or from the width of a short box", () => {
    // 54 x 24: half the height (12) is less than 54 / 3.2.
    expect(continuousCapsule(54, 24).curves[1]![4]).toBeCloseTo(1.6 * 12, 9);
    // 32 x 20: both give 10.
    expect(continuousCapsule(32, 20).curves[1]![4]).toBeCloseTo(16, 9);
    // 28 x 20: the width wins (8.75), and the two shoulders meet in the middle.
    const short = continuousCapsule(28, 20);
    expect(short.curves[1]![4]).toBeCloseTo(14, 9);
    expect(short.curves[0]![4]).toBeCloseTo(0.293 * 8.75, 9);
  });

  it("puts the 54 x 24 track's points where the stylesheet's percentages put them", () => {
    const r = 12;
    const [flank, shoulder] = continuousCapsule(54, 24).curves;
    expect(flank![0]).toBe(0);
    expect(flank![1]).toBeCloseTo(0.3674 * 24, 9);
    expect(flank![2]).toBeCloseTo(0.105 * r, 9);
    expect(flank![3]).toBeCloseTo(0.24 * 24, 9);
    expect(flank![4]).toBeCloseTo(0.293 * r, 9);
    expect(flank![5]).toBeCloseTo(0.1465 * 24, 9);
    expect(shoulder![0]).toBeCloseTo(0.544 * r, 9);
    expect(shoulder![1]).toBeCloseTo(0.021 * 24, 9);
    expect(shoulder![2]).toBeCloseTo(0.75 * r, 9);
    expect(shoulder![3]).toBe(0);
    expect(shoulder![4]).toBeCloseTo(1.6 * r, 9);
    expect(shoulder![5]).toBe(0);
  });

  it("puts the 32 x 20 thumb's points where the stylesheet's percentages put them", () => {
    const r = 10;
    const curves = continuousCapsule(32, 20).curves;
    // The far end, going down: the mirror of the first two curves.
    expect(curves[2]!.map((value) => Math.round(value * 1e6) / 1e6)).toEqual(
      [32 - 0.75 * r, 0, 32 - 0.544 * r, 0.021 * 20, 32 - 0.293 * r, 0.1465 * 20].map(
        (value) => Math.round(value * 1e6) / 1e6,
      ),
    );
    expect(curves[3]!.map((value) => Math.round(value * 1e6) / 1e6)).toEqual(
      [32 - 0.105 * r, 0.24 * 20, 32, 0.3674 * 20, 32, 10].map((value) => Math.round(value * 1e6) / 1e6),
    );
    // The bottom, coming back: 100% minus the same shares of the height.
    expect(curves[4]![1]).toBeCloseTo(0.6326 * 20, 9);
    expect(curves[4]![3]).toBeCloseTo(0.76 * 20, 9);
    expect(curves[4]![5]).toBeCloseTo(0.8535 * 20, 9);
    expect(curves[5]![1]).toBeCloseTo(0.979 * 20, 9);
    expect(curves[5]![3]).toBe(20);
  });

  it("is the same left and right, and top and bottom", () => {
    for (const [width, height] of [
      [54, 24],
      [32, 20],
      [28, 20],
      [116, 42],
    ] as const) {
      // The far end of each straight edge is in the path, not in a curve.
      const [top, bottom] = (continuousCapsulePath(width, height).match(/H[0-9.]+/g) ?? []).map((edge) =>
        Number(edge.slice(1)),
      );
      const all = [
        ...points(width, height),
        [top!, 0] as [number, number],
        [bottom!, height] as [number, number],
      ];
      for (const [x, y] of all) {
        expect(has(all, width - x, y), `${width}x${height} mirror of ${x},${y} across`).toBe(true);
        expect(has(all, x, height - y), `${width}x${height} mirror of ${x},${y} down`).toBe(true);
      }
    }
  });

  it("stays inside its box", () => {
    for (const [x, y] of points(54, 24)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(54);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(24);
    }
  });

  it("moves with the corner it is given", () => {
    const home = points(54, 24);
    const moved = points(54, 24, 7, -3.5);
    expect(moved).toHaveLength(home.length);
    moved.forEach(([x, y], index) => {
      expect(x).toBeCloseTo(home[index]![0] + 7, 9);
      expect(y).toBeCloseTo(home[index]![1] - 3.5, 9);
    });
  });

  it("is a point for a box with no size, and never a NaN", () => {
    for (const [width, height] of [
      [0, 0],
      [0, 24],
      [54, 0],
      [-10, -4],
    ] as const) {
      for (const [x, y] of points(width, height)) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
      }
    }
    expect(points(-10, -4).every(([x, y]) => x === 0 && y === 0)).toBe(true);
    expect(continuousCapsulePath(-10, -4)).not.toMatch(/NaN|-/);
  });
});

describe("continuousCapsulePath", () => {
  it("is one closed SVG path: eight curves and the two straight edges", () => {
    const path = continuousCapsulePath(54, 24);
    expect(path.startsWith("M0 12C")).toBe(true);
    expect(path.endsWith("Z")).toBe(true);
    expect(path.match(/C/g)).toHaveLength(8);
    expect(path.match(/H/g)).toHaveLength(2);
    expect(path.match(/[MZ]/g)).toEqual(["M", "Z"]);
    // Only what `clip-path: path()` reads: commands and plain numbers.
    expect(path).toMatch(/^[MCHZ0-9. ]+$/);
  });

  it("draws the top edge to the far shoulder and the bottom edge back to the near one", () => {
    const path = continuousCapsulePath(54, 24);
    expect(path).toBe(
      "M0 12" +
        "C0 8.818 1.26 5.76 3.516 3.516" +
        "C6.528 0.504 9 0 19.2 0" +
        "H34.8" +
        "C45 0 47.472 0.504 50.484 3.516" +
        "C52.74 5.76 54 8.818 54 12" +
        "C54 15.182 52.74 18.24 50.484 20.484" +
        "C47.472 23.496 45 24 34.8 24" +
        "H19.2" +
        "C9 24 6.528 23.496 3.516 20.484" +
        "C1.26 18.24 0 15.182 0 12" +
        "Z",
    );
  });

  it("rounds to a thousandth of a pixel", () => {
    const path = continuousCapsulePath(59.4, 42.9);
    for (const number of path.match(/[0-9.]+/g) ?? []) {
      expect(number.split(".")[1]?.length ?? 0).toBeLessThanOrEqual(3);
    }
  });

  it("changes with the size", () => {
    expect(continuousCapsulePath(54, 24)).not.toBe(continuousCapsulePath(54, 25));
    expect(continuousCapsulePath(54, 24)).not.toBe(continuousCapsulePath(55, 24));
  });
});

describe("traceContinuousCapsule", () => {
  it("draws on a canvas what the path says", () => {
    const { calls, ctx } = recorder();
    traceContinuousCapsule(ctx, 0, 0, 54, 24);
    expect(calls[0]).toBe("begin");
    // The canvas has no horizontal-line command: each edge is a line to the same height.
    const asPath = calls
      .slice(1)
      .join("")
      .replace(/L([0-9.]+) (0|24)/g, "H$1");
    expect(asPath).toBe(continuousCapsulePath(54, 24));
    expect(calls.filter((call) => call.startsWith("L"))).toEqual(["L34.8 0", "L19.2 24"]);
  });

  it("draws it where it is told to", () => {
    const { calls, ctx } = recorder();
    traceContinuousCapsule(ctx, 100, 50, 54, 24);
    expect(calls[1]).toBe("M100 62");
    expect(calls.filter((call) => call.startsWith("L"))).toEqual(["L134.8 50", "L119.2 74"]);
    expect(calls.filter((call) => call.startsWith("C"))).toHaveLength(8);
    expect(last(calls)).toBe("Z");
    expect(calls.filter((call) => call === "begin" || call === "Z")).toEqual(["begin", "Z"]);
  });

  it("draws nothing odd for a box with no size", () => {
    const { calls, ctx } = recorder();
    traceContinuousCapsule(ctx, 5, 6, -3, -2);
    expect(calls.join("")).not.toMatch(/NaN/);
    expect(calls.filter((call) => call.startsWith("L"))).toEqual(["L5 6", "L5 6"]);
  });
});
