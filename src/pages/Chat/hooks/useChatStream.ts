import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { chatCancel, chatStream, type ChatStreamRequest } from "@/services/chat";

export interface ToolCallAccumulated {
  id: string;
  name: string;
  arguments: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface StreamCallbacks {
  /** 可选：该流所属的会话 ID，用于在切会话时隔离 UI 渲染 */
  sessionId?: string;
  onDelta: (delta: string, thinkingSoFar: string) => void;
  onThinking: (delta: string) => void;
  /** 每次收到一个 tool_call_delta 就回调，附带当前累积的全部 tool_calls 快照 */
  onToolCallDelta?: (calls: ToolCallAccumulated[]) => void;
  /** 流结束；若因 tool_calls 结束则 finishReason="tool_calls" 且 toolCalls 非空 */
  onDone: (
    finalContent: string,
    finalThinking: string,
    toolCalls: ToolCallAccumulated[],
    finishReason?: string,
    usage?: TokenUsage,
  ) => void;
  onError: (message: string) => void;
  /** 主动调用 stop() 取消流时触发，携带已收到的部分内容，确保调用方的 Promise 必能 settle */
  onCancel?: (partialContent: string, partialThinking: string) => void;
}

interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

interface StreamEvent {
  requestId: string;
  delta?: string;
  done: boolean;
  error?: string;
  thinkingDelta?: string;
  toolCallDelta?: ToolCallDelta;
  finishReason?: string;
  usage?: TokenUsage;
}

export function useChatStream() {
  const [streaming, setStreaming] = useState(false);
  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null);
  const [thinkingBuffer, setThinkingBuffer] = useState("");
  const callbacksRef = useRef<StreamCallbacks | null>(null);
  const streamBufferRef = useRef("");
  const thinkingBufferRef = useRef("");
  const toolCallsRef = useRef<ToolCallAccumulated[]>([]);
  const requestIdRef = useRef<string | null>(null);
  const streamingRef = useRef(false);

  // 监听器**挂载时注册一次**，按 requestIdRef 过滤，而不是每次请求重建。
  // `listenerReady` 让 start() 能在 invoke 之前等监听器真正就位。
  const listenerReadyRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    let rafId: number | null = null;
    let fallbackTimer: number | null = null;
    let dirtyDelta = false;
    let dirtyThinking = false;
    let pendingThinkingDelta = "";

