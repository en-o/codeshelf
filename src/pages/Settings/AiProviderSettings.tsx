import { useMemo, useState, useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import { Plus, X, Pencil, Trash2, FolderOpen, ChevronDown, Eye, EyeOff } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useAiProvidersStore } from "@/stores/aiProvidersStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";
import { errMsg } from "@/utils/errMsg";
import { migrateChatHistoryDir } from "@/services/chat";
import type { AiProviderConfig, AiModelConfig } from "@/types";

interface AiProviderSettingsProps {
  onClose?: () => void;
}

type ProviderForm = Omit<AiProviderConfig, "id" | "models"> & { models: AiModelConfig[]; id?: string };

type HistoryState = {
  value: string;
  saving: boolean;
  error: string | null;
};


const PRESET_LABELS: Record<NonNullable<AiProviderConfig["presetKey"]>, string> = {
  bailian: "百炼 / 通义千问",
  deepseek: "DeepSeek",
  openai: "OpenAI",
  ollama: "Ollama",
  moonshot: "Moonshot AI",
};

const PRESET_BASE_URL: Record<NonNullable<AiProviderConfig["presetKey"]>, string> = {
  bailian: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  deepseek: "https://api.deepseek.com",
  openai: "https://api.openai.com/v1",
  ollama: "http://localhost:11434/v1",
  moonshot: "https://api.moonshot.cn/v1",
};

// 内置模型列表，用于添加模型时的快速选择
const ALL_PRESET_MODELS: Record<NonNullable<AiProviderConfig["presetKey"]>, Array<Pick<AiModelConfig, "model" | "thinking">>> = {
  bailian: [
    { model: "qwen-plus", thinking: false },
    { model: "qwen-turbo", thinking: false },
    { model: "qwen-max", thinking: false },
    { model: "qwen-long", thinking: false },
    { model: "qwen3-235b-a22b", thinking: true },
    { model: "qwen3-32b", thinking: true },
    { model: "qwq-plus", thinking: true },
  ],
  deepseek: [
    { model: "deepseek-chat", thinking: false },
    { model: "deepseek-reasoner", thinking: true },
  ],
  openai: [
    { model: "gpt-4o", thinking: false },
    { model: "gpt-4o-mini", thinking: false },
    { model: "gpt-4.1", thinking: false },
    { model: "gpt-4.1-mini", thinking: false },
    { model: "gpt-4.1-nano", thinking: false },
    { model: "o3", thinking: true },
    { model: "o3-mini", thinking: true },
    { model: "o4-mini", thinking: true },
  ],
  ollama: [
    { model: "llama3.1", thinking: false },
    { model: "qwen2.5", thinking: false },
    { model: "deepseek-r1", thinking: true },
    { model: "mistral", thinking: false },
  ],
  moonshot: [
    { model: "moonshot-v1-8k", thinking: false },
    { model: "moonshot-v1-32k", thinking: false },
    { model: "moonshot-v1-128k", thinking: false },
  ],
};

function normalizeDefaultModel(models: AiModelConfig[]): AiModelConfig[] {
  if (models.length === 0) return models;
  const enabledModels = models.filter((m) => m.enabled);
  const hasDefault = enabledModels.some((m) => m.isDefault);
  if (hasDefault) return models;
  const firstEnabled = enabledModels[0] ?? models[0];
  return models.map((m) => ({ ...m, isDefault: m.id === firstEnabled.id }));
}

function createModelTemplate(name: string, thinking = false): AiModelConfig {
  return {
    id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    model: name,
    enabled: true,
    isDefault: false,
    thinking,
    stream: true,
  };
}

