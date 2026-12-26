// 项目详情面板里所有 git 操作 handler 的集合。
//
// 抽出来后 ProjectDetailPanel 只关心装配，不需要再写 19 个 handle* 函数。
// pulling/pushing 是异步状态，需要在 UI 上显示按钮 loading 态，所以一起留在 hook 里。

import { useState } from "react";
import { showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import { useProjectsStore } from "@/stores/projectsStore";
import { invalidateProjectGitCache } from "@/services/git/gitStatusCache";
import {
  gitPull,
  gitPush,
  gitAdd,
  gitUnstage,
  gitDiscardFiles,
  gitFetch,
  gitStashPush,
  gitStashPop,
  gitStashApply,
  gitStashDrop,
  gitRevertCommit,
  gitCherryPick,
  getConflictFileContent,
  gitCheckoutConflictVersion,
  gitMarkResolved,
  removeRemote,
  type ConflictFileContent,
} from "@/services/git";
import type { CommitInfo, GitStatus } from "@/types";

interface Params {
  projectPath: string;
  gitStatus: GitStatus | null;
  currentRemote: string | null;
  refresh: () => Promise<void>;
  setConflictPreview: (content: ConflictFileContent | null) => void;
}

export function useProjectGitActions({
  projectPath,
  gitStatus,
  currentRemote,
  refresh,
  setConflictPreview,
}: Params) {
  const markProjectDirty = useProjectsStore((s) => s.markProjectDirty);
  const [pulling, setPulling] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [fetching, setFetching] = useState(false);

  async function refreshAndMark() {
    invalidateProjectGitCache(projectPath);
    await refresh();
    markProjectDirty(projectPath);
  }

  async function handlePull() {
    if (!gitStatus || !currentRemote || pulling) return;
    try {
      setPulling(true);
      await gitPull(projectPath, currentRemote, gitStatus.branch);
      await refreshAndMark();
      showToast("success", "拉取成功", `已从 ${currentRemote}/${gitStatus.branch} 拉取最新代码`);
    } catch (error) {
      console.error("Failed to pull:", error);
      showToast("error", "拉取失败", errMsg(error));
    } finally {
      setPulling(false);
    }
  }

  async function handlePush() {
    if (!gitStatus || !currentRemote || pushing) return;
    try {
      setPushing(true);
      await gitPush(projectPath, currentRemote, gitStatus.branch);
      await refreshAndMark();
      showToast("success", "推送成功", `已推送到 ${currentRemote}/${gitStatus.branch}`);
    } catch (error) {
      console.error("Failed to push:", error);
      showToast("error", "推送失败", errMsg(error));
    } finally {
      setPushing(false);
    }
  }

  async function handleStageFiles(files: string[]) {
    const label = files.length === 1 ? files[0] : `${files.length} 个文件`;
    try {
      await gitAdd(projectPath, files);
      await refreshAndMark();
      showToast("success", "已暂存", label);
    } catch (error) {
      console.error("Failed to stage files:", error);
      showToast("error", "暂存失败", errMsg(error));
    }
  }

  async function handleUnstageFiles(files: string[]) {
    const label = files.length === 1 ? files[0] : `${files.length} 个文件`;
    try {
      await gitUnstage(projectPath, files);
      await refreshAndMark();
      showToast("success", "已取消暂存", label);
    } catch (error) {
      console.error("Failed to unstage files:", error);
      showToast("error", "取消暂存失败", errMsg(error));
    }
  }

  async function handleDiscardFiles(files: string[], includeUntracked: boolean) {
    const label = files.length === 1 ? files[0] : `${files.length} 个文件`;
    const ok = await confirmDialog({
      title: "确认执行 git restore / git clean 吗？",
      description: `目标：${label}\n\n这会丢弃本地未提交改动。已跟踪文件会恢复到 Git 记录中的版本；未跟踪文件会被删除。这个操作通常无法撤销。`,
      variant: "danger",
      confirmLabel: "丢弃变更",
    });
    if (!ok) return;
    try {
      await gitDiscardFiles(projectPath, files, includeUntracked);
      await refreshAndMark();
      showToast("success", "已丢弃变更", label);
    } catch (error) {
      console.error("Failed to discard files:", error);
      showToast("error", "丢弃失败", errMsg(error));
    }
  }

  async function handleFetchRemote() {
    if (fetching) return;
    try {
      setFetching(true);
      await gitFetch(projectPath, currentRemote || undefined);
      await refreshAndMark();
      showToast("success", "git fetch 完成", currentRemote ? `已 fetch ${currentRemote}` : "已 fetch 所有远程仓库");
    } catch (error) {
      console.error("Failed to fetch remote:", error);
      showToast("error", "git fetch 失败", errMsg(error));
    } finally {
      setFetching(false);
    }
  }

  async function handleCopyCommitMessage(message: string) {
    await navigator.clipboard.writeText(message);
    showToast("success", "已复制", "提交说明已复制到剪贴板");
  }

  async function handleRevertCommit(commit: CommitInfo) {
    const ok = await confirmDialog({
      title: "确认执行 git revert 吗？",
      description: `提交：${commit.shortHash} ${commit.message}\n\ngit revert 会新增一个反向提交，用来撤销这个提交造成的改动。它不会删除历史；如果有冲突，需要手动解决。`,
      variant: "warning",
    });
    if (!ok) return;
    try {
      await gitRevertCommit(projectPath, commit.hash);
      await refreshAndMark();
      showToast("success", "git revert 完成", commit.shortHash);
    } catch (error) {
      showToast("error", "git revert 失败", errMsg(error));
    }
  }

  async function handleCherryPickCommit(commit: CommitInfo) {
    const ok = await confirmDialog({
      title: "确认执行 git cherry-pick 吗？",
      description: `提交：${commit.shortHash} ${commit.message}\n\ngit cherry-pick 会把这个提交的改动复制到当前分支，并生成一个新提交。如果有冲突，需要手动解决。`,
    });
    if (!ok) return;
    try {
      await gitCherryPick(projectPath, commit.hash);
      await refreshAndMark();
      showToast("success", "git cherry-pick 完成", commit.shortHash);
    } catch (error) {
      showToast("error", "git cherry-pick 失败", errMsg(error));
    }
  }

  async function handlePreviewConflict(file: string) {
    try {
      const content = await getConflictFileContent(projectPath, file);
      setConflictPreview(content);
    } catch (error) {
      showToast("error", "读取冲突失败", errMsg(error));
    }
  }

  async function handleUseConflictVersion(file: string, version: "ours" | "theirs") {
    const label = version === "ours" ? "当前分支版本" : "传入分支版本";
    const ok = await confirmDialog({
      title: `确认执行 git checkout --${version} 吗？`,
      description: `文件：${file}\n采用：${label}\n\n这个文件会直接使用${label}，另一边的改动会被丢弃。随后会执行 git add，把该文件标记为冲突已解决。`,
      variant: "warning",
    });
    if (!ok) return;
    try {
      await gitCheckoutConflictVersion(projectPath, file, version);
      setConflictPreview(null);
      await refreshAndMark();
      showToast("success", "冲突已处理", `已采用${label}`);
    } catch (error) {
      showToast("error", "处理冲突失败", errMsg(error));
    }
  }

  async function handleMarkResolved(file: string) {
    const ok = await confirmDialog({
      title: "确认执行 git add 标记冲突已解决吗？",
      description: `文件：${file}\n\n只有当你已经手动编辑好冲突内容后才点这个。Git 会把当前文件内容加入暂存区，表示冲突已处理。`,
    });
    if (!ok) return;
    try {
      await gitMarkResolved(projectPath, file);
      setConflictPreview(null);
      await refreshAndMark();
      showToast("success", "已标记解决", file);
    } catch (error) {
      showToast("error", "标记解决失败", errMsg(error));
    }
  }

  async function handleRemoveRemote(remoteName: string) {
    const ok = await confirmDialog({
      title: "删除远程仓库",
      description: `确定要删除远程仓库 "${remoteName}" 吗？`,
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;
    try {
      await removeRemote(projectPath, remoteName);
      await refresh();
      showToast("success", "删除成功", `远程仓库 ${remoteName} 已删除`);
    } catch (error) {
      console.error("Failed to remove remote:", error);
      showToast("error", "删除失败", errMsg(error));
    }
  }

  async function handleStashPush(message?: string) {
    try {
      await gitStashPush(projectPath, message);
      await refreshAndMark();
      showToast("success", "已存入暂存栈", message?.trim() || "CodeShelf stash");
    } catch (error) {
      console.error("Failed to stash push:", error);
      showToast("error", "暂存失败", errMsg(error));
    }
  }

  async function handleStashPop(stashRef: string) {
    try {
      await gitStashPop(projectPath, stashRef);
      await refreshAndMark();
      showToast("success", "已弹出并应用暂存", stashRef);
    } catch (error) {
      console.error("Failed to stash pop:", error);
      showToast("error", "弹出暂存失败", errMsg(error));
    }
  }

  async function handleStashApply(stashRef: string) {
    try {
      await gitStashApply(projectPath, stashRef);
      await refreshAndMark();
      showToast("success", "已应用暂存（保留记录）", stashRef);
    } catch (error) {
      console.error("Failed to stash apply:", error);
      showToast("error", "应用暂存失败", errMsg(error));
    }
  }

  async function handleStashDrop(stashRef: string, message: string) {
    const ok = await confirmDialog({
      title: `删除暂存记录 ${stashRef}？`,
      description: `${message}\n\n删除后不可恢复，确定丢弃这条暂存记录吗？`,
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;
    try {
      await gitStashDrop(projectPath, stashRef);
      await refreshAndMark();
      showToast("success", "已删除暂存记录", stashRef);
    } catch (error) {
      console.error("Failed to stash drop:", error);
      showToast("error", "删除暂存失败", errMsg(error));
    }
  }

  return {
    pulling,
    pushing,
    handlePull,
    handlePush,
    handleStageFiles,
    handleUnstageFiles,
    handleDiscardFiles,
    handleFetchRemote,
    handleStashPush,
    handleStashPop,
    handleStashApply,
    handleStashDrop,
    handleCopyCommitMessage,
    handleRevertCommit,
    handleCherryPickCommit,
    handlePreviewConflict,
    handleUseConflictVersion,
    handleMarkResolved,
    handleRemoveRemote,
  };
}
