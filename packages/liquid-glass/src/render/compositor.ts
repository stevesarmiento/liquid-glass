import type { DisplacementMap } from "../engine/types";
import {
  addGlassGpuTime,
  addGlassStageTime,
  countBlurCache,
  countCompositorFlush,
  countGlassDraw,
  glassNow,
  glassWebglContextCreated,
  glassWebglContextDestroyed,
  glassWebglContextLost,
  setGlassBlitStrategy,
  setGlassCanvasFit,
  setGlassGpuTimingSupported,
} from "../scene/perf-stats";
import { createCanvasSizer, packShelves, snugCanvasSize } from "./atlas-pack";
import {
  createBlitChooser,
  createCanvasFitChooser,
  type BlitStrategyMode,
  type CanvasFitMode,
} from "./blit-strategy";
import {
  blurredSceneMatches,
  createBlurredScene,
  deleteBlurredScene,
  prepareBlurredScene,
  type BlurredScene,
} from "./webgl/blur";
import type { WebglGlassDrawInput, WebglGlassViewport } from "./contract";
import {
  beginResources,
  clampPixelRatio,
  createLinearMapTexture,
  defaultPixelRatio,
  deleteResources,
  drawGlassPass,
  getWebgl2Context,
  safeGetLoseContextExtension,
  sceneBlur,
  uploadMapTexture,
  type GlResources,
  type PendingResources,
} from "./webgl/renderer";
import { glassProgramsSettled, requestGlassProgram, requireGlassProgram } from "./webgl/glass-programs";
import { pollUntil } from "./webgl/programs";
import { GLASS_PROGRAM_KINDS, drawProgramKind, type GlassProgramKind } from "./webgl/shaders";

/** The glass programs a compositor builds on its own when builds run in the background. */
const STARTUP_PROGRAM_KINDS: readonly GlassProgramKind[] = ["rect", "merged"];

/**
 * Shared glass compositor: ONE WebGL2 context per page for every
 * component-local glass node, instead of one context per GlassNode.
 *
 * Browsers cap live WebGL contexts (~8–16; Safari ~8); a screen with ten
 * always-on glass buttons used to allocate ten. The compositor holds a single
 * detached GL canvas, renders each registered instance's glass pass there,
 * and copies the result into the instance's own VISIBLE 2D canvas. Per-node
 * canvases keep DOM stacking, scroll sync, ancestor transforms, and
 * `border-radius` clipping working untouched — a fullscreen overlay canvas
 * could not interleave with the existing z-layers and portals.
 *
 * Draws are BATCHED. `update()` only records the input and marks the
 * instance dirty; one flush, in a microtask at the end of the current task,
 * draws every dirty instance into its own rectangle of the shared canvas and
 * only then copies each rectangle out. Alternating "draw one, copy one" made
 * the browser finish and resolve the GL drawing buffer once per instance;
 * with all the GL work first, the canvas is resolved once and every copy
 * reads the same finished image (about half the per-frame cost at 12+
 * instances in both Chrome and WebKit — see the compositor benchmark). The
 * microtask keeps the pixels in the same frame as the code that asked for
 * them (a React commit, a rAF tick), and keeps draw→copy in one task, which
 * `preserveDrawingBuffer: false` requires. Call `flush()` to draw sooner.
 *
 * The copies come straight from the GL canvas, except where the browser is
 * seen to read the whole canvas back for each one (Firefox): there the flush
 * takes one `transferToImageBitmap()` snapshot and every copy reads that
 * (24 pills: 24 ms a frame down to 2.4). The snapshot is not the default
 * because it costs Chrome a fixed ~0.7 ms per flush and Safari more, and is
 * never faster there. See blit-strategy.ts for how the choice is made.
 *
 * The shared canvas is sized by the canvas sizer (atlas-pack.ts), which
 * keeps it as big as the largest recent flush so that it is rarely resized.
 * Where copies are seen to hold the main thread (Firefox again) each one
 * costs the canvas it reads, so there the canvas is sized for each flush
 * instead: a control redrawn on its own no longer pays for the canvas the
 * mount needed. Also chosen by measuring, in blit-strategy.ts.
 *
 * Resource sharing:
 * - one set of programs / VAO / quad / blur scratch buffer for the whole
 *   page, built in the background where the browser allows it (see
 *   webgl/programs.ts): instances updated before the programs are done wait
 *   in the queue and keep showing what they showed. The glass pass has one
 *   program per mask mode; the rect one is built with the compositor (it is
 *   what every glass node draws with), the merged one by the first instance
 *   that asks for it, which waits the same way;
 * - every instance keeps its OWN blurred scene, so an instance whose backdrop
 *   did not change skips the upload and the blur however many other
 *   instances were drawn in between (one shared target made every instance
 *   of a multi-control screen re-blur on every frame). The scenes are small
 *   (component-sized) and their total is capped: past
 *   `DEFAULT_MAX_BLURRED_SCENE_BYTES` the least recently drawn ones are
 *   released and simply blur again the next time they draw;
 * - displacement-map textures are pooled by map identity (the global map
 *   cache returns stable instances), so N controls with the same optics share
 *   one GPU texture and re-draws skip the upload.
 *
 * Context loss: per-node canvases retain their last blitted pixels (no blank
 * flash). On restore the compositor rebuilds resources and re-renders every
 * instance from its stored input. Repeated losses (>2 / 30s) or a failed
 * rebuild fan out `onFallback` so nodes drop to the CPU path.
 */

