import { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, Lock, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Button, showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import {
  vaultChangeMasterPassword,
  vaultResetMasterPassword,
  vaultSetupMasterPassword,
  vaultUnlock,
  vaultUpdateSettings,
  type VaultStatus,
} from "@/services/toolbox/vault";

interface MasterPasswordModalProps {
  mode: "setup" | "unlock" | "settings";
  status: VaultStatus;
  onClose: () => void;
  onSuccess: (nextStatus: VaultStatus, didReset?: boolean) => void;
}

const AUTO_LOCK_OPTIONS = [
  { label: "1 分钟", value: 60 },
  { label: "5 分钟（推荐）", value: 300 },
  { label: "15 分钟", value: 900 },
  { label: "30 分钟", value: 1800 },
  { label: "仅手动锁定", value: 0 },
];

const CLIPBOARD_CLEAR_OPTIONS = [
  { label: "15 秒后清空", value: 15 },
  { label: "30 秒后清空（推荐）", value: 30 },
  { label: "60 秒后清空", value: 60 },
  { label: "不自动清空", value: 0 },
];

export function MasterPasswordModal({
  mode,
  status,
  onClose,
  onSuccess,
}: MasterPasswordModalProps) {
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [oldPw, setOldPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [autoLockSecs, setAutoLockSecs] = useState(status.autoLockSecs);
  const [clipClearSecs, setClipClearSecs] = useState(status.clipboardClearSecs);
  const [busy, setBusy] = useState(false);
  const [resetMode, setResetMode] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (resetMode) {
        if (password.length < 4) {
          showToast("warning", "新主密码长度至少 4 位");
          return;
        }
        if (password !== confirmPw) {
          showToast("warning", "两次输入的新主密码不一致");
          return;
        }
        const ok = await confirmDialog({
          title: "确认强制重置主密码并清空所有密码？",
          description:
            "此操作将永久删除所有导航条目和密码本条目中保存的账号、密码、隐私备注及独立二级密码（仅保留标题、链接、分组与普通备注）。确定继续吗？",
          variant: "danger",
          confirmLabel: "清空并重置",
        });
        if (!ok) return;
        const next = await vaultResetMasterPassword(password);
        showToast("success", "主密码已强制重置", "所有已保存的密码已清空，请按需重新录入");
        onSuccess(next, true);
        return;
      }
      if (mode === "setup") {
        if (password.length < 4) {
          showToast("warning", "主密码长度至少 4 位");
          return;
        }
        if (password !== confirmPw) {
          showToast("warning", "两次输入的主密码不一致");
          return;
        }
        const next = await vaultSetupMasterPassword(password);
        showToast("success", "全局主密码已设置并解锁");
        onSuccess(next);
      } else if (mode === "unlock") {
        if (!password) {
          showToast("warning", "请输入全局主密码");
          return;
        }
        const next = await vaultUnlock(password);
        showToast("success", "密码本已解锁");
        onSuccess(next);
      } else {
        let next = await vaultUpdateSettings(autoLockSecs, clipClearSecs);
        if (oldPw || password || confirmPw) {
          if (!oldPw) {
            showToast("warning", "修改主密码请输入原主密码");
            return;
          }
          if (password.length < 4) {
            showToast("warning", "新主密码长度至少 4 位");
            return;
          }
          if (password !== confirmPw) {
            showToast("warning", "两次输入的新主密码不一致");
            return;
          }
          next = await vaultChangeMasterPassword(oldPw, password);
          showToast("success", "全局主密码已更新，全部全局加密条目已重新加密");
        } else {
          showToast("success", "安全设置已保存");
        }
        onSuccess(next);
      }
    } catch (err) {
      showToast("error", "操作失败", errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2">
            {mode === "setup" ? (
              <ShieldCheck size={18} className="text-blue-500" />
            ) : (
              <Lock size={18} className="text-blue-500" />
            )}
            <h3 className="modal-title text-base font-semibold">
              {resetMode
                ? "强制重置主密码"
                : mode === "setup"
                  ? "设置全局主密码"
                  : mode === "unlock"
                    ? "解锁密码本"
                    : "安全设置与修改主密码"}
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

        <form onSubmit={handleSubmit}>
          <div className="modal-body space-y-4">
            {resetMode && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 dark:border-red-800/60 dark:bg-red-900/20 p-3 text-xs text-red-700 dark:text-red-300">
                <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                <p>
                  强制重置会<b>永久删除所有导航条目与密码本条目中记录的账号、密码、隐私备注及独立二级密码</b>
                  （保留标题、链接、分组和普通备注，方便你对照重新录入）。请设置新的全局主密码。
                </p>
              </div>
            )}

            {mode === "setup" && !resetMode && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-800/60 dark:bg-amber-900/20 p-3 text-xs text-amber-800 dark:text-amber-300">
                <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                <p>
                  敏感账密与隐私备注使用 <b>Argon2id + AES-256-GCM</b> 纯本地加密。
                  <b>主密码绝不保存明文、忘记后无法找回</b>，请务必牢记并定期导出加密备份。
                </p>
              </div>
            )}

            {mode === "settings" && !resetMode && (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                    无操作自动上锁时间
                  </label>
                  <select
                    value={autoLockSecs}
                    onChange={(e) => setAutoLockSecs(Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm bg-white dark:bg-gray-800"
                  >
                    {AUTO_LOCK_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                    复制密码后自动清空系统剪贴板
                  </label>
                  <select
                    value={clipClearSecs}
                    onChange={(e) => setClipClearSecs(Number(e.target.value))}
                    className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm bg-white dark:bg-gray-800"
                  >
                    {CLIPBOARD_CLEAR_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-gray-400 mt-1">
                    复制敏感字段时会自动跳过 CodeShelf 剪贴板历史，不会明文落盘。
                  </p>
                </div>
              </div>
            )}

            {mode === "settings" && status.hasMasterPassword && !resetMode && (
              <div className="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-3">
                <div className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                  修改全局主密码（留空则不修改；条目独立密码不受影响）
                </div>
                <input
                  type={showPw ? "text" : "password"}
                  value={oldPw}
                  onChange={(e) => setOldPw(e.target.value)}
                  placeholder="输入原全局主密码"
                  className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                />
              </div>
            )}

            {(mode !== "settings" || status.hasMasterPassword) && (
              <div className="space-y-3">
                <div className="relative">
                  <input
                    type={showPw ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      resetMode
                        ? "输入新全局主密码（至少 4 位）"
                        : mode === "unlock"
                          ? "输入全局主密码"
                          : mode === "setup"
                            ? "设置全局主密码（至少 4 位）"
                            : "输入新全局主密码（至少 4 位）"
                    }
                    autoFocus={mode !== "settings" || resetMode}
                    className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 pr-9 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>

                {(resetMode || mode !== "unlock") && (
                  <input
                    type={showPw ? "text" : "password"}
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                    placeholder="再次确认主密码"
                    className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                  />
                )}
              </div>
            )}

            {status.hasMasterPassword && (mode === "settings" || mode === "unlock") && (
              <div className="flex justify-end pt-1">
                {resetMode ? (
                  <button
                    type="button"
                    onClick={() => {
                      setResetMode(false);
                      setPassword("");
                      setConfirmPw("");
                    }}
                    className="text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                  >
                    返回
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setResetMode(true);
                      setOldPw("");
                      setPassword("");
                      setConfirmPw("");
                    }}
                    className="text-xs text-red-500 hover:text-red-600 hover:underline"
                  >
                    忘记原主密码？强制重置并清空所有密码
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={resetMode ? "danger" : "primary"}
              size="sm"
              disabled={busy}
            >
              {busy
                ? "处理中..."
                : resetMode
                  ? "清空并重置"
                  : mode === "setup"
                    ? "设置并解锁"
                    : mode === "unlock"
                      ? "解锁"
                      : "保存"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface CustomPasswordPromptProps {
  title: string;
  subtitle?: string;
  onCancel: () => void;
  onConfirm: (password: string) => Promise<void> | void;
}

export function CustomPasswordPrompt({
  title,
  subtitle,
  onCancel,
  onConfirm,
}: CustomPasswordPromptProps) {
  const [pw, setPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pw) {
      showToast("warning", "请输入该条目的独立二级密码");
      return;
    }
    setBusy(true);
    try {
      await onConfirm(pw);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="flex items-center gap-2">
            <KeyRound size={17} className="text-amber-500" />
            <h3 className="modal-title text-base font-semibold">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body space-y-3">
            {subtitle && (
              <p className="text-xs text-gray-500 dark:text-gray-400">{subtitle}</p>
            )}
            <div className="relative">
              <input
                type={showPw ? "text" : "password"}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                placeholder="输入独立二级密码"
                autoFocus
                className="w-full rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 pr-9 text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
          <div className="modal-footer">
            <Button type="button" variant="secondary" size="sm" onClick={onCancel}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              {busy ? "验证中..." : "确认"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
