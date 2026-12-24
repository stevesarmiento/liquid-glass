import { describe, expect, it } from "vitest";

import { trackPointer } from "./track";

describe("trackPointer", () => {
  // A 200px track at x=100 with a 40px thumb: the thumb's centre travels
  // from 120 to 280, 160px in all.
  const track = { left: 100, width: 200, thumbWidth: 40 };

  it("puts the thumb's centre under the pointer", () => {
    expect(trackPointer(120, track)).toEqual({ overshootPx: 0, ratio: 0 });
    expect(trackPointer(200, track)).toEqual({ overshootPx: 0, ratio: 0.5 });
    expect(trackPointer(280, track)).toEqual({ overshootPx: 0, ratio: 1 });
    expect(trackPointer(160, track).ratio).toBe(0.25);
  });

  it("clamps the ratio and reports how far past the end the pointer is", () => {
    expect(trackPointer(100, track)).toEqual({ overshootPx: -20, ratio: 0 });
    expect(trackPointer(50, track)).toEqual({ overshootPx: -70, ratio: 0 });
    expect(trackPointer(300, track)).toEqual({ overshootPx: 20, ratio: 1 });
    expect(trackPointer(400, track)).toEqual({ overshootPx: 120, ratio: 1 });
  });

  it("has no overshoot exactly at either end of the travel", () => {
    expect(trackPointer(120, track).overshootPx).toBe(0);
    expect(trackPointer(280, track).overshootPx).toBe(0);
    expect(trackPointer(119, track).overshootPx).toBe(-1);
    expect(trackPointer(281, track).overshootPx).toBe(1);
  });

  it("keeps the thumb inside the insets", () => {
    // 3px in from each end: travel 200 - 6 - 40 = 154, starting at 100+3+20.
    const inset = { ...track, insetPx: 3 };
    expect(trackPointer(123, inset)).toEqual({ overshootPx: 0, ratio: 0 });
    expect(trackPointer(277, inset)).toEqual({ overshootPx: 0, ratio: 1 });
    expect(trackPointer(200, inset).ratio).toBe(0.5);
    expect(trackPointer(120, inset)).toEqual({ overshootPx: -3, ratio: 0 });
    expect(trackPointer(280, inset)).toEqual({ overshootPx: 3, ratio: 1 });
  });

  it("treats a missing inset as none", () => {
    expect(trackPointer(170, track)).toEqual(trackPointer(170, { ...track, insetPx: 0 }));
  });

  it("never divides by a travel under 1px", () => {
    // Thumb as wide as the track: travel would be 0.
    const full = { left: 0, width: 40, thumbWidth: 40 };
    expect(trackPointer(20, full)).toEqual({ overshootPx: 0, ratio: 0 });
    expect(trackPointer(20.5, full)).toEqual({ overshootPx: 0, ratio: 0.5 });
    expect(trackPointer(21, full)).toEqual({ overshootPx: 0, ratio: 1 });
    expect(trackPointer(25, full)).toEqual({ overshootPx: 4, ratio: 1 });

    // Thumb wider than the track, and insets wider than the track.
    expect(trackPointer(30, { left: 0, width: 20, thumbWidth: 40 }).ratio).toBe(1);
    expect(trackPointer(10, { left: 0, width: 20, thumbWidth: 40 })).toEqual({
      overshootPx: -10,
      ratio: 0,
    });
    const overInset = { left: 0, width: 10, thumbWidth: 4, insetPx: 20 };
    // No room at all: the available width floors at 0, the travel at 1.
    expect(trackPointer(22, overInset)).toEqual({ overshootPx: 0, ratio: 0 });
    expect(trackPointer(23, overInset)).toEqual({ overshootPx: 0, ratio: 1 });
  });

  it("is unmeasured-layout safe: a zero rect gives a finite answer", () => {
    const result = trackPointer(0, { left: 0, width: 0, thumbWidth: 46 });
    expect(Number.isFinite(result.ratio)).toBe(true);
    expect(result).toEqual({ overshootPx: -23, ratio: 0 });
  });
});
