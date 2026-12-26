import { useEffect, useState } from "react";
import { Info, MousePointerClick } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { showToast } from "@/components/ui";
import { errMsg } from "@/utils/errMsg";

interface ShellContextMenuState {
  supported: boolean;
  registered: boolean;
  note: string;
}

interface ShellIntegrationSettingsProps {
  onClose?: () => void;
  onStatusChange?: () => void;
}

export function ShellIntegrationSettings({
  onClose,
  onStatusChange,
}: ShellIntegrationSettingsProps) {
  const [state, setState] = useState<ShellContextMenuState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<ShellContextMenuState>("get_shell_context_menu_state")
      .then(setState)
      .catch(() => setState(null));
  }, []);

  async function toggle(enabled: boolean) {
    setBusy(true);
    try {
      await invoke("set_shell_context_menu", { enabled });
      setState((s) => (s ? { ...s, registered: enabled } : s));
      showToast("success", enabled ? "已添加右键菜单" : "已移除右键菜单");
      onStatusChange?.();
    } catch (e) {
      showToast("error", errMsg(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  }

  async function repair() {
    setBusy(true);
    try {
      await invoke("set_shell_context_menu", { enabled: true });
      setState((s) => (s ? { ...s, registered: true } : s));
      showToast("success", "右键菜单已重新注册");
      onStatusChange?.();
    } catch (e) {
      showToast("error", errMsg(e, "修复失败"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-gray-200">
        <h4 className="text-sm font-semibold text-gray-900">文件管理器右键菜单</h4>
        {onClose && (
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-blue-500 transition-colors"
          >
            收起
          </button>
        )}
      </div>

      {state?.supported ? (
        <div className="flex items-center justify-between gap-3 p-3 bg-gray-100 rounded-lg">
          <div className="flex items-center gap-2">
            <MousePointerClick className="w-4 h-4 text-gray-500 flex-shrink-0" />
            <div>
              <div className="text-sm text-gray-900">在资源管理器中显示「添加到 CodeShelf」</div>
              <div className="text-xs text-gray-500 mt-0.5">
                {state.registered ? "已注册：右键文件夹或文件夹空白处即可添加" : "未注册或已被移除"}
              </div>
            </div>
          </div>
          <div className="flex flex-shrink-0 gap-2">
            {state.registered && (
              <button
                disabled={busy}
                onClick={repair}
                className="py-1.5 px-3 rounded-lg text-sm font-medium bg-white text-gray-700 hover:bg-gray-50 dark:hover:bg-slate-700 border border-gray-200 transition-all disabled:opacity-50"
              >
                重新注册
              </button>
            )}
            <button
              disabled={busy}
              onClick={() => toggle(!state.registered)}
              className={`py-1.5 px-3 rounded-lg text-sm font-medium transition-all disabled:opacity-50 ${
                state.registered
                  ? "bg-gray-200 dark:bg-slate-700 text-gray-900 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-slate-600"
                  : "bg-blue-500 text-white hover:bg-blue-600"
              }`}
            >
              {state.registered ? "移除" : "添加"}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2 p-3 bg-gray-100 rounded-lg">
          <Info className="w-4 h-4 text-gray-500 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-gray-500">{state?.note || "正在读取…"}</div>
        </div>
      )}

      <div className="flex items-start gap-2 p-3 bg-gray-100 rounded-lg">
        <Info className="w-4 h-4 text-gray-500 flex-shrink-0 mt-0.5" />
        <div className="text-xs text-gray-500 space-y-1">
          <p>Windows 11：右键文件夹 →「显示更多选项」→「添加到 CodeShelf」。</p>
          <p>Windows 10：右键文件夹后直接显示。注册不需要管理员权限。</p>
          <p>若菜单未出现，请点击上方「重新注册」，然后重新打开资源管理器窗口。</p>
          <p>macOS：安装版启动一次后，在 Finder 的「快速操作」或「服务」中显示。</p>
        </div>
      </div>
    </div>
  );
}
