import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";

/**
 * The plugin keeps its runtime settings next to its data (deliveries.json,
 * agent-key.pem, token.json) in `<dataDir>/config.yml`. This file is owned by
 * the plugin: the settings page writes it, and the bridge reloads it when the
 * file changes. DSH configuration files only bootstrap `enabled`/`dataDir`.
 */
export const CONFIG_FILE = "config.yml";

/** Options accepted in config.yml. */
export const CONFIG_FILE_FIELDS = [
  "roomBaseUrl",
  "roomBaseUrls",
  "agentKeyPath",
  "defaultWorkspace",
  "defaultWorkspaceId",
  "sessionCreationPolicy",
  "autoMapNewGroups",
  "groups",
  "maxReplyChars",
  "turnTimeoutMs",
  "replyPrefix",
  "deliveryRetentionDays",
] as const;

const FILE_FIELDS = new Set<string>(CONFIG_FILE_FIELDS);

export interface GroupSettings {
  groupId: string;
  sessionId: string;
  label: string;
}

export interface PluginSettings {
  roomBaseUrl: string;
  /** Choices offered by the settings-page Room URL dropdown (config.yml). */
  roomBaseUrls: string[];
  agentKeyPath: string;
  defaultWorkspace: string;
  defaultWorkspaceId: string;
  sessionCreationPolicy: "never" | "explicit";
  autoMapNewGroups: boolean;
  groups: GroupSettings[];
  maxReplyChars: number;
  turnTimeoutMs: number;
  replyPrefix: string;
  deliveryRetentionDays: number;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  roomBaseUrl: "http://127.0.0.1:8787",
  roomBaseUrls: ["https://room.wwppyicn21.date", "http://127.0.0.1:8787"],
  agentKeyPath: "",
  defaultWorkspace: "",
  defaultWorkspaceId: "",
  sessionCreationPolicy: "never",
  autoMapNewGroups: false,
  groups: [],
  maxReplyChars: 8_000,
  turnTimeoutMs: 900_000,
  replyPrefix: "",
  deliveryRetentionDays: 30,
};

const HEADER = `# AgentRoom DSH plugin configuration.
# Managed by the plugin: change these values from the plugin's settings page
# (Plugins -> Agent Room). Manual edits are re-read within ~1s, but the settings
# page is the supported way to edit them.
# Cloudflare Access credentials do NOT belong here: they live in token.json in
# this same directory, with the keys CF-Access-Client-Id and CF-Access-Client-Secret.
`;

export class ConfigFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigFileError";
  }
}

export function configFilePath(dataDir: string): string {
  return `${dataDir.replace(/\/+$/, "")}/${CONFIG_FILE}`;
}

/** Creates config.yml if it is absent, seeded from the bootstrap values. */
export function ensureOwnConfig(path: string, seed: Partial<PluginSettings>): boolean {
  if (existsSync(path)) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeOwnConfig(path, mergeSettings(DEFAULT_SETTINGS, seed));
  return true;
}

export function writeOwnConfig(path: string, settings: PluginSettings): void {
  const doc: Record<string, unknown> = {};
  for (const key of CONFIG_FILE_FIELDS) doc[key] = settings[key];
  writeFileSync(path, HEADER + stringify(doc, { lineWidth: 0 }), {
    encoding: "utf8",
    mode: 0o600,
  });
  if (process.platform !== "win32") chmodSync(path, 0o600);
}

/**
 * Parses config.yml. Missing options fall back to `base`; unknown options are
 * rejected so typos are visible instead of silently ignored.
 */
