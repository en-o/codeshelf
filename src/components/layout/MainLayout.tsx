import { ReactNode, useEffect } from "react";
import { Sidebar } from "./Sidebar";
import { useUiStore } from "@/stores/uiStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { getVersion } from "@tauri-apps/api/app";
import { useState } from "react";
import { useAppShortcuts } from "@/hooks/useAppShortcuts";
import { appName } from "@/utils/appProfile";

interface MainLayoutProps {
  children: (currentPage: string) => ReactNode;
}

export function MainLayout({ children }: MainLayoutProps) {
  // 快捷键初始化会保存默认配置，只能在启动状态与存储检查通过后运行。
  useAppShortcuts();
  const theme = useSettingsStore((s) => s.theme);
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const currentPage = useUiStore((s) => s.currentPage);
  const setCurrentPage = useUiStore((s) => s.setCurrentPage);
  const [appVersion, setAppVersion] = useState<string>("...");

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion("未知"));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  // Use the 1:1 classes from index.css
  return (
    <div className="app-shell relative flex w-full h-screen">
      <Sidebar currentPage={currentPage} onPageChange={setCurrentPage} />

      <div className={`re-main-wrap ${sidebarCollapsed ? 'expanded' : ''}`}>
        <main className="flex-1 min-h-0 overflow-auto silent-scroll">
          {children(currentPage)}
        </main>

        <footer className="re-footer">
          <p>
            <span className="font-semibold text-gray-700 dark:text-gray-300">{appName()} v{appVersion}</span> | 代码书架 - 本地项目管理工具 | 基于 Tauri + React + TypeScript
          </p>
        </footer>
      </div>

      {/* 透明无边框窗口放在纯白桌面上时，系统阴影在部分机型上几乎不可见。
          用覆盖层画一圈稳定的 sRGB 内边框，避免被 fixed 侧栏或页面背景盖住。 */}
      <div aria-hidden="true" className="app-shell-border" />
    </div>
  );
}
