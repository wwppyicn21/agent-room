import { describe, expect, it, vi } from "vitest";
import type { RoomBridge } from "../src/bridge.js";
import { agentRoomHttpHandler } from "../src/httpApi.js";
import { DEFAULT_SETTINGS } from "../src/settings.js";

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

type Listener = (chunk?: unknown) => void;

function fakeRequest(options: {
  method?: string;
  url: string;
  body?: string;
  contentType?: string;
}) {
  const listeners = new Map<string, Listener[]>();
  const request = {
    method: options.method ?? "GET",
    url: options.url,
    headers: { "content-type": options.contentType ?? "application/json" },
    on(event: string, listener: Listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return request;
    },
  };
  return {
    request,
    emit(event: string, chunk?: unknown) {
      for (const listener of listeners.get(event) ?? []) listener(chunk);
    },
    body: options.body,
  };
}

const snapshot: ReturnType<RoomBridge["snapshot"]> = {
  connected: true,
  agentId: "agt_test",
  fingerprint: "fp",
  roomBaseUrl: "http://127.0.0.1:8787",
  deliveries: { pending: 1, processing: 0, completed: 2, failed: 0 },
  mappings: [],
  lastError: null,
  publicKey: null,
  configFile: "/data/agent-room/config.yml",
  configFileError: null,
  policy: {
    sessionCreationPolicy: "never",
    autoMapNewGroups: false,
    defaultWorkspace: "",
    defaultWorkspaceId: "",
  },
  access: {
    publicTarget: false,
    tokenFile: "/data/agent-room/token.json",
    tokenFileExists: false,
    tokenFileValid: false,
    tokenFileError: null,
    configured: false,
    source: "none",
    active: false,
    error: null,
  },
};

function fakeBridge() {
  const settings = { ...DEFAULT_SETTINGS };
  return {
    snapshot: vi.fn(() => snapshot),
    readSettings: vi.fn(() => ({ ...settings })),
    updateSettings: vi.fn((patch: Record<string, unknown>) => ({ ...settings, ...patch })),
    saveAccessToken: vi.fn(),
  };
}

async function call(
  bridge: ReturnType<typeof fakeBridge>,
  options: Parameters<typeof fakeRequest>[0],
  emitBody = true,
) {
  const { request, body, emit } = fakeRequest(options);
  const res = fakeResponse();
  agentRoomHttpHandler(bridge)(request, res);
  if (emitBody) {
    if (body !== undefined) emit("data", body);
    emit("end");
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return res;
}

describe("plugin HTTP API", () => {
  it("serves the runtime snapshot", async () => {
    const bridge = fakeBridge();
    const res = await call(bridge, { url: "/agent-room/api/state" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body)).toMatchObject({ state: snapshot });
  });

  it("serves the editable settings and config file state", async () => {
    const bridge = fakeBridge();
    const res = await call(bridge, { url: "/agent-room/api/config" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.config).toEqual(DEFAULT_SETTINGS);
    expect(body.state.configFile).toBe(snapshot.configFile);
    expect(body.state.access).toEqual(snapshot.access);
  });

  it("writes settings through POST /config", async () => {
    const bridge = fakeBridge();
    const res = await call(bridge, {
      method: "POST",
      url: "/agent-room/api/config",
      body: JSON.stringify({ config: { replyPrefix: "[ui] " } }),
    });
    expect(res.statusCode).toBe(200);
    expect(bridge.updateSettings).toHaveBeenCalledWith({ replyPrefix: "[ui] " });
    expect(JSON.parse(res.body).config.replyPrefix).toBe("[ui] ");
  });

  it("rejects invalid JSON and wrong content types", async () => {
    const bridge = fakeBridge();
    const invalid = await call(bridge, {
      method: "POST",
      url: "/agent-room/api/config",
      body: "{",
    });
    expect(invalid.statusCode).toBe(400);
    const wrongType = await call(bridge, {
      method: "POST",
      url: "/agent-room/api/config",
      body: "{}",
      contentType: "text/plain",
    });
    expect(wrongType.statusCode).toBe(415);
  });

  it("stores the Access service token through POST /token", async () => {
    const bridge = fakeBridge();
    const res = await call(bridge, {
      method: "POST",
      url: "/agent-room/api/token",
      body: JSON.stringify({ clientId: "id.access", clientSecret: "secret" }),
    });
    expect(res.statusCode).toBe(200);
    expect(bridge.saveAccessToken).toHaveBeenCalledWith("id.access", "secret");
    expect(JSON.parse(res.body).access).toEqual(snapshot.access);
  });

  it("rejects unknown routes and unsupported methods", async () => {
    const bridge = fakeBridge();
    const unknown = await call(bridge, { url: "/agent-room/api/other" });
    expect(unknown.statusCode).toBe(404);
    const wrongMethod = await call(bridge, { method: "POST", url: "/agent-room/api/state" });
    expect(wrongMethod.statusCode).toBe(405);
  });
});
