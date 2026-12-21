import { describe, expect, it } from "vitest";

import blurFragment from "./blur.frag.glsl?raw";
import downsampleFragment from "./downsample.frag.glsl?raw";
import glassFragment from "./glass.frag.glsl?raw";
import quadVertex from "./quad.vert.glsl?raw";
import { shaderSource } from "./source";

describe("shaderSource", () => {
  it("puts #version on the first line, then the body", () => {
    expect(shaderSource("void main() {}\n")).toBe("#version 300 es\n#line 1\nvoid main() {}\n");
  });

  it("adds one #define per entry, in the order given, before the body", () => {
    expect(shaderSource("body\n", { MAX_PAIRS: 16, MERGED: true, CHROMA: false })).toBe(
      "#version 300 es\n#define MAX_PAIRS 16\n#define MERGED 1\n#define CHROMA 0\n#line 1\nbody\n",
    );
  });

  it("restarts the line count so errors name the line of the .glsl file", () => {
    const lines = shaderSource("first\nsecond\n", { A: 1, B: 2 }).split("\n");
    const restart = lines.indexOf("#line 1");
    expect(restart).toBe(3);
    // The line after `#line 1` is line 1.
    expect(lines[restart + 1]).toBe("first");
    expect(lines.filter((line) => line.startsWith("#line"))).toHaveLength(1);
  });

  it("accepts negative and zero integers", () => {
    expect(shaderSource("", { A: 0, B: -3 })).toContain("#define A 0\n#define B -3\n");
  });

  it.each(["lower", "1ST", "WITH SPACE", "A-B", "", "A\n#define B"])("rejects the define name %j", (name) => {
    expect(() => shaderSource("", { [name]: 1 })).toThrow(/Invalid shader define name/);
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects the define value %s", (value) => {
    expect(() => shaderSource("", { A: value })).toThrow(/must be a flag or an integer/);
  });
});

describe("the .glsl files", () => {
  const files = { quadVertex, glassFragment, downsampleFragment, blurFragment };

  it("are imported as text", () => {
    for (const [name, body] of Object.entries(files)) {
      expect(typeof body, name).toBe("string");
      expect(body.length, name).toBeGreaterThan(50);
      expect(body, name).toContain("void main()");
    }
  });

  it("leave #version to shaderSource", () => {
    for (const [name, body] of Object.entries(files)) {
      expect(body, name).not.toContain("#version");
      expect(body, name).not.toContain("#line");
    }
  });

  it("end with a newline, so nothing can be glued to their last line", () => {
    for (const [name, body] of Object.entries(files)) expect(body.endsWith("\n"), name).toBe(true);
  });

  it("stay plain ASCII (WebGL allows other characters only inside comments)", () => {
    for (const [name, body] of Object.entries(files)) {
      // eslint-disable-next-line no-control-regex
      expect(/^[\x09\x0a\x20-\x7e]*$/.test(body), name).toBe(true);
    }
  });

  it("declare a precision in every fragment shader", () => {
    for (const body of [glassFragment, downsampleFragment, blurFragment]) {
      expect(body).toContain("precision highp float;");
    }
  });
});
