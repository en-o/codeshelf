import { useState, useEffect } from "react";
import { X, GitBranch, GitMerge, Plus, Check, RefreshCw, AlertCircle, Trash2 } from "lucide-react";
import { showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import type { BranchInfo } from "@/types";
import { getBranches, checkoutBranch, createBranch, deleteBranch, mergeBranch, gitFetch } from "@/services/git";

interface BranchSwitchModalProps {
  projectPath: string;
  currentBranch: string;
  initialCreateMode?: boolean;
  onClose: () => void;
  onBranchChange: () => void;
}

export function BranchSwitchModal({
  projectPath,
  currentBranch,
  initialCreateMode = false,
  onClose,
  onBranchChange,
}: BranchSwitchModalProps) {
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(initialCreateMode);
  const [newBranchName, setNewBranchName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    loadBranches();
  }, [projectPath]);

  async function loadBranches() {
    try {
      setLoading(true);
      setError(null);
      const branchList = await getBranches(projectPath);
      setBranches(branchList);
    } catch (err) {
      setError("Failed to load branches: " + err);
    } finally {
      setLoading(false);
    }
  }

  async function handleFetch() {
    try {
      setLoading(true);
      setError(null);
      await gitFetch(projectPath);
      await loadBranches();
      showToast("success", "获取成功", "已获取远程分支信息");
    } catch (err) {
      setError("Failed to fetch: " + err);
      showToast("error", "获取失败", String(err));
      setLoading(false);
    }
  }

  async function handleCheckout(branch: string) {
    if (branch === currentBranch) return;

    try {
      setSwitching(true);
      setError(null);
      await checkoutBranch(projectPath, branch);
      showToast("success", "切换成功", `已切换到分支 ${branch}`);
      onBranchChange();
      onClose();
    } catch (err) {
      setError("Failed to switch branch: " + err);
      showToast("error", "切换失败", String(err));
    } finally {
      setSwitching(false);
    }
  }

  async function handleCreateBranch() {
    if (!newBranchName.trim()) return;

    try {
      setSwitching(true);
      setError(null);
      await createBranch(projectPath, newBranchName.trim(), true);
      showToast("success", "创建成功", `已创建并切换到分支 ${newBranchName.trim()}`);
      onBranchChange();
      onClose();
    } catch (err) {
      setError("Failed to create branch: " + err);
      showToast("error", "创建失败", errMsg(err));
    } finally {
      setSwitching(false);
    }
  }

  async function handleMergeBranch(branchName: string, e: React.MouseEvent) {
    e.stopPropagation();
    if (branchName === currentBranch || switching) return;

    const ok = await confirmDialog({
      title: `合并分支「${branchName}」到「${currentBranch}」？`,
      description: `将执行 git merge --no-edit ${branchName}。若存在代码冲突，合并后会停留在冲突状态，可在侧边栏「冲突文件」中逐一解决。`,
      variant: "warning",
      confirmLabel: "合并",
    });
    if (!ok) return;

    try {
      setSwitching(true);
      setError(null);
      await mergeBranch(projectPath, branchName);
      showToast("success", "合并成功", `已将 ${branchName} 合并到 ${currentBranch}`);
      onBranchChange();
      onClose();
    } catch (err) {
      const msg = errMsg(err);
      setError("合并失败: " + msg);
      showToast("error", "合并失败", msg);
      // 发生冲突时也刷新父面板，让冲突文件列表立刻更新
      onBranchChange();
    } finally {
      setSwitching(false);
    }
  }

  async function handleDeleteBranch(branchName: string, e: React.MouseEvent) {
    e.stopPropagation();
    if (branchName === currentBranch || switching) return;

    const ok = await confirmDialog({
      title: `删除本地分支「${branchName}」？`,
      description: `将执行安全删除（git branch -d ${branchName}）；若该分支仍有未合并提交，Git 会先拦截保护。`,
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;

    try {
      setSwitching(true);
      setError(null);
      await deleteBranch(projectPath, branchName, false);
      showToast("success", "分支已删除", branchName);
      await loadBranches();
      onBranchChange();
    } catch (err) {
      const msg = errMsg(err);
      if (msg.includes("not fully merged") || msg.includes("-D")) {
        const forceOk = await confirmDialog({
          title: `分支「${branchName}」尚未完全合并，是否强制删除？`,
          description: `Git 提示：${msg}\n\n强制删除（git branch -D）可能会丢失该分支上未合并的提交，确定继续吗？`,
          variant: "danger",
          confirmLabel: "强制删除",
        });
        if (forceOk) {
          try {
            await deleteBranch(projectPath, branchName, true);
            showToast("success", "分支已强制删除", branchName);
            await loadBranches();
            onBranchChange();
            return;
          } catch (forceErr) {
            const forceMsg = errMsg(forceErr);
            setError("强制删除失败: " + forceMsg);
            showToast("error", "强制删除失败", forceMsg);
            return;
          }
        }
      } else {
        setError("删除分支失败: " + msg);
        showToast("error", "删除分支失败", msg);
      }
    } finally {
      setSwitching(false);
    }
  }

  // Filter branches
  const localBranches = branches.filter(b => !b.isRemote);
  const remoteBranches = branches.filter(b => b.isRemote);

  const filteredLocalBranches = localBranches.filter(b =>
    b.name.toLowerCase().includes(searchQuery.toLowerCase())
  );
  const filteredRemoteBranches = remoteBranches.filter(b =>
    b.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="modal-overlay animate-fade-in" onClick={onClose}>
      <div
        className="modal-content animate-scale-in max-w-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header">
          <div className="flex items-center gap-sm">
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
              <GitBranch className="w-5 h-5 text-blue-600" />
            </div>
            <div>
              <h3 className="modal-title">切换分支</h3>
              <p className="modal-subtitle">当前: {currentBranch}</p>
            </div>
          </div>
          <button onClick={onClose} className="modal-close-btn">
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="modal-body">
          {/* Error Message */}
          {error && (
            <div className="flex items-center gap-2 p-3 mb-4 bg-red-50 text-red-600 rounded-lg text-sm">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}

          {/* Actions Bar */}
          <div className="flex items-center gap-2 mb-4">
            <div className="relative flex-1">
              <input
                type="text"
                placeholder="搜索分支..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full px-3 py-2 pr-8 text-sm border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  title="清空搜索"
                >
                  <X size={14} />
                </button>
              )}
            </div>
            <Tip label="拉取远程分支列表 (git fetch)" hint="同步最新远程分支，不改动当前工作区">
              <button
                onClick={handleFetch}
                disabled={loading}
                className="p-2 text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30 rounded-lg transition-colors"
              >
                <RefreshCw size={18} className={loading ? "animate-spin" : ""} />
              </button>
            </Tip>
            <Tip label="新建本地分支" hint={`基于当前分支 (${currentBranch}) 创建并切换`}>
              <button
                onClick={() => setShowCreateForm(!showCreateForm)}
                className={`p-2 rounded-lg transition-colors ${
                  showCreateForm
                    ? "text-green-600 bg-green-50 dark:bg-green-900/30"
                    : "text-gray-500 hover:text-green-600 hover:bg-green-50 dark:hover:bg-green-900/30"
                }`}
              >
                <Plus size={18} />
              </button>
            </Tip>
          </div>

          {/* Create Branch Form */}
          {showCreateForm && (
            <div className="mb-4 p-3 bg-green-50 rounded-lg border border-green-200">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                新分支名称
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  placeholder="feature/my-new-feature"
                  autoFocus={showCreateForm}
                  className="flex-1 px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      handleCreateBranch();
                    }
                  }}
                />
                <button
                  onClick={handleCreateBranch}
                  disabled={!newBranchName.trim() || switching}
                  className="px-4 py-2 bg-green-500 text-white text-sm font-medium rounded-lg hover:bg-green-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  创建
                </button>
              </div>
              <p className="mt-2 text-xs text-gray-500">
                将基于当前分支 ({currentBranch}) 创建并切换到新分支
              </p>
            </div>
          )}

          {/* Branch List */}
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="animate-spin rounded-full h-6 w-6 border-2 border-blue-500 border-t-transparent" />
            </div>
          ) : (
            <div className="space-y-4 max-h-80 overflow-y-auto">
              {/* Local Branches */}
              {filteredLocalBranches.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                    本地分支 ({filteredLocalBranches.length})
                  </h4>
                  <div className="space-y-1">
                    {filteredLocalBranches.map((branch) => {
                      const isCur = branch.name === currentBranch;
                      return (
                        <div
                          key={branch.name}
                          onClick={() => !switching && !isCur && handleCheckout(branch.name)}
                          className={`group w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-all ${
                            isCur
                              ? "bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 cursor-default"
                              : "hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 cursor-pointer"
                          }`}
                        >
                          <GitBranch
                            size={16}
                            className={isCur ? "text-blue-500 shrink-0" : "text-gray-400 shrink-0"}
                          />
                          <span className="flex-1 font-medium text-sm truncate">
                            {branch.name}
                          </span>
                          {branch.upstream && (
                            <span className="text-xs text-gray-400 truncate max-w-[110px]">
                              {branch.upstream}
                            </span>
                          )}
                          {isCur ? (
                            <Tip label="当前所在分支">
                              <span className="inline-flex">
                                <Check size={16} className="text-blue-500 shrink-0" />
                              </span>
                            </Tip>
                          ) : (
                            <div className="flex items-center gap-1 shrink-0">
                              <Tip
                                label={`合并「${branch.name}」到当前分支`}
                                hint={`执行 git merge ${branch.name} → ${currentBranch}`}
                              >
                                <button
                                  type="button"
                                  disabled={switching}
                                  onClick={(e) => handleMergeBranch(branch.name, e)}
                                  className="p-1 rounded text-gray-500 dark:text-gray-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/30 transition-colors"
                                >
                                  <GitMerge size={14} />
                                </button>
                              </Tip>
                              <Tip
                                label={`删除本地分支「${branch.name}」`}
                                hint="优先安全删除 (-d)；未合并时会二次确认是否强制删除"
                              >
                                <button
                                  type="button"
                                  disabled={switching}
                                  onClick={(e) => handleDeleteBranch(branch.name, e)}
                                  className="p-1 rounded text-gray-500 dark:text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </Tip>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Remote Branches */}
              {filteredRemoteBranches.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                    远程分支 ({filteredRemoteBranches.length})
                  </h4>
                  <div className="space-y-1">
                    {filteredRemoteBranches.map((branch) => {
                      return (
                        <div
                          key={branch.name}
                          onClick={() => !switching && handleCheckout(branch.name)}
                          className="group w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 transition-all cursor-pointer"
                        >
                          <GitBranch size={16} className="text-gray-400 shrink-0" />
                          <span className="flex-1 font-medium text-sm truncate">
                            {branch.name}
                          </span>
                          <Tip
                            label={`合并远程分支「${branch.name}」到当前分支`}
                            hint={`执行 git merge ${branch.name} → ${currentBranch}`}
                          >
                            <button
                              type="button"
                              disabled={switching}
                              onClick={(e) => handleMergeBranch(branch.name, e)}
                              className="p-1 rounded text-gray-500 dark:text-gray-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/30 transition-colors shrink-0"
                            >
                              <GitMerge size={14} />
                            </button>
                          </Tip>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Empty State */}
              {filteredLocalBranches.length === 0 && filteredRemoteBranches.length === 0 && (
                <div className="text-center py-8 text-gray-400">
                  <GitBranch size={32} className="mx-auto mb-2 opacity-50" />
                  <p className="text-sm">没有找到匹配的分支</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="modal-footer">
          <button onClick={onClose} className="modal-btn modal-btn-secondary">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
