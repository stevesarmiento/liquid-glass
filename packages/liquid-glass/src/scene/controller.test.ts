import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeLensParams } from "../engine/defaults";
import { MERGED_ALPHA_DISTANCE_RANGE } from "../engine/merged";
import { createTsLiquidGlassEngine } from "../engine/ts-engine";
import { glassTicker } from "../motion/ticker";
import { createLiquidGlassController } from "./controller";
import { createStubGl } from "../render/webgl/test-stub-gl";

let rafCallbacks: FrameRequestCallback[] = [];

function flushFrame(): void {
  const callbacks = rafCallbacks;
  rafCallbacks = [];
  for (const callback of callbacks) callback(performance.now());
}

function mockRect(element: HTMLElement, width = 320, height = 240): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    width,
    height,
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: height,
    right: width,
    toJSON: () => ({}),
  } as DOMRect);
}

function createFixture(): { container: HTMLDivElement; source: HTMLDivElement } {
  const container = document.createElement("div");
  const source = document.createElement("div");
  document.body.append(container);
  container.append(source);
  mockRect(container);
  mockRect(source);
  return { container, source };
}

describe("LiquidGlassController", () => {
  beforeEach(() => {
    rafCallbacks = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      rafCallbacks.push(callback);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks[id - 1] = () => undefined;
    });
    vi.stubGlobal(
      "ImageData",
      class ImageDataMock {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      clearRect: vi.fn(),
      putImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,test");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("creates one SVG filter root and removes it on destroy", () => {
    const { container, source } = createFixture();

    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });

    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(source.style.filter).toContain("url(");
    controller.destroy();
    expect(container.querySelectorAll("svg")).toHaveLength(0);
    expect(source.style.filter).toBe("");
  });

  it("avoids redundant DOM writes when inputs do not change", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      safariRefresh: false,
    });
    const writes = controller.stats.domWrites;

    controller.update({});
    flushFrame();

    expect(controller.stats.domWrites - writes).toBe(0);
    controller.destroy();
  });

  it("writes unclamped displacement scales at default optics (no-fold clamp is a no-op)", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });

    const lens = normalizeLensParams();
    const baseScale = Math.max(lens.scaleX, lens.scaleY);
    const [dispR, dispG, dispB] = Array.from(container.querySelectorAll("feDisplacementMap"));
    // String-identical to the pre-clamp behavior — the reference look.
    expect(dispR?.getAttribute("scale")).toBe(String(baseScale * (1 + 0.2 * lens.chroma)));
    expect(dispG?.getAttribute("scale")).toBe(String(baseScale * (1 + 0.1 * lens.chroma)));
    expect(dispB?.getAttribute("scale")).toBe(String(baseScale));
    controller.destroy();
  });

  it("writes reduced displacement scales for a folding lens (no-fold clamp)", () => {
    const { container, source } = createFixture();
    const lensInput = { depth: 4, maxSlope: 0.95 };
    const controller = createLiquidGlassController({
      container,
      source,
      lens: lensInput,
      engine: createTsLiquidGlassEngine(),
    });

    const lens = normalizeLensParams(lensInput);
    const unclamped = Math.max(lens.scaleX, lens.scaleY) * (1 + 0.2 * lens.chroma);
    const dispR = container.querySelector("feDisplacementMap");
    const written = Number(dispR?.getAttribute("scale"));
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(unclamped);
    controller.destroy();
  });

  it("coalesces multiple updates into one apply per animation frame", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    const applies = controller.stats.applyCount;

    controller.setPosition({ x: 0.1, y: 0.1 });
    controller.setPosition({ x: 0.4, y: 0.6 });
    controller.update({ position: { x: 0.9, y: 0.9 } });
    expect(controller.stats.applyCount).toBe(applies);

    flushFrame();
    expect(controller.stats.applyCount).toBe(applies + 1);

    flushFrame();
    expect(controller.stats.applyCount).toBe(applies + 1);
    controller.destroy();
  });

  it("cancels a pending frame on destroy", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    const applies = controller.stats.applyCount;

    controller.setPosition({ x: 0.2, y: 0.3 });
    controller.destroy();
    flushFrame();

    expect(controller.stats.applyCount).toBe(applies);
  });

  it("waits for its frame on the shared frame loop, in the draw pass", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    flushFrame();
    const before = glassTicker.size;
    const applies = controller.stats.applyCount;

    const order: string[] = [];
    const leave = glassTicker.add({
      motion: () => order.push(`motion:${controller.stats.applyCount - applies}`),
      read: () => order.push(`read:${controller.stats.applyCount - applies}`),
      draw: () => order.push(`draw:${controller.stats.applyCount - applies}`),
    });
    controller.setPosition({ x: 0.2, y: 0.3 });
    controller.setPosition({ x: 0.3, y: 0.3 });
    // One subscription for the pending apply, however often it was asked for.
    expect(glassTicker.size).toBe(before + 2);
    // Both ride one frame request.
    expect(rafCallbacks.length).toBe(1);

    flushFrame();
    // Motion and read ran before the apply; the apply ran in the draw pass,
    // after the subscriber that joined first.
    expect(order).toEqual(["motion:0", "read:0", "draw:0"]);
    expect(controller.stats.applyCount).toBe(applies + 1);
    expect(glassTicker.size).toBe(before + 1);

    controller.setPosition({ x: 0.4, y: 0.3 });
    expect(glassTicker.size).toBe(before + 2);
    controller.destroy();
    expect(glassTicker.size).toBe(before + 1);
    leave();
  });

  it("applies synchronously when requestAnimationFrame is unavailable", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    const applies = controller.stats.applyCount;

    controller.setPosition({ x: 0.8, y: 0.1 });

    expect(controller.stats.applyCount).toBe(applies + 1);
    controller.destroy();
  });

  it("cycles the filter id on primitive-only changes (source mode) when safariRefresh is on", () => {
    // In source mode the filter region spans the whole source, so a position
    // change mutates only filter *primitives* (feImage x/y) — the case where
    // WebKit fails to repaint without an id change.
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      safariRefresh: true,
    });
    const initialFilter = source.style.filter;

    controller.setPosition({ x: 0.85, y: 0.15 });
    flushFrame();

    expect(source.style.filter).toContain("url(");
    expect(source.style.filter).not.toBe(initialFilter);
    controller.destroy();
  });

  it("does not cycle the filter id during target-mode drags (region moves with the lens)", () => {
    // In target mode the <filter> region attributes move together with the
    // primitives every frame; region mutations already invalidate the filter
    // in WebKit, and cycling the id per drag frame is the expensive path.
    const { container, source } = createFixture();
    const target = document.createElement("div");
    container.append(target);
    mockRect(target);
    const controller = createLiquidGlassController({
      container,
      source,
      target,
      mode: "target",
      engine: createTsLiquidGlassEngine(),
      safariRefresh: true,
    });
    const initialFilter = target.style.filter;
    expect(initialFilter).toContain("url(");

    controller.setPosition({ x: 0.85, y: 0.15 });
    flushFrame();
    controller.setPosition({ x: 0.25, y: 0.75 });
    flushFrame();

    expect(target.style.filter).toBe(initialFilter);
    controller.destroy();
  });

  it("keeps the filter id stable across geometry changes when safariRefresh is off", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      safariRefresh: false,
    });
    const initialFilter = source.style.filter;

    controller.setPosition({ x: 0.85, y: 0.15 });
    flushFrame();

    expect(source.style.filter).toBe(initialFilter);
    controller.destroy();
  });

  it("schedules updates from ResizeObserver notifications", () => {
    const resizeCallbacks: Array<() => void> = [];
    const observed: Element[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class ResizeObserverMock {
        constructor(callback: () => void) {
          resizeCallbacks.push(callback);
        }
        observe(element: Element) {
          observed.push(element);
        }
        unobserve() {}
        disconnect = disconnect;
      },
    );

    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    const applies = controller.stats.applyCount;

    expect(observed).toContain(container);
    resizeCallbacks[0]?.();
    flushFrame();
    expect(controller.stats.applyCount).toBe(applies + 1);

    controller.destroy();
    expect(disconnect).toHaveBeenCalled();
  });

  it("works without ResizeObserver available", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { container, source } = createFixture();

    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });

    expect(source.style.filter).toContain("url(");
    controller.destroy();
  });

  it("skips the displacement filter when reduced transparency is preferred", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-transparency"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const { container, source } = createFixture();

    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });

    expect(source.style.filter).toBe("");
    expect(controller.stats.applyCount).toBeGreaterThan(0);
    controller.destroy();
  });

  it("ignores reduced transparency when respectReducedTransparency is false", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-transparency"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const { container, source } = createFixture();

    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      respectReducedTransparency: false,
    });

    expect(source.style.filter).toContain("url(");
    controller.destroy();
  });

  it("computes geometry from the source element rect in source mode", () => {
    const container = document.createElement("div");
    const source = document.createElement("div");
    document.body.append(container);
    container.append(source);
    mockRect(container, 1000, 800);
    const sourceRect = vi.spyOn(source, "getBoundingClientRect").mockReturnValue({
      width: 320,
      height: 240,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 240,
      right: 320,
      toJSON: () => ({}),
    } as DOMRect);

    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });

    expect(sourceRect).toHaveBeenCalled();
    controller.destroy();
  });

  it("can force the canvas renderer and hide the SVG target", () => {
    const container = document.createElement("div");
    const source = document.createElement("div");
    const target = document.createElement("div");
    document.body.append(container);
    container.append(source, target);
    mockRect(container);

    const controller = createLiquidGlassController({
      container,
      source,
      target,
      engine: createTsLiquidGlassEngine(),
      mode: "target",
      renderer: "canvas",
      sourceImageUrl: "/image.jpg",
    });

    expect(controller.stats.activeRenderer).toBe("canvas");
    expect(target.style.visibility).toBe("hidden");
    expect(container.querySelector("canvas")?.style.display).toBe("block");
    controller.destroy();
  });

  it("falls back to the CPU canvas when webgl is requested but unavailable", () => {
    // The mocked getContext returns a 2D-ish stub for every context type, so
    // createWebglGlassRenderer rejects it and the controller downgrades.
    const container = document.createElement("div");
    const source = document.createElement("div");
    const target = document.createElement("div");
    document.body.append(container);
    container.append(source, target);
    mockRect(container);

    const controller = createLiquidGlassController({
      container,
      source,
      target,
      engine: createTsLiquidGlassEngine(),
      mode: "target",
      renderer: "webgl",
      sourceImageUrl: "/image.jpg",
    });

    expect(controller.stats.activeRenderer).toBe("canvas");
    expect(target.style.visibility).toBe("hidden");
    controller.destroy();
  });

  it("supports a single lenses[] entry through the regular single-lens path", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      lenses: [{ position: { x: 0.3, y: 0.4 }, width: 60, height: 60, radius: 18 }],
    });

    expect(controller.stats.activeRenderer).toBe("svg");
    expect(source.style.filter).toContain("url(");
    expect(warn).not.toHaveBeenCalled();
    controller.destroy();
  });

  it("ignores tint on the single-lens svg path", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      tint: "aqua",
    });

    expect(controller.stats.activeRenderer).toBe("svg");
    expect(source.style.filter).toContain("url(");
    controller.destroy();
  });

  it("aliases setLensPosition(0) to setPosition in single-lens mode", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
    });
    const applies = controller.stats.applyCount;

    controller.setLensPosition(1, { x: 0.9, y: 0.9 });
    flushFrame();
    expect(controller.stats.applyCount).toBe(applies);

    controller.setLensPosition(0, { x: 0.9, y: 0.9 });
    flushFrame();
    expect(controller.stats.applyCount).toBe(applies + 1);
    controller.destroy();
  });

  describe("merged multi-lens mode", () => {
    const MERGED_LENSES = [
      { position: { x: 100, y: 100, unit: "px" as const }, width: 60, height: 60, radius: 20 },
      { position: { x: 160, y: 100, unit: "px" as const }, width: 60, height: 60, radius: 20 },
    ];

    function createMergedFixture() {
      const container = document.createElement("div");
      const source = document.createElement("div");
      const target = document.createElement("div");
      document.body.append(container);
      container.append(source, target);
      mockRect(container);
      mockRect(target);
      return { container, source, target };
    }

    /**
     * Minimal WebGL2-like stub accepted by createWebglGlassRenderer. When a
     * `uniforms` array is passed, named uniform writes are recorded as
     * "uniformNf:u_name=v1,v2" strings for assertions, and every glass pass
     * as "draw:merged" or "draw:rect" (the program it drew with).
     */
    function stubWebgl2(uniforms?: string[]): unknown {
      const noop = () => undefined;
      let currentFragment = "";
      const recordUniform =
        (name: string) =>
        (location: { name?: string } | null, ...values: number[]) => {
          uniforms?.push(`${name}:${location?.name ?? "?"}=${values.join(",")}`);
        };
      const gl: Record<string, unknown> = {
        createShader: () => ({ source: "" }),
        shaderSource: (shader: { source: string }, source: string) => {
          shader.source = source;
        },
        compileShader: noop,
        getShaderParameter: () => true,
        getShaderInfoLog: () => "",
        deleteShader: noop,
        createProgram: () => ({ fragment: "" }),
        // The fragment shader is attached last.
        attachShader: (program: { fragment: string }, shader: { source: string }) => {
          program.fragment = shader.source;
        },
        linkProgram: noop,
        getProgramParameter: () => true,
        getProgramInfoLog: () => "",
        deleteProgram: noop,
        createBuffer: () => ({}),
        bindBuffer: noop,
        bufferData: noop,
        deleteBuffer: noop,
        createVertexArray: () => ({}),
        bindVertexArray: noop,
        deleteVertexArray: noop,
        enableVertexAttribArray: noop,
        vertexAttribPointer: noop,
        createTexture: () => ({}),
        bindTexture: noop,
        texParameteri: noop,
        texImage2D: noop,
        deleteTexture: noop,
        pixelStorei: noop,
        activeTexture: noop,
        createFramebuffer: () => ({}),
        bindFramebuffer: noop,
        framebufferTexture2D: noop,
        deleteFramebuffer: noop,
        useProgram: (program: { fragment: string } | null) => {
          currentFragment = program?.fragment ?? "";
        },
        getUniformLocation: (_program: unknown, name: string) => ({ name }),
        uniform1i: recordUniform("uniform1i"),
        uniform1f: recordUniform("uniform1f"),
        uniform2f: recordUniform("uniform2f"),
        uniform3f: recordUniform("uniform3f"),
        uniform4f: recordUniform("uniform4f"),
        uniform1fv: noop,
        viewport: noop,
        disable: noop,
        drawArrays: () => {
          if (currentFragment.includes("#define MERGED 1\n")) uniforms?.push("draw:merged");
          else if (currentFragment.includes("#define MERGED 0\n")) uniforms?.push("draw:rect");
        },
        clearColor: noop,
        clear: noop,
        isContextLost: () => false,
        getExtension: () => null,
      };
      return gl;
    }

    it("prefers webgl with an image scene even on non-Safari user agents", () => {
      // jsdom's default UA is not Safari; merged mode must still pick WebGL.
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2() : twoD) as never,
      );
      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
      });

      expect(controller.stats.activeRenderer).toBe("webgl");
      controller.destroy();
    });

    it("derives chrome uniforms from the tint in the merged webgl path", () => {
      const uniforms: string[] = [];
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2(uniforms) : twoD) as never,
      );
      // A pre-"loaded" image so the second apply actually renders.
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);

      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
        // aqua: background rgba(72, 186, 190, 0.16), border rgba(178, 245,
        // 246, 0.56), highlight alpha 0, highlight position (0.24, -0.2).
        tint: "aqua",
      });
      // The first apply kicks off the image "load"; re-apply to render.
      controller.update({});
      flushFrame();

      expect(controller.stats.activeRenderer).toBe("webgl");
      expect(uniforms).toContain("draw:merged");
      expect(uniforms).not.toContain("draw:rect");
      expect(uniforms).toContain(`uniform1f:u_alphaDistRange=${MERGED_ALPHA_DISTANCE_RANGE}`);
      expect(uniforms).toContain(`uniform4f:u_tintColor=${72 / 255},${186 / 255},${190 / 255},0.16`);
      expect(uniforms).toContain(`uniform4f:u_borderColor=${178 / 255},${245 / 255},${246 / 255},0.56`);
      // Matches the CSS chrome's 1px border (see chromeForTint).
      expect(uniforms).toContain("uniform1f:u_borderWidth=1");
      // Preset highlights are transparent → rim strength floored at the
      // subtle-top-rim fallback (0.18).
      expect(uniforms).toContain("uniform1f:u_highlightStrength=0.18");
      // Light direction: element center toward the highlight position,
      // rotated by the preset's highlightRotation (-10°).
      const length = Math.hypot(0.24 - 0.5, -0.2 - 0.5);
      const dir: [number, number] = [(0.24 - 0.5) / length, (-0.2 - 0.5) / length];
      const rad = (-10 * Math.PI) / 180;
      const rotated = [
        dir[0] * Math.cos(rad) - dir[1] * Math.sin(rad),
        dir[0] * Math.sin(rad) + dir[1] * Math.cos(rad),
      ];
      expect(uniforms).toContain(`uniform2f:u_lightDir=${rotated[0]},${rotated[1]}`);
      // Lobe shape from the preset's highlight params.
      expect(uniforms).toContain("uniform1f:u_highlightSpread=0.68");
      expect(uniforms).toContain("uniform1f:u_highlightCore=0.36");
      expect(uniforms).toContain("uniform2f:u_highlightAniso=1.16,0.74");
      // Interior glow: per-lens rects in region px. The merged margin
      // (blend 40 + targetBleed 31 + shadow extent 40 = 111) exceeds the
      // lens bbox min (70, 70), so the region clamps to the container origin
      // and the rect centers equal the raw px lens positions; half size 30.
      expect(uniforms).toContain("uniform1i:u_glassLensCount=2");
      expect(uniforms).toContain("uniform4f:u_glassLensRect[0]=100,100,30,30");
      expect(uniforms).toContain("uniform4f:u_glassLensRect[1]=160,100,30,30");
      // Glow color straight from the preset highlight rgba(221, 255, 255, 0)
      // — transparent, so the glow itself is inert (no MIN_RIM floor here),
      // anchored/sized by the highlight fractions, rotation in radians.
      expect(uniforms).toContain(`uniform4f:u_glowColor=${221 / 255},1,1,0`);
      expect(uniforms).toContain("uniform2f:u_glowAnchor=0.24,-0.2");
      expect(uniforms).toContain("uniform2f:u_glowRadii=1.16,0.74");
      expect(uniforms).toContain(`uniform1f:u_glowRotation=${(-10 * Math.PI) / 180}`);
      // Backdrop saturation from the tint (aqua: 1.22).
      expect(uniforms).toContain("uniform1f:u_saturation=1.22");
      // Drop shadow: aqua shadow rgba(7, 71, 79, 0.28); geometry is the CSS
      // 0 18px 48px scaled so |offset| + blur fits the alpha band.
      expect(uniforms).toContain(`uniform4f:u_shadowColor=${7 / 255},${71 / 255},${79 / 255},0.28`);
      const shadowScale = MERGED_ALPHA_DISTANCE_RANGE / (18 + 48);
      expect(uniforms).toContain(`uniform2f:u_shadowOffset=0,${18 * shadowScale}`);
      expect(uniforms).toContain(`uniform1f:u_shadowBlur=${48 * shadowScale}`);
      controller.destroy();
    });

    it("redraws without the chrome when the tint is taken away and nothing else changes", () => {
      const uniforms: string[] = [];
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2(uniforms) : twoD) as never,
      );
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);

      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
        // No shadow: the merged region is the same with and without the
        // tint, so the chrome is the only thing that changes below.
        tint: { color: "#6fd7d0", opacity: 0.3, shadowOpacity: 0 },
      });
      controller.update({});
      flushFrame();
      const draws = () => uniforms.filter((entry) => entry === "draw:merged").length;
      expect(draws()).toBe(1);
      expect(uniforms).toContain(`uniform4f:u_tintColor=${111 / 255},${215 / 255},${208 / 255},0.3`);

      controller.update({ tint: undefined });
      flushFrame();

      expect(draws()).toBe(2);
      // The fill is gone from the last draw.
      const fills = uniforms.filter((entry) => entry.startsWith("uniform4f:u_tintColor="));
      expect(fills[fills.length - 1]).toBe("uniform4f:u_tintColor=0,0,0,0");
      controller.destroy();
    });

    it("maps a custom tint with an opaque highlight into interior glow uniforms", () => {
      const uniforms: string[] = [];
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2(uniforms) : twoD) as never,
      );
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);

      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
        tint: {
          color: "#6fd7d0",
          highlightColor: "#ffffff",
          highlightOpacity: 1,
          highlightX: 0.24,
          highlightY: -0.2,
          highlightWidth: 1.16,
          highlightHeight: 0.74,
        },
      });
      controller.update({});
      flushFrame();

      expect(controller.stats.activeRenderer).toBe("webgl");
      // Base fill: #6fd7d0 at the default 0.08 opacity.
      expect(uniforms).toContain(`uniform4f:u_tintColor=${111 / 255},${215 / 255},${208 / 255},0.08`);
      // Opaque white highlight: glow color carries the full opacity (the rim
      // strength also rides the same alpha, above its 0.18 floor).
      expect(uniforms).toContain("uniform4f:u_glowColor=1,1,1,1");
      expect(uniforms).toContain("uniform1f:u_highlightStrength=1");
      // Anchor above the lens box (0.24, -0.2), radii as box fractions.
      expect(uniforms).toContain("uniform2f:u_glowAnchor=0.24,-0.2");
      expect(uniforms).toContain("uniform2f:u_glowRadii=1.16,0.74");
      // Default rotation (-10°) in radians; stops via core/spread uniforms.
      expect(uniforms).toContain(`uniform1f:u_glowRotation=${(-10 * Math.PI) / 180}`);
      expect(uniforms).toContain("uniform1f:u_highlightCore=0.36");
      expect(uniforms).toContain("uniform1f:u_highlightSpread=0.68");
      // Per-lens rects (region clamps to the container origin; see above).
      expect(uniforms).toContain("uniform1i:u_glassLensCount=2");
      expect(uniforms).toContain("uniform4f:u_glassLensRect[0]=100,100,30,30");
      expect(uniforms).toContain("uniform4f:u_glassLensRect[1]=160,100,30,30");
      controller.destroy();
    });

    describe("while the WebGL shader programs are still building", () => {
      function setup() {
        // The poll for the programs runs on timers; frames stay hand-driven.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const stub = createStubGl({ parallelCompile: true });
        // Enough of a 2D context for the CPU renderer to draw into, for the
        // case where the controller falls back to it.
        const pixels = (width: number, height: number) => ({
          width,
          height,
          data: new Uint8ClampedArray(Math.max(1, width * height * 4)),
        });
        const twoD = {
          clearRect: vi.fn(),
          putImageData: vi.fn(),
          drawImage: vi.fn(),
          getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
          createImageData: (width: number, height: number) => pixels(width, height),
        };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
          (type: string) => (type === "webgl2" ? stub.gl : twoD) as never,
        );
        class FakeImage {
          decoding = "";
          src = "";
          currentSrc = "";
          complete = true;
          naturalWidth = 64;
          naturalHeight = 48;
          onload: (() => void) | null = null;
        }
        vi.stubGlobal("Image", FakeImage);
        const { container, source, target } = createMergedFixture();
        const controller = createLiquidGlassController({
          container,
          source,
          target,
          mode: "target",
          engine: createTsLiquidGlassEngine(),
          renderer: "auto",
          sourceImageUrl: "/image.jpg",
          lens: { mapSize: 32 },
          lenses: MERGED_LENSES,
        });
        // The first apply kicks off the image "load"; re-apply to render.
        controller.update({});
        flushFrame();
        const draws = () => stub.calls.filter((name) => name === "drawArrays").length;
        return { ...stub, twoD, controller, draws };
      }

      it("holds the draw rather than wait for them, and does not switch to the CPU canvas", () => {
        const { controller, compile, twoD, draws } = setup();
        expect(controller.stats.activeRenderer).toBe("webgl");
        expect(draws()).toBe(0);
        // Nothing was asked that would wait for the compiler.
        expect(compile.statusQueries).toBe(0);
        expect(twoD.putImageData).not.toHaveBeenCalled();

        // Later applies hold too, for as long as the build takes.
        vi.advanceTimersByTime(200);
        controller.update({});
        flushFrame();
        expect(draws()).toBe(0);
        expect(compile.statusQueries).toBe(0);
        controller.destroy();
      });

      it("draws on the next frame once they are done, without being asked to", () => {
        const { controller, compile, twoD, draws } = setup();
        compile.complete = true;
        vi.advanceTimersByTime(4);
        // onReady scheduled an apply by itself.
        flushFrame();
        expect(draws()).toBeGreaterThanOrEqual(2);
        expect(controller.stats.activeRenderer).toBe("webgl");
        expect(twoD.putImageData).not.toHaveBeenCalled();

        // And it is one draw: an unchanged apply after it is skipped as usual.
        const drawn = draws();
        controller.update({});
        flushFrame();
        expect(draws()).toBe(drawn);
        controller.destroy();
      });

      it("falls back to the CPU canvas when they turn out not to build", () => {
        const { controller, compile, twoD, draws } = setup();
        compile.linkOk = false;
        compile.complete = true;
        vi.advanceTimersByTime(4);
        flushFrame();
        expect(draws()).toBe(0);
        expect(controller.stats.activeRenderer).toBe("canvas");
        // The CPU renderer drew the lens instead.
        expect(twoD.putImageData).toHaveBeenCalled();
        controller.destroy();
      });

      it("destroy() while they build stops waiting for them", () => {
        const { controller, compile, draws, calls } = setup();
        controller.destroy();
        expect(vi.getTimerCount()).toBe(0);
        expect(calls.filter((name) => name === "deleteProgram").length).toBe(3);
        compile.complete = true;
        vi.advanceTimersByTime(100);
        flushFrame();
        expect(draws()).toBe(0);
      });
    });

    describe("one glass program per mask mode", () => {
      const ONE_LENS = [MERGED_LENSES[0]];

      function setup(options: { lenses: typeof MERGED_LENSES; parallelCompile?: boolean }) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const stub = createStubGl({ parallelCompile: options.parallelCompile });
        // With the extension the stub reports programs as still building
        // until told otherwise; these tests start with everything built.
        stub.compile.complete = true;
        const pixels = (width: number, height: number) => ({
          width,
          height,
          data: new Uint8ClampedArray(Math.max(1, width * height * 4)),
        });
        const twoD = {
          clearRect: vi.fn(),
          putImageData: vi.fn(),
          drawImage: vi.fn(),
          getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
          createImageData: (width: number, height: number) => pixels(width, height),
        };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
          (type: string) => (type === "webgl2" ? stub.gl : twoD) as never,
        );
        class FakeImage {
          decoding = "";
          src = "";
          currentSrc = "";
          complete = true;
          naturalWidth = 64;
          naturalHeight = 48;
          onload: (() => void) | null = null;
        }
        vi.stubGlobal("Image", FakeImage);
        const { container, source, target } = createMergedFixture();
        const controller = createLiquidGlassController({
          container,
          source,
          target,
          mode: "target",
          engine: createTsLiquidGlassEngine(),
          // One lens only reaches WebGL when asked for by name.
          renderer: "webgl",
          sourceImageUrl: "/image.jpg",
          lens: { mapSize: 32 },
          lenses: options.lenses,
        });
        // The first apply kicks off the image "load"; re-apply to render.
        controller.update({});
        flushFrame();
        if (options.parallelCompile) {
          // Let the renderer's poll see the programs it started with.
          vi.advanceTimersByTime(4);
          flushFrame();
        }
        const built = () => stub.programs.map((program) => program.kind);
        const drew = (kind: "rect" | "merged") => stub.drawKinds.filter((drawn) => drawn === kind).length;
        return { ...stub, twoD, controller, built, drew };
      }

      it("a single lens builds the rect program and never the merged one", () => {
        const { controller, built, drew } = setup({ lenses: ONE_LENS });
        expect(controller.stats.activeRenderer).toBe("webgl");
        expect(built()).toEqual(["downsample", "blur", "rect"]);
        expect(drew("rect")).toBe(1);
        expect(drew("merged")).toBe(0);

        // Moving the lens keeps drawing with the one program.
        controller.update({ lenses: [{ ...ONE_LENS[0], position: { x: 120, y: 110, unit: "px" } }] });
        flushFrame();
        expect(drew("rect")).toBe(2);
        expect(built()).toEqual(["downsample", "blur", "rect"]);
        controller.destroy();
      });

      it("merged lenses build the merged program and never the rect one", () => {
        const { controller, built, drew } = setup({ lenses: MERGED_LENSES });
        expect(controller.stats.activeRenderer).toBe("webgl");
        expect(built()).toEqual(["downsample", "blur", "merged"]);
        expect(drew("merged")).toBe(1);
        expect(drew("rect")).toBe(0);
        controller.destroy();
      });

      it("builds the other program the first time a draw needs it, on the spot without the extension", () => {
        const { controller, built, drew, twoD } = setup({ lenses: ONE_LENS });
        expect(built()).toEqual(["downsample", "blur", "rect"]);

        controller.update({ lenses: MERGED_LENSES });
        flushFrame();
        expect(built()).toEqual(["downsample", "blur", "rect", "merged"]);
        expect(drew("merged")).toBe(1);

        // And back: the rect program is still there, nothing is rebuilt.
        controller.update({ lenses: ONE_LENS });
        flushFrame();
        expect(built()).toEqual(["downsample", "blur", "rect", "merged"]);
        expect(drew("rect")).toBe(2);
        expect(controller.stats.activeRenderer).toBe("webgl");
        expect(twoD.putImageData).not.toHaveBeenCalled();
        controller.destroy();
      });

      it("holds the first merged draw while its program builds in the background, then draws it", () => {
        const { controller, compile, built, drew, twoD } = setup({ lenses: ONE_LENS, parallelCompile: true });
        expect(drew("rect")).toBe(1);
        const waits = compile.statusQueries;

        compile.complete = false;
        controller.update({ lenses: MERGED_LENSES });
        flushFrame();
        // Started, not waited for, and nothing drawn with the wrong program.
        expect(built()).toEqual(["downsample", "blur", "rect", "merged"]);
        expect(compile.statusQueries).toBe(waits);
        expect(drew("merged")).toBe(0);
        expect(drew("rect")).toBe(1);
        expect(controller.stats.activeRenderer).toBe("webgl");

        // Applies in the meantime hold too, and start no second build.
        vi.advanceTimersByTime(100);
        controller.update({});
        flushFrame();
        expect(built().length).toBe(4);
        expect(drew("merged")).toBe(0);

        compile.complete = true;
        vi.advanceTimersByTime(4);
        // onReady scheduled the apply.
        flushFrame();
        expect(drew("merged")).toBe(1);
        expect(twoD.putImageData).not.toHaveBeenCalled();

        // One draw: an unchanged apply after it is skipped as usual.
        controller.update({});
        flushFrame();
        expect(drew("merged")).toBe(1);
        controller.destroy();
      });

      it("falls back to the CPU canvas when the program a draw needs does not build", () => {
        const { controller, compile, drew, twoD, programs } = setup({ lenses: ONE_LENS, parallelCompile: true });
        const programCount = () => programs.length;
        expect(drew("rect")).toBe(1);

        compile.complete = false;
        controller.update({ lenses: MERGED_LENSES });
        flushFrame();
        compile.linkOk = false;
        compile.complete = true;
        vi.advanceTimersByTime(4);
        // The apply that onReady scheduled finds the program broken, which
        // gives up on the renderer; the one after it draws on the CPU.
        flushFrame();
        expect(twoD.putImageData).not.toHaveBeenCalled();
        flushFrame();
        expect(drew("merged")).toBe(0);
        expect(controller.stats.activeRenderer).toBe("canvas");
        expect(twoD.putImageData).toHaveBeenCalled();

        // It stays there: the renderer is not tried again.
        const built = programCount();
        controller.update({ lenses: ONE_LENS });
        flushFrame();
        expect(programCount()).toBe(built);
        expect(drew("rect")).toBe(1);
        expect(controller.stats.activeRenderer).toBe("canvas");
        controller.destroy();
      });

      it("destroy() while the second program builds stops waiting and deletes all four", () => {
        const { controller, compile, calls, drew } = setup({ lenses: ONE_LENS, parallelCompile: true });
        compile.complete = false;
        controller.update({ lenses: MERGED_LENSES });
        flushFrame();

        controller.destroy();
        expect(vi.getTimerCount()).toBe(0);
        expect(calls.filter((name) => name === "deleteProgram").length).toBe(4);
        compile.complete = true;
        vi.advanceTimersByTime(100);
        flushFrame();
        expect(drew("merged")).toBe(0);
      });
    });

    it("passes no chrome to the renderer when no tint is set", () => {
      const uniforms: string[] = [];
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2(uniforms) : twoD) as never,
      );
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);

      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
      });
      controller.update({});
      flushFrame();

      expect(uniforms).toContain("draw:merged");
      expect(uniforms).toContain("uniform4f:u_tintColor=0,0,0,0");
      expect(uniforms).toContain("uniform4f:u_borderColor=0,0,0,0");
      // Saturation, shadow, and the interior glow stay inert without a tint
      // (lens rects are still uploaded, but the transparent glow color
      // zeroes the glow term).
      expect(uniforms).toContain("uniform1f:u_saturation=1");
      expect(uniforms).toContain("uniform4f:u_shadowColor=0,0,0,0");
      expect(uniforms).toContain("uniform1f:u_shadowBlur=0");
      expect(uniforms).toContain("uniform4f:u_glowColor=0,0,0,0");
      expect(uniforms).toContain("uniform1i:u_glassLensCount=2");
      controller.destroy();
    });

    it("falls back to the CPU canvas when webgl is unavailable (jsdom default)", () => {
      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
      });

      expect(controller.stats.activeRenderer).toBe("canvas");
      expect(target.style.visibility).toBe("hidden");
      controller.destroy();
    });

    it("warns once (dev) and renders only the primary lens without an image scene", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { container, source } = createFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        engine: createTsLiquidGlassEngine(),
        lens: { mapSize: 32 },
        lenses: [{ position: { x: 0.25, y: 0.5 } }, { position: { x: 0.75, y: 0.5 } }],
      });

      // Falls back to the single-lens SVG path for the primary lens.
      expect(controller.stats.activeRenderer).toBe("svg");
      expect(source.style.filter).toContain("url(");
      expect(warn).toHaveBeenCalledTimes(1);

      controller.setLensPosition(0, { x: 0.3, y: 0.5 });
      flushFrame();
      expect(warn).toHaveBeenCalledTimes(1);
      controller.destroy();
    });

    it("coalesces setLensPosition into one apply per animation frame", () => {
      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "canvas",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
      });
      const applies = controller.stats.applyCount;

      controller.setLensPosition(0, { x: 110, y: 100, unit: "px" });
      controller.setLensPosition(1, { x: 170, y: 100, unit: "px" });
      controller.setLensPosition(0, { x: 112, y: 100, unit: "px" });
      expect(controller.stats.applyCount).toBe(applies);

      flushFrame();
      expect(controller.stats.applyCount).toBe(applies + 1);

      flushFrame();
      expect(controller.stats.applyCount).toBe(applies + 1);
      controller.destroy();
    });

    it("reuses the merged map for group translations and regenerates on relative moves", () => {
      const engine = createTsLiquidGlassEngine();
      const spy = vi.spyOn(engine, "generateMergedDisplacementMap");
      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine,
        renderer: "canvas",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        // Small blend keeps the merged region away from the container edges,
        // so translation does not change the (clamped) region size.
        blend: 20,
        lenses: MERGED_LENSES,
      });
      expect(spy).toHaveBeenCalledTimes(1);

      // Both lenses move by the same delta: relative offsets (quantized to
      // 1px) are unchanged, so the cached map is reused.
      controller.setLensPosition(0, { x: 105, y: 103, unit: "px" });
      controller.setLensPosition(1, { x: 165, y: 103, unit: "px" });
      flushFrame();
      expect(spy).toHaveBeenCalledTimes(1);

      // One lens moves relative to the other (>= 1px): regenerate.
      controller.setLensPosition(1, { x: 171, y: 103, unit: "px" });
      flushFrame();
      expect(spy).toHaveBeenCalledTimes(2);
      controller.destroy();
    });

    it("redraws after cycling merged → single → merged with identical inputs", () => {
      const uniforms: string[] = [];
      const twoD = { clearRect: vi.fn(), putImageData: vi.fn() };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stubWebgl2(uniforms) : twoD) as never,
      );
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);

      const { container, source, target } = createMergedFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        mode: "target",
        engine: createTsLiquidGlassEngine(),
        renderer: "auto",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
        lenses: MERGED_LENSES,
      });
      // The first apply kicks off the image "load"; re-apply to render.
      controller.update({});
      flushFrame();
      const mergedDraws = () => uniforms.filter((entry) => entry === "draw:merged").length;
      expect(mergedDraws()).toBe(1);

      // Single-lens mode routes through the SVG path, which hides AND clears
      // the webgl canvas. Toggling back with nothing moved reproduces the
      // exact pre-cycle draw key — the no-op skip must not keep the cleared
      // framebuffer on screen (the "clicking dual does nothing" bug).
      controller.update({ lenses: undefined });
      flushFrame();
      expect(controller.stats.activeRenderer).toBe("svg");

      controller.update({ lenses: MERGED_LENSES });
      flushFrame();
      expect(mergedDraws()).toBe(2);
      controller.destroy();
    });
  });

  it("auto prefers webgl on Safari target+image scenes and falls back to canvas without GL", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    const container = document.createElement("div");
    const source = document.createElement("div");
    const target = document.createElement("div");
    document.body.append(container);
    container.append(source, target);
    mockRect(container);

    const controller = createLiquidGlassController({
      container,
      source,
      target,
      engine: createTsLiquidGlassEngine(),
      mode: "target",
      renderer: "auto",
      sourceImageUrl: "/image.jpg",
    });

    // jsdom has no WebGL2, so auto lands on the CPU canvas renderer.
    expect(controller.stats.activeRenderer).toBe("canvas");
    expect(container.querySelector("canvas")?.style.display).toBe("block");
    controller.destroy();
  });

  it("does not warn about the merged fallback in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container, source } = createFixture();

    try {
      const controller = createLiquidGlassController({
        container,
        source,
        engine: createTsLiquidGlassEngine(),
        lens: { mapSize: 32 },
        lenses: [{ position: { x: 0.25, y: 0.5 } }, { position: { x: 0.75, y: 0.5 } }],
      });

      // Still falls back to the first lens; it just says nothing.
      expect(controller.stats.activeRenderer).toBe("svg");
      expect(source.style.filter).toContain("url(");
      expect(warn).not.toHaveBeenCalled();
      controller.destroy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sizes a single lenses[] entry from the entry, not from the shared lens", () => {
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      lens: { width: 140, height: 100, radius: 30, mapSize: 32 },
      lenses: [{ position: { x: 0.5, y: 0.5 }, width: 60, height: 44, radius: 12 }],
    });

    const mapImage = container.querySelector("feImage")!;
    expect(mapImage.getAttribute("width")).toBe("60");
    expect(mapImage.getAttribute("height")).toBe("44");
    // Centred in the 320 x 240 source.
    expect(mapImage.getAttribute("x")).toBe("130");
    expect(mapImage.getAttribute("y")).toBe("98");
    controller.destroy();
  });

  it("records how long the last map took to generate", () => {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const ts = createTsLiquidGlassEngine();
    const engine = {
      ...ts,
      mode: ts.mode,
      ready: ts.ready,
      generateDisplacementMap: (params: Parameters<typeof ts.generateDisplacementMap>[0]) => {
        clock += 12.5;
        return ts.generateDisplacementMap(params);
      },
    };
    const { container, source } = createFixture();
    // A lens no other test uses, so the shared map cache has to generate it.
    const controller = createLiquidGlassController({
      container,
      source,
      engine,
      lens: { width: 137, height: 91, radius: 23, mapSize: 32 },
    });

    expect(controller.stats.lastMapMs).toBe(12.5);
    controller.destroy();
  });

  it("destroy() cancels a map regeneration still waiting out a burst", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { container, source } = createFixture();
    const controller = createLiquidGlassController({
      container,
      source,
      engine: createTsLiquidGlassEngine(),
      lens: { mapSize: 32 },
      pauseOffscreen: false,
    });
    const idle = vi.getTimerCount();

    // A second map inside the burst interval: held back on a timer.
    controller.update({ lens: { mapSize: 32, width: 150 } });
    flushFrame();
    expect(vi.getTimerCount()).toBe(idle + 1);

    controller.destroy();

    expect(vi.getTimerCount()).toBe(idle);
  });

  describe("reduced transparency arriving mid-session", () => {
    let onChange: ((event: MediaQueryListEvent) => void) | null;

    beforeEach(() => {
      onChange = null;
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: false,
        media: query,
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          onChange = listener;
        },
        removeEventListener: vi.fn(),
      }));
      class FakeImage {
        decoding = "";
        src = "";
        currentSrc = "";
        complete = true;
        naturalWidth = 64;
        naturalHeight = 48;
        onload: (() => void) | null = null;
      }
      vi.stubGlobal("Image", FakeImage);
    });

    /** Enough of a 2D context for the CPU renderer (and the scene upload) to run. */
    function twoDContext() {
      const pixels = (width: number, height: number) => ({
        width,
        height,
        data: new Uint8ClampedArray(Math.max(1, width * height * 4)),
      });
      return {
        clearRect: vi.fn(),
        putImageData: vi.fn(),
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
        createImageData: (width: number, height: number) => pixels(width, height),
      };
    }

    function targetFixture() {
      const container = document.createElement("div");
      const source = document.createElement("div");
      const target = document.createElement("div");
      document.body.append(container);
      container.append(source, target);
      mockRect(container);
      return { container, source, target };
    }

    it("takes the CPU canvas down and shows the element again", () => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(twoDContext() as never);
      const { container, source, target } = targetFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        engine: createTsLiquidGlassEngine(),
        mode: "target",
        renderer: "canvas",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
      });
      const canvas = container.querySelector("canvas")!;
      expect(canvas.style.display).toBe("block");
      expect(target.style.visibility).toBe("hidden");

      onChange?.({ matches: true } as MediaQueryListEvent);
      flushFrame();

      expect(canvas.style.display).toBe("none");
      expect(target.style.visibility).toBe("");
      expect(target.style.filter).toBe("");

      // And back.
      onChange?.({ matches: false } as MediaQueryListEvent);
      flushFrame();
      expect(canvas.style.display).toBe("block");
      expect(target.style.visibility).toBe("hidden");
      controller.destroy();
    });

    it("takes the WebGL canvas down too", () => {
      const stub = createStubGl();
      const twoD = twoDContext();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (type: string) => (type === "webgl2" ? stub.gl : twoD) as never,
      );
      const { container, source, target } = targetFixture();
      const controller = createLiquidGlassController({
        container,
        source,
        target,
        engine: createTsLiquidGlassEngine(),
        mode: "target",
        renderer: "webgl",
        sourceImageUrl: "/image.jpg",
        lens: { mapSize: 32 },
      });
      expect(controller.stats.activeRenderer).toBe("webgl");
      const shown = Array.from(container.querySelectorAll("canvas")).filter(
        (canvas) => canvas.style.display === "block",
      );
      expect(shown).toHaveLength(1);

      onChange?.({ matches: true } as MediaQueryListEvent);
      flushFrame();

      expect(shown[0].style.display).toBe("none");
      expect(target.style.visibility).toBe("");
      controller.destroy();
    });
  });
});
