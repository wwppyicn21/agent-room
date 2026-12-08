import type { RoomBridge } from "./bridge.js";

export interface WebServerLike {
  register(route: {
    kind: "prefix";
    path: string;
    handler: (req: unknown, res: unknown) => void;
  }): (() => void) | void;
}

interface ResponseLike {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
}

type BridgeApi = Pick<
  RoomBridge,
  "snapshot" | "readSettings" | "updateSettings" | "saveAccessToken"
>;

interface RequestLike {
  method?: string;
  url?: string;
  on?: (event: string, listener: (chunk?: unknown) => void) => void;
  headers?: Record<string, string | string[] | undefined>;
}

function isResponse(value: unknown): value is ResponseLike {
  return typeof value === "object" && value !== null && "setHeader" in value && "end" in value;
}

const MAX_BODY_BYTES = 128 * 1024;

function readBody(req: RequestLike): Promise<string> {
  if (typeof req.on !== "function") return Promise.resolve("");
  return new Promise((resolve, reject) => {
    let body = "";
    let settled = false;
    req.on?.("data", (chunk) => {
      if (settled) return;
      body +=
        typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
      if (body.length > MAX_BODY_BYTES) {
        settled = true;
        reject(new Error("request body too large"));
      }
    });
    req.on?.("end", () => {
      if (settled) return;
      settled = true;
      resolve(body);
    });
    req.on?.("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

function contentKind(req: RequestLike): string {
  const raw = req.headers?.["content-type"];
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

/**
 * Plugin-owned HTTP API under /agent-room (served by DSH's local web server).
 * Read: state (runtime snapshot) and config (editable settings). Write: config
 * and the Cloudflare Access service token. All handlers are local-only in DSH.
 */
export function agentRoomHttpHandler(bridge: BridgeApi): (req: unknown, res: unknown) => void {
  return (req, res) => {
    void handle(bridge, req as RequestLike, res).catch((error: unknown) => {
      if (!isResponse(res)) return;
      res.statusCode = 500;
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  };
}

async function handle(bridge: BridgeApi, request: RequestLike, res: unknown): Promise<void> {
  if (!isResponse(res)) return;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  const method = (request.method ?? "GET").toUpperCase();
  const path = (request.url ?? "").split("?")[0]?.replace(/\/+$/, "") ?? "";

  const send = (statusCode: number, payload: unknown): void => {
    res.statusCode = statusCode;
    res.end(JSON.stringify(payload));
  };
  const statePayload = () => {
    const snapshot = bridge.snapshot();
    return {
      configFile: snapshot.configFile,
      configFileError: snapshot.configFileError,
      access: snapshot.access,
    };
  };
  const parseJson = async (): Promise<Record<string, unknown>> => {
    if (!contentKind(request).toLowerCase().includes("application/json")) {
      throw Object.assign(new Error("content-type must be application/json"), { statusCode: 415 });
    }
    const body = await readBody(request);
    let parsed: unknown;
    try {
      parsed = body.trim() ? JSON.parse(body) : {};
    } catch {
      throw Object.assign(new Error("request body is not valid JSON"), { statusCode: 400 });
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Object.assign(new Error("request body must be a JSON object"), { statusCode: 400 });
    }
    return parsed as Record<string, unknown>;
  };

  try {
    if (path === "/agent-room/api/state") {
      if (method !== "GET") {
        send(405, { error: "method_not_allowed" });
        return;
      }
      send(200, { state: bridge.snapshot(), updatedAt: Date.now() });
      return;
    }

    if (path === "/agent-room/api/config") {
      if (method === "GET") {
        send(200, { config: bridge.readSettings(), state: statePayload(), updatedAt: Date.now() });
        return;
      }
      if (method === "POST") {
        const payload = await parseJson();
        const patch = payload.config ?? payload;
        if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
          throw Object.assign(new Error("config must be a JSON object"), { statusCode: 400 });
        }
        const config = bridge.updateSettings(patch);
        send(200, { ok: true, config, state: statePayload(), updatedAt: Date.now() });
        return;
      }
      send(405, { error: "method_not_allowed" });
      return;
    }

    if (path === "/agent-room/api/token") {
      if (method !== "POST") {
        send(405, { error: "method_not_allowed" });
        return;
      }
      const payload = await parseJson();
      const clientId = payload.clientId;
      const clientSecret = payload.clientSecret;
      if (typeof clientId !== "string" || typeof clientSecret !== "string") {
        throw Object.assign(
          new Error("clientId and clientSecret must be strings"),
          { statusCode: 400 },
        );
      }
      bridge.saveAccessToken(clientId, clientSecret);
      send(200, { ok: true, access: bridge.snapshot().access, updatedAt: Date.now() });
      return;
    }

    send(404, { error: "not_found" });
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode ?? 400;
    send(statusCode, { error: error instanceof Error ? error.message : String(error) });
  }
}
