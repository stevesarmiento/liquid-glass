import { defineConfig } from "vitest/config";

import { browserInstances } from "./vitest.browser.shared";

/** Real-browser benchmarks (`*.bench.browser.test.ts`); reports, does not assert. */
export default defineConfig({
  test: {
    include: ["src/**/*.bench.browser.test.ts"],
    globals: true,
    // One file at a time: files run side by side share the GPU and the
    // main thread, and every number comes out higher and noisier.
    fileParallelism: false,
    browser: {
      enabled: true,
      provider: "playwright",
      headless: true,
      screenshotFailures: false,
      instances: browserInstances(),
    },
  },
});
