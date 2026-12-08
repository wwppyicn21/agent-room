import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG_FILE_FIELDS,
  ConfigFileError,
  DEFAULT_SETTINGS,
  configFileMtime,
  configFilePath,
  ensureOwnConfig,
  mergeSettings,
  parseOwnConfig,
  readOwnConfig,
  writeOwnConfig,
} from "../src/settings.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "room-settings-"));
}

const base = DEFAULT_SETTINGS;

describe("config.yml", () => {
  it("creates the file once, with every option and private permissions", () => {
    const dir = tempDir();
    const path = configFilePath(dir);
    expect(ensureOwnConfig(path, base)).toBe(true);
    expect(ensureOwnConfig(path, base)).toBe(false);
    const text = readFileSync(path, "utf8");
    for (const field of CONFIG_FILE_FIELDS) expect(text).toContain(`${field}:`);
    expect(text).toContain("settings page");
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(readOwnConfig(path)).toEqual(base);
  });

  it("round-trips an edited configuration", () => {
    const dir = tempDir();
    const path = configFilePath(dir);
    writeOwnConfig(path, {
      ...base,
      roomBaseUrl: "https://room.example.com",
      sessionCreationPolicy: "explicit",
      autoMapNewGroups: true,
      groups: [{ groupId: "grp_1", sessionId: "ses_1", label: "Alpha" }],
    });
    const loaded = readOwnConfig(path);
    expect(loaded.roomBaseUrl).toBe("https://room.example.com");
    expect(loaded.sessionCreationPolicy).toBe("explicit");
    expect(loaded.autoMapNewGroups).toBe(true);
    expect(loaded.groups).toEqual([{ groupId: "grp_1", sessionId: "ses_1", label: "Alpha" }]);
  });

  it("merges a partial settings patch over the current file values", () => {
    const current = { ...base, replyPrefix: "[base] ", groups: [
      { groupId: "grp_1", sessionId: "ses_1", label: "Alpha" },
    ] };
    const merged = mergeSettings(current, { maxReplyChars: 12_000, replyPrefix: "[form] " });
    expect(merged.maxReplyChars).toBe(12_000);
    expect(merged.replyPrefix).toBe("[form] ");
    expect(merged.groups).toEqual(current.groups);
    expect(merged.roomBaseUrl).toBe(base.roomBaseUrl);
  });

  it("reads the Room URL dropdown options from roomBaseUrls", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    const loaded = parseOwnConfig(
      "roomBaseUrls:\n  - ' https://room.example.com '\n  - http://127.0.0.1:8787\n",
      path,
    );
    expect(loaded.roomBaseUrls).toEqual(["https://room.example.com", "http://127.0.0.1:8787"]);
    expect(loaded.roomBaseUrl).toBe(base.roomBaseUrl);
    expect(base.roomBaseUrls).toContain("http://127.0.0.1:8787");

    expect(() => parseOwnConfig('roomBaseUrls: "nope"', path)).toThrow(/must be a list/);
    expect(() => parseOwnConfig('roomBaseUrls:\n  - ""', path)).toThrow(/non-empty/);
    expect(() => parseOwnConfig("roomBaseUrls:\n  - https://a\n  - https://a", path)).toThrow(
      /duplicates/,
    );
    expect(() => mergeSettings(base, { roomBaseUrls: "nope" })).toThrow(/must be a list/);
  });

  it("rejects unknown options so typos are visible", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    expect(() => parseOwnConfig('roomBaseUrl: "http://x"\nroomBaseUr1: "http://y"', path)).toThrow(
      /unknown option/,
    );
    expect(() => mergeSettings(base, { roomBaseUr1: "http://y" })).toThrow(/unknown option/);
  });

  it("rejects wrongly typed values", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    expect(() => parseOwnConfig('maxReplyChars: "8000"', path)).toThrow(/integer/);
    expect(() => parseOwnConfig("autoMapNewGroups: yes", path)).toThrow(/true or false/);
    expect(() => parseOwnConfig("sessionCreationPolicy: sometimes", path)).toThrow(
      /sessionCreationPolicy/,
    );
    expect(() => parseOwnConfig("groups:\n  - groupId: g\n", path)).toThrow(/sessionId/);
    expect(() => mergeSettings(base, { deliveryRetentionDays: 0 })).toThrow(/between 1 and 365/);
    expect(() => mergeSettings(base, { groups: "nope" })).toThrow(/groups must be a list/);
    expect(() => mergeSettings(base, { maxReplyChars: 1.5 })).toThrow(/integer/);
  });

  it("reports an invalid or missing file instead of silently reverting", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    expect(() => readOwnConfig(path)).toThrow(ConfigFileError);
    expect(configFileMtime(path)).toBeNull();
  });
});
