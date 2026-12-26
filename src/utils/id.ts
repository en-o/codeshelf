/** 生成本地唯一 ID：`crypto.randomUUID` 不可用时退回时间戳 + 随机串。 */
export function newId(prefix?: string): string {
  const core =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}-${core}` : core;
}
