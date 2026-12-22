# Liquid Glass Architecture

`liquid-glass` is split around a stable engine boundary.

The Rust crate owns deterministic math:

- lens parameter normalization
- rounded-rectangle SDF calculations
- dome and splay gradient calculations
- RGBA displacement-map generation
- lens geometry and target bleed

The TypeScript package owns platform ergonomics:

- the TypeScript engine (the web default)
- an opt-in loader for the Rust/WASM build of the same maths
- scene-level DOM/SVG, canvas, and WebGL2 filter orchestration
- component-local SVG, canvas, and WebGL2 node rendering
- React primitives and hooks
- playground and browser-facing demos

The first scene renderer is DOM/SVG because it matches the original prototype and supports normal HTML content. Image-backed scenes get two more tiers: a WebGL2 renderer (`createWebglGlassRenderer`) that consumes the same displacement map as a texture — GPU separable-Gaussian blur, per-channel chroma displacement, B-channel specular, SDF rounded-rect mask — and a CPU canvas renderer with identical pixel math as the universal fallback. In `auto`, wherever the canvas path used to be chosen (Safari + target mode + image scene, or `GlassNode` `drawSource`), WebGL is tried first and the CPU canvas is used when context creation fails or the context is lost. WebGL cannot refract live DOM; that remains SVG-only.

Component primitives use a smaller "glass node" model. A slider thumb, switch knob, button surface, or similar control owns its semantic behavior and local source drawing, while `liquid-glass` provides reusable map generation, SVG filtering, canvas sampling, and React surface primitives. This keeps design-system controls from depending on the full page/image controller.

WebGL, video, multi-lens, and native mobile renderers should consume the same `LensParams`, `DisplacementMap`, and `LensGeometry` contracts rather than duplicating math.

## Package Flow

```txt
crates/core
  Rust math and WASM exports
    |
    | wasm-pack build
    v
packages/liquid-glass/wasm
  generated JS glue and .wasm
    |
    v
packages/liquid-glass
  public npm package with engine, scene controller, local canvas renderer,
  React GlassSurface, and React GlassNode
```

Consumers install `liquid-glass`. They do not need Rust tooling. Contributors need Rust, the `wasm32-unknown-unknown` target, `wasm-pack`, and Bun.

## Public Rendering Layers

- `createLiquidGlassEngine` is the math boundary. It returns deterministic displacement maps from the TypeScript engine by default, or from the Rust/WASM build with `mode: "wasm"`. TS is the default because it measured faster than WASM in both V8 and JavaScriptCore at every map size (`bun run bench:engine`, `bun run bench:browser`); the Rust core stays the portable reference for native adapters, held to byte parity by `engine/parity.test.ts`.
- `createLiquidGlassController` is the scene-level browser adapter. Use it for a floating lens over DOM/image content.
- `createWebglGlassRenderer` is the GPU adapter for image/canvas scenes. The controller and `GlassNode` prefer it automatically where the canvas path applies; it is also usable standalone for video/canvas pipelines.
- `renderLocalGlassCanvas` is the component-local canvas adapter. Use it when a component can draw its own local source scene (`renderLocalGlassWebgl` is its GPU twin).
- `createGlassNode` is the component-level node without a framework: one
  element with a refracting canvas and its surface, drawn from a canvas
  source through the shared compositor.
- `GlassNode` is the React primitive over SVG/canvas local rendering. Its
  canvas path is the same node: both read their derivations from
  `node/derive.ts`, tell resize bursts apart with `node/transient-lens.ts`
  and draw through `node/painter.ts`, and
  `browser/glass-node.browser.test.ts` holds the two to the same element and
  the same pixels in Chrome, WebKit and Firefox.
- `GlassSurface` is the decorative surface layer used by component nodes.

### Inside the controller

`scene/controller.ts` decides when to draw and which path draws: the frame
scheduling, the render gate, resize and reduced-transparency handling, and
the stats. The paths are separate files under `scene/controller/`, each
testable without the others:

