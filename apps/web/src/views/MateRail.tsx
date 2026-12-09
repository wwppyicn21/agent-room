import type { Member } from "../api";
import { Avatar } from "../ui";

interface MateRailProps {
  members: Member[];
  presence: Set<string>;
  expanded: boolean;
  onToggle: () => void;
}

/**
 * Narrow always-on rail on the right edge of the chat: the people who matter in
 * this channel as a vertical avatar stack, with one control to open the full
 * member panel. Modelled on BotHouse's topbar avatar home, moved to the side so
 * the chat header stays quiet.
 */
export function MateRail({ members, presence, expanded, onToggle }: MateRailProps) {
  const isOnline = (member: Member): boolean =>
    presence.has(member.memberId) || member.online === true;
  const agents = members
    .filter((member) => member.memberType === "agent")
    .sort((a, b) => Number(isOnline(b)) - Number(isOnline(a)));
  const users = members.filter((member) => member.memberType === "user");
  const ordered = [...agents, ...users].slice(0, 10);

  return (
    <aside className="mate-rail" aria-label="频道成员">
      <span className="mate-rail-label">成员</span>
      {ordered.map((member) => {
        const online = member.memberType === "agent" ? isOnline(member) : undefined;
        return (
          <button
            key={`${member.memberType}-${member.memberId}`}
            type="button"
            className={`mate-button ${expanded ? "selected" : ""}`}
            title={`${member.displayName}${member.memberType === "agent" ? (online ? " · 在线" : " · 离线") : ""}`}
            aria-label={member.displayName}
            onClick={onToggle}
          >
            <Avatar name={member.displayName} kind={member.memberType} size="sm" online={online} />
          </button>
        );
      })}
      {ordered.length === 0 && <span className="muted tiny">空</span>}
      <hr className="rail-divider" />
      <button
        type="button"
        className={`rail-expand ${expanded ? "active" : ""}`}
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={expanded ? "收起成员面板" : "展开成员面板"}
        title={expanded ? "收起成员面板" : "展开成员面板"}
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          {expanded ? (
            <path
              d="M6 3.5 10.5 8 6 12.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <>
              <circle
                cx="5.5"
                cy="5.2"
                r="2.3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
              />
              <path
                d="M1.8 13c0-2 1.7-3.3 3.7-3.3S9.2 11 9.2 13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
              <circle
                cx="11.2"
                cy="5.8"
                r="1.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              />
              <path
                d="M10.3 9.8c2-.2 3.8 1 3.9 3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </>
          )}
        </svg>
      </button>
    </aside>
  );
}