function createProviderTemplate(form: ProviderForm): AiProviderConfig {
  return {
    id: form.id ?? (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`),
    name: form.name,
    providerType: form.providerType,
    presetKey: form.presetKey,
    baseUrl: form.baseUrl,
    apiKey: form.apiKey || undefined,
    enabled: form.enabled,
    isDefaultProvider: form.isDefaultProvider,
    models: form.models,
  };
}

const initialForm = (): ProviderForm => ({
  name: PRESET_LABELS.openai,
  providerType: "preset",
  presetKey: "openai",
  baseUrl: PRESET_BASE_URL.openai,
  apiKey: "",
  enabled: true,
  isDefaultProvider: false,
  models: [],
});

function getHistoryState(dir?: string): HistoryState {
  return {
    value: dir ?? "",
    saving: false,
    error: null,
  };
}

function ProviderFormDrawer({
  open,
  title,
  form,
  editingId,
  hasExistingApiKey,
  clearApiKey,
  onClearApiKeyChange,
  onClose,
  onSubmit,
  onProviderTypeChange,
  onPresetChange,
  onFormChange,
  onModelChange,
  onAddModel,
  onRemoveModel,
  onSetDefaultModel,
}: {
  open: boolean;
  title: string;
  form: ProviderForm;
  editingId: string | null;
  hasExistingApiKey: boolean;
  clearApiKey: boolean;
  onClearApiKeyChange: (value: boolean) => void;
  onClose: () => void;
  onSubmit: () => void;
  onProviderTypeChange: (type: "preset" | "custom") => void;
  onPresetChange: (key: NonNullable<AiProviderConfig["presetKey"]>) => void;
  onFormChange: (updates: Partial<ProviderForm>) => void;
  onModelChange: (id: string, updates: Partial<AiModelConfig>) => void;
  onAddModel: (template?: { model: string; thinking: boolean }) => void;
  onRemoveModel: (id: string) => void;
  onSetDefaultModel: (id: string) => void;
}) {
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const modelPickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setShowModelPicker(false);
    setShowApiKey(false);
  }, [open, editingId]);

  useEffect(() => {
    if (!showModelPicker) return;
    function handleClickOutside(e: MouseEvent) {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setShowModelPicker(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showModelPicker]);

  // 获取当前供应商可用的内置模型（排除已添加的）
  const availablePresets = form.providerType === "preset" && form.presetKey
    ? (ALL_PRESET_MODELS[form.presetKey] ?? []).filter(
        (p) => !form.models.some((m) => m.model === p.model)
      )
    : [];

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="absolute inset-y-0 right-0 w-[520px] max-w-full bg-white shadow-2xl border-l border-gray-200 flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <div>
            <div className="text-sm font-semibold text-gray-900">{title}</div>
            <div className="text-xs text-gray-500 mt-0.5">填写供应商信息与模型列表</div>
          </div>
          <Tip label="关闭">
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 rounded">
              <X size={16} />
            </button>
          </Tip>
        </div>

        <div className="flex-1 overflow-auto p-5 space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <div className="space-y-1">
              <label className="text-xs text-gray-500">供应商类型</label>
              <select
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                value={form.providerType}
                onChange={(e) => onProviderTypeChange(e.target.value as "preset" | "custom")}
              >
                <option value="preset">内置厂商</option>
                <option value="custom">自定义厂商</option>
              </select>
            </div>
            {form.providerType === "preset" && (
              <div className="space-y-1">
                <label className="text-xs text-gray-500">内置厂商</label>
                <select
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                  value={form.presetKey ?? "openai"}
                  onChange={(e) => onPresetChange(e.target.value as NonNullable<AiProviderConfig["presetKey"]>)}
                >
                  {Object.entries(PRESET_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>{label}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs text-gray-500">供应商名称</label>
              <input
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                value={form.name}
                onChange={(e) => onFormChange({ name: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-gray-500">Base URL</label>
              <input
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                placeholder="https://api.openai.com/v1"
                value={form.baseUrl}
                onChange={(e) => onFormChange({ baseUrl: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-gray-500">API Key</label>
              <div className="relative">
                <input
                  className="w-full px-3 py-2 pr-9 text-sm border border-gray-200 rounded-lg disabled:opacity-50"
                  type={showApiKey ? "text" : "password"}
                  disabled={clearApiKey}
                  placeholder={
                    clearApiKey
                      ? "保存后将清除已保存的 API Key"
                      : editingId && hasExistingApiKey
                        ? "留空表示保持已保存的 API Key 不变"
                        : "请输入 API Key（本地模型可留空）"
                  }
                  value={form.apiKey ?? ""}
                  onChange={(e) => {
                    if (clearApiKey) onClearApiKeyChange(false);
                    onFormChange({ apiKey: e.target.value });
                  }}
                />
                <Tip label={showApiKey ? "隐藏 API Key" : "显示 API Key"}>
                  <button
                    type="button"
                    disabled={clearApiKey}
                    onClick={() => setShowApiKey((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 disabled:opacity-40"
                  >
                    {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </Tip>
              </div>
              {editingId && hasExistingApiKey && (
                <label className="inline-flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={clearApiKey}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      onClearApiKeyChange(checked);
                      if (checked) onFormChange({ apiKey: "" });
                    }}
                  />
                  清除已保存的 API Key（适用于本地 Ollama 或免鉴权代理）
                </label>
              )}
            </div>
            <div className="flex items-center gap-3">
              <label className="text-xs text-gray-500">启用</label>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onFormChange(checked ? { enabled: true } : { enabled: false, isDefaultProvider: false });
                }}
              />
            </div>
            <div className="flex items-center gap-3">
              <label className="text-xs text-gray-500">设为默认供应商</label>
              <input
                type="checkbox"
                checked={form.isDefaultProvider}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onFormChange(checked ? { isDefaultProvider: true, enabled: true } : { isDefaultProvider: false });
                }}
              />
            </div>
            <div className="text-[11px] text-gray-400 -mt-2">
              设为默认后，所有AI功能（对话、简历/Dockerfile生成等）将使用该供应商（会自动启用该供应商）
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h5 className="text-sm font-semibold">模型列表</h5>
              <div className="relative" ref={modelPickerRef}>
                <button
                  type="button"
                  className="text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 flex items-center gap-1"
                  onClick={() => {
                    if (availablePresets.length > 0) {
                      setShowModelPicker(!showModelPicker);
                    } else {
                      onAddModel();
                      setShowModelPicker(false);
                    }
                  }}
                >
                  <Plus size={14} />
                  添加模型
                  {availablePresets.length > 0 && <ChevronDown size={12} />}
                </button>
                {showModelPicker && availablePresets.length > 0 && (
                  <div className="absolute right-0 top-full mt-1 w-56 bg-white border border-gray-200 rounded-lg shadow-lg z-10 py-1 max-h-64 overflow-auto">
                    {availablePresets.map((preset) => (
                      <button
                        type="button"
                        key={preset.model}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 dark:hover:bg-blue-950 flex items-center justify-between"
                        onClick={() => {
                          onAddModel(preset);
                          setShowModelPicker(false);
                        }}
                      >
                        <span>{preset.model}</span>
                        {preset.thinking && <span className="text-purple-500 dark:text-purple-400 text-[10px]">thinking</span>}
                      </button>
                    ))}
                    <div className="border-t border-gray-100 mt-1 pt-1">
                      <button
                        type="button"
                        className="w-full text-left px-3 py-2 text-xs text-gray-500 hover:bg-gray-50 dark:hover:bg-slate-700"
                        onClick={() => {
                          onAddModel();
                          setShowModelPicker(false);
                        }}
                      >
                        自定义模型...
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {form.models.length === 0 && (
                <div className="p-4 bg-gray-50 rounded-lg text-xs text-gray-400 text-center">
                  暂无模型，请点击上方「添加模型」按钮
                </div>
              )}
              {form.models.map((model) => (
                <div key={model.id} className="flex flex-col gap-3 p-3 border border-gray-200 rounded-lg">
                  <input
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                    placeholder="模型名称"
                    value={model.model}
                    onChange={(e) => onModelChange(model.id, { model: e.target.value })}
                  />
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={model.enabled}
                        onChange={(e) => onModelChange(model.id, { enabled: e.target.checked })}
                      />
                      启用
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="radio"
                        checked={model.isDefault}
                        onChange={() => onSetDefaultModel(model.id)}
                      />
                      默认
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={model.thinking}
                        onChange={(e) => onModelChange(model.id, { thinking: e.target.checked })}
                      />
                      thinking
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={model.stream !== false}
                        onChange={(e) => onModelChange(model.id, { stream: e.target.checked })}
                      />
                      流式
                    </label>
                    <button
                      className="text-xs text-red-500 hover:text-red-600"
                      onClick={() => onRemoveModel(model.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-gray-200">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg"
          >
            取消
          </button>
          <button
            onClick={onSubmit}
            className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded-lg"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function HistoryDirModal({
  open,
  state,
  onClose,
  onChange,
  onPick,
  onSave,
}: {
  open: boolean;
  state: HistoryState;
  onClose: () => void;
  onChange: (value: string) => void;
  onPick: () => void;
  onSave: () => void;
}) {
  if (!open) return null;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content w-[520px]" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h3>会话历史存储路径</h3>
          <Tip label="关闭">
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 rounded">
              <X size={16} />
            </button>
          </Tip>
        </div>
        <div className="modal-body space-y-3">
          <p className="text-xs text-gray-500">
            默认使用安装目录下 data/conversations，修改后会迁移历史到新目录（目标需为空）
          </p>
          <input
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            value={state.value}
            placeholder="例如：D:/codeshelf/data/conversations"
            onChange={(e) => onChange(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <button
              className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg flex items-center gap-1"
              onClick={onPick}
            >
              <FolderOpen size={14} />
              选择目录
            </button>
            <button
              className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded-lg disabled:opacity-60"
              onClick={onSave}
              disabled={state.saving}
            >
              {state.saving ? "迁移中..." : "保存并迁移"}
            </button>
          </div>
          {state.error && (
            <div className="text-xs text-red-500">{state.error}</div>
          )}
        </div>
      </div>
    </div>
  );
}


export type AiProviderSettingsHandle = {
  openCreateDrawer: () => void;
  openHistoryModal: () => void;
};

export const AiProviderSettings = forwardRef<AiProviderSettingsHandle, AiProviderSettingsProps>((_props, ref) => {
  const aiProviders = useAiProvidersStore((s) => s.aiProviders);
  const saveAiProviders = useAiProvidersStore((s) => s.saveAiProviders);
  const chatHistoryDir = useSettingsStore((s) => s.chatHistoryDir);
  const setChatHistoryDir = useSettingsStore((s) => s.setChatHistoryDir);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyState, setHistoryState] = useState<HistoryState>(getHistoryState(chatHistoryDir));
  const [form, setForm] = useState<ProviderForm>(initialForm());

  const submittingRef = useRef(false);

  const providers = aiProviders;

  const defaultProviderId = useMemo(
    () => providers.find((p) => p.isDefaultProvider && p.enabled)?.id ?? null,
    [providers]
  );

  const editingHasApiKey = useMemo(
    () => Boolean(editingId && providers.find((p) => p.id === editingId)?.apiKey),
    [editingId, providers]
  );

  useEffect(() => {
    setHistoryState((prev) => ({ ...prev, value: chatHistoryDir ?? "" }));
  }, [chatHistoryDir]);

  useImperativeHandle(ref, () => ({
    openCreateDrawer: openCreate,
    openHistoryModal: () => setHistoryModalOpen(true),
  }));

  async function handlePickHistoryDir() {
    try {
      const selected = await open({ directory: true, multiple: false, title: "选择会话历史目录" });
      if (selected) {
        setHistoryState((prev) => ({ ...prev, value: selected as string, error: null }));
      }
    } catch {
      setHistoryState((prev) => ({ ...prev, error: "选择目录失败" }));
    }
  }

  async function handleSaveHistoryDir() {
    if (historyState.saving) return;
    setHistoryState((prev) => ({ ...prev, saving: true, error: null }));
    try {
      const newDir = historyState.value.trim();
      if (!newDir) {
        setHistoryState((prev) => ({ ...prev, saving: false, error: "请填写有效路径" }));
        return;
      }
      await migrateChatHistoryDir(newDir);
      setChatHistoryDir(newDir);
      showToast("success", "会话历史目录已更新");
      setHistoryModalOpen(false);
    } catch (err) {
      setHistoryState((prev) => ({ ...prev, error: errMsg(err, "迁移失败") }));
    } finally {
      setHistoryState((prev) => ({ ...prev, saving: false }));
    }
  }

  function resetForm() {
    setEditingId(null);
    setClearApiKey(false);
    setEditorOpen(false);
    setForm(initialForm());
  }

  function openCreate() {
    setEditingId(null);
    setClearApiKey(false);
    setForm(initialForm());
    setEditorOpen(true);
  }

  function handleProviderTypeChange(type: "preset" | "custom") {
    if (type === "custom") {
      setForm((prev) => ({
        ...prev,
        providerType: "custom",
        presetKey: undefined,
        name: prev.name || "自定义厂商",
        baseUrl: prev.baseUrl || "",
      }));
    } else {
      const presetKey = (form.presetKey ?? "openai") as NonNullable<AiProviderConfig["presetKey"]>;
      setForm((prev) => ({
        ...prev,
        providerType: "preset",
        presetKey,
        name: PRESET_LABELS[presetKey],
        baseUrl: PRESET_BASE_URL[presetKey],
      }));
    }
  }

  function handlePresetChange(presetKey: NonNullable<AiProviderConfig["presetKey"]>) {
    setForm((prev) => ({
      ...prev,
      presetKey,
      name: PRESET_LABELS[presetKey],
      baseUrl: PRESET_BASE_URL[presetKey],
    }));
  }

  function openEdit(provider: AiProviderConfig) {
    setEditingId(provider.id);
    setClearApiKey(false);
    setEditorOpen(true);
    setForm({
      id: provider.id,
      name: provider.name,
      providerType: provider.providerType,
      presetKey: provider.presetKey,
      baseUrl: provider.baseUrl,
      apiKey: "",
      enabled: provider.enabled,
      isDefaultProvider: provider.isDefaultProvider && provider.enabled,
      models: normalizeDefaultModel(provider.models),
    });
  }

  // 保存供应商配置（新增或编辑）
  async function handleSaveProvider() {
    if (submittingRef.current) return;
    submittingRef.current = true;

    try {
      const trimmedName = form.name.trim();
      if (!trimmedName) {
        showToast("warning", "请输入供应商名称");
        return;
      }
      const trimmedBaseUrl = form.baseUrl.trim();
      if (!trimmedBaseUrl) {
        showToast("warning", "请输入 Base URL");
        return;
      }
      if (!/^https?:\/\/\S+/i.test(trimmedBaseUrl)) {
        showToast("warning", "Base URL 格式不正确，必须以 http:// 或 https:// 开头");
        return;
      }
      if (form.models.length === 0) {
        showToast("warning", "请至少添加一个模型");
        return;
      }
      // 逐项校验，不是「至少一个非空」—— 后者会放行 [{model:"gpt-4"},{model:"  "}]，
      // 那个空模型会被存下来，之后在下拉里出现一个选不动的空项。
      const emptyIdx = form.models.findIndex((m) => !m.model.trim());
      if (emptyIdx >= 0) {
        showToast("warning", `第 ${emptyIdx + 1} 个模型的名称不能为空`);
        return;
      }
      // 同名模型同样有害：下拉里两个一样的条目，选中哪个取决于顺序
      const seen = new Set<string>();
      for (const m of form.models) {
        const key = m.model.trim();
        if (seen.has(key)) {
          showToast("warning", `模型名称重复：${key}`);
          return;
        }
        seen.add(key);
      }

      let apiKey: string;
      const inputKey = (form.apiKey ?? "").trim();
      if (editingId && clearApiKey) {
        apiKey = "";
      } else if (editingId && !inputKey) {
        apiKey = providers.find((p) => p.id === editingId)?.apiKey ?? "";
      } else {
        apiKey = inputKey;
      }

      const effectiveEnabled = form.isDefaultProvider ? true : form.enabled;
      const effectiveIsDefault = effectiveEnabled ? form.isDefaultProvider : false;

      const normalizedModels = normalizeDefaultModel(
        form.models.map((m) => ({ ...m, model: m.model.trim() }))
      );
      const provider = createProviderTemplate({
        ...form,
        name: trimmedName,
        baseUrl: trimmedBaseUrl,
        apiKey,
        enabled: effectiveEnabled,
        isDefaultProvider: effectiveIsDefault,
        models: normalizedModels,
      });

      let nextProviders: AiProviderConfig[];
      if (editingId) {
        nextProviders = providers.map((p) => (p.id === editingId ? provider : p));
      } else {
        const withoutDupe = providers.filter((p) => p.id !== provider.id);
        nextProviders = [...withoutDupe, provider];
      }

      if (provider.isDefaultProvider) {
        nextProviders = nextProviders.map((p) => ({
          ...p,
          isDefaultProvider: p.id === provider.id,
        }));
      }

      // 必须 await：以前是即发即忘 + store 内部吞异常，
      // 于是磁盘写失败时照样提示「保存成功」并清空表单，用户的 API key 就此丢失。
      await saveAiProviders(nextProviders);
      showToast("success", "保存成功");
      resetForm(); // 只有确实写成功了才关闭表单
    } catch (e) {
      // Tauri 的错误是纯字符串，不是 Error 实例（CLAUDE.md 硬约束 4）
      showToast("error", "保存失败", errMsg(e, "配置未写入磁盘，请重试"));
      // 刻意不 resetForm：把用户填的内容留在表单里，方便直接重试
    } finally {
      submittingRef.current = false;
    }
  }

  /**
   * 保存并如实反馈结果。
   *
   * 这三个 handler 原本都是即发即忘：store 内部吞掉异常，界面无条件报成功。
   * 现在 store 会回滚并抛出，这里统一处理 —— 修一处不够，它们是同一个错误模式。
   */
  async function persistProviders(next: AiProviderConfig[], successMessage?: string) {
    try {
      await saveAiProviders(next);
      if (successMessage) showToast("success", successMessage);
    } catch (e) {
      showToast("error", "保存失败", errMsg(e, "配置未写入磁盘，请重试"));
    }
  }

  async function handleRemoveProvider(provider: AiProviderConfig) {
    const ok = await confirmDialog({
      title: "删除供应商",
      description: (
        <>
          确认删除供应商「<span className="font-medium text-gray-900 dark:text-white">{provider.name}</span>」？其已配置的模型和 API Key 将一并移除。
        </>
      ),
      icon: Trash2,
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!ok) return;
    await persistProviders(providers.filter((p) => p.id !== provider.id), "已删除供应商");
  }

  function handleToggleProvider(id: string) {
    void persistProviders(
      providers.map((p) => {
        if (p.id !== id) return p;
        const nextEnabled = !p.enabled;
        return {
          ...p,
          enabled: nextEnabled,
          isDefaultProvider: nextEnabled ? p.isDefaultProvider : false,
        };
      }),
    );
  }

  function handleSetDefaultProvider(id: string) {
    void persistProviders(
      providers.map((p) => ({ ...p, isDefaultProvider: p.id === id })),
    );
  }

  function updateModel(id: string, updates: Partial<AiModelConfig>) {
    setForm((prev) => ({
      ...prev,
      models: prev.models.map((m) => (m.id === id ? { ...m, ...updates } : m)),
    }));
  }

  function addModel(template?: { model: string; thinking: boolean }) {
    setForm((prev) => ({
      ...prev,
      models: [
        ...prev.models,
        {
          ...createModelTemplate(template?.model ?? "", template?.thinking ?? false),
          isDefault: prev.models.length === 0, // 第一个模型自动设为默认
        },
      ],
    }));
  }

  function removeModel(id: string) {
    setForm((prev) => ({
      ...prev,
      models: prev.models.filter((m) => m.id !== id),
    }));
  }

  function setDefaultModel(id: string) {
    setForm((prev) => ({
      ...prev,
      models: prev.models.map((m) => ({ ...m, isDefault: m.id === id })),
    }));
  }

  return (
    <div className="space-y-4">
      {providers.length === 0 ? (
        <div className="p-8 bg-gray-50 rounded-lg text-center space-y-2">
          <div className="text-sm text-gray-500">暂无供应商配置</div>
          <div className="text-xs text-gray-400">点击右上角「新增供应商」按钮添加你的第一个 AI 供应商</div>
        </div>
      ) : (
        <div className="border border-gray-200 rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-xs text-gray-500">
                <th className="text-left px-4 py-2.5 font-medium">供应商</th>
                <th className="text-left px-4 py-2.5 font-medium">模型</th>
                <th className="text-left px-4 py-2.5 font-medium">API Key</th>
                <th className="text-left px-4 py-2.5 font-medium">状态</th>
                <th className="text-right px-4 py-2.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider, idx) => {
                const isActiveDefault = provider.isDefaultProvider && provider.enabled;
                return (
                <tr key={provider.id} className={"border-t border-gray-100" + (idx % 2 === 1 ? " bg-gray-50 dark:bg-slate-800" : "")}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-gray-800">{provider.name}</span>
                      {isActiveDefault && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-blue-400 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950 dark:text-blue-300">默认</span>
                      )}
                    </div>
                    <div className="text-[11px] text-gray-400 mt-0.5 truncate max-w-[220px]" title={provider.baseUrl}>{provider.baseUrl}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {provider.models.map((model) => (
                        <span
                          key={model.id}
                          className={"px-1.5 py-0.5 rounded text-[10px] " + (model.enabled ? "bg-gray-100 text-gray-700 dark:bg-slate-700 dark:text-slate-200" : "bg-gray-50 text-gray-400 dark:bg-slate-800 dark:text-slate-500")}
                        >
                          {model.model}{model.isDefault ? " *" : ""}{model.thinking ? " 🧠" : ""}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={"text-xs " + (provider.apiKey ? "text-emerald-600 dark:text-emerald-400" : "text-gray-400")}>
                      {provider.apiKey ? "已配置" : "未配置"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={"inline-block text-[10px] px-2 py-0.5 rounded-full border " + (provider.enabled ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "border-gray-300 bg-gray-50 text-gray-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400")}>
                      {provider.enabled ? "已启用" : "未启用"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        className={"px-2 py-1 rounded border text-xs " + (provider.enabled ? "border-emerald-300 text-emerald-600 dark:border-emerald-700 dark:text-emerald-400" : "border-gray-200 text-gray-500 dark:border-slate-600 dark:text-slate-400")}
                        onClick={() => handleToggleProvider(provider.id)}
                      >
                        {provider.enabled ? "停用" : "启用"}
                      </button>
                      <Tip label="设为默认供应商" hint="所有 AI 功能将使用该配置">
                        <button
                          className={"px-2 py-1 rounded border text-xs disabled:opacity-40 disabled:cursor-not-allowed " + (isActiveDefault ? "border-blue-400 text-blue-600 dark:border-blue-600 dark:text-blue-400" : "border-gray-200 text-gray-500 dark:border-slate-600 dark:text-slate-400")}
                          onClick={() => handleSetDefaultProvider(provider.id)}
                          disabled={!provider.enabled}
                        >
                          默认
                        </button>
                      </Tip>
                      <Tip label="编辑供应商">
                        <button
                          className="p-1 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 rounded"
                          onClick={() => openEdit(provider)}
                        >
                          <Pencil size={14} />
                        </button>
                      </Tip>
                      <Tip label="删除供应商">
                        <button
                          className="p-1 text-gray-400 hover:text-red-500 dark:hover:text-red-400 rounded"
                          onClick={() => handleRemoveProvider(provider)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </Tip>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {defaultProviderId === null && providers.length > 0 && (
        <div className="p-3 bg-amber-50 text-xs text-amber-700 border border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800 rounded-lg">
          当前尚未设置默认供应商，启用供应商后会自动设为默认。
        </div>
      )}

      <ProviderFormDrawer
        open={editorOpen}
        title={editingId ? "编辑供应商" : "新增供应商"}
        form={form}
        editingId={editingId}
        hasExistingApiKey={editingHasApiKey}
        clearApiKey={clearApiKey}
        onClearApiKeyChange={setClearApiKey}
        onClose={resetForm}
        onSubmit={handleSaveProvider}
        onProviderTypeChange={handleProviderTypeChange}
        onPresetChange={handlePresetChange}
        onFormChange={(updates) => setForm((prev) => ({ ...prev, ...updates }))}
        onModelChange={updateModel}
        onAddModel={addModel}
        onRemoveModel={removeModel}
        onSetDefaultModel={setDefaultModel}
      />

      <HistoryDirModal
        open={historyModalOpen}
        state={historyState}
        onClose={() => setHistoryModalOpen(false)}
        onChange={(value) => setHistoryState((prev) => ({ ...prev, value }))}
        onPick={handlePickHistoryDir}
        onSave={handleSaveHistoryDir}
      />
    </div>
  );
});
