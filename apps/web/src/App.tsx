import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClient,
  ApiError,
  type AuthInfo,
  type Group,
  type Member,
  type MeResponse,
} from "./api";
import { AgentsView } from "./views/AgentsView";
import { ChatView } from "./views/ChatView";
import { DiagnosticsView } from "./views/DiagnosticsView";
import { MembersView } from "./views/MembersView";
import { SettingsView } from "./views/SettingsView";
import { SkillsView } from "./views/SkillsView";
import { TasksView } from "./views/TasksView";
import { ThreadsView } from "./views/ThreadsView";
import { UsersView } from "./views/UsersView";
import { ProposalsView } from "./views/ProposalsView";
import { Avatar, Button, ConfirmDialog, Field, TextInput } from "./ui";

type View =
  | "chat"
  | "threads"
  | "skills"
  | "proposals"
  | "tasks"
  | "members"
  | "agents"
  | "users"
  | "settings"
  | "diagnostics";

const VIEW_TITLES: Record<Exclude<View, "chat">, { title: string; description: string }> = {
  tasks: { title: "任务", description: "群组任务的创建、分配与审批" },
  threads: { title: "Thread", description: "从群消息派生出的独立执行线程" },
  skills: { title: "Skill Center", description: "可复用的工作区指令" },
  proposals: { title: "协作建议", description: "Agent 提出的帮助或任务建议" },
  members: { title: "成员", description: "管理群组的用户与 Agent 成员" },
  agents: { title: "Agent", description: "注册 Agent、管理密钥与在线状态" },
  users: { title: "用户", description: "系统用户、角色与账号状态" },
  settings: { title: "设置", description: "群组信息与 AI 参与策略" },
  diagnostics: { title: "诊断", description: "Delivery 队列与实时事件历史" },
};

const STORAGE_EMAIL = "agentroom.devEmail";
const STORAGE_GROUP = "agentroom.groupId";

