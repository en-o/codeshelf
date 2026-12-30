// 内网穿透（公网映射）—— 向 SSH 服务器申请监听端口，将连接转到本地服务。
// 典型用途：微信/支付等回调只能填外网域名/IP 时，把本地开发服务临时映射出去调试。
//
// 独立于「SSH 隧道」工具（那个是正向 -L），本页是反向 -R。后端见 reverse_tunnel 模块。

import { useEffect, useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import {
  AlertTriangle,
  BookOpen,
  CopyPlus,
  FileDown,
  FileUp,
  Globe,
  Layers,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import { Button, showToast } from "@/components/ui";
import { LoadingSpinner } from "@/components/common";
import { ToolPanelHeader } from "../ToolPanelHeader";
import { useTunnelList } from "../shared/useTunnelList";
import { GatewayPolicy, TunnelLoadError } from "../shared/TunnelMessages";
import { importTunnelConfig } from "../shared/importTunnelConfig";
import { ReverseTunnelDetails } from "./ReverseTunnelDetails";
import { ReverseTunnelHelpDialog } from "./ReverseTunnelHelp";
import { ReverseTunnelExportDialog } from "./ReverseTunnelExportDialog";
import { TunnelFormDialog } from "./TunnelFormDialog";
import {
  addReverseTunnel,
  getReverseTunnelGroupOrder,
  getReverseTunnels,
  listReverseSshConfigHosts,
  removeReverseTunnel,
  reorderReverseTunnelGroups,
  reorderReverseTunnels,
  setReverseTunnelGroup,
  startReverseTunnel,
  stopReverseTunnel,
  updateReverseTunnel,
} from "@/services/toolbox";
import { errMsg } from "@/utils/errMsg";
import {
  buildOrderedTunnelGroups,
  ItemReorderControls,
  moveArrayItem,
  TunnelGroupHeader,
  TunnelGroupsToolbar,
} from "../shared/tunnelGrouping";
import { exportTunnel, missingCredential, REVERSE_FILE, supportedBind } from "@/services/ssh/tunnelConfig";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";
import type {
  ReverseTunnel as ReverseTunnelModel,
  ReverseTunnelInput,
} from "@/types/toolbox";

interface ReverseTunnelProps {
  onBack: () => void;
}

/** 表单弹窗状态：null=关闭；否则区分新建/编辑及其初始值（复制=create + 预填源项） */
type FormState = { mode: "create" | "edit"; initial: ReverseTunnelModel | null };

export function ReverseTunnel({ onBack }: ReverseTunnelProps) {
  const {
    tunnels, setTunnels, groupOrder, setGroupOrder, loading, loadError, loadAll, refresh,
    handleStart, handleStop, cancelStart,
  } = useTunnelList(getReverseTunnels, getReverseTunnelGroupOrder, startReverseTunnel, stopReverseTunnel);
  const unavailable = loading || !!loadError;
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);
  const [draggingItem, setDraggingItem] = useState<{ group: string; id: string } | null>(null);
  const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);
  const [sshConfigHosts, setSshConfigHosts] = useState<string[]>([]);
  const [formState, setFormState] = useState<FormState | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; name: string } | null>(null);
  const [groupMenuFor, setGroupMenuFor] = useState<string | null>(null);

  // 已有分组（去重，默认分组置顶），供表单下拉与迁移菜单使用
  const groups = useMemo(() => {
    const set = new Set<string>([DEFAULT_SSH_GROUP]);
    for (const t of tunnels) set.add(t.group || DEFAULT_SSH_GROUP);
    return Array.from(set);
  }, [tunnels]);

  // 按持久化分组顺序 + 组内 sortOrder 聚合并稳定排序
  const grouped = useMemo(
    () => buildOrderedTunnelGroups(tunnels, groupOrder),
    [tunnels, groupOrder],
  );
  const groupNames = useMemo(() => grouped.map((g) => g.name), [grouped]);
  const allExpanded =
    groupNames.length > 0 && groupNames.every((name) => expandedGroups.has(name));

  useEffect(() => {
    listReverseSshConfigHosts()
      .then(setSshConfigHosts)
      .catch((err) => console.warn("读取 ~/.ssh/config 失败:", err));
  }, []);

  function toggleGroup(name: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function handleReorderGroups(nextOrder: string[]) {
    const prev = groupOrder;
    setGroupOrder(nextOrder);
    try {
      const saved = await reorderReverseTunnelGroups(nextOrder);
      setGroupOrder(saved);
    } catch (err) {
      setGroupOrder(prev);
      showToast("error", "保存分组顺序失败", errMsg(err));
    }
  }

  async function handleReorderItems(group: string, orderedIds: string[]) {
    const rank = new Map(orderedIds.map((id, i) => [id, i]));
    setTunnels((list) =>
      list.map((t) => {
        if ((t.group || DEFAULT_SSH_GROUP) !== group) return t;
        const idx = rank.get(t.id);
        return idx !== undefined ? { ...t, sortOrder: idx } : t;
      }),
    );
    try {
      await reorderReverseTunnels(group, orderedIds);
    } catch (err) {
      void loadAll();
      showToast("error", "保存成员顺序失败", errMsg(err));
    }
  }

  function openCreate() {
    setFormState({ mode: "create", initial: null });
  }

  function openEdit(t: ReverseTunnelModel) {
    setFormState({ mode: "edit", initial: t });
  }

  // 快捷创建：基于已有映射预填，名称加「副本」，以新建模式打开
  function openDuplicate(t: ReverseTunnelModel) {
    setFormState({ mode: "create", initial: { ...t, name: `${t.name} 副本` } });
  }

  function closeDialog() {
    setFormState(null);
  }

  async function handleFormSubmit(input: ReverseTunnelInput) {
    try {
      if (formState?.mode === "edit" && formState.initial) {
        cancelStart(formState.initial.id);
        await updateReverseTunnel(formState.initial.id, input);
      } else {
        await addReverseTunnel(input);
      }
      setFormState(null);
    } catch (err) {
      showToast("error", "保存失败", errMsg(err));
    } finally {
      await loadAll();
    }
  }

  async function confirmRemove() {
    if (!deleteConfirm) return;
    cancelStart(deleteConfirm.id);
    try {
      await removeReverseTunnel(deleteConfirm.id);
    } catch (err) {
      showToast("error", "删除失败", errMsg(err));
    } finally {
      setDeleteConfirm(null);
      await loadAll();
    }
  }

  // 迁移分组：仅改分组、不停止运行中的隧道
  async function moveToGroup(t: ReverseTunnelModel, target: string) {
    setGroupMenuFor(null);
    const g = target.trim();
    if (!g || (t.group || DEFAULT_SSH_GROUP) === g) return;
    try {
      await setReverseTunnelGroup(t.id, g);
      loadAll();
    } catch (err) {
      showToast("error", `迁移分组失败: ${err}`);
    }
  }

  function openExport() {
    if (tunnels.length === 0) {
      showToast("warning", "暂无可导出的映射");
      return;
    }
    setShowExportDialog(true);
  }

  async function confirmExport(selectedIds: string[]) {
    const list = tunnels.filter((t) => selectedIds.includes(t.id));
    if (list.length === 0) {
      setShowExportDialog(false);
      return;
    }
    try {
      const payload = {
        type: REVERSE_FILE,
        version: 1,
        tunnels: list.map(exportTunnel),
      };
      const filePath = await save({
        title: "导出内网穿透配置",
        defaultPath: "reverse-tunnels.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (filePath) {
        await writeTextFile(filePath, JSON.stringify(payload, null, 2));
        setShowExportDialog(false);
      }
    } catch (err) {
      showToast("error", `导出失败: ${err}`);
    }
  }

  return (
    <div className="flex flex-col min-h-full">
      <ToolPanelHeader
        title="内网穿透"
        icon={Globe}
        onBack={onBack}
        actions={
          <div className="flex items-center gap-2">
            <Button onClick={() => setShowHelp(true)} variant="secondary" size="sm">
              <BookOpen size={16} className="mr-2" />
              使用说明
            </Button>
            <Button onClick={() => importTunnelConfig(REVERSE_FILE, loadAll)} disabled={unavailable} variant="secondary" size="sm">
              <FileUp size={16} className="mr-2" />
              导入
            </Button>
            <Button onClick={openExport} disabled={unavailable} variant="secondary" size="sm">
              <FileDown size={16} className="mr-2" />
              导出
            </Button>
            <Button onClick={refresh} disabled={loading} variant="secondary" size="sm">
              <RefreshCw size={16} className={loading ? "animate-spin mr-2" : "mr-2"} />
              刷新
            </Button>
            <Button onClick={openCreate} disabled={unavailable} variant="primary" size="sm">
              <Plus size={16} className="mr-2" />
              新建映射
            </Button>
          </div>
        }
      />

      <div className="flex-1 p-6">
        <div className="max-w-4xl mx-auto space-y-4">
          {/* 安全须知横幅 */}
          <div className="flex gap-2 rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-900/20 p-3 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-medium">远端监听可能暴露本地服务。SSH 已接受申请时，仍需独立确认外部可达性。</p>
              <p className="leading-5">
                默认申请 <code>127.0.0.1</code>，也可申请 <code>0.0.0.0</code>。<GatewayPolicy />
              </p>
              <button
                type="button"
                onClick={() => setShowHelp(true)}
                className="inline-flex items-center gap-1 font-medium text-amber-800 underline decoration-dotted underline-offset-2 hover:text-amber-900 dark:text-amber-200"
              >
                <BookOpen size={13} /> 查看完整使用说明（服务器 / nginx / 鉴权配置）
              </button>
            </div>
          </div>

          {loadError ? (
            <TunnelLoadError error={loadError} retry={refresh} />
          ) : loading && tunnels.length === 0 ? (
            <LoadingSpinner size={32} label="加载中..." className="py-20" />
          ) : tunnels.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-gray-400">
              <Globe size={48} className="mb-4 opacity-50" />
              <p className="text-lg font-medium mb-2 text-gray-700 dark:text-gray-300">暂无映射</p>
              <p className="text-sm mb-4 text-center max-w-md">
                通过 SSH 反向隧道，把本地服务临时映射到服务器的指定端口
                （如微信回调需要外网域名时）
              </p>
              <Button onClick={openCreate} variant="primary">
                <Plus size={16} className="mr-2" />
                新建映射
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <TunnelGroupsToolbar
                groupCount={grouped.length}
                allExpanded={allExpanded}
                onExpandAll={() => setExpandedGroups(new Set(groupNames))}
                onCollapseAll={() => setExpandedGroups(new Set())}
              />
              {grouped.map((grp, groupIndex) => {
                const isExpanded = expandedGroups.has(grp.name);
                return (
                <div key={grp.name} className="space-y-3">
                  <TunnelGroupHeader
                    name={grp.name}
                    count={grp.items.length}
                    activeCount={grp.activeCount}
                    expanded={isExpanded}
                    index={groupIndex}
                    total={grouped.length}
                    isDragOver={
                      draggingGroup !== null &&
                      draggingGroup !== grp.name &&
                      dragOverGroup === grp.name
                    }
                    onToggle={() => toggleGroup(grp.name)}
                    onMoveUp={() =>
                      handleReorderGroups(moveArrayItem(groupNames, groupIndex, groupIndex - 1))
                    }
                    onMoveDown={() =>
                      handleReorderGroups(moveArrayItem(groupNames, groupIndex, groupIndex + 1))
                    }
                    onDragStart={() => setDraggingGroup(grp.name)}
                    onDragOver={(e) => {
                      if (draggingGroup && draggingGroup !== grp.name) {
                        e.preventDefault();
                        if (dragOverGroup !== grp.name) setDragOverGroup(grp.name);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverGroup === grp.name) setDragOverGroup(null);
                    }}
                    onDrop={(e) => {
                      if (!draggingGroup || draggingGroup === grp.name) return;
                      e.preventDefault();
                      const fromIdx = groupNames.indexOf(draggingGroup);
                      if (fromIdx >= 0 && fromIdx !== groupIndex) {
                        handleReorderGroups(moveArrayItem(groupNames, fromIdx, groupIndex));
                      }
                      setDraggingGroup(null);
                      setDragOverGroup(null);
                    }}
                    onDragEnd={() => {
                      setDraggingGroup(null);
                      setDragOverGroup(null);
                    }}
                  />
                  {isExpanded && (
                  <div className="space-y-3 pl-2">
                    {grp.items.map((t, itemIndex) => {
                      const blocked = supportedBind(t.remoteBindAddr)
                        ? missingCredential(t) : "请编辑并选择支持的监听地址";
                      const isItemDragOver =
                        draggingItem?.group === grp.name &&
                        draggingItem.id !== t.id &&
                        dragOverItemId === t.id;
                      const moveMember = (from: number, to: number) =>
                        handleReorderItems(
                          grp.name,
                          moveArrayItem(
                            grp.items.map((x) => x.id),
                            from,
                            to,
                          ),
                        );
                      return (
                  <div
                    key={t.id}
                    draggable={grp.items.length > 1}
                    onDragStart={(e) => {
                      e.stopPropagation();
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", t.id);
                      setDraggingItem({ group: grp.name, id: t.id });
                    }}
                    onDragOver={(e) => {
                      if (draggingItem && draggingItem.group === grp.name) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (dragOverItemId !== t.id) setDragOverItemId(t.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverItemId === t.id) setDragOverItemId(null);
                    }}
                    onDrop={(e) => {
                      if (!draggingItem || draggingItem.group !== grp.name) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const fromIdx = grp.items.findIndex((x) => x.id === draggingItem.id);
                      if (fromIdx >= 0 && fromIdx !== itemIndex) {
                        moveMember(fromIdx, itemIndex);
                      }
                      setDraggingItem(null);
                      setDragOverItemId(null);
                    }}
                    onDragEnd={() => {
                      setDraggingItem(null);
                      setDragOverItemId(null);
                    }}
                    className={`rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-4 transition-all ${
                      isItemDragOver ? "ring-2 ring-blue-400 dark:ring-blue-500" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <ItemReorderControls
                          index={itemIndex}
                          total={grp.items.length}
                          onMoveUp={() => moveMember(itemIndex, itemIndex - 1)}
                          onMoveDown={() => moveMember(itemIndex, itemIndex + 1)}
                        />
                        <ReverseTunnelDetails tunnel={t} blocked={blocked} />
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {t.status !== "stopped" ? (
                          <Button onClick={() => handleStop(t.id)} variant="secondary" size="sm">
                            <Square size={14} className="mr-1" />
                            停止
                          </Button>
                        ) : (
                          <Button onClick={() => handleStart(t.id)} disabled={!!blocked} title={blocked || "启动"} variant="primary" size="sm">
                            <Play size={14} className="mr-1" />
                            启动
                          </Button>
                        )}
                        <div className="relative">
                          <button
                            onClick={() => setGroupMenuFor(groupMenuFor === t.id ? null : t.id)}
                            className="p-1.5 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                            title="移动分组"
                          >
                            <Layers size={15} />
                          </button>
                          {groupMenuFor === t.id && (
                            <>
                              <button
                                className="fixed inset-0 z-10 cursor-default"
                                onClick={() => setGroupMenuFor(null)}
                                aria-hidden
                              />
                              <div className="absolute right-0 top-full mt-1 z-20 w-40 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg py-1">
                                <div className="px-3 py-1 text-[10px] text-gray-400">移动到分组</div>
                                {groups.map((g) => (
                                  <button
                                    key={g}
                                    onClick={() => moveToGroup(t, g)}
                                    className={`block w-full text-left px-3 py-1.5 text-xs hover:bg-gray-100 dark:hover:bg-gray-700 ${
                                      (t.group || DEFAULT_SSH_GROUP) === g
                                        ? "text-emerald-600 font-medium"
                                        : "text-gray-700 dark:text-gray-200"
                                    }`}
                                  >
                                    {g}
                                  </button>
                                ))}
                                <button
                                  onClick={() => {
                                    const g = window.prompt("新建分组名称");
                                    if (g && g.trim()) moveToGroup(t, g.trim());
                                    else setGroupMenuFor(null);
                                  }}
                                  className="block w-full text-left px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 border-t border-gray-100 dark:border-gray-700 mt-1"
                                >
                                  ＋ 新建分组…
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                        <button
                          onClick={() => openDuplicate(t)}
                          className="p-1.5 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                          title="复制为新映射"
                        >
                          <CopyPlus size={15} />
                        </button>
                        <button
                          onClick={() => openEdit(t)}
                          className="p-1.5 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                          title="编辑"
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          onClick={() => setDeleteConfirm({ id: t.id, name: t.name })}
                          className="p-1.5 rounded-md text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-gray-800"
                          title="删除"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                      );
                    })}
                  </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 新增/修改表单弹窗 */}
      {formState && (
        <TunnelFormDialog
          mode={formState.mode}
          initial={formState.initial}
          groups={groups}
          sshConfigHosts={sshConfigHosts}
          existingTunnels={tunnels}
          onSubmit={handleFormSubmit}
          onCancel={closeDialog}
        />
      )}

      {/* 删除确认 */}
      {deleteConfirm && (
        <div className="fixed inset-0 top-8 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-sm mx-4 p-6">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">删除映射</h3>
            <p className="text-sm text-gray-500 mb-6">
              确定删除「{deleteConfirm.name}」吗？若正在连接或运行，会先停止。
            </p>
            <div className="flex justify-end gap-3">
              <Button onClick={() => setDeleteConfirm(null)} variant="secondary">
                取消
              </Button>
              <Button onClick={confirmRemove} variant="danger">
                删除
              </Button>
            </div>
          </div>
        </div>
      )}

      {showExportDialog && (
        <ReverseTunnelExportDialog
          tunnels={tunnels}
          onCancel={() => setShowExportDialog(false)}
          onConfirm={confirmExport}
        />
      )}

      <ReverseTunnelHelpDialog open={showHelp} onClose={() => setShowHelp(false)} />
    </div>
  );
}
