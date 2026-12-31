import { useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import {
  Copy,
  ExternalLink,
  Eye,
  FileDown,
  FileUp,
  Folder,
  FolderInput,
  Globe,
  KeyRound,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Star,
  Tags,
  Trash2,
  User,
  X,
} from "lucide-react";
import { Button, showToast } from "@/components/ui";
import { LoadingSpinner } from "@/components/common";
import { confirmDialog } from "@/components/common/useConfirm";
import { openUrl } from "@/services/db";
import { errMsg } from "@/utils/errMsg";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";
import { ToolPanelHeader } from "../ToolPanelHeader";
import {
  buildOrderedTunnelGroups,
  ItemReorderControls,
  moveArrayItem,
  TunnelGroupHeader,
  TunnelGroupsToolbar,
} from "../shared/tunnelGrouping";
import {
  vaultCopySecret,
  vaultDeleteEntry,
  vaultExportBookmarks,
  vaultExportEncrypted,
  vaultGetGroupOrder,
  vaultGetStatus,
  vaultImportBookmarks,
  vaultListEntries,
  vaultLock,
  vaultMoveEntries,
  vaultReorderEntries,
  vaultReorderGroups,
  vaultRevealSecret,
  vaultSaveEntry,
  vaultToggleFavorite,
  type VaultEntryInput,
  type VaultEntrySummary,
  type VaultSecretPayload,
  type VaultStatus,
} from "@/services/toolbox/vault";
import { CustomPasswordPrompt, MasterPasswordModal } from "./VaultAuthModals";
import { VaultBatchMoveDialog } from "./VaultBatchMoveDialog";
import { VaultEntryDialog } from "./VaultEntryDialog";
import { VaultSecretModal } from "./VaultSecretModal";

interface VaultToolProps {
  onBack: () => void;
}

type FilterTab = "all" | "bookmark" | "secret" | "favorite";

export function VaultTool({ onBack }: VaultToolProps) {
  const [status, setStatus] = useState<VaultStatus>({
    hasMasterPassword: false,
    unlocked: false,
    autoLockSecs: 300,
    clipboardClearSecs: 30,
  });
  const [entries, setEntries] = useState<VaultEntrySummary[]>([]);
  const [groupOrder, setGroupOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<FilterTab>("all");
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchMoveIds, setBatchMoveIds] = useState<string[] | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);
  const [draggingItem, setDraggingItem] = useState<{ group: string; id: string } | null>(null);
  const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);

  const [authModal, setAuthModal] = useState<"setup" | "unlock" | "settings" | null>(null);
  const [pendingAfterUnlock, setPendingAfterUnlock] = useState<(() => void) | null>(null);
  const [customPrompt, setCustomPrompt] = useState<{
    entry: VaultEntrySummary;
    action: "reveal" | "copy-password" | "copy-username" | "edit";
  } | null>(null);

  const [editingEntry, setEditingEntry] = useState<{
    entry: VaultEntrySummary | null;
    group?: string;
    secret?: VaultSecretPayload | null;
    oldCustomPassword?: string;
  } | null>(null);

  const [revealed, setRevealed] = useState<{
    entry: VaultEntrySummary;
    secret: VaultSecretPayload;
    customPassword?: string;
  } | null>(null);

  const [showExportMenu, setShowExportMenu] = useState(false);

  async function refreshAll() {
    try {
      const [st, list, order] = await Promise.all([
        vaultGetStatus(),
        vaultListEntries(),
        vaultGetGroupOrder(),
      ]);
      setStatus(st);
      setEntries(list);
      setGroupOrder(order);
    } catch (err) {
      showToast("error", "加载本地导航与密码本失败", errMsg(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAll();
    return () => {
      // 离开页面时立即清空前端明文状态
      setRevealed(null);
      setEditingEntry(null);
    };
  }, []);

  // 自动锁定时关闭已经解密的全局条目，普通编辑和独立密码条目可继续操作。
  useEffect(() => {
    if (!status.unlocked || status.autoLockSecs === 0) return;
    let stopped = false;
    const syncStatus = async () => {
      if (document.hidden) return;
      try {
        const st = await vaultGetStatus();
        if (stopped) return;
        setStatus(st);
        if (!st.unlocked) {
          setRevealed((current) => current?.entry.lockMode === "global" ? null : current);
          setEditingEntry((current) =>
            current?.secret && current.entry?.lockMode === "global" ? null : current,
          );
          showToast("info", "密码本已自动锁定");
        }
      } catch {
        // ignore transient poll error
      }
    };
    const timer = setInterval(syncStatus, 15_000);
    document.addEventListener("visibilitychange", syncStatus);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncStatus);
    };
  }, [status.unlocked, status.autoLockSecs]);

  const groups = useMemo(() => {
    const set = new Set<string>([DEFAULT_SSH_GROUP]);
    for (const e of entries) set.add(e.group || DEFAULT_SSH_GROUP);
    return Array.from(set).sort((a, b) => {
      if (a === DEFAULT_SSH_GROUP) return -1;
      if (b === DEFAULT_SSH_GROUP) return 1;
      return a.localeCompare(b, "zh-CN");
    });
  }, [entries]);

  const tags = useMemo(
    () => [...new Set(entries.flatMap((entry) => entry.tags))].sort((a, b) => a.localeCompare(b, "zh-CN")),
    [entries],
  );

  const tabCounts = useMemo(() => {
    let bookmark = 0;
    let secret = 0;
    let favorite = 0;
    for (const e of entries) {
      if (e.kind === "bookmark") bookmark += 1;
      if (e.kind === "secret" || e.hasSecret) secret += 1;
      if (e.isFavorite) favorite += 1;
    }
    return { all: entries.length, bookmark, secret, favorite };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (tab === "bookmark" && e.kind !== "bookmark") return false;
      if (tab === "secret" && e.kind !== "secret" && !e.hasSecret) return false;
      if (tab === "favorite" && !e.isFavorite) return false;
      if (groupFilter && (e.group || DEFAULT_SSH_GROUP) !== groupFilter) return false;
      if (tagFilter && !e.tags.includes(tagFilter)) return false;
      if (!q) return true;
      return (
        e.title.toLowerCase().includes(q) ||
        (e.url?.toLowerCase().includes(q) ?? false) ||
        (e.group || DEFAULT_SSH_GROUP).toLowerCase().includes(q) ||
        (e.note?.toLowerCase().includes(q) ?? false) ||
        e.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [entries, tab, search, groupFilter, tagFilter]);

  const grouped = useMemo(() => {
    const adapt = filteredEntries.map((e) => ({ ...e, status: "stopped" }));
    return buildOrderedTunnelGroups(adapt, groupOrder);
  }, [filteredEntries, groupOrder]);

  const groupNames = useMemo(() => grouped.map((g) => g.name), [grouped]);
  const selectedEntries = useMemo(
    () => filteredEntries.filter((entry) => selectedIds.has(entry.id)),
    [filteredEntries, selectedIds],
  );
  const allSelected = filteredEntries.length > 0 && selectedEntries.length === filteredEntries.length;
  const hasListFilters = Boolean(search.trim() || groupFilter || tagFilter);
  const canReorderGroups = !batchMode && !hasListFilters && tab === "all";
  const allExpanded =
    groupNames.length > 0 && groupNames.every((name) => expandedGroups.has(name));

  // 初次打开时展开分组，直接看到已有条目。
  const didAutoExpandRef = useRef(false);
  useEffect(() => {
    if (!loading && !didAutoExpandRef.current && groupNames.length > 0) {
      didAutoExpandRef.current = true;
      setExpandedGroups(new Set(groupNames));
    }
  }, [loading, groupNames]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [tab, search, groupFilter, tagFilter]);

  function toggleGroup(name: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function clearFilters() {
    setSearch("");
    setGroupFilter("");
    setTagFilter("");
  }

  function endBatchMode() {
    setBatchMoveIds(null);
    setBatchMode(false);
    setSelectedIds(new Set());
  }

  async function handleBatchMove(targetGroup: string) {
    if (!batchMoveIds) return;
    try {
      const moved = await vaultMoveEntries(batchMoveIds, targetGroup);
      if (moved === 0) {
        await refreshAll();
        showToast("info", "没有需要移动的条目", "请确认目标分组与所选条目的当前分组。");
        return;
      }
      endBatchMode();
      await refreshAll();
      if (groupFilter) setGroupFilter(targetGroup);
      setExpandedGroups((current) => new Set(current).add(targetGroup));
      showToast("success", `已将 ${moved} 条记录移到「${targetGroup}」`);
    } catch (err) {
      showToast("error", "批量移动分组失败", errMsg(err));
    }
  }

  async function handleLock() {
    try {
      const st = await vaultLock();
      setStatus(st);
      setRevealed(null);
      setEditingEntry((current) => current?.secret ? null : current);
      showToast("info", "密码本已锁定");
    } catch (err) {
      showToast("error", "锁定失败", errMsg(err));
    }
  }

  function ensureGlobalUnlocked(onReady: () => void) {
    if (status.unlocked) {
      onReady();
      return;
    }
    setPendingAfterUnlock(() => onReady);
    setAuthModal(status.hasMasterPassword ? "unlock" : "setup");
  }

  async function handleReveal(entry: VaultEntrySummary) {
    if (!entry.hasSecret) return;
    if (entry.lockMode === "custom") {
      setCustomPrompt({ entry, action: "reveal" });
      return;
    }
    ensureGlobalUnlocked(async () => {
      try {
        const secret = await vaultRevealSecret(entry.id);
        setRevealed({ entry, secret });
        setStatus(await vaultGetStatus());
      } catch (err) {
        showToast("error", "解密失败", errMsg(err));
      }
    });
  }

  async function handleQuickCopy(
    entry: VaultEntrySummary,
    field: "username" | "password",
  ) {
    if (!entry.hasSecret) return;
    if (entry.lockMode === "custom") {
      setCustomPrompt({
        entry,
        action: field === "password" ? "copy-password" : "copy-username",
      });
      return;
    }
    ensureGlobalUnlocked(async () => {
      try {
        const clearSecs = await vaultCopySecret(entry.id, field);
        const label = field === "password" ? "密码" : "账号";
        showToast(
          "success",
          `已安全复制${label}`,
          clearSecs > 0
            ? `已跳过剪贴板历史，${clearSecs} 秒后自动清空`
            : "已跳过剪贴板历史",
        );
        setStatus(await vaultGetStatus());
      } catch (err) {
        showToast("error", "复制失败", errMsg(err));
      }
    });
  }

  async function handleEditEntry(entry: VaultEntrySummary) {
    if (!entry.hasSecret) {
      setEditingEntry({ entry, secret: null });
      return;
    }
    if (entry.lockMode === "global" && status.unlocked) {
      try {
        const secret = await vaultRevealSecret(entry.id);
        setEditingEntry({ entry, secret });
        return;
      } catch {
        // 若恰好过期，则退回到仅改公开字段模式
        void vaultGetStatus().then(setStatus).catch(() => {});
      }
    }
    setEditingEntry({ entry, secret: null });
  }

  async function unlockExistingForEdit(entry: VaultEntrySummary) {
    if (entry.lockMode === "custom") {
      setCustomPrompt({ entry, action: "edit" });
      return;
    }
    try {
      const current = await vaultGetStatus();
      setStatus(current);
      const revealForEdit = async () => {
        try {
          const secret = await vaultRevealSecret(entry.id);
          setEditingEntry((editing) => editing?.entry?.id === entry.id ? { ...editing, secret } : editing);
        } catch (err) {
          showToast("error", "解密失败", errMsg(err));
        }
      };
      if (current.unlocked) {
        await revealForEdit();
      } else {
        setPendingAfterUnlock(() => revealForEdit);
        setAuthModal(current.hasMasterPassword ? "unlock" : "setup");
      }
    } catch (err) {
      showToast("error", "读取解锁状态失败", errMsg(err));
    }
  }

  async function handleCustomPasswordSubmit(pw: string) {
    if (!customPrompt) return;
    const { entry, action } = customPrompt;
    try {
      if (action === "reveal") {
        const secret = await vaultRevealSecret(entry.id, pw);
        setCustomPrompt(null);
        setRevealed({ entry, secret, customPassword: pw });
      } else if (action === "edit") {
        const secret = await vaultRevealSecret(entry.id, pw);
        setCustomPrompt(null);
        setEditingEntry((editing) =>
          editing?.entry?.id === entry.id ? { ...editing, secret, oldCustomPassword: pw } : editing,
        );
      } else {
        const field = action === "copy-password" ? "password" : "username";
        const clearSecs = await vaultCopySecret(entry.id, field, pw);
        setCustomPrompt(null);
        showToast(
          "success",
          field === "password" ? "已安全复制密码" : "已安全复制账号",
          clearSecs > 0 ? `已跳过剪贴板历史，${clearSecs} 秒后自动清空` : "已跳过剪贴板历史",
        );
      }
    } catch (err) {
      showToast("error", "独立密码校验失败", errMsg(err));
    }
  }

  async function handleSaveEntry(input: VaultEntryInput) {
    try {
      const saved = await vaultSaveEntry(input);
      setEditingEntry(null);
      setRevealed(null);
      await refreshAll();
      setExpandedGroups((prev) => new Set(prev).add(saved.group || DEFAULT_SSH_GROUP));
      if (groupFilter) setGroupFilter(saved.group || DEFAULT_SSH_GROUP);
      showToast("success", input.id ? "条目已更新" : "条目已创建");
    } catch (err) {
      showToast("error", "保存失败", errMsg(err));
      throw err;
    }
  }

  async function handleDelete(entry: VaultEntrySummary) {
    const ok = await confirmDialog({
      title: `删除「${entry.title}」？`,
      description: entry.hasSecret
        ? "此条目包含加密账密/隐私备注，删除后不可恢复。"
        : "确定删除这条本地导航记录吗？",
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;
    try {
      await vaultDeleteEntry(entry.id);
      if (revealed?.entry.id === entry.id) setRevealed(null);
      await refreshAll();
      showToast("success", "已删除");
    } catch (err) {
      showToast("error", "删除失败", errMsg(err));
    }
  }

  async function handleToggleFavorite(entry: VaultEntrySummary) {
    try {
      const updated = await vaultToggleFavorite(entry.id);
      setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
    } catch (err) {
      showToast("error", "更新收藏失败", errMsg(err));
    }
  }

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      showToast("success", "已复制链接");
    } catch (err) {
      showToast("error", "复制链接失败", errMsg(err));
    }
  }

  async function handleOpenUrl(rawUrl: string) {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    let target = trimmed;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target) && !target.toLowerCase().startsWith("mailto:")) {
      const isLocal =
        /^localhost([:/]|$)/i.test(target) ||
        /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(target) ||
        /^\[?::1\]?([:/]|$)/.test(target);
      target = `${isLocal ? "http://" : "https://"}${target}`;
    }
    try {
      await openUrl(target);
    } catch (err) {
      showToast("error", "打开链接失败", errMsg(err));
    }
  }

  async function handleReorderGroups(nextOrder: string[]) {
    const prev = groupOrder;
    setGroupOrder(nextOrder);
    try {
      const saved = await vaultReorderGroups(nextOrder);
      setGroupOrder(saved);
    } catch (err) {
      setGroupOrder(prev);
      showToast("error", "保存分组顺序失败", errMsg(err));
    }
  }

  async function handleReorderItems(group: string, orderedIds: string[]) {
    const prev = entries;
    const rank = new Map(orderedIds.map((id, i) => [id, i]));
    setEntries((list) =>
      list.map((e) => {
        if ((e.group || DEFAULT_SSH_GROUP) !== group) return e;
        const idx = rank.get(e.id);
        return idx !== undefined ? { ...e, sortOrder: idx } : e;
      }),
    );
    try {
      await vaultReorderEntries(group, orderedIds);
    } catch (err) {
      setEntries(prev);
      showToast("error", "保存排序失败", errMsg(err));
    }
  }

  async function handleExport(mode: "bookmarks" | "encrypted") {
    setShowExportMenu(false);
    try {
      const content =
        mode === "bookmarks"
          ? await vaultExportBookmarks()
          : await vaultExportEncrypted();
      const filePath = await saveDialog({
        title: mode === "bookmarks" ? "导出公开导航（不含密码）" : "导出全量加密备份",
        defaultPath:
          mode === "bookmarks"
            ? "codeshelf-bookmarks.json"
            : "codeshelf-vault-encrypted-backup.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath) return;
      await writeTextFile(filePath, content);
      showToast(
        "success",
        mode === "bookmarks" ? "已导出公开导航" : "已导出全量加密备份",
      );
    } catch (err) {
      showToast("error", "导出失败", errMsg(err));
    }
  }

  async function handleImportBookmarks() {
    setShowExportMenu(false);
    try {
      const filePath = await openDialog({
        title: "导入导航 JSON",
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath || typeof filePath !== "string") return;
      const content = await readTextFile(filePath);
      const count = await vaultImportBookmarks(content);
      await refreshAll();
      showToast("success", `成功导入 ${count} 条导航`);
    } catch (err) {
      showToast("error", "导入失败", errMsg(err));
    }
  }

  return (
    <div className="flex flex-col min-h-full">
      <ToolPanelHeader
        title="本地导航与密码本"
        icon={Shield}
        onBack={onBack}
        actions={
          <div className="flex items-center gap-2">
            {/* 锁定状态胶囊 */}
            {status.hasMasterPassword ? (
              status.unlocked ? (
                <Button
                  onClick={handleLock}
                  variant="secondary"
                  size="sm"
                  title={
                    status.unlockedRemainingSecs && status.unlockedRemainingSecs > 0
                      ? `约 ${Math.ceil(status.unlockedRemainingSecs / 60)} 分钟后自动上锁，点击立即锁定`
                      : "立即清空内存密钥并锁定"
                  }
                >
                  <LockOpen size={15} className="mr-1.5 text-emerald-500" />
                  已解锁
                  {status.unlockedRemainingSecs && status.unlockedRemainingSecs > 0
                    ? ` (${Math.ceil(status.unlockedRemainingSecs / 60)}m)`
                    : ""}
                  {" · 锁定"}
                </Button>
              ) : (
                <Button onClick={() => setAuthModal("unlock")} variant="secondary" size="sm">
                  <Lock size={15} className="mr-1.5 text-amber-500" />
                  解锁主密码
                </Button>
              )
            ) : (
              <Button onClick={() => setAuthModal("setup")} variant="secondary" size="sm">
                <ShieldCheck size={15} className="mr-1.5 text-blue-500" />
                设置主密码
              </Button>
            )}

            <Button
              onClick={() => setAuthModal("settings")}
              variant="secondary"
              size="sm"
              title="安全设置与修改主密码"
            >
              <Settings size={15} />
            </Button>

            <div className="relative">
              <Button
                onClick={() => setShowExportMenu((v) => !v)}
                variant="secondary"
                size="sm"
              >
                <FileDown size={15} className="mr-1" />
                导入/导出
              </Button>
              {showExportMenu && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setShowExportMenu(false)} />
                  <div className="absolute right-0 top-full mt-1 z-40 w-48 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg py-1 text-xs">
                    <button
                      type="button"
                      onClick={() => handleExport("bookmarks")}
                      className="w-full text-left px-3 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2 text-gray-700 dark:text-gray-200"
                    >
                      <FileDown size={13} /> 仅导出公开导航
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport("encrypted")}
                      className="w-full text-left px-3 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2 text-gray-700 dark:text-gray-200"
                    >
                      <Shield size={13} /> 导出全量加密备份
                    </button>
                    <button
                      type="button"
                      onClick={handleImportBookmarks}
                      className="w-full text-left px-3 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2 text-gray-700 dark:text-gray-200 border-t border-gray-100 dark:border-gray-700"
                    >
                      <FileUp size={13} /> 导入公开导航 JSON
                    </button>
                  </div>
                </>
              )}
            </div>

            <Button
              onClick={() => setEditingEntry({ entry: null, group: groupFilter || undefined })}
              variant="primary"
              size="sm"
            >
              <Plus size={15} className="mr-1" />
              新建条目
            </Button>
          </div>
        }
      />

      <div className="flex-1 p-6">
        <div className="max-w-5xl mx-auto space-y-4">
          {/* 视图切换 + 搜索 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-1 text-xs">
              {(
                [
                  { id: "all", label: "全部", count: tabCounts.all },
                  { id: "bookmark", label: "本地导航", count: tabCounts.bookmark },
                  { id: "secret", label: "密码本", count: tabCounts.secret },
                  { id: "favorite", label: "收藏", count: tabCounts.favorite },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3 py-1.5 rounded-md font-medium transition-colors inline-flex items-center gap-1.5 ${
                    tab === item.id
                      ? "bg-blue-500 text-white"
                      : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
                  }`}
                >
                  <span>{item.label}</span>
                  <span
                    className={`text-[10px] px-1 rounded ${
                      tab === item.id
                        ? "bg-white/20 text-white"
                        : "bg-gray-100 dark:bg-gray-800 text-gray-400"
                    }`}
                  >
                    {item.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
              />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && search) setSearch("");
                }}
                placeholder="搜索标题 / URL / 分组 / 标签 / 普通备注…"
                className="w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 pl-8 pr-8 py-1.5 text-sm"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  title="清空搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          {entries.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <label className="flex items-center gap-1.5">
                <Folder size={14} className="text-gray-400" />
                分组
                <select
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value)}
                  className="max-w-48 rounded-lg border border-gray-200 bg-white px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900"
                >
                  <option value="">全部分组</option>
                  {groups.map((group) => <option key={group}>{group}</option>)}
                  {groupFilter && !groups.includes(groupFilter) && <option>{groupFilter}</option>}
                </select>
              </label>
              <label className="flex items-center gap-1.5">
                <Tags size={14} className="text-gray-400" />
                标签
                <select
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  className="max-w-48 rounded-lg border border-gray-200 bg-white px-2 py-1.5 dark:border-gray-700 dark:bg-gray-900"
                >
                  <option value="">全部标签</option>
                  {tags.map((tag) => <option key={tag}>{tag}</option>)}
                  {tagFilter && !tags.includes(tagFilter) && <option>{tagFilter}</option>}
                </select>
              </label>
              {hasListFilters && (
                <>
                  <span role="status" className="ml-1 text-gray-500 dark:text-gray-400">
                    {filteredEntries.length} 条结果
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>清除筛选</Button>
                </>
              )}
              {!batchMode && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="ml-auto"
                  disabled={filteredEntries.length === 0}
                  onClick={() => setBatchMode(true)}
                >
                  <FolderInput size={14} className="mr-1.5" /> 批量分组
                </Button>
              )}
            </div>
          )}

          {batchMode && (
            <div className="sticky top-14 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm dark:border-blue-900 dark:bg-blue-950">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={filteredEntries.length === 0}
                  checked={allSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = selectedEntries.length > 0 && !allSelected;
                  }}
                  onChange={() => setSelectedIds(new Set(allSelected ? [] : filteredEntries.map((entry) => entry.id)))}
                  className="size-4 accent-blue-600"
                />
                全选当前结果
              </label>
              <span role="status" className="text-xs text-gray-600 dark:text-gray-300">
                已选 {selectedEntries.length} / {filteredEntries.length} 条
              </span>
              <div className="ml-auto flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={endBatchMode}>退出批量分组</Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={selectedEntries.length === 0}
                  onClick={() => setBatchMoveIds(selectedEntries.map((entry) => entry.id))}
                >
                  移动到分组
                </Button>
              </div>
            </div>
          )}

          {loading ? (
            <LoadingSpinner size={32} label="加载中..." className="py-20" />
          ) : grouped.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-gray-400">
              <Shield size={48} className="mb-4 opacity-40" />
              <p className="text-base font-medium text-gray-700 dark:text-gray-300 mb-1">
                {entries.length === 0 ? "暂无本地导航或密码记录" : "没有匹配的条目"}
              </p>
              <p className="text-xs mb-4 text-center max-w-md">
                支持集中管理内部网址、访问账密与隐私备注（如支付密码），所有敏感字段在本地经 Argon2id + AES-256-GCM 加密存储
              </p>
              {entries.length === 0 ? (
                <Button onClick={() => setEditingEntry({ entry: null })} variant="primary" size="sm">
                  <Plus size={15} className="mr-1" /> 新建第一条记录
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    setTab("all");
                    clearFilters();
                  }}
                  variant="secondary"
                  size="sm"
                >
                  清空筛选条件
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {!hasListFilters && !batchMode && (
                <TunnelGroupsToolbar
                  groupCount={grouped.length}
                  allExpanded={allExpanded}
                  onExpandAll={() => setExpandedGroups(new Set(groupNames))}
                  onCollapseAll={() => setExpandedGroups(new Set())}
                />
              )}

              {grouped.map((grp, groupIndex) => {
                const isExpanded = batchMode || hasListFilters || expandedGroups.has(grp.name);
                return (
                  <div key={grp.name} className="space-y-3">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                      <TunnelGroupHeader
                        name={grp.name}
                        count={grp.items.length}
                        activeCount={0}
                        expanded={isExpanded}
                        index={groupIndex}
                        total={canReorderGroups ? grouped.length : 1}
                        isDragOver={
                          draggingGroup !== null &&
                          draggingGroup !== grp.name &&
                          dragOverGroup === grp.name
                        }
                        onToggle={hasListFilters || batchMode ? undefined : () => toggleGroup(grp.name)}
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
                      {!batchMode && <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => setEditingEntry({ entry: null, group: grp.name })}
                        aria-label={`在「${grp.name}」新建条目`}
                        title={`在「${grp.name}」新建条目`}
                      >
                        <Plus size={14} />
                      </Button>}
                    </div>

                    {isExpanded && (
                      <div className="space-y-2.5 pl-2">
                        {grp.items.map((item, idx) => {
                          const canReorder = canReorderGroups && grp.items.length > 1;
                          const isItemDragOver =
                            draggingItem?.group === grp.name &&
                            draggingItem.id !== item.id &&
                            dragOverItemId === item.id;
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
                              key={item.id}
                              draggable={canReorder}
                              onDragStart={(e) => {
                                if (!canReorder) return;
                                e.stopPropagation();
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", item.id);
                                setDraggingItem({ group: grp.name, id: item.id });
                              }}
                              onDragOver={(e) => {
                                if (canReorder && draggingItem?.group === grp.name) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  if (dragOverItemId !== item.id) setDragOverItemId(item.id);
                                }
                              }}
                              onDragLeave={() => {
                                if (dragOverItemId === item.id) setDragOverItemId(null);
                              }}
                              onDrop={(e) => {
                                if (!canReorder || draggingItem?.group !== grp.name) return;
                                e.preventDefault();
                                e.stopPropagation();
                                const fromIdx = grp.items.findIndex(
                                  (x) => x.id === draggingItem.id,
                                );
                                if (fromIdx >= 0 && fromIdx !== idx) {
                                  moveMember(fromIdx, idx);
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
                                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                  {batchMode && (
                                    <input
                                      type="checkbox"
                                      checked={selectedIds.has(item.id)}
                                      aria-label={`选择「${item.title}」`}
                                      onChange={(event) => {
                                        const checked = event.target.checked;
                                        setSelectedIds((current) => {
                                          const next = new Set(current);
                                          if (checked) next.add(item.id);
                                          else next.delete(item.id);
                                          return next;
                                        });
                                      }}
                                      className="mt-2 size-4 shrink-0 accent-blue-600"
                                    />
                                  )}
                                  {canReorder && (
                                    <ItemReorderControls
                                      index={idx}
                                      total={grp.items.length}
                                      onMoveUp={() => moveMember(idx, idx - 1)}
                                      onMoveDown={() => moveMember(idx, idx + 1)}
                                    />
                                  )}

                                  <div
                                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                                      item.kind === "bookmark"
                                        ? "bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400"
                                        : "bg-amber-50 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400"
                                    }`}
                                  >
                                    {item.kind === "bookmark" ? (
                                      <Globe size={16} />
                                    ) : (
                                      <KeyRound size={16} />
                                    )}
                                  </div>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <h4 className="font-semibold text-sm text-gray-900 dark:text-white truncate">
                                        {item.title}
                                      </h4>
                                      {item.hasSecret && (
                                        <span
                                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                            item.lockMode === "custom"
                                              ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                                              : "bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300"
                                          }`}
                                        >
                                          <Lock size={10} />
                                          {item.lockMode === "custom" ? "独立密码" : "全局加密"}
                                        </span>
                                      )}
                                      {[...new Set(item.tags)].map((tag) => (
                                        <button
                                          key={tag}
                                          type="button"
                                          onClick={() => setTagFilter((current) => current === tag ? "" : tag)}
                                          aria-pressed={tagFilter === tag}
                                          title={`按标签「${tag}」筛选`}
                                          className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                                            tagFilter === tag
                                              ? "bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300"
                                              : "bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-blue-900/30 dark:hover:text-blue-400"
                                          }`}
                                        >
                                          #{tag}
                                        </button>
                                      ))}
                                    </div>

                                    {item.url && (
                                      <div className="mt-1 flex items-center gap-1.5 max-w-full">
                                        <button
                                          type="button"
                                          onClick={() => handleOpenUrl(item.url!)}
                                          className="inline-flex items-center gap-1 text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline min-w-0 truncate"
                                          title={`在浏览器中打开 ${item.url}`}
                                        >
                                          <span className="truncate">{item.url}</span>
                                          <ExternalLink size={11} className="shrink-0" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyUrl(item.url!)}
                                          className="p-0.5 rounded text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 shrink-0"
                                          title="复制链接"
                                        >
                                          <Copy size={11} />
                                        </button>
                                      </div>
                                    )}

                                    {item.note && (
                                      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 line-clamp-2">
                                        {item.note}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {!batchMode && <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleFavorite(item)}
                                    className={`p-1.5 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 ${
                                      item.isFavorite ? "text-amber-400" : "text-gray-300 dark:text-gray-600"
                                    }`}
                                    title={item.isFavorite ? "取消收藏" : "收藏"}
                                  >
                                    <Star size={15} fill={item.isFavorite ? "currentColor" : "none"} />
                                  </button>

                                  {item.hasSecret && (
                                    <>
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => handleReveal(item)}
                                        title="查看加密账密与隐私备注"
                                      >
                                        <Eye size={13} className="mr-1" />
                                        查看敏感信息
                                      </Button>
                                      <button
                                        type="button"
                                        onClick={() => handleQuickCopy(item, "username")}
                                        className="p-1.5 rounded-md text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                                        title="安全复制账号（跳过剪贴板历史）"
                                      >
                                        <User size={15} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleQuickCopy(item, "password")}
                                        className="p-1.5 rounded-md text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                                        title="安全复制密码（跳过剪贴板历史）"
                                      >
                                        <Copy size={15} />
                                      </button>
                                    </>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => handleEditEntry(item)}
                                    className="p-1.5 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
                                    title="编辑"
                                  >
                                    <Pencil size={15} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(item)}
                                    className="p-1.5 rounded-md text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                                    title="删除"
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                </div>}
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

      {editingEntry && (
        <VaultEntryDialog
          initial={editingEntry.entry}
          initialGroup={editingEntry.group}
          initialSecret={editingEntry.secret}
          oldCustomPassword={editingEntry.oldCustomPassword}
          groups={groups}
          hasMasterPassword={status.hasMasterPassword}
          globalUnlocked={status.unlocked}
          authenticating={authModal !== null || customPrompt !== null}
          onRequestGlobalUnlock={() =>
            setAuthModal(status.hasMasterPassword ? "unlock" : "setup")
          }
          onUnlockExisting={() => {
            if (editingEntry.entry) void unlockExistingForEdit(editingEntry.entry);
          }}
          onClose={() => setEditingEntry(null)}
          onSave={handleSaveEntry}
        />
      )}

      {authModal && (
        <MasterPasswordModal
          mode={authModal}
          status={status}
          onClose={() => {
            setAuthModal(null);
            setPendingAfterUnlock(null);
          }}
          onSuccess={(nextStatus, didReset) => {
            setStatus(nextStatus);
            setAuthModal(null);
            if (didReset) {
              setRevealed(null);
              setEditingEntry(null);
              setPendingAfterUnlock(null);
              void refreshAll();
              return;
            }
            const cb = pendingAfterUnlock;
            setPendingAfterUnlock(null);
            cb?.();
          }}
        />
      )}

      {customPrompt && (
        <CustomPasswordPrompt
          title={`验证「${customPrompt.entry.title}」的独立密码`}
          subtitle="该条目开启了独立二级密码保护，需输入此条目的独立密码后才能解密。"
          onCancel={() => setCustomPrompt(null)}
          onConfirm={handleCustomPasswordSubmit}
        />
      )}

      {revealed && (
        <VaultSecretModal
          entry={revealed.entry}
          secret={revealed.secret}
          customPassword={revealed.customPassword}
          onClose={() => setRevealed(null)}
          onEditWithSecret={() => {
            const target = revealed;
            setRevealed(null);
            setEditingEntry({
              entry: target.entry,
              secret: target.secret,
              oldCustomPassword: target.customPassword,
            });
          }}
        />
      )}

      {batchMoveIds && (
        <VaultBatchMoveDialog
          count={batchMoveIds.length}
          groups={groups}
          onClose={() => setBatchMoveIds(null)}
          onMove={handleBatchMove}
        />
      )}
    </div>
  );
}
