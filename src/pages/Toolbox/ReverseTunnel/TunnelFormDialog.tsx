// 内网穿透 新增/修改表单：宽双列布局，自管字段 state。
// 顶部可「从已有映射填充」快速回填（新建时）。对外只回吐 ReverseTunnelInput。

import { useState, type ReactNode } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, FolderOpen, KeyRound, Lock, Settings2 } from "lucide-react";
import { Button, Input, showToast } from "@/components/ui";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";
import { canKeepPassword, credentials, supportedBind, validCallbackUrl, validPort } from "@/services/ssh/tunnelConfig";
import { errMsg } from "@/utils/errMsg";
import { GatewayPolicy, TunnelAuthNotice } from "../shared/TunnelMessages";
import type {
  ReverseTunnel as ReverseTunnelModel,
  ReverseTunnelInput,
} from "@/types/toolbox";

type AuthType = "key" | "password" | "sshConfig";

const AUTH_OPTIONS: Array<{ value: AuthType; label: string; icon: typeof KeyRound }> = [
  { value: "key", label: "私钥", icon: KeyRound },
  { value: "password", label: "密码", icon: Lock },
  { value: "sshConfig", label: "~/.ssh/config", icon: Settings2 },
];

interface FormFields {
  name: string;
  localHost: string;
  localPort: string;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  authType: AuthType;
  keyPath: string;
  passphrase: string;
  password: string;
  hostAlias: string;
  remotePort: string;
  remoteBindAddr: string;
  callbackUrl: string;
  clearPassphrase: boolean;
  autoReconnect: boolean;
  group: string;
}

function fieldsFromTunnel(t: ReverseTunnelModel | null): FormFields {
  if (!t) {
    return {
      name: "",
      localHost: "127.0.0.1",
      localPort: "",
      sshHost: "",
      sshPort: "22",
      sshUser: "root",
      authType: "key",
      keyPath: "",
      passphrase: "",
      password: "",
      hostAlias: "",
      remotePort: "",
      remoteBindAddr: "127.0.0.1",
      callbackUrl: "",
      clearPassphrase: false,
      autoReconnect: true,
      group: DEFAULT_SSH_GROUP,
    };
  }
  const alias = t.auth.type === "sshConfig";
  return {
    name: t.name,
    localHost: t.localHost,
    localPort: String(t.localPort),
    sshHost: alias ? "" : t.sshHost,
    sshPort: alias ? "22" : String(t.sshPort),
    sshUser: alias ? "" : t.sshUser,
    authType: t.auth.type,
    keyPath: "",
    passphrase: "",
    password: "",
    clearPassphrase: false,
    hostAlias: t.auth.type === "sshConfig" ? t.auth.hostAlias : "",
    remotePort: String(t.remotePort),
    remoteBindAddr: t.remoteBindAddr,
    callbackUrl: t.callbackUrl ?? "",
    autoReconnect: t.autoReconnect ?? true,
    group: t.group || DEFAULT_SSH_GROUP,
  };
}

interface TunnelFormDialogProps {
  mode: "create" | "edit";
  /** 初始值：编辑=被编辑项；复制=源项(名称已带"副本")；空白新建=null */
  initial: ReverseTunnelModel | null;
  groups: string[];
  sshConfigHosts: string[];
  /** 供「从已有填充」下拉使用（仅新建模式展示） */
  existingTunnels: ReverseTunnelModel[];
  onSubmit: (input: ReverseTunnelInput) => void | Promise<void>;
  onCancel: () => void;
}

