import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SceneCanvasDrawInput } from "../../render/cpu/scene-canvas";
import type { WebglGlassDrawInput, WebglGlassRendererOptions } from "../../render/webgl/renderer";
import { getGlassPerfSnapshot } from "../perf-stats";
import { createSceneOverlays } from "./overlays";

// The two renderers are replaced by recorders: these tests are about which
// canvas shows, when a draw is skipped, and what is cleaned up.
const fakes = vi.hoisted(() => ({
  webgl: [] as Array<{
    canvas: HTMLCanvasElement;
    options: Record<string, unknown>;
    lost: boolean;
    ready: boolean;
    prepare: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }>,
  webglAvailable: true,
  cpu: [] as Array<{
    canvas: HTMLCanvasElement;
    clear: ReturnType<typeof vi.fn>;
    draw: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../../render/webgl/renderer", () => ({
  createWebglGlassRenderer: (canvas: HTMLCanvasElement, options: Record<string, unknown>) => {
    if (!fakes.webglAvailable) return null;
    const renderer = {
      canvas,
      options,
      lost: false,
      ready: true,
      isContextLost: () => renderer.lost,
      prepare: vi.fn(() => renderer.ready),
      render: vi.fn(),
      clear: vi.fn(),
      destroy: vi.fn(),
    };
    fakes.webgl.push(renderer);
    return renderer;
  },
}));

vi.mock("../../render/cpu/scene-canvas", () => ({
  createSceneCanvasRenderer: () => {
    const renderer = { canvas: document.createElement("canvas"), clear: vi.fn(), draw: vi.fn() };
    fakes.cpu.push(renderer);
    return renderer;
  },
}));

class FakeImage {
  static created: FakeImage[] = [];
  decoding = "";
  src = "";
  complete = false;
  naturalWidth = 0;
  onload: (() => void) | null = null;
  constructor() {
    FakeImage.created.push(this);
  }
  load(): void {
    this.complete = true;
    this.naturalWidth = 64;
    this.onload?.();
  }
}

describe("createSceneOverlays", () => {
  let container: HTMLDivElement;
  let invalidate: ReturnType<typeof vi.fn<() => void>>;
  let destroyed: boolean;

  beforeEach(() => {
    fakes.webgl.length = 0;
    fakes.cpu.length = 0;
    fakes.webglAvailable = true;
    FakeImage.created = [];
    vi.stubGlobal("Image", FakeImage);
    container = document.createElement("div");
    document.body.append(container);
    invalidate = vi.fn();
    destroyed = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  const create = () =>
    createSceneOverlays({ container: () => container, invalidate, isDestroyed: () => destroyed });
  const webglInput = () => ({ scene: {} }) as unknown as WebglGlassDrawInput;
  const cpuInput = () => ({ image: {} }) as unknown as SceneCanvasDrawInput;

  describe("the CPU canvas", () => {
    it("is laid over the container, hidden, from the start", () => {
      create();
      const canvas = fakes.cpu[0].canvas;

      expect(canvas.parentElement).toBe(container);
      expect(canvas.style.position).toBe("absolute");
      expect(canvas.style.inset).toBe("0");
      expect(canvas.style.width).toBe("100%");
      expect(canvas.style.height).toBe("100%");
      expect(canvas.style.zIndex).toBe("3");
      expect(canvas.style.pointerEvents).toBe("none");
      expect(canvas.style.display).toBe("none");
    });

    it("shows and hides, saying whether the DOM changed", () => {
      const overlays = create();
      const canvas = fakes.cpu[0].canvas;

      expect(overlays.showCpu()).toBe(true);
      expect(canvas.style.display).toBe("block");
      expect(overlays.showCpu()).toBe(false);
      expect(overlays.hideCpu()).toBe(true);
      expect(canvas.style.display).toBe("none");
      expect(overlays.hideCpu()).toBe(false);
    });

    it("draws once per key, and counts each draw", () => {
      const overlays = create();
      const cpu = fakes.cpu[0];
      const input = vi.fn(cpuInput);
      const before = getGlassPerfSnapshot().draws.canvas;

      overlays.drawCpu("a", input);
      overlays.drawCpu("a", input);
      expect(cpu.draw).toHaveBeenCalledTimes(1);
      // A skipped draw does not even build its input.
      expect(input).toHaveBeenCalledTimes(1);
      expect(cpu.draw).toHaveBeenLastCalledWith(input.mock.results[0].value);

      overlays.drawCpu("b", input);
      expect(cpu.draw).toHaveBeenCalledTimes(2);
      expect(getGlassPerfSnapshot().draws.canvas - before).toBe(2);
    });

    it("hiding blanks it, so the same key draws again", () => {
      const overlays = create();
      const cpu = fakes.cpu[0];

      overlays.drawCpu("a", cpuInput);
      overlays.hideCpu();
      expect(cpu.clear).toHaveBeenCalledTimes(1);
      overlays.drawCpu("a", cpuInput);
      expect(cpu.draw).toHaveBeenCalledTimes(2);
    });

    it("clearing blanks it, so the same key draws again", () => {
      const overlays = create();
      const cpu = fakes.cpu[0];

      overlays.drawCpu("a", cpuInput);
      overlays.clearCpu();
      expect(cpu.clear).toHaveBeenCalledTimes(1);
      overlays.drawCpu("a", cpuInput);
      expect(cpu.draw).toHaveBeenCalledTimes(2);
    });
  });

  describe("the WebGL canvas", () => {
    it("is not created until asked for", () => {
      const overlays = create();

      expect(fakes.webgl).toHaveLength(0);
      expect(container.querySelectorAll("canvas")).toHaveLength(1);
      expect(overlays.showWebgl()).toBe(false);
      expect(overlays.hideWebgl()).toBe(false);
      overlays.clearWebgl();
      overlays.drawWebgl("a", "rect", webglInput);
    });

    it("is created once, for the mask mode of the first draw, laid over the container", () => {
      const overlays = create();
      const renderer = overlays.webgl("map");

      expect(renderer).toBe(fakes.webgl[0]);
      expect(fakes.webgl[0].options.maskMode).toBe("map");
      const canvas = fakes.webgl[0].canvas;
      expect(canvas.parentElement).toBe(container);
      expect(canvas.style.position).toBe("absolute");
      expect(canvas.style.display).toBe("none");
      // After the CPU canvas, so it sits on top of it.
      expect(container.lastElementChild).toBe(canvas);

      expect(overlays.webgl("rect")).toBe(renderer);
      expect(fakes.webgl).toHaveLength(1);
    });

    it("gives null without WebGL2, and neither places a canvas nor tries again", () => {
      fakes.webglAvailable = false;
      const overlays = create();

      expect(overlays.webgl("rect")).toBeNull();
      expect(container.querySelectorAll("canvas")).toHaveLength(1);
      fakes.webglAvailable = true;
      expect(overlays.webgl("rect")).toBeNull();
      expect(fakes.webgl).toHaveLength(0);
      expect(overlays.hideWebgl()).toBe(false);
    });

    it("gives null while the context is lost, and the renderer again once it is back", () => {
      const overlays = create();
      const renderer = overlays.webgl("rect");

      fakes.webgl[0].lost = true;
      expect(overlays.webgl("rect")).toBeNull();
      fakes.webgl[0].lost = false;
      expect(overlays.webgl("rect")).toBe(renderer);
    });

    it("is not created after the controller is destroyed", () => {
      const overlays = create();
      destroyed = true;

      expect(overlays.webgl("rect")).toBeNull();
      expect(fakes.webgl).toHaveLength(0);
    });

    it("shows and hides, saying whether the DOM changed", () => {
      const overlays = create();
      overlays.webgl("rect");
      const canvas = fakes.webgl[0].canvas;

      expect(overlays.showWebgl()).toBe(true);
      expect(canvas.style.display).toBe("block");
      expect(overlays.showWebgl()).toBe(false);
      expect(overlays.hideWebgl()).toBe(true);
      expect(canvas.style.display).toBe("none");
      expect(overlays.hideWebgl()).toBe(false);
    });

    it("draws once per key", () => {
      const overlays = create();
      overlays.webgl("rect");
      const renderer = fakes.webgl[0];
      const input = vi.fn(webglInput);

      overlays.drawWebgl("a", "rect", input);
      overlays.drawWebgl("a", "rect", input);
      expect(renderer.render).toHaveBeenCalledTimes(1);
      expect(input).toHaveBeenCalledTimes(1);
      expect(renderer.render).toHaveBeenLastCalledWith(input.mock.results[0].value);

      overlays.drawWebgl("b", "rect", input);
      expect(renderer.render).toHaveBeenCalledTimes(2);
    });

    it("holds a draw while its shader program builds, and asks for the program every time", () => {
      const overlays = create();
      overlays.webgl("rect");
      const renderer = fakes.webgl[0];
      renderer.ready = false;

      overlays.drawWebgl("a", "map", webglInput);
      expect(renderer.prepare).toHaveBeenLastCalledWith("map");
      expect(renderer.render).not.toHaveBeenCalled();

      // Built: the draw that was held goes through, with the same key.
      renderer.ready = true;
      overlays.drawWebgl("a", "map", webglInput);
      expect(renderer.render).toHaveBeenCalledTimes(1);
      // An unchanged draw still asks, so a program that is needed gets built.
      overlays.drawWebgl("a", "map", webglInput);
      expect(renderer.prepare).toHaveBeenCalledTimes(3);
      expect(renderer.render).toHaveBeenCalledTimes(1);
    });

    it("hiding blanks it, so the same key draws again", () => {
      const overlays = create();
      overlays.webgl("rect");
      const renderer = fakes.webgl[0];

      overlays.drawWebgl("a", "rect", webglInput);
      overlays.hideWebgl();
      expect(renderer.clear).toHaveBeenCalledTimes(1);
      overlays.drawWebgl("a", "rect", webglInput);
      expect(renderer.render).toHaveBeenCalledTimes(2);
    });

    it("clearing blanks it, so the same key draws again", () => {
      const overlays = create();
      overlays.webgl("rect");
      const renderer = fakes.webgl[0];

      overlays.drawWebgl("a", "rect", webglInput);
      overlays.clearWebgl();
      expect(renderer.clear).toHaveBeenCalledTimes(1);
      overlays.drawWebgl("a", "rect", webglInput);
      expect(renderer.render).toHaveBeenCalledTimes(2);
    });

    it.each(["onContextLost", "onContextRestored", "onReady"] as const)(
      "%s asks for another apply, and the same key draws again",
      (callback) => {
        const overlays = create();
        overlays.webgl("rect");
        const renderer = fakes.webgl[0];
        overlays.drawWebgl("a", "rect", webglInput);

        (renderer.options as WebglGlassRendererOptions)[callback]?.();

        expect(invalidate).toHaveBeenCalledTimes(1);
        overlays.drawWebgl("a", "rect", webglInput);
        expect(renderer.render).toHaveBeenCalledTimes(2);
      },
    );
  });

  describe("the scene image", () => {
    it("is null without a URL, and nothing is loaded", () => {
      const overlays = create();

      expect(overlays.image(undefined)).toBeNull();
      expect(overlays.image("")).toBeNull();
      expect(FakeImage.created).toHaveLength(0);
    });

    it("starts loading on first ask and is null until it has loaded", () => {
      const overlays = create();

      expect(overlays.image("scene.png")).toBeNull();
      expect(FakeImage.created).toHaveLength(1);
      expect(FakeImage.created[0].src).toBe("scene.png");
      expect(FakeImage.created[0].decoding).toBe("async");
      // Still loading: null, and no second request.
      expect(overlays.image("scene.png")).toBeNull();
      expect(FakeImage.created).toHaveLength(1);
      expect(invalidate).not.toHaveBeenCalled();
    });

    it("asks for another apply when it loads, and is the image from then on", () => {
      const overlays = create();
      overlays.image("scene.png");

      FakeImage.created[0].load();

      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(overlays.image("scene.png")).toBe(FakeImage.created[0]);
    });

    it("is still null for an image that finished with no pixels (a failed load)", () => {
      const overlays = create();
      overlays.image("scene.png");
      FakeImage.created[0].complete = true;

      expect(overlays.image("scene.png")).toBeNull();
    });

    it("loads the new one when the URL changes", () => {
      const overlays = create();
      overlays.image("a.png");
      FakeImage.created[0].load();

      expect(overlays.image("b.png")).toBeNull();
      expect(FakeImage.created).toHaveLength(2);
      FakeImage.created[1].load();
      expect(overlays.image("b.png")).toBe(FakeImage.created[1]);
    });

    it("a load that lands after destroy asks for nothing", () => {
      const overlays = create();
      overlays.image("scene.png");
      destroyed = true;

      FakeImage.created[0].load();

      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  it("destroy() removes both canvases and destroys the WebGL renderer", () => {
    const overlays = create();
    overlays.webgl("rect");

    overlays.destroy();

    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    expect(fakes.webgl[0].destroy).toHaveBeenCalledTimes(1);
    // Nothing left to draw on.
    overlays.drawWebgl("a", "rect", webglInput);
    expect(fakes.webgl[0].render).not.toHaveBeenCalled();
  });

  it("destroy() without a WebGL canvas removes the CPU one", () => {
    const overlays = create();

    overlays.destroy();

    expect(container.querySelectorAll("canvas")).toHaveLength(0);
  });

  it("places a canvas in whatever the container is at that moment", () => {
    const overlays = create();
    const moved = document.createElement("div");
    container = moved;

    overlays.webgl("rect");

    expect(fakes.webgl[0].canvas.parentElement).toBe(moved);
  });
});
