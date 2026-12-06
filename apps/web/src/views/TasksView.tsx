import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiClient,
  type Approval,
  type Group,
  type GroupAgent,
  type Task,
  type TaskBrief,
  type TaskFinding,
  type TaskContext,
} from "../api";
import { Badge, Button, Card, Empty, ErrorBanner, Field, Select, TextArea, TextInput } from "../ui";
import { formatTime, shortId, statusLabel } from "../format";

const TASK_LANES: { key: string; title: string; statuses: Task["status"][] }[] = [
  { key: "todo", title: "待处理", statuses: ["queued", "assigned"] },
  { key: "active", title: "进行中", statuses: ["running", "paused"] },
  { key: "review", title: "等待审批", statuses: ["waiting_approval"] },
  { key: "done", title: "已完成", statuses: ["succeeded"] },
  { key: "failed", title: "失败 / 取消", statuses: ["failed", "cancelled"] },
];

export function TasksView({
  api,
  group,
  onError,
  notify,
}: {
  api: ApiClient;
  group: Group;
  onError: (error: unknown) => void;
  notify: (message: string) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agents, setAgents] = useState<GroupAgent[]>([]);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Task | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [sourceMessageId, setSourceMessageId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignedAgentId, setAssignedAgentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [brief, setBrief] = useState<TaskBrief | null>(null);
  const [findings, setFindings] = useState<TaskFinding[]>([]);
  const [context, setContext] = useState<TaskContext | null>(null);
  const [draftBrief, setDraftBrief] = useState({
    goal: "",
    context: "",
    acceptance: "",
    constraints: "",
  });
  const groupIdRef = useRef(group.id);
  groupIdRef.current = group.id;

  const loadTasks = useCallback(async () => {
    const groupId = group.id;
    try {
      const result = await api.listTasks(groupId, { limit: 100 });
      if (groupIdRef.current !== groupId) return;
      setTasks(result.items);
      setTasksError(null);
      setSelected((current) =>
        current && result.items.some((item) => item.id === current.id) ? current : null,
      );
    } catch (err) {
      if (groupIdRef.current !== groupId) return;
      setTasks([]);
      setTasksError(err instanceof Error ? err.message : String(err));
    }
  }, [api, group.id]);

  useEffect(() => {
    if (!selected) {
      setBrief(null);
      setFindings([]);
      setContext(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      api.getTaskBrief(selected.id),
      api.listTaskFindings(selected.id),
      api.getTaskContext(selected.id),
    ])
      .then(([briefResult, findingResult, contextResult]) => {
        if (cancelled) return;
        setBrief(briefResult.brief);
        setDraftBrief({
          goal: briefResult.brief?.goal ?? "",
          context: briefResult.brief?.context ?? "",
          acceptance: briefResult.brief?.acceptance ?? "",
          constraints: briefResult.brief?.constraints ?? "",
        });
        setFindings(findingResult.findings);
        setContext(contextResult.context);
      })
      .catch((error) => {
        if (!cancelled) onError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [api, selected, onError]);

  async function saveBrief() {
    if (!selected) return;
    setBusy(true);
    try {
      const result = await api.upsertTaskBrief(selected.id, draftBrief);
      setBrief(result.brief);
      notify("任务简报已保存");
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  const loadAgents = useCallback(async () => {
    const groupId = group.id;
    try {
      const result = await api.listGroupAgents(groupId);
      if (groupIdRef.current !== groupId) return;
      setAgents(result.agents);
      setAgentsError(null);
    } catch (err) {
      if (groupIdRef.current !== groupId) return;
      setAgents([]);
      setAgentsError(err instanceof Error ? err.message : String(err));
    }
  }, [api, group.id]);

  useEffect(() => {
    setTasks([]);
    setSelected(null);
    setApprovals([]);
    setTasksError(null);
    setSourceMessageId("");
    setTitle("");
    setDescription("");
    setAssignedAgentId("");
  }, [group.id]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    setAgents([]);
    setAssignedAgentId("");
    void loadAgents();
  }, [loadAgents, group.id]);

  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selected?.id ?? null;

  const loadApprovals = async (task: Task) => {
    const groupId = group.id;
    try {
      const result = await api.listApprovals(task.id);
      if (
        groupIdRef.current !== groupId ||
        task.groupId !== groupId ||
        selectedIdRef.current !== task.id
      ) {
        return;
      }
      setApprovals(result.approvals);
    } catch (err) {
      if (groupIdRef.current === groupId && selectedIdRef.current === task.id) onError(err);
    }
  };

  const select = (task: Task) => {
    setSelected(task);
    void loadApprovals(task);
  };

  const create = async () => {
    if (!sourceMessageId.trim() || !title.trim()) return;
    setBusy(true);
    try {
      const result = await api.createTask(group.id, {
        sourceMessageId: sourceMessageId.trim(),
        title: title.trim(),
        description: description.trim() || undefined,
        assignedAgentId: assignedAgentId || undefined,
      });
      setSourceMessageId("");
      setTitle("");
      setDescription("");
      await loadTasks();
      setSelected(result.task);
      void loadApprovals(result.task);
      notify("任务已创建");
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const act = async (action: "pause" | "resume" | "cancel" | "assign", agentId?: string) => {
    if (!selected) return;
    try {
      if (action === "assign") {
        if (!agentId) return;
        await api.assignTask(selected.id, agentId);
      } else if (action === "cancel") {
        const reason = window.prompt("取消原因（可选）") ?? undefined;
        await api.cancelTask(selected.id, reason);
      } else {
        await api[action === "pause" ? "pauseTask" : "resumeTask"](selected.id);
      }
      await loadTasks();
      const refreshed = await api.getTask(selected.id);
      setSelected(refreshed.task);
      await loadApprovals(refreshed.task);
    } catch (err) {
      onError(err);
    }
  };

  const decide = async (approval: Approval, approve: boolean) => {
    try {
      if (approve) {
        await api.approve(approval.id);
      } else {
        const reason = window.prompt("拒绝原因（必填）");
        if (!reason?.trim()) return;
        await api.reject(approval.id, reason.trim());
      }
      await loadTasks();
      if (selected) {
        const refreshed = await api.getTask(selected.id);
        setSelected(refreshed.task);
        await loadApprovals(refreshed.task);
      }
      notify(approve ? "已批准" : "已拒绝");
    } catch (err) {
      onError(err);
    }
  };

  const laneOf = (task: Task): string =>
    TASK_LANES.find((lane) => lane.statuses.includes(task.status))?.key ?? "failed";
  const assigneeName = (task: Task): string =>
    agents.find((agent) => agent.id === task.assignedAgentId)?.displayName ?? "未分配";

  return (
    <div className="tasks-page">
      <div className="task-board">
        {TASK_LANES.map((lane) => {
          const laneTasks = tasks.filter((task) => laneOf(task) === lane.key);
          return (
            <section className="task-lane" key={lane.key}>
              <header className="task-lane-head">
                <span>
                  <i className={`lane-dot lane-${lane.key}`} />
                  {lane.title}
                </span>
                <span className="task-count">{laneTasks.length}</span>
              </header>
              <div className="task-lane-body">
                {laneTasks.map((task) => (
                  <button
                    key={task.id}
                    className={`task-card ${selected?.id === task.id ? "active" : ""}`}
                    onClick={() => select(task)}
                  >
                    <div className="task-card-title">{task.title}</div>
                    <div className="task-card-meta">
                      #{shortId(task.id)} · {assigneeName(task)}
                    </div>
                    <div className="task-card-foot">
                      <Badge tone={task.status === "failed" ? "danger" : "accent"}>
                        {statusLabel(task.status)}
                      </Badge>
                      {task.threadId && <span className="muted small">Thread</span>}
                    </div>
                  </button>
                ))}
                {laneTasks.length === 0 && <div className="task-lane-empty">—</div>}
              </div>
            </section>
          );
        })}
      </div>

      {tasksError && <ErrorBanner message={`任务加载失败：${tasksError}`} />}

      <div className="grid-2 tasks-detail">
        <Card
          title={selected ? selected.title : "任务详情"}
          actions={
            selected ? (
              <Badge tone={selected.status === "failed" ? "danger" : "accent"}>
                {statusLabel(selected.status)}
              </Badge>
            ) : undefined
          }
        >
          {!selected && <Empty>选择一个任务查看详情。</Empty>}
          {selected && (
            <>
              <div className="grid-2">
                <div>
                  <div className="muted small">Task ID</div>
                  <div className="mono small">{selected.id}</div>
                </div>
                <div>
                  <div className="muted small">指派 Agent</div>
                  <div>{assigneeName(selected)}</div>
                </div>
                <div>
                  <div className="muted small">创建时间</div>
                  <div>{formatTime(selected.createdAt)}</div>
                </div>
                <div>
                  <div className="muted small">完成时间</div>
                  <div>{formatTime(selected.completedAt)}</div>
                </div>
              </div>
              {selected.description && <p>{selected.description}</p>}
              {selected.summary && <div className="quote-block">{selected.summary}</div>}
              {selected.error && <div className="error-banner">{selected.error}</div>}
              <h4>任务简报</h4>
              {group.memberRole === "owner" || group.memberRole === "admin" ? (
                <>
                  <Field label="目标">
                    <TextArea
                      value={draftBrief.goal}
                      onChange={(event) =>
                        setDraftBrief({ ...draftBrief, goal: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="上下文">
                    <TextArea
                      value={draftBrief.context}
                      onChange={(event) =>
                        setDraftBrief({ ...draftBrief, context: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="验收标准">
                    <TextArea
                      value={draftBrief.acceptance}
                      onChange={(event) =>
                        setDraftBrief({ ...draftBrief, acceptance: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="约束">
                    <TextArea
                      value={draftBrief.constraints}
                      onChange={(event) =>
                        setDraftBrief({ ...draftBrief, constraints: event.target.value })
                      }
                    />
                  </Field>
                  <Button disabled={busy} onClick={() => void saveBrief()}>
                    保存简报
                  </Button>
                </>
              ) : brief ? (
                <div className="quote-block">
                  {[brief.goal, brief.context, brief.acceptance, brief.constraints]
                    .filter(Boolean)
                    .join("\n")}
                </div>
              ) : (
                <Empty>尚未填写任务简报。</Empty>
              )}
              <h4>Findings / Artifacts</h4>
              {findings.length === 0 ? (
                <Empty>Agent 尚未提交发现。</Empty>
              ) : (
                findings.map((finding) => (
                  <div key={finding.id} className="list-row">
                    <div>
                      <div>
                        <Badge tone="muted">{finding.kind}</Badge> {finding.summary}
                      </div>
                      {finding.detail && <div className="muted small">{finding.detail}</div>}
                      {finding.uri && <div className="mono small">{finding.uri}</div>}
                    </div>
                    <span className="muted small">{formatTime(finding.createdAt)}</span>
                  </div>
                ))
              )}
              {context && (
                <div className="muted small">
                  Token：native {context.tokenUsage.native} / estimated{" "}
                  {context.tokenUsage.estimated}
                  {" / "}total {context.tokenUsage.total}
                  {context.tokenUsage.limit === null
                    ? "（未设预算）"
                    : ` / 预算 ${context.tokenUsage.limit}`}
                </div>
              )}
              <div className="row tight">
                {selected.status === "queued" && (
                  <Select
                    disabled={agentsError !== null}
                    value=""
                    onChange={(event) => void act("assign", event.target.value)}
                  >
                    <option value="">分配 Agent…</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.displayName}
                      </option>
                    ))}
                  </Select>
                )}
                {selected.status === "running" && (
                  <Button onClick={() => void act("pause")}>暂停</Button>
                )}
                {selected.status === "paused" && (
                  <Button onClick={() => void act("resume")}>恢复</Button>
                )}
                {!["succeeded", "failed", "cancelled"].includes(selected.status) && (
                  <Button variant="danger" onClick={() => void act("cancel")}>
                    取消
                  </Button>
                )}
              </div>
            </>
          )}
        </Card>

        <Card title="创建任务">
          <details>
            <summary className="small muted">从群消息创建任务</summary>
            <Field label="来源消息 ID">
              <TextInput
                value={sourceMessageId}
                placeholder="msg_…"
                onChange={(event) => setSourceMessageId(event.target.value)}
              />
            </Field>
            <Field label="标题">
              <TextInput value={title} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <Field label="描述">
              <TextArea
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            <Field label="指派 Agent">
              <Select
                disabled={agentsError !== null}
                value={assignedAgentId}
                onChange={(event) => setAssignedAgentId(event.target.value)}
              >
                <option value="">稍后分配</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName}
                  </option>
                ))}
              </Select>
              {agentsError && (
                <div className="muted small">Agent 列表不可用，任务仍可创建并稍后指派。</div>
              )}
            </Field>
            <Button variant="primary" disabled={busy} onClick={() => void create()}>
              创建
            </Button>
          </details>
        </Card>
      </div>

      {selected && (
        <Card title="审批">
          {approvals.length === 0 && <Empty>暂无审批请求</Empty>}
          {approvals.map((approval) => (
            <div key={approval.id} className="list-row">
              <div>
                <strong>{approval.title}</strong>
                <div className="muted small">
                  {statusLabel(approval.status)} · {formatTime(approval.createdAt)}
                </div>
                {approval.details && <p className="small">{approval.details}</p>}
                {approval.reason && <p className="small muted">原因：{approval.reason}</p>}
              </div>
              {approval.status === "pending" && (
                <div className="row tight">
                  <Button variant="primary" onClick={() => void decide(approval, true)}>
                    批准
                  </Button>
                  <Button variant="danger" onClick={() => void decide(approval, false)}>
                    拒绝
                  </Button>
                </div>
              )}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
