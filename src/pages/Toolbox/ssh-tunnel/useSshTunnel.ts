import { useEffect, useMemo, useState } from "react";
import { useTunnelList } from "../shared/useTunnelList";
import { importTunnelConfig } from "../shared/importTunnelConfig";
import { showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";
import { open, save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import {
  addSshTunnel,
  getSshTunnelGroupOrder,
  getSshTunnels,
  listLocalIps,
  listSshConfigHosts,
  removeSshTunnel,
  reorderSshTunnelGroups,
  reorderSshTunnels,
  setSshTunnelGroup,
  startSshTunnel,
  stopSshTunnel,
  testSshTunnel,
  updateSshTunnel,
} from "@/services/toolbox";
import { credentials, exportTunnel, SSH_FILE, validPort } from "@/services/ssh/tunnelConfig";
import { DEFAULT_SSH_GROUP } from "@/types/toolbox";
import type { SshTunnel, SshTunnelInput } from "@/types/toolbox";
import type { AuthType, DeleteConfirmState, TestState } from "./types";

const DEFAULT_PORT = "22";

export function useSshTunnel() {
  const {
    tunnels, setTunnels, groupOrder, setGroupOrder, loading, loadError, loadAll, refresh,
    handleStart, handleStop, cancelStart,
  } = useTunnelList(getSshTunnels, getSshTunnelGroupOrder, startSshTunnel, stopSshTunnel);
  const [submitting, setSubmitting] = useState(false);
  const [clearPassphrase, setClearPassphrase] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editing, setEditing] = useState<SshTunnel | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
  const [sshConfigHosts, setSshConfigHosts] = useState<string[]>([]);
  const [localIps, setLocalIps] = useState<string[]>([]);
  const [testState, setTestState] = useState<TestState | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);

  // 表单状态
  const [formName, setFormName] = useState("");
  const [formLocalPort, setFormLocalPort] = useState("");
  const [formRemoteHost, setFormRemoteHost] = useState("127.0.0.1");
  const [formRemotePort, setFormRemotePort] = useState("");
  const [formRemoteTls, setFormRemoteTls] = useState(false);
  const [formRemoteTlsSni, setFormRemoteTlsSni] = useState("");
  const [formSshHost, setFormSshHost] = useState("");
  const [formSshPort, setFormSshPort] = useState(DEFAULT_PORT);
  const [formSshUser, setFormSshUser] = useState("root");
  const [formAuthType, setFormAuthType] = useState<AuthType>("key");
  const [formKeyPath, setFormKeyPath] = useState("");
  const [formPassphrase, setFormPassphrase] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formHostAlias, setFormHostAlias] = useState("");
  const [formAutoReconnect, setFormAutoReconnect] = useState(true);
  // 默认只监听 127.0.0.1；勾选后才绑 0.0.0.0
  const [formExposeLan, setFormExposeLan] = useState(false);
  const [formGroup, setFormGroup] = useState(DEFAULT_SSH_GROUP);

  useEffect(() => {
    listSshConfigHosts()
      .then(setSshConfigHosts)
      .catch((err) => console.warn("读取 ~/.ssh/config 失败:", err));
    listLocalIps()
      .then(setLocalIps)
      .catch((err) => console.warn("读取本机 IP 失败:", err));
  }, []);

  // 已有分组（去重，默认分组置顶），供表单下拉与迁移菜单使用
  const groups = useMemo(() => {
    const set = new Set<string>([DEFAULT_SSH_GROUP]);
    for (const t of tunnels) {
      set.add(t.group || DEFAULT_SSH_GROUP);
    }
    return Array.from(set);
  }, [tunnels]);

  function resetForm() {
    setFormName("");
    setFormLocalPort("");
    setFormRemoteHost("127.0.0.1");
    setFormRemotePort("");
    setFormRemoteTls(false);
    setFormRemoteTlsSni("");
    setFormSshHost("");
    setFormSshPort(DEFAULT_PORT);
    setFormSshUser("root");
    setFormAuthType("key");
    setFormKeyPath("");
    setFormPassphrase("");
    setClearPassphrase(false);
    setFormPassword("");
    setFormHostAlias("");
    setFormAutoReconnect(true);
    setFormExposeLan(false);
    setFormGroup(DEFAULT_SSH_GROUP);
    setEditing(null);
  }

  function openCreateDialog() {
    resetForm();
    setShowAddDialog(true);
  }

  function closeFormDialog() {
    setShowAddDialog(false);
    resetForm();
  }

  // 用某条隧道填充表单（编辑与「复制创建」共用）
  function fillFormFromTunnel(t: SshTunnel) {
    setFormName(t.name);
    setFormLocalPort(String(t.localPort));
    setFormRemoteHost(t.remoteHost);
    setFormRemotePort(String(t.remotePort));
    setFormRemoteTls(t.remoteTls);
    setFormRemoteTlsSni(t.remoteTlsSni ?? "");
    const alias = t.auth.type === "sshConfig";
    setFormSshHost(alias ? "" : t.sshHost);
    setFormSshPort(alias ? DEFAULT_PORT : String(t.sshPort));
    setFormSshUser(alias ? "" : t.sshUser);
    setFormAuthType(t.auth.type);
    setFormKeyPath("");
    setFormPassphrase("");
    setFormPassword("");
    setClearPassphrase(false);
    setFormHostAlias(t.auth.type === "sshConfig" ? t.auth.hostAlias : "");
    setFormAutoReconnect(t.autoReconnect ?? true);
    setFormExposeLan(t.exposeLan === true);
    setFormGroup(t.group || DEFAULT_SSH_GROUP);
  }

  function openEditDialog(t: SshTunnel) {
    setEditing(t);
    fillFormFromTunnel(t);
    setShowAddDialog(true);
  }

  // 快捷复制创建：用现有隧道预填，但作为「新建」提交（不设 editing）
  function openDuplicateDialog(t: SshTunnel) {
    setEditing(null);
    fillFormFromTunnel(t);
    setFormName(`${t.name} 副本`);
    setShowAddDialog(true);
  }

  async function handleSelectKey() {
    try {
      const { homeDir, join } = await import("@tauri-apps/api/path");
      const home = await homeDir();
      // 跨平台拼接 — Windows: C:\Users\<user>\.ssh, macOS/Linux: ~/.ssh
      const sshDir = await join(home, ".ssh");
      const selected = await open({
        directory: false,
        multiple: false,
        title: "选择 SSH 私钥",
        defaultPath: sshDir,
      });
      if (selected) setFormKeyPath(selected as string);
    } catch (err) {
      console.error("选择私钥失败:", err);
    }
  }

  async function handleSubmit() {
    const localPort = Number(formLocalPort);
    const remotePort = Number(formRemotePort);
    const alias = formAuthType === "sshConfig";
    const sshPort = alias ? 22 : Number(formSshPort);
    if (!formName.trim() || !formRemoteHost.trim()) {
      showToast("warning", "请填写名称和目标主机");
      return;
    }
    if (!validPort(localPort) || !validPort(remotePort) || !validPort(sshPort)) {
      showToast("warning", "端口必须为 1 到 65535 的整数");
      return;
    }
    if (!alias && (!formSshHost.trim() || !formSshUser.trim())) {
      showToast("warning", "请填写 SSH 主机和用户");
      return;
    }
    let credential;
    try {
      credential = credentials(editing, {
        sshHost: formSshHost, sshPort: formSshPort, sshUser: formSshUser,
        authType: formAuthType, keyPath: formKeyPath, passphrase: formPassphrase,
        password: formPassword, hostAlias: formHostAlias, clearPassphrase,
      });
    } catch (err) {
      showToast("warning", errMsg(err));
      return;
    }

    const input: SshTunnelInput = {
      name: formName.trim(),
      localPort,
      remoteHost: formRemoteHost.trim(),
      remotePort,
      remoteTls: formRemoteTls,
      remoteTlsSni: formRemoteTls ? formRemoteTlsSni.trim() || undefined : undefined,
      sshHost: alias ? "" : formSshHost.trim(),
      sshPort,
      sshUser: alias ? undefined : formSshUser.trim(),
      ...credential,
      exposeLan: formExposeLan,
      autoReconnect: formAutoReconnect,
      group: formGroup.trim() || DEFAULT_SSH_GROUP,
    };

    setSubmitting(true);
    try {
      if (editing) {
        cancelStart(editing.id);
        await updateSshTunnel(editing.id, input);
      } else {
        await addSshTunnel(input);
      }
      closeFormDialog();
    } catch (err) {
      showToast("error", "保存 SSH 隧道失败", errMsg(err));
    } finally {
      setSubmitting(false);
      await loadAll();
    }
  }

  function handleRemove(t: SshTunnel) {
    setDeleteConfirm({ id: t.id, name: t.name });
  }

  async function confirmRemove() {
    if (!deleteConfirm) return;
    cancelStart(deleteConfirm.id);
    try {
      await removeSshTunnel(deleteConfirm.id);
    } catch (err) {
      showToast("error", "删除隧道失败", errMsg(err));
    } finally {
      setDeleteConfirm(null);
      await loadAll();
    }
  }

  async function handleCopyLocal(t: SshTunnel) {
    try {
      await navigator.clipboard.writeText(`127.0.0.1:${t.localPort}`);
      setCopiedId(t.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch (err) {
      console.error("复制失败:", err);
    }
  }

  async function handleTest(t: SshTunnel) {
    const pending = { tunnelId: t.id, loading: true };
    setTestState(pending);
    let result;
    try {
      result = await testSshTunnel(t.id);
    } catch (err) {
      result = {
        success: false,
        output: errMsg(err),
        method: "SSH",
        durationMs: 0,
      };
    }
    // 检测可能等待远端超时，关闭弹窗或开始另一轮测试后不再覆盖界面。
    setTestState((current) => current === pending ? { ...pending, loading: false, result } : current);
  }

  function dismissTest() {
    setTestState(null);
  }

  // 迁移分组：仅改分组、不停止运行中的隧道
  async function moveToGroup(t: SshTunnel, group: string) {
    if ((t.group || DEFAULT_SSH_GROUP) === group) return;
    try {
      await setSshTunnelGroup(t.id, group);
      loadAll();
    } catch (err) {
      console.error("迁移分组失败:", err);
      showToast("error", "迁移分组失败", errMsg(err));
    }
  }

  async function handleReorderGroups(nextOrder: string[]) {
    const prev = groupOrder;
    setGroupOrder(nextOrder);
    try {
      const saved = await reorderSshTunnelGroups(nextOrder);
      setGroupOrder(saved);
    } catch (err) {
      setGroupOrder(prev);
      showToast("error", "保存分组顺序失败", errMsg(err));
    }
  }

  async function handleReorderItems(group: string, orderedIds: string[]) {
    const rank = new Map(orderedIds.map((id, i) => [id, i]));
    setTunnels((list) =>
      list.map((t) => {
        if ((t.group || DEFAULT_SSH_GROUP) !== group) return t;
        const idx = rank.get(t.id);
        return idx !== undefined ? { ...t, sortOrder: idx } : t;
      }),
    );
    try {
      await reorderSshTunnels(group, orderedIds);
    } catch (err) {
      void loadAll();
      showToast("error", "保存成员顺序失败", errMsg(err));
    }
  }

  function openExportDialog() {
    if (tunnels.length === 0) {
      showToast("info", "暂无可导出的隧道");
      return;
    }
    setShowExportDialog(true);
  }

  function closeExportDialog() {
    setShowExportDialog(false);
  }

  // 选择性导出：只导出勾选的隧道
  async function confirmExport(selectedIds: string[]) {
    const list = tunnels.filter((t) => selectedIds.includes(t.id));
    if (list.length === 0) {
      setShowExportDialog(false);
      return;
    }
    try {
      const payload = {
        type: SSH_FILE,
        version: 1,
        tunnels: list.map(exportTunnel),
      };
      const filePath = await save({
        title: "导出 SSH 隧道配置",
        defaultPath: "ssh-tunnels.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (filePath) {
        await writeTextFile(filePath, JSON.stringify(payload, null, 2));
        setShowExportDialog(false);
      }
    } catch (err) {
      console.error("导出失败:", err);
      showToast("error", "导出失败", errMsg(err));
    }
  }

  return {
    tunnels,
    groupOrder,
    loading,
    showAddDialog,
    deleteConfirm,
    copiedId,
    sshConfigHosts,
    localIps,
    groups,
    testState,
    dismissTest,
    loadAll: refresh,
    loadError,
    openCreateDialog,
    openExportDialog,
    handleImport: () => importTunnelConfig(SSH_FILE, loadAll),
    listCallbacks: {
      onStart: handleStart,
      onStop: handleStop,
      onEdit: openEditDialog,
      onRemove: handleRemove,
      onCopyLocal: handleCopyLocal,
      onTest: handleTest,
      onDuplicate: openDuplicateDialog,
      onMoveToGroup: moveToGroup,
      onReorderGroups: handleReorderGroups,
      onReorderItems: handleReorderItems,
    },
    formProps: {
      editing,
      submitting,
      clearPassphrase,
      onClearPassphraseChange: setClearPassphrase,
      formName,
      formLocalPort,
      samePortName: tunnels.find((t) => t.id !== editing?.id && t.localPort === Number(formLocalPort))?.name,
      formRemoteHost,
      formRemotePort,
      formRemoteTls,
      formRemoteTlsSni,
      formSshHost,
      formSshPort,
      formSshUser,
      formAuthType,
      formKeyPath,
      formPassphrase,
      formPassword,
      formHostAlias,
      formAutoReconnect,
      formExposeLan,
      onFormExposeLanChange: setFormExposeLan,
      formGroup,
      sshConfigHosts,
      localIps,
      groups,
      onFormNameChange: setFormName,
      onFormLocalPortChange: setFormLocalPort,
      onFormRemoteHostChange: setFormRemoteHost,
      onFormRemotePortChange: setFormRemotePort,
      onFormRemoteTlsChange: setFormRemoteTls,
      onFormRemoteTlsSniChange: setFormRemoteTlsSni,
      onFormSshHostChange: setFormSshHost,
      onFormSshPortChange: setFormSshPort,
      onFormSshUserChange: setFormSshUser,
      onFormAuthTypeChange: setFormAuthType,
      onFormKeyPathChange: setFormKeyPath,
      onFormPassphraseChange: setFormPassphrase,
      onFormPasswordChange: setFormPassword,
      onFormHostAliasChange: setFormHostAlias,
      onFormAutoReconnectChange: setFormAutoReconnect,
      onFormGroupChange: setFormGroup,
      onSelectKey: handleSelectKey,
      onCancel: closeFormDialog,
      onSubmit: handleSubmit,
    },
    deleteDialogProps: deleteConfirm
      ? {
          confirm: deleteConfirm,
          onCancel: () => setDeleteConfirm(null),
          onConfirm: confirmRemove,
        }
      : null,
    exportDialogProps: showExportDialog
      ? {
          tunnels,
          onCancel: closeExportDialog,
          onConfirm: confirmExport,
        }
      : null,
  };
}
