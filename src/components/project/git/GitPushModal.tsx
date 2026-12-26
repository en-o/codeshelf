import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommit,
  Loader2,
  X,
} from "lucide-react";
import { showToast, Tip } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import type { CommitFileChange, CommitInfo, GitStatus, RemoteInfo } from "@/types";
import { getCommitFiles, getCommitHistory, gitPush } from "@/services/git";
import { formatRelativeTime } from "./gitUtils";
import { GitDiffModal, type DiffTarget } from "./GitDiffModal";

interface GitPushModalProps {
  projectName: string;
  projectPath: string;
  gitStatus: GitStatus;
  remotes: RemoteInfo[];
  initialRemote: string | null;
  onClose: () => void;
  onSuccess: () => void;
}

interface TreeFileNode {
  kind: "file";
  name: string;
  fullPath: string;
  insertions: number;
  deletions: number;
  commitHash: string;
  shortHash: string;
}

interface TreeDirNode {
  kind: "dir";
  name: string;
  fullPath: string;
  children: (TreeDirNode | TreeFileNode)[];
  fileCount: number;
}

function buildFileTree(files: (CommitFileChange & { commitHash: string; shortHash: string })[]): TreeDirNode {
  const root: TreeDirNode = {
    kind: "dir",
    name: "",
    fullPath: "",
    children: [],
    fileCount: 0,
  };

  // 同路径多次提交合并统计，保留最新一条 commitHash 供查看 Diff
  const merged = new Map<string, CommitFileChange & { commitHash: string; shortHash: string }>();
  for (const f of files) {
    const existing = merged.get(f.filename);
    if (existing) {
      existing.insertions += f.insertions;
      existing.deletions += f.deletions;
    } else {
      merged.set(f.filename, { ...f });
    }
  }

  for (const item of merged.values()) {
    const parts = item.filename.split("/").filter(Boolean);
    let cur = root;
    let prefix = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      prefix = prefix ? `${prefix}/${part}` : part;
      const isLast = i === parts.length - 1;
      if (isLast) {
        cur.children.push({
          kind: "file",
          name: part,
          fullPath: item.filename,
          insertions: item.insertions,
          deletions: item.deletions,
          commitHash: item.commitHash,
          shortHash: item.shortHash,
        });
      } else {
        let next = cur.children.find(
          (c): c is TreeDirNode => c.kind === "dir" && c.name === part
        );
        if (!next) {
          next = { kind: "dir", name: part, fullPath: prefix, children: [], fileCount: 0 };
          cur.children.push(next);
        }
        cur = next;
      }
    }
  }

  function finalize(node: TreeDirNode): number {
    node.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    let total = 0;
    for (const c of node.children) {
      total += c.kind === "dir" ? finalize(c) : 1;
    }
    node.fileCount = total;
    return total;
  }
  finalize(root);
  return root;
}

