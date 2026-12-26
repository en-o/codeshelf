import { memo, useEffect, useMemo, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { MarkdownRenderer } from "@/components/project/MarkdownRenderer";
import type { ChatMessage } from "@/types";
import { MessageActions } from "./MessageActions";
import { ToolCallBubble, type EndpointMeta } from "./ToolCallBubble";
import { formatAbsoluteTime, formatRelativeTime } from "../utils/time";
import { messageTokens } from "../utils/tokens";
import { formatBytes } from "@/utils/format";

interface MessageItemProps {
  message: ChatMessage;
  isLastAssistant: boolean;
  streaming: boolean;
  streamingThisMessage: boolean;
  onCopy: (msg: ChatMessage) => void;
  onEditUser?: (msg: ChatMessage, newContent: string) => void;
  onRegenerate?: (msg: ChatMessage) => void;
  onRetry?: (msg: ChatMessage) => void;
  onDelete: (msg: ChatMessage) => void;
  endpointLookup?: (toolName: string) => EndpointMeta | null;
}

function statusTone(status?: number): {
  bg: string;
  border: string;
  text: string;
  badge: string;
} {
  if (!status) {
    return {
      bg: "bg-slate-50 dark:bg-slate-800",
      border: "border-slate-200 dark:border-slate-700",
      text: "text-slate-800 dark:text-slate-200",
      badge: "bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200",
    };
  }
  if (status >= 200 && status < 300) {
    return {
      bg: "bg-emerald-50 dark:bg-emerald-950",
      border: "border-emerald-200 dark:border-emerald-800",
      text: "text-emerald-800 dark:text-emerald-200",
      badge: "bg-emerald-200 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200",
    };
  }
  if (status >= 400 && status < 500) {
    return {
      bg: "bg-amber-50 dark:bg-amber-950",
      border: "border-amber-200 dark:border-amber-800",
      text: "text-amber-800 dark:text-amber-200",
      badge: "bg-amber-200 dark:bg-amber-900 text-amber-800 dark:text-amber-200",
    };
  }
  if (status >= 500) {
    return {
      bg: "bg-rose-50 dark:bg-rose-950",
      border: "border-rose-200 dark:border-rose-800",
      text: "text-rose-800 dark:text-rose-200",
      badge: "bg-rose-200 dark:bg-rose-900 text-rose-800 dark:text-rose-200",
    };
  }
  return {
    bg: "bg-slate-50 dark:bg-slate-800",
    border: "border-slate-200 dark:border-slate-700",
    text: "text-slate-800 dark:text-slate-200",
    badge: "bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200",
  };
}

function prettyBody(content: string): string {
  let body = content;
  const match = /^HTTP\s+\d+\s*\n\n?/.exec(content);
  if (match) body = content.slice(match[0].length);
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export const MessageItem = memo(function MessageItem({
  message,
  streaming,
  streamingThisMessage,
  onCopy,
  onEditUser,
  onRegenerate,
  onRetry,
  onDelete,
  endpointLookup,
}: MessageItemProps) {
  const isUser = message.role === "user";
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(message.content);
  const [thinkingOpen, setThinkingOpen] = useState(streamingThisMessage);
  const [toolResultOpen, setToolResultOpen] = useState(false);

  const formattedToolBody = useMemo(
    () => (message.role === "tool" && toolResultOpen ? prettyBody(message.content) : ""),
    [message.role, message.content, toolResultOpen],
  );

  useEffect(() => {
    setThinkingOpen(streamingThisMessage);
  }, [streamingThisMessage]);

  function startEdit() {
    setEditValue(message.content);
    setEditing(true);
  }

  function commitEdit() {
    const trimmed = editValue.trim();
    setEditing(false);
    if (trimmed && trimmed !== message.content && onEditUser) {
      onEditUser(message, trimmed);
    }
  }

  function cancelEdit() {
    setEditing(false);
    setEditValue(message.content);
  }

  function handleEditKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commitEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
    }
  }

  // compact 边界或 system 消息
  if (message.role === "system") {
    return (
      <div className="flex justify-center">
        <div className="max-w-[85%] text-xs text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
          <div className="font-semibold text-amber-700 dark:text-amber-300 mb-1">system</div>
          <div className="whitespace-pre-wrap">{message.content}</div>
        </div>
      </div>
    );
  }

  // 工具结果消息单独样式
  if (message.role === "tool") {
    const looked =
      !message.toolMethod && !message.toolUrl && message.toolName
        ? endpointLookup?.(message.toolName) ?? null
        : null;
    const method = message.toolMethod ?? looked?.method;
    const url = message.toolUrl ?? looked?.url;

    if (message.toolPending) {
      return (
        <div className="group flex items-start gap-2 justify-start">
          <div className="max-w-[75%] min-w-0 rounded-2xl px-3 py-2 border text-xs bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-2 flex-wrap">
              <Loader2 size={12} className="animate-spin shrink-0 text-slate-400" />
              {method && <span className="font-semibold uppercase shrink-0">{method}</span>}
              {url && <span className="font-mono truncate min-w-0">{url}</span>}
              <span className="animate-pulse">调用中…</span>
            </div>
          </div>
        </div>
      );
    }

    const tone = statusTone(message.toolStatus);
    const hasMeta = Boolean(method || message.toolStatus);
    return (
      <div className="group flex items-start gap-2 justify-start">
        <div className={`max-w-[75%] min-w-0 rounded-2xl px-3 py-2 border text-xs ${tone.bg} ${tone.border} ${tone.text}`}>
          <details open={toolResultOpen} onToggle={(e) => setToolResultOpen((e.target as HTMLDetailsElement).open)}>
            <summary className="cursor-pointer select-none flex items-center gap-2 flex-wrap">
              <span className="font-semibold shrink-0">↳</span>
              {hasMeta ? (
                <>
                  {method && (
                    <span className="font-semibold uppercase shrink-0">{method}</span>
                  )}
                  {url && (
                    <span className="font-mono truncate min-w-0">{url}</span>
                  )}
                  {typeof message.toolStatus === "number" && (
                    <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${tone.badge}`}>
                      {message.toolStatus}
                    </span>
                  )}
                  {typeof message.toolElapsedMs === "number" && (
                    <span className="text-[10px] opacity-70 shrink-0">{message.toolElapsedMs} ms</span>
                  )}
                  {typeof message.toolBodyBytes === "number" && (
                    <span className="text-[10px] opacity-70 shrink-0">
                      {formatBytes(message.toolBodyBytes)}
                      {message.toolTruncated ? " · 已截断" : ""}
                    </span>
                  )}
                </>
              ) : (
                <span className="font-semibold">{message.toolName || "tool"} 结果</span>
              )}
              <span className="text-[10px] opacity-60 shrink-0" title={formatAbsoluteTime(message.createdAt)}>
                {formatRelativeTime(message.createdAt)}
              </span>
            </summary>
            {toolResultOpen && (
              <pre className="font-mono whitespace-pre-wrap break-all mt-2 max-h-96 overflow-auto text-[11px]">
                {formattedToolBody}
              </pre>
            )}
          </details>
        </div>
        <div className="opacity-60 group-hover:opacity-100 transition-opacity mt-2">
          <MessageActions
            role="assistant"
            canRegenerate={false}
            streaming={streaming}
            onCopy={() => onCopy(message)}
            onDelete={() => onDelete(message)}
          />
        </div>
      </div>
    );
  }

  // 内联可重试错误气泡（接口对话：流式/接口执行失败）
  if (message.error) {
    return (
      <div className="group flex items-start gap-2 justify-start">
        <div className="max-w-[75%] min-w-0 rounded-2xl px-4 py-3 border bg-rose-50 dark:bg-rose-950 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200">
          <div className="text-[11px] mb-1 flex items-center gap-2 text-rose-600 dark:text-rose-400">
            <span className="font-semibold">⚠ 出错了</span>
            <span title={formatAbsoluteTime(message.createdAt)}>{formatRelativeTime(message.createdAt)}</span>
          </div>
          <div className="text-sm whitespace-pre-wrap break-words">{message.content}</div>
          {onRegenerate && (
            <button
              className="mt-2 px-2.5 py-1 text-xs rounded-lg bg-rose-500 text-white hover:bg-rose-600 disabled:opacity-60"
              onClick={() => onRegenerate(message)}
              disabled={streaming}
            >
              重试
            </button>
          )}
        </div>
        <div className="opacity-60 group-hover:opacity-100 transition-opacity mt-2">
          <MessageActions
            role="assistant"
            canRegenerate={false}
            streaming={streaming}
            onCopy={() => onCopy(message)}
            onDelete={() => onDelete(message)}
          />
        </div>
      </div>
    );
  }

  const imageAttachments = message.attachments?.filter(
    (a): a is { kind: "image"; dataUrl: string; name?: string } => a.kind === "image",
  ) ?? [];
  const textAttachments = message.attachments?.filter(
    (a): a is { kind: "text"; name: string; content: string } => a.kind === "text",
  ) ?? [];

  return (
    <div className={`group flex items-start gap-2 ${isUser ? "justify-end" : "justify-start"}`}>
      {isUser && (
        <div className="opacity-60 group-hover:opacity-100 transition-opacity mt-2">
          <MessageActions
            role="user"
            canRegenerate={false}
            streaming={streaming}
            onCopy={() => onCopy(message)}
            onEdit={onEditUser ? startEdit : undefined}
            onRetry={onRetry ? () => onRetry(message) : undefined}
            onDelete={() => onDelete(message)}
          />
        </div>
      )}
      <div
        className={`max-w-[75%] min-w-0 overflow-hidden rounded-2xl px-4 py-3 shadow-sm ${
          isUser ? "bg-blue-500 text-white" : "bg-white border border-gray-200 text-gray-800"
        }`}
      >
        <div
          className={`text-[11px] mb-1 flex items-center gap-2 ${isUser ? "text-blue-100" : "text-gray-400"}`}
          title={formatAbsoluteTime(message.createdAt)}
        >
          <span>{isUser ? "你" : "助手"}</span>
          <span>·</span>
          <span>{formatRelativeTime(message.createdAt)}</span>
          <span>·</span>
          {typeof message.tokens === "number" ? (
            <span title="本轮 token 用量">{message.tokens} tok</span>
          ) : (
            <span title="估算 tokens">~{messageTokens(message)} tok</span>
          )}
          {message.edited && <span className="italic">(已编辑)</span>}
          {streamingThisMessage && <span className="italic animate-pulse">正在生成…</span>}
        </div>

        {!isUser && message.thinkingContent && (
          <details
            className="mb-2 p-2 text-xs text-purple-700 dark:text-purple-200 bg-purple-50 dark:bg-purple-950 border border-purple-200 dark:border-purple-800 rounded-lg"
            open={thinkingOpen}
            onToggle={(e) => setThinkingOpen((e.target as HTMLDetailsElement).open)}
          >
            <summary className="font-semibold cursor-pointer select-none">thinking</summary>
            <div className="whitespace-pre-wrap mt-1">{message.thinkingContent}</div>
          </details>
        )}

        {editing && isUser ? (
          <div className="space-y-2">
            <textarea
              autoFocus
              className="w-full bg-white/20 dark:bg-black/20 rounded-lg p-2 text-sm text-white placeholder-blue-100 outline-none"
              rows={Math.min(10, Math.max(3, editValue.split("\n").length))}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleEditKeyDown}
            />
            <div className="flex justify-end gap-2 text-[11px]">
              <button className="px-2 py-0.5 rounded bg-white/20 text-white" onClick={cancelEdit}>
                取消 (Esc)
              </button>
              <button
                className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-300 font-medium"
                onClick={commitEdit}
              >
                保存并重发 (Enter)
              </button>
            </div>
          </div>
        ) : isUser ? (
          <>
            {imageAttachments.length > 0 && (
              <div className="flex gap-2 flex-wrap mb-2">
                {imageAttachments.map((a, idx) => (
                  <img
                    key={idx}
                    src={a.dataUrl}
                    alt={a.name ?? ""}
                    className="max-w-[200px] max-h-[200px] rounded border border-white/30"
                  />
                ))}
              </div>
            )}
            {textAttachments.length > 0 && (
              <div className="flex gap-1.5 flex-wrap mb-2">
                {textAttachments.map((a, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/20 text-white text-[11px] max-w-[200px]"
                    title={a.name}
                  >
                    <FileText size={11} className="shrink-0" />
                    <span className="truncate">{a.name}</span>
                  </span>
                ))}
              </div>
            )}
            {message.content && (
              <div className="text-sm whitespace-pre-wrap leading-relaxed">{message.content}</div>
            )}
          </>
        ) : (
          <>
            {message.content && (
              <div className="text-sm leading-relaxed">
                <MarkdownRenderer content={message.content} />
              </div>
            )}
            {message.toolCalls && message.toolCalls.length > 0 && (
              <div className={message.content ? "mt-2" : ""}>
                <ToolCallBubble toolCalls={message.toolCalls} endpointLookup={endpointLookup} />
              </div>
            )}
          </>
        )}
      </div>
      {!isUser && (
        <div className="opacity-60 group-hover:opacity-100 transition-opacity mt-2">
          <MessageActions
            role="assistant"
            canRegenerate={true}
            streaming={streaming}
            onCopy={() => onCopy(message)}
            onRegenerate={onRegenerate ? () => onRegenerate(message) : undefined}
            onDelete={() => onDelete(message)}
          />
        </div>
      )}
    </div>
  );
});
