import { useEffect, useRef, useState } from "react";
import { showToast } from "@/components/ui";
import { usePolling } from "@/hooks/usePolling";
import { startWithHostKeyTrust, tunnelError } from "@/services/ssh/hostKeyTrust";
import type { ReverseTunnel, SshTunnel } from "@/types/toolbox";
import { errMsg } from "@/utils/errMsg";

export function useTunnelList<T extends SshTunnel | ReverseTunnel>(
  list: () => Promise<T[]>,
  listGroups: () => Promise<string[]>,
  start: (id: string) => Promise<void>,
  stop: (id: string) => Promise<void>,
) {
  const [tunnels, setTunnels] = useState<T[]>([]);
  const [groupOrder, setGroupOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const request = useRef(0);
  const starts = useRef(new Map<string, symbol>());

  async function loadAll() {
    const seq = ++request.current;
    try {
      const rows = await list();
      if (request.current !== seq) return;
      setTunnels(rows.map((t) => {
        // 首次信任对话框打开时后端已结束本轮握手，前端操作尚未结束。
        if (starts.current.has(t.id) && t.status === "stopped") return { ...t, status: "starting", lastError: null };
        return t.lastError ? { ...t, lastError: tunnelError(t.lastError) } : t;
      }));
      setLoadError("");
    } catch (err) {
      if (request.current === seq) setLoadError(errMsg(err, "读取隧道配置失败"));
    } finally {
      if (request.current === seq) setLoading(false);
    }
  }

  function refresh() {
    void loadAll();
    listGroups().then(setGroupOrder).catch((err) => showToast("error", "读取分组排序失败", errMsg(err)));
  }

  useEffect(() => {
    // 开发版 StrictMode 会立即清理再挂载。不要重复读取刚备份的损坏文件，覆盖首次错误。
    let mounted = true;
    queueMicrotask(() => { if (mounted) refresh(); });
    return () => {
      mounted = false;
      starts.current.clear();
    };
  }, []);
  usePolling(loadAll, 2000, !loadError && tunnels.some((t) => t.status !== "stopped"));

  function cancelStart(id: string) {
    starts.current.delete(id);
  }

  async function handleStart(id: string) {
    if (starts.current.has(id)) return;
    const token = Symbol();
    starts.current.set(id, token);
    const isCurrent = () => starts.current.get(id) === token;
    setTunnels((rows) => rows.map((t) => t.id === id ? { ...t, status: "starting", lastError: null } : t));
    try {
      await startWithHostKeyTrust(() => start(id), isCurrent);
    } catch (err) {
      if (isCurrent()) showToast("error", "启动失败", tunnelError(errMsg(err)));
    } finally {
      if (isCurrent()) {
        cancelStart(id);
        await loadAll();
      }
    }
  }

  async function handleStop(id: string) {
    cancelStart(id);
    try {
      await stop(id);
    } catch (err) {
      showToast("error", "停止失败", errMsg(err));
    } finally {
      await loadAll();
    }
  }

  return {
    tunnels, setTunnels, groupOrder, setGroupOrder, loading, loadError, loadAll, refresh,
    handleStart, handleStop, cancelStart,
  };
}
