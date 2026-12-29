import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import {
  CheckCircle,
  XCircle,
  Loader2,
  ExternalLink,
  Github,
  Heart,
  FolderOpen,
  Copy,
  Check,
  Trash2,
  Download,
  AlertCircle,
} from "lucide-react";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import { appName } from "@/utils/appProfile";

interface DependencyStatus {
  name: string;
  description: string;
  required: boolean;
  checking: boolean;
  installed: boolean | null;
  version: string | null;
  downloadUrl: string;
}

interface AppPaths {
  data_dir: string;
  config_dir: string;
  cache_dir: string;
  log_dir: string;
  install_dir: string;
}

interface AboutSettingsProps {
  onClose?: () => void;
}

const TECH_STACK = [
  { name: "Tauri", version: "2.x", color: "bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300" },
  { name: "React", version: "19.x", color: "bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300" },
  { name: "TypeScript", version: "5.x", color: "bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300" },
  { name: "Rust", version: "1.x", color: "bg-orange-100 dark:bg-orange-950 text-orange-800 dark:text-orange-300" },
  { name: "Tailwind CSS", version: "4.x", color: "bg-cyan-100 dark:bg-cyan-950 text-cyan-800 dark:text-cyan-300" },
  { name: "Zustand", version: "5.x", color: "bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300" },
  { name: "SQLite", version: "SQLx", color: "bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300" },
  { name: "Lucide", version: "Icons", color: "bg-gray-100 text-gray-700" },
];

