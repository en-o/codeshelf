import { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useUiStore } from "@/stores/uiStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { showToast } from "@/components/ui/Toast";
import { IS_MAC } from "@/utils/platform";
import { isDevApp } from "@/utils/appProfile";
import type { AppShortcutBinding } from "@/types";
import type { ToolType } from "@/types/toolbox";

// ============== 默认快捷键配置 ==============

export const DEFAULT_APP_SHORTCUTS: AppShortcutBinding[] = [
  // 全局
  { id: "show_window", label: "显示/隐藏窗口", description: "切换应用窗口显示状态", keys: "ctrl+alt+c", defaultKeys: "ctrl+alt+c", enabled: true, global: true },
  // 页面导航
  { id: "nav_shelf", label: "打开书架", description: "切换到书架页面", keys: "ctrl+1", defaultKeys: "ctrl+1", enabled: true, global: false },
  { id: "nav_dashboard", label: "打开仪表盘", description: "切换到仪表盘页面", keys: "ctrl+2", defaultKeys: "ctrl+2", enabled: true, global: false },
  { id: "nav_toolbox", label: "打开工具箱", description: "切换到工具箱页面", keys: "ctrl+3", defaultKeys: "ctrl+3", enabled: true, global: false },
  { id: "nav_settings", label: "打开设置", description: "切换到设置页面", keys: "ctrl+4", defaultKeys: "ctrl+4", enabled: true, global: false },
  // 快速打开工具
  { id: "tool_monitor", label: "系统监控", description: "快速打开系统监控工具", keys: "ctrl+shift+1", defaultKeys: "ctrl+shift+1", enabled: true, global: false },
  { id: "tool_download", label: "文件下载", description: "快速打开文件下载工具", keys: "ctrl+shift+2", defaultKeys: "ctrl+shift+2", enabled: true, global: false },
  { id: "tool_server", label: "本地服务", description: "快速打开本地服务工具", keys: "ctrl+shift+3", defaultKeys: "ctrl+shift+3", enabled: true, global: false },
  { id: "tool_claude", label: "Claude Code", description: "快速打开 Claude Code 配置管理", keys: "ctrl+shift+4", defaultKeys: "ctrl+shift+4", enabled: true, global: false },
  { id: "tool_netcat", label: "Netcat", description: "快速打开 Netcat 协议测试", keys: "ctrl+shift+5", defaultKeys: "ctrl+shift+5", enabled: true, global: false },
  { id: "tool_shortcuts", label: "快捷键备忘", description: "快速打开快捷键备忘录", keys: "ctrl+shift+6", defaultKeys: "ctrl+shift+6", enabled: true, global: false },
  { id: "tool_clipboard", label: "剪贴板历史", description: "打开剪贴板快速访问", keys: "ctrl+shift+v", defaultKeys: "ctrl+shift+v", enabled: true, global: true },
  // 其他
  { id: "toggle_sidebar", label: "切换侧边栏", description: "展开/收起侧边栏", keys: "ctrl+b", defaultKeys: "ctrl+b", enabled: true, global: false },
];

// ============== 按键匹配工具 ==============

function codeToKey(code: string): string {
  if (code.startsWith("Digit")) return code[5];
  if (code.startsWith("Key")) return code.slice(3).toLowerCase();
  if (code.startsWith("Numpad")) return "numpad" + code.slice(6).toLowerCase();
  const map: Record<string, string> = {
    Backslash: "\\", BracketLeft: "[", BracketRight: "]",
    Semicolon: ";", Quote: "'", Comma: ",", Period: ".",
    Slash: "/", Minus: "-", Equal: "=", Backquote: "`",
    Space: "space", Enter: "enter", Escape: "escape",
    Tab: "tab", Backspace: "backspace", Delete: "delete",
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
    Insert: "insert", CapsLock: "capslock",
  };
  if (map[code]) return map[code];
  if (/^F\d+$/.test(code)) return code.toLowerCase();
  return code.toLowerCase();
}

/**
 * 将规范化格式的快捷键转换为显示文本
 * "ctrl+shift+1" -> Mac: "Command + Shift + 1" / Win: "Ctrl + Shift + 1"
 */
export function displayKeys(keys: string): string {
  return keys
    .split("+")
    .map((part) => {
      switch (part) {
        case "ctrl": return IS_MAC ? "Command" : "Ctrl";
        case "alt": return IS_MAC ? "Option" : "Alt";
        case "shift": return "Shift";
        default:
          if (part.length === 1) return part.toUpperCase();
          if (/^f\d+$/.test(part)) return part.toUpperCase();
          return part.charAt(0).toUpperCase() + part.slice(1);
      }
    })
    .join(" + ");
}

