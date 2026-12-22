/**
 * The outline the lens look gives a switch's track and its resting thumb: a
 * capsule whose circular ends ease into a longer, continuous shoulder over
 * 1.6 radii, instead of meeting the straight sides abruptly.
 *
 * Ported from the stylesheet of unzoid/liquid-glass (MIT, © 2026 Glass HQ,
 * © 2026 unzoid; see liquid-glass's THIRD_PARTY_NOTICES.md). There it is a
 * CSS `shape()` in percentages; here the same curves in px, so that one
 * outline serves both `clip-path: path()` and a canvas.
 */

/** Where each curve of one end sits, as shares of the corner radius (x) and of the height (y). */
const A = 0.105;
const B = 0.293;
const C = 0.544;
const D = 0.75;
const E = 1.6;
const Y_SHOULDER = 0.1465;
const Y_FLANK = 0.3674;
const Y_FLANK_HANDLE = 0.24;
const Y_TOP_HANDLE = 0.021;

/** A cubic curve: two control points and where it ends. */
type Curve = readonly [number, number, number, number, number, number];

export interface ContinuousCapsule {
  /** Where the outline starts: the middle of the left end. */
  readonly start: readonly [number, number];
  /** Eight curves, clockwise. A straight edge runs to the first point of the third and of the seventh. */
  readonly curves: readonly Curve[];
}

/** The outline of a `width` x `height` box whose top-left corner is at (`x`, `y`). */
export function continuousCapsule(width: number, height: number, x = 0, y = 0): ContinuousCapsule {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  // The shoulders of the two ends meet in the middle of a short box.
  const r = Math.min(w / (2 * E), h / 2);
  const a = A * r;
  const b = B * r;
  const c = C * r;
  const d = D * r;
  const e = E * r;
  const at = (px: number, py: number): [number, number] => [x + px, y + py * h];
  const curve = (p1: [number, number], p2: [number, number], end: [number, number]): Curve => [
    p1[0],
    p1[1],
    p2[0],
    p2[1],
    end[0],
    end[1],
  ];

  return {
    start: at(0, 0.5),
    curves: [
      curve(at(0, Y_FLANK), at(a, Y_FLANK_HANDLE), at(b, Y_SHOULDER)),
      curve(at(c, Y_TOP_HANDLE), at(d, 0), at(e, 0)),
      curve(at(w - d, 0), at(w - c, Y_TOP_HANDLE), at(w - b, Y_SHOULDER)),
      curve(at(w - a, Y_FLANK_HANDLE), at(w, Y_FLANK), at(w, 0.5)),
      curve(at(w, 1 - Y_FLANK), at(w - a, 1 - Y_FLANK_HANDLE), at(w - b, 1 - Y_SHOULDER)),
      curve(at(w - c, 1 - Y_TOP_HANDLE), at(w - d, 1), at(w - e, 1)),
      curve(at(d, 1), at(c, 1 - Y_TOP_HANDLE), at(b, 1 - Y_SHOULDER)),
      curve(at(a, 1 - Y_FLANK_HANDLE), at(0, 1 - Y_FLANK), at(0, 0.5)),
    ],
  };
}

/** Where each straight edge starts, counted in curves already drawn. */
const EDGE_BEFORE = new Set([2, 6]);
/** The far end of the straight edge that comes before curve `index`. */
const edgeEnd = (capsule: ContinuousCapsule, index: number, width: number, x: number): number => {
  const e = capsule.curves[1]![4] - x;
  return index === 2 ? x + width - e : x + e;
};

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** The outline as an SVG path, for `clip-path: path("...")`. */
export function continuousCapsulePath(width: number, height: number): string {
  const capsule = continuousCapsule(width, height);
  const parts = [`M${round(capsule.start[0])} ${round(capsule.start[1])}`];
  capsule.curves.forEach((curve, index) => {
    if (EDGE_BEFORE.has(index)) parts.push(`H${round(edgeEnd(capsule, index, Math.max(0, width), 0))}`);
    parts.push(`C${curve.map(round).join(" ")}`);
  });
  parts.push("Z");
  return parts.join("");
}

/** Traces the outline on a canvas: a closed path, ready to fill. */
export function traceContinuousCapsule(
  ctx: Pick<CanvasRenderingContext2D, "beginPath" | "moveTo" | "lineTo" | "bezierCurveTo" | "closePath">,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const capsule = continuousCapsule(width, height, x, y);
  ctx.beginPath();
  ctx.moveTo(capsule.start[0], capsule.start[1]);
  capsule.curves.forEach((curve, index) => {
    if (EDGE_BEFORE.has(index)) {
      ctx.lineTo(edgeEnd(capsule, index, Math.max(0, width), x), index === 2 ? y : y + Math.max(0, height));
    }
    ctx.bezierCurveTo(curve[0], curve[1], curve[2], curve[3], curve[4], curve[5]);
  });
  ctx.closePath();
}
