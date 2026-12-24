import { defineConfig } from "vitest/config";

import { browserInstances } from "./vitest.browser.shared";

/**
 * Real-browser suite: runs `*.browser.test.ts` in a headless browser so the
 * WebGL2 paths are exercised against a real GPU context (jsdom has none).
 * Uses the system Chrome by default, so no browser download; set
 * `LG_BROWSER=webkit`, `firefox` or `all` for the others.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.browser.test.ts"],
    exclude: ["src/**/*.bench.browser.test.ts"],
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
