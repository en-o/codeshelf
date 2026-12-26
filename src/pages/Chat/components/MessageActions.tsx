import { useState } from "react";
import { Copy, Pencil, RefreshCw, Trash2, Check } from "lucide-react";
import { Tip } from "@/components/ui";

interface MessageActionsProps {
  role: "user" | "assistant" | "system";
  canRegenerate: boolean;
  streaming: boolean;
  onCopy: () => void;
  onEdit?: () => void;
  onRegenerate?: () => void;
  onRetry?: () => void;
  onDelete: () => void;
}

export function MessageActions({
  role,
  canRegenerate,
  streaming,
  onCopy,
  onEdit,
  onRegenerate,
  onRetry,
  onDelete,
}: MessageActionsProps) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    onCopy();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="flex items-center gap-1 text-gray-400">
      <Tip label={copied ? "已复制" : "复制内容"}>
        <button className="hover:text-blue-500 p-1 rounded" onClick={handleCopy}>
          {copied ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
        </button>
      </Tip>
      {role === "user" && onEdit && !streaming && (
        <Tip label="编辑并重发">
          <button className="hover:text-blue-500 p-1 rounded" onClick={onEdit}>
            <Pencil size={14} />
          </button>
        </Tip>
      )}
      {role === "user" && onRetry && !streaming && (
        <Tip label="重新发送（保留原文）">
          <button className="hover:text-blue-500 p-1 rounded" onClick={onRetry}>
            <RefreshCw size={14} />
          </button>
        </Tip>
      )}
      {role === "assistant" && canRegenerate && onRegenerate && !streaming && (
        <Tip label="重新生成回复">
          <button className="hover:text-blue-500 p-1 rounded" onClick={onRegenerate}>
            <RefreshCw size={14} />
          </button>
        </Tip>
      )}
      {!streaming && (
        <Tip label="删除此消息">
          <button className="hover:text-red-500 p-1 rounded" onClick={onDelete}>
            <Trash2 size={14} />
          </button>
        </Tip>
      )}
    </div>
  );
}
