import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient, type Group, type Member, type MemberCandidate, type MeResponse } from "../api";
import { Avatar, ConfirmDialog, Select } from "../ui";

const ROLE_LABELS: Record<string, string> = {
  owner: "所有者",
  admin: "管理员",
  member: "成员",
};

function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

/**
 * Right-hand rail of the chat view: group members live next to the conversation
 * instead of hiding behind a sidebar entry. Managers can add, re-role and
 * remove members right here.
 */
export function MemberRail({
  api,
  group,
  me,
  onError,
  onClose,
}: {
  api: ApiClient;
  group: Group;
  me: MeResponse["user"];
  onError: (error: unknown) => void;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [candidates, setCandidates] = useState<MemberCandidate[]>([]);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Member | null>(null);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<"user" | "agent">("agent");
  const [memberId, setMemberId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadedGroupId, setLoadedGroupId] = useState<string | null>(null);
  const groupIdRef = useRef(group.id);
  groupIdRef.current = group.id;

  const loadMembers = useCallback(async () => {
    const groupId = group.id;
    try {
      const result = await api.listMembers(groupId);
      if (groupIdRef.current !== groupId) return;
      setMembers(result.members);
      setLoadedGroupId(groupId);
    } catch (err) {
      if (groupIdRef.current === groupId) onError(err);
    }
  }, [api, group.id, onError]);

  const isSystemAdmin = me.role === "owner" || me.role === "admin";
  const myMembership = members.find(
    (member) => member.memberType === "user" && member.memberId === me.id,
  );
  const canManage =
    group.status === "active" &&
    loadedGroupId === group.id &&
    (isSystemAdmin || myMembership?.memberRole === "owner" || myMembership?.memberRole === "admin");

  const loadCandidates = useCallback(async () => {
    if (!canManage) {
      setCandidates([]);
      return;
    }
    try {
      const result = await api.listMemberCandidates(group.id, kind);
      setCandidates(result.candidates);
      setCandidateError(null);
    } catch (err) {
      setCandidates([]);
      setCandidateError(err instanceof Error ? err.message : String(err));
    }
  }, [api, canManage, group.id, kind]);

  const refresh = useCallback(async () => {
    await loadMembers();
    await loadCandidates();
  }, [loadMembers, loadCandidates]);

  useEffect(() => {
    setMembers([]);
    setCandidates([]);
    setCandidateError(null);
    setMemberId("");
    setAdding(false);
    setLoadedGroupId(null);
    void loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    if (!adding) return;
    setMemberId("");
    void loadCandidates();
  }, [adding, loadCandidates]);

  useEffect(() => {
    const timer = setInterval(() => void loadMembers(), 20_000);
    return () => clearInterval(timer);
  }, [loadMembers]);

  const add = async () => {
    if (!memberId) return;
    setBusy(true);
    try {
      await api.addMember(group.id, { memberType: kind, memberId, memberRole: "member" });
      setMemberId("");
      setAdding(false);
      await refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (member: Member, role: string) => {
    try {
      await api.updateMemberRole(group.id, member.memberType, member.memberId, role);
      await refresh();
    } catch (err) {
      onError(err);
    }
  };

  const remove = async (member: Member) => {
    try {
      await api.removeMember(group.id, member.memberType, member.memberId);
      await refresh();
    } catch (err) {
      onError(err);
    }
  };

  const humans = members.filter((member) => member.memberType === "user");
  const agents = members.filter((member) => member.memberType === "agent");
  const renderMember = (member: Member) => {
    const online =
      member.memberType === "agent"
        ? member.online === true || member.status === "online"
        : undefined;
    const isMe = member.memberType === "user" && member.memberId === me.id;
    return (
      <li key={`${member.memberType}:${member.memberId}`} className="rail-member">
        <Avatar
          name={member.displayName}
          kind={member.memberType}
          size="md"
          online={member.memberType === "agent" ? online : undefined}
        />
        <div className="rail-member-text">
          <div className="rail-member-name">
            {member.displayName}
            {isMe ? <span className="rail-you">你</span> : null}
          </div>
          <div className="rail-member-sub">
            {canManage && !isMe && member.memberRole !== "owner" ? (
              <Select
                className="rail-role-select"
                aria-label={`${member.displayName} 的角色`}
                value={member.memberRole}
                onChange={(event) => void changeRole(member, event.target.value)}
              >
                <option value="member">成员</option>
                <option value="admin">管理员</option>
                {member.memberType === "user" ? <option value="owner">所有者</option> : null}
              </Select>
            ) : (
              <span className={`rail-role role-${member.memberRole}`}>
                {roleLabel(member.memberRole)}
              </span>
            )}
            {member.memberType === "agent" ? (
              <span className={`rail-presence ${online ? "on" : "off"}`}>
                {online ? "在线" : "离线"}
              </span>
            ) : null}
          </div>
        </div>
        {canManage && !isMe && member.memberRole !== "owner" ? (
          <button
            className="rail-remove"
            title={`移除 ${member.displayName}`}
            aria-label={`移除 ${member.displayName}`}
            onClick={() => setRemoveTarget(member)}
          >
            ✕
          </button>
        ) : null}
      </li>
    );
  };

  return (
    <aside className="chat-rail" aria-label="群组成员">
      <header className="rail-head">
        <div>
          <div className="eyebrow">MEMBERS</div>
          <h2>群组成员</h2>
        </div>
        <div className="rail-head-actions">
          <span className="badge">{members.length}</span>
          <button
            className="rail-close"
            title="收起成员栏"
            aria-label="收起成员栏"
            onClick={onClose}
          >
            ›
          </button>
        </div>
      </header>

      {canManage ? (
        adding ? (
          <form
            className="rail-add-form"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <div className="rail-add-kinds">
              <button
                type="button"
                className={`rail-kind ${kind === "agent" ? "active" : ""}`}
                onClick={() => setKind("agent")}
              >
                Agent
              </button>
              <button
                type="button"
                className={`rail-kind ${kind === "user" ? "active" : ""}`}
                onClick={() => setKind("user")}
              >
                用户
              </button>
            </div>
            <Select
              className="input"
              aria-label="选择要添加的成员"
              value={memberId}
              onChange={(event) => setMemberId(event.target.value)}
            >
              <option value="">{candidates.length === 0 ? "没有可添加的候选" : "选择成员…"}</option>
              {candidates.map((candidate) => (
                <option key={candidate.memberId} value={candidate.memberId}>
                  {candidate.displayName}
                </option>
              ))}
            </Select>
            <div className="rail-add-buttons">
              <button type="button" className="link small" onClick={() => setAdding(false)}>
                取消
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !memberId}>
                {busy ? "添加中…" : "添加"}
              </button>
            </div>
            {candidateError ? <p className="rail-hint">{candidateError}</p> : null}
          </form>
        ) : (
          <button className="rail-add" onClick={() => setAdding(true)}>
            <span aria-hidden="true">+</span> 添加成员
          </button>
        )
      ) : group.status === "archived" ? (
        <p className="rail-hint">群组已归档，成员管理已暂停。</p>
      ) : (
        <p className="rail-hint">只有所有者或管理员可以管理成员。</p>
      )}

      <div className="rail-sections">
        <section className="rail-section">
          <div className="rail-label">
            <span>用户</span>
            <span className="rail-count">{humans.length}</span>
          </div>
          <ul className="rail-list">{humans.map(renderMember)}</ul>
        </section>
        <section className="rail-section">
          <div className="rail-label">
            <span>Agent</span>
            <span className="rail-count">{agents.length}</span>
          </div>
          <ul className="rail-list">{agents.map(renderMember)}</ul>
          {agents.length === 0 && <p className="rail-hint">还没有 Agent 加入。</p>}
        </section>
      </div>

      <ConfirmDialog
        open={removeTarget !== null}
        title="移除成员"
        description={
          removeTarget
            ? `确定把「${removeTarget.displayName}」移出群组？它之后的群消息、Task 与 Thread 都会失去访问权限。`
            : undefined
        }
        confirmLabel="移除"
        danger
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => {
          const target = removeTarget;
          setRemoveTarget(null);
          if (target) void remove(target);
        }}
      />
    </aside>
  );
}
