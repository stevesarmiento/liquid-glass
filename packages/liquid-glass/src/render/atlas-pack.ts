/**
 * Layout maths for the shared compositor canvas. Pure (no DOM, no GL) so it
 * can be unit-tested exhaustively.
 *
 * Every glass instance drawn in one flush gets its own rectangle of the
 * shared GL canvas; the canvas is then snapshotted once and each rectangle is
 * copied into that instance's visible canvas. Two things matter for cost:
 * the snapshot copies the WHOLE canvas (so it should be no larger than the
 * batch needs), and resizing a GL canvas is itself expensive (so its size
 * should not change from frame to frame).
 */

export interface PackItem {
  /** Device pixels. Must be >= 1 and <= the packer's `maxSize`. */
  width: number;
  height: number;
}

export interface PackedPlacement {
  /** Index into the `items` array passed to `packShelves`. */
  index: number;
  /** Top-left corner in image space (y down), device pixels. */
  x: number;
  y: number;
}

export interface PackedChunk {
  /** Tight bounds of the placements, device pixels. */
  width: number;
  height: number;
  placements: PackedPlacement[];
}

/** How much wider than a square the packer lets a row get before wrapping. */
const ROW_SLACK = 1.2;

/**
 * Shelf-packs `items` into as few `maxSize`-bounded chunks as possible
 * (normally one). Items are placed tallest first, left to right, wrapping to
 * a new shelf at the row limit; a shelf that would overflow `maxSize`
 * vertically starts a new chunk. Rectangles never overlap and never exceed
 * the chunk bounds. Items larger than `maxSize` on either axis are skipped —
 * callers reject those before packing.
 */
export function packShelves(items: readonly PackItem[], maxSize: number): PackedChunk[] {
  const order: number[] = [];
  let totalArea = 0;
  let widest = 0;
  for (let index = 0; index < items.length; index += 1) {
    const { width, height } = items[index];
    if (!(width >= 1) || !(height >= 1) || width > maxSize || height > maxSize) continue;
    order.push(index);
    totalArea += width * height;
    if (width > widest) widest = width;
  }
  if (order.length === 0) return [];

  // Tallest first keeps shelves tight; the index tie-break keeps the layout
  // deterministic for equal heights.
  order.sort((a, b) => items[b].height - items[a].height || a - b);

  const rowLimit = Math.min(maxSize, Math.max(widest, Math.ceil(Math.sqrt(totalArea) * ROW_SLACK)));

  const chunks: PackedChunk[] = [];
  let chunk: PackedChunk = { width: 0, height: 0, placements: [] };
  let x = 0;
  let y = 0;
  let shelfHeight = 0;

  for (const index of order) {
    const { width, height } = items[index];
    if (x > 0 && x + width > rowLimit) {
      // Wrap to a new shelf.
      y += shelfHeight;
      x = 0;
      shelfHeight = 0;
    }
    if (y + height > maxSize) {
      // This shelf does not fit vertically: close the chunk, start another.
      chunks.push(chunk);
      chunk = { width: 0, height: 0, placements: [] };
      x = 0;
      y = 0;
      shelfHeight = 0;
    }
    chunk.placements.push({ index, x, y });
    x += width;
    if (height > shelfHeight) shelfHeight = height;
    if (x > chunk.width) chunk.width = x;
    if (y + shelfHeight > chunk.height) chunk.height = y + shelfHeight;
  }
  chunks.push(chunk);
  return chunks;
}

/** The shared canvas is sized in multiples of this, so small changes in a batch never resize it. */
export const CANVAS_STEP = 128;
/** The canvas shrinks only once this many consecutive flushes all fitted a smaller size. */
export const SHRINK_AFTER_FLUSHES = 60;

export interface CanvasSize {
  width: number;
  height: number;
}

export interface CanvasSizer {
  /**
   * Given what the next draw needs and the canvas's current size, returns the
   * size the canvas should have. Grows at once; shrinks only after
   * `shrinkAfter` consecutive calls all needed less.
   */
  next(neededWidth: number, neededHeight: number, current: CanvasSize): CanvasSize;
  reset(): void;
}

function stepUp(value: number, step: number, maxSize: number): number {
  return Math.min(maxSize, Math.max(step, Math.ceil(value / step) * step));
}

/**
 * The smallest stepped canvas that holds a draw: what the sizer below grows
 * to, without its memory of what earlier draws needed.
 */
export function snugCanvasSize(
  neededWidth: number,
  neededHeight: number,
  maxSize: number,
  step: number = CANVAS_STEP,
): CanvasSize {
  return { width: stepUp(neededWidth, step, maxSize), height: stepUp(neededHeight, step, maxSize) };
}

/**
 * Sizing policy for the shared GL canvas: quantised to `step`, grows
 * immediately, and gives memory back only after a sustained run of smaller
 * batches (so alternating small and large frames never thrash the canvas).
 */
export function createCanvasSizer(
  maxSize: number,
  step: number = CANVAS_STEP,
  shrinkAfter: number = SHRINK_AFTER_FLUSHES,
): CanvasSizer {
  // Largest stepped need seen in the current observation window.
  let windowWidth = 0;
  let windowHeight = 0;
  let windowCount = 0;

  return {
    next(neededWidth, neededHeight, current) {
      const { width, height } = snugCanvasSize(neededWidth, neededHeight, maxSize, step);

      if (width > current.width || height > current.height) {
        // Growing restarts the window: the new size has to prove itself too big.
        windowWidth = 0;
        windowHeight = 0;
        windowCount = 0;
        return { width: Math.max(width, current.width), height: Math.max(height, current.height) };
      }

      if (width > windowWidth) windowWidth = width;
      if (height > windowHeight) windowHeight = height;
      windowCount += 1;

      if (windowCount >= shrinkAfter) {
        const next = { width: windowWidth, height: windowHeight };
        windowWidth = 0;
        windowHeight = 0;
        windowCount = 0;
        if (next.width < current.width || next.height < current.height) return next;
      }
      return { width: current.width, height: current.height };
    },
    reset() {
      windowWidth = 0;
      windowHeight = 0;
      windowCount = 0;
    },
  };
}