/** Largest backing size the shared canvas will grow to, per axis. */
const MAX_SHARED_CANVAS_SIZE = 4096;
/** Pooled map textures kept alive (LRU). */
const MAX_MAP_TEXTURES = 32;
/** More context losses than this within LOSS_WINDOW_MS = permanent failure. */
const MAX_LOSSES = 2;
const LOSS_WINDOW_MS = 30_000;
/**
 * Texture memory the per-instance blurred scenes may hold together. A 200 x
 * 60 CSS px control at 2x is ~0.2 MB and a 600 x 400 panel at 3x ~8.6 MB, so
 * this covers any realistic screen; it exists to bound a pathological one.
 */
const DEFAULT_MAX_BLURRED_SCENE_BYTES = 64 * 1024 * 1024;
/** GPU timer queries waiting for their result; more than this and new ones are skipped. */
const MAX_PENDING_GPU_QUERIES = 8;

/** `EXT_disjoint_timer_query_webgl2` enums, in case the extension object omits them. */
const TIME_ELAPSED_EXT = 0x88bf;
const GPU_DISJOINT_EXT = 0x8fbb;

type SharedCanvas = HTMLCanvasElement | OffscreenCanvas;

/** The parts of `EXT_disjoint_timer_query_webgl2` the compositor reads. */
interface GpuTimerExtension {
  TIME_ELAPSED_EXT?: number;
  GPU_DISJOINT_EXT?: number;
}

export interface GlassCompositorTarget {
  /** Visible canvas the rendered glass is blitted into (gets a 2D context). */
  canvas: HTMLCanvasElement;
  /** Called when the compositor permanently fails; switch to the CPU path. */
  onFallback?: () => void;
  /**
   * Called each time glass has been copied into `canvas`. A draw queued
   * while its program is still building lands some frames after `update()`:
   * this says when.
   */
  onDraw?: () => void;
}

export interface GlassCompositorInstance {
  /**
   * Queues `input` to be rendered through the shared context and blitted
   * into the target canvas by the next flush (a microtask at the end of the
   * current task, or `compositor.flush()`); several calls before that flush
   * draw once, with the last input. Returns false when the compositor cannot
   * render it (lost/failed context, oversized output, no 2D target context)
   * — fall back to the CPU canvas path.
   */
  update(input: WebglGlassDrawInput): boolean;
  /** Queues a re-render of the last input, if any (used after restores). */
  invalidate(): boolean;
  destroy(): void;
}

export interface GlassCompositor {
  isAvailable(): boolean;
  /**
   * False while the shader programs are still building (Chrome and Safari
   * build them in the background) and while the context is lost. Instances
   * updated before then are drawn as soon as the programs are done; their
   * canvases stay as they were until that.
   */
  isReady(): boolean;
  /**
   * Resolves once the compositor can draw: true when its programs are
   * built, false when they failed, the context was lost, or the compositor
   * was destroyed first. Never rejects.
   */
  whenReady(): Promise<boolean>;
  /**
   * Has the glass program of this kind built before a draw needs it, so the
   * first such draw does not wait. Where the browser builds in the
   * background the build is started (the two lens programs are under way
   * from the start; the thumb program only once it is asked for) and this
   * returns at once; elsewhere the program is built here, on the spot. True
   * when the program is ready on return.
   */
  prepareProgram(kind: GlassProgramKind): boolean;
  register(target: GlassCompositorTarget): GlassCompositorInstance;
  readonly instanceCount: number;
  /**
   * Draws every queued instance now. Runs by itself in a microtask after
   * `update()`; call it only when the pixels are needed before the current
   * task ends. If the shader programs are still building, this waits for
   * them (the microtask flush does not: it leaves the instances queued, and
   * likewise an instance whose mask mode needs a program not built yet).
   */
  flush(): void;
  /** @internal */
  destroy(): void;
}

interface InstanceRecord {
  id: number;
  target: GlassCompositorTarget;
  lastInput: WebglGlassDrawInput | null;
  destroyed: boolean;
  /** The target canvas's 2D context, looked up once. */
  context: CanvasRenderingContext2D | null;
  /** This instance's blurred backdrop; null until first drawn, after eviction and after a context loss. */
  scene: BlurredScene | null;
  /** Texture bytes `scene` holds, as counted against the budget. */
  sceneBytes: number;
}

/** One instance's draw, resolved to device pixels. */
interface Job {
  record: InstanceRecord;
  input: WebglGlassDrawInput;
  context: CanvasRenderingContext2D;
  pixelRatio: number;
  sceneW: number;
  sceneH: number;
  viewport: WebglGlassViewport;
  outW: number;
  outH: number;
}

