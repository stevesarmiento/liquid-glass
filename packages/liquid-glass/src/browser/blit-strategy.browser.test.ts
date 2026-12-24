import { afterEach, describe, expect, it, vi } from "vitest";

import { SHRINK_AFTER_FLUSHES } from "../render/atlas-pack";
import type { BlitStrategyMode, CanvasFitMode } from "../render/blit-strategy";
import { createGlassCompositor, type GlassCompositor } from "../render/compositor";
import type { WebglGlassDrawInput } from "../render/webgl/renderer";
import { GLASS_PROGRAM_KINDS } from "../render/webgl/shaders";
import { getGlassPerfSnapshot } from "../scene/perf-stats";
import { makeMergedInput, makeRectInput, makeSolidScene, pixelGuardFixtures } from "./fixtures";
import { diffPixels, pixelAt, readCanvas, type PixelGrid } from "./pixels";
import { renderReference } from "./reference";

/**
 * Real-GPU tests for the two ways the compositor copies its drawing into the
 * visible canvases (render/blit-strategy.ts): straight from the GL canvas,
 * or from one snapshot of it per flush. The snapshot is what Firefox ends up
 * using, so it has to give the same pixels as the direct copy, bit for bit,
 * in every browser. The same goes for the shared canvas being kept snug
 * (sized for each flush), which is also what Firefox ends up with.
 */

const compositors: GlassCompositor[] = [];

async function create(
  blitStrategy: BlitStrategyMode,
  canvas: HTMLCanvasElement | OffscreenCanvas = new OffscreenCanvas(1, 1),
  canvasFit?: CanvasFitMode,
): Promise<GlassCompositor> {
  const compositor = createGlassCompositor({
    canvas,
    glassPrograms: GLASS_PROGRAM_KINDS,
    blitStrategy,
    canvasFit,
  });
  if (!compositor) throw new Error("compositor unavailable in the test browser");
  compositors.push(compositor);
  expect(await compositor.whenReady()).toBe(true);
  return compositor;
}

afterEach(() => {
  for (const compositor of compositors.splice(0)) compositor.destroy();
  vi.restoreAllMocks();
});

function expectSamePixels(expected: PixelGrid, actual: PixelGrid, label: string): void {
  const diff = diffPixels(expected, actual, 0);
  expect(diff.sameSize, `${label}: size`).toBe(true);
  expect(
    diff.firstBad,
    `${label}: first differing pixel (maxDelta ${diff.maxDelta}, ${diff.overTolerance} pixels)`,
  ).toBeNull();
}

/** Registers one target per input and returns a function that draws them all in one flush. */
function mount(compositor: GlassCompositor, count: number) {
  const targets = Array.from({ length: count }, () => document.createElement("canvas"));
  const instances = targets.map((canvas) => compositor.register({ canvas }));
  const draw = (inputs: WebglGlassDrawInput[]) => {
    inputs.forEach((input, index) => expect(instances[index].update(input)).toBe(true));
    compositor.flush();
  };
  return { targets, instances, draw };
}

const isFirefox = /Gecko\/\d/.test(navigator.userAgent);