function LogoDots() {
  return (
    <span className="logo-dots" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

function AgentStatus({ member }: { member: Member }) {
  const online = member.online === true || member.status === "online";
  return (
    <span className={`status-dot ${online ? "on" : "off"}`} title={online ? "在线" : "离线"} />
  );
}

export function App() {
  const api = useMemo(() => new ApiClient({ devEmail: localStorage.getItem(STORAGE_EMAIL) }), []);
  const [authMode, setAuthMode] = useState<AuthInfo["authMode"]>("dev");
  const [me, setMe] = useState<MeResponse | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<Group | null>(null);
  const [groupId, setGroupId] = useState<string | null>(localStorage.getItem(STORAGE_GROUP));
  const [view, setView] = useState<View>("chat");
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [email, setEmail] = useState(localStorage.getItem(STORAGE_EMAIL) ?? "");
  const [groupName, setGroupName] = useState("");
  // The boot probe starts before the login form is usable. If the user logs in
  // while it is still in flight, its 401 must not overwrite the fresh session.
  const authEpoch = useRef(0);

  const group = groups.find((item) => item.id === groupId) ?? null;

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  }, []);
  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const describeError = useCallback((err: unknown): string => {
    if (err instanceof ApiError) {
      if (err.status === 401) return "未登录或登录已过期，请重新登录。";
      return `${err.code}: ${err.message}`;
    }
    return err instanceof Error ? err.message : String(err);
  }, []);

  const onError = useCallback((err: unknown) => setError(describeError(err)), [describeError]);

  const loadGroups = useCallback(async () => {
    const result = await api.listGroups();
    setGroups(result.groups);
    setGroupId((current) => {
      const next =
        current && result.groups.some((item) => item.id === current)
          ? current
          : (result.groups[0]?.id ?? null);
      if (next) localStorage.setItem(STORAGE_GROUP, next);
      return next;
    });
  }, [api]);

  useEffect(() => {
    let active = true;
    const epoch = ++authEpoch.current;
    void (async () => {
      try {
        const info = await api.authInfo();
        if (active && authEpoch.current === epoch) setAuthMode(info.authMode);
        const current = await api.me();
        if (!active || authEpoch.current !== epoch) return;
        setMe(current);
        await loadGroups();
      } catch {
        if (active && authEpoch.current === epoch) setMe(null);
      } finally {
        if (active && authEpoch.current === epoch) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [api, loadGroups]);

  useEffect(() => {
    if (!groupId) {
      setMembers([]);
      return;
    }
    const currentGroupId = groupId;
    let active = true;
    setMembers([]);
    const load = async () => {
      try {
        const result = await api.listMembers(currentGroupId);
        if (active && groupId === currentGroupId) setMembers(result.members);
      } catch {
        // The chat view reports member errors; the sidebar stays quiet.
      }
    };
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, groupId]);

  const login = async () => {
    const epoch = ++authEpoch.current;
    setError("");
    try {
      api.setDevEmail(email.trim() || null);
      localStorage.setItem(STORAGE_EMAIL, email.trim());
      const current = await api.me();
      if (authEpoch.current !== epoch) return;
      setMe(current);
      await loadGroups();
    } catch (err) {
      if (authEpoch.current === epoch) setError(describeError(err));
    } finally {
      if (authEpoch.current === epoch) setLoading(false);
    }
  };

  const logout = () => {
    authEpoch.current += 1;
    api.setDevEmail(null);
    localStorage.removeItem(STORAGE_EMAIL);
    setMe(null);
    setGroups([]);
    setGroupId(null);
    setMembers([]);
  };

  const canDeleteGroup = (item: Group): boolean =>
    item.memberRole === "owner" ||
    item.memberRole === "admin" ||
    me?.user.role === "owner" ||
    me?.user.role === "admin";

  const removeGroup = async (item: Group) => {
    setError("");
    try {
      await api.deleteGroup(item.id);
      await loadGroups();
      notify("群组已删除");
    } catch (err) {
      onError(err);
    }
  };

  const createGroup = async () => {
    if (!groupName.trim()) return;
    setError("");
    try {
      const created = await api.createGroup({ name: groupName.trim() });
      setGroupName("");
      await loadGroups();
      setGroupId(created.group.id);
      localStorage.setItem(STORAGE_GROUP, created.group.id);
      notify("群组已创建");
    } catch (err) {
      setError(describeError(err));
    }
  };

  if (loading) {
    return (
      <div className="boot">
        <div className="brand-mark">
          <LogoDots />
        </div>
        <p className="muted small">正在连接 Agent Room…</p>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="login-brand">
            <LogoDots />
            <div>
              <h1>Agent Room</h1>
              <p className="muted small">Human + agent workspace</p>
            </div>
          </div>
          {error && <div className="error-banner">{error}</div>}
          {authMode === "dev" ? (
            <>
              <p className="muted small">开发模式：输入已注册用户的邮箱或 ID。</p>
              <Field label="dev 用户邮箱">
                <TextInput
                  value={email}
                  placeholder="owner@example.com"
                  onChange={(event) => setEmail(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void login();
                  }}
                />
              </Field>
              <Button variant="primary" onClick={() => void login()}>
                进入
              </Button>
            </>
          ) : (
            <>
              <p className="muted small">
                已启用 Cloudflare Access。请通过 Access 登录后刷新页面。
              </p>
              <Button onClick={() => window.location.reload()}>刷新</Button>
            </>
          )}
        </div>
      </div>
    );
  }

  const humans = members.filter((member) => member.memberType === "user");
  const agents = members.filter((member) => member.memberType === "agent");
  const activeTitle = view === "chat" ? null : VIEW_TITLES[view];

  return (
    <div className="shell">
      <aside className="sidebar">
        <header className="brand">
          <div className="brand-name">
            <LogoDots />
            <div>
              <strong>Agent Room</strong>
              <small>Human + agent workspace</small>
            </div>
          </div>
          <button
            className="icon-button"
            title="打开设置"
            aria-label="打开设置"
            onClick={() => setView("settings")}
          >
            ⚙
          </button>
        </header>

        {error && (
          <div className="error-banner sidebar-error">
            <span>{error}</span>
            <button className="link" onClick={() => setError("")}>
              关闭
            </button>
          </div>
        )}

        <nav className="workspace-nav">
          <button
            className={`nav-item ${view === "tasks" ? "active" : ""}`}
            onClick={() => setView("tasks")}
          >
            <span className="nav-icon" aria-hidden="true">
              Tk
            </span>
            任务
          </button>
          <button
            className={`nav-item ${view === "threads" ? "active" : ""}`}
            onClick={() => setView("threads")}
          >
            <span className="nav-icon" aria-hidden="true">
              Th
            </span>
            Thread
          </button>
          <button
            className={`nav-item ${view === "skills" ? "active" : ""}`}
            onClick={() => setView("skills")}
          >
            <span className="nav-icon" aria-hidden="true">
              Sk
            </span>
            Skill Center
          </button>
          <button
            className={`nav-item ${view === "proposals" ? "active" : ""}`}
            onClick={() => setView("proposals")}
          >
            <span className="nav-icon" aria-hidden="true">
              Pr
            </span>
            建议
          </button>
        </nav>

        <div className="side-scroll">
          <section className="side-section">
            <div className="section-head">
              <h3>群组</h3>
              <span className="eyebrow" aria-hidden="true">
                CHANNELS
              </span>
              <button
                className="icon-button small-icon"
                title="成员管理"
                aria-label="成员管理"
                onClick={() => setView("members")}
              >
                +
              </button>
            </div>
            <div className="group-list">
              {groups.map((item) => (
                <div key={item.id} className={`group-item ${item.id === groupId ? "active" : ""}`}>
                  <button
                    className="group-select"
                    onClick={() => {
                      setGroupId(item.id);
                      setView("chat");
                      localStorage.setItem(STORAGE_GROUP, item.id);
                    }}
                  >
                    <span className="hash" aria-hidden="true">
                      #
                    </span>
                    <span className="group-text">
                      <span className="name">{item.name}</span>
                      <span className="sub">
                        {item.memberRole ?? item.participationMode} · {item.status}
                      </span>
                    </span>
                  </button>
                  {canDeleteGroup(item) ? (
                    <button
                      className="group-delete"
                      title="删除群组"
                      aria-label={`删除群组 ${item.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setDeleteTarget(item);
                      }}
                    >
                      删除
                    </button>
                  ) : null}
                </div>
              ))}
              {groups.length === 0 && <p className="muted small">还没有群组</p>}
            </div>
            <form
              className="new-group"
              onSubmit={(event) => {
                event.preventDefault();
                void createGroup();
              }}
            >
              <TextInput
                placeholder="新群组名称"
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
              />
              <Button type="submit">创建</Button>
            </form>
          </section>

          <section className="side-section">
            <div className="section-head">
              <h3>成员</h3>
              <span className="eyebrow" aria-hidden="true">
                HUMANS
              </span>
              <button className="icon-button small-icon" onClick={() => setView("members")}>
                +
              </button>
            </div>
            <div className="people-list">
              {humans.map((member) => (
                <div className="person" key={member.memberId}>
                  <Avatar name={member.displayName} kind="user" size="sm" />
                  <div className="person-text">
                    <span className="name">
                      {member.displayName}
                      {member.memberId === me.user.id ? " (You)" : ""}
                    </span>
                    <span className="sub">{member.memberRole}</span>
                  </div>
                </div>
              ))}
              {humans.length === 0 && <p className="muted small">暂无成员</p>}
            </div>
          </section>

          <section className="side-section">
            <div className="section-head">
              <h3>Agent</h3>
              <span className="eyebrow" aria-hidden="true">
                AGENTS
              </span>
              <button className="icon-button small-icon" onClick={() => setView("agents")}>
                +
              </button>
            </div>
            <div className="people-list">
              {agents.map((member) => (
                <div className="person" key={member.memberId}>
                  <Avatar
                    name={member.displayName}
                    kind="agent"
                    size="sm"
                    online={member.online === true || member.status === "online"}
                  />
                  <div className="person-text">
                    <span className="name">{member.displayName}</span>
                    <span className="sub">{member.status || member.memberRole}</span>
                  </div>
                  <AgentStatus member={member} />
                  <button
                    className="icon-button small-icon"
                    title="Agent 管理"
                    aria-label="Agent 管理"
                    onClick={() => setView("agents")}
                  >
                    ⚙
                  </button>
                </div>
              ))}
              {agents.length === 0 && <p className="muted small">暂无 Agent</p>}
            </div>
          </section>
        </div>

        <footer className="side-footer">
          <div className="manage-links">
            <button onClick={() => setView("members")}>成员</button>
            <button onClick={() => setView("agents")}>Agent</button>
            <button onClick={() => setView("users")}>用户</button>
            <button onClick={() => setView("settings")}>设置</button>
            <button onClick={() => setView("diagnostics")}>诊断</button>
          </div>
          <div className="me">
            <Avatar name={me.user.displayName} kind="user" size="sm" />
            <div className="meta">
              <div className="name">{me.user.displayName}</div>
              <div className="role">
                {me.user.role}
                {me.user.email ? ` · ${me.user.email}` : ""}
              </div>
            </div>
            <button className="link small" onClick={logout}>
              退出
            </button>
          </div>
        </footer>
      </aside>

      <main className="main">
        {view === "chat" && group ? (
          <ChatView
            api={api}
            me={me.user}
            group={group}
            notify={notify}
            onError={onError}
            onDebug={() => setView("diagnostics")}
          />
        ) : (
          <>
            <div className="topbar">
              <div>
                <div className="eyebrow">{group ? "WORKSPACE" : "AGENT ROOM"}</div>
                <h1>{activeTitle?.title ?? "选择一个群组"}</h1>
                <div className="desc">{activeTitle?.description ?? "从左侧选择或创建一个群组"}</div>
              </div>
              <div className="right">
                <span className={`badge ${group ? "badge-accent" : ""}`}>
                  {group ? (group.status === "active" ? "活跃" : "已归档") : "无群组"}
                </span>
              </div>
            </div>
            <div className="content">
              {!group && <p className="empty">选择一个群组开始。</p>}
              {group && view === "threads" && (
                <ThreadsView api={api} group={group} onError={onError} />
              )}
              {group && view === "skills" && (
                <SkillsView
                  api={api}
                  group={group}
                  me={me.user}
                  onError={onError}
                  notify={notify}
                />
              )}
              {group && view === "proposals" && (
                <ProposalsView api={api} group={group} onError={onError} notify={notify} />
              )}
              {group && view === "tasks" && (
                <TasksView api={api} group={group} onError={onError} notify={notify} />
              )}
              {group && view === "members" && (
                <MembersView api={api} group={group} me={me.user} onError={onError} />
              )}
              {group && view === "agents" && (
                <AgentsView api={api} me={me.user} onError={onError} notify={notify} />
              )}
              {group && view === "users" && (
                <UsersView api={api} me={me.user} onError={onError} notify={notify} />
              )}
              {group && view === "settings" && (
                <SettingsView
                  api={api}
                  group={group}
                  onUpdated={() => void loadGroups()}
                  onError={onError}
                  notify={notify}
                />
              )}
              {group && view === "diagnostics" && (
                <DiagnosticsView api={api} group={group} me={me.user} onError={onError} />
              )}
            </div>
          </>
        )}
      </main>
      {toast && <div className="toast">{toast}</div>}
      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除群组"
        description={
          deleteTarget
            ? `确定删除「${deleteTarget.name}」？消息、Thread、Task 与投递记录都会删除，且不可恢复。`
            : undefined
        }
        confirmLabel="删除"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void removeGroup(target);
        }}
      />
    </div>
  );
}
