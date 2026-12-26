import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Clock, Radio, Search, Star, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { MacWindowControls } from "@/components/layout/MacWindowControls";
import { ToolPanelHeader } from "./ToolPanelHeader";
import { TOOL_CATALOG } from "./toolCatalog";
import type { ToolType } from "@/types/toolbox";

export { ToolPanelHeader };

const PINNED_TOOLS_KEY = "codeshelf.toolbox.pinnedTools";
const RECENT_TOOLS_KEY = "codeshelf.toolbox.recentTools";
const MAX_RECENT_TOOLS = 4;
const VALID_TOOL_IDS = new Set<string>(TOOL_CATALOG.map((t) => t.id));

function readStoredToolIds(key: string): ToolType[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is ToolType => typeof id === "string" && VALID_TOOL_IDS.has(id));
  } catch {
    return [];
  }
}

function writeStoredToolIds(key: string, ids: ToolType[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

// 14 个工具箱子页面全部按需懒加载，避免冷启一次性打包/解析 530KB+ 代码（含 qrcode 等重依赖）
const FileDownloader = lazy(() => import("./FileDownloader").then((m) => ({ default: m.FileDownloader })));
const NetworkDiagnostics = lazy(() => import("./NetworkDiagnostics").then((m) => ({ default: m.NetworkDiagnostics })));
const LocalService = lazy(() => import("./LocalService").then((m) => ({ default: m.LocalService })));
const SystemMonitor = lazy(() => import("./SystemMonitor").then((m) => ({ default: m.SystemMonitor })));
const ClaudeCodeManager = lazy(() => import("./ClaudeCodeManager").then((m) => ({ default: m.ClaudeCodeManager })));
const NetcatTool = lazy(() => import("./netcat"));
const ShortcutsMemo = lazy(() => import("./ShortcutsMemo").then((m) => ({ default: m.ShortcutsMemo })));
const ClipboardManager = lazy(() => import("./ClipboardManager").then((m) => ({ default: m.ClipboardManager })));
const DockerImageTool = lazy(() => import("./DockerImageTool").then((m) => ({ default: m.DockerImageTool })));
const SshTunnel = lazy(() => import("./SshTunnel").then((m) => ({ default: m.SshTunnel })));
const ReverseTunnel = lazy(() => import("./ReverseTunnel").then((m) => ({ default: m.ReverseTunnel })));
const ResumeGenerator = lazy(() => import("./ResumeGenerator").then((m) => ({ default: m.ResumeGenerator })));
const PairDrop = lazy(() => import("./PairDrop").then((m) => ({ default: m.PairDrop })));
const VaultTool = lazy(() => import("./Vault").then((m) => ({ default: m.VaultTool })));

export function ToolboxPage() {
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);
  const {
    toolboxDockerProjectName,
    toolboxDockerProjectPath,
    toolboxNavigateTarget,
    toolboxHomeSignal,
    clearToolboxDockerProject,
    clearToolboxNavigateTarget,
  } = useUiStore(
    useShallow((s) => ({
      toolboxDockerProjectName: s.toolboxDockerProjectName,
      toolboxDockerProjectPath: s.toolboxDockerProjectPath,
      toolboxNavigateTarget: s.toolboxNavigateTarget,
      toolboxHomeSignal: s.toolboxHomeSignal,
      clearToolboxDockerProject: s.clearToolboxDockerProject,
      clearToolboxNavigateTarget: s.clearToolboxNavigateTarget,
    }))
  );
  const [activeTool, setActiveTool] = useState<ToolType | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [pinnedIds, setPinnedIds] = useState<ToolType[]>(() => readStoredToolIds(PINNED_TOOLS_KEY));
  const [recentIds, setRecentIds] = useState<ToolType[]>(() => readStoredToolIds(RECENT_TOOLS_KEY));
  const lastHomeSignalRef = useRef(toolboxHomeSignal);

  function openTool(toolId: ToolType) {
    setActiveTool(toolId);
    setRecentIds((prev) => {
      const next = [toolId, ...prev.filter((id) => id !== toolId)].slice(0, MAX_RECENT_TOOLS);
      writeStoredToolIds(RECENT_TOOLS_KEY, next);
      return next;
    });
  }

  function togglePin(toolId: ToolType, e: React.MouseEvent) {
    e.stopPropagation();
    setPinnedIds((prev) => {
      const exists = prev.includes(toolId);
      const next = exists ? prev.filter((id) => id !== toolId) : [...prev, toolId];
      writeStoredToolIds(PINNED_TOOLS_KEY, next);
      return next;
    });
  }

  // 响应外部导航请求（如全局快捷键、命令面板）
  useEffect(() => {
    if (toolboxNavigateTarget) {
      openTool(toolboxNavigateTarget);
      clearToolboxNavigateTarget();
    }
  }, [toolboxNavigateTarget]);

  // 再次点击侧边栏「🧰 工具」时回到工具箱首页
  useEffect(() => {
    if (toolboxHomeSignal !== lastHomeSignalRef.current) {
      lastHomeSignalRef.current = toolboxHomeSignal;
      setActiveTool(null);
    }
  }, [toolboxHomeSignal]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const recentTools = useMemo(
    () =>
      recentIds
        .map((id) => TOOL_CATALOG.find((t) => t.id === id))
        .filter((t): t is (typeof TOOL_CATALOG)[number] => Boolean(t)),
    [recentIds]
  );

  // 过滤并按收藏置顶排序
  const filteredTools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = TOOL_CATALOG.filter(
      (tool) =>
        !q ||
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.keywords.toLowerCase().includes(q)
    );
    return [...matched].sort((a, b) => {
      const aPinned = pinnedSet.has(a.id);
      const bPinned = pinnedSet.has(b.id);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      return 0;
    });
  }, [searchQuery, pinnedSet]);

  // 渲染工具详情页
  const renderToolPanel = () => {
    switch (activeTool) {
      case "monitor":
        return <SystemMonitor onBack={() => setActiveTool(null)} />;
      case "downloader":
        return <FileDownloader onBack={() => setActiveTool(null)} />;
      case "server":
        return <LocalService onBack={() => setActiveTool(null)} />;
      case "docker":
        return (
          <DockerImageTool
            onBack={() => setActiveTool(null)}
            initialProjectPath={toolboxDockerProjectPath || undefined}
            initialProjectName={toolboxDockerProjectName || undefined}
            onInitialProjectConsumed={clearToolboxDockerProject}
          />
        );
      case "claude":
        return <ClaudeCodeManager onBack={() => setActiveTool(null)} />;
      case "netcat":
        return <NetcatToolPanel onBack={() => setActiveTool(null)} />;
      case "shortcuts":
        return <ShortcutsMemo onBack={() => setActiveTool(null)} />;
      case "clipboard":
        return <ClipboardManager onBack={() => setActiveTool(null)} />;
      case "resume":
        return <ResumeGenerator onBack={() => setActiveTool(null)} />;
      case "sshTunnel":
        return <SshTunnel onBack={() => setActiveTool(null)} />;
      case "reverseTunnel":
        return <ReverseTunnel onBack={() => setActiveTool(null)} />;
      case "pairdrop":
        return <PairDrop onBack={() => setActiveTool(null)} />;
      case "netdiag":
        return <NetworkDiagnostics onBack={() => setActiveTool(null)} />;
      case "vault":
        return <VaultTool onBack={() => setActiveTool(null)} />;
      default:
        return null;
    }
  };

  // 如果有选中的工具，显示工具面板
  if (activeTool) {
    // 统一铺不透明底：主窗口是 transparent（做圆角用），工具页某些状态（加载间隙、
    // 空列表、重连抖动、渲染兜底）内容区为空时会透出桌面（"变透明"）。这里兜一层
    // opaque 背景覆盖所有工具，避免逐个工具漏铺底色。
    return (
      <div className="h-full min-h-0 bg-white dark:bg-gray-900">
        <Suspense
          fallback={
            <div className="h-full flex items-center justify-center text-sm text-gray-400">
              加载工具中...
            </div>
          }
        >
          {renderToolPanel()}
        </Suspense>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-full">
      {/* 页面头部 */}
      <header className="re-header sticky top-0 z-20" data-tauri-drag-region>
        <span
          className="toggle"
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
        >
          ☰
        </span>

        <div className="flex items-center gap-2 mr-4" data-tauri-drag-region>
          <span className="text-lg font-semibold ml-2">🧰 工具箱</span>
        </div>

        {/* 搜索框 */}
        <div className="re-search-center" data-tauri-drag-region>
          <div className="re-search-box">
            <input
              type="text"
              placeholder="搜索工具（支持名称或关键词）…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchQuery("");
                } else if (e.key === "Enter" && filteredTools.length === 1) {
                  openTool(filteredTools[0].id);
                }
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                title="清空搜索"
              >
                <X size={15} />
              </button>
            ) : (
              <button type="button" tabIndex={-1}>
                <Search size={16} />
              </button>
            )}
          </div>
        </div>

        {/* 窗口控制 */}
        <div className="re-actions flex items-center gap-2">
          <MacWindowControls />
        </div>
      </header>

      {/* 主内容区域 */}
      <div className="flex-1 p-6 space-y-5">
        {/* 最近使用快捷条 */}
        {!searchQuery.trim() && recentTools.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-gray-400 dark:text-gray-500 mr-1">
              <Clock size={12} />
              最近使用
            </span>
            {recentTools.map((tool) => {
              const Icon = tool.icon;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => openTool(tool.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-blue-400 dark:hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  <span className={`${tool.color} w-4 h-4 rounded-full flex items-center justify-center text-white`}>
                    <Icon size={10} />
                  </span>
                  {tool.name}
                </button>
              );
            })}
          </div>
        )}

        {filteredTools.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-gray-400">
            <Search size={48} className="mb-4 opacity-50" />
            <p className="text-lg font-medium mb-2 text-gray-700 dark:text-gray-300">
              未找到匹配的工具
            </p>
            <p className="text-sm mb-3">尝试使用其他关键词搜索</p>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="re-btn text-xs"
            >
              清空搜索
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredTools.map((tool) => {
              const Icon = tool.icon;
              const isPinned = pinnedSet.has(tool.id);
              return (
                <div
                  key={tool.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openTool(tool.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openTool(tool.id);
                    }
                  }}
                  className="re-card relative p-5 text-left hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 group cursor-pointer"
                >
                  <button
                    type="button"
                    onClick={(e) => togglePin(tool.id, e)}
                    title={isPinned ? "取消置顶" : "置顶常用工具"}
                    className={`absolute top-3 right-3 p-1 rounded-md transition-opacity ${
                      isPinned
                        ? "text-amber-400 opacity-100 hover:bg-amber-50 dark:hover:bg-amber-900/20"
                        : "text-gray-300 dark:text-gray-600 opacity-0 group-hover:opacity-100 hover:text-amber-400 hover:bg-gray-100 dark:hover:bg-gray-800"
                    }`}
                  >
                    <Star size={14} fill={isPinned ? "currentColor" : "none"} />
                  </button>

                  <div className="flex items-start gap-4 pr-5">
                    <div
                      className={`${tool.color} w-12 h-12 rounded-xl flex items-center justify-center text-white shadow-lg group-hover:scale-110 transition-transform shrink-0`}
                    >
                      <Icon size={24} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-gray-900 dark:text-white mb-1 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                        {tool.name}
                        {tool.beta && (
                          <sup className="ml-1 text-[10px] font-medium text-orange-500 dark:text-orange-400">
                            Beta
                          </sup>
                        )}
                      </h3>
                      <p className="text-sm text-gray-500 dark:text-gray-400 line-clamp-2">
                        {tool.description}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// Netcat 工具面板
function NetcatToolPanel({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-col h-full">
      <ToolPanelHeader title="Netcat" icon={Radio} onBack={onBack} beta />
      <div className="flex-1 overflow-hidden">
        <NetcatTool />
      </div>
    </div>
  );
}