    const cancelScheduledFlush = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };

    const flushPending = () => {
      cancelScheduledFlush();
      if (cancelled) return;
      const cbs = callbacksRef.current;
      if (dirtyThinking) {
        const chunk = pendingThinkingDelta;
        pendingThinkingDelta = "";
        dirtyThinking = false;
        setThinkingBuffer(thinkingBufferRef.current);
        if (chunk) cbs?.onThinking(chunk);
      }
      if (dirtyDelta) {
        dirtyDelta = false;
        cbs?.onDelta(streamBufferRef.current, thinkingBufferRef.current);
      }
    };

    const scheduleFlush = () => {
      if (rafId !== null || fallbackTimer !== null) return;
      if (document.hidden) {
        fallbackTimer = window.setTimeout(flushPending, 40);
      } else {
        rafId = requestAnimationFrame(flushPending);
      }
    };

    listenerReadyRef.current = listen<StreamEvent>("chat-stream", (event) => {
      if (cancelled) return;
      const payload = event.payload;
      // 用 ref 而不是闭包里的 state：取消/切换后旧请求的事件必须被丢弃
      if (payload.requestId !== requestIdRef.current) return;
      const cbs = callbacksRef.current;
      if (payload.error) {
        cancelScheduledFlush();
        dirtyDelta = false;
        dirtyThinking = false;
        pendingThinkingDelta = "";
        callbacksRef.current = null;
        requestIdRef.current = null;
        streamingRef.current = false;
        setStreaming(false);
        setStreamingSessionId(null);
        setThinkingBuffer("");
        cbs?.onError(payload.error);
        return;
      }
      if (payload.thinkingDelta) {
        thinkingBufferRef.current += payload.thinkingDelta;
        pendingThinkingDelta += payload.thinkingDelta;
        dirtyThinking = true;
        scheduleFlush();
      }
      if (payload.delta) {
        streamBufferRef.current += payload.delta;
        dirtyDelta = true;
        scheduleFlush();
      }
      if (payload.toolCallDelta) {
        flushPending();
        const { index, id, name, argumentsDelta } = payload.toolCallDelta;
        const calls = toolCallsRef.current;
        while (calls.length <= index) calls.push({ id: "", name: "", arguments: "" });
        const entry = calls[index];
        if (id) entry.id = id;
        if (name) entry.name = name;
        if (argumentsDelta) entry.arguments += argumentsDelta;
        cbs?.onToolCallDelta?.(calls.slice());
      }
      if (payload.done) {
        flushPending();
        const finalContent = streamBufferRef.current;
        const finalThinking = thinkingBufferRef.current;
        const finalCalls = toolCallsRef.current.filter((c) => c.id || c.name);
        const usage = payload.usage;
        callbacksRef.current = null;
        requestIdRef.current = null;
        streamingRef.current = false;
        setStreaming(false);
        setStreamingSessionId(null);
        setThinkingBuffer("");
        cbs?.onDone(finalContent, finalThinking, finalCalls, payload.finishReason, usage);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      cancelScheduledFlush();
      if (unlisten) unlisten();
      listenerReadyRef.current = null;
    };
  }, []);

  const start = useCallback(async (request: Omit<ChatStreamRequest, "requestId">, callbacks: StreamCallbacks) => {
    // single-flight：锁**同步**建立。streamingRef 是 ref 不是 state，
    // 连续两次点击之间没有渲染，state 版本的判断会双双读到 false。
    if (streamingRef.current) {
      throw "上一条消息还在生成中";
    }
    streamingRef.current = true;

    const id =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    callbacksRef.current = callbacks;
    streamBufferRef.current = "";
    thinkingBufferRef.current = "";
    toolCallsRef.current = [];
    setThinkingBuffer("");
    setStreaming(true);
    setStreamingSessionId(callbacks.sessionId ?? null);
    requestIdRef.current = id;
    try {
      // 先确保监听器就位，再发请求 —— 否则快速失败/快速响应会先到
      await listenerReadyRef.current;
      await chatStream({ ...request, requestId: id });
    } catch (err) {
      callbacksRef.current = null;
      setStreaming(false);
      setStreamingSessionId(null);
      streamingRef.current = false;
      requestIdRef.current = null;
      throw err;
    }
    return id;
  }, []);

  const stop = useCallback(async () => {
    const id = requestIdRef.current;
    const cbs = callbacksRef.current;
    const partialContent = streamBufferRef.current;
    const partialThinking = thinkingBufferRef.current;
    if (!id && !streamingRef.current) return;

    // 同步清理所有 ref/state，避免取消过程中旧事件继续冲进来或重入
    requestIdRef.current = null;
    callbacksRef.current = null;
    streamingRef.current = false;
    streamBufferRef.current = "";
    thinkingBufferRef.current = "";
    toolCallsRef.current = [];
    setStreaming(false);
    setStreamingSessionId(null);
    setThinkingBuffer("");

    try {
      if (id) await chatCancel(id);
    } catch {
      /* 忽略后端取消时的瞬态错误 */
    }
    // 通知调用方流已被取消，避免外层 Promise / runLock 永远挂死
    cbs?.onCancel?.(partialContent, partialThinking);
  }, []);

  useEffect(() => {
    return () => {
      if (streamingRef.current && requestIdRef.current) {
        const id = requestIdRef.current;
        const cbs = callbacksRef.current;
        const partialContent = streamBufferRef.current;
        const partialThinking = thinkingBufferRef.current;
        requestIdRef.current = null;
        callbacksRef.current = null;
        streamingRef.current = false;
        chatCancel(id).catch(() => {});
        cbs?.onCancel?.(partialContent, partialThinking);
      }
    };
  }, []);

  return { streaming, streamingSessionId, thinkingBuffer, start, stop };
}
