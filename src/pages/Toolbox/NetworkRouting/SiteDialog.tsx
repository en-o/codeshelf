import { useState } from "react";
import { Globe, Plus, X } from "lucide-react";
import type { RoutingDomain, RoutingSite } from "@/bindings";
import { Dialog } from "@/components/common/Dialog";
import { Button, Input } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";

// 按浏览器的 URL 规则处理 IDN、大小写和非标准 IP 写法。只取域名，预览额外保留协议与端口。
export function parseTarget(input: string) {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : "https://" + raw);
  } catch {
    throw new Error("请输入有效的域名或网址");
  }
  const host = url.hostname.replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || raw.includes("\\")) {
    throw new Error("请输入域名或不含账号密码的 HTTP / HTTPS 网址");
  }
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) {
    throw new Error("分流只支持域名，不能使用 IP 地址");
  }
  if (!host.includes(".") || host.split(".").some((label) => !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))) {
    throw new Error("请输入完整域名。匹配子域名请勾选「包含子域名」");
  }
  return { host, origin: url.origin };
}

const emptyDomain = { host: "", includeSubdomains: false };

export function SiteDialog({ site, saving, saveError, onSave, onClose }: {
  site: RoutingSite | null;
  saving: boolean;
  saveError: string;
  onSave: (site: RoutingSite) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(site?.name ?? "");
  const [enabled, setEnabled] = useState(site?.enabled ?? true);
  const [domains, setDomains] = useState<RoutingDomain[]>(site?.domains.length ? site.domains : [emptyDomain]);
  const [error, setError] = useState("");

  function edit(index: number, patch: Partial<RoutingDomain>) {
    setError("");
    setDomains((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }

  function extract(index: number, raw: string, pasted = false) {
    try {
      edit(index, { host: parseTarget(raw).host });
    } catch (e) {
      // 粘贴会完全替换原值。解析失败清空该必填行，不保留旧规则或带参数的网址。
      if (pasted) edit(index, { host: "" });
      setError(`第 ${index + 1} 个域名：${errMsg(e)}`);
    }
  }

  function submit() {
    try {
      const rules = domains.map(({ host, includeSubdomains }) => ({
        host: parseTarget(host).host, includeSubdomains,
      }));
      if (new Set(rules.map((d) => d.host)).size !== rules.length) {
        setError("同一网站无需重复添加相同域名");
        return;
      }
      onSave({ id: site?.id ?? "", name: name.trim() || rules[0].host, enabled, domains: rules });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  return (
    <Dialog open title={site ? "编辑网站" : "添加网站"} icon={Globe} size="lg"
      onClose={onClose} closeOnOverlayClick={false}
      footer={<>
        <Button variant="secondary" disabled={saving} onClick={onClose}>取消</Button>
        <Button form="routing-site" type="submit" disabled={saving}>保存网站</Button>
      </>}>
      <form id="routing-site" className="space-y-4 text-sm" autoComplete="off"
        onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Input label="网站名称" aria-label="网站名称" value={name} onChange={(e) => setName(e.target.value)}
          placeholder="留空使用第一个域名" />
        <div className="space-y-2">
          <p className="font-medium">域名或完整网址</p>
          <p className="text-xs text-muted-foreground">只保存域名，按 HTTPS 443 分流。跨域登录、图片和视频可分别添加。</p>
          {domains.map((domain, i) => (
            <div key={i} className="flex items-center gap-3">
              <Input autoFocus={i === 0} required spellCheck={false} aria-label={`域名 ${i + 1}`}
                placeholder="shop.example" value={domain.host}
                onChange={(e) => edit(i, { host: e.target.value })}
                onPaste={(e) => {
                  e.preventDefault();
                  extract(i, e.clipboardData.getData("text"), true);
                }}
                onBlur={() => { if (domain.host) extract(i, domain.host); }} />
              <label className="flex items-center gap-1.5 shrink-0 cursor-pointer">
                <input type="checkbox" checked={domain.includeSubdomains}
                  onChange={(e) => edit(i, { includeSubdomains: e.target.checked })} />
                包含子域名
              </label>
              {domains.length > 1 && (
                <button type="button" aria-label={`移除域名 ${i + 1}`} className="p-1 text-muted-foreground hover:text-red-500"
                  onClick={() => {
                    setDomains(domains.filter((_, index) => i !== index));
                    setError("");
                  }}>
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
          <Button type="button" size="sm" variant="ghost" onClick={() => setDomains([...domains, emptyDomain])}>
            <Plus size={14} className="mr-1" />添加关联域名
          </Button>
        </div>
        <label className="flex items-center gap-2 border-t border-border pt-4 cursor-pointer">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用此网站的分流
        </label>
        {(error || saveError) && <p role="alert" className="break-all text-red-500">{error || saveError}</p>}
      </form>
    </Dialog>
  );
}
