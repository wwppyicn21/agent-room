import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

/**
 * Cloudflare Access service-token credentials. The Room server may be published
 * behind Access, where `/api/v1/agent/*` requires a service token on top of the
 * Room agent bearer token.
 */
export interface AccessCredentials {
  clientId: string;
  clientSecret: string;
}

export interface AccessConfigSource {
  accessTokenFile: string;
  accessClientId: string;
  accessClientSecret: string;
}

function expandHome(path: string, env: NodeJS.ProcessEnv): string {
  if (path === "~") return env.HOME?.trim() || homedir();
  if (path.startsWith("~/")) {
    return resolve(env.HOME?.trim() || homedir(), path.slice(2));
  }
  return isAbsolute(path) ? path : resolve(process.cwd(), path);
}

function pick(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolves Access credentials from the configured token file (preferred: the
 * secret stays in a 0600 file outside the plugin configuration) or from the
 * inline configuration as a fallback. Problems are reported as warnings and
 * never stop the bridge: a local Room server does not need Access at all.
 */
export function loadAccessCredentials(
  config: AccessConfigSource,
  warn: (message: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): AccessCredentials | undefined {
  const tokenFile = config.accessTokenFile?.trim() ?? "";
  const inlineId = config.accessClientId?.trim() ?? "";
  const inlineSecret = config.accessClientSecret?.trim() ?? "";

  if (tokenFile) {
    const path = expandHome(tokenFile, env);
    try {
      // Windows reports synthesized 0666 modes for every file; there is no
      // portable chmod there, so the POSIX check would only produce a warning
      // on every start.
      if (process.platform !== "win32") {
        const mode = statSync(path).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          warn(
            `agent-room: Access token file ${path} is accessible to group/others (mode ${mode.toString(8)}); chmod 600 it`,
          );
        }
      }
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const clientId = pick(parsed.id) || pick(parsed.clientId);
      const clientSecret =
        pick(parsed.token) || pick(parsed.clientSecret) || pick(parsed.secret);
      if (!clientId || !clientSecret) {
        warn(
          `agent-room: Access token file ${path} must contain {"id","token"} or {"clientId","clientSecret"}; continuing without Access credentials`,
        );
        return undefined;
      }
      return { clientId, clientSecret };
    } catch (error) {
      warn(
        `agent-room: cannot read Access token file ${path}: ${error instanceof Error ? error.message : String(error)}; continuing without Access credentials`,
      );
      return undefined;
    }
  }

  if (inlineId && inlineSecret) return { clientId: inlineId, clientSecret: inlineSecret };
  if (inlineId || inlineSecret) {
    warn(
      "agent-room: accessClientId and accessClientSecret must be configured together; continuing without Access credentials",
    );
  }
  return undefined;
}

/** Where the effective Access credentials come from (for the state page). */
export function accessSource(config: AccessConfigSource): "file" | "inline" | "none" {
  if (config.accessTokenFile?.trim()) return "file";
  if (config.accessClientId?.trim() && config.accessClientSecret?.trim()) return "inline";
  return "none";
}

type FetchLike = typeof fetch;
type FetchInput = Parameters<FetchLike>[0];
type FetchInit = Parameters<FetchLike>[1];

function headersRecord(existing: FetchInit extends { headers?: infer H } ? H : never): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!existing) return headers;
  if (typeof (existing as Headers).forEach === "function") {
    (existing as Headers).forEach((value, key) => {
      headers[key] = value;
    });
    return headers;
  }
  if (Array.isArray(existing)) {
    for (const [key, value] of existing as [string, string][]) headers[key] = value;
    return headers;
  }
  return { ...(existing as Record<string, string>) };
}

/** Adds Cloudflare Access service-token headers to every HTTP call. */
export function withAccessCredentials(
  fetchImpl: FetchLike,
  credentials: AccessCredentials | undefined,
): FetchLike {
  if (!credentials) return fetchImpl;
  const wrapped = (input: FetchInput, init?: FetchInit): ReturnType<FetchLike> => {
    const headers = headersRecord(init?.headers as never);
    headers["CF-Access-Client-Id"] = credentials.clientId;
    headers["CF-Access-Client-Secret"] = credentials.clientSecret;
    return fetchImpl(input, { ...init, headers });
  };
  return wrapped as FetchLike;
}
