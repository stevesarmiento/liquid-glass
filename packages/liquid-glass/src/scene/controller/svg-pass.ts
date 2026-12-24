import { clampLensScales } from "../../engine/map-slope";
import { colorMatrixStringForScale } from "../../engine/ts-engine";
import type { DisplacementMap, LensGeometry, LensParams } from "../../engine/types";
import { setAttr, setHref, setStyle } from "../../render/svg/dom";
import { createSvgFilter, type SvgFilterElements } from "../../render/svg/filter";
import { displacementMapToPngBlobUrl, revokeMapBlobUrl } from "../../render/svg/png";
import { countGlassDraw } from "../perf-stats";
import type { NormalizedControllerState } from "./state";

/**
 * The live-DOM path: an SVG filter, pointed at the lens, applied to the
 * element being refracted. The only path that can refract real DOM.
 */
export interface SvgPass {
  /** The `<svg>` holding the filter. The caller places it in the container. */
  readonly svg: SVGSVGElement;
  /** Points the filter at this lens and applies it. Returns how many DOM writes it made. */
  apply(input: SvgPassInput): number;
  destroy(): void;
}

export interface SvgPassInput {
  state: NormalizedControllerState;
  /** The element the filter goes on. */
  targetElement: HTMLElement;
  lens: LensParams;
  geometry: LensGeometry;
  /** `mapKey(lens)`: the map these lens params ask for. */
  key: string;
  /** The map to show: the one asked for, or mid-burst the one before it. */
  map: DisplacementMap | null;
  /** Changes exactly when `map` does. */
  mapVersion: number;
}

interface SvgGeometryWrites {
  /** Writes to the <filter> element's own region attributes (x/y/w/h). */
  regionWrites: number;
  /** Writes to filter primitive attributes (feImage, matrices, scales…). */
  primitiveWrites: number;
}

function updateSvgGeometry(
  elements: SvgFilterElements,
  geometry: LensGeometry,
  lens: LensParams,
  map: DisplacementMap | null,
): SvgGeometryWrites {
  // No-fold guard: soft-limit the effective displacement scales so the map's
  // measured slope never folds the backdrop (exact no-op below the cap).
  const { scaleX, scaleY } = map ? clampLensScales(map, lens) : lens;
  let regionWrites = 0;
  regionWrites += Number(setAttr(elements.filter, "x", geometry.filterX));
  regionWrites += Number(setAttr(elements.filter, "y", geometry.filterY));
  regionWrites += Number(setAttr(elements.filter, "width", geometry.filterWidth));
  regionWrites += Number(setAttr(elements.filter, "height", geometry.filterHeight));
  let primitiveWrites = 0;
  primitiveWrites += Number(setAttr(elements.mapImage, "x", geometry.left));
  primitiveWrites += Number(setAttr(elements.mapImage, "y", geometry.top));
  primitiveWrites += Number(setAttr(elements.mapImage, "width", geometry.width));
  primitiveWrites += Number(setAttr(elements.mapImage, "height", geometry.height));
  primitiveWrites += Number(setAttr(elements.mapMatrix, "values", colorMatrixStringForScale(scaleX, scaleY)));
  primitiveWrites += Number(setAttr(elements.sourceBlur, "stdDeviation", String(lens.blur * 0.18)));
  const baseScale = Math.max(Math.abs(scaleX), Math.abs(scaleY));
  primitiveWrites += Number(setAttr(elements.displacementR, "scale", baseScale * (1 + 0.2 * lens.chroma)));
  primitiveWrites += Number(setAttr(elements.displacementG, "scale", baseScale * (1 + 0.1 * lens.chroma)));
  primitiveWrites += Number(setAttr(elements.displacementB, "scale", baseScale));
  const specStrength = Math.max(0, Math.min(3, lens.glow + lens.edge));
  primitiveWrites += Number(
    setAttr(elements.specFlood, "flood-opacity", String(Math.min(0.72, specStrength * 0.22))),
  );
  primitiveWrites += Number(
    setAttr(
      elements.specMatrix,
      "values",
      `0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 ${specStrength} 0 ${-0.5 * specStrength}`,
    ),
  );
  return { regionWrites, primitiveWrites };
}

