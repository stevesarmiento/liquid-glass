import { it } from "vitest";

import { runEngineBench } from "./engine-bench";

/** TS-versus-WASM map generation in Chrome (V8). Reports; asserts only parity. */
it("engine throughput", async () => {
  const lines = await runEngineBench();
  const agent = navigator.userAgent;
  const browser = /Firefox\//.test(agent)
    ? "SpiderMonkey, Firefox"
    : /Chrome\//.test(agent)
      ? "V8, Chrome"
      : "JavaScriptCore, WebKit";
  console.log(`\nENGINE BENCH (${browser}; median of 15)\n${lines.join("\n")}\n`);
}, 120_000);
