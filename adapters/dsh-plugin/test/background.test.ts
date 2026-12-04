import { describe, expect, it } from "vitest";
import { renderRoomBackground } from "../src/bridge.js";

describe("room background", () => {
  it("includes the configured persona once in the background", () => {
    const text = renderRoomBackground({
      agentName: "Ops",
      persona: "Reviews risk first.",
      groupTitle: "release",
      messages: [],
      omitted: 0,
    });
    expect(text).toContain("Persona configured by the Room administrator");
    expect(text).toContain("Reviews risk first.");
    expect(text).not.toContain("undefined");
  });
});
