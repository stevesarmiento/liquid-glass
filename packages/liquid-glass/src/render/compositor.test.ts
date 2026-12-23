import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import type { DisplacementMap } from "../engine/types";
import { getGlassPerfSnapshot, resetGlassPerfCounters } from "../scene/perf-stats";
import { CANVAS_STEP, SHRINK_AFTER_FLUSHES } from "./atlas-pack";
import {
  createGlassCompositor,
  getSharedGlassCompositor,
  resetSharedGlassCompositorForTests,
  setGlassGpuTimingEnabled,
} from "./compositor";
import {
  createStub2dCanvas,
  createStubGl,
  createStubGlCanvas,
  dataUploads,
  lastUniform,
  sceneUploads,
  textureAllocations,
} from "./webgl/test-stub-gl";
import { glassSurfaceLook, type GlassSurfaceDraw, type GlassSurfaceLook } from "../surface/look";
import { glassThumbLook, type GlassThumbLens } from "../thumb/look";
import { NEUTRAL_DISPLACEMENT_MAP } from "./contract";
import { computeFitTransform, planBlur } from "./webgl/blur";
import type { WebglGlassDrawInput } from "./webgl/renderer";

function makeMap(size = 4): DisplacementMap {
  return { width: size, height: size, rgba: new Uint8ClampedArray(size * size * 4).fill(128) };
}

function makeDrawInput(overrides: Partial<WebglGlassDrawInput> = {}): WebglGlassDrawInput {
  const lens = normalizeLensParams({ width: 32, height: 20, radius: 8, mapSize: 16 });
  const scene = document.createElement("canvas");
  scene.width = 64;
  scene.height = 48;
  return {
    scene,
    sceneKey: "scene-a",
    map: makeMap(),
    lens,
    geometry: { left: 10, top: 6, width: lens.width, height: lens.height, radius: lens.radius },
    sceneWidth: 64,
    sceneHeight: 48,
    viewport: { left: 10, top: 6, width: lens.width, height: lens.height },
    pixelRatio: 1,
    ...overrides,
  };
}

/** A draw input whose output is `width` x `height` device pixels at 1x. */
function makeSizedInput(
  width: number,
  height: number,
  overrides: Partial<WebglGlassDrawInput> = {},
): WebglGlassDrawInput {
  const lens = normalizeLensParams({ width, height, radius: 8, mapSize: 16 });
  return makeDrawInput({
    lens,
    geometry: { left: 0, top: 0, width, height, radius: 8 },
    viewport: { left: 0, top: 0, width, height },
    sceneWidth: width,
    sceneHeight: height,
    ...overrides,
  });
}

const count = (calls: string[], name: string) => calls.filter((call) => call === name).length;

/** Source rect [sx, sy, sw, sh] of a recorded drawImage call. */
const sourceRect = (call: unknown[]) => call.slice(1, 5) as number[];
/** Destination rect [dx, dy, dw, dh] of a recorded drawImage call. */
const destRect = (call: unknown[]) => call.slice(5, 9) as number[];

function rectsOverlap(a: number[], b: number[]): boolean {
  return a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
}

beforeEach(() => {
  resetGlassPerfCounters();
});

afterEach(() => {
  vi.useRealTimers();
  resetSharedGlassCompositorForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createGlassCompositor", () => {
  it("returns null without a WebGL2 context (jsdom default)", () => {
    expect(createGlassCompositor()).toBeNull();
  });

  it("returns null when building the GL resources throws", () => {
    const { gl } = createStubGl();
    (gl as unknown as { createProgram: () => unknown }).createProgram = () => {
      throw new Error("no programs today");
    };
    expect(createGlassCompositor({ canvas: createStubGlCanvas(gl) })).toBeNull();
  });

  it("tracks registered instances", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    expect(compositor.instanceCount).toBe(0);
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    expect(compositor.instanceCount).toBe(2);
    a.destroy();
    expect(compositor.instanceCount).toBe(1);
    b.destroy();
    b.destroy();
    expect(compositor.instanceCount).toBe(0);
    compositor.destroy();
  });
});

describe("batching", () => {
  it("update() only queues: nothing is drawn until the flush", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    const drawsBefore = count(calls, "drawArrays");

    expect(instance.update(makeDrawInput())).toBe(true);
    expect(count(calls, "drawArrays")).toBe(drawsBefore);
    expect(target.drawImageCalls.length).toBe(0);

    compositor.flush();
    expect(count(calls, "drawArrays")).toBeGreaterThan(drawsBefore);
    expect(target.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });

  it("flushes by itself in a microtask at the end of the current task", async () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeDrawInput());
    expect(target.drawImageCalls.length).toBe(0);
    await Promise.resolve();
    expect(target.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });

  it("a manual flush() is not repeated by the pending microtask", async () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeDrawInput());
    compositor.flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(target.drawImageCalls.length).toBe(1);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 1 });
    compositor.destroy();
  });

  it("flush() with nothing queued does no GL work", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    compositor.register({ canvas: createStub2dCanvas().canvas });
    const total = calls.length;
    compositor.flush();
    compositor.flush();
    expect(calls.length).toBe(total);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 0, instances: 0 });
    compositor.destroy();
  });

  it("renders multiple instances through ONE shared context in ONE flush", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    expect(compositor).not.toBeNull();

    const a = createStub2dCanvas();
    const b = createStub2dCanvas();
    const c = createStub2dCanvas();
    const instanceA = compositor.register({ canvas: a.canvas });
    const instanceB = compositor.register({ canvas: b.canvas });
    const instanceC = compositor.register({ canvas: c.canvas });

    expect(instanceA.update(makeDrawInput())).toBe(true);
    expect(instanceB.update(makeDrawInput({ sceneKey: "scene-b" }))).toBe(true);
    expect(instanceC.update(makeDrawInput({ sceneKey: "scene-c" }))).toBe(true);
    compositor.flush();

    // All three rendered (blur passes + a glass pass each), each blitted once.
    expect(count(calls, "drawArrays")).toBeGreaterThanOrEqual(6);
    expect(a.drawImageCalls.length).toBe(1);
    expect(b.drawImageCalls.length).toBe(1);
    expect(c.drawImageCalls.length).toBe(1);
    const snapshot = getGlassPerfSnapshot();
    expect(snapshot.compositor).toEqual({ flushes: 1, instances: 3 });
    expect(snapshot.draws.webgl).toBe(3);
    expect(snapshot.stages.blit.count).toBe(1);
    compositor.destroy();
  });

  it("several updates to one instance before the flush draw once, with the last input", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeSizedInput(40, 30));
    instance.update(makeSizedInput(50, 24));
    instance.update(makeSizedInput(72, 44));
    compositor.flush();

    expect(target.drawImageCalls.length).toBe(1);
    expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 72, 44]);
    expect([target.canvas.width, target.canvas.height]).toEqual([72, 44]);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 1 });
    compositor.destroy();
  });

  it("an instance updated in two separate flushes is drawn in both", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeDrawInput());
    compositor.flush();
    instance.update(makeDrawInput());
    compositor.flush();
    expect(target.drawImageCalls.length).toBe(2);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 2, instances: 2 });
    compositor.destroy();
  });

  it("invalidate() re-queues the last input, and is false before any update", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    expect(instance.invalidate()).toBe(false);
    instance.update(makeSizedInput(48, 28));
    compositor.flush();
    expect(instance.invalidate()).toBe(true);
    compositor.flush();
    expect(target.drawImageCalls.length).toBe(2);
    expect(destRect(target.drawImageCalls[1])).toEqual([0, 0, 48, 28]);
    compositor.destroy();
  });

  it("a destroyed instance is dropped from a pending flush and rejects updates", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const kept = createStub2dCanvas();
    const dropped = createStub2dCanvas();
    const keptInstance = compositor.register({ canvas: kept.canvas });
    const droppedInstance = compositor.register({ canvas: dropped.canvas });

    keptInstance.update(makeDrawInput());
    droppedInstance.update(makeDrawInput({ sceneKey: "scene-b" }));
    droppedInstance.destroy();
    compositor.flush();

    expect(kept.drawImageCalls.length).toBe(1);
    expect(dropped.drawImageCalls.length).toBe(0);
    expect(droppedInstance.update(makeDrawInput())).toBe(false);
    expect(droppedInstance.invalidate()).toBe(false);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 1 });
    compositor.destroy();
  });
});

describe("resource sharing", () => {
  it("skips re-blur and map re-upload for an unchanged instance (cache hit)", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    const input = makeDrawInput();

    instance.update(input);
    compositor.flush();
    const drawsAfterFirst = count(calls, "drawArrays");
    const uploadsAfterFirst = count(calls, "texImage2D");

    instance.update(input);
    compositor.flush();

    // Cached blur + pooled map texture: only the glass pass runs again.
    expect(count(calls, "drawArrays") - drawsAfterFirst).toBe(1);
    expect(count(calls, "texImage2D") - uploadsAfterFirst).toBe(0);
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 1, cacheMisses: 1 });
    compositor.destroy();
  });

  it("keeps one blurred scene per instance: instances drawn in turn never re-blur an unchanged scene", () => {
    const { gl, calls, texImages } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    const c = compositor.register({ canvas: createStub2dCanvas().canvas });
    const map = makeMap();
    const inputs = [
      makeDrawInput({ map, sceneKey: "a" }),
      makeDrawInput({ map, sceneKey: "b" }),
      makeDrawInput({ map, sceneKey: "c" }),
    ];

    a.update(inputs[0]);
    b.update(inputs[1]);
    c.update(inputs[2]);
    compositor.flush();
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: 3 });
    expect(sceneUploads(texImages).length).toBe(3);

    // Ten more frames of all three: only the glass passes run.
    const drawsBefore = count(calls, "drawArrays");
    const texImagesBefore = texImages.length;
    for (let frame = 0; frame < 10; frame += 1) {
      a.update(inputs[0]);
      b.update(inputs[1]);
      c.update(inputs[2]);
      compositor.flush();
    }
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 30, cacheMisses: 3 });
    expect(texImages.length).toBe(texImagesBefore);
    expect(count(calls, "drawArrays") - drawsBefore).toBe(30);
    expect(count(calls, "deleteTexture")).toBe(0);
    compositor.destroy();
  });

  it("re-blurs only the instance whose scene changed", () => {
    const { gl, texImages } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    const inputA = makeDrawInput({ sceneKey: "a" });
    const inputB = makeDrawInput({ sceneKey: "b" });
    a.update(inputA);
    b.update(inputB);
    compositor.flush();
    resetGlassPerfCounters();
    const uploadsBefore = sceneUploads(texImages).length;

    const movedScene = document.createElement("canvas");
    a.update({ ...inputA, scene: movedScene, sceneKey: "a-moved" });
    b.update(inputB);
    compositor.flush();

    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 1, cacheMisses: 1 });
    const uploads = sceneUploads(texImages).slice(uploadsBefore);
    expect(uploads.length).toBe(1);
    expect(uploads[0][5]).toBe(movedScene);
    compositor.destroy();
  });

  it("does not reuse one instance's blurred scene for another with the same sceneKey", () => {
    const { gl, texImages, textures } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    const map = makeMap();
    const texturesBefore = textures.created.length;

    // Same key and size, different instances and different scene canvases.
    a.update(makeDrawInput({ map }));
    b.update(makeDrawInput({ map }));
    compositor.flush();
    // Both blurred their own scene into their own texture (+1 pooled map).
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: 2 });
    expect(sceneUploads(texImages).length).toBe(2);
    expect(textures.created.length - texturesBefore).toBe(3);
    compositor.destroy();
  });

  it("re-blurs when the blur radius, the scene size or the pixel ratio changes", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const input = makeDrawInput();
    const variants: WebglGlassDrawInput[] = [
      input,
      { ...input, lens: { ...input.lens, blur: input.lens.blur + 3 } },
      { ...input, sceneWidth: input.sceneWidth + 10 },
      { ...input, sceneHeight: input.sceneHeight + 10 },
      { ...input, pixelRatio: 2 },
    ];
    for (const variant of variants) {
      instance.update(variant);
      compositor.flush();
    }
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: variants.length });

    // Lens changes that do not touch the backdrop keep the cache.
    const last = variants[variants.length - 1];
    instance.update({ ...last, lens: { ...last.lens, scaleX: last.lens.scaleX + 5, chroma: 0.5 } });
    compositor.flush();
    expect(getGlassPerfSnapshot().blur.cacheHits).toBe(1);
    compositor.destroy();
  });

  it("an input without a sceneKey is blurred on every draw", () => {
    const { gl, texImages } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const input = makeDrawInput({ sceneKey: undefined });
    for (let frame = 0; frame < 3; frame += 1) {
      instance.update(input);
      compositor.flush();
    }
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: 3 });
    expect(sceneUploads(texImages).length).toBe(3);
    // ...into the same texture: it is allocated once.
    expect(textureAllocations(texImages).length).toBe(2); // scene + shared scratch
    compositor.destroy();
  });

  it("pools map textures by map identity across instances", () => {
    const { gl, texImages } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    const sharedMap = makeMap();

    a.update(makeDrawInput({ map: sharedMap, sceneKey: undefined }));
    compositor.flush();
    expect(dataUploads(texImages).length).toBe(1);
    b.update(makeDrawInput({ map: sharedMap, sceneKey: undefined }));
    compositor.flush();

    // B uploaded its scene but NOT the displacement map — the pooled texture
    // for sharedMap is reused.
    expect(dataUploads(texImages).length).toBe(1);
    expect(sceneUploads(texImages).length).toBe(2);
    compositor.destroy();
  });

  it("evicts the least recently used map texture past the pool limit", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });

    const maps = Array.from({ length: 33 }, () => makeMap());
    for (const map of maps) {
      instance.update(makeDrawInput({ map }));
      compositor.flush();
    }
    // 33 distinct maps through a pool of 32: exactly one eviction.
    expect(count(calls, "deleteTexture")).toBe(1);

    // The first map was the one evicted, so it uploads again...
    const uploadsBefore = count(calls, "texImage2D");
    instance.update(makeDrawInput({ map: maps[0] }));
    compositor.flush();
    expect(count(calls, "texImage2D") - uploadsBefore).toBe(1);
    // ...while the most recent one is still pooled.
    const uploadsAfter = count(calls, "texImage2D");
    instance.update(makeDrawInput({ map: maps[32] }));
    compositor.flush();
    expect(count(calls, "texImage2D") - uploadsAfter).toBe(0);
    compositor.destroy();
  });
});

describe("blurred-scene memory", () => {
  /** Bytes one `makeDrawInput()` scene holds at 1x: 64 x 48 RGBA. */
  const SCENE_BYTES = 64 * 48 * 4;

  function setup(maxBlurredSceneBytes: number) {
    const stub = createStubGl();
    const compositor = createGlassCompositor({
      canvas: createStubGlCanvas(stub.gl),
      maxBlurredSceneBytes,
    })!;
    const add = (sceneKey: string, overrides: Partial<WebglGlassDrawInput> = {}) => {
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      const input = makeDrawInput({ sceneKey, ...overrides });
      return {
        instance,
        input,
        draw() {
          instance.update(input);
          compositor.flush();
        },
      };
    };
    const blur = () => getGlassPerfSnapshot().blur;
    return { ...stub, compositor, add, blur };
  }

  it("holds as many scenes as fit the budget without releasing any", () => {
    const { compositor, add, blur, textures } = setup(SCENE_BYTES * 3);
    const nodes = [add("a"), add("b"), add("c")];
    for (const node of nodes) node.draw();
    for (const node of nodes) node.draw();
    expect(blur()).toEqual({ cacheHits: 3, cacheMisses: 3 });
    expect(textures.deleted.length).toBe(0);
    compositor.destroy();
  });

  it("releases the least recently drawn scene when the budget is exceeded", () => {
    const { compositor, add, blur, textures, calls } = setup(SCENE_BYTES * 2);
    const a = add("a");
    const b = add("b");
    const c = add("c");
    a.draw();
    b.draw();
    a.draw(); // a is now more recent than b
    expect(textures.deleted.length).toBe(0);

    c.draw(); // over budget: b goes
    expect(textures.deleted.length).toBe(1);
    expect(count(calls, "deleteFramebuffer")).toBe(1);

    resetGlassPerfCounters();
    a.draw();
    expect(blur()).toEqual({ cacheHits: 1, cacheMisses: 0 });
    c.draw();
    expect(blur()).toEqual({ cacheHits: 2, cacheMisses: 0 });
    // b lost its scene: it blurs again (and pushes out a, the oldest now).
    b.draw();
    expect(blur()).toEqual({ cacheHits: 2, cacheMisses: 1 });
    expect(textures.deleted.length).toBe(2);
    compositor.destroy();
  });

  it("a flush too big for the budget still draws everyone, and trims afterwards", () => {
    const stub = createStubGl();
    const compositor = createGlassCompositor({
      canvas: createStubGlCanvas(stub.gl),
      maxBlurredSceneBytes: SCENE_BYTES,
    })!;
    const targetA = createStub2dCanvas();
    const targetB = createStub2dCanvas();
    const a = compositor.register({ canvas: targetA.canvas });
    const b = compositor.register({ canvas: targetB.canvas });
    const inputA = makeDrawInput({ sceneKey: "a" });
    const inputB = makeDrawInput({ sceneKey: "b" });
    for (let frame = 0; frame < 4; frame += 1) {
      a.update(inputA);
      b.update(inputB);
      compositor.flush();
    }
    // One slot for two instances drawn together: both are drawn every frame
    // (the flush runs over budget rather than drop one), then the older
    // scene is released. So b, drawn last, keeps hitting; a re-blurs.
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 3, cacheMisses: 5 });
    expect(targetA.drawImageCalls.length).toBe(4);
    expect(targetB.drawImageCalls.length).toBe(4);
    expect(stub.textures.deleted.length).toBe(4);
    // No glass pass ever read a scene that had already been released.
    expect(stub.staleBinds).toEqual([]);
    compositor.destroy();
  });

  it("never releases a scene that an instance of the same flush still has to read", () => {
    // Room for one scene; eight instances, all drawn in every flush, with
    // cached scenes from the flush before.
    const { compositor, add, staleBinds, textures } = setup(SCENE_BYTES);
    const nodes = Array.from({ length: 8 }, (_, index) => add(`scene-${index}`));
    const targetsDrawn = () => getGlassPerfSnapshot().compositor.instances;
    for (let frame = 0; frame < 3; frame += 1) {
      for (const node of nodes) node.instance.update(node.input);
      compositor.flush();
    }
    expect(targetsDrawn()).toBe(24);
    expect(staleBinds).toEqual([]);
    // After each flush all but the newest scene went back: 7 per flush.
    expect(textures.deleted.length).toBe(21);
    compositor.destroy();
  });

  it("keeps the scene of the instance being drawn even when it alone exceeds the budget", () => {
    const { compositor, add, blur, textures } = setup(SCENE_BYTES - 1);
    const a = add("a");
    a.draw();
    a.draw();
    a.draw();
    expect(blur()).toEqual({ cacheHits: 2, cacheMisses: 1 });
    expect(textures.deleted.length).toBe(0);
    compositor.destroy();
  });

  it("a budget of zero degrades to one scene at a time", () => {
    const { compositor, add, blur, textures } = setup(0);
    const a = add("a");
    const b = add("b");
    a.draw();
    a.draw();
    expect(blur()).toEqual({ cacheHits: 1, cacheMisses: 1 });
    b.draw();
    expect(textures.deleted.length).toBe(1);
    a.draw();
    expect(blur()).toEqual({ cacheHits: 1, cacheMisses: 3 });
    compositor.destroy();
  });

  it("counts a scene at its device-pixel size, and again when it grows", () => {
    // Room for two 1x scenes, or for one 2x scene (4 times the bytes) alone.
    const { compositor, add, blur, textures } = setup(SCENE_BYTES * 4);
    const a = add("a");
    const b = add("b");
    a.draw();
    b.draw();
    expect(textures.deleted.length).toBe(0);

    // a re-renders at 2x: 4 scenes' worth on its own, so b is released.
    a.instance.update({ ...a.input, pixelRatio: 2 });
    compositor.flush();
    expect(textures.deleted.length).toBe(1);

    // Back at 1x a shrinks again and b fits beside it once more.
    resetGlassPerfCounters();
    a.draw();
    b.draw();
    a.draw();
    b.draw();
    expect(blur()).toEqual({ cacheHits: 2, cacheMisses: 2 });
    expect(textures.deleted.length).toBe(1);
    compositor.destroy();
  });

  it("counts a downsampled scene at the size of its cell grid", () => {
    // A 12 px blur on a 256 x 192 scene: a padded grid, far smaller than the scene.
    const plan = planBlur(256, 192, 12);
    const gridBytes = plan.width * plan.height * 4;
    expect(gridBytes).toBeLessThan((256 * 192 * 4) / 4);
    // Room for three such grids — not even one full-resolution scene.
    const { compositor, add, blur, textures } = setup(gridBytes * 3);
    const lens = { ...makeDrawInput().lens, blur: 12 };
    const nodes = ["a", "b", "c"].map((key) => add(key, { lens, sceneWidth: 256, sceneHeight: 192 }));
    for (const node of nodes) node.draw();
    for (const node of nodes) node.draw();
    expect(blur()).toEqual({ cacheHits: 3, cacheMisses: 3 });
    expect(textures.deleted.length).toBe(0);
    compositor.destroy();
  });

  it("destroying an instance releases its scene and frees its share of the budget", () => {
    const { compositor, add, blur, textures, calls } = setup(SCENE_BYTES * 2);
    const a = add("a");
    const b = add("b");
    const c = add("c");
    a.draw();
    b.draw();
    const scenesBefore = textures.deleted.length;
    a.instance.destroy();
    expect(textures.deleted.length - scenesBefore).toBe(1);
    expect(count(calls, "deleteFramebuffer")).toBe(1);

    // c fits in a's place: b keeps its scene.
    c.draw();
    resetGlassPerfCounters();
    b.draw();
    c.draw();
    expect(blur()).toEqual({ cacheHits: 2, cacheMisses: 0 });
    expect(textures.deleted.length - scenesBefore).toBe(1);
    compositor.destroy();
  });

  it("destroying an instance that never drew releases nothing", () => {
    const { compositor, textures, calls } = setup(SCENE_BYTES);
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    instance.destroy();
    instance.destroy();
    expect(textures.deleted.length).toBe(0);
    expect(count(calls, "deleteFramebuffer")).toBe(0);
    compositor.destroy();
  });

  it("destroying the compositor releases every instance's scene", () => {
    const { compositor, add, textures, calls } = setup(SCENE_BYTES * 8);
    const nodes = [add("a"), add("b"), add("c")];
    for (const node of nodes) node.draw();
    const created = textures.created.length;
    compositor.destroy();
    // Every texture ever created is deleted exactly once.
    expect(textures.deleted.length).toBe(created);
    expect(new Set(textures.deleted).size).toBe(created);
    // 3 instance scenes + the shared scratch + the renderer's own scene.
    expect(count(calls, "deleteFramebuffer")).toBe(5);
  });

  it("forgets the scenes of a lost context without deleting them, and starts the budget over", () => {
    const stub = createStubGl();
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, maxBlurredSceneBytes: SCENE_BYTES * 2 })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    const inputA = makeDrawInput({ sceneKey: "a" });
    const inputB = makeDrawInput({ sceneKey: "b" });
    a.update(inputA);
    b.update(inputB);
    compositor.flush();

    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    expect(stub.textures.deleted.length).toBe(0);

    // Restore redraws both: their old scenes are gone, so both blur again...
    resetGlassPerfCounters();
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 0, cacheMisses: 2 });
    // ...into new textures, and both still fit the budget (nothing released).
    a.update(inputA);
    b.update(inputB);
    compositor.flush();
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 2, cacheMisses: 2 });
    expect(stub.textures.deleted.length).toBe(0);
    compositor.destroy();
  });

  it("an instance destroyed while the context is lost does not throw or miscount", () => {
    const stub = createStubGl();
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, maxBlurredSceneBytes: SCENE_BYTES })!;
    const a = compositor.register({ canvas: createStub2dCanvas().canvas });
    const b = compositor.register({ canvas: createStub2dCanvas().canvas });
    a.update(makeDrawInput({ sceneKey: "a" }));
    compositor.flush();
    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    expect(() => a.destroy()).not.toThrow();
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));

    // b has the whole budget to itself.
    const inputB = makeDrawInput({ sceneKey: "b" });
    resetGlassPerfCounters();
    b.update(inputB);
    compositor.flush();
    b.update(inputB);
    compositor.flush();
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 1, cacheMisses: 1 });
    expect(stub.textures.deleted.length).toBe(0);
    compositor.destroy();
  });
});