describe("snapshot copy", () => {
  it("gives the whole pixel-guard matrix, in one flush, the pixels of the direct copy", async () => {
    const inputs = pixelGuardFixtures().map(([, build]) => build());
    const labels = pixelGuardFixtures().map(([label]) => label);
    const direct = mount(await create("direct"), inputs.length);
    const snapshot = mount(await create("snapshot"), inputs.length);
    direct.draw(inputs);
    snapshot.draw(inputs);
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");

    inputs.forEach((input, index) => {
      const viaSnapshot = readCanvas(snapshot.targets[index]);
      expectSamePixels(readCanvas(direct.targets[index]), viaSnapshot, `${labels[index]}: direct`);
      expectSamePixels(renderReference(input), viaSnapshot, `${labels[index]}: standalone renderer`);
    });
  }, 60_000);

  it("stays exact over repeated flushes: each one draws into a fresh buffer", async () => {
    const snapshot = mount(await create("snapshot"), 4);
    for (let frame = 0; frame < 6; frame += 1) {
      const inputs = [0, 1, 2, 3].map((index) =>
        makeRectInput({ pixelRatio: 2, seed: frame * 4 + index, lensX: 20 + frame * 7 }),
      );
      snapshot.draw(inputs);
      inputs.forEach((input, index) => {
        expectSamePixels(
          renderReference(input),
          readCanvas(snapshot.targets[index]),
          `frame ${frame} #${index}`,
        );
      });
    }
  });

  it("leaves instances that were not redrawn untouched", async () => {
    const compositor = await create("snapshot");
    const { targets, instances, draw } = mount(compositor, 3);
    const inputs = [0, 1, 2].map((seed) => makeRectInput({ pixelRatio: 2, seed }));
    draw(inputs);
    const before = targets.map(readCanvas);

    // Only the middle one is redrawn; the snapshot of that flush holds nothing of the others.
    const next = makeRectInput({ pixelRatio: 2, seed: 9 });
    instances[1].update(next);
    compositor.flush();
    expectSamePixels(before[0], readCanvas(targets[0]), "first, not redrawn");
    expectSamePixels(renderReference(next), readCanvas(targets[1]), "second, redrawn");
    expectSamePixels(before[2], readCanvas(targets[2]), "third, not redrawn");
  });

  it("replaces a canvas's old pixels, including where the new frame is transparent", async () => {
    const compositor = await create("snapshot");
    const { targets, draw } = mount(compositor, 2);
    const opaque = makeRectInput({ scene: makeSolidScene(160, 96, "#c03020"), lens: { radius: 0 } });
    draw([opaque, opaque]);
    expect(pixelAt(readCanvas(targets[0]), 1, 1)[3]).toBe(255);

    // Rounded corners: the corner pixel is now outside the glass.
    const rounded = makeRectInput({ scene: makeSolidScene(160, 96, "#2060c0") });
    draw([rounded, rounded]);
    for (const target of targets) {
      expectSamePixels(renderReference(rounded), readCanvas(target), "rounded over square");
      expect(pixelAt(readCanvas(target), 0, 0)[3]).toBe(0);
    }
  });

  it("copies merged shapes exactly as well", async () => {
    const inputs = [
      makeMergedInput({ pixelRatio: 2 }),
      makeRectInput({ pixelRatio: 2, seed: 3 }),
      makeMergedInput(),
    ];
    const direct = mount(await create("direct"), inputs.length);
    const snapshot = mount(await create("snapshot"), inputs.length);
    direct.draw(inputs);
    snapshot.draw(inputs);
    inputs.forEach((_input, index) => {
      expectSamePixels(readCanvas(direct.targets[index]), readCanvas(snapshot.targets[index]), `#${index}`);
    });
  });

  it("takes one snapshot per chunk of a batch too big for one canvas", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const transfer = vi.spyOn(canvas, "transferToImageBitmap");
    const compositor = await create("snapshot", canvas);
    // Three 2100px squares: no two fit side by side or stacked in 4096px.
    const inputs = [0, 1, 2].map((seed) =>
      makeRectInput({
        lens: { width: 2100, height: 2100, radius: 300, mapSize: 64 },
        sceneWidth: 2100,
        sceneHeight: 2100,
        seed,
      }),
    );
    inputs.push(makeRectInput({ pixelRatio: 2, seed: 4 }));
    const { targets, draw } = mount(compositor, inputs.length);
    draw(inputs);
    expect(transfer).toHaveBeenCalledTimes(3);
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
    });
  }, 60_000);

  it("keeps pixels through a real context loss and redraws on restore", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const compositor = await create("snapshot", canvas);
    const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
    const loseContext = gl.getExtension("WEBGL_lose_context");
    expect(loseContext).not.toBeNull();

    const first = [1, 2].map((seed) => makeRectInput({ pixelRatio: 2, seed }));
    const second = [6, 7].map((seed) => makeRectInput({ pixelRatio: 2, seed, lens: { blur: 4 } }));
    const { targets, instances, draw } = mount(compositor, 2);
    draw(first);
    const before = targets.map(readCanvas);
    first.forEach((input, index) =>
      expectSamePixels(renderReference(input), before[index], `before loss #${index}`),
    );

    const lost = new Promise<void>((resolve) =>
      canvas.addEventListener("webglcontextlost", () => resolve(), { once: true }),
    );
    loseContext!.loseContext();
    second.forEach((input, index) => expect(instances[index].update(input)).toBe(false));
    await lost;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    targets.forEach((target, index) =>
      expectSamePixels(before[index], readCanvas(target), `during loss #${index}`),
    );

    const restored = new Promise<void>((resolve) =>
      canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true }),
    );
    loseContext!.restoreContext();
    await restored;
    expect(await compositor.whenReady()).toBe(true);
    second.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `after restore #${index}`);
    });
    // Still by snapshot, and still exact, afterwards.
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    draw(first);
    first.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `next frame #${index}`);
    });
  });

  it("on a shared canvas that cannot be snapshotted, copies directly and exactly", async () => {
    const compositor = await create("snapshot", document.createElement("canvas"));
    const inputs = [0, 1, 2].map((seed) => makeRectInput({ pixelRatio: 2, seed }));
    const { targets, draw } = mount(compositor, 3);
    draw(inputs);
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
    });
  });
});

