import { Pencil, Plus, Trash2 } from "lucide-react";
import { Tip } from "@/components/ui";
import type { ChatSessionSummary } from "@/types";

interface SessionsSidebarProps {
  sessions: ChatSessionSummary[];
  activeSessionId: string | null;
  listLoading: boolean;
  sessionLoading: boolean;
  isConfigured: boolean;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onRename: (session: ChatSessionSummary) => void;
  onDelete: (session: ChatSessionSummary) => void;
}

export function SessionsSidebar({
  sessions,
  activeSessionId,
  listLoading,
  sessionLoading,
  isConfigured,
  onCreate,
  onSelect,
  onRename,
  onDelete,
}: SessionsSidebarProps) {
  return (
    <aside className="w-64 shrink-0 border-r border-gray-200 p-4 space-y-3 bg-gray-50 overflow-y-auto">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold">会话列表</div>
        <button
          className="px-2 py-1 text-xs bg-blue-500 text-white rounded-lg flex items-center gap-1"
          onClick={onCreate}
          disabled={!isConfigured}
        >
          <Plus size={14} /> 新建
        </button>
      </div>

      {listLoading && <div className="text-xs text-gray-400">加载中...</div>}

      <div className="space-y-2">
        {sessions.map((session) => (
          <button
            key={session.id}
            className={`w-full text-left p-3 rounded-lg border ${
              activeSessionId === session.id
                ? "border-blue-400 bg-blue-50 dark:border-blue-600 dark:bg-blue-950"
                : "border-gray-200 dark:border-slate-700 hover:bg-gray-100 dark:hover:bg-slate-800"
            } ${sessionLoading ? "opacity-60" : ""}`}
            onClick={() => onSelect(session.id)}
            disabled={sessionLoading}
          >
            <div className="text-sm font-medium text-gray-800 truncate">{session.title}</div>
            <div className="flex items-center justify-between text-xs text-gray-400 mt-1">
              <span>{session.messageCount} 条</span>
              <div className="flex items-center gap-2">
                <Tip label="重命名会话">
                  <span
                    role="button"
                    className="p-0.5 hover:text-blue-500 dark:hover:text-blue-400"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRename(session);
                    }}
                  >
                    <Pencil size={12} />
                  </span>
                </Tip>
                <Tip label="删除会话">
                  <span
                    role="button"
                    className="p-0.5 hover:text-red-500 dark:hover:text-red-400"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(session);
                    }}
                  >
                    <Trash2 size={12} />
                  </span>
                </Tip>
              </div>
            </div>
          </button>
        ))}
      </div>
    </aside>
  );
}
