import { useEffect, useMemo, useRef, useState } from "react";
import {
  ClipboardList,
  Compass,
  FolderGit2,
  Keyboard,
  Moon,
  PanelLeft,
  Search,
  Sun,
  Wrench,
  X,
} from "lucide-react";
import { useUiStore, type PageType } from "@/stores/uiStore";
import { useProjectsStore } from "@/stores/projectsStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { TOOL_CATALOG } from "@/pages/Toolbox/toolCatalog";
import { readPinnedTools, readRecentTools } from "@/pages/Toolbox/toolPrefs";
import { IS_MAC } from "@/utils/platform";

interface PaletteItem {
  id: string;
  group: "项目" | "工具箱" | "页面" | "快捷操作";
  title: string;
  subtitle?: string;
  keywords: string;
  badge?: string;
  renderIcon: () => React.ReactNode;
  run: () => void;
}

const PAGE_ENTRIES: { id: PageType; title: string; subtitle: string; keywords: string }[] = [
  { id: "shelf", title: "📖 书架", subtitle: "本地项目列表与管理", keywords: "shelf project 书架 项目" },
  { id: "dashboard", title: "📊 统计", subtitle: "提交热力图与开发统计", keywords: "dashboard stats 统计 仪表盘" },
  { id: "chat", title: "💬 AI 对话", subtitle: "本地 AI 编程与项目助手", keywords: "chat ai 对话 助手" },
  { id: "apiChat", title: "🧪 接口测试", subtitle: "API 接口调试与对话", keywords: "api http rest 接口 测试" },
  { id: "aiProviders", title: "✨ AI 模型", subtitle: "管理 AI 供应商与模型配置", keywords: "provider model openai claude 模型 供应商" },
  { id: "workflows", title: "⚡ 流程", subtitle: "多步骤 AI 自动化流程", keywords: "workflow 流程 工作流" },
  { id: "toolbox", title: "🧰 工具箱首页", subtitle: "浏览全部 14 个开发工具", keywords: "toolbox tools 工具箱" },
  { id: "settings", title: "⚙️ 设置", subtitle: "外观、编辑器、终端、快捷键与存储", keywords: "settings config 设置 外观 快捷键" },
];

