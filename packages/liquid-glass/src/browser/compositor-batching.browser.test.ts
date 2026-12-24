import { afterEach, describe, expect, it, vi } from "vitest";

import { SHRINK_AFTER_FLUSHES } from "../render/atlas-pack";
import {
  createGlassCompositor,
  setGlassGpuTimingEnabled,
  type GlassCompositor,
} from "../render/compositor";
import { GLASS_PROGRAM_KINDS } from "../render/webgl/shaders";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { makeRectInput, makeScene, makeSolidScene, pixelGuardFixtures } from "./fixtures";
import { diffPixels, pixelAt, readCanvas, type PixelGrid } from "./pixels";
import { renderReference } from "./reference";

/**
 * Real-GPU tests for the batched compositor: many instances drawn into one
 * shared canvas in one flush must each come out exactly as if drawn alone.
 * The reference is the standalone renderer, as in the pixel guard.
 */

type SharedCanvasKind = "offscreen" | "dom";

function makeSharedCanvas(kind: SharedCanvasKind): HTMLCanvasElement | OffscreenCanvas {
  return kind === "offscreen" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
}

const KINDS: SharedCanvasKind[] = ["offscreen", "dom"];

let compositor: GlassCompositor | null = null;

async function create(
  kind: SharedCanvasKind,
  canvas = makeSharedCanvas(kind),
  options: { maxBlurredSceneBytes?: number } = {},
): Promise<GlassCompositor> {
  // These tests are about batching, not startup (startup.browser.test.ts):
  // begin with the shader programs built, the merged one included (by
  // default it is built when a merged shape first needs it).
  compositor = createGlassCompositor({ canvas, glassPrograms: GLASS_PROGRAM_KINDS, ...options });
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  expect(await compositor.whenReady()).toBe(true);
  return compositor;
}

afterEach(() => {
  compositor?.destroy();
  compositor = null;
  setGlassGpuTimingEnabled(false);
  vi.restoreAllMocks();
});

