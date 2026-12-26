import { memo, useState, useEffect } from "react";
import { Plus, Copy, FolderOpen, Terminal, Trash2 } from "lucide-react";
import type { Project, GitStatus } from "@/types";
import { getCachedProjectGitSummary, subscribeGitCacheInvalidation } from "@/services/git/gitStatusCache";
import { openInTerminal, openInExplorer, openInEditor, toggleFavorite, removeProject, deleteProjectDirectory, updateProject } from "@/services/db";
import { DeleteConfirmDialog } from "./DeleteConfirmDialog";
import { LabelSelector } from "./LabelSelector";
import { EditorContextMenu } from "./EditorContextMenu";
import { TerminalContextMenu } from "./TerminalContextMenu";
import { useEditorsStore } from "@/stores/editorsStore";
import { getEditorForProject, getEditorConfigForProject, getEditorIcon } from "@/utils/editor";
import { showToast, Tip } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";

interface ProjectCardProps {
  project: Project;
  onUpdate?: (project: Project) => void;
  onShowDetail?: (project: Project) => void;
  onDelete?: (projectId: string) => void;
  onLabelClick?: (label: string) => void;
}

export const ProjectCard = memo(function ProjectCard({ project, onUpdate, onShowDetail, onDelete, onLabelClick }: Omit<ProjectCardProps, "viewMode">) {
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  /**
   * Git 状态必须是四态，不能只有「有修改 / 无修改」。
   *
   * 原来 `gitStatus?.isClean === false ? "有修改" : "无修改"` 把三种完全不同的情况
   * 都显示成「无修改」：正在加载、读取失败（git 不存在 / 目录不可访问 / 不是仓库）、
   * 以及真的干净。用户据此判断"这个项目没改动"，而实际上可能根本没读到。
   */
  const [gitState, setGitState] = useState<"loading" | "error" | "ok">("loading");
  const [remoteType, setRemoteType] = useState<"github" | "gitee" | "gitlab" | "other" | "none">("none");
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showLabelModal, setShowLabelModal] = useState(false);
  const [showEditorMenu, setShowEditorMenu] = useState<{ x: number; y: number } | null>(null);
  const [showTerminalMenu, setShowTerminalMenu] = useState<{ x: number; y: number } | null>(null);
  const [editingLabels, setEditingLabels] = useState<string[]>([]);
  const [copiedPath, setCopiedPath] = useState(false);
  const terminalConfig = useEditorsStore((s) => s.terminalConfig);
  const editors = useEditorsStore((s) => s.editors);

  const storeProject = project;

  const [refreshTick, setRefreshTick] = useState(0);

  // 当详情页完成提交/推送/拉取或书架点击刷新时，自动重拉当前卡片的 Git 状态
  useEffect(() => {
    return subscribeGitCacheInvalidation((changedPath) => {
      if (!changedPath || changedPath === project.path) {
        setRefreshTick((t) => t + 1);
      }
    });
  }, [project.path]);

  useEffect(() => {
    let cancelled = false;
    setGitState("loading");
    getCachedProjectGitSummary(project.path, { force: refreshTick > 0 })
      .then(({ status, remotes }) => {
        if (cancelled) return;
        setGitStatus(status);
        if (remotes.length > 0) {
          const url = remotes[0].url.toLowerCase();
          if (url.includes("github.com")) {
            setRemoteType("github");
          } else if (url.includes("gitee.com")) {
            setRemoteType("gitee");
          } else if (url.includes("gitlab")) {
            setRemoteType("gitlab");
          } else {
            setRemoteType("other");
          }
        } else {
          setRemoteType("none");
        }
        setGitState("ok");
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to load git info:", error);
        setGitStatus(null);
        setGitState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [project.path, refreshTick]);

  async function handleToggleFavorite(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      const updated = await toggleFavorite(project.id);
      onUpdate?.(updated);
    } catch (error) {
      console.error("Failed to toggle favorite:", error);
    }
  }

  async function handleOpenTerminal(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      const termType = terminalConfig.type === "default" ? undefined : terminalConfig.type;
      const termPath = terminalConfig.paths?.[terminalConfig.type as keyof typeof terminalConfig.paths];
      await openInTerminal(project.path, termType, terminalConfig.customPath, termPath);
    } catch (error) {
      console.error("Failed to open terminal:", error);
      showToast("error", "打开终端失败", errMsg(error));
    }
  }

  async function handleOpenExplorer(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await openInExplorer(project.path);
    } catch (error) {
      console.error("Failed to open explorer:", error);
      showToast("error", "打开文件夹失败", errMsg(error));
    }
  }

  async function handleOpenEditor(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      const editorPath = getEditorForProject(storeProject, editors);
      await openInEditor(project.path, editorPath);
    } catch (error) {
      console.error("Failed to open editor:", error);
      showToast("error", "打开编辑器失败", errMsg(error));
    }
  }

  function handleEditorContextMenu(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setShowEditorMenu({ x: e.clientX, y: e.clientY });
  }

  function handleTerminalContextMenu(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setShowTerminalMenu({ x: e.clientX, y: e.clientY });
  }

  async function handleCopyPath(e: React.MouseEvent) {
    e.stopPropagation();
    await navigator.clipboard.writeText(project.path);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1500);
  }

  async function handleDelete(deleteDirectory: boolean) {
    try {
      if (deleteDirectory) {
        await deleteProjectDirectory(project.id);
      } else {
        await removeProject(project.id);
      }
      onDelete?.(project.id);
      setShowDeleteDialog(false);
    } catch (error) {
      console.error("Failed to delete project:", error);
      showToast("error", "删除失败", errMsg(error));
    }
  }

  async function handleSaveLabels() {
    try {
      const updated = await updateProject({ id: project.id, labels: editingLabels });
      onUpdate?.(updated);
      setShowLabelModal(false);
    } catch (error) {
      console.error("Failed to update labels:", error);
      showToast("error", "更新标签失败", errMsg(error));
    }
  }

  function handleOpenLabelModal(e: React.MouseEvent) {
    e.stopPropagation();
    setEditingLabels(project.labels || []);
    setShowLabelModal(true);
  }

  function getRemoteLabel() {
    switch (remoteType) {
      case "github":
        return "☆GitHub";
      case "gitee":
        return "@Gitee";
      case "gitlab":
        return "🦊GitLab";
      case "other":
        return "🌐Other";
      default:
        return "📦Local";
    }
  }

  const currentEditor = getEditorConfigForProject(storeProject, editors);
  const editorIconText = currentEditor ? getEditorIcon(currentEditor.name) : "Ed";

  return (
    <>
      <div
        onClick={() => onShowDetail?.(project)}
        className="re-card"
      >
        <div className="re-card-header">
          <h4>{project.name}</h4>
          <Tip label={project.isFavorite ? "取消收藏" : "标星收藏"} hint="收藏的项目会固定排在书架最前面">
            <span className="re-star" onClick={handleToggleFavorite}>
              {project.isFavorite ? "★" : "☆"}
            </span>
          </Tip>
        </div>

        <div className="re-card-meta">
          {getRemoteLabel()} {gitStatus?.branch ? `· ${gitStatus.branch}` : ""}
        </div>

        <div className="re-card-cat">
          分类：{project.tags.length > 0 ? project.tags.join(", ") : "未分类"}
        </div>

        <div className="flex flex-wrap gap-1 px-4 pb-2 min-h-[28px] items-center">
          {project.labels && project.labels.length > 0 ? (
            <>
              {project.labels.slice(0, 3).map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={(e) => {
                    if (!onLabelClick) return;
                    e.stopPropagation();
                    onLabelClick(label);
                  }}
                  className="inline-flex items-center px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 rounded text-xs font-medium truncate max-w-[88px] transition-colors"
                  title={onLabelClick ? `按标签「${label}」筛选` : label}
                >
                  {label}
                </button>
              ))}
              {project.labels.length > 3 && (
                <Tip label="更多标签" hint={project.labels.slice(3).join(" · ")}>
                  <span className="inline-flex items-center px-2 py-0.5 bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 rounded text-xs font-medium">
                    +{project.labels.length - 3}
                  </span>
                </Tip>
              )}
            </>
          ) : (
            <span className="text-xs text-gray-300 dark:text-gray-600">暂无标签</span>
          )}

          {/* 添加标签按钮 */}
          <Tip label="编辑项目标签">
            <button
              onClick={handleOpenLabelModal}
              className="inline-flex items-center justify-center w-5 h-5 bg-gray-50 dark:bg-gray-800 text-gray-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 hover:text-blue-500 rounded text-xs border border-dashed border-gray-300 dark:border-gray-600 hover:border-blue-300 transition-colors ml-1"
            >
              <Plus size={12} />
            </button>
          </Tip>
        </div>

        <div className="re-card-path">
          <span className="re-card-path-text" title={project.path}>{project.path}</span>
          <Tip label={copiedPath ? "已复制路径" : "复制项目路径"}>
            <button
              className={`re-card-path-copy ${copiedPath ? "re-card-path-copied" : ""}`}
              onClick={handleCopyPath}
            >
              {copiedPath ? "✓" : <Copy size={11} />}
            </button>
          </Tip>
        </div>

        <div className="re-card-footer">
          {(() => {
            if (gitState === "loading") {
              return <span className="re-status">读取中…</span>;
            }
            if (gitState === "error" || !gitStatus) {
              return (
                <Tip label="读取 Git 状态失败" hint="可能未安装 git、目录不可访问或不是 Git 仓库">
                  <span className="re-status">状态未知</span>
                </Tip>
              );
            }
            const uncommitted =
              gitStatus.staged.length +
              gitStatus.unstaged.length +
              gitStatus.untracked.length +
              gitStatus.conflicted.length;
            const ahead = gitStatus.ahead || 0;
            const behind = gitStatus.behind || 0;

            return (
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                {gitStatus.conflicted.length > 0 ? (
                  <Tip label={`${gitStatus.conflicted.length} 个冲突文件`} hint="打开项目详情可在侧边栏逐一解决冲突">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-300">
                      ! {gitStatus.conflicted.length} 冲突
                    </span>
                  </Tip>
                ) : uncommitted > 0 ? (
                  <Tip
                    label={`${uncommitted} 个未提交改动`}
                    hint={`已暂存 ${gitStatus.staged.length} · 未暂存 ${gitStatus.unstaged.length} · 新文件 ${gitStatus.untracked.length}`}
                  >
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
                      ● {uncommitted} 未提交
                    </span>
                  </Tip>
                ) : (
                  <Tip label="工作区干净" hint="当前没有未提交的本地改动">
                    <span className="re-status">✓ 干净</span>
                  </Tip>
                )}

                {ahead > 0 && (
                  <Tip label={`${ahead} 条提交待推送`} hint="本地已有新提交尚未推送到远程">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 font-mono">
                      ↑{ahead}
                    </span>
                  </Tip>
                )}

                {behind > 0 && (
                  <Tip label={`${behind} 条提交待拉取`} hint="远程仓库有更新尚未拉取到本地">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-purple-50 dark:bg-purple-900/30 text-purple-600 dark:text-purple-300 font-mono">
                      ↓{behind}
                    </span>
                  </Tip>
                )}
              </div>
            );
          })()}

          <div className="re-card-actions">
            <Tip label={currentEditor ? `用 ${currentEditor.name} 打开` : "在编辑器中打开"} hint="右键可切换其他编辑器">
              <button
                className="re-icon-btn re-icon-btn-editor"
                onClick={handleOpenEditor}
                onContextMenu={handleEditorContextMenu}
              >
                <span className="editor-icon-text">{editorIconText}</span>
              </button>
            </Tip>
            <Tip label="在文件管理器中打开">
              <button
                className="re-icon-btn"
                onClick={handleOpenExplorer}
              >
                <FolderOpen size={15} />
              </button>
            </Tip>
            <Tip label="在终端中打开" hint="右键可快捷启动 Claude Code">
              <button
                className="re-icon-btn"
                onClick={handleOpenTerminal}
                onContextMenu={handleTerminalContextMenu}
              >
                <Terminal size={15} />
              </button>
            </Tip>
            <Tip label="移出书架 / 删除项目" hint="弹窗内可选择仅移出书架或删除本地目录">
              <button
                className="re-icon-btn re-icon-btn-danger"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDeleteDialog(true);
                }}
              >
                <Trash2 size={14} />
              </button>
            </Tip>
          </div>
        </div>
      </div>

      {showDeleteDialog && (
        <DeleteConfirmDialog
          projectName={project.name}
          onConfirm={handleDelete}
          onCancel={() => setShowDeleteDialog(false)}
        />
      )}

      {showEditorMenu && (
        <EditorContextMenu
          project={storeProject}
          position={showEditorMenu}
          onClose={() => setShowEditorMenu(null)}
        />
      )}

      {showTerminalMenu && (
        <TerminalContextMenu
          project={storeProject}
          position={showTerminalMenu}
          onClose={() => setShowTerminalMenu(null)}
        />
      )}

      {/* 标签编辑弹框 */}
      {showLabelModal && (
        <div className="modal-overlay animate-fade-in" onClick={() => setShowLabelModal(false)}>
          <div className="modal-content animate-scale-in max-w-lg" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title">编辑标签</h3>
                <p className="modal-subtitle">为「{project.name}」设置技术栈标签</p>
              </div>
              <button
                onClick={() => setShowLabelModal(false)}
                className="modal-close-btn"
              >
                ×
              </button>
            </div>

            <div className="modal-body">
              <LabelSelector
                selectedLabels={editingLabels}
                onChange={setEditingLabels}
                multiple={true}
              />
            </div>

            <div className="modal-footer">
              <button
                onClick={() => setShowLabelModal(false)}
                className="modal-btn modal-btn-secondary"
              >
                取消
              </button>
              <button
                onClick={handleSaveLabels}
                className="modal-btn modal-btn-primary"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
