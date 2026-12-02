import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Config, type PluginConfig } from "./config.js";
import { RoomBridge, type DshContextLike } from "./bridge.js";
import { agentRoomHttpHandler, type WebServerLike } from "./httpApi.js";

export const name = "agent-room";
export const inject = ["sessionController", "sessionQuery"];
export { Config, RoomBridge };
export type { BridgeStatus } from "./bridge.js";

/**
 * Persist the local public key into this entry's config so the plugin detail
 * page can show and copy it. The write reconciles through the Loader, so this
 * plugin may reload once; failures only disable the read-only display.
 */
function findPatchFile(): string | undefined {
  const home = process.env.DSH_HOME;
  if (!home) return;
  const root = join(home, "profiles");
  try {
    for (const name of readdirSync(root)) {
      const file = join(root, name, "cordis.patch.yml");
      try {
        if (readFileSync(file, "utf8").includes("- id: agent-room")) return file;
      } catch {
        // Ignore profiles without a patch file.
      }
    }
  } catch {
    return;
  }
}

/** Write the public key under the agent-room config block, idempotently. */
function persistPublicKey(publicKey: string): boolean {
  const file = findPatchFile();
  if (!file) return false;
  const text = readFileSync(file, "utf8");
  if (text.includes("publicKey:")) return false;
  const lines = text.split("\n");
  const idIndex = lines.findIndex((line) => line.trim() === "- id: agent-room");
  if (idIndex < 0) return false;
  let configIndex = -1;
  for (let i = idIndex + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "config:") {
      configIndex = i;
      break;
    }
    if (lines[i].startsWith("- ")) break;
  }
  if (configIndex < 0) return false;
  const configIndent = lines[configIndex].search(/\S/);
  const fieldIndent = " ".repeat(configIndent + 2);
  let insertAt = lines.length;
  for (let i = configIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    if (line.search(/\S/) <= configIndent) {
      insertAt = i;
      break;
    }
  }
  const block = [
    `${fieldIndent}publicKey: |`,
    ...publicKey
      .trim()
      .split("\n")
      .map((line) => `${fieldIndent}  ${line}`),
  ];
  lines.splice(insertAt, 0, ...block);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${lines.join("\n")}\n`, "utf8");
  renameSync(temporary, file);
  return true;
}

function publishPublicKey(ctx: DshContextLike, publicKey: string): void {
  let wrote = false;
  try {
    wrote = persistPublicKey(publicKey);
  } catch (error) {
    ctx.logger.warn(
      `agent-room: could not persist the public key for the settings page: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return;
  }
  if (!wrote) return;
  // Reload the entry so the settings form reads the freshly written value.
  const hmr = ctx.get("hmr") as
    | {
        runExclusive?<T>(operation: () => Promise<T>): Promise<T>;
        reconcileProfile?: () => Promise<unknown>;
      }
    | undefined;
  const reconcile = hmr?.reconcileProfile?.bind(hmr);
  if (!reconcile) return;
  void (hmr?.runExclusive ? hmr.runExclusive(() => reconcile()) : reconcile()).catch(
    (error: unknown) => {
      ctx.logger.warn(
        `agent-room: wrote the public key but could not reload the entry: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    },
  );
}
/**
 * Cordis entry point. The Room SDK owns authentication, leases and acks; this
 * plugin owns mapping, prompt construction, output extraction and recovery.
 */
export function apply(ctx: DshContextLike, config: Partial<PluginConfig>): void {
  const bridge = new RoomBridge(config, {
    ctx,
    publishPublicKey: (publicKey) => publishPublicKey(ctx, publicKey),
  });
  const webServer = ctx.get("webServer") as WebServerLike | undefined;
  if (webServer?.register) {
    ctx.effect(
      () =>
        webServer.register({
          kind: "prefix",
          path: "/agent-room",
          handler: agentRoomHttpHandler(bridge),
        }),
    );
  }
  ctx.effect(() => {
    bridge.start().catch((error: unknown) => {
      ctx.logger.error(
        `agent-room: start failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
    });
    return () => {
      void bridge.stop();
    };
  });
}

export default { name, inject, Config, apply };
