import { beginProgramBuild, type ProgramBuild } from "./programs";
import { GLASS_VERTEX_SHADER_SOURCE, glassFragmentSource, type GlassProgramKind } from "./shaders";

/**
 * The glass pass's shader programs: one per `GlassProgramKind`, each with
 * its uniform locations and a record of the values it was last given.
 *
 * **Built when first needed, unless building is free.** Compiling a program
 * this machine has not seen before is slow: on an M4 a little under 50 ms
 * for rect and 65 for merged, in Chrome, Safari and Firefox alike (a
 * one-line shader that samples a texture already takes over 40; the result
 * is kept, so later visits take about 4). A set starts with the kinds its
 * owner expects, and any other is built by the first draw that asks for it.
 * In Chrome and Safari that happens in the background (see programs.ts), so
 * the shared compositor starts the merged program there right away, next
 * to the others, and a dropdown draws as soon as a button does. In Firefox,
 * where a build blocks the page, a page of buttons and sliders never pays
 * for the merged program, and a controller never pays for the mode it does
 * not draw.
 *
 * **Uniforms are only sent when they change.** A program keeps its uniform
 * values from draw to draw, and most of a draw's are what the last draw
 * left there (the sampler slots, the scene size, the lens shape of twelve
 * identical buttons, a menu's whole chrome). Each value is compared with
 * what the program holds and the GL call is skipped when it is the same.
 * Measured over a tight loop of glass passes on an M4, main thread plus the
 * browser's GPU process: a rect pass went from 2.6 to 1.7 microseconds in
 * Chrome and from 4.5 to 1.5 in Safari; a merged pass, which has 38
 * uniforms, from 7.8 to 3.2 and from 4.5 to 1.5. (Firefox queues uniform
 * calls for next to nothing; what it charges for is in `GlassPassTarget`.)
 */

/** What every program reads: the scene, and where the pass draws. */
const SCENE_UNIFORMS = [
  "u_scene",
  "u_sceneSize",
  "u_sceneUv",
  "u_viewportOrigin",
  "u_viewportSize",
  "u_outputRect",
] as const;

/** What the two displacement-map programs add. */
const MAP_UNIFORMS = [
  "u_map",
  "u_lensOrigin",
  "u_lensSize",
  "u_ratio",
  "u_chromaScale",
] as const;

const RECT_UNIFORMS = ["u_radius"] as const;

const MERGED_UNIFORMS = [
  "u_alphaDistRange",
  "u_tintColor",
  "u_borderColor",
  "u_borderWidth",
  "u_highlightColor",
  "u_highlightStrength",
  "u_lightDir",
  "u_highlightSpread",
  "u_highlightCore",
  "u_highlightAniso",
  "u_glassLensCount",
  "u_glassLensRect[0]",
  "u_glassLensRect[1]",
  "u_glassLensRect[2]",
  "u_glassLensRect[3]",
  "u_glowColor",
  "u_glowAnchor",
  "u_glowRadii",
  "u_glowRotation",
  "u_saturation",
  "u_innerBrightness",
  "u_innerLight",
  "u_innerLightPos",
  "u_innerLightRadius",
  "u_shadowColor",
  "u_shadowOffset",
  "u_shadowBlur",
] as const;

/** The thumb program's own (see thumb.frag.glsl). */
const THUMB_UNIFORMS = [
  "u_box",
  "u_corner",
  "u_state",
  "u_pinch",
  "u_rim",
  "u_face",
  "u_lighting",
  "u_shadow",
  "u_edge",
  "u_rest",
  "u_opticsMode",
  "u_optics",
  "u_opticsDome",
  "u_opticsLight",
  "u_opticsLightShape",
  "u_tintMode",
  "u_tintFill",
  "u_tintBorder",
  "u_tintGlow",
  "u_tintGlowBox",
  "u_tintGlowShape",
  "u_tintShadow",
] as const;

/** The surface program's own (thumb.frag.glsl compiled with SURFACE). */
const SURFACE_ONLY_UNIFORMS = ["u_tone", "u_colour", "u_cast"] as const;

/** What the thumb program has and the surface program does not. */
const THUMB_ONLY_UNIFORMS: readonly string[] = ["u_pinch", "u_rim", "u_face"];

