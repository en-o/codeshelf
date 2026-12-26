import { useState, type RefObject } from "react";
import { Settings } from "lucide-react";
import { MacWindowControls } from "@/components/layout/MacWindowControls";
import { Tip } from "@/components/ui";
import type { Project } from "@/types";
import type { ChatSession } from "@/types";
import type { ToolSchema } from "@/services/chat";
import type { ModelOption } from "../utils/chatHelpers";
import { sessionTokens } from "../utils/tokens";
import { SessionToolsMenu } from "./SessionToolsMenu";

interface ChatHeaderProps {
  onToggleSidebar: () => void;
  activeSession: ChatSession | null;
  modelOptions: ModelOption[];
  defaultKey: string | null;
  effectiveKey: string | null;
  streaming: boolean;
  loading: boolean;
  toolsEnabled: boolean;
  toolSchemas: ToolSchema[];
  projects: Project[];
  globalMemory: string;
  modelSelectRef: RefObject<HTMLSelectElement | null>;
  onSelectModel: (key: string) => void;
  onOpenModelManager: () => void;
  onSetToolsEnabled: (enabled: boolean) => void;
  onPersistSession: (s: ChatSession) => Promise<ChatSession>;
  onPickAllowedCwd: () => Promise<void>;
  onCompact: () => Promise<void>;
  onOpenMemory: (draft: string) => void;
  onOpenSkills: () => void;
  onOpenTaskPanel: () => void;
  onOpenConfig: () => void;
}

export function ChatHeader({
  onToggleSidebar,
  activeSession,
  modelOptions,
  defaultKey,
  effectiveKey,
  streaming,
  loading,
  toolsEnabled,
  toolSchemas,
  projects,
  globalMemory,
  modelSelectRef,
  onSelectModel,
  onOpenModelManager,
  onSetToolsEnabled,
  onPersistSession,
  onPickAllowedCwd,
  onCompact,
  onOpenMemory,
  onOpenSkills,
  onOpenTaskPanel,
  onOpenConfig,
}: ChatHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="re-header sticky top-0 z-20" data-tauri-drag-region>
      <span className="toggle" onClick={onToggleSidebar}>☰</span>

      <div className="flex-1 min-w-0 flex items-center gap-2.5 overflow-hidden" data-tauri-drag-region>
        <span className="text-lg font-semibold ml-2 shrink-0">💬 对话</span>
        {activeSession && (
          <Tip label="会话估算 Token 数" hint="按 char/4 近似估算">
            <span className="text-[11px] text-gray-400 shrink-0">
              ~{sessionTokens(activeSession.messages).toLocaleString()} tok
            </span>
          </Tip>
        )}
        {modelOptions.length > 0 && (
          <select
            ref={modelSelectRef}
            className="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white text-gray-700 max-w-[220px] min-w-[120px] truncate"
            value={effectiveKey ?? ""}
            onChange={(e) => onSelectModel(e.target.value)}
            disabled={streaming}
          >
            {modelOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.providerName} / {opt.model.model}
                {opt.key === defaultKey ? "（默认）" : ""}
              </option>
            ))}
          </select>
        )}
        <Tip label="快速管理模型" hint="启用/关闭模型或添加新模型">
          <button
            className="px-2 py-1 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 dark:hover:bg-slate-700 shrink-0"
            onClick={onOpenModelManager}
          >
            模型…
          </button>
        </Tip>
        {activeSession && (
          <>
            <Tip label={activeSession.allowedCwd || "未绑定项目目录"} hint="在「会话」菜单中可选择绑定项目目录">
              <span className="text-[11px] text-gray-400 truncate max-w-[180px] min-w-0">
                {activeSession.allowedCwd ? `📁 ${activeSession.allowedCwd.split(/[/\\]/).pop()}` : "未选目录"}
              </span>
            </Tip>
            {toolsEnabled && (
              <Tip label="本地沙箱工具已启用">
                <span className="text-[11px] text-blue-600 dark:text-blue-400 shrink-0">🛠 本地</span>
              </Tip>
            )}
            {activeSession.useMcpGatewayTools !== false && (
              <Tip label="MCP 接口工具已启用" hint="设置中启动 MCP Gateway 后自动可调用">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 shrink-0">🌐 MCP</span>
              </Tip>
            )}
            <div className="relative shrink-0">
              <Tip label="会话工具与设置" hint="工具开关、MCP、目录、记忆、Skills、任务与参数">
                <button
                  className="px-2 py-1 text-xs border border-gray-200 rounded-lg flex items-center gap-1 text-gray-600 hover:bg-gray-50 dark:hover:bg-slate-700"
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <Settings size={12} /> 会话
                </button>
              </Tip>
              {menuOpen && (
                <SessionToolsMenu
                  session={activeSession}
                  streaming={streaming}
                  loading={loading}
                  toolsEnabled={toolsEnabled}
                  toolSchemas={toolSchemas}
                  projects={projects}
                  globalMemory={globalMemory}
                  onSetToolsEnabled={onSetToolsEnabled}
                  onPersistSession={onPersistSession}
                  onPickAllowedCwd={onPickAllowedCwd}
                  onCompact={onCompact}
                  onOpenMemory={onOpenMemory}
                  onOpenSkills={onOpenSkills}
                  onOpenTaskPanel={onOpenTaskPanel}
                  onOpenConfig={onOpenConfig}
                  onClose={() => setMenuOpen(false)}
                />
              )}
            </div>
          </>
        )}
      </div>

      <div className="re-actions flex items-center">
        <MacWindowControls />
      </div>
    </header>
  );
}
