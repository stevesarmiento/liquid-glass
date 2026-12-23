/**
 * A surface as one body of glass (a button, a menu, a dialog): its look and
 * the pass that draws it. See `GlassNodeOptions.surface`.
 */

export {
  GLASS_SURFACE_LOOK_KEYS,
  SURFACE_CLEAR_PANEL_FROST as GLASS_SURFACE_CLEAR_PANEL_FROST,
  glassSurfaceLook,
  glassSurfaceOpticsFromLens,
  mixGlassSurfaceLook,
  resolveGlassSurfaceLook,
  surfaceBleed as glassSurfaceBleed,
  surfacePanelAmount as glassSurfacePanelAmount,
  type GlassSurfaceAppearance,
  type GlassSurfaceDraw,
  type GlassSurfaceLook,
  type GlassSurfaceLookKey,
  type GlassSurfaceLookOptions,
  type GlassSurfaceMaterial,
} from "./look";
export {
  SURFACE_PRESS as GLASS_SURFACE_PRESS_MOTION,
  createGlassSurfacePressMachine,
  surfacePressRadius as glassSurfacePressRadius,
  surfacePressScale as glassSurfacePressScale,
  type GlassSurfacePressFrame,
  type GlassSurfacePressMachine,
  type GlassSurfacePressMachineOptions,
  type SurfacePressRect as GlassSurfacePressRect,
} from "./press";
export {
  DIALOG_MOTION as GLASS_DIALOG_MOTION,
  MENU_MOTION as GLASS_MENU_MOTION,
  createGlassDialogMotion,
  createGlassMenuMorph,
  type GlassDialogFrame,
  type GlassDialogMotion,
  type GlassMenuFrame,
  type GlassMenuMorph,
  type GlassPanelRect,
} from "./panel";
export { warmGlassSurface } from "./warm";