/** Every uniform of the glass shaders, across all kinds. */
export type GlassUniformName =
  | (typeof SCENE_UNIFORMS)[number]
  | (typeof MAP_UNIFORMS)[number]
  | (typeof RECT_UNIFORMS)[number]
  | (typeof MERGED_UNIFORMS)[number]
  | (typeof THUMB_UNIFORMS)[number]
  | (typeof SURFACE_ONLY_UNIFORMS)[number];

const ALL_UNIFORMS: readonly GlassUniformName[] = [
  ...SCENE_UNIFORMS,
  ...MAP_UNIFORMS,
  ...RECT_UNIFORMS,
  ...MERGED_UNIFORMS,
  ...THUMB_UNIFORMS,
  ...SURFACE_ONLY_UNIFORMS,
];

/** Position of each uniform in a program's `locations` and (times four) `values`. */
const SLOT = Object.fromEntries(ALL_UNIFORMS.map((name, index) => [name, index])) as Record<
  GlassUniformName,
  number
>;

/** The uniforms the program of this kind declares (the others do not exist in it). */
export function glassUniformNames(kind: GlassProgramKind): readonly GlassUniformName[] {
  if (kind === "thumb") return [...SCENE_UNIFORMS, ...THUMB_UNIFORMS];
  if (kind === "surface") {
    return [
      ...SCENE_UNIFORMS,
      ...THUMB_UNIFORMS.filter((name) => !THUMB_ONLY_UNIFORMS.includes(name)),
      ...SURFACE_ONLY_UNIFORMS,
    ];
  }
  return kind === "merged"
    ? [...SCENE_UNIFORMS, ...MAP_UNIFORMS, ...MERGED_UNIFORMS]
    : [...SCENE_UNIFORMS, ...MAP_UNIFORMS, ...RECT_UNIFORMS];
}

export interface GlassProgram {
  readonly kind: GlassProgramKind;
  readonly program: WebGLProgram;
  /** By slot; null for uniforms this kind does not have (or the compiler dropped). */
  readonly locations: ReadonlyArray<WebGLUniformLocation | null>;
  /**
   * What each uniform was last set to, four numbers a slot. NaN until first
   * set, which equals nothing, so the first value always goes through.
   */
  readonly values: Float64Array;
}

export interface GlassPrograms {
  ready: Partial<Record<GlassProgramKind, GlassProgram>>;
  /** Builds in progress. */
  building: Partial<Record<GlassProgramKind, ProgramBuild>>;
  /** Kinds whose program did not build: asking again throws again without retrying. */
  failed: Partial<Record<GlassProgramKind, true>>;
}

export function createGlassPrograms(): GlassPrograms {
  return { ready: {}, building: {}, failed: {} };
}

/** Wraps a linked program of the given kind and looks up its uniforms. */
export function createGlassProgram(
  gl: WebGL2RenderingContext,
  kind: GlassProgramKind,
  program: WebGLProgram,
): GlassProgram {
  const locations: Array<WebGLUniformLocation | null> = ALL_UNIFORMS.map(() => null);
  for (const name of glassUniformNames(kind)) locations[SLOT[name]] = gl.getUniformLocation(program, name);
  return { kind, program, locations, values: new Float64Array(ALL_UNIFORMS.length * 4).fill(Number.NaN) };
}

/** Adds a program that was built elsewhere (the first ones are built together with the blur programs). */
export function addGlassProgram(
  gl: WebGL2RenderingContext,
  set: GlassPrograms,
  kind: GlassProgramKind,
  program: WebGLProgram,
): void {
  set.ready[kind] = createGlassProgram(gl, kind, program);
}

function settle(
  gl: WebGL2RenderingContext,
  set: GlassPrograms,
  kind: GlassProgramKind,
  build: ProgramBuild,
): GlassProgram {
  delete set.building[kind];
  try {
    const [program] = build.finish();
    const ready = createGlassProgram(gl, kind, program);
    set.ready[kind] = ready;
    return ready;
  } catch (error) {
    set.failed[kind] = true;
    throw error;
  }
}