| File               | What it owns                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`         | The public option, stats and controller types.                                                                                      |
| `state.ts`         | Options with defaults filled in, and the renderer that follows from them. Pure.                                                     |
| `lens-map.ts`      | The single-lens displacement map, regenerated no faster than once per 120 ms during a drag.                                         |
| `svg-pass.ts`      | Live DOM through an SVG filter: geometry, the map's blob URL, the Safari filter-id refresh.                                         |
| `image-pass.ts`    | One lens over an image scene, on WebGL or the CPU canvas.                                                                           |
| `merged-pass.ts`   | Merged lenses over an image scene: one shared map whose alpha is the blob mask.                                                     |
| `merged-region.ts` | Where merged lenses sit in the container. Pure geometry.                                                                            |
| `chrome.ts`        | A tint turned into the shader's fill, border, highlight and shadow.                                                                 |
| `overlays.ts`      | The scene image and the two canvases laid over the container, and the draw keys that let an unchanged apply skip its draw entirely. |

The per-pixel CPU renderer the image paths fall back to is
`render/cpu/scene-canvas.ts`, next to the other renderers.

The playground has both paths:

- Scene Lens: the original painting demo.
- Component Lab: a reference-style slider thumb using `GlassNode`.

## Performance Architecture

Glass cost scales with animated pixels, not element count. The invariants:

- **One WebGL2 context per page.** `getSharedGlassCompositor()`
  (`render/compositor.ts`) owns the page's only GL context on a detached
  canvas; every GlassNode/GlassDropdown registers a blit target and receives
  its pixels via `drawImage` into its own visible 2D canvas (DOM stacking,
  scroll sync, and `border-radius` clipping stay native). Context loss keeps
  the last blitted pixels and auto-recovers on restore; repeated losses fan
  out to the CPU canvas path. `createWebglGlassRenderer` remains available
  standalone (the scene controller uses it).
- **One flush per frame.** `instance.update()` only queues. A microtask at
  the end of the task draws every queued instance into its own rectangle of
  the shared canvas (`render/atlas-pack.ts`: shelf packing, canvas sized in
  128 px steps, shrinking after 60 smaller flushes) and only then copies the
  rectangles out with `copy` compositing. All the GL work comes before the
  first copy, so the browser resolves the GL canvas once per flush instead of
  once per instance; a React commit or a rAF tick is one flush however many
  nodes it touches. The glass shader takes its coordinates from the exact
  pixel position, so a draw is bit-identical wherever it is packed.
- **The copy out is chosen by measuring.** Chrome and Safari copy a
  rectangle of the GL canvas on the GPU (about 0.01 ms of main thread).
  In Firefox every copy holds the main thread, for a time that grows with
  the size of the whole GL canvas (as if it were read back each time), so a
  flush costs instances times canvas area: 24 pills took 24 ms a frame. The compositor
  (`render/blit-strategy.ts`) starts with direct copies; when one flush of
  two or more holds the main thread for 2 ms, the next flushes copy both
  ways and time each, and after the snapshot wins twice running every flush
  takes one `transferToImageBitmap()` snapshot and copies from that (the
  same pixels; 24 pills: 2.4 ms). Where direct copies are quick nothing is
  tried. `__LIQUID_GLASS_PERF__.snapshot().blitStrategy` says which is in
  use. Measured on Playwright's Firefox build only; a Firefox whose direct
  copy is fast would simply stay on it.
- **So is the size of the shared canvas.** A page mostly redraws one
  control at a time, which the snapshot does nothing for: what that copy
  costs in Firefox is the canvas it reads, and the sizer keeps the canvas as
  big as the largest recent flush (the mount). So once 8 of 16 flushes in a
  row have each held the main thread for a millisecond, the canvas is sized
  for each flush instead ("snug": still in 128 px steps, no memory of
  earlier flushes). On the playground in Firefox that took the copy from
  2.1 to 1.4 ms a flush on the button, 2.6 to 2.1 on the keypad and 7.8 to
  3.6 on Control Center (five runs each); frames missed in those sweeps did
  not change, the copy is not what misses them. Chrome and Safari never
  meet the condition and keep the sizer: resizing a WebGL canvas is what
  costs there (+0.4 to 0.5 ms a frame when a pill and a panel take turns).
  `snapshot().canvasFit` says which is in use.
  `compositor.flush()` draws sooner; pixels are otherwise on screen in the
  same frame as the call.
- **Displacement maps are globally cached.** `getCachedDisplacementMap`
  (`engine/map-cache.ts`, byte-budget LRU keyed by `mapKey` + engine mode)
  serves shared, immutable maps to all consumers; the SVG path adds a PNG
  data-URL cache (`render/svg/map-url-cache.ts`). Map textures are pooled by map
  identity in the compositor. Component `mapSize` defaults to
  `autoMapSize(lens, dpr)` — small controls get small maps.
- **Repaints are keyed by content, not closure identity.** GlassNode's
  `sourceVersion` prop decouples redraws from React render identity; it also
  feeds the local `sceneKey` so the GPU blur and even the source draw callback
  are skipped for unchanged content. Every compositor instance keeps its own
  blurred backdrop texture (64 MB cap, least recently drawn released first),
  so that skip holds on a screen full of controls, not only for the one drawn
  last.
- **Blur works on cells, not device pixels.** A blurred backdrop holds no
  detail finer than its blur, so `render/webgl/blur.ts` first averages the
  scene into cells of `sigma / 2.5` device pixels (4 at most) and blurs that
  grid; the glass pass reads it back with bilinear filtering. Blurs with a
  sigma under 5 device pixels stay at full resolution. Above that, the grid
  has the same number of cells at 1x, 2x and 3x, and a heavy blur costs about
  what a light one does. Accuracy against an exact Gaussian is pinned by
  `blur-quality.browser.test.ts`.
- **Startup does not wait for the shader compiler.** `render/webgl/programs.ts`
  issues every compile and link before asking how any went, and in Chrome and
  Safari polls `KHR_parallel_shader_compile` from timer tasks instead of
  reading the status (which blocks). The compositor accepts updates meanwhile
  and draws them in one flush when the programs are done; until then a node
  shows its surface without refraction. `preloadLiquidGlass()` starts the
  same work before the first component mounts. Firefox cannot report
  progress and builds on the spot.
- **The glass pass runs the shader its shape needs.** The shaders are `.glsl`
  files under `render/shaders/`, with `#define`s written in front by
  `shaderSource()`. `glass.frag.glsl` builds twice: `MERGED 0` for a rounded
  rect (under half the code, 12 uniforms), `MERGED 1` for merged shapes with
  their chrome and shadow (38 uniforms). `render/webgl/glass-programs.ts`
  owns the two programs. The shared compositor builds the rect one with the
  blur programs and, where builds run in the background, the merged one
  alongside; elsewhere, and in a standalone renderer, the second program is
  built when a draw first needs it (`prepare()` reports whether it is
  there). Chroma 0 is a branch on a uniform, not a third program: the shader
  then reads the backdrop once instead of three times, which takes effect the
  moment the quality governor drops chroma.
