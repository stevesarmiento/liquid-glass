import { useEffect, useRef } from "react";
import { createGlassNode, type GlassCanvasSource } from "liquid-glass";
import styled from "styled-components";

import CodeBlock from "../../components/CodeBlock";
import PropsTable, { type PropRow } from "../../components/PropsTable";

const OPTION_ROWS: PropRow[] = [
  {
    name: "drawSource",
    type: "(input: { ctx, metrics }) => void",
    description:
      "Draws what is behind the glass into a 2D context already scaled to CSS px (required). metrics carries the source and lens sizes, the lens position and the pixel ratio.",
  },
  {
    name: "sourceWidth / sourceHeight",
    type: "number",
    description: "Size of the scene drawSource draws, in CSS px (required). 0 shows the surface alone.",
  },
  {
    name: "lensX / lensY",
    type: "number",
    description: "Top-left corner of the lens within that scene, in CSS px (required).",
  },
  {
    name: "lens",
    type: "Partial<LensParams>",
    defaultValue: "DEFAULT_LENS_PARAMS",
    description:
      "Lens size and optics. Without a mapSize the map follows the lens size in device pixels, so small controls get small maps.",
  },
  {
    name: "sourceVersion",
    type: "string | number",
    description:
      "Content version of the scene. With it, the node redraws when this changes (not when the drawSource function is a new one) and the GPU path skips the scene redraw and its blur in between. Fold in everything that changes the drawn pixels.",
  },
  {
    name: "sourceZoom",
    type: "number",
    defaultValue: "1",
    description: "Uniform zoom of the scene about the lens centre, before the displacement.",
  },
  {
    name: "renderer",
    type: '"auto" | "webgl" | "canvas"',
    defaultValue: '"auto"',
    description:
      "auto and webgl draw through the page's one shared WebGL2 context and fall back to the CPU canvas; canvas always draws on the CPU.",
  },
  {
    name: "tint",
    type: "GlassTintName | GlassTintInput | GlassTint",
    defaultValue: '"clear"',
    description: "The surface's fill, border, highlight and shadow.",
  },
  {
    name: "surfaceTone / surfaceBlur",
    type: '"dark" | "light" | "clear" / number | string',
    defaultValue: '"clear" / 0',
    description: "Tone class of the surface, and a backdrop blur for it.",
  },
  {
    name: "className / surfaceClassName",
    type: "string",
    description: "Extra class names for the root element and for the surface.",
  },
  {
    name: "respectReducedTransparency",
    type: "boolean",
    defaultValue: "true",
    description: "Under prefers-reduced-transparency, show a more opaque surface with no refraction.",
  },
  {
    name: "adaptiveQuality",
    type: "boolean",
    defaultValue: "true",
    description:
      "Follow the quality governor: smaller maps, then no chroma separation, then the surface alone, and back.",
  },
  {
    name: "pauseOffscreen",
    type: "boolean",
    defaultValue: "true",
    description: "Stop drawing while offscreen or in a hidden tab; repaint on the way back.",
  },
  {
    name: "resizeSettleMs",
    type: "number",
    defaultValue: "120",
    description:
      "During a run of lens size changes a coarser map is stretched over the exact box; this long after the last one the exact map is generated. 0 turns that off.",
  },
  {
    name: "engineMode",
    type: '"auto" | "ts" | "wasm"',
    defaultValue: '"auto"',
    description: "Which displacement-map engine to use.",
  },
  {
    name: "disabled",
    type: "boolean",
    defaultValue: "false",
    description: "Show the surface alone.",
  },
];

const METHOD_ROWS: PropRow[] = [
  {
    name: "element",
    type: "HTMLSpanElement",
    description:
      "The node. It fills its positioned parent (position: absolute; inset: 0), so put it in a box the size of the lens. Not attached anywhere by default.",
  },
  {
    name: "update(next)",
    type: "(next: Partial<GlassNodeOptions>) => void",
    description:
      "Changes options. Any number of calls in a frame make one redraw, on the shared frame loop. Nothing is redrawn when no input of the picture changed.",
  },
  {
    name: "invalidate()",
    type: "() => void",
    description: "Redraws although no option changed, for a source with no sourceVersion.",
  },
  {
    name: "destroy()",
    type: "() => void",
    description: "Removes the element, cancels pending work and gives up the compositor registration.",
  },
];

const Stack = styled.div`
  display: grid;
  gap: 30px;
`;

