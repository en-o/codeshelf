import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, KeyRound, Lock, Server, Settings2 } from "lucide-react";
import { commands, type RoutingAuth, type RoutingServer } from "@/bindings";
import { Dialog } from "@/components/common/Dialog";
import { Button, Input, showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import { TunnelAuthNotice } from "../shared/TunnelMessages";
import { unwrap } from "./useRouting";

const methods = [
  { type: "key", name: "私钥", icon: KeyRound },
  { type: "password", name: "密码", icon: Lock },
  { type: "sshConfig", name: "SSH 别名", icon: Settings2 },
] as const;

export function serverLabel(server: RoutingServer) {
  if (server.auth.type === "sshConfig") return `别名 ${server.auth.hostAlias}`;
  const host = server.sshHost.includes(":") ? `[${server.sshHost}]` : server.sshHost;
  return `${server.sshUser}@${host}:${server.sshPort}`;
}

interface ServerProps {
  server: RoutingServer | null;
  saving: boolean;
  saveError: string;
  onSave: (server: RoutingServer) => void;
  onClose: () => void;
}

export function ServerDialog({ server, saving, saveError, onSave, onClose }: ServerProps) {
  const [type, setType] = useState<RoutingAuth["type"]>(server?.auth.type ?? "key");
  const [host, setHost] = useState(server?.sshHost ?? "");
  const [user, setUser] = useState(server?.sshUser ?? "");
  const [port, setPort] = useState(String(server?.sshPort ?? 22));
  const [keyPath, setKeyPath] = useState(server?.auth.type === "key" ? server.auth.keyPath : "");
  const [alias, setAlias] = useState(server?.auth.type === "sshConfig" ? server.auth.hostAlias : "");
  const [aliases, setAliases] = useState<string[]>([]);
  const [localPort, setLocalPort] = useState(String(server?.localPort ?? 10808));

  useEffect(() => {
    if (type === "sshConfig") {
      unwrap(commands.listSshConfigHosts()).then(setAliases)
        .catch((e) => showToast("error", "读取 SSH 别名失败", errMsg(e)));
    }
  }, [type]);

  async function chooseKey() {
    try {
      const path = await open({ title: "选择 SSH 私钥文件", multiple: false });
      if (path) setKeyPath(path);
    } catch (e) {
      showToast("error", "选择私钥失败", errMsg(e));
    }
  }

  function submit() {
    const local = Number(localPort);
    if (type === "sshConfig") {
      onSave({
        sshHost: "", sshUser: "", sshPort: 22, localPort: local,
        auth: { type, hostAlias: alias.trim() },
      });
    } else {
      onSave({
        sshHost: host.trim(), sshUser: user.trim(), sshPort: Number(port), localPort: local,
        auth: type === "key" ? { type, keyPath: keyPath.trim() } : { type },
      });
    }
  }

  return (
    <Dialog open title="出口服务器" icon={Server} size="lg" onClose={onClose} closeOnOverlayClick={false}
      footer={<>
        <Button variant="secondary" disabled={saving} onClick={onClose}>取消</Button>
        <Button form="routing-server" type="submit" disabled={saving}>保存设置</Button>
      </>}>
      <form id="routing-server" autoComplete="off" className="space-y-3 text-sm"
        onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="text-muted-foreground">请使用允许本地 TCP 转发、可以解析并连接目标网站的 SSH 账号。</p>
        <div className="flex gap-2">
          {methods.map(({ type: mode, name, icon: Icon }) => (
            <Button type="button" key={mode} size="sm" aria-pressed={type === mode}
              variant={type === mode ? "primary" : "secondary"} onClick={() => setType(mode)}>
              <Icon size={14} className="mr-1.5" />{name}
            </Button>
          ))}
        </div>
        {type === "sshConfig" ? (
          <div>
            <Input label="SSH 别名" aria-label="SSH 别名" list="routing-aliases" required
              placeholder="~/.ssh/config 中的 Host" value={alias} onChange={(e) => setAlias(e.target.value)} />
            <datalist id="routing-aliases">
              {aliases.map((name) => <option key={name} value={name} />)}
            </datalist>
            <TunnelAuthNotice alias />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem_8rem] gap-3">
              <Input label="SSH 主机" aria-label="SSH 主机" required value={host}
                placeholder="主机名或 IP 地址" onChange={(e) => setHost(e.target.value)} />
              <Input label="SSH 端口" aria-label="SSH 端口" type="number" required min="1" max="65535"
                value={port} onChange={(e) => setPort(e.target.value)} />
              <Input label="用户名" aria-label="用户名" required value={user} onChange={(e) => setUser(e.target.value)} />
            </div>
            {type === "key" && (
              <div className="flex items-end gap-2">
                <Input label="私钥路径" aria-label="私钥路径" placeholder="选择私钥文件或填写路径" required
                  value={keyPath} onChange={(e) => setKeyPath(e.target.value)} />
                <Button variant="secondary" type="button" className="h-[42px]" onClick={chooseKey} aria-label="选择私钥文件">
                  <FolderOpen size={16} />
                </Button>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              启动时再输入{type === "key" ? "私钥口令（如有）" : "密码"}，停止后清除。首次连接请核对主机指纹。
            </p>
          </>
        )}
        <div className="grid grid-cols-[9rem_1fr] items-end gap-4 border-t border-border pt-3">
          <Input label="本机 SOCKS5 端口" aria-label="本机 SOCKS5 端口" type="number" required min="1" max="65535"
            value={localPort} onChange={(e) => setLocalPort(e.target.value)} />
          <p className="text-xs leading-5 text-muted-foreground">仅监听 127.0.0.1。同机程序也可以使用，请勿通过内网穿透共享此端口。</p>
        </div>
        {saveError && <p role="alert" className="break-all text-red-500">{saveError}</p>}
      </form>
    </Dialog>
  );
}

export function StartDialog({ server, onStart, onClose }: {
  server: RoutingServer;
  onStart: (secret: string | null) => void;
  onClose: () => void;
}) {
  const password = server.auth.type === "password";
  const label = password ? "SSH 密码" : "私钥口令（可选）";
  return (
    <Dialog open title="启动分流" icon={KeyRound} onClose={onClose}
      footer={<>
        <Button variant="secondary" onClick={onClose}>取消</Button>
        <Button form="routing-start" type="submit">连接服务器</Button>
      </>}>
      <form id="routing-start" autoComplete="off" className="space-y-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          const secret = new FormData(e.currentTarget).get("secret");
          e.currentTarget.reset();
          onStart(typeof secret === "string" && secret !== "" ? secret : null);
        }}>
        <p className="font-mono break-all">{serverLabel(server)}</p>
        <Input autoFocus type="password" name="secret" required={password}
          label={label} aria-label={label} placeholder={password ? "请输入密码" : "未加密的私钥请留空"} />
        <p className="text-xs text-muted-foreground">仅供本次连接和断线重连使用，停止分流后清除。</p>
      </form>
    </Dialog>
  );
}
