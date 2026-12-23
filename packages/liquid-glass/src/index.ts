export {
  DEFAULT_LENS_PARAMS,
  LENS_PARAM_LIMITS,
  QUANT_STEPS_PER_OCTAVE,
  autoMapSize,
  normalizeLensParams,
  quantizeLensSizeUp,
  type LensParamLimit,
} from "./engine/defaults";
export {
  DEFAULT_LENS_PROFILE,
  deriveLensParams,
  type DerivedLensParams,
  type LensSizeProfile,
  type RatioTerm,
} from "./engine/derive";
export { createLiquidGlassEngine, getSharedLiquidGlassEngine } from "./engine/create-engine";
export {
  clearDisplacementMapCache,
  configureDisplacementMapCache,
  displacementMapCacheKey,
  getCachedDisplacementMap,
  getDisplacementMapCacheStats,
  type DisplacementMapCacheOptions,
  type DisplacementMapCacheStats,
} from "./engine/map-cache";
export {
  clearMapUrlCache,
  configureMapUrlCache,
  getCachedDisplacementMapPngUrl,
  getMapUrlCacheStats,
  type MapUrlCacheOptions,
  type MapUrlCacheStats,
} from "./render/svg/map-url-cache";
export {
  countMapGeneratedOutsideCache,
  getGlassPerfSnapshot,
  resetGlassPerfCounters,
  type GlassDrawBackend,
  type GlassPerfSnapshot,
} from "./scene/perf-stats";
export {
  createRenderGate,
  type RenderGate,
  type RenderGateOptions,
} from "./scene/render-gate";
export {
  createGlassQualityGovernor,
  getGlassQualityLevel,
  resetGlassQualityForTests,
  setGlassQualityOverride,
  subscribeGlassQuality,
  type GlassQualityGovernorOptions,
  type GlassQualityLevel,
} from "./scene/quality";
export {
  colorMatrixForScale,
  colorMatrixStringForScale,
  computeLensGeometry,
  createTsLiquidGlassEngine,
  generateDisplacementMap,
  mapKey,
  roundedRectSdf,
  targetBleed,
} from "./engine/ts-engine";
export {
  MERGED_ALPHA_DISTANCE_RANGE,
  generateMergedDisplacementMap,
  mergedMapKey,
} from "./engine/merged";
export {
  clampLensScales,
  clampMergedScales,
  clampScalesForMap,
  computeLensMapTexelSlope,
  computeMergedMapTexelSlope,
  type ClampLensScalesOptions,
  type ClampScalesInput,
  type ClampedScales,
  type MapTexelSlope,
} from "./engine/map-slope";
export { PARITY_TOLERANCE, compareEngineOutput, compareMapBytes } from "./engine/parity";
export type { ParityResult } from "./engine/parity";
// The motion of glass controls (no DOM, no React): springs, the press,
// deformation and grab state machines and their tuning numbers. The hooks in
// liquid-glass/react are thin wrappers around these.
export * from "./motion";
// The lifted thumb of a switch or a slider: its look, and the machines that
// move it (ported from unzoid/liquid-glass, see THIRD_PARTY_NOTICES.md).
export * from "./thumb";
// A surface as one body of glass (a button, a menu, a dialog): its look
// (ported from unzoid/liquid-glass, see THIRD_PARTY_NOTICES.md).
export * from "./surface";
export {
  getGlassFilterBleed,
  getGlassFilterPrimitiveVersion,
  getGlassFilterVersion,
} from "./render/svg/filter-version";
export { isSafari } from "./scene/is-safari";
export { renderLocalGlassCanvas } from "./render/cpu/local-canvas";
export {
  GLASS_TINTS,
  createGlassTint,
  parseCssColor,
  resolveGlassTint,
  withTintBackgroundAlpha,
} from "./render/tints";
export type {
  ActiveLiquidGlassEngineMode,
  DisplacementMap,
  GeometryInput,
  LensGeometry,
  LensParams,
  LensPosition,
  LensPositionUnit,
  LiquidGlassEngine,
  LiquidGlassEngineMode,
  LiquidGlassEngineOptions,
  LiquidGlassRenderMode,
  MergedLensShape,
  MergedMapInput,
  ResolvedLensParams,
} from "./engine/types";
export type {
  GlassCanvasSource,
  GlassCanvasSourceInput,
  GlassNodeMetrics,
  GlassRendererMode,
  LocalGlassCanvasRenderInput,
  LocalGlassCanvasRenderResult,
} from "./render/cpu/local-canvas";
export type { GlassTint, GlassTintInput, GlassTintName, GlassTintPreset, ParsedCssColor } from "./render/tints";
export {
  DEFAULT_MERGED_BLEND,
  createLiquidGlassController,
  type LensInstanceInput,
  type LiquidGlassController,
  type LiquidGlassControllerOptions,
  type LiquidGlassControllerStats,
  type LiquidGlassRenderer,
} from "./scene/controller";
// A glass control without a framework: what the React GlassNode draws from a
// canvas source, behind a plain object.
export { createGlassNode, type GlassNodeHandle, type GlassNodeOptions } from "./node/glass-node";
export {
  preloadLiquidGlass,
  type PreloadLiquidGlassOptions,
  type PreloadLiquidGlassResult,
} from "./scene/preload";
export {
  createWebglGlassRenderer,
  type WebglGlassChrome,
  type WebglGlassDrawInput,
  type WebglGlassLensRect,
  type WebglGlassRenderer,
  type WebglGlassRendererOptions,
  type WebglGlassSceneSource,
  type WebglGlassViewport,
} from "./render/webgl/renderer";
export {
  buildLocalGlassDrawInput,
  renderLocalGlassWebgl,
  type LocalGlassDrawBuild,
  type LocalGlassDrawSpec,
  type LocalGlassWebglRenderInput,
} from "./render/webgl/local";
export {
  createGlassCompositor,
  getSharedGlassCompositor,
  resetSharedGlassCompositorForTests,
  setGlassGpuTimingEnabled,
  type CreateGlassCompositorOptions,
  type GlassCompositor,
  type GlassCompositorInstance,
  type GlassCompositorTarget,
} from "./render/compositor";
export {
  boxMatchedSigma,
  gaussianBlurKernel,
  type GaussianBlurKernel,
} from "./render/webgl/blur";