- **State that did not change is not sent.** Each glass program remembers the
  last value of every uniform and skips the call when it is the same, so a
  repeated draw sends none and a moved lens sends two or three. Within a
  flush the compositor binds the canvas once for all its glass passes, not
  once per pass; in Firefox that bind cost more than the rest of the pass.
- **Press tweens** quantize the glow term
  (`boostLens({ glowSteps })`) so a press touches a bounded set of cached maps
  while scale stays continuous via uniforms.
- **Everything that animates shares one frame loop.** `motion/ticker.ts`
  runs each frame in three passes: `motion` (advance springs and tweens),
  `read` (measure the DOM), `draw` (write styles, draw canvases). The press
  tween, the deformation and grab hooks, the dropdown's morph, the quality
  sampler and the controller's coalesced apply all join it, so there is one
  `requestAnimationFrame` per frame however many controls are moving, and
  every layout read of a frame comes before its first write. It asks for
  frames only while someone is subscribed.
- **Motion does not depend on the frame rate.** `motion/spring.ts` evaluates
  the exact solution of the damped oscillator, so a spring is in the same
  place after 100ms at 60Hz, at 120Hz and through dropped frames. The
  gesture state (`motion/press.ts`, `deformation.ts`, `grab.ts`) is free of
  React and the DOM and stepped with frame deltas; the hooks in
  `react/material/` only feed it pointer events and write its output to
  elements. The design-system controls keep no pointer maths of their own:
  the slider and the switch map the pointer with `motion/track.ts`, step
  values with `motion/slider.ts`, and tell a tap from a drag with
  `motion/switch.ts`. Every tuning number, theirs included, is in
  `motion/constants.ts` (exported as `glassMotion`), so the button and the
  dropdown's trigger read the same press numbers instead of mirroring them.