const Track = styled.div`
  position: relative;
  width: 100%;
  max-width: 520px;
  height: 72px;
  border-radius: 18px;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  user-select: none;

  canvas.scene {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

const LENS = { width: 96, height: 56, radius: 28 };

/** The scene: what the page shows, and what the glass refracts. */
const drawScene = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, "#0a84ff");
  gradient.addColorStop(0.5, "#bf5af2");
  gradient.addColorStop(1, "#ff9f0a");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  for (let x = 12; x < width; x += 24) ctx.fillRect(x, height / 2 - 12, 3, 24);
  ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
  ctx.fillRect(0, height / 2 - 1, width, 2);
};

function GlassNodeDemo() {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const track = trackRef.current;
    const scene = sceneRef.current;
    if (!track || !scene) return undefined;

    const width = track.clientWidth;
    const height = track.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    scene.width = Math.round(width * ratio);
    scene.height = Math.round(height * ratio);
    const sceneCtx = scene.getContext("2d");
    if (sceneCtx) {
      sceneCtx.scale(ratio, ratio);
      drawScene(sceneCtx, width, height);
    }

    // The box the node fills: the lens, positioned over the track.
    const thumb = document.createElement("div");
    const lensY = (height - LENS.height) / 2;
    thumb.style.cssText = `position:absolute;top:${lensY}px;left:0;width:${LENS.width}px;height:${LENS.height}px;border-radius:${LENS.radius}px`;
    track.append(thumb);

    const drawSource: GlassCanvasSource = ({ ctx, metrics }) =>
      drawScene(ctx, metrics.sourceWidth, metrics.sourceHeight);
    let lensX = (width - LENS.width) / 2;
    const node = createGlassNode({
      lens: LENS,
      sourceWidth: width,
      sourceHeight: height,
      lensX,
      lensY,
      drawSource,
      sourceVersion: 0,
    });
    thumb.append(node.element);
    const place = () => {
      thumb.style.transform = `translateX(${lensX}px)`;
      node.update({ lensX });
    };
    place();

    const onMove = (event: PointerEvent) => {
      if (!track.hasPointerCapture(event.pointerId)) return;
      const left = track.getBoundingClientRect().left;
      lensX = Math.max(0, Math.min(width - LENS.width, event.clientX - left - LENS.width / 2));
      place();
    };
    const onDown = (event: PointerEvent) => {
      track.setPointerCapture(event.pointerId);
      onMove(event);
    };
    track.addEventListener("pointerdown", onDown);
    track.addEventListener("pointermove", onMove);

    return () => {
      track.removeEventListener("pointerdown", onDown);
      track.removeEventListener("pointermove", onMove);
      node.destroy();
      thumb.remove();
    };
  }, []);

  return (
    <Track ref={trackRef}>
      <canvas aria-hidden="true" className="scene" ref={sceneRef} />
    </Track>
  );
}

export default function GlassNodePage() {
  return (
    <Stack>
      <div>
        <h1>createGlassNode</h1>
        <p>
          A glass control without a framework: one element holding a refracting canvas and its
          surface. It is what the React GlassNode draws from a canvas source, with the same pixels,
          the same shared WebGL2 context, and the same quality, offscreen and reduced-transparency
          behaviour, behind a plain object.
        </p>
      </div>

      <div>
        <h2>Usage</h2>
        <CodeBlock>{`import { createGlassNode } from "liquid-glass";

const node = createGlassNode({
  lens: { width: 96, height: 56, radius: 28 },
  sourceWidth: track.clientWidth,
  sourceHeight: track.clientHeight,
  lensX: 0,
  lensY: 8,
  // Draw what is behind the glass. ctx is already in CSS px.
  drawSource: ({ ctx, metrics }) => drawScene(ctx, metrics.sourceWidth, metrics.sourceHeight),
  sourceVersion: 0, // bump when the drawn content changes
});

// The node fills its positioned parent: put it in a box the size of the lens.
thumb.append(node.element);

// Move the lens. Calls coalesce into one draw per frame.
node.update({ lensX: 120 });

node.destroy();`}</CodeBlock>
      </div>

      <div>
        <h2>Try it</h2>
        <p style={{ marginBottom: 12 }}>Drag across the track. No React is involved in the glass below.</p>
        <GlassNodeDemo />
      </div>

      <div>
        <h2>Options</h2>
        <PropsTable rows={OPTION_ROWS} />
      </div>

      <div>
        <h2>The handle</h2>
        <PropsTable rows={METHOD_ROWS} />
      </div>

      <div>
        <h2>Which one to use</h2>
        <p>
          createGlassNode is for a control that can draw its own backdrop into a canvas (a slider
          track, a button fill, an image). To refract live DOM, or to float a lens over a page or
          an image scene, use createLiquidGlassController. In React, GlassNode is the same node as
          a component and also takes live DOM children. The press, deformation and grab motion
          (createGlassPressMachine and friends) are plain objects too, and drive either one.
        </p>
      </div>
    </Stack>
  );
}
