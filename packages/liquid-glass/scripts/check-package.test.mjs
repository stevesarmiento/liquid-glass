// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkPackage, npmTarballFiles, requiredFiles } from "./check-package.mjs";

const packageRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/**
 * Where the fixture packages are made. Under node_modules because the check
 * imports the fixture's modules, and the test runner only leaves an import
 * to Node when the file is outside the project's own sources.
 */
const fixtures = path.join(packageRoot, "node_modules", ".cache", "check-package");

const MANIFEST = {
  name: "fixture",
  version: "0.0.0",
  type: "module",
  main: "./dist/index.cjs",
  module: "./dist/index.js",
  types: "./dist/index.d.ts",
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js", require: "./dist/index.cjs" },
    "./react": {
      types: "./dist/react/index.d.ts",
      import: "./dist/react/index.js",
      require: "./dist/react/index.cjs",
    },
    "./styles.css": "./dist/react/index.css",
  },
  imports: { "#wasm": "./wasm/liquid_glass_core.js" },
  files: ["dist", "wasm"],
};

const REQUIRED = [
  "dist/index.cjs",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/react/index.d.ts",
  "dist/react/index.js",
  "dist/react/index.cjs",
  "dist/react/index.css",
  "wasm/liquid_glass_core.js",
  "wasm/liquid_glass_core_bg.wasm",
  "wasm/liquid_glass_core.d.ts",
];

/** The smallest valid WebAssembly module: the magic number and the version. */
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

/** A stand-in for the TypeScript engine in `dist`: every map byte is `fill`. */
const TS_ENGINE = `
const map = (fill) => ({ rgba: new Uint8ClampedArray(16).fill(fill) });
export const normalizeLensParams = (lens) => ({ mapSize: 2, ...lens });
export const generateDisplacementMap = () => map(100);
export const generateMergedDisplacementMap = () => map(50);
export function compareMapBytes(expected, actual) {
  let maxDelta = expected.length === actual.length ? 0 : Infinity;
  for (let i = 0; i < expected.length; i += 1) maxDelta = Math.max(maxDelta, Math.abs(expected[i] - actual[i]));
  return { equal: maxDelta <= 1, maxDelta };
}
`;

/** A stand-in for the wasm-pack glue. `single` / `merged` are the byte it fills its maps with. */
const glue = ({ single = 100, merged = 50, init = "", draw = "" } = {}) => `
let ready = false;
export default async function init(input) {
  ${init}
  if (!(input.module_or_path instanceof Uint8Array)) throw new Error("no bytes");
  ready = true;
}
const map = (fill) => {
  if (!ready) throw new Error("not initialised");
  ${draw}
  return new Uint8Array(16).fill(fill);
};
export const generateDisplacementMap = (params) => {
  if (params.mapSize === undefined) throw new Error("lens was not normalised");
  return map(${single});
};
export const generateMergedDisplacementMap = (input) => {
  if (input.lenses.length !== 2) throw new Error("merged input was not passed through");
  return map(${merged});
};
`;

describe("requiredFiles", () => {
  it("lists the entry points, types, stylesheet and WASM files, once each", () => {
    expect(requiredFiles(MANIFEST).sort()).toEqual([...REQUIRED].sort());
  });

  it("asks for no WASM files from a package without a #wasm import", () => {
    const { imports: _imports, ...withoutWasm } = MANIFEST;
    expect(requiredFiles(withoutWasm).some((file) => file.startsWith("wasm/"))).toBe(false);
    expect(requiredFiles({ main: "./a.js" })).toEqual(["a.js"]);
    expect(requiredFiles({ main: "./a.cjs", module: "./a.js", types: "./a.d.ts" })).toEqual([
      "a.cjs",
      "a.js",
      "a.d.ts",
    ]);
  });

  it("is what the real package.json needs", async () => {
    const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
    expect(requiredFiles(manifest).sort()).toEqual([...REQUIRED].sort());
    // The check is no use unless packing runs it.
    expect(manifest.scripts.prepack).toBe("node scripts/check-package.mjs");
    expect(manifest.files).toEqual(expect.arrayContaining(["dist", "wasm"]));
  });
});

