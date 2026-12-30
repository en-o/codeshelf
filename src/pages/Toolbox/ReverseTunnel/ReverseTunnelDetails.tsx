import { Copy } from "lucide-react";
import { showToast } from "@/components/ui";
import { sshEndpoint, validCallbackUrl } from "@/services/ssh/tunnelConfig";
import type { ReverseTunnel } from "@/types/toolbox";
import { formatBytes } from "@/utils/format";
import { errMsg } from "@/utils/errMsg";

const statusText = {
  starting: "启动中",
  stopped: "已停止",
  running: "SSH 已接受",
  reconnecting: "重连中",
};

async function copyCallback(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    showToast("success", "已复制回调 URL");
  } catch (err) {
    showToast("error", "复制失败", errMsg(err));
  }
}

export function ReverseTunnelDetails({ tunnel: t, blocked }: { tunnel: ReverseTunnel; blocked: string }) {
  const running = t.status === "running";
  const callback = t.callbackUrl?.trim();
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${
          running ? "bg-emerald-500" : t.status === "stopped" ? "bg-gray-300 dark:bg-gray-600" : "bg-amber-500 animate-pulse"
        }`} />
        <h4 className="font-semibold text-gray-900 dark:text-white truncate">{t.name}</h4>
        <span className="shrink-0 text-xs text-gray-500">{statusText[t.status]}</span>
        {t.remoteBindAddr === "0.0.0.0" && (
          <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-600 dark:bg-red-900/40 dark:text-red-300">
            申请通配监听
          </span>
        )}
      </div>
      <p className="mt-1.5 text-xs text-gray-500 break-all">
        SSH <code>{sshEndpoint(t)}</code>
        {running && t.auth.type === "sshConfig" && `（别名 ${t.auth.hostAlias}）`}
      </p>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-300 break-all">
        远端申请 <code>{t.remoteBindAddr}:{t.remotePort}</code>
        <span className="mx-2 text-gray-400">→</span>
        本地 <code>{t.localHost}:{t.localPort}</code>
      </p>
      {running && (
        <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
          实际监听范围与外部可达性未验证
        </p>
      )}
      {callback && validCallbackUrl(callback) ? (
        <div className="flex items-center gap-1.5 mt-1.5">
          <span className="shrink-0 text-xs text-gray-500">回调 URL</span>
          <code className="text-xs text-blue-600 dark:text-blue-400 break-all">{callback}</code>
          <button
            onClick={() => copyCallback(callback)}
            className="shrink-0 rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
            title="复制回调 URL"
          >
            <Copy size={13} />
          </button>
        </div>
      ) : (
        <p className="mt-1.5 text-xs text-gray-500 break-all">
          {callback ? "回调 URL 无效，请编辑修正" : "未设置回调 URL"}
          {t.domain && ` · 旧域名备注 ${t.domain}`}
        </p>
      )}
      {(running || t.status === "reconnecting") && (
        <p className="text-xs text-gray-400 mt-1.5">
          连接 {t.connections} · ↓{formatBytes(t.bytesIn)} · ↑{formatBytes(t.bytesOut)}
          {t.reconnects > 0 ? ` · 重连 ${t.reconnects}` : ""}
        </p>
      )}
      {blocked && <p className="mt-1 text-xs text-red-500">{blocked}</p>}
      {t.lastError && (
        <p className="text-xs text-red-500 mt-1 line-clamp-2 break-all" title={t.lastError}>
          {t.lastError}
        </p>
      )}
    </div>
  );
}
