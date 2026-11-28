import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    testTimeout: 30_000,
    // Never install projAI's Claude plugin into the real ~/.claude from a test hub; tests that cover it opt in.
    env: { PROJAI_AUTO_INTEGRATION: "0" },
  },
});
