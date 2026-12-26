import { ChevronLeft } from "lucide-react";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { MacWindowControls } from "@/components/layout/MacWindowControls";
import { ToolSwitcher } from "./ToolSwitcher";

// 通用的工具面板头部组件（独立文件，避免子工具反向静态导入 Toolbox/index.tsx 导致首页打包全部 14 个工具）
export function ToolPanelHeader({
  title,
  icon: Icon,
  onBack,
  actions,
  beta,
}: {
  title: string;
  icon: React.ElementType;
  onBack: () => void;
  actions?: React.ReactNode;
  beta?: boolean;
}) {
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);
  // 仅在工具箱内（有 activeToolId）渲染切换器；书架里嵌入的简历生成等场景保持普通标题
  const activeToolId = useUiStore((s) => s.activeToolId);

  const titleContent = (
    <>
      <Icon size={20} className="text-blue-500" />
      <span className="text-lg font-semibold">
        {title}
        {beta && (
          <sup className="ml-1 text-[10px] font-medium text-orange-500 dark:text-orange-400">
            Beta
          </sup>
        )}
      </span>
    </>
  );

  return (
    <header className="re-header sticky top-0 z-20" data-tauri-drag-region>
      <span
        className="toggle"
        onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
      >
        ☰
      </span>

      <div className="flex items-center gap-2 mr-4" data-tauri-drag-region>
        <button
          onClick={onBack}
          title="返回工具箱首页"
          className="flex items-center gap-1 text-gray-500 hover:text-blue-600 transition-colors"
        >
          <ChevronLeft size={20} />
        </button>
        {activeToolId ? (
          <ToolSwitcher currentId={activeToolId}>{titleContent}</ToolSwitcher>
        ) : (
          titleContent
        )}
      </div>

      <div className="flex-1" data-tauri-drag-region />

      {/* 操作按钮 */}
      <div className="re-actions flex items-center gap-2">
        {actions}

        {/* 窗口控制 */}
        <MacWindowControls />
      </div>
    </header>
  );
}
