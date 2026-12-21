import { defineConfig } from "vitest/config";

/**
 * Real-browser suite: runs `*.browser.test.ts` in headless Chrome so the
 * WebGL2 paths are exercised against a real GPU context (jsdom has none).
 * Uses the system Chrome (`channel: "chrome"`), so no browser download.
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
      instances: [{ browser: "chromium", launch: { channel: "chrome" } }],
    },
  },
});