export interface CreateGlassCompositorOptions {
  /**
   * The canvas to create the shared GL context on. Defaults to an
   * `OffscreenCanvas` where the browser can give one a WebGL2 context
   * (measurably cheaper to copy large surfaces from), else a detached
   * `<canvas>`. Also the test seam.
   */
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  /**
   * @internal Cap on the texture memory of the per-instance blurred scenes
   * (default 64 MB). The test seam for eviction.
   */
  maxBlurredSceneBytes?: number;
  /**
   * @internal How rectangles are copied out of the shared canvas. Default
   * "auto": directly, switching to one snapshot per flush where direct
   * copies are measured to be slow (see blit-strategy.ts). The test seam for
   * comparing the two.
   */
  blitStrategy?: BlitStrategyMode;
  /**
   * @internal How big the shared canvas is kept. Default "auto": roomy (the
   * canvas sizer), switching to snug (sized for each flush) where copies are
   * measured to hold the main thread (see blit-strategy.ts). The test seam
   * for comparing the two.
   */
  canvasFit?: CanvasFitMode;
  /**
   * @internal Glass programs to build with the compositor; the others are
   * built when an instance first needs them. Default: the rect one, and
   * where the browser builds in the background the rest as well (started
   * alongside, without readiness waiting for them).
   */
  glassPrograms?: readonly GlassProgramKind[];
}

let gpuTimingEnabled = false;

/**
 * Opt in to GPU timer queries around compositor flushes (reported as
 * `gpu` in the perf snapshot). Off by default: the queries are cheap but not
 * free, and only some browsers expose `EXT_disjoint_timer_query_webgl2`.
 */
export function setGlassGpuTimingEnabled(enabled: boolean): void {
  gpuTimingEnabled = enabled;
}

function createSharedCanvas(): { canvas: SharedCanvas; gl: WebGL2RenderingContext } | null {
  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const offscreen = new OffscreenCanvas(1, 1);
      const gl = getWebgl2Context(offscreen);
      if (gl) return { canvas: offscreen, gl };
    } catch {
      // OffscreenCanvas without WebGL2 (older WebKit): use a DOM canvas.
    }
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const gl = getWebgl2Context(canvas);
  return gl ? { canvas, gl } : null;
}

