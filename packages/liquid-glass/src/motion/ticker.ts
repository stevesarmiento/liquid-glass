/**
 * One frame loop for everything that animates glass. Each press tween,
 * deformation, grab and menu morph used to request its own animation frame,
 * and each did its layout reads and style writes whenever its callback
 * happened to run — so with several of them active the browser recomputed
 * layout several times a frame.
 *
 * Here they all join one loop that runs every frame in three passes:
 *
 * 1. `motion` — advance state (springs, tweens). No DOM.
 * 2. `read`   — measure the DOM (sizes, rects).
 * 3. `draw`   — write: styles, canvases.
 *
 * Every read of a frame happens before any write of that frame, so layout is
 * computed at most once. The loop requests frames only while someone is
 * subscribed.
 */

import { FIRST_FRAME_MS } from "./constants";

export interface GlassTick {
  /** The frame's timestamp, in ms (the `requestAnimationFrame` clock). */
  readonly time: number;
  /**
   * Milliseconds since the previous frame of the loop; 16 for the first
   * frame after it was idle.
   */
  readonly delta: number;
}

/** What a subscriber does in each pass of a frame. All passes are optional. */
export interface GlassTickHandlers {
  /** Advance state: springs, tweens. Must not touch the DOM. */
  motion?(tick: GlassTick): void;
  /** Measure the DOM. Must not write to it. */
  read?(tick: GlassTick): void;
  /** Write: styles, canvases. */
  draw?(tick: GlassTick): void;
}

export type GlassTickPhase = keyof GlassTickHandlers;

export interface GlassTicker {
  /**
   * Joins the loop: the handlers run every frame, starting with the next
   * one, until the returned function is called. Calling it twice is fine.
   */
  add(handlers: GlassTickHandlers): () => void;
  /**
   * Runs `callback` once, in the given pass of the next frame. Returns a
   * function that cancels it.
   */
  once(phase: GlassTickPhase, callback: (tick: GlassTick) => void): () => void;
  /** True while a frame is requested. */
  readonly running: boolean;
  /** Number of current subscribers. */
  readonly size: number;
}

/** Where frames come from; `requestAnimationFrame` unless a test passes its own. */
export interface GlassFrameSource {
  request(callback: (time: number) => void): number;
  cancel(id: number): void;
}

const PHASES: readonly GlassTickPhase[] = ["motion", "read", "draw"];

type FrameFunction = (callback: (time: number) => void) => number;

const globalRequest = (): FrameFunction | null => {
  const request = (globalThis as { requestAnimationFrame?: FrameFunction }).requestAnimationFrame;
  return typeof request === "function" ? request : null;
};

/**
 * Creates a frame loop. Without a `source` it uses the page's
 * `requestAnimationFrame`, looked up on every request; where there is none
 * (a server render) subscribers are kept but never called.
 */
export function createGlassTicker(source?: GlassFrameSource): GlassTicker {
  const subscribers = new Set<GlassTickHandlers>();
  let frameId: number | null = null;
  /** The `requestAnimationFrame` the pending frame was requested from. */
  let requestedFrom: FrameFunction | null = null;
  /** Counts requests, so a frame that arrives after it was replaced is ignored. */
  let generation = 0;
  let lastTime: number | null = null;

  /** True while the passes of a frame are running. */
  let inFrame = false;

  const cancelFrame = () => {
    if (frameId === null) return;
    if (source) {
      source.cancel(frameId);
    } else {
      const cancel = (globalThis as { cancelAnimationFrame?: (id: number) => void })
        .cancelAnimationFrame;
      if (typeof cancel === "function") cancel(frameId);
    }
    frameId = null;
    requestedFrom = null;
    generation += 1;
  };

  const requestFrame = () => {
    const request = source ? null : globalRequest();
    if (frameId !== null) {
      // A frame is already on its way — unless the page's frame function was
      // swapped since (test runners install and remove fake ones). Then that
      // frame will never arrive, and its id means nothing to the new
      // function: forget it and ask again.
      if (source || request === requestedFrom) return;
      frameId = null;
    }
    if (!source && !request) return;
    generation += 1;
    const mine = generation;
    const onFrame = (time: number) => {
      if (mine === generation) frame(time);
    };
    requestedFrom = request;
    frameId = source ? source.request(onFrame) : (request as FrameFunction)(onFrame);
  };

  const frame = (time: number) => {
    frameId = null;
    requestedFrom = null;
    const tick: GlassTick = {
      time,
      delta: lastTime === null ? FIRST_FRAME_MS : time - lastTime,
    };
    lastTime = time;

    // A subscriber that joins during a frame starts with the next one; one
    // that leaves is skipped for the rest of this one.
    const current = Array.from(subscribers);
    let failed = false;
    let failure: unknown;
    inFrame = true;
    for (const phase of PHASES) {
      for (const handlers of current) {
        const handler = handlers[phase];
        if (!handler || !subscribers.has(handlers)) continue;
        try {
          handler(tick);
        } catch (error) {
          // One subscriber failing must not stop the others, or the loop.
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    }
    inFrame = false;

    if (subscribers.size > 0) {
      requestFrame();
    } else {
      cancelFrame();
      lastTime = null;
    }
    if (failed) throw failure;
  };

  const add = (handlers: GlassTickHandlers) => {
    // Each call is its own subscription, even with the same handlers object.
    const subscription: GlassTickHandlers = {
      motion: handlers.motion ? (tick) => handlers.motion?.(tick) : undefined,
      read: handlers.read ? (tick) => handlers.read?.(tick) : undefined,
      draw: handlers.draw ? (tick) => handlers.draw?.(tick) : undefined,
    };
    subscribers.add(subscription);
    requestFrame();
    return () => {
      if (!subscribers.delete(subscription)) return;
      // Mid-frame the loop decides at the end of the frame whether to go on.
      if (subscribers.size === 0 && !inFrame) {
        cancelFrame();
        lastTime = null;
      }
    };
  };

  return {
    add,
    once(phase, callback) {
      const run = (tick: GlassTick) => {
        remove();
        callback(tick);
      };
      const remove = add(
        phase === "motion" ? { motion: run } : phase === "read" ? { read: run } : { draw: run },
      );
      return remove;
    },
    get running() {
      return frameId !== null;
    },
    get size() {
      return subscribers.size;
    },
  };
}

/** The loop every glass animation on the page shares. */
export const glassTicker: GlassTicker = createGlassTicker();
