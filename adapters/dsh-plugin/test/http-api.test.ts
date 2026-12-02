import { describe, expect, it } from "vitest";
import { agentRoomHttpHandler } from "../src/httpApi.js";

function fakeResponse() {
  return {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: "",
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    end(body?: string) {
      this.body = body ?? "";
    },
  };
}

const snapshot = {
  connected: true,
  agentId: "agt_test",
  fingerprint: "fp",
  roomBaseUrl: "http://127.0.0.1:8787",
  deliveries: { pending: 1, delivered: 0, acked: 2, failed: 0 },
  mappings: [
    {
      groupId: "grp_1",
      sessionId: "session-1",
      label: "demo",
      lastSeenSeq: 12,
      contextEpoch: 1,
      handoff: null,
      stale: false,
    },
  ],
  lastError: null,
};

describe("plugin state endpoint", () => {
  it("serves the snapshot as JSON", () => {
    const res = fakeResponse();
    agentRoomHttpHandler({ snapshot: () => snapshot } as never)(
      { method: "GET", url: "/agent-room/api/state" },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body)).toMatchObject({ state: snapshot });
  });

  it("rejects other routes", () => {
    const res = fakeResponse();
    agentRoomHttpHandler({ snapshot: () => snapshot } as never)(
      { method: "POST", url: "/agent-room/api/state" },
      res,
    );
    expect(res.statusCode).toBe(404);
  });
});
