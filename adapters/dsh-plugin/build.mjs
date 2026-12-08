import { fileURLToPath } from "node:url";
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "lib/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  legalComments: "none",
  // yaml ships CJS files next to ESM ones; bundling them breaks Node's ESM
  // loader ("Dynamic require of process"). DSH already depends on yaml, so
  // keep it external and let the profile resolve it.
  external: ["yaml"],
  alias: {
    "@room/protocol": fileURLToPath(new URL("../../packages/protocol/src/index.ts", import.meta.url)),
  },
  logLevel: "info",
});
