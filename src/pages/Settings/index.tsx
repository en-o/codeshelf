import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import {
  Monitor,
  Code,
  Terminal,
  Search,
  Tag,
  Download,
  Info,
  Keyboard,
  Link2,
  Server,
  MousePointerClick,
  X,
} from "lucide-react";
import { useSettingsStore, Theme } from "@/stores/settingsStore";
import { useEditorsStore, TerminalConfig } from "@/stores/editorsStore";
import { useProjectsStore } from "@/stores/projectsStore";
import { DEFAULT_APP_SHORTCUTS } from "@/hooks/useAppShortcuts";
import { getDefaultEditor } from "@/utils/editor";
import { isDevApp } from "@/utils/appProfile";
import { PageHeader } from "@/components/common";
import { EditorSettings } from "./EditorSettings";
import { TerminalSettings } from "./TerminalSettings";
import { ScanSettings } from "./ScanSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { LabelSettings } from "./LabelSettings";
import { UpdateSettings } from "./UpdateSettings";
import { AboutSettings } from "./AboutSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { ChatBridgeSettings } from "./ChatBridgeSettings";
import { McpGatewaySettings } from "./McpGatewaySettings";
import { ShellIntegrationSettings } from "./ShellIntegrationSettings";

type SettingsSection =
  | "appearance"
  | "editor"
  | "terminal"
  | "scan"
  | "labels"
  | "shortcuts"
  | "chatBridge"
  | "mcpGateway"
  | "shellIntegration"
  | "update"
  | "about";

interface LiveServiceStatus {
  mcpRunning: boolean | null;
  chatBridgeEnabled: boolean | null;
  shellSupported: boolean | null;
  shellRegistered: boolean | null;
}

interface SectionBadge {
  text: string;
  tone?: "default" | "success" | "muted";
}

interface SettingsItem {
  id: SettingsSection;
  group: string;
  title: string;
  description: string;
  keywords: string;
  icon: typeof Monitor;
  badge: SectionBadge;
}

const SECTION_GROUPS = [
  "常规与外观",
  "开发工具",
  "集成与网关",
  "更新与关于",
] as const;

