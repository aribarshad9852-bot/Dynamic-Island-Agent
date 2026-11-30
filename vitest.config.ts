import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "happy-dom",
    include: [
      "packages/*/src/**/*.test.ts",
      "apps/daemon/src/**/*.test.ts",
      "apps/island/src/**/*.test.tsx",
      "apps/island/tests/**/*.test.tsx",
    ],
    environmentOptions: {
      happyDom: {
        settings: { devices: { desktop: { width: 1280, height: 800 } } },
      },
    },
    // Rust/iOS/Android code is out of vitest scope; gen folders must not leak.
    exclude: ["**/node_modules/**", "**/dist/**", "**/src-tauri/**"],
  },
});
