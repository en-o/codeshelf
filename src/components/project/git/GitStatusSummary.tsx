import { ArrowDownToLine, ArrowUpFromLine, GitBranch, Layers3, Server } from "lucide-react";
import { Tip } from "@/components/ui";
import type { GitStatus } from "@/types";

interface GitStatusSummaryProps {
  gitStatus: GitStatus | null;
  currentRemote: string | null;
  activeView: "history" | "ahead" | "behind";
  onShowHistory: () => void;
  onShowAhead: () => void;
  onShowBehind: () => void;
  onOpenCommit?: () => void;
  onOpenRemote?: () => void;
}

export function GitStatusSummary({
  gitStatus,
  currentRemote,
  activeView,
  onShowHistory,
  onShowAhead,
  onShowBehind,
  onOpenCommit,
  onOpenRemote,
}: GitStatusSummaryProps) {
  const staged = gitStatus?.staged.length || 0;
  const unstaged = gitStatus?.unstaged.length || 0;
  const untracked = gitStatus?.untracked.length || 0;
  const conflicted = gitStatus?.conflicted.length || 0;
  const changes = staged + unstaged + untracked + conflicted;

  return (
    <div className="git-summary-strip">
      <Tip label="查看全部提交历史" hint="切回当前分支的完整最近提交列表">
        <button
          className={`git-summary-item ${activeView === "history" ? "git-summary-active" : ""}`}
          onClick={onShowHistory}
        >
          <GitBranch size={15} />
          <div>
            <span className="git-summary-label">当前分支</span>
            <strong>{gitStatus?.branch || "unknown"}</strong>
          </div>
        </button>
      </Tip>

      <Tip
        label="工作区变更"
        hint={
          changes > 0
            ? `已暂存 ${staged} · 未暂存 ${unstaged} · 新文件 ${untracked}${conflicted > 0 ? ` · 冲突 ${conflicted}` : ""}（点击打开提交窗口）`
            : "工作区干净，没有未提交修改"
        }
      >
        <button
          type="button"
          onClick={onOpenCommit}
          className={`git-summary-item ${changes > 0 ? "git-summary-warn" : "git-summary-ok"}`}
        >
          <Layers3 size={15} />
          <div>
            <span className="git-summary-label">工作区</span>
            <strong>{conflicted > 0 ? `${conflicted} 个冲突` : changes > 0 ? `${changes} 个变更` : "干净"}</strong>
          </div>
        </button>
      </Tip>

      <Tip label="待推送提交 (ahead)" hint="查看本地已提交但尚未推送到远程的记录">
        <button
          className={`git-summary-item ${(gitStatus?.ahead || 0) > 0 ? "git-summary-info" : ""} ${activeView === "ahead" ? "git-summary-active" : ""}`}
          onClick={onShowAhead}
        >
          <ArrowUpFromLine size={15} />
          <div>
            <span className="git-summary-label">待推送</span>
            <strong>{gitStatus?.ahead || 0}</strong>
          </div>
        </button>
      </Tip>

      <Tip label="待拉取提交 (behind)" hint="查看远程已有但本地尚未拉取的记录">
        <button
          className={`git-summary-item ${(gitStatus?.behind || 0) > 0 ? "git-summary-warn" : ""} ${activeView === "behind" ? "git-summary-active" : ""}`}
          onClick={onShowBehind}
        >
          <ArrowDownToLine size={15} />
          <div>
            <span className="git-summary-label">待拉取</span>
            <strong>{gitStatus?.behind || 0}</strong>
          </div>
        </button>
      </Tip>

      <Tip
        label="当前远程仓库"
        hint={currentRemote ? `默认推拉目标：${currentRemote}（点击同步到其他远程）` : "尚未配置远程仓库（点击添加）"}
      >
        <button type="button" onClick={onOpenRemote} className="git-summary-item">
          <Server size={15} />
          <div>
            <span className="git-summary-label">当前远程</span>
            <strong>{currentRemote || "无"}</strong>
          </div>
        </button>
      </Tip>
    </div>
  );
}
