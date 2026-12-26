import { useEffect, useRef, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import type { ChatMessage } from "@/types";
import { MessageItem } from "./MessageItem";
import type { EndpointMeta } from "./ToolCallBubble";

interface MessageListProps {
  /** 当前会话 ID；切换时自动重置吸底状态并滚动到底部 */
  sessionId?: string;
  messages: ChatMessage[];
  streaming: boolean;
  thinkingBuffer: string;
  onCopy: (msg: ChatMessage) => void;
  onEditUser?: (msg: ChatMessage, newContent: string) => void;
  onRegenerateAssistant: (msg: ChatMessage) => void;
  onRetryUser: (msg: ChatMessage) => void;
  onDelete: (msg: ChatMessage) => void;
  endpointLookup?: (toolName: string) => EndpointMeta | null;
  emptyHint?: ReactNode;
}

export function MessageList({
  sessionId,
  messages,
  streaming,
  thinkingBuffer,
  onCopy,
  onEditUser,
  onRegenerateAssistant,
  onRetryUser,
  onDelete,
  endpointLookup,
  emptyHint,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  // 切换会话时重置吸底并滚到最新消息
  useEffect(() => {
    pinnedToBottomRef.current = true;
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sessionId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !pinnedToBottomRef.current) return;
    // 流式输出期间直接设置 scrollTop 吸底，避免每个 token 触发 smooth 动画造成布局抖动和抢滚动条
    el.scrollTop = el.scrollHeight;
  }, [messages, thinkingBuffer]);

  const lastAssistantIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return i;
    }
    return -1;
  })();

  const thinkingVisible = streaming && thinkingBuffer.length > 0 && (
    messages.length === 0 || messages[messages.length - 1].role !== "assistant"
  );

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      className="flex-1 space-y-4 overflow-auto overflow-x-hidden pb-4 min-w-0"
    >
      {messages.length === 0 && !thinkingVisible ? (
        <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-center px-6 text-gray-400">
          <div className="w-11 h-11 rounded-2xl bg-gray-100 flex items-center justify-center mb-3 text-gray-400">
            <MessageSquare size={20} />
          </div>
          {emptyHint ?? (
            <>
              <div className="text-sm font-medium text-gray-600">开始一段新对话</div>
              <div className="text-xs text-gray-400 mt-1">
                支持 Markdown、图片/文件粘贴、输入 <code className="px-1 rounded bg-gray-100 font-mono">/</code> 查看快捷命令
              </div>
            </>
          )}
        </div>
      ) : (
        messages.map((msg, idx) => (
          <MessageItem
            key={msg.id}
            message={msg}
            streaming={streaming}
            streamingThisMessage={streaming && idx === lastAssistantIdx && msg.role === "assistant"}
            isLastAssistant={idx === lastAssistantIdx}
            onCopy={onCopy}
            onEditUser={onEditUser}
            onRegenerate={onRegenerateAssistant}
            onRetry={onRetryUser}
            onDelete={onDelete}
            endpointLookup={endpointLookup}
          />
        ))
      )}
      {thinkingVisible && (
        <div className="flex justify-start">
          <div className="max-w-[75%] rounded-2xl px-4 py-3 bg-purple-50 dark:bg-purple-950 text-purple-700 dark:text-purple-200 border border-purple-200 dark:border-purple-800">
            <div className="text-[11px] mb-1 text-purple-500 dark:text-purple-400">thinking</div>
            <div className="text-xs whitespace-pre-wrap">{thinkingBuffer}</div>
          </div>
        </div>
      )}
    </div>
  );
}
