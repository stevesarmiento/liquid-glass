import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    // Real-browser suites (`bun run test:browser`) need a GPU context.
    exclude: [...configDefaults.exclude, "src/**/*.browser.test.ts"],
  },
});
