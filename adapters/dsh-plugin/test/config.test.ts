import { describe, expect, it } from "vitest";
import { Config, assertMappings, defaultDataDir } from "../src/config.js";

describe("DSH bootstrap config", () => {
  it("only exposes the data directory and the enabled switch", () => {
    const dict = (Config as unknown as { dict: Record<string, unknown> }).dict;
    expect(Object.keys(dict).sort()).toEqual(["dataDir", "enabled"]);
    expect(Object.values(dict).some((schema) => (schema as { meta?: { volatile?: boolean } }).meta?.volatile)).toBe(false);
  });

  it("rejects one session mapped to two groups", () => {
    expect(() =>
      assertMappings([
        { groupId: "grp_1", sessionId: "session-1", label: "" },
        { groupId: "grp_2", sessionId: "session-1", label: "" },
      ]),
    ).toThrow(/session/);
  });

  it("rejects duplicate groups", () => {
    expect(() =>
      assertMappings([
        { groupId: "grp_1", sessionId: "session-1", label: "" },
        { groupId: "grp_1", sessionId: "session-2", label: "" },
      ]),
    ).toThrow(/duplicate group/);
  });

  it("always resolves the data directory under the profile", () => {
    expect(defaultDataDir({ DSH_PROFILE_DIR: "/profile" } as never)).toBe("/profile/agent-room");
    expect(defaultDataDir({ DSH_PROFILE_DIR: "/profile/" } as never)).toBe("/profile/agent-room");
    // No second fallback: outside an installation the profile must be explicit.
    expect(() => defaultDataDir({ HOME: "/home/me" } as never)).toThrow(/DSH_PROFILE_DIR/);
  });
});