export function CommandPalette() {
  const open = useUiStore((s) => s.showCommandPalette);
  const setOpen = useUiStore((s) => s.setShowCommandPalette);
  const toggleOpen = useUiStore((s) => s.toggleCommandPalette);
  const setCurrentPage = useUiStore((s) => s.setCurrentPage);
  const navigateToTool = useUiStore((s) => s.navigateToTool);
  const requestToolboxHome = useUiStore((s) => s.requestToolboxHome);
  const toggleClipboardQuickAccess = useUiStore((s) => s.toggleClipboardQuickAccess);
  const toggleShortcutQuickLookup = useUiStore((s) => s.toggleShortcutQuickLookup);

  const projects = useProjectsStore((s) => s.projects);
  const setSelectedProjectId = useProjectsStore((s) => s.setSelectedProjectId);

  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 全局 Cmd+K / Ctrl+K 呼出或关闭
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        toggleOpen();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [toggleOpen]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();

    const pageItems: PaletteItem[] = PAGE_ENTRIES.map((p) => ({
      id: `page:${p.id}`,
      group: "页面",
      title: p.title,
      subtitle: p.subtitle,
      keywords: `${p.title} ${p.subtitle} ${p.keywords}`.toLowerCase(),
      renderIcon: () => <Compass size={15} className="text-blue-500" />,
      run: () => {
        if (p.id === "toolbox") {
          requestToolboxHome();
        } else {
          setCurrentPage(p.id);
        }
      },
    }));

    const pinnedSet = new Set(readPinnedTools());
    const recentOrder = new Map(readRecentTools().map((id, i) => [id, i]));
    const orderedTools = [...TOOL_CATALOG].sort((a, b) => {
      const ap = pinnedSet.has(a.id);
      const bp = pinnedSet.has(b.id);
      if (ap !== bp) return ap ? -1 : 1;
      const ar = recentOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const br = recentOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (ar !== br) return ar - br;
      return 0;
    });

    const toolItems: PaletteItem[] = orderedTools.map((t) => {
      const Icon = t.icon;
      const badge = pinnedSet.has(t.id) ? "★ 置顶" : t.beta ? "Beta" : undefined;
      return {
        id: `tool:${t.id}`,
        group: "工具箱",
        title: t.name,
        subtitle: t.description,
        badge,
        keywords: `${t.name} ${t.description} ${t.keywords}`.toLowerCase(),
        renderIcon: () => (
          <span
            className={`${t.color} w-6 h-6 rounded-md flex items-center justify-center text-white shrink-0`}
          >
            <Icon size={13} />
          </span>
        ),
        run: () => navigateToTool(t.id),
      };
    });

    const sortedProjects = [...projects].sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      const at = a.lastOpened ? new Date(a.lastOpened).getTime() : 0;
      const bt = b.lastOpened ? new Date(b.lastOpened).getTime() : 0;
      if (at !== bt) return bt - at;
      return a.name.localeCompare(b.name);
    });

    const projectCandidates = q ? sortedProjects : sortedProjects.slice(0, 6);
    const projectItems: PaletteItem[] = projectCandidates.map((proj) => ({
      id: `project:${proj.id}`,
      group: "项目",
      title: proj.name,
      subtitle: proj.path,
      badge: proj.isFavorite ? "★" : proj.tags[0],
      keywords: `${proj.name} ${proj.path} ${proj.tags.join(" ")} ${(proj.labels || []).join(" ")}`.toLowerCase(),
      renderIcon: () => <FolderGit2 size={15} className="text-emerald-500" />,
      run: () => {
        setSelectedProjectId(proj.id);
        setCurrentPage("shelf");
      },
    }));

    const actionItems: PaletteItem[] = [
      {
        id: "action:toggle-theme",
        group: "快捷操作",
        title: theme === "dark" ? "切换到浅色主题" : "切换到深色主题",
        subtitle: "立即切换全局明暗主题并保存",
        keywords: "theme dark light 主题 深色 浅色 夜间",
        renderIcon: () =>
          theme === "dark" ? (
            <Sun size={15} className="text-amber-500" />
          ) : (
            <Moon size={15} className="text-indigo-500" />
          ),
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      {
        id: "action:toggle-sidebar",
        group: "快捷操作",
        title: sidebarCollapsed ? "展开左侧导航栏" : "收起左侧导航栏",
        subtitle: IS_MAC ? "快捷键 ⌘B" : "快捷键 Ctrl+B",
        keywords: "sidebar nav collapse expand 侧边栏 导航",
        renderIcon: () => <PanelLeft size={15} className="text-gray-500" />,
        run: () => setSidebarCollapsed(!sidebarCollapsed),
      },
      {
        id: "action:clipboard-popup",
        group: "快捷操作",
        title: "打开剪贴板速查浮窗",
        subtitle: "快速搜索并粘贴最近复制的内容",
        keywords: "clipboard paste 剪贴板 速查",
        renderIcon: () => <ClipboardList size={15} className="text-teal-500" />,
        run: () => toggleClipboardQuickAccess(),
      },
      {
        id: "action:shortcut-popup",
        group: "快捷操作",
        title: "打开快捷键速查浮窗",
        subtitle: "搜索常用快捷键备忘",
        keywords: "shortcut keymap 快捷键 速查",
        renderIcon: () => <Keyboard size={15} className="text-amber-500" />,
        run: () => toggleShortcutQuickLookup(),
      },
    ];

    const combined = q
      ? [...toolItems, ...projectItems, ...pageItems, ...actionItems]
      : [...projectItems, ...toolItems, ...pageItems, ...actionItems];

    if (!q) return combined;

    const terms = q.split(/\s+/).filter(Boolean);
    return combined
      .filter((item) => terms.every((t) => item.keywords.includes(t)))
      .slice(0, 24);
  }, [
    open,
    query,
    projects,
    theme,
    sidebarCollapsed,
    setCurrentPage,
    navigateToTool,
    requestToolboxHome,
    setSelectedProjectId,
    setTheme,
    setSidebarCollapsed,
    toggleClipboardQuickAccess,
    toggleShortcutQuickLookup,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-palette-idx="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open) return null;

  function handleSelect(item: PaletteItem) {
    setOpen(false);
    item.run();
  }

  function handleInputKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (allItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % allItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + allItems.length) % allItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = allItems[activeIndex];
      if (target) handleSelect(target);
    }
  }

  // 按 group 分组同时保留全局索引用于键盘导航
  const grouped: { group: PaletteItem["group"]; entries: { item: PaletteItem; index: number }[] }[] = [];
  allItems.forEach((item, index) => {
    let bucket = grouped.find((g) => g.group === item.group);
    if (!bucket) {
      bucket = { group: item.group, entries: [] };
      grouped.push(bucket);
    }
    bucket.entries.push({ item, index });
  });

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] bg-black/45 backdrop-blur-[2px] px-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-gray-100 dark:border-gray-800">
          <Search size={17} className="text-gray-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索项目、工具箱工具、页面或快捷操作…"
            className="flex-1 bg-transparent text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="p-1 rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              title="清空"
            >
              <X size={14} />
            </button>
          )}
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-700">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[54vh] overflow-y-auto py-2 silent-scroll">
          {allItems.length === 0 ? (
            <div className="py-12 text-center text-sm text-gray-400 flex flex-col items-center gap-2">
              <Wrench size={24} className="opacity-40" />
              <span>没有匹配的项目、工具或操作</span>
            </div>
          ) : (
            grouped.map(({ group, entries }) => (
              <div key={group} className="mb-1.5 last:mb-0">
                <div className="px-4 py-1 text-[11px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">
                  {group}
                </div>
                {entries.map(({ item, index }) => {
                  const active = index === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-palette-idx={index}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => handleSelect(item)}
                      className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${
                        active
                          ? "bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                          : "text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800/60"
                      }`}
                    >
                      <div className="w-6 h-6 flex items-center justify-center shrink-0">
                        {item.renderIcon()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-medium truncate">{item.title}</span>
                          {item.badge && (
                            <span className="px-1.5 py-0.2 rounded text-[10px] bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 shrink-0">
                              {item.badge}
                            </span>
                          )}
                        </div>
                        {item.subtitle && (
                          <p className="text-xs text-gray-400 dark:text-gray-500 truncate">
                            {item.subtitle}
                          </p>
                        )}
                      </div>
                      {active && (
                        <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-white dark:bg-gray-800 text-gray-400 border border-gray-200 dark:border-gray-700 shrink-0">
                          ↵
                        </kbd>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 border-t border-gray-100 dark:border-gray-800 text-[11px] text-gray-400 bg-gray-50/70 dark:bg-gray-800/40">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>↵ 打开</span>
            <span>ESC 关闭</span>
          </div>
          <span>{IS_MAC ? "⌘K" : "Ctrl+K"} 随时呼出</span>
        </div>
      </div>
    </div>
  );
}
