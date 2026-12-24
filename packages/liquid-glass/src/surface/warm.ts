import { getSharedGlassCompositor } from "../render/compositor";

/**
 * Gets the page ready to draw a surface before the first one is shown:
 * creates the shared compositor if nothing has yet, and has the surface
 * program built. Chrome and Safari build it in the background. Firefox
 * builds it here, on the main thread (once), so call this when the page
 * starts rather than when a menu opens. Until the program is there a
 * surface's node shows its element instead. Does nothing without WebGL2.
 */
export function warmGlassSurface(): void {
  const compositor = getSharedGlassCompositor();
  if (!compositor) return;
  void compositor.whenReady().then((ready) => {
    if (ready) compositor.prepareProgram("surface");
  });
}
