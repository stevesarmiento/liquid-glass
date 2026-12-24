import { createTsLiquidGlassEngine } from "./ts-engine";
import { createWasmLiquidGlassEngine } from "./wasm-engine";
import type {
  ActiveLiquidGlassEngineMode,
  LiquidGlassEngine,
  LiquidGlassEngineOptions,
} from "./types";

const sharedEngines = new Map<ActiveLiquidGlassEngineMode, LiquidGlassEngine>();

/**
 * Returns a module-level shared engine for the requested mode, creating it on
 * first use. Components should prefer this over `createLiquidGlassEngine` so
 * N instances do not each construct (and, for `"wasm"`, load) their own
 * engine. `"auto"` and `"ts"` share one engine.
 */
export function getSharedLiquidGlassEngine(options: LiquidGlassEngineOptions = {}): LiquidGlassEngine {
  const mode: ActiveLiquidGlassEngineMode = options.mode === "wasm" ? "wasm" : "ts";
  let engine = sharedEngines.get(mode);
  if (!engine) {
    engine = createLiquidGlassEngine({ mode });
    sharedEngines.set(mode, engine);
  }
  return engine;
}

/**
 * Creates a lens-math engine.
 *
 * - `"auto"` (the default) and `"ts"`: the TypeScript engine. It is ready
 *   synchronously and nothing is downloaded.
 * - `"wasm"`: opt in to the Rust/WASM build of the same maths (identical
 *   maps within one byte step). It serves TS results until the module has
 *   loaded, and keeps doing so if loading fails.
 *
 * `"auto"` used to start on TS and switch to WASM once it had loaded. The
 * engine benchmark (`bun run bench:engine`, `bun run bench:browser`) shows
 * WASM is not faster for this workload: in V8 the TS engine is 1.0–1.3x
 * faster, in JavaScriptCore 1.2–1.7x, at every map size from 32 to 1024 px.
 * Switching engines mid-session also threw away every cached map and redrew
 * every node. So the web default is TS; the Rust core stays the portable
 * reference for native adapters.
 */
export function createLiquidGlassEngine(options: LiquidGlassEngineOptions = {}): LiquidGlassEngine {
  return options.mode === "wasm" ? createWasmLiquidGlassEngine() : createTsLiquidGlassEngine();
}
