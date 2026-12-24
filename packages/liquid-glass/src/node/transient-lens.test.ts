import { describe, expect, it } from "vitest";

import { normalizeLensParams, quantizeLensSizeUp } from "../engine/defaults";
import {
  DEFAULT_RESIZE_SETTLE_MS,
  createTransientLensState,
  mapLensAtSize,
  transientMapSize,
} from "./transient-lens";

describe("createTransientLensState", () => {
  it("waits 120ms by default", () => {
    expect(DEFAULT_RESIZE_SETTLE_MS).toBe(120);
  });

  it("is not in a burst to begin with, or while the size stays the same", () => {
    const state = createTransientLensState(100, 50);

    expect(state.transient).toBe(false);
    expect(state.observe(100, 50, 0, 120)).toBe(false);
    expect(state.observe(100, 50, 10, 120)).toBe(false);
  });

  it("keeps the first size change exact", () => {
    const state = createTransientLensState(100, 50);

    expect(state.observe(110, 50, 1000, 120)).toBe(false);
  });

  it("is in a burst from the second change inside the settle time", () => {
    const state = createTransientLensState(100, 50);
    state.observe(110, 50, 1000, 120);

    expect(state.observe(120, 50, 1050, 120)).toBe(true);
    expect(state.transient).toBe(true);
    // Stays in it while changes keep coming…
    expect(state.observe(120, 60, 1100, 120)).toBe(true);
    // …and, with no change at all, until it is settled.
    expect(state.observe(120, 60, 5000, 120)).toBe(true);
  });

  it("a height change counts like a width change", () => {
    const state = createTransientLensState(100, 50);
    state.observe(100, 60, 1000, 120);

    expect(state.observe(100, 70, 1050, 120)).toBe(true);
  });

  it("a change exactly the settle time after the last one is not a burst", () => {
    const state = createTransientLensState(100, 50);
    state.observe(110, 50, 1000, 120);

    expect(state.observe(120, 50, 1120, 120)).toBe(false);
    expect(state.observe(130, 50, 1239.9, 120)).toBe(true);
  });

  it("a slow change after a burst ends it", () => {
    const state = createTransientLensState(100, 50);
    state.observe(110, 50, 1000, 120);
    state.observe(120, 50, 1050, 120);

    expect(state.observe(130, 50, 2000, 120)).toBe(false);
    expect(state.transient).toBe(false);
  });

  it("settle() ends a burst and says whether there was one", () => {
    const state = createTransientLensState(100, 50);
    expect(state.settle()).toBe(false);

    state.observe(110, 50, 1000, 120);
    state.observe(120, 50, 1050, 120);
    expect(state.settle()).toBe(true);
    expect(state.transient).toBe(false);
    expect(state.observe(120, 50, 1060, 120)).toBe(false);
    expect(state.settle()).toBe(false);
  });

  it("a settle time of 0 or less turns bursts off, and does not track sizes", () => {
    const state = createTransientLensState(100, 50);

    expect(state.observe(110, 50, 1000, 0)).toBe(false);
    expect(state.observe(120, 50, 1001, 0)).toBe(false);
    expect(state.observe(130, 50, 1002, -5)).toBe(false);
    expect(state.transient).toBe(false);
    // Turned back on: 130 is the first change it has seen.
    expect(state.observe(130, 50, 1003, 120)).toBe(false);
    expect(state.observe(140, 50, 1004, 120)).toBe(true);
  });

  it("a size seen while turned off was not seen at all", () => {
    const state = createTransientLensState(100, 50);
    state.observe(110, 50, 1000, 0);

    // Turned on, 110 is new: the first change, at 1100…
    expect(state.observe(110, 50, 1100, 120)).toBe(false);
    // …so one 50ms later is the second of a burst, not a lone change 150ms
    // after something that happened while off.
    expect(state.observe(120, 50, 1150, 120)).toBe(true);
  });

  it("reports no burst while turned off, without forgetting the one under way", () => {
    const state = createTransientLensState(100, 50);
    state.observe(110, 50, 1000, 120);
    state.observe(120, 50, 1050, 120);

    expect(state.observe(120, 50, 1060, 0)).toBe(false);
    expect(state.observe(120, 50, 1070, 120)).toBe(true);
  });
});

describe("transientMapSize", () => {
  it("is the exact size outside a burst", () => {
    expect(transientMapSize({ width: 101, height: 53 }, false)).toEqual({ width: 101, height: 53 });
  });

  it("snaps both sides up to the grid during one", () => {
    expect(transientMapSize({ width: 101, height: 53 }, true)).toEqual({
      width: quantizeLensSizeUp(101),
      height: quantizeLensSizeUp(53),
    });
    expect(quantizeLensSizeUp(101)).toBeGreaterThan(101);
    expect(quantizeLensSizeUp(53)).toBeGreaterThan(53);
  });
});

describe("mapLensAtSize", () => {
  const lens = normalizeLensParams({ width: 100, height: 50, radius: 25 });

  it("is the lens itself at its own size", () => {
    expect(mapLensAtSize(lens, 100, 50)).toBe(lens);
  });

  it("is a copy at another size, with everything else kept", () => {
    const wider = mapLensAtSize(lens, 128, 50);
    expect(wider).not.toBe(lens);
    expect(wider).toEqual(normalizeLensParams({ ...lens, width: 128 }));

    const taller = mapLensAtSize(lens, 100, 64);
    expect(taller).toEqual(normalizeLensParams({ ...lens, height: 64 }));
  });
});
