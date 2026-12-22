import { describe, expect, it } from "vitest";

import {
  CANVAS_STEP,
  SHRINK_AFTER_FLUSHES,
  createCanvasSizer,
  snugCanvasSize,
  packShelves,
  type PackItem,
  type PackedChunk,
} from "./atlas-pack";

/** Deterministic PRNG so the property tests are reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rects(items: readonly PackItem[], chunk: PackedChunk) {
  return chunk.placements.map(({ index, x, y }) => ({
    index,
    left: x,
    top: y,
    right: x + items[index].width,
    bottom: y + items[index].height,
  }));
}

function assertValidPacking(items: readonly PackItem[], chunks: PackedChunk[], maxSize: number) {
  const seen = new Set<number>();
  for (const chunk of chunks) {
    expect(chunk.placements.length).toBeGreaterThan(0);
    expect(chunk.width).toBeLessThanOrEqual(maxSize);
    expect(chunk.height).toBeLessThanOrEqual(maxSize);
    const placed = rects(items, chunk);
    let right = 0;
    let bottom = 0;
    for (const rect of placed) {
      expect(seen.has(rect.index)).toBe(false);
      seen.add(rect.index);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(chunk.width);
      expect(rect.bottom).toBeLessThanOrEqual(chunk.height);
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
    // Bounds are tight, not merely sufficient.
    expect(chunk.width).toBe(right);
    expect(chunk.height).toBe(bottom);
    for (let a = 0; a < placed.length; a += 1) {
      for (let b = a + 1; b < placed.length; b += 1) {
        const overlaps =
          placed[a].left < placed[b].right &&
          placed[b].left < placed[a].right &&
          placed[a].top < placed[b].bottom &&
          placed[b].top < placed[a].bottom;
        expect(overlaps, `items ${placed[a].index} and ${placed[b].index} overlap`).toBe(false);
      }
    }
  }
  return seen;
}

describe("packShelves", () => {
  it("returns no chunks for no items", () => {
    expect(packShelves([], 4096)).toEqual([]);
  });

  it("places a single item at the origin with tight bounds", () => {
    expect(packShelves([{ width: 192, height: 112 }], 4096)).toEqual([
      { width: 192, height: 112, placements: [{ index: 0, x: 0, y: 0 }] },
    ]);
  });

  it("packs a batch of equal pills into one roughly square chunk", () => {
    const items = Array.from({ length: 12 }, () => ({ width: 192, height: 112 }));
    const chunks = packShelves(items, 4096);
    expect(chunks.length).toBe(1);
    const placed = assertValidPacking(items, chunks, 4096);
    expect(placed.size).toBe(12);
    // 12 × 192×112 = 258k px²: a near-square layout, not one 2304px-wide strip.
    expect(chunks[0].width).toBeLessThan(1000);
    expect(chunks[0].height).toBeLessThan(1000);
    // No worse than 2× the ideal area.
    expect(chunks[0].width * chunks[0].height).toBeLessThanOrEqual(2 * 12 * 192 * 112);
  });

  it("keeps the caller's index on every placement regardless of sort order", () => {
    const items = [
      { width: 10, height: 5 },
      { width: 10, height: 50 },
      { width: 10, height: 20 },
    ];
    const [chunk] = packShelves(items, 4096);
    // Tallest first.
    expect(chunk.placements.map((placement) => placement.index)).toEqual([1, 2, 0]);
  });

  it("is deterministic for equal heights (index order breaks ties)", () => {
    const items = Array.from({ length: 6 }, () => ({ width: 30, height: 30 }));
    const first = packShelves(items, 4096);
    const second = packShelves(items, 4096);
    expect(second).toEqual(first);
    expect(first[0].placements.map((placement) => placement.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("never wraps a row narrower than its widest item", () => {
    const items = [
      { width: 3000, height: 10 },
      { width: 20, height: 10 },
      { width: 20, height: 10 },
    ];
    const chunks = packShelves(items, 4096);
    assertValidPacking(items, chunks, 4096);
    expect(chunks[0].width).toBeGreaterThanOrEqual(3000);
  });

  it("splits into several chunks when one canvas cannot hold the batch", () => {
    const items = Array.from({ length: 9 }, () => ({ width: 100, height: 100 }));
    const chunks = packShelves(items, 256);
    expect(chunks.length).toBeGreaterThan(1);
    const placed = assertValidPacking(items, chunks, 256);
    expect(placed.size).toBe(9);
  });

  it("gives an item exactly maxSize its own full-size slot", () => {
    const items = [
      { width: 256, height: 256 },
      { width: 16, height: 16 },
    ];
    const chunks = packShelves(items, 256);
    const placed = assertValidPacking(items, chunks, 256);
    expect(placed.size).toBe(2);
    expect(chunks.length).toBe(2);
  });

  it("skips items that cannot fit or are degenerate", () => {
    const items = [
      { width: 5000, height: 10 },
      { width: 10, height: 5000 },
      { width: 0, height: 10 },
      { width: 10, height: Number.NaN },
      { width: 40, height: 20 },
    ];
    const chunks = packShelves(items, 4096);
    expect(chunks).toEqual([{ width: 40, height: 20, placements: [{ index: 4, x: 0, y: 0 }] }]);
  });

  it("holds its invariants for 300 random batches", () => {
    const random = mulberry32(0xc0ffee);
    for (let round = 0; round < 300; round += 1) {
      const count = 1 + Math.floor(random() * 40);
      const maxSize = [256, 1024, 4096][Math.floor(random() * 3)];
      const items = Array.from({ length: count }, () => ({
        width: 1 + Math.floor(random() * Math.min(maxSize, 700)),
        height: 1 + Math.floor(random() * Math.min(maxSize, 500)),
      }));
      const chunks = packShelves(items, maxSize);
      const placed = assertValidPacking(items, chunks, maxSize);
      expect(placed.size).toBe(count);
    }
  });
});

describe("createCanvasSizer", () => {
  it("rounds the first size up to the step", () => {
    const sizer = createCanvasSizer(4096);
    expect(sizer.next(192, 112, { width: 0, height: 0 })).toEqual({ width: 256, height: 128 });
    expect(sizer.next(1, 1, { width: 0, height: 0 })).toEqual({ width: CANVAS_STEP, height: CANVAS_STEP });
  });

  it("does not resize while the need stays within the current step", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(200, 100, { width: 0, height: 0 });
    for (const needed of [130, 250, 256, 129]) {
      const next = sizer.next(needed, 100, size);
      expect(next).toEqual(size);
      size = next;
    }
  });

  it("grows at once, and independently per axis", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(100, 100, { width: 0, height: 0 });
    expect(size).toEqual({ width: 128, height: 128 });
    size = sizer.next(600, 100, size);
    expect(size).toEqual({ width: 640, height: 128 });
    size = sizer.next(100, 300, size);
    // Width is kept (no shrink on a grow), height grows.
    expect(size).toEqual({ width: 640, height: 384 });
  });

  it("clamps to maxSize", () => {
    const sizer = createCanvasSizer(1024);
    expect(sizer.next(5000, 5000, { width: 0, height: 0 })).toEqual({ width: 1024, height: 1024 });
  });

  it("shrinks only after a full window of smaller needs, to that window's largest need", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(1000, 1000, { width: 0, height: 0 });
    expect(size).toEqual({ width: 1024, height: 1024 });

    for (let flush = 0; flush < SHRINK_AFTER_FLUSHES - 1; flush += 1) {
      size = sizer.next(flush === 10 ? 300 : 100, 100, size);
      expect(size).toEqual({ width: 1024, height: 1024 });
    }
    // The 60th consecutive smaller flush shrinks to the window's maximum (300 → 384).
    size = sizer.next(100, 100, size);
    expect(size).toEqual({ width: 384, height: 128 });
  });

  it("alternating small and large batches never shrink the canvas", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(1000, 600, { width: 0, height: 0 });
    for (let flush = 0; flush < SHRINK_AFTER_FLUSHES * 4; flush += 1) {
      size = flush % 2 === 0 ? sizer.next(100, 100, size) : sizer.next(1000, 600, size);
      expect(size).toEqual({ width: 1024, height: 640 });
    }
  });

  it("a grow restarts the shrink window", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(500, 500, { width: 0, height: 0 });
    for (let flush = 0; flush < SHRINK_AFTER_FLUSHES - 1; flush += 1) size = sizer.next(100, 100, size);
    size = sizer.next(900, 900, size); // grow just before the shrink would fire
    expect(size).toEqual({ width: 1024, height: 1024 });
    for (let flush = 0; flush < SHRINK_AFTER_FLUSHES - 1; flush += 1) {
      size = sizer.next(100, 100, size);
      expect(size).toEqual({ width: 1024, height: 1024 });
    }
    expect(sizer.next(100, 100, size)).toEqual({ width: 128, height: 128 });
  });

  it("reset forgets the observation window", () => {
    const sizer = createCanvasSizer(4096);
    let size = sizer.next(1000, 1000, { width: 0, height: 0 });
    for (let flush = 0; flush < SHRINK_AFTER_FLUSHES - 1; flush += 1) size = sizer.next(100, 100, size);
    sizer.reset();
    // Without the reset this call would shrink.
    expect(sizer.next(100, 100, size)).toEqual({ width: 1024, height: 1024 });
  });

  it("honours custom step and window", () => {
    const sizer = createCanvasSizer(4096, 64, 3);
    let size = sizer.next(100, 100, { width: 0, height: 0 });
    expect(size).toEqual({ width: 128, height: 128 });
    size = sizer.next(10, 10, size);
    size = sizer.next(10, 10, size);
    expect(size).toEqual({ width: 128, height: 128 });
    expect(sizer.next(10, 10, size)).toEqual({ width: 64, height: 64 });
  });
});

describe("snugCanvasSize", () => {
  it("rounds each axis up to the step, on its own", () => {
    expect(snugCanvasSize(192, 112, 4096)).toEqual({ width: 256, height: 128 });
    expect(snugCanvasSize(128, 129, 4096)).toEqual({ width: 128, height: 256 });
  });

  it("is never smaller than one step", () => {
    expect(snugCanvasSize(1, 1, 4096)).toEqual({ width: CANVAS_STEP, height: CANVAS_STEP });
    expect(snugCanvasSize(0, 0, 4096)).toEqual({ width: CANVAS_STEP, height: CANVAS_STEP });
  });

  it("clamps to maxSize", () => {
    expect(snugCanvasSize(5000, 300, 1000)).toEqual({ width: 1000, height: 384 });
  });

  it("honours a custom step", () => {
    expect(snugCanvasSize(100, 10, 4096, 64)).toEqual({ width: 128, height: 64 });
  });

  it("is what the sizer gives a first draw, and has no memory of earlier ones", () => {
    const sizer = createCanvasSizer(4096);
    expect(snugCanvasSize(700, 300, 4096)).toEqual(sizer.next(700, 300, { width: 0, height: 0 }));
    snugCanvasSize(4000, 4000, 4096);
    expect(snugCanvasSize(100, 100, 4096)).toEqual({ width: 128, height: 128 });
  });
});
