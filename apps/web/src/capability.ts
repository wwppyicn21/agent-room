export type AdapterLevel = "A" | "B" | "C" | "D";

export interface AdapterCapabilityView {
  level: AdapterLevel;
  label: string;
  modes: string[];
  note: string;
}

const LEVEL_LABELS: Record<AdapterLevel, string> = {
  A: "A · 原生会话完整链路",
  B: "B · 原生会话部分能力",
  C: "C · 独立会话",
  D: "D · 未验证 / 仅 legacy",
};

export function adapterCapability(raw: string | undefined): AdapterCapabilityView {
  let parsed: {
    attachExistingSession?: boolean;
    createSession?: boolean;
    streamEvents?: boolean;
    readHistory?: boolean;
    sendMessage?: boolean;
    deliveryModes?: string[];
  } = {};
  try {
    parsed = raw ? (JSON.parse(raw) as typeof parsed) : {};
  } catch {
    parsed = {};
  }
  const modes = Array.isArray(parsed.deliveryModes) ? parsed.deliveryModes : [];
  const native = modes.includes("native_push");
  const fullNative =
    native &&
    parsed.attachExistingSession &&
    parsed.sendMessage &&
    parsed.readHistory &&
    parsed.streamEvents;
  const level: AdapterLevel = fullNative
    ? "A"
    : native
      ? "B"
      : modes.includes("independent_session")
        ? "C"
        : "D";
  const note =
    level === "A"
      ? "声明绑定原生 Session，可读历史并可确认 transcript。"
      : level === "B"
        ? "声明原生投递，但缺少 attach/readHistory/streamEvents 中的至少一项。"
        : level === "C"
          ? "使用独立 Session；不能当作原生会话或 transcript_confirmed。"
          : "没有可验证的 deliveryMode；仅按 legacy 能力处理。";
  return { level, label: LEVEL_LABELS[level], modes, note };
}