export function AboutSettings({ onClose }: AboutSettingsProps) {
  const [appVersion, setAppVersion] = useState<string>("...");
  const [appPaths, setAppPaths] = useState<AppPaths | null>(null);
  const { copy, copiedLabel: copiedPath } = useCopyToClipboard();
  const [clearingLogs, setClearingLogs] = useState(false);
  const [dependencies, setDependencies] = useState<DependencyStatus[]>([
    {
      name: "Git",
      description: "版本控制系统，用于管理项目仓库",
      required: true,
      checking: true,
      installed: null,
      version: null,
      downloadUrl: "https://git-scm.com/downloads",
    },
    {
      name: "Node.js",
      description: "JavaScript 运行时，用于内置 Agent 与脚本能力",
      required: false,
      checking: true,
      installed: null,
      version: null,
      downloadUrl: "https://nodejs.org/",
    },
  ]);

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion("未知"));
    void checkDependencies();
    void loadAppPaths();
  }, []);

  const loadAppPaths = async () => {
    try {
      const paths = await invoke<AppPaths>("get_app_paths");
      setAppPaths(paths);
    } catch (e) {
      console.error("Failed to get app paths:", e);
    }
  };

  const checkDependencies = async () => {
    try {
      const gitVersion = await invoke<string>("check_git_version");
      updateDependency("Git", true, gitVersion);
    } catch {
      updateDependency("Git", false, null);
    }

    try {
      const nodeVersion = await invoke<string>("check_node_version");
      updateDependency("Node.js", true, nodeVersion);
    } catch {
      updateDependency("Node.js", false, null);
    }
  };

  const updateDependency = (name: string, installed: boolean, version: string | null) => {
    setDependencies((prev) =>
      prev.map((dep) =>
        dep.name === name ? { ...dep, checking: false, installed, version } : dep
      )
    );
  };

  const openUrl = async (url: string) => {
    try {
      await invoke("open_url", { url });
    } catch (e) {
      showToast("error", "打开链接失败", errMsg(e, url));
    }
  };

  const openFolder = async (path: string) => {
    try {
      await invoke("open_in_explorer", { path });
    } catch (e) {
      showToast("error", "打开目录失败", errMsg(e, path));
    }
  };

  const copyToClipboard = (path: string, label: string) => {
    copy(path, label);
    showToast("success", `已复制${label}路径`);
  };

  const clearLogs = async () => {
    const confirmed = await confirmDialog({
      title: "清除运行日志？",
      description: "将清空日志目录中的历史日志文件，不会影响项目数据与配置。",
      variant: "warning",
      confirmLabel: "清除日志",
    });
    if (!confirmed) return;

    setClearingLogs(true);
    try {
      const result = await invoke<string>("clear_logs");
      showToast("success", result || "日志已清除");
    } catch (e) {
      showToast("error", "清除日志失败", errMsg(e, "请检查文件权限"));
    } finally {
      setClearingLogs(false);
    }
  };

  const pathItems = appPaths
    ? [
        { label: "数据目录", path: appPaths.data_dir, description: "存储项目数据、数据库与设置" },
        { label: "日志目录", path: appPaths.log_dir, description: "存储应用运行日志", canClear: true },
        { label: "安装目录", path: appPaths.install_dir, description: "应用程序安装位置" },
      ]
    : [];

  return (
    <div className="space-y-6">
      {onClose && (
        <div className="flex items-center justify-between pb-3 border-b border-gray-200">
          <h4 className="text-sm font-semibold text-gray-900">关于 {appName()}</h4>
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-blue-500 transition-colors"
          >
            收起
          </button>
        </div>
      )}

      {/* 应用信息 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">应用信息</h3>

        <div className="p-4 rounded-xl border border-gray-200 bg-gray-50 space-y-3">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 bg-gradient-to-br from-blue-500 to-purple-600 rounded-2xl flex items-center justify-center text-white text-xl font-bold shadow-md flex-shrink-0">
              CS
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-900">{appName()}</h2>
              <p className="text-xs text-gray-500">代码书架 — 本地项目管理 · AI 助手 · 开发者工具箱</p>
              <p className="text-xs text-blue-500 font-medium mt-1">v{appVersion}</p>
            </div>
          </div>

          <div className="pt-3 border-t border-gray-200 flex items-center gap-4">
            <button
              onClick={() => openUrl("https://github.com/en-o/codeshelf")}
              className="flex items-center gap-1.5 text-xs text-gray-600 hover:text-blue-500 transition-colors"
            >
              <Github size={14} />
              <span>GitHub</span>
              <ExternalLink size={11} />
            </button>
            <span className="text-gray-300 dark:text-slate-600">|</span>
            <span className="flex items-center gap-1 text-xs text-gray-500">
              Made with <Heart size={13} className="text-red-500" /> by en-o
            </span>
          </div>
        </div>
      </div>

      {/* 项目仓库 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">项目仓库</h3>

        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => openUrl("https://github.com/en-o/codeshelf")}
            className="flex items-center gap-2.5 p-3 rounded-lg border border-gray-200 bg-white hover:border-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950 transition-colors text-left"
          >
            <Github size={18} className="text-gray-700 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-900">源代码</div>
              <div className="text-xs text-gray-500">查看项目源码</div>
            </div>
            <ExternalLink size={12} className="ml-auto text-gray-400 flex-shrink-0" />
          </button>

          <button
            onClick={() => openUrl("https://github.com/en-o/codeshelf/releases")}
            className="flex items-center gap-2.5 p-3 rounded-lg border border-gray-200 bg-white hover:border-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950 transition-colors text-left"
          >
            <Download size={18} className="text-emerald-600 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-900">版本发布</div>
              <div className="text-xs text-gray-500">下载历史版本</div>
            </div>
            <ExternalLink size={12} className="ml-auto text-gray-400 flex-shrink-0" />
          </button>

          <button
            onClick={() => openUrl("https://github.com/en-o/codeshelf/issues")}
            className="flex items-center gap-2.5 p-3 rounded-lg border border-gray-200 bg-white hover:border-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950 transition-colors text-left"
          >
            <AlertCircle size={18} className="text-orange-500 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-900">问题反馈</div>
              <div className="text-xs text-gray-500">报告 Bug 或建议</div>
            </div>
            <ExternalLink size={12} className="ml-auto text-gray-400 flex-shrink-0" />
          </button>

          <button
            onClick={() => openUrl("https://github.com/en-o/codeshelf/stargazers")}
            className="flex items-center gap-2.5 p-3 rounded-lg border border-gray-200 bg-white hover:border-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950 transition-colors text-left"
          >
            <Heart size={18} className="text-amber-500 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-gray-900">支持项目</div>
              <div className="text-xs text-gray-500">给个 Star 鼓励一下</div>
            </div>
            <ExternalLink size={12} className="ml-auto text-gray-400 flex-shrink-0" />
          </button>
        </div>
      </div>

      {/* 系统依赖 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">系统依赖</h3>

        <div className="space-y-2">
          {dependencies.map((dep) => (
            <div
              key={dep.name}
              className="p-3.5 rounded-xl border border-gray-200 bg-white flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                {dep.checking ? (
                  <Loader2 size={18} className="text-blue-500 animate-spin flex-shrink-0" />
                ) : dep.installed ? (
                  <CheckCircle size={18} className="text-emerald-500 flex-shrink-0" />
                ) : (
                  <XCircle size={18} className="text-red-500 flex-shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm text-gray-900">{dep.name}</span>
                    {dep.required ? (
                      <span className="text-[11px] px-1.5 py-0.5 bg-red-100 dark:bg-red-950 text-red-600 dark:text-red-300 rounded">
                        必需
                      </span>
                    ) : (
                      <span className="text-[11px] px-1.5 py-0.5 bg-gray-100 text-gray-500 rounded">
                        可选
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">{dep.description}</p>
                </div>
              </div>

              <div className="flex items-center gap-3 flex-shrink-0">
                {dep.checking ? (
                  <span className="text-xs text-gray-400">检测中...</span>
                ) : dep.installed ? (
                  <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium font-mono">
                    {dep.version || "已安装"}
                  </span>
                ) : (
                  <button
                    onClick={() => openUrl(dep.downloadUrl)}
                    className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-600 transition-colors"
                  >
                    <span>下载安装</span>
                    <ExternalLink size={13} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <p className="text-xs text-gray-400">* 必需依赖未安装时，Git 管理等功能将无法使用</p>
      </div>

      {/* 存储位置 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">存储位置</h3>

        <div className="space-y-2">
          {pathItems.map((item) => (
            <div
              key={item.label}
              className="bg-white rounded-xl border border-gray-200 p-3 flex items-center justify-between gap-2"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-gray-700">{item.label}</span>
                  <span className="text-xs text-gray-400">{item.description}</span>
                </div>
                <p className="text-xs text-gray-500 font-mono mt-1 truncate" title={item.path}>
                  {item.path}
                </p>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                {"canClear" in item && item.canClear && (
                  <Tip label="清除日志">
                    <button
                      onClick={() => void clearLogs()}
                      disabled={clearingLogs}
                      className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950 rounded transition-colors disabled:opacity-50"
                    >
                      {clearingLogs ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <Trash2 size={15} />
                      )}
                    </button>
                  </Tip>
                )}
                <Tip label="复制路径">
                  <button
                    onClick={() => copyToClipboard(item.path, item.label)}
                    className="p-1.5 text-gray-400 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950 rounded transition-colors"
                  >
                    {copiedPath === item.label ? (
                      <Check size={15} className="text-emerald-500" />
                    ) : (
                      <Copy size={15} />
                    )}
                  </button>
                </Tip>
                <Tip label="在文件管理器中打开">
                  <button
                    onClick={() => void openFolder(item.path)}
                    className="p-1.5 text-gray-400 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950 rounded transition-colors"
                  >
                    <FolderOpen size={15} />
                  </button>
                </Tip>
              </div>
            </div>
          ))}
        </div>

        <p className="text-xs text-gray-400">
          * 卸载应用不会自动删除数据目录，如需完全清除请手动删除
        </p>
      </div>

      {/* 技术栈 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">技术栈</h3>

        <div className="p-4 rounded-xl border border-gray-200 bg-white">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {TECH_STACK.map((tech) => (
              <div
                key={tech.name}
                className={`px-3 py-2 rounded-lg text-center ${tech.color}`}
              >
                <div className="font-medium text-sm">{tech.name}</div>
                <div className="text-xs opacity-75">{tech.version}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 开源协议 */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">开源协议</h3>

        <div className="p-4 rounded-xl border border-gray-200 bg-white">
          <p className="text-sm text-gray-600">
            本项目基于 <span className="font-medium text-gray-900">Apache License 2.0</span> 开源。
            您可以自由使用、修改和分发本软件，但需保留版权声明和许可声明。
          </p>
          <button
            onClick={() => openUrl("https://github.com/en-o/codeshelf/blob/main/LICENSE")}
            className="mt-3 flex items-center gap-1 text-sm text-blue-500 hover:text-blue-600 transition-colors"
          >
            <span>查看完整协议</span>
            <ExternalLink size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
