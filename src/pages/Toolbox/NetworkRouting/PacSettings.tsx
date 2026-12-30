import { Copy, Monitor, RotateCcw } from "lucide-react";
import type { RoutingStatus } from "@/bindings";
import { Button, showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import { detectPlatform } from "@/utils/platform";

const systemPath = {
  macos: "系统设置 → 网络 → 对应网络服务 → 详细信息 → 代理 → 自动代理配置",
  windows: "设置 → 网络和 Internet → 代理 → 使用设置脚本",
  linux: "GNOME 设置 → 网络 → 网络代理 → 自动",
};

interface Props {
  auto: boolean;
  active: boolean;
  disabled: boolean;
  status: RoutingStatus | null;
  onChange: (enabled: boolean) => void;
  onRestore: () => void;
}

async function copyUrl(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    showToast("success", "已复制本次 PAC 地址");
  } catch (e) {
    showToast("error", "复制失败，请选中地址手动复制", errMsg(e));
  }
}

export function PacSettings({ auto, active, disabled, status, onChange, onRestore }: Props) {
  const pending = status?.restorePending;
  const url = active && !pending && !status?.pacWarning ? status?.pacUrl : null;
  const path = systemPath[detectPlatform()];
  return (
    <section className="rounded-xl border border-border bg-white dark:bg-gray-800 overflow-hidden">
      <div className="flex items-center gap-4 px-5 py-4">
        <div className="flex-1">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            <Monitor size={16} />自动配置系统 PAC
            {auto && url && (
              <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">已写入系统</span>
            )}
          </h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {auto
              ? "仅对跟随系统代理的应用生效，遇到已有代理会中止启动。停止或退出时恢复原设置，异常退出时由守护进程尝试恢复。"
              : "手动模式下 CodeShelf 不改系统代理。请自行应用 PAC，并在停止或退出时恢复原设置。"}
            {active && " 停止分流后可切换模式。"}
          </p>
        </div>
        <button type="button" role="switch" aria-checked={auto} aria-label="自动配置系统 PAC"
          disabled={disabled || active || pending} onClick={() => onChange(!auto)}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${auto ? "bg-blue-500" : "bg-gray-300 dark:bg-gray-600"}`}>
          <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${auto ? "translate-x-5" : ""}`} />
        </button>
      </div>
      {pending && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-t border-border bg-amber-500/5 px-5 py-3">
          <div className="flex-1 min-w-52 text-xs leading-5">
            {status.restoreDamaged ? (
              <>
                <p className="font-medium text-amber-700 dark:text-amber-400">恢复记录损坏，无法自动恢复。请手动核对原网络服务的代理设置。</p>
                <p>在「{path}」检查 PAC。仅停用并清空确认属于上次分流的地址（127.0.0.1，路径含 /codeshelf.pac）。请保留 VPN 和其他代理设置。无法确认时请勿改动。</p>
              </>
            ) : (
              <>
                <p className="font-medium text-amber-700 dark:text-amber-400">尚未确认系统代理已恢复。若此提示持续显示，请重试。</p>
                <p>仅撤销 CodeShelf 写入的地址。若仍失败，请在「{path}」核对设置。</p>
              </>
            )}
          </div>
          <Button size="sm" variant="secondary" onClick={onRestore} disabled={disabled}>
            <RotateCcw size={14} className="mr-1.5" />{status.restoreDamaged ? "已手动核对" : "恢复系统代理"}
          </Button>
        </div>
      )}
      {status?.pacWarning && <p role="alert" className="px-5 pb-4 text-amber-700 dark:text-amber-400">{status.pacWarning}</p>}
      {!auto && !pending && (
        <div className="border-t border-border bg-background px-5 py-4 text-xs leading-5">
          <h3 className="font-medium text-sm">如何手动应用 PAC</h3>
          <ol className="mt-2 list-decimal space-y-2 pl-4 text-muted-foreground">
            <li>点击「启动分流」，复制本次 PAC 地址。每次重新启动分流后，地址会变化。
              {url && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input readOnly aria-label="本次 PAC 地址" value={url} onFocus={e => e.currentTarget.select()}
                    className="min-w-40 flex-1 rounded-lg border border-border bg-white px-3 py-2 font-mono text-foreground dark:bg-gray-800" />
                  <Button size="sm" variant="secondary" onClick={() => copyUrl(url)}>
                    <Copy size={14} className="mr-1.5" />复制地址
                  </Button>
                </div>
              )}
            </li>
            <li>只在 Firefox 使用时，打开「设置 → 网络设置 → 设置 → 自动代理配置 URL」，粘贴地址并保存。
              Chrome、Edge 等跟随系统代理的浏览器可在「{path}」填入地址。已有代理时请保留原配置，优先使用独立浏览器配置。</li>
            <li>修改网站后重新载入 PAC。也可通过「获取浏览器规则」导出脚本，规则或端口变化后需重新导入。</li>
            <li>停止分流或退出前，请在刚才的设置中停用 PAC 或切回原代理。守护进程不会清理手动配置，浏览器可能继续使用缓存的脚本。</li>
          </ol>
        </div>
      )}
    </section>
  );
}
