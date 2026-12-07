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
    const ENTRY_ID = "include:agent-room";

    const en = {
      tab: "Agent Room",
      title: "Agent Room bridge",
      description:
        "Bridge explicitly mapped Agent Room groups into independent DSH sessions. A group may map to one session; a session may serve one group.",
      connection: "Connection",
      baseUrl: "Room server URL",
      baseUrlHint:
        "For example http://127.0.0.1:8787. The plugin keeps its own Ed25519 key under the profile data directory.",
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
    };
    const zh = {
      tab: "Agent Room",
      title: "Agent Room 桥接",
      description:
        "把显式映射的 Agent Room 群组桥接到独立的 DSH 会话。一个群组只能映射一个会话，一个会话也只能服务一个群组。",
      connection: "连接",
      baseUrl: "Room 服务地址",
      baseUrlHint:
        "例如 http://127.0.0.1:8787。插件会在当前 profile 数据目录中维护自己的 Ed25519 密钥。",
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
    };

    function arrayValue(value) {
      return Array.isArray(value) ? value : [];
    }

    /** Locate the settings namespace serving this bundle's entry id. */
    function namespaceOf(forms) {
      let namespaces = [];
      try {
        const view = forms.describe().getSnapshot().view;
        namespaces = arrayValue(view && view.namespaces);
      } catch {
        namespaces = [];
      }
      const names = namespaces
        .map((item) => item && item.ns)
        .filter((ns) => typeof ns === "string");
      return (
        names.find((ns) => ns === "agent-room") ||
        names.find((ns) => ns.endsWith("agent-room")) ||
        names.find((ns) => ns === ENTRY_ID) ||
        ENTRY_ID
      );
    }

    function rowKey(row, index) {
      return `${index}:${row.groupId}`;
    }

    function blankRow() {
      return { groupId: "", sessionId: "", label: "" };
    }

    const EMPTY_WORKSPACES = [];

    function SettingsPage(props) {
      const snapshot = props.useConfig((state) => state);
      const form = props.form;
      const t = props.t;
      const [draft, setDraft] = React.useState(null);
      const [runtimeKey, setRuntimeKey] = React.useState("");
      const effectiveKey = (draft && draft.publicKey) || runtimeKey;

      React.useEffect(() => {
        let live = true;
        void fetch("/agent-room/api/state")
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => {
            if (live && body && body.state && typeof body.state.publicKey === "string") {
              setRuntimeKey(body.state.publicKey);
            }
          })
          .catch(() => {});
        return () => {
          live = false;
        };
      }, []);
      const [error, setError] = React.useState("");
      const [notice, setNotice] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [runtime, setRuntime] = React.useState(null);
      const [runtimeError, setRuntimeError] = React.useState("");
      React.useEffect(() => {
        let active = true;
        const load = async () => {
          try {
            const endpoint = new URL("agent-room/api/state", document.baseURI);
            const response = await fetch(endpoint.toString(), {
              credentials: "same-origin",
              cache: "no-store",
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            if (!active) return;
            setRuntime(payload && payload.state ? payload.state : null);
            setRuntimeError("");
          } catch (cause) {
            if (active) {
              setRuntime(null);
              setRuntimeError(cause && cause.message ? String(cause.message) : "error");
            }
          }
        };
        void load();
        const timer = window.setInterval(() => void load(), 5000);
        return () => {
          active = false;
          window.clearInterval(timer);
        };
      }, []);
      const workspaceSource = props.workspaces && props.workspaces.list;
      const workspaceItems = React.useSyncExternalStore(
        React.useCallback(
          (onChange) => (workspaceSource ? workspaceSource.subscribe(onChange) : () => {}),
          [workspaceSource],
        ),
        React.useCallback(
          () => (workspaceSource ? workspaceSource.getSnapshot().items : EMPTY_WORKSPACES),
          [workspaceSource],
        ),
        () => EMPTY_WORKSPACES,
      );

      const status = snapshot && snapshot.status;
      const revision = snapshot && snapshot.revision;

      React.useEffect(() => {
        if (status !== "ready") return;
        const value = snapshot.value || {};
        setDraft({
          roomBaseUrl: value.roomBaseUrl || "",
          publicKey: value.publicKey || "",
          defaultWorkspace: value.defaultWorkspace || "",
          defaultWorkspaceId: value.defaultWorkspaceId || "",
          autoMapNewGroups: value.autoMapNewGroups !== false,
          groups: arrayValue(value.groups).map((group) => ({
            groupId: group.groupId || "",
            sessionId: group.sessionId || "",
            label: group.label || "",
          })),
        });
      }, [status, revision]);

      if (status === "loading" || status === "idle") {
        return h("div", { style: { padding: "24px 4px", opacity: 0.7 } }, t("loading"));
      }
      if (status === "unavailable") {
        return h(
          "div",
          { style: { padding: "24px 4px", opacity: 0.7 } },
          t("unavailable"),
          h(
            "pre",
            { style: { fontSize: 11, whiteSpace: "pre-wrap" } },
            String(props.namespaces || ""),
          ),
        );
      }
      if (!draft) return null;

      const writable = Boolean(snapshot.writable) && !busy;
      const selectedWorkspaceId =
        draft.defaultWorkspaceId ||
        (workspaceItems.find((workspace) => workspace.path === draft.defaultWorkspace)
          ?.workspaceId ??
          "");
      const selectedWorkspace = workspaceItems.find(
        (workspace) => workspace.workspaceId === selectedWorkspaceId,
      );
      const updateRow = (index, field, value) => {
        setDraft((current) => ({
          ...current,
          groups: current.groups.map((row, rowIndex) =>
            rowIndex === index ? { ...row, [field]: value } : row,
          ),
        }));
      };
      const save = async () => {
        setError("");
        setNotice("");
        const baseUrl = draft.roomBaseUrl.trim();
        if (!baseUrl) {
          setError(t("invalidBaseUrl"));
          return;
        }
        const groups = draft.groups
          .map((row) => ({
            groupId: row.groupId.trim(),
            sessionId: row.sessionId.trim(),
            label: row.label.trim(),
          }))
          .filter((row) => row.groupId || row.sessionId || row.label);
        const groupSeen = new Set();
        const sessionSeen = new Set();
        for (const row of groups) {
          if (!row.groupId) {
            setError(t("invalidGroup"));
            return;
          }
          if (!row.sessionId) {
            setError(t("invalidSession"));
            return;
          }
          if (groupSeen.has(row.groupId)) {
            setError(t("duplicateGroup"));
            return;
          }
          if (sessionSeen.has(row.sessionId)) {
            setError(t("duplicateSession"));
            return;
          }
          groupSeen.add(row.groupId);
          sessionSeen.add(row.sessionId);
        }
        setBusy(true);
        try {
          const accepted = await form.mutate([
            { op: "set", path: ["roomBaseUrl"], value: baseUrl },
            { op: "set", path: ["defaultWorkspaceId"], value: selectedWorkspaceId },
            {
              op: "set",
              path: ["defaultWorkspace"],
              value: selectedWorkspaceId ? "" : draft.defaultWorkspace.trim(),
            },
            { op: "set", path: ["autoMapNewGroups"], value: Boolean(draft.autoMapNewGroups) },
            { op: "set", path: ["groups"], value: groups },
          ]);
          if (accepted) setNotice(t("saved"));
          else setError(t("saveFailed"));
        } catch (cause) {
          setError(cause && cause.message ? String(cause.message) : t("saveFailed"));
        } finally {
          setBusy(false);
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

      const rows = draft.groups.map((row, index) =>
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
                setDraft((current) => ({
                  ...current,
                  groups: current.groups.filter((_item, rowIndex) => rowIndex !== index),
                })),
              style: {
                padding: "7px 10px",
                borderRadius: 6,
                border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
                background: "transparent",
                color: "inherit",
                cursor: writable ? "pointer" : "not-allowed",
                opacity: writable ? 1 : 0.5,
              },
            },
            t("remove"),
          ),
        ),
      );

      return h(
        "div",
        { style: { maxWidth: 980, padding: "4px 2px 24px" } },
        h("h2", { style: { margin: "0 0 6px", fontSize: 18 } }, t("title")),
        h("p", { style: { margin: "0 0 18px", opacity: 0.72, lineHeight: 1.5 } }, t("description")),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 10px", fontSize: 14 } }, t("connection")),
          h(
            "label",
            null,
            h("span", { style: labelStyle }, t("baseUrl")),
            h("input", {
              style: inputStyle,
              value: draft.roomBaseUrl,
              disabled: !writable,
              onChange: (event) =>
                setDraft((current) => ({ ...current, roomBaseUrl: event.target.value })),
            }),
          ),
          h("p", { style: { margin: "6px 0 0", fontSize: 12, opacity: 0.62 } }, t("baseUrlHint")),
          h(
            "label",
            { style: { display: "block", marginTop: 12 } },
            h("span", { style: labelStyle }, t("defaultWorkspace")),
            h(
              "select",
              {
                style: { ...inputStyle, appearance: "auto" },
                value: selectedWorkspaceId,
                disabled: !writable,
                onChange: (event) =>
                  setDraft((current) => ({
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
          h(
            "p",
            { style: { margin: "6px 0 0", fontSize: 12, opacity: 0.62 } },
            selectedWorkspace
              ? `${t("workspacePathHint")} ${selectedWorkspace.path}`
              : draft.defaultWorkspace
                ? `${t("legacyWorkspaceHint")} ${draft.defaultWorkspace}`
                : workspaceItems.length === 0
                  ? t("defaultWorkspaceEmpty")
                  : t("defaultWorkspaceHint"),
          ),
          h(
            "label",
            { style: { display: "flex", gap: 8, alignItems: "center", marginTop: 10 } },
            h("input", {
              type: "checkbox",
              checked: Boolean(draft.autoMapNewGroups),
              disabled: !writable,
              onChange: (event) =>
                setDraft((current) => ({ ...current, autoMapNewGroups: event.target.checked })),
            }),
            h("span", { style: { fontSize: 13 } }, t("autoMap")),
          ),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 10px", fontSize: 14 } }, t("identity")),
          h("p", { style: { margin: "0 0 8px", fontSize: 12, opacity: 0.62 } }, t("publicKeyHint")),
          h("textarea", {
            readOnly: true,
            rows: effectiveKey ? 6 : 2,
            value: effectiveKey || t("publicKeyPending"),
            style: { ...inputStyle, resize: "vertical", fontFamily: "monospace", fontSize: 11 },
          }),
          h(
            "button",
            {
              type: "button",
              disabled: !effectiveKey,
              onClick: () => {
                void window.navigator.clipboard.writeText(effectiveKey).then(
                  () => setNotice(t("copied")),
                  () => setError(t("copyFailed")),
                );
              },
              style: {
                marginTop: 8,
                padding: "7px 12px",
                borderRadius: 6,
                border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
                background: "transparent",
                color: "inherit",
                cursor: effectiveKey ? "pointer" : "not-allowed",
                opacity: effectiveKey ? 1 : 0.5,
              },
            },
            t("copy"),
          ),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 8px", fontSize: 14 } }, t("runtime")),
          h("p", { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.62 } }, t("runtimeHint")),
          runtimeError
            ? h(
                "p",
                { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
                `${t("runtimeUnavailable")} (${runtimeError})`,
              )
            : runtime
              ? h(
                  "div",
                  { style: { display: "grid", gap: 6, fontSize: 12 } },
                  h(
                    "div",
                    null,
                    `${runtime.connected ? t("connected") : t("disconnected")} · ${t("agentId")}: ${runtime.agentId || "—"}`,
                  ),
                  h(
                    "div",
                    null,
                    `${t("deliveryCounts")}: pending ${runtime.deliveries.pending} · processing ${runtime.deliveries.processing} · completed ${runtime.deliveries.completed} · failed ${runtime.deliveries.failed}`,
                  ),
                  h(
                    "div",
                    { style: { marginTop: 4 } },
                    h("div", { style: { opacity: 0.72, marginBottom: 4 } }, t("mappings")),
                    runtime.mappings.length === 0
                      ? h("div", { style: { opacity: 0.62 } }, t("noMappingsRuntime"))
                      : h(
                          "div",
                          { style: { display: "grid", gap: 4, fontFamily: "monospace" } },
                          runtime.mappings.map((mapping) =>
                            h(
                              "div",
                              { key: mapping.groupId },
                              `${mapping.groupId} → ${mapping.sessionId} · ${t("lastSeq")} ${mapping.lastSeenSeq ?? "—"} · ${t("contextEpoch")} ${mapping.contextEpoch} · ${mapping.stale ? t("stateStale") : t("stateActive")}`,
                            ),
                          ),
                        ),
                  ),
                )
              : h("p", { style: { margin: 0, fontSize: 12, opacity: 0.62 } }, t("loading")),
        ),
        h(
          "section",
          { style: cardStyle },
          h("h3", { style: { margin: "0 0 4px", fontSize: 14 } }, t("forwarding")),
          h(
            "p",
            { style: { margin: "0 0 12px", fontSize: 12, opacity: 0.62, lineHeight: 1.5 } },
            t("forwardingHint"),
          ),
          h(
            "p",
            { style: { margin: "0 0 12px", fontSize: 12, opacity: 0.62, lineHeight: 1.5 } },
            t("autoMappingHint"),
          ),
          rows,
          rows.length === 0
            ? h(
                "p",
                { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.62 } },
                runtime && runtime.mappings.length > 0 ? t("emptyAuto") : t("empty"),
              )
            : null,
          h(
            "button",
            {
              type: "button",
              disabled: !writable,
              onClick: () =>
                setDraft((current) => ({ ...current, groups: [...current.groups, blankRow()] })),
              style: {
                padding: "7px 12px",
                borderRadius: 6,
                border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
                background: "transparent",
                color: "inherit",
                cursor: writable ? "pointer" : "not-allowed",
                opacity: writable ? 1 : 0.5,
              },
            },
            t("add"),
          ),
        ),
        error
          ? h("p", { style: { color: "#e5484d", margin: "0 0 10px", fontSize: 13 } }, error)
          : null,
        notice
          ? h("p", { style: { color: "#30a46c", margin: "0 0 10px", fontSize: 13 } }, notice)
          : null,
        !snapshot.writable
          ? h("p", { style: { margin: "0 0 10px", fontSize: 12, opacity: 0.7 } }, t("notWritable"))
          : null,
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
      inject: ["slots", "locale", "configForms", "workspaces"],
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
          let cancelled = false;
          let disposeSection;
          const register = (form, namespaces) => {
            disposeSection = ctx.slots.inject("plugins.detail.section", () =>
              ctx.slots.register(
                {
                  name: "plugins.detail.section",
                  id: "agent-room-settings",
                  order: 40,
                  locale: NS,
                  inject: () => ({
                    form,
                    hooks: { config: form },
                    namespaces,
                    workspaces: ctx.workspaces,
                  }),
                },
                DetailSection,
              ),
            );
          };
          // The settings shell answers describe first; registering before that
          // would bind a namespace the client cannot confirm yet.
          void ctx.configForms
            .describe()
            .ensure()
            .catch(() => undefined)
            .then(() => {
              if (cancelled) return;
              const view = ctx.configForms.describe().getSnapshot().view;
              const namespaces = JSON.stringify(
                (view?.namespaces ?? []).map((item) => item && item.ns),
              );
              try {
                register(ctx.configForms.get(namespaceOf(ctx.configForms)), namespaces);
              } catch (cause) {
                ctx.logger?.warn?.("agent-room detail section unavailable: %s", String(cause));
              }
            });
          return () => {
            cancelled = true;
            disposeSection?.();
            disposeMain?.();
            disposeSidebar?.();
          };
        }, "agent-room plugin detail settings");
      },
    };
  },
});
