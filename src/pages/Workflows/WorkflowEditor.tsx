import { useEffect, useRef, useState } from "react";
import { ArrowDown, Plus, Trash2, ChevronUp, ChevronDown, GripVertical, X } from "lucide-react";
import { showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { CronBuilder } from "@/components/cron";
import { useAiProvidersStore } from "@/stores/aiProvidersStore";
import { saveWorkflow, type Workflow, type WorkflowNode } from "@/services/workflows";
import { errMsg } from "@/utils/errMsg";

interface Props {
  open: boolean;
  workflow: Workflow | null;
  onClose: () => void;
  onSaved: () => void;
}

const NODE_TYPES = [
  { value: "web_fetch", label: "🌐 网页抓取 (web_fetch)" },
  { value: "llm", label: "🤖 LLM 处理 (llm)" },
  { value: "webhook", label: "📤 Webhook 推送 (webhook)" },
];

function uid() { return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`; }

function blankNode(type: string): WorkflowNode {
  const base: WorkflowNode = { id: uid(), nodeType: type, config: {}, dependsOn: [] };
  if (type === "web_fetch") base.config = { url: "", maxBytes: 400000 };
  if (type === "llm") base.config = { providerId: "", modelId: "", prompt: "" };
  if (type === "webhook") base.config = { kind: "feishu", region: "feishu", token: "", bodyTemplate: "" };
  return base;
}

/** 线性流水线：每个节点依赖前一个，使「显示顺序 = 执行顺序」。 */
function relink(nodes: WorkflowNode[]): WorkflowNode[] {
  return nodes.map((n, i) => ({ ...n, dependsOn: i === 0 ? [] : [nodes[i - 1].id] }));
}

function nodeHasConfig(n: WorkflowNode): boolean {
  const c = n.config ?? {};
  if (n.nodeType === "web_fetch") {
    return Boolean(
      (c.url ?? "").trim() ||
      (c.selector ?? "").trim() ||
      (c.regex ?? "").trim() ||
      (c.proxy ?? "").trim(),
    );
  }
  if (n.nodeType === "llm") {
    return Boolean(
      (c.providerId ?? "").trim() ||
      (c.modelId ?? "").trim() ||
      (c.prompt ?? "").trim(),
    );
  }
  if (n.nodeType === "webhook") {
    return Boolean(
      (c.token ?? "").trim() ||
      (c.key ?? "").trim() ||
      (c.url ?? "").trim() ||
      (c.bodyTemplate ?? "").trim(),
    );
  }
  return false;
}

function findInvalidTemplateRefs(template: string | undefined, upstreamIds: Set<string>): string[] {
  if (!template) return [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    const refId = m[1].trim();
    if (!refId || seen.has(refId)) continue;
    if (!upstreamIds.has(refId)) {
      seen.add(refId);
      invalid.push(refId);
    }
  }
  return invalid;
}

export function WorkflowEditor({ open, workflow, onClose, onSaved }: Props) {
  const { aiProviders } = useAiProvidersStore();
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 9 * * *");
  const [enabled, setEnabled] = useState(true);
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [saving, setSaving] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const confirmingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (workflow) {
      setName(workflow.name);
      setCron(workflow.cron);
      setEnabled(workflow.enabled);
      setNodes(relink(workflow.nodes));
    } else {
      setName("新工作流");
      setCron("0 9 * * *");
      setEnabled(true);
      setNodes([blankNode("web_fetch")]);
    }
  }, [open, workflow]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !confirmingRef.current) {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  function updateNode(idx: number, next: WorkflowNode) {
    setNodes((prev) => prev.map((n, i) => (i === idx ? next : n)));
  }
  async function removeNode(idx: number) {
    const target = nodes[idx];
    if (target && nodeHasConfig(target)) {
      confirmingRef.current = true;
      try {
        const ok = await confirmDialog({
          title: "删除步骤",
          description: `确认删除步骤 ${idx + 1}（${target.nodeType}）？该步骤已填写的配置将被移除。`,
          icon: Trash2,
          variant: "danger",
          confirmLabel: "删除",
        });
        if (!ok) return;
      } finally {
        confirmingRef.current = false;
      }
    }
    setNodes((prev) => relink(prev.filter((_, i) => i !== idx)));
  }
  function moveNode(idx: number, dir: -1 | 1) {
    setNodes((prev) => {
      const j = idx + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[j]] = [next[j], next[idx]];
      return relink(next);
    });
  }
  function addNode(type: string) {
    setNodes((prev) => relink([...prev, blankNode(type)]));
  }
  function handleDrop(to: number) {
    setNodes((prev) => {
      if (dragIndex === null || dragIndex === to || dragIndex < 0 || dragIndex >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(dragIndex, 1);
      next.splice(to, 0, moved);
      return relink(next);
    });
    setDragIndex(null);
    setOverIndex(null);
  }

  async function handleSave() {
    if (!name.trim()) { showToast("warning", "请填写工作流名称"); return; }
    if (nodes.length === 0) { showToast("warning", "请至少添加一个步骤节点"); return; }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const step = `步骤 ${i + 1}`;
      if (n.nodeType === "web_fetch") {
        const url = (n.config.url ?? "").trim();
        if (!url) {
          showToast("warning", `${step}（网页抓取）请填写 URL`);
          return;
        }
        if (!/^https?:\/\/\S+/i.test(url)) {
          showToast("warning", `${step}（网页抓取）URL 必须以 http:// 或 https:// 开头`);
          return;
        }
      } else if (n.nodeType === "llm") {
        if (!(n.config.providerId ?? "").trim()) {
          showToast("warning", `${step}（LLM 处理）请选择供应商`);
          return;
        }
        if (!(n.config.modelId ?? "").trim()) {
          showToast("warning", `${step}（LLM 处理）请选择模型`);
          return;
        }
      } else if (n.nodeType === "webhook") {
        const kind = (n.config.kind as string | undefined) || "feishu";
        if (kind === "feishu" && !(n.config.token ?? "").trim()) {
          showToast("warning", `${step}（飞书 Webhook）请填写 token 或完整链接`);
          return;
        }
        if (kind === "wecom" && !(n.config.key ?? "").trim()) {
          showToast("warning", `${step}（企业微信 Webhook）请填写 webhook key 或完整链接`);
          return;
        }
        if (kind === "http") {
          const url = (n.config.url ?? "").trim();
          if (!url) {
            showToast("warning", `${step}（HTTP Webhook）请填写 URL`);
            return;
          }
          if (!/^https?:\/\/\S+/i.test(url)) {
            showToast("warning", `${step}（HTTP Webhook）URL 必须以 http:// 或 https:// 开头`);
            return;
          }
        }
      }
    }

    const normalizedNodes = relink(
      nodes.map((n) => {
        if (n.nodeType === "webhook") {
          const kind = (n.config.kind as string | undefined) || "feishu";
          return { ...n, config: { ...n.config, kind } };
        }
        return n;
      }),
    );

    setSaving(true);
    try {
      const wf: Workflow = {
        id: workflow?.id ?? "",
        name: name.trim(),
        cron: cron.trim(),
        enabled,
        nodes: normalizedNodes,
        lastRun: workflow?.lastRun ?? null,
        createdAt: workflow?.createdAt ?? "",
        updatedAt: workflow?.updatedAt ?? "",
      };
      await saveWorkflow(wf);
      showToast("success", "已保存");
      onSaved();
    } catch (e) {
      showToast("error", errMsg(e, "保存失败"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center" onClick={onClose}>
      <div className="bg-white rounded-lg w-[720px] max-w-[95vw] max-h-[92vh] overflow-y-auto p-4 space-y-4 border border-gray-200 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">{workflow ? "编辑工作流" : "新建工作流"}</div>
          <Tip label="关闭">
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 rounded"
            >
              <X size={16} />
            </button>
          </Tip>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-gray-700">
            名称
            <input className="mt-1 w-full border border-gray-200 rounded px-2 py-1 text-sm" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="text-xs text-gray-700">
            触发时间
            <CronBuilder value={cron} onChange={setCron} className="mt-1" />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-gray-700">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用（到时自动触发）
        </label>

        <div className="text-[11px] text-gray-400">
          从上到下顺序执行；拖拽左侧手柄或用 ↑↓ 调整顺序，下游步骤可引用任意上游步骤的输出。
        </div>
        <div className="space-y-3">
          {nodes.map((n, idx) => {
            const upstreamIds = new Set(nodes.slice(0, idx).map((u) => u.id));
            const webhookKind = (n.config.kind as string | undefined) || "feishu";
            const llmInvalidRefs = n.nodeType === "llm" ? findInvalidTemplateRefs(n.config.prompt, upstreamIds) : [];
            const webhookInvalidRefs = n.nodeType === "webhook" ? findInvalidTemplateRefs(n.config.bodyTemplate, upstreamIds) : [];

            return (
            <div
              key={n.id}
              onDragOver={(e) => { e.preventDefault(); if (dragIndex !== null) setOverIndex(idx); }}
              onDrop={(e) => { e.preventDefault(); handleDrop(idx); }}
              className={`border rounded-lg p-3 bg-gray-50 space-y-2 ${
                overIndex === idx && dragIndex !== null && dragIndex !== idx
                  ? "border-blue-400 ring-2 ring-blue-200 dark:ring-blue-900"
                  : "border-gray-200"
              }`}
            >
              <div className="flex items-center gap-2">
                <Tip label="拖拽排序" hint="步骤顺序即执行顺序">
                  <span
                    draggable
                    onDragStart={() => setDragIndex(idx)}
                    onDragEnd={() => { setDragIndex(null); setOverIndex(null); }}
                    className="cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 shrink-0"
                  >
                    <GripVertical size={14} />
                  </span>
                </Tip>
                <span className="text-[10px] font-semibold bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300 rounded px-1.5 py-0.5 shrink-0">步骤 {idx + 1}</span>
                <span className="text-[10px] font-mono text-gray-400 shrink-0 truncate max-w-[88px]" title={n.id}>{n.id}</span>
                <select
                  className="flex-1 text-xs border border-gray-200 rounded px-2 py-1 bg-white"
                  value={n.nodeType}
                  onChange={(e) => updateNode(idx, { ...n, nodeType: e.target.value, config: blankNode(e.target.value).config })}
                >
                  {NODE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <Tip label="上移步骤">
                  <button
                    type="button"
                    className="text-gray-400 hover:text-blue-500 dark:hover:text-blue-400 p-1 disabled:opacity-30 disabled:cursor-not-allowed"
                    disabled={idx === 0}
                    onClick={() => moveNode(idx, -1)}
                  >
                    <ChevronUp size={14} />
                  </button>
                </Tip>
                <Tip label="下移步骤">
                  <button
                    type="button"
                    className="text-gray-400 hover:text-blue-500 dark:hover:text-blue-400 p-1 disabled:opacity-30 disabled:cursor-not-allowed"
                    disabled={idx === nodes.length - 1}
                    onClick={() => moveNode(idx, 1)}
                  >
                    <ChevronDown size={14} />
                  </button>
                </Tip>
                <Tip label="删除步骤">
                  <button
                    type="button"
                    className="text-gray-400 hover:text-red-500 dark:hover:text-red-400 p-1"
                    onClick={() => { void removeNode(idx); }}
                  >
                    <Trash2 size={14} />
                  </button>
                </Tip>
              </div>

              {/* 节点类型配置 */}
              {n.nodeType === "web_fetch" && (
                <div className="space-y-1">
                  <input
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1"
                    placeholder="URL (https://...)"
                    value={n.config.url ?? ""}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, url: e.target.value } })}
                  />
                  <div className="flex gap-2">
                    <input
                      className="flex-1 text-xs border border-gray-200 rounded px-2 py-1 font-mono"
                      placeholder="CSS 选择器（可选，如 article.markdown-body）"
                      value={n.config.selector ?? ""}
                      onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, selector: e.target.value } })}
                    />
                    <select
                      className="text-xs border border-gray-200 rounded px-2 py-1 bg-white"
                      value={n.config.extractMode ?? "text"}
                      onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, extractMode: e.target.value } })}
                    >
                      <option value="text">取文本</option>
                      <option value="html">取 HTML</option>
                    </select>
                  </div>
                  <input
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono"
                    placeholder="正则（可选，取捕获组1或整段匹配，多个按行拼接）"
                    value={n.config.regex ?? ""}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, regex: e.target.value } })}
                  />
                  <div className="flex gap-2">
                    <input
                      className="flex-1 text-xs border border-gray-200 rounded px-2 py-1"
                      placeholder="maxBytes (默认 400000)"
                      type="number"
                      min={1}
                      value={n.config.maxBytes ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        updateNode(idx, {
                          ...n,
                          config: { ...n.config, maxBytes: raw === "" ? undefined : Number(raw) },
                        });
                      }}
                    />
                    <input
                      className="flex-1 text-xs border border-gray-200 rounded px-2 py-1"
                      placeholder="超时 ms (默认 30000)"
                      type="number"
                      min={1}
                      value={n.config.timeoutMs ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        updateNode(idx, {
                          ...n,
                          config: { ...n.config, timeoutMs: raw === "" ? undefined : Number(raw) },
                        });
                      }}
                    />
                  </div>
                  <input
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono"
                    placeholder="代理（可选，如 http://127.0.0.1:7890；连不上的站点用）"
                    value={n.config.proxy ?? ""}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, proxy: e.target.value } })}
                  />
                  <div className="text-[11px] text-gray-400 leading-relaxed">
                    规则提取（通用，适用任意网站）：先按 CSS 选择器命中元素，再按正则二次提取；两者都留空则返回正文（HTML 自动转纯文本）。
                  </div>
                </div>
              )}

              {n.nodeType === "llm" && (
                <div className="space-y-1">
                  <div className="flex gap-2">
                    <select
                      className="flex-1 text-xs border border-gray-200 rounded px-2 py-1"
                      value={n.config.providerId ?? ""}
                      onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, providerId: e.target.value, modelId: "" } })}
                    >
                      <option value="">选择供应商</option>
                      {aiProviders.filter((p) => p.enabled).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <select
                      className="flex-1 text-xs border border-gray-200 rounded px-2 py-1"
                      value={n.config.modelId ?? ""}
                      onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, modelId: e.target.value } })}
                    >
                      <option value="">选择模型</option>
                      {aiProviders.find((p) => p.id === n.config.providerId)?.models.filter((m) => m.enabled).map((m) => (
                        <option key={m.id} value={m.id}>{m.model}</option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono"
                    rows={4}
                    placeholder={"prompt，支持 {{上游节点id}} 替换。例：\n请用中文总结以下内容要点：\n{{fetch}}"}
                    value={n.config.prompt ?? ""}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, prompt: e.target.value } })}
                  />
                  {llmInvalidRefs.length > 0 && (
                    <div className="text-[11px] px-2 py-1 rounded border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      模板引用了不存在或排在当前步骤之后的节点：{llmInvalidRefs.map((r) => `{{${r}}}`).join("、")}
                    </div>
                  )}
                  {idx > 0 && (
                    <div className="flex items-center gap-1 flex-wrap text-[11px] text-gray-500">
                      插入上游输出：
                      {nodes.slice(0, idx).map((up, j) => (
                        <Tip key={up.id} label={`插入步骤 ${j + 1} 的输出`}>
                          <button
                            type="button"
                            className="font-mono px-1.5 py-0.5 border border-gray-200 rounded hover:bg-gray-100 dark:border-slate-600 dark:hover:bg-slate-700"
                            onClick={() => updateNode(idx, { ...n, config: { ...n.config, prompt: `${n.config.prompt ?? ""}{{${up.id}}}` } })}
                          >
                            {`{{${up.id}}}`}
                          </button>
                        </Tip>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {n.nodeType === "webhook" && (
                <div className="space-y-1">
                  <select
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1"
                    value={webhookKind}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, kind: e.target.value } })}
                  >
                    <option value="feishu">飞书 / Lark 机器人</option>
                    <option value="wecom">企业微信机器人</option>
                    <option value="http">通用 HTTP POST</option>
                  </select>
                  {webhookKind === "feishu" && (
                    <>
                      <select
                        className="w-full text-xs border border-gray-200 rounded px-2 py-1 bg-white"
                        value={n.config.region ?? "feishu"}
                        onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, region: e.target.value } })}
                      >
                        <option value="feishu">飞书（feishu.cn，国内）</option>
                        <option value="lark">Lark（larksuite.com，国际）</option>
                      </select>
                      <input className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono" placeholder="token 或整条 hook 链接（粘整条链接时自动识别区域）"
                        value={n.config.token ?? ""} onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, token: e.target.value } })} />
                    </>
                  )}
                  {webhookKind === "wecom" && (
                    <input className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono" placeholder="企业微信 webhook key 或整条链接"
                      value={n.config.key ?? ""} onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, key: e.target.value } })} />
                  )}
                  {webhookKind === "http" && (
                    <>
                      <input className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono" placeholder="URL"
                        value={n.config.url ?? ""} onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, url: e.target.value } })} />
                      <div className="flex gap-2">
                        <select className="text-xs border border-gray-200 rounded px-2 py-1"
                          value={n.config.method ?? "POST"} onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, method: e.target.value } })}>
                          <option>POST</option><option>PUT</option><option>DELETE</option>
                        </select>
                        <input className="flex-1 text-xs border border-gray-200 rounded px-2 py-1" placeholder="Content-Type（默认 application/json）"
                          value={n.config.contentType ?? ""} onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, contentType: e.target.value } })} />
                      </div>
                    </>
                  )}
                  {idx > 0 && (
                    <div className="flex items-center gap-1 flex-wrap text-[11px] text-gray-500">
                      插入上游输出：
                      {nodes.slice(0, idx).map((up, j) => (
                        <Tip key={up.id} label={`插入步骤 ${j + 1} 的输出`}>
                          <button
                            type="button"
                            className="font-mono px-1.5 py-0.5 border border-gray-200 rounded hover:bg-gray-100 dark:border-slate-600 dark:hover:bg-slate-700"
                            onClick={() => updateNode(idx, { ...n, config: { ...n.config, bodyTemplate: `${n.config.bodyTemplate ?? ""}{{${up.id}}}` } })}
                          >
                            {`{{${up.id}}}`}
                          </button>
                        </Tip>
                      ))}
                    </div>
                  )}
                  <textarea
                    className="w-full text-xs border border-gray-200 rounded px-2 py-1 font-mono"
                    rows={4}
                    placeholder={"body 模板（支持 {{上游id}}，点上方按钮插入）。飞书/企微填要发的文本；HTTP 填 JSON/任意 body。"}
                    value={n.config.bodyTemplate ?? ""}
                    onChange={(e) => updateNode(idx, { ...n, config: { ...n.config, bodyTemplate: e.target.value } })}
                  />
                  {webhookInvalidRefs.length > 0 && (
                    <div className="text-[11px] px-2 py-1 rounded border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      模板引用了不存在或排在当前步骤之后的节点：{webhookInvalidRefs.map((r) => `{{${r}}}`).join("、")}
                    </div>
                  )}
                </div>
              )}

              {idx < nodes.length - 1 && <div className="flex justify-center text-gray-300 dark:text-slate-600"><ArrowDown size={16} /></div>}
            </div>
            );
          })}
        </div>

        <div className="flex gap-2 justify-center">
          <button type="button" className="text-xs border border-gray-200 rounded px-3 py-1 hover:bg-gray-50 dark:hover:bg-slate-700 flex items-center gap-1" onClick={() => addNode("web_fetch")}>
            <Plus size={12} /> web_fetch
          </button>
          <button type="button" className="text-xs border border-gray-200 rounded px-3 py-1 hover:bg-gray-50 dark:hover:bg-slate-700 flex items-center gap-1" onClick={() => addNode("llm")}>
            <Plus size={12} /> llm
          </button>
          <button type="button" className="text-xs border border-gray-200 rounded px-3 py-1 hover:bg-gray-50 dark:hover:bg-slate-700 flex items-center gap-1" onClick={() => addNode("webhook")}>
            <Plus size={12} /> webhook
          </button>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
          <button className="px-3 py-1.5 text-xs border border-gray-200 rounded" onClick={onClose}>取消</button>
          <button className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded disabled:opacity-60" disabled={saving} onClick={handleSave}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
