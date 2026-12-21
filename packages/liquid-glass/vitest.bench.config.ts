import { defineConfig } from "vitest/config";

import { browserInstances } from "./vitest.browser.shared";

/** Real-browser benchmarks (`*.bench.browser.test.ts`); reports, does not assert. */
export default defineConfig({
  test: {
    include: ["src/**/*.bench.browser.test.ts"],
    globals: true,
    browser: {
      enabled: true,
      provider: "playwright",
      headless: true,
      screenshotFailures: false,
      instances: browserInstances(),
    },
  },
});
