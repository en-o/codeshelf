import { useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, Server } from "lucide-react";
import { showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import { isDevApp } from "@/utils/appProfile";
import {
  ClientAuthGuide,
  ConfigBlock,
  GatewayListenerForm,
  GatewayStatusCard,
  InternalUsageCard,
  KeyManagerSection,
  KeyUsageExamples,
  SecurityNotice,
  codexTomlHeader,
  codexTomlQuery,
  configForKeyHeader,
  configForKeyQuery,
  isActiveKey,
  useMcpGateway,
} from "./mcpGateway";

interface McpGatewaySettingsProps {
  onClose?: () => void;
  onStatusChange?: () => void;
}

/**
 * MCP Gateway 设置页面（顶层编排）：
 * - 业务状态由 useMcpGateway hook 管理；本组件只负责把数据派发给各小组件，
 *   并在启停时做必要的二次确认（鉴权风险、活动密钥被切断等）。
 * - 默认所有展示的客户端配置都采用「Authorization: Bearer」标头鉴权，
 *   兼容性最好；查询参数版本仅作为兜底，给不支持自定义标头的客户端使用。
 */
export function McpGatewaySettings({ onClose, onStatusChange }: McpGatewaySettingsProps) {
  const {
    status,
    host,
    setHost,
    port,
    setPort,
    keys,
    busy,
    refresh,
    startGateway,
    stopGateway,
    saveKeys,
  } = useMcpGateway();

  const activeKeys = useMemo(() => keys.filter(isActiveKey), [keys]);
  const firstActiveKey = activeKeys[0]?.key || null;
  const exampleKey = firstActiveKey || "<YOUR_MCP_KEY>";
  const httpUrl = status?.url || `http://${host || "127.0.0.1"}:${port || "8787"}/mcp`;

  // 标头鉴权（推荐）
  const headerJson = useMemo(() => configForKeyHeader(httpUrl, exampleKey), [httpUrl, exampleKey]);
  const headerToml = useMemo(() => codexTomlHeader(httpUrl, exampleKey), [httpUrl, exampleKey]);
  // 查询参数鉴权（兼容用）
  const queryJson = useMemo(() => configForKeyQuery(httpUrl, exampleKey), [httpUrl, exampleKey]);
  const queryToml = useMemo(() => codexTomlQuery(httpUrl, exampleKey), [httpUrl, exampleKey]);

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("success", `${label}已复制`);
    } catch {
      showToast("error", "复制失败");
    }
  }

  async function handleStart() {
    const settings = await startGateway();
    onStatusChange?.();
    if (activeKeys.length === 0 && settings?.mcp_gateway_keys?.some(isActiveKey)) {
      showToast("info", "已自动生成访问密钥", "网关不允许无鉴权运行，可在下方密钥列表查看并复制");
    }
  }

  async function handleStop() {
    if (status?.running && activeKeys.length > 0) {
      const proceed = await confirmDialog({
        title: "确认停止 MCP Gateway 吗？",
        description: `当前有 ${activeKeys.length} 条可用密钥，所有正在使用网关的客户端会立即断开。`,
        variant: "warning",
        confirmLabel: "停止",
      });
      if (!proceed) return;
    }
    await stopGateway();
    onStatusChange?.();
  }

  async function handleSaveKeys(nextKeys: typeof keys) {
    await saveKeys(nextKeys);
    onStatusChange?.();
  }

  async function openGatewayUrl() {
    const url = status?.url || httpUrl;
    try {
      await invoke("open_url", { url });
    } catch (e) {
      showToast("error", "打开网关地址失败", errMsg(e, url));
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold flex items-center gap-2 text-gray-900">
            <Server size={18} /> MCP Gateway
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            内置在 CodeShelf 面板里的 MCP Gateway，当前传输模式为流式 HTTP。端口和访问密钥都在这里配置。
            密钥格式为 <code className="font-mono px-1 rounded bg-gray-100">cs_mcp_v1_&lt;random&gt;_&lt;checksum&gt;</code>，
            复制粘贴时若校验码不匹配，列表里会标红提醒。
          </p>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-blue-500 transition-colors flex-shrink-0"
          >
            收起
          </button>
        )}
      </div>

      {isDevApp && (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          开发版重启后需手动启动网关。若正式版已占用端口，请为开发版选择其他端口。
        </p>
      )}

      <GatewayStatusCard
        status={status}
        fallbackUrl={httpUrl}
        busy={busy}
        onRefresh={async () => {
          await refresh(true);
          onStatusChange?.();
        }}
        onCopy={(url) => copy(url, "网关地址")}
      />

      <InternalUsageCard running={!!status?.running} />

      <SecurityNotice status={status} host={host} keys={keys} />

      <GatewayListenerForm
        host={host}
        port={port}
        running={!!status?.running}
        busy={busy}
        onHostChange={setHost}
        onPortChange={setPort}
        onStart={handleStart}
        onStop={handleStop}
      />

      <KeyManagerSection
        keys={keys}
        httpUrl={httpUrl}
        onSaveKeys={handleSaveKeys}
        onCopy={copy}
      />

      <ClientAuthGuide />

      <KeyUsageExamples httpUrl={httpUrl} activeKey={firstActiveKey} onCopy={copy} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <ConfigBlock
          title="Claude Code / Cline / Cursor / IDE（标头鉴权 ✅ 推荐）"
          value={headerJson}
          onCopy={() => copy(headerJson, "JSON 配置")}
        />
        <ConfigBlock
          title="Codex TOML（标头鉴权 ✅ 推荐）"
          value={headerToml}
          onCopy={() => copy(headerToml, "Codex TOML 配置")}
        />
        <ConfigBlock
          title="JSON（查询参数鉴权 — 仅兼容用）"
          value={queryJson}
          onCopy={() => copy(queryJson, "JSON 配置")}
        />
        <ConfigBlock
          title="Codex TOML（查询参数鉴权 — 仅兼容用）"
          value={queryToml}
          onCopy={() => copy(queryToml, "Codex TOML 配置")}
        />
      </div>

      {status?.running && (
        <button
          type="button"
          onClick={openGatewayUrl}
          className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
        >
          <ExternalLink size={13} /> 在浏览器中打开 MCP 网关地址
        </button>
      )}
    </div>
  );
}
