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

function isResponse(value: unknown): value is ResponseLike {
  return typeof value === "object" && value !== null && "setHeader" in value && "end" in value;
}

/** Serve read-only plugin state for the settings page. */
export function agentRoomHttpHandler(
  bridge: Pick<RoomBridge, "snapshot">,
): (req: unknown, res: unknown) => void {
  return (req, res) => {
    if (!isResponse(res)) return;
    const request = req as { method?: string; url?: string };
    const method = request.method ?? "GET";
    const path = (request.url ?? "").split("?")[0]?.replace(/\/+$/, "");
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    if (method !== "GET" || path !== "/agent-room/api/state") {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ state: bridge.snapshot(), updatedAt: Date.now() }));
  };
}
