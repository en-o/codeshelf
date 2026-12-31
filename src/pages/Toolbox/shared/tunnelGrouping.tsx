import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  GripVertical,
} from "lucide-react";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";

export interface GroupableTunnel {
  id: string;
  group: string;
  status: string;
  sortOrder?: number;
  createdAt: string;
}

export interface OrderedTunnelGroup<T extends GroupableTunnel> {
  name: string;
  items: T[];
  activeCount: number;
}

/**
 * 按持久化分组顺序 + 组内 sortOrder 排序，避免 2 秒轮询刷新时分组或成员顺序抖动。
 * - 已记录在 `groupOrder` 中的分组按记录顺序排列；
 * - 未记录的新分组：默认分组靠前，其余按名称自然排序，排在已知顺序之后；
 * - 组内成员按 `sortOrder` 升序，再按 `createdAt` 和 `id` 兜底。
 */
export function buildOrderedTunnelGroups<T extends GroupableTunnel>(
  items: T[],
  groupOrder: string[],
): OrderedTunnelGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const g = item.group || DEFAULT_SSH_GROUP;
    let bucket = map.get(g);
    if (!bucket) {
      bucket = [];
      map.set(g, bucket);
    }
    bucket.push(item);
  }

  const orderIndex = new Map<string, number>();
  groupOrder.forEach((name, idx) => {
    if (!orderIndex.has(name)) orderIndex.set(name, idx);
  });

  const names = Array.from(map.keys()).sort((a, b) => {
    const ia = orderIndex.get(a);
    const ib = orderIndex.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    if (a === DEFAULT_SSH_GROUP) return -1;
    if (b === DEFAULT_SSH_GROUP) return 1;
    return a.localeCompare(b);
  });

  return names.map((name) => {
    const list = [...(map.get(name) ?? [])].sort((a, b) => {
      const oa = a.sortOrder ?? 0;
      const ob = b.sortOrder ?? 0;
      if (oa !== ob) return oa - ob;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    });
    const activeCount = list.filter((x) => x.status !== "stopped").length;
    return { name, items: list, activeCount };
  });
}

export function moveArrayItem<T>(list: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

interface TunnelGroupsToolbarProps {
  groupCount: number;
  allExpanded: boolean;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

export function TunnelGroupsToolbar({
  groupCount,
  allExpanded,
  onExpandAll,
  onCollapseAll,
}: TunnelGroupsToolbarProps) {
  if (groupCount === 0) return null;
  return (
    <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400 px-1">
      <span>共 {groupCount} 个分组 · 支持上下移动或拖拽调整分组与成员顺序</span>
      <button
        type="button"
        onClick={allExpanded ? onCollapseAll : onExpandAll}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 transition-colors"
      >
        {allExpanded ? (
          <>
            <ChevronsDownUp size={13} />
            全部收起
          </>
        ) : (
          <>
            <ChevronsUpDown size={13} />
            全部展开
          </>
        )}
      </button>
    </div>
  );
}

interface TunnelGroupHeaderProps {
  name: string;
  count: number;
  activeCount: number;
  expanded: boolean;
  index: number;
  total: number;
  isDragOver?: boolean;
  onToggle?: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}

export function TunnelGroupHeader({
  name,
  count,
  activeCount,
  expanded,
  index,
  total,
  isDragOver,
  onToggle,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: TunnelGroupHeaderProps) {
  return (
    <div
      draggable={total > 1}
      onDragStart={(e) => {
        // Safari / macOS WKWebView 必须在 dragstart 中设置 dataTransfer，否则不会启动拖拽
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `group:${name}`);
        onDragStart();
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 transition-colors ${
        isDragOver
          ? "border-blue-400 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-900/20"
          : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-800/70"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        disabled={!onToggle}
        aria-expanded={expanded}
        className="flex items-center gap-2 flex-1 min-w-0 text-left"
      >
        {total > 1 && (
          <span
            className="text-gray-300 dark:text-gray-600 cursor-grab active:cursor-grabbing flex-shrink-0"
            title="拖拽调整分组顺序"
          >
            <GripVertical size={14} />
          </span>
        )}
        {expanded ? (
          <ChevronDown size={16} className="text-gray-400 flex-shrink-0" />
        ) : (
          <ChevronRight size={16} className="text-gray-400 flex-shrink-0" />
        )}
        <Folder size={15} className="text-gray-400 flex-shrink-0" />
        <span className="text-sm font-semibold text-gray-800 dark:text-gray-200 truncate">
          {name}
        </span>
        <span className="text-xs text-gray-400 flex-shrink-0">{count}</span>
        {activeCount > 0 && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 flex-shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            {activeCount} 活跃
          </span>
        )}
      </button>

      {total > 1 && (
        <div
          className="flex items-center gap-0.5 flex-shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={index === 0}
            onClick={onMoveUp}
            className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:pointer-events-none"
            title="分组上移"
          >
            <ArrowUp size={13} />
          </button>
          <button
            type="button"
            disabled={index === total - 1}
            onClick={onMoveDown}
            className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:pointer-events-none"
            title="分组下移"
          >
            <ArrowDown size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

interface ItemReorderControlsProps {
  index: number;
  total: number;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

export function ItemReorderControls({
  index,
  total,
  onMoveUp,
  onMoveDown,
}: ItemReorderControlsProps) {
  if (total <= 1) return null;
  return (
    <div className="flex flex-col items-center gap-0.5 flex-shrink-0 mr-1">
      <button
        type="button"
        disabled={index === 0}
        onClick={onMoveUp}
        className="p-0.5 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-25 disabled:pointer-events-none"
        title="上移"
      >
        <ArrowUp size={12} />
      </button>
      <span
        className="text-gray-300 dark:text-gray-600 cursor-grab active:cursor-grabbing"
        title="拖拽调整顺序"
      >
        <GripVertical size={12} />
      </span>
      <button
        type="button"
        disabled={index === total - 1}
        onClick={onMoveDown}
        className="p-0.5 rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-25 disabled:pointer-events-none"
        title="下移"
      >
        <ArrowDown size={12} />
      </button>
    </div>
  );
}
