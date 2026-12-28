import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui";
import type { TestState } from "./types";

interface TestResultDialogProps {
  state: TestState;
  onDismiss: () => void;
}

export function TestResultDialog({ state, onDismiss }: TestResultDialogProps) {
  const { loading, result } = state;
  return (
    <div className="fixed inset-0 top-8 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-2xl mx-4 p-6">
        <div className="flex items-center gap-3 mb-3">
          {loading ? (
            <Loader2 size={22} className="text-gray-400 animate-spin" />
          ) : result?.success ? (
            <CheckCircle2 size={22} className="text-emerald-500" />
          ) : (
            <XCircle size={22} className="text-red-500" />
          )}
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
            {loading ? "正在检测隧道…" : result?.success ? "远端连接成功" : "隧道检测失败"}
          </h3>
          {result && (
            <span className="text-xs text-gray-400">
              {result.method} · {result.durationMs}ms
            </span>
          )}
        </div>

        {result && (
          <pre className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3 text-xs leading-6 font-mono text-gray-700 dark:text-gray-300 max-h-64 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
            {result.output}
          </pre>
        )}

        {!loading && result && (
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 leading-5">
            {result.success && result.method === "SSH + TCP" && (
              <>未检测 TLS。目标要求加密时，请在隧道或客户端开启 TLS。<br /></>
            )}
            仅检测转发链路，不验证数据库登录、集群路由或数据读取。
          </p>
        )}

        <div className="flex justify-end mt-5">
          <Button onClick={onDismiss} variant="secondary">
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}
