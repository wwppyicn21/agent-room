import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePluginConfig } from "../src/config.js";
import {
  CONFIG_FILE_FIELDS,
  ConfigFileError,
  configFileMtime,
  configFilePath,
  ensureOwnConfig,
  parseOwnConfig,
  readOwnConfig,
  writeOwnConfig,
} from "../src/settings.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "room-settings-"));
}

const base = resolvePluginConfig({});

describe("config.yml", () => {
  it("creates the file once, with every option and private permissions", () => {
    const dir = tempDir();
    const path = configFilePath(dir);
    expect(ensureOwnConfig(path, base)).toBe(true);
    expect(ensureOwnConfig(path, base)).toBe(false);
    const text = readFileSync(path, "utf8");
    for (const field of CONFIG_FILE_FIELDS) expect(text).toContain(`${field}:`);
    expect(text).not.toContain("token.json 不存在");
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(readOwnConfig(path, base)).toEqual(base);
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
    const loaded = readOwnConfig(path, base);
    expect(loaded.roomBaseUrl).toBe("https://room.example.com");
    expect(loaded.sessionCreationPolicy).toBe("explicit");
    expect(loaded.autoMapNewGroups).toBe(true);
    expect(loaded.groups).toEqual([{ groupId: "grp_1", sessionId: "ses_1", label: "Alpha" }]);
  });

  it("keeps bootstrap values for options removed from the file", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    writeOwnConfig(path, base);
    const text = readFileSync(path, "utf8").replace(/^replyPrefix:.*$/m, "");
    const loaded = parseOwnConfig(text, { ...base, replyPrefix: "[bootstrap] " }, path);
    expect(loaded.replyPrefix).toBe("[bootstrap] ");
  });

  it("rejects unknown options so typos are visible", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    writeOwnConfig(path, base);
    expect(() => parseOwnConfig('roomBaseUrl: "http://x"\nroomBaseUr1: "http://y"', base, path)).toThrow(
      /unknown option/,
    );
  });

  it("rejects wrongly typed values", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    expect(() => parseOwnConfig('maxReplyChars: "8000"', base, path)).toThrow(/integer/);
    expect(() => parseOwnConfig("autoMapNewGroups: yes", base, path)).toThrow(/true or false/);
    expect(() => parseOwnConfig('sessionCreationPolicy: sometimes', base, path)).toThrow(
      /sessionCreationPolicy/,
    );
    expect(() => parseOwnConfig('groups:\n  - groupId: g\n', base, path)).toThrow(/sessionId/);
  });

  it("reports an invalid or missing file instead of silently reverting", () => {
    const dir = tempDir();
    const path = join(dir, "config.yml");
    expect(() => readOwnConfig(path, base)).toThrow(ConfigFileError);
    expect(configFileMtime(path)).toBeNull();
  });
});
