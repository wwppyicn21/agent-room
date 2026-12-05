import { useCallback, useEffect, useState } from "react";
import { ApiClient, type Group, type Proposal } from "../api";
import { formatTime } from "../format";
import { Avatar, Button, Card, Empty, Select } from "../ui";

const STATUS_LABEL: Record<Proposal["status"], string> = {
  pending: "待处理",
  accepted: "已接受",
  rejected: "已拒绝",
  withdrawn: "已撤回",
};

export function ProposalsView({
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
  const [items, setItems] = useState<Proposal[]>([]);
  const [status, setStatus] = useState("pending");
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      const result = await api.listProposals(group.id, status || undefined);
      setItems(result.items);
    } catch (error) {
      onError(error);
    }
  }, [api, group.id, status, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function accept(proposal: Proposal) {
    try {
      await api.acceptProposal(proposal.id);
      notify("建议已接受，Task 已创建。");
      await load();
    } catch (error) {
      onError(error);
    }
  }

  async function reject(proposal: Proposal) {
    if (!reason.trim()) {
      notify("请填写拒绝原因。");
      return;
    }
    try {
      await api.rejectProposal(proposal.id, reason.trim());
      setRejecting(null);
      setReason("");
      notify("建议已拒绝。");
      await load();
    } catch (error) {
      onError(error);
    }
  }

  return (
    <Card
      title="协作建议"
      actions={
        <div className="inline-actions">
          <Select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="pending">待处理</option>
            <option value="accepted">已接受</option>
            <option value="rejected">已拒绝</option>
            <option value="withdrawn">已撤回</option>
          </Select>
          <Button onClick={() => void load()}>刷新</Button>
        </div>
      }
    >
      {items.length === 0 ? (
        <Empty>当前没有{STATUS_LABEL[status as Proposal["status"]] ?? "匹配"}的建议。</Empty>
      ) : (
        <div className="proposal-list">
          {items.map((proposal) => (
            <article key={proposal.id} className="proposal-card">
              <header className="proposal-head">
                <Avatar name={proposal.proposerDisplayName} kind="agent" size="sm" />
                <div>
                  <div className="proposal-title">
                    {proposal.title ??
                      (proposal.type === "offer_help" ? "可提供帮助" : "建议创建任务")}
                  </div>
                  <div className="muted small">
                    {proposal.proposerDisplayName} · {proposal.type} ·{" "}
                    {formatTime(proposal.createdAt)}
                  </div>
                </div>
                <span className={`badge ${proposal.status === "pending" ? "badge-accent" : ""}`}>
                  {STATUS_LABEL[proposal.status]}
                </span>
              </header>
              <p>{proposal.goal}</p>
              {proposal.acceptanceCriteria.length > 0 && (
                <div className="muted small">验收：{proposal.acceptanceCriteria.join("；")}</div>
              )}
              {proposal.taskId && <div className="muted small">Task：{proposal.taskId}</div>}
              {proposal.status === "pending" && (
                <div className="inline-actions">
                  <Button onClick={() => void accept(proposal)}>接受并创建 Task</Button>
                  {rejecting === proposal.id ? (
                    <>
                      <input
                        className="input"
                        placeholder="拒绝原因"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                      />
                      <Button onClick={() => void reject(proposal)}>确认拒绝</Button>
                      <Button variant="ghost" onClick={() => setRejecting(null)}>
                        取消
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" onClick={() => setRejecting(proposal.id)}>
                      拒绝
                    </Button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </Card>
  );
}
