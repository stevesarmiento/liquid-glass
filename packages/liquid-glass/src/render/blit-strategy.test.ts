import { describe, expect, it } from "vitest";

import {
  BLIT_MAX_TRIAL_GAP,
  BLIT_SLOW_MS,
  BLIT_SNAPSHOT_MIN_COUNT,
  BLIT_SNAPSHOT_WIN_RATIO,
  BLIT_TRIALS_TO_SWITCH,
  COPY_HELD_MS,
  COPY_HELD_TO_FIT,
  COPY_HELD_WINDOW,
  createBlitChooser,
  createCanvasFitChooser,
  type BlitChooser,
  type CanvasFitChooser,
} from "./blit-strategy";

const auto = () => createBlitChooser({ canSnapshot: true });

/** Runs trials the snapshot wins until it has switched. */
function winTrials(chooser: BlitChooser, count = BLIT_TRIALS_TO_SWITCH): void {
  chooser.directTook(4, BLIT_SLOW_MS);
  for (let i = 0; i < count; i += 1) {
    expect(chooser.plan(4)).toBe("trial");
    chooser.trialTook(8, 1);
  }
}

/** How many slow direct copies pass before the next trial is asked for. */
function slowCopiesUntilTrial(chooser: BlitChooser): number {
  for (let copies = 1; copies <= 1000; copies += 1) {
    chooser.directTook(4, 10);
    if (chooser.plan(4) === "trial") return copies;
  }
  return Infinity;
}

