import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import type { ApiEndpoint, ApiGroup } from "@/types";

const METHOD_FILTERS = ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"] as const;

function methodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "bg-green-100 dark:bg-green-950 text-green-700 dark:text-green-300";
    case "DELETE":
      return "bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300";
    case "HEAD":
    case "OPTIONS":
    case "TRACE":
      return "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300";
    default:
      return "bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300";
  }
}

interface EndpointPickerDialogProps {
  open: boolean;
  groups: ApiGroup[];
  endpoints: ApiEndpoint[];
  initialSelected: string[];
  onCancel: () => void;
  onConfirm: (selectedIds: string[]) => void;
}

export function EndpointPickerDialog({
  open,
  groups,
  endpoints,
  initialSelected,
  onCancel,
  onConfirm,
}: EndpointPickerDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>("ALL");
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setSelected(new Set(initialSelected));
      setSearch("");
      setMethodFilter("ALL");
    }
    prevOpenRef.current = open;
  }, [open, initialSelected]);

  const groupNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) map.set(g.id, g.name);
    return map;
  }, [groups]);

  const filteredEndpoints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return endpoints.filter((ep) => {
      if (methodFilter !== "ALL" && ep.method.toUpperCase() !== methodFilter) return false;
      if (!q) return true;
      const gName = ep.groupId ? (groupNameMap.get(ep.groupId) ?? "") : "";
      return (
        ep.name.toLowerCase().includes(q) ||
        ep.url.toLowerCase().includes(q) ||
        (ep.description ?? "").toLowerCase().includes(q) ||
        gName.toLowerCase().includes(q)
      );
    });
  }, [endpoints, search, methodFilter, groupNameMap]);

  const grouped = useMemo(() => {
    const byGroup = new Map<string, ApiEndpoint[]>();
    const orphans: ApiEndpoint[] = [];
    for (const ep of filteredEndpoints) {
      if (ep.groupId) {
        if (!byGroup.has(ep.groupId)) byGroup.set(ep.groupId, []);
        byGroup.get(ep.groupId)!.push(ep);
      } else {
        orphans.push(ep);
      }
    }
    return { byGroup, orphans };
  }, [filteredEndpoints]);

  if (!open) return null;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleGroup(groupId: string, allChecked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      const list = grouped.byGroup.get(groupId) ?? [];
      if (allChecked) list.forEach((e) => next.delete(e.id));
      else list.forEach((e) => next.add(e.id));
      return next;
    });
  }

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onCancel}>
      <div
        className="bg-white rounded-lg w-[560px] max-w-[92vw] max-h-[80vh] flex flex-col border border-gray-200 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
          <div className="text-sm font-semibold">选择接口（已选 {selected.size}）</div>
          <button className="text-gray-400 hover:text-gray-700" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>

        <div className="px-4 py-2 border-b border-gray-200 flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              className="w-full pl-7 pr-6 py-1 text-xs border border-gray-200 rounded-lg outline-none focus:border-blue-400"
              placeholder="搜索接口名称、URL、描述或分组..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                onClick={() => setSearch("")}
                title="清空搜索"
              >
                <X size={11} />
              </button>
            )}
          </div>
          <select
            className="px-2 py-1 text-xs border border-gray-200 rounded-lg"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
          >
            {METHOD_FILTERS.map((m) => (
              <option key={m} value={m}>
                {m === "ALL" ? "全部方法" : m}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 overflow-auto px-4 py-3 text-xs space-y-3">
          {groups.map((g) => {
            const list = grouped.byGroup.get(g.id) ?? [];
            if (list.length === 0) return null;
            const allChecked = list.every((e) => selected.has(e.id));
            return (
              <div key={g.id} className="border border-gray-200 rounded p-2">
                <label className="flex items-center gap-2 mb-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={() => toggleGroup(g.id, allChecked)}
                  />
                  <span className="font-semibold">{g.name}</span>
                  <span className="text-[10px] text-gray-400 font-mono truncate">{g.baseUrl}</span>
                </label>
                <div className="space-y-1 pl-5">
                  {list.map((ep) => (
                    <label
                      key={ep.id}
                      className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800 rounded px-1 py-0.5"
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(ep.id)}
                        onChange={() => toggle(ep.id)}
                      />
                      <span className={`font-mono px-1 rounded text-[10px] ${methodBadgeClass(ep.method)}`}>
                        {ep.method}
                      </span>
                      <span className="flex-1 truncate">{ep.name}</span>
                      <span className="text-gray-400 font-mono text-[10px] truncate">{ep.url}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}

          {grouped.orphans.length > 0 && (
            <div className="border border-gray-200 rounded p-2">
              <div className="font-semibold mb-1">独立接口</div>
              <div className="space-y-1 pl-1">
                {grouped.orphans.map((ep) => (
                  <label
                    key={ep.id}
                    className="flex items-center gap-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800 rounded px-1 py-0.5"
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(ep.id)}
                      onChange={() => toggle(ep.id)}
                    />
                    <span className={`font-mono px-1 rounded text-[10px] ${methodBadgeClass(ep.method)}`}>
                      {ep.method}
                    </span>
                    <span className="flex-1 truncate">{ep.name}</span>
                    <span className="text-gray-400 font-mono text-[10px] truncate">{ep.url}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {endpoints.length === 0 && (
            <div className="text-gray-400">接口库为空，先去"接口库"里新建</div>
          )}
          {endpoints.length > 0 && filteredEndpoints.length === 0 && (
            <div className="text-gray-400">无匹配的接口</div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t border-gray-200">
          <button
            className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-800"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded-lg hover:bg-blue-600 flex items-center gap-1"
            onClick={() => onConfirm(Array.from(selected))}
          >
            <Check size={12} /> 确认
          </button>
        </div>
      </div>
    </div>
  );
}