/** @internal Exported for tests; consumers use getSharedGlassCompositor. */
export function createGlassCompositor(options: CreateGlassCompositorOptions = {}): GlassCompositor | null {
  let shared: { canvas: SharedCanvas; gl: WebGL2RenderingContext } | null;
  if (options.canvas) {
    const provided = getWebgl2Context(options.canvas);
    shared = provided ? { canvas: options.canvas, gl: provided } : null;
  } else {
    shared = createSharedCanvas();
  }
  if (!shared) return null;
  // Non-null rebinds so hoisted function declarations below see the narrowed types.
  const glCanvas: SharedCanvas = shared.canvas;
  const gl: WebGL2RenderingContext = shared.gl;
  let resources: GlResources | null = null;
  /** A resource build still in progress (see webgl/programs.ts). */
  let pending: PendingResources | null = null;
  let stopPolling: (() => void) | null = null;
  /** Stops waiting for a glass program an instance asked for (see `awaitingProgram`). */
  let stopProgramPolling: (() => void) | null = null;
  /** `whenReady()` callers waiting for the build in progress. */
  let readyWaiters: Array<(ready: boolean) => void> = [];
  let contextLost = false;
  let failed = false;
  let destroyed = false;
  let nextInstanceId = 1;
  const instances = new Set<InstanceRecord>();
  /** Instances waiting for the next flush, in the order they first asked. */
  const dirty = new Set<InstanceRecord>();
  /**
   * Instances whose draw needs a glass program that is still building. They
   * are not in `dirty` (a flush would find the program missing again and
   * again); they go back in when the program is done.
   */
  const awaitingProgram = new Set<InstanceRecord>();
  let flushScheduled = false;
  let flushing = false;
  const lossTimestamps: number[] = [];
  const loseContextExt = safeGetLoseContextExtension(gl);
  const sizer = createCanvasSizer(MAX_SHARED_CANVAS_SIZE);
  const blitChooser = createBlitChooser({
    canSnapshot: typeof (glCanvas as Partial<OffscreenCanvas>).transferToImageBitmap === "function",
    mode: options.blitStrategy,
  });
  setGlassBlitStrategy(blitChooser.strategy);
  const fitChooser = createCanvasFitChooser(options.canvasFit);
  setGlassCanvasFit(fitChooser.fit);

  // Pooled map textures, keyed by DisplacementMap identity. Insertion order
  // doubles as LRU order (delete + re-set on hit).
  let mapTextures = new Map<DisplacementMap, WebGLTexture>();

  // Instances that hold a blurred scene. Insertion order doubles as LRU order
  // (delete + re-add on every draw).
  const sceneOwners = new Set<InstanceRecord>();
  /** Instances of the chunk being drawn: their scenes are not to be released before its glass passes ran. */
  const pinnedScenes = new Set<InstanceRecord>();
  let sceneBytesTotal = 0;
  const maxSceneBytes = Math.max(0, options.maxBlurredSceneBytes ?? DEFAULT_MAX_BLURRED_SCENE_BYTES);

  // GPU timer queries (opt-in). `timerExt` is undefined until first probed.
  let timerExt: GpuTimerExtension | null | undefined;
  let pendingQueries: WebGLQuery[] = [];

  const answerReady = (ready: boolean): void => {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const answer of waiters) answer(ready);
  };

  const failPermanently = () => {
    if (failed) return;
    failed = true;
    dirty.clear();
    awaitingProgram.clear();
    answerReady(false);
    for (const record of instances) record.target.onFallback?.();
  };

  const dropBuild = (): void => {
    stopPolling?.();
    stopPolling = null;
    stopProgramPolling?.();
    stopProgramPolling = null;
    pending = null;
  };

  /**
   * Watches the glass programs still building. Once the browser reports
   * them done they are taken into use (which no longer waits), and the
   * instances in `awaitingProgram` are drawn.
   */
  const pollPrograms = (): void => {
    const r = resources;
    if (stopProgramPolling || !r) return;
    stopProgramPolling = pollUntil(() => {
      // Resources replaced or gone (context loss, destroy): not this poll's to finish.
      if (resources !== r) return true;
      if (!glassProgramsSettled(r.glass)) return false;
      stopProgramPolling = null;
      for (const kind of GLASS_PROGRAM_KINDS) {
        if (!r.glass.building[kind]) continue;
        try {
          requestGlassProgram(gl, r.glass, kind);
        } catch {
          // Remembered in `r.glass`: an instance that needs it is sent to its fallback.
        }
      }
      for (const record of awaitingProgram) dirty.add(record);
      awaitingProgram.clear();
      drain(false);
      return true;
    });
  };

  /**
   * Starts building the GL resources. Where the browser can report progress
   * the build goes on in the background, and whatever was queued meanwhile
   * is drawn once it is done; elsewhere the resources exist on return.
   * Throws when the build cannot start, or fails on the spot.
   */
  const beginBuild = (): void => {
    const build = beginResources(gl, options.glassPrograms);
    if (!build.parallel) {
      resources = build.finish();
      answerReady(true);
      return;
    }
    pending = build;
    // A background build costs the main thread nothing, so have the other
    // lens program built now too: a merged shape (a dropdown) then draws
    // as soon as a rect one would. Where building blocks, it is left until
    // a shape needs one. The thumb program is not built here: only a page
    // with a switch or a slider wants it, and those ask (`prepareProgram`).
    if (!options.glassPrograms) for (const kind of STARTUP_PROGRAM_KINDS) build.wantGlassProgram(kind);
    stopPolling = pollUntil(() => {
      if (!build.isComplete()) return false;
      if (settle()) drain(false);
      return true;
    });
  };

  /** Turns a build in progress into resources, waiting for it if it must. False when there are none to use. */
  const settle = (): boolean => {
    const build = pending;
    if (!build) return resources !== null;
    dropBuild();
    try {
      resources = build.finish();
    } catch {
      resources = null;
      failPermanently();
      return false;
    }
    answerReady(true);
    // A glass program started alongside may still be building.
    if (Object.keys(resources.glass.building).length > 0) pollPrograms();
    return true;
  };

  const onContextLost = (event: Event): void => {
    event.preventDefault?.();
    contextLost = true;
    glassWebglContextLost();
    resources = null;
    // A build in progress died with the context; a restore starts another.
    dropBuild();
    answerReady(false);
    // The restore handler queues every instance again.
    awaitingProgram.clear();
    mapTextures = new Map();
    // The blurred scenes died with the context: forget them without deleting.
    for (const record of sceneOwners) {
      record.scene = null;
      record.sceneBytes = 0;
    }
    sceneOwners.clear();
    pinnedScenes.clear();
    sceneBytesTotal = 0;
    // Queries belong to the lost context.
    pendingQueries = [];
    timerExt = undefined;
    const now = Date.now();
    lossTimestamps.push(now);
    while (lossTimestamps.length > 0 && now - lossTimestamps[0] > LOSS_WINDOW_MS) {
      lossTimestamps.shift();
    }
    if (lossTimestamps.length > MAX_LOSSES) failPermanently();
  };

  const onContextRestored = (): void => {
    if (destroyed || failed) return;
    dropBuild();
    try {
      beginBuild();
      contextLost = false;
    } catch {
      resources = null;
      failPermanently();
      return;
    }
    // Re-render every instance from its stored input; per-node canvases kept
    // their last pixels through the loss, so this just refreshes them. With
    // the programs still building, they wait in the queue for that.
    for (const record of instances) {
      if (record.lastInput) dirty.add(record);
    }
    drain(false);
  };

  glCanvas.addEventListener("webglcontextlost", onContextLost, false);
  glCanvas.addEventListener("webglcontextrestored", onContextRestored, false);

  try {
    beginBuild();
  } catch {
    glCanvas.removeEventListener("webglcontextlost", onContextLost, false);
    glCanvas.removeEventListener("webglcontextrestored", onContextRestored, false);
    return null;
  }

  glassWebglContextCreated();

  function getMapTexture(map: DisplacementMap): WebGLTexture {
    const cached = mapTextures.get(map);
    if (cached) {
      // Refresh LRU position.
      mapTextures.delete(map);
      mapTextures.set(map, cached);
      return cached;
    }
    const texture = createLinearMapTexture(gl);
    try {
      uploadMapTexture(gl, texture, map);
    } catch (error) {
      // Not pooled, so nothing else would ever release it.
      gl.deleteTexture(texture);
      throw error;
    }
    mapTextures.set(map, texture);
    while (mapTextures.size > MAX_MAP_TEXTURES) {
      const oldest = mapTextures.keys().next().value as DisplacementMap;
      const oldTexture = mapTextures.get(oldest);
      mapTextures.delete(oldest);
      if (oldTexture) {
        try {
          gl.deleteTexture(oldTexture);
        } catch {
          // Lost context — nothing to release.
        }
      }
    }
    return texture;
  }

  /** Frees an instance's blurred scene (it blurs again the next time it draws). */
  function releaseScene(record: InstanceRecord): void {
    const scene = record.scene;
    if (!scene) return;
    record.scene = null;
    sceneBytesTotal -= record.sceneBytes;
    record.sceneBytes = 0;
    sceneOwners.delete(record);
    pinnedScenes.delete(record);
    try {
      deleteBlurredScene(gl, scene);
    } catch {
      // Lost context — nothing to release.
    }
  }

  /** Records what `record`'s scene now holds and marks it most recently used. */
  function accountScene(record: InstanceRecord, scene: BlurredScene): void {
    const bytes = scene.width * scene.height * 4;
    sceneBytesTotal += bytes - record.sceneBytes;
    record.sceneBytes = bytes;
    // Most recently used goes last.
    sceneOwners.delete(record);
    sceneOwners.add(record);
    trimScenes();
  }

  /**
   * Releases the least recently drawn scenes while the total is over budget.
   * Scenes of the chunk being drawn are never released (it may run over
   * budget until it is done), and neither is the most recent one, so an
   * instance that alone exceeds the budget still keeps its cache.
   */
  function trimScenes(): void {
    if (sceneBytesTotal <= maxSceneBytes) return;
    let newest: InstanceRecord | undefined;
    for (const owner of sceneOwners) newest = owner;
    for (const owner of sceneOwners) {
      if (sceneBytesTotal <= maxSceneBytes) break;
      if (owner !== newest && !pinnedScenes.has(owner)) releaseScene(owner);
    }
  }

  function isLost(): boolean {
    if (contextLost) return true;
    if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
      contextLost = true;
      return true;
    }
    return false;
  }

  /**
   * Resolves an instance's input to device pixels. Null when it can never be
   * drawn here (output larger than the shared canvas may grow, or the target
   * has no 2D context).
   */
  function planJob(record: InstanceRecord, input: WebglGlassDrawInput): Job | null {
    const pixelRatio = clampPixelRatio(input.pixelRatio ?? defaultPixelRatio());
    const viewport = input.viewport ?? {
      left: 0,
      top: 0,
      width: input.sceneWidth,
      height: input.sceneHeight,
    };
    const outW = Math.max(1, Math.round(viewport.width * pixelRatio));
    const outH = Math.max(1, Math.round(viewport.height * pixelRatio));
    if (outW > MAX_SHARED_CANVAS_SIZE || outH > MAX_SHARED_CANVAS_SIZE) return null;
    record.context ??= record.target.canvas.getContext("2d");
    if (!record.context) return null;
    return {
      record,
      input,
      context: record.context,
      pixelRatio,
      sceneW: Math.max(1, Math.round(input.sceneWidth * pixelRatio)),
      sceneH: Math.max(1, Math.round(input.sceneHeight * pixelRatio)),
      viewport,
      outW,
      outH,
    };
  }

  function scheduleFlush(): void {
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => {
      // A manual flush() may already have drawn everything.
      if (flushScheduled) drain(false);
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else void Promise.resolve().then(run);
  }

  /** Reads back any finished GPU timer queries (results arrive a task or more later). */
  function collectGpuTimings(): void {
    if (pendingQueries.length === 0 || !timerExt) return;
    const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT ?? GPU_DISJOINT_EXT) as boolean;
    const stillPending: WebGLQuery[] = [];
    for (const query of pendingQueries) {
      if (disjoint) {
        // The GPU was interrupted: these measurements are meaningless.
        gl.deleteQuery(query);
        continue;
      }
      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
        addGlassGpuTime(nanoseconds / 1e6);
        gl.deleteQuery(query);
      } else {
        stillPending.push(query);
      }
    }
    pendingQueries = stillPending;
  }

  /** Starts a timer query for this flush; null when timing is off or unavailable. */
  function beginGpuTiming(): { query: WebGLQuery; target: number } | null {
    if (!gpuTimingEnabled) return null;
    if (timerExt === undefined) {
      let ext: GpuTimerExtension | null = null;
      try {
        ext = (gl.getExtension?.("EXT_disjoint_timer_query_webgl2") as GpuTimerExtension | null) ?? null;
      } catch {
        ext = null;
      }
      const usable =
        ext !== null &&
        typeof gl.createQuery === "function" &&
        typeof gl.beginQuery === "function" &&
        typeof gl.endQuery === "function";
      timerExt = usable ? ext : null;
      setGlassGpuTimingSupported(usable);
    }
    if (!timerExt) return null;
    collectGpuTimings();
    if (pendingQueries.length >= MAX_PENDING_GPU_QUERIES) return null;
    const query = gl.createQuery();
    if (!query) return null;
    const target = timerExt.TIME_ELAPSED_EXT ?? TIME_ELAPSED_EXT;
    gl.beginQuery(target, query);
    return { query, target };
  }

  /**
   * Makes sure the job's instance holds the blurred scene the job needs
   * (uploading and blurring only when its content changed) and returns it.
   */
  function prepareScene(r: GlResources, job: Job): BlurredScene {
    const { record, input, pixelRatio, sceneW, sceneH } = job;
    // Each instance owns its blurred scene, so the cache check is just "does
    // my texture already hold this content".
    // A thumb's blur is its look's (none by default); a surface's is its frost.
    const { blurRadiusPx, gamma } = sceneBlur(input, pixelRatio);
    const key = {
      sceneKey: input.sceneKey ?? null,
      sceneWidth: sceneW,
      sceneHeight: sceneH,
      blurRadiusPx,
      gamma,
    };
    const scene = (record.scene ??= createBlurredScene(gl));
    const cacheValid = blurredSceneMatches(scene, key);
    countBlurCache(cacheValid);
    if (!cacheValid) {
      // Unkeyed while it is being rewritten: a throw part-way leaves it
      // untrusted instead of matching its old key.
      scene.key = { ...key, sceneKey: null };
      prepareBlurredScene(gl, r.blur, r.vao, scene, input, sceneW, sceneH, blurRadiusPx, pixelRatio, gamma);
      scene.key = key;
    }
    accountScene(record, scene);
    return scene;
  }

  /**
   * Draws one job's glass pass into its rectangle of the shared canvas.
   * `canvasBound`: a glass pass was the last thing drawn (see GlassPassTarget).
   */
  function drawJob(
    r: GlResources,
    job: Job,
    scene: BlurredScene,
    x: number,
    yTop: number,
    canvasBound: boolean,
  ): void {
    drawGlassPass(gl, r, job.input, job.viewport, job.outW, job.outH, {
      mapTexture: getMapTexture(job.input.map),
      scene,
      originX: x,
      // GL window coordinates run bottom-up; the layout is top-down.
      originY: glCanvas.height - yTop - job.outH,
      canvasBound,
    });
  }

  /** Copies each rectangle of `source` into its instance's visible canvas. */
  function copyFrom(
    source: CanvasImageSource,
    placed: ReadonlyArray<{ job: Job; x: number; y: number }>,
  ): void {
    for (const { job, x, y } of placed) {
      const { record, context, outW, outH } = job;
      const target = record.target.canvas;
      if (target.width !== outW || target.height !== outH) {
        target.width = outW;
        target.height = outH;
      }
      // "copy" replaces the canvas with the source rectangle, so there is
      // nothing to clear first. The mode is read back rather than remembered:
      // anything that resets the 2D context (our resize above, the owner
      // assigning `canvas.width`, a restored 2D context) puts it back to
      // "source-over", and one frame drawn OVER the last would double every
      // translucent edge.
      if (context.globalCompositeOperation !== "copy") {
        context.globalCompositeOperation = "copy";
      }
      context.drawImage(source, x, y, outW, outH, 0, 0, outW, outH);
    }
  }

  /**
   * Copies the rectangles from one snapshot of the shared canvas. False (and
   * nothing copied) when the snapshot cannot be taken.
   */
  function copyFromSnapshot(placed: ReadonlyArray<{ job: Job; x: number; y: number }>): boolean {
    let snapshot: ImageBitmap;
    try {
      // Takes the drawing buffer with it; the canvas starts the next chunk
      // empty, which every chunk draws over in full anyway.
      snapshot = (glCanvas as OffscreenCanvas).transferToImageBitmap();
    } catch {
      blitChooser.snapshotFailed();
      setGlassBlitStrategy(blitChooser.strategy);
      return false;
    }
    try {
      copyFrom(snapshot, placed);
    } finally {
      snapshot.close();
    }
    return true;
  }

  /** Copies each drawn rectangle into its instance's visible canvas. Runs after ALL the chunk's GL draws. */
  function blit(placed: ReadonlyArray<{ job: Job; x: number; y: number }>): void {
    const startedAt = glassNow();
    const plan = blitChooser.plan(placed.length);
    let copyMs: number;
    if (plan === "snapshot" && copyFromSnapshot(placed)) {
      copyMs = glassNow() - startedAt;
    } else {
      // Every GL draw of this chunk is already issued, so the canvas does not
      // change between these copies and the browser resolves it once.
      copyFrom(glCanvas as CanvasImageSource, placed);
      copyMs = glassNow() - startedAt;
      if (plan === "trial") {
        // The same rectangles again, from a snapshot: same pixels, timed.
        const snapshotStartedAt = glassNow();
        if (copyFromSnapshot(placed)) {
          blitChooser.trialTook(copyMs, glassNow() - snapshotStartedAt);
          setGlassBlitStrategy(blitChooser.strategy);
        }
      } else {
        blitChooser.directTook(placed.length, copyMs);
      }
    }
    // Copies that hold the main thread are paid for by the size of the
    // canvas they read: from here on it is sized for each flush.
    fitChooser.copyTook(copyMs);
    setGlassCanvasFit(fitChooser.fit);
    addGlassStageTime("blit", glassNow() - startedAt);
    for (const { job } of placed) job.record.target.onDraw?.();
  }

  /** Draws every queued instance now, waiting for the shader programs if they are still building. */
  function flush(): void {
    drain(true);
  }

  /**
   * Draws the queue. With the programs still building, `wait` decides:
   * true waits for them here; false leaves the queue as it is, to be drawn
   * when the build is done.
   */
  function drain(wait: boolean): void {
    flushScheduled = false;
    // A flush never nests (onFallback handlers may call back into update()).
    if (flushing) return;
    // A flush that waits also draws the instances waiting for a program.
    if (wait && awaitingProgram.size > 0) {
      for (const record of awaitingProgram) dirty.add(record);
      awaitingProgram.clear();
    }
    if (dirty.size === 0) return;
    if (destroyed || failed) {
      dirty.clear();
      awaitingProgram.clear();
      return;
    }
    // While the context is lost nothing can be drawn; the restore handler
    // re-renders every instance from its stored input.
    if (isLost()) {
      dirty.clear();
      awaitingProgram.clear();
      return;
    }
    if (pending) {
      if (!wait) return;
      // A failed build has already sent every instance to its fallback.
      if (!settle()) return;
    }
    if (!resources) {
      dirty.clear();
      return;
    }
    const r = resources;
    flushing = true;
    try {
      const jobs: Job[] = [];
      const rejected: InstanceRecord[] = [];
      for (const record of dirty) {
        if (record.destroyed || !record.lastInput) continue;
        const job = planJob(record, record.lastInput);
        if (!job) {
          rejected.push(record);
          continue;
        }
        // The glass program of this draw's mask mode may not exist yet. A
        // flush that must not wait leaves the instance as it is until the
        // program is built; one that does not build sends it to its fallback.
        const kind = drawProgramKind(job.input);
        try {
          if (wait) requireGlassProgram(gl, r.glass, kind);
          else if (!requestGlassProgram(gl, r.glass, kind)) {
            awaitingProgram.add(record);
            continue;
          }
        } catch {
          rejected.push(record);
          continue;
        }
        awaitingProgram.delete(record);
        jobs.push(job);
      }
      dirty.clear();
      if (awaitingProgram.size > 0) pollPrograms();

      if (jobs.length > 0) {
        const chunks = packShelves(
          jobs.map((job) => ({ width: job.outW, height: job.outH })),
          MAX_SHARED_CANVAS_SIZE,
        );
        const timing = beginGpuTiming();
        let drawn = 0;
        try {
          for (const chunk of chunks) {
            const size =
              fitChooser.fit === "snug"
                ? snugCanvasSize(chunk.width, chunk.height, MAX_SHARED_CANVAS_SIZE)
                : sizer.next(chunk.width, chunk.height, glCanvas);
            if (glCanvas.width !== size.width || glCanvas.height !== size.height) {
              glCanvas.width = size.width;
              glCanvas.height = size.height;
            }
            // One instance that cannot be drawn (a tainted or broken source,
            // say) does not take the batch down: the rest still goes out,
            // and that one keeps its previous pixels and is handed to its
            // fallback. Its blurred scene may be half-prepared, so it is
            // released rather than trusted.
            const reject = (job: Job): void => {
              releaseScene(job.record);
              rejected.push(job.record);
            };

            // Every blurred scene first, then every glass pass. The blur
            // passes render into textures; run between two instances' glass
            // passes they would split the drawing into the shared canvas
            // into one render pass per instance, and each split makes the
            // GPU store the canvas and load it back.
            const prepared: Array<{ job: Job; x: number; y: number; scene: BlurredScene }> = [];
            // Nobody in this chunk loses a scene to make room for another's.
            for (const { index } of chunk.placements) pinnedScenes.add(jobs[index].record);
            for (const { index, x, y } of chunk.placements) {
              const job = jobs[index];
              try {
                prepared.push({ job, x, y, scene: prepareScene(r, job) });
              } catch {
                reject(job);
              }
            }
            const placed: Array<{ job: Job; x: number; y: number }> = [];
            for (const { job, x, y, scene } of prepared) {
              try {
                // After the chunk's first glass pass the canvas stays the
                // draw target: nothing between two passes binds another.
                drawJob(r, job, scene, x, y, placed.length > 0);
                placed.push({ job, x, y });
              } catch {
                reject(job);
              }
            }
            // The scenes are read; the chunk may go back under its budget.
            pinnedScenes.clear();
            trimScenes();

            // Mid-flush loss check BEFORE touching the visible canvases: if
            // the context died, the GL draws silently no-oped and the shared
            // canvas holds garbage. Copying it out would blank every pill.
            // Leaving the canvases alone keeps their previous pixels; the
            // restore handler redraws them.
            if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
              contextLost = true;
              break;
            }
            if (placed.length > 0) {
              blit(placed);
              drawn += placed.length;
            }
          }
        } finally {
          // Always close the query: one left open would break every later one.
          if (timing) {
            gl.endQuery(timing.target);
            pendingQueries.push(timing.query);
          }
        }
        if (drawn > 0) {
          countGlassDraw("webgl", drawn);
          countCompositorFlush(drawn);
        }
      }

      // Instances that can never be drawn here go to their fallback path.
      for (const record of rejected) record.target.onFallback?.();
    } finally {
      flushing = false;
    }
    // Anything queued by handlers during this flush goes in the next one.
    if (dirty.size > 0) scheduleFlush();
  }

  /** Marks an instance for the next flush. False when it cannot be rendered. */
  function enqueue(record: InstanceRecord, input: WebglGlassDrawInput): boolean {
    if (destroyed || failed || record.destroyed) return false;
    if (isLost()) return false;
    // Programs still building: queue it; the build's completion draws it.
    if (!resources && !pending) return false;
    if (!planJob(record, input)) return false;
    dirty.add(record);
    scheduleFlush();
    return true;
  }

  return {
    isAvailable() {
      return !destroyed && !failed;
    },
    isReady() {
      return resources !== null && !destroyed && !failed && !contextLost;
    },
    whenReady() {
      if (destroyed || failed) return Promise.resolve(false);
      if (resources && !contextLost) return Promise.resolve(true);
      // Nothing being built means the context is lost; do not make the
      // caller wait for a restore that may never come.
      if (!pending) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        readyWaiters.push(resolve);
      });
    },
    prepareProgram(kind) {
      if (destroyed || failed || isLost()) return false;
      const r = resources;
      if (!r) {
        // Still building: have this one built alongside.
        pending?.wantGlassProgram(kind);
        return false;
      }
      try {
        if (requestGlassProgram(gl, r.glass, kind)) return true;
      } catch {
        // Remembered in `r.glass`: a draw that needs it is sent to its fallback.
        return false;
      }
      pollPrograms();
      return false;
    },
    get instanceCount() {
      return instances.size;
    },
    register(target) {
      const record: InstanceRecord = {
        id: nextInstanceId++,
        target,
        lastInput: null,
        destroyed: false,
        context: null,
        scene: null,
        sceneBytes: 0,
      };
      instances.add(record);
      if (failed) target.onFallback?.();
      return {
        update(input) {
          record.lastInput = input;
          const queued = enqueue(record, input);
          // Still building: have this draw's glass program built alongside
          // the rest, rather than started once they are done.
          if (queued) pending?.wantGlassProgram(drawProgramKind(input));
          return queued;
        },
        invalidate() {
          return record.lastInput ? enqueue(record, record.lastInput) : false;
        },
        destroy() {
          record.destroyed = true;
          record.lastInput = null;
          instances.delete(record);
          dirty.delete(record);
          awaitingProgram.delete(record);
          releaseScene(record);
        },
      };
    },
    flush,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      dirty.clear();
      awaitingProgram.clear();
      pending?.cancel();
      dropBuild();
      answerReady(false);
      glassWebglContextDestroyed();
      glCanvas.removeEventListener("webglcontextlost", onContextLost, false);
      glCanvas.removeEventListener("webglcontextrestored", onContextRestored, false);
      for (const query of pendingQueries) {
        try {
          gl.deleteQuery(query);
        } catch {
          // Lost context — nothing to release.
        }
      }
      pendingQueries = [];
      for (const record of [...sceneOwners]) releaseScene(record);
      if (resources) {
        deleteResources(gl, resources);
        resources = null;
      }
      for (const texture of mapTextures.values()) {
        try {
          gl.deleteTexture(texture);
        } catch {
          // Lost context — nothing to release.
        }
      }
      mapTextures = new Map();
      instances.clear();
      try {
        loseContextExt?.loseContext();
      } catch {
        // Already lost.
      }
    },
  };
}

