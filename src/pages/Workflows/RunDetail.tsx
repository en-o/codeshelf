import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Loader2, X } from "lucide-react";
import { Tip } from "@/components/ui";
import { getWorkflow, type Workflow } from "@/services/workflows";

interface Props {
  id: string | null;
  open: boolean;
  onClose: () => void;
}

function formatLocalTime(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function formatDuration(startIso?: string | null, endIso?: string | null): string | null {
  if (!startIso || !endIso) return null;
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  const ms = end - start;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

function statusLabel(status: string): string {
  if (status === "success") return "成功";
  if (status === "failure") return "失败";
  if (status === "running") return "运行中";
  return status;
}

export function RunDetail({ id, open, onClose }: Props) {
  const [wf, setWf] = useState<Workflow | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !id) {
      setWf(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setWf(null);
    setLoading(true);

    async function fetchDetail(initial: boolean) {
      if (!id) return;
      try {
        const data = await getWorkflow(id);
        if (!cancelled) setWf(data);
      } catch {
        if (!cancelled && initial) setWf(null);
      } finally {
        if (!cancelled && initial) setLoading(false);
      }
    }

    void fetchDetail(true);

    let unlisten: (() => void) | null = null;
    listen("workflow-run-changed", () => {
      if (!cancelled) void fetchDetail(false);
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const run = wf?.lastRun;
  const duration = run ? formatDuration(run.startedAt, run.finishedAt) : null;

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center" onClick={onClose}>
      <div
        className="bg-white rounded-lg w-[720px] max-w-[95vw] max-h-[92vh] overflow-y-auto p-4 space-y-3 border border-gray-200 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">上次运行{wf?.name ? ` · ${wf.name}` : ""}</div>
          <Tip label="关闭">
            <button
              onClick={onClose}
              className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 rounded"
            >
              <X size={16} />
            </button>
          </Tip>
        </div>

        {loading && (
          <div className="flex items-center gap-2 py-6 justify-center text-xs text-gray-500">
            <Loader2 size={14} className="animate-spin" />
            正在加载运行详情…
          </div>
        )}

        {!loading && !run && <div className="text-xs text-gray-500 py-4 text-center">尚未运行</div>}

        {!loading && run && wf && (
          <>
            <div className="text-xs text-gray-600 flex gap-3 flex-wrap items-center">
              <span>
                状态：
                <span
                  className={
                    run.status === "success"
                      ? "text-emerald-600 dark:text-emerald-400 font-medium"
                      : run.status === "failure"
                        ? "text-red-500 dark:text-red-400 font-medium"
                        : "text-blue-500 dark:text-blue-400 font-medium animate-pulse"
                  }
                >
                  {statusLabel(run.status)}
                </span>
              </span>
              <span>开始：{formatLocalTime(run.startedAt)}</span>
              <span>结束：{formatLocalTime(run.finishedAt)}</span>
              {duration && <span>耗时：{duration}</span>}
            </div>
            {run.error && (
              <div className="border border-red-200 bg-red-50 text-red-700 dark:bg-red-950 dark:border-red-800 dark:text-red-300 rounded p-2.5 text-xs whitespace-pre-wrap">
                {run.error}
              </div>
            )}
            <div className="space-y-2">
              {wf.nodes.map((n, idx) => {
                const out = run.outputs?.[n.id];
                return (
                  <div key={n.id} className="border border-gray-200 rounded p-2">
                    <div className="text-[11px] text-gray-500 font-mono">
                      步骤 {idx + 1} · {n.id} · {n.nodeType}
                    </div>
                    <pre className="text-[11px] mt-1 whitespace-pre-wrap break-words max-h-[200px] overflow-auto bg-gray-50 rounded p-2">
                      {out ?? "（未执行或无输出）"}
                    </pre>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
