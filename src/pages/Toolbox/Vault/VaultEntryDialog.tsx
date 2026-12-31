import { useEffect, useId, useState } from "react";
import {
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { Button, showToast } from "@/components/ui";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";
import {
  generateStrongPassword,
  type VaultEntryInput,
  type VaultEntryKind,
  type VaultEntrySummary,
  type VaultExtraField,
  type VaultLockMode,
  type VaultSecretPayload,
} from "@/services/toolbox/vault";

interface VaultEntryDialogProps {
  initial?: VaultEntrySummary | null;
  initialSecret?: VaultSecretPayload | null;
  oldCustomPassword?: string;
  initialGroup?: string;
  groups: string[];
  hasMasterPassword: boolean;
  globalUnlocked: boolean;
  authenticating: boolean;
  onRequestGlobalUnlock: () => void;
  onUnlockExisting: () => void;
  onClose: () => void;
  onSave: (input: VaultEntryInput) => Promise<void>;
}

export function VaultEntryDialog({
  initial,
  initialSecret,
  oldCustomPassword,
  initialGroup,
  groups,
  hasMasterPassword,
  globalUnlocked,
  authenticating,
  onRequestGlobalUnlock,
  onUnlockExisting,
  onClose,
  onSave,
}: VaultEntryDialogProps) {
  const isEditing = !!initial;
  // 若编辑已有密文条目且外部未先解密传入 initialSecret，则默认只改公开区（避免误清空密文）
  const editSecretZone = !initial?.hasSecret || initialSecret != null;
  const groupsListId = useId();

  const [kind, setKind] = useState<VaultEntryKind>(initial?.kind ?? "bookmark");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [group, setGroup] = useState(initial?.group || initialGroup || DEFAULT_SSH_GROUP);
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(", "));
  const [note, setNote] = useState(initial?.note ?? "");
  const [isFavorite, setIsFavorite] = useState(initial?.isFavorite ?? false);

  const [username, setUsername] = useState(initialSecret?.username ?? "");
  const [password, setPassword] = useState(initialSecret?.password ?? "");
  const [privateNote, setPrivateNote] = useState(initialSecret?.privateNote ?? "");
  const [extraFields, setExtraFields] = useState<VaultExtraField[]>(
    initialSecret?.extraFields ?? [],
  );
  const [showSecretValues, setShowSecretValues] = useState(false);
  const [showPrivateNote, setShowPrivateNote] = useState(false);

  const [lockMode, setLockMode] = useState<VaultLockMode>(
    initial?.lockMode && initial.lockMode !== "none" ? initial.lockMode : "global",
  );
  const [customPassword, setCustomPassword] = useState(oldCustomPassword ?? "");
  const [customPasswordConfirm, setCustomPasswordConfirm] = useState(oldCustomPassword ?? "");
  const [showCustomPw, setShowCustomPw] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!initialSecret) return;
    setUsername(initialSecret.username);
    setPassword(initialSecret.password);
    setPrivateNote(initialSecret.privateNote);
    setExtraFields(initialSecret.extraFields);
    setCustomPassword(oldCustomPassword ?? "");
    setCustomPasswordConfirm(oldCustomPassword ?? "");
  }, [initialSecret, oldCustomPassword]);

  useEffect(() => {
    const mask = () => {
      setShowSecretValues(false);
      setShowPrivateNote(false);
      setShowCustomPw(false);
    };
    window.addEventListener("blur", mask);
    return () => window.removeEventListener("blur", mask);
  }, []);

  const hasAnySecretInput =
    username.trim() !== "" ||
    password !== "" ||
    privateNote.trim() !== "" ||
    extraFields.some((f) => f.label.trim() !== "" || f.value !== "");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      showToast("warning", "请填写标题");
      return;
    }
    if (kind === "bookmark" && !url.trim()) {
      showToast("warning", "导航链接模式请填写访问 URL");
      return;
    }

    const tags = [...new Set(tagsText.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))];

    if (editSecretZone && hasAnySecretInput) {
      if (lockMode === "global") {
        if (!hasMasterPassword || !globalUnlocked) {
          showToast(
            "warning",
            hasMasterPassword ? "请先解锁全局主密码" : "请先设置全局主密码",
            "或者改选「独立二级密码」单独保护此条目",
          );
          onRequestGlobalUnlock();
          return;
        }
      } else if (lockMode === "custom") {
        if (customPassword.length < 4) {
          showToast("warning", "独立二级密码长度至少 4 位");
          return;
        }
        if (customPassword !== customPasswordConfirm) {
          showToast("warning", "两次输入的独立二级密码不一致");
          return;
        }
      }
    }

    const input: VaultEntryInput = {
      id: initial?.id ?? null,
      kind,
      title: title.trim(),
      url: url.trim() || null,
      group: group.trim() || DEFAULT_SSH_GROUP,
      tags,
      note: note.trim() || null,
      isFavorite,
      lockMode: editSecretZone ? (hasAnySecretInput ? lockMode : "none") : initial?.lockMode ?? "none",
      secret: editSecretZone
        ? {
            username: username.trim(),
            password,
            privateNote: privateNote.trim(),
            extraFields: extraFields
              .map((f) => ({ label: f.label.trim(), value: f.value }))
              .filter((f) => f.label || f.value),
          }
        : null,
      customPassword:
        editSecretZone && hasAnySecretInput && lockMode === "custom" ? customPassword : null,
      oldCustomPassword: oldCustomPassword ?? null,
    };

    setSaving(true);
    try {
      await onSave(input);
    } catch {
      // 保存失败已由调用方提示，保留当前输入。
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose} inert={authenticating}>
      <div
        className="modal-content max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2">
            {kind === "bookmark" ? (
              <Globe size={18} className="text-blue-500" />
            ) : (
              <KeyRound size={18} className="text-amber-500" />
            )}
            <h3 className="modal-title text-base font-semibold">
              {isEditing ? "编辑条目" : "新建本地导航 / 密码条目"}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col min-h-0 flex-1">
          <div className="modal-body space-y-4">
            {/* 条目类型切换 */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setKind("bookmark")}
                className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg border text-sm font-medium transition-colors ${
                  kind === "bookmark"
                    ? "border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300"
                    : "border-gray-200 dark:border-gray-700 text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800"
                }`}
              >
                <Globe size={15} />
                本地导航（可附账密）
              </button>
              <button
                type="button"
                onClick={() => setKind("secret")}
                className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg border text-sm font-medium transition-colors ${
                  kind === "secret"
                    ? "border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
                    : "border-gray-200 dark:border-gray-700 text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800"
                }`}
              >
                <KeyRound size={15} />
                纯密码 / 隐私记录
              </button>
            </div>

            {/* 公开展示区 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                  标题 *
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={kind === "bookmark" ? "例如：生产环境管理后台" : "例如：招商银行支付密码"}
                  className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                  autoFocus
                />
              </div>

              <div>
                <label htmlFor={`${groupsListId}-input`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                  分组
                </label>
                <input
                  id={`${groupsListId}-input`}
                  list={groupsListId}
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  placeholder={DEFAULT_SSH_GROUP}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                />
                <datalist id={groupsListId}>
                  {groups.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">选择已有分组，或输入新名称并保存。</p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                链接 URL {kind === "bookmark" ? "*" : "（可选）"}
              </label>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://admin.example.com"
                className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                  标签（逗号分隔，可选）
                </label>
                <input
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="内网, 测试环境, 财务"
                  className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isFavorite}
                    onChange={(e) => setIsFavorite(e.target.checked)}
                    className="rounded border-gray-300"
                  />
                  设为常用收藏
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                普通备注（明文展示，不加密）
              </label>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="非敏感说明，例如：需要连接公司 VPN 后访问"
                className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
              />
            </div>

            {/* 加密敏感区 */}
            <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/40 dark:bg-amber-900/10 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Shield size={15} className="text-amber-600 dark:text-amber-400" />
                  <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                    加密账密与隐私备注
                  </span>
                </div>
                {editSecretZone ? (
                  <div className="flex flex-wrap gap-2">
                    {!showSecretValues && (
                      <Button type="button" size="sm" variant="secondary" onClick={() => setShowSecretValues(true)}>
                        <Eye size={14} className="mr-1.5" /> 显示全部明文
                      </Button>
                    )}
                    {(showSecretValues || showPrivateNote || showCustomPw) && (
                      <Button type="button" size="sm" variant="secondary" onClick={() => {
                        setShowSecretValues(false);
                        setShowPrivateNote(false);
                        setShowCustomPw(false);
                      }}>
                        <EyeOff size={14} className="mr-1.5" /> 一键脱敏
                      </Button>
                    )}
                  </div>
                ) : (
                  <Button type="button" size="sm" variant="secondary" onClick={onUnlockExisting}>
                    <Lock size={14} className="mr-1.5" /> 解锁并编辑敏感内容
                  </Button>
                )}
              </div>

              {!editSecretZone ? (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  直接保存可更新标题、分组等公开信息。解锁后可在这里编辑账密与隐私备注。
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                        访问账号
                      </label>
                      <input
                        type={showSecretValues ? "text" : "password"}
                        autoComplete="off"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="admin / 邮箱 / 手机号"
                        className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                        访问密码
                      </label>
                      <div className="flex items-center gap-1.5">
                        <div className="min-w-0 flex-1">
                          <input
                            type={showSecretValues ? "text" : "password"}
                            autoComplete="off"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="留空则不保存密码"
                            className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm font-mono"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setPassword(generateStrongPassword(16))}
                          className="p-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300"
                          title="生成 16 位随机强密码"
                        >
                          <RefreshCw size={14} />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                      隐私备注（加密存储，例如支付密码、安全码、恢复码）
                    </label>
                    {showSecretValues || showPrivateNote ? (
                      <textarea
                        rows={2}
                        value={privateNote}
                        onChange={(e) => setPrivateNote(e.target.value)}
                        placeholder="例如：支付密码、密保答案或恢复码"
                        className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowPrivateNote(true)}
                        className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-left text-sm text-gray-500 hover:border-blue-400 dark:text-gray-400"
                      >
                        {privateNote ? "•••••••••••• · 点击显示并编辑" : "点击填写隐私备注"}
                      </button>
                    )}
                  </div>

                  {/* 扩展敏感字段 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-gray-600 dark:text-gray-300">
                        更多敏感字段（可选）
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExtraFields((prev) => [...prev, { label: "", value: "" }])
                        }
                        className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700"
                      >
                        <Plus size={12} /> 添加字段
                      </button>
                    </div>
                    {extraFields.map((field, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          value={field.label}
                          onChange={(e) =>
                            setExtraFields((prev) =>
                              prev.map((f, i) =>
                                i === idx ? { ...f, label: e.target.value } : f,
                              ),
                            )
                          }
                          placeholder="字段名（如支付密码）"
                          className="w-36 rounded-lg border border-gray-200 dark:border-gray-700 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type={showSecretValues ? "text" : "password"}
                          autoComplete="off"
                          value={field.value}
                          onChange={(e) =>
                            setExtraFields((prev) =>
                              prev.map((f, i) =>
                                i === idx ? { ...f, value: e.target.value } : f,
                              ),
                            )
                          }
                          placeholder="敏感值"
                          className="min-w-0 flex-1 rounded-lg border border-gray-200 dark:border-gray-700 px-2.5 py-1.5 text-xs font-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setExtraFields((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1 text-gray-400 hover:text-red-500"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* 二次密码保护模式选择 */}
                  {hasAnySecretInput && (
                    <div className="border-t border-amber-200/70 dark:border-amber-800/50 pt-3 space-y-2.5">
                      <div className="text-xs font-semibold text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
                        <Lock size={13} />
                        二次密码保护方式
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer text-xs ${
                            lockMode === "global"
                              ? "border-blue-500 bg-blue-50/70 dark:bg-blue-900/20"
                              : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
                          }`}
                        >
                          <input
                            type="radio"
                            name="vault-lock-mode"
                            checked={lockMode === "global"}
                            onChange={() => setLockMode("global")}
                            className="mt-0.5"
                          />
                          <div>
                            <div className="font-medium text-gray-800 dark:text-gray-200">
                              使用全局主密码（推荐）
                            </div>
                            <div className="text-gray-500 mt-0.5">
                              解锁一次后查看所有常规条目，超时自动上锁
                            </div>
                          </div>
                        </label>

                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer text-xs ${
                            lockMode === "custom"
                              ? "border-amber-500 bg-amber-50/80 dark:bg-amber-900/20"
                              : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
                          }`}
                        >
                          <input
                            type="radio"
                            name="vault-lock-mode"
                            checked={lockMode === "custom"}
                            onChange={() => setLockMode("custom")}
                            className="mt-0.5"
                          />
                          <div>
                            <div className="font-medium text-gray-800 dark:text-gray-200">
                              设置独立二级密码
                            </div>
                            <div className="text-gray-500 mt-0.5">
                              独立加密，即使全局已解锁仍需输入此密码才可查看
                            </div>
                          </div>
                        </label>
                      </div>

                      {lockMode === "custom" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                          <div className="relative">
                            <input
                              type={showCustomPw ? "text" : "password"}
                              value={customPassword}
                              onChange={(e) => setCustomPassword(e.target.value)}
                              placeholder="设置此条目独立密码（≥4位）"
                              className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-1.5 pr-8 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setShowCustomPw((v) => !v)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400"
                            >
                              {showCustomPw ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                          </div>
                          <input
                            type={showCustomPw ? "text" : "password"}
                            value={customPasswordConfirm}
                            onChange={(e) => setCustomPasswordConfirm(e.target.value)}
                            placeholder="确认独立密码"
                            className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-1.5 text-xs"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? "加密保存中..." : "保存"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
