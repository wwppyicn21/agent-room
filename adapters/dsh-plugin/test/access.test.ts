import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ACCESS_CLIENT_ID_KEY,
  ACCESS_CLIENT_SECRET_KEY,
  TokenFileError,
  isLocalAddress,
  loadTokenFile,
  tokenFilePath,
  withAccessCredentials,
} from "../src/access.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "room-access-"));
}

function writeToken(dir: string, body: unknown, mode = 0o600): string {
  const file = join(dir, "token.json");
  writeFileSync(file, JSON.stringify(body), { mode });
  return file;
}

describe("loadTokenFile", () => {
  it("reads the fixed Cloudflare Access service-token keys", () => {
    const dir = tempDir();
    writeToken(dir, {
      [ACCESS_CLIENT_ID_KEY]: "abc.access",
      [ACCESS_CLIENT_SECRET_KEY]: "cfast_secret",
    });
    const warn = vi.fn();
    expect(loadTokenFile(dir, warn)).toEqual({
      clientId: "abc.access",
      clientSecret: "cfast_secret",
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads only from <dataDir>/token.json", () => {
    expect(tokenFilePath("/tmp/agent-room")).toBe("/tmp/agent-room/token.json");
  });

  it("reports the missing file instead of degrading", () => {
    const dir = tempDir();
    try {
      loadTokenFile(dir, vi.fn());
      expect.unreachable("missing token file must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(TokenFileError);
      const failure = error as TokenFileError;
      expect(failure.kind).toBe("missing");
      expect(failure.message).toContain("token.json 不存在");
      expect(failure.message).toContain(join(dir, "token.json"));
    }
  });

  it("reports invalid JSON", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "token.json"), "{not json", { mode: 0o600 });
    expect(() => loadTokenFile(dir, vi.fn())).toThrow(/不是合法 JSON/);
  });

  it("rejects legacy key names in token.json", () => {
    const dir = tempDir();
    writeToken(dir, { id: "abc.access", token: "cfast_secret" });
    expect(() => loadTokenFile(dir, vi.fn())).toThrow(/CF-Access-Client-Id/);
  });

  it("rejects a token file with only one of the two keys", () => {
    const dir = tempDir();
    writeToken(dir, { [ACCESS_CLIENT_ID_KEY]: "abc.access" });
    expect(() => loadTokenFile(dir, vi.fn())).toThrow(/CF-Access-Client-Secret/);
  });

  it.skipIf(process.platform === "win32")(
    "warns when the token file is readable by group or others",
    () => {
      const dir = tempDir();
      writeToken(
        dir,
        { [ACCESS_CLIENT_ID_KEY]: "a", [ACCESS_CLIENT_SECRET_KEY]: "b" },
        0o644,
      );
      const warn = vi.fn();
      expect(loadTokenFile(dir, warn)).toBeDefined();
      expect(warn).toHaveBeenCalledOnce();
    },
  );
});

describe("isLocalAddress", () => {
  it("treats loopback names as local", () => {
    expect(isLocalAddress("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalAddress("http://127.0.1.1:8787")).toBe(true);
    expect(isLocalAddress("http://localhost:8787")).toBe(true);
    expect(isLocalAddress("http://[::1]:8787")).toBe(true);
    expect(isLocalAddress("http://room.localhost")).toBe(true);
  });

  it("treats public hostnames and malformed URLs as public", () => {
    expect(isLocalAddress("https://room.example.com")).toBe(false);
    expect(isLocalAddress("not a url")).toBe(false);
  });
});

describe("withAccessCredentials", () => {
  it("adds the Access headers to every request", async () => {
    const inner = vi.fn(
      async (_input: unknown, _init?: { headers?: Record<string, string> }) => new Response("ok"),
    );
    const wrapped = withAccessCredentials(inner as unknown as typeof fetch, {
      clientId: "abc.access",
      clientSecret: "cfast_secret",
    });
    await wrapped("https://room.example.com/api/v1/agent/groups", {
      headers: { authorization: "Bearer agt_x" },
    });
    const headers = (inner.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers;
    expect(headers["CF-Access-Client-Id"]).toBe("abc.access");
    expect(headers["CF-Access-Client-Secret"]).toBe("cfast_secret");
    expect(headers["authorization"]).toBe("Bearer agt_x");
  });

  it("returns the original fetch when no credentials are configured", () => {
    const inner = vi.fn();
    expect(withAccessCredentials(inner as unknown as typeof fetch, undefined)).toBe(inner);
  });
});
