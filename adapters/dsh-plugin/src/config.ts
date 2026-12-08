import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import z from "@deepseek-ai/schemastery";

/**
 * DSH-side bootstrap configuration. Runtime settings (Room URL, mappings,
 * policy, limits, Access token) live in the plugin's own `<dataDir>/config.yml`
 * and are edited from the plugin's settings page; DSH configuration files only
 * carry these two bootstrap values.
 */
export const Config = z.object({
  enabled: z.boolean().default(true),
  /** Durable state directory. Empty uses the profile data dir. */
  dataDir: z.string().default(""),
});

export type BootstrapConfig = {
  enabled: boolean;
  dataDir: string;
};

/**
 * Directory of the DSH profile that owns this plugin installation. The Host
 * does not always export `DSH_PROFILE_DIR` to plugins, so derive it from the
 * package location: `<profile>/node_modules/@room/dsh-plugin/lib/index.js`.
 */
function installedProfileDir(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    if (basename(resolve(here, "../..")) !== "@room") return null;
    return resolve(here, "../../../..");
  } catch {
    return null;
  }
}

/**
 * The plugin always uses `<profile>/agent-room`. The profile is
 * `DSH_PROFILE_DIR`, or the installation location when the Host does not
 * export it; there is no other fallback — a missing directory is created at
 * startup, never looked up elsewhere.
 */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const profile = env.DSH_PROFILE_DIR?.trim() || installedProfileDir();
  if (!profile) throw new Error("cannot locate the DSH profile directory (set DSH_PROFILE_DIR)");
  return `${profile.replace(/\/+$/, "")}/agent-room`;
}

export function assertMappings(
  groups: { groupId: string; sessionId: string; label?: string }[],
): void {
  const groupsSeen = new Set<string>();
  const sessionsSeen = new Set<string>();
  for (const group of groups) {
    if (!group.groupId.trim() || !group.sessionId.trim()) {
      throw new Error("each mapping needs a non-empty groupId and sessionId");
    }
    if (groupsSeen.has(group.groupId)) {
      throw new Error(`duplicate group mapping: ${group.groupId}`);
    }
    if (sessionsSeen.has(group.sessionId)) {
      throw new Error(`session ${group.sessionId} is mapped to more than one group`);
    }
    groupsSeen.add(group.groupId);
    sessionsSeen.add(group.sessionId);
  }
}
