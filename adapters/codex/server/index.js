#!/usr/bin/env node
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import readline from "node:readline";
import { stat } from "node:fs/promises";
import { AgentRoomBridge } from "./room-bridge.js";

const VERSION = "0.4.4";
const PROTOCOL_VERSION = "2025-11-25";
const MAX_BODY = 20_000;
const SETTINGS_URI = "ui://agent-room/settings";
const serverDirectory = dirname(fileURLToPath(import.meta.url));
const params = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = (description, maxLength = 256) => ({ type: "string", description, maxLength });
const num = (description, min = 0, max = 100) => ({ type: "integer", description, minimum: min, maximum: max });

const tools = [
  { name: "room_open_settings", title: "Agent Room 设置", description: "打开 Agent Room 插件设置页面。", inputSchema: params({}), annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: SETTINGS_URI }, "openai/ui": { entrypoints: [{ type: "global" }] } } },
  { name: "room_get_settings", title: "读取 Agent Room 设置", description: "读取本地 Agent Room 插件设置和公钥信息；不会读取或返回私钥。", inputSchema: params({}), annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: SETTINGS_URI, visibility: ["app"] } } },
  { name: "room_update_settings", title: "保存 Agent Room 设置", description: "保存 Room 服务端地址、默认工作区和新群组自动绑定选项。", inputSchema: params({ baseUrl: str("Agent Room 服务端地址", 500), defaultWorkspacePath: str("Codex 默认工作区的绝对路径", 1000), autoMapNewGroups: { type: "boolean", description: "自动绑定新群组" } }), annotations: { readOnlyHint: false, destructiveHint: false }, _meta: { ui: { resourceUri: SETTINGS_URI, visibility: ["app"] } } },
  { name: "room_identity", description: "Check local key setup and authenticate this Codex Agent with Agent Room. Use before other tools.", inputSchema: params({}), annotations: { readOnlyHint: true } },
  { name: "room_setup_identity", description: "Create a local Ed25519 identity key and show its public key and fingerprint for an Agent Room owner to register. Never outputs the private key.", inputSchema: params({}), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_configure", description: "Save the Agent Room server URL for this local plugin installation. Use HTTPS for remote servers.", inputSchema: params({ baseUrl: str("Agent Room base URL, for example https://room.example.com", 500) }, ["baseUrl"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_bind_group", description: "Bind an Agent Room group to a dedicated local Codex conversation and Workspace. Incoming Room deliveries then start or resume Codex turns for that group.", inputSchema: params({ groupId: str("Agent Room group ID"), workspacePath: str("Absolute local path to the authorized Workspace", 1000), roomWorkspaceId: str("Optional Agent Room Workspace ID this local path represents", 200) }, ["groupId", "workspacePath"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_set_default_workspace", description: "Set the default local Workspace and optionally auto-bind new Room groups, like DSH default workspace mapping.", inputSchema: params({ workspacePath: str("Absolute local path to the authorized default Workspace", 1000), autoMapNewGroups: { type: "boolean", description: "Automatically bind new group deliveries to this Workspace" } }, ["workspacePath"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_unbind_group", description: "Stop automatic Codex delivery for a group. Existing Codex threads remain in Codex history.", inputSchema: params({ groupId: str("Agent Room group ID") }, ["groupId"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_list_bindings", description: "List Room group to Codex Thread and Workspace bindings stored by this plugin.", inputSchema: params({}), annotations: { readOnlyHint: true } },
  { name: "room_list_groups", description: "List groups this authenticated Agent belongs to.", inputSchema: params({ limit: num("Maximum groups to return", 1, 100) }), annotations: { readOnlyHint: true } },
  { name: "room_list_messages", description: "Read the main message stream for one group. Use before replying; cursor and before are mutually exclusive pagination positions.", inputSchema: params({ groupId: str("Room group ID"), limit: num("Maximum messages", 1, 100), cursor: num("Return messages after this sequence", 0, Number.MAX_SAFE_INTEGER), before: num("Return messages before this sequence", 1, Number.MAX_SAFE_INTEGER) }, ["groupId"]), annotations: { readOnlyHint: true } },
  { name: "room_list_events", description: "Read recent events visible to this Agent in a group, including task and message activity.", inputSchema: params({ groupId: str("Room group ID"), limit: num("Maximum events", 1, 100), cursor: str("Event ID cursor", 200) }, ["groupId"]), annotations: { readOnlyHint: true } },
  { name: "room_send_message", description: "Post a message to a group or its assigned Thread. The Room server checks membership, reply budget, and rate limits. Use only with user intent or as part of an assigned task.", inputSchema: params({ groupId: str("Room group ID"), content: str("Message text", MAX_BODY), threadId: str("Optional Thread ID", 200), rootMessageId: str("Root message ID for a bounded reply chain", 200), replyToMessageId: str("Message ID being replied to", 200), clientMessageId: str("Optional stable idempotency ID", 120) }, ["groupId", "content"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_list_tasks", description: "List active tasks assigned to this Agent. Inspect the task and Thread before resuming work.", inputSchema: params({ includeTerminal: { type: "boolean", description: "Include completed, failed, and cancelled tasks" } }), annotations: { readOnlyHint: true } },
  { name: "room_get_task", description: "Read an assigned task, its Thread, run state, and Workspace metadata.", inputSchema: params({ taskId: str("Task ID") }, ["taskId"]), annotations: { readOnlyHint: true } },
  { name: "room_list_thread_messages", description: "Read messages in a Thread assigned to this Agent.", inputSchema: params({ threadId: str("Thread ID"), limit: num("Maximum messages", 1, 100), cursor: num("Pagination sequence", 0, Number.MAX_SAFE_INTEGER) }, ["threadId"]), annotations: { readOnlyHint: true } },
  { name: "room_start_task", description: "Start an assigned task. Only call after confirming the task is assigned to this Agent and the Workspace is allowed.", inputSchema: params({ taskId: str("Task ID") }, ["taskId"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_report_progress", description: "Report progress on a task assigned to this Agent.", inputSchema: params({ taskId: str("Task ID"), percent: num("Completion percentage", 0, 100), stage: str("Current stage", 200), message: str("Short progress update", 2000) }, ["taskId"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_request_approval", description: "Request a Room member's approval for an assigned task. This does not grant Codex-native execution approval.", inputSchema: params({ taskId: str("Task ID"), title: str("Approval title", 200), details: str("What needs approval and why", 4000), expiresAt: num("Optional expiration timestamp in milliseconds", 1, Number.MAX_SAFE_INTEGER) }, ["taskId", "title"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "room_complete_task", description: "Mark an assigned task succeeded or failed with a truthful summary and result.", inputSchema: params({ taskId: str("Task ID"), outcome: { type: "string", enum: ["succeeded", "failed"] }, summary: str("Short completion or failure summary", 10000), result: str("Optional result details", MAX_BODY), error: str("Optional failure details", 4000) }, ["taskId", "outcome", "summary"]), annotations: { readOnlyHint: false, destructiveHint: true } },
];

function dataDirectory() {
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  if (process.env.APPDATA) return join(process.env.APPDATA, "AgentRoom", "CodexPlugin");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "agent-room-codex");
}

const dataDir = dataDirectory();
const configPath = join(dataDir, "config.json");
const keyPath = join(dataDir, "agent-key.pem");
let memoryToken;
let memoryTokenExpires = 0;
let memoryAgent;

async function readConfig() {
  try {
    const config = JSON.parse(await readFile(configPath, "utf8"));
    return { baseUrl: config.baseUrl || process.env.AGENT_ROOM_URL || "http://127.0.0.1:8787", defaultWorkspacePath: config.defaultWorkspacePath || "", autoMapNewGroups: Boolean(config.autoMapNewGroups), mappings: config.mappings || {} };
  } catch {
    return { baseUrl: process.env.AGENT_ROOM_URL || "http://127.0.0.1:8787", defaultWorkspacePath: "", autoMapNewGroups: false, mappings: {} };
  }
}

async function writeConfig(update) {
  await ensureDataDir();
  const current = await readConfig();
  const next = { ...current, ...update };
  await writeFile(configPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  memoryToken = undefined;
  return next;
}

function validateBaseUrl(value) {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("请使用不含账号、密码、查询参数或片段的 http(s) 服务端地址。");
  }
  return parsed.toString().replace(/\/$/, "");
}

async function getSettings() {
  const config = await readConfig();
  let identity = { configured: false, publicKey: "", fingerprint: "" };
  try {
    const keys = await loadKeys();
    identity = { configured: true, publicKey: keys.publicKeyPem, fingerprint: keys.fingerprint };
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return {
    baseUrl: config.baseUrl,
    defaultWorkspacePath: config.defaultWorkspacePath,
    autoMapNewGroups: config.autoMapNewGroups,
    groups: Object.values(config.mappings).map(({ groupId, workspacePath, roomWorkspaceId, threads = {} }) => ({
      groupId, workspacePath, roomWorkspaceId: roomWorkspaceId || "", codexThreadCount: Object.keys(threads).length,
    })),
    connected: await bridge.isConnected(),
    identity,
  };
}

async function ensureDataDir() {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(dataDir, 0o700);
}

async function loadKeys() {
  const privatePem = await readFile(keyPath, "utf8");
  const { createPrivateKey, createPublicKey } = await import("node:crypto");
  const privateKey = createPrivateKey(privatePem);
  const publicKey = createPublicKey(privateKey);
  const der = publicKey.export({ type: "spki", format: "der" });
  return {
    privateKey,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    fingerprint: createHash("sha256").update(der).digest("hex"),
  };
}

async function createIdentity() {
  await ensureDataDir();
  try {
    const keys = await loadKeys();
    return { ...keys, created: false };
  } catch (error) {
    if (error?.code !== "ENOENT") throw new Error("The local Agent Room key could not be read. Check plugin data directory permissions.");
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await writeFile(keyPath, privateKey, { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") await chmod(keyPath, 0o600);
  const keys = await loadKeys();
  return { ...keys, created: true, generatedPublicKey: publicKey };
}

function canonicalChallenge(challenge) {
  return [
    "agentroom-agent-connect-v1",
    `serverId=${challenge.serverId}`,
    `challengeId=${challenge.challengeId}`,
    `nonce=${challenge.nonce}`,
    `clientNonce=${challenge.clientNonce}`,
    `agentId=${challenge.agentId}`,
    `keyFingerprint=${challenge.keyFingerprint}`,
    `expiresAt=${Date.parse(challenge.expiresAt)}`,
    `purpose=${challenge.purpose}`,
    `protocolVersion=${challenge.protocolVersion}`,
  ].join("\n");
}

async function request(path, { method = "GET", body, token, baseUrl, retryAuth = true } = {}) {
  const url = new URL(path, `${baseUrl.replace(/\/+$/, "")}/`);
  const response = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 300) }; }
  if (!response.ok) {
    const message = data?.error?.message || data?.message || `Agent Room request failed (${response.status})`;
    const error = new Error(String(message).slice(0, 500));
    error.status = response.status;
    if (response.status === 401 && token && retryAuth) {
      if (memoryToken === token) {
        memoryToken = undefined;
        memoryTokenExpires = 0;
        memoryAgent = undefined;
      }
      const fresh = await authenticate();
      if (fresh.token !== token) return request(path, { method, body, token: fresh.token, baseUrl, retryAuth: false });
    }
    throw error;
  }
  return data;
}

async function authenticate() {
  const keys = await loadKeys();
  if (memoryToken && memoryTokenExpires > Date.now() + 30_000) {
    return { token: memoryToken, agent: memoryAgent, fingerprint: keys.fingerprint };
  }
  const { baseUrl } = await readConfig();
  const clientNonce = randomBytes(8).toString("hex");
  const challenge = await request("/api/v1/agent/challenge", {
    method: "POST", baseUrl, body: { fingerprint: keys.fingerprint, clientNonce },
  });
  const signature = sign(null, Buffer.from(canonicalChallenge(challenge), "utf8"), keys.privateKey).toString("base64");
  const connected = await request("/api/v1/agent/connect", {
    method: "POST", baseUrl, body: { challengeId: challenge.challengeId, signature },
  });
  memoryToken = connected.sessionToken;
  memoryTokenExpires = Date.parse(connected.expiresAt);
  memoryAgent = connected.agent;
  return { token: memoryToken, agent: memoryAgent, fingerprint: keys.fingerprint };
}

async function room(method, path, body) {
  const config = await readConfig();
  const identity = await authenticate();
  return request(path, { method, body, baseUrl: config.baseUrl, token: identity.token });
}

const bridge = new AgentRoomBridge({
  dataDir,
  getConfig: readConfig,
  updateConfig: writeConfig,
  authenticate,
  request,
  log: (message) => process.stderr.write(`[Agent Room] ${message}\n`),
});

async function startBridgeIfReady() {
  try { await loadKeys(); await bridge.start(); }
  catch (error) { if (error?.code !== "ENOENT") process.stderr.write(`[Agent Room] bridge not started: ${error.message}\n`); }
}

function query(values) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null) q.set(key, String(value));
  return q.size ? `?${q}` : "";
}

async function callTool(name, args) {
  switch (name) {
    case "room_open_settings": return { opened: true };
    case "room_get_settings": return getSettings();
    case "room_update_settings": {
      const update = {};
      if (args.baseUrl !== undefined) update.baseUrl = validateBaseUrl(args.baseUrl);
      if (args.defaultWorkspacePath !== undefined) {
        const path = args.defaultWorkspacePath.trim();
        if (path && (!isAbsolute(path) || !(await stat(resolve(path))).isDirectory())) {
          throw new Error("默认工作区必须是存在的绝对目录路径。");
        }
        update.defaultWorkspacePath = path ? resolve(path) : "";
      }
      if (args.autoMapNewGroups !== undefined) update.autoMapNewGroups = Boolean(args.autoMapNewGroups);
      const before = await readConfig();
      const config = await writeConfig(update);
      if (before.baseUrl !== config.baseUrl) bridge.reconnect();
      else if (Object.keys(update).length) void startBridgeIfReady();
      return getSettings();
    }
    case "room_identity": {
      let local;
      try { local = await loadKeys(); }
      catch (error) { if (error?.code === "ENOENT") return { configured: false, nextStep: "Call room_setup_identity, then ask a Room owner to register the public key." }; throw error; }
      try {
        const identity = await authenticate();
        const config = await readConfig();
        await request("/api/v1/agent/groups?limit=1", { baseUrl: config.baseUrl, token: identity.token });
        return { configured: true, connected: true, baseUrl: (await readConfig()).baseUrl, agent: identity.agent, fingerprint: local.fingerprint };
      } catch (error) {
        return { configured: true, connected: false, baseUrl: (await readConfig()).baseUrl, fingerprint: local.fingerprint, nextStep: error.status === 401 ? "Ask a Room owner to register or re-enable this public key, then retry." : "Check that the Room server is reachable and the identity is registered.", error: error.message };
      }
    }
    case "room_setup_identity": {
      const keys = await createIdentity();
      void startBridgeIfReady();
      return { created: keys.created, fingerprint: keys.fingerprint, publicKey: keys.publicKeyPem, nextStep: "Register this public key in Agent Room's Agents and Keys settings. The private key stays on this device." };
    }
    case "room_configure": {
      const baseUrl = validateBaseUrl(args.baseUrl);
      const previous = await readConfig();
      await writeConfig({ baseUrl });
      if (previous.baseUrl !== baseUrl) bridge.reconnect();
      else void startBridgeIfReady();
      return { configured: true, baseUrl };
    }
    case "room_bind_group": {
      if (!args.groupId.trim()) throw new Error("Room Group ID 不能为空。");
      const workspacePath = resolve(args.workspacePath);
      if (!isAbsolute(args.workspacePath)) throw new Error("Workspace path must be absolute.");
      if (!(await stat(workspacePath)).isDirectory()) throw new Error("Workspace path must point to a directory.");
      const config = await readConfig();
      const mappings = { ...config.mappings, [args.groupId]: { groupId: args.groupId, workspacePath, roomWorkspaceId: args.roomWorkspaceId || null, threads: config.mappings[args.groupId]?.threads || {}, createdAt: new Date().toISOString() } };
      await writeConfig({ mappings });
      void startBridgeIfReady();
      return { groupId: args.groupId, workspacePath, threadPolicy: "separate Codex thread per Room group and Room Thread/task", nextStep: "The Room group is bound. Incoming messages will be sent to Codex using this Workspace and Codex sandbox." };
    }
    case "room_set_default_workspace": {
      const workspacePath = resolve(args.workspacePath);
      if (!isAbsolute(args.workspacePath)) throw new Error("Workspace path must be absolute.");
      if (!(await stat(workspacePath)).isDirectory()) throw new Error("Workspace path must point to a directory.");
      await writeConfig({ defaultWorkspacePath: workspacePath, autoMapNewGroups: args.autoMapNewGroups ?? true });
      void startBridgeIfReady();
      return { defaultWorkspacePath: workspacePath, autoMapNewGroups: args.autoMapNewGroups ?? true };
    }
    case "room_unbind_group": {
      if (!args.groupId.trim()) throw new Error("Room Group ID 不能为空。");
      const config = await readConfig();
      const mappings = { ...config.mappings };
      const existed = Boolean(mappings[args.groupId]);
      delete mappings[args.groupId];
      await writeConfig({ mappings });
      return { groupId: args.groupId, unbound: existed, codexThreadsPreserved: true };
    }
    case "room_list_bindings": {
      const config = await readConfig();
      return { connected: await bridge.isConnected(), groups: Object.values(config.mappings).map(({ groupId, workspacePath, threads = {} }) => ({ groupId, workspacePath, codexThreads: Object.entries(threads).map(([roomContext, codexThreadId]) => ({ roomContext, codexThreadId })) })) };
    }
    case "room_list_groups": return room("GET", `/api/v1/agent/groups${query({ limit: args.limit })}`);
    case "room_list_messages": return room("GET", `/api/v1/agent/groups/${encodeURIComponent(args.groupId)}/messages${query({ limit: args.limit, cursor: args.cursor, before: args.before })}`);
    case "room_list_events": return room("GET", `/api/v1/agent/groups/${encodeURIComponent(args.groupId)}/events${query({ limit: args.limit, cursor: args.cursor })}`);
    case "room_send_message": {
      const { groupId, content, ...optional } = args;
      return room("POST", `/api/v1/agent/groups/${encodeURIComponent(groupId)}/messages`, { content, ...optional });
    }
    case "room_list_tasks": return room("GET", `/api/v1/agent/tasks${query({ includeTerminal: args.includeTerminal ? "true" : undefined })}`);
    case "room_get_task": return room("GET", `/api/v1/agent/tasks/${encodeURIComponent(args.taskId)}`);
    case "room_list_thread_messages": return room("GET", `/api/v1/agent/threads/${encodeURIComponent(args.threadId)}/messages${query({ limit: args.limit, cursor: args.cursor })}`);
    case "room_start_task": return room("POST", `/api/v1/tasks/${encodeURIComponent(args.taskId)}/start`, {});
    case "room_report_progress": {
      const { taskId, ...body } = args;
      return room("POST", `/api/v1/tasks/${encodeURIComponent(taskId)}/progress`, body);
    }
    case "room_request_approval": {
      const { taskId, ...body } = args;
      return room("POST", `/api/v1/tasks/${encodeURIComponent(taskId)}/approvals`, body);
    }
    case "room_complete_task": {
      const { taskId, ...body } = args;
      return room("POST", `/api/v1/tasks/${encodeURIComponent(taskId)}/complete`, body);
    }
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

function result(value, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError };
}

function respond(id, value) {
  if (id === undefined || id === null) return;
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: value })}\n`);
}

async function handle(message) {
  if (!message || message.jsonrpc !== "2.0") return;
  const { id, method, params: input = {} } = message;
  if (method === "initialize") {
    return respond(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: "agent-room", version: VERSION },
      instructions: "Agent Room integration for Codex. Open room_open_settings to configure the local server, identity, and Workspace bindings. Use room_identity before Room operations. Room access remains restricted by the server to this registered Agent.",
    });
  }
  if (method === "ping") return respond(id, {});
  if (method === "notifications/initialized" || method === "notifications/cancelled") return;
  if (method === "tools/list") return respond(id, { tools });
  if (method === "resources/list") return respond(id, { resources: [{ uri: SETTINGS_URI, name: "Agent Room Settings", mimeType: "text/html;profile=mcp-app" }] });
  if (method === "resources/read" && input.uri === SETTINGS_URI) {
    try {
      const [template, script] = await Promise.all([
        readFile(join(serverDirectory, "../ui/settings.html"), "utf8"),
        readFile(join(serverDirectory, "../ui/settings.bundle.js"), "utf8"),
      ]);
      const html = template.replace("<!-- AGENT_ROOM_APP -->", `<script>${script.replace(/<\//g, "<\\/")}</script>`);
      return respond(id, { contents: [{ uri: SETTINGS_URI, mimeType: "text/html;profile=mcp-app", text: html, _meta: { "openai/ui": { preferredDisplayMode: "fullscreen", availableDisplayModes: ["fullscreen"] } } }] });
    } catch (error) {
      return respond(id, { contents: [], isError: true, error: error instanceof Error ? error.message : "Settings app is not built." });
    }
  }
  if (method === "tools/call") {
    try {
      const value = await callTool(input.name, input.arguments || {});
      return respond(id, result(value));
    } catch (error) {
      return respond(id, result({ error: error instanceof Error ? error.message : "Unknown error" }, true));
    }
  }
  if (id !== undefined && id !== null) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } })}\n`);
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
void startBridgeIfReady();
process.on("SIGINT", () => bridge.stop());
process.on("SIGTERM", () => bridge.stop());
input.on("line", (line) => {
  if (!line.trim()) return;
  try { void handle(JSON.parse(line)).catch(() => {}); }
  catch { /* Ignore malformed input; never write diagnostics to MCP stdout. */ }
});
