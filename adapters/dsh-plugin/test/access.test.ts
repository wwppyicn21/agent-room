import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { accessSource, loadAccessCredentials, withAccessCredentials } from "../src/access.js";

function emptyConfig(): { accessTokenFile: string; accessClientId: string; accessClientSecret: string } {
  return { accessTokenFile: "", accessClientId: "", accessClientSecret: "" };
}

describe("loadAccessCredentials", () => {
  it("reads the Cloudflare service-token export shape", () => {
    const temp = mkdtempSync(join(tmpdir(), "room-access-"));
    const file = join(temp, "server-token.json");
    writeFileSync(file, JSON.stringify({ id: "abc.access", token: "cfast_secret" }), { mode: 0o600 });
    const warn = vi.fn();
    expect(loadAccessCredentials({ ...emptyConfig(), accessTokenFile: file }, warn)).toEqual({
      clientId: "abc.access",
      clientSecret: "cfast_secret",
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts the clientId/clientSecret key names", () => {
    const temp = mkdtempSync(join(tmpdir(), "room-access-"));
    const file = join(temp, "token.json");
    writeFileSync(file, JSON.stringify({ clientId: "id", clientSecret: "secret" }), { mode: 0o600 });
    expect(loadAccessCredentials({ ...emptyConfig(), accessTokenFile: file }, vi.fn())).toEqual({
      clientId: "id",
      clientSecret: "secret",
    });
  });

  it("warns and degrades when the file is missing", () => {
    const warn = vi.fn();
    expect(
      loadAccessCredentials(
        { ...emptyConfig(), accessTokenFile: join(tmpdir(), "does-not-exist-token.json") },
        warn,
      ),
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("warns when the file lacks credentials", () => {
    const temp = mkdtempSync(join(tmpdir(), "room-access-"));
    const file = join(temp, "token.json");
    writeFileSync(file, JSON.stringify({ account: "x" }), { mode: 0o600 });
    const warn = vi.fn();
    expect(loadAccessCredentials({ ...emptyConfig(), accessTokenFile: file }, warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reports where the effective credentials come from", () => {
    expect(accessSource(emptyConfig())).toBe("none");
    expect(accessSource({ ...emptyConfig(), accessTokenFile: "/tmp/token.json" })).toBe("file");
    expect(
      accessSource({ ...emptyConfig(), accessClientId: "id", accessClientSecret: "secret" }),
    ).toBe("inline");
  });

  it.skipIf(process.platform === "win32")("warns when the token file is readable by group or others", () => {
    const temp = mkdtempSync(join(tmpdir(), "room-access-"));
    const file = join(temp, "token.json");
    writeFileSync(file, JSON.stringify({ id: "a", token: "b" }), { mode: 0o644 });
    const warn = vi.fn();
    expect(loadAccessCredentials({ ...emptyConfig(), accessTokenFile: file }, warn)).toBeDefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("falls back to inline credentials and prefers the file", () => {
    const temp = mkdtempSync(join(tmpdir(), "room-access-"));
    const file = join(temp, "token.json");
    writeFileSync(file, JSON.stringify({ id: "file-id", token: "file-secret" }), { mode: 0o600 });
    expect(
      loadAccessCredentials(
        { accessTokenFile: file, accessClientId: "inline", accessClientSecret: "inline-secret" },
        vi.fn(),
      ),
    ).toEqual({ clientId: "file-id", clientSecret: "file-secret" });
    expect(
      loadAccessCredentials(
        { accessTokenFile: "", accessClientId: "inline", accessClientSecret: "inline-secret" },
        vi.fn(),
      ),
    ).toEqual({ clientId: "inline", clientSecret: "inline-secret" });
  });

  it("warns when only half of the inline pair is set", () => {
    const warn = vi.fn();
    expect(
      loadAccessCredentials({ ...emptyConfig(), accessClientId: "id" }, warn),
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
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
