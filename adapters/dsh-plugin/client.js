/* global document, window */
/**
 * DSH Client half for @room/dsh-plugin.
 *
 * Contributes a configuration section to the Agent Room plugin's detail page
 * under Plugins where the operator can edit the plugin's own config entry
 * (`include:agent-room`) without touching the profile patch. The form reads and
 * writes through the client `configForms` service, so validation, revision
 * checks and persistence stay owned by the settings provider.
 */
window.__ModuleLoader__.load({
  id: "@room/dsh-plugin",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const NS = "agentRoom";

    const en = {
      tab: "Agent Room",
      title: "Agent Room bridge",
      description:
        "Bridge explicitly mapped Agent Room groups into independent DSH sessions. A group may map to one session; a session may serve one group.",
      connection: "Connection",
      baseUrl: "Room server URL",
      baseUrlHint:
        "Options come from roomBaseUrls in the plugin's config.yml; the built-in list contains the public and the local address. The plugin keeps its own Ed25519 key under the profile data directory.",
      baseUrlLocal: "local",
      baseUrlPublic: "public",
      forwarding: "Group to Session forwarding",
      forwardingHint:
        "Add one row per Room group. Messages in that group are forwarded into the bound DSH session; replies return to the same Room thread.",
      groupId: "Group ID",
      sessionId: "DSH session ID",
      label: "Label (optional)",
      add: "Add mapping",
      remove: "Remove",
      save: "Save",
      saving: "Saving...",
      saved: "Saved. Changes apply within a second; the plugin reconnects if the Room URL changed.",
      saveFailed: "The settings provider rejected the change.",
      loading: "Loading plugin settings...",
      unavailable: "This plugin configuration is not available in the current profile.",
      notWritable: "The current settings document is read-only.",
      empty: "No group is mapped yet. Messages are not forwarded until you add a row and save.",
      invalidGroup: "Every mapping needs a non-empty Group ID.",
      invalidSession: "Every mapping needs a non-empty DSH session ID.",
      duplicateGroup: "The same Group ID appears more than once.",
      duplicateSession: "One DSH session cannot serve more than one group.",
      invalidBaseUrl: "The Room server URL must not be empty.",
      identity: "Identity",
      publicKey: "Agent public key",
      publicKeyHint:
        "Register this key for the agent in Agent Room. It is read-only here and shown so you can copy it.",
      publicKeyPending:
        "The plugin has not published its key yet. Restart the plugin once; it will appear here automatically.",
      copy: "Copy",
      copied: "Public key copied.",
      copyFailed: "Could not copy the public key.",
      autoMapping: "Automatic mapping",
      autoMappingHint:
        "When a message arrives for a group without a mapping, create a DSH session in the default workspace and remember it.",
      defaultWorkspace: "Default workspace",
      defaultWorkspaceHint:
        "New sessions are created in this DSH workspace. Pick one of the workspaces already registered in DSH.",
      defaultWorkspaceNone: "Select a workspace...",
      defaultWorkspaceEmpty:
        "No DSH workspace is registered yet. Create one from the sidebar first.",
      legacyWorkspaceHint: "Legacy path (used only until you select a workspace):",
      workspacePathHint: "Selected workspace path:",
      autoMap: "Create a session automatically for a new group",
      emptyAuto: "No manual mapping. Auto-created mappings appear in Runtime status above.",
      panelLabel: "Agent Room",
      panelTitle: "Agent Room bridge",
      panelSubtitle: "Read-only view of the DSH plugin: connection, mappings and delivery health.",
      refresh: "Refresh",
      panelLoadFailed: "Could not load the plugin state.",

      runtime: "Runtime status",
      runtimeHint:
        "Read-only live view from the plugin. Refreshes every 5 seconds; mappings are persisted in deliveries.json.",
      runtimeUnavailable: "Runtime status is unavailable.",
      connected: "Connected",
      disconnected: "Disconnected",
      agentId: "Agent ID",
      deliveryCounts: "Deliveries",
      mappings: "Mappings",
      noMappingsRuntime: "No mapping has been created yet.",
      lastSeq: "Last seq",
      contextEpoch: "Epoch",
      mappingState: "State",
      stateActive: "active",
      stateStale: "handoff",
      loadFailed: "Could not load the plugin settings.",
      retry: "Retry",
      settingsSaved: "Settings written to config.yml and applied immediately.",
      tokenRequired: "Enter both the client id and the client secret.",
      tokenSaved: "Token saved to token.json; the connection retries automatically.",
      access: "Cloudflare Access",
      accessHint:
        "Public targets (anything other than 127.0.0.1) need a Cloudflare Access service token. The plugin stores it in token.json next to config.yml and never reads it from DSH configuration.",
      tokenId: "CF-Access-Client-Id",
      tokenSecret: "CF-Access-Client-Secret",
      tokenSave: "Save token",
      tokenFile: "Token file",
      tokenConfigured: "token.json exists",
      tokenMissing: "token.json is missing; public connections stop",
      tokenActive: "carried on the current connection",
      tokenValidBadge: "Valid token installed",
      tokenValidNotice:
        "A valid token.json is already installed (CF-Access-Client-Id and CF-Access-Client-Secret are both present); no need to enter it again.",
      tokenValidActive: " The current connection carries this token.",
      tokenValidLocal: " The current Room URL is local, so Cloudflare Access is not needed.",
      tokenInvalidNotice: "token.json exists but is not usable: malformed JSON or a missing key.",
      tokenReplace: "Replace token",
      tokenCollapse: "Collapse",
      tokenStateValid: "valid",
      tokenStateInvalid: "invalid",
      advanced: "Advanced",
      advancedHint: "Limits and defaults. The defaults are fine for most deployments.",
      policy: "Session creation",
      policyHint:
        "never: only prompt sessions that already exist. explicit: allow creating a session for a mapped group when that session is gone.",
      policyNever: "never (never create)",
      policyExplicit: "explicit (only for existing groups)",
      maxReplyChars: "Maximum reply characters",
      turnTimeoutMs: "Turn timeout (ms)",
      replyPrefix: "Reply prefix",
      deliveryRetentionDays: "Delivery retention (days)",
      agentKeyPath: "Agent key path (blank uses the data directory)",
      agentKeyPathHint: "Ed25519 private key used for Room authentication. Leave blank unless you must move it.",
      configFile: "Configuration file",
      configFileError: "Configuration error",
      managedHint:
        "These settings live in the plugin's own config.yml. DSH configuration files only bootstrap enabled/dataDir.",
    };
    const zh = {
      tab: "Agent Room",
      title: "Agent Room 桥接",
      description:
        "把显式映射的 Agent Room 群组桥接到独立的 DSH 会话。一个群组只能映射一个会话，一个会话也只能服务一个群组。",
      connection: "连接",
      baseUrl: "Room 服务地址",
      baseUrlHint:
        "选项来自插件 config.yml 中的 roomBaseUrls；内置列表包含公网地址和本地地址。插件会在当前 profile 数据目录中维护自己的 Ed25519 密钥。",
      baseUrlLocal: "本地",
      baseUrlPublic: "公网",
      forwarding: "群组到会话的转发",
      forwardingHint:
        "每行对应一个 Room 群组。该群的消息会转发进绑定的 DSH 会话，回复会回到同一个 Room 话题。",
      groupId: "群组 ID",
      sessionId: "DSH 会话 ID",
      label: "备注（可选）",
      add: "添加映射",
      remove: "删除",
      save: "保存",
      saving: "保存中…",
      saved: "已保存，约 1 秒内生效；Room 地址变化时插件会自动重连。",
      saveFailed: "设置服务拒绝了本次修改。",
      loading: "正在加载插件设置…",
      unavailable: "当前 profile 中无法使用此插件配置。",
      notWritable: "当前设置文档为只读。",
      empty: "尚未映射任何群组。添加并保存后才会转发消息。",
      invalidGroup: "每个映射都需要非空的群组 ID。",
      invalidSession: "每个映射都需要非空的 DSH 会话 ID。",
      duplicateGroup: "同一个群组 ID 出现了多次。",
      duplicateSession: "同一个 DSH 会话不能服务多个群组。",
      invalidBaseUrl: "Room 服务地址不能为空。",
      identity: "身份",
      publicKey: "Agent 公钥",
      publicKeyHint: "在 Agent Room 中为该 Agent 登记此公钥。此处只读展示，方便复制。",
      publicKeyPending: "插件尚未发布公钥。重启一次插件后会自动显示在这里。",
      copy: "复制",
      copied: "公钥已复制。",
      copyFailed: "复制公钥失败。",
      autoMapping: "自动映射",
      autoMappingHint: "当未映射的群组收到消息时，在默认工作区创建 DSH 会话并记住该映射。",
      defaultWorkspace: "默认工作区",
      defaultWorkspaceHint: "新会话会创建在这个 DSH 工作区中。请选择 DSH 里已有的工作区。",
      defaultWorkspaceNone: "选择工作区…",
      defaultWorkspaceEmpty: "DSH 里还没有工作区。请先在侧边栏创建一个。",
      legacyWorkspaceHint: "旧版路径（选择工作区后不再使用）：",
      workspacePathHint: "所选工作区路径：",
      autoMap: "新群组首次收到消息时自动创建会话",
      emptyAuto: "没有手动映射。自动创建的映射显示在上方运行状态中。",
      panelLabel: "Agent Room",
      panelTitle: "Agent Room 桥接",
      panelSubtitle: "DSH 插件的只读视图：连接、映射与投递健康状况。",
      refresh: "刷新",
      panelLoadFailed: "读取插件状态失败。",

      runtime: "运行状态",
      runtimeHint: "插件提供的只读实时状态，每 5 秒刷新；映射持久化在 deliveries.json。",
      runtimeUnavailable: "暂时读取不到运行状态。",
      connected: "已连接",
      disconnected: "未连接",
      agentId: "Agent ID",
      deliveryCounts: "投递",
      mappings: "映射",
      noMappingsRuntime: "还没有创建任何映射。",
      lastSeq: "最后 seq",
      contextEpoch: "轮次",
      mappingState: "状态",
      stateActive: "正常",
      stateStale: "handoff",
      loadFailed: "读取插件设置失败。",
      retry: "重试",
      settingsSaved: "设置已写入 config.yml 并立即生效。",
      tokenRequired: "请同时填写 client id 与 client secret。",
      tokenSaved: "Token 已保存到 token.json，连接会自动重试。",
      access: "Cloudflare Access",
      accessHint:
        "公网地址（非 127.0.0.1）需要 Cloudflare Access 服务令牌。插件保存在与 config.yml 同目录的 token.json 中，不会从 DSH 配置读取。",
      tokenId: "CF-Access-Client-Id",
      tokenSecret: "CF-Access-Client-Secret",
      tokenSave: "保存 Token",
      tokenFile: "Token 文件",
      tokenConfigured: "token.json 已存在",
      tokenMissing: "缺少 token.json，公网连接会停止",
      tokenActive: "当前连接已携带",
      tokenValidBadge: "已配置有效密钥",
      tokenValidNotice:
        "已检测到合法的 token.json（CF-Access-Client-Id 与 CF-Access-Client-Secret 均已配置），无需重复填写。",
      tokenValidActive: "当前公网连接已携带该令牌。",
      tokenValidLocal: "当前 Room 地址是本机地址，不需要 Cloudflare Access。",
      tokenInvalidNotice: "token.json 已存在但不可用：JSON 格式错误或缺少密钥。",
      tokenReplace: "更换 Token",
      tokenCollapse: "收起",
      tokenStateValid: "有效",
      tokenStateInvalid: "无效",
      advanced: "高级",
      advancedHint: "限额与默认值；大多数部署保持默认即可。",
      policy: "会话创建策略",
      policyHint:
        "never：只向已存在的会话发提示。explicit：映射的会话不存在时，允许为已映射的群组创建会话。",
      policyNever: "never（从不创建）",
      policyExplicit: "explicit（仅已映射群组）",
      maxReplyChars: "回复最大字符数",
      turnTimeoutMs: "轮次超时（毫秒）",
      replyPrefix: "回复前缀",
      deliveryRetentionDays: "投递记录保留天数",
      agentKeyPath: "Agent 密钥路径（留空使用数据目录）",
      agentKeyPathHint: "用于 Room 认证的 Ed25519 私钥；除非需要迁移，否则留空。",
      configFile: "配置文件",
      configFileError: "配置错误",
      managedHint: "这些设置保存在插件自己的 config.yml 中；DSH 配置只提供 enabled/dataDir 两个引导项。",
    };

    function arrayValue(value) {
      return Array.isArray(value) ? value : [];
    }

    function isLocalUrl(value) {
      try {
        const hostname = new URL(value).hostname.toLowerCase();
        if (hostname === "localhost" || hostname === "::1" || hostname === "[::1]") return true;
        if (hostname === "127.0.0.1" || hostname.startsWith("127.")) return true;
        if (hostname.endsWith(".localhost")) return true;
        return false;
      } catch {
        return false;
      }
    }

    function rowKey(row, index) {
      return `${index}:${row.groupId}`;
    }

    function blankRow() {
      return { groupId: "", sessionId: "", label: "" };
    }

    const EMPTY_WORKSPACES = [];

    function SettingsPage(props) {
      const t = props.t || ((key) => key);
      const [settings, setSettings] = React.useState(null);
      const [meta, setMeta] = React.useState({ configFile: "", configFileError: null, access: null });
      const [status, setStatus] = React.useState("loading");
      const [loadError, setLoadError] = React.useState("");
      const [error, setError] = React.useState("");
      const [notice, setNotice] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [token, setToken] = React.useState({ clientId: "", clientSecret: "" });
      const [tokenBusy, setTokenBusy] = React.useState(false);
      const [tokenExpanded, setTokenExpanded] = React.useState(false);
      const [tokenNotice, setTokenNotice] = React.useState("");
      const [runtime, setRuntime] = React.useState(null);
      const [runtimeError, setRuntimeError] = React.useState("");

      const endpoint = (path) => new URL(path, document.baseURI).toString();

      const load = React.useCallback(async () => {
        setStatus((current) => (current === "ready" ? current : "loading"));
        try {
          const response = await fetch(endpoint("agent-room/api/config"), {
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          const config = payload && payload.config ? payload.config : null;
          if (!config) throw new Error("missing config");
          setSettings({
            ...config,
            groups: arrayValue(config.groups).map((group) => ({
              groupId: group.groupId || "",
              sessionId: group.sessionId || "",
              label: group.label || "",
            })),
          });
          setMeta({
            configFile: (payload.state && payload.state.configFile) || "",
            configFileError: (payload.state && payload.state.configFileError) || null,
            access: (payload.state && payload.state.access) || null,
          });
          setStatus("ready");
          setLoadError("");
        } catch (cause) {
          setStatus("error");
          setLoadError(cause && cause.message ? String(cause.message) : "error");
        }
      }, []);
      React.useEffect(() => {
        void load();
      }, [load]);

      React.useEffect(() => {
        let active = true;
        const refresh = async () => {
          try {
            const response = await fetch(endpoint("agent-room/api/state"), {
              credentials: "same-origin",
              cache: "no-store",
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            if (!active) return;
            setRuntime(payload && payload.state ? payload.state : null);
            if (payload && payload.state && payload.state.access) {
              setMeta((current) => ({ ...current, access: payload.state.access }));
            }
            setRuntimeError("");
          } catch (cause) {
            if (active) {
              setRuntime(null);
              setRuntimeError(cause && cause.message ? String(cause.message) : "error");
            }
          }
        };
        void refresh();
        const timer = window.setInterval(() => void refresh(), 5000);
        return () => {
          active = false;
          window.clearInterval(timer);
        };
      }, []);

      const workspaceSource = props.workspaces && props.workspaces.list;
      const [workspaceItems, setWorkspaceItems] = React.useState(EMPTY_WORKSPACES);
      React.useEffect(() => {
        if (!workspaceSource) {
          setWorkspaceItems(EMPTY_WORKSPACES);
          return () => {};
        }
        const read = () => {
          const snapshot = workspaceSource.getSnapshot();
          setWorkspaceItems((snapshot && snapshot.items) || EMPTY_WORKSPACES);
        };
        read();
        return workspaceSource.subscribe(read);
      }, [workspaceSource]);

      if (status === "loading") {
        return h("div", { style: { padding: "24px 4px", opacity: 0.7 } }, t("loading"));
      }
      if (status === "error") {
        return h(
          "div",
          { style: { padding: "24px 4px", opacity: 0.7 } },
          h("p", null, t("loadFailed")),
          h("pre", { style: { fontSize: 11, whiteSpace: "pre-wrap" } }, loadError),
          h(
            "button",
            {
              type: "button",
              onClick: () => void load(),
              style: { marginTop: 8, padding: "6px 12px", borderRadius: 6, border: "1px solid color-mix(in srgb, currentColor 22%, transparent)", background: "transparent", color: "inherit", cursor: "pointer" },
            },
            t("retry"),
          ),
        );
      }
      if (!settings) return null;

      const writable = !busy;
      const selectedWorkspaceId =
        settings.defaultWorkspaceId ||
        (workspaceItems.find((workspace) => workspace.path === settings.defaultWorkspace)
          ?.workspaceId ?? "");
      const selectedWorkspace = workspaceItems.find(
        (workspace) => workspace.workspaceId === selectedWorkspaceId,
      );
      const baseUrlOptions = [];
      for (const value of [...arrayValue(settings.roomBaseUrls), settings.roomBaseUrl]) {
        if (typeof value === "string" && value && !baseUrlOptions.includes(value)) {
          baseUrlOptions.push(value);
        }
      }
      const setField = (field, value) =>
        setSettings((current) => ({ ...current, [field]: value }));
      const updateRow = (index, field, value) => {
        setSettings((current) => ({
          ...current,
          groups: current.groups.map((row, rowIndex) =>
            rowIndex === index ? { ...row, [field]: value } : row,
          ),
        }));
      };

      const validate = () => {
        setError("");
        setNotice("");
        if (!settings.roomBaseUrl.trim()) return { error: t("invalidBaseUrl") };
        const groups = settings.groups
          .map((row) => ({
            groupId: row.groupId.trim(),
            sessionId: row.sessionId.trim(),
            label: row.label.trim(),
          }))
          .filter((row) => row.groupId || row.sessionId || row.label);
        const groupSeen = new Set();
        const sessionSeen = new Set();
        for (const row of groups) {
          if (!row.groupId) return { error: t("invalidGroup") };
          if (!row.sessionId) return { error: t("invalidSession") };
          if (groupSeen.has(row.groupId)) return { error: t("duplicateGroup") };
          if (sessionSeen.has(row.sessionId)) return { error: t("duplicateSession") };
          groupSeen.add(row.groupId);
          sessionSeen.add(row.sessionId);
        }
        const int = (key) => {
          const value = Number(settings[key]);
          return Number.isFinite(value) ? Math.round(value) : Number(settings[key]);
        };
        return {
          config: {
            roomBaseUrl: settings.roomBaseUrl.trim(),
            agentKeyPath: (settings.agentKeyPath || "").trim(),
            defaultWorkspaceId: selectedWorkspaceId,
            defaultWorkspace: selectedWorkspaceId ? "" : (settings.defaultWorkspace || "").trim(),
            sessionCreationPolicy: settings.sessionCreationPolicy === "explicit" ? "explicit" : "never",
            autoMapNewGroups: Boolean(settings.autoMapNewGroups),
            groups,
            maxReplyChars: int("maxReplyChars"),
            turnTimeoutMs: int("turnTimeoutMs"),
            replyPrefix: settings.replyPrefix || "",
            deliveryRetentionDays: int("deliveryRetentionDays"),
          },
        };
      };

      const save = async () => {
        const checked = validate();
        if (checked.error) {
          setError(checked.error);
          return;
        }
        setBusy(true);
        try {
          const response = await fetch(endpoint("agent-room/api/config"), {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ config: checked.config }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
          if (payload.config) setSettings({ ...payload.config, groups: arrayValue(payload.config.groups) });
          if (payload.state) {
            setMeta({
              configFile: payload.state.configFile || "",
              configFileError: payload.state.configFileError || null,
              access: payload.state.access || null,
            });
          }
          setNotice(t("settingsSaved"));
        } catch (cause) {
          setError(cause && cause.message ? String(cause.message) : t("saveFailed"));
        } finally {
          setBusy(false);
        }
      };

      const saveToken = async () => {
        setError("");
        setTokenNotice("");
        if (!token.clientId.trim() || !token.clientSecret.trim()) {
          setError(t("tokenRequired"));
          return;
        }
        setTokenBusy(true);
        try {
          const response = await fetch(endpoint("agent-room/api/token"), {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ clientId: token.clientId.trim(), clientSecret: token.clientSecret.trim() }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
          setToken({ clientId: "", clientSecret: "" });
          setTokenNotice(t("tokenSaved"));
          setMeta((current) => ({ ...current, access: payload.access || current.access }));
          setTokenExpanded(false);
        } catch (cause) {
          setError(cause && cause.message ? String(cause.message) : t("saveFailed"));
        } finally {
          setTokenBusy(false);
        }
      };

      const labelStyle = { fontSize: 12, opacity: 0.72, marginBottom: 4, display: "block" };
      const inputStyle = {
        width: "100%",
        boxSizing: "border-box",
        padding: "7px 9px",
        borderRadius: 6,
        border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
        background: "transparent",
        color: "inherit",
        font: "inherit",
      };
      const cardStyle = {
        border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
        borderRadius: 10,
        padding: "14px 16px",
        marginBottom: 14,
      };
      const hintStyle = { margin: "6px 0 0", fontSize: 12, opacity: 0.62, lineHeight: 1.5 };
      const buttonStyle = (enabled) => ({
        padding: "7px 12px",
        borderRadius: 6,
        border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
        background: "transparent",
        color: "inherit",
        cursor: enabled ? "pointer" : "not-allowed",
        opacity: enabled ? 1 : 0.5,
      });
      const field = (label, hint, control) =>
        h(
          "label",
          { style: { display: "block", marginTop: 10 } },
          h("span", { style: labelStyle }, label),
          control,
          hint ? h("p", { style: hintStyle }, hint) : null,
        );
      const publicKey = runtime && typeof runtime.publicKey === "string" ? runtime.publicKey : "";

      const rows = settings.groups.map((row, index) =>
        h(
          "div",
          {
            key: rowKey(row, index),
            style: {
              display: "grid",
              gridTemplateColumns: "minmax(0, 1.1fr) minmax(0, 1.4fr) minmax(0, 0.8fr) auto",
              gap: 8,
              alignItems: "end",
              marginBottom: 8,
            },
          },
          h(
            "label",
            null,
            h("span", { style: labelStyle }, t("groupId")),
            h("input", {
              style: inputStyle,
              value: row.groupId,
              placeholder: "grp_...",
              disabled: !writable,
              onChange: (event) => updateRow(index, "groupId", event.target.value),
            }),
          ),
          h(
            "label",
            null,
            h("span", { style: labelStyle }, t("sessionId")),
            h("input", {
              style: inputStyle,
              value: row.sessionId,
              placeholder: "session-...",
              disabled: !writable,
              onChange: (event) => updateRow(index, "sessionId", event.target.value),
            }),
          ),
          h(
            "label",
            null,
            h("span", { style: labelStyle }, t("label")),
            h("input", {
              style: inputStyle,
              value: row.label,
              disabled: !writable,
              onChange: (event) => updateRow(index, "label", event.target.value),
            }),
          ),
          h(
            "button",
            {
              type: "button",
              disabled: !writable,
              onClick: () =>
                setSettings((current) => ({
                  ...current,
                  groups: current.groups.filter((_item, rowIndex) => rowIndex !== index),
                })),
              style: buttonStyle(writable),
            },
            t("remove"),
          ),
        ),
      );
      const access = meta.access || {};
      const tokenValid = Boolean(access.tokenFileValid);
      const runtimeLine = runtimeError
        ? `${t("runtimeUnavailable")} (${runtimeError})`
        : runtime
          ? `${runtime.connected ? t("connected") : t("disconnected")} · ${t("agentId")}: ${runtime.agentId || "—"} · ${t("deliveryCounts")}: pending ${runtime.deliveries.pending} · processing ${runtime.deliveries.processing} · completed ${runtime.deliveries.completed} · failed ${runtime.deliveries.failed}`
          : t("loading");

      return h(
        "div",
        { style: { maxWidth: 980, padding: "4px 2px 24px" } },
        h("h2", { style: { margin: "0 0 6px", fontSize: 18 } }, t("title")),
        h("p", { style: { margin: "0 0 18px", opacity: 0.72, lineHeight: 1.5 } }, t("description")),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 10px", fontSize: 14 } }, t("runtime")),
          h("p", { style: { margin: "0 0 6px", fontSize: 12, opacity: 0.72 } }, runtimeLine),
          h(
            "p",
            { style: { margin: 0, fontSize: 12, opacity: 0.62 } },
            `${t("configFile")}: ${meta.configFile || "—"}`,
          ),
          meta.configFileError
            ? h(
                "p",
                { style: { margin: "6px 0 0", fontSize: 12, color: "#e5484d" } },
                `${t("configFileError")}: ${meta.configFileError}`,
              )
            : null,
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 10px", fontSize: 14 } }, t("connection")),
          field(
            t("baseUrl"),
            t("baseUrlHint"),
            h(
              "select",
              {
                style: { ...inputStyle, appearance: "auto" },
                value: settings.roomBaseUrl,
                disabled: !writable,
                onChange: (event) => setField("roomBaseUrl", event.target.value),
              },
              baseUrlOptions.length === 0
                ? h("option", { value: "" }, "—")
                : baseUrlOptions.map((url) =>
                    h(
                      "option",
                      { key: url, value: url },
                      `${url} (${isLocalUrl(url) ? t("baseUrlLocal") : t("baseUrlPublic")})`,
                    ),
                  ),
            ),
          ),
          field(
            t("defaultWorkspace"),
            selectedWorkspace
              ? `${t("workspacePathHint")} ${selectedWorkspace.path}`
              : settings.defaultWorkspace
                ? `${t("legacyWorkspaceHint")} ${settings.defaultWorkspace}`
                : workspaceItems.length === 0
                  ? t("defaultWorkspaceEmpty")
                  : t("defaultWorkspaceHint"),
            h(
              "select",
              {
                style: { ...inputStyle, appearance: "auto" },
                value: selectedWorkspaceId,
                disabled: !writable,
                onChange: (event) =>
                  setSettings((current) => ({
                    ...current,
                    defaultWorkspaceId: event.target.value,
                    defaultWorkspace: event.target.value ? "" : current.defaultWorkspace,
                  })),
              },
              h("option", { value: "" }, t("defaultWorkspaceNone")),
              workspaceItems.map((workspace) =>
                h(
                  "option",
                  { key: workspace.workspaceId, value: workspace.workspaceId },
                  workspace.title || workspace.path,
                ),
              ),
            ),
          ),
          field(
            t("policy"),
            t("policyHint"),
            h(
              "select",
              {
                style: { ...inputStyle, appearance: "auto" },
                value: settings.sessionCreationPolicy,
                disabled: !writable,
                onChange: (event) => setField("sessionCreationPolicy", event.target.value),
              },
              h("option", { value: "never" }, t("policyNever")),
              h("option", { value: "explicit" }, t("policyExplicit")),
            ),
          ),
          h(
            "label",
            { style: { display: "flex", gap: 8, alignItems: "center", marginTop: 12 } },
            h("input", {
              type: "checkbox",
              checked: Boolean(settings.autoMapNewGroups),
              disabled: !writable,
              onChange: (event) => setField("autoMapNewGroups", event.target.checked),
            }),
            h("span", { style: { fontSize: 13 } }, t("autoMap")),
          ),
          h("p", { style: hintStyle }, t("autoMappingHint")),
        ),
        h(
          "section",
          { style: cardStyle },
          h(
            "h3",
            {
              style: {
                margin: "0 0 6px",
                fontSize: 14,
                display: "flex",
                alignItems: "center",
                gap: 8,
              },
            },
            t("access"),
            tokenValid
              ? h(
                  "span",
                  {
                    style: {
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      color: "#30a46c",
                      border: "1px solid color-mix(in srgb, #30a46c 45%, transparent)",
                      background: "color-mix(in srgb, #30a46c 12%, transparent)",
                    },
                  },
                  t("tokenValidBadge"),
                )
              : null,
          ),
          h("p", { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.62, lineHeight: 1.5 } }, t("accessHint")),
          h(
            "p",
            { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.8 } },
            `${t("tokenFile")}: ${access.tokenFile || "—"} · ${
              tokenValid
                ? t("tokenStateValid")
                : access.tokenFileExists
                  ? t("tokenStateInvalid")
                  : t("tokenMissing")
            }${access.active ? ` · ${t("tokenActive")}` : ""}${access.error ? ` · ${access.error}` : ""}`,
          ),
          tokenNotice
            ? h("p", { style: { margin: "0 0 10px", fontSize: 12, color: "#30a46c" } }, tokenNotice)
            : null,
          tokenValid && !tokenExpanded
            ? h(
                "div",
                null,
                h(
                  "p",
                  { style: { margin: "0 0 10px", fontSize: 12, color: "#30a46c", lineHeight: 1.5 } },
                  `${t("tokenValidNotice")}${
                    access.publicTarget
                      ? access.active
                        ? t("tokenValidActive")
                        : ""
                      : t("tokenValidLocal")
                  }`,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    onClick: () => setTokenExpanded(true),
                    style: { ...buttonStyle(true), marginTop: 2 },
                  },
                  t("tokenReplace"),
                ),
              )
            : h(
                "div",
                null,
                !tokenValid && access.tokenFileExists
                  ? h(
                      "p",
                      { style: { margin: "0 0 10px", fontSize: 12, color: "#e5484d", lineHeight: 1.5 } },
                      `${t("tokenInvalidNotice")}${
                        access.tokenFileError ? ` ${access.tokenFileError}` : ""
                      }`,
                    )
                  : null,
                field(
                  t("tokenId"),
                  null,
                  h("input", {
                    style: inputStyle,
                    value: token.clientId,
                    autoComplete: "off",
                    disabled: tokenBusy,
                    onChange: (event) => setToken((current) => ({ ...current, clientId: event.target.value })),
                  }),
                ),
                field(
                  t("tokenSecret"),
                  null,
                  h("input", {
                    style: inputStyle,
                    type: "password",
                    value: token.clientSecret,
                    autoComplete: "new-password",
                    disabled: tokenBusy,
                    onChange: (event) => setToken((current) => ({ ...current, clientSecret: event.target.value })),
                  }),
                ),
                h(
                  "div",
                  { style: { display: "flex", gap: 8, marginTop: 10 } },
                  h(
                    "button",
                    {
                      type: "button",
                      disabled: tokenBusy,
                      onClick: () => void saveToken(),
                      style: buttonStyle(!tokenBusy),
                    },
                    tokenBusy ? t("saving") : t("tokenSave"),
                  ),
                  tokenValid
                    ? h(
                        "button",
                        {
                          type: "button",
                          disabled: tokenBusy,
                          onClick: () => setTokenExpanded(false),
                          style: buttonStyle(!tokenBusy),
                        },
                        t("tokenCollapse"),
                      )
                    : null,
                ),
              ),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 10px", fontSize: 14 } }, t("advanced")),
          h("p", { style: hintStyle }, t("advancedHint")),
          field(
            t("maxReplyChars"),
            null,
            h("input", {
              style: inputStyle,
              type: "number",
              value: settings.maxReplyChars,
              disabled: !writable,
              onChange: (event) => setField("maxReplyChars", event.target.value),
            }),
          ),
          field(
            t("turnTimeoutMs"),
            null,
            h("input", {
              style: inputStyle,
              type: "number",
              value: settings.turnTimeoutMs,
              disabled: !writable,
              onChange: (event) => setField("turnTimeoutMs", event.target.value),
            }),
          ),
          field(
            t("deliveryRetentionDays"),
            null,
            h("input", {
              style: inputStyle,
              type: "number",
              value: settings.deliveryRetentionDays,
              disabled: !writable,
              onChange: (event) => setField("deliveryRetentionDays", event.target.value),
            }),
          ),
          field(
            t("replyPrefix"),
            null,
            h("input", {
              style: inputStyle,
              value: settings.replyPrefix,
              disabled: !writable,
              onChange: (event) => setField("replyPrefix", event.target.value),
            }),
          ),
          field(
            t("agentKeyPath"),
            t("agentKeyPathHint"),
            h("input", {
              style: inputStyle,
              value: settings.agentKeyPath || "",
              placeholder: `${meta.configFile ? meta.configFile.replace(/[\\/]config\\.yml$/, "") : ""}/agent-key.pem`,
              disabled: !writable,
              onChange: (event) => setField("agentKeyPath", event.target.value),
            }),
          ),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 4px", fontSize: 14 } }, t("forwarding")),
          h("p", { style: { margin: "0 0 12px", fontSize: 12, opacity: 0.62, lineHeight: 1.5 } }, t("forwardingHint")),
          rows,
          rows.length === 0
            ? h("p", { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.62 } }, runtime && runtime.mappings && runtime.mappings.length > 0 ? t("emptyAuto") : t("empty"))
            : null,
          h(
            "button",
            {
              type: "button",
              disabled: !writable,
              onClick: () => setSettings((current) => ({ ...current, groups: [...current.groups, blankRow()] })),
              style: buttonStyle(writable),
            },
            t("add"),
          ),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 8px", fontSize: 14 } }, t("identity")),
          h("p", { style: { margin: "0 0 8px", fontSize: 12, opacity: 0.62 } }, t("publicKeyHint")),
          h("textarea", {
            readOnly: true,
            rows: publicKey ? 6 : 2,
            value: publicKey || t("publicKeyPending"),
            style: { ...inputStyle, resize: "vertical", fontFamily: "monospace", fontSize: 11 },
          }),
          h(
            "button",
            {
              type: "button",
              disabled: !publicKey,
              onClick: () => {
                void window.navigator.clipboard.writeText(publicKey).then(
                  () => setNotice(t("copied")),
                  () => setError(t("copyFailed")),
                );
              },
              style: { ...buttonStyle(Boolean(publicKey)), marginTop: 8 },
            },
            t("copy"),
          ),
          h("p", { style: hintStyle }, t("managedHint")),
        ),
        error ? h("p", { style: { color: "#e5484d", margin: "0 0 10px", fontSize: 13 } }, error) : null,
        notice ? h("p", { style: { color: "#30a46c", margin: "0 0 10px", fontSize: 13 } }, notice) : null,
        h(
          "button",
          {
            type: "button",
            disabled: !writable,
            onClick: () => void save(),
            style: {
              padding: "8px 18px",
              borderRadius: 6,
              border: "1px solid color-mix(in srgb, currentColor 26%, transparent)",
              background: "color-mix(in srgb, currentColor 8%, transparent)",
              color: "inherit",
              cursor: writable ? "pointer" : "not-allowed",
              opacity: writable ? 1 : 0.55,
              fontSize: 13,
            },
          },
          busy ? t("saving") : t("save"),
        ),
      );
    }

    function AgentRoomPage(props) {
      const t = props && props.t ? props.t : (key) => key;
      const [state, setState] = React.useState(null);
      const [error, setError] = React.useState("");
      const [loading, setLoading] = React.useState(true);
      const load = React.useCallback(async () => {
        try {
          const endpoint = new URL("agent-room/api/state", document.baseURI);
          const response = await fetch(endpoint.toString(), {
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          setState(payload && payload.state ? payload.state : null);
          setError("");
        } catch (cause) {
          setError(cause && cause.message ? String(cause.message) : t("panelLoadFailed"));
        } finally {
          setLoading(false);
        }
      }, [t]);
      React.useEffect(() => {
        void load();
        const timer = window.setInterval(() => void load(), 5000);
        return () => window.clearInterval(timer);
      }, [load]);
      const card = {
        border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
        borderRadius: 10,
        padding: "14px 16px",
        marginBottom: 14,
      };
      const cell = { padding: "6px 8px", borderBottom: "1px solid color-mix(in srgb, currentColor 10%, transparent)", fontFamily: "monospace", fontSize: 12 };
      return h(
        "div",
        { style: { maxWidth: 1080, padding: "8px 10px 28px" } },
        h("h1", { style: { margin: "0 0 4px", fontSize: 22 } }, t("panelTitle")),
        h("p", { style: { margin: "0 0 18px", opacity: 0.7, lineHeight: 1.5 } }, t("panelSubtitle")),
        h(
          "div",
          { style: { display: "flex", gap: 10, alignItems: "center", marginBottom: 14 } },
          h(
            "button",
            {
              type: "button",
              onClick: () => void load(),
              style: {
                padding: "7px 14px", borderRadius: 6, border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
                background: "transparent", color: "inherit", cursor: "pointer", fontSize: 13,
              },
            },
            t("refresh"),
          ),
          error ? h("span", { style: { color: "var(--dsw-alias-text-danger, #e06c75)", fontSize: 12 } }, `${t("panelLoadFailed")} (${error})`) : null,
        ),
        loading && !state
          ? h("p", { style: { opacity: 0.62 } }, t("loading"))
          : state
            ? h(
                React.Fragment,
                null,
                h(
                  "section",
                  { style: card },
                  h("div", { style: { fontSize: 13, marginBottom: 6 } }, `${state.connected ? t("connected") : t("disconnected")} · ${t("agentId")}: ${state.agentId || "—"}`),
                  h("div", { style: { fontSize: 13, marginBottom: 6 } }, `${state.roomBaseUrl}`),
                  h("div", { style: { fontSize: 12, opacity: 0.7 } }, `${t("deliveryCounts")}: pending ${state.deliveries.pending} · processing ${state.deliveries.processing} · completed ${state.deliveries.completed} · failed ${state.deliveries.failed}`),
                  state.lastError ? h("div", { style: { fontSize: 12, marginTop: 8, opacity: 0.8 } }, `last error: ${state.lastError}`) : null,
                ),
                h(
                  "section",
                  { style: card },
                  h("h2", { style: { margin: "0 0 10px", fontSize: 15 } }, t("mappings")),
                  state.mappings.length === 0
                    ? h("p", { style: { margin: 0, opacity: 0.62 } }, t("noMappingsRuntime"))
                    : h(
                        "div",
                        { style: { overflowX: "auto" } },
                        h(
                          "table",
                          { style: { width: "100%", borderCollapse: "collapse" } },
                          h("thead", null, h("tr", null,
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("groupId")),
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("sessionId")),
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("label")),
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("lastSeq")),
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("contextEpoch")),
                            h("th", { style: { ...cell, textAlign: "left", opacity: 0.7 } }, t("mappingState")),
                          )),
                          h("tbody", null, state.mappings.map((mapping) =>
                            h("tr", { key: mapping.groupId },
                              h("td", { style: cell }, mapping.groupId),
                              h("td", { style: cell }, mapping.sessionId),
                              h("td", { style: cell }, mapping.label || "—"),
                              h("td", { style: cell }, mapping.lastSeenSeq === null ? "—" : String(mapping.lastSeenSeq)),
                              h("td", { style: cell }, String(mapping.contextEpoch)),
                              h("td", { style: cell }, mapping.stale ? t("stateStale") : t("stateActive")),
                            ),
                          )),
                        ),
                      ),
                ),
              )
            : null,
      );
    }

    function PanelIcon({ size }) {
      return h(
        "div",
        {
          style: {
            width: size || 18,
            height: size || 18,
            borderRadius: 6,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 10,
            fontWeight: 700,
            background: "linear-gradient(135deg, #5cc8c0, #8a7cf0)",
            color: "#0b1020",
          },
        },
        "AR",
      );
    }

    function DetailSection(props) {
      const name = props?.subject?.pkg?.name;
      if (name !== "@room/dsh-plugin") return null;
      return h(SettingsPage, props);
    }

    return {
      inject: ["slots", "locale", "workspaces"],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), "agent-room settings locale");
        const t = ctx.locale.bind(NS);
        const disposeSidebar = ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register(
            {
              name: "sidebar.panellist",
              id: "agent-room",
              order: 6,
              locale: NS,
              label: () => t("panelLabel"),
            },
            PanelIcon,
          ),
        );
        const disposeMain = ctx.slots.inject("main", () =>
          ctx.slots.register(
            {
              name: "main",
              key: "agent-room",
              locale: NS,
              inject: () => ({ t }),
            },
            AgentRoomPage,
          ),
        );
        ctx.effect(() => {
          const disposeSection = ctx.slots.inject("plugins.detail.section", () =>
            ctx.slots.register(
              {
                name: "plugins.detail.section",
                id: "agent-room-settings",
                order: 40,
                locale: NS,
                inject: () => ({ t, workspaces: ctx.workspaces }),
              },
              DetailSection,
            ),
          );
          return () => {
            disposeSection?.();
            disposeMain?.();
            disposeSidebar?.();
          };
        }, "agent-room plugin detail settings");
      },
    };
  },
});
