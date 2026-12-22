/**
 * Chooses how the compositor copies a flush's rectangles out of the shared GL
 * canvas and into the visible canvases.
 *
 * - "direct": `drawImage(glCanvas, rectangle)` once per instance.
 * - "snapshot": one `transferToImageBitmap()` of the GL canvas, then
 *   `drawImage(bitmap, rectangle)` once per instance.
 *
 * Which one is cheaper depends on what the browser does when a 2D canvas
 * draws from a WebGL one. Chrome and Safari hand the copy to the GPU: it
 * costs about 0.01 ms of main-thread time however many instances there are,
 * and the snapshot only adds to it (+0.7 ms a flush in Chrome, three times
 * the frame in Safari). In Firefox every single copy holds the main thread,
 * for a time that grows with the size of the WHOLE GL canvas (as if it were
 * read back each time), so a flush costs instances x canvas area:
 *
 *   Firefox, ms per frame      direct   snapshot
 *   1 pill                       0.48       0.48
 *   2 pills                      0.60       0.56
 *   4 pills                      1.35       0.69
 *   12 pills                     7.7        1.25
 *   24 pills                    24.2        2.35
 *   4 panels 320x200 @2x         9.0        3.6
 *   6 panels 320x200 @3x        44.5       11.9
 *
 * (M4, headless builds of each browser; `bun run bench:browser compositor`.)
 *
 * So the choice is made from what this browser is seen to do, not from its
 * name. Copies start out direct. A direct copy of two or more rectangles
 * that holds the main thread for `BLIT_SLOW_MS` asks for a trial: the next
 * such flush copies both ways, one after the other (the pixels are the same,
 * so the second copy changes nothing on screen), and times each. Two trials
 * in a row won by the snapshot switch to it for good. Where the direct copy
 * is not slow nothing is ever tried, and nothing changes.
 *
 * The times are main-thread times, which is the cost being avoided. Timers
 * are as coarse as 1 ms (Firefox, Safari), so the slow threshold sits above
 * that: a copy that took 0.01 ms can read as 1 ms, never as 2.
 *
 * The same measurement decides how big the shared canvas is kept (see
 * `createCanvasFitChooser` below). A page mostly redraws ONE control at a
 * time, so the snapshot has nothing to save there; what such a copy costs
 * in Firefox is the canvas it is read from, and that canvas is kept as big
 * as the largest recent flush (the mount, usually).
 */

export type BlitStrategy = "direct" | "snapshot";
/** "auto" picks between the two by measuring; the others are fixed. */
export type BlitStrategyMode = "auto" | BlitStrategy;

/** A direct copy holding the main thread this long is worth trying to beat, in ms. */
export const BLIT_SLOW_MS = 2;
/** A trial is won by the snapshot when it took at most this share of the direct copy's time. */
export const BLIT_SNAPSHOT_WIN_RATIO = 0.75;
/** Trials the snapshot has to win in a row before it replaces the direct copy. */
export const BLIT_TRIALS_TO_SWITCH = 2;
/**
 * Fewest rectangles the snapshot is used (and tried) for. One rectangle is
 * one read of the canvas either way, and the snapshot only adds to it.
 */
export const BLIT_SNAPSHOT_MIN_COUNT = 2;
/** Most slow direct copies let through between two trials the snapshot keeps losing. */
export const BLIT_MAX_TRIAL_GAP = 64;

export interface BlitChooser {
  /**
   * How to copy `count` rectangles now. "trial" means: copy directly, then
   * again from a snapshot, and report both times to `trialTook`.
   */
  plan(count: number): BlitStrategy | "trial";
  /** A direct copy of `count` rectangles (not a trial's) took `ms`. */
  directTook(count: number, ms: number): void;
  /** A trial's two copies of the same rectangles took this long. */
  trialTook(directMs: number, snapshotMs: number): void;
  /** The snapshot could not be taken: copy directly from here on. */
  snapshotFailed(): void;
  /** What a copy of several rectangles uses now. */
  readonly strategy: BlitStrategy;
}

export interface BlitChooserOptions {
  /** Whether the shared canvas can be snapshotted at all (`transferToImageBitmap`). */
  canSnapshot: boolean;
  /** Default "auto". A fixed "snapshot" is used for a single rectangle too. */
  mode?: BlitStrategyMode;
}

