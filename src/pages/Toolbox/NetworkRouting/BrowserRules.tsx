import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { Copy, FileDown, Monitor, Search } from "lucide-react";
import { commands, type RoutingPreview } from "@/bindings";
import { Dialog } from "@/components/common/Dialog";
import { Button, Input, showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import { parseTarget } from "./SiteDialog";
import { unwrap } from "./useRouting";

export function PreviewDialog({ onClose }: { onClose: () => void }) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<RoutingPreview | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  function update(value: string, paste = false) {
    setResult(null);
    setError("");
    try {
      setInput(paste ? parseTarget(value).origin : value);
    } catch (e) {
      setInput("");
      setError(errMsg(e));
    }
  }

  async function check() {
    setChecking(true);
    try {
      const { origin } = parseTarget(input);
      setInput(origin);
      setResult(await unwrap(commands.routingPreview(origin)));
      setError("");
    } catch (e) {
      setError(errMsg(e, "预览失败"));
    } finally {
      setChecking(false);
    }
  }

  return (
    <Dialog open title="预览域名匹配" icon={Search} onClose={onClose} size="lg">
      <p className="text-sm text-muted-foreground mb-4">离线预览当前规则，不会访问网站或检查浏览器配置。只填域名时按 HTTPS 443 判断。</p>
      <form className="flex gap-2" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void check(); }}>
        <Input autoFocus required disabled={checking} aria-label="预览域名或网址" placeholder="输入域名或完整网址"
          value={input} onChange={(e) => update(e.target.value)}
          onPaste={(e) => {
            e.preventDefault();
            update(e.clipboardData.getData("text"), true);
          }} />
        <Button type="submit" disabled={checking} className="shrink-0">预览</Button>
      </form>
      {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
      {result && (
        <div role="status" className="mt-4 rounded-lg bg-background p-4 text-sm space-y-2">
          <p className="break-all font-medium">{result.host} → {result.sites.length ? "经 SSH 服务器访问" : "浏览器直连"}</p>
          <p className="break-all text-muted-foreground">
            {result.sites.length ? `命中网站 · ${result.sites.join("、")}` : "未命中启用的 HTTPS 443 规则"}
          </p>
        </div>
      )}
    </Dialog>
  );
}

export function PacDialog({ pac, onClose }: { pac: string; onClose: () => void }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(pac);
      showToast("success", "已复制 PAC", "请在浏览器中应用。");
    } catch (e) {
      showToast("error", "复制失败", errMsg(e));
    }
  }

  async function download() {
    try {
      const path = await save({
        title: "导出浏览器规则",
        defaultPath: "codeshelf.pac",
        filters: [{ name: "浏览器自动代理配置", extensions: ["pac"] }],
      });
      if (path) {
        await writeTextFile(path, pac);
        showToast("success", "已导出 PAC", "请在浏览器中应用。");
      }
    } catch (e) {
      showToast("error", "导出失败", errMsg(e));
    }
  }

  return (
    <Dialog open title="获取浏览器规则" icon={Monitor} onClose={onClose} size="xl"
      footer={<>
        <Button variant="secondary" onClick={download}><FileDown size={15} className="mr-2" />导出 .pac 文件</Button>
        <Button onClick={copy}><Copy size={15} className="mr-2" />复制 PAC 脚本</Button>
      </>}>
      <div className="text-sm space-y-3 leading-relaxed">
        <p>自动配置系统 PAC 时无需导入。手动使用脚本时，请在独立浏览器配置中应用。未命中的请求直接连接，不会沿用原代理。</p>
        <ul className="space-y-1 list-disc pl-5 text-muted-foreground">
          <li>Chrome 可通过可信的代理扩展导入下方脚本。</li>
          <li>Firefox 可在「网络设置 → 自动代理配置 URL」中填写导出文件的 file:/// 地址并重新载入。</li>
        </ul>
        <textarea readOnly aria-label="PAC 脚本" spellCheck={false} value={pac}
          className="block w-full h-44 rounded-lg bg-background border border-border p-3 text-xs font-mono resize-y" />
        <p className="text-xs leading-5 text-muted-foreground">
          规则或本机端口变化后请重新应用。仅切换服务器可沿用原规则。分流中断时，命中域名没有直连备选。
          恢复直连请在浏览器里停用 PAC。
        </p>
      </div>
    </Dialog>
  );
}