/**
 * 从 KeyboardEvent 构建规范化快捷键字符串
 */
export function eventToKeys(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const parts: string[] = [];
  if (IS_MAC ? e.metaKey : e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");

  const modifiers = new Set(["Control", "Alt", "Shift", "Meta"]);
  if (modifiers.has(e.key)) return null;

  parts.push(codeToKey((e as KeyboardEvent).code || ""));
  return parts.join("+");
}

/**
 * 从 KeyboardEvent 构建修饰键预览
 */
export function eventToModifierPreview(e: KeyboardEvent | React.KeyboardEvent): string {
  const parts: string[] = [];
  if (IS_MAC ? e.metaKey : e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");
  return parts.length > 0 ? displayKeys(parts.join("+")) + " + ..." : "";
}

// ============== 动作执行 ==============

const TOOL_MAP: Record<string, ToolType> = {
  tool_monitor: "monitor",
  tool_download: "downloader",
  tool_server: "server",
  tool_claude: "claude",
  tool_netcat: "netcat",
  tool_shortcuts: "shortcuts",
  tool_clipboard: "clipboard",
};

function executeAction(actionId: string) {
  const uiStore = useUiStore.getState();
  const settingsStore = useSettingsStore.getState();

  if (actionId === "tool_shortcuts") {
    // 快捷键备忘：弹出快速查找弹窗
    uiStore.toggleShortcutQuickLookup();
  } else if (actionId === "tool_clipboard") {
    // 剪贴板历史：弹出快速访问弹窗
    uiStore.toggleClipboardQuickAccess();
  } else if (actionId.startsWith("nav_")) {
    const page = actionId.replace("nav_", "") as "shelf" | "dashboard" | "toolbox" | "settings";
    uiStore.setCurrentPage(page);
  } else if (actionId.startsWith("tool_") && TOOL_MAP[actionId]) {
    uiStore.navigateToTool(TOOL_MAP[actionId]);
  } else if (actionId === "toggle_sidebar") {
    settingsStore.setSidebarCollapsed(!settingsStore.sidebarCollapsed);
  }
}

/**
 * 弹窗类快捷键 — 只打开/收起弹窗，不暴露主界面
 */
const POPUP_ACTIONS = new Set(["tool_shortcuts", "tool_clipboard"]);

/**
 * 全局快捷键触发：先唤起窗口，再执行动作
 */
async function handleGlobalAction(actionId: string) {
  const win = getCurrentWindow();

  if (actionId === "show_window") {
    // 切换窗口可见性（基于 isVisible + isMinimized，避免 isFocused 因 Alt 键闪失）
    try {
      const visible = await win.isVisible();
      const minimized = visible && await win.isMinimized();
      if (visible && !minimized) {
        await win.hide();
      } else {
        // 显示窗口前，清理可能残留的弹窗状态；同时兜底窗口跑出屏幕/尺寸异常
        await recoverMainWindow();
      }
    } catch (err) {
      console.error("切换窗口失败:", err);
    }
    return;
  }

  // 弹窗类动作：不带主窗口，再次按下快捷键可以关闭
  if (POPUP_ACTIONS.has(actionId)) {
    const store = useUiStore.getState();
    const isPopupShowing =
      (actionId === "tool_clipboard" && store.showClipboardQuickAccess) ||
      (actionId === "tool_shortcuts" && store.showShortcutQuickLookup);

    if (isPopupShowing) {
      // 弹窗已打开 → 关闭弹窗，并在需要时自动隐藏窗口
      executeAction(actionId);
      store.setPopupCursorPosition(null);
      if (store.popupAutoHideWindow) {
        store.setPopupAutoHideWindow(false);
        try {
          await restoreWindowState();
          await win.hide();
        } catch (err) {
          console.error("隐藏窗口失败:", err);
        }
      }
      return;
    }

    // 弹窗未打开 → 打开弹窗
    try {
      const visible = await win.isVisible();
      const minimized = visible && await win.isMinimized();
      const wasHidden = !visible || minimized;

      // 剪贴板弹窗：获取光标位置并定位窗口
      if (actionId === "tool_clipboard" && wasHidden) {
        try {
          const pos: { x: number; y: number } = await invoke("get_cursor_position");
          store.setPopupCursorPosition(pos);

          // 保存原始窗口位置和尺寸，用于恢复
          const origPos = await win.outerPosition();
          const origSize = await win.outerSize();
          _savedWindowState = {
            x: origPos.x, y: origPos.y,
            width: origSize.width, height: origSize.height,
          };

          // 获取缩放因子（macOS Retina 为 2）
          const scaleFactor = await win.scaleFactor();
          const popupWidth = Math.round(540 * scaleFactor);
          const popupHeight = Math.round(500 * scaleFactor);
          // 光标坐标是逻辑坐标，需要转为物理坐标
          const cursorPhysX = Math.round(pos.x * scaleFactor);
          const cursorPhysY = Math.round(pos.y * scaleFactor);

          // 获取当前屏幕信息（Tauri 返回物理像素）
          const monitors = await (await import("@tauri-apps/api/window")).availableMonitors();
          const currentMonitor = monitors.find((m) => {
            const mx = m.position.x, my = m.position.y;
            const mw = m.size.width, mh = m.size.height;
            return cursorPhysX >= mx && cursorPhysX < mx + mw && cursorPhysY >= my && cursorPhysY < my + mh;
          }) || monitors[0];

          let newX = Math.round(cursorPhysX - popupWidth / 2);
          let newY = Math.round(cursorPhysY + 10 * scaleFactor); // 默认在光标下方

          if (currentMonitor) {
            const monitorBottom = currentMonitor.position.y + currentMonitor.size.height;
            const monitorRight = currentMonitor.position.x + currentMonitor.size.width;
            const monitorLeft = currentMonitor.position.x;
            const monitorTop = currentMonitor.position.y;

            // 如果光标在屏幕下半部分，弹窗在光标上方
            if (cursorPhysY > monitorTop + currentMonitor.size.height / 2) {
              newY = Math.round(cursorPhysY - popupHeight - 10 * scaleFactor);
            }
            // 防止溢出屏幕
            if (newX < monitorLeft) newX = monitorLeft;
            if (newX + popupWidth > monitorRight) newX = Math.round(monitorRight - popupWidth);
            if (newY < monitorTop) newY = monitorTop;
            if (newY + popupHeight > monitorBottom) newY = Math.round(monitorBottom - popupHeight);
          }

          const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
          await win.setSize(new PhysicalSize(popupWidth, popupHeight));
          await win.setPosition(new PhysicalPosition(newX, newY));
        } catch (err) {
          console.error("获取光标位置失败:", err);
          store.setPopupCursorPosition(null);
        }
      } else if (actionId === "tool_shortcuts" && wasHidden) {
        // 快捷键弹窗：也需要缩小窗口到弹窗大小
        try {
          const origPos = await win.outerPosition();
          const origSize = await win.outerSize();
          _savedWindowState = {
            x: origPos.x, y: origPos.y,
            width: origSize.width, height: origSize.height,
          };
          const scaleFactor = await win.scaleFactor();
          const popupWidth = Math.round(540 * scaleFactor);
          const popupHeight = Math.round(500 * scaleFactor);

          // 获取屏幕信息居中显示
          const monitors = await (await import("@tauri-apps/api/window")).availableMonitors();
          const monitor = monitors[0];
          if (monitor) {
            const cx = Math.round(monitor.position.x + (monitor.size.width - popupWidth) / 2);
            const cy = Math.round(monitor.position.y + (monitor.size.height - popupHeight) * 0.3);
            const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
            await win.setSize(new PhysicalSize(popupWidth, popupHeight));
            await win.setPosition(new PhysicalPosition(cx, cy));
          }
        } catch (err) {
          console.error("调整窗口失败:", err);
        }
        store.setPopupCursorPosition(null);
      } else {
        store.setPopupCursorPosition(null);
      }

      if (wasHidden) {
        store.setPopupAutoHideWindow(true);
        // 先设置弹窗状态，让遮罩层先渲染，再显示窗口，避免闪现主界面
        executeAction(actionId);
        await win.show();
        await win.unminimize();
        await win.setFocus();
      } else {
        executeAction(actionId);
      }
    } catch (err) {
      console.error("唤起窗口失败:", err);
      executeAction(actionId);
    }
    return;
  }

  // 其他动作：先确保窗口可见
  try {
    await win.show();
    await win.unminimize();
    await win.setFocus();
  } catch (err) {
    console.error("唤起窗口失败:", err);
  }

  executeAction(actionId);
}

// ============== 全局快捷键注册/注销 ==============

let shortcutsReady = false;

// 防止全局快捷键在窗口聚焦时 DOM keydown 与 OS 钩子双重触发
let _lastLocalHandled = { id: "", time: 0 };

// 保存窗口原始状态，用于弹窗关闭后恢复
let _savedWindowState: { x: number; y: number; width: number; height: number } | null = null;

/**
 * 恢复窗口到弹窗打开前的位置和尺寸
 */
export async function restoreWindowState() {
  if (!_savedWindowState) return;
  try {
    const win = getCurrentWindow();
    const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
    await win.setSize(new PhysicalSize(_savedWindowState.width, _savedWindowState.height));
    await win.setPosition(new PhysicalPosition(_savedWindowState.x, _savedWindowState.y));
  } catch (err) {
    console.error("恢复窗口状态失败:", err);
  } finally {
    _savedWindowState = null;
  }
}

/**
 * 用户明确要求唤起主窗口（托盘「显示主窗口」/ Dock / Spotlight 重新打开）时的自愈。
 *
 * 「菜单栏显示应用在运行，却怎么点都找不到窗口」有三种已知成因，这里一并兜住：
 * 1. 快捷弹窗（剪贴板 / 快捷键速查）模式的残留：窗口被缩成 540x500 摆在光标处，
 *    且主界面被 display:none 隐藏 —— 弹窗没走正常关闭路径时状态不会还原；
 * 2. 窗口被拖/移到屏幕之外（外接显示器拔掉后最常见；无边框窗口没有系统标题栏可救）；
 * 3. 窗口尺寸异常小于最小尺寸。
 */
export async function recoverMainWindow() {
  const win = getCurrentWindow();
  const store = useUiStore.getState();

  try {
    if (store.popupAutoHideWindow || store.showClipboardQuickAccess || store.showShortcutQuickLookup) {
      store.setPopupAutoHideWindow(false);
      store.setPopupCursorPosition(null);
      if (store.showClipboardQuickAccess) store.toggleClipboardQuickAccess();
      if (store.showShortcutQuickLookup) store.toggleShortcutQuickLookup();
      await restoreWindowState();
    }

    const { LogicalSize } = await import("@tauri-apps/api/dpi");
    const { availableMonitors } = await import("@tauri-apps/api/window");
    const scale = await win.scaleFactor();

    let size = await win.outerSize();
    if (size.width < 900 * scale || size.height < 600 * scale) {
      await win.setSize(new LogicalSize(1280, 800));
      size = await win.outerSize();
    }

    const pos = await win.outerPosition();
    const monitors = await availableMonitors();
    if (monitors.length > 0) {
      // 取顶部标题区中点：这是用户抓取/拖动窗口的位置，它不在任何屏幕内就等于「找不到」
      const probeX = pos.x + size.width / 2;
      const probeY = pos.y + 12 * scale;
      const onScreen = monitors.some(
        (m) =>
          probeX >= m.position.x &&
          probeX < m.position.x + m.size.width &&
          probeY >= m.position.y &&
          probeY < m.position.y + m.size.height
      );
      if (!onScreen) {
        await win.center();
      }
    }

    await win.show();
    await win.unminimize();
    await win.setFocus();
  } catch (err) {
    console.error("恢复主窗口失败:", err);
  }
}

async function registerGlobalShortcuts(shortcuts: AppShortcutBinding[]) {
  const globalBindings = shortcuts
    .filter((s) => s.enabled && s.global)
    .map((s) => ({ id: s.id, keys: s.keys }));
  try {
    await invoke("register_global_shortcuts", { shortcuts: globalBindings });
  } catch (err) {
    console.error("注册全局快捷键失败:", err);
    if (shortcutsReady) {
      showToast("warning", "全局快捷键注册失败", String(err), 5000);
    }
  }
}

async function unregisterGlobalShortcuts() {
  try {
    await invoke("unregister_all_global_shortcuts");
  } catch {
    // 忽略注销失败
  }
}

// ============== 初始化 ==============

/**
 * 确保应用快捷键已初始化（首次或旧版升级时补齐新条目）
 */
export async function ensureAppShortcuts(): Promise<AppShortcutBinding[]> {
  const { appShortcuts, setAppShortcuts } = useSettingsStore.getState();

  if (appShortcuts.length === 0) {
    // store 为空，先尝试从后端加载已保存的数据
    try {
      const saved: AppShortcutBinding[] = await invoke("get_app_shortcuts");
      if (saved && saved.length > 0) {
        shortcutsReady = true;
        // 不在这里 setAppShortcuts，统一由 ensureAppShortcutsPatched 设置一次
        return ensureAppShortcutsPatched(saved, setAppShortcuts, true);
      }
    } catch {
      // 读取失败，使用默认值
    }

    // 后端也没有数据，首次使用，写入默认值
    const defaults = DEFAULT_APP_SHORTCUTS;
    try {
      await invoke("save_app_shortcuts", { shortcuts: defaults });
    } catch (err) {
      console.error("保存默认快捷键失败:", err);
    }
    setAppShortcuts(defaults);
    shortcutsReady = true;
    return defaults;
  }

  return ensureAppShortcutsPatched(appShortcuts, setAppShortcuts, false);
}

async function ensureAppShortcutsPatched(
  appShortcuts: AppShortcutBinding[],
  setAppShortcuts: (s: AppShortcutBinding[]) => void,
  forceSet: boolean = false
): Promise<AppShortcutBinding[]> {
  // 检查是否有新增的默认条目（版本升级时）
  const existingIds = new Set(appShortcuts.map((s) => s.id));
  const newEntries = DEFAULT_APP_SHORTCUTS.filter((d) => !existingIds.has(d.id));

  // 一次性迁移：将旧默认 alt+shift+c 更新为新默认 ctrl+alt+c
  let needsSave = false;
  let patched = appShortcuts.map((s) => {
    const updated = { ...s, global: s.global ?? false };
    if (s.id === "show_window" && s.keys === "alt+shift+c") {
      updated.keys = "ctrl+alt+c";
      needsSave = true;
    }
    return updated;
  });

  if (newEntries.length > 0) {
    patched = [...patched, ...newEntries];
    needsSave = true;
  }

  if (needsSave) {
    try {
      await invoke("save_app_shortcuts", { shortcuts: patched });
    } catch (err) {
      console.error("补齐快捷键失败:", err);
    }
    setAppShortcuts(patched);
    shortcutsReady = true;
    return patched;
  }

  // 从后端加载时需要设置 store（此时 store 为空）
  if (forceSet) {
    setAppShortcuts(appShortcuts);
  }
  shortcutsReady = true;
  return appShortcuts;
}

// ============== Hook ==============

/**
 * 全局键盘快捷键监听 Hook
 * - 应用内快捷键：document keydown（处理所有已启用快捷键，含 global）
 * - 系统级快捷键：Windows 键盘钩子 + Tauri 事件（窗口不聚焦时触发）
 * - 去重机制：窗口聚焦时 DOM 先处理，OS 钩子事件通过时间戳去重跳过
 */
export function useAppShortcuts() {
  const appShortcuts = useSettingsStore((state) => state.appShortcuts);

  // 基于全局快捷键内容派生稳定 key，只有实际快捷键变化时才重新注册
  const globalShortcutsKey = useMemo(() => {
    return appShortcuts
      .filter((s) => s.global && s.enabled)
      .map((s) => `${s.id}:${s.keys}`)
      .sort()
      .join("|");
  }, [appShortcuts]);

  const appShortcutsRef = useRef(appShortcuts);
  appShortcutsRef.current = appShortcuts;

  // 应用内快捷键（DOM keydown）
  useEffect(() => {
    ensureAppShortcuts();

    function handleKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.target as HTMLElement)?.isContentEditable) return;

      const pressed = eventToKeys(e);
      if (!pressed) return;

      const { appShortcuts } = useSettingsStore.getState();
      // 匹配所有已启用的快捷键（全局快捷键在窗口聚焦时也由 DOM 处理）
      const binding = appShortcuts.find(
        (s) => s.enabled && s.keys === pressed
      );
      if (!binding) return;

      e.preventDefault();
      e.stopPropagation();
      // 弹窗类操作阻止事件继续传播到弹窗组件的 keydown 监听器，避免重复 toggle
      if (POPUP_ACTIONS.has(binding.id)) {
        e.stopImmediatePropagation();
      }

      if (binding.global) {
        // 标记为本地已处理，防止 OS 钩子事件重复触发
        _lastLocalHandled = { id: binding.id, time: Date.now() };
        handleGlobalAction(binding.id);
      } else {
        executeAction(binding.id);
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  // 系统级全局快捷键（Windows 键盘钩子事件监听）
  // 依赖 globalShortcutsKey（基于内容的稳定 key），而非 appShortcuts 引用
  // 这样 initializeApp/ensureAppShortcuts 多次 setAppShortcuts 不会重复注册
  useEffect(() => {
    if (isDevApp) return;
    registerGlobalShortcuts(appShortcutsRef.current);

    const unlistenPromise = listen<string>("global-shortcut-event", (event) => {
      // 跳过已由 DOM keydown 处理的事件（窗口聚焦时防止重复触发）
      const now = Date.now();
      if (_lastLocalHandled.id === event.payload && now - _lastLocalHandled.time < 500) {
        return;
      }
      handleGlobalAction(event.payload);
    });

    return () => {
      unregisterGlobalShortcuts();
      unlistenPromise.then((fn) => fn());
    };
  }, [globalShortcutsKey]);
}
