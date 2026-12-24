import { getSharedLiquidGlassEngine } from "../engine/create-engine";
import type { LiquidGlassEngineMode } from "../engine/types";
import { getSharedGlassCompositor } from "../render/compositor";

export interface PreloadLiquidGlassOptions {
  /**
   * The engine the app's glass uses (default `"auto"`, the TypeScript
   * engine, which has nothing to load). Pass `"wasm"` when components are
   * given `engineMode="wasm"`, to download and compile the module ahead of
   * them.
   */
  engineMode?: LiquidGlassEngineMode;
  /**
   * Create the page's shared WebGL context and build its shader programs
   * (default true). Pass false on pages whose glass only refracts live DOM
   * (the SVG renderer), which never needs them.
   */
  webgl?: boolean;
}

export interface PreloadLiquidGlassResult {
  /** The engine that will generate maps: `"wasm"` only when that was asked for and loaded. */
  engine: "ts" | "wasm";
  /**
   * Whether WebGL glass can draw at once. False without WebGL2, or when it
   * was not asked for; canvas-backed glass then falls back to the CPU
   * renderer by itself.
   */
  webgl: boolean;
}

/**
 * Gets the slow, one-off parts of liquid glass out of the way before the
 * first glass component mounts: creating the shared WebGL context, building
 * its shader programs (in the background where the browser can), and loading
 * the WASM engine if that is the one in use.
 *
 * Optional. Without it the same work starts when the first component
 * mounts, and that component shows its surface without refraction for the
 * few frames the programs take. Call it early (app start, route prefetch,
 * hover on a link to a page with glass) to have glass draw on its first
 * frame instead:
 *
 * ```ts
 * void preloadLiquidGlass();
 * ```
 *
 * Safe to call more than once and on the server (where it resolves at once
 * with `webgl: false`). Never rejects.
 */
export function preloadLiquidGlass(options: PreloadLiquidGlassOptions = {}): Promise<PreloadLiquidGlassResult> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve({ engine: "ts", webgl: false });
  }

  const engine = getSharedLiquidGlassEngine({ mode: options.engineMode });
  const engineLoaded: Promise<"ts" | "wasm"> =
    engine.mode === "wasm"
      ? engine.ready.then(
          () => "wasm" as const,
          // The engine keeps serving TypeScript maps when the module fails to load.
          () => "ts" as const,
        )
      : Promise.resolve("ts" as const);

  // Null without WebGL2: the CPU renderer covers that by itself.
  const webglReady: Promise<boolean> =
    options.webgl === false
      ? Promise.resolve(false)
      : (getSharedGlassCompositor()?.whenReady() ?? Promise.resolve(false));

  return Promise.all([engineLoaded, webglReady]).then(([engineMode, webgl]) => ({ engine: engineMode, webgl }));
}
