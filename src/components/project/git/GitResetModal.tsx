import { useEffect, useState } from "react";
import { AlertTriangle, History, Loader2, RotateCcw, X } from "lucide-react";
import { showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import type { CommitInfo } from "@/types";
import { gitResetToCommit } from "@/services/git";

interface GitResetModalProps {
  projectPath: string;
  currentBranch: string;
  commit: CommitInfo;
  onClose: () => void;
  onSuccess: () => void;
}

type ResetMode = "soft" | "mixed" | "hard";

const RESET_OPTIONS: {
  id: ResetMode;
  title: string;
  badge: string;
  badgeClass: string;
  description: string;
}[] = [
  {
    id: "soft",
    title: "Soft（软回滚 · 撤销提交但保留暂存）",
    badge: "最安全",
    badgeClass: "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
    description:
      "只移动分支指针到此提交，之后的所有改动会完整保留在「已暂存」区，适合撤回刚提交的 commit 重新改说明或合并提交。",
  },
  {
    id: "mixed",
    title: "Mixed（默认回滚 · 保留改动在工作区）",
    badge: "常用",
    badgeClass: "bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
    description:
      "移动分支指针并清空暂存区，但之后的代码修改仍全部留在工作区，不丢代码，方便重新挑选文件再提交。",
  },
  {
    id: "hard",
    title: "Hard（硬回滚 · 丢弃之后所有改动）",
    badge: "危险 · 不可恢复",
    badgeClass: "bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300",
    description:
      "移动分支指针并强制重置暂存区和工作区，该提交之后的所有提交记录与当前未提交代码都将被彻底清除。",
  },
];

export function GitResetModal({
  projectPath,
  currentBranch,
  commit,
  onClose,
  onSuccess,
}: GitResetModalProps) {
  const [mode, setMode] = useState<ResetMode>("mixed");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleConfirm() {
    if (busy) return;
    if (mode === "hard") {
      const ok = await confirmDialog({
        title: `确认执行硬回滚 (git reset --hard ${commit.shortHash})？`,
        description:
          "该提交之后的所有提交和本地未提交修改都将被永久丢弃且无法撤销。确定继续吗？",
        variant: "danger",
        confirmLabel: "确认硬回滚",
      });
      if (!ok) return;
    }

    setBusy(true);
    try {
      await gitResetToCommit(projectPath, commit.hash, mode);
      showToast(
        "success",
        "回滚完成",
        `分支 ${currentBranch} 已 ${mode.toUpperCase()} 回滚到 ${commit.shortHash}`
      );
      onSuccess();
      onClose();
    } catch (err) {
      showToast("error", "回滚失败", errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay animate-fade-in" onClick={onClose}>
      <div
        className="modal-content animate-scale-in max-w-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2.5 min-w-0">
            <RotateCcw size={18} className="text-amber-500 shrink-0" />
            <div className="min-w-0">
              <h3 className="modal-title text-base font-semibold">
                将分支 {currentBranch} 回滚到此提交
              </h3>
              <p className="modal-subtitle text-xs">
                类似 IDEA 的 Reset Current Branch to Here，选择要保留哪些改动
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="modal-close-btn">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body space-y-4">
          {/* 目标提交卡片 */}
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-800/60 p-3 text-xs">
            <div className="flex items-center gap-2 mb-1">
              <History size={13} className="text-blue-500 shrink-0" />
              <code className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 font-mono">
                {commit.shortHash}
              </code>
              <span className="text-gray-500">{commit.author}</span>
            </div>
            <div className="font-medium text-gray-800 dark:text-gray-100 break-words">
              {commit.message}
            </div>
          </div>

          {/* 3 种回滚模式 */}
          <div className="space-y-2">
            {RESET_OPTIONS.map((opt) => {
              const selected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  className={`w-full text-left p-3 rounded-xl border-2 transition-all ${
                    selected
                      ? opt.id === "hard"
                        ? "border-red-500 bg-red-50/50 dark:bg-red-900/15"
                        : "border-blue-500 bg-blue-50/50 dark:bg-blue-900/15"
                      : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-semibold text-gray-900 dark:text-gray-100">
                      {opt.title}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${opt.badgeClass}`}>
                      {opt.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed">
                    {opt.description}
                  </p>
                </button>
              );
            })}
          </div>

          {mode === "hard" && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <span>
                如果该分支的提交已经推送到远程，回滚后再次推送需要勾选「强制推送 (with-lease)」。
              </span>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" onClick={onClose} className="modal-btn modal-btn-secondary">
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirm}
            className={`modal-btn ${
              mode === "hard" ? "bg-red-600 hover:bg-red-700 text-white" : "modal-btn-primary"
            }`}
          >
            {busy ? (
              <>
                <Loader2 size={14} className="animate-spin mr-1.5" />
                回滚中...
              </>
            ) : (
              <>
                <RotateCcw size={14} className="mr-1.5" />
                确认 {mode.toUpperCase()} 回滚
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
