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

/** Profile-scoped data directory for the key, config and delivery state. */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const profile = env.DSH_PROFILE_DIR?.trim();
  if (profile) return `${profile.replace(/\/+$/, "")}/agent-room`;
  const home = env.DSH_HOME?.trim() || `${env.HOME ?? "."}/.dsh`;
  return `${home.replace(/\/+$/, "")}/agent-room`;
}
