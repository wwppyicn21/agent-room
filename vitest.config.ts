import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const resolveWorkspace = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Windows filesystem and SQLite writes are slower; heavily seeded tests can
// exceed the 20s Linux budget when the suite runs in parallel.
const isWindows = process.platform === "win32";

export default defineConfig({
  test: {
    include: [
      "packages/**/test/**/*.test.ts",
      "apps/**/test/**/*.test.ts",
      "adapters/**/test/**/*.test.ts",
    ],
    environment: "node",
    testTimeout: isWindows ? 60_000 : 20_000,
    hookTimeout: isWindows ? 60_000 : 20_000,
  },
  resolve: {
    alias: {
      "@room/config": resolveWorkspace("./packages/config/src/index.ts"),
      "@room/database": resolveWorkspace("./packages/database/src/index.ts"),
      "@room/protocol": resolveWorkspace("./packages/protocol/src/index.ts"),
    },
  },
});
