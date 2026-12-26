import { readDir } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import type { ChatMessage } from "@/types";
import { newId } from "@/utils/id";

export {
  buildModelOptions,
  getDefaultOptionKey,
  type ModelOption,
} from "@/utils/aiModels";

export interface AttachedFile {
  name: string;
  content: string;
  path: string;
  enabled: boolean;
}

export const TEXT_EXTENSIONS = [
  "txt", "md", "json", "js", "ts", "tsx", "jsx", "py", "java",
  "c", "cpp", "h", "hpp", "rs", "go", "rb", "php", "html", "css",
  "scss", "less", "xml", "yaml", "yml", "toml", "ini", "cfg",
  "sh", "bash", "zsh", "sql", "vue", "svelte", "swift", "kt",
  "csv", "log", "env", "conf", "gitignore", "dockerfile",
];

export function buildMessage(
  role: ChatMessage["role"],
  content: string,
  thinkingContent?: string,
  attachments?: Array<{ name: string; path: string }>,
): ChatMessage {
  return {
    id: newId(),
    role,
    content,
    createdAt: new Date().toISOString(),
    thinkingContent,
    attachments: attachments?.map((a) => ({ kind: "file" as const, path: a.path, name: a.name })),
  };
}

export async function collectFilesFromDir(
  dirPath: string,
  extensions: string[],
  filenamePattern: string,
  mode: "extension" | "filename",
): Promise<string[]> {
  const result: string[] = [];
  try {
    const entries = await readDir(dirPath);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = await join(dirPath, entry.name);
      if (entry.isDirectory) {
        const sub = await collectFilesFromDir(fullPath, extensions, filenamePattern, mode);
        result.push(...sub);
      } else if (entry.isFile) {
        if (mode === "extension") {
          if (extensions.length === 0) {
            const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
            if (TEXT_EXTENSIONS.includes(ext)) result.push(fullPath);
          } else {
            const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
            if (extensions.includes(ext)) result.push(fullPath);
          }
        } else {
          if (!filenamePattern) {
            const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
            if (TEXT_EXTENSIONS.includes(ext)) result.push(fullPath);
          } else {
            const pattern = filenamePattern.toLowerCase();
            const name = entry.name.toLowerCase();
            if (pattern.includes("*")) {
              const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
              const regex = new RegExp("^" + escaped + "$");
              if (regex.test(name)) result.push(fullPath);
            } else {
              if (name.includes(pattern)) result.push(fullPath);
            }
          }
        }
      }
    }
  } catch {
    // skip unreadable dirs
  }
  return result;
}
