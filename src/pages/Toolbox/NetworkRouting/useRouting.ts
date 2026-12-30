import { useEffect, useRef, useState } from "react";
import { commands, type Result, type RoutingStatus } from "@/bindings";
import { showToast } from "@/components/ui";
import { usePolling } from "@/hooks/usePolling";
import { startWithHostKeyTrust, tunnelError } from "@/services/ssh/hostKeyTrust";
import { errMsg } from "@/utils/errMsg";

export async function unwrap<T>(command: Promise<Result<T, string>>): Promise<T> {
  const result = await command;
  if (result.status === "error") throw result.error;
  return result.data;
}

export function useRouting() {
  const [status, setStatus] = useState<RoutingStatus | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const request = useRef(0);
  const attempt = useRef<symbol | null>(null);

  async function refresh() {
    const seq = ++request.current;
    try {
      const next = await unwrap(commands.routingStatus());
      if (seq !== request.current) return;
      setStatus(next);
      setError("");
    } catch (e) {
      if (seq === request.current) setError(errMsg(e, "读取分流状态失败"));
    }
  }

  useEffect(() => {
    void refresh();
    return () => {
      attempt.current = null;
      request.current++;
    };
  }, []);

  const active = !!status && ["starting", "running", "reconnecting"].includes(status.status);
  // 强退后立即重开时，守护进程可能仍在恢复。页面可见时继续核对，恢复完成即停止轮询。
  const watchStatus = active || !!status?.restorePending;
  // 首次握手后可能正在等用户核对指纹，此时后端已停止。等确认流程结束再读取状态。
  usePolling(refresh, 2000, watchStatus && !attempt.current && !stopping);

  async function start(secret: string | null) {
    const token = Symbol();
    attempt.current = token;
    const current = () => attempt.current === token;
    request.current++;
    setStatus({ pacUrl: null, pacWarning: null, restorePending: false, restoreDamaged: false, status: "starting", connections: 0, bytesIn: 0, bytesOut: 0, lastError: null });
    try {
      await startWithHostKeyTrust(() => unwrap(commands.routingStart(secret)), current);
    } catch (e) {
      if (current()) showToast("error", "启动分流失败", tunnelError(errMsg(e)));
    } finally {
      if (current()) {
        attempt.current = null;
        await refresh();
      }
    }
  }

  async function stop(autoPac = true) {
    attempt.current = null;
    request.current++;
    setStopping(true);
    try {
      await unwrap(commands.routingStop());
      showToast("info", "分流已停止", autoPac ? undefined : "请在手动应用 PAC 的位置恢复原代理设置。");
    } catch (e) {
      showToast("error", "停止分流失败", errMsg(e));
    } finally {
      await refresh();
      setStopping(false);
    }
  }

  return { status, active, stopping, error, refresh, start, stop };
}
