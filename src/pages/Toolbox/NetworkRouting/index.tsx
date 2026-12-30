import { useEffect, useState } from "react";
import {
  ArrowDown, ArrowUp, Cable, Globe, Monitor, Pencil, Play, Plus,
  Route, Search, Server, Settings2, Square, Trash2,
} from "lucide-react";
import { commands, type Result, type RoutingConfig, type RoutingSite, type RoutingStatus } from "@/bindings";
import { LoadingSpinner } from "@/components/common/LoadingSpinner";
import { confirmDialog } from "@/components/common/useConfirm";
import { Button, showToast } from "@/components/ui";
import { tunnelError } from "@/services/ssh/hostKeyTrust";
import { errMsg } from "@/utils/errMsg";
import { formatBytes } from "@/utils/format";
import { ToolPanelHeader } from "../ToolPanelHeader";
import { PacDialog, PreviewDialog } from "./BrowserRules";
import { PacSettings } from "./PacSettings";
import { ServerDialog, serverLabel, StartDialog } from "./ServerDialog";
import { SiteDialog } from "./SiteDialog";
import { unwrap, useRouting } from "./useRouting";

type Panel = "server" | "start" | "preview" | { site: RoutingSite | null } | { pac: string } | null;

const statusLabels: Record<string, string> = {
  stopped: "SSH 已停止",
  starting: "SSH 连接中",
  running: "SSH 已连接",
  reconnecting: "SSH 重连中",
  error: "分流异常",
};

function Stats({ status }: { status: RoutingStatus }) {
  const color = status.status === "running" ? "bg-emerald-500" :
    status.status === "stopped" ? "bg-gray-400" : status.status === "error" ? "bg-red-500" : "bg-amber-500";
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border bg-background px-5 py-3 text-sm tabular-nums">
      <span className="inline-flex items-center gap-2 font-medium">
        <span className={`h-2 w-2 rounded-full ${color}`} />{statusLabels[status.status]}
      </span>
      <span className="inline-flex items-center gap-1.5"><Cable size={15} />当前连接 {status.connections}</span>
      <span className="inline-flex items-center gap-1"><ArrowUp size={15} />上传 {formatBytes(status.bytesOut)}</span>
      <span className="inline-flex items-center gap-1"><ArrowDown size={15} />下载 {formatBytes(status.bytesIn)}</span>
      {status.lastError && (
        <p role="alert" className="w-full break-all text-red-500">{tunnelError(status.lastError)}</p>
      )}
    </div>
  );
}