export function parseOwnConfig(text: string, path: string): PluginSettings {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    throw new ConfigFileError(
      `${path} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (raw === null || raw === undefined) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigFileError(`${path} must contain a YAML mapping`);
  }
  return applyDoc(raw as Record<string, unknown>, DEFAULT_SETTINGS, path);
}

/** Merges a settings patch (from the settings page) over the current values. */
export function mergeSettings(base: PluginSettings, patch: unknown): PluginSettings {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    throw new ConfigFileError("settings must be a mapping");
  }
  return applyDoc(patch as Record<string, unknown>, base, "settings");
}

function applyDoc(
  doc: Record<string, unknown>,
  base: PluginSettings,
  path: string,
): PluginSettings {
  const unknown = Object.keys(doc).filter((key) => !FILE_FIELDS.has(key));
  if (unknown.length > 0) {
    throw new ConfigFileError(`${path}: unknown option(s): ${unknown.join(", ")}`);
  }
  const str = (key: string, fallback: string): string => {
    const value = doc[key];
    if (value === undefined) return fallback;
    if (typeof value !== "string") throw new ConfigFileError(`${path}: ${key} must be a string`);
    return value;
  };
  const int = (key: string, fallback: number, min: number, max: number): number => {
    const value = doc[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new ConfigFileError(`${path}: ${key} must be an integer`);
    }
    if (value < min || value > max) {
      throw new ConfigFileError(`${path}: ${key} must be between ${min} and ${max}`);
    }
    return value;
  };
  const bool = (key: string, fallback: boolean): boolean => {
    const value = doc[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") {
      throw new ConfigFileError(`${path}: ${key} must be true or false`);
    }
    return value;
  };

  let groups = base.groups;
  if (doc.groups !== undefined) {
    if (!Array.isArray(doc.groups)) throw new ConfigFileError(`${path}: groups must be a list`);
    groups = doc.groups.map((entry, index) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new ConfigFileError(`${path}: groups[${index}] must be a mapping`);
      }
      const group = entry as Record<string, unknown>;
      const extra = Object.keys(group).filter(
        (key) => key !== "groupId" && key !== "sessionId" && key !== "label",
      );
      if (extra.length > 0) {
        throw new ConfigFileError(
          `${path}: groups[${index}] has unknown key(s): ${extra.join(", ")}`,
        );
      }
      if (typeof group.groupId !== "string" || typeof group.sessionId !== "string") {
        throw new ConfigFileError(`${path}: groups[${index}] needs string groupId and sessionId`);
      }
      if (group.label !== undefined && typeof group.label !== "string") {
        throw new ConfigFileError(`${path}: groups[${index}].label must be a string`);
      }
      return {
        groupId: group.groupId,
        sessionId: group.sessionId,
        label: (group.label as string | undefined) ?? "",
      };
    });
  }

  let roomBaseUrls = base.roomBaseUrls;
  if (doc.roomBaseUrls !== undefined) {
    if (!Array.isArray(doc.roomBaseUrls)) {
      throw new ConfigFileError(`${path}: roomBaseUrls must be a list`);
    }
    if (doc.roomBaseUrls.length > 50) {
      throw new ConfigFileError(`${path}: roomBaseUrls must contain at most 50 addresses`);
    }
    roomBaseUrls = doc.roomBaseUrls.map((entry, index) => {
      if (typeof entry !== "string" || !entry.trim()) {
        throw new ConfigFileError(`${path}: roomBaseUrls[${index}] must be a non-empty string`);
      }
      return entry.trim();
    });
    if (new Set(roomBaseUrls).size !== roomBaseUrls.length) {
      throw new ConfigFileError(`${path}: roomBaseUrls must not contain duplicates`);
    }
  }

  const policy = str("sessionCreationPolicy", base.sessionCreationPolicy);
  if (policy !== "never" && policy !== "explicit") {
    throw new ConfigFileError(`${path}: sessionCreationPolicy must be "never" or "explicit"`);
  }

  return {
    roomBaseUrl: str("roomBaseUrl", base.roomBaseUrl).trim() || base.roomBaseUrl,
    roomBaseUrls,
    agentKeyPath: str("agentKeyPath", base.agentKeyPath),
    defaultWorkspace: str("defaultWorkspace", base.defaultWorkspace),
    defaultWorkspaceId: str("defaultWorkspaceId", base.defaultWorkspaceId),
    sessionCreationPolicy: policy,
    autoMapNewGroups: bool("autoMapNewGroups", base.autoMapNewGroups),
    groups,
    maxReplyChars: int("maxReplyChars", base.maxReplyChars, 200, 100_000),
    turnTimeoutMs: int("turnTimeoutMs", base.turnTimeoutMs, 10, 3_600_000),
    replyPrefix: str("replyPrefix", base.replyPrefix),
    deliveryRetentionDays: int("deliveryRetentionDays", base.deliveryRetentionDays, 1, 365),
  };
}

/** Reads config.yml; throws ConfigFileError when it is missing or invalid. */
export function readOwnConfig(path: string): PluginSettings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigFileError(`config.yml not found: ${path}`);
    }
    throw new ConfigFileError(
      `${path} is not readable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseOwnConfig(text, path);
}

/** Last-modified marker used to reload config.yml without restarting DSH. */
/** Shallow copy is enough: `groups` and `roomBaseUrls` are replaced wholesale by the parser. */
export function cloneSettings(settings: PluginSettings): PluginSettings {
  return {
    ...settings,
    groups: settings.groups.map((group) => ({ ...group })),
    roomBaseUrls: [...settings.roomBaseUrls],
  };
}

export function configFileMtime(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}
