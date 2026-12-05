import { defineConfig } from "vitest/config";

// Unit tests only. The e2e/ Playwright specs are functional tests with
// their own server lifecycle (`npx playwright test`); vitest's default
// glob would swallow them and fail — scope to src/, where the pure
// modules and their tests live.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
