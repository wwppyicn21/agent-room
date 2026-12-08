import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";

/**
 * Cloudflare Access service-token credentials. The Room server may be published
 * behind Access, where `/api/v1/agent/*` requires a service token.
 *
 * Credentials live in `<dataDir>/token.json` only; they are never part of the
 * plugin configuration (config.yml) or the DSH configuration patch.
 */
export interface AccessCredentials {
  clientId: string;
  clientSecret: string;
}

/** File name inside the plugin's data directory. */
export const ACCESS_TOKEN_FILE = "token.json";

/** Both keys are part of the Cloudflare Access service-token contract. */
export const ACCESS_CLIENT_ID_KEY = "CF-Access-Client-Id";
export const ACCESS_CLIENT_SECRET_KEY = "CF-Access-Client-Secret";

export type TokenFileErrorKind = "missing" | "unreadable" | "invalid";

/** A token file problem that must stop public connections instead of degrading. */
export class TokenFileError extends Error {
  constructor(
    readonly kind: TokenFileErrorKind,
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "TokenFileError";
  }
}

export function tokenFilePath(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(expandHome(dataDir, env), ACCESS_TOKEN_FILE);
}

/**
 * True for hosts reached without Cloudflare Access: loopback, localhost and
 * `*.localhost`. Anything else (including an unparseable URL) is treated as a
 * public host and therefore requires token.json.
 */
export function isLocalAddress(rawUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true;
  if (hostname === "127.0.0.1" || hostname.startsWith("127.")) return true;
  if (hostname.endsWith(".localhost")) return true;
  return false;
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
 * Reads `<dataDir>/token.json` with the fixed keys `CF-Access-Client-Id` and
 * `CF-Access-Client-Secret`. A missing or malformed file throws a
 * TokenFileError: public links must stop rather than silently degrade.
 */
export function loadTokenFile(
  dataDir: string,
  warn: (message: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): AccessCredentials {
  const path = tokenFilePath(dataDir, env);

  let text: string;
  try {
    // Windows synthesizes 0666 modes and has no portable chmod; the POSIX
    // permission check would only warn on every start there.
    if (process.platform !== "win32") {
      const mode = statSync(path).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        warn(
          `agent-room: token file ${path} is accessible to group/others (mode ${mode.toString(8)}); chmod 600 it`,
        );
      }
    }
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new TokenFileError(
        "missing",
        path,
        `token.json 不存在：${path}（公网连接需要 ${ACCESS_CLIENT_ID_KEY} / ${ACCESS_CLIENT_SECRET_KEY}）`,
      );
    }
    throw new TokenFileError(
      "unreadable",
      path,
      `无法读取 token.json：${path}：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TokenFileError(
      "invalid",
      path,
      `token.json 不是合法 JSON：${path}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const record = (parsed ?? {}) as Record<string, unknown>;
  const clientId = pick(record[ACCESS_CLIENT_ID_KEY]);
  const clientSecret = pick(record[ACCESS_CLIENT_SECRET_KEY]);
  if (!clientId || !clientSecret) {
    throw new TokenFileError(
      "invalid",
      path,
      `token.json 缺少 ${ACCESS_CLIENT_ID_KEY} 或 ${ACCESS_CLIENT_SECRET_KEY}：${path}`,
    );
  }
  return { clientId, clientSecret };
}

type FetchLike = typeof fetch;
type FetchInput = Parameters<FetchLike>[0];
type FetchInit = Parameters<FetchLike>[1];

function headersRecord(
  existing: FetchInit extends { headers?: infer H } ? H : never,
): Record<string, string> {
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
    headers[ACCESS_CLIENT_ID_KEY] = credentials.clientId;
    headers[ACCESS_CLIENT_SECRET_KEY] = credentials.clientSecret;
    return fetchImpl(input, { ...init, headers });
  };
  return wrapped as FetchLike;
}