export function SettingsPage() {
  const theme = useSettingsStore((s) => s.theme);
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);
  const scanDepth = useSettingsStore((s) => s.scanDepth);
  const appShortcuts = useSettingsStore((s) => s.appShortcuts);
  const editors = useEditorsStore((s) => s.editors);
  const terminalConfig = useEditorsStore((s) => s.terminalConfig);
  const labels = useProjectsStore((s) => s.labels);

  const [activeSection, setActiveSection] = useState<SettingsSection>("appearance");
  const [updateCheckNonce, setUpdateCheckNonce] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [appVersion, setAppVersion] = useState<string>("...");
  const [liveStatus, setLiveStatus] = useState<LiveServiceStatus>({
    mcpRunning: null,
    chatBridgeEnabled: null,
    shellSupported: null,
    shellRegistered: null,
  });
  const contentRef = useRef<HTMLDivElement>(null);

  const refreshLiveStatus = useCallback(async () => {
    const [mcpRes, appRes, shellRes] = await Promise.allSettled([
      invoke<{ running?: boolean }>("mcp_gateway_status"),
      invoke<{ chat_bridge_enabled?: boolean }>("get_app_settings"),
      isDevApp ? null : invoke<{ supported?: boolean; registered?: boolean }>("get_shell_context_menu_state"),
    ]);

    setLiveStatus({
      mcpRunning: mcpRes.status === "fulfilled" ? !!mcpRes.value?.running : null,
      chatBridgeEnabled: appRes.status === "fulfilled" ? !!appRes.value?.chat_bridge_enabled : null,
      shellSupported: shellRes.status === "fulfilled" ? !!shellRes.value?.supported : null,
      shellRegistered: shellRes.status === "fulfilled" ? !!shellRes.value?.registered : null,
    });
  }, []);

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion("未知"));
    refreshLiveStatus();
  }, [refreshLiveStatus]);

  // 切换分组时滚动内容区回顶部
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeSection]);

  const defaultEditorName = useMemo(() => {
    const def = getDefaultEditor(editors);
    return def ? def.name : "未配置";
  }, [editors]);

  const getThemeName = (t: Theme) => (t === "light" ? "浅色" : "深色");

  const getTerminalTypeName = (type: TerminalConfig["type"]) => {
    const names: Record<string, string> = {
      default: "系统默认",
      powershell: "PowerShell",
      cmd: "CMD",
      terminal: "Terminal",
      iterm: "iTerm2",
      custom: "自定义",
    };
    return names[type] || type;
  };

  const enabledShortcutCount = useMemo(() => {
    const list = appShortcuts.length > 0 ? appShortcuts : DEFAULT_APP_SHORTCUTS;
    return list.filter((s) => s.enabled).length;
  }, [appShortcuts]);

  const shellBadge = useMemo<SectionBadge>(() => {
    if (liveStatus.shellSupported === false) {
      return { text: "Finder 集成", tone: "muted" };
    }
    if (liveStatus.shellRegistered === true) {
      return { text: "已注册", tone: "success" };
    }
    if (liveStatus.shellRegistered === false) {
      return { text: "未注册", tone: "muted" };
    }
    return { text: "快捷入口", tone: "default" };
  }, [liveStatus.shellSupported, liveStatus.shellRegistered]);

  const items: SettingsItem[] = useMemo(
    () => [
      {
        id: "appearance",
        group: "常规与外观",
        title: "外观与窗口",
        description: "浅色/深色主题、macOS Dock 图标显示",
        keywords: "外观 主题 深色 浅色 dark light dock 托盘 菜单栏",
        icon: Monitor,
        badge: { text: getThemeName(theme), tone: "default" },
      },
      {
        id: "shortcuts",
        group: "常规与外观",
        title: "快捷键",
        description: isDevApp ? "开发版快捷键仅在当前窗口生效" : "全局与窗口内快捷键绑定、内置快捷键速查",
        keywords: "快捷键 热键 shortcut keybinding 全局 command ctrl",
        icon: Keyboard,
        badge: {
          text: `${enabledShortcutCount} 启用`,
          tone: enabledShortcutCount > 0 ? "default" : "muted",
        },
      },
      {
        id: "shellIntegration",
        group: "常规与外观",
        title: "右键菜单",
        description: "在文件管理器中右键文件夹快速加入书架",
        keywords: "右键 菜单 资源管理器 finder shell 集成",
        icon: MousePointerClick,
        badge: shellBadge,
      },
      {
        id: "editor",
        group: "开发工具",
        title: "编辑器",
        description: "管理代码编辑器与默认打开方式",
        keywords: "编辑器 ide vscode idea cursor webstorm 默认 路径",
        icon: Code,
        badge: {
          text: defaultEditorName,
          tone: editors.length > 0 ? "default" : "muted",
        },
      },
      {
        id: "terminal",
        group: "开发工具",
        title: "终端",
        description: "配置打开项目时使用的命令行终端",
        keywords: "终端 terminal iterm powershell cmd shell 命令行",
        icon: Terminal,
        badge: { text: getTerminalTypeName(terminalConfig.type), tone: "default" },
      },
      {
        id: "scan",
        group: "开发工具",
        title: "扫描设置",
        description: "导入目录扫描项目时的最大递归层数",
        keywords: "扫描 深度 scan depth 目录 递归",
        icon: Search,
        badge: { text: `${scanDepth} 层`, tone: "default" },
      },
      {
        id: "labels",
        group: "开发工具",
        title: "标签管理",
        description: "管理项目技术栈标签与预设选项",
        keywords: "标签 tag label 技术栈 分类",
        icon: Tag,
        badge: { text: `${labels.length} 个`, tone: "default" },
      },
      {
        id: "mcpGateway",
        group: "集成与网关",
        title: "MCP Gateway",
        description: "将接口库暴露给 Claude / Codex / Cursor 等客户端",
        keywords: "mcp gateway 网关 接口 api key 密钥 claude codex cursor",
        icon: Server,
        badge:
          liveStatus.mcpRunning === true
            ? { text: "运行中", tone: "success" }
            : liveStatus.mcpRunning === false
              ? { text: "未启动", tone: "muted" }
              : { text: "网关", tone: "default" },
      },
      {
        id: "chatBridge",
        group: "集成与网关",
        title: "聊天桥接",
        description: "通过 OpenClaw 中继接入飞书 / 钉钉 / 企微",
        keywords: "聊天 桥接 openclaw 飞书 钉钉 企微 中继 relay",
        icon: Link2,
        badge:
          liveStatus.chatBridgeEnabled === true
            ? { text: "已启用", tone: "success" }
            : liveStatus.chatBridgeEnabled === false
              ? { text: "未启用", tone: "muted" }
              : { text: "中继", tone: "default" },
      },
      {
        id: "update",
        group: "更新与关于",
        title: "应用更新",
        description: "检查更新、自动更新开关与版本通道信息",
        keywords: "更新 升级 版本 update release 预览版",
        icon: Download,
        badge: { text: `v${appVersion}`, tone: "default" },
      },
      {
        id: "about",
        group: "更新与关于",
        title: "关于与诊断",
        description: "系统依赖检测、数据与日志目录管理、开源协议",
        keywords: "关于 依赖 git node 日志 目录 存储 清除 开源 about",
        icon: Info,
        badge: { text: isDevApp ? "开发版" : "CodeShelf", tone: "default" },
      },
    ],
    [
      theme,
      enabledShortcutCount,
      shellBadge,
      defaultEditorName,
      editors.length,
      terminalConfig.type,
      scanDepth,
      labels.length,
      liveStatus.mcpRunning,
      liveStatus.chatBridgeEnabled,
      appVersion,
    ],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const available = isDevApp
      ? items.filter((item) => item.id !== "update" && item.id !== "shellIntegration")
      : items;
    if (!q) return available;
    return available.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q),
    );
  }, [items, searchQuery]);

  // 当搜索过滤掉了当前选中项时，自动选中第一个匹配项
  useEffect(() => {
    if (filteredItems.length > 0 && !filteredItems.some((item) => item.id === activeSection)) {
      setActiveSection(filteredItems[0].id);
    }
  }, [filteredItems, activeSection]);

  const currentItem = items.find((i) => i.id === activeSection) ?? items[0];

  function renderBadge(badge: SectionBadge, isActive: boolean) {
    if (isActive) {
      return (
        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-500 text-white truncate max-w-[84px]">
          {badge.text}
        </span>
      );
    }
    if (badge.tone === "success") {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 truncate max-w-[84px]">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
          {badge.text}
        </span>
      );
    }
    return (
      <span
        className={`text-[11px] font-medium px-2 py-0.5 rounded-full truncate max-w-[84px] ${
          badge.tone === "muted"
            ? "bg-gray-100 text-gray-400"
            : "bg-gray-100 text-gray-600"
        }`}
      >
        {badge.text}
      </span>
    );
  }

  function renderActivePanel() {
    switch (activeSection) {
      case "appearance":
        return <AppearanceSettings />;
      case "editor":
        return <EditorSettings />;
      case "terminal":
        return <TerminalSettings />;
      case "scan":
        return <ScanSettings />;
      case "labels":
        return <LabelSettings />;
      case "shortcuts":
        return <ShortcutSettings />;
      case "chatBridge":
        return <ChatBridgeSettings onStatusChange={refreshLiveStatus} />;
      case "mcpGateway":
        return <McpGatewaySettings onStatusChange={refreshLiveStatus} />;
      case "shellIntegration":
        return <ShellIntegrationSettings onStatusChange={refreshLiveStatus} />;
      case "update":
        return <UpdateSettings autoCheckNonce={updateCheckNonce} />;
      case "about":
        return <AboutSettings />;
    }
  }

  const ActiveIcon = currentItem.icon;

  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHeader
        title="⚙️ 设置"
        subtitle="自定义外观、开发工具、快捷键与外部集成"
        sticky={false}
        onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
        actions={!isDevApp && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              setActiveSection("update");
              setUpdateCheckNonce((n) => n + 1);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-gray-200 bg-white text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
            title="立即检查应用更新"
          >
            <Download size={13} />
            <span>检查更新</span>
            <span className="text-[11px] text-gray-400 font-mono">v{appVersion}</span>
          </button>
        )}
      />

      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* 左侧分组导航（紧凑间距，确保 11 项含「应用更新」「关于」首屏完整可见） */}
        <aside className="w-full md:w-64 lg:w-72 max-h-56 md:max-h-none flex-shrink-0 border-b md:border-b-0 md:border-r border-gray-200 bg-white flex flex-col min-h-0">
          {/* 搜索框 */}
          <div className="px-2.5 py-2 border-b border-gray-100">
            <div className="relative">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索设置项（如 外观、终端、MCP）"
                className="w-full pl-7 pr-7 py-1 text-xs bg-gray-50 border border-gray-200 rounded-lg text-gray-900 placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  aria-label="清空搜索"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {/* 导航列表 */}
          <nav className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2.5">
            {filteredItems.length === 0 ? (
              <div className="py-8 text-center text-xs text-gray-400">
                没有匹配的设置项
              </div>
            ) : (
              SECTION_GROUPS.map((group) => {
                const groupItems = filteredItems.filter((item) => item.group === group);
                if (groupItems.length === 0) return null;

                return (
                  <div key={group} className="space-y-0.5">
                    <div className="px-2 py-0.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">
                      {group}
                    </div>
                    {groupItems.map((item) => {
                      const Icon = item.icon;
                      const isActive = activeSection === item.id;
                      return (
                        <button
                          key={item.id}
                          onClick={() => setActiveSection(item.id)}
                          className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                            isActive
                              ? "bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-200 font-medium"
                              : "text-gray-700 hover:bg-gray-50 dark:hover:bg-slate-800"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 transition-colors ${
                                isActive
                                  ? "bg-blue-500 text-white"
                                  : "bg-gray-100 text-gray-500"
                              }`}
                            >
                              <Icon size={13} />
                            </span>
                            <span className="text-[13px] truncate">{item.title}</span>
                          </div>
                          <div className="flex-shrink-0">
                            {renderBadge(item.badge, isActive)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </nav>
        </aside>

        {/* 右侧设置内容区 */}
        <section
          ref={contentRef}
          className="flex-1 min-h-0 overflow-y-auto p-5 md:p-6 bg-gray-50"
        >
          <div className="max-w-3xl mx-auto space-y-5">
            {/* 当前分组标题条 */}
            <div className="flex items-center gap-3.5 pb-4 border-b border-gray-200">
              <div className="w-10 h-10 rounded-xl bg-blue-500 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
                <ActiveIcon size={20} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gray-900">
                  {currentItem.title}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {currentItem.description}
                </p>
              </div>
            </div>

            {/* 具体面板卡片 */}
            <div className="re-card p-5">{renderActivePanel()}</div>
          </div>
        </section>
      </div>
    </div>
  );
}

// Re-export for backward compatibility
export { EditorSettings, TerminalSettings };