- **Idle is free.** Renderers draw on demand only; the controller skips
  no-op applies via draw keys; `scene/render-gate.ts` (shared
  IntersectionObserver + visibilitychange) suspends offscreen/hidden glass and
  repaints on re-entry.
- **Degradation is principled.** `scene/quality.ts` watches frame pacing while
  glass work happens (idle = sampler off) and steps quality down/up with
  hysteresis: smaller maps → no chroma separation → surface-only tint (the
  same fallback as `prefers-reduced-transparency`). Opt out per node with
  `adaptiveQuality={false}`.
- **Counters are always on.** `scene/perf-stats.ts` exposes draws/sec by
  backend, map/blur cache hit rates, main-thread time per stage (source,
  blur, glass, blit), compositor flushes and instances per flush, how the
  compositor copies out and sizes its canvas (`blitStrategy`, `canvasFit`),
  shader
  program builds (main-thread time and time until usable), and live GL
  context counts (`__LIQUID_GLASS_PERF__.snapshot()` in the console; the
  playground renders a PerfOverlay). GPU time per flush is opt-in
  (`setGlassGpuTimingEnabled(true)`, where the browser has
  `EXT_disjoint_timer_query_webgl2`).

## Testing

`packages/liquid-glass` has three layers:

- `bun run test` — jsdom unit tests (a hand-rolled GL stub stands in for
  WebGL2).
- `bun run test:browser` — the same code against a real GPU in a headless
  browser. The **pixel guard** renders a fixed matrix of draw inputs through
  the standalone renderer (the reference) and through the compositor and
  requires identical pixels; a change that claims to be pixel-neutral has to
  keep it green. `motion.browser.test.ts` runs the frame loop, the springs
  and the hooks against the real frame clock and layout engine.
  `glass-node.browser.test.ts` mounts the React `GlassNode` and
  `createGlassNode` side by side and requires the same element and the same
  pixels after every change. `blit-strategy.browser.test.ts` requires the
  snapshot copy and the snug canvas to give the pixels of the direct copy
  and the roomy canvas, and checks which each browser settles on. System Chrome by default; `LG_BROWSER=webkit`, `firefox` or
  `all` runs Playwright's builds (`bunx playwright install webkit firefox`
  once).
- `bun run bench:browser` and `bun run bench:engine` — throughput numbers
  (compositor ms/frame by instance count; TS versus WASM map generation).
  They report, they do not assert.

## Measured and Not Done

- **Drawing in a worker (and the iOS 120 Hz tricks that depend on it).**
  Moving the GL context to a worker would take the glass passes off the main
  thread. Measured on the playground (press sweeps over the button, the
  iPhone keypad and Control Center; a slider drag), the main thread spends
  on blur + glass + blit per compositor flush: about 0.5–0.8 ms in Chrome,
  1.6–2.0 ms in WebKit and 2.2–4.2 ms in Firefox, against a 16.7 ms frame.
  WebKit held a 17 ms median frame with an 18 ms 95th percentile throughout.
  Firefox does miss frames in the sweeps, but its GL time is at most a
  quarter of a frame, and most of that is the copy into the visible
  canvases, which a worker would still have to make (and which has since
  been cut down on the main thread: see "The copy out is chosen by
  measuring" and the bullet after it, above). The worker would cost a
  frame of lag against DOM transforms (the lens follows a CSS transform
  written on the main thread) and the CPU fallback, which draws into the
  same visible canvas. The most it could give back is about 4 ms on a frame
  that draws in Firefox and under 2 ms elsewhere, so it stays undone.
  Revisit if a page has to animate dozens of nodes at once.

## Deferred Work

- Multi-lens target assignment and merged maps.
- Video (`HTMLVideoElement`) sources for the WebGL renderer.
- Production Button/Switch/Slider components in a consuming design system.
- Native Swift/Kotlin bindings.
- Published package release automation.
