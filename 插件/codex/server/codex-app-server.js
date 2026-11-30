import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const PACKAGE_BY_TARGET = {
  "x86_64-pc-windows-msvc": "@openai/codex-win32-x64",
  "aarch64-pc-windows-msvc": "@openai/codex-win32-arm64",
  "x86_64-apple-darwin": "@openai/codex-darwin-x64",
  "aarch64-apple-darwin": "@openai/codex-darwin-arm64",
  "x86_64-unknown-linux-musl": "@openai/codex-linux-x64",
  "aarch64-unknown-linux-musl": "@openai/codex-linux-arm64",
};

function runtimeTarget() {
  const arch = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : null;
  if (!arch) throw new Error(`Unsupported Codex app-server architecture: ${process.arch}`);
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "linux" || process.platform === "android") return `${arch}-unknown-linux-musl`;
  throw new Error(`Unsupported Codex app-server platform: ${process.platform}`);
}

function resolveCodexRuntime() {
  const target = runtimeTarget();
  const cliPackage = require.resolve("@openai/codex/package.json");
  const cliRequire = createRequire(cliPackage);
  const platformPackage = PACKAGE_BY_TARGET[target];
  const platformPackageJson = cliRequire.resolve(`${platformPackage}/package.json`);
  const vendorRoot = join(dirname(platformPackageJson), "vendor", target);
  const binaryName = process.platform === "win32" ? "codex.exe" : "codex";
  const packageRoot = join(vendorRoot, "bin");
  const legacyRoot = join(vendorRoot, "codex");
  const fs = require("node:fs");
  if (fs.existsSync(join(packageRoot, binaryName))) {
    return { executablePath: join(packageRoot, binaryName), pathDirs: [join(vendorRoot, "codex-path")] };
  }
  if (fs.existsSync(join(legacyRoot, binaryName))) {
    return { executablePath: join(legacyRoot, binaryName), pathDirs: [join(vendorRoot, "path")] };
  }
  throw new Error(`Codex app-server binary is missing for ${target}. Reinstall the plugin with its platform package.`);
}

function withRuntimePath(env, extraDirs) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  const existing = (env[pathKey] || "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  const dirs = extraDirs.filter((dir) => require("node:fs").existsSync(dir));
  env[pathKey] = [...dirs, ...existing.filter((entry) => !dirs.includes(entry))].join(process.platform === "win32" ? ";" : ":");
  return env;
}