describe("layout in the shared canvas", () => {
  it("gives every instance its own rectangle and copies exactly that rectangle out", () => {
    const { gl, viewports } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;

    const sizes: Array<[number, number]> = [
      [100, 80],
      [32, 20],
      [63, 34],
      [200, 40],
      [16, 16],
    ];
    const targets = sizes.map(() => createStub2dCanvas());
    const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
    instances.forEach((instance, index) => {
      instance.update(makeSizedInput(sizes[index][0], sizes[index][1], { sceneKey: `s${index}` }));
    });
    compositor.flush();

    const rects = targets.map((target, index) => {
      expect(target.drawImageCalls.length).toBe(1);
      const call = target.drawImageCalls[0];
      const [width, height] = sizes[index];
      // Source rectangle has the instance's size and lands 1:1 on the target.
      expect(sourceRect(call).slice(2)).toEqual([width, height]);
      expect(destRect(call)).toEqual([0, 0, width, height]);
      expect([target.canvas.width, target.canvas.height]).toEqual([width, height]);
      return sourceRect(call);
    });

    for (let i = 0; i < rects.length; i += 1) {
      const [x, y, width, height] = rects[i];
      // Inside the shared canvas.
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(glCanvas.width);
      expect(y + height).toBeLessThanOrEqual(glCanvas.height);
      // No two instances share pixels.
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rectsOverlap(rects[i], rects[j])).toBe(false);
      }
      // The glass pass drew into the same rectangle, y-flipped: GL window
      // coordinates run bottom-up, canvas image coordinates top-down.
      expect(viewports).toContainEqual([x, glCanvas.height - y - height, width, height]);
    }
    compositor.destroy();
  });

  it("y-flips a rectangle that is not on the top shelf", () => {
    const { gl, viewports } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    glCanvas.width = 1;
    glCanvas.height = 1;
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const tall = createStub2dCanvas();
    const short = createStub2dCanvas();
    // 100x80 and 100x20 cannot share a shelf (row limit ~120), so the short
    // one sits below the tall one at y = 80.
    compositor.register({ canvas: tall.canvas }).update(makeSizedInput(100, 80));
    compositor
      .register({ canvas: short.canvas })
      .update(makeSizedInput(100, 20, { sceneKey: "scene-b" }));
    compositor.flush();

    expect([glCanvas.width, glCanvas.height]).toEqual([CANVAS_STEP, CANVAS_STEP]);
    expect(sourceRect(tall.drawImageCalls[0])).toEqual([0, 0, 100, 80]);
    expect(sourceRect(short.drawImageCalls[0])).toEqual([0, 80, 100, 20]);
    expect(viewports).toContainEqual([0, CANVAS_STEP - 80, 100, 80]);
    expect(viewports).toContainEqual([0, CANVAS_STEP - 80 - 20, 100, 20]);
    compositor.destroy();
  });

  it("sizes the shared canvas in steps, grows at once and never resizes for small changes", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    glCanvas.width = 1;
    glCanvas.height = 1;
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const widths: number[] = [];
    const setWidth = vi.fn((value: number) => widths.push(value));
    let width = 1;
    Object.defineProperty(glCanvas, "width", {
      configurable: true,
      get: () => width,
      set: (value: number) => {
        width = value;
        setWidth(value);
      },
    });

    instance.update(makeSizedInput(32, 20));
    compositor.flush();
    expect([glCanvas.width, glCanvas.height]).toEqual([CANVAS_STEP, CANVAS_STEP]);

    // An animating size inside the same step leaves the canvas alone
    // (resizing a GL canvas reallocates its drawing buffer).
    for (const size of [40, 64, 100, 127, 128, 90]) {
      instance.update(makeSizedInput(size, 20));
      compositor.flush();
    }
    expect(setWidth).toHaveBeenCalledTimes(1);

    instance.update(makeSizedInput(129, 20));
    compositor.flush();
    expect([glCanvas.width, glCanvas.height]).toEqual([CANVAS_STEP * 2, CANVAS_STEP]);
    expect(widths).toEqual([CANVAS_STEP, CANVAS_STEP * 2]);
    compositor.destroy();
  });

  it("shrinks the shared canvas only after a sustained run of smaller flushes", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    glCanvas.width = 1;
    glCanvas.height = 1;
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });

    instance.update(makeSizedInput(600, 300));
    compositor.flush();
    expect([glCanvas.width, glCanvas.height]).toEqual([640, 384]);

    for (let i = 0; i < SHRINK_AFTER_FLUSHES - 1; i += 1) {
      instance.update(makeSizedInput(32, 20));
      compositor.flush();
    }
    expect([glCanvas.width, glCanvas.height]).toEqual([640, 384]);

    instance.update(makeSizedInput(32, 20));
    compositor.flush();
    expect([glCanvas.width, glCanvas.height]).toEqual([CANVAS_STEP, CANVAS_STEP]);
    compositor.destroy();
  });

  it("splits a batch that cannot fit one canvas into several, and still draws everyone", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    // Each chunk reuses the canvas, so a chunk must be copied out before the
    // next one is drawn over it.
    const order: string[] = [];
    const stub = gl as unknown as { drawArrays: (...args: unknown[]) => void };
    const drawArrays = stub.drawArrays;
    stub.drawArrays = (...args: unknown[]) => {
      if (order[order.length - 1] !== "draw") order.push("draw");
      drawArrays(...args);
    };
    const targets = [0, 1, 2].map((index) => createStub2dCanvas(() => order.push(`copy${index}`)));
    targets.forEach((target, index) => {
      compositor
        .register({ canvas: target.canvas })
        .update(makeSizedInput(3000, 3000, { sceneKey: `s${index}` }));
    });
    compositor.flush();

    // Three 3000px squares cannot share a 4096px canvas: one chunk each.
    expect(order).toEqual(["draw", "copy0", "draw", "copy1", "draw", "copy2"]);
    for (const target of targets) {
      expect(target.drawImageCalls.length).toBe(1);
      expect(sourceRect(target.drawImageCalls[0])).toEqual([0, 0, 3000, 3000]);
    }
    expect(glCanvas.width).toBeLessThanOrEqual(4096);
    expect(glCanvas.height).toBeLessThanOrEqual(4096);
    // Still one flush as far as the counters go.
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 3 });
    compositor.destroy();
  });

  it("rejects an output larger than the shared canvas may grow", () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    const total = calls.length;

    expect(instance.update(makeSizedInput(4097, 20))).toBe(false);
    expect(instance.update(makeSizedInput(20, 4097))).toBe(false);
    // 2100 CSS px at 2x is 4200 device px.
    expect(instance.update(makeSizedInput(2100, 20, { pixelRatio: 2 }))).toBe(false);
    compositor.flush();
    expect(calls.length).toBe(total);
    expect(target.drawImageCalls.length).toBe(0);

    expect(instance.update(makeSizedInput(4096, 20))).toBe(true);
    compositor.flush();
    expect(target.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });

  it("scales the output by the pixel ratio", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    compositor
      .register({ canvas: target.canvas })
      .update(makeSizedInput(63, 34, { pixelRatio: 2 }));
    compositor.flush();
    expect([target.canvas.width, target.canvas.height]).toEqual([126, 68]);
    expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 126, 68]);
    compositor.destroy();
  });

  it("renders the whole scene when no viewport is given", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    compositor
      .register({ canvas: target.canvas })
      .update(makeDrawInput({ viewport: undefined }));
    compositor.flush();
    expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 64, 48]);
    compositor.destroy();
  });
});

describe("where the scene sits in its blurred texture", () => {
  it("is the whole texture for an unblurred or lightly blurred scene", () => {
    const { gl, uniformCalls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    for (const blur of [0, 2]) {
      const base = makeDrawInput({ sceneKey: `blur-${blur}` });
      instance.update({ ...base, lens: { ...base.lens, blur } });
      compositor.flush();
      expect(lastUniform(uniformCalls, "u_sceneUv")).toEqual([1, 1, 0, 0]);
    }
    compositor.destroy();
  });

  it("is the inner cells of the padded grid for a heavily blurred one", () => {
    const { gl, uniformCalls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const base = makeDrawInput({ sceneWidth: 256, sceneHeight: 192, pixelRatio: 2 });
    instance.update({ ...base, lens: { ...base.lens, blur: 12 } });
    compositor.flush();

    const plan = planBlur(512, 384, 24);
    expect(plan.padX).toBeGreaterThan(0);
    expect(lastUniform(uniformCalls, "u_sceneUv")).toEqual([
      plan.innerWidth / plan.width,
      plan.innerHeight / plan.height,
      plan.padX / plan.width,
      plan.padY / plan.height,
    ]);
    // The scene size the glass pass works in is unchanged: CSS pixels.
    expect(lastUniform(uniformCalls, "u_sceneSize")).toEqual([256, 192]);
    compositor.destroy();
  });

  it("follows each instance: two instances with different blurs keep their own mapping", () => {
    const { gl, uniformCalls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const light = compositor.register({ canvas: createStub2dCanvas().canvas });
    const heavy = compositor.register({ canvas: createStub2dCanvas().canvas });
    const base = makeDrawInput({ sceneWidth: 256, sceneHeight: 192 });
    const lightInput = { ...base, sceneKey: "light", lens: { ...base.lens, blur: 1 } };
    const heavyInput = { ...base, sceneKey: "heavy", lens: { ...base.lens, blur: 20 } };
    light.update(lightInput);
    heavy.update(heavyInput);
    compositor.flush();
    // Cache hits from here on: the mapping must come from the stored scene.
    // (The first flush drew light, then heavy, so the program holds heavy's
    // mapping; drawing heavy first sends nothing new for it.)
    uniformCalls.length = 0;
    heavy.update(heavyInput);
    light.update(lightInput);
    compositor.flush();
    const plan = planBlur(256, 192, 20);
    const heavyMapping = [
      plan.innerWidth / plan.width,
      plan.innerHeight / plan.height,
      plan.padX / plan.width,
      plan.padY / plan.height,
    ];
    const mappings = () => uniformCalls.filter((call) => call.name === "u_sceneUv").map((call) => call.values);
    expect(mappings()).toEqual([[1, 1, 0, 0]]);
    uniformCalls.length = 0;
    light.update(lightInput);
    heavy.update(heavyInput);
    compositor.flush();
    expect(mappings()).toEqual([heavyMapping]);
    compositor.destroy();
  });
});

describe("pass order", () => {
  /** True when every draw into a texture comes before the first draw into the canvas. */
  const texturesFirst = (targets: Array<object | null>) => {
    const firstCanvasDraw = targets.indexOf(null);
    return firstCanvasDraw > 0 && targets.slice(firstCanvasDraw).every((target) => target === null);
  };
  const canvasDraws = (targets: Array<object | null>) => targets.filter((target) => target === null).length;

  it("runs every blur pass of a flush before the first glass pass", () => {
    const { gl, drawTargets } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instances = Array.from({ length: 5 }, () =>
      compositor.register({ canvas: createStub2dCanvas().canvas }),
    );
    instances.forEach((instance, index) => instance.update(makeDrawInput({ sceneKey: `s${index}` })));
    compositor.flush();

    // Draws into textures (the blur passes) first, then into the canvas
    // (null) for every glass pass: the drawing into the shared canvas is
    // never interrupted by a pass into a texture.
    expect(texturesFirst(drawTargets)).toBe(true);
    expect(canvasDraws(drawTargets)).toBe(5);
    expect(drawTargets.length).toBeGreaterThanOrEqual(10);
    compositor.destroy();
  });

  it("keeps that order when only some instances need a new blurred scene", () => {
    const { gl, drawTargets } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instances = Array.from({ length: 4 }, () =>
      compositor.register({ canvas: createStub2dCanvas().canvas }),
    );
    const inputs = instances.map((_, index) => makeDrawInput({ sceneKey: `s${index}` }));
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    resetGlassPerfCounters();
    drawTargets.length = 0;

    // Instances 1 and 3 changed; 0 and 2 are cache hits.
    instances.forEach((instance, index) =>
      instance.update(index % 2 === 1 ? { ...inputs[index], sceneKey: `s${index}-new` } : inputs[index]),
    );
    compositor.flush();
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 2, cacheMisses: 2 });
    expect(texturesFirst(drawTargets)).toBe(true);
    expect(canvasDraws(drawTargets)).toBe(4);
    compositor.destroy();
  });

  it("a flush of cache hits draws into the canvas only", () => {
    const { gl, drawTargets } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instances = Array.from({ length: 3 }, () =>
      compositor.register({ canvas: createStub2dCanvas().canvas }),
    );
    const inputs = instances.map((_, index) => makeDrawInput({ sceneKey: `s${index}` }));
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    drawTargets.length = 0;
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    expect(drawTargets).toEqual([null, null, null]);
    compositor.destroy();
  });

  it("an instance whose blur fails gets no glass pass and no copy; the others get both", () => {
    const { gl, drawTargets } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const badScene = document.createElement("canvas");
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args[5] === badScene) throw new Error("tainted canvas");
      original(...args);
    };
    const good = createStub2dCanvas();
    const bad = createStub2dCanvas();
    compositor.register({ canvas: good.canvas }).update(makeDrawInput({ sceneKey: "good" }));
    compositor.register({ canvas: bad.canvas }).update(makeDrawInput({ scene: badScene, sceneKey: "bad" }));
    compositor.flush();
    expect(canvasDraws(drawTargets)).toBe(1);
    expect(good.drawImageCalls.length).toBe(1);
    expect(bad.drawImageCalls.length).toBe(0);
    compositor.destroy();
  });

  it("tells an instance each time glass is copied into its canvas, after the copy, and only then", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const first = createStub2dCanvas();
    const second = createStub2dCanvas();
    const quiet = createStub2dCanvas();
    const copiesAtDraw: number[] = [];
    const onFirst = vi.fn(() => copiesAtDraw.push(first.drawImageCalls.length));
    const onSecond = vi.fn();
    const a = compositor.register({ canvas: first.canvas, onDraw: onFirst });
    const b = compositor.register({ canvas: second.canvas, onDraw: onSecond });
    // One that never asks to be told, and one that is never drawn.
    compositor.register({ canvas: quiet.canvas }).update(makeDrawInput({ sceneKey: "quiet" }));
    const idle = vi.fn();
    compositor.register({ canvas: createStub2dCanvas().canvas, onDraw: idle });

    a.update(makeDrawInput({ sceneKey: "a" }));
    b.update(makeDrawInput({ sceneKey: "b" }));
    // Queued is not drawn.
    expect(onFirst).not.toHaveBeenCalled();
    compositor.flush();
    expect(onFirst).toHaveBeenCalledTimes(1);
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(copiesAtDraw).toEqual([first.drawImageCalls.length]);
    expect(first.drawImageCalls.length).toBeGreaterThan(0);

    // Only the instance that is drawn again hears again.
    a.update(makeDrawInput({ sceneKey: "a2" }));
    compositor.flush();
    expect(onFirst).toHaveBeenCalledTimes(2);
    expect(onSecond).toHaveBeenCalledTimes(1);
    expect(idle).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("an instance whose glass pass fails says nothing of a draw: only its fallback hears", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const badScene = document.createElement("canvas");
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args[5] === badScene) throw new Error("tainted canvas");
      original(...args);
    };
    const bad = createStub2dCanvas();
    const onDraw = vi.fn();
    const onFallback = vi.fn();
    compositor
      .register({ canvas: bad.canvas, onDraw, onFallback })
      .update(makeDrawInput({ scene: badScene, sceneKey: "bad" }));
    compositor.flush();
    expect(onDraw).not.toHaveBeenCalled();
    expect(onFallback).toHaveBeenCalledTimes(1);
    compositor.destroy();
  });

  it("an instance whose glass pass fails is rejected without taking the others down", () => {
    const { gl, textures } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    // A map of a size no other test input uses, so its upload can be told apart.
    const badMap = makeMap(7);
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args.length === 9 && args[3] === 7 && args[8] !== null) throw new Error("bad map upload");
      original(...args);
    };
    const good = createStub2dCanvas();
    const bad = createStub2dCanvas();
    const onBadFallback = vi.fn();
    compositor.register({ canvas: good.canvas }).update(makeDrawInput({ sceneKey: "good" }));
    compositor
      .register({ canvas: bad.canvas, onFallback: onBadFallback })
      .update(makeDrawInput({ map: badMap, sceneKey: "bad" }));
    expect(() => compositor.flush()).not.toThrow();
    expect(good.drawImageCalls.length).toBe(1);
    expect(bad.drawImageCalls.length).toBe(0);
    expect(onBadFallback).toHaveBeenCalledTimes(1);
    // Its scene and the map texture that failed to upload were both released.
    expect(textures.deleted.length).toBe(2);
    compositor.destroy();
    expect(new Set(textures.deleted).size).toBe(textures.created.length);
  });
});

