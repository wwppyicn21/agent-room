import { describe, expect, it } from "vitest";
import { adapterCapability } from "../src/capability";

describe("adapter capability levels", () => {
  it("requires sendMessage for level A", () => {
    const base = {
      attachExistingSession: true,
      readHistory: true,
      streamEvents: true,
      deliveryModes: ["native_push"],
    };
    expect(adapterCapability(JSON.stringify(base)).level).toBe("B");
    expect(adapterCapability(JSON.stringify({ ...base, sendMessage: true })).level).toBe("A");
  });
});
