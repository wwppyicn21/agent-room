import { describe, expect, it } from "vitest";
import { Config, assertMappings, resolvePluginConfig } from "../src/config.js";

describe("plugin config", () => {
  it("exposes the settings-editable fields as volatile", () => {
    const dict = (Config as unknown as { dict: Record<string, { meta?: { volatile?: boolean } }> })
      .dict;
    expect(dict.roomBaseUrl.meta?.volatile).toBe(true);
    expect(dict.groups.meta?.volatile).toBe(true);
    expect(dict.defaultWorkspaceId.meta?.volatile).toBe(true);
  });

  it("resolves accessor values from volatile fields", () => {
    const resolved = resolvePluginConfig({
      roomBaseUrl: { get: () => "http://127.0.0.1:9999" },
      groups: { get: () => [{ groupId: "grp_1", sessionId: "session-1", label: "main" }] },
    } as never);
    expect(resolved.roomBaseUrl).toBe("http://127.0.0.1:9999");
    expect(resolved.groups).toEqual([{ groupId: "grp_1", sessionId: "session-1", label: "main" }]);
  });

  it("resolves accessor values for the session-creation switches", () => {
    const resolved = resolvePluginConfig({
      sessionCreationPolicy: { get: () => "explicit" },
      autoMapNewGroups: { get: () => true },
      defaultWorkspace: { get: () => "D:/WorkSpace/agent-room" },
    } as never);
    expect(resolved.sessionCreationPolicy).toBe("explicit");
    expect(resolved.autoMapNewGroups).toBe(true);
    expect(resolved.defaultWorkspace).toBe("D:/WorkSpace/agent-room");

    const disabled = resolvePluginConfig({
      sessionCreationPolicy: "never",
      autoMapNewGroups: { get: () => false },
    } as never);
    expect(disabled.sessionCreationPolicy).toBe("never");
    expect(disabled.autoMapNewGroups).toBe(false);
  });

  it("unwraps every volatile field instead of reading its accessor", () => {
    const dict = (Config as unknown as { dict: Record<string, { meta?: { volatile?: boolean } }> })
      .dict;
    const samples: Record<string, unknown> = {
      roomBaseUrl: "https://room.example.com",
      groups: [{ groupId: "grp_1", sessionId: "session-1", label: "main" }],
      publicKey: "PUBLIC",
      defaultWorkspace: "/workspace",
      defaultWorkspaceId: "ws_1",
      sessionCreationPolicy: "explicit",
      autoMapNewGroups: true,
      accessTokenFile: "/tmp/access-token.json",
      accessClientId: "access-id",
      accessClientSecret: "access-secret",
    };
    for (const [key, schema] of Object.entries(dict)) {
      if (!schema.meta?.volatile) continue;
      // A new volatile field must get a sample here; otherwise this test fails
      // instead of silently skipping the field.
      expect(samples, `volatile field ${key} needs a sample`).toHaveProperty(key);
    }
    const accessorInput: Record<string, unknown> = {};
    for (const key of Object.keys(samples)) accessorInput[key] = { get: () => samples[key] };
    const resolved = resolvePluginConfig(accessorInput as never) as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(samples)) {
      expect(resolved[key], key).toEqual(value);
    }
  });

  it("rejects one session mapped to two groups", () => {
    expect(() =>
      assertMappings([
        { groupId: "grp_1", sessionId: "session-1", label: "" },
        { groupId: "grp_2", sessionId: "session-1", label: "" },
      ]),
    ).toThrow(/session/);
  });
});