describe("copying into the visible canvases", () => {
  it("issues every GL draw of the flush before the first copy", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    // Interleaving draws and copies is what made the old compositor resolve
    // the GL canvas once per instance.
    const order: string[] = [];
    const stub = gl as unknown as { drawArrays: (...args: unknown[]) => void };
    const drawArrays = stub.drawArrays;
    stub.drawArrays = (...args: unknown[]) => {
      order.push("draw");
      drawArrays(...args);
    };
    const targets = Array.from({ length: 6 }, () => createStub2dCanvas(() => order.push("copy")));
    const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));

    instances.forEach((instance, index) => instance.update(makeDrawInput({ sceneKey: `s${index}` })));
    compositor.flush();

    expect(order.filter((entry) => entry === "copy").length).toBe(6);
    const firstCopy = order.indexOf("copy");
    expect(firstCopy).toBeGreaterThan(0);
    expect(order.slice(firstCopy).every((entry) => entry === "copy")).toBe(true);
    // Every copy reads the shared GL canvas itself.
    for (const target of targets) expect(target.drawImageCalls[0][0]).toBe(glCanvas);

    // Same again on the next flush.
    order.length = 0;
    instances.forEach((instance, index) => instance.update(makeDrawInput({ sceneKey: `t${index}` })));
    compositor.flush();
    const nextFirstCopy = order.indexOf("copy");
    expect(order.slice(nextFirstCopy).every((entry) => entry === "copy")).toBe(true);
    expect(order.filter((entry) => entry === "copy").length).toBe(6);
    compositor.destroy();
  });

  it("replaces the target's pixels with 'copy' compositing instead of clearing first", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeSizedInput(40, 30));
    compositor.flush();
    instance.update(makeSizedInput(40, 30));
    compositor.flush();

    expect(target.compositeAtDraw).toEqual(["copy", "copy"]);
    expect(target.clearRect).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("re-applies 'copy' after a resize resets the 2D context state", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    instance.update(makeSizedInput(40, 30));
    compositor.flush();
    // The stub (like a real canvas) drops back to "source-over" on resize.
    instance.update(makeSizedInput(80, 30));
    compositor.flush();
    instance.update(makeSizedInput(80, 60));
    compositor.flush();

    expect(target.compositeAtDraw).toEqual(["copy", "copy", "copy"]);
    expect([target.canvas.width, target.canvas.height]).toEqual([80, 60]);
    compositor.destroy();
  });

  it("re-applies 'copy' when someone else reset the 2D context between frames", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    const input = makeDrawInput();
    instance.update(input);
    compositor.flush();

    // The canvas's owner assigns its width (same value): that still resets
    // the context state, without the compositor resizing anything.
    target.canvas.width = target.canvas.width;
    instance.update(input);
    compositor.flush();
    // Or sets a mode of its own.
    target.canvas.getContext("2d")!.globalCompositeOperation = "source-over";
    instance.update(input);
    compositor.flush();

    expect(target.compositeAtDraw).toEqual(["copy", "copy", "copy"]);
    compositor.destroy();
  });

  it("does not resize a target that already has the output size", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    instance.update(makeSizedInput(40, 30));
    compositor.flush();

    const setWidth = vi.fn();
    Object.defineProperty(target.canvas, "width", {
      configurable: true,
      get: () => 40,
      set: setWidth,
    });
    instance.update(makeSizedInput(40, 30));
    compositor.flush();
    expect(setWidth).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("returns false for a target without a 2D context", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(null);
    const instance = compositor.register({ canvas });
    expect(instance.update(makeDrawInput())).toBe(false);
    compositor.destroy();
  });

  it("looks the target's 2D context up once, not on every draw", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    for (let i = 0; i < 5; i += 1) {
      instance.update(makeDrawInput());
      compositor.flush();
    }
    expect(vi.mocked(target.canvas.getContext)).toHaveBeenCalledTimes(1);
    compositor.destroy();
  });
});

describe("failures", () => {
  it("one instance whose draw throws does not take the rest of the batch down", () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const badScene = document.createElement("canvas");
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args[5] === badScene) throw new Error("tainted canvas");
      original(...args);
    };

    const good = createStub2dCanvas();
    const bad = createStub2dCanvas();
    const alsoGood = createStub2dCanvas();
    const onBadFallback = vi.fn();
    const onGoodFallback = vi.fn();
    compositor.register({ canvas: good.canvas, onFallback: onGoodFallback }).update(makeDrawInput());
    compositor
      .register({ canvas: bad.canvas, onFallback: onBadFallback })
      .update(makeDrawInput({ scene: badScene, sceneKey: "bad" }));
    compositor
      .register({ canvas: alsoGood.canvas, onFallback: onGoodFallback })
      .update(makeDrawInput({ sceneKey: "also-good" }));

    expect(() => compositor.flush()).not.toThrow();
    expect(good.drawImageCalls.length).toBe(1);
    expect(alsoGood.drawImageCalls.length).toBe(1);
    // The broken one keeps its previous pixels and goes to its fallback.
    expect(bad.drawImageCalls.length).toBe(0);
    expect(onBadFallback).toHaveBeenCalledTimes(1);
    expect(onGoodFallback).not.toHaveBeenCalled();
    expect(compositor.isAvailable()).toBe(true);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 2 });
    compositor.destroy();
  });

  it("re-blurs after a failed draw instead of trusting a half-prepared scene", () => {
    const { gl, texImages, textures } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    let failNext = false;
    stub.texImage2D = (...args: unknown[]) => {
      if (failNext) {
        failNext = false;
        throw new Error("upload failed");
      }
      original(...args);
    };
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    const input = makeDrawInput();
    instance.update(input);
    compositor.flush();

    // Same key, different blur: a miss whose upload fails part-way.
    failNext = true;
    instance.update({ ...input, lens: { ...input.lens, blur: input.lens.blur + 4 } });
    compositor.flush();

    // The half-prepared scene was released, not kept.
    expect(textures.deleted.length).toBe(1);

    // Back to the original input: its key matches what the cache last held
    // successfully, but the blurred scene was touched, so it must re-blur.
    const uploadsBefore = sceneUploads(texImages).length;
    instance.update(input);
    compositor.flush();
    expect(sceneUploads(texImages).length - uploadsBefore).toBe(1);
    expect(target.drawImageCalls.length).toBe(2);
    compositor.destroy();
  });

  it("a failed draw costs only that instance its blurred scene", () => {
    const { gl, texImages } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const badScene = document.createElement("canvas");
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args[5] === badScene) throw new Error("tainted canvas");
      original(...args);
    };
    const good = compositor.register({ canvas: createStub2dCanvas().canvas });
    const bad = compositor.register({ canvas: createStub2dCanvas().canvas });
    const goodInput = makeDrawInput({ sceneKey: "good" });
    good.update(goodInput);
    bad.update(makeDrawInput({ scene: badScene, sceneKey: "bad" }));
    compositor.flush();
    resetGlassPerfCounters();
    const uploadsBefore = sceneUploads(texImages).length;

    good.update(goodInput);
    compositor.flush();
    expect(getGlassPerfSnapshot().blur).toEqual({ cacheHits: 1, cacheMisses: 0 });
    expect(sceneUploads(texImages).length).toBe(uploadsBefore);
    compositor.destroy();
  });

  it("an update made from a fallback handler during a flush is drawn in the next flush", async () => {
    const { gl } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const badScene = document.createElement("canvas");
    const stub = gl as unknown as { texImage2D: (...args: unknown[]) => void };
    const original = stub.texImage2D;
    stub.texImage2D = (...args: unknown[]) => {
      if (args[5] === badScene) throw new Error("tainted canvas");
      original(...args);
    };

    const late = createStub2dCanvas();
    const lateInstance = compositor.register({ canvas: late.canvas });
    const bad = compositor.register({
      canvas: createStub2dCanvas().canvas,
      onFallback: () => {
        lateInstance.update(makeDrawInput({ sceneKey: "late" }));
        // Re-entrant flush is a no-op rather than a nested draw.
        compositor.flush();
      },
    });
    bad.update(makeDrawInput({ scene: badScene, sceneKey: "bad" }));
    compositor.flush();

    expect(late.drawImageCalls.length).toBe(0);
    await Promise.resolve();
    expect(late.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });
});

describe("context loss", () => {
  it("update fails while lost; restore re-renders every instance in one flush", () => {
    const { gl, calls } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const a = createStub2dCanvas();
    const b = createStub2dCanvas();
    const idle = createStub2dCanvas();
    const instanceA = compositor.register({ canvas: a.canvas });
    const instanceB = compositor.register({ canvas: b.canvas });
    compositor.register({ canvas: idle.canvas });
    instanceA.update(makeDrawInput());
    instanceB.update(makeDrawInput({ sceneKey: "scene-b" }));
    compositor.flush();
    resetGlassPerfCounters();
    const lostBefore = getGlassPerfSnapshot().webglContexts.lost;

    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    expect(instanceA.update(makeDrawInput())).toBe(false);
    expect(instanceA.invalidate()).toBe(false);
    expect(compositor.isAvailable()).toBe(true); // lost, not failed
    expect(getGlassPerfSnapshot().webglContexts.lost).toBe(lostBefore + 1);

    const drawsBeforeRestore = count(calls, "drawArrays");
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    // The stored inputs were re-rendered and re-blitted automatically, in
    // one flush; the instance that never drew is left alone.
    expect(count(calls, "drawArrays")).toBeGreaterThan(drawsBeforeRestore);
    expect(a.drawImageCalls.length).toBe(2);
    expect(b.drawImageCalls.length).toBe(2);
    expect(idle.drawImageCalls.length).toBe(0);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 2 });

    expect(instanceA.update(makeDrawInput())).toBe(true);
    compositor.destroy();
  });

  it("drops a queued draw when the context is lost before the flush, then redraws it on restore", () => {
    const { gl, calls } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });

    expect(instance.update(makeSizedInput(48, 28))).toBe(true);
    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    const total = calls.length;
    compositor.flush();
    expect(calls.length).toBe(total);
    expect(target.drawImageCalls.length).toBe(0);

    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(target.drawImageCalls.length).toBe(1);
    expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 48, 28]);
    compositor.destroy();
  });

  it("notices a loss reported by isContextLost() before the lost event arrives", () => {
    const { gl, setContextLost } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    setContextLost(true);
    expect(instance.update(makeDrawInput())).toBe(false);
    compositor.destroy();
  });

  it("leaves the visible canvases untouched when the context dies mid-flush", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    instance.update(makeSizedInput(48, 28));
    compositor.flush();
    expect(target.drawImageCalls.length).toBe(1);

    // Alive for update() and the start of the flush, dead after the draws.
    let checks = 0;
    (gl as unknown as { isContextLost: () => boolean }).isContextLost = () => {
      checks += 1;
      return checks > 2;
    };
    expect(instance.update(makeSizedInput(96, 56))).toBe(true);
    compositor.flush();

    // No blit, and the target was not even resized.
    expect(target.drawImageCalls.length).toBe(1);
    expect([target.canvas.width, target.canvas.height]).toEqual([48, 28]);
    expect(instance.invalidate()).toBe(false);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 1 });

    // Restore redraws the input that never reached the screen.
    (gl as unknown as { isContextLost: () => boolean }).isContextLost = () => false;
    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(target.drawImageCalls.length).toBe(2);
    expect(destRect(target.drawImageCalls[1])).toEqual([0, 0, 96, 56]);
    compositor.destroy();
  });

  it("fails permanently after repeated losses and fans out onFallback", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const onFallback = vi.fn();
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas, onFallback });
    instance.update(makeDrawInput());
    compositor.flush();

    for (let i = 0; i < 3; i += 1) {
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    }

    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(compositor.isAvailable()).toBe(false);
    // The third restore is ignored: two redraws after the first draw.
    expect(target.drawImageCalls.length).toBe(3);
    expect(instance.update(makeDrawInput())).toBe(false);
    // New registrations on a failed compositor get the fallback immediately.
    const lateFallback = vi.fn();
    const late = compositor.register({ canvas: createStub2dCanvas().canvas, onFallback: lateFallback });
    expect(lateFallback).toHaveBeenCalledTimes(1);
    expect(late.update(makeDrawInput())).toBe(false);
    compositor.destroy();
  });

  it("forgets losses that are older than the loss window", () => {
    vi.useFakeTimers();
    try {
      const { gl } = createStubGl();
      const glCanvas = createStubGlCanvas(gl);
      const compositor = createGlassCompositor({ canvas: glCanvas })!;
      const onFallback = vi.fn();
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback });

      for (let i = 0; i < 6; i += 1) {
        glCanvas.dispatchEvent(new Event("webglcontextlost"));
        glCanvas.dispatchEvent(new Event("webglcontextrestored"));
        vi.advanceTimersByTime(31_000);
      }
      expect(onFallback).not.toHaveBeenCalled();
      expect(compositor.isAvailable()).toBe(true);
      compositor.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails permanently when the resources cannot be rebuilt on restore", () => {
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const onFallback = vi.fn();
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas, onFallback });
    instance.update(makeDrawInput());
    compositor.flush();

    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    (gl as unknown as { createProgram: () => unknown }).createProgram = () => {
      throw new Error("still broken");
    };
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(compositor.isAvailable()).toBe(false);
    expect(target.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });

  it("drops queued draws when it fails permanently", () => {
    const { gl, calls } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    instance.update(makeDrawInput());
    for (let i = 0; i < 3; i += 1) glCanvas.dispatchEvent(new Event("webglcontextlost"));
    expect(compositor.isAvailable()).toBe(false);

    const total = calls.length;
    compositor.flush();
    expect(calls.length).toBe(total);
    expect(target.drawImageCalls.length).toBe(0);
    compositor.destroy();
  });
});

describe("destroy", () => {
  it("releases GL resources and is idempotent", () => {
    const { gl, calls } = createStubGl();
    const before = getGlassPerfSnapshot().webglContexts;
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    instance.update(makeDrawInput());
    compositor.flush();
    expect(getGlassPerfSnapshot().webglContexts.active).toBe(before.active + 1);

    compositor.destroy();
    expect(count(calls, "deleteProgram")).toBe(3);
    expect(count(calls, "loseContext")).toBe(1);
    expect(compositor.isAvailable()).toBe(false);
    expect(compositor.instanceCount).toBe(0);
    const after = getGlassPerfSnapshot().webglContexts;
    expect(after.created - before.created).toBe(1);
    expect(after.destroyed - before.destroyed).toBe(1);
    expect(after.active).toBe(before.active);

    const total = calls.length;
    compositor.destroy();
    expect(calls.length).toBe(total);
    expect(instance.update(makeDrawInput())).toBe(false);
  });

  it("drops queued draws: a pending microtask flush does nothing", async () => {
    const { gl, calls } = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
    const target = createStub2dCanvas();
    compositor.register({ canvas: target.canvas }).update(makeDrawInput());
    compositor.destroy();

    const total = calls.length;
    await Promise.resolve();
    compositor.flush();
    expect(calls.length).toBe(total);
    expect(target.drawImageCalls.length).toBe(0);
  });

  it("ignores context events after it is destroyed", () => {
    const { gl, calls } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    compositor.destroy();
    const total = calls.length;
    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(calls.length).toBe(total);
  });
});

describe("GPU timing", () => {
  function setup(options: { timerQueries: boolean }) {
    const stub = createStubGl(options);
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const draw = () => {
      instance.update(makeDrawInput());
      compositor.flush();
    };
    return { ...stub, glCanvas, compositor, draw };
  }

  it("is off by default: no queries are created", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    draw();
    draw();
    expect(timer.created).toBe(0);
    expect(getGlassPerfSnapshot().gpu.samples).toBe(0);
    compositor.destroy();
  });

  it("wraps each flush in one query and reports the result on a later flush", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    timer.resultNanoseconds = 2_500_000;

    draw();
    expect([timer.created, timer.begun, timer.ended]).toEqual([1, 1, 1]);
    // Results are only readable a task or more later.
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 0, samples: 0, supported: true });

    draw();
    expect([timer.created, timer.begun, timer.ended, timer.deleted]).toEqual([2, 2, 2, 1]);
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 2.5, samples: 1, supported: true });

    draw();
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 5, samples: 2, supported: true });
    compositor.destroy();
  });

  it("keeps waiting for a result that is not ready, up to a cap of pending queries", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    timer.resultAvailable = false;

    for (let i = 0; i < 12; i += 1) draw();
    // Eight queries pending; further flushes go untimed instead of piling up.
    expect(timer.created).toBe(8);
    expect(timer.deleted).toBe(0);
    expect(getGlassPerfSnapshot().gpu.samples).toBe(0);

    timer.resultAvailable = true;
    draw();
    expect(getGlassPerfSnapshot().gpu.samples).toBe(8);
    expect(timer.deleted).toBe(8);
    expect(timer.created).toBe(9);
    compositor.destroy();
  });

  it("throws away measurements when the GPU reports a disjoint", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    draw();
    timer.disjoint = true;
    draw();
    expect(timer.deleted).toBe(1);
    expect(getGlassPerfSnapshot().gpu.samples).toBe(0);

    timer.disjoint = false;
    draw();
    expect(getGlassPerfSnapshot().gpu.samples).toBe(1);
    compositor.destroy();
  });

  it("reports unsupported, and draws normally, without the extension", () => {
    const { calls, compositor, draw } = setup({ timerQueries: false });
    setGlassGpuTimingEnabled(true);
    draw();
    draw();
    expect(getGlassPerfSnapshot().gpu).toEqual({ ms: 0, samples: 0, supported: false });
    expect(count(calls, "beginQuery")).toBe(0);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 2, instances: 2 });
    compositor.destroy();
  });

  it("does not time a flush that draws nothing", () => {
    const { timer, compositor } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    compositor.flush();
    expect(timer.created).toBe(0);
    compositor.destroy();
  });

  it("forgets queries from a lost context and probes again after restore", () => {
    const { timer, glCanvas, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    draw();
    glCanvas.dispatchEvent(new Event("webglcontextlost"));
    glCanvas.dispatchEvent(new Event("webglcontextrestored"));
    // The restore redraw starts a fresh query; the pre-loss one is never read.
    expect(timer.created).toBe(2);
    expect(timer.deleted).toBe(0);
    expect(getGlassPerfSnapshot().gpu.samples).toBe(0);
    draw();
    expect(getGlassPerfSnapshot().gpu.samples).toBe(1);
    compositor.destroy();
  });

  it("releases pending queries on destroy", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    timer.resultAvailable = false;
    draw();
    draw();
    compositor.destroy();
    expect(timer.deleted).toBe(2);
  });

  it("closes its query even when copying a frame out throws", () => {
    const stub = createStubGl({ timerQueries: true });
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(stub.gl) })!;
    let fail = true;
    const target = createStub2dCanvas(() => {
      if (fail) throw new Error("copy failed");
    });
    const instance = compositor.register({ canvas: target.canvas });
    setGlassGpuTimingEnabled(true);

    instance.update(makeDrawInput());
    expect(() => compositor.flush()).toThrow("copy failed");
    // A query left open would make every later beginQuery a GL error.
    expect([stub.timer.begun, stub.timer.ended]).toEqual([1, 1]);

    // The compositor is still usable afterwards.
    fail = false;
    instance.update(makeDrawInput());
    compositor.flush();
    expect([stub.timer.begun, stub.timer.ended]).toEqual([2, 2]);
    expect(target.drawImageCalls.length).toBe(2);
    compositor.destroy();
  });

  it("can be switched off again", () => {
    const { timer, compositor, draw } = setup({ timerQueries: true });
    setGlassGpuTimingEnabled(true);
    draw();
    setGlassGpuTimingEnabled(false);
    draw();
    draw();
    expect(timer.created).toBe(1);
    compositor.destroy();
  });
});