export function GitPushModal({
  projectName,
  projectPath,
  gitStatus,
  remotes,
  initialRemote,
  onClose,
  onSuccess,
}: GitPushModalProps) {
  const [selectedRemote, setSelectedRemote] = useState(
    initialRemote || gitStatus.upstreamRemote || remotes[0]?.name || ""
  );
  const [commits, setCommits] = useState<CommitInfo[]>([]);
  const [isNewBranchPush, setIsNewBranchPush] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pushing, setPushing] = useState(false);
  const [pushTags, setPushTags] = useState(false);
  const [forcePush, setForcePush] = useState(false);

  // "ALL" 表示汇总本次推送的全部提交文件；否则为某条 commit 的 hash
  const [selectedCommitHash, setSelectedCommitHash] = useState<string>("ALL");
  const [filesByCommit, setFilesByCommit] = useState<Record<string, CommitFileChange[]>>({});
  const [filesLoading, setFilesLoading] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);

  const uncommittedCount =
    gitStatus.staged.length +
    gitStatus.unstaged.length +
    gitStatus.untracked.length +
    gitStatus.conflicted.length;

  useEffect(() => {
    if (diffTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [diffTarget, onClose]);

  useEffect(() => {
    let cancelled = false;
    async function loadPending() {
      setLoading(true);
      setSelectedCommitHash("ALL");
      setFilesByCommit({});
      try {
        // 目标远程跟踪分支存在时精确比较 `<remote>/<branch>..HEAD`，否则视作新分支首次推送
        const range = selectedRemote ? `${selectedRemote}/${gitStatus.branch}..HEAD` : "@{upstream}..HEAD";
        try {
          const pending = await getCommitHistory(projectPath, 50, range);
          if (cancelled) return;
          setIsNewBranchPush(false);
          setCommits(pending);
        } catch {
          // 远程尚无该分支（首次推送）
          const recent = await getCommitHistory(projectPath, 20);
          if (cancelled) return;
          setIsNewBranchPush(true);
          setCommits(recent);
        }
      } catch (err) {
        if (!cancelled) {
          showToast("error", "读取待推送提交失败", errMsg(err));
          setCommits([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadPending();
    return () => {
      cancelled = true;
    };
  }, [projectPath, selectedRemote, gitStatus.branch]);

  // 加载右侧文件列表：选中单条只查该条；选中 ALL 时批量查前 20 条汇总
  useEffect(() => {
    if (loading || commits.length === 0) return;
    const targets =
      selectedCommitHash === "ALL"
        ? commits.slice(0, 20)
        : commits.filter((c) => c.hash === selectedCommitHash);
    const missing = targets.filter((c) => !filesByCommit[c.hash]);
    if (missing.length === 0) return;

    let cancelled = false;
    setFilesLoading(true);
    Promise.all(
      missing.map(async (c) => {
        try {
          const list = await getCommitFiles(projectPath, c.hash);
          return [c.hash, list] as const;
        } catch {
          return [c.hash, [] as CommitFileChange[]] as const;
        }
      })
    )
      .then((entries) => {
        if (cancelled) return;
        setFilesByCommit((prev) => {
          const next = { ...prev };
          for (const [h, list] of entries) next[h] = list;
          return next;
        });
      })
      .finally(() => {
        if (!cancelled) setFilesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loading, commits, selectedCommitHash, filesByCommit, projectPath]);

  const activeFiles = useMemo(() => {
    const targets =
      selectedCommitHash === "ALL"
        ? commits.slice(0, 20)
        : commits.filter((c) => c.hash === selectedCommitHash);
    const out: (CommitFileChange & { commitHash: string; shortHash: string })[] = [];
    for (const c of targets) {
      const list = filesByCommit[c.hash] || [];
      for (const f of list) {
        out.push({ ...f, commitHash: c.hash, shortHash: c.shortHash });
      }
    }
    return out;
  }, [commits, selectedCommitHash, filesByCommit]);

  const fileTree = useMemo(() => buildFileTree(activeFiles), [activeFiles]);

  function toggleDir(path: string) {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function handlePush() {
    if (!selectedRemote || pushing) return;
    setPushing(true);
    try {
      await gitPush(projectPath, selectedRemote, gitStatus.branch, forcePush, pushTags);
      showToast(
        "success",
        "推送成功",
        `已推送到 ${selectedRemote}/${gitStatus.branch}${pushTags ? "（含标签）" : ""}`
      );
      onSuccess();
      onClose();
    } catch (err) {
      showToast("error", "推送失败", errMsg(err));
    } finally {
      setPushing(false);
    }
  }

  function renderTreeNode(node: TreeDirNode | TreeFileNode, depth: number) {
    if (node.kind === "dir") {
      const collapsed = collapsedDirs.has(node.fullPath);
      return (
        <div key={`dir:${node.fullPath}`}>
          <button
            type="button"
            onClick={() => toggleDir(node.fullPath)}
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            className="w-full flex items-center gap-1.5 py-1 pr-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 rounded transition-colors"
          >
            {collapsed ? (
              <ChevronRight size={12} className="text-gray-400 shrink-0" />
            ) : (
              <ChevronDown size={12} className="text-gray-400 shrink-0" />
            )}
            {collapsed ? (
              <Folder size={13} className="text-amber-500 shrink-0" />
            ) : (
              <FolderOpen size={13} className="text-amber-500 shrink-0" />
            )}
            <span className="font-medium truncate">{node.name}</span>
            <span className="text-[11px] text-gray-400 shrink-0">{node.fileCount} 个文件</span>
          </button>
          {!collapsed && node.children.map((child) => renderTreeNode(child, depth + 1))}
        </div>
      );
    }

    return (
      <button
        key={`file:${node.fullPath}`}
        type="button"
        onClick={() =>
          setDiffTarget({
            kind: "commit",
            commitHash: node.commitHash,
            shortHash: node.shortHash,
            file: node.fullPath,
          })
        }
        style={{ paddingLeft: `${depth * 14 + 22}px` }}
        className="group w-full flex items-center gap-1.5 py-1 pr-2 text-left text-xs hover:bg-blue-50/70 dark:hover:bg-blue-900/25 rounded transition-colors"
        title={`点击查看 ${node.fullPath} 的 Diff`}
      >
        <FileCode2 size={13} className="text-blue-500 shrink-0" />
        <span className="flex-1 min-w-0 truncate text-gray-800 dark:text-gray-200 font-mono">
          {node.name}
        </span>
        <Eye
          size={12}
          className="text-blue-500 opacity-0 group-hover:opacity-100 shrink-0 transition-opacity"
        />
        {node.insertions > 0 && (
          <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 shrink-0">
            +{node.insertions}
          </span>
        )}
        {node.deletions > 0 && (
          <span className="text-[11px] font-mono text-red-500 dark:text-red-400 shrink-0">
            -{node.deletions}
          </span>
        )}
      </button>
    );
  }

  return (
    <div className="modal-overlay animate-fade-in" onClick={onClose}>
      <div
        className="modal-content animate-scale-in max-w-4xl w-[90vw]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2.5 min-w-0">
            <CloudUpload size={19} className="text-blue-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="modal-title text-base font-semibold truncate">
                将提交推送到 {projectName}
              </h3>
              <p className="modal-subtitle text-xs">
                核对待推送的提交和变更文件，点击右侧任意文件可直接查看 Diff
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="modal-close-btn">
            <X size={16} />
          </button>
        </div>

        {/* 未提交改动提醒条（仿 IDEA 顶部提示条） */}
        {uncommittedCount > 0 && (
          <div className="px-4 py-2 text-xs bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border-b border-amber-200 dark:border-amber-800/60 flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0" />
            <span>
              当前工作区还有 <b>{uncommittedCount}</b> 个未提交的文件改动，它们不会被包含在本次推送中（如需一起推送请先提交）。
            </span>
          </div>
        )}

        {/* 左右分栏：左提交列表 + 右目录树（仿 IDEA Push 对话框） */}
        <div className="grid grid-cols-1 md:grid-cols-12 h-[420px] divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-gray-700 overflow-hidden">
          {/* 左栏：分支目标 + 待推送提交 */}
          <div className="md:col-span-5 flex flex-col min-h-0 bg-white dark:bg-gray-900">
            <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/50 flex items-center gap-1.5 text-xs">
              <GitBranch size={13} className="text-blue-500 shrink-0" />
              <span className="font-mono font-semibold text-gray-800 dark:text-gray-100 truncate">
                {gitStatus.branch}
              </span>
              <span className="text-gray-400">→</span>
              <select
                value={selectedRemote}
                onChange={(e) => setSelectedRemote(e.target.value)}
                className="px-1.5 py-0.5 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-blue-600 dark:text-blue-400 font-mono text-xs"
              >
                {remotes.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
              <span className="text-gray-400">:</span>
              <span className="font-mono text-gray-600 dark:text-gray-300 truncate">
                {gitStatus.branch}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5 silent-scroll">
              {loading ? (
                <div className="flex items-center justify-center h-full text-xs text-gray-400 gap-2">
                  <Loader2 size={15} className="animate-spin text-blue-500" />
                  检查待推送提交...
                </div>
              ) : commits.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center px-4 text-xs text-gray-400">
                  <CloudUpload size={28} className="mb-2 opacity-40" />
                  <p className="text-gray-600 dark:text-gray-300 font-medium">没有待推送的新提交</p>
                  <p className="mt-1">本地分支与 {selectedRemote}/{gitStatus.branch} 已同步</p>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedCommitHash("ALL")}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors ${
                      selectedCommitHash === "ALL"
                        ? "bg-blue-50 dark:bg-blue-900/35 text-blue-700 dark:text-blue-300 font-semibold"
                        : "text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                    }`}
                  >
                    <span className="truncate">
                      {isNewBranchPush
                        ? `新分支首次推送（最近 ${commits.length} 条提交）`
                        : `全部待推送提交（共 ${commits.length} 条）`}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 dark:bg-gray-800 text-gray-500 font-mono">
                      汇总
                    </span>
                  </button>

                  {commits.map((c) => {
                    const active = selectedCommitHash === c.hash;
                    return (
                      <button
                        key={c.hash}
                        type="button"
                        onClick={() => setSelectedCommitHash(c.hash)}
                        className={`w-full flex items-start gap-2 pl-4 pr-2.5 py-1.5 rounded-lg text-left transition-colors ${
                          active
                            ? "bg-blue-50 dark:bg-blue-900/35 text-blue-700 dark:text-blue-300"
                            : "text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/70"
                        }`}
                      >
                        <GitCommit size={13} className="mt-0.5 shrink-0 text-gray-400" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium truncate">{c.message}</div>
                          <div className="text-[10px] text-gray-400 flex items-center gap-2 mt-0.5">
                            <span className="font-mono">{c.shortHash}</span>
                            <span>{c.author}</span>
                            <span>{formatRelativeTime(c.date)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          {/* 右栏：涉及文件目录树 */}
          <div className="md:col-span-7 flex flex-col min-h-0 bg-gray-50/40 dark:bg-gray-950/40">
            <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between text-xs">
              <span className="font-medium text-gray-700 dark:text-gray-200">
                {projectName} · {fileTree.fileCount} 个变更文件
              </span>
              <span className="text-[11px] text-gray-400">点击文件名查看 Diff</span>
            </div>

            <div className="flex-1 overflow-y-auto p-2 silent-scroll">
              {filesLoading ? (
                <div className="flex items-center justify-center h-full text-xs text-gray-400 gap-2">
                  <Loader2 size={15} className="animate-spin text-blue-500" />
                  读取变更文件树...
                </div>
              ) : fileTree.children.length === 0 ? (
                <div className="flex items-center justify-center h-full text-xs text-gray-400">
                  暂无变更文件
                </div>
              ) : (
                fileTree.children.map((node) => renderTreeNode(node, 0))
              )}
            </div>
          </div>
        </div>

        <div className="modal-footer justify-between flex-wrap gap-2">
          <div className="flex items-center gap-4 text-xs">
            <Tip label="同时推送本地标签 (--follow-tags)" hint="把关联到这些提交的附注标签一起推到远程">
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-gray-600 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={pushTags}
                  onChange={(e) => setPushTags(e.target.checked)}
                  className="rounded text-blue-600"
                />
                <span>推送标签</span>
              </label>
            </Tip>
            <Tip
              label="安全强制推送 (--force-with-lease)"
              hint="回滚/变基后覆盖远程分支时使用；若远程有他人新提交会自动拦截保护"
            >
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-600 dark:text-amber-400">
                <input
                  type="checkbox"
                  checked={forcePush}
                  onChange={(e) => setForcePush(e.target.checked)}
                  className="rounded text-amber-600"
                />
                <span>强制推送 (with-lease)</span>
              </label>
            </Tip>
          </div>

          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="modal-btn modal-btn-secondary">
              取消
            </button>
            <button
              type="button"
              onClick={handlePush}
              disabled={pushing || loading || !selectedRemote}
              className={`modal-btn ${forcePush ? "bg-amber-600 hover:bg-amber-700 text-white" : "modal-btn-primary"}`}
            >
              {pushing ? (
                <>
                  <Loader2 size={14} className="animate-spin mr-1.5" />
                  推送中...
                </>
              ) : (
                <>
                  <CloudUpload size={14} className="mr-1.5" />
                  {forcePush
                    ? "强制推送"
                    : commits.length > 0
                      ? `推送 (${commits.length})`
                      : "仍然推送"}
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {diffTarget && (
        <GitDiffModal
          projectPath={projectPath}
          target={diffTarget}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </div>
  );
}
