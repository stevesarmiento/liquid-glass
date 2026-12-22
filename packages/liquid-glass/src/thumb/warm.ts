import { getSharedGlassCompositor } from "../render/compositor";

/**
 * Gets the page ready to draw a thumb before the first press: creates the
 * shared compositor if nothing has yet, and has the thumb program built.
 * Chrome and Safari build it in the background. Firefox builds it here, on
 * the main thread (about 50 ms, once), so call this when a control mounts
 * rather than when it is first pressed. Does nothing without WebGL2.
 */
export function warmGlassThumb(): void {
  const compositor = getSharedGlassCompositor();
  if (!compositor) return;
  void compositor.whenReady().then((ready) => {
    if (ready) compositor.prepareProgram("thumb");
  });
}