describe("choosing by measurement", () => {
  it("with direct copies made to look slow: direct, two trials, then snapshots, every frame exact", async () => {
    // A clock that jumps 40 ms for every copy read straight from a GL canvas: far more than a
    // snapshot costs, however busy the machine is with the other test files.
    let skew = 0;
    const realNow = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => realNow() + skew);
    const realDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    const sources: string[] = [];
    vi.spyOn(CanvasRenderingContext2D.prototype, "drawImage").mockImplementation(function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      const fromGl = args[0] instanceof OffscreenCanvas;
      if (fromGl || args[0] instanceof ImageBitmap) sources.push(fromGl ? "gl" : "snapshot");
      if (fromGl) skew += 40;
      return (realDrawImage as (...a: unknown[]) => void).apply(this, args);
    });

    const compositor = await create("auto");
    const { targets, draw } = mount(compositor, 3);
    const seen: string[] = [];
    const strategies: string[] = [];
    for (let frame = 0; frame < 6; frame += 1) {
      const inputs = [0, 1, 2].map((index) => makeRectInput({ pixelRatio: 2, seed: frame * 3 + index }));
      sources.length = 0;
      draw(inputs);
      seen.push(sources.join(","));
      strategies.push(getGlassPerfSnapshot().blitStrategy);
      // readCanvas draws too; it reads the targets, not a GL canvas or a snapshot.
      inputs.forEach((input, index) => {
        expectSamePixels(renderReference(input), readCanvas(targets[index]), `frame ${frame} #${index}`);
      });
    }
    expect(seen).toEqual([
      "gl,gl,gl",
      "gl,gl,gl,snapshot,snapshot,snapshot",
      "gl,gl,gl,snapshot,snapshot,snapshot",
      "snapshot,snapshot,snapshot",
      "snapshot,snapshot,snapshot",
      "snapshot,snapshot,snapshot",
    ]);
    expect(strategies).toEqual(["direct", "direct", "snapshot", "snapshot", "snapshot", "snapshot"]);
  });

  it("in this browser, on its own clock: Firefox moves to snapshots, the others never try one", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const transfer = vi.spyOn(canvas, "transferToImageBitmap");
    const compositor = await create("auto", canvas);
    const { targets, draw } = mount(compositor, 24);
    let inputs: WebglGlassDrawInput[] = [];
    for (let frame = 0; frame < 30; frame += 1) {
      inputs = targets.map((_target, index) => makeRectInput({ pixelRatio: 2, seed: frame + index }));
      draw(inputs);
      // One task per frame, as on a page.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
    });

    if (isFirefox) {
      // 24 direct copies hold the main thread for some 20 ms here.
      expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
      expect(transfer.mock.calls.length).toBeGreaterThanOrEqual(28);
    } else {
      // The direct copy costs about 0.01 ms of main thread: nothing to beat.
      expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
      expect(transfer).not.toHaveBeenCalled();
    }
  }, 60_000);
});

const panelInput = (seed: number): WebglGlassDrawInput =>
  makeRectInput({
    lens: { width: 320, height: 200, radius: 40, mapSize: 512 },
    sceneWidth: 400,
    sceneHeight: 260,
    pixelRatio: 2,
    seed,
  });

