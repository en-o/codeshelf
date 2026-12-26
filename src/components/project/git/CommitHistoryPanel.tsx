import { ChangeEvent, useMemo } from "react";
import { History, RefreshCw, Search, X } from "lucide-react";
import { Tip } from "@/components/ui";
import type { CommitInfo, RemoteInfo } from "@/types";
import { CommitCard } from "./CommitCard";
import { GitStatusSummary } from "./GitStatusSummary";
import type { GitStatus } from "@/types";

export type CommitSearchType = "message" | "author" | "hash";

interface CommitHistoryPanelProps {
  projectPath: string;
  commits: CommitInfo[];
  remotes: RemoteInfo[];
  gitStatus: GitStatus | null;
  currentRemote: string | null;
  loading: boolean;
  expandedCommit: string | null;
  copiedHash: string | null;
  searchQuery: string;
  searchType: CommitSearchType;
  historyLimit: number;
  activeView: "history" | "ahead" | "behind";
  onRefresh: () => void;
  onShowHistory: () => void;
  onShowAhead: () => void;
  onShowBehind: () => void;
  onOpenCommit?: () => void;
  onOpenRemote?: () => void;
  onSearchChange: (query: string) => void;
  onSearchTypeChange: (type: CommitSearchType) => void;
  onLoadMore: () => void;
  onToggleCommit: (hash: string) => void;
  onCopyHash: (hash: string) => void;
  onCopyMessage: (message: string) => void;
  onRevertCommit: (commit: CommitInfo) => void;
  onCherryPickCommit: (commit: CommitInfo) => void;
  onResetCommit?: (commit: CommitInfo) => void;
  onPreviewCommitFileDiff?: (commit: CommitInfo, file: string) => void;
}

export function CommitHistoryPanel({
  projectPath,
  commits,
  remotes,
  gitStatus,
  currentRemote,
  loading,
  expandedCommit,
  copiedHash,
  searchQuery,
  searchType,
  historyLimit,
  activeView,
  onRefresh,
  onShowHistory,
  onShowAhead,
  onShowBehind,
  onOpenCommit,
  onOpenRemote,
  onSearchChange,
  onSearchTypeChange,
  onLoadMore,
  onToggleCommit,
  onCopyHash,
  onCopyMessage,
  onRevertCommit,
  onCherryPickCommit,
  onResetCommit,
  onPreviewCommitFileDiff,
}: CommitHistoryPanelProps) {
  const visibleCommits = useMemo(() => commits, [commits]);
  const emptyText = searchQuery.trim()
    ? "没有匹配的提交"
    : activeView === "ahead"
      ? "没有本地未推送的提交"
      : activeView === "behind"
        ? "没有远程未拉取的提交"
        : "暂无提交记录";

  return (
    <main className="project-detail-main">
      <div className="commits-header git-toolbar">
        <div className="commits-title">
          <History size={16} className="text-gray-500" />
          <span className="commits-title-text">{activeView === "ahead" ? "待推送提交" : activeView === "behind" ? "待拉取提交" : "最近提交"}</span>
          <span className="commits-count">{visibleCommits.length}</span>
        </div>

        <div className="git-toolbar-actions">
          <div className="inline-flex items-center rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-0.5 text-[11px]">
            {(
              [
                { id: "message", label: "说明" },
                { id: "author", label: "作者" },
                { id: "hash", label: "哈希" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSearchTypeChange(opt.id)}
                className={`px-2 py-0.5 rounded-md transition-colors ${
                  searchType === opt.id
                    ? "bg-blue-500 text-white font-medium"
                    : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <label className="git-search-box">
            <Search size={14} />
            <input
              value={searchQuery}
              onChange={(event: ChangeEvent<HTMLInputElement>) => onSearchChange(event.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && searchQuery) onSearchChange("");
              }}
              placeholder={
                searchType === "author"
                  ? "按作者名搜索…"
                  : searchType === "hash"
                    ? "输入完整或短哈希…"
                    : "搜索提交说明…"
              }
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                title="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </label>
          <Tip label="刷新仓库状态与提交历史">
            <button onClick={onRefresh} className="icon-btn" disabled={loading}>
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
          </Tip>
        </div>
      </div>

      <div className="commits-list">
        <GitStatusSummary
          gitStatus={gitStatus}
          currentRemote={currentRemote}
          activeView={activeView}
          onShowHistory={onShowHistory}
          onShowAhead={onShowAhead}
          onShowBehind={onShowBehind}
          onOpenCommit={onOpenCommit}
          onOpenRemote={onOpenRemote}
        />

        {loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="loading-spinner"></div>
          </div>
        ) : visibleCommits.length === 0 ? (
          <div className="empty-state">
            <History size={48} className="empty-state-icon" />
            <p className="empty-state-text">{emptyText}</p>
          </div>
        ) : (
          <>
            {visibleCommits.map((commit, index) => (
              <CommitCard
                key={commit.hash}
                projectPath={projectPath}
                commit={commit}
                index={index}
                isLast={index === visibleCommits.length - 1}
                isExpanded={expandedCommit === commit.hash}
                remotes={remotes}
                currentRemote={currentRemote}
                copiedHash={copiedHash}
                onToggle={() => onToggleCommit(commit.hash)}
                onCopyHash={onCopyHash}
                onCopyMessage={onCopyMessage}
                onRevertCommit={onRevertCommit}
                onCherryPickCommit={onCherryPickCommit}
                onResetCommit={onResetCommit}
                onPreviewCommitFileDiff={onPreviewCommitFileDiff}
              />
            ))}
            {!searchQuery.trim() && visibleCommits.length >= historyLimit && (
              <button className="load-more-commits-btn" onClick={onLoadMore}>
                加载更多提交
              </button>
            )}
          </>
        )}
      </div>
    </main>
  );
}
