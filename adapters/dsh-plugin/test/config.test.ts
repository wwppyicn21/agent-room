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

  it("resolves the data directory from the DSH environment", () => {
    expect(defaultDataDir({ DSH_PROFILE_DIR: "/profile" } as never)).toBe("/profile/agent-room");
    expect(defaultDataDir({ DSH_HOME: "/home/dsh" } as never)).toBe("/home/dsh/agent-room");
    expect(defaultDataDir({ HOME: "/home/me" } as never)).toBe("/home/me/.dsh/agent-room");
  });
});
