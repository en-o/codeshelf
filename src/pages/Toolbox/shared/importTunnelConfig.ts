import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { parseTunnelFile, REVERSE_FILE, SSH_FILE } from "@/services/ssh/tunnelConfig";
import { importReverseTunnels, importSshTunnels } from "@/services/toolbox";
import { errMsg } from "@/utils/errMsg";

export async function importTunnelConfig(type: typeof SSH_FILE | typeof REVERSE_FILE, reload: () => Promise<void>) {
  try {
    const filePath = await open({
      title: type === SSH_FILE ? "导入 SSH 隧道配置" : "导入内网穿透配置",
      multiple: false,
      directory: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!filePath) return;
    const content = await readTextFile(filePath);
    const batch = type === SSH_FILE
      ? { type, inputs: parseTunnelFile(content, type) } as const
      : { type, inputs: parseTunnelFile(content, type) } as const;
    const { inputs } = batch;
    const wildcard = inputs.filter((t) => "remoteBindAddr" in t ? t.remoteBindAddr === "0.0.0.0" : t.exposeLan);
    if (wildcard.length && !(await confirmDialog({
      title: `${wildcard.length} 条配置使用通配监听`,
      description: type === SSH_FILE
        ? "这些隧道启动后将监听本机所有 IPv4 网卡（0.0.0.0），其他设备可能访问远端服务。"
        : "这些映射启动后将申请 0.0.0.0。GatewayPorts no 强制回环，yes 强制通配，clientspecified 按申请监听。请核实服务器实际监听与防火墙规则。",
      variant: "warning",
      confirmLabel: "导入并保持停止",
    }))) return;
    if (batch.type === SSH_FILE) await importSshTunnels(batch.inputs);
    else await importReverseTunnels(batch.inputs);
    await reload();

    const hints = [];
    const keys = inputs.filter((t) => t.auth.type === "key").length;
    const passwords = inputs.filter((t) => t.auth.type === "password").length;
    if (keys) hints.push(`${keys} 条需补填私钥路径，加密私钥还需口令`);
    if (passwords) hints.push(`${passwords} 条需补填 SSH 密码`);
    if (inputs.length > keys + passwords) hints.push("使用别名的配置请核对本机 SSH config");
    showToast(keys + passwords ? "warning" : "success", `已导入 ${inputs.length} 条配置`, hints.join("。"));
  } catch (err) {
    showToast("error", "导入失败", errMsg(err));
  }
}
