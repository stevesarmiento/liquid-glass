import {
  MERGED_ALPHA_DISTANCE_RANGE,
  generateMergedDisplacementMap,
  mergedMapKey,
} from "../../engine/merged";
import { targetBleed } from "../../engine/ts-engine";
import type { DisplacementMap, LiquidGlassEngine } from "../../engine/types";
import { setStyle } from "../../render/svg/dom";
import { countMapGeneratedOutsideCache } from "../perf-stats";
import { chromeShadowReach, createChromeCache } from "./chrome";
import { layoutMergedLenses } from "./merged-region";
import type { SceneOverlays } from "./overlays";
import type { NormalizedControllerState } from "./state";

/**
 * Merged "liquid blend" lenses over an image scene: all lenses share one
 * displacement map that covers the bounding region of every lens rect (plus
 * blend + bleed margin). The map's alpha channel carries the blob coverage
 * mask, so the overlays draw the region rect with maskMode "map", and the
 * glass chrome (fill, border, highlight, shadow) is drawn from the same
 * mask so it merges with the blob.
 */
export interface MergedPass {
  /** Draws the lenses and reports the renderer that drew them. */
  apply(
    state: NormalizedControllerState,
    targetElement: HTMLElement,
    requestedRenderer: "webgl" | "canvas",
  ): { domWrites: number; renderer: "webgl" | "canvas" };
}

export interface MergedPassOptions {
  engine: LiquidGlassEngine;
  overlays: SceneOverlays;
  /** Reports how long a map generation took, in ms. */
  onGenerated(ms: number): void;
}

export function createMergedPass(options: MergedPassOptions): MergedPass {
  const { engine, overlays } = options;
  const chromeCache = createChromeCache();
  let mapKey = "";
  let map: DisplacementMap | null = null;

  return {
    apply(state, targetElement, requestedRenderer) {
      const rect = state.container.getBoundingClientRect();

      // Region = lens bbox expanded by the blend distance plus the same bleed
      // margin target mode uses (displacement + blur tails), clamped to the
      // container. When the chrome casts a drop shadow the margin also covers
      // its offset + blur so the shadow is not clipped at the region edge.
      const chrome = chromeCache.resolve(state.tint);
      const layout = layoutMergedLenses({
        containerWidth: rect.width,
        containerHeight: rect.height,
        lenses: state.lenses ?? [],
        lens: state.lens,
        blend: state.blend,
        margin: state.blend + targetBleed(state.lens) + chromeShadowReach(chrome),
      });
      const { geometry, lensRects } = layout;

      // mergedMapKey quantizes lens offsets relative to the first lens, so a
      // static blob (or the whole group translating) reuses the cached map;
      // dragging one lens regenerates per frame inside this rAF'd apply.
      const key = mergedMapKey(layout.input);
      if (key !== mapKey || !map) {
        const started = performance.now();
        map = engine.generateMergedDisplacementMap
          ? engine.generateMergedDisplacementMap(layout.input)
          : generateMergedDisplacementMap(layout.input);
        mapKey = key;
        options.onGenerated(performance.now() - started);
        countMapGeneratedOutsideCache();
      }
      const mergedMap = map;

      let renderer: "webgl" | "canvas" = requestedRenderer;
      if (renderer === "webgl" && !overlays.webgl("map")) renderer = "canvas";

      let domWrites = 0;
      const image = overlays.image(state.sourceImageUrl);
      domWrites += Number(setStyle(targetElement, "filter", ""));
      domWrites += Number(setStyle(targetElement, "visibility", "hidden"));
      const inactive = state.mode === "target" ? state.source : state.target;
      if (inactive && inactive !== targetElement) {
        domWrites += Number(setStyle(inactive, "filter", ""));
      }

      // Full draw-input identity for no-op apply skips: the merged map key
      // quantizes to 1px, so the UNQUANTIZED centers are folded in to keep
      // sub-pixel drags rendering.
      const drawKey = [
        key,
        chromeCache.key,
        rect.width,
        rect.height,
        geometry.left,
        geometry.top,
        geometry.width,
        geometry.height,
        layout.centers.map(({ cx, cy }) => `${cx},${cy}`).join(";"),
        image ? image.currentSrc || image.src : "",
      ].join("|");

      if (renderer === "webgl") {
        domWrites += Number(overlays.showWebgl());
        domWrites += Number(overlays.hideCpu());
        if (image) {
          // As with one lens: no draw until the shader programs are built
          // (the merged mask has its own program).
          overlays.drawWebgl(`mw|${drawKey}`, "map", () => ({
            scene: image,
            sceneKey: [
              image.currentSrc || image.src,
              image.naturalWidth,
              image.naturalHeight,
              Math.round(state.lens.blur * 100),
            ].join("|"),
            map: mergedMap,
            lens: state.lens,
            geometry,
            maskMode: "map",
            chrome,
            lensRects,
            alphaDistRange: MERGED_ALPHA_DISTANCE_RANGE,
            sceneWidth: rect.width,
            sceneHeight: rect.height,
          }));
        } else {
          overlays.clearWebgl();
        }
        return { domWrites, renderer };
      }

      domWrites += Number(overlays.showCpu());
      domWrites += Number(overlays.hideWebgl());
      if (image) {
        overlays.drawCpu(`mc|${drawKey}`, () => ({
          containerRect: rect,
          geometry,
          image,
          lens: state.lens,
          map: mergedMap,
          maskMode: "map",
          chrome,
          lensRects,
        }));
      } else {
        overlays.clearCpu();
      }
      return { domWrites, renderer };
    },
  };
}