export class CodexAppServer {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.child = null;
    this.lines = null;
    this.nextId = 0;
    this.pending = new Map();
    this.turnWaiters = new Map();
    this.stderr = [];
    this.startPromise = null;
  }

  async ensureStarted() {
    if (this.child && this.child.exitCode === null && !this.child.killed) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.start().finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  async start() {
    const runtime = resolveCodexRuntime();
    const env = withRuntimePath({ ...process.env }, runtime.pathDirs);
    const child = spawn(runtime.executablePath, ["app-server"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", (line) => this.onLine(line));
    child.stderr.on("data", (chunk) => {
      this.stderr.push(String(chunk));
      if (this.stderr.length > 20) this.stderr.shift();
    });
    child.on("error", (error) => this.failAll(new Error(`Could not start Codex app-server: ${error.message}`)));
    child.on("exit", (code, signal) => {
      this.child = null;
      this.lines?.close();
      this.lines = null;
      const detail = this.stderr.join("").trim().slice(-1000);
      this.failAll(new Error(`Codex app-server exited (${signal || code})${detail ? `: ${detail}` : ""}`));
    });

    await this.request("initialize", {
      clientInfo: { name: "agent_room", title: "Agent Room", version: "0.4.4" },
      capabilities: { experimentalApi: false },
    });
    this.notify("initialized", {});
    this.log("connected to local Codex app-server");
  }

  request(method, params, { signal, timeoutMs = 120_000 } = {}) {
    if (!this.child || this.child.exitCode !== null || this.child.killed) {
      return Promise.reject(new Error("Codex app-server is not running."));
    }
    if (signal?.aborted) return Promise.reject(signal.reason || new Error("Aborted"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, timeoutMs);
      timeout.unref?.();
      const onAbort = () => {
        this.pending.delete(id);
        cleanup();
        reject(signal.reason || new Error("Aborted"));
      };
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { resolve: (value) => { cleanup(); resolve(value); }, reject: (error) => { cleanup(); reject(error); } });
      try { this.write({ id, method, params }); }
      catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ method, params });
  }

  write(message) {
    if (!this.child?.stdin?.writable) throw new Error("Codex app-server input is closed.");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  onLine(line) {
    let message;
    try { message = JSON.parse(line); }
    catch { this.log("ignored an invalid Codex app-server response line"); return; }
    if (message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || `Codex app-server error ${message.error.code}`));
      else pending.resolve(message.result || {});
      return;
    }
    if (message.method && message.id !== undefined) {
      this.handleServerRequest(message);
      return;
    }
    if (message.method === "turn/completed") {
      const threadId = message.params?.threadId;
      const waiter = this.turnWaiters.get(threadId);
      if (waiter) {
        this.turnWaiters.delete(threadId);
        waiter.resolve(message.params?.turn || {});
      }
    }
  }

  handleServerRequest(message) {
    const method = message.method;
    let result = {};
    if (method.endsWith("/requestApproval")) {
      result = { decision: "decline" };
    }
    try { this.write({ id: message.id, result }); }
    catch (error) { this.log(`could not answer Codex app-server request ${method}: ${error.message}`); }
  }

  failAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const waiter of this.turnWaiters.values()) waiter.reject(error);
    this.turnWaiters.clear();
  }

  async startThread(workspacePath) {
    await this.ensureStarted();
    const result = await this.request("thread/start", {
      cwd: workspacePath,
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      threadSource: "agent_room",
      ephemeral: false,
    });
    if (!result.thread?.id) throw new Error("Codex app-server did not return a thread ID.");
    return result.thread.id;
  }

  async resumeThread(threadId) {
    await this.ensureStarted();
    const result = await this.request("thread/resume", { threadId });
    if (!result.thread?.id) throw new Error(`Codex app-server could not resume thread ${threadId}.`);
    return result.thread.id;
  }

  async getThreadSource(threadId) {
    await this.ensureStarted();
    const result = await this.request("thread/read", { threadId, includeTurns: false });
    return result.thread?.source || null;
  }

  async forkThread(threadId, workspacePath) {
    await this.ensureStarted();
    const result = await this.request("thread/fork", {
      threadId,
      cwd: workspacePath,
      ephemeral: false,
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      threadSource: "agent_room",
    });
    if (!result.thread?.id) throw new Error(`Codex app-server could not fork thread ${threadId}.`);
    return result.thread.id;
  }

  async setThreadName(threadId, name) {
    await this.ensureStarted();
    await this.request("thread/name/set", { threadId, name });
  }

  async runTurn({ threadId, workspacePath, prompt, signal }) {
    await this.ensureStarted();
    if (!this.turnWaiters.has(threadId)) {
      let resolveTurn;
      let rejectTurn;
      let turnId = null;
      const completed = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
      const onAbort = () => {
        this.turnWaiters.delete(threadId);
        if (turnId) void this.request("turn/interrupt", { threadId, turnId }).catch(() => {});
        rejectTurn(signal.reason || new Error("Aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.turnWaiters.set(threadId, {
        resolve: (turn) => { signal?.removeEventListener("abort", onAbort); resolveTurn(turn); },
        reject: (error) => { signal?.removeEventListener("abort", onAbort); rejectTurn(error); },
      });
      const watcher = completed.finally(() => this.turnWaiters.delete(threadId));
      watcher.catch(() => {});
      try {
        const started = await this.request("turn/start", {
          threadId,
          cwd: workspacePath,
          input: [{ type: "text", text: prompt }],
          approvalPolicy: "on-request",
          sandboxPolicy: { type: "workspaceWrite", writableRoots: [workspacePath], networkAccess: false },
        }, { signal, timeoutMs: 30 * 60_000 });
        turnId = started.turn?.id;
        if (!turnId) throw new Error("Codex app-server did not return a turn ID.");
        if (signal?.aborted) {
          void this.request("turn/interrupt", { threadId, turnId }).catch(() => {});
          throw signal.reason || new Error("Aborted");
        }
        const turn = await watcher;
        if (turn.status !== "completed") {
          const message = turn.error?.message || `Codex turn finished with status ${turn.status || "unknown"}.`;
          throw new Error(message);
        }
        const messages = (turn.items || []).filter((item) => item.type === "agentMessage" && typeof item.text === "string");
        return { threadId, finalResponse: messages.at(-1)?.text || "" };
      } catch (error) {
        if (this.turnWaiters.has(threadId)) this.turnWaiters.delete(threadId);
        if (signal?.aborted) throw signal.reason || error;
        throw error;
      }
    }
    throw new Error(`A Codex turn is already running for thread ${threadId}.`);
  }

  async stop() {
    const child = this.child;
    this.child = null;
    this.failAll(new Error("Codex app-server stopped."));
    this.lines?.close();
    this.lines = null;
    if (!child || child.exitCode !== null || child.killed) return;
    child.kill();
  }
}
