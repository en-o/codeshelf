import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Library, ListPlus } from "lucide-react";
import { useAiProvidersStore } from "@/stores/aiProvidersStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { showToast } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { MacWindowControls } from "@/components/layout/MacWindowControls";
import type {
  ApiChatSession,
  ApiChatSessionSummary,
  ApiEndpoint,
  ApiGroup,
} from "@/types";
import {
  createApiChatSession,
  deleteApiChatSession,
  getApiChatSession,
  listApiChatSessions,
  listApiEndpoints,
  listApiGroups,
  renameApiChatSession,
  saveApiChatSession,
} from "@/services/api_chat";
import { useMcpEndpointLookup } from "@/hooks/useMcpEndpointLookup";
import { MessageList } from "@/pages/Chat/components/MessageList";
import { RenameDialog } from "@/pages/Chat/components/RenameDialog";
import { ApiSessionSidebar } from "./components/ApiSessionSidebar";
import { LibraryManagerDialog } from "./components/LibraryManagerDialog";
import { EndpointPickerDialog } from "./components/EndpointPickerDialog";
import { useApiChatOrchestration, type LlmContext } from "./hooks/useApiChatOrchestration";
import { errMsg } from "@/utils/errMsg";
import {
  buildModelOptions,
  getDefaultOptionKey,
  summarizeTitle,
  type ModelOption,
} from "@/utils/aiModels";

function sortSessionSummaries(list: ApiChatSessionSummary[]): ApiChatSessionSummary[] {
  return [...list].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (a.updatedAt === b.updatedAt) return 0;
    return (a.updatedAt || "") < (b.updatedAt || "") ? 1 : -1;
  });
}

function toLlmContext(selected: ModelOption): LlmContext {
  return {
    providerId: selected.providerId,
    modelId: selected.modelId,
    model: selected.model.model,
    baseUrl: selected.baseUrl,
    apiKey: selected.apiKey,
    thinking: selected.model.thinking,
    stream: selected.model.stream !== false,
  };
}

