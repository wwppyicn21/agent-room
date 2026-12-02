import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Agent Room Settings", version: "0.4.4" });
const $ = (id) => document.getElementById(id);
const notice = (message, error = false) => {
  $("notice").textContent = message;
  $("notice").style.color = error ? "#d43" : "";
};

async function call(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content?.find((item) => item.type === "text")?.text || "调用失败");
  const text = result.content?.find((item) => item.type === "text")?.text;
  return text ? JSON.parse(text) : {};
}

function render(settings) {
  $("baseUrl").value = settings.baseUrl || "";
  $("workspace").value = settings.defaultWorkspacePath || "";
  $("autoMap").checked = Boolean(settings.autoMapNewGroups);
  $("connection").textContent = settings.connected ? "桥接已连接" : "桥接未连接";
  const identity = settings.identity || {};
  $("identityState").textContent = identity.configured
    ? "本机身份密钥已就绪。请在 Room 中登记以下公钥。"
    : "尚未创建本机身份。生成后需由 Room 管理员登记公钥。";
  $("identityKey").hidden = !identity.configured;
  $("createKey").hidden = Boolean(identity.configured);
  $("fingerprint").textContent = identity.fingerprint || "";
  $("publicKey").textContent = identity.publicKey || "";
  const mappings = settings.groups || [];
  $("mappings").innerHTML = mappings.length ? "" : "<p>还没有群组绑定。</p>";
  for (const mapping of mappings) {
    const row = document.createElement("div");
    row.className = "mapping";
    const info = document.createElement("div");
    info.textContent = mapping.groupId;
    const path = document.createElement("small");
    path.textContent = `${mapping.workspacePath}${mapping.roomWorkspaceId ? ` · Room Workspace ${mapping.roomWorkspaceId}` : ""}`;
    info.append(path);
    const threads = document.createElement("small");
    threads.textContent = `${mapping.codexThreadCount || 0} 个 Codex 对话线程`;
    const remove = document.createElement("button");
    remove.className = "danger";
    remove.textContent = "解除绑定";
    remove.addEventListener("click", async () => {
      try { await call("room_unbind_group", { groupId: mapping.groupId }); await refresh(); notice("绑定已移除。"); }
      catch (error) { notice(error.message, true); }
    });
    row.append(info, threads, remove);
    $("mappings").append(row);
  }
}

async function refresh() { render(await call("room_get_settings")); }

$("save").addEventListener("click", async () => {
  try {
    await call("room_update_settings", {
      baseUrl: $("baseUrl").value.trim(),
      defaultWorkspacePath: $("workspace").value.trim(),
      autoMapNewGroups: $("autoMap").checked,
    });
    await refresh();
    notice("设置已保存。");
  } catch (error) { notice(error.message, true); }
});

$("check").addEventListener("click", async () => {
  try {
    const result = await call("room_identity");
    notice(result.connected ? `已连接：${result.agent?.displayName || result.agent?.id || "Agent"}` : (result.error || result.nextStep || "尚未连接"), !result.connected);
    await refresh();
  } catch (error) { notice(error.message, true); }
});

$("createKey").addEventListener("click", async () => {
  try { await call("room_setup_identity"); await refresh(); notice("身份已生成。请复制公钥并在 Room 管理页面登记。"); }
  catch (error) { notice(error.message, true); }
});

$("copyKey").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("publicKey").textContent); notice("公钥已复制。"); }
  catch { notice("复制失败，请手动复制公钥。", true); }
});

$("bind").addEventListener("click", async () => {
  try {
    await call("room_bind_group", {
      groupId: $("groupId").value.trim(),
      workspacePath: $("groupPath").value.trim(),
      ...( $("roomWorkspaceId").value.trim() ? { roomWorkspaceId: $("roomWorkspaceId").value.trim() } : {}),
    });
    $("groupId").value = "";
    $("groupPath").value = "";
    $("roomWorkspaceId").value = "";
    await refresh();
    notice("群组绑定已保存。");
  } catch (error) { notice(error.message, true); }
});

async function main() {
  await app.connect();
  try { await refresh(); }
  catch (error) { notice(error.message, true); }
}

void main();