function startBuild(gl: WebGL2RenderingContext, set: GlassPrograms, kind: GlassProgramKind): ProgramBuild {
  if (set.failed[kind]) throw new Error(`The ${kind} glass program did not build`);
  try {
    const build = beginProgramBuild(gl, GLASS_VERTEX_SHADER_SOURCE, [glassFragmentSource(kind)]);
    set.building[kind] = build;
    return build;
  } catch (error) {
    set.failed[kind] = true;
    throw error;
  }
}

/**
 * The program of this kind if it is built. If it is not, starts building it
 * (unless that is already going on) and returns null: ask again later, or
 * poll `glassProgramsSettled`. Never waits where the browser builds in the
 * background; elsewhere the program is built on the spot and returned.
 * Throws if the program does not build.
 */
export function requestGlassProgram(
  gl: WebGL2RenderingContext,
  set: GlassPrograms,
  kind: GlassProgramKind,
): GlassProgram | null {
  const ready = set.ready[kind];
  if (ready) return ready;
  const build = set.building[kind] ?? startBuild(gl, set, kind);
  if (build.parallel && !build.isComplete()) return null;
  return settle(gl, set, kind, build);
}

/** The program of this kind, waiting for it to build if it must. Throws if it does not build. */
export function requireGlassProgram(
  gl: WebGL2RenderingContext,
  set: GlassPrograms,
  kind: GlassProgramKind,
): GlassProgram {
  return set.ready[kind] ?? settle(gl, set, kind, set.building[kind] ?? startBuild(gl, set, kind));
}

/** True when no build in progress would make `requestGlassProgram` return null. Never waits. */
export function glassProgramsSettled(set: GlassPrograms): boolean {
  for (const build of Object.values(set.building)) {
    if (!build.isComplete()) return false;
  }
  return true;
}

export function deleteGlassPrograms(gl: WebGL2RenderingContext, set: GlassPrograms): void {
  for (const build of Object.values(set.building)) build.cancel();
  set.building = {};
  for (const ready of Object.values(set.ready)) gl.deleteProgram(ready.program);
  set.ready = {};
}

// Uniform setters. Each skips the GL call when the program already holds
// the value. Only call them with the program in use (`gl.useProgram`).

export function setUniform1i(
  gl: WebGL2RenderingContext,
  program: GlassProgram,
  name: GlassUniformName,
  x: number,
): void {
  const slot = SLOT[name];
  const values = program.values;
  const at = slot * 4;
  if (values[at] === x) return;
  values[at] = x;
  gl.uniform1i(program.locations[slot], x);
}

export function setUniform1f(
  gl: WebGL2RenderingContext,
  program: GlassProgram,
  name: GlassUniformName,
  x: number,
): void {
  const slot = SLOT[name];
  const values = program.values;
  const at = slot * 4;
  if (values[at] === x) return;
  values[at] = x;
  gl.uniform1f(program.locations[slot], x);
}

export function setUniform2f(
  gl: WebGL2RenderingContext,
  program: GlassProgram,
  name: GlassUniformName,
  x: number,
  y: number,
): void {
  const slot = SLOT[name];
  const values = program.values;
  const at = slot * 4;
  if (values[at] === x && values[at + 1] === y) return;
  values[at] = x;
  values[at + 1] = y;
  gl.uniform2f(program.locations[slot], x, y);
}

export function setUniform3f(
  gl: WebGL2RenderingContext,
  program: GlassProgram,
  name: GlassUniformName,
  x: number,
  y: number,
  z: number,
): void {
  const slot = SLOT[name];
  const values = program.values;
  const at = slot * 4;
  if (values[at] === x && values[at + 1] === y && values[at + 2] === z) return;
  values[at] = x;
  values[at + 1] = y;
  values[at + 2] = z;
  gl.uniform3f(program.locations[slot], x, y, z);
}

export function setUniform4f(
  gl: WebGL2RenderingContext,
  program: GlassProgram,
  name: GlassUniformName,
  x: number,
  y: number,
  z: number,
  w: number,
): void {
  const slot = SLOT[name];
  const values = program.values;
  const at = slot * 4;
  if (values[at] === x && values[at + 1] === y && values[at + 2] === z && values[at + 3] === w) return;
  values[at] = x;
  values[at + 1] = y;
  values[at + 2] = z;
  values[at + 3] = w;
  gl.uniform4f(program.locations[slot], x, y, z, w);
}