export function createSvgPass(baseId: string): SvgPass {
  const elements = createSvgFilter(baseId);
  let currentFilterId = baseId;
  /** Filter id bumps made here, on top of one per new map. */
  let refreshes = 0;
  /** `mapVersion` of the map the feImage href shows (-1: none yet). */
  let urlMapVersion = -1;
  let mapUrl = "";
  // Idle hardening: skip the geometry formatting when the full set of
  // inputs is unchanged (e.g. ResizeObserver no-op ticks).
  let lastGeometryKey = "";

  return {
    svg: elements.svg,
    apply({ state, targetElement, lens, geometry, key, map, mapVersion }) {
      let domWrites = 0;
      if (state.target) domWrites += Number(setStyle(state.target, "visibility", ""));

      let primitiveWrites = 0;
      if (map && urlMapVersion !== mapVersion) {
        // Deferred revocation: the previous blob stays fetchable while any
        // in-flight decode/rebuild may still reference it.
        const previousUrl = mapUrl;
        mapUrl = displacementMapToPngBlobUrl(map);
        urlMapVersion = mapVersion;
        primitiveWrites += Number(setHref(elements.mapImage, mapUrl));
        if (previousUrl && typeof window !== "undefined") {
          window.setTimeout(() => revokeMapBlobUrl(previousUrl), 5000);
        }
      }
      // Skip the ~14 attribute reads + string formatting in updateSvgGeometry
      // when the full set of geometry/optics inputs is unchanged (the DOM
      // setters are already value-stable; this avoids even the read pass).
      const geometryKey = [
        key,
        geometry.left,
        geometry.top,
        geometry.width,
        geometry.height,
        geometry.radius,
        geometry.filterX,
        geometry.filterY,
        geometry.filterWidth,
        geometry.filterHeight,
        geometry.bleed,
        lens.scaleX,
        lens.scaleY,
        lens.blur,
        lens.chroma,
        lens.glow,
        lens.edge,
        lens.maxSlope,
      ].join("|");
      let geometryWrites = { primitiveWrites: 0, regionWrites: 0 };
      if (geometryKey !== lastGeometryKey) {
        geometryWrites = updateSvgGeometry(elements, geometry, lens, map);
        lastGeometryKey = geometryKey;
      }
      primitiveWrites += geometryWrites.primitiveWrites;
      domWrites += primitiveWrites + geometryWrites.regionWrites;
      if (primitiveWrites + geometryWrites.regionWrites > 0) countGlassDraw("svg");

      // Historically WebKit failed to repaint a filtered HTML element when only
      // filter *primitive* attributes mutated (the classic Safari stale-filter
      // bug), which is why the original aave implementation versions filter ids.
      // Empirically probed (Playwright WebKit 26.4, 2026-06): primitive x/y,
      // href, scale, and region mutations ALL repaint correctly now, and an id
      // cycle costs ~8µs — so we keep cycling as belt-and-braces for older
      // Safari, but only for primitive-only changes. During target-mode drags
      // the <filter> region attributes move every frame (which invalidates the
      // filter on its own), so drags never pay for id churn.
      if (state.safariRefresh && primitiveWrites > 0 && geometryWrites.regionWrites === 0) {
        refreshes += 1;
      }
      // A new map is a new id as well.
      const filterVersion = mapVersion + refreshes;
      const nextId = filterVersion > 0 ? `${baseId}-${filterVersion}` : baseId;
      if (nextId !== currentFilterId) {
        currentFilterId = nextId;
        domWrites += Number(setAttr(elements.filter, "id", currentFilterId));
      }

      domWrites += Number(setStyle(targetElement, "filter", `url(#${currentFilterId})`));

      const inactive = state.mode === "target" ? state.source : state.target;
      if (inactive && inactive !== targetElement) {
        domWrites += Number(setStyle(inactive, "filter", ""));
      }
      return domWrites;
    },
    destroy() {
      if (mapUrl) {
        revokeMapBlobUrl(mapUrl);
        mapUrl = "";
      }
      elements.svg.remove();
    },
  };
}