export function TunnelFormDialog({
  mode,
  initial,
  groups,
  sshConfigHosts,
  existingTunnels,
  onSubmit,
  onCancel,
}: TunnelFormDialogProps) {
  const [f, setF] = useState<FormFields>(() => fieldsFromTunnel(initial));
  const [submitting, setSubmitting] = useState(false);

  const update = (patch: Partial<FormFields>) => setF((prev) => ({ ...prev, ...patch }));
  const showSshTarget = f.authType !== "sshConfig";
  const editing = mode === "edit" ? initial : null;
  const saved = editing?.auth.type === f.authType ? editing : null;
  const savedPassphrase = saved?.hasSavedSecret && !f.keyPath.trim();

  async function selectKey() {
    try {
      const { homeDir, join } = await import("@tauri-apps/api/path");
      const sshDir = await join(await homeDir(), ".ssh");
      const selected = await openFileDialog({
        directory: false,
        multiple: false,
        title: "选择 SSH 私钥",
        defaultPath: sshDir,
      });
      if (selected) update({ keyPath: selected as string });
    } catch (err) {
      console.error("选择私钥失败:", err);
    }
  }

  async function handleSubmit() {
    const lp = Number(f.localPort);
    const rp = Number(f.remotePort);
    const sp = showSshTarget ? Number(f.sshPort) : 22;
    if (!f.name.trim() || !f.localHost.trim()) {
      showToast("warning", "请填写名称和本地主机");
      return;
    }
    if (!validPort(lp) || !validPort(rp) || !validPort(sp)) {
      showToast("warning", "端口必须为 1 到 65535 的整数");
      return;
    }
    if (showSshTarget && (!f.sshHost.trim() || !f.sshUser.trim())) {
      showToast("warning", "请填写 SSH 主机和用户");
      return;
    }
    if (!supportedBind(f.remoteBindAddr)) {
      showToast("warning", "请选择支持的远端监听地址");
      return;
    }
    const callbackUrl = f.callbackUrl.trim();
    if (callbackUrl && !validCallbackUrl(callbackUrl)) {
      showToast("warning", "请填写完整的 HTTP 或 HTTPS 回调地址，不含登录凭据或片段");
      return;
    }
    let credential;
    try {
      credential = credentials(editing, f);
    } catch (err) {
      showToast("warning", errMsg(err));
      return;
    }

    const input: ReverseTunnelInput = {
      name: f.name.trim(),
      localHost: f.localHost.trim(),
      localPort: lp,
      sshHost: showSshTarget ? f.sshHost.trim() : "",
      sshPort: sp,
      sshUser: showSshTarget ? f.sshUser.trim() : undefined,
      ...credential,
      remoteBindAddr: f.remoteBindAddr,
      remotePort: rp,
      domain: editing?.domain ?? undefined,
      callbackUrl: callbackUrl || undefined,
      autoReconnect: f.autoReconnect,
      group: f.group.trim() || DEFAULT_SSH_GROUP,
    };

    setSubmitting(true);
    try {
      await onSubmit(input);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 top-8 z-50 flex items-center justify-center bg-black/50">
      <div className="mx-4 flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-gray-900">
        {/* header */}
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 px-6 py-4 dark:border-gray-800">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">
              {mode === "edit" ? "编辑映射" : "新建映射"}
            </h3>
            <p className="mt-0.5 truncate text-xs text-gray-400">
              相当于 <code className="font-mono">ssh -N -R 地址:远端端口:本地主机:本地端口 用户@VPS</code>
            </p>
            {editing && editing.status !== "stopped" && (
              <p className="mt-1 text-xs text-amber-600">保存会先停止当前映射，修改后需手动启动。</p>
            )}
          </div>
          {mode === "create" && existingTunnels.length > 0 && (
            <select
              className="shrink-0 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-xs text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300"
              value=""
              onChange={(e) => {
                const t = existingTunnels.find((x) => x.id === e.target.value);
                if (t) setF({ ...fieldsFromTunnel(t), name: `${t.name} 副本` });
              }}
              title="从已有映射填充，密码、私钥路径和口令除外"
            >
              <option value="">从已有填充…</option>
              {existingTunnels.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* body */}
        <div className="overflow-y-auto px-6 py-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="名称">
              <Input value={f.name} onChange={(e) => update({ name: e.target.value })} placeholder="如: 微信回调调试" />
            </Field>
            <Field label="分组">
              <Input
                value={f.group}
                onChange={(e) => update({ group: e.target.value })}
                placeholder={DEFAULT_SSH_GROUP}
                list="reverse-groups"
              />
              <datalist id="reverse-groups">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </Field>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {/* 左列：本地服务 + 公网映射 */}
            <div className="space-y-4">
              <Box title="本地服务" desc="接收转发请求的服务">
                <div className="grid grid-cols-[2fr_1fr] gap-3">
                  <Field label="本地主机">
                    <Input value={f.localHost} onChange={(e) => update({ localHost: e.target.value })} placeholder="127.0.0.1" />
                  </Field>
                  <Field label="本地端口">
                    <Input type="number" value={f.localPort} onChange={(e) => update({ localPort: e.target.value })} placeholder="8080" />
                  </Field>
                </div>
              </Box>

              <Box title="远端监听申请" desc="SSH 接受申请后仍需确认实际监听范围">
                <div className="grid grid-cols-[2fr_1fr] gap-3">
                  <Field label="申请地址">
                    <select
                      value={f.remoteBindAddr}
                      onChange={(e) => update({ remoteBindAddr: e.target.value })}
                      className="w-full rounded-lg border border-gray-200 bg-white p-2 text-sm dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
                    >
                      {!supportedBind(f.remoteBindAddr) && (
                        <option value={f.remoteBindAddr} disabled>{f.remoteBindAddr}（不支持）</option>
                      )}
                      <option value="127.0.0.1">127.0.0.1（回环）</option>
                      <option value="0.0.0.0">0.0.0.0（通配）</option>
                    </select>
                  </Field>
                  <Field label="远端端口">
                    <Input type="number" value={f.remotePort} onChange={(e) => update({ remotePort: e.target.value })} placeholder="9000" />
                  </Field>
                </div>
                <p className="text-xs leading-5 text-amber-600 dark:text-amber-400"><GatewayPolicy /></p>
                {f.remoteBindAddr !== "127.0.0.1" && (
                  <div className="flex gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-600 dark:border-red-700/60 dark:bg-red-900/20 dark:text-red-300">
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                    {supportedBind(f.remoteBindAddr)
                      ? "通配监听可能使其他设备访问本地服务，请限制来源并校验请求。"
                      : "旧配置的监听地址不受支持，请明确选择回环或通配地址。"}
                  </div>
                )}
                <Field label="外部回调 URL（可选）">
                  <Input value={f.callbackUrl} onChange={(e) => update({ callbackUrl: e.target.value })} placeholder="https://dev.example.com/wechat/callback" />
                </Field>
                <p className="text-xs leading-5 text-gray-500">
                  填写对外使用的完整地址，包含协议、外部端口和路径。此项用于展示、复制和导出，不会配置或检测公网入口。请勿填写密钥。
                </p>
                {editing?.domain && <p className="break-all text-xs text-gray-500">旧域名备注（仅供参考） {editing.domain}</p>}
              </Box>
            </div>

            {/* 右列：SSH 服务器 */}
            <Box title="SSH 服务器（你的 VPS）" desc="公网入口，需可 SSH 登录">
              <Field label="认证方式">
                <div className="flex w-fit gap-1 rounded-lg bg-gray-100 p-1 dark:bg-gray-800">
                  {AUTH_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = f.authType === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => update({ authType: opt.value })}
                        className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          active
                            ? "bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white"
                            : "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
                        }`}
                      >
                        <Icon size={13} />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </Field>

              {showSshTarget && (
                <>
                  <div className="grid grid-cols-[2fr_1fr] gap-3">
                    <Field label="SSH 主机">
                      <Input value={f.sshHost} onChange={(e) => update({ sshHost: e.target.value })} placeholder="vps.example.com" />
                    </Field>
                    <Field label="端口">
                      <Input type="number" value={f.sshPort} onChange={(e) => update({ sshPort: e.target.value })} placeholder="22" />
                    </Field>
                  </div>
                  <Field label="用户">
                    <Input value={f.sshUser} onChange={(e) => update({ sshUser: e.target.value })} placeholder="root、ubuntu" />
                  </Field>
                </>
              )}

              {f.authType === "key" && (
                <>
                  <Field label="私钥路径">
                    <div className="flex gap-2">
                      <Input
                        value={f.keyPath}
                        onChange={(e) => update({ keyPath: e.target.value })}
                        placeholder={saved?.hasSavedKey ? "已保存，留空沿用原私钥" : "~/.ssh/id_rsa"}
                        className="flex-1"
                      />
                      <Button onClick={selectKey} variant="secondary">
                        <FolderOpen size={16} />
                      </Button>
                    </div>
                  </Field>
                  <Field label="Passphrase（可选）">
                    <Input
                      type="password"
                      value={f.passphrase}
                      onChange={(e) => update({ passphrase: e.target.value })}
                      disabled={!!savedPassphrase && f.clearPassphrase}
                      placeholder={savedPassphrase ? "已保存，留空沿用原口令" : "私钥已加密时填写"}
                    />
                    {savedPassphrase && !f.passphrase && (
                      <label className="mt-2 flex items-center gap-2 text-xs text-gray-500">
                        <input type="checkbox" checked={f.clearPassphrase} onChange={(e) => update({ clearPassphrase: e.target.checked })} />
                        清除已保存的口令
                      </label>
                    )}
                  </Field>
                </>
              )}

              {f.authType === "password" && (
                <Field label="密码">
                  <Input
                    type="password"
                    value={f.password}
                    onChange={(e) => update({ password: e.target.value })}
                    placeholder={saved && canKeepPassword(saved, f.sshHost, f.sshPort, f.sshUser)
                      ? "已保存，留空沿用原密码" : "SSH 登录密码"}
                  />
                </Field>
              )}

              {f.authType === "sshConfig" && (
                <Field label="Host 别名（读取 ~/.ssh/config）">
                  <Input
                    value={f.hostAlias}
                    onChange={(e) => update({ hostAlias: e.target.value })}
                    placeholder="my-vps"
                    list="reverse-ssh-hosts"
                  />
                  <datalist id="reverse-ssh-hosts">
                    {sshConfigHosts.map((h) => (
                      <option key={h} value={h} />
                    ))}
                  </datalist>
                </Field>
              )}
              <TunnelAuthNotice alias={!showSshTarget} />
            </Box>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3">
            <label className="flex cursor-pointer select-none items-center gap-2">
              <input
                type="checkbox"
                checked={f.autoReconnect}
                onChange={(e) => update({ autoReconnect: e.target.checked })}
                className="h-4 w-4 accent-emerald-500"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">断线自动重连</span>
            </label>
          </div>
        </div>

        {/* footer */}
        <div className="flex justify-end gap-3 border-t border-gray-100 px-6 py-4 dark:border-gray-800">
          <Button onClick={onCancel} variant="secondary" disabled={submitting}>
            取消
          </Button>
          <Button onClick={handleSubmit} variant="primary" disabled={submitting}>
            {mode === "edit" ? "保存" : "创建"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-medium text-gray-500">{label}</label>
      {children}
    </div>
  );
}

function Box({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
      <div>
        <p className="text-sm font-medium text-gray-600 dark:text-gray-300">{title}</p>
        {desc && <p className="text-xs text-gray-400">{desc}</p>}
      </div>
      {children}
    </div>
  );
}
