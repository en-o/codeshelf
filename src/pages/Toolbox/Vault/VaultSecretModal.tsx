import { useEffect, useState } from "react";
import { Check, Copy, Eye, EyeOff, KeyRound, Lock, Pencil, ShieldCheck, X } from "lucide-react";
import { Button, showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import {
  vaultCopySecret,
  type VaultEntrySummary,
  type VaultSecretPayload,
} from "@/services/toolbox/vault";

interface VaultSecretModalProps {
  entry: VaultEntrySummary;
  secret: VaultSecretPayload;
  customPassword?: string;
  onClose: () => void;
  onEditWithSecret: () => void;
}

export function VaultSecretModal({
  entry,
  secret,
  customPassword,
  onClose,
  onEditWithSecret,
}: VaultSecretModalProps) {
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const fieldKeys = [
    secret.username && "username",
    secret.password && "password",
    secret.privateNote && "privateNote",
    ...secret.extraFields.map((_, idx) => `extra:${idx}`),
  ].filter(Boolean);
  const hasCopyableValues = Boolean(
    secret.username || secret.password || secret.privateNote ||
      secret.extraFields.some((field) => field.value),
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const mask = () => setRevealedKeys(new Set());
    window.addEventListener("blur", mask);
    return () => window.removeEventListener("blur", mask);
  }, []);

  function toggleReveal(key: string) {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSecureCopy(field: string, label: string) {
    if (copying) return;
    setCopying(true);
    try {
      const clearSecs = await vaultCopySecret(entry.id, field, customPassword);
      setCopiedKey(field);
      setTimeout(() => setCopiedKey((cur) => (cur === field ? null : cur)), 1800);
      showToast(
        "success",
        `已安全复制${label}`,
        clearSecs > 0
          ? `已绕过剪贴板历史，${clearSecs} 秒后自动清空剪贴板`
          : "已绕过剪贴板历史（未开启自动清空）",
      );
    } catch (err) {
      showToast("error", "复制失败", errMsg(err));
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content max-w-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="flex items-center gap-2 min-w-0">
            {entry.lockMode === "custom" ? (
              <KeyRound size={17} className="text-amber-500 shrink-0" />
            ) : (
              <ShieldCheck size={17} className="text-blue-500 shrink-0" />
            )}
            <div className="min-w-0">
              <h3 className="modal-title text-base font-semibold truncate">{entry.title}</h3>
              <p className="text-[11px] text-gray-400">
                {entry.lockMode === "custom" ? "独立二级密码保护" : "全局主密码保护"} · 关闭弹窗后即清空页面明文
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body space-y-3">
          {fieldKeys.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {revealedKeys.size < fieldKeys.length && (
                <Button type="button" size="sm" variant="secondary" onClick={() => setRevealedKeys(new Set(fieldKeys))}>
                  <Eye size={14} className="mr-1.5" /> 显示全部明文
                </Button>
              )}
              {revealedKeys.size > 0 && (
                <Button type="button" size="sm" variant="secondary" onClick={() => setRevealedKeys(new Set())}>
                  <EyeOff size={14} className="mr-1.5" /> 一键脱敏
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={copying || !hasCopyableValues}
                onClick={() => handleSecureCopy("all", "全部敏感字段")}
              >
                {copiedKey === "all" ? <Check size={14} className="mr-1.5" /> : <Copy size={14} className="mr-1.5" />}
                {copiedKey === "all" ? "已复制全部" : "安全复制全部"}
              </Button>
            </div>
          )}
          {secret.username && (
            <SecretRow
              label="访问账号"
              value={secret.username}
              masked={!revealedKeys.has("username")}
              onToggleMask={() => toggleReveal("username")}
              copied={copiedKey === "username"}
              onCopy={() => handleSecureCopy("username", "账号")}
            />
          )}

          {secret.password && (
            <SecretRow
              label="访问密码"
              value={secret.password}
              masked={!revealedKeys.has("password")}
              onToggleMask={() => toggleReveal("password")}
              copied={copiedKey === "password"}
              onCopy={() => handleSecureCopy("password", "密码")}
            />
          )}

          {secret.privateNote && (
            <SecretRow
              label="隐私备注"
              value={secret.privateNote}
              multiline
              masked={!revealedKeys.has("privateNote")}
              onToggleMask={() => toggleReveal("privateNote")}
              copied={copiedKey === "privateNote"}
              onCopy={() => handleSecureCopy("privateNote", "隐私备注")}
            />
          )}

          {secret.extraFields.map((field, idx) => {
            const key = `extra:${idx}`;
            return (
              <SecretRow
                key={key}
                label={field.label || `扩展字段 #${idx + 1}`}
                value={field.value}
                masked={!revealedKeys.has(key)}
                onToggleMask={() => toggleReveal(key)}
                copied={copiedKey === key}
                onCopy={field.value ? () => handleSecureCopy(key, field.label || "字段") : undefined}
              />
            );
          })}

          {!secret.username &&
            !secret.password &&
            !secret.privateNote &&
            secret.extraFields.length === 0 && (
              <div className="py-6 text-center text-sm text-gray-400 flex flex-col items-center gap-2">
                <Lock size={24} className="opacity-40" />
                此条目暂未保存敏感字段
              </div>
            )}
        </div>

        <div className="modal-footer justify-between">
          <Button type="button" variant="secondary" size="sm" onClick={onEditWithSecret}>
            <Pencil size={14} className="mr-1.5" />
            编辑敏感内容
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={onClose}>
            关闭并清除显示
          </Button>
        </div>
      </div>
    </div>
  );
}

function SecretRow({
  label,
  value,
  masked,
  multiline,
  copied,
  onToggleMask,
  onCopy,
}: {
  label: string;
  value: string;
  masked: boolean;
  multiline?: boolean;
  copied: boolean;
  onToggleMask?: () => void;
  onCopy?: () => void;
}) {
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-800/60 p-3">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</span>
        <div className="flex items-center gap-1">
          {onToggleMask && (
            <button
              type="button"
              onClick={onToggleMask}
              className="p-1 rounded hover:bg-gray-200/70 dark:hover:bg-gray-700 text-gray-500 dark:text-gray-300"
              title={masked ? "显示明文" : "隐藏明文"}
            >
              {masked ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
          )}
          {onCopy && <button
            type="button"
            onClick={onCopy}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-blue-400 hover:text-blue-600 transition-colors"
            title="安全复制（不写入剪贴板历史）"
          >
            {copied ? (
              <>
                <Check size={12} className="text-emerald-500" />
                已复制
              </>
            ) : (
              <>
                <Copy size={12} />
                安全复制
              </>
            )}
          </button>}
        </div>
      </div>
      <div
        className={`text-sm font-mono break-all text-gray-900 dark:text-gray-100 ${
          multiline ? "whitespace-pre-wrap" : ""
        }`}
      >
        {masked ? "••••••••••••" : value}
      </div>
    </div>
  );
}