export function ApiChatPage() {
  const aiProviders = useAiProvidersStore((s) => s.aiProviders);
  const ensureAiDefaultProvider = useAiProvidersStore((s) => s.ensureAiDefaultProvider);
  const { sidebarCollapsed, setSidebarCollapsed } = useSettingsStore(
    useShallow((s) => ({
      sidebarCollapsed: s.sidebarCollapsed,
      setSidebarCollapsed: s.setSidebarCollapsed,
    }))
  );
  const setCurrentPage = useUiStore((s) => s.setCurrentPage);

  const [sessions, setSessions] = useState<ApiChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ApiChatSession | null>(null);
  const [input, setInput] = useState("");
  const [listLoading, setListLoading] = useState(false);
  const [selectedModelKey, setSelectedModelKey] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<ApiChatSessionSummary | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState<"create" | "edit" | null>(null);
  const [groups, setGroups] = useState<ApiGroup[]>([]);
  const [endpoints, setEndpoints] = useState<ApiEndpoint[]>([]);
  const [sidebarListCollapsed, setSidebarListCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("apiChat.sessionListCollapsed") === "1";
    } catch {
      return false;
    }
  });

  const endpointLookup = useMcpEndpointLookup(endpoints);

  const {
    running,
    streamingSessionId,
    thinkingBuffer,
    send,
    regenerate,
    retryUser,
    retryFromError,
    stop,
  } = useApiChatOrchestration();

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;
  const loadSeqRef = useRef(0);
  const preloadedSessionIdRef = useRef<string | null>(null);

  const normalized = useMemo(() => ensureAiDefaultProvider(aiProviders), [aiProviders, ensureAiDefaultProvider]);
  const modelOptions = useMemo(() => buildModelOptions(normalized), [normalized]);
  const defaultKey = useMemo(() => getDefaultOptionKey(normalized), [normalized]);
  const effectiveKey = modelOptions.find((o) => o.key === selectedModelKey) ? selectedModelKey : defaultKey;
  const selected = modelOptions.find((o) => o.key === effectiveKey) ?? null;
  const isConfigured = Boolean(selected);

  async function reloadLibrary() {
    try {
      const [g, e] = await Promise.all([listApiGroups(), listApiEndpoints()]);
      setGroups(g);
      setEndpoints(e);
    } catch (e) {
      showToast("error", errMsg(e, "加载接口库失败"));
    }
  }

  useEffect(() => {
    reloadLibrary();
  }, []);

  useEffect(() => {
    async function load() {
      setListLoading(true);
      try {
        const list = sortSessionSummaries(await listApiChatSessions());
        setSessions(list);
        if (list.length > 0) {
          setActiveSessionId((prev) => prev ?? list[0].id);
        }
      } catch (e) {
        showToast("error", errMsg(e, "加载会话失败"));
      } finally {
        setListLoading(false);
      }
    }
    load();
  }, []);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    let cancelled = false;

    async function load() {
      if (!activeSessionId) {
        setActiveSession(null);
        return;
      }
      if (preloadedSessionIdRef.current === activeSessionId) {
        preloadedSessionIdRef.current = null;
        return;
      }
      try {
        const s = await getApiChatSession(activeSessionId);
        if (cancelled || seq !== loadSeqRef.current) return;
        setActiveSession(s);
      } catch (e) {
        if (cancelled || seq !== loadSeqRef.current) return;
        // 会话读不出来是真故障（文件损坏 / 库打不开），不能只是静默清空 ——
        // 用户看到的是"会话内容凭空消失"，却不知道为什么。
        setActiveSession(null);
        showToast("error", "打开会话失败", errMsg(e, "无法读取该会话"));
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

  function syncSummary(session: ApiChatSession) {
    setSessions((prev) => {
      const summary: ApiChatSessionSummary = {
        id: session.id,
        title: session.title,
        providerId: session.providerId,
        modelId: session.modelId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        messageCount: session.messages.length,
        endpointCount: session.selectedEndpointIds.length,
        pinned: session.pinned,
      };
      const exists = prev.find((s) => s.id === session.id);
      if (exists) {
        // 摘要字段未变化时（例如流式逐 token 更新正文中）直接返回原引用，避免每帧重绘整个侧边栏
        if (
          exists.title === summary.title &&
          exists.providerId === summary.providerId &&
          exists.modelId === summary.modelId &&
          exists.messageCount === summary.messageCount &&
          exists.endpointCount === summary.endpointCount &&
          exists.pinned === summary.pinned &&
          exists.updatedAt === summary.updatedAt
        ) {
          return prev;
        }
        return sortSessionSummaries(prev.map((s) => (s.id === session.id ? summary : s)));
      }
      return sortSessionSummaries([summary, ...prev]);
    });
  }

  function handleSession(next: ApiChatSession) {
    if (next.id === activeSessionIdRef.current) {
      setActiveSession(next);
    }
    syncSummary(next);
  }

  async function doCreateWithEndpoints(endpointIds: string[]) {
    if (!selected) {
      showToast("warning", "请先配置模型");
      setCurrentPage("aiProviders");
      return;
    }
    if (running) await stop().catch(() => {});
    try {
      const s = await createApiChatSession({
        title: "新接口对话",
        providerId: selected.providerId,
        modelId: selected.modelId,
        selectedEndpointIds: endpointIds,
      });
      setSessions((prev) =>
        sortSessionSummaries([
          {
            id: s.id,
            title: s.title,
            providerId: s.providerId,
            modelId: s.modelId,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            messageCount: s.messages.length,
            endpointCount: s.selectedEndpointIds.length,
            pinned: s.pinned,
          },
          ...prev,
        ]),
      );
      preloadedSessionIdRef.current = s.id;
      loadSeqRef.current += 1;
      setActiveSession(s);
      setActiveSessionId(s.id);
      setInput("");
      setPickerOpen(null);
    } catch (err) {
      showToast("error", errMsg(err, "创建失败"));
    }
  }

  async function handleUpdateBoundEndpoints(endpointIds: string[]) {
    const cur = activeSessionRef.current;
    if (!cur) return;
    try {
      const next: ApiChatSession = { ...cur, selectedEndpointIds: endpointIds };
      const saved = await saveApiChatSession(next);
      handleSession(saved);
      setPickerOpen(null);
      showToast("success", "已更新接口绑定");
    } catch (err) {
      showToast("error", errMsg(err, "更新失败"));
    }
  }

  async function handleSelectSession(id: string) {
    if (id === activeSessionIdRef.current) return;
    // 切会话前先取消在途请求：否则旧流会继续往新会话里写 delta，
    // 落盘的也是被污染的那一份。
    if (running) await stop().catch(() => {});
    setActiveSessionId(id);
    setInput("");
  }

  async function handleEditEndpoints(target: ApiChatSessionSummary) {
    if (target.id === activeSessionIdRef.current && activeSessionRef.current?.id === target.id) {
      setPickerOpen("edit");
      return;
    }
    if (running) await stop().catch(() => {});
    try {
      const loaded = await getApiChatSession(target.id);
      preloadedSessionIdRef.current = loaded.id;
      loadSeqRef.current += 1;
      setActiveSession(loaded);
      setActiveSessionId(loaded.id);
      setInput("");
      setPickerOpen("edit");
    } catch (e) {
      showToast("error", "打开会话失败", errMsg(e, "无法读取该会话"));
    }
  }

  async function handleDeleteSession(target: ApiChatSessionSummary) {
    const ok = await confirmDialog({
      title: "删除会话",
      description: `确定删除会话「${target.title}」？`,
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;
    if (running && (streamingSessionId === target.id || activeSessionIdRef.current === target.id)) {
      await stop().catch(() => {});
    }
    try {
      await deleteApiChatSession(target.id);
      const remaining = sessionsRef.current.filter((s) => s.id !== target.id);
      setSessions((prev) => prev.filter((s) => s.id !== target.id));
      if (activeSessionIdRef.current === target.id) {
        const next = remaining[0]?.id ?? null;
        setActiveSessionId(next);
        if (!next) setActiveSession(null);
      }
    } catch (e) {
      showToast("error", errMsg(e, "删除失败"));
    }
  }

  async function confirmRename(title: string) {
    if (!renameTarget) return;
    try {
      const updated = await renameApiChatSession(renameTarget.id, title);
      syncSummary(updated);
      if (activeSessionIdRef.current === updated.id) {
        setActiveSession((prev) =>
          prev && prev.id === updated.id
            ? { ...prev, title: updated.title, updatedAt: updated.updatedAt }
            : updated,
        );
      }
      setRenameTarget(null);
    } catch (e) {
      showToast("error", errMsg(e, "重命名失败"));
    }
  }

  async function handleTogglePin(target: ApiChatSessionSummary) {
    try {
      const full =
        activeSessionRef.current?.id === target.id
          ? activeSessionRef.current
          : await getApiChatSession(target.id);
      const next: ApiChatSession = { ...full, pinned: !full.pinned };
      const saved = await saveApiChatSession(next);
      syncSummary(saved);
      if (saved.id === activeSessionIdRef.current) {
        setActiveSession(saved);
      }
    } catch (e) {
      showToast("error", errMsg(e, "操作失败"));
    }
  }

  async function handleSend() {
    if (!activeSession || !selected || running) return;
    const text = input.trim();
    if (!text) return;
    const targetSession = activeSession;
    const started = await send(
      {
        session: targetSession,
        llm: toLlmContext(selected),
        onSession: handleSession,
        onError: (msg) => showToast("error", msg),
        onStarted: () => setInput(""),
      },
      text,
    );
    if (!started) return;

    // 如果还是默认标题，取用户首条为标题
    const latest =
      activeSessionRef.current?.id === targetSession.id
        ? activeSessionRef.current
        : targetSession;
    if (latest && (latest.title === "新接口对话" || !latest.title.trim())) {
      const generated = summarizeTitle(
        latest.messages.length > 0
          ? latest.messages
          : [{ id: "", role: "user", content: text, createdAt: "" }],
      );
      if (generated) {
        try {
          const renamed = await renameApiChatSession(latest.id, generated);
          syncSummary(renamed);
          if (renamed.id === activeSessionIdRef.current) {
            setActiveSession((prev) =>
              prev && prev.id === renamed.id
                ? { ...prev, title: renamed.title, updatedAt: renamed.updatedAt }
                : prev,
            );
          }
        } catch {
          /* 自动命名失败不影响主流程 */
        }
      }
    }
  }

  const isCurrentStreaming =
    running && (streamingSessionId === null || streamingSessionId === activeSession?.id);

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden">
      <header className="re-header sticky top-0 z-20" data-tauri-drag-region>
        <span className="toggle" onClick={() => setSidebarCollapsed(!sidebarCollapsed)}>
          ☰
        </span>

        <div className="flex-1 flex items-center gap-3" data-tauri-drag-region>
          <span className="text-lg font-semibold ml-2">🧪 接口对话</span>
          {modelOptions.length > 0 && (
            <select
              className="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white text-gray-700 max-w-[240px]"
              value={effectiveKey ?? ""}
              onChange={(e) => setSelectedModelKey(e.target.value)}
              disabled={running}
            >
              {modelOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.providerName} / {opt.model.model}
                  {opt.key === defaultKey ? "（默认）" : ""}
                </option>
              ))}
            </select>
          )}
          <button
            className="px-2 py-1 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 dark:hover:bg-slate-800 flex items-center gap-1"
            onClick={() => setLibraryOpen(true)}
            title="管理接口库（分组 / 接口 / 鉴权）"
          >
            <Library size={12} /> 接口库
          </button>
          {activeSession && (
            <button
              className="px-2 py-1 text-xs border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 dark:hover:bg-slate-800 flex items-center gap-1"
              onClick={() => setPickerOpen("edit")}
              title="修改当前会话绑定的接口"
            >
              <ListPlus size={12} /> 已绑 {activeSession.selectedEndpointIds.length} 个接口
            </button>
          )}
        </div>

        <div className="re-actions flex items-center">
          <MacWindowControls />
        </div>
      </header>

      <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
        <ApiSessionSidebar
          sessions={sessions}
          activeSessionId={activeSessionId}
          loading={listLoading}
          collapsed={sidebarListCollapsed}
          onToggleCollapsed={() => {
            setSidebarListCollapsed((prev) => {
              const next = !prev;
              try {
                localStorage.setItem("apiChat.sessionListCollapsed", next ? "1" : "0");
              } catch {
                /* ignore */
              }
              return next;
            });
          }}
          onCreate={() => {
            if (!isConfigured) {
              showToast("warning", "请先配置模型");
              setCurrentPage("aiProviders");
              return;
            }
            setPickerOpen("create");
          }}
          onSelect={handleSelectSession}
          onRename={(s) => setRenameTarget(s)}
          onDelete={handleDeleteSession}
          onTogglePin={handleTogglePin}
          onEditEndpoints={handleEditEndpoints}
        />

        <main className="flex-1 p-5 space-y-4 min-h-0 min-w-0 overflow-hidden">
          {!isConfigured && (
            <div className="re-card p-5 space-y-3">
              <div className="text-sm text-gray-700">尚未配置可用的 AI 供应商</div>
              <button
                className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded-lg"
                onClick={() => setCurrentPage("aiProviders")}
              >
                去配置
              </button>
            </div>
          )}

          {isConfigured && !activeSession && (
            <div className="re-card p-5 space-y-2 text-gray-500 text-sm">请选择或新建一个接口对话</div>
          )}

          {isConfigured && activeSession && (
            <div className="flex flex-col h-full min-w-0">
              {activeSession.selectedEndpointIds.length === 0 && (
                <button
                  type="button"
                  onClick={() => setPickerOpen("edit")}
                  className="w-full text-left text-[11px] text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900 transition-colors rounded-lg px-3 py-2 mb-3 cursor-pointer"
                >
                  当前会话未绑定任何接口，模型无法调用 API。点击此处或顶部栏「已绑 0 个接口」按钮选择接口 →
                </button>
              )}
              <MessageList
                sessionId={activeSession.id}
                messages={activeSession.messages}
                streaming={isCurrentStreaming}
                thinkingBuffer={isCurrentStreaming ? thinkingBuffer : ""}
                endpointLookup={endpointLookup}
                emptyHint={
                  <>
                    <div className="text-sm font-medium text-gray-600">开始一段接口对话</div>
                    <div className="text-xs text-gray-400 mt-1">
                      用自然语言描述需求，模型会自动选择并调用当前会话绑定的接口
                    </div>
                  </>
                }
                onCopy={(m) => {
                  navigator.clipboard.writeText(m.content).then(
                    () => showToast("success", "已复制"),
                    () => showToast("error", "复制失败"),
                  );
                }}
                onRegenerateAssistant={async (m) => {
                  if (!selected) return;
                  const args = {
                    session: activeSession,
                    llm: toLlmContext(selected),
                    onSession: handleSession,
                    onError: (msg: string) => showToast("error", msg),
                  };
                  if (m.error) {
                    await retryFromError(args);
                  } else {
                    await regenerate(args, m.id);
                  }
                }}
                onRetryUser={async (m) => {
                  if (!selected) return;
                  await retryUser(
                    {
                      session: activeSession,
                      llm: toLlmContext(selected),
                      onSession: handleSession,
                      onError: (msg) => showToast("error", msg),
                    },
                    m.id,
                  );
                }}
                onDelete={async (m) => {
                  const next: ApiChatSession = {
                    ...activeSession,
                    messages: activeSession.messages.filter((x) => x.id !== m.id),
                  };
                  try {
                    const saved = await saveApiChatSession(next);
                    handleSession(saved);
                  } catch (e) {
                    showToast("error", errMsg(e, "删除失败"));
                  }
                }}
              />

              <div className="mt-3 border border-gray-200 rounded-lg p-2 bg-white">
                <textarea
                  className="w-full resize-none outline-none text-sm"
                  rows={3}
                  placeholder="用自然语言描述：帮我查 id 为 42 的用户…（模型会自动挑选已绑定的接口调用）"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  disabled={running}
                />
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-gray-400">Enter 发送 · Shift+Enter 换行</span>
                  {running ? (
                    <button
                      className="px-3 py-1 text-xs bg-red-500 text-white rounded-lg"
                      onClick={stop}
                    >
                      停止
                    </button>
                  ) : (
                    <button
                      className="px-3 py-1 text-xs bg-blue-500 text-white rounded-lg disabled:opacity-60"
                      onClick={handleSend}
                      disabled={!input.trim()}
                    >
                      发送
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <LibraryManagerDialog
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        onChanged={reloadLibrary}
      />

      <EndpointPickerDialog
        open={pickerOpen !== null}
        groups={groups}
        endpoints={endpoints}
        initialSelected={pickerOpen === "edit" ? activeSession?.selectedEndpointIds ?? [] : []}
        onCancel={() => setPickerOpen(null)}
        onConfirm={(ids) => {
          if (pickerOpen === "create") {
            doCreateWithEndpoints(ids);
          } else if (pickerOpen === "edit") {
            handleUpdateBoundEndpoints(ids);
          }
        }}
      />

      <RenameDialog
        open={Boolean(renameTarget)}
        initialValue={renameTarget?.title ?? ""}
        onCancel={() => setRenameTarget(null)}
        onConfirm={confirmRename}
      />
    </div>
  );
}
