/**
 * Turns the text of a `.glsl` file into a complete shader source.
 *
 * GLSL wants `#version` on the very first line, so the files leave it out
 * and it is added here, followed by one `#define` per entry of `defines`.
 * That is how one file becomes several programs: the file tests the names
 * with `#if`, and each program is compiled with its own values.
 *
 * `#line 1` then restarts the line count, so a compile error names the line
 * of the `.glsl` file whatever was put in front of it.
 */

/** Values for the names a shader file tests: a flag (`#if NAME`) or an integer. */
export type ShaderDefines = Readonly<Record<string, boolean | number>>;

const DEFINE_NAME = /^[A-Z][A-Z0-9_]*$/;

export function shaderSource(body: string, defines: ShaderDefines = {}): string {
  let header = "#version 300 es\n";
  for (const [name, value] of Object.entries(defines)) {
    if (!DEFINE_NAME.test(name)) throw new Error(`Invalid shader define name: ${name}`);
    const number = typeof value === "boolean" ? (value ? 1 : 0) : value;
    if (!Number.isInteger(number)) throw new Error(`Shader define ${name} must be a flag or an integer`);
    header += `#define ${name} ${number}\n`;
  }
  return `${header}#line 1\n${body}`;
}
