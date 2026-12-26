import { useEffect, useState } from "react";
import {
  FolderOpen,
  AlertCircle,
  Check,
  Monitor,
  Command,
  Apple,
  Settings,
  Play,
  Loader2,
  X,
  Wrench,
  Terminal,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { useEditorsStore, type TerminalConfig } from "@/stores/editorsStore";
import { showToast, Tip } from "@/components/ui";
import { detectPlatform } from "@/utils/platform";

interface TerminalSettingsProps {
  onClose?: () => void;
}

interface TerminalTestResult {
  available: boolean;
  error: string | null;
  suggested_path: string | null;
}

type TerminalType = TerminalConfig["type"];

interface TerminalOption {
  value: TerminalType;
  label: string;
  description: string;
  icon: typeof Terminal;
}

interface TerminalGroup {
  id: string;
  group: string;
  isOtherPlatform?: boolean;
  options: TerminalOption[];
}

export function TerminalSettings({ onClose }: TerminalSettingsProps) {
  const { terminalConfig, setTerminalConfig } = useEditorsStore();
  const [customPath, setCustomPath] = useState(terminalConfig.customPath || "");
  const [testingTerminal, setTestingTerminal] = useState<TerminalType | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TerminalTestResult>>({});
  const [editingPath, setEditingPath] = useState<TerminalType | null>(null);
  const [tempPath, setTempPath] = useState("");
  const [showOtherPlatforms, setShowOtherPlatforms] = useState(false);

  // 当异步水合更新 store 中的 customPath 时同步到本地输入框
  useEffect(() => {
    setCustomPath(terminalConfig.customPath || "");
  }, [terminalConfig.customPath]);

  const currentPlatform = detectPlatform();

  // 如果当前选中的终端属于非当前平台，默认展开其他平台区域以便用户看到当前选中项
  useEffect(() => {
    const isWindowsOption = terminalConfig.type === "powershell" || terminalConfig.type === "cmd";
    const isMacOption = terminalConfig.type === "terminal" || terminalConfig.type === "iterm";
    if (
      (currentPlatform === "macos" && isWindowsOption) ||
      (currentPlatform === "windows" && isMacOption) ||
      (currentPlatform === "linux" && (isWindowsOption || isMacOption))
    ) {
      setShowOtherPlatforms(true);
    }
  }, [terminalConfig.type, currentPlatform]);

  async function handleBrowsePath(forType?: TerminalType) {
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: "选择终端可执行文件",
      });

      if (typeof selected === "string" && selected) {
        if (forType && forType !== "custom") {
          setTempPath(selected);
        } else {
          setCustomPath(selected);
        }
      }
    } catch (error) {
      console.error("Failed to select file:", error);
    }
  }

  function handleTypeChange(type: TerminalConfig["type"]) {
    // 保留已有 customPath，避免切到其他终端后再切回自定义时路径丢失
    const preservedCustomPath =
      type === "custom" ? customPath.trim() || terminalConfig.customPath : terminalConfig.customPath;
    const newConfig: TerminalConfig = {
      ...terminalConfig,
      type,
      customPath: preservedCustomPath,
    };
    setTerminalConfig(newConfig);
  }

  function handleSaveCustomPath() {
    if (!customPath.trim()) return;
    setTerminalConfig({
      ...terminalConfig,
      type: "custom",
      customPath: customPath.trim(),
    });
    showToast("success", "自定义终端路径已保存");
  }

  async function handleTestTerminal(type: TerminalType) {
    if (type === "custom") return;

    setTestingTerminal(type);
    try {
      const savedPath = terminalConfig.paths?.[type as keyof typeof terminalConfig.paths];
      const result = await invoke<TerminalTestResult>("test_terminal", {
        terminalType: type,
        customPath: savedPath || null,
      });
      setTestResults((prev) => ({ ...prev, [type]: result }));

      if (result.available && result.suggested_path && !savedPath) {
        const newPaths = { ...terminalConfig.paths, [type]: result.suggested_path };
        setTerminalConfig({ ...terminalConfig, paths: newPaths });
      }
    } catch (error) {
      setTestResults((prev) => ({
        ...prev,
        [type]: {
          available: false,
          error: `测试失败: ${error}`,
          suggested_path: null,
        },
      }));
    } finally {
      setTestingTerminal(null);
    }
  }

  function handleStartEditPath(type: TerminalType) {
    setEditingPath(type);
    const savedPath = terminalConfig.paths?.[type as keyof typeof terminalConfig.paths];
    const suggestedPath = testResults[type]?.suggested_path;
    setTempPath(savedPath || suggestedPath || "");
  }

  async function handleSaveTerminalPath(type: TerminalType) {
    if (!tempPath.trim()) return;

    setTestingTerminal(type);
    try {
      const result = await invoke<TerminalTestResult>("test_terminal", {
        terminalType: type,
        customPath: tempPath.trim(),
      });

      if (result.available) {
        const newPaths = { ...terminalConfig.paths, [type]: tempPath.trim() };
        setTerminalConfig({ ...terminalConfig, paths: newPaths });
        setTestResults((prev) => ({ ...prev, [type]: result }));
        setEditingPath(null);
        setTempPath("");
        showToast("success", "终端路径验证通过并已保存");
      } else {
        setTestResults((prev) => ({
          ...prev,
          [type]: {
            available: false,
            error: result.error || "路径无效",
            suggested_path: result.suggested_path,
          },
        }));
      }
    } catch (error) {
      setTestResults((prev) => ({
        ...prev,
        [type]: {
          available: false,
          error: `验证失败: ${error}`,
          suggested_path: null,
        },
      }));
    } finally {
      setTestingTerminal(null);
    }
  }

  function handleCancelEdit() {
    setEditingPath(null);
    setTempPath("");
  }

  const defaultDescription =
    currentPlatform === "macos"
      ? "Terminal.app"
      : currentPlatform === "windows"
        ? "Windows Terminal / PowerShell"
        : "自动检测 gnome-terminal / konsole / xterm";

  const commonGroup: TerminalGroup = {
    id: "common",
    group: `通用${currentPlatform === "linux" ? "（推荐 Linux 用户使用）" : ""}`,
    options: [
      { value: "default", label: "系统默认", description: defaultDescription, icon: Terminal },
    ],
  };

  const windowsGroup: TerminalGroup = {
    id: "windows",
    group: `Windows${currentPlatform === "windows" ? "（当前系统）" : ""}`,
    isOtherPlatform: currentPlatform !== "windows",
    options: [
      { value: "powershell", label: "PowerShell", description: "Windows PowerShell", icon: Command },
      { value: "cmd", label: "CMD", description: "命令提示符", icon: Monitor },
    ],
  };

  const macosGroup: TerminalGroup = {
    id: "macos",
    group: `macOS${currentPlatform === "macos" ? "（当前系统）" : ""}`,
    isOtherPlatform: currentPlatform !== "macos",
    options: [
      { value: "terminal", label: "Terminal", description: "系统自带终端", icon: Apple },
      { value: "iterm", label: "iTerm2", description: "需已安装 iTerm2", icon: Command },
    ],
  };

  const customGroup: TerminalGroup = {
    id: "custom",
    group: "自定义",
    options: [
      { value: "custom", label: "自定义终端", description: "手动指定终端程序路径", icon: Settings },
    ],
  };

  const primaryGroups: TerminalGroup[] =
    currentPlatform === "macos"
      ? [commonGroup, macosGroup, customGroup]
      : currentPlatform === "windows"
        ? [commonGroup, windowsGroup, customGroup]
        : [commonGroup, customGroup];

  const otherGroups: TerminalGroup[] =
    currentPlatform === "macos"
      ? [windowsGroup]
      : currentPlatform === "windows"
        ? [macosGroup]
        : [macosGroup, windowsGroup];

  function getTestStatusIcon(type: TerminalType) {
    const result = testResults[type];
    if (!result) return null;
    if (result.available) {
      return <Check size={14} className="text-emerald-500" />;
    }
    return <X size={14} className="text-red-500" />;
  }

  function renderGroup(group: TerminalGroup) {
    return (
      <div key={group.id} className="space-y-2">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
          {group.group}
        </p>
        <div className="space-y-2">
          {group.options.map((option) => {
            const isSelected = option.value === terminalConfig.type;
            const Icon = option.icon;
            const testResult = testResults[option.value];
            const isEditing = editingPath === option.value;
            const isTesting = testingTerminal === option.value;
            const savedPath = terminalConfig.paths?.[option.value as keyof typeof terminalConfig.paths];

            return (
              <div key={option.value} className="space-y-2">
                <div
                  className={`w-full flex items-center gap-3 p-3 border rounded-lg transition-all ${
                    isSelected
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-950"
                      : "border-gray-200 hover:border-blue-400 hover:bg-gray-50 dark:hover:bg-slate-800"
                  }`}
                >
                  <button
                    onClick={() => handleTypeChange(option.value)}
                    className="flex items-center gap-3 flex-1 text-left min-w-0"
                  >
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                        isSelected ? "bg-blue-500 text-white" : "bg-gray-100 text-gray-500"
                      }`}
                    >
                      <Icon size={16} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-sm font-medium ${
                            isSelected ? "text-blue-600 dark:text-blue-300" : "text-gray-900"
                          }`}
                        >
                          {option.label}
                        </span>
                        {getTestStatusIcon(option.value)}
                      </div>
                      <div className="text-xs text-gray-500 truncate">
                        {savedPath ? `路径: ${savedPath}` : option.description}
                      </div>
                    </div>
                    {isSelected && <Check size={16} className="text-blue-500 flex-shrink-0" />}
                  </button>

                  {option.value !== "custom" && (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <Tip label="测试终端可用性">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTestTerminal(option.value);
                          }}
                          disabled={isTesting}
                          className="px-2 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 rounded transition-colors flex items-center gap-1 disabled:opacity-50"
                        >
                          {isTesting ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Play size={12} />
                          )}
                          测试
                        </button>
                      </Tip>
                      <Tip label="手动指定该终端路径">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleStartEditPath(option.value);
                          }}
                          className="px-2 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 rounded transition-colors flex items-center gap-1"
                        >
                          <Wrench size={12} />
                          路径
                        </button>
                      </Tip>
                    </div>
                  )}
                </div>

                {testResult && !isEditing && (
                  <div
                    className={`ml-11 p-2 rounded-lg text-xs border ${
                      testResult.available
                        ? "bg-emerald-50 dark:bg-emerald-950 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300"
                        : "bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300"
                    }`}
                  >
                    {testResult.available ? (
                      <span>
                        ✓ 终端可用
                        {testResult.suggested_path && `，路径: ${testResult.suggested_path}`}
                      </span>
                    ) : (
                      <span>✗ {testResult.error}</span>
                    )}
                  </div>
                )}

                {isEditing && (
                  <div className="ml-11 p-3 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg space-y-2">
                    <div className="text-xs text-amber-800 dark:text-amber-200 font-medium">
                      设置 {option.label} 路径
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={tempPath}
                        onChange={(e) => setTempPath(e.target.value)}
                        placeholder="输入终端可执行文件路径"
                        className="flex-1 px-2 py-1.5 bg-white border border-amber-300 dark:border-amber-700 rounded text-xs font-mono text-gray-900 placeholder-gray-400 focus:outline-none focus:border-amber-500"
                      />
                      <Tip label="选择可执行文件">
                        <button
                          onClick={() => handleBrowsePath(option.value)}
                          className="px-2 py-1.5 bg-white border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 rounded text-xs hover:bg-amber-100 dark:hover:bg-amber-900 transition-colors flex items-center gap-1"
                        >
                          <FolderOpen size={12} />
                        </button>
                      </Tip>
                    </div>
                    {testResult?.suggested_path && (
                      <div className="text-xs text-amber-700 dark:text-amber-300">
                        建议路径：
                        <code className="bg-amber-100 dark:bg-amber-900 px-1 rounded">
                          {testResult.suggested_path}
                        </code>
                        <button
                          onClick={() => setTempPath(testResult.suggested_path!)}
                          className="ml-2 text-amber-700 dark:text-amber-200 hover:underline font-medium"
                        >
                          使用此路径
                        </button>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleSaveTerminalPath(option.value)}
                        disabled={!tempPath.trim() || isTesting}
                        className="flex-1 py-1.5 bg-amber-500 text-white rounded text-xs font-medium hover:bg-amber-600 transition-colors disabled:opacity-50 flex items-center justify-center gap-1"
                      >
                        {isTesting ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Check size={12} />
                        )}
                        保存并测试
                      </button>
                      <button
                        onClick={handleCancelEdit}
                        className="px-3 py-1.5 bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-gray-200 rounded text-xs hover:bg-gray-300 dark:hover:bg-slate-600 transition-colors"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-gray-200">
        <h4 className="text-sm font-semibold text-gray-900">选择终端类型</h4>
        {onClose && (
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-blue-500 transition-colors"
          >
            收起
          </button>
        )}
      </div>

      {/* 说明文档 */}
      <div className="p-3 bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg">
        <div className="flex items-start gap-2">
          <AlertCircle size={16} className="text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-blue-900 dark:text-blue-200">
            选择打开项目目录时偏好的终端程序。点击「测试」可检测当前系统是否可用，如未检测到可点击「路径」手动指定。
          </div>
        </div>
      </div>

      {/* 当前平台与通用选项 */}
      <div className="space-y-4">
        {primaryGroups.map(renderGroup)}
      </div>

      {/* 自定义路径输入 */}
      {terminalConfig.type === "custom" && (
        <div className="p-4 bg-gray-50 border border-gray-200 rounded-lg space-y-3">
          <label className="block text-xs font-medium text-gray-900">
            自定义终端路径
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="选择或输入终端可执行文件路径"
              className="flex-1 px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm font-mono text-gray-900 placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            />
            <button
              onClick={() => handleBrowsePath()}
              className="px-3 py-2 bg-white border border-gray-200 text-gray-900 rounded-lg text-sm hover:bg-gray-100 transition-colors flex items-center gap-1.5"
            >
              <FolderOpen size={14} />
              浏览
            </button>
          </div>
          <button
            onClick={handleSaveCustomPath}
            disabled={!customPath.trim()}
            className="w-full py-2 bg-blue-500 text-white rounded-lg text-sm font-medium hover:bg-blue-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
          >
            <Check size={14} />
            保存路径
          </button>
        </div>
      )}

      {/* 其他平台选项折叠区 */}
      {otherGroups.length > 0 && (
        <div className="pt-2 border-t border-gray-200">
          <button
            type="button"
            onClick={() => setShowOtherPlatforms((v) => !v)}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-700 transition-colors"
          >
            {showOtherPlatforms ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>其他平台终端选项</span>
          </button>
          {showOtherPlatforms && (
            <div className="mt-3 space-y-4 opacity-90">
              {otherGroups.map(renderGroup)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
