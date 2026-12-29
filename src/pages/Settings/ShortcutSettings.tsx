import { useState, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RotateCcw, Keyboard, Pencil, X, Globe, AlertTriangle, Sparkles } from "lucide-react";
import { Button, showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { useSettingsStore } from "@/stores/settingsStore";
import { IS_MAC, IS_WINDOWS } from "@/utils/platform";
import { isDevApp } from "@/utils/appProfile";
import { errMsg } from "@/utils/errMsg";
import {
  DEFAULT_APP_SHORTCUTS,
  displayKeys,
  eventToKeys,
  eventToModifierPreview,
} from "@/hooks/useAppShortcuts";
import type { AppShortcutBinding } from "@/types";

interface ShortcutSettingsProps {
  onClose?: () => void;
}

const GROUPS: { label: string; ids: string[] }[] = [
  {
    label: "全局",
    ids: ["show_window"],
  },
  {
    label: "页面导航",
    ids: ["nav_shelf", "nav_dashboard", "nav_toolbox", "nav_settings"],
  },
  {
    label: "快速打开工具",
    ids: [
      "tool_monitor",
      "tool_download",
      "tool_server",
      "tool_claude",
      "tool_netcat",
      "tool_shortcuts",
      "tool_clipboard",
    ],
  },
  {
    label: "其他",
    ids: ["toggle_sidebar"],
  },
];

const BUILTIN_SHORTCUTS: { label: string; description: string; keys: string }[] = [
  { label: "命令面板 / 全局跳转", description: "快速切换页面、项目或任意工具", keys: "ctrl+k" },
  { label: "聚焦书架搜索", description: "在书架页面直接按斜杠定位搜索框", keys: "/" },
  {
    label: "工具后退 / 前进",
    description: "在已打开的多个工具之间快速来回切换",
    keys: IS_MAC ? "ctrl+[" : "alt+left",
  },
  { label: "关闭弹窗 / 退出批量", description: "关闭当前弹窗或取消书架批量选择", keys: "escape" },
];

function getConflictWarning(keys: string): string | null {
  if (!IS_WINDOWS) return null;
  const parts = keys.toLowerCase().split("+");
  if (parts.includes("alt") && parts.includes("shift") && !parts.includes("ctrl")) {
    return "Alt+Shift 在 Windows 上是默认的输入法切换热键，可能导致快捷键失效";
  }
  return null;
}

export function ShortcutSettings({ onClose }: ShortcutSettingsProps) {
  const { appShortcuts, setAppShortcuts } = useSettingsStore();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const captureRef = useRef<HTMLDivElement>(null);

  const shortcuts = appShortcuts.length > 0 ? appShortcuts : DEFAULT_APP_SHORTCUTS;

  function getShortcut(id: string): AppShortcutBinding | undefined {
    return shortcuts.find((s) => s.id === id);
  }

  function findDuplicateConflict(updated: AppShortcutBinding[]): string | null {
    const seen = new Map<string, string>();
    for (const item of updated) {
      if (!item.enabled) continue;
      const norm = item.keys.trim().toLowerCase();
      if (!norm) continue;
      const prev = seen.get(norm);
      if (prev) {
        return `「${item.label}」与「${prev}」的快捷键 ${displayKeys(item.keys)} 冲突`;
      }
      seen.set(norm, item.label);
    }
    return null;
  }

  async function saveAll(updated: AppShortcutBinding[], successMsg?: string) {
    const conflict = findDuplicateConflict(updated);
    if (conflict) {
      showToast("warning", "快捷键冲突", conflict);
      return;
    }

    const previous = appShortcuts;
    setAppShortcuts(updated);
    try {
      await invoke("save_app_shortcuts", { shortcuts: updated });
      if (successMsg) {
        showToast("success", successMsg);
      }
    } catch (err) {
      // 后端拒绝（例如冲突或写盘失败）时必须回滚前端状态并提示用户
      setAppShortcuts(previous);
      showToast("error", "保存快捷键失败", errMsg(err, "配置未写入磁盘，已恢复原设置"));
    }
  }

  function startCapture(id: string) {
    setEditingId(id);
    setPreview("");
    setTimeout(() => captureRef.current?.focus(), 0);
  }

  function handleCaptureKeyDown(e: React.KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();

    if (e.key === "Escape") {
      setEditingId(null);
      setPreview("");
      return;
    }

    const keys = eventToKeys(e);
    if (keys) {
      const updated = shortcuts.map((s) =>
        s.id === editingId ? { ...s, keys } : s
      );
      void saveAll(updated, "快捷键已更新");
      setEditingId(null);
      setPreview("");
    } else {
      setPreview(eventToModifierPreview(e));
    }
  }

  function handleCaptureKeyUp(e: React.KeyboardEvent) {
    e.preventDefault();
    if (!editingId) return;
    // 与 eventToKeys / eventToModifierPreview 保持完全一致的平台修饰键规则
    setPreview(eventToModifierPreview(e));
  }

  function toggleEnabled(id: string) {
    const updated = shortcuts.map((s) =>
      s.id === id ? { ...s, enabled: !s.enabled } : s
    );
    void saveAll(updated);
  }

  function toggleGlobal(id: string) {
    const updated = shortcuts.map((s) =>
      s.id === id ? { ...s, global: !s.global } : s
    );
    void saveAll(updated);
  }

  async function resetAll() {
    const confirmed = await confirmDialog({
      title: "恢复默认快捷键？",
      description: "所有自定义键位、启用状态与全局设置都将恢复为默认值。",
      variant: "warning",
      confirmLabel: "恢复默认",
    });
    if (!confirmed) return;
    void saveAll(DEFAULT_APP_SHORTCUTS, "已恢复默认快捷键");
  }

  function renderKeys(keys: string) {
    const display = displayKeys(keys);
    const parts = display
      .split("+")
      .map((k) => k.trim())
      .filter(Boolean);
    return (
      <span className="inline-flex items-center gap-1 flex-wrap">
        {parts.map((part, i) => (
          <span key={i} className="inline-flex items-center gap-1">
            {i > 0 && <span className="text-gray-400 text-xs">+</span>}
            <kbd className="px-1.5 py-0.5 text-xs font-mono bg-gray-100 border border-gray-300 dark:border-slate-600 rounded shadow-sm text-gray-700 min-w-[1.5rem] text-center">
              {part}
            </kbd>
          </span>
        ))}
      </span>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-gray-200">
        <h4 className="text-sm font-semibold text-gray-900">可自定义快捷键</h4>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={resetAll}>
            <RotateCcw size={14} className="mr-1" />
            恢复默认
          </Button>
          {onClose && (
            <button
              onClick={onClose}
              className="text-xs text-gray-500 hover:text-blue-500 transition-colors"
            >
              收起
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {GROUPS.map((group) => {
          const groupShortcuts = group.ids
            .map(getShortcut)
            .filter(Boolean) as AppShortcutBinding[];
          if (groupShortcuts.length === 0) return null;

          return (
            <div key={group.label}>
              <h4 className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">
                {isDevApp && group.label === "全局" ? "窗口" : group.label}
              </h4>
              <div className="border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100 bg-white">
                {groupShortcuts.map((shortcut) => (
                  <div
                    key={shortcut.id}
                    className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${
                      shortcut.enabled ? "" : "opacity-60"
                    }`}
                  >
                    {/* 标签 */}
                    <div className="flex-1 min-w-0">
                      <div className="text-sm text-gray-900">{shortcut.label}</div>
                      <div className="text-xs text-gray-500 truncate">
                        {shortcut.description}
                      </div>
                      {getConflictWarning(shortcut.keys) && (
                        <div className="flex items-center gap-1 mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                          <AlertTriangle size={11} className="flex-shrink-0" />
                          <span>{getConflictWarning(shortcut.keys)}</span>
                        </div>
                      )}
                    </div>

                    {/* 快捷键显示 / 录制区域 */}
                    <div className="flex-shrink-0">
                      {editingId === shortcut.id ? (
                        <div
                          ref={captureRef}
                          tabIndex={0}
                          onKeyDown={handleCaptureKeyDown}
                          onKeyUp={handleCaptureKeyUp}
                          onBlur={() => {
                            setEditingId(null);
                            setPreview("");
                          }}
                          className="flex items-center gap-2 px-3 py-1.5 text-sm border-2 border-blue-400 dark:border-blue-500 rounded-lg bg-blue-50 dark:bg-blue-950 animate-pulse focus:outline-none min-w-[160px]"
                        >
                          <Keyboard
                            size={14}
                            className="text-blue-500 flex-shrink-0"
                          />
                          <span className="text-blue-600 dark:text-blue-300 text-xs">
                            {preview || "按下快捷键组合 (Esc 取消)"}
                          </span>
                        </div>
                      ) : (
                        renderKeys(shortcut.keys)
                      )}
                    </div>

                    {/* 操作按钮 */}
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {editingId === shortcut.id ? (
                        <Tip label="取消录制">
                          <button
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setEditingId(null);
                              setPreview("");
                            }}
                            className="p-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded"
                          >
                            <X size={14} />
                          </button>
                        </Tip>
                      ) : (
                        <Tip label="修改快捷键" hint="点击后直接按下目标组合键">
                          <button
                            onClick={() => startCapture(shortcut.id)}
                            className="p-1.5 text-gray-400 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950 rounded transition-colors"
                          >
                            <Pencil size={13} />
                          </button>
                        </Tip>
                      )}

                      {!isDevApp && (
                        <Tip
                          label={shortcut.global ? "全局快捷键（已开启）" : "仅窗口内生效"}
                          hint={
                            shortcut.global
                              ? "最小化或藏入托盘时也能触发，点击改为仅窗口内"
                              : "点击设为全局，后台或托盘状态下也可直接触发"
                          }
                        >
                          <button
                            onClick={() => toggleGlobal(shortcut.id)}
                            className={`p-1.5 rounded transition-colors ${
                              shortcut.global
                                ? "text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950 hover:bg-emerald-100 dark:hover:bg-emerald-900"
                                : "text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                            }`}
                          >
                            <Globe size={13} />
                          </button>
                        </Tip>
                      )}

                      <Tip label={shortcut.enabled ? "已启用，点击禁用" : "已禁用，点击启用"}>
                        <button
                          onClick={() => toggleEnabled(shortcut.id)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ml-1 ${
                            shortcut.enabled
                              ? "bg-blue-500"
                              : "bg-gray-300 dark:bg-slate-600"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              shortcut.enabled
                                ? "translate-x-[18px]"
                                : "translate-x-[3px]"
                            }`}
                          />
                        </button>
                      </Tip>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* 内置快捷键速查 */}
      <div className="pt-2 border-t border-gray-200 space-y-2">
        <h4 className="text-xs font-medium text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
          <Sparkles size={12} className="text-blue-500" />
          内置快捷键速查（无需配置）
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {BUILTIN_SHORTCUTS.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 border border-gray-200"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-gray-900 truncate">{item.label}</div>
                <div className="text-[11px] text-gray-500 truncate">{item.description}</div>
              </div>
              <div className="flex-shrink-0">
                {item.label.includes("后退")
                  ? renderKeys(IS_MAC ? "ctrl+[" : "alt+left")
                  : renderKeys(item.keys)}
              </div>
            </div>
          ))}
        </div>
      </div>

      <p className="text-xs text-gray-500">
        {IS_MAC ? "macOS 下 Ctrl 自动映射为 Command 键。" : ""}
        {isDevApp ? "开发版不注册系统全局快捷键。" : (
          <>点击 <Globe size={11} className="inline -mt-0.5 text-emerald-500" /> 可将快捷键设为全局，最小化或托盘状态下也能触发。</>
        )}
        在输入框中不会触发窗口内快捷键。
      </p>
    </div>
  );
}
