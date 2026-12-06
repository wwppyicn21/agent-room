import { useCallback, useEffect, useState } from "react";
import {
  ApiClient,
  type Agent,
  type AgentKey,
  type MeResponse,
  type PersonaTemplate,
  type PersonaVersion,
} from "../api";
import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  Field,
  Select,
  TextArea,
  TextInput,
} from "../ui";
import { formatTime, shortId, statusLabel } from "../format";
import { adapterCapability } from "../capability";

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
  const [versions, setVersions] = useState<PersonaVersion[]>([]);
  const [templates, setTemplates] = useState<PersonaTemplate[]>([]);
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);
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

  useEffect(() => {
    if (!canAdmin) return;
    void api
      .listPersonaTemplates()
      .then((result) => setTemplates(result.templates))
      .catch(onError);
  }, [api, canAdmin, onError]);

  const loadVersions = useCallback(
    async (agentId: string) => {
      try {
        const result = await api.listPersonaVersions(agentId);
        setVersions(result.versions);
      } catch (err) {
        onError(err);
      }
    },
    [api, onError],
  );

  useEffect(() => {
    if (selected) void loadVersions(selected.id);
    else setVersions([]);
  }, [selected?.id, loadVersions]);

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
      setPersona(result.agent.persona);
      await loadVersions(result.agent.id);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  const rollback = async () => {
    if (!selected || rollbackTarget === null) return;
    setBusy(true);
    try {
      const result = await api.rollbackPersona(selected.id, rollbackTarget);
      setSelected(result.agent);
      setPersona(result.agent.persona);
      await loadVersions(result.agent.id);
      notify(`已回滚到 v${rollbackTarget}（生成新版本）`);
      setRollbackTarget(null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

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
                      {" · "}
                      能力 {adapterCapability(agent.adapterCapabilities).level}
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
            {(() => {
              const capability = adapterCapability(selected.adapterCapabilities);
              return (
                <div className="stack">
                  <div className="row tight">
                    <Badge
                      tone={
                        capability.level === "A" ? "ok" : capability.level === "D" ? "warn" : "info"
                      }
                    >
                      Adapter 能力 {capability.level}
                    </Badge>
                    <span className="muted small">{capability.label}</span>
                  </div>
                  <div className="muted small">{capability.note}</div>
                  <div className="muted small">
                    deliveryModes: {capability.modes.length > 0 ? capability.modes.join(", ") : "—"}
                  </div>
                </div>
              );
            })()}
            <Field label="Persona 模板">
              <Select
                defaultValue=""
                onChange={(event) => {
                  const template = templates.find((item) => item.id === event.target.value);
                  if (template) setPersona(template.persona);
                }}
              >
                <option value="">选择一个模板…</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name} — {template.description}
                  </option>
                ))}
              </Select>
            </Field>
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
            <div className="stack">
              {versions.length === 0 && (
                <Empty>
                  {selected?.persona
                    ? "初始版本未记录（该 Persona 设置于版本功能上线前）；下次保存会生成 v1。"
                    : "暂无 Persona 版本"}
                </Empty>
              )}
              {versions.slice(0, 5).map((version) => (
                <div key={version.id} className="list-row">
                  <div>
                    <div>
                      v{version.version} {version.note ? `· ${version.note}` : ""}
                    </div>
                    <div className="muted small">
                      {formatTime(version.createdAt)} · {version.content.slice(0, 80)}
                    </div>
                  </div>
                  <Button onClick={() => setRollbackTarget(version.version)}>回滚</Button>
                </div>
              ))}
            </div>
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
        open={rollbackTarget !== null}
        title="回滚 Persona"
        description={`确定回滚到 v${rollbackTarget}？这会生成一个新版本，不会删除历史。`}
        confirmLabel="回滚"
        onCancel={() => setRollbackTarget(null)}
        onConfirm={() => {
          void rollback();
        }}
      />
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