describe("createBlitChooser", () => {
  it("has the tuning this file's cases are written against", () => {
    expect({
      BLIT_SLOW_MS,
      BLIT_SNAPSHOT_WIN_RATIO,
      BLIT_TRIALS_TO_SWITCH,
      BLIT_SNAPSHOT_MIN_COUNT,
      BLIT_MAX_TRIAL_GAP,
    }).toEqual({
      BLIT_SLOW_MS: 2,
      BLIT_SNAPSHOT_WIN_RATIO: 0.75,
      BLIT_TRIALS_TO_SWITCH: 2,
      BLIT_SNAPSHOT_MIN_COUNT: 2,
      BLIT_MAX_TRIAL_GAP: 64,
    });
  });

  describe("where direct copies are quick (Chrome, Safari)", () => {
    it("copies directly and never tries anything else", () => {
      const chooser = auto();
      for (let frame = 0; frame < 500; frame += 1) {
        expect(chooser.plan(24)).toBe("direct");
        chooser.directTook(24, 0.02);
      }
      expect(chooser.strategy).toBe("direct");
    });

    it("a coarse timer's whole millisecond is not slow", () => {
      const chooser = auto();
      chooser.directTook(24, 1);
      chooser.directTook(24, 1.99);
      expect(chooser.plan(24)).toBe("direct");
    });

    it("one stall inside a copy costs one trial and changes nothing", () => {
      const chooser = auto();
      chooser.directTook(12, 9);
      expect(chooser.plan(12)).toBe("trial");
      // The trial's own direct copy is quick again.
      chooser.trialTook(0.02, 0.3);
      expect(chooser.plan(12)).toBe("direct");
      expect(chooser.strategy).toBe("direct");
    });

    it("a trial whose direct copy was quick is not a win, however quick the snapshot", () => {
      const chooser = auto();
      chooser.directTook(12, 9);
      for (let i = 0; i < 5; i += 1) {
        chooser.trialTook(1, 0.01);
        expect(chooser.strategy).toBe("direct");
        expect(chooser.plan(12)).toBe("direct");
        chooser.directTook(12, 9);
        expect(chooser.plan(12)).toBe("trial");
      }
    });

    it("nor is it a loss: the next slow copy asks again at once", () => {
      const chooser = auto();
      chooser.directTook(12, 9);
      chooser.trialTook(0.02, 0.3);
      expect(slowCopiesUntilTrial(chooser)).toBe(1);
    });

    it("a stall in a trial's direct copy too is still not enough: the next trial has to agree", () => {
      const chooser = auto();
      chooser.directTook(12, 9);
      chooser.trialTook(9, 0.3);
      expect(chooser.strategy).toBe("direct");
      expect(chooser.plan(12)).toBe("trial");
      chooser.trialTook(0.02, 0.3);
      expect(chooser.strategy).toBe("direct");
      expect(chooser.plan(12)).toBe("direct");

      // Starting over needs the full run of wins again.
      chooser.directTook(12, 9);
      chooser.trialTook(9, 0.3);
      expect(chooser.strategy).toBe("direct");
      chooser.trialTook(9, 0.3);
      expect(chooser.strategy).toBe("snapshot");
    });
  });

  describe("where direct copies are slow (Firefox)", () => {
    it("asks for a trial after the first slow copy of several rectangles", () => {
      const chooser = auto();
      expect(chooser.plan(12)).toBe("direct");
      chooser.directTook(12, 7.6);
      expect(chooser.plan(12)).toBe("trial");
      // Still what is used until the trials are won.
      expect(chooser.strategy).toBe("direct");
    });

    it("a copy that takes exactly the slow threshold counts as slow", () => {
      const chooser = auto();
      chooser.directTook(2, BLIT_SLOW_MS);
      expect(chooser.plan(2)).toBe("trial");
    });

    it("switches to the snapshot after it wins two trials in a row", () => {
      const chooser = auto();
      chooser.directTook(12, 7.6);
      chooser.trialTook(7.6, 1.2);
      expect(chooser.strategy).toBe("direct");
      expect(chooser.plan(12)).toBe("trial");
      chooser.trialTook(7.6, 1.2);
      expect(chooser.strategy).toBe("snapshot");
      expect(chooser.plan(12)).toBe("snapshot");
    });

    it("stays switched whatever is reported afterwards", () => {
      const chooser = auto();
      winTrials(chooser);
      chooser.directTook(12, 0.01);
      chooser.directTook(12, 50);
      expect(chooser.plan(12)).toBe("snapshot");
      expect(chooser.plan(BLIT_SNAPSHOT_MIN_COUNT)).toBe("snapshot");
      expect(chooser.strategy).toBe("snapshot");
    });

    it("still copies a single rectangle directly once switched", () => {
      const chooser = auto();
      winTrials(chooser);
      expect(chooser.plan(1)).toBe("direct");
    });

    it("a win is the snapshot taking at most three quarters of the direct copy's time", () => {
      const justWins = auto();
      justWins.directTook(4, 4);
      justWins.trialTook(4, 3);
      justWins.trialTook(4, 3);
      expect(justWins.strategy).toBe("snapshot");

      const justLoses = auto();
      justLoses.directTook(4, 4);
      justLoses.trialTook(4, 3.01);
      expect(justLoses.plan(4)).toBe("direct");
      expect(justLoses.strategy).toBe("direct");
    });

    it("a win followed by a loss starts the count again", () => {
      const chooser = auto();
      chooser.directTook(4, 8);
      chooser.trialTook(8, 1);
      chooser.trialTook(8, 7);
      expect(chooser.strategy).toBe("direct");
      // (One slow copy is let through after a loss.)
      expect(slowCopiesUntilTrial(chooser)).toBe(2);
      chooser.trialTook(8, 1);
      expect(chooser.strategy).toBe("direct");
      chooser.trialTook(8, 1);
      expect(chooser.strategy).toBe("snapshot");
    });
  });

  describe("single rectangles", () => {
    it("are never a reason for a trial, however slow", () => {
      const chooser = auto();
      for (let frame = 0; frame < 50; frame += 1) chooser.directTook(1, 40);
      expect(chooser.plan(1)).toBe("direct");
      expect(chooser.plan(12)).toBe("direct");
    });

    it("are not used for a trial that is due", () => {
      const chooser = auto();
      chooser.directTook(12, 8);
      expect(chooser.plan(1)).toBe("direct");
      // The trial waits for the next copy of several.
      chooser.directTook(1, 0.5);
      expect(chooser.plan(BLIT_SNAPSHOT_MIN_COUNT)).toBe("trial");
    });
  });

  describe("where both ways are slow", () => {
    it("tries less and less often, up to once in 64 slow copies", () => {
      const chooser = auto();
      const gaps: number[] = [];
      for (let trial = 0; trial < 9; trial += 1) {
        gaps.push(slowCopiesUntilTrial(chooser));
        chooser.trialTook(10, 9);
      }
      expect(gaps).toEqual([1, 2, 4, 8, 16, 32, 64, 64, 64]);
      expect(chooser.strategy).toBe("direct");
    });

    it("quick copies in between do not count towards the next trial", () => {
      const chooser = auto();
      chooser.directTook(4, 10);
      chooser.trialTook(10, 9);
      chooser.trialTook(10, 9);
      // Three slow copies are to pass first.
      for (let i = 0; i < 20; i += 1) chooser.directTook(4, 0.1);
      expect(chooser.plan(4)).toBe("direct");
      expect(slowCopiesUntilTrial(chooser)).toBe(4);
    });

    it("a win ends the backing off", () => {
      const chooser = auto();
      chooser.directTook(4, 10);
      for (let i = 0; i < 4; i += 1) {
        chooser.trialTook(10, 9);
        slowCopiesUntilTrial(chooser);
      }
      chooser.trialTook(10, 1);
      // The win asks for the next trial straight away...
      expect(chooser.plan(4)).toBe("trial");
      chooser.trialTook(10, 9);
      // ...and a loss after it backs off from the start again.
      expect(slowCopiesUntilTrial(chooser)).toBe(2);
    });
  });

  describe("a canvas that cannot be snapshotted", () => {
    it("is always copied directly, whatever is measured or asked for", () => {
      for (const mode of ["auto", "snapshot", "direct"] as const) {
        const chooser = createBlitChooser({ canSnapshot: false, mode });
        chooser.directTook(12, 50);
        expect(chooser.plan(12)).toBe("direct");
        expect(chooser.strategy).toBe("direct");
      }
    });

    it("a snapshot that fails ends trials and the snapshot for good", () => {
      const trialling = auto();
      trialling.directTook(12, 8);
      trialling.snapshotFailed();
      expect(trialling.plan(12)).toBe("direct");
      trialling.directTook(12, 8);
      expect(trialling.plan(12)).toBe("direct");

      const switched = auto();
      winTrials(switched);
      switched.snapshotFailed();
      expect(switched.plan(12)).toBe("direct");
      expect(switched.strategy).toBe("direct");

      const fixed = createBlitChooser({ canSnapshot: true, mode: "snapshot" });
      fixed.snapshotFailed();
      expect(fixed.plan(12)).toBe("direct");
      expect(fixed.strategy).toBe("direct");
    });
  });

  describe("fixed modes", () => {
    it('"direct" never tries the snapshot', () => {
      const chooser = createBlitChooser({ canSnapshot: true, mode: "direct" });
      for (let frame = 0; frame < 20; frame += 1) {
        chooser.directTook(12, 50);
        expect(chooser.plan(12)).toBe("direct");
      }
      expect(chooser.strategy).toBe("direct");
    });

    it('"snapshot" uses it from the first copy, for a single rectangle too', () => {
      const chooser = createBlitChooser({ canSnapshot: true, mode: "snapshot" });
      expect(chooser.strategy).toBe("snapshot");
      expect(chooser.plan(1)).toBe("snapshot");
      expect(chooser.plan(12)).toBe("snapshot");
      chooser.directTook(12, 50);
      expect(chooser.plan(12)).toBe("snapshot");
    });

    it('"auto" is the default', () => {
      const chooser = createBlitChooser({ canSnapshot: true });
      expect(chooser.strategy).toBe("direct");
      winTrials(chooser);
      expect(chooser.strategy).toBe("snapshot");
    });
  });
});