describe("getSharedGlassCompositor", () => {
  it("resolves to null in environments without WebGL2 and stays sticky", () => {
    expect(getSharedGlassCompositor()).toBeNull();
    expect(getSharedGlassCompositor()).toBeNull();
  });

  it("returns one shared compositor when WebGL2 is available", () => {
    const { gl } = createStubGl();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(function getContextMock(this: HTMLCanvasElement, type: string) {
        return type === "webgl2" ? (gl as never) : null;
      });

    const first = getSharedGlassCompositor();
    const second = getSharedGlassCompositor();
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    // Exactly one webgl2 context was requested for any number of consumers.
    const webgl2Requests = getContextSpy.mock.calls.filter(([type]) => type === "webgl2");
    expect(webgl2Requests.length).toBe(1);
  });

  it("re-probes after the retry backoff when creation failed", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    expect(getSharedGlassCompositor()).toBeNull();

    const { gl } = createStubGl();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
      this: HTMLCanvasElement,
      type: string,
    ) {
      return type === "webgl2" ? (gl as never) : null;
    });
    now.mockReturnValue(12_000);
    expect(getSharedGlassCompositor()).toBeNull(); // still inside the backoff
    now.mockReturnValue(15_001);
    expect(getSharedGlassCompositor()).not.toBeNull();
  });

  it("stays null once the shared compositor has failed permanently", () => {
    const { gl } = createStubGl();
    const canvases: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
      this: HTMLCanvasElement,
      type: string,
    ) {
      if (type !== "webgl2") return null;
      canvases.push(this);
      return gl as never;
    });
    expect(getSharedGlassCompositor()).not.toBeNull();
    for (let i = 0; i < 3; i += 1) canvases[0].dispatchEvent(new Event("webglcontextlost"));
    expect(getSharedGlassCompositor()).toBeNull();
    expect(canvases.length).toBe(1);
  });

  describe("with OffscreenCanvas", () => {
    function stubOffscreenCanvas(getContext: (type: string) => unknown) {
      const created: Array<{ width: number; height: number }> = [];
      class FakeOffscreenCanvas extends EventTarget {
        width: number;
        height: number;
        constructor(width: number, height: number) {
          super();
          this.width = width;
          this.height = height;
          created.push(this);
        }
        getContext(type: string) {
          return getContext(type);
        }
      }
      vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
      return created;
    }

    it("puts the shared context on an OffscreenCanvas when it offers WebGL2", () => {
      const { gl } = createStubGl();
      const created = stubOffscreenCanvas((type) => (type === "webgl2" ? gl : null));
      const domSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

      const compositor = getSharedGlassCompositor()!;
      expect(compositor).not.toBeNull();
      expect(created.length).toBe(1);
      expect(domSpy.mock.calls.filter(([type]) => type === "webgl2").length).toBe(0);

      // And that canvas is what gets drawn into and copied from.
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      compositor.flush();
      expect(target.drawImageCalls[0][0]).toBe(created[0]);
      expect(created[0].width).toBe(CANVAS_STEP);
    });

    it("falls back to a DOM canvas when the OffscreenCanvas has no WebGL2", () => {
      const { gl } = createStubGl();
      stubOffscreenCanvas(() => null);
      const domSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation(function getContextMock(this: HTMLCanvasElement, type: string) {
          return type === "webgl2" ? (gl as never) : null;
        });

      const compositor = getSharedGlassCompositor()!;
      expect(compositor).not.toBeNull();
      expect(domSpy.mock.calls.filter(([type]) => type === "webgl2").length).toBe(1);

      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      compositor.flush();
      expect(target.drawImageCalls[0][0]).toBeInstanceOf(HTMLCanvasElement);
    });

    it("falls back to a DOM canvas when constructing or querying the OffscreenCanvas throws", () => {
      const { gl } = createStubGl();
      stubOffscreenCanvas(() => {
        throw new Error("not supported");
      });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
        this: HTMLCanvasElement,
        type: string,
      ) {
        return type === "webgl2" ? (gl as never) : null;
      });
      expect(getSharedGlassCompositor()).not.toBeNull();
    });
  });
});

describe("building the shader programs in the background", () => {
  function setup() {
    vi.useFakeTimers();
    const stub = createStubGl({ parallelCompile: true });
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas })!;
    /** Lets the programs finish and the poll notice. */
    const finishBuild = () => {
      stub.compile.complete = true;
      vi.advanceTimersByTime(4);
    };
    return { ...stub, glCanvas, compositor, finishBuild };
  }
  /** Runs the microtask flush an `update()` schedules. */
  const microtask = () => Promise.resolve();

  it("is created without waiting for the programs", () => {
    const { compositor, compile } = setup();
    expect(compositor).not.toBeNull();
    expect(compositor.isAvailable()).toBe(true);
    expect(compositor.isReady()).toBe(false);
    expect(compile.statusQueries).toBe(0);
    compositor.destroy();
  });

  it("accepts updates while building and draws nothing yet", async () => {
    const { compositor, calls, compile } = setup();
    const target = createStub2dCanvas();
    const onFallback = vi.fn();
    const instance = compositor.register({ canvas: target.canvas, onFallback });

    // True: the caller must not switch to its CPU path.
    expect(instance.update(makeDrawInput())).toBe(true);
    await microtask();
    await microtask();
    expect(count(calls, "drawArrays")).toBe(0);
    expect(target.drawImageCalls.length).toBe(0);
    expect(compile.statusQueries).toBe(0);
    expect(onFallback).not.toHaveBeenCalled();

    // Not on later tasks either, for as long as the build takes.
    vi.advanceTimersByTime(500);
    expect(target.drawImageCalls.length).toBe(0);
    expect(compile.statusQueries).toBe(0);
    compositor.destroy();
  });

  it("leaves the visible canvas exactly as it was until the programs are done", async () => {
    const { compositor } = setup();
    const target = createStub2dCanvas();
    const before = [target.canvas.width, target.canvas.height];
    compositor.register({ canvas: target.canvas }).update(makeDrawInput());
    await microtask();
    vi.advanceTimersByTime(100);
    expect([target.canvas.width, target.canvas.height]).toEqual(before);
    expect(target.clearRect).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("draws everything that was queued, in one flush, as soon as the programs are done", async () => {
    const { compositor, finishBuild } = setup();
    const targets = [createStub2dCanvas(), createStub2dCanvas(), createStub2dCanvas()];
    const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
    instances.forEach((instance) => instance.update(makeDrawInput()));
    await microtask();

    finishBuild();
    expect(compositor.isReady()).toBe(true);
    for (const target of targets) expect(target.drawImageCalls.length).toBe(1);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 1, instances: 3 });
    compositor.destroy();
  });

  it("draws each instance once, with the last input it was given while building", async () => {
    const { compositor, finishBuild } = setup();
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    instance.update(makeSizedInput(40, 20));
    await microtask();
    vi.advanceTimersByTime(8);
    instance.update(makeSizedInput(60, 30));
    await microtask();
    instance.update(makeSizedInput(80, 44));

    finishBuild();
    expect(target.drawImageCalls.length).toBe(1);
    expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 80, 44]);
    compositor.destroy();
  });

  it("goes back to drawing in the update's own microtask once ready", async () => {
    const { compositor, finishBuild } = setup();
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    finishBuild();
    instance.update(makeDrawInput());
    expect(target.drawImageCalls.length).toBe(0);
    await microtask();
    expect(target.drawImageCalls.length).toBe(1);
    // The poll is over: no timer is left running.
    expect(vi.getTimerCount()).toBe(0);
    compositor.destroy();
  });

  it("does not draw an instance destroyed while building", async () => {
    const { compositor, calls, finishBuild } = setup();
    const kept = createStub2dCanvas();
    const gone = createStub2dCanvas();
    compositor.register({ canvas: kept.canvas }).update(makeDrawInput());
    const doomed = compositor.register({ canvas: gone.canvas });
    doomed.update(makeDrawInput());
    doomed.destroy();
    await microtask();
    finishBuild();
    expect(kept.drawImageCalls.length).toBe(1);
    expect(gone.drawImageCalls.length).toBe(0);
    expect(count(calls, "drawArrays")).toBeGreaterThan(0);
    compositor.destroy();
  });

  it("an instance registered while building can be invalidated like any other", async () => {
    const { compositor, finishBuild } = setup();
    const target = createStub2dCanvas();
    const instance = compositor.register({ canvas: target.canvas });
    expect(instance.invalidate()).toBe(false);
    instance.update(makeDrawInput());
    expect(instance.invalidate()).toBe(true);
    finishBuild();
    expect(target.drawImageCalls.length).toBe(1);
    compositor.destroy();
  });

  it("still rejects an input it could never draw while building", () => {
    const { compositor } = setup();
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    expect(instance.update(makeSizedInput(5000, 20))).toBe(false);
    compositor.destroy();
  });

  describe("flush()", () => {
    it("waits for the programs and draws now", () => {
      const { compositor, compile } = setup();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      compositor.flush();
      expect(target.drawImageCalls.length).toBe(1);
      expect(compositor.isReady()).toBe(true);
      // The wait: one status read per program a rect shape needs.
      expect(compile.statusQueries).toBe(3);
      // The poll for those is over. What is left watches the merged program,
      // which nothing waited for; nothing is drawn a second time.
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(100);
      expect(target.drawImageCalls.length).toBe(1);
      expect(compile.statusQueries).toBe(3);
      compile.complete = true;
      vi.advanceTimersByTime(4);
      expect(vi.getTimerCount()).toBe(0);
      expect(target.drawImageCalls.length).toBe(1);
      compositor.destroy();
    });

    it("with nothing queued does not wait for anything", () => {
      const { compositor, compile } = setup();
      compositor.flush();
      expect(compile.statusQueries).toBe(0);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("that finds the programs failed sends every instance to its fallback", () => {
      const { compositor, compile, calls } = setup();
      compile.linkOk = false;
      const onFallback = vi.fn();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas, onFallback }).update(makeDrawInput());
      compositor.flush();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(target.drawImageCalls.length).toBe(0);
      expect(count(calls, "drawArrays")).toBe(0);
      expect(compositor.isAvailable()).toBe(false);
      compositor.destroy();
    });
  });

  describe("isReady() and whenReady()", () => {
    it("whenReady() resolves true when the programs are done, not before", async () => {
      const { compositor, finishBuild } = setup();
      let answer: boolean | null = null;
      void compositor.whenReady().then((ready) => {
        answer = ready;
      });
      await microtask();
      vi.advanceTimersByTime(50);
      await microtask();
      expect(answer).toBeNull();
      finishBuild();
      await microtask();
      expect(answer).toBe(true);
      compositor.destroy();
    });

    it("everything queued is already drawn when whenReady() resolves", async () => {
      const { compositor, finishBuild } = setup();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      let drawnWhenResolved = -1;
      void compositor.whenReady().then(() => {
        drawnWhenResolved = target.drawImageCalls.length;
      });
      finishBuild();
      await microtask();
      expect(drawnWhenResolved).toBe(1);
      compositor.destroy();
    });

    it("answers every waiter, and at once when already ready", async () => {
      const { compositor, finishBuild } = setup();
      const early = [compositor.whenReady(), compositor.whenReady()];
      finishBuild();
      expect(await Promise.all(early)).toEqual([true, true]);
      expect(await compositor.whenReady()).toBe(true);
      compositor.destroy();
    });

    it("resolves true when a flush() did the waiting", async () => {
      const { compositor } = setup();
      const ready = compositor.whenReady();
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(makeDrawInput());
      compositor.flush();
      expect(await ready).toBe(true);
      compositor.destroy();
    });

    it("resolves false when the programs fail", async () => {
      const { compositor, compile } = setup();
      const ready = compositor.whenReady();
      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(await ready).toBe(false);
      expect(await compositor.whenReady()).toBe(false);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("resolves false when the compositor is destroyed first", async () => {
      const { compositor } = setup();
      const ready = compositor.whenReady();
      compositor.destroy();
      expect(await ready).toBe(false);
      expect(await compositor.whenReady()).toBe(false);
      expect(compositor.isReady()).toBe(false);
    });

    it("resolves false when the context is lost first, rather than wait for a restore", async () => {
      const { compositor, glCanvas } = setup();
      const ready = compositor.whenReady();
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(await ready).toBe(false);
      // Still lost and nothing building: answers at once.
      expect(await compositor.whenReady()).toBe(false);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("is ready on return where the browser cannot report progress", async () => {
      const { gl, compile } = createStubGl();
      const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl) })!;
      expect(compositor.isReady()).toBe(true);
      expect(await compositor.whenReady()).toBe(true);
      // One status read per program, not one per shader as well.
      expect(compile.statusQueries).toBe(3);
      compositor.destroy();
    });
  });

  describe("programs that fail to build", () => {
    it("send every instance to its fallback and make the compositor unavailable", async () => {
      const { compositor, compile, calls } = setup();
      const fallbacks = [vi.fn(), vi.fn()];
      const targets = [createStub2dCanvas(), createStub2dCanvas()];
      const instances = targets.map((target, i) =>
        compositor.register({ canvas: target.canvas, onFallback: fallbacks[i] }),
      );
      instances.forEach((instance) => instance.update(makeDrawInput()));
      await microtask();

      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(4);
      for (const fallback of fallbacks) expect(fallback).toHaveBeenCalledTimes(1);
      for (const target of targets) expect(target.drawImageCalls.length).toBe(0);
      expect(compositor.isAvailable()).toBe(false);
      expect(instances[0].update(makeDrawInput())).toBe(false);
      // Released, not leaked (the merged program started alongside too);
      // and the poll is over.
      expect(count(calls, "deleteProgram")).toBe(4);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("an instance registered after the failure is sent to its fallback at once", () => {
      const { compositor, compile } = setup();
      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(0);
      const onFallback = vi.fn();
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback });
      expect(onFallback).toHaveBeenCalledTimes(1);
      compositor.destroy();
    });

    it("the shared compositor then stays null, so nodes use the CPU path", () => {
      vi.useFakeTimers();
      const { gl, compile } = createStubGl({ parallelCompile: true });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContextMock(
        this: HTMLCanvasElement,
        type: string,
      ) {
        return type === "webgl2" ? (gl as never) : null;
      });
      expect(getSharedGlassCompositor()).not.toBeNull();
      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(getSharedGlassCompositor()).toBeNull();
    });

    it("where the browser cannot report progress, creation returns null as before", () => {
      const { gl, compile, calls } = createStubGl();
      compile.linkOk = false;
      expect(createGlassCompositor({ canvas: createStubGlCanvas(gl) })).toBeNull();
      expect(count(calls, "deleteProgram")).toBe(3);
    });
  });

  describe("context loss", () => {
    it("lost while building: the build is abandoned and nobody is sent to a fallback", async () => {
      const { compositor, glCanvas, compile, calls } = setup();
      const onFallback = vi.fn();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas, onFallback });
      instance.update(makeDrawInput());
      await microtask();

      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(vi.getTimerCount()).toBe(0);
      compile.complete = true;
      vi.advanceTimersByTime(100);
      expect(count(calls, "drawArrays")).toBe(0);
      expect(target.drawImageCalls.length).toBe(0);
      expect(onFallback).not.toHaveBeenCalled();
      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("a context that reads as lost before its event arrives is not mistaken for a finished build", async () => {
      const { compositor, compile, setContextLost } = setup();
      const onFallback = vi.fn();
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback }).update(makeDrawInput());
      await microtask();
      compile.complete = true;
      setContextLost(true);
      vi.advanceTimersByTime(40);
      expect(onFallback).not.toHaveBeenCalled();
      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("restored: builds again in the background, then redraws every instance from its last input", async () => {
      const { compositor, glCanvas, compile, finishBuild } = setup();
      const targets = [createStub2dCanvas(), createStub2dCanvas()];
      const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
      finishBuild();
      instances.forEach((instance) => instance.update(makeDrawInput()));
      await microtask();
      for (const target of targets) expect(target.drawImageCalls.length).toBe(1);

      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      compile.complete = false;
      const queries = compile.statusQueries;
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      // Rebuilding: nothing waited for, nothing drawn, pixels kept.
      expect(compile.statusQueries).toBe(queries);
      expect(compositor.isReady()).toBe(false);
      for (const target of targets) expect(target.drawImageCalls.length).toBe(1);

      finishBuild();
      expect(compositor.isReady()).toBe(true);
      for (const target of targets) expect(target.drawImageCalls.length).toBe(2);
      compositor.destroy();
    });

    it("an update during the rebuild is queued, not refused", async () => {
      const { compositor, glCanvas, compile, finishBuild } = setup();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas });
      finishBuild();
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(instance.update(makeDrawInput())).toBe(false);
      compile.complete = false;
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(instance.update(makeSizedInput(50, 30))).toBe(true);
      finishBuild();
      expect(target.drawImageCalls.length).toBe(1);
      expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 50, 30]);
      compositor.destroy();
    });

    it("whenReady() asked during the rebuild resolves when it is done", async () => {
      const { compositor, glCanvas, compile, finishBuild } = setup();
      finishBuild();
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      compile.complete = false;
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      const ready = compositor.whenReady();
      finishBuild();
      expect(await ready).toBe(true);
      compositor.destroy();
    });

    it("a rebuild that fails sends every instance to its fallback", () => {
      const { compositor, glCanvas, compile, finishBuild } = setup();
      const onFallback = vi.fn();
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback });
      finishBuild();
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      compile.complete = false;
      compile.linkOk = false;
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(onFallback).not.toHaveBeenCalled();
      finishBuild();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(compositor.isAvailable()).toBe(false);
      compositor.destroy();
    });

    it("a second loss during the rebuild abandons that build too", () => {
      const { compositor, glCanvas, compile, calls, finishBuild } = setup();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      finishBuild();
      const drawn = target.drawImageCalls.length;
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      compile.complete = false;
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      const draws = count(calls, "drawArrays");
      compile.complete = true;
      vi.advanceTimersByTime(100);
      expect(count(calls, "drawArrays")).toBe(draws);
      expect(target.drawImageCalls.length).toBe(drawn);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });
  });

  describe("destroy()", () => {
    it("while building releases the programs and stops the poll", async () => {
      const { compositor, compile, calls } = setup();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(makeDrawInput());
      await microtask();
      compositor.destroy();
      // The first three and the merged program started alongside them.
      expect(count(calls, "deleteProgram")).toBe(4);
      expect(count(calls, "deleteShader")).toBe(6);
      expect(vi.getTimerCount()).toBe(0);
      compile.complete = true;
      vi.advanceTimersByTime(100);
      expect(target.drawImageCalls.length).toBe(0);
      expect(count(calls, "drawArrays")).toBe(0);
    });

    it("after a background build releases what a blocking one would", () => {
      const { compositor, calls, finishBuild } = setup();
      finishBuild();
      compositor.destroy();
      // One more than a blocking build: the merged program, built alongside.
      expect(count(calls, "deleteProgram")).toBe(4);
      expect(count(calls, "deleteBuffer")).toBe(1);
      expect(count(calls, "deleteVertexArray")).toBe(1);
      expect(count(calls, "loseContext")).toBe(1);
    });
  });

  it("reports the build in the perf snapshot", () => {
    const { compositor, finishBuild } = setup();
    expect(getGlassPerfSnapshot().programs.builds).toBe(0);
    vi.advanceTimersByTime(40);
    finishBuild();
    const { programs } = getGlassPerfSnapshot();
    expect(programs.builds).toBe(1);
    expect(programs.parallel).toBe(true);
    // The time the programs took in the background is not main-thread time.
    expect(programs.readyMs).toBeGreaterThanOrEqual(40);
    expect(programs.blockedMs).toBeLessThan(40);
    compositor.destroy();
  });
});

