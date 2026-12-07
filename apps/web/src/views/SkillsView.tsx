import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient, Group, GroupAgent, Skill, SkillFile, SkillVersion, User } from "../api";
import { formatTime } from "../format";
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorBanner,
  Field,
  TextArea,
  TextInput,
} from "../ui";

export function SkillsView({
  api,
  group,
  me,
  onError,
  notify,
}: {
  api: ApiClient;
  group: Group;
  me: Pick<User, "role">;
  onError: (error: unknown) => void;
  notify: (message: string) => void;
}) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [agents, setAgents] = useState<GroupAgent[]>([]);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Skill | null>(null);
  const [preview, setPreview] = useState<Skill | null>(null);
  const [previewVersions, setPreviewVersions] = useState<SkillVersion[]>([]);
  const [previewFiles, setPreviewFiles] = useState<SkillFile[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState("");
  const [tags, setTags] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const groupIdRef = useRef(group.id);
  groupIdRef.current = group.id;
  const canManage =
    me.role === "owner" ||
    me.role === "admin" ||
    group.memberRole === "owner" ||
    group.memberRole === "admin";

  const load = useCallback(async () => {
    const groupId = group.id;
    try {
      const [skillResult, agentResult] = await Promise.all([
        api.listSkills(groupId),
        api.listGroupAgents(groupId),
      ]);
      if (groupIdRef.current !== groupId) return;
      setSkills(skillResult.skills);
      setAgents(agentResult.agents);
      setError(null);
    } catch (cause) {
      if (groupIdRef.current === groupId) onError(cause);
    }
  }, [api, group.id, onError]);

  useEffect(() => {
    setSkills([]);
    setAgents([]);
    setTag("");
    setCreating(false);
    void load();
  }, [load, group.id]);

  const allTags = useMemo(
    () => Array.from(new Set(skills.flatMap((skill) => skill.tags))).sort(),
    [skills],
  );
  const visible = skills.filter((skill) => {
    if (tag && !skill.tags.includes(tag)) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [skill.name, skill.description, skill.tags.join(" ")].some((value) =>
      value.toLowerCase().includes(needle),
    );
  });

  async function create() {
    if (!name.trim()) {
      setError("Skill 名称不能为空");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createSkill(group.id, {
        name,
        description,
        source: source || null,
        content,
        tags: tags
          .split(/[,，\s]+/)
          .map((value) => value.trim())
          .filter(Boolean),
      });
      setName("");
      setDescription("");
      setSource("");
      setTags("");
      setContent("");
      setCreating(false);
      notify("Skill 已创建");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建 Skill 失败");
    } finally {
      setBusy(false);
    }
  }

  async function publish(skill: Skill) {
    try {
      const result = await api.publishSkill(skill.id);
      notify(`已发布 v${result.version.version}`);
      await load();
    } catch (cause) {
      onError(cause);
    }
  }

  async function deprecate(skill: Skill) {
    try {
      await api.deprecateSkill(skill.id);
      notify("Skill 已弃用，Agent 将不再看到它");
      await load();
    } catch (cause) {
      onError(cause);
    }
  }

  async function remove(skill: Skill) {
    setPending(null);
    try {
      await api.deleteSkill(skill.id);
      notify("Skill 已删除");
      await load();
    } catch (cause) {
      onError(cause);
    }
  }

  async function assign(skill: Skill, agentId: string) {
    if (!agentId) return;
    try {
      await api.assignSkill(skill.id, agentId);
      notify("已分配给 Agent");
      await load();
    } catch (cause) {
      onError(cause);
    }
  }

  async function openPreview(skill: Skill) {
    setPreview(skill);
    try {
      const [versions, files] = await Promise.all([
        api.listSkillVersions(skill.id),
        api.listSkillFiles(skill.id),
      ]);
      setPreviewVersions(versions.versions);
      setPreviewFiles(files.files);
    } catch (cause) {
      onError(cause);
    }
  }

  async function unassign(skill: Skill, agentId: string) {
    try {
      await api.unassignSkill(skill.id, agentId);
      await load();
    } catch (cause) {
      onError(cause);
    }
  }

  return (
    <div className="skills-page">
      <div className="page-head">
        <div>
          <h2>{skills.length} skills</h2>
          <p className="muted">
            可复用的工作区指令；已发布并分配给 Agent 的 Skill
            会作为不可信背景注入，不会自动执行任务。
          </p>
        </div>
        {canManage && (
          <Button variant="primary" onClick={() => setCreating((value) => !value)}>
            {creating ? "关闭" : "创建 Skill"}
          </Button>
        )}
      </div>

      {error && <ErrorBanner message={error} onClose={() => setError(null)} />}

      {creating && canManage && (
        <Card title="新建 Skill">
          <div className="form-grid">
            <Field label="名称">
              <TextInput value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field label="来源（可选）">
              <TextInput
                value={source}
                placeholder="https://…"
                onChange={(event) => setSource(event.target.value)}
              />
            </Field>
            <Field label="标签（逗号分隔）">
              <TextInput
                value={tags}
                placeholder="arch, review"
                onChange={(event) => setTags(event.target.value)}
              />
            </Field>
            <Field label="描述">
              <TextInput
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
          </div>
          <Field label="指令内容">
            <TextArea
              rows={5}
              value={content}
              placeholder="Agent 执行任务时应遵循的说明…"
              onChange={(event) => setContent(event.target.value)}
            />
          </Field>
          <div className="form-actions">
            <Button variant="primary" disabled={busy} onClick={() => void create()}>
              保存
            </Button>
          </div>
        </Card>
      )}

      <div className="skill-filters">
        <TextInput
          value={query}
          placeholder="搜索名称、描述或标签"
          onChange={(event) => setQuery(event.target.value)}
        />
        <select value={tag} onChange={(event) => setTag(event.target.value)}>
          <option value="">全部标签</option>
          {allTags.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>

      {visible.length === 0 ? (
        <Card>
          <Empty>{skills.length === 0 ? "还没有 Skill。" : "没有匹配的 Skill。"}</Empty>
        </Card>
      ) : (
        <div className="skills-grid">
          {visible.map((skill) => (
            <Card key={skill.id} className="skill-card">
              <div className="skill-head">
                <span className="skill-avatar" aria-hidden="true">
                  Sk
                </span>
                <div>
                  <h3>
                    {skill.name}
                    <span className={`badge ${skill.status}`}>{skill.status}</span>
                    {skill.currentVersion > 0 && (
                      <span className="muted small"> v{skill.currentVersion}</span>
                    )}
                  </h3>
                  {skill.source && /^https?:\/\//i.test(skill.source) ? (
                    <a
                      className="skill-source"
                      href={skill.source}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {skill.source}
                    </a>
                  ) : skill.source ? (
                    <span className="skill-source">{skill.source}</span>
                  ) : (
                    <span className="muted small">Library skill</span>
                  )}
                </div>
              </div>
              {skill.tags.length > 0 && (
                <div className="tag-row">
                  {skill.tags.map((item) => (
                    <button
                      key={item}
                      className="tag"
                      onClick={() => setTag(item)}
                      title={`筛选 ${item}`}
                    >
                      #{item}
                    </button>
                  ))}
                </div>
              )}
              {skill.description && <p className="skill-description">{skill.description}</p>}
              <div className="skill-used">
                <span className="muted small">Used by</span>
                {skill.agents.length === 0 ? (
                  <span className="muted small">—</span>
                ) : (
                  skill.agents.map((agent) => (
                    <span key={agent.id} className="skill-agent">
                      <Avatar name={agent.displayName} kind="agent" size="sm" />
                      <span>{agent.displayName}</span>
                      {canManage && (
                        <button
                          className="link tiny"
                          onClick={() => void unassign(skill, agent.id)}
                          title="取消分配"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))
                )}
              </div>
              {canManage && (
                <div className="skill-actions">
                  <select
                    defaultValue=""
                    onChange={(event) => {
                      void assign(skill, event.target.value);
                      event.target.value = "";
                    }}
                  >
                    <option value="">分配 Agent…</option>
                    {agents
                      .filter((agent) => !skill.agents.some((item) => item.id === agent.id))
                      .map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.displayName}
                        </option>
                      ))}
                  </select>
                  {skill.status !== "published" && (
                    <button className="link" onClick={() => void publish(skill)}>
                      发布
                    </button>
                  )}
                  {skill.status === "published" && (
                    <button className="link" onClick={() => void deprecate(skill)}>
                      弃用
                    </button>
                  )}
                  <button className="link" onClick={() => void openPreview(skill)}>
                    预览
                  </button>
                  <button className="link danger-link" onClick={() => setPending(skill)}>
                    删除
                  </button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {preview && (
        <Card
          title={`预览：${preview.name}`}
          actions={<Button onClick={() => setPreview(null)}>关闭</Button>}
        >
          <div className="muted small">
            {preview.description || "(no description)"} · {preview.tags.join(", ") || "no tags"}
          </div>
          <h4>当前指令</h4>
          <pre className="preview-text">{preview.content || "(empty)"}</pre>
          <h4>版本</h4>
          {previewVersions.length === 0 && <Empty>还没有发布版本。</Empty>}
          {previewVersions.slice(0, 5).map((version) => (
            <div key={version.id} className="list-row">
              <div>
                <div>
                  v{version.version} · {version.metadataKnown ? version.name : "元数据未记录"}
                </div>
                <div className="muted small">
                  {formatTime(version.createdAt)} · {version.sizeBytes} bytes
                </div>
              </div>
              <span className="muted small">{version.bundleHash.slice(0, 12)}</span>
            </div>
          ))}
          <h4>文件</h4>
          {previewFiles.length === 0 && <Empty>没有附件。</Empty>}
          {previewFiles.map((file) => (
            <div key={file.id} className="list-row">
              <div>
                <div className="mono small">{file.path}</div>
                <div className="muted small">
                  {file.mimeType} · {file.sizeBytes} bytes · {file.sha256.slice(0, 12)}
                </div>
              </div>
            </div>
          ))}
        </Card>
      )}

      <ConfirmDialog
        open={pending !== null}
        title="删除 Skill"
        description={`确定删除「${pending?.name ?? ""}」？已分配的 Agent 会立即失去该 Skill。`}
        confirmLabel="删除"
        danger
        onCancel={() => setPending(null)}
        onConfirm={() => pending && void remove(pending)}
      />
    </div>
  );
}
