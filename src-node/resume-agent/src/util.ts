import path from "node:path";

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function durationMs(startedAt: string, finishedAt: string): number {
  return Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
}

export function countChars(value: unknown): number {
  if (typeof value === "string") return value.length;
  return JSON.stringify(value, null, 2).length;
}

export function normalizeVirtualPath(input?: string | null): string {
  const raw = (input || "/").replaceAll("\\", "/").trim();
  const withRoot = raw.startsWith("/") ? raw : `/${raw}`;
  return path.posix.normalize(withRoot);
}

export function limitText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  // 按 UTF-16 切片后避免截断高位代理对
  let end = maxChars;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return { text: text.slice(0, end) + "\n[truncated]", truncated: true };
}

export function jsonArtifact(value: unknown): string {
  return JSON.stringify(toJsonSafe(value), null, 2);
}

/**
 * 递归脱敏并消除真正循环引用（使用祖先栈回溯，避免把共享对象误标为 `[Circular]`，
 * 同时避免原先 `JSON.stringify -> JSON.parse -> JSON.stringify` 的三次全量序列化峰值内存）。
 */
export function toJsonSafe(value: unknown): unknown {
  return sanitizeForJson(value, new WeakSet<object>(), 0);
}

const MAX_JSON_DEPTH = 32;

function sanitizeForJson(value: unknown, ancestors: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value === undefined ? null : null;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return value;
  if (t === "bigint") return (value as bigint).toString();
  if (t === "function") return `[Function ${(value as { name?: string }).name || "anonymous"}]`;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (value instanceof Date) return value.toISOString();
  if (t !== "object") return String(value);

  const obj = value as object;
  if (ancestors.has(obj)) return "[Circular]";
  if (depth >= MAX_JSON_DEPTH) return "[MaxDepth]";

  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.map((item) => sanitizeForJson(item, ancestors, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (isSensitiveJsonKey(k)) {
        out[k] = "[redacted]";
      } else {
        out[k] = sanitizeForJson(v, ancestors, depth + 1);
      }
    }
    return out;
  } finally {
    ancestors.delete(obj);
  }
}

function isSensitiveJsonKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll("_", "").replaceAll("-", "");
  return [
    "apikey",
    "authorization",
    "accesstoken",
    "refreshtoken",
    "secret",
    "password",
    "bearertoken",
  ].some((item) => normalized.includes(item));
}