export function NetworkRouting({ onBack }: { onBack: () => void }) {
  const { status, active, stopping, error, refresh, start, stop } = useRouting();
  const [config, setConfig] = useState<RoutingConfig | null>(null);
  const [loadError, setLoadError] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [generating, setGenerating] = useState(false);
  const server = config?.server ?? null;
  const enabled = config?.sites.filter((site) => site.enabled).length;
  const busy = saving || generating;
  const startHint = status?.restorePending
    ? (status.restoreDamaged ? "请先手动核对系统代理" : "请先恢复系统代理")
    : !server ? "请先设置出口服务器" : !enabled ? "请先添加并启用网站" : "";

  async function load() {
    setLoadError("");
    try {
      setConfig(await unwrap(commands.routingGetConfig()));
    } catch (e) {
      setLoadError(errMsg(e, "读取网络分流配置失败"));
    }
  }

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) void load(); });
    return () => { mounted = false; };
  }, []);

  function close() {
    if (saving) return;
    setSaveError("");
    setPanel(null);
  }

  async function save(command: Promise<Result<RoutingConfig, string>>, updatePac = true) {
    setSaving(true);
    setSaveError("");
    try {
      const saved = await unwrap(command);
      setConfig(saved);
      setPanel(null);
      if (updatePac && active && saved.autoPac) {
        await refresh();
      } else if (updatePac && saved.server && !saved.autoPac) {
        showToast("info", "请重新载入 PAC", "已导出的脚本需重新导入，否则浏览器可能仍使用旧规则。", 5000);
      }
    } catch (e) {
      if (panel) setSaveError(errMsg(e, "保存失败"));
      else showToast("error", "保存失败", errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  async function restoreProxy() {
    const damaged = status?.restoreDamaged;
    if (damaged) {
      const confirmed = await confirmDialog({
        title: "已手动核对原网络服务的代理设置？",
        description: "请确认已停用并移除本次分流留下的 PAC 地址，或该地址已不存在。请保留 VPN 和其他代理的配置。",
        notice: "确认后仅归档损坏的恢复记录，不会修改系统代理。若尚未核对，请取消。",
        variant: "warning", confirmLabel: "确认已核对", cancelLabel: "取消",
      });
      if (!confirmed) return;
    }
    setSaving(true);
    try {
      await unwrap(damaged ? commands.routingConfirmProxyRestored() : commands.routingRestoreProxy());
      showToast("success", damaged ? "已归档损坏的恢复记录" : "已完成系统代理恢复检查");
    } catch (e) {
      showToast("error", damaged ? "归档恢复记录失败" : "恢复系统代理失败", errMsg(e));
    } finally {
      await refresh();
      setSaving(false);
    }
  }

  async function remove(site: RoutingSite) {
    if (await confirmDialog({
      title: "删除网站？", description: `将删除「${site.name}」及其域名规则。其他网站使用的相同域名会保留。`,
      variant: "danger", confirmLabel: "删除",
    })) {
      await save(commands.routingDeleteSite(site.id));
    }
  }

  async function getPac() {
    setGenerating(true);
    try {
      setPanel({ pac: await unwrap(commands.routingPac()) });
    } catch (e) {
      showToast("error", "获取浏览器规则失败", errMsg(e));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="flex flex-col h-full text-foreground">
      <ToolPanelHeader title="网络分流" icon={Route} onBack={onBack}
        actions={active ? (
          <Button size="sm" variant="danger" disabled={stopping} onClick={() => stop(config?.autoPac)}>
            <Square size={15} className="mr-2" />{stopping ? "停止中" : "停止分流"}
          </Button>
        ) : (
          <Button size="sm" disabled={busy || stopping || !status || !!error || !!startHint} title={startHint}
            onClick={() => server?.auth.type === "sshConfig" ? start(null) : setPanel("start")}>
            <Play size={15} className="mr-2" />启动分流
          </Button>
        )} />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-5 p-5 text-sm">
          {(loadError || error) && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-red-300 p-4">
              <p className="text-red-500 break-all">{loadError || error}</p>
              <Button size="sm" variant="secondary" className="shrink-0"
                onClick={() => { if (loadError) void load(); if (error) void refresh(); }}>重新读取</Button>
            </div>
          )}
          {!config && !loadError && <LoadingSpinner className="py-16" label="读取分流配置…" />}
          {config && (
            <>
              <section className="rounded-xl border border-border bg-white dark:bg-gray-800 overflow-hidden">
                <div className="flex flex-wrap items-center gap-5 px-5 py-4">
                  <div className="flex-1 min-w-44 space-y-1">
                    <h2 className="flex items-center gap-1.5 text-muted-foreground"><Server size={15} />出口服务器</h2>
                    <p className="font-medium break-all">{server ? serverLabel(server) : "尚未设置 SSH 服务器"}</p>
                  </div>
                  <div className="flex-1 min-w-44 space-y-1">
                    <p className="text-muted-foreground">本机入口 · SOCKS5</p>
                    <p className="font-mono">127.0.0.1:{server?.localPort ?? 10808}</p>
                  </div>
                  <Button size="sm" variant={server ? "secondary" : "primary"} disabled={active || busy || !status || !!error}
                    title={active ? "请先停止分流再修改设置" : "设置出口服务器和本机端口"} onClick={() => setPanel("server")}>
                    <Settings2 size={15} className="mr-1.5" />{server ? "设置" : "设置服务器"}
                  </Button>
                </div>
                {status && !error && <Stats status={status} />}
              </section>

              <PacSettings auto={config.autoPac} active={active} status={error || stopping ? null : status}
                disabled={busy || stopping || !status || !!error}
                onChange={enabled => void save(commands.routingSetAutoPac(enabled), false)}
                onRestore={restoreProxy} />

              <section className="rounded-xl border border-border bg-white dark:bg-gray-800 overflow-hidden">
                <div className="flex items-center justify-between gap-3 px-5 py-4">
                  <div>
                    <h2 className="font-semibold text-base">通过服务器访问的网站</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      已启用 {enabled} / {config.sites.length} · 仅匹配 HTTPS 443，其他请求直连
                    </p>
                  </div>
                  <Button size="sm" disabled={busy} onClick={() => setPanel({ site: null })}>
                    <Plus size={15} className="mr-1" />添加网站
                  </Button>
                </div>
                {config.sites.length === 0 && (
                  <div className="border-t border-border text-center px-4 py-8">
                    <Globe size={28} className="mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">还没有添加网站</p>
                    <p className="mt-1 text-muted-foreground">可粘贴域名或完整网址，按需添加登录、图片和视频域名。</p>
                  </div>
                )}
                {config.sites.map((site) => (
                  <div key={site.id}
                    className="grid grid-cols-[minmax(7rem,1fr)_minmax(10rem,2fr)_auto] gap-3 px-5 py-3 items-center border-t border-border">
                    <label className="flex items-center gap-3 font-medium cursor-pointer">
                      <input type="checkbox" className="shrink-0 w-4 h-4" checked={site.enabled} disabled={busy}
                        onChange={() => void save(commands.routingSaveSite({ ...site, enabled: !site.enabled }))} />
                      <span className="break-all">{site.name}</span>
                    </label>
                    <div className="space-y-1">
                      {site.domains.map((d) => (
                        <p key={d.host} className="flex flex-wrap gap-x-2 items-center">
                          <code className="break-all">{d.host}</code>
                          <span className="text-xs text-muted-foreground">{d.includeSubdomains ? "含子域名" : "仅此域名"}</span>
                        </p>
                      ))}
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPanel({ site })}>
                        <Pencil size={14} className="mr-1.5" />编辑域名
                      </Button>
                      <Button size="sm" variant="ghost" title="删除网站" aria-label={`删除网站 ${site.name}`}
                        disabled={busy} onClick={() => remove(site)}>
                        <Trash2 size={15} />
                      </Button>
                    </div>
                  </div>
                ))}
                <div className="flex flex-wrap gap-3 items-center p-4 border-t border-border bg-background">
                  <p className="flex-1 min-w-52 text-xs leading-5 text-muted-foreground">
                    {config.autoPac ? "系统 PAC 更新后，已打开的页面可能需要刷新。" : "网站规则或本机端口变化后，请重新载入 PAC 或重新导入脚本。"}
                  </p>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPanel("preview")}>
                    <Search size={14} className="mr-1.5" />预览域名匹配
                  </Button>
                  <Button size="sm" variant="secondary" disabled={!server || busy} onClick={getPac}>
                    <Monitor size={15} className="mr-1.5" />获取浏览器规则
                  </Button>
                </div>
              </section>
              <p className="text-xs text-muted-foreground leading-5">
                SSH 状态仅反映与出口服务器的连接。使用独立代理的应用可能不遵循系统 PAC。关闭窗口会保留后台分流，退出应用会停止分流。
              </p>
            </>
          )}
        </div>
      </div>

      {panel === "server" && (
        <ServerDialog server={server} saving={saving} saveError={saveError} onClose={close}
          onSave={(next) => save(commands.routingSaveServer(next), !!server && server.localPort !== next.localPort)} />
      )}
      {panel === "start" && server && (
        <StartDialog server={server} onClose={close} onStart={(secret) => { close(); void start(secret); }} />
      )}
      {panel === "preview" && <PreviewDialog onClose={close} />}
      {panel && typeof panel === "object" && (
        "site" in panel
          ? <SiteDialog site={panel.site} saving={saving} saveError={saveError} onClose={close}
              onSave={(site) => save(commands.routingSaveSite(site))} />
          : <PacDialog pac={panel.pac} onClose={close} />
      )}
    </div>
  );
}
