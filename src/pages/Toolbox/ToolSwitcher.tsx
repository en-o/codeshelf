import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Search, Star, X } from "lucide-react";
import { useUiStore } from "@/stores/uiStore";
import type { ToolType } from "@/types/toolbox";
import { TOOL_CATALOG, type ToolCatalogItem } from "./toolCatalog";
import { readPinnedTools, readRecentTools } from "./toolPrefs";
import { IS_MAC } from "@/utils/platform";

interface FlatItem {
  tool: ToolCatalogItem;
  section: "pinned" | "recent" | "all" | "result";
}

const SECTION_TITLES: Record<FlatItem["section"], string> = {
  pinned: "⭐ 置顶",
  recent: "🕘 最近使用",
  all: "全部工具",
  result: "搜索结果",
};

/**
 * 工具内的「工具切换器」：把工具标题变成下拉入口，不用回首页就能直达别的工具。
 * 切换走 `navigateToTool`，与托盘 / 命令面板同一条路径（工具箱页负责记录最近使用与历史）。
 */
export function ToolSwitcher({
  currentId,
  children,
}: {
  currentId: ToolType;
  children: React.ReactNode;
}) {
  const navigateToTool = useUiStore((s) => s.navigateToTool);
  const showCommandPalette = useUiStore((s) => s.showCommandPalette);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [prefs, setPrefs] = useState<{ pinned: ToolType[]; recent: ToolType[] }>({
    pinned: [],
    recent: [],
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  function openPanel() {
    setRect(triggerRef.current?.getBoundingClientRect() ?? null);
    // 每次打开都重新读取：置顶/最近可能刚在别处变过
    setPrefs({ pinned: readPinnedTools(), recent: readRecentTools() });
    setQuery("");
    setActiveIndex(0);
    setOpen(true);
  }

  function closePanel() {
    setOpen(false);
  }

  const items = useMemo<FlatItem[]>(() => {
    const byId = (id: ToolType) => TOOL_CATALOG.find((t) => t.id === id);
    const q = query.trim().toLowerCase();
    if (q) {
      return TOOL_CATALOG.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.keywords.toLowerCase().includes(q)
      ).map((tool) => ({ tool, section: "result" as const }));
    }
    const pinned = prefs.pinned.map(byId).filter((t): t is ToolCatalogItem => !!t);
    const recent = prefs.recent
      .filter((id) => !prefs.pinned.includes(id))
      .map(byId)
      .filter((t): t is ToolCatalogItem => !!t);
    return [
      ...pinned.map((tool) => ({ tool, section: "pinned" as const })),
      ...recent.map((tool) => ({ tool, section: "recent" as const })),
      ...TOOL_CATALOG.map((tool) => ({ tool, section: "all" as const })),
    ];
  }, [query, prefs]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-switch-idx="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  function choose(tool: ToolCatalogItem) {
    closePanel();
    if (tool.id !== currentId) navigateToTool(tool.id);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePanel();
      return;
    }
    if (items.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = items[activeIndex];
      if (target) choose(target.tool);
    }
  }

  // 全局命令面板打开时自动收起工具切换器，避免双层弹窗重叠
  useEffect(() => {
    if (showCommandPalette && open) setOpen(false);
  }, [showCommandPalette, open]);

  // 面板固定在触发按钮下方；窗口缩放或全局按 Esc 时直接收起
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onGlobalKeyDown);
    };
  }, [open]);

  const panelLeft = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - 368)) : 8;
  const panelTop = rect ? rect.bottom + 6 : 48;

  let lastSection: FlatItem["section"] | null = null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? closePanel() : openPanel())}
        title={`切换工具（${IS_MAC ? "⌘K" : "Ctrl+K"} 也可搜索全部）`}
        className="inline-flex items-center gap-1.5 px-2 py-1 -mx-1 rounded-lg text-left hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
      >
        {children}
        <ChevronDown
          size={15}
          className={`text-gray-400 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open &&
        createPortal(
          <div className="fixed inset-0 z-[60]" onClick={closePanel}>
            <div
              className="absolute w-[360px] max-w-[calc(100vw-16px)] rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-2xl overflow-hidden"
              style={{ left: panelLeft, top: panelTop }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100 dark:border-gray-800">
                <Search size={14} className="text-gray-400 shrink-0" />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder="搜索工具…"
                  className="flex-1 bg-transparent text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    title="清空搜索"
                    className="p-0.5 rounded text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div ref={listRef} className="max-h-[52vh] overflow-y-auto py-1 silent-scroll">
                {items.length === 0 ? (
                  <div className="py-8 text-center text-xs text-gray-400">没有匹配的工具</div>
                ) : (
                  items.map((item, index) => {
                    const showTitle = item.section !== lastSection;
                    lastSection = item.section;
                    const Icon = item.tool.icon;
                    const isCurrent = item.tool.id === currentId;
                    const active = index === activeIndex;
                    return (
                      <div key={`${item.section}:${item.tool.id}`}>
                        {showTitle && (
                          <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-gray-400 dark:text-gray-500">
                            {SECTION_TITLES[item.section]}
                          </div>
                        )}
                        <button
                          type="button"
                          data-switch-idx={index}
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={() => choose(item.tool)}
                          className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left transition-colors ${
                            active
                              ? "bg-blue-50 dark:bg-blue-900/30"
                              : "hover:bg-gray-50 dark:hover:bg-gray-800/60"
                          }`}
                        >
                          <span
                            className={`${item.tool.color} w-5 h-5 rounded-md flex items-center justify-center text-white shrink-0`}
                          >
                            <Icon size={12} />
                          </span>
                          <span
                            className={`flex-1 min-w-0 truncate text-sm ${
                              isCurrent
                                ? "font-semibold text-blue-600 dark:text-blue-400"
                                : "text-gray-800 dark:text-gray-100"
                            }`}
                          >
                            {item.tool.name}
                          </span>
                          {item.tool.beta && (
                            <span className="text-[10px] text-orange-500">Beta</span>
                          )}
                          {item.section === "pinned" && (
                            <Star size={11} className="text-amber-400 shrink-0" fill="currentColor" />
                          )}
                          {isCurrent && (
                            <span className="text-[10px] text-blue-500 shrink-0">当前</span>
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex items-center justify-between px-3 py-1.5 border-t border-gray-100 dark:border-gray-800 text-[11px] text-gray-400 bg-gray-50/70 dark:bg-gray-800/40">
                <span>↑↓ 选择　↵ 切换　Esc 关闭</span>
                <span>{IS_MAC ? "⌘[ / ⌘]" : "Alt+← / →"} 前后切换</span>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
