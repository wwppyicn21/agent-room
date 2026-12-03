import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentRoomBridge } from "../server/room-bridge.js";

async function makeBridge() {
  const dir = await mkdtemp(join(tmpdir(), "codex-bridge-test-"));
  const bridge = new AgentRoomBridge({
    dataDir: dir,
    getConfig: () => ({ roomBaseUrl: "http://127.0.0.1:1", agentToken: "agt_test" }),
    updateConfig: async () => {},
    authenticate: async () => ({ token: "agt_test" }),
    request: async () => ({}),
  });
  return { bridge, dir };
}

test("load creates an empty v1 state and save persists it atomically", async () => {
  const { bridge, dir } = await makeBridge();
  await bridge.load();
  assert.deepEqual(bridge.state, { version: 1, deliveries: {}, turns: {} });
  await bridge.save();
  const raw = JSON.parse(await readFile(join(dir, "bridge-state.json"), "utf8"));
  assert.equal(raw.version, 1);
  await rm(dir, { recursive: true, force: true });
});

test("load keeps delivery history and rejects an unreadable state file", async () => {
  const { bridge, dir } = await makeBridge();
  await writeFile(
    join(dir, "bridge-state.json"),
    JSON.stringify({ version: 1, deliveries: { evd_1: { state: "completed" } }, turns: {} }),
  );
  await bridge.load();
  assert.equal(bridge.state.deliveries.evd_1.state, "completed");
  await writeFile(join(dir, "bridge-state.json"), "{not-json");
  await assert.rejects(() => bridge.load(), /refusing to start/);
  await rm(dir, { recursive: true, force: true });
});

test("serialized saves never expose a partial JSON document", async () => {
  const { bridge, dir } = await makeBridge();
  await bridge.load();
  bridge.state.deliveries.evd_1 = { state: "completed" };
  bridge.state.deliveries.evd_2 = { state: "completed" };
  await Promise.all([bridge.save(), bridge.save(), bridge.save()]);
  const raw = await readFile(join(dir, "bridge-state.json"), "utf8");
  assert.doesNotThrow(() => JSON.parse(raw));
  await rm(dir, { recursive: true, force: true });
});
