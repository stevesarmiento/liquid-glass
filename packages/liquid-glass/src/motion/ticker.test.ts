import { afterEach, describe, expect, it, vi } from "vitest";

import { createGlassTicker, glassTicker, type GlassFrameSource, type GlassTick } from "./ticker";

/** A frame source driven by hand. */
function manualSource() {
  const pending = new Map<number, (time: number) => void>();
  let nextId = 0;
  let requests = 0;
  let cancels = 0;
  const source: GlassFrameSource = {
    request(callback) {
      requests += 1;
      nextId += 1;
      pending.set(nextId, callback);
      return nextId;
    },
    cancel(id) {
      if (pending.delete(id)) cancels += 1;
    },
  };
  return {
    source,
    get requests() {
      return requests;
    },
    get cancels() {
      return cancels;
    },
    get pending() {
      return pending.size;
    },
    /** Delivers the pending frame(s) with the given timestamp. */
    frame(time: number) {
      const callbacks = Array.from(pending.values());
      pending.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

describe("createGlassTicker", () => {
  it("requests no frame until someone joins", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    expect(frames.requests).toBe(0);
    expect(ticker.running).toBe(false);
    expect(ticker.size).toBe(0);
  });

  it("runs a subscriber every frame until it leaves", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const times: number[] = [];
    const leave = ticker.add({ motion: (tick) => times.push(tick.time) });
    expect(ticker.running).toBe(true);
    expect(ticker.size).toBe(1);

    frames.frame(100);
    frames.frame(116);
    frames.frame(133);
    expect(times).toEqual([100, 116, 133]);

    leave();
    expect(ticker.running).toBe(false);
    expect(ticker.size).toBe(0);
    expect(frames.pending).toBe(0);
    frames.frame(150);
    expect(times).toHaveLength(3);
  });

  it("requests exactly one frame per frame, however many subscribers", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    let calls = 0;
    for (let i = 0; i < 25; i += 1) ticker.add({ motion: () => (calls += 1), draw: () => (calls += 1) });
    expect(frames.requests).toBe(1);
    for (let i = 1; i <= 10; i += 1) frames.frame(i * 16);
    expect(calls).toBe(25 * 2 * 10);
    // One request to start, one after each frame.
    expect(frames.requests).toBe(11);
  });

  it("runs every motion, then every read, then every draw", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const order: string[] = [];
    ticker.add({ draw: () => order.push("a:draw"), motion: () => order.push("a:motion") });
    ticker.add({ read: () => order.push("b:read"), draw: () => order.push("b:draw") });
    ticker.add({
      motion: () => order.push("c:motion"),
      read: () => order.push("c:read"),
      draw: () => order.push("c:draw"),
    });
    frames.frame(16);
    expect(order).toEqual([
      "a:motion",
      "c:motion",
      "b:read",
      "c:read",
      "a:draw",
      "b:draw",
      "c:draw",
    ]);
  });

  it("gives every pass of a frame the same tick", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const seen: GlassTick[] = [];
    ticker.add({
      motion: (tick) => seen.push(tick),
      read: (tick) => seen.push(tick),
      draw: (tick) => seen.push(tick),
    });
    frames.frame(42);
    expect(seen).toHaveLength(3);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toBe(seen[0]);
  });

  it("reports 16ms for the first frame, then the real gap", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const deltas: number[] = [];
    const leave = ticker.add({ motion: (tick) => deltas.push(tick.delta) });
    frames.frame(1000);
    frames.frame(1008.3);
    frames.frame(1041.7);
    expect(deltas[0]).toBe(16);
    expect(deltas[1]).toBeCloseTo(8.3, 9);
    expect(deltas[2]).toBeCloseTo(33.4, 9);

    // After an idle stretch the first frame is 16ms again, not the idle time.
    leave();
    ticker.add({ motion: (tick) => deltas.push(tick.delta) });
    frames.frame(60_000);
    expect(deltas[3]).toBe(16);
  });

  it("a subscriber that joins while the loop runs gets the real gap at once", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    ticker.add({});
    frames.frame(100);
    const deltas: number[] = [];
    ticker.add({ motion: (tick) => deltas.push(tick.delta) });
    frames.frame(117);
    expect(deltas).toEqual([17]);
    // Joining did not ask for a second frame: one to start, one after each frame.
    expect(frames.requests).toBe(3);
  });

  it("a subscriber that joins during a frame starts with the next one", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const order: string[] = [];
    let joined = false;
    ticker.add({
      motion: () => {
        order.push("first");
        if (joined) return;
        joined = true;
        ticker.add({ motion: () => order.push("late"), draw: () => order.push("late:draw") });
      },
    });
    frames.frame(16);
    expect(order).toEqual(["first"]);
    frames.frame(32);
    expect(order).toEqual(["first", "first", "late", "late:draw"]);
  });

  it("a subscriber removed during a frame is skipped for the rest of it", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const order: string[] = [];
    const leaveB: { current: () => void } = { current: () => undefined };
    ticker.add({ motion: () => leaveB.current() });
    leaveB.current = ticker.add({
      motion: () => order.push("b:motion"),
      draw: () => order.push("b:draw"),
    });
    frames.frame(16);
    expect(order).toEqual([]);
  });

  it("stops asking for frames when the last subscriber leaves from inside a frame", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    let runs = 0;
    const leave = ticker.add({
      draw: () => {
        runs += 1;
        if (runs === 3) leave();
      },
    });
    for (let i = 1; i <= 6; i += 1) frames.frame(i * 16);
    expect(runs).toBe(3);
    expect(frames.requests).toBe(3);
    expect(frames.pending).toBe(0);
    expect(ticker.running).toBe(false);
  });

  it("drops the frame it asked for when a subscriber joins and leaves within one frame", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const leave = ticker.add({
      motion: () => {
        // The last subscriber leaves; another joins (asking for a frame) and
        // leaves again before the frame is over.
        leave();
        const leaveInner = ticker.add({});
        leaveInner();
      },
    });
    frames.frame(16);
    expect(ticker.size).toBe(0);
    expect(ticker.running).toBe(false);
    expect(frames.pending).toBe(0);
  });

  it("keeps the frame a subscriber asked for when it joins mid-frame and stays", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const times: number[] = [];
    const leave = ticker.add({
      motion: () => {
        leave();
        ticker.add({ motion: (tick) => times.push(tick.time) });
      },
    });
    frames.frame(16);
    expect(ticker.size).toBe(1);
    expect(frames.pending).toBe(1);
    frames.frame(32);
    expect(times).toEqual([32]);
  });

  it("starts from 16ms again after the last subscriber left from inside a frame", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    ticker.once("draw", () => undefined);
    frames.frame(1000);
    expect(ticker.running).toBe(false);

    const deltas: number[] = [];
    ticker.add({ motion: (tick) => deltas.push(tick.delta) });
    frames.frame(9000);
    expect(deltas).toEqual([16]);
  });

  it("leaving twice is harmless and does not remove a later subscription", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    let calls = 0;
    const handlers = { motion: () => (calls += 1) };
    const leaveFirst = ticker.add(handlers);
    leaveFirst();
    // The same handlers object joins again: a separate subscription.
    const leaveSecond = ticker.add(handlers);
    leaveFirst();
    expect(ticker.size).toBe(1);
    frames.frame(16);
    expect(calls).toBe(1);
    leaveSecond();
    leaveSecond();
    expect(ticker.size).toBe(0);
  });

  it("the same handlers can be subscribed twice", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    let calls = 0;
    const handlers = { motion: () => (calls += 1) };
    const a = ticker.add(handlers);
    ticker.add(handlers);
    frames.frame(16);
    expect(calls).toBe(2);
    a();
    frames.frame(32);
    expect(calls).toBe(3);
  });

  it("reads the handlers live, so they can be swapped while subscribed", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const log: string[] = [];
    const handlers = { motion: () => log.push("one") as unknown };
    ticker.add(handlers);
    frames.frame(16);
    handlers.motion = () => log.push("two");
    frames.frame(32);
    expect(log).toEqual(["one", "two"]);
  });

  it("cancels the pending frame when the last subscriber leaves between frames", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const leaveA = ticker.add({});
    const leaveB = ticker.add({});
    leaveA();
    expect(frames.cancels).toBe(0);
    leaveB();
    expect(frames.cancels).toBe(1);
    expect(frames.pending).toBe(0);
  });

  it("a failing subscriber does not stop the others or the loop, and the error surfaces", () => {
    const frames = manualSource();
    const ticker = createGlassTicker(frames.source);
    const order: string[] = [];
    ticker.add({
      motion: () => {
        throw new Error("first");
      },
      draw: () => order.push("a:draw"),
    });
    ticker.add({
      motion: () => order.push("b:motion"),
      read: () => {
        throw new Error("second");
      },
      draw: () => order.push("b:draw"),
    });
    expect(() => frames.frame(16)).toThrow("first");
    expect(order).toEqual(["b:motion", "a:draw", "b:draw"]);
    expect(ticker.running).toBe(true);
    order.length = 0;
    expect(() => frames.frame(32)).toThrow("first");
    expect(order).toEqual(["b:motion", "a:draw", "b:draw"]);
  });

  describe("once", () => {
    it("runs in the given pass of the next frame only", () => {
      const frames = manualSource();
      const ticker = createGlassTicker(frames.source);
      const order: string[] = [];
      ticker.once("draw", () => order.push("draw"));
      ticker.once("read", () => order.push("read"));
      ticker.once("motion", (tick) => order.push(`motion@${tick.time}`));
      frames.frame(48);
      expect(order).toEqual(["motion@48", "read", "draw"]);
      expect(ticker.size).toBe(0);
      expect(ticker.running).toBe(false);
      frames.frame(64);
      expect(order).toHaveLength(3);
    });

    it("can be cancelled", () => {
      const frames = manualSource();
      const ticker = createGlassTicker(frames.source);
      const callback = vi.fn();
      const cancel = ticker.once("draw", callback);
      cancel();
      expect(frames.pending).toBe(0);
      frames.frame(16);
      expect(callback).not.toHaveBeenCalled();
    });

    it("may ask for another frame from inside its callback", () => {
      const frames = manualSource();
      const ticker = createGlassTicker(frames.source);
      const times: number[] = [];
      const again = (tick: GlassTick) => {
        times.push(tick.time);
        if (times.length < 3) ticker.once("draw", again);
      };
      ticker.once("draw", again);
      for (let i = 1; i <= 5; i += 1) frames.frame(i * 10);
      expect(times).toEqual([10, 20, 30]);
      expect(frames.requests).toBe(3);
    });

    it("still leaves the loop when its callback throws", () => {
      const frames = manualSource();
      const ticker = createGlassTicker(frames.source);
      ticker.once("draw", () => {
        throw new Error("boom");
      });
      expect(() => frames.frame(16)).toThrow("boom");
      expect(ticker.size).toBe(0);
      expect(ticker.running).toBe(false);
    });
  });

  describe("with the page's requestAnimationFrame", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const stubFrames = () => {
      const pending = new Map<number, FrameRequestCallback>();
      let id = 0;
      const request = vi.fn((callback: FrameRequestCallback) => {
        id += 1;
        pending.set(id, callback);
        return id;
      });
      const cancel = vi.fn((frameId: number) => {
        pending.delete(frameId);
      });
      vi.stubGlobal("requestAnimationFrame", request);
      vi.stubGlobal("cancelAnimationFrame", cancel);
      return {
        request,
        cancel,
        pending,
        frame(time: number) {
          const callbacks = Array.from(pending.values());
          pending.clear();
          for (const callback of callbacks) callback(time);
        },
      };
    };

    it("looks the function up when it needs a frame, and cancels through the page", () => {
      const ticker = createGlassTicker();
      const frames = stubFrames();
      const times: number[] = [];
      const leave = ticker.add({ motion: (tick) => times.push(tick.time) });
      expect(frames.request).toHaveBeenCalledTimes(1);
      frames.frame(20);
      frames.frame(40);
      expect(times).toEqual([20, 40]);
      leave();
      expect(frames.cancel).toHaveBeenCalledTimes(1);
      expect(frames.pending.size).toBe(0);
    });

    it("keeps subscribers but never runs where there are no frames (server render)", () => {
      vi.stubGlobal("requestAnimationFrame", undefined);
      const ticker = createGlassTicker();
      const callback = vi.fn();
      const leave = ticker.add({ motion: callback });
      expect(ticker.size).toBe(1);
      expect(ticker.running).toBe(false);
      leave();
      expect(ticker.size).toBe(0);
      expect(callback).not.toHaveBeenCalled();
    });

    it("asks again when the frame function was swapped under a pending frame", () => {
      const ticker = createGlassTicker();
      const first = stubFrames();
      const times: number[] = [];
      ticker.add({ motion: (tick) => times.push(tick.time) });
      expect(first.request).toHaveBeenCalledTimes(1);

      // The first function goes away with its pending frame (a test runner
      // restoring timers); the next subscriber must restart the loop.
      const second = stubFrames();
      ticker.add({});
      expect(second.request).toHaveBeenCalledTimes(1);
      // The stale frame's id is never handed to the new cancel function.
      expect(second.cancel).not.toHaveBeenCalled();
      second.frame(50);
      expect(times).toEqual([50]);

      // If the lost frame arrives after all, it is ignored.
      first.frame(60);
      expect(times).toEqual([50]);
      second.frame(70);
      expect(times).toEqual([50, 70]);
      expect(second.pending.size).toBe(1);
    });
  });
});

describe("glassTicker", () => {
  it("is one shared loop", () => {
    expect(glassTicker.size).toBe(0);
    expect(glassTicker.running).toBe(false);
    expect(typeof glassTicker.add).toBe("function");
    expect(typeof glassTicker.once).toBe("function");
  });
});