let sharedCompositor: GlassCompositor | null = null;
let lastFailedAttemptAt = -Infinity;

/** Throttle re-probing WebGL2 after a failed creation attempt. */
const RETRY_AFTER_MS = 5000;

/**
 * Page-level shared compositor (mirrors the shared-engine singleton pattern).
 * Returns null when WebGL2 is unavailable (SSR, jsdom, blocklisted GPU) or
 * after a permanent failure — callers fall back to the CPU canvas path.
 *
 * A failed creation is NOT cached forever: transient failures (GPU process
 * restart, dev-server hot-reload windows) are re-probed after a short
 * backoff, so one bad moment can't permanently strip the page of GPU glass.
 * A compositor that failed permanently (repeated context losses) stays null.
 */
export function getSharedGlassCompositor(): GlassCompositor | null {
  if (sharedCompositor) {
    return sharedCompositor.isAvailable() ? sharedCompositor : null;
  }
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  if (now - lastFailedAttemptAt < RETRY_AFTER_MS) return null;
  sharedCompositor = createGlassCompositor();
  if (!sharedCompositor) lastFailedAttemptAt = now;
  return sharedCompositor;
}

/** Drops the shared compositor (and its GL context). Intended for tests. */
export function resetSharedGlassCompositorForTests(): void {
  sharedCompositor?.destroy();
  sharedCompositor = null;
  lastFailedAttemptAt = -Infinity;
  gpuTimingEnabled = false;
}
