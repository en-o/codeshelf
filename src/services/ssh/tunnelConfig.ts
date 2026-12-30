import {
  DEFAULT_SSH_GROUP,
  type ReverseTunnel,
  type ReverseTunnelInput,
  type SshAuthMethod,
  type SshTunnel,
  type SshTunnelInput,
} from "@/types/toolbox";

type Tunnel = SshTunnel | ReverseTunnel;
type RecordData = Record<string, unknown>;

export const SSH_FILE = "codeshelf-ssh-tunnels";
export const REVERSE_FILE = "codeshelf-reverse-tunnels";

export function validPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535;
}

export function supportedBind(value: unknown): boolean {
  return value === "127.0.0.1" || value === "0.0.0.0";
}

/** 只检查填写的地址，不探测外网，也不从服务器名或旧版 domain 拼接 URL。 */
export function validCallbackUrl(value: string): boolean {
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\#]/.test(value) || /^https?:\/\/[^/?]+:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password && url.port !== "0";
  } catch {
    return false;
  }
}

export function sshEndpoint(t: Tunnel): string {
  if (t.auth.type === "sshConfig" && (t.status !== "running" || !t.sshHost)) {
    return `别名 ${t.auth.hostAlias}`;
  }
  const host = t.sshHost.includes(":") ? `[${t.sshHost}]` : t.sshHost;
  return `${t.sshUser ? t.sshUser + "@" : ""}${host}:${t.sshPort}`;
}

export function missingCredential(t: Tunnel) {
  if (t.auth.type === "key" && !t.hasSavedKey) return "请编辑并补填私钥路径";
  if (t.auth.type === "password" && !t.hasSavedSecret) return "请编辑并补填 SSH 密码";
  return "";
}

interface AuthFields {
  authType: SshAuthMethod["type"];
  sshHost: string;
  sshPort: string;
  sshUser: string;
  keyPath: string;
  passphrase: string;
  password: string;
  hostAlias: string;
  clearPassphrase: boolean;
}

export function canKeepPassword(t: Tunnel, host: string, port: string, user: string) {
  return t.hasSavedSecret && t.auth.type === "password"
    && t.sshHost === host.trim() && t.sshPort === Number(port) && t.sshUser === user.trim();
}

/** 只有编辑同一条记录且未更换私钥时才可沿用已保存的私钥口令。 */
export function credentials(editing: Tunnel | null, fields: AuthFields) {
  const { authType: type, keyPath, passphrase, password, hostAlias, clearPassphrase } = fields;
  const saved = editing?.auth.type === type ? editing : null;
  if (type === "key") {
    const keepKey = !!saved?.hasSavedKey && !keyPath.trim();
    if (!keepKey && !keyPath.trim()) throw new Error("请选择私钥文件");
    const auth: SshAuthMethod = { type, keyPath: keyPath.trim(), passphrase: passphrase || undefined };
    return { auth, keepKey, keepSecret: keepKey && !!saved?.hasSavedSecret && !passphrase && !clearPassphrase };
  }
  if (type === "password") {
    const keepSecret = !password && !!saved && canKeepPassword(saved, fields.sshHost, fields.sshPort, fields.sshUser);
    if (!password && saved?.hasSavedSecret && !keepSecret) {
      throw new Error("SSH 主机、端口或用户已更改，请重新输入密码");
    }
    if (!password && !keepSecret) throw new Error("请输入 SSH 密码");
    const auth: SshAuthMethod = { type, password };
    return { auth, keepKey: false, keepSecret };
  }
  if (!hostAlias.trim()) throw new Error("请选择或输入 SSH config Host 别名");
  const auth: SshAuthMethod = { type, hostAlias: hostAlias.trim() };
  return { auth, keepKey: false, keepSecret: false };
}

function record(value: unknown): value is RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function required(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`缺少有效的${label}`);
  return value.trim();
}

// 只允许传递认证类型和别名。早期版本导出时可能带有明文口令，导入时同样移除。
function portableAuth(value: unknown): SshAuthMethod {
  if (record(value)) {
    if (value.type === "key") return { type: "key", keyPath: "" };
    if (value.type === "password") return { type: "password", password: "" };
    if (value.type === "sshConfig") {
      return { type: "sshConfig", hostAlias: required(value.hostAlias, "SSH 别名") };
    }
  }
  throw new Error("缺少有效的 SSH 认证方式");
}

