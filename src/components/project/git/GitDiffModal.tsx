import { useEffect, useState } from "react";
import { AlertTriangle, Check, Copy, FileCode2, Loader2, X } from "lucide-react";
import { showToast, Tip } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import {
  getCommitFileDiff,
  getWorktreeFileDiff,
  type GitFileDiff,
} from "@/services/git";

export type DiffTarget =
  | {
      kind: "worktree";
      file: string;
      mode: "staged" | "unstaged" | "untracked";
      allowModeSwitch?: boolean;
    }
  | {
      kind: "commit";
      commitHash: string;
      shortHash: string;
      file: string;
    };

interface GitDiffModalProps {
  projectPath: string;
  target: DiffTarget;
  onClose: () => void;
}

const MODE_LABELS: Record<"staged" | "unstaged" | "untracked", string> = {
  staged: "已暂存变更",
  unstaged: "工作区未暂存",
  untracked: "未跟踪新文件",
};

export function GitDiffModal({ projectPath, target, onClose }: GitDiffModalProps) {
  const [mode, setMode] = useState<"staged" | "unstaged" | "untracked">(
    target.kind === "worktree" ? target.mode : "unstaged"
  );
  const [data, setData] = useState<GitFileDiff | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (target.kind === "worktree") setMode(target.mode);
  }, [target]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const req =
      target.kind === "worktree"
        ? getWorktreeFileDiff(projectPath, target.file, mode)
        : getCommitFileDiff(projectPath, target.commitHash, target.file);

    req
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(errMsg(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectPath, target, mode]);

  async function handleCopy() {
    if (!data?.diff) return;
    try {
      await navigator.clipboard.writeText(data.diff);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      showToast("success", "已复制 Diff 内容");
    } catch (err) {
      showToast("error", "复制失败", errMsg(err));
    }
  }

  const lines = data?.diff ? data.diff.split("\n") : [];

  return (
    <div className="modal-overlay z-[65] animate-fade-in" onClick={onClose}>
      <div
        className="modal-content animate-scale-in max-w-4xl w-[92vw]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <FileCode2 size={18} className="text-blue-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <h3 className="modal-title text-sm font-mono truncate" title={target.file}>
                {target.file}
              </h3>
              <p className="modal-subtitle text-xs">
                {target.kind === "worktree"
                  ? MODE_LABELS[mode]
                  : `提交 ${target.shortHash} 的文件变更`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {target.kind === "worktree" && target.allowModeSwitch && (
              <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMode("unstaged")}
                  className={`px-2 py-0.5 rounded-md transition-colors ${
                    mode === "unstaged"
                      ? "bg-blue-500 text-white"
                      : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
                  }`}
                >
                  未暂存
                </button>
                <button
                  type="button"
                  onClick={() => setMode("staged")}
                  className={`px-2 py-0.5 rounded-md transition-colors ${
                    mode === "staged"
                      ? "bg-blue-500 text-white"
                      : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
                  }`}
                >
                  已暂存
                </button>
              </div>
            )}

            {data?.diff && !data.isBinary && (
              <Tip label="复制当前 Diff 文本" side="bottom">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-blue-400 hover:text-blue-600 transition-colors"
                >
                  {copied ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  {copied ? "已复制" : "复制"}
                </button>
              </Tip>
            )}

            <Tip label="关闭预览 (Esc)" side="bottom">
              <button type="button" onClick={onClose} className="modal-close-btn">
                <X size={16} />
              </button>
            </Tip>
          </div>
        </div>

        <div className="modal-body p-0">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-gray-400 gap-2">
              <Loader2 size={18} className="animate-spin text-blue-500" />
              <span className="text-sm">加载 Diff 中...</span>
            </div>
          ) : error ? (
            <div className="p-6 text-sm text-red-600 dark:text-red-400 flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
          ) : data?.isBinary ? (
            <div className="py-16 text-center text-sm text-gray-500 dark:text-gray-400">
              该文件为二进制文件，暂不支持文本 Diff 预览
            </div>
          ) : !data?.diff.trim() ? (
            <div className="py-16 text-center text-sm text-gray-500 dark:text-gray-400">
              当前视图下没有文本差异
            </div>
          ) : (
            <div className="flex flex-col">
              {data.truncated && (
                <div className="px-4 py-2 text-xs bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border-b border-amber-200 dark:border-amber-800/60 flex items-center gap-1.5">
                  <AlertTriangle size={13} className="shrink-0" />
                  差异内容超过 256 KB，已自动截断预览以保证界面流畅
                </div>
              )}
              <div className="max-h-[65vh] overflow-auto bg-gray-50/60 dark:bg-gray-950 font-mono text-xs leading-5">
                {lines.map((line, idx) => {
                  let rowClass = "text-gray-800 dark:text-gray-200";
                  if (line.startsWith("+++") || line.startsWith("---")) {
                    rowClass = "bg-gray-100/90 dark:bg-gray-800/90 text-gray-500 dark:text-gray-400 font-semibold";
                  } else if (line.startsWith("@@")) {
                    rowClass = "bg-blue-50/90 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300";
                  } else if (line.startsWith("+")) {
                    rowClass = "bg-emerald-50/85 dark:bg-emerald-950/45 text-emerald-800 dark:text-emerald-300";
                  } else if (line.startsWith("-")) {
                    rowClass = "bg-red-50/85 dark:bg-red-950/45 text-red-800 dark:text-red-300";
                  } else if (line.startsWith("diff --git") || line.startsWith("index ")) {
                    rowClass = "text-gray-400 dark:text-gray-500";
                  }
                  return (
                    <div key={idx} className={`px-3 whitespace-pre ${rowClass}`}>
                      {line || " "}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
