import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient, type Group, type Member, type MeResponse, type Message } from "../api";
import { RealtimeClient } from "../realtime";
import { mergeMessages, removeById } from "../state";
import { Avatar, Button, ConfirmDialog, Empty } from "../ui";
import { formatTime } from "../format";
import { GroupSettingsDialog } from "./GroupSettingsDialog";
import { MateRail } from "./MateRail";
import { MemberRail } from "./MemberRail";

function payloadObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const RAIL_STORAGE_KEY = "agentroom.membersRail";

interface ChatViewProps {
  api: ApiClient;
  me: MeResponse["user"];
  group: Group;
  notify: (message: string) => void;
  onError: (error: unknown) => void;
  onDebug: () => void;
  onGroupChanged: () => void;
}

export function ChatView({
  api,
  me,
  group,
  notify,
  onError,
  onDebug,
  onGroupChanged,
}: ChatViewProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [presence, setPresence] = useState<Set<string>>(new Set());
  const [input, setInput] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [state, setState] = useState<"connecting" | "open" | "closed">("connecting");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_STORAGE_KEY) === "1");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [eventCursor, setEventCursor] = useState<number | null>(null);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const groupIdRef = useRef(group.id);
  groupIdRef.current = group.id;
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const load = useCallback(async () => {
    const groupId = group.id;
    try {
      const [history, memberList] = await Promise.all([
        api.listMessages(groupId, { limit: 50 }),
        api.listMembers(groupId),
      ]);
      if (groupIdRef.current !== groupId) return;
      setMessages(history.items);
      setEventCursor(history.eventCursor);
      setOlderCursor(history.nextCursor);
      setMembers(memberList.members);
      stickRef.current = true;
    } catch (err) {
      if (groupIdRef.current === groupId) onError(err);
    }
  }, [api, group.id]);

  useEffect(() => {
    setMessages([]);
    setMembers([]);
    setPresence(new Set());
    setReplyTo(null);
    setEventCursor(null);
    setOlderCursor(null);
    stickRef.current = true;
    let active = true;
    void (async () => {
      if (!active) return;
      await load();
    })();
    return () => {
      active = false;
    };
  }, [load]);

  useEffect(() => {
    if (eventCursor === null) return;
    let client: RealtimeClient | null = null;
    const timer = setTimeout(() => {
      client = new RealtimeClient(
        api,
        group.id,
        {
          onEvent: (event) => {
            if (event.type === "message.created") {
              try {
                const parsed = payloadObject(event.payload) as {
                  messageId?: string;
                  content?: string;
                  senderType?: Message["senderType"];
                  senderId?: string;
                  rootMessageId?: string | null;
                  replyToMessageId?: string | null;
                  hop?: number;
                  seq?: number;
                  threadId?: string | null;
                };
                if (!parsed.messageId || parsed.threadId) return;
                const message: Message = {
                  id: parsed.messageId,
                  groupId: group.id,
                  threadId: null,
                  senderType: parsed.senderType ?? "user",
                  senderId: parsed.senderId ?? "",
                  content: parsed.content ?? "",
                  rootMessageId: parsed.rootMessageId ?? null,
                  replyToMessageId: parsed.replyToMessageId ?? null,
                  hop: parsed.hop ?? 0,
                  seq: parsed.seq ?? event.seq,
                  createdAt: event.createdAt,
                };
                setMessages((current) => mergeMessages(current, [message]));
              } catch {
                return;
              }
            } else if (event.type === "message.deleted") {
              try {
                const parsed = payloadObject(event.payload) as { messageId?: string };
                if (parsed.messageId)
                  setMessages((current) => removeById(current, parsed.messageId!));
              } catch {
                return;
              }
            }
          },
          onPresence: (next) => {
            if (groupIdRef.current !== group.id) return;
            setPresence(
              new Set(next.agents.filter((agent) => agent.online).map((agent) => agent.agentId)),
            );
            const presenceGroupId = group.id;
            void api
              .listMembers(presenceGroupId)
              .then((result) => {
                if (groupIdRef.current === presenceGroupId) setMembers(result.members);
              })
              .catch(() => undefined);
          },
          onState: (next, error) => {
            setState(next);
            if (next === "open") setConnectionError(null);
            else if (error) setConnectionError(error);
          },
        },
        eventCursor,
      );
      if (import.meta.env.DEV) {
        (window as unknown as { __roomRealtime?: RealtimeClient }).__roomRealtime = client;
      }
      client.connect();
    }, 0);
    return () => {
      clearTimeout(timer);
      if (import.meta.env.DEV) {
        delete (window as unknown as { __roomRealtime?: RealtimeClient }).__roomRealtime;
      }
      client?.close();
    };
  }, [api, group.id, eventCursor]);

  useEffect(() => {
    if (stickRef.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  const send = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const content = input.trim();
    if (!content || sending || group.status === "archived") return;
    setSending(true);
    try {
      const result = await api.postMessage(group.id, {
        content,
        replyToMessageId: replyTo?.id,
        clientMessageId: `web-${randomId()}`,
      });
      setMessages((current) => mergeMessages(current, [result.message]));
      setInput("");
      setReplyTo(null);
    } catch (err) {
      onError(err);
    } finally {
      setSending(false);
    }
  };

  const remove = async (message: Message) => {
    try {
      await api.deleteMessage(message.id);
      setMessages((current) => removeById(current, message.id));
      notify("消息已删除");
    } catch (err) {
      onError(err);
    }
  };

  const nameOf = (message: Message): string => {
    if (message.senderType === "system") return "系统";
    const member = members.find(
      (item) => item.memberType === message.senderType && item.memberId === message.senderId,
    );
    return member?.displayName ?? message.senderId.slice(0, 8);
  };

  const onlineAgents = members.filter(
    (member) => member.memberType === "agent" && (presence.has(member.memberId) || member.online),
  );

  const insertMention = (name: string) => {
    setInput((current) => {
      const separator = current.length === 0 || current.endsWith(" ") ? "" : " ";
      return `${current}${separator}@${name} `;
    });
    inputRef.current?.focus();
  };

  return (
    <div className="chat">
      <div className="topbar chat-topbar">
        <div className="channel-title">
          <div className="eyebrow">CHANNEL</div>
          <div className="channel-line">
            <span className="hash" aria-hidden="true">
              #
            </span>
            <h1>{group.name}</h1>
          </div>
        </div>
        <div className="channel-actions">
          <label className="agent-picker">
            <span>Default Agent</span>
            <select
              className="input"
              value=""
              onChange={(event) => {
                if (event.target.value) insertMention(event.target.value);
              }}
            >
              <option value="">选择要 @ 的 Agent</option>
              {onlineAgents.map((member) => (
                <option key={member.memberId} value={member.displayName}>
                  {member.displayName}
                </option>
              ))}
            </select>
          </label>
          <span className={`live-pill ${state}`} title={connectionError ?? undefined}>
            <span className={`dot ${state === "open" ? "online" : "off"}`} />
            {state === "open" ? "实时已连接" : "连接中…"}
          </span>
          <button
            className="icon-button channel-settings"
            type="button"
            title="群组设置"
            aria-label="群组设置"
            onClick={() => setSettingsOpen(true)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <circle cx="8" cy="8" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path
                d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.5 3.5l1.2 1.2M11.3 11.3l1.2 1.2M12.5 3.5l-1.2 1.2M4.7 11.3l-1.2 1.2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <button className="btn btn-ghost" type="button" onClick={onDebug}>
            Debug
          </button>
        </div>
      </div>
      {group.status === "archived" && (
        <div className="chat-archived">
          该群组已归档，只能浏览历史消息；在左侧「群聊管理」（⚙）中恢复后才能继续发言。
        </div>
      )}
      <div className="chat-body">
        <div className="chat-main">
          <div
            className="messages"
            ref={listRef}
            onScroll={() => {
              const el = listRef.current;
              if (!el) return;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            {state !== "open" && connectionError && (
              <div className="chat-connection-warning">{connectionError}</div>
            )}
            {olderCursor !== null && (
              <button
                className="link small load-earlier"
                onClick={() => {
                  const cursor = olderCursor;
                  if (cursor === null) return;
                  const el = listRef.current;
                  const previousHeight = el?.scrollHeight ?? 0;
                  const previousTop = el?.scrollTop ?? 0;
                  const olderGroupId = group.id;
                  void api
                    .listMessages(olderGroupId, { limit: 50, before: cursor })
                    .then((page) => {
                      if (groupIdRef.current !== olderGroupId) return;
                      setMessages((current) => mergeMessages(page.items, current));
                      setOlderCursor(page.nextCursor);
                      requestAnimationFrame(() => {
                        if (!el || groupIdRef.current !== olderGroupId) return;
                        el.scrollTop = previousTop + (el.scrollHeight - previousHeight);
                        stickRef.current = false;
                      });
                    })
                    .catch(onErrorRef.current);
                }}
              >
                加载更早消息
              </button>
            )}
            {messages.length === 0 && <Empty>还没有消息。向 Agent 打个招呼吧。</Empty>}
            {messages.map((message) => {
              const senderName = nameOf(message);
              const kind =
                message.senderType === "agent"
                  ? "agent"
                  : message.senderType === "system"
                    ? "system"
                    : "user";
              return (
                <article
                  key={message.id}
                  className={`message ${message.senderType}${message.senderId === me.id ? " mine" : ""}`}
                >
                  <Avatar
                    name={senderName}
                    kind={kind}
                    size="md"
                    online={kind === "agent" ? presence.has(message.senderId) : undefined}
                  />
                  <div className="message-body">
                    <header>
                      <strong>{senderName}</strong>
                      <span className={`role-tag ${kind}`}>
                        {kind === "system" ? "system" : kind}
                      </span>
                      <span className="time">{formatTime(message.createdAt)}</span>
                      {message.senderType !== "system" && (
                        <span className="message-actions">
                          <button className="link small" onClick={() => setReplyTo(message)}>
                            回复
                          </button>
                          {(message.senderId === me.id ||
                            me.role === "owner" ||
                            me.role === "admin") && (
                            <button className="link small" onClick={() => setDeleteTarget(message)}>
                              删除
                            </button>
                          )}
                        </span>
                      )}
                    </header>
                    {message.replyToMessageId && (
                      <div className="reply-quote">
                        {(() => {
                          const original = messages.find(
                            (item) => item.id === message.replyToMessageId,
                          );
                          return original ? <>回复 {nameOf(original)}</> : <>回复「较早的消息」</>;
                        })()}
                      </div>
                    )}
                    <div className="bubble">{message.content}</div>
                    {message.hop > 0 && <div className="muted tiny">hop {message.hop}</div>}
                  </div>
                </article>
              );
            })}
            <div ref={bottomRef} />
          </div>
          <form className="composer" onSubmit={(event) => void send(event)}>
            {replyTo && (
              <div className="reply-bar">
                回复 {nameOf(replyTo)}：{replyTo.content.slice(0, 60)}
                <button type="button" className="link" onClick={() => setReplyTo(null)}>
                  取消
                </button>
              </div>
            )}
            <div className="mention-row">
              <span className="muted small">Mention</span>
              {onlineAgents.map((member) => (
                <button
                  key={member.memberId}
                  type="button"
                  className="mention-chip"
                  onClick={() => insertMention(member.displayName)}
                >
                  @{member.displayName}
                </button>
              ))}
              {onlineAgents.length === 0 && <span className="muted small">暂无在线 Agent</span>}
            </div>
            <div className="composer-row">
              <textarea
                ref={inputRef}
                className="input textarea"
                value={input}
                placeholder={
                  group.status === "archived"
                    ? "群组已归档，无法发言"
                    : `以 ${me.displayName} 的身份发言…`
                }
                disabled={group.status === "archived"}
                rows={2}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send(event);
                  }
                }}
              />
              <Button
                variant="primary"
                type="submit"
                disabled={sending || !input.trim() || group.status === "archived"}
              >
                {sending ? "发送中…" : "发送"}
              </Button>
            </div>
          </form>
        </div>
        {railOpen ? (
          <MemberRail
            api={api}
            group={group}
            me={me}
            onError={onError}
            onClose={() => {
              setRailOpen(false);
              localStorage.setItem(RAIL_STORAGE_KEY, "0");
            }}
          />
        ) : (
          <MateRail
            members={members}
            presence={presence}
            expanded={false}
            onToggle={() => {
              setRailOpen(true);
              localStorage.setItem(RAIL_STORAGE_KEY, "1");
            }}
          />
        )}
      </div>
      <div className="presence-bar" role="status" aria-label="在线成员">
        <span className="presence-leading">频道</span>
        <div className="presence-chips">
          {members.map((member) => {
            const online =
              member.memberType === "agent"
                ? presence.has(member.memberId) || member.online === true
                : true;
            return (
              <span
                key={`${member.memberType}-${member.memberId}`}
                className={`presence-chip ${online ? "" : "offline"}`}
              >
                <span className={`dot ${online ? "online" : "off"}`} />
                {member.displayName}
                <span className="presence-kind">
                  {member.memberType === "agent" ? "agent" : "成员"}
                </span>
              </span>
            );
          })}
          <span className="quota-slot">额度 · 预留</span>
        </div>
        <button
          type="button"
          className="presence-rail-toggle"
          onClick={() => {
            const next = !railOpen;
            setRailOpen(next);
            localStorage.setItem(RAIL_STORAGE_KEY, next ? "1" : "0");
          }}
        >
          {railOpen ? "收起成员" : "全部成员"}
        </button>
      </div>
      {settingsOpen && (
        <GroupSettingsDialog
          api={api}
          group={group}
          ownerName={
            members.find((member) => member.memberRole === "owner")?.displayName ?? me.displayName
          }
          onClose={() => setSettingsOpen(false)}
          onSaved={onGroupChanged}
          onError={onError}
        />
      )}
      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这条消息？"
        description="删除后群成员将不再看到它。"
        confirmLabel="删除"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void remove(target);
        }}
      />
    </div>
  );
}

function randomId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") cryptoApi.getRandomValues(bytes);
  else
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