/** Bit-identical: where a draw sits in the shared canvas must not change a single pixel. */
function expectSamePixels(expected: PixelGrid, actual: PixelGrid, label: string): void {
  const diff = diffPixels(expected, actual, 0);
  expect(diff.sameSize, `${label}: size`).toBe(true);
  expect(
    diff.firstBad,
    `${label}: first differing pixel (maxDelta ${diff.maxDelta}, ${diff.overTolerance} pixels)`,
  ).toBeNull();
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

for (const kind of KINDS) {
  describe(`batched compositor — ${kind} shared canvas`, () => {
    it("draws the whole pixel-guard matrix in ONE flush, every instance exact", async () => {
      const shared = await create(kind);
      const fixtures = pixelGuardFixtures().map(([label, build]) => ({ label, input: build() }));
      const references = fixtures.map(({ input }) => renderReference(input));
      const targets = fixtures.map(() => document.createElement("canvas"));
      resetGlassPerfCounters();

      fixtures.forEach(({ input }, index) => {
        expect(shared.register({ canvas: targets[index] }).update(input)).toBe(true);
      });
      await Promise.resolve();

      fixtures.forEach(({ label }, index) => {
        expectSamePixels(references[index], readCanvas(targets[index]), label);
      });
      expect(getGlassPerfSnapshot().compositor).toEqual({
        flushes: 1,
        instances: fixtures.length,
      });
    });

    it("is independent of the order instances are queued in", async () => {
      const shared = await create(kind);
      const fixtures = pixelGuardFixtures()
        .map(([label, build]) => ({ label, input: build() }))
        .reverse();
      const references = fixtures.map(({ input }) => renderReference(input));
      const targets = fixtures.map(() => document.createElement("canvas"));
      const instances = targets.map((canvas) => shared.register({ canvas }));

      // Queue odd indices first, then even: a different packing order.
      const order = [
        ...fixtures.map((_, index) => index).filter((index) => index % 2 === 1),
        ...fixtures.map((_, index) => index).filter((index) => index % 2 === 0),
      ];
      for (const index of order) instances[index].update(fixtures[index].input);
      shared.flush();

      fixtures.forEach(({ label }, index) => {
        expectSamePixels(references[index], readCanvas(targets[index]), label);
      });
    });

    it("stays exact over repeated flushes that reuse the shared canvas", async () => {
      const shared = await create(kind);
      const fixtures = pixelGuardFixtures().map(([label, build]) => ({ label, input: build() }));
      const references = fixtures.map(({ input }) => renderReference(input));
      const targets = fixtures.map(() => document.createElement("canvas"));
      const instances = targets.map((canvas) => shared.register({ canvas }));

      for (let round = 0; round < 4; round += 1) {
        // A different subset each round, so rectangles land on stale pixels
        // left by other instances in earlier rounds.
        fixtures.forEach(({ input }, index) => {
          if ((index + round) % (round + 1) === 0) instances[index].update(input);
        });
        await Promise.resolve();
      }
      instances.forEach((instance, index) => instance.update(fixtures[index].input));
      await Promise.resolve();

      fixtures.forEach(({ label }, index) => {
        expectSamePixels(references[index], readCanvas(targets[index]), label);
      });
    });

    it("sends each instance's own scene to its own canvas (24 distinct colours)", async () => {
      const shared = await create(kind);
      const targets: HTMLCanvasElement[] = [];
      const colours: Array<[number, number, number]> = [];
      for (let index = 0; index < 24; index += 1) {
        const colour: [number, number, number] = [
          (index * 53 + 20) % 256,
          (index * 97 + 60) % 256,
          (index * 151 + 100) % 256,
        ];
        colours.push(colour);
        // Mixed sizes so the layout uses several shelves.
        const width = 40 + (index % 5) * 22;
        const height = 24 + (index % 3) * 18;
        const input = makeRectInput({
          lens: { width, height, radius: 12, mapSize: 64 },
          sceneWidth: width + 40,
          sceneHeight: height + 40,
          pixelRatio: 2,
          scene: makeSolidScene((width + 40) * 2, (height + 40) * 2, `rgb(${colour.join(",")})`),
        });
        const canvas = document.createElement("canvas");
        targets.push(canvas);
        shared.register({ canvas }).update(input);
      }
      await Promise.resolve();

      targets.forEach((canvas, index) => {
        const pixels = readCanvas(canvas);
        const centre = pixelAt(pixels, Math.floor(pixels.width / 2), Math.floor(pixels.height / 2));
        for (let channel = 0; channel < 3; channel += 1) {
          expect(
            Math.abs(centre[channel] - colours[index][channel]),
            `instance ${index} channel ${channel}: got ${centre} want ${colours[index]}`,
          ).toBeLessThanOrEqual(2);
        }
        expect(centre[3]).toBe(255);
      });
    });

    it("replaces a canvas's old pixels, including where the new frame is transparent", async () => {
      const shared = await create(kind);
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });

      // Opaque edge to edge (square corners)...
      instance.update(makeRectInput({ lens: { radius: 0 } }));
      await Promise.resolve();
      expect(pixelAt(readCanvas(target), 0, 0)[3]).toBe(255);

      // ...then a pill of the same size, whose corners are empty.
      const pill = makeRectInput();
      instance.update(pill);
      await Promise.resolve();
      const actual = readCanvas(target);
      expect(pixelAt(actual, 0, 0)[3]).toBe(0);
      expect(pixelAt(actual, actual.width - 1, actual.height - 1)[3]).toBe(0);
      expectSamePixels(renderReference(pill), actual, "pill over an opaque frame");
    });

    it("still replaces old pixels after the canvas's owner reset its 2D context", async () => {
      const shared = await create(kind);
      const input = makeRectInput({ pixelRatio: 2 });
      const reference = renderReference(input);
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      instance.update(input);
      await Promise.resolve();

      // Assigning a canvas dimension, even to the same value, clears it and
      // puts its context back to "source-over".
      target.width = target.width;
      instance.update(input);
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "frame after the reset");
      // The frame after that lands on a canvas that already holds a frame:
      // drawn over it instead of replacing it, translucent edges would double.
      instance.update(input);
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "second frame after the reset");

      // The owner changing the mode by hand is undone the same way.
      target.getContext("2d")!.globalCompositeOperation = "lighter";
      instance.update(input);
      await Promise.resolve();
      expectSamePixels(reference, readCanvas(target), "after a foreign composite mode");
    });

    it("leaves instances that were not updated untouched", async () => {
      const shared = await create(kind);
      const inputA = makeRectInput({ pixelRatio: 2, seed: 1 });
      const inputB = makeRectInput({ pixelRatio: 2, seed: 2 });
      const inputB2 = makeRectInput({ pixelRatio: 2, seed: 5, lens: { blur: 6 } });
      const targetA = document.createElement("canvas");
      const targetB = document.createElement("canvas");
      shared.register({ canvas: targetA }).update(inputA);
      const instanceB = shared.register({ canvas: targetB });
      instanceB.update(inputB);
      await Promise.resolve();

      instanceB.update(inputB2);
      await Promise.resolve();
      expectSamePixels(renderReference(inputA), readCanvas(targetA), "A (not updated)");
      expectSamePixels(renderReference(inputB2), readCanvas(targetB), "B (updated)");
    });

    it("draws the last input when one instance is updated several times in a task", async () => {
      const shared = await create(kind);
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      const last = makeRectInput({ pixelRatio: 2, seed: 9, lens: { width: 120, height: 48, radius: 24 } });
      instance.update(makeRectInput({ seed: 1 }));
      instance.update(makeRectInput({ pixelRatio: 3, seed: 2 }));
      instance.update(last);
      resetGlassPerfCounters();
      await Promise.resolve();

      expectSamePixels(renderReference(last), readCanvas(target), "last input");
      expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 1 });
    });

    it("draws inside a requestAnimationFrame callback before that frame ends", async () => {
      const shared = await create(kind);
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      const input = makeRectInput({ pixelRatio: 2 });

      const pixels = await new Promise<PixelGrid>((resolve) => {
        requestAnimationFrame(() => {
          instance.update(input);
          // The microtask runs as soon as this callback returns: still the
          // same frame, before the browser paints.
          queueMicrotask(() => resolve(readCanvas(target)));
        });
      });
      expectSamePixels(renderReference(input), pixels, "rAF frame");
    });

    it("splits a batch too big for one canvas and still gets every instance exact", async () => {
      const shared = await create(kind);
      // Three 2100px squares: no two fit side by side or stacked in 4096px.
      const inputs = [0, 1, 2].map((seed) =>
        makeRectInput({
          lens: { width: 2100, height: 2100, radius: 300, mapSize: 64 },
          sceneWidth: 2100,
          sceneHeight: 2100,
          seed,
        }),
      );
      const small = makeRectInput({ pixelRatio: 2, seed: 4 });
      const targets = [...inputs, small].map(() => document.createElement("canvas"));
      [...inputs, small].forEach((input, index) => {
        expect(shared.register({ canvas: targets[index] }).update(input)).toBe(true);
      });
      await Promise.resolve();

      [...inputs, small].forEach((input, index) => {
        expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
      });
    }, 60_000);

    it("stays exact after the shared canvas shrinks back from a large batch", async () => {
      const shared = await create(kind);
      const big = makeRectInput({
        lens: { width: 600, height: 300, radius: 60, mapSize: 128 },
        sceneWidth: 640,
        sceneHeight: 340,
      });
      const pill = makeRectInput({ pixelRatio: 2, seed: 3 });
      const bigTarget = document.createElement("canvas");
      const pillTarget = document.createElement("canvas");
      shared.register({ canvas: bigTarget }).update(big);
      const pillInstance = shared.register({ canvas: pillTarget });
      pillInstance.update(pill);
      shared.flush();

      // Long enough for the canvas to give the memory back.
      for (let flush = 0; flush < SHRINK_AFTER_FLUSHES + 2; flush += 1) {
        pillInstance.update({ ...pill, sceneKey: `f${flush}` });
        shared.flush();
      }
      expectSamePixels(renderReference(pill), readCanvas(pillTarget), "pill after shrink");
      // The big instance was not redrawn, so it still shows its frame.
      expectSamePixels(renderReference(big), readCanvas(bigTarget), "big, untouched");
    });

    it("keeps pixels through a real context loss and redraws on restore", async () => {
      const canvas = makeSharedCanvas(kind);
      const shared = await create(kind, canvas);
      const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
      const loseContext = gl.getExtension("WEBGL_lose_context");
      expect(loseContext).not.toBeNull();

      const first = makeRectInput({ pixelRatio: 2, seed: 1 });
      const second = makeRectInput({ pixelRatio: 2, seed: 6, lens: { blur: 4 } });
      const target = document.createElement("canvas");
      const onFallback = vi.fn();
      const instance = shared.register({ canvas: target, onFallback });
      instance.update(first);
      await Promise.resolve();
      const before = readCanvas(target);
      expectSamePixels(renderReference(first), before, "before loss");

      const lost = new Promise<void>((resolve) =>
        canvas.addEventListener("webglcontextlost", () => resolve(), { once: true }),
      );
      loseContext!.loseContext();
      // Lost, but the event has not been delivered yet: the compositor has to
      // notice by itself and must not blank the canvas.
      expect(instance.update(second)).toBe(false);
      await lost;
      // The browser only allows a restore once the lost event has been fully
      // dispatched, so let that task finish.
      await nextTask();
      expectSamePixels(before, readCanvas(target), "during loss");
      expect(shared.isAvailable()).toBe(true);
      expect(instance.invalidate()).toBe(false);

      const restored = new Promise<void>((resolve) =>
        canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true }),
      );
      loseContext!.restoreContext();
      await restored;
      // The restored context builds its programs again, in the background
      // where the browser can; the redraw follows that.
      expect(await shared.whenReady()).toBe(true);
      // The newest input (rejected while lost) is what gets redrawn.
      expectSamePixels(renderReference(second), readCanvas(target), "after restore");
      expect(onFallback).not.toHaveBeenCalled();

      // And it keeps working normally afterwards.
      instance.update(first);
      await Promise.resolve();
      expectSamePixels(renderReference(first), readCanvas(target), "next frame");
    });

    it("redraws from each instance's cached blurred scene, exactly, in any order", async () => {
      const shared = await create(kind);
      const fixtures = pixelGuardFixtures().map(([label, build], index) => ({
        label,
        input: { ...build(), sceneKey: `scene-${index}` },
      }));
      const references = fixtures.map(({ input }) => renderReference(input));
      const targets = fixtures.map(() => document.createElement("canvas"));
      const instances = targets.map((canvas) => shared.register({ canvas }));
      instances.forEach((instance, index) => instance.update(fixtures[index].input));
      await Promise.resolve();
      resetGlassPerfCounters();

      const rounds = 3;
      for (let round = 0; round < rounds; round += 1) {
        // Wipe the visible canvases so the pixels checked below can only
        // come from this round's draw.
        for (const canvas of targets) canvas.width = canvas.width;
        const order = fixtures.map((_, index) => index);
        if (round % 2 === 1) order.reverse();
        else order.sort((a, b) => ((a * 7 + round) % fixtures.length) - ((b * 7 + round) % fixtures.length));
        for (const index of order) instances[index].update(fixtures[index].input);
        await Promise.resolve();
        fixtures.forEach(({ label }, index) => {
          expectSamePixels(references[index], readCanvas(targets[index]), `round ${round}: ${label}`);
        });
      }
      // Nothing was uploaded or blurred again.
      expect(getGlassPerfSnapshot().blur).toEqual({
        cacheHits: fixtures.length * rounds,
        cacheMisses: 0,
      });
    });

    it("reuses a cached blurred scene under changed optics", async () => {
      const shared = await create(kind);
      const scene = makeScene(480, 240, 3);
      const base = makeRectInput({ pixelRatio: 2, scene, sceneKey: "same-backdrop", lens: { blur: 3 } });
      // Same backdrop and blur; different refraction, chroma and position.
      const variants = [
        makeRectInput({ pixelRatio: 2, scene, sceneKey: "same-backdrop", lens: { blur: 3, scaleX: 60, scaleY: 60 } }),
        makeRectInput({ pixelRatio: 2, scene, sceneKey: "same-backdrop", lens: { blur: 3, chroma: 2 } }),
        makeRectInput({ pixelRatio: 2, scene, sceneKey: "same-backdrop", lens: { blur: 3 }, lensX: 12, lensY: 40 }),
      ];
      // A different blur on the same backdrop must NOT be a hit.
      const blurrier = makeRectInput({ pixelRatio: 2, scene, sceneKey: "same-backdrop", lens: { blur: 9 } });
      // References first: the reference renderer counts its own blurs.
      const references = variants.map((variant) => renderReference(variant));
      const blurrierReference = renderReference(blurrier);

      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      instance.update(base);
      await Promise.resolve();
      resetGlassPerfCounters();

      for (const [index, variant] of variants.entries()) {
        instance.update(variant);
        await Promise.resolve();
        expectSamePixels(references[index], readCanvas(target), `variant ${index}`);
      }
      expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: variants.length, cacheMisses: 0 });

      instance.update(blurrier);
      await Promise.resolve();
      expectSamePixels(blurrierReference, readCanvas(target), "blurrier");
      expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: variants.length, cacheMisses: 1 });
    });

    it("never shows one instance another's cached scene, even with equal scene keys", async () => {
      const shared = await create(kind);
      const colours = ["rgb(220, 40, 40)", "rgb(40, 200, 60)", "rgb(50, 70, 230)"];
      const expected: Array<[number, number, number]> = [
        [220, 40, 40],
        [40, 200, 60],
        [50, 70, 230],
      ];
      const inputs = colours.map((colour) =>
        makeRectInput({
          pixelRatio: 2,
          sceneKey: "shared-key",
          scene: makeSolidScene(480, 240, colour),
          lens: { chroma: 0 },
        }),
      );
      const targets = inputs.map(() => document.createElement("canvas"));
      const instances = targets.map((canvas) => shared.register({ canvas }));
      for (let round = 0; round < 3; round += 1) {
        for (const canvas of targets) canvas.width = canvas.width;
        instances.forEach((instance, index) => instance.update(inputs[index]));
        await Promise.resolve();
        targets.forEach((canvas, index) => {
          const pixels = readCanvas(canvas);
          const centre = pixelAt(pixels, Math.floor(pixels.width / 2), Math.floor(pixels.height / 2));
          for (let channel = 0; channel < 3; channel += 1) {
            expect(
              Math.abs(centre[channel] - expected[index][channel]),
              `round ${round} instance ${index}: got ${centre}`,
            ).toBeLessThanOrEqual(2);
          }
        });
      }
    });

    it("stays exact when the memory budget forces scenes to be released and rebuilt", async () => {
      // Room for roughly two of the fixtures' scenes at a time.
      const shared = await create(kind, makeSharedCanvas(kind), { maxBlurredSceneBytes: 480 * 240 * 4 * 2 });
      const fixtures = pixelGuardFixtures().map(([label, build], index) => ({
        label,
        input: { ...build(), sceneKey: `scene-${index}` },
      }));
      const references = fixtures.map(({ input }) => renderReference(input));
      const targets = fixtures.map(() => document.createElement("canvas"));
      const instances = targets.map((canvas) => shared.register({ canvas }));
      resetGlassPerfCounters();

      for (let round = 0; round < 3; round += 1) {
        for (const canvas of targets) canvas.width = canvas.width;
        instances.forEach((instance, index) => instance.update(fixtures[index].input));
        await Promise.resolve();
        fixtures.forEach(({ label }, index) => {
          expectSamePixels(references[index], readCanvas(targets[index]), `round ${round}: ${label}`);
        });
      }
      // The budget really was too small for everyone: scenes were rebuilt.
      expect(getGlassPerfSnapshot().blur.cacheMisses).toBeGreaterThan(fixtures.length);

      // A pair that fits the budget settles into cache hits.
      resetGlassPerfCounters();
      for (let round = 0; round < 3; round += 1) {
        instances[0].update(fixtures[0].input);
        instances[1].update(fixtures[1].input);
        await Promise.resolve();
      }
      expect(getGlassPerfSnapshot().blur.cacheHits).toBeGreaterThanOrEqual(4);
      expectSamePixels(references[0], readCanvas(targets[0]), fixtures[0].label);
      expectSamePixels(references[1], readCanvas(targets[1]), fixtures[1].label);
    });

    it("an instance registered after another was destroyed starts with a clean scene", async () => {
      const shared = await create(kind);
      const first = makeRectInput({ pixelRatio: 2, seed: 2, sceneKey: "k" });
      const firstTarget = document.createElement("canvas");
      const firstInstance = shared.register({ canvas: firstTarget });
      firstInstance.update(first);
      await Promise.resolve();
      expectSamePixels(renderReference(first), readCanvas(firstTarget), "first");
      firstInstance.destroy();

      // Same key, same size, different picture.
      const second = makeRectInput({ pixelRatio: 2, seed: 9, sceneKey: "k" });
      const secondTarget = document.createElement("canvas");
      shared.register({ canvas: secondTarget }).update(second);
      await Promise.resolve();
      expectSamePixels(renderReference(second), readCanvas(secondTarget), "second");
      // The destroyed instance's canvas keeps what it last showed.
      expectSamePixels(renderReference(first), readCanvas(firstTarget), "first, after destroy");
    });

    it("rebuilds cached scenes after a real context loss instead of trusting their keys", async () => {
      const canvas = makeSharedCanvas(kind);
      const shared = await create(kind, canvas);
      const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
      const loseContext = gl.getExtension("WEBGL_lose_context");
      expect(loseContext).not.toBeNull();

      const inputs = [
        makeRectInput({ pixelRatio: 2, seed: 1, sceneKey: "a", lens: { blur: 4 } }),
        makeRectInput({ pixelRatio: 2, seed: 5, sceneKey: "b" }),
        makeRectInput({ seed: 8, sceneKey: "c", lens: { blur: 0 } }),
      ];
      const references = inputs.map((input) => renderReference(input));
      const targets = inputs.map(() => document.createElement("canvas"));
      const instances = targets.map((target) => shared.register({ canvas: target }));
      instances.forEach((instance, index) => instance.update(inputs[index]));
      await Promise.resolve();

      const lost = new Promise<void>((resolve) =>
        canvas.addEventListener("webglcontextlost", () => resolve(), { once: true }),
      );
      loseContext!.loseContext();
      await lost;
      await nextTask();
      const restored = new Promise<void>((resolve) =>
        canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true }),
      );
      // Wipe the canvases: what they show next must come from the redraw.
      for (const target of targets) target.width = target.width;
      resetGlassPerfCounters();
      loseContext!.restoreContext();
      await restored;
      // The restored context builds its programs again, in the background
      // where the browser can; the redraw follows that.
      expect(await shared.whenReady()).toBe(true);

      inputs.forEach((_, index) => {
        expectSamePixels(references[index], readCanvas(targets[index]), `restored ${index}`);
      });
      // Same keys as before the loss, but every scene was blurred again.
      expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: inputs.length });

      // And the rebuilt scenes are cached again.
      instances.forEach((instance, index) => instance.update(inputs[index]));
      await Promise.resolve();
      expect(getGlassPerfSnapshot().blur.cacheHits).toBe(inputs.length);
      inputs.forEach((_, index) => {
        expectSamePixels(references[index], readCanvas(targets[index]), `after restore ${index}`);
      });
    });

    it("reports GPU time when timer queries are available", async () => {
      const shared = await create(kind);
      const target = document.createElement("canvas");
      const instance = shared.register({ canvas: target });
      const input = makeRectInput({ pixelRatio: 2 });
      resetGlassPerfCounters();
      setGlassGpuTimingEnabled(true);

      for (let frame = 0; frame < 30; frame += 1) {
        instance.update({ ...input, sceneKey: `f${frame}` });
        await nextTask();
      }
      const { gpu, compositor: counts } = getGlassPerfSnapshot();
      expect(counts.flushes).toBe(30);
      expect(gpu.supported).not.toBeNull();
      if (gpu.supported) {
        expect(gpu.samples).toBeGreaterThan(0);
        expect(gpu.ms).toBeGreaterThan(0);
        // A 192x112 pill is nowhere near a frame's worth of GPU time.
        expect(gpu.ms / gpu.samples).toBeLessThan(50);
      }
      // Timing never changes the pixels.
      expectSamePixels(renderReference(input), readCanvas(target), "timed frame");
    });
  });
}

describe("batched compositor — default shared canvas", () => {
  it("matches the DOM-canvas path pixel for pixel", async () => {
    const fixtures = pixelGuardFixtures().map(([label, build]) => ({ label, input: build() }));
    const render = async (shared: GlassCompositor): Promise<PixelGrid[]> => {
      const targets = fixtures.map(() => document.createElement("canvas"));
      await shared.whenReady();
      fixtures.forEach(({ input }, index) => shared.register({ canvas: targets[index] }).update(input));
      await Promise.resolve();
      const grids = targets.map((canvas) => readCanvas(canvas));
      shared.destroy();
      return grids;
    };
    const glassPrograms = GLASS_PROGRAM_KINDS;
    const offscreen = await render(createGlassCompositor({ glassPrograms })!);
    const dom = await render(createGlassCompositor({ canvas: document.createElement("canvas"), glassPrograms })!);
    fixtures.forEach(({ label, input }, index) => {
      // Both drew: two canvases nothing was drawn to would match as well.
      expectSamePixels(renderReference(input), offscreen[index], `${label}, offscreen`);
      const diff = diffPixels(offscreen[index], dom[index], 0);
      expect(diff.sameSize, label).toBe(true);
      expect(diff.maxDelta, label).toBe(0);
    });
  });
});
