import type { ToolType } from "@/types/toolbox";
import { TOOL_CATALOG } from "./toolCatalog";

// 工具箱的「置顶」与「最近使用」偏好：工具箱首页与工具内的切换器共用同一份数据。
const PINNED_TOOLS_KEY = "codeshelf.toolbox.pinnedTools";
const RECENT_TOOLS_KEY = "codeshelf.toolbox.recentTools";
export const MAX_RECENT_TOOLS = 4;

const VALID_TOOL_IDS = new Set<string>(TOOL_CATALOG.map((t) => t.id));

function readIds(key: string): ToolType[] {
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

function writeIds(key: string, ids: ToolType[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // 存储配额等问题忽略：偏好丢失不影响功能
  }
}

export const readPinnedTools = () => readIds(PINNED_TOOLS_KEY);
export const writePinnedTools = (ids: ToolType[]) => writeIds(PINNED_TOOLS_KEY, ids);
export const readRecentTools = () => readIds(RECENT_TOOLS_KEY);
export const writeRecentTools = (ids: ToolType[]) => writeIds(RECENT_TOOLS_KEY, ids);
