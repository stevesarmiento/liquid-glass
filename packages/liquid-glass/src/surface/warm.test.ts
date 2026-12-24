import { beforeEach, describe, expect, it, vi } from "vitest";

import { warmGlassSurface } from "./warm";

// The compositor is replaced by a recorder: this is about what is asked of it, and when.
const fakes = vi.hoisted(() => ({
  available: true,
  lookups: 0,
  settle: null as ((ready: boolean) => void) | null,
  whenReady: vi.fn(),
  prepareProgram: vi.fn(),
}));

vi.mock("../render/compositor", () => ({
  getSharedGlassCompositor: () => {
    fakes.lookups += 1;
    return fakes.available ? { whenReady: fakes.whenReady, prepareProgram: fakes.prepareProgram } : null;
  },
}));

/** Lets the promise callbacks that are due run. */
const settled = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("warmGlassSurface", () => {
  beforeEach(() => {
    fakes.available = true;
    fakes.lookups = 0;
    fakes.settle = null;
    fakes.whenReady.mockReset();
    fakes.whenReady.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          fakes.settle = resolve;
        }),
    );
    fakes.prepareProgram.mockReset();
    fakes.prepareProgram.mockReturnValue(true);
  });

  it("asks the shared compositor for the surface program once it is ready, and not before", async () => {
    expect(warmGlassSurface()).toBeUndefined();

    expect(fakes.lookups).toBe(1);
    expect(fakes.whenReady).toHaveBeenCalledTimes(1);
    await settled();
    expect(fakes.prepareProgram).not.toHaveBeenCalled();

    fakes.settle?.(true);
    await settled();

    expect(fakes.prepareProgram).toHaveBeenCalledTimes(1);
    expect(fakes.prepareProgram).toHaveBeenCalledWith("surface");
  });

  it("asks at once of a compositor that is already ready", async () => {
    fakes.whenReady.mockImplementation(() => Promise.resolve(true));

    warmGlassSurface();
    // Not in the call itself: mounting a control never builds a program in its own stack.
    expect(fakes.prepareProgram).not.toHaveBeenCalled();
    await settled();

    expect(fakes.prepareProgram).toHaveBeenCalledTimes(1);
    expect(fakes.prepareProgram).toHaveBeenCalledWith("surface");
  });

  it("asks for nothing when the compositor turns out not to be usable", async () => {
    warmGlassSurface();
    fakes.settle?.(false);
    await settled();

    expect(fakes.prepareProgram).not.toHaveBeenCalled();
  });

  it("does nothing where there is no compositor (no WebGL2)", async () => {
    fakes.available = false;

    expect(() => warmGlassSurface()).not.toThrow();
    await settled();

    expect(fakes.lookups).toBe(1);
    expect(fakes.whenReady).not.toHaveBeenCalled();
    expect(fakes.prepareProgram).not.toHaveBeenCalled();
  });

  it("does not mind being told the program is not ready yet", async () => {
    fakes.whenReady.mockImplementation(() => Promise.resolve(true));
    fakes.prepareProgram.mockReturnValue(false);

    warmGlassSurface();
    await settled();

    expect(fakes.prepareProgram).toHaveBeenCalledTimes(1);
  });

  it("asks again each time it is called: the compositor is what remembers", async () => {
    fakes.whenReady.mockImplementation(() => Promise.resolve(true));

    warmGlassSurface();
    warmGlassSurface();
    await settled();

    expect(fakes.lookups).toBe(2);
    expect(fakes.prepareProgram).toHaveBeenCalledTimes(2);
  });
});
