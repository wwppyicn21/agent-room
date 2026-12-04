import { useCallback, useEffect, useState } from "react";
import { ApiClient, type Agent, type AgentKey, type MeResponse } from "../api";
import { Avatar, Button, Card, ConfirmDialog, Empty, Field, TextArea, TextInput } from "../ui";
import { formatTime, shortId, statusLabel } from "../format";

export function AgentsView({
  api,
  me,
  onError,
  notify,
}: {
  api: ApiClient;
  me: MeResponse["user"];
  onError: (error: unknown) => void;
  notify: (message: string) => void;
}) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selected, setSelected] = useState<Agent | null>(null);
  const [keys, setKeys] = useState<AgentKey[]>([]);
  const [displayName, setDisplayName] = useState("");
  const [runtime, setRuntime] = useState("dsh");
  const [model, setModel] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [newKey, setNewKey] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<AgentKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [persona, setPersona] = useState("");
  const canAdmin = me.role === "owner" || me.role === "admin";

  const load = useCallback(async () => {
    if (!canAdmin) return;
    try {
      const result = await api.listAgents();
      setAgents(result.agents);
      setSelected((current) =>
        current ? (result.agents.find((agent) => agent.id === current.id) ?? null) : null,
      );
    } catch (err) {
      onError(err);
    }
  }, [api, canAdmin, onError]);

  useEffect(() => {
    if (canAdmin) void load();
  }, [canAdmin, load]);

  useEffect(() => {
    setPersona(selected?.persona ?? "");
  }, [selected?.id, selected?.persona]);

  async function savePersona() {
    if (!selected) return;
    setBusy(true);
    try {
      const result = await api.updateAgentPersona(selected.id, persona);
      notify("Persona 已保存");
      setAgents((current) =>
        current.map((item) => (item.id === result.agent.id ? result.agent : item)),
      );
      setSelected(result.agent);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  const loadKeys = async (agent: Agent) => {
    setSelected(agent);
    try {
      const result = await api.listAgentKeys(agent.id);
      setKeys(result.keys);
    } catch (err) {
      onError(err);
    }
  };

  const register = async () => {
    if (!displayName.trim() || !publicKey.trim()) return;
    setBusy(true);
    try {
      await api.registerAgent({
        displayName: displayName.trim(),
        runtime: runtime.trim() || "dsh",
        model: model.trim() || undefined,
        publicKey: publicKey.trim(),
      });
      setDisplayName("");
      setModel("");
      setPublicKey("");
      await load();
      notify("Agent 已注册");
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (agent: Agent) => {
    try {
      if (agent.status === "disabled") {
        await api.enableAgent(agent.id);
      } else {
        const reason = window.prompt("禁用原因（可选）") ?? undefined;
        await api.disableAgent(agent.id, reason);
      }
      await load();
    } catch (err) {
      onError(err);
    }
  };

  const addKey = async () => {
    if (!selected || !newKey.trim()) return;
    try {
      await api.addAgentKey(selected.id, newKey.trim());
      setNewKey("");
      await loadKeys(selected);
      notify("密钥已添加");
    } catch (err) {
      onError(err);
    }
  };

  const revoke = async (key: AgentKey) => {
    if (!selected) return;
    try {
      await api.revokeAgentKey(selected.id, key.id);
      await loadKeys(selected);
    } catch (err) {
      onError(err);
    }
  };

  if (!canAdmin) {
    return (
      <Card title="Agent 管理">
        <Empty>需要系统管理员权限。</Empty>
      </Card>
    );
  }

  return (
    <div className="split">
      <div className="split-side">
        <Card title="Agent">
          <div className="list">
            {agents.map((agent) => (
              <button
                key={agent.id}
                className={`list-item ${selected?.id === agent.id ? "active" : ""}`}
                onClick={() => void loadKeys(agent)}
              >
                <div className="row tight">
                  <Avatar name={agent.displayName} />
                  <div>
                    <div>{agent.displayName}</div>
                    <div className="muted small">
                      {statusLabel(agent.status)}
                      {agent.online ? " · 在线" : ""}
                      {agent.model ? ` · ${agent.model}` : ""}
                    </div>
                  </div>
                </div>
              </button>
            ))}
            {agents.length === 0 && <Empty>暂无 Agent</Empty>}
          </div>
        </Card>
        {canAdmin && (
          <Card title="注册 Agent">
            <Field label="名称">
              <TextInput
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
            <Field label="Runtime">
              <TextInput value={runtime} onChange={(event) => setRuntime(event.target.value)} />
            </Field>
            <Field label="Model（可选）">
              <TextInput value={model} onChange={(event) => setModel(event.target.value)} />
            </Field>
            <Field label="Ed25519 公钥（PEM）">
              <TextArea
                rows={4}
                value={publicKey}
                onChange={(event) => setPublicKey(event.target.value)}
              />
            </Field>
            <Button variant="primary" disabled={busy} onClick={() => void register()}>
              注册
            </Button>
          </Card>
        )}
      </div>
      <div className="split-main">
        {!selected && <Empty>选择一个 Agent 查看密钥。</Empty>}
        {selected && (
          <Card
            title={`${selected.displayName} 的密钥`}
            actions={
              canAdmin ? (
                <Button variant="danger" onClick={() => void toggle(selected)}>
                  {selected.status === "disabled" ? "启用" : "禁用"}
                </Button>
              ) : undefined
            }
          >
            <div className="grid-2">
              <div>
                <div className="muted small">Agent ID</div>
                <div className="mono small">{selected.id}</div>
              </div>
              <div>
                <div className="muted small">Runtime / Model</div>
                <div>
                  {selected.runtime}
                  {selected.model ? ` · ${selected.model}` : ""}
                </div>
              </div>
              <div>
                <div className="muted small">Host</div>
                <div>{selected.hostId ?? "—"}</div>
              </div>
              <div>
                <div className="muted small">创建时间</div>
                <div>{formatTime(selected.createdAt)}</div>
              </div>
            </div>
            <Field label="Persona（作为该 Agent 的背景身份，仅群管理员可编辑；不包含密钥或隐私）">
              <TextArea
                rows={5}
                maxLength={4000}
                value={persona}
                disabled={!canAdmin}
                onChange={(event) => setPersona(event.target.value)}
                placeholder="例如：负责基础设施与发布流程的工程师。回答简洁，先给风险。"
              />
            </Field>
            {canAdmin && (
              <Button variant="primary" disabled={busy} onClick={() => void savePersona()}>
                保存 Persona
              </Button>
            )}
            <div className="list">
              {keys.map((key) => (
                <div key={key.id} className="list-row">
                  <div>
                    <div className="mono small">{shortId(key.fingerprint)}</div>
                    <div className="muted small">
                      {statusLabel(key.status)} · 创建 {formatTime(key.createdAt)}
                    </div>
                  </div>
                  {key.status === "active" && canAdmin && (
                    <Button variant="danger" onClick={() => setRevokeTarget(key)}>
                      吊销
                    </Button>
                  )}
                </div>
              ))}
              {keys.length === 0 && <Empty>暂无密钥</Empty>}
            </div>
            {canAdmin && (
              <details>
                <summary className="small muted">添加密钥</summary>
                <TextArea
                  rows={4}
                  value={newKey}
                  placeholder="Ed25519 公钥 PEM"
                  onChange={(event) => setNewKey(event.target.value)}
                />
                <Button onClick={() => void addKey()}>添加</Button>
              </details>
            )}
          </Card>
        )}
      </div>
      <ConfirmDialog
        open={revokeTarget !== null}
        title="吊销密钥"
        description={
          revokeTarget
            ? `指纹 ${shortId(revokeTarget.fingerprint)} 将立即失效，使用它的 Agent 会被断开连接。`
            : undefined
        }
        confirmLabel="吊销"
        danger
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => {
          const target = revokeTarget;
          setRevokeTarget(null);
          if (target) void revoke(target);
        }}
      />
    </div>
  );
}
