import { defineConfig } from "vitest/config";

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
      instances: [{ browser: "chromium", launch: { channel: "chrome" } }],
    },
  },
});
