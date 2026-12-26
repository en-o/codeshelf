// 纯工具函数 / 类型：复用全局 aiModels 与 id，保留聊天专属的提及路径与消息构造

import type { ChatMessage } from "@/types";
import { newId } from "@/utils/id";

export {
  buildModelOptions,
  getDefaultOptionKey,
  summarizeTitle,
  type ModelOption,
} from "@/utils/aiModels";
export { newId };

export function makeMessage(role: ChatMessage["role"], content: string, extra?: Partial<ChatMessage>): ChatMessage {
  return {
    id: newId(),
    role,
    content,
    createdAt: new Date().toISOString(),
    ...extra,
  };
}

export function formatMentionPath(path: string): string {
  if (/\s|"/.test(path)) {
    return `@"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return `@${path}`;
}

export function unescapeMentionPath(path: string): string {
  return path.replace(/\\(["\\])/g, "$1");
}

export function trimMentionPunctuation(path: string): string {
  return path.replace(/[,.!?;:，。！？；：、)）\]】}]+$/u, "");
}
