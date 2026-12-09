import { useState } from "react";
import { ApiClient, type Group } from "../api";

interface GroupSettingsDialogProps {
  api: ApiClient;
  group: Group;
  ownerName?: string;
  onClose: () => void;
  onSaved: () => void;
  onError: (error: unknown) => void;
}

/**
 * Channel settings sheet, modelled on BotHouse's "频道设置" dialog: a tabbed
 * card with one working "基本" tab and reserved slots for the dispatch/workspace
 * tabs we have not built yet.
 */
export function GroupSettingsDialog({
  api,
  group,
  ownerName,
  onClose,
  onSaved,
  onError,
}: GroupSettingsDialogProps) {
  const canManage = group.memberRole === "owner" || group.memberRole === "admin";
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty =
    name.trim() !== group.name || (description.trim() || null) !== (group.description ?? null);

  const save = async () => {
    if (!canManage || saving || !dirty) return;
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 120) {
      setError("频道名称需要 1–120 个字符。");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateGroup(group.id, {
        name: trimmed,
        description: description.trim() === "" ? null : description.trim(),
      });
      onSaved();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "保存失败");
      onError(caught);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-dialog" role="dialog" aria-modal="true" aria-label="群组设置">
      <div className="settings-card">
        <header>
          <h2>群组设置</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="settings-tabs" role="tablist">
          <button type="button" className="settings-tab active" role="tab" aria-selected="true">
            基本
          </button>
          <button
            type="button"
            className="settings-tab"
            role="tab"
            disabled
            title="后续支持：Agent 派活策略"
          >
            派活
          </button>
          <button
            type="button"
            className="settings-tab"
            role="tab"
            disabled
            title="后续支持：工作区绑定"
          >
            工作区
          </button>
        </div>
        <div className="settings-body">
          {!canManage && <div className="settings-note">只有群主或管理员可以修改群组设置。</div>}
          <label className="settings-field">
            <span>频道名称</span>
            <input
              className="input"
              value={name}
              maxLength={120}
              disabled={!canManage || saving}
              onChange={(event) => setName(event.target.value)}
            />
            <small>1–120 个字符，会在左侧频道列表和顶部标题中显示。</small>
          </label>
          <label className="settings-field">
            <span>频道说明</span>
            <textarea
              className="input textarea"
              rows={3}
              value={description}
              maxLength={2000}
              disabled={!canManage || saving}
              placeholder="一句话说明这个频道做什么"
              onChange={(event) => setDescription(event.target.value)}
            />
            <small>展示在频道设置与成员面板中，留空则清除。</small>
          </label>
          <div className="settings-meta">
            <span>所有者：{ownerName ?? "未知"}</span>
            <span>
              创建于{" "}
              {new Date(
                group.createdAt > 10_000_000_000 ? group.createdAt : group.createdAt * 1000,
              ).toLocaleDateString()}
            </span>
          </div>
          {error && <div className="settings-error">{error}</div>}
        </div>
        <div className="settings-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canManage || saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