/** Reports `times`, in order, as the copies of as many flushes. */
function report(chooser: CanvasFitChooser, times: number[]): void {
  for (const ms of times) chooser.copyTook(ms);
}

const repeat = (ms: number, count: number): number[] => Array<number>(count).fill(ms);

describe("createCanvasFitChooser", () => {
  it("has the tuning this file's cases are written against", () => {
    expect(COPY_HELD_MS).toBe(1);
    expect(COPY_HELD_WINDOW).toBe(16);
    expect(COPY_HELD_TO_FIT).toBe(8);
  });

  it("starts roomy", () => {
    expect(createCanvasFitChooser().fit).toBe("roomy");
  });

  describe("where copies do not hold the main thread (Chrome, Safari)", () => {
    it("stays roomy however many flushes go by", () => {
      const chooser = createCanvasFitChooser();
      report(chooser, repeat(0.01, 5000));
      expect(chooser.fit).toBe("roomy");
    });

    it("a coarse timer reading a whole millisecond now and then changes nothing", () => {
      const chooser = createCanvasFitChooser();
      // One flush in eight reads 1 ms: far more often than a 0.01 ms copy would.
      for (let i = 0; i < 4000; i += 1) chooser.copyTook(i % 8 === 0 ? 1 : 0);
      expect(chooser.fit).toBe("roomy");
    });

    it("one long pause inside a copy decides nothing", () => {
      const chooser = createCanvasFitChooser();
      report(chooser, [...repeat(0.01, 5), 500, ...repeat(0.01, 200)]);
      expect(chooser.fit).toBe("roomy");
    });

    it("seven held flushes in every sixteen are still not enough", () => {
      const chooser = createCanvasFitChooser();
      for (let window = 0; window < 50; window += 1) {
        report(chooser, [
          ...repeat(3, COPY_HELD_TO_FIT - 1),
          ...repeat(0, COPY_HELD_WINDOW - COPY_HELD_TO_FIT + 1),
        ]);
        expect(chooser.fit).toBe("roomy");
      }
    });
  });

  describe("where copies hold the main thread (Firefox)", () => {
    it("goes snug with the eighth held flush", () => {
      const chooser = createCanvasFitChooser();
      report(chooser, repeat(2, COPY_HELD_TO_FIT - 1));
      expect(chooser.fit).toBe("roomy");
      chooser.copyTook(2);
      expect(chooser.fit).toBe("snug");
    });

    it("the eight need not be in a row, only within the same sixteen", () => {
      const chooser = createCanvasFitChooser();
      // Quick, held, quick, held...: the eighth held one is the sixteenth flush.
      for (let i = 0; i < COPY_HELD_WINDOW - 1; i += 1) chooser.copyTook(i % 2 === 0 ? 0 : 1);
      expect(chooser.fit).toBe("roomy");
      chooser.copyTook(1);
      expect(chooser.fit).toBe("snug");
    });

    it("a copy of exactly one millisecond counts, anything under it does not", () => {
      const under = createCanvasFitChooser();
      report(under, repeat(COPY_HELD_MS - 0.001, 400));
      expect(under.fit).toBe("roomy");

      const exactly = createCanvasFitChooser();
      report(exactly, repeat(COPY_HELD_MS, COPY_HELD_TO_FIT));
      expect(exactly.fit).toBe("snug");
    });

    it("each sixteen flushes are counted on their own", () => {
      const chooser = createCanvasFitChooser();
      // Seven held at the end of one window and seven at the start of the next.
      report(chooser, [
        ...repeat(0, COPY_HELD_WINDOW - COPY_HELD_TO_FIT + 1),
        ...repeat(2, COPY_HELD_TO_FIT - 1),
        ...repeat(2, COPY_HELD_TO_FIT - 1),
      ]);
      expect(chooser.fit).toBe("roomy");
      // The eighth of the second window settles it.
      chooser.copyTook(2);
      expect(chooser.fit).toBe("snug");
    });

    it("stays snug whatever is reported afterwards", () => {
      const chooser = createCanvasFitChooser();
      report(chooser, repeat(2, COPY_HELD_TO_FIT));
      report(chooser, repeat(0, 5000));
      expect(chooser.fit).toBe("snug");
    });
  });

  describe("fixed modes", () => {
    it('"snug" is snug from the start', () => {
      const chooser = createCanvasFitChooser("snug");
      expect(chooser.fit).toBe("snug");
      report(chooser, repeat(0, 100));
      expect(chooser.fit).toBe("snug");
    });

    it('"roomy" stays roomy however long the copies hold the main thread', () => {
      const chooser = createCanvasFitChooser("roomy");
      report(chooser, repeat(30, 1000));
      expect(chooser.fit).toBe("roomy");
    });

    it('"auto" is the default', () => {
      const byDefault = createCanvasFitChooser();
      const auto = createCanvasFitChooser("auto");
      for (const chooser of [byDefault, auto]) {
        report(chooser, repeat(2, COPY_HELD_TO_FIT));
        expect(chooser.fit).toBe("snug");
      }
    });
  });
});
