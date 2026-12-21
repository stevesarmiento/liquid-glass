import { it } from "vitest";

import { runEngineBench } from "./engine-bench";

/** TS-versus-WASM map generation in Chrome (V8). Reports; asserts only parity. */
it("engine throughput", async () => {
  const lines = await runEngineBench();
  console.log(`\nENGINE BENCH (V8, Chrome; median of 15)\n${lines.join("\n")}\n`);
}, 120_000);
