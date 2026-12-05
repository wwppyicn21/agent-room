import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiClient,
  ApiError,
  type DeliveryItem,
  type DecisionStats,
  type DeliveryStats,
  type EventRow,
  type TokenUsageStats,
  type GroupMetrics,
  type Group,
  type MeResponse,
} from "../api";
import { Button, Card, Empty, Select } from "../ui";
import { formatTime, shortId, statusLabel } from "../format";

export function DiagnosticsView({
  api,
  group,
  me,
  onError,
}: {
  api: ApiClient;
  group: Group;
  me: MeResponse["user"];
  onError: (error: unknown) => void;
}) {
  const [stats, setStats] = useState<DeliveryStats | null>(null);
  const [decisions, setDecisions] = useState<DecisionStats | null>(null);
  const [usage, setUsage] = useState<TokenUsageStats | null>(null);
  const [metrics, setMetrics] = useState<GroupMetrics | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [deliveryStatus, setDeliveryStatus] = useState("");
  const [deliveryCursor, setDeliveryCursor] = useState<string | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [eventCursor, setEventCursor] = useState<string | null>(null);
  const [canManage, setCanManage] = useState<boolean | null>(null);
  const groupIdRef = useRef(group.id);
  groupIdRef.current = group.id;
  const deliveryGeneration = useRef(0);

  useEffect(() => {
    setStats(null);
    setDeliveries([]);
    setDeliveryCursor(null);
    setEvents([]);
    setEventCursor(null);
    setCanManage(null);
  }, [group.id]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await api.listMembers(group.id);
        if (!active) return;
        const membership = result.members.find(
          (member) => member.memberType === "user" && member.memberId === me.id,
        );
        const systemAdmin = me.role === "owner" || me.role === "admin";
        setCanManage(
          systemAdmin || membership?.memberRole === "owner" || membership?.memberRole === "admin",
        );
      } catch {
        if (active) setCanManage(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [api, group.id, me.id, me.role]);

  const loadStats = useCallback(async () => {
    if (canManage !== true) return;
    const groupId = group.id;
    try {
      const [result, decisionResult, usageResult, metricsResult] = await Promise.all([
        api.deliveryStats(groupId),
        api.decisionStats(groupId),
        api.tokenUsage(groupId),
        api.metrics(groupId),
      ]);
      if (groupIdRef.current === groupId) {
        setStats(result);
        setDecisions(decisionResult);
        setUsage(usageResult);
        setMetrics(metricsResult);
      }
    } catch {
      if (groupIdRef.current === groupId) setStats(null);
    }
  }, [api, canManage, group.id]);

  const loadDeliveries = useCallback(
    async (cursor?: string) => {
      if (canManage !== true) return;
      const groupId = group.id;
      const generation = deliveryGeneration.current;
      try {
        const result = await api.listDeliveries(groupId, {
          status: deliveryStatus || undefined,
          limit: 50,
          cursor,
        });
        if (groupIdRef.current !== groupId || generation !== deliveryGeneration.current) return;
        setDeliveries((current) => (cursor ? [...current, ...result.items] : result.items));
        setDeliveryCursor(result.nextCursor);
      } catch (err) {
        if (groupIdRef.current === groupId && generation === deliveryGeneration.current) {
          setDeliveries([]);
          if (!(err instanceof ApiError && err.status === 403)) onError(err);
        }
      }
    },
    [api, canManage, group.id, deliveryStatus],
  );

  const loadEvents = useCallback(
    async (cursor?: string) => {
      const groupId = group.id;
      try {
        const result = await api.listEvents(groupId, { limit: 50, cursor });
        if (groupIdRef.current !== groupId) return;
        setEvents((current) => (cursor ? [...current, ...result.items] : result.items));
        setEventCursor(result.nextCursor);
      } catch {
        if (groupIdRef.current === groupId) setEvents([]);
      }
    },
    [api, group.id],
  );

  useEffect(() => {
    deliveryGeneration.current += 1;
    setDeliveries([]);
    setDeliveryCursor(null);
    void loadStats();
    void loadDeliveries();
  }, [loadStats, loadDeliveries]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const retryDelivery = async (item: DeliveryItem): Promise<void> => {
    try {
      await api.retryDelivery(group.id, item.delivery.id);
      await Promise.all([loadStats(), loadDeliveries()]);
    } catch (error) {
      onError(error);
    }
  };

  return (
    <div className="stack">
      {canManage === false && (
        <p className="muted small">诊断信息仅群组 Owner/Admin 或系统管理员可见。</p>
      )}
      {canManage === true && (
        <div className="stat-row">
          {stats &&
            Object.entries(stats.statuses).map(([status, count]) => (
              <div key={status} className="stat">
                <div className="stat-value">{count}</div>
                <div className="muted small">{statusLabel(status)}</div>
              </div>
            ))}
          <div className="stat">
            <div className="stat-value">
              {stats?.oldestPendingAt ? formatTime(stats.oldestPendingAt) : "—"}
            </div>
            <div className="muted small">最老 pending</div>
          </div>
        </div>
      )}
      {canManage === true && (
        <Card title="参与决策" actions={<Button onClick={() => void loadStats()}>刷新</Button>}>
          {decisions ? (
            <>
              <div className="stat-row">
                <div className="stat">
                  <div className="stat-value">{decisions.total}</div>
                  <div className="muted small">总决策</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{decisions.byDecision.reply}</div>
                  <div className="muted small">Reply</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{decisions.byDecision.skip}</div>
                  <div className="muted small">Skip</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{decisions.byDecision.defer}</div>
                  <div className="muted small">Defer</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{decisions.activeDefer}</div>
                  <div className="muted small">活跃 Defer</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{decisions.expired}</div>
                  <div className="muted small">已过期</div>
                </div>
              </div>
              {decisions.byReasonCode.length > 0 && (
                <table className="table">
                  <thead>
                    <tr>
                      <th>原因</th>
                      <th>次数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {decisions.byReasonCode.map((item) => (
                      <tr key={item.reasonCode}>
                        <td>{item.reasonCode}</td>
                        <td>{item.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <Empty>暂无参与决策。</Empty>
          )}
        </Card>
      )}
      {canManage === true && metrics && (
        <Card title="质量指标" actions={<Button onClick={() => void loadStats()}>刷新</Button>}>
          <div className="stat-row">
            <div className="stat">
              <div className="stat-value">{Math.round(metrics.effectiveReplyRate * 100)}%</div>
              <div className="muted small">有效回复率</div>
            </div>
            <div className="stat">
              <div className="stat-value">{Math.round(metrics.duplicateRatio * 100)}%</div>
              <div className="muted small">重复消息</div>
            </div>
            <div className="stat">
              <div className="stat-value">{Math.round(metrics.pleasantryRatio * 100)}%</div>
              <div className="muted small">寒暄/确认</div>
            </div>
            <div className="stat">
              <div className="stat-value">{Math.round(metrics.taskCompletionRate * 100)}%</div>
              <div className="muted small">任务完成率</div>
            </div>
          </div>
          <div className="muted small">
            决策：reply {metrics.decisions.reply} · skip {metrics.decisions.skip} · defer{" "}
            {metrics.decisions.defer}；任务 {metrics.tasks.total}（成功 {metrics.tasks.succeeded} /
            失败 {metrics.tasks.failed} / 取消 {metrics.tasks.cancelled}）；审批拒绝率{" "}
            {Math.round(metrics.approvalRejectionRate * 100)}%
          </div>
        </Card>
      )}
      {canManage === true && (
        <Card title="Token 用量" actions={<Button onClick={() => void loadStats()}>刷新</Button>}>
          {usage ? (
            <>
              <div className="stat-row">
                <div className="stat">
                  <div className="stat-value">{usage.totals.totalTokens.toLocaleString()}</div>
                  <div className="muted small">总 Token</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{usage.totals.nativeTokens.toLocaleString()}</div>
                  <div className="muted small">Provider 实测</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{usage.totals.estimatedTokens.toLocaleString()}</div>
                  <div className="muted small">估算</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{usage.totals.records}</div>
                  <div className="muted small">记录数</div>
                </div>
              </div>
              <div className="muted small">
                每 Root 预算：{usage.budget.maxTokensPerRoot ?? "未设置"}
              </div>
              {usage.byAgent.length > 0 && (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Agent</th>
                      <th>Prompt</th>
                      <th>Completion</th>
                      <th>总 Token</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.byAgent.map((item) => (
                      <tr key={item.agentId}>
                        <td>{item.displayName}</td>
                        <td>{item.promptTokens.toLocaleString()}</td>
                        <td>{item.completionTokens.toLocaleString()}</td>
                        <td>{item.totalTokens.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <Empty>暂无 Token 数据。</Empty>
          )}
        </Card>
      )}
      {canManage === true && (
        <Card
          title="Delivery"
          actions={
            <div className="row tight">
              <Select
                value={deliveryStatus}
                onChange={(event) => {
                  setDeliveryStatus(event.target.value);
                  setDeliveries([]);
                  setDeliveryCursor(null);
                }}
              >
                <option value="">全部</option>
                <option value="pending">pending</option>
                <option value="delivered">delivered</option>
                <option value="acked">acked</option>
                <option value="failed">failed</option>
              </Select>
              <Button onClick={() => void loadDeliveries()}>刷新</Button>
            </div>
          }
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Delivery</th>
                  <th>Agent</th>
                  <th>Event</th>
                  <th>状态</th>
                  <th>尝试</th>
                  <th>最近错误</th>
                  <th>创建</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {deliveries.map((item) => (
                  <tr key={item.delivery.id}>
                    <td className="mono small">{shortId(item.delivery.id)}</td>
                    <td className="small">
                      {item.agentDisplayName || shortId(item.delivery.agentId)}
                    </td>
                    <td className="mono small">
                      {item.eventType || shortId(item.delivery.eventId)}
                    </td>
                    <td>
                      <span
                        className={`badge badge-${item.delivery.status === "failed" ? "danger" : "accent"}`}
                      >
                        {statusLabel(item.delivery.status)}
                      </span>
                    </td>
                    <td>{item.delivery.attempts}</td>
                    <td className="small" title={item.delivery.lastError ?? ""}>
                      {item.delivery.lastError
                        ? item.delivery.lastError.length > 60
                          ? `${item.delivery.lastError.slice(0, 60)}…`
                          : item.delivery.lastError
                        : "—"}
                    </td>
                    <td className="small">{formatTime(item.delivery.createdAt)}</td>
                    <td>
                      {item.delivery.status === "failed" && (
                        <Button variant="ghost" onClick={() => void retryDelivery(item)}>
                          重试
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {deliveries.length === 0 && <Empty>暂无 Delivery</Empty>}
          </div>
          {deliveryCursor && (
            <Button onClick={() => void loadDeliveries(deliveryCursor)}>加载更多</Button>
          )}
        </Card>
      )}
      <Card title="事件历史" actions={<Button onClick={() => void loadEvents()}>刷新</Button>}>
        <div className="list compact">
          {events.map((event) => (
            <div key={event.id} className="list-row">
              <div>
                <span className="mono small">{event.seq}</span>{" "}
                <strong className="small">{event.type}</strong>
                <div className="muted small">
                  {formatTime(event.createdAt)} · {event.actorType}:{shortId(event.actorId)}
                </div>
              </div>
            </div>
          ))}
          {events.length === 0 && <Empty>暂无事件</Empty>}
        </div>
        {eventCursor && <Button onClick={() => void loadEvents(eventCursor)}>加载更多</Button>}
      </Card>
    </div>
  );
}
