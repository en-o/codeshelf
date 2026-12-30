import { Button } from "@/components/ui";

export function TunnelLoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-700 dark:border-red-700 dark:bg-red-950/20 dark:text-red-300">
      <p className="font-medium">读取隧道配置失败</p>
      <p className="break-all">{error}</p>
      <Button onClick={retry} variant="secondary" size="sm">重新读取</Button>
    </div>
  );
}

export function TunnelAuthNotice({ alias }: { alias: boolean }) {
  return (
    <div className="mt-3 space-y-1 text-xs leading-5 text-amber-600 dark:text-amber-400">
      {alias ? (
        <p>别名读取 HostName、Port、User 和 IdentityFile。暂不支持 SSH Agent、ProxyJump 和 ProxyCommand。加密私钥请切到「私钥」并填写口令。</p>
      ) : (
        <p>密码和私钥口令在本机明文保存。导出与复制新建均不带密码、口令或私钥路径。</p>
      )}
      <p>首次连接请核对服务器指纹后再信任。主机密钥变更会阻止连接。</p>
    </div>
  );
}

export function GatewayPolicy() {
  return (
    <span>
      SSH 服务器的 <code>GatewayPorts</code> 设置决定实际范围。<code>no</code> 强制回环，
      <code>yes</code> 强制通配监听，<code>clientspecified</code> 按申请监听。
      请核实服务器实际监听的 IPv4、IPv6 地址及防火墙和安全组规则。
    </span>
  );
}
