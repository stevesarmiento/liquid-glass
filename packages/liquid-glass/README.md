# liquid-glass

[![CI](https://github.com/stevesarmiento/liquid-glass/actions/workflows/ci.yml/badge.svg)](https://github.com/stevesarmiento/liquid-glass/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/stevesarmiento/liquid-glass/blob/main/LICENSE)

Universal liquid glass engine and web adapter.

This package is early and moving quickly. It is ready for experimentation, but APIs and rendering internals can change before a stable 1.0 release.

The package exposes:

- deterministic lens math and displacement map generation
- TypeScript engine (the default)
- optional Rust/WASM engine (`mode: "wasm"`)
- scene-level DOM/SVG, canvas, and WebGL2 controller
- a framework-free glass node for controls (`createGlassNode`)
- component-local canvas and WebGL2 renderers
- React primitives via `liquid-glass/react`

## Install

```sh
bun add liquid-glass
```

## Engine

```ts
import { createLiquidGlassEngine, getSharedLiquidGlassEngine, normalizeLensParams } from "liquid-glass";

// Shared — preferred so N components reuse one engine.
const engine = getSharedLiquidGlassEngine();

// Or construct a private instance explicitly.
const ownEngine = createLiquidGlassEngine();

const lens = normalizeLensParams({ width: 180, height: 120 });
const map = engine.generateDisplacementMap(lens);
```

The default engine (`mode: "auto"`, same as `"ts"`) is TypeScript: ready
synchronously, nothing to download. `mode: "wasm"` opts in to the Rust/WASM
build of the same maths, which produces the same maps within one byte step.
It is not the default because it is not faster: measured across map sizes
from 32 to 1024 px, the TypeScript engine is 1.0–1.3x faster in V8 and
1.2–1.7x faster in JavaScriptCore (`bun run bench:engine`,
`bun run bench:browser`).

### WASM loading (opt-in)

With `mode: "wasm"`, the WASM engine is loaded through the package's `#wasm` subpath import
(`package.json` `"imports"`), which resolves to the wasm-pack glue at
`wasm/liquid_glass_core.js`. Node, Vite, webpack 5, and esbuild all resolve
subpath imports, and the glue locates `liquid_glass_core_bg.wasm` with
`new URL(..., import.meta.url)`, which those bundlers turn into an emitted
asset automatically.

If loading fails (e.g. plain Node, where `fetch` cannot read `file:` URLs),
the engine warns once in development, `engine.ready` rejects with the error,
and the engine keeps serving maps from the TypeScript implementation.

## Styles

The React primitives inject their stylesheet at runtime: on first mount they
append a single `<style data-liquid-glass>` tag (SSR-safe, idempotent). No
setup needed.

If you prefer an explicit stylesheet (e.g. strict CSP without
`style-src 'unsafe-inline'`), import the emitted CSS instead — the injected
tag is deduped either way:

```ts
import "liquid-glass/styles.css";
```

You can also call `ensureLiquidGlassStyles()` from `liquid-glass/react`
yourself to inject eagerly (e.g. before first paint).

## React

```tsx
import { LiquidGlass } from "liquid-glass/react";

export function Example() {
  return (
    <LiquidGlass lens={{ width: 180, height: 120 }} x={0.5} y={0.5}>
      <div>content</div>
    </LiquidGlass>
  );
}
```

`LiquidGlass` also passes the multi-lens "liquid blend" controller options
through: `lenses` (two or more entries merge into one metaball blob — this
needs a pixel-readable scene, so set `sourceImageUrl`), `blend` (smooth-union
distance in px, default 40), `tint` (shader-drawn chrome for merged mode), and
`controllerRef` for imperative access to the underlying controller — use
`setLensPosition` as a drag fast path that skips React re-renders. See
[Multiple lenses (liquid blend)](#multiple-lenses-liquid-blend) for the full
semantics.

```tsx
import { useRef } from "react";
import { LiquidGlass, type LiquidGlassController } from "liquid-glass/react";

export function MergedExample() {
  const controllerRef = useRef<LiquidGlassController | null>(null);

  // rAF-batched fast path: drag the second circle without re-rendering React.
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    controllerRef.current?.setLensPosition(1, {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    });
  };

  return (
    <div onPointerMove={onPointerMove}>
      <LiquidGlass
        sourceImageUrl="/scene.jpg" // merged rendering refracts this image
        lens={{ width: 120, height: 120, radius: 60 }} // shared optics + defaults
        blend={40}
        tint="aqua"
        lenses={[
          { position: { x: 0.35, y: 0.5 } },
          { position: { x: 0.65, y: 0.5 }, width: 80, height: 80, radius: 40 },
        ]}
        controllerRef={controllerRef}
      >
        <img src="/scene.jpg" alt="" style={{ display: "block", width: "100%" }} />
      </LiquidGlass>
    </div>
  );
}
```

`LiquidGlass` is the scene-level wrapper. For design-system primitives such as slider thumbs, switch knobs, and buttons, use `GlassNode` and `GlassSurface`:

```tsx
import { GlassNode } from "liquid-glass/react";

<GlassNode
  lens={{ width: 63, height: 34, radius: 80 }}
  sourceWidth={244}
  sourceHeight={44}
  lensX={90}
  lensY={5}
  sourceChildren={<span className="local-control-source" />}
  drawSource={({ ctx }) => {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 244, 44);
  }}
/>;
```

For non-React component adapters, use `renderLocalGlassCanvas` from the root package.

### Material behaviors

The glass material's interaction physics are public hooks in
`liquid-glass/react`, so custom surfaces compose the same feel as the
design-system components:

- `useGlassPress(options?)` — the press state machine: pressed + post-release
  hold (default 320ms), a press tween (`progress` 0..1, ease-out cubic,
  reduced-motion aware), spreadable `handlers` (pointer-capture safety,
  Space/Enter parity), imperative `press`/`holdRelease`/`releaseIfIdle`/
  `cancel`, and `boostLens(lens, boost?)` for progress-scaled optics.
- `useGlassDeformation(ref, options?)` — imperative spring-driven deformation:
  `setPull(px, velocity?)` tracks stiff (972/60.2, no overshoot) through a
  rubberband curve, `release()` bounces back underdamped (447/18.6),
  `cancel()` clears. The default "pull" mode stretches from an edge anchor
  with cross-axis volume conservation; "press" mode compresses around the
  center (a press squish). Writes `transform` directly each frame — no React
  state per frame.
- `useGlassGrab(ref, options?)` — grabbable material: press-and-drag does not
  move the element, it elastically deforms it — the 2D deflection vector is
  rubberbanded, the element translates/stretches toward the pull while
  constricting across it (volume conservation), and release springs back
  underdamped with a bounce. Spreadable pointer `handlers` or imperative
  `grab`/`pull`/`release`/`cancel`; `onDeflection(dx, dy)` (with
  `applyTransform: false`) drives non-DOM material like canvas lens geometry.
- `useGlassHoverTint(tint, options?)` — hover as material: a denser, more
  saturated tint variant instead of a CSS filter.
- `<GlassPressEffects progress={...} />` — overexposure bloom + cursor light
  riding the press tween; feed the cursor with
  `updateGlassPointerLight(el, event)`.
- `createSpring` / `rubberband` — the pure physics underneath (also exported
  from the package root). The spring follows the exact solution of the damped
  oscillator, so the motion is the same at 60 and 120Hz and through dropped
  frames.

All of these animate on one shared frame loop, `glassTicker`: every frame it
runs each subscriber's `motion` pass (advance springs and tweens), then every
`read` pass (measure the DOM), then every `draw` pass (write styles, draw
canvases). There is one `requestAnimationFrame` per frame however many
controls are moving, and layout is computed at most once per frame. Join it
from your own code with `glassTicker.add({ motion, read, draw })` — it
returns the function that leaves — or `glassTicker.once("draw", fn)`.

The state behind the hooks is exported too, free of React and the DOM, for
controls that are not React components: `createGlassPressMachine`,
`createGlassPressTween`, `boostGlassLens`, `createGlassDeformationMachine`,
`computeDeformationTransform`, `createGlassGrabMachine`,
`computeGrabTransform`. So is the arithmetic of the sliding controls:
`trackPointer` (pointer x → the thumb's position along its track, plus how
far past the end it is pulled), `sliderPercent` / `snapSliderValue` /
`sliderValueAt` (range and step maths), and `createGlassSwitchGesture` /
`switchCheckedAt` (tap versus drag, and the click a drag must swallow).

Every tuning number — the hooks' defaults and the design-system controls'
own (`BUTTON_*`, `SLIDER_*`, `SWITCH_*`, `DROPDOWN_*`) — is in `glassMotion`.

```tsx
import { useRef } from "react";
import { GlassPressEffects, useGlassDeformation, useGlassPress } from "liquid-glass/react";

function PressableGlass() {
  const ref = useRef<HTMLDivElement>(null);
  const press = useGlassPress<HTMLDivElement>();
  const squish = useGlassDeformation(ref, { axis: "y", mode: "press", maxPx: 2, falloffPx: 12 });

  return (
    <div
      ref={ref}
      {...press.handlers}
      onPointerDown={(e) => {
        press.handlers.onPointerDown(e);
        squish.setPull(14);
      }}
      onPointerUp={(e) => {
        press.handlers.onPointerUp(e);
        squish.release(); // springs back with the material bounce
      }}
      style={{ position: "relative", overflow: "hidden", borderRadius: 18 }}
    >
      Press me
      <GlassPressEffects progress={press.progress} />
    </div>
  );
}
```

## Controller

`createLiquidGlassController` drives a scene-level lens over arbitrary DOM. It
observes its container (and target, in target mode) with `ResizeObserver` and
coalesces all updates — `setPosition`, `update`, resizes — into a single apply
per animation frame.

```ts
import { createLiquidGlassController } from "liquid-glass";

const controller = createLiquidGlassController({
  container,
  source,
  lens: { width: 180, height: 120 },
  // safariRefresh: cycle the SVG filter id whenever filter internals change so
  // Safari does not render stale output during drags. Defaults to isSafari().
  safariRefresh: undefined,
  // respectReducedTransparency (default true): when the user prefers reduced
  // transparency, the displacement filter is skipped entirely.
  respectReducedTransparency: true,
});

controller.setPosition({ x: 0.5, y: 0.5 }); // batched, applied next frame
controller.destroy(); // cancels pending frames, disconnects observers
```

### Multiple lenses (liquid blend)

Passing two or more entries in `lenses` (up to 4) renders them as one merged
"liquid blend" blob: per-lens rounded-rect SDFs are joined with a smooth union
(`blend`, in px) and a single merged displacement map covers the lenses'
bounding region. The map's alpha channel encodes a signed-distance band
around the blob edge (`alpha = 0.5 - d / (2 * MERGED_ALPHA_DISTANCE_RANGE)`,
exported from the root), which the renderers decode back into a crisp
antialiased mask — and which the WebGL shader also uses to draw the glass
**chrome** (backdrop saturation, tint fill, a per-lens interior highlight
glow, border band, an angular-profile rim highlight, and a drop shadow
composited under the blob) directly from the merged SDF, so the chrome merges
with the metaball instead of being separate DOM circles.

```ts
const controller = createLiquidGlassController({
  container,
  source,
  target,
  mode: "target",
  sourceImageUrl: "/scene.jpg", // required for merged rendering
  lens: { width: 120, height: 120, radius: 40 }, // shared optics + defaults
  blend: 40, // smooth-union distance in px (default 40)
  tint: "aqua", // chrome drawn by the shader from the merged SDF
  lenses: [
    { position: { x: 0.35, y: 0.5 } },
    { position: { x: 0.65, y: 0.5 }, width: 80, height: 80, radius: 28 },
  ],
});

// Fast per-lens drag path, rAF-batched like setPosition.
controller.setLensPosition(1, { x: 0.7, y: 0.55 });
```

Constraints and behavior:

- Merged mode needs a pixel-readable scene, so it always renders through the
  WebGL/canvas overlay: with `renderer: "auto"` (or `"webgl"`) it prefers
  WebGL on **all** browsers (not just Safari) and falls back to the CPU canvas
  when WebGL2 is unavailable. With `renderer: "svg"` or without
  `sourceImageUrl`, merged rendering is impossible — the controller warns once
  (dev only) and renders only the first lens through the regular single-lens
  path.
- Perf: the merged map is cached by a key that quantizes lens offsets
  _relative to the first lens_ to 1px, so a static blob — or the whole group
  translating together — reuses the cached map. Dragging one lens relative to
  the others regenerates the map each (rAF-batched) frame; keep `lens.mapSize`
  moderate if that matters.
- A single `lenses` entry behaves exactly like `position` plus the optional
  per-lens `width`/`height`/`radius` overrides; `setLensPosition(0, ...)` also
  works in plain single-lens mode as an alias of `setPosition`.
- `tint` accepts a preset name, a `GlassTintInput`, or a resolved `GlassTint`
  (same as the React components). The controller derives the chrome from it:
  fill from `background`, a 1px border from `border`, rim highlight color
  and strength from `highlight` (its alpha, floored at a subtle 0.18 so
  presets with transparent highlights still catch light at the top), the lobe
  shape from `highlightSpread`/`highlightCore`/`highlightWidth`/
  `highlightHeight`, the light direction from the highlight position rotated
  by `highlightRotation` (defaulting to top light), backdrop saturation from
  `saturation` (the CSS chrome's `backdrop-filter: saturate(...)`,
  reproduced in-shader), and a drop shadow from `shadow`. The `highlight`
  also drives a per-lens **interior glow** — the reference CSS chrome's
  `radial-gradient(ellipse W H at X Y, HL 0%, HL core, transparent spread)`
  background layer plus its blurred `::before` hot-spot — anchored at
  (`highlightX`, `highlightY`) and sized (`highlightWidth`,
  `highlightHeight`) as fractions of each lens box, with the same
  core/spread stops and the hot-spot rotated by `highlightRotation`; its
  alpha is `highlightOpacity` directly (no 0.18 floor — preset tints with
  transparent highlights get no interior wash). The glow is composited over
  the tint fill, under the border, and masked by the blob. The shadow's
  geometry mirrors the reference CSS chrome's `box-shadow: 0 18px 48px`,
  scaled uniformly so offset + blur fit inside the map's
  ±`MERGED_ALPHA_DISTANCE_RANGE` (40px) alpha band — beyond it the decoded
  distance saturates and the shadow would clip. Parsed colors are cached per
  tint, and `parseCssColor` (rgb/rgba/#hex → 0..1 RGBA floats) is exported.
  Known divergences: the CPU canvas fallback draws the same saturation +
  fill + interior glow (both lobes) + border + drop shadow but shades the
  border flat (no rim highlight); the shader rim highlight is an angular
  lobe — visually close to, but not pixel-exact with, the CSS chrome's
  border catch-light; and the interior glow's hot-spot approximates the CSS
  `blur(10px)` by widening the core→spread fade band rather than a true
  Gaussian (its mask uses the farthest-corner ellipse radii,
  √2 × the `::before` half-extents).
  Single-lens paths ignore `tint` entirely (style your own overlay as
  before).

## Glass node (no framework)

`createGlassNode` is a glass control as a plain object: one element holding a
refracting canvas and its surface. It is what the React `GlassNode` draws
from a canvas source — the same element, the same pixels (a real-browser
test holds the two to pixel equality), the same shared WebGL2 context — with
the quality governor, offscreen pausing and reduced transparency built in.

```ts
import { createGlassNode } from "liquid-glass";

const node = createGlassNode({
  lens: { width: 96, height: 56, radius: 28 },
  sourceWidth: track.clientWidth,
  sourceHeight: track.clientHeight,
  lensX: 0,
  lensY: 8,
  // Draw what is behind the glass. `ctx` is already scaled to CSS px.
  drawSource: ({ ctx, metrics }) => drawScene(ctx, metrics.sourceWidth, metrics.sourceHeight),
  // Bump when the drawn content changes. While it is the same, moving the
  // lens skips the scene redraw and its blur.
  sourceVersion: 0,
});

// The node fills its positioned parent, so put it in a box the size of the lens.
thumb.append(node.element);

node.update({ lensX: 120 }); // any number of calls in a frame make one draw
node.invalidate(); // redraw although no option changed
node.destroy(); // removes the element, gives up the compositor registration
```

- Options mirror `GlassNode`'s props: `lens`, `tint`, `sourceZoom`,
  `renderer` (`"auto"`, `"webgl"` or `"canvas"`), `surfaceTone`,
  `surfaceBlur`, `className`, `surfaceClassName`,
  `respectReducedTransparency`, `adaptiveQuality`, `pauseOffscreen`,
  `resizeSettleMs`, `engineMode`, `disabled`.
- Draws are made on the shared frame loop (`glassTicker`'s draw pass), and
  only when something the pixels depend on changed. A new `tint` restyles the
  surface without redrawing.
- It refracts what `drawSource` draws. To refract live DOM, or to float a
  lens over a page or an image, use the [controller](#controller).
- The motion of the React controls is plain objects too
  (`createGlassPressMachine`, `createGlassDeformationMachine`,
  `createGlassGrabMachine`, `glassTicker`); feed their output to
  `node.update({ lens })` and to the element's transform.

### Thumb lens

The thumb of a switch or a slider can be drawn by its own pass instead of a
displacement map: a white thumb at rest that lifts into a clear lens while it
is held, pinching what is under it (a switch) or bending it at the rim (a
slider), inside a dark hairline over a ring of shadow.

```ts
import {
  createGlassNode,
  createGlassThumbSwitchMachine,
  glassThumbLensRect,
  glassThumbLook,
  warmGlassThumb,
} from "liquid-glass";

warmGlassThumb(); // build the pass before the first press
const look = glassThumbLook("switch", "light"); // every number of the look; change any
const machine = createGlassThumbSwitchMachine(false);
machine.layout({ width: 54, travel: 18, rtl: false });

// A press, then every frame:
machine.press(x, performance.now());
const frame = machine.advance(dtSeconds, nowMs); // progress, stretch, offset, on, moving
const rect = glassThumbLensRect({ width: 32, height: 20 }, frame, "switch", look);
node.update({
  lens: { width: rect.width, height: rect.height, radius: rect.height / 2 },
  lensX: thumbX + frame.offset + rect.x,
  lensY: thumbY + rect.y,
  thumb: { kind: "switch", lift: frame.progress, alpha: frame.progress, look },
});
node.flush(); // draw in this frame rather than the next
```

- `thumb` on `createGlassNode` turns the node into that pass. The drawing
  reaches past the lens's box (hairline, shadow), so nothing around the node
  may clip it; `drawSource` draws the same scene wherever the lens is.
- `glassThumbLook(kind, appearance)` gives the defaults for a light or a dark
  surface; `resolveGlassThumbLook(kind, appearance, overrides)` lays your
  numbers over them. `GlassThumbLook` documents each one.
- The library's own lens goes over that look, off by default: `scaleX`,
  `scaleY`, `depth`, `dome`, `splay`, `maxSlope` (displacement, added to the
  thumb's own bend), `chroma` (colour separation along the whole bend),
  `glow`, `edge` and their shape settings (light on the face), and `blur`.
  They are look settings with the names, units and limits of `LensParams`,
  and they come in with the lift;
  `glassThumbOpticsFromLens(lens)` picks them out of a lens's settings. A
  node's `sourceZoom` applies to a thumb as to any node.
- A tint goes over the lens too: `thumb: { ..., tint: glassThumbTint("aqua") }`.
  `glassThumbTint` takes what a node's `tint` takes (a name, your own
  colours, a resolved tint) and gives the numbers the pass draws with, or
  null for none: a fill, a border, a glow inside, saturation, and the
  shadow's colour and strength (a shadow opacity of 0.28, the default, leaves
  the look's own shadow). A thumb node's own `tint` option is not used.
- `createGlassThumbSliderMachine()` is the slider's counterpart: the lens
  squashes with its speed, wobbles when it stops, and stretches when it is
  pulled past an end.
- Both machines take `deformation: () => boolean` (false: the lens keeps its
  shape and is not pulled past an end); the slider's also takes `lag` (false:
  it does not trail a fast drag or wobble).
- Without WebGL2 the same pixels are computed on the CPU.
- A thumb node takes no part in the adaptive quality governor: it has no
  map or chroma to give up, so it is drawn the same at every level. Under
  `prefers-reduced-transparency` it draws nothing (`node.refracting` is
  false): show the resting thumb instead.

The drawing, the default numbers and the motion are ported from
[unzoid/liquid-glass](https://github.com/unzoid/liquid-glass) (MIT); see
`THIRD_PARTY_NOTICES.md`. The lens settings above are this library's own.

### Surface glass

A button, a menu or a dialog can be drawn the same way: as one body of glass,
by its own pass, instead of a displacement map. The scene behind it is
frosted, the rim bends it, the face is toned, and the lighting, the hairline
and the shadow are drawn with it, all in the canvas.

```ts
import {
  createGlassNode,
  createGlassSurfacePressMachine,
  glassSurfaceLook,
  glassThumbTint,
  warmGlassSurface,
} from "liquid-glass";

warmGlassSurface(); // build the pass before the first surface is shown
const look = glassSurfaceLook({ appearance: "light", width: 120, height: 44 });
const node = createGlassNode({
  lens: { width: 120, height: 44, radius: 22 },
  // The frost reads the scene around the box: draw about 2.5 x the frost more on every side.
  sourceWidth: 170,
  sourceHeight: 94,
  lensX: 25,
  lensY: 25,
  drawSource,
  surface: { look },
});

// A press: the body grows, follows the pointer a little, and gathers light.
const press = createGlassSurfacePressMachine();
press.size(120, 44);
press.press();
const frame = press.advance(1 / 60);
node.update({ surface: { look, light: frame.light } });
```

- `surface` on `createGlassNode`, and on the React `GlassNode`, turns the
  node into that pass. `lens` then only gives the box and its radius. The
  drawing reaches past the box for the hairline and the shadow
  (`glassSurfaceBleed(look)`).
- `glassSurfaceLook({ material, appearance, width, height, floating, tintAmount })`
  gives the defaults: `"regular"` glass (frosted, toned) or `"clear"` (no
  frost, colour fringes at the rim), on a light or a dark page; larger glass
  casts a softer shadow, and `floating` glass (menus, dialogs) the deep one.
  `resolveGlassSurfaceLook(options, overrides)` lays your numbers over them;
  `GlassSurfaceLook` documents each one.
- This library's own lens goes over the look, as on a thumb: `scaleX`,
  `scaleY`, `chroma`, `glow`, `edge`, `blur` (added to the frost), `depth`,
  `dome`, `splay` and the rest, all off by default.
  `glassSurfaceOpticsFromLens(lens)` picks them out of a lens's settings.
- A tint goes over it too: `surface: { look, tint: glassThumbTint("aqua") }`,
  with the fill, border, highlight, saturation and shadow a node's `tint`
  has. The look's own `tintColorR/G/B` and `tintColor` lay a colour over the
  face that keeps the light and dark behind it.
- `surface.light` (0..1) is the light a press gathers; `surface.alpha` how
  much of the body is there.
- `createGlassSurfacePressMachine()` is the motion of a pressed surface: it
  grows (`glassSurfacePressScale(width)`), is pulled a little by the pointer
  with a rubber band, and lights up. `advance(dt)` returns the grown and
  pulled `body`, the `scale`, the `light` and whether it is still `moving`.
  `deformation: () => false` keeps it from being pulled; `lag: () => false`
  puts the pull on the pointer at once; `reducedMotion` leaves only the light.
- `createGlassDialogMotion()` is how a dialog arrives and leaves: `aim(open)`,
  `advance(dt)`, and `frame(width, height, radius)` for where the glass is
  (it springs up from 0.88 of its size, a little below its place), how much
  of it there is (`alpha`), how much scrim, and the scale, offset and blur
  of its content.
- `createGlassMenuMorph()` is a button that grows into a menu and back:
  `frame({ button, panel, radius })` gives the body between the two boxes,
  its corner radius (a drop until it is nearly open), how much of the
  button's face is left, and the alpha, scale, offset and blur of the
  menu's content. `mixGlassSurfaceLook(from, to, t)` is the look in between.
- Without WebGL2 the same pixels are computed on the CPU.
- Until the pass is built (the first surface on a page), and where glass
  cannot be drawn (`prefers-reduced-transparency`, `disabled`), the node's
  surface element and its `tint` stand in. A surface node takes no part in
  the adaptive quality governor.

The drawing, the default numbers and the press are ported from
[unzoid/liquid-glass](https://github.com/unzoid/liquid-glass) (MIT); see
`THIRD_PARTY_NOTICES.md`. Three things differ from it: the hairline is weighed
against the frosted scene rather than the sharp one, frost is this library's
own blur stage, and a menu is the button's own body grown, not a second body
that melts out of it (this library draws one body per surface).

## Renderers

The controller and `GlassNode` accept a `renderer` option: `"svg"`,
`"canvas"`, `"webgl"`, or `"auto"` (default).

| Renderer | Scene source                   | Notes                                                                                                                                                                                            |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `svg`    | live DOM                       | `feDisplacementMap` filter; the only renderer that can refract arbitrary HTML.                                                                                                                   |
| `webgl`  | image / canvas / `ImageBitmap` | WebGL2 fragment shader; GPU Gaussian blur (downsampled when wide), then displacement, chroma split, and specular in one draw. Fastest path.                                                      |
| `canvas` | image / canvas                 | CPU per-pixel sampling (`renderLocalGlassCanvas` / the controller's canvas overlay). Slow but dependency-free; the universal fallback.                                                           |
| `auto`   | —                              | SVG for DOM scenes. Where the CPU canvas used to be chosen (Safari + `mode: "target"` + `sourceImageUrl`, or `GlassNode` `drawSource`), WebGL is tried first and the CPU canvas is the fallback. |

WebGL capabilities and limitations:

- Requires a WebGL2 context. When `getContext("webgl2")` fails (old browsers,
  jsdom, blocklisted GPUs), creation returns `null` and callers fall back to
  the CPU canvas automatically; an explicit `renderer: "webgl"` downgrades the
  same way.
- Needs a pixel-readable scene source (image, canvas, or `ImageBitmap`). It
  cannot refract live DOM — that remains SVG-only.
- On `webglcontextlost` the controller/`GlassNode` fall back to the CPU canvas
  and switch back when the context is restored. `destroy()` releases all
  textures, framebuffers, programs, and buffers and loses the context.
- Pixel math matches the CPU path exactly (displacement decode, per-channel
  chroma offsets `1 + 0.2c` / `1 + 0.1c` / base, `specularAlpha` math, rounded
  rect radii). Two deliberate improvements: the scene blur is a true
  variance-matched Gaussian instead of the CPU's box blur (slightly smoother
  tails), and the displacement map and mask edge are sampled with linear
  filtering/antialiasing instead of nearest/binary.
- The blur costs about the same at every size. Wide blurs (sigma of 5 device
  pixels and up, roughly `blur` 4 at 2x) run on a grid of cells up to 4 device
  pixels wide instead of on every pixel; a blurred picture holds no detail
  finer than that. The result stays within 4 of 255 levels of an exact
  Gaussian at every `blur` and pixel ratio, which
  `blur-quality.browser.test.ts` checks in Chrome, Safari and Firefox.
- The glass pass is two shader programs built from one source
  (`render/shaders/glass.frag.glsl`): one for a single rounded rect, one for
  merged shapes and their chrome. A rect lens runs a shader well under half
  the size, with 12 uniforms instead of 40. With `chroma: 0` either program reads the
  backdrop once per pixel instead of three times; the adaptive quality
  governor's first step down is exactly that. A uniform is only sent when its
  value changed since the last pass with that program.

For direct use, `createWebglGlassRenderer(canvas, options)` returns a
renderer (or `null`) with `render`, `prepare`, `clear`, `isContextLost`,
`isReady`, and `destroy`; `renderLocalGlassWebgl` is the component-local twin
of `renderLocalGlassCanvas`. `options.maskMode` (`"rect"` by default, or
`"map"`) says which glass program to build first; the other is built the
first time a draw needs it.

### Startup and preloading

WebGL glass needs shader programs: two for the blur, one for rect glass, and
one for merged shapes (`GlassDropdown`, multi-lens blends). Chrome and Safari
build them in the background (`KHR_parallel_shader_compile`), so mounting the
first glass component does not stall the page while the compiler runs. Until
they are done, a component shows its surface (tint, border, highlight)
without refraction, and draws as soon as they are; if they fail to build it
switches to the CPU canvas. Firefox has no way to report progress, so there
the programs are built on the spot: the first three with the context, and the
merged one when a merged shape is first drawn.

To have glass draw on its very first frame, start that work early:

```ts
import { preloadLiquidGlass } from "liquid-glass";

// App start, route prefetch, or hover on a link to a page with glass.
void preloadLiquidGlass();
```

It creates the page's shared WebGL context, builds its programs, and loads
the WASM engine when asked to (`{ engineMode: "wasm" }`). Pass
`{ webgl: false }` on pages whose glass only refracts live DOM. It resolves
with `{ engine, webgl }`, never rejects, and is safe to call repeatedly and
during server rendering.

When driving the pieces yourself:

- `getSharedGlassCompositor()` has `isReady()` and `whenReady()`. Instances
  updated before it is ready are queued and drawn when it is; `flush()` waits
  for the programs instead.
- `createWebglGlassRenderer` takes `onReady`, called once if the renderer was
  created before its programs were done. A `render()` before then waits for
  them, so draw from `onReady` to keep the main thread free.
- `renderer.prepare(maskMode)` says whether a draw with that mask mode would
  go ahead without waiting. If its program is not built yet it starts the
  build and returns `false`, and `onReady` is called again when it is done.
  Call it before each `render()`:
  `if (renderer.prepare("map")) renderer.render(input)`.
- `getGlassPerfSnapshot().programs` reports the builds: how many, whether
  they ran in the background, the main-thread time they took, and the time
  until they were usable.

## Accessibility

- `prefers-reduced-motion`: the interactive surface hover transform/transition
  only activates under `(prefers-reduced-motion: no-preference)`.
- `prefers-reduced-transparency`: the controller and `GlassNode` (via the
  `respectReducedTransparency` option/prop, default `true`) skip refraction
  and render an opaque-ish tinted surface (background alpha raised to 0.85);
  `GlassSurface` drops its backdrop blur via the stylesheet.
- The duplicated refraction source inside `GlassNode` is `aria-hidden`, so
  screen readers only announce your real content once.

## Browser detection

`isSafari()` (exported from the root) is shared by the controller and the
`useIsSafari()` React hook. It rejects Chromium/Firefox shells that embed
"Safari" in their user agent (including iOS `CriOS`/`FxiOS`).

## Contributor Setup

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.13.1 --locked
bun install
bun run build:wasm
```
