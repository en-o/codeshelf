import { useEffect, useRef } from "react";

/**
 * 统一的后台轮询 Hook：
 * 1. 内置 `document.hidden` 守卫（CLAUDE.md 硬约束 5：托盘隐藏后不空转 IPC）；
 * 2. 采用递归 `setTimeout` + in-flight 防重入，上一轮未返回绝不叠加新一轮请求；
 * 3. 支持 `enabled` 开关（无活跃任务时可关闭轮询）。
 */
export function usePolling(
  callback: () => void | Promise<void>,
  intervalMs: number,
  enabled = true,
) {
  const cbRef = useRef(callback);
  cbRef.current = callback;

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;

    let cancelled = false;
    let timer: number | null = null;

    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(async () => {
        timer = null;
        if (cancelled) return;
        if (!document.hidden) {
          try {
            await cbRef.current();
          } catch {
            // 调用方自行处理业务错误，轮询调度器不因此中断
          }
        }
        schedule();
      }, intervalMs);
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [intervalMs, enabled]);
}