export function createBlitChooser(options: BlitChooserOptions): BlitChooser {
  const mode = options.mode ?? "auto";
  let canSnapshot = options.canSnapshot;
  /** The snapshot won its trials. */
  let switched = false;
  /** A slow direct copy was seen: the next copy of several rectangles is a trial. */
  let trialDue = false;
  /** Trials in a row the snapshot won. */
  let wins = 0;
  /** Trials in a row the snapshot lost to a direct copy that was slow. */
  let losses = 0;
  /** Slow direct copies still to let through before the next trial. */
  let gap = 0;

  return {
    plan(count) {
      if (!canSnapshot || mode === "direct") return "direct";
      if (mode === "snapshot") return "snapshot";
      if (count < BLIT_SNAPSHOT_MIN_COUNT) return "direct";
      if (switched) return "snapshot";
      return trialDue ? "trial" : "direct";
    },
    directTook(count, ms) {
      // (`plan` is what looks at the mode and at whether a snapshot can be taken.)
      if (count < BLIT_SNAPSHOT_MIN_COUNT || ms < BLIT_SLOW_MS) return;
      if (gap > 0) gap -= 1;
      else trialDue = true;
    },
    trialTook(directMs, snapshotMs) {
      trialDue = false;
      // A trial whose direct copy was quick says nothing: the next slow one asks again.
      if (directMs < BLIT_SLOW_MS) {
        wins = 0;
        return;
      }
      if (snapshotMs <= directMs * BLIT_SNAPSHOT_WIN_RATIO) {
        wins += 1;
        losses = 0;
        if (wins >= BLIT_TRIALS_TO_SWITCH) switched = true;
        else trialDue = true;
        return;
      }
      // Slow both ways. Keep asking, but less and less often: a trial costs
      // a second copy.
      wins = 0;
      losses += 1;
      gap = Math.min(BLIT_MAX_TRIAL_GAP, 2 ** losses) - 1;
    },
    snapshotFailed() {
      canSnapshot = false;
    },
    get strategy() {
      if (!canSnapshot || mode === "direct") return "direct";
      return mode === "snapshot" || switched ? "snapshot" : "direct";
    },
  };
}

/**
 * How big the shared canvas is kept between flushes.
 *
 * - "roomy": the canvas sizer's policy (atlas-pack.ts): grows at once and
 *   shrinks only after 60 flushes that all needed less, so flushes of
 *   different sizes never resize it. Resizing a WebGL canvas is what costs
 *   where copies are cheap (Chrome and Safari: +0.4 to 0.5 ms a frame when
 *   a pill and a panel take turns).
 * - "snug": each flush gets a canvas just big enough for it. Where every
 *   copy pays for the whole canvas, a control redrawn on its own should not
 *   pay for the canvas the mount needed:
 *
 *     Firefox, ms per frame                          roomy   snug
 *     12 pills + 2 panels mounted, then 1 pill        1.28   0.82
 *     the same, all 14 again every 25th frame         3.21   1.28
 *     a pill, then a panel, in turns                  1.77   1.67
 *     12 pills every frame                            6.64   6.64
 *
 *   and on the playground (press sweeps, copy time per flush, five runs
 *   each): button 2.1 ms to 1.4, keypad 2.6 to 2.1, Control Center 7.8 to
 *   3.6, whose canvas went from 0.92 MP to 0.07 MP.
 *
 * Copies start out roomy. Once `COPY_HELD_TO_FIT` of `COPY_HELD_WINDOW`
 * flushes in a row each held the main thread for `COPY_HELD_MS`, the canvas
 * is kept snug from then on. A count, not a mean, so that one long pause
 * (a collection, a first draw) decides nothing; and a whole millisecond,
 * which a GPU-side copy (0.01 ms) reads as once in a hundred on a 1 ms
 * timer.
 */
export type CanvasFit = "roomy" | "snug";
/** "auto" picks between the two by measuring; the others are fixed. */
export type CanvasFitMode = "auto" | CanvasFit;

/** A flush whose copy held the main thread this long counts towards a snug canvas, in ms. */
export const COPY_HELD_MS = 1;
/** Flushes looked at together. */
export const COPY_HELD_WINDOW = 16;
/** How many of them have to have held the main thread. */
export const COPY_HELD_TO_FIT = 8;

export interface CanvasFitChooser {
  /** One flush's copy (not a trial's second one) held the main thread for `ms`. */
  copyTook(ms: number): void;
  /** How the shared canvas is sized now. */
  readonly fit: CanvasFit;
}

export function createCanvasFitChooser(mode: CanvasFitMode = "auto"): CanvasFitChooser {
  let fit: CanvasFit = mode === "snug" ? "snug" : "roomy";
  /** Flushes seen in the current window, and how many of them held the main thread. */
  let seen = 0;
  let held = 0;

  return {
    copyTook(ms) {
      if (mode !== "auto" || fit === "snug") return;
      seen += 1;
      if (ms >= COPY_HELD_MS) held += 1;
      if (held >= COPY_HELD_TO_FIT) {
        fit = "snug";
      } else if (seen >= COPY_HELD_WINDOW) {
        seen = 0;
        held = 0;
      }
    },
    get fit() {
      return fit;
    },
  };
}
