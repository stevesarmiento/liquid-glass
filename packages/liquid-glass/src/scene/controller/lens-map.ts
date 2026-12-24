import { getCachedDisplacementMap } from "../../engine/map-cache";
import type { DisplacementMap, LensParams, LiquidGlassEngine } from "../../engine/types";

/**
 * During a param-drag burst, regenerate the displacement map at most this
 * often; between regens the previous map keeps rendering (feImage stretches
 * it over the lens box, `preserveAspectRatio: none`), so a mapSize/width drag
 * swaps multi-MB feImage hrefs ~8x/s instead of per pointermove — churn that
 * could silently wedge Chrome's SVG filter pipeline into rendering black.
 */
export const MAP_REGEN_MIN_INTERVAL_MS = 120;

export interface LensMapSource {
  /**
   * The map to draw for these lens params. Mid-burst that is still the
   * previous map: the new one is generated once the interval has passed, and
   * `retry` is called then so the final value always lands. Null only before
   * the first map exists.
   */
  resolve(lens: LensParams, key: string): DisplacementMap | null;
  /** Counts the maps generated so far; changes exactly when `resolve` returns a new map. */
  readonly version: number;
  destroy(): void;
}

export interface LensMapSourceOptions {
  engine: LiquidGlassEngine;
  /** Asks for another apply (the trailing edge of a throttled burst). */
  retry(): void;
  /** Reports how long a generation took, in ms. */
  onGenerated(ms: number): void;
}

/** The single-lens displacement map, regenerated no faster than the burst interval. */
export function createLensMapSource(options: LensMapSourceOptions): LensMapSource {
  const { engine } = options;
  let map: DisplacementMap | null = null;
  let mapKey = "";
  let version = 0;
  let generatedAt = 0;
  let timer: number | null = null;

  return {
    resolve(lens, key) {
      if (key !== mapKey || !map) {
        const now = performance.now();
        if (map && now - generatedAt < MAP_REGEN_MIN_INTERVAL_MS) {
          // Mid-burst: keep the previous map on screen and regenerate once the
          // interval elapses (trailing edge), so the final value always lands.
          if (timer === null && typeof window !== "undefined") {
            timer = window.setTimeout(() => {
              timer = null;
              options.retry();
            }, MAP_REGEN_MIN_INTERVAL_MS);
          }
        } else {
          const started = performance.now();
          // Served from the global cross-controller map cache (identity-stable,
          // so the WebGL renderer skips re-uploading an unchanged map texture).
          map = getCachedDisplacementMap(engine, lens);
          mapKey = key;
          generatedAt = now;
          version += 1;
          options.onGenerated(performance.now() - started);
        }
      }
      return map;
    },
    get version() {
      return version;
    },
    destroy() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