describe("checkPackage", () => {
  let root;

  const write = async (file, content) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  };
  /** Everything in the tarball, unless a test says otherwise. */
  const everythingPacked = () => REQUIRED;
  const check = (listTarball = everythingPacked) => checkPackage(root, { listTarball });

  beforeEach(async () => {
    await mkdir(fixtures, { recursive: true });
    root = await mkdtemp(path.join(fixtures, "package-"));
    await write("package.json", JSON.stringify(MANIFEST));
    for (const file of REQUIRED) await write(file, "export {};\n");
    await write("dist/index.js", TS_ENGINE);
    await write("wasm/liquid_glass_core.js", glue());
    await write("wasm/liquid_glass_core_bg.wasm", EMPTY_WASM);
    await write("wasm/package.json", JSON.stringify({ type: "module" }));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("passes a complete package", async () => {
    expect(await check()).toEqual({ problems: [], notes: [], required: requiredFiles(MANIFEST) });
  });

  it.each(REQUIRED)("fails when %s is missing, and names it", async (file) => {
    await rm(path.join(root, file));
    const { problems } = await check();
    expect(problems).toEqual([`${file} is missing.`]);
  });

  it("names every missing file of a checkout where the WASM was never built", async () => {
    await rm(path.join(root, "wasm"), { recursive: true });
    const { problems } = await check((dir) => npmTarballFiles(dir));
    expect(problems).toEqual([
      "wasm/liquid_glass_core.js is missing.",
      "wasm/liquid_glass_core_bg.wasm is missing.",
      "wasm/liquid_glass_core.d.ts is missing.",
    ]);
  });

  it("fails on an empty file", async () => {
    await write("dist/react/index.css", "");
    expect((await check()).problems).toEqual(["dist/react/index.css is empty."]);
  });

  it("does not take a directory for a file", async () => {
    await rm(path.join(root, "dist/index.d.ts"));
    await mkdir(path.join(root, "dist/index.d.ts"));
    expect((await check()).problems).toEqual(["dist/index.d.ts is missing."]);
  });

  it("fails when the binary is not WebAssembly", async () => {
    await write("wasm/liquid_glass_core_bg.wasm", "not wasm");
    expect((await check()).problems).toEqual(["wasm/liquid_glass_core_bg.wasm is not a WebAssembly module."]);
  });

  it("fails when the WASM engine does not start", async () => {
    await write("wasm/liquid_glass_core.js", glue({ init: 'throw new Error("unreachable");' }));
    expect((await check()).problems).toEqual(["the WASM engine does not load: unreachable"]);
  });

  it("fails when the WASM engine cannot draw", async () => {
    await write("wasm/liquid_glass_core.js", glue({ draw: 'throw new Error("out of bounds");' }));
    expect((await check()).problems).toEqual(["the WASM engine fails to draw a map: out of bounds"]);
  });

  it("allows the WASM maps to differ from the TypeScript ones by one level", async () => {
    await write("wasm/liquid_glass_core.js", glue({ single: 101, merged: 49 }));
    expect((await check()).problems).toEqual([]);
  });

  it("fails when a single-lens map differs by more: the WASM is from another build of the maths", async () => {
    await write("wasm/liquid_glass_core.js", glue({ single: 103 }));
    const { problems } = await check();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      "draw different maps: lens 1 (largest difference 3), lens 2 (largest difference 3).",
    );
    expect(problems[0]).toContain("wasm/ and dist/ were not built from the same version of the maths.");
  });

  it("fails when only the merged map differs", async () => {
    await write("wasm/liquid_glass_core.js", glue({ merged: 60 }));
    const { problems } = await check();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("draw different maps: merged lenses (largest difference 10).");
  });

  it("asks nothing about WASM of a package that has none", async () => {
    const { imports: _imports, ...withoutWasm } = MANIFEST;
    await write("package.json", JSON.stringify(withoutWasm));
    await rm(path.join(root, "wasm"), { recursive: true });
    expect((await check(() => REQUIRED.filter((file) => !file.startsWith("wasm/")))).problems).toEqual([]);
  });

  it("does not load the WASM of a package with other problems", async () => {
    await write("wasm/liquid_glass_core.js", glue({ init: 'throw new Error("should not run");' }));
    await rm(path.join(root, "dist/index.cjs"));
    expect((await check()).problems).toEqual(["dist/index.cjs is missing."]);
  });

  it("fails when npm would leave a file out of the tarball", async () => {
    const { problems } = await check(() => REQUIRED.filter((file) => !file.startsWith("wasm/")));
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(
      /^wasm\/liquid_glass_core\.js exists but npm would leave it out of the tarball/,
    );
    expect(problems[0]).toContain("wasm/.npmignore");
  });

  it("is told which package to list", async () => {
    const asked = [];
    await check((dir) => {
      asked.push(dir);
      return REQUIRED;
    });
    expect(asked).toEqual([root]);
  });

  it("notes, without failing, that the tarball could not be listed", async () => {
    expect(await check(() => null)).toMatchObject({
      problems: [],
      notes: ["npm could not list the tarball, so its contents were not checked."],
    });
  });

  describe("with the real npm", () => {
    it("lists what npm pack would ship", async () => {
      const files = npmTarballFiles(root);
      expect(files).toEqual(expect.arrayContaining(REQUIRED));
      expect((await check((dir) => npmTarballFiles(dir))).problems).toEqual([]);
    });

    it("sees that wasm-pack's .gitignore empties wasm/ once wasm/.npmignore is gone", async () => {
      await write("wasm/.gitignore", "*");
      const { problems } = await check((dir) => npmTarballFiles(dir));
      expect(problems.map((problem) => problem.split(" ")[0]).sort()).toEqual([
        "wasm/liquid_glass_core.d.ts",
        "wasm/liquid_glass_core.js",
        "wasm/liquid_glass_core_bg.wasm",
      ]);

      await write("wasm/.npmignore", "# keep the build output in the tarball\n");
      expect((await check((dir) => npmTarballFiles(dir))).problems).toEqual([]);
    });

    it("sees a file dropped from package.json's files", async () => {
      await write("package.json", JSON.stringify({ ...MANIFEST, files: ["dist"] }));
      const { problems } = await check((dir) => npmTarballFiles(dir));
      expect(problems).toHaveLength(3);
      expect(problems.every((problem) => problem.startsWith("wasm/"))).toBe(true);
    });

    it("does not run the package's own scripts while listing it", async () => {
      const prepack = "node -e \"require('node:fs').writeFileSync('prepack-ran', '')\"";
      await write("package.json", JSON.stringify({ ...MANIFEST, scripts: { prepack } }));
      expect(npmTarballFiles(root)).toEqual(expect.arrayContaining(REQUIRED));
      expect(existsSync(path.join(root, "prepack-ran"))).toBe(false);
    });

    it("returns null when npm cannot list the package", async () => {
      // npm fails on a manifest it cannot read...
      await write("package.json", "{ not json");
      expect(npmTarballFiles(root)).toBeNull();
      // ...and cannot be started in a folder that is not there.
      expect(npmTarballFiles(path.join(root, "nowhere"))).toBeNull();
    });
  });
});

