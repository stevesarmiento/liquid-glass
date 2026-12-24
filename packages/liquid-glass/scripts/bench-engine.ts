/**
 * `bun run bench:engine` — TS-versus-WASM map generation under Bun
 * (JavaScriptCore, the engine Safari uses). `bun run bench:browser` runs the
 * same cases in Chrome (V8). Run after `bun run build:wasm`.
 */
import { runEngineBench } from "../src/browser/engine-bench";

try {
  const lines = await runEngineBench();
  console.log(`\nENGINE BENCH (JavaScriptCore, bun ${Bun.version}; median of 15)\n${lines.join("\n")}\n`);
} catch (error) {
  console.error("Engine bench failed — run `bun run build:wasm` first.", error);
  process.exit(1);
}