export function exportTunnel(t: Tunnel) {
  const alias = t.auth.type === "sshConfig";
  const common = {
    name: t.name,
    localPort: t.localPort,
    remotePort: t.remotePort,
    sshHost: alias ? "" : t.sshHost,
    sshPort: alias ? undefined : t.sshPort,
    sshUser: alias ? undefined : t.sshUser,
    auth: portableAuth(t.auth),
    autoReconnect: t.autoReconnect,
    group: t.group || DEFAULT_SSH_GROUP,
  };
  if ("localHost" in t) {
    return {
      ...common, localHost: t.localHost, remoteBindAddr: t.remoteBindAddr,
      domain: t.domain ?? undefined, callbackUrl: t.callbackUrl ?? undefined,
    };
  }
  return {
    ...common, remoteHost: t.remoteHost, remoteTls: t.remoteTls,
    remoteTlsSni: t.remoteTlsSni, exposeLan: t.exposeLan,
  };
}

function optionalText(value: unknown, label: string) {
  if (value == null) return;
  if (typeof value !== "string") throw new Error(`${label}应为文本`);
  return value.trim() || undefined;
}

function optionalBool(value: unknown, label: string) {
  if (value === undefined || typeof value === "boolean") return value;
  throw new Error(`${label}应为布尔值`);
}

function importItem(item: unknown, type: string): SshTunnelInput | ReverseTunnelInput {
  if (!record(item)) throw new Error("配置应为对象");
  const auth = portableAuth(item.auth);
  const alias = auth.type === "sshConfig";
  const sshPort = alias ? 22 : item.sshPort ?? 22;
  if (!validPort(item.localPort) || !validPort(item.remotePort) || !validPort(sshPort)) {
    throw new Error("端口必须为 1 到 65535 的整数");
  }
  const common = {
    name: required(item.name, "名称"),
    localPort: item.localPort,
    remotePort: item.remotePort,
    sshHost: alias ? "" : required(item.sshHost, "SSH 主机"),
    sshPort,
    sshUser: alias ? undefined : required(item.sshUser, "SSH 用户"),
    auth,
    keepKey: false,
    keepSecret: false,
    autoReconnect: optionalBool(item.autoReconnect, "自动重连"),
    group: optionalText(item.group, "分组") ?? DEFAULT_SSH_GROUP,
  };
  if (type === SSH_FILE) {
    if ("localHost" in item || "remoteBindAddr" in item || "callbackUrl" in item || "domain" in item) {
      throw new Error("SSH 隧道不能含有内网穿透字段");
    }
    return {
      ...common,
      remoteHost: required(item.remoteHost, "远端目标主机"),
      remoteTls: optionalBool(item.remoteTls, "远端 TLS") ?? false,
      remoteTlsSni: optionalText(item.remoteTlsSni, "TLS 服务器名"),
      exposeLan: optionalBool(item.exposeLan, "局域网开放") ?? false,
    };
  }
  if ("remoteHost" in item || "exposeLan" in item || "remoteTls" in item || "remoteTlsSni" in item) {
    throw new Error("内网穿透不能含有 SSH 正向转发字段");
  }
  const bind = item.remoteBindAddr === undefined ? "127.0.0.1" : item.remoteBindAddr;
  if (typeof bind !== "string" || !supportedBind(bind)) throw new Error("监听申请仅支持 127.0.0.1 或 0.0.0.0");
  const callbackUrl = optionalText(item.callbackUrl, "回调地址");
  if (callbackUrl && !validCallbackUrl(callbackUrl)) throw new Error("请填写完整的 HTTP 或 HTTPS 回调地址");
  return {
    ...common,
    localHost: required(item.localHost, "本地服务主机"),
    remoteBindAddr: bind,
    domain: optionalText(item.domain, "旧域名"),
    callbackUrl,
  };
}

/** 先检查整份文件，避免前几条已落盘才发现文件内混入另一种工具的配置。 */
export function parseTunnelFile(content: string, type: typeof SSH_FILE): SshTunnelInput[];
export function parseTunnelFile(content: string, type: typeof REVERSE_FILE): ReverseTunnelInput[];
export function parseTunnelFile(content: string, type: string) {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    // 解析器原始错误可能包含文件中的密码片段。
    throw new Error("导入文件不是有效的 JSON");
  }
  if (record(data)) {
    if (data.type !== type) throw new Error(`请使用${type === SSH_FILE ? " SSH 隧道" : "内网穿透"}导出的配置文件`);
    if (data.version !== 1) throw new Error("仅支持版本 1 的隧道配置");
    data = data.tunnels;
  }
  // 旧版裸数组没有文件头，每条记录仍必须完整且方向一致。
  if (!Array.isArray(data) || !data.length) throw new Error("导入文件中没有隧道配置");
  return data.map((item: unknown, index) => {
    try {
      return importItem(item, type);
    } catch (error) {
      throw new Error(`第 ${index + 1} 条配置无效，${(error as Error).message}`);
    }
  });
}
