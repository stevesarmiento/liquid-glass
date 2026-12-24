import type { DisplacementMap, LensGeometry, LensParams } from "../../engine/types";
import { setStyle } from "../../render/svg/dom";
import type { SceneOverlays } from "./overlays";
import type { NormalizedControllerState } from "./state";

/**
 * One lens over an image scene: the scene image, refracted through the lens
 * and drawn on a canvas laid over the container, with the element it stands
 * in for hidden. WebGL when there is a context, the CPU canvas otherwise.
 */
export interface ImagePassInput {
  overlays: SceneOverlays;
  /** "webgl" only when `overlays.webgl("rect")` has just returned a renderer. */
  renderer: "webgl" | "canvas";
  state: NormalizedControllerState;
  /** The element the canvas stands in for. */
  targetElement: HTMLElement;
  lens: LensParams;
  geometry: LensGeometry;
  /** `mapKey(lens)`: the map these lens params ask for. */
  key: string;
  /** The map to show: the one asked for, or mid-burst the one before it. */
  map: DisplacementMap | null;
}

/** Draws the lens and returns how many DOM writes it made. */
export function applyImageLens(input: ImagePassInput): number {
  const { overlays, renderer, state, targetElement, lens, geometry, key, map } = input;
  const image = overlays.image(state.sourceImageUrl);
  let domWrites = 0;
  if (renderer === "webgl") {
    domWrites += Number(overlays.showWebgl());
    domWrites += Number(overlays.hideCpu());
  } else {
    domWrites += Number(overlays.showCpu());
    domWrites += Number(overlays.hideWebgl());
  }
  domWrites += Number(setStyle(targetElement, "filter", ""));
  domWrites += Number(setStyle(targetElement, "visibility", "hidden"));
  const inactive = state.mode === "target" ? state.source : state.target;
  if (inactive && inactive !== targetElement) {
    domWrites += Number(setStyle(inactive, "filter", ""));
  }

  if (!image || !map) {
    if (renderer === "webgl") overlays.clearWebgl();
    else overlays.clearCpu();
    return domWrites;
  }

  const containerRect = state.container.getBoundingClientRect();
  if (renderer === "webgl") {
    const sceneKey = [
      image.currentSrc || image.src,
      image.naturalWidth,
      image.naturalHeight,
      Math.round(lens.blur * 100),
    ].join("|");
    // Skip the GPU pass entirely when every draw input is unchanged
    // (e.g. a ResizeObserver tick that didn't actually move anything).
    const drawKey = [
      "w",
      sceneKey,
      key,
      geometry.left,
      geometry.top,
      geometry.width,
      geometry.height,
      geometry.radius,
      containerRect.width,
      containerRect.height,
      lens.scaleX,
      lens.scaleY,
      lens.chroma,
      lens.maxSlope,
    ].join("|");
    overlays.drawWebgl(drawKey, "rect", () => ({
      scene: image,
      sceneKey,
      map,
      lens,
      geometry,
      sceneWidth: containerRect.width,
      sceneHeight: containerRect.height,
    }));
    return domWrites;
  }

  const drawKey = [
    "c",
    image.currentSrc || image.src,
    key,
    geometry.left,
    geometry.top,
    geometry.width,
    geometry.height,
    geometry.radius,
    containerRect.width,
    containerRect.height,
    lens.scaleX,
    lens.scaleY,
    lens.chroma,
    lens.maxSlope,
  ].join("|");
  overlays.drawCpu(drawKey, () => ({ containerRect, geometry, image, lens, map }));
  return domWrites;
}
