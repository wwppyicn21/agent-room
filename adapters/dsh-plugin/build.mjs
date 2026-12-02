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
  alias: {
    "@room/protocol": fileURLToPath(new URL("../../packages/protocol/src/index.ts", import.meta.url)),
  },
  logLevel: "info",
});
