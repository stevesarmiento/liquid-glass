import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "./defaults";
import { generateDisplacementMap } from "./ts-engine";
import type { LiquidGlassEngine } from "./types";

// The WASM engine is replaced by a recording fake: these tests are about
// WHICH engine a mode selects, and that the default never touches WASM.
const wasmCreated = vi.fn();
vi.mock("./wasm-engine", () => ({
  createWasmLiquidGlassEngine: (): LiquidGlassEngine => {
    wasmCreated();
    return {
      mode: "wasm",
      ready: Promise.resolve(),
      generateDisplacementMap: (params) => ({
        width: params.mapSize,
        height: params.mapSize,
        rgba: new Uint8ClampedArray(params.mapSize * params.mapSize * 4),
      }),
      computeLensGeometry: () => {
        throw new Error("not used");
      },
    };
  },
}));

async function load() {
  // Fresh module per test so the shared-engine cache starts empty.
  vi.resetModules();
  return import("./create-engine");
}

const LENS = normalizeLensParams({ width: 96, height: 56, radius: 28, mapSize: 32 });

beforeEach(() => {
  wasmCreated.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createLiquidGlassEngine", () => {
  it("defaults to the TypeScript engine and never creates the WASM one", async () => {
    const { createLiquidGlassEngine } = await load();
    for (const engine of [
      createLiquidGlassEngine(),
      createLiquidGlassEngine({}),
      createLiquidGlassEngine({ mode: "auto" }),
      createLiquidGlassEngine({ mode: "ts" }),
    ]) {
      expect(engine.mode).toBe("ts");
    }
    expect(wasmCreated).not.toHaveBeenCalled();
  });

  it("the default engine is ready immediately and stays TS afterwards", async () => {
    const { createLiquidGlassEngine } = await load();
    const engine = createLiquidGlassEngine({ mode: "auto" });
    const before = engine.generateDisplacementMap(LENS);
    await engine.ready;
    const after = engine.generateDisplacementMap(LENS);
    // No mid-session engine switch: same mode, same bytes.
    expect(engine.mode).toBe("ts");
    expect(Array.from(after.rgba)).toEqual(Array.from(before.rgba));
    expect(wasmCreated).not.toHaveBeenCalled();
  });

  it("the default engine generates exactly what the TS engine generates", async () => {
    const { createLiquidGlassEngine } = await load();
    const engine = createLiquidGlassEngine();
    const viaEngine = engine.generateDisplacementMap(LENS);
    const direct = generateDisplacementMap(LENS);
    expect([viaEngine.width, viaEngine.height]).toEqual([direct.width, direct.height]);
    expect(Array.from(viaEngine.rgba)).toEqual(Array.from(direct.rgba));
    expect(typeof engine.generateMergedDisplacementMap).toBe("function");
    expect(engine.computeLensGeometry).toBeTypeOf("function");
  });

  it('"wasm" opts in to the WASM engine', async () => {
    const { createLiquidGlassEngine } = await load();
    const engine = createLiquidGlassEngine({ mode: "wasm" });
    expect(engine.mode).toBe("wasm");
    expect(wasmCreated).toHaveBeenCalledTimes(1);
  });
});

describe("getSharedLiquidGlassEngine", () => {
  it('shares ONE engine between the default, "auto" and "ts"', async () => {
    const { getSharedLiquidGlassEngine } = await load();
    const byDefault = getSharedLiquidGlassEngine();
    expect(getSharedLiquidGlassEngine({})).toBe(byDefault);
    expect(getSharedLiquidGlassEngine({ mode: "auto" })).toBe(byDefault);
    expect(getSharedLiquidGlassEngine({ mode: "ts" })).toBe(byDefault);
    expect(byDefault.mode).toBe("ts");
    expect(wasmCreated).not.toHaveBeenCalled();
  });

  it('keeps one separate shared engine for "wasm", created on first request only', async () => {
    const { getSharedLiquidGlassEngine } = await load();
    const ts = getSharedLiquidGlassEngine();
    expect(wasmCreated).not.toHaveBeenCalled();
    const wasm = getSharedLiquidGlassEngine({ mode: "wasm" });
    expect(wasm).not.toBe(ts);
    expect(wasm.mode).toBe("wasm");
    expect(getSharedLiquidGlassEngine({ mode: "wasm" })).toBe(wasm);
    expect(wasmCreated).toHaveBeenCalledTimes(1);
    // Asking for WASM does not change what the default hands out.
    expect(getSharedLiquidGlassEngine()).toBe(ts);
  });
});