describe("one glass program per mask mode", () => {
  const kinds = (programs: Array<{ kind: string }>) => programs.map((program) => program.kind);
  /** Runs the microtask flush an `update()` schedules. */
  const microtask = () => Promise.resolve();
  const mergedInput = (overrides: Partial<WebglGlassDrawInput> = {}) =>
    makeDrawInput({ maskMode: "map", sceneKey: "merged", ...overrides });

  function setup(parallelCompile: boolean, options: Parameters<typeof createGlassCompositor>[0] = {}) {
    vi.useFakeTimers();
    const stub = createStubGl({ parallelCompile });
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, ...options })!;
    /** Kinds of the programs the shared canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    return { ...stub, glCanvas, compositor, glassDraws };
  }

  /**
   * The default where builds run in the background, at the point where the
   * first three programs are in use and the merged one, started alongside,
   * is still building.
   */
  function slowMerged() {
    const context = setup(true);
    context.compile.complete = true;
    // The first three: done, and taken into use on the first tick.
    vi.advanceTimersByTime(0);
    expect(context.compositor.isReady()).toBe(true);
    // The stub has one answer for every program: from here on, "not yet".
    context.compile.complete = false;
    context.compile.statusQueries = 0;
    const finishMerged = () => {
      context.compile.complete = true;
      // A build that has been going for a while is asked less often.
      vi.advanceTimersByTime(16);
    };
    return { ...context, finishMerged };
  }

  /** Started with the rect program only, which is not the default where builds run in the background. */
  const RECT_ONLY = { glassPrograms: ["rect"] } as const;

  /**
   * A compositor whose first programs are built, in a browser that builds
   * in the background, and which was told to leave the merged program
   * until a shape needs it.
   */
  function ready(options: Parameters<typeof createGlassCompositor>[0] = {}) {
    const context = setup(true, { ...RECT_ONLY, ...options });
    context.compile.complete = true;
    vi.advanceTimersByTime(0);
    expect(context.compositor.isReady()).toBe(true);
    context.compile.complete = false;
    context.compile.statusQueries = 0;
    /** Lets the program being built finish and the poll notice. */
    const finishProgram = () => {
      context.compile.complete = true;
      vi.advanceTimersByTime(4);
    };
    return { ...context, finishProgram };
  }

  describe("what is built with the compositor", () => {
    it("where building blocks: the rect program, which every glass node draws with, and not the merged one", () => {
      const { compositor, programs } = setup(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      compositor.destroy();
    });

    it("where builds run in the background: the merged program too, alongside the first three", () => {
      const { compositor, programs, compile } = setup(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      // The first three share a vertex shader; the merged program is a
      // build of its own, so readiness never has to wait for it.
      expect(compile.shaderTypes).toHaveLength(6);
      expect(compile.statusQueries).toBe(0);
      compositor.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });

    it("readiness does not wait for the merged program, which is taken into use when the browser reports it done", () => {
      const { compositor, compile } = setup(true);
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(compositor.isReady()).toBe(true);
      // Ready took one read per program it waits for.
      expect(compile.statusQueries).toBe(3);
      // The merged program: one more, on a later tick, asked only once the
      // browser said it was done. Then nothing is left running.
      vi.advanceTimersByTime(4);
      expect(compile.statusQueries).toBe(4);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("the merged program is never waited for while it builds, however long that takes", async () => {
      const { compositor, compile, finishMerged } = slowMerged();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas });
      for (let i = 0; i < 3; i += 1) {
        instance.update(makeDrawInput({ sceneKey: `k${i}` }));
        await microtask();
        vi.advanceTimersByTime(200);
      }
      // Rect shapes draw throughout, and nothing asked how the build went.
      expect(target.drawImageCalls).toHaveLength(3);
      expect(compile.statusQueries).toBe(0);
      finishMerged();
      expect(compile.statusQueries).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(target.drawImageCalls).toHaveLength(3);
      compositor.destroy();
    });

    it("a merged shape draws in its first microtask once that program is in use, with no build and no read", async () => {
      const { compositor, programs, compile, glassDraws, finishMerged } = slowMerged();
      finishMerged();
      compile.statusQueries = 0;
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(compile.statusQueries).toBe(0);
      expect(programs).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a merged shape queued before that program is done is drawn when it is", async () => {
      const { compositor, glassDraws, finishMerged } = slowMerged();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      expect(target.drawImageCalls).toHaveLength(0);
      finishMerged();
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a merged program that turns out not to build sends merged shapes to their fallback and leaves the rest drawing", async () => {
      const { compositor, compile, finishMerged } = slowMerged();
      compile.linkOk = false;
      finishMerged();
      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(true);
      const rect = createStub2dCanvas();
      const merged = createStub2dCanvas();
      const onFallback = vi.fn();
      compositor.register({ canvas: rect.canvas }).update(makeDrawInput());
      compositor.register({ canvas: merged.canvas, onFallback }).update(mergedInput());
      await microtask();
      expect(rect.drawImageCalls).toHaveLength(1);
      expect(merged.drawImageCalls).toHaveLength(0);
      expect(onFallback).toHaveBeenCalledTimes(1);
      compositor.destroy();
    });

    it("builds both again after a restored context", () => {
      const { compositor, glCanvas, programs } = setup(true);
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect", "merged"]);
      compositor.destroy();
    });

    it("can be told to start with the rect program only, wherever it runs", () => {
      const { compositor, programs } = setup(true, RECT_ONLY);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      compositor.destroy();
    });

    it("can be told to build both up front", async () => {
      const { compositor, programs, compile } = setup(true, { glassPrograms: ["rect", "merged"] });
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      const whenReady = compositor.whenReady();
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(await whenReady).toBe(true);
      // A merged instance then draws without any further build.
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      expect(target.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("builds a kind asked for twice only once", () => {
      const { compositor, programs } = setup(false, { glassPrograms: ["merged", "merged"] });
      expect(kinds(programs)).toEqual(["downsample", "blur", "merged"]);
      compositor.destroy();
    });
  });

  describe("where the browser cannot build in the background", () => {
    it("builds the merged program in the flush that first needs it, and draws with it", () => {
      const { compositor, programs, glassDraws } = setup(false);
      const rect = createStub2dCanvas();
      const merged = createStub2dCanvas();
      compositor.register({ canvas: rect.canvas }).update(makeDrawInput());
      compositor.register({ canvas: merged.canvas }).update(mergedInput());
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(glassDraws()).toEqual(["rect", "merged"]);
      expect(rect.drawImageCalls).toHaveLength(1);
      expect(merged.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("the microtask flush builds it too: there is nothing to wait for elsewhere", async () => {
      const { compositor, programs } = setup(false);
      const merged = createStub2dCanvas();
      compositor.register({ canvas: merged.canvas }).update(mergedInput());
      await microtask();
      expect(merged.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("builds it once however many instances and flushes use it", () => {
      const { compositor, programs } = setup(false);
      const instances = [0, 1, 2].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
      for (let flush = 0; flush < 3; flush += 1) {
        instances.forEach((instance, index) => instance.update(mergedInput({ sceneKey: `m${index}-${flush}` })));
        compositor.flush();
      }
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });
  });

  describe("where the browser builds in the background", () => {
    it("an instance that needs the merged program is accepted, and waits without anything waiting on the compiler", async () => {
      const { compositor, programs, compile, glassDraws } = ready();
      const target = createStub2dCanvas();
      const onFallback = vi.fn();
      const instance = compositor.register({ canvas: target.canvas, onFallback });
      expect(instance.update(mergedInput())).toBe(true);
      await microtask();
      await microtask();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(target.drawImageCalls).toHaveLength(0);
      expect(glassDraws()).toEqual([]);
      expect(compile.statusQueries).toBe(0);
      expect(onFallback).not.toHaveBeenCalled();
      // Not for as long as the build takes, either.
      vi.advanceTimersByTime(500);
      await microtask();
      expect(target.drawImageCalls).toHaveLength(0);
      expect(compile.statusQueries).toBe(0);
      compositor.destroy();
    });

    it("draws it as soon as the program is done, with the last input given", async () => {
      const { compositor, glassDraws, finishProgram, uniformCalls } = ready();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas });
      instance.update(mergedInput({ sceneWidth: 64 }));
      await microtask();
      instance.update(mergedInput({ sceneWidth: 80, sceneKey: "wider" }));
      await microtask();
      finishProgram();
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(lastUniform(uniformCalls, "u_sceneSize")).toEqual([80, 48]);
      // The poll is over.
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("rect instances of the same flush are drawn at once: only the one that needs the program waits", async () => {
      const { compositor, glassDraws, finishProgram } = ready();
      const rect = createStub2dCanvas();
      const merged = createStub2dCanvas();
      const rectInstance = compositor.register({ canvas: rect.canvas });
      compositor.register({ canvas: merged.canvas }).update(mergedInput());
      rectInstance.update(makeDrawInput());
      await microtask();
      expect(glassDraws()).toEqual(["rect"]);
      expect(rect.drawImageCalls).toHaveLength(1);
      expect(merged.drawImageCalls).toHaveLength(0);
      // And they keep drawing while it waits.
      rectInstance.update(makeDrawInput({ sceneKey: "next" }));
      await microtask();
      expect(rect.drawImageCalls).toHaveLength(2);
      finishProgram();
      expect(merged.drawImageCalls).toHaveLength(1);
      expect(glassDraws()).toEqual(["rect", "rect", "merged"]);
      compositor.destroy();
    });

    it("updates while waiting start no second build and no second poll", async () => {
      const { compositor, programs, compile } = ready();
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      for (let i = 0; i < 8; i += 1) {
        expect(instance.update(mergedInput({ sceneKey: `k${i}` }))).toBe(true);
        await microtask();
      }
      expect(programs).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(1);
      expect(compile.statusQueries).toBe(0);
      compositor.destroy();
    });

    it("a waiting instance does not keep the microtask flush spinning", async () => {
      const { compositor, compile } = ready();
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(mergedInput());
      await microtask();
      const asked = compile.completionQueries;
      for (let i = 0; i < 20; i += 1) await microtask();
      // Nothing asks about the build between timer ticks.
      expect(compile.completionQueries).toBe(asked);
      compositor.destroy();
    });

    it("flush() waits for the program and draws the waiting instance", async () => {
      const { compositor, compile, glassDraws } = ready();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      expect(target.drawImageCalls).toHaveLength(0);
      compositor.flush();
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      // It read the status of that one program without the browser saying "done".
      expect(compile.statusQueries).toBe(1);
      // The poll finds nothing left to do, and draws nothing twice.
      vi.advanceTimersByTime(1000);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("flush() with a first-time merged instance in the queue waits too", () => {
      const { compositor, glassDraws, programs } = ready();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("an instance destroyed while waiting is never drawn", async () => {
      const { compositor, glassDraws, finishProgram } = ready();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas });
      instance.update(mergedInput());
      await microtask();
      instance.destroy();
      finishProgram();
      expect(glassDraws()).toEqual([]);
      expect(target.drawImageCalls).toHaveLength(0);
      compositor.destroy();
    });

    it("an instance that switches back to a rect mask while waiting is drawn right away", async () => {
      const { compositor, glassDraws, finishProgram } = ready();
      const target = createStub2dCanvas();
      const instance = compositor.register({ canvas: target.canvas });
      instance.update(mergedInput());
      await microtask();
      instance.update(makeDrawInput());
      await microtask();
      expect(glassDraws()).toEqual(["rect"]);
      expect(target.drawImageCalls).toHaveLength(1);
      // The program arriving later redraws nothing: the instance no longer wants it.
      finishProgram();
      expect(target.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("the compositor stays ready throughout: readiness is about the programs it was built with", async () => {
      const { compositor } = ready();
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(mergedInput());
      await microtask();
      expect(compositor.isReady()).toBe(true);
      expect(await compositor.whenReady()).toBe(true);
      compositor.destroy();
    });

    it("destroying the compositor while an instance waits stops the poll and releases the program", async () => {
      const { compositor, programs, compile } = ready();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      compositor.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(programs.every((program) => program.deleted)).toBe(true);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(target.drawImageCalls).toHaveLength(0);
    });

    it("a context lost while an instance waits drops the build; the restore draws the instance again", async () => {
      const { compositor, glCanvas, programs, compile, glassDraws } = ready();
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      await microtask();
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(vi.getTimerCount()).toBe(0);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(target.drawImageCalls).toHaveLength(0);

      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      // The rebuild, then the merged program the instance still needs.
      vi.advanceTimersByTime(0);
      vi.advanceTimersByTime(8);
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(kinds(programs)).toEqual([
        "downsample",
        "blur",
        "rect",
        "merged",
        "downsample",
        "blur",
        "rect",
        "merged",
      ]);
      compositor.destroy();
    });
  });

  describe("a merged shape queued while the first programs are still building (compositor started with the rect program only)", () => {
    it("has its program started at once, to build alongside them", () => {
      const { compositor, programs, compile } = setup(true, RECT_ONLY);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      expect(instance.update(mergedInput())).toBe(true);
      // In the update itself: not a microtask or a timer later.
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      expect(compile.statusQueries).toBe(0);
      expect(compositor.isReady()).toBe(false);
      compositor.destroy();
    });

    it("is drawn in the first flush, together with the rect shapes, when everything is done by then", async () => {
      const { compositor, compile, glassDraws, programs } = setup(true, RECT_ONLY);
      const rect = createStub2dCanvas();
      const merged = createStub2dCanvas();
      compositor.register({ canvas: rect.canvas }).update(makeDrawInput());
      compositor.register({ canvas: merged.canvas }).update(mergedInput());
      await microtask();
      expect(glassDraws()).toEqual([]);
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(glassDraws()).toEqual(["rect", "merged"]);
      expect(rect.drawImageCalls).toHaveLength(1);
      expect(merged.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      // Nothing is left to wait for: the watch on the merged program finds
      // it in use on its next tick, draws nothing again, and ends.
      vi.advanceTimersByTime(4);
      expect(vi.getTimerCount()).toBe(0);
      expect(glassDraws()).toEqual(["rect", "merged"]);
      compositor.destroy();
    });

    it("starts one build however many merged shapes and updates there are", () => {
      const { compositor, programs } = setup(true, RECT_ONLY);
      const instances = [0, 1, 2].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
      for (let round = 0; round < 3; round += 1) {
        instances.forEach((instance, index) => instance.update(mergedInput({ sceneKey: `m${index}-${round}` })));
      }
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("a rect shape starts nothing: its program is one of the first", () => {
      const { compositor, programs } = setup(true, RECT_ONLY);
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(makeDrawInput());
      expect(programs).toHaveLength(3);
      compositor.destroy();
    });

    it("starts nothing when the compositor was told to build both", () => {
      const { compositor, programs } = setup(true, { glassPrograms: ["rect", "merged"] });
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(mergedInput());
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("invalidate() of a merged shape starts nothing new either", () => {
      const { compositor, programs } = setup(true, RECT_ONLY);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      instance.update(mergedInput());
      instance.invalidate();
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("flush() before anything is done waits for all four and draws the shape", () => {
      const { compositor, compile, glassDraws, programs } = setup(true, RECT_ONLY);
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      compositor.flush();
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      // One read per program.
      expect(compile.statusQueries).toBe(4);
      compositor.destroy();
    });

    it("destroying the compositor before anything is done releases all four", () => {
      const { compositor, programs } = setup(true, RECT_ONLY);
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(mergedInput());
      compositor.destroy();
      expect(programs).toHaveLength(4);
      expect(programs.every((program) => program.deleted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a context lost meanwhile drops it; the restore draws the shape with programs built afresh", () => {
      const { compositor, glCanvas, compile, glassDraws, programs } = setup(true, RECT_ONLY);
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(mergedInput());
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      compile.complete = true;
      vi.advanceTimersByTime(0);
      vi.advanceTimersByTime(8);
      expect(glassDraws()).toEqual(["merged"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect", "merged"]);
      compositor.destroy();
    });
  });

  describe("a merged program that does not build", () => {
    it("sends the instance that needs it to its fallback and leaves the others drawing", () => {
      const { compositor, compile, glassDraws } = setup(false);
      const rect = createStub2dCanvas();
      const merged = createStub2dCanvas();
      const rectFallback = vi.fn();
      const mergedFallback = vi.fn();
      const rectInstance = compositor.register({ canvas: rect.canvas, onFallback: rectFallback });
      const mergedInstance = compositor.register({ canvas: merged.canvas, onFallback: mergedFallback });
      compile.linkOk = false;
      rectInstance.update(makeDrawInput());
      mergedInstance.update(mergedInput());
      compositor.flush();
      expect(mergedFallback).toHaveBeenCalledTimes(1);
      expect(rectFallback).not.toHaveBeenCalled();
      expect(glassDraws()).toEqual(["rect"]);
      expect(rect.drawImageCalls).toHaveLength(1);
      expect(merged.drawImageCalls).toHaveLength(0);
      // The compositor itself is fine.
      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(true);
      rectInstance.update(makeDrawInput({ sceneKey: "again" }));
      compositor.flush();
      expect(rect.drawImageCalls).toHaveLength(2);
      compositor.destroy();
    });

    it("does not try to build it again for later instances", () => {
      const { compositor, compile, programs } = setup(false);
      compile.linkOk = false;
      const first = vi.fn();
      const second = vi.fn();
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback: first }).update(mergedInput());
      compositor.flush();
      compile.linkOk = true;
      compositor.register({ canvas: createStub2dCanvas().canvas, onFallback: second }).update(mergedInput());
      compositor.flush();
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("is found when a background build completes, and the waiting instance falls back then", async () => {
      const { compositor, compile, finishProgram } = ready();
      const target = createStub2dCanvas();
      const onFallback = vi.fn();
      compositor.register({ canvas: target.canvas, onFallback }).update(mergedInput());
      await microtask();
      expect(onFallback).not.toHaveBeenCalled();
      compile.linkOk = false;
      finishProgram();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(target.drawImageCalls).toHaveLength(0);
      expect(compositor.isAvailable()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });
  });
});

describe("state a glass pass leaves alone", () => {
  function setup() {
    const stub = createStubGl();
    const compositor = createGlassCompositor({ canvas: createStubGlCanvas(stub.gl) })!;
    return { ...stub, compositor };
  }
  /** Indexes into `calls` of every bind of the canvas... counted as binds between two draws to the canvas. */
  function bindsBeforeEachCanvasDraw(calls: string[], drawTargets: Array<object | null>): number[] {
    const counts: number[] = [];
    let binds = 0;
    let draw = 0;
    for (const call of calls) {
      if (call === "bindFramebuffer") binds += 1;
      if (call === "drawArrays") {
        if (drawTargets[draw] === null) {
          counts.push(binds);
          binds = 0;
        } else {
          // A blur pass: its own binds are not the glass pass's.
          binds = 0;
        }
        draw += 1;
      }
    }
    return counts;
  }

  it("binds the canvas once for a flush's glass passes, not once per instance", () => {
    const { compositor, calls, drawTargets } = setup();
    const instances = [0, 1, 2, 3].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
    const inputs = instances.map((_instance, index) => makeDrawInput({ sceneKey: `s${index}` }));
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    calls.length = 0;
    drawTargets.length = 0;
    // Unchanged scenes: nothing but glass passes this time.
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    expect(drawTargets).toEqual([null, null, null, null]);
    expect(bindsBeforeEachCanvasDraw(calls, drawTargets)).toEqual([1, 0, 0, 0]);
    compositor.destroy();
  });

  it("binds it again after blur passes drew into their textures", () => {
    const { compositor, calls, drawTargets } = setup();
    const instances = [0, 1, 2].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
    instances.forEach((instance, index) => instance.update(makeDrawInput({ sceneKey: `s${index}` })));
    compositor.flush();
    // Every blur pass comes first; the first glass pass then binds the canvas.
    const canvasDraws = drawTargets.filter((target) => target === null).length;
    expect(canvasDraws).toBe(3);
    expect(drawTargets.slice(-3)).toEqual([null, null, null]);
    expect(bindsBeforeEachCanvasDraw(calls, drawTargets)).toEqual([1, 0, 0]);
    compositor.destroy();
  });

  it("binds it again in every flush", () => {
    const { compositor, calls, drawTargets } = setup();
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const input = makeDrawInput();
    instance.update(input);
    compositor.flush();
    calls.length = 0;
    drawTargets.length = 0;
    for (let i = 0; i < 3; i += 1) {
      instance.update(input);
      compositor.flush();
    }
    expect(bindsBeforeEachCanvasDraw(calls, drawTargets)).toEqual([1, 1, 1]);
    compositor.destroy();
  });

  it("binds it again for the instance after one whose glass pass threw before drawing", () => {
    const { compositor, gl, calls, drawTargets } = setup();
    const instances = [0, 1, 2].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
    const inputs = instances.map((_instance, index) => makeDrawInput({ sceneKey: `s${index}` }));
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    calls.length = 0;
    drawTargets.length = 0;
    // The first instance's pass fails at its viewport call, before anything is drawn.
    const viewport = gl.viewport.bind(gl);
    let first = true;
    vi.spyOn(gl, "viewport").mockImplementation((...args: Parameters<typeof gl.viewport>) => {
      if (first) {
        first = false;
        throw new Error("boom");
      }
      viewport(...args);
    });
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    expect(drawTargets).toEqual([null, null]);
    // The failed pass bound the canvas; the next one cannot know and binds again.
    expect(bindsBeforeEachCanvasDraw(calls, drawTargets)).toEqual([2, 0]);
    compositor.destroy();
  });

  it("sends an unchanged instance no uniforms at all", () => {
    const { compositor, uniformCalls } = setup();
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    const input = makeDrawInput();
    instance.update(input);
    compositor.flush();
    uniformCalls.length = 0;
    instance.update(input);
    compositor.flush();
    expect(uniformCalls).toEqual([]);
    compositor.destroy();
  });

  it("sends each of several different instances only what differs from the one drawn before it", () => {
    const { compositor, uniformCalls } = setup();
    const instances = [0, 1, 2].map(() => compositor.register({ canvas: createStub2dCanvas().canvas }));
    // Same lens and scene size; they differ in where they sit in the shared canvas.
    const inputs = instances.map((_instance, index) => makeDrawInput({ sceneKey: `s${index}` }));
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    uniformCalls.length = 0;
    instances.forEach((instance, index) => instance.update(inputs[index]));
    compositor.flush();
    const names = new Set(uniformCalls.map((call) => call.name));
    expect([...names]).toEqual(["u_outputRect"]);
    expect(uniformCalls).toHaveLength(3);
    compositor.destroy();
  });
});

describe("how the copies are made: straight from the GL canvas, or from one snapshot", () => {
  /**
   * A compositor on a GL canvas that can be snapshotted, with a clock the
   * copies advance: `directMs` per copy read from the GL canvas, `snapshotMs`
   * per snapshot taken, `bitmapMs` per copy read from a snapshot.
   */
  function setup(
    cost: { directMs?: number; snapshotMs?: number; bitmapMs?: number } = {},
    options: Parameters<typeof createGlassCompositor>[0] = {},
  ) {
    const timing = { directMs: 0, snapshotMs: 0, bitmapMs: 0, ...cost };
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { gl, calls } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const snapshots: Array<{ close: ReturnType<typeof vi.fn>; drawsBefore: number }> = [];
    const transfer = vi.fn(() => {
      clock += timing.snapshotMs;
      const snapshot = { close: vi.fn(), drawsBefore: count(calls, "drawArrays") };
      snapshots.push(snapshot);
      return snapshot;
    });
    Object.assign(glCanvas, { transferToImageBitmap: transfer });
    const compositor = createGlassCompositor({ canvas: glCanvas, ...options })!;

    const makeTarget = () => {
      const target = createStub2dCanvas(() => {
        const source = target.drawImageCalls[target.drawImageCalls.length - 1][0];
        clock += source === glCanvas ? timing.directMs : timing.bitmapMs;
      });
      return target;
    };
    /** Registers `n` instances and returns a function that redraws them all in one flush. */
    const scene = (n: number) => {
      const targets = Array.from({ length: n }, makeTarget);
      const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
      const inputs = targets.map((_target, index) => makeDrawInput({ sceneKey: `scene-${index}` }));
      const frame = () => {
        for (const target of targets) target.drawImageCalls.length = 0;
        instances.forEach((instance, index) => instance.update(inputs[index]));
        compositor.flush();
      };
      /** Which image each target was copied from this frame: "gl" or the snapshot's index. */
      const sources = () =>
        targets.map((target) =>
          target.drawImageCalls.map((call) =>
            call[0] === glCanvas ? "gl" : snapshots.indexOf(call[0] as (typeof snapshots)[number]),
          ),
        );
      return { targets, instances, frame, sources };
    };
    return { compositor, glCanvas, calls, transfer, snapshots, scene, timing };
  }

  it("copies straight from the GL canvas where that is quick, and never snapshots", () => {
    const { compositor, transfer, scene } = setup({ directMs: 0.01 });
    const { frame, sources } = scene(12);
    for (let i = 0; i < 40; i += 1) {
      frame();
      expect(sources()).toEqual(Array(12).fill(["gl"]));
    }
    expect(transfer).not.toHaveBeenCalled();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    compositor.destroy();
  });

  it("where direct copies are slow: one direct flush, two trials, then one snapshot per flush", () => {
    const { compositor, transfer, snapshots, scene } = setup({
      directMs: 1,
      snapshotMs: 0.5,
      bitmapMs: 0.01,
    });
    const { frame, sources } = scene(4);

    // The slow copy is noticed...
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl"]));
    expect(transfer).not.toHaveBeenCalled();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");

    // ...the next two flushes copy both ways...
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl", 0]));
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl", 1]));
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");

    // ...and from then on only the snapshot is read.
    for (let i = 2; i < 6; i += 1) {
      frame();
      expect(sources()).toEqual(Array(4).fill([i]));
    }
    expect(transfer).toHaveBeenCalledTimes(6);
    // Every snapshot is given back as soon as it has been copied from.
    expect(snapshots.map((snapshot) => snapshot.close.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 1]);
    compositor.destroy();
  });

  it("a snapshot copy lands exactly where the direct copy does, in copy mode", () => {
    const direct = setup({}, { blitStrategy: "direct" });
    const directScene = direct.scene(3);
    directScene.frame();
    const snapshot = setup({}, { blitStrategy: "snapshot" });
    const snapshotScene = snapshot.scene(3);
    snapshotScene.frame();

    for (let i = 0; i < 3; i += 1) {
      const [a] = directScene.targets[i].drawImageCalls;
      const [b] = snapshotScene.targets[i].drawImageCalls;
      expect(b.slice(1)).toEqual(a.slice(1));
      expect(snapshotScene.targets[i].compositeAtDraw).toEqual(["copy"]);
      expect(snapshotScene.targets[i].canvas.width).toBe(directScene.targets[i].canvas.width);
      expect(snapshotScene.targets[i].canvas.height).toBe(directScene.targets[i].canvas.height);
    }
    // The rectangles are distinct pieces of the one snapshot.
    const rects = snapshotScene.targets.map((target) => sourceRect(target.drawImageCalls[0]));
    expect(rectsOverlap(rects[0], rects[1]) || rectsOverlap(rects[1], rects[2])).toBe(false);
    direct.compositor.destroy();
    snapshot.compositor.destroy();
  });

  it("takes the snapshot after every glass pass of the flush has been drawn", () => {
    const { compositor, calls, snapshots, scene } = setup({}, { blitStrategy: "snapshot" });
    const { frame } = scene(3);
    const before = count(calls, "drawArrays");
    frame();
    const after = count(calls, "drawArrays");
    expect(after).toBeGreaterThan(before);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].drawsBefore).toBe(after);
    compositor.destroy();
  });

  it("once switched, a flush of a single instance is still copied directly", () => {
    const { compositor, transfer, scene } = setup({ directMs: 1, snapshotMs: 0.5 });
    const many = scene(4);
    many.frame();
    many.frame();
    many.frame();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    transfer.mockClear();

    const one = scene(1);
    one.frame();
    expect(one.sources()).toEqual([["gl"]]);
    expect(transfer).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("slow single copies never start a trial", () => {
    const { compositor, transfer, scene } = setup({ directMs: 30, snapshotMs: 0.1 });
    const { frame, sources } = scene(1);
    for (let i = 0; i < 10; i += 1) frame();
    expect(sources()).toEqual([["gl"]]);
    expect(transfer).not.toHaveBeenCalled();
    compositor.destroy();
  });

  it("stays direct when the snapshot is no faster", () => {
    const { compositor, transfer, scene } = setup({ directMs: 1, snapshotMs: 3.9 });
    const { frame, sources } = scene(4);
    frame();
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl", 0]));
    // After one lost trial, two slow copies pass before the next.
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl"]));
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl"]));
    frame();
    expect(sources()).toEqual(Array(4).fill(["gl", 1]));
    expect(transfer).toHaveBeenCalledTimes(2);
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    compositor.destroy();
  });

  it("times a trial's two copies apart: the snapshot's time is not counted against the direct copy", () => {
    // Direct 4 x 1 ms = 4 ms; the snapshot 2.9 ms wins (at most 3) only if it is timed alone.
    const { compositor, scene } = setup({ directMs: 1, snapshotMs: 2.9 });
    const { frame } = scene(4);
    frame();
    frame();
    frame();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    compositor.destroy();
  });

  it("counts the copies from the snapshot in its time", () => {
    // 2 ms for the snapshot and 4 x 0.3 ms to copy from it: 3.2 ms against the direct 4.
    const { compositor, scene } = setup({ directMs: 1, snapshotMs: 2, bitmapMs: 0.3 });
    const { frame } = scene(4);
    for (let i = 0; i < 6; i += 1) frame();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    compositor.destroy();
  });

  it("the blit stage time covers both copies of a trial", () => {
    const { compositor, scene } = setup({ directMs: 1, snapshotMs: 0.5 });
    const { frame } = scene(4);
    frame();
    expect(getGlassPerfSnapshot().stages.blit).toEqual({ ms: 4, count: 1 });
    frame();
    expect(getGlassPerfSnapshot().stages.blit).toEqual({ ms: 8.5, count: 2 });
    compositor.destroy();
  });

  it("a canvas that cannot be snapshotted is copied directly however slow that is", () => {
    vi.spyOn(performance, "now").mockImplementation(() => 0);
    const { gl } = createStubGl();
    for (const blitStrategy of ["auto", "snapshot"] as const) {
      const compositor = createGlassCompositor({ canvas: createStubGlCanvas(gl), blitStrategy })!;
      // Known from the start, not found out by a snapshot failing.
      expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
      const targets = [createStub2dCanvas(), createStub2dCanvas()];
      const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
      instances.forEach((instance, index) => instance.update(makeDrawInput({ sceneKey: `s${index}` })));
      compositor.flush();
      expect(targets.map((target) => target.drawImageCalls.length)).toEqual([1, 1]);
      expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
      compositor.destroy();
    }
  });

  it("a snapshot that cannot be taken falls back to the direct copy for that flush, and for good", () => {
    const { compositor, transfer, scene } = setup({}, { blitStrategy: "snapshot" });
    transfer.mockImplementation(() => {
      throw new Error("context lost");
    });
    const { frame, sources } = scene(3);
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    frame();
    expect(sources()).toEqual(Array(3).fill(["gl"]));
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    frame();
    expect(sources()).toEqual(Array(3).fill(["gl"]));
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(getGlassPerfSnapshot().compositor).toEqual({ flushes: 2, instances: 6 });
    compositor.destroy();
  });

  it("a snapshot that cannot be taken during a trial ends the trials", () => {
    const { compositor, transfer, scene } = setup({ directMs: 1 });
    transfer.mockImplementation(() => {
      throw new Error("not today");
    });
    const { frame, sources } = scene(4);
    for (let i = 0; i < 5; i += 1) {
      frame();
      expect(sources()).toEqual(Array(4).fill(["gl"]));
    }
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    compositor.destroy();
  });

  it("gives the snapshot back even when copying from it throws", () => {
    const { compositor, snapshots, scene } = setup({}, { blitStrategy: "snapshot" });
    const { targets, frame } = scene(2);
    const context = targets[1].canvas.getContext("2d") as CanvasRenderingContext2D;
    vi.spyOn(context, "drawImage").mockImplementation(() => {
      throw new Error("tainted");
    });
    expect(frame).toThrow("tainted");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].close).toHaveBeenCalledTimes(1);
    compositor.destroy();
  });

  it("takes one snapshot per chunk when a flush does not fit the shared canvas at once", () => {
    const { compositor, transfer, snapshots } = setup({}, { blitStrategy: "snapshot" });
    const targets = [createStub2dCanvas(), createStub2dCanvas(), createStub2dCanvas()];
    const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
    // Two of these fill the 4096-wide canvas; the third starts a second chunk.
    instances.forEach((instance, index) =>
      instance.update(makeSizedInput(3000, 3000, { sceneKey: `big-${index}` })),
    );
    compositor.flush();
    expect(transfer).toHaveBeenCalledTimes(3);
    targets.forEach((target, index) => {
      expect(target.drawImageCalls).toHaveLength(1);
      expect(target.drawImageCalls[0][0]).toBe(snapshots[index]);
    });
    compositor.destroy();
  });

  it('fixed to "direct" it never snapshots, however slow the copies', () => {
    const { compositor, transfer, scene } = setup({ directMs: 5 }, { blitStrategy: "direct" });
    const { frame, sources } = scene(6);
    for (let i = 0; i < 8; i += 1) {
      frame();
      expect(sources()).toEqual(Array(6).fill(["gl"]));
    }
    expect(transfer).not.toHaveBeenCalled();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    compositor.destroy();
  });

  it("a new compositor starts from the direct copy again", () => {
    const first = setup({ directMs: 1, snapshotMs: 0.5 });
    const scene = first.scene(4);
    scene.frame();
    scene.frame();
    scene.frame();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    first.compositor.destroy();

    const second = setup({ directMs: 0.01 });
    expect(getGlassPerfSnapshot().blitStrategy).toBe("direct");
    second.compositor.destroy();
  });

  it("resetting the perf counters leaves the strategy, which is a state", () => {
    const { compositor, scene } = setup({}, { blitStrategy: "snapshot" });
    scene(2).frame();
    resetGlassPerfCounters();
    expect(getGlassPerfSnapshot().blitStrategy).toBe("snapshot");
    compositor.destroy();
  });
});

describe("how big the shared canvas is kept: roomy, or snug where copies hold the main thread", () => {
  /**
   * A compositor whose clock advances by `copyMs` for every copy read from
   * the GL canvas, with twelve registered instances.
   */
  function setup(copyMs: number, options: Parameters<typeof createGlassCompositor>[0] = {}) {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, ...options })!;
    const targets = Array.from({ length: 12 }, () =>
      createStub2dCanvas(() => {
        clock += copyMs;
      }),
    );
    const instances = targets.map((target) => compositor.register({ canvas: target.canvas }));
    /** Redraws the first `n` instances in one flush and returns the shared canvas's size after it. */
    const draw = (n: number) => {
      for (let index = 0; index < n; index += 1) {
        instances[index].update(makeSizedInput(200, 100, { sceneKey: `scene-${index}` }));
      }
      compositor.flush();
      return { width: glCanvas.width, height: glCanvas.height };
    };
    return { compositor, glCanvas, targets, draw };
  }

  /** What one instance and all twelve need: see the first test. */
  const ONE = { width: 256, height: 128 };
  const ALL = { width: 512, height: 640 };

  it("the fixture: twelve instances need a bigger canvas than one", () => {
    const { compositor, draw } = setup(0, { canvasFit: "snug" });
    expect(draw(12)).toEqual(ALL);
    expect(draw(1)).toEqual(ONE);
    expect(ALL.width * ALL.height).toBeGreaterThan(ONE.width * ONE.height);
    compositor.destroy();
  });

  it("where copies are quick the canvas keeps the size of the largest recent flush", () => {
    const { compositor, draw } = setup(0.01);
    expect(draw(12)).toEqual(ALL);
    for (let flush = 0; flush < 40; flush += 1) expect(draw(1)).toEqual(ALL);
    expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
    compositor.destroy();
  });

  it("where copies hold the main thread, the eighth such flush makes the canvas snug from the next one on", () => {
    const { compositor, draw } = setup(1);
    expect(draw(12)).toEqual(ALL);
    for (let flush = 2; flush <= 8; flush += 1) {
      expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
      expect(draw(1)).toEqual(ALL);
    }
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");

    // Each flush now gets the canvas it needs, and no more.
    expect(draw(1)).toEqual(ONE);
    expect(draw(12)).toEqual(ALL);
    expect(draw(1)).toEqual(ONE);
    expect(draw(1)).toEqual(ONE);
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    compositor.destroy();
  });

  it("a snug canvas is copied from at the same place, into the same pixels", () => {
    const roomy = setup(0, { canvasFit: "roomy" });
    const snug = setup(0, { canvasFit: "snug" });
    for (const { draw } of [roomy, snug]) {
      draw(12);
      draw(3);
    }
    expect([roomy.glCanvas.width, roomy.glCanvas.height]).toEqual([ALL.width, ALL.height]);
    expect(snug.glCanvas.width * snug.glCanvas.height).toBeLessThan(ALL.width * ALL.height);
    for (let index = 0; index < 12; index += 1) {
      const a = roomy.targets[index];
      const b = snug.targets[index];
      expect(b.drawImageCalls.length).toBe(index < 3 ? 2 : 1);
      expect(b.drawImageCalls.map((call) => call.slice(1))).toEqual(
        a.drawImageCalls.map((call) => call.slice(1)),
      );
      expect(b.canvas.width).toBe(a.canvas.width);
      expect(b.canvas.height).toBe(a.canvas.height);
    }
    roomy.compositor.destroy();
    snug.compositor.destroy();
  });

  it("snapshot copies that hold the main thread count the same", () => {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const { gl } = createStubGl();
    const glCanvas = createStubGlCanvas(gl);
    Object.assign(glCanvas, {
      transferToImageBitmap: () => {
        clock += 1;
        return { close: vi.fn() };
      },
    });
    const compositor = createGlassCompositor({ canvas: glCanvas, blitStrategy: "snapshot" })!;
    const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
    for (let flush = 1; flush <= 8; flush += 1) {
      expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
      instance.update(makeDrawInput());
      compositor.flush();
    }
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    compositor.destroy();
  });

  it('"roomy" keeps the sizer however long the copies take, "snug" never uses it', () => {
    const roomy = setup(30, { canvasFit: "roomy" });
    expect(roomy.draw(12)).toEqual(ALL);
    for (let flush = 0; flush < 40; flush += 1) expect(roomy.draw(1)).toEqual(ALL);
    expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
    roomy.compositor.destroy();

    const snug = setup(0, { canvasFit: "snug" });
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    expect(snug.draw(12)).toEqual(ALL);
    expect(snug.draw(1)).toEqual(ONE);
    snug.compositor.destroy();
  });

  it("a new compositor reports its own fit, not the last one's", () => {
    setup(0, { canvasFit: "snug" }).compositor.destroy();
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    const { compositor } = setup(0);
    expect(getGlassPerfSnapshot().canvasFit).toBe("roomy");
    compositor.destroy();
  });

  it("the fit is a state: resetting the counters leaves it", () => {
    const { compositor } = setup(0, { canvasFit: "snug" });
    resetGlassPerfCounters();
    expect(getGlassPerfSnapshot().canvasFit).toBe("snug");
    compositor.destroy();
  });
});

describe("the thumb program", () => {
  const kinds = (programs: Array<{ kind: string }>) => programs.map((program) => program.kind);
  /** Runs the microtask flush an `update()` schedules. */
  const microtask = () => Promise.resolve();
  const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
  /** A 50 x 33 lens at (35, 23.5) in a 120 x 80 scene, drawn into the 84 x 67 box around it. */
  const thumbInput = (overrides: Partial<WebglGlassDrawInput> = {}) =>
    makeDrawInput({
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens: normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16 }),
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      viewport: { left: 18, top: 6, width: 84, height: 67 },
      sceneKey: "thumb-scene",
      thumb,
      ...overrides,
    });

  function setup(parallelCompile: boolean, options: Parameters<typeof createGlassCompositor>[0] = {}) {
    vi.useFakeTimers();
    const stub = createStubGl({ parallelCompile });
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, ...options })!;
    /** Kinds of the programs the shared canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    return { ...stub, glCanvas, compositor, glassDraws };
  }

  /** A compositor in a browser that builds in the background, with its own programs built and in use. */
  function ready() {
    const context = setup(true);
    context.compile.complete = true;
    // The first three on the first tick, the merged program on the next.
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(4);
    expect(context.compositor.isReady()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    context.compile.complete = false;
    context.compile.statusQueries = 0;
    /** Lets the program being built finish and the poll notice. */
    const finishProgram = () => {
      context.compile.complete = true;
      vi.advanceTimersByTime(4);
    };
    return { ...context, finishProgram };
  }

  describe("is not built until something asks for it", () => {
    it("where builds run in the background: the two lens programs only", () => {
      const { compositor, programs } = ready();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      compositor.destroy();
    });

    it("where building blocks: not by any number of lens draws", () => {
      const { compositor, programs } = setup(false);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      instance.update(makeDrawInput());
      compositor.flush();
      instance.update(makeDrawInput({ maskMode: "map", sceneKey: "merged" }));
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      compositor.destroy();
    });

    it("nor after a restored context, even when it had been built before", () => {
      const { compositor, glCanvas, programs } = setup(false);
      expect(compositor.prepareProgram("thumb")).toBe(true);
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect"]);
      // Asking again builds it for the new context.
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect", "thumb"]);
      compositor.destroy();
    });
  });

  describe("prepareProgram(), where the browser cannot build in the background", () => {
    it("builds the thumb program on the spot and says it is ready", () => {
      const { compositor, programs } = setup(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);

      expect(compositor.prepareProgram("thumb")).toBe(true);

      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "thumb"]);
      // Nothing is left running.
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });

    it("builds it once however often it is asked", () => {
      const { compositor, programs, compile } = setup(false);
      compositor.prepareProgram("thumb");
      const queries = compile.statusQueries;
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(programs).toHaveLength(4);
      expect(compile.statusQueries).toBe(queries);
      compositor.destroy();
    });

    it("says yes for a program the compositor already has, and builds nothing", () => {
      const { compositor, programs } = setup(false);
      expect(compositor.prepareProgram("rect")).toBe(true);
      expect(programs).toHaveLength(3);
      // And builds the merged one the same way as the thumb's.
      expect(compositor.prepareProgram("merged")).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      compositor.destroy();
    });

    it("a thumb then draws in its first microtask, with that program and nothing more to build", async () => {
      const { compositor, programs, glassDraws } = setup(false);
      compositor.prepareProgram("thumb");
      const target = createStub2dCanvas();
      expect(compositor.register({ canvas: target.canvas }).update(thumbInput())).toBe(true);
      await microtask();
      expect(glassDraws()).toEqual(["thumb"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("blurs the scene behind a thumb by its look's blur, and by nothing else", async () => {
      const { compositor, drawKinds } = setup(false);
      compositor.prepareProgram("thumb");
      // A lens that asks for a blur: not a thumb's business.
      const blurryLens = { ...thumbInput().lens, blur: 12 };
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(thumbInput({ lens: blurryLens }));
      await microtask();
      expect(drawKinds).not.toContain("blur");
      expect(drawKinds[drawKinds.length - 1]).toBe("thumb");

      const soft: GlassThumbLens = { ...thumb, look: { ...thumb.look, blur: 4 } };
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(thumbInput({ sceneKey: "soft-scene", thumb: soft }));
      await microtask();
      expect(drawKinds).toContain("blur");
      expect(drawKinds[drawKinds.length - 1]).toBe("thumb");
      compositor.destroy();
    });

    it("says no, without throwing, when the program does not build, and leaves the rest drawing", async () => {
      const { compositor, compile, glassDraws } = setup(false);
      compile.linkOk = false;

      expect(compositor.prepareProgram("thumb")).toBe(false);
      // Remembered: asked again, it is not built again.
      expect(compositor.prepareProgram("thumb")).toBe(false);

      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(true);
      compile.linkOk = true;
      const lens = createStub2dCanvas();
      const knob = createStub2dCanvas();
      const onFallback = vi.fn();
      compositor.register({ canvas: lens.canvas }).update(makeDrawInput());
      compositor.register({ canvas: knob.canvas, onFallback }).update(thumbInput());
      await microtask();
      expect(glassDraws()).toEqual(["rect"]);
      expect(lens.drawImageCalls).toHaveLength(1);
      // The thumb is sent to its fallback: the CPU draws it.
      expect(knob.drawImageCalls).toHaveLength(0);
      expect(onFallback).toHaveBeenCalledTimes(1);
      compositor.destroy();
    });
  });

  describe("prepareProgram(), where the browser builds in the background", () => {
    it("starts the build and returns at once, without waiting for the compiler", () => {
      const { compositor, programs, compile } = ready();

      expect(compositor.prepareProgram("thumb")).toBe(false);

      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      expect(compile.statusQueries).toBe(0);
      // One watch on the build.
      expect(vi.getTimerCount()).toBe(1);
      compositor.destroy();
    });

    it("starts one build and one watch however often it is asked while it builds", () => {
      const { compositor, programs, compile } = ready();
      for (let i = 0; i < 6; i += 1) expect(compositor.prepareProgram("thumb")).toBe(false);
      vi.advanceTimersByTime(200);
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(1);
      expect(compile.statusQueries).toBe(0);
      compositor.destroy();
    });

    it("says yes once the browser reports the program done, and the watch is over", () => {
      const { compositor, programs, compile, finishProgram } = ready();
      compositor.prepareProgram("thumb");

      finishProgram();

      expect(vi.getTimerCount()).toBe(0);
      // Taken into use when it was done: one status read, and none for asking.
      expect(compile.statusQueries).toBe(1);
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(compile.statusQueries).toBe(1);
      expect(programs).toHaveLength(5);
      compositor.destroy();
    });

    it("says yes for the programs the compositor built on its own", () => {
      const { compositor, programs } = ready();
      expect(compositor.prepareProgram("rect")).toBe(true);
      expect(compositor.prepareProgram("merged")).toBe(true);
      expect(programs).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("asked while the compositor itself is still building, has the program built alongside the rest", () => {
      const { compositor, programs, compile } = setup(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);

      expect(compositor.prepareProgram("thumb")).toBe(false);
      // In the call itself, and once.
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      expect(compile.statusQueries).toBe(0);
      expect(compositor.isReady()).toBe(false);

      // It does not hold readiness up, and is in use by the time the others are.
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(compositor.isReady()).toBe(true);
      vi.advanceTimersByTime(4);
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a thumb queued while the compositor is still building has its program started in the update itself", () => {
      const { compositor, programs } = setup(true);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      expect(instance.update(thumbInput())).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      compositor.destroy();
    });

    it("a thumb that arrives before its program is accepted, waits, and is drawn when the program is done", async () => {
      const { compositor, compile, glassDraws, finishProgram } = ready();
      compositor.prepareProgram("thumb");
      const target = createStub2dCanvas();
      const onFallback = vi.fn();
      const instance = compositor.register({ canvas: target.canvas, onFallback });

      expect(instance.update(thumbInput())).toBe(true);
      await microtask();
      expect(target.drawImageCalls).toHaveLength(0);
      expect(compile.statusQueries).toBe(0);

      // The last state given is the one drawn.
      instance.update(thumbInput({ thumb: { ...thumb, lift: 0.5 }, sceneWidth: 130 }));
      await microtask();
      finishProgram();

      expect(glassDraws()).toEqual(["thumb"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(onFallback).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a thumb with no one having asked first starts the build itself, and lens draws go on meanwhile", async () => {
      const { compositor, programs, glassDraws, finishProgram } = ready();
      const lens = createStub2dCanvas();
      const knob = createStub2dCanvas();
      const lensInstance = compositor.register({ canvas: lens.canvas });
      compositor.register({ canvas: knob.canvas }).update(thumbInput());
      lensInstance.update(makeDrawInput());
      await microtask();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      expect(glassDraws()).toEqual(["rect"]);
      expect(knob.drawImageCalls).toHaveLength(0);

      lensInstance.update(makeDrawInput({ sceneKey: "next" }));
      await microtask();
      expect(lens.drawImageCalls).toHaveLength(2);

      finishProgram();
      expect(glassDraws()).toEqual(["rect", "rect", "thumb"]);
      expect(knob.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("once prepared, a thumb draws in its first microtask with no build and no read", async () => {
      const { compositor, programs, compile, glassDraws, finishProgram } = ready();
      compositor.prepareProgram("thumb");
      finishProgram();
      compile.complete = false;
      compile.statusQueries = 0;

      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(thumbInput());
      await microtask();

      expect(glassDraws()).toEqual(["thumb"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(compile.statusQueries).toBe(0);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("says no for a program that turned out not to build, and sends thumbs to their fallback", async () => {
      const { compositor, compile, finishProgram } = ready();
      compositor.prepareProgram("thumb");
      compile.linkOk = false;
      finishProgram();

      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(compositor.isAvailable()).toBe(true);

      const knob = createStub2dCanvas();
      const onFallback = vi.fn();
      compositor.register({ canvas: knob.canvas, onFallback }).update(thumbInput());
      await microtask();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(knob.drawImageCalls).toHaveLength(0);
      compositor.destroy();
    });

    it("destroying the compositor while the program builds stops the watch and releases it", () => {
      const { compositor, programs, compile } = ready();
      compositor.prepareProgram("thumb");
      compositor.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(programs.every((program) => program.deleted)).toBe(true);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(compile.statusQueries).toBe(0);
    });
  });

  describe("prepareProgram() on a compositor that cannot draw", () => {
    it("says no after destroy, and builds nothing", () => {
      const { compositor, programs } = setup(false);
      compositor.destroy();
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(compositor.prepareProgram("rect")).toBe(false);
      expect(programs).toHaveLength(3);
    });

    it("says no while the context is lost, and builds nothing", () => {
      const { compositor, glCanvas, programs } = setup(false);
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(compositor.prepareProgram("rect")).toBe(false);
      expect(programs).toHaveLength(3);
      compositor.destroy();
    });

    it("says no when the context reads as lost before the browser has said so", () => {
      const { compositor, programs, setContextLost } = setup(false);
      setContextLost(true);
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(programs).toHaveLength(3);
      compositor.destroy();
    });

    it("says no once the compositor's own programs failed to build", () => {
      const { compositor, compile, programs } = setup(true);
      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(4);
      expect(compositor.isAvailable()).toBe(false);
      const built = programs.length;
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(programs).toHaveLength(built);
      compositor.destroy();
    });
  });

  describe("a thumb draw", () => {
    it("is built for in the flush that first needs it where building blocks, and drawn with the thumb program", () => {
      const { compositor, programs, glassDraws } = setup(false);
      const lens = createStub2dCanvas();
      const knob = createStub2dCanvas();
      compositor.register({ canvas: lens.canvas }).update(makeDrawInput());
      compositor.register({ canvas: knob.canvas }).update(thumbInput());
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "thumb"]);
      // One draw each, in the order the shared canvas was packed (largest first).
      expect(glassDraws()).toEqual(["thumb", "rect"]);
      expect(lens.drawImageCalls).toHaveLength(1);
      expect(knob.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("is a thumb draw whatever mask mode comes with it", () => {
      const { compositor, programs, glassDraws } = setup(false);
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(thumbInput({ maskMode: "map" }));
      compositor.flush();
      expect(glassDraws()).toEqual(["thumb"]);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "thumb"]);
      compositor.destroy();
    });

    it("comes out at the size of its viewport in device pixels", () => {
      const { compositor } = setup(false);
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(thumbInput({ pixelRatio: 2 }));
      compositor.flush();
      expect(target.canvas.width).toBe(168);
      expect(target.canvas.height).toBe(134);
      expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 168, 134]);
      compositor.destroy();
    });

    it("reads the scene sharp: no blur pass, whatever blur its lens carries", () => {
      const { compositor, drawKinds, uniformCalls } = setup(false);
      const base = thumbInput();
      const blurry = { ...base.lens, blur: 12 };
      const knob = compositor.register({ canvas: createStub2dCanvas().canvas });

      knob.update({ ...base, lens: blurry });
      compositor.flush();
      expect(drawKinds).not.toContain("blur");
      expect(lastUniform(uniformCalls, "u_sceneUv")).toEqual([1, 1, 0, 0]);

      // The same draw as a lens is blurred.
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update({ ...base, lens: blurry, thumb: undefined });
      compositor.flush();
      expect(drawKinds).toContain("blur");
      compositor.destroy();
    });

    it("keeps its scene while the lens lifts and moves over it: one upload for any number of frames", () => {
      const { compositor, texImages } = setup(false);
      const target = createStub2dCanvas();
      const knob = compositor.register({ canvas: target.canvas });
      for (let frame = 0; frame <= 6; frame += 1) {
        knob.update(
          thumbInput({
            thumb: { ...thumb, lift: frame / 6 },
            geometry: { left: 35 + frame * 3, top: 23.5, width: 50 + frame, height: 33, radius: 16.5 },
            viewport: { left: 18 + frame * 3, top: 6, width: 84 + frame, height: 67 },
          }),
        );
        compositor.flush();
      }
      expect(target.drawImageCalls).toHaveLength(7);
      expect(sceneUploads(texImages)).toHaveLength(1);

      knob.update(thumbInput({ sceneKey: "changed" }));
      compositor.flush();
      expect(sceneUploads(texImages)).toHaveLength(2);
      compositor.destroy();
    });

    it("sends the thumb's state to its program, and none of the map's uniforms", () => {
      const { compositor, uniformCalls } = setup(false);
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(thumbInput({ thumb: { ...thumb, kind: "slider", lift: 0.25, alpha: 0.75 } }));
      compositor.flush();

      const sent = uniformCalls.filter((call) => call.program?.kind === "thumb");
      expect(lastUniform(sent, "u_state")).toEqual([0.25, 0.75, 0, 0]);
      expect(lastUniform(sent, "u_box")).toEqual([60, 40, 25, 16.5]);
      expect(lastUniform(sent, "u_viewportOrigin")).toEqual([18, 6]);
      const names = new Set(sent.map((call) => call.name));
      for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
        expect(names.has(name), name).toBe(false);
      }
      compositor.destroy();
    });

    it("shares the one neutral map among every thumb on the page", () => {
      const { compositor, texImages } = setup(false);
      for (let i = 0; i < 4; i += 1) {
        compositor
          .register({ canvas: createStub2dCanvas().canvas })
          .update(thumbInput({ sceneKey: `k${i}` }));
      }
      compositor.flush();
      // At most the one-texel upload, once.
      expect(dataUploads(texImages).length).toBeLessThanOrEqual(1);
      compositor.destroy();
    });
  });
});

describe("the surface program", () => {
  const kinds = (programs: Array<{ kind: string }>) => programs.map((program) => program.kind);
  /** Runs the microtask flush an `update()` schedules. */
  const microtask = () => Promise.resolve();
  /** Clear glass: nothing frosted, the scene is read as it is. */
  const surface: GlassSurfaceDraw = { look: glassSurfaceLook({ material: "clear", width: 50, height: 33 }) };
  /** Regular glass: a frost of 10 px (a box of 17 at 1x), averaged in 1.4. */
  const frosted: GlassSurfaceDraw = { look: glassSurfaceLook({ width: 50, height: 33 }) };
  const thumb: GlassThumbLens = { kind: "switch", lift: 1, alpha: 1, look: glassThumbLook("switch") };
  /** A 50 x 33 surface at (35, 23.5) in a 120 x 80 scene, drawn into the 84 x 67 box around it. */
  const surfaceInput = (overrides: Partial<WebglGlassDrawInput> = {}) =>
    makeDrawInput({
      map: NEUTRAL_DISPLACEMENT_MAP,
      lens: normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16 }),
      geometry: { left: 35, top: 23.5, width: 50, height: 33, radius: 16.5 },
      sceneWidth: 120,
      sceneHeight: 80,
      viewport: { left: 18, top: 6, width: 84, height: 67 },
      sceneKey: "surface-scene",
      surface,
      ...overrides,
    });

  function setup(parallelCompile: boolean, options: Parameters<typeof createGlassCompositor>[0] = {}) {
    vi.useFakeTimers();
    const stub = createStubGl({ parallelCompile });
    const glCanvas = createStubGlCanvas(stub.gl);
    const compositor = createGlassCompositor({ canvas: glCanvas, ...options })!;
    /** Kinds of the programs the shared canvas was drawn to with, in order. */
    const glassDraws = () => stub.drawKinds.filter((_kind, index) => stub.drawTargets[index] === null);
    /** The gamma each downsample pass was given, in order. */
    const gammas = () =>
      stub.uniformCalls.filter((call) => call.name === "u_gamma").map((call) => call.values[0]);
    return { ...stub, glCanvas, compositor, glassDraws, gammas };
  }

  /** A compositor in a browser that builds in the background, with its own programs built and in use. */
  function ready() {
    const context = setup(true);
    context.compile.complete = true;
    // The first three on the first tick, the merged program on the next.
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(4);
    expect(context.compositor.isReady()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    context.compile.complete = false;
    context.compile.statusQueries = 0;
    /** Lets the program being built finish and the poll notice. */
    const finishProgram = () => {
      context.compile.complete = true;
      vi.advanceTimersByTime(4);
    };
    return { ...context, finishProgram };
  }

  describe("is not built until something asks for it", () => {
    it("where builds run in the background: not at startup, nor when the thumb program is asked for", () => {
      const { compositor, programs, finishProgram } = ready();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);
      // The thumb program is the same file: asking for it builds that one alone.
      compositor.prepareProgram("thumb");
      finishProgram();
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      compositor.destroy();
    });

    it("where building blocks: not by any number of lens or thumb draws", () => {
      const { compositor, programs } = setup(false);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      instance.update(makeDrawInput());
      compositor.flush();
      instance.update(makeDrawInput({ maskMode: "map", sceneKey: "merged" }));
      compositor.flush();
      instance.update(surfaceInput({ surface: undefined, thumb }));
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb"]);
      compositor.destroy();
    });

    it("nor after a restored context, even when it had been built before", () => {
      const { compositor, glCanvas, programs } = setup(false);
      expect(compositor.prepareProgram("surface")).toBe(true);
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      glCanvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect"]);
      // Asking again builds it for the new context.
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(kinds(programs).slice(4)).toEqual(["downsample", "blur", "rect", "surface"]);
      compositor.destroy();
    });
  });

  describe("prepareProgram(), where the browser cannot build in the background", () => {
    it("builds the surface program on the spot and says it is ready", () => {
      const { compositor, programs } = setup(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect"]);

      expect(compositor.prepareProgram("surface")).toBe(true);

      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "surface"]);
      // Nothing is left running.
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
      expect(programs.every((program) => program.deleted)).toBe(true);
    });

    it("builds it once however often it is asked, and apart from the thumb program", () => {
      const { compositor, programs, compile } = setup(false);
      compositor.prepareProgram("surface");
      const queries = compile.statusQueries;
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(programs).toHaveLength(4);
      expect(compile.statusQueries).toBe(queries);
      // The thumb program is one more, and neither stands in for the other.
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "surface", "thumb"]);
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(programs).toHaveLength(5);
      compositor.destroy();
    });

    it("a surface then draws in its first microtask, with that program and nothing more to build", async () => {
      const { compositor, programs, glassDraws } = setup(false);
      compositor.prepareProgram("surface");
      const target = createStub2dCanvas();
      expect(compositor.register({ canvas: target.canvas }).update(surfaceInput())).toBe(true);
      await microtask();
      expect(glassDraws()).toEqual(["surface"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(programs).toHaveLength(4);
      compositor.destroy();
    });

    it("frosts the scene behind a surface by its look's frost, in the look's gamma, and by nothing else", async () => {
      const { compositor, drawKinds, gammas, uniformCalls } = setup(false);
      compositor.prepareProgram("surface");
      // A lens that asks for a blur: not a surface's business.
      const blurryLens = { ...surfaceInput().lens, blur: 12 };
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(surfaceInput({ lens: blurryLens }));
      await microtask();
      expect(drawKinds).toEqual(["downsample", "surface"]);
      expect(gammas()).toEqual([1]);
      expect(lastUniform(uniformCalls, "u_edge")).toEqual([0.85, 1]);

      drawKinds.length = 0;
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(surfaceInput({ sceneKey: "frosted-scene", surface: frosted }));
      await microtask();
      expect(drawKinds).toEqual(["downsample", "blur", "blur", "surface"]);
      expect(gammas()).toEqual([1, 1.4]);
      // The blur is the one for the frost's radius, and the pass is told the power that undoes the gamma.
      const plan = planBlur(120, 80, 17);
      expect(lastUniform(uniformCalls, "u_weights")![0]).toEqual(plan.kernelY!.weights);
      expect(lastUniform(uniformCalls, "u_sceneUv")).toEqual([
        plan.innerWidth / plan.width,
        plan.innerHeight / plan.height,
        plan.padX / plan.width,
        plan.padY / plan.height,
      ]);
      expect(lastUniform(uniformCalls, "u_edge")).toEqual([0.85, 1 / 1.4]);
      compositor.destroy();
    });

    it("says no, without throwing, when the program does not build, and leaves the rest drawing", async () => {
      const { compositor, compile, glassDraws } = setup(false);
      compile.linkOk = false;

      expect(compositor.prepareProgram("surface")).toBe(false);
      // Remembered: asked again, it is not built again.
      expect(compositor.prepareProgram("surface")).toBe(false);

      expect(compositor.isAvailable()).toBe(true);
      expect(compositor.isReady()).toBe(true);
      compile.linkOk = true;
      const lens = createStub2dCanvas();
      const knob = createStub2dCanvas();
      const button = createStub2dCanvas();
      const onFallback = vi.fn();
      const onKnobFallback = vi.fn();
      compositor.register({ canvas: lens.canvas }).update(makeDrawInput());
      compositor
        .register({ canvas: knob.canvas, onFallback: onKnobFallback })
        .update(surfaceInput({ surface: undefined, thumb, sceneKey: "knob" }));
      compositor.register({ canvas: button.canvas, onFallback }).update(surfaceInput());
      await microtask();
      // The lens and the thumb are drawn: the thumb program is not the one that failed.
      expect([...glassDraws()].sort()).toEqual(["rect", "thumb"]);
      expect(lens.drawImageCalls).toHaveLength(1);
      expect(knob.drawImageCalls).toHaveLength(1);
      expect(onKnobFallback).not.toHaveBeenCalled();
      // The surface is sent to its fallback: the CPU draws it.
      expect(button.drawImageCalls).toHaveLength(0);
      expect(onFallback).toHaveBeenCalledTimes(1);
      compositor.destroy();
    });
  });

  describe("prepareProgram(), where the browser builds in the background", () => {
    it("starts the build and returns at once, without waiting for the compiler", () => {
      const { compositor, programs, compile } = ready();

      expect(compositor.prepareProgram("surface")).toBe(false);

      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "surface"]);
      expect(compile.statusQueries).toBe(0);
      // One watch on the build.
      expect(vi.getTimerCount()).toBe(1);
      compositor.destroy();
    });

    it("starts one build and one watch however often it is asked while it builds", () => {
      const { compositor, programs, compile } = ready();
      for (let i = 0; i < 6; i += 1) expect(compositor.prepareProgram("surface")).toBe(false);
      vi.advanceTimersByTime(200);
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(1);
      expect(compile.statusQueries).toBe(0);
      compositor.destroy();
    });

    it("says yes once the browser reports the program done, and the watch is over", () => {
      const { compositor, programs, compile, finishProgram } = ready();
      compositor.prepareProgram("surface");

      finishProgram();

      expect(vi.getTimerCount()).toBe(0);
      // Taken into use when it was done: one status read, and none for asking.
      expect(compile.statusQueries).toBe(1);
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(compile.statusQueries).toBe(1);
      expect(programs).toHaveLength(5);
      compositor.destroy();
    });

    it("builds alongside the thumb program when both are asked for: one watch, both taken into use", () => {
      const { compositor, programs, compile, finishProgram } = ready();
      expect(compositor.prepareProgram("thumb")).toBe(false);
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "thumb", "surface"]);
      expect(vi.getTimerCount()).toBe(1);

      finishProgram();

      expect(vi.getTimerCount()).toBe(0);
      expect(compositor.prepareProgram("thumb")).toBe(true);
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(compile.statusQueries).toBe(2);
      expect(programs).toHaveLength(6);
      compositor.destroy();
    });

    it("asked while the compositor itself is still building, has the program built alongside the rest", () => {
      const { compositor, programs, compile } = setup(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged"]);

      expect(compositor.prepareProgram("surface")).toBe(false);
      // In the call itself, and once.
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "surface"]);
      expect(compile.statusQueries).toBe(0);
      expect(compositor.isReady()).toBe(false);

      // It does not hold readiness up, and is in use by the time the others are.
      compile.complete = true;
      vi.advanceTimersByTime(0);
      expect(compositor.isReady()).toBe(true);
      vi.advanceTimersByTime(4);
      expect(compositor.prepareProgram("surface")).toBe(true);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a surface queued while the compositor is still building has its program started in the update itself", () => {
      const { compositor, programs } = setup(true);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      expect(instance.update(surfaceInput())).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "surface"]);
      // A draw that carries a thumb as well is a thumb's: that program, not another surface one.
      expect(instance.update(surfaceInput({ thumb }))).toBe(true);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "surface", "thumb"]);
      compositor.destroy();
    });

    it("a surface that arrives before its program is accepted, waits, and is drawn when the program is done", async () => {
      const { compositor, compile, glassDraws, finishProgram, uniformCalls } = ready();
      compositor.prepareProgram("surface");
      const target = createStub2dCanvas();
      const onFallback = vi.fn();
      const instance = compositor.register({ canvas: target.canvas, onFallback });

      expect(instance.update(surfaceInput())).toBe(true);
      await microtask();
      expect(target.drawImageCalls).toHaveLength(0);
      expect(compile.statusQueries).toBe(0);

      // The last state given is the one drawn.
      instance.update(surfaceInput({ surface: { ...surface, alpha: 0.5 }, sceneWidth: 130 }));
      await microtask();
      finishProgram();

      expect(glassDraws()).toEqual(["surface"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(lastUniform(uniformCalls, "u_state")).toEqual([0, 0.5, 0, 0]);
      expect(lastUniform(uniformCalls, "u_sceneSize")).toEqual([130, 80]);
      expect(onFallback).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("a surface with no one having asked first starts the build itself, and lens draws go on meanwhile", async () => {
      const { compositor, programs, glassDraws, finishProgram } = ready();
      const lens = createStub2dCanvas();
      const button = createStub2dCanvas();
      const lensInstance = compositor.register({ canvas: lens.canvas });
      compositor.register({ canvas: button.canvas }).update(surfaceInput());
      lensInstance.update(makeDrawInput());
      await microtask();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "merged", "surface"]);
      expect(glassDraws()).toEqual(["rect"]);
      expect(button.drawImageCalls).toHaveLength(0);

      lensInstance.update(makeDrawInput({ sceneKey: "next" }));
      await microtask();
      expect(lens.drawImageCalls).toHaveLength(2);

      finishProgram();
      expect(glassDraws()).toEqual(["rect", "rect", "surface"]);
      expect(button.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("once prepared, a surface draws in its first microtask with no build and no read", async () => {
      const { compositor, programs, compile, glassDraws, finishProgram } = ready();
      compositor.prepareProgram("surface");
      finishProgram();
      compile.complete = false;
      compile.statusQueries = 0;

      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(surfaceInput({ surface: frosted }));
      await microtask();

      expect(glassDraws()).toEqual(["surface"]);
      expect(target.drawImageCalls).toHaveLength(1);
      expect(compile.statusQueries).toBe(0);
      expect(programs).toHaveLength(5);
      expect(vi.getTimerCount()).toBe(0);
      compositor.destroy();
    });

    it("says no for a program that turned out not to build, and sends surfaces to their fallback", async () => {
      const { compositor, compile, finishProgram } = ready();
      compositor.prepareProgram("surface");
      compile.linkOk = false;
      finishProgram();

      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(compositor.isAvailable()).toBe(true);

      const button = createStub2dCanvas();
      const onFallback = vi.fn();
      compositor.register({ canvas: button.canvas, onFallback }).update(surfaceInput());
      await microtask();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(button.drawImageCalls).toHaveLength(0);
      compositor.destroy();
    });

    it("destroying the compositor while the program builds stops the watch and releases it", () => {
      const { compositor, programs, compile } = ready();
      compositor.prepareProgram("surface");
      compositor.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(programs.every((program) => program.deleted)).toBe(true);
      compile.complete = true;
      vi.advanceTimersByTime(1000);
      expect(compile.statusQueries).toBe(0);
    });
  });

  describe("prepareProgram() on a compositor that cannot draw", () => {
    it("says no after destroy, and builds nothing", () => {
      const { compositor, programs } = setup(false);
      compositor.destroy();
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(programs).toHaveLength(3);
    });

    it("says no while the context is lost, and builds nothing", () => {
      const { compositor, glCanvas, programs } = setup(false);
      glCanvas.dispatchEvent(new Event("webglcontextlost"));
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(programs).toHaveLength(3);
      compositor.destroy();
    });

    it("says no when the context reads as lost before the browser has said so", () => {
      const { compositor, programs, setContextLost } = setup(false);
      setContextLost(true);
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(programs).toHaveLength(3);
      compositor.destroy();
    });

    it("says no once the compositor's own programs failed to build", () => {
      const { compositor, compile, programs } = setup(true);
      compile.linkOk = false;
      compile.complete = true;
      vi.advanceTimersByTime(4);
      expect(compositor.isAvailable()).toBe(false);
      const built = programs.length;
      expect(compositor.prepareProgram("surface")).toBe(false);
      expect(programs).toHaveLength(built);
      compositor.destroy();
    });
  });

  describe("a surface draw", () => {
    it("is built for in the flush that first needs it where building blocks, and drawn with the surface program", () => {
      const { compositor, programs, glassDraws } = setup(false);
      const lens = createStub2dCanvas();
      const button = createStub2dCanvas();
      compositor.register({ canvas: lens.canvas }).update(makeDrawInput());
      compositor.register({ canvas: button.canvas }).update(surfaceInput());
      compositor.flush();
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "surface"]);
      // One draw each, in the order the shared canvas was packed (largest first).
      expect(glassDraws()).toEqual(["surface", "rect"]);
      expect(lens.drawImageCalls).toHaveLength(1);
      expect(button.drawImageCalls).toHaveLength(1);
      compositor.destroy();
    });

    it("is a surface draw whatever mask mode comes with it", () => {
      const { compositor, programs, glassDraws } = setup(false);
      compositor.register({ canvas: createStub2dCanvas().canvas }).update(surfaceInput({ maskMode: "map" }));
      compositor.flush();
      expect(glassDraws()).toEqual(["surface"]);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "surface"]);
      compositor.destroy();
    });

    it("is a thumb draw when it carries a thumb as well: no surface program, and no frost", () => {
      const { compositor, programs, glassDraws, drawKinds, gammas } = setup(false);
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(surfaceInput({ thumb, surface: frosted }));
      compositor.flush();
      expect(glassDraws()).toEqual(["thumb"]);
      expect(kinds(programs)).toEqual(["downsample", "blur", "rect", "thumb"]);
      expect(drawKinds).toEqual(["downsample", "thumb"]);
      expect(gammas()).toEqual([1]);
      compositor.destroy();
    });

    it("comes out at the size of its viewport in device pixels", () => {
      const { compositor } = setup(false);
      const target = createStub2dCanvas();
      compositor.register({ canvas: target.canvas }).update(surfaceInput({ pixelRatio: 2 }));
      compositor.flush();
      expect(target.canvas.width).toBe(168);
      expect(target.canvas.height).toBe(134);
      expect(destRect(target.drawImageCalls[0])).toEqual([0, 0, 168, 134]);
      compositor.destroy();
    });

    it("reads the scene sharp when its look has no frost: no blur pass, whatever blur its lens carries", () => {
      const { compositor, drawKinds, uniformCalls } = setup(false);
      const base = surfaceInput();
      const blurry = { ...base.lens, blur: 12 };
      const button = compositor.register({ canvas: createStub2dCanvas().canvas });

      button.update({ ...base, lens: blurry });
      compositor.flush();
      expect(drawKinds).not.toContain("blur");
      expect(lastUniform(uniformCalls, "u_sceneUv")).toEqual([1, 1, 0, 0]);

      // The same draw as a lens is blurred.
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update({ ...base, lens: blurry, surface: undefined });
      compositor.flush();
      expect(drawKinds).toContain("blur");
      compositor.destroy();
    });

    it.each([1, 2, 3])(
      "frosts its scene by the look's frost in scene pixels, in its gamma, at %sx",
      (pixelRatio) => {
        const { compositor, drawKinds, gammas, uniformCalls } = setup(false);
        compositor
          .register({ canvas: createStub2dCanvas().canvas })
          .update(surfaceInput({ surface: frosted, pixelRatio }));
        compositor.flush();
        expect(drawKinds).toEqual(["downsample", "blur", "blur", "surface"]);
        expect(gammas()).toEqual([1.4]);
        const plan = planBlur(120 * pixelRatio, 80 * pixelRatio, [17, 34, 51][pixelRatio - 1]);
        expect(lastUniform(uniformCalls, "u_taps")).toEqual([plan.kernelY!.taps]);
        expect(lastUniform(uniformCalls, "u_weights")![0]).toEqual(plan.kernelY!.weights);
        expect(lastUniform(uniformCalls, "u_cells")).toEqual([plan.innerWidth, plan.innerHeight]);
        expect(lastUniform(uniformCalls, "u_edge")).toEqual([0.85, 1 / 1.4]);
        compositor.destroy();
      },
    );

    it.each([1, 2, 3])(
      "fits a covering scene with the bleed of the lens's blur in scene pixels, at %sx",
      (pixelRatio) => {
        const { compositor, uniformCalls } = setup(false);
        const lens = normalizeLensParams({ width: 50, height: 33, radius: 16.5, mapSize: 16, blur: 6 });
        const input = surfaceInput({ lens, fit: "cover", surface: frosted, pixelRatio });
        const source = input.scene as HTMLCanvasElement;
        const fit = computeFitTransform(
          "cover",
          { width: source.width, height: source.height },
          120 * pixelRatio,
          80 * pixelRatio,
          6 * pixelRatio,
        );
        // The scene's own shape is not the 120 x 80 it is fitted into: something is cut.
        expect(Math.min(...fit.uvScale)).toBeLessThan(1);
        compositor.register({ canvas: createStub2dCanvas().canvas }).update(input);
        compositor.flush();
        expect(lastUniform(uniformCalls, "u_uvScale")).toEqual(fit.uvScale);
        expect(lastUniform(uniformCalls, "u_uvOffset")).toEqual(fit.uvOffset);
        compositor.destroy();
      },
    );

    it("keeps its scene while the surface is pressed and moves over it: one upload for any number of frames", () => {
      const { compositor, texImages, drawKinds } = setup(false);
      const target = createStub2dCanvas();
      const button = compositor.register({ canvas: target.canvas });
      for (let frame = 0; frame <= 6; frame += 1) {
        button.update(
          surfaceInput({
            surface: { ...frosted, light: frame / 6, alpha: 1 - frame / 12 },
            geometry: { left: 35 + frame * 3, top: 23.5, width: 50 + frame, height: 33, radius: 16.5 },
            viewport: { left: 18 + frame * 3, top: 6, width: 84 + frame, height: 67 },
          }),
        );
        compositor.flush();
      }
      expect(target.drawImageCalls).toHaveLength(7);
      expect(sceneUploads(texImages)).toHaveLength(1);
      expect(drawKinds.filter((kind) => kind === "blur")).toHaveLength(2);

      button.update(surfaceInput({ surface: frosted, sceneKey: "changed" }));
      compositor.flush();
      expect(sceneUploads(texImages)).toHaveLength(2);
      compositor.destroy();
    });

    it("frosts its scene again when the frost or its gamma changes, and not for anything else of the look", () => {
      const { compositor, texImages, gammas } = setup(false);
      const button = compositor.register({ canvas: createStub2dCanvas().canvas });
      const draw = (look: Partial<GlassSurfaceLook>) => {
        button.update(surfaceInput({ surface: { look: { ...frosted.look, ...look } } }));
        compositor.flush();
      };
      draw({});
      draw({ lift: 0.9, shine: 0.6, shadowBlur: 30, tintColor: 0.5, dim: 0.2 });
      // A frost that comes to the same radius.
      draw({ frost: 10.1 });
      expect(sceneUploads(texImages)).toHaveLength(1);

      draw({ frost: 14 });
      expect(sceneUploads(texImages)).toHaveLength(2);
      draw({ frost: 14, frostGamma: 0.8 });
      expect(sceneUploads(texImages)).toHaveLength(3);
      draw({ frost: 14, frostGamma: 0.8, lift: 0.1 });
      expect(sceneUploads(texImages)).toHaveLength(3);
      draw({ frost: 14, frostGamma: 0.8, blur: 6 });
      expect(sceneUploads(texImages)).toHaveLength(4);
      // No frost at all: the scene as it is, in plain colour.
      draw({ frost: 0, frostGamma: 0.8 });
      draw({ frost: 0, frostGamma: 1.4 });
      expect(sceneUploads(texImages)).toHaveLength(5);
      expect(gammas()).toEqual([1.4, 1.4, 0.8, 0.8, 1]);
      compositor.destroy();
    });

    it("does not take a lens's scene of the same key and radius for its own: that one is plain colour", () => {
      const { compositor, texImages, gammas } = setup(false);
      const instance = compositor.register({ canvas: createStub2dCanvas().canvas });
      const base = surfaceInput({ surface: frosted });
      // A lens blurred by the same 17 scene pixels.
      const lens = { ...base, surface: undefined, lens: { ...base.lens, blur: 17 } };
      instance.update(lens);
      compositor.flush();
      instance.update(base);
      compositor.flush();
      expect(sceneUploads(texImages)).toHaveLength(2);
      instance.update(lens);
      compositor.flush();
      expect(sceneUploads(texImages)).toHaveLength(3);
      expect(gammas()).toEqual([1, 1.4, 1]);
      compositor.destroy();
    });

    it("undoes each surface's own scene's gamma when several are drawn in one flush", () => {
      const { compositor, uniformCalls, gammas } = setup(false);
      const dark: GlassSurfaceDraw = {
        look: glassSurfaceLook({ appearance: "dark", width: 50, height: 33 }),
      };
      const draws = [
        surfaceInput({ surface: frosted, sceneKey: "light" }),
        surfaceInput({ surface: dark, sceneKey: "dark" }),
        surfaceInput({ surface, sceneKey: "clear" }),
      ];
      for (const input of draws) compositor.register({ canvas: createStub2dCanvas().canvas }).update(input);
      compositor.flush();

      // Every scene first, each in its own gamma...
      expect(gammas()).toEqual([1.4, 0.8, 1]);
      // ...then every glass pass, each told its own scene's.
      const edges = uniformCalls
        .filter((call) => call.program?.kind === "surface" && call.name === "u_edge")
        .map((call) => call.values);
      expect(edges).toEqual([
        [0.85, 1 / 1.4],
        [0.85, 1 / 0.8],
        [0.85, 1],
      ]);
      compositor.destroy();
    });

    it("sends the surface's state to its program, and none of the map's uniforms", () => {
      const { compositor, uniformCalls } = setup(false);
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(surfaceInput({ surface: { ...surface, light: 0.5, alpha: 0.75 } }));
      compositor.flush();

      const sent = uniformCalls.filter((call) => call.program?.kind === "surface");
      // Half of the 0.3 a full press is worth on light glass.
      expect(lastUniform(sent, "u_state")).toEqual([0.15, 0.75, 0, 0]);
      expect(lastUniform(sent, "u_box")).toEqual([60, 40, 25, 16.5]);
      expect(lastUniform(sent, "u_viewportOrigin")).toEqual([18, 6]);
      expect(lastUniform(sent, "u_tone")).toEqual([0, 1, 0, 1]);
      expect(lastUniform(sent, "u_cast")).toEqual([0, 7, 2.2, 0]);
      const names = new Set(sent.map((call) => call.name));
      for (const name of ["u_map", "u_lensOrigin", "u_lensSize", "u_ratio", "u_chromaScale", "u_radius"]) {
        expect(names.has(name), name).toBe(false);
      }
      for (const name of ["u_pinch", "u_rim", "u_face"]) expect(names.has(name), name).toBe(false);
      compositor.destroy();
    });

    it("draws where the shared canvas was packed, and tells the shader that rectangle", () => {
      const { compositor, uniformCalls, viewports } = setup(false);
      const small = createStub2dCanvas();
      const large = createStub2dCanvas();
      compositor.register({ canvas: small.canvas }).update(surfaceInput());
      compositor
        .register({ canvas: large.canvas })
        .update(surfaceInput({ sceneKey: "large", viewport: { left: 10, top: 2, width: 100, height: 75 } }));
      compositor.flush();
      const rects = uniformCalls
        .filter((call) => call.program?.kind === "surface" && call.name === "u_outputRect")
        .map((call) => call.values as number[]);
      expect(rects.map((rect) => rect.slice(2))).toEqual([
        [100, 75],
        [84, 67],
      ]);
      // Two rectangles of the shared canvas that do not overlap, each the viewport of its pass.
      expect(rectsOverlap(rects[0], rects[1])).toBe(false);
      expect(viewports.slice(-2)).toEqual(rects);
      expect(sourceRect(large.drawImageCalls[0]).slice(2)).toEqual([100, 75]);
      expect(sourceRect(small.drawImageCalls[0]).slice(2)).toEqual([84, 67]);
      compositor.destroy();
    });

    it("shares the one neutral map among every surface and thumb on the page", () => {
      const { compositor, texImages } = setup(false);
      for (let i = 0; i < 4; i += 1) {
        compositor
          .register({ canvas: createStub2dCanvas().canvas })
          .update(surfaceInput({ sceneKey: `k${i}`, surface: i % 2 ? frosted : surface }));
      }
      compositor
        .register({ canvas: createStub2dCanvas().canvas })
        .update(surfaceInput({ sceneKey: "knob", surface: undefined, thumb }));
      compositor.flush();
      // At most the one-texel upload, once.
      expect(dataUploads(texImages).length).toBeLessThanOrEqual(1);
      compositor.destroy();
    });

    it("counts its draws and its scenes like any other", () => {
      const { compositor } = setup(false);
      const button = compositor.register({ canvas: createStub2dCanvas().canvas });
      button.update(surfaceInput({ surface: frosted }));
      compositor.flush();
      button.update(surfaceInput({ surface: { ...frosted, light: 1 } }));
      compositor.flush();
      const snapshot = getGlassPerfSnapshot();
      expect(snapshot.draws.webgl).toBe(2);
      expect(snapshot.blur).toEqual({ cacheHits: 1, cacheMisses: 1 });
      expect(snapshot.stages.glass.count).toBe(2);
      expect(snapshot.stages.blur.count).toBe(1);
      expect(snapshot.compositor).toEqual({ flushes: 2, instances: 2 });
      compositor.destroy();
    });
  });
});
