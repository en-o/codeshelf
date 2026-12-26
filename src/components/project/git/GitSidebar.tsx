import { useState } from "react";
import { Archive, ArchiveRestore, Check, CircleDot, Database, DownloadCloud, Eye, FilePlus2, GitBranch, GitCompareArrows, Minus, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import type { GitStatus, RemoteInfo } from "@/types";
import type { StashEntry } from "@/services/git";
import { formatRelativeTime, getRemoteType } from "./gitUtils";

interface GitSidebarProps {
  gitStatus: GitStatus | null;
  remotes: RemoteInfo[];
  stashes: StashEntry[];
  currentRemote: string | null;
  onOpenBranchModal: () => void;
  onCreateBranch?: () => void;
  onAddRemote: () => void;
  onOpenSyncModal: () => void;
  onSelectRemote: (remoteName: string) => void;
  onRemoveRemote: (remoteName: string) => void;
  onFetchRemote: () => void;
  onStageFiles: (files: string[]) => void;
  onUnstageFiles: (files: string[]) => void;
  onDiscardFiles: (files: string[], includeUntracked: boolean) => void;
  onPreviewConflict: (file: string) => void;
  onPreviewDiff: (file: string, mode: "staged" | "unstaged" | "untracked") => void;
  onStashPush: (message?: string) => Promise<void>;
  onStashPop: (stashRef: string) => void;
  onStashApply: (stashRef: string) => void;
  onStashDrop: (stashRef: string, message: string) => void;
}

export function GitSidebar({
  gitStatus,
  remotes,
  stashes,
  currentRemote,
  onOpenBranchModal,
  onCreateBranch,
  onAddRemote,
  onOpenSyncModal,
  onSelectRemote,
  onRemoveRemote,
  onFetchRemote,
  onStageFiles,
  onUnstageFiles,
  onDiscardFiles,
  onPreviewConflict,
  onPreviewDiff,
  onStashPush,
  onStashPop,
  onStashApply,
  onStashDrop,
}: GitSidebarProps) {
  const [showStashInput, setShowStashInput] = useState(false);
  const [stashMsg, setStashMsg] = useState("");
  const [stashing, setStashing] = useState(false);

  async function submitStash() {
    if (stashing) return;
    setStashing(true);
    try {
      await onStashPush(stashMsg.trim() || undefined);
      setStashMsg("");
      setShowStashInput(false);
    } finally {
      setStashing(false);
    }
  }
  const changeCount = (gitStatus?.staged.length || 0) + (gitStatus?.unstaged.length || 0) + (gitStatus?.untracked.length || 0) + (gitStatus?.conflicted.length || 0);
  const branchState = gitStatus?.ahead || gitStatus?.behind
    ? `领先 ${gitStatus.ahead} / 落后 ${gitStatus.behind}`
    : gitStatus?.isClean
      ? "已同步"
      : `${changeCount} 个修改`;

  // ahead/behind 与待推拉列表都是相对 `@{upstream}` 算的，而 pull/push 打向 currentRemote。
  // 两者不一致时必须说出来 —— 否则用户看着「领先 3」点推送，实际推去了另一个仓库。
  const upstreamLabel =
    gitStatus?.upstreamRemote && gitStatus?.upstreamBranch
      ? `${gitStatus.upstreamRemote}/${gitStatus.upstreamBranch}`
      : null;
  const remoteMismatch =
    Boolean(gitStatus?.upstreamRemote) &&
    Boolean(currentRemote) &&
    gitStatus?.upstreamRemote !== currentRemote;

  return (
    <div className="sidebar-scroll-area">
      <div className="sidebar-section">
        <div className="section-header">
          <span className="section-title">当前分支</span>
          <span className={`status-badge ${gitStatus?.isClean ? "status-badge-success" : "status-badge-warning"}`}>
            {gitStatus?.isClean ? "干净" : "有修改"}
          </span>
        </div>

        <div className="branch-card">
          <div className="flex items-center gap-sm mb-xs">
            <GitBranch size={16} className="text-blue-600" />
            <span className="branch-name">{gitStatus?.branch || "master"}</span>
          </div>
          <div className="branch-meta">
            <div className={`branch-indicator ${gitStatus?.isClean ? "" : "branch-indicator-warning"}`}></div>
            <span className="branch-changes">{branchState}</span>
          </div>
          {/* 统计目标 vs 操作目标：显式写出来，可核对 */}
          <div className="mt-1 text-[11px] leading-relaxed">
            {upstreamLabel ? (
              <div className="text-gray-500">
                领先/落后基准：<span className="font-mono">{upstreamLabel}</span>
              </div>
            ) : (
              <div className="text-gray-400">当前分支未设置 upstream，领先/落后不可用</div>
            )}
            {currentRemote && (
              <div className={remoteMismatch ? "text-amber-600" : "text-gray-500"}>
                推送/拉取目标：<span className="font-mono">{currentRemote}/{gitStatus?.branch}</span>
                {remoteMismatch && "（与上方基准不是同一个远程）"}
              </div>
            )}
          </div>
          {gitStatus && !gitStatus.isClean && (
            <div className="git-worktree-summary">
              <span>暂存 {gitStatus.staged.length}</span>
              <span>修改 {gitStatus.unstaged.length}</span>
              <span>新增 {gitStatus.untracked.length}</span>
            </div>
          )}
        </div>

        <div className="git-branch-actions">
          <button onClick={onOpenBranchModal} title="切换本地或远程分支">
            <GitCompareArrows size={13} />
            <span>切换分支</span>
          </button>
          <button onClick={onCreateBranch || onOpenBranchModal} title="基于当前分支新建分支">
            <Plus size={13} />
            <span>新建分支</span>
          </button>
        </div>
      </div>

      <div className="sidebar-section">
        <div className="section-header">
          <span className="section-title">工作区变更</span>
          <span className="commits-count">{changeCount}</span>
        </div>

        {gitStatus && changeCount > 0 ? (
          <div className="git-change-groups">
            <ConflictGroup files={gitStatus.conflicted || []} onPreview={onPreviewConflict} />
            <ChangeGroup
              title="已暂存"
              files={gitStatus.staged}
              tone="staged"
              onPrimary={onUnstageFiles}
              onDiscard={(files) => onDiscardFiles(files, false)}
              onPreview={(file) => onPreviewDiff(file, "staged")}
            />
            <ChangeGroup
              title="未暂存"
              files={gitStatus.unstaged}
              tone="modified"
              onPrimary={onStageFiles}
              onDiscard={(files) => onDiscardFiles(files, false)}
              onPreview={(file) => onPreviewDiff(file, "unstaged")}
            />
            <ChangeGroup
              title="未跟踪"
              files={gitStatus.untracked}
              tone="untracked"
              onPrimary={onStageFiles}
              onDiscard={(files) => onDiscardFiles(files, true)}
              onPreview={(file) => onPreviewDiff(file, "untracked")}
            />
          </div>
        ) : (
          <div className="git-clean-state">
            <Check size={15} />
            <span>没有待提交变更</span>
          </div>
        )}
      </div>

      {/* Stash 暂存栈 */}
      {(stashes.length > 0 || changeCount > 0) && (
        <div className="sidebar-section">
          <div className="section-header">
            <span className="section-title inline-flex items-center gap-1">
              <Archive size={13} />
              暂存栈 (Stash)
            </span>
            <div className="flex items-center gap-1.5">
              {changeCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowStashInput((v) => !v)}
                  className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                  title="把当前未提交改动暂存起来，方便切分支"
                >
                  + 存入
                </button>
              )}
              <span className="commits-count">{stashes.length}</span>
            </div>
          </div>

          {showStashInput && (
            <div className="mb-2 flex items-center gap-1">
              <input
                type="text"
                value={stashMsg}
                onChange={(e) => setStashMsg(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitStash();
                  if (e.key === "Escape") setShowStashInput(false);
                }}
                placeholder="备注（可选，回车存入）"
                autoFocus
                className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"
              />
              <button
                type="button"
                disabled={stashing}
                onClick={() => void submitStash()}
                className="px-2 py-1 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 shrink-0"
              >
                存
              </button>
            </div>
          )}

          {stashes.length === 0 ? (
            <div className="text-xs text-gray-400 px-1 py-1">暂无暂存记录</div>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {stashes.slice(0, 10).map((s) => (
                <div
                  key={s.reference}
                  className="group flex items-center gap-1.5 px-2 py-1.5 rounded-lg border border-gray-200/80 dark:border-gray-700/80 bg-white/80 dark:bg-gray-800/60 text-xs"
                  title={`${s.reference}: ${s.message}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-gray-700 dark:text-gray-200">
                      {s.message}
                    </div>
                    <div className="text-[10px] text-gray-400 font-mono">
                      {s.reference} · {formatRelativeTime(s.date)}
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onStashApply(s.reference)}
                      className="p-1 rounded text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                      title="应用（保留暂存记录）"
                    >
                      <Play size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStashPop(s.reference)}
                      className="p-1 rounded text-gray-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/30"
                      title="弹出并应用（应用后移除该记录）"
                    >
                      <ArchiveRestore size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStashDrop(s.reference, s.message)}
                      className="p-1 rounded text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30"
                      title="删除这条暂存记录"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="sidebar-section sidebar-section-flex">
        <div className="section-header">
          <span className="section-title">远程仓库</span>
        </div>

        {remotes.length > 0 ? (
          <div className="remotes-scroll-area">
            {[...remotes]
              .sort((a, b) => {
                if (a.name === currentRemote) return -1;
                if (b.name === currentRemote) return 1;
                return a.name.localeCompare(b.name);
              })
              .map((remote) => {
                const isCurrent = remote.name === currentRemote;
                return (
                  <div key={remote.name} className={`remote-card ${!isCurrent ? "remote-card-secondary" : ""}`}>
                    <div className="flex items-center gap-sm mb-xs relative z-10">
                      <div className="remote-icon">
                        <GitBranch size={12} className={isCurrent ? "text-blue-500" : "text-gray-400"} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="remote-name">
                          {remote.name}
                          {isCurrent ? <span className="remote-badge">当前</span> : <span className="remote-badge-secondary">备用</span>}
                        </div>
                        <div className="remote-type">{getRemoteType(remote.url)}</div>
                      </div>
                      {!isCurrent && (
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => onSelectRemote(remote.name)}
                            className="p-1 text-gray-400 hover:text-blue-500 hover:bg-blue-50 rounded transition-colors"
                            title="设为当前远程仓库"
                          >
                            <Check size={14} />
                          </button>
                          <button
                            onClick={() => onRemoveRemote(remote.name)}
                            className="p-1 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded transition-colors"
                            title="删除此远程仓库"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="remote-url relative z-10">{remote.url}</div>
                  </div>
                );
              })}
          </div>
        ) : (
          <div className="text-center py-xl text-gray-400 border-2 border-dashed border-gray-200 rounded-xl bg-gray-50">
            <div className="text-sm font-medium mb-3">暂无远程仓库</div>
            <button onClick={onAddRemote} className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium">
              <Plus size={14} />
              添加远程仓库
            </button>
          </div>
        )}

        {remotes.length > 0 && (
          <div className="git-remote-actions">
            <button onClick={onOpenSyncModal} className="sync-btn" title="把当前仓库同步到另一个远程地址">
              <Database size={14} />
              <span>同步到其他远程</span>
            </button>
            <button onClick={onFetchRemote} className="git-remote-action-btn" title="git fetch 获取远程更新">
              <DownloadCloud size={14} />
              <span>fetch</span>
            </button>
            <button onClick={onAddRemote} className="git-remote-action-btn" title="添加一个新的远程仓库地址">
              <Plus size={14} />
              <span>添加远程</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ConflictGroup({ files, onPreview }: { files: string[]; onPreview: (file: string) => void }) {
  if (files.length === 0) return null;

  return (
    <div className="git-change-group git-conflict-group">
      <div className="git-change-group-title">
        <span>冲突文件</span>
        <span>{files.length}</span>
      </div>
      <div className="git-change-list">
        {files.slice(0, 8).map((file) => (
          <button key={`conflict-${file}`} className="git-change-row git-conflict-row" title="查看冲突对比" onClick={() => onPreview(file)}>
            <RotateCcw size={12} />
            <span>{file}</span>
            <strong>对比</strong>
          </button>
        ))}
        {files.length > 8 && <div className="git-change-more">还有 {files.length - 8} 个冲突文件</div>}
      </div>
    </div>
  );
}

interface ChangeGroupProps {
  title: string;
  files: string[];
  tone: "staged" | "modified" | "untracked";
  onPrimary: (files: string[]) => void;
  onDiscard: (files: string[]) => void;
  onPreview: (file: string) => void;
}

function ChangeGroup({ title, files, tone, onPrimary, onDiscard, onPreview }: ChangeGroupProps) {
  if (files.length === 0) return null;
  const primaryLabel = tone === "staged" ? "restore --staged" : "add";
  const PrimaryIcon = tone === "staged" ? Minus : Plus;

  return (
    <div className="git-change-group">
      <div className="git-change-group-title">
        <span>{title}</span>
        <div className="git-change-group-actions">
          <button onClick={() => onPrimary(files)} title={`git ${primaryLabel} 全部`}>
            <PrimaryIcon size={11} />
          </button>
          <button onClick={() => onDiscard(files)} title="git restore 丢弃全部">
            <RotateCcw size={11} />
          </button>
          <span>{files.length}</span>
        </div>
      </div>
      <div className="git-change-list">
        {files.slice(0, 8).map((file) => (
          <div key={`${tone}-${file}`} className="git-change-row" title={`点击查看 ${file} 的 Diff`}>
            {tone === "untracked" ? <FilePlus2 size={12} /> : <CircleDot size={12} />}
            <span
              className="cursor-pointer hover:text-blue-600 dark:hover:text-blue-400"
              onClick={() => onPreview(file)}
            >
              {file}
            </span>
            <div className="git-change-row-actions">
              <button onClick={() => onPreview(file)} title="查看文件 Diff">
                <Eye size={11} />
              </button>
              <button onClick={() => onPrimary([file])} title={`git ${primaryLabel}`}>
                <PrimaryIcon size={11} />
              </button>
              <button onClick={() => onDiscard([file])} title="git restore 丢弃变更">
                <RotateCcw size={11} />
              </button>
            </div>
          </div>
        ))}
        {files.length > 8 && <div className="git-change-more">还有 {files.length - 8} 个文件</div>}
      </div>
    </div>
  );
}