describe.skipIf(process.platform === "win32")("how npm is started", () => {
  let bin;
  const pathBefore = process.env.PATH;

  beforeEach(async () => {
    // A stand-in `npm` that records how it was called.
    await mkdir(fixtures, { recursive: true });
    bin = await mkdtemp(path.join(fixtures, "bin-"));
    const script = [
      "#!/bin/sh",
      `printf '%s\\n' "$PWD" "$*" "$LIQUID_GLASS_PACKAGE_CHECK" > "${bin}/call"`,
      `echo '[{"files":[{"path":"a.js"},{"path":"wasm/b.wasm"}]}]'`,
    ].join("\n");
    await writeFile(path.join(bin, "npm"), script, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${pathBefore}`;
  });

  afterEach(async () => {
    process.env.PATH = pathBefore;
    await rm(bin, { recursive: true, force: true });
  });

  it("in the package's folder, as a dry run without scripts, flagged as the check's own", async () => {
    expect(npmTarballFiles(bin)).toEqual(["a.js", "wasm/b.wasm"]);
    const [cwd, args, flag] = (await readFile(path.join(bin, "call"), "utf8")).split("\n");
    expect(cwd).toBe(bin);
    expect(args).toBe("pack --dry-run --json --ignore-scripts");
    expect(flag).toBe("1");
    // The flag is for the child alone.
    expect(process.env.LIQUID_GLASS_PACKAGE_CHECK).toBeUndefined();
  });

  it("returns null when npm fails, whatever it printed", async () => {
    const script = `#!/bin/sh\necho '[{"files":[{"path":"a.js"}]}]'\nexit 1\n`;
    await writeFile(path.join(bin, "npm"), script, { mode: 0o755 });
    expect(npmTarballFiles(bin)).toBeNull();
  });

  it("returns null when npm prints something that is not a listing", async () => {
    await writeFile(path.join(bin, "npm"), "#!/bin/sh\necho 'npm notice'\n", { mode: 0o755 });
    expect(npmTarballFiles(bin)).toBeNull();
  });
});

describe("run as a script", () => {
  const script = path.join(packageRoot, "scripts", "check-package.mjs");
  let root;

  /** A copy of the script inside a package that has nothing built. */
  beforeEach(async () => {
    await mkdir(fixtures, { recursive: true });
    root = await mkdtemp(path.join(fixtures, "cli-"));
    await mkdir(path.join(root, "scripts"));
    await writeFile(path.join(root, "scripts", "check-package.mjs"), await readFile(script));
    await writeFile(path.join(root, "package.json"), JSON.stringify(MANIFEST));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const run = (env = {}) =>
    spawnSync(process.execPath, [path.join(root, "scripts", "check-package.mjs")], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });

  it("fails with every problem and how to fix it", () => {
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    const lines = result.stderr.trimEnd().split("\n");
    expect(lines[0]).toBe("liquid-glass: this package is not ready to pack or publish:");
    expect(lines.slice(1, -1)).toEqual(REQUIRED.map((file) => `  - ${file} is missing.`));
    expect(lines.at(-1)).toBe(
      "Run `bun run build:all` in the repository root (it needs Rust and wasm-pack), then try again.",
    );
  });

  it("checks the package it sits in, wherever it is run from", () => {
    const result = spawnSync(process.execPath, [path.join(root, "scripts", "check-package.mjs")], {
      cwd: packageRoot,
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dist/index.js is missing.");
  });

  it("does nothing inside a pack the check itself started", () => {
    const result = run({ LIQUID_GLASS_PACKAGE_CHECK: "1" });
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  it("is not run by importing it", () => {
    const code = "import('./scripts/check-package.mjs').then(() => console.log('imported'))";
    const result = spawnSync(process.execPath, ["-e", code], { cwd: root, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("imported\n");
    expect(result.status).toBe(0);
  });
});

// The real package, when it has been built with its WASM (`bun run build:all`).
const realBuilt =
  existsSync(path.join(packageRoot, "dist/index.js")) &&
  existsSync(path.join(packageRoot, "wasm/liquid_glass_core_bg.wasm"));

describe.skipIf(!realBuilt)("the built package", () => {
  it("passes its own check, tarball included", async () => {
    const { problems, notes } = await checkPackage(packageRoot);
    expect(problems).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("and says so when run as the script", () => {
    const result = spawnSync(process.execPath, [path.join(packageRoot, "scripts", "check-package.mjs")], {
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(
      /^liquid-glass: package check passed \(10 files, WASM matches the TypeScript engine\)\.\n$/,
    );
    expect(result.status).toBe(0);
  });
});