describe("snug shared canvas", () => {
  it("a mount, then one control at a time: every frame exact, the rest untouched, the canvas sized for each", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const compositor = await create("direct", canvas, "snug");
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    const inputs = pixelGuardFixtures().map(([, build]) => build());
    const { targets, instances, draw } = mount(compositor, inputs.length);
    draw(inputs);
    const mountArea = canvas.width * canvas.height;
    const shown = inputs.map((input) => renderReference(input));
    inputs.forEach((_input, index) => {
      expectSamePixels(shown[index], readCanvas(targets[index]), `mount #${index}`);
    });

    let smallest = mountArea;
    for (let frame = 0; frame < inputs.length * 2; frame += 1) {
      const index = (frame * 5) % inputs.length;
      const next = { ...inputs[index], sceneKey: `again-${frame}` };
      instances[index].update(next);
      compositor.flush();
      smallest = Math.min(smallest, canvas.width * canvas.height);
      expect(canvas.width * canvas.height).toBeLessThanOrEqual(mountArea);
      shown[index] = renderReference(next);
      targets.forEach((target, other) => {
        expectSamePixels(shown[other], readCanvas(target), `frame ${frame}, instance ${other}`);
      });
    }
    // The canvas really was cut down for the single controls.
    expect(smallest).toBeLessThan(mountArea / 4);
  }, 120_000);

  it("gives the pixels of a roomy canvas when small and large flushes take turns, with either copy", async () => {
    for (const strategy of ["direct", "snapshot"] as const) {
      const roomy = mount(await create(strategy, new OffscreenCanvas(1, 1), "roomy"), 3);
      const snug = mount(await create(strategy, new OffscreenCanvas(1, 1), "snug"), 3);
      for (let frame = 0; frame < 8; frame += 1) {
        const inputs = [
          makeRectInput({ pixelRatio: 2, seed: frame }),
          panelInput(frame + 20),
          makeMergedInput({ pixelRatio: 2 }),
        ];
        // A pill alone, a panel alone, all three, the merged shape alone...
        const which = [[0], [1], [0, 1, 2], [2]][frame % 4];
        for (const side of [roomy, snug]) {
          for (const index of which) side.instances[index].update(inputs[index]);
        }
        for (const compositor of compositors.slice(-2)) compositor.flush();
        for (const index of which) {
          const viaSnug = readCanvas(snug.targets[index]);
          expectSamePixels(readCanvas(roomy.targets[index]), viaSnug, `${strategy} frame ${frame} #${index}`);
          if (index !== 2) {
            expectSamePixels(
              renderReference(inputs[index]),
              viaSnug,
              `${strategy} frame ${frame} #${index} ref`,
            );
          }
        }
      }
    }
  }, 120_000);

  it("a batch too big for one canvas is drawn chunk by chunk, each on a canvas of its own size", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const compositor = await create("direct", canvas, "snug");
    const inputs = [0, 1].map((seed) =>
      makeRectInput({
        lens: { width: 2100, height: 2100, radius: 300, mapSize: 64 },
        sceneWidth: 2100,
        sceneHeight: 2100,
        seed,
      }),
    );
    inputs.push(makeRectInput({ pixelRatio: 2, seed: 4 }));
    const { targets, instances, draw } = mount(compositor, inputs.length);
    draw(inputs);
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
    });
    // Then the small one alone: the canvas comes down to it.
    const next = makeRectInput({ pixelRatio: 2, seed: 5 });
    instances[2].update(next);
    compositor.flush();
    expect(canvas.width).toBeLessThan(1024);
    expect(canvas.height).toBeLessThan(1024);
    expectSamePixels(renderReference(next), readCanvas(targets[2]), "small one alone");
    expectSamePixels(renderReference(inputs[0]), readCanvas(targets[0]), "large one, not redrawn");
  }, 60_000);

  it("keeps pixels through a real context loss and redraws on restore", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const compositor = await create("direct", canvas, "snug");
    const lose = (canvas.getContext("webgl2") as WebGL2RenderingContext).getExtension("WEBGL_lose_context")!;
    expect(lose).not.toBeNull();
    const inputs = [makeRectInput({ pixelRatio: 2, seed: 1 }), panelInput(2)];
    const { targets, instances, draw } = mount(compositor, inputs.length);
    draw(inputs);
    // The canvas is down to the pill when the context goes.
    instances[0].update(inputs[0]);
    compositor.flush();
    const before = targets.map(readCanvas);

    const lost = new Promise((resolve) =>
      canvas.addEventListener("webglcontextlost", resolve, { once: true }),
    );
    lose.loseContext();
    await lost;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    targets.forEach((target, index) => expectSamePixels(before[index], readCanvas(target), `lost #${index}`));

    const restored = new Promise((resolve) =>
      canvas.addEventListener("webglcontextrestored", resolve, { once: true }),
    );
    lose.restoreContext();
    await restored;
    expect(await compositor.whenReady()).toBe(true);
    compositor.flush();
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `restored #${index}`);
    });
  }, 60_000);

  it("in this browser, on its own clock: Firefox goes snug, the others keep the roomy canvas", async () => {
    const canvas = new OffscreenCanvas(1, 1);
    const compositor = await create("auto", canvas);
    expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
    // A screen of controls is mounted, then one of them is redrawn per frame.
    const inputs = [
      ...Array.from({ length: 12 }, (_value, index) => makeRectInput({ pixelRatio: 2, seed: index })),
      ...[20, 21, 22, 23].map(panelInput),
    ];
    const { targets, instances, draw } = mount(compositor, inputs.length);
    draw(inputs);
    const mountArea = canvas.width * canvas.height;
    // Fewer frames than the roomy canvas waits before it gives memory back.
    for (let frame = 0; frame < SHRINK_AFTER_FLUSHES - 12; frame += 1) {
      const index = frame % 12;
      inputs[index] = makeRectInput({ pixelRatio: 2, seed: 100 + frame });
      instances[index].update(inputs[index]);
      compositor.flush();
      // One task per frame, as on a page.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    inputs.forEach((input, index) => {
      expectSamePixels(renderReference(input), readCanvas(targets[index]), `instance ${index}`);
    });

    if (isFirefox) {
      // Each copy holds the main thread for as long as the mount's canvas takes to read.
      expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
      expect(canvas.width * canvas.height).toBeLessThan(mountArea / 4);
    } else {
      // The copy costs about 0.01 ms of main thread: the canvas is left alone.
      expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
      expect(canvas.width * canvas.height).toBe(mountArea);
    }
  }, 60_000);
});
