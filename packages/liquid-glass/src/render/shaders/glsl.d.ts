/**
 * The shaders live in `.glsl` files and are imported as text (`?raw`): Vite
 * and Vitest do that by themselves, the tsup build through its `text` loader
 * (see tsup.config.ts). A file holds everything after the `#version` line;
 * `shaderSource` (source.ts) adds that line and the `#define`s.
 */
declare module "*.glsl?raw" {
  const source: string;
  export default source;
}
