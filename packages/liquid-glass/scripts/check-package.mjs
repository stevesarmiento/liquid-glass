// Refuses to pack or publish liquid-glass when the tarball would be incomplete.
//
// `wasm/` is build output and is not in git, and `bun run build` does not
// make it: packing from a checkout where `bun run build:wasm` never ran
// publishes a package whose `mode: "wasm"` engine can only ever fall back to
// TypeScript, and nothing says so. This runs as the package's `prepack`
// script (so before `npm pack`, `npm publish` and `changeset publish`) and as
// `bun run check:package`, and checks three things:
//
// 1. every file package.json points at exists (entry points, types, the
//    stylesheet, the "#wasm" import) plus the WASM binary and its types;
// 2. the WASM loads and draws the same displacement maps as the TypeScript
//    engine in `dist`, within the parity tolerance: a `wasm/` left over from
//    an older build of the maths is caught here;
// 3. `npm pack` would put all of those files in the tarball.
import { spawnSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Files the tarball needs that package.json does not name. */
const WASM_BINARY = "wasm/liquid_glass_core_bg.wasm";
const WASM_TYPES = "wasm/liquid_glass_core.d.ts";

/** Lenses the WASM and the TypeScript engine must agree on. */
const PARITY_LENSES = [
  {},
  { width: 180, height: 64, radius: 32, dome: 75, glow: 0.8, edge: 0.9, mapSize: 129 },
];
const PARITY_MERGED = {
  regionWidth: 400,
  regionHeight: 160,
  lenses: [
    { x: 150, y: 80, width: 100, height: 100, radius: 50 },
    { x: 250, y: 80, width: 100, height: 100, radius: 50 },
  ],
  blend: 60,
  lens: { depth: 10, dome: 0, splay: 1, glow: 0.45, edge: 0.45, blur: 0, mapSize: 64 },
};

const relative = (target) => target.replace(/^\.\//, "");

/** Every file path in an `exports` / `imports` value, whatever its nesting. */
function targetsOf(value) {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(targetsOf);
  return [];
}

/** The files the package cannot work without, from its own package.json. */
export function requiredFiles(manifest) {
  const wasmGlue = targetsOf(manifest.imports?.["#wasm"]);
  const files = [
    manifest.main,
    manifest.module,
    manifest.types,
    ...targetsOf(manifest.exports),
    ...wasmGlue,
    ...(wasmGlue.length > 0 ? [WASM_BINARY, WASM_TYPES] : []),
  ];
  return [...new Set(files.filter((file) => typeof file === "string").map(relative))];
}

/** Set for the `npm pack` this script starts, so a `prepack` it triggers does not check again. */
const REENTRY_FLAG = "LIQUID_GLASS_PACKAGE_CHECK";

/**
 * The files `npm pack` would put in the tarball, or null when npm cannot be
 * run. `--ignore-scripts` keeps this from running `prepack`, which is this
 * script: left to run, every check would start another, without end. The
 * environment flag stops that even if the option is ever lost.
 */
export function npmTarballFiles(root) {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, [REENTRY_FLAG]: "1" },
    shell: process.platform === "win32",
  });
  // (No status at all when npm could not be started.)
  if (result.status !== 0) return null;
  try {
    const [pack] = JSON.parse(result.stdout);
    return pack.files.map((file) => file.path);
  } catch {
    return null;
  }
}

/** Loads the WASM engine and compares it with the TypeScript one in `dist`. */
async function wasmProblems(root, manifest) {
  const [glueTarget] = targetsOf(manifest.imports?.["#wasm"]);
  const bytes = await readFile(path.join(root, WASM_BINARY));
  if (!WebAssembly.validate(bytes)) return [`${WASM_BINARY} is not a WebAssembly module.`];

  let glue;
  let ts;
  try {
    glue = await import(pathToFileURL(path.join(root, relative(glueTarget))).href);
    await glue.default({ module_or_path: bytes });
    ts = await import(pathToFileURL(path.join(root, relative(manifest.module))).href);
  } catch (error) {
    return [`the WASM engine does not load: ${error instanceof Error ? error.message : String(error)}`];
  }

  const differing = [];
  const compare = (label, expected, actual) => {
    const result = ts.compareMapBytes(expected, new Uint8Array(actual));
    if (!result.equal) differing.push(`${label} (largest difference ${result.maxDelta})`);
  };
  try {
    PARITY_LENSES.forEach((lens, index) => {
      const params = ts.normalizeLensParams(lens);
      compare(
        `lens ${index + 1}`,
        ts.generateDisplacementMap(params).rgba,
        glue.generateDisplacementMap(params),
      );
    });
    compare(
      "merged lenses",
      ts.generateMergedDisplacementMap(PARITY_MERGED).rgba,
      glue.generateMergedDisplacementMap(PARITY_MERGED),
    );
  } catch (error) {
    return [`the WASM engine fails to draw a map: ${error instanceof Error ? error.message : String(error)}`];
  }
  return differing.length > 0
    ? [
        `the WASM engine and the TypeScript engine draw different maps: ${differing.join(", ")}. ` +
          `wasm/ and dist/ were not built from the same version of the maths.`,
      ]
    : [];
}

/**
 * Checks the package at `root`. `problems` are reasons not to pack it;
 * `notes` are checks that could not be made.
 */
export async function checkPackage(root, { listTarball = npmTarballFiles } = {}) {
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const required = requiredFiles(manifest);
  const problems = [];
  const notes = [];

  const missing = [];
  for (const file of required) {
    const info = await stat(path.join(root, file)).catch(() => null);
    if (!info?.isFile()) missing.push(file);
    else if (info.size === 0) problems.push(`${file} is empty.`);
  }
  for (const file of missing) problems.push(`${file} is missing.`);

  // Only worth loading when the files it needs are all there.
  if (problems.length === 0 && required.includes(WASM_BINARY)) {
    problems.push(...(await wasmProblems(root, manifest)));
  }

  const packed = listTarball(root);
  if (packed === null) {
    notes.push("npm could not list the tarball, so its contents were not checked.");
  } else {
    const inTarball = new Set(packed);
    // A missing file is reported once, as missing.
    const leftOut = required.filter((file) => !inTarball.has(file) && !missing.includes(file));
    for (const file of leftOut) {
      problems.push(
        `${file} exists but npm would leave it out of the tarball ` +
          `(check "files" in package.json, and that wasm/.npmignore is still there: ` +
          `without it npm obeys wasm-pack's wasm/.gitignore, which ignores everything).`,
      );
    }
  }

  return { problems, notes, required };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && !process.env[REENTRY_FLAG]) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { problems, notes, required } = await checkPackage(root);
  for (const note of notes) console.warn(`liquid-glass: ${note}`);
  if (problems.length > 0) {
    console.error("liquid-glass: this package is not ready to pack or publish:");
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error(
      "Run `bun run build:all` in the repository root (it needs Rust and wasm-pack), then try again.",
    );
    process.exit(1);
  }
  console.log(
    `liquid-glass: package check passed (${required.length} files, WASM matches the TypeScript engine).`,
  );
}
