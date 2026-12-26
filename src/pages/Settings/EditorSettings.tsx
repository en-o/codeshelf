import { useState } from "react";
import { Plus, Trash2, FolderOpen, AlertCircle, Check, X, Star, Pencil } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEditorsStore, type EditorConfig } from "@/stores/editorsStore";
import { getDefaultEditor } from "@/utils/editor";
import { showToast, Tip } from "@/components/ui";
import { confirmDialog } from "@/components/common/useConfirm";

interface EditorSettingsProps {
  onClose?: () => void;
}

export function EditorSettings({ onClose }: EditorSettingsProps) {
  const { editors, addEditor, updateEditor, removeEditor, setDefaultEditor } = useEditorsStore();
  const [showAddForm, setShowAddForm] = useState(false);
  const [newEditor, setNewEditor] = useState({ name: "", path: "" });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({ name: "", path: "" });

  const defaultEditor = getDefaultEditor(editors);

  async function browseExecutable(): Promise<string | null> {
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: "选择编辑器可执行文件",
      });
      return typeof selected === "string" ? selected : null;
    } catch (error) {
      console.error("Failed to select file:", error);
      return null;
    }
  }

  async function handleBrowseNewPath() {
    const selected = await browseExecutable();
    if (selected) {
      setNewEditor((prev) => ({ ...prev, path: selected }));
    }
  }

  async function handleBrowseEditPath() {
    const selected = await browseExecutable();
    if (selected) {
      setEditDraft((prev) => ({ ...prev, path: selected }));
    }
  }

  function handleAddEditor() {
    if (!newEditor.name.trim() || !newEditor.path.trim()) {
      showToast("warning", "请填写编辑器名称和路径");
      return;
    }

    const editor: EditorConfig = {
      id: Date.now().toString(),
      name: newEditor.name.trim(),
      path: newEditor.path.trim(),
    };

    addEditor(editor);
    setNewEditor({ name: "", path: "" });
    setShowAddForm(false);
    showToast("success", "已添加编辑器", editor.name);
  }

  function handleStartEdit(editor: EditorConfig) {
    setEditingId(editor.id);
    setEditDraft({ name: editor.name, path: editor.path });
    setShowAddForm(false);
  }

  function handleSaveEdit() {
    if (!editingId) return;
    if (!editDraft.name.trim() || !editDraft.path.trim()) {
      showToast("warning", "请填写编辑器名称和路径");
      return;
    }
    updateEditor(editingId, {
      name: editDraft.name.trim(),
      path: editDraft.path.trim(),
    });
    setEditingId(null);
    setEditDraft({ name: "", path: "" });
    showToast("success", "编辑器配置已更新");
  }

  async function handleRemoveEditor(editor: EditorConfig) {
    const confirmed = await confirmDialog({
      title: `删除编辑器「${editor.name}」？`,
      description: "删除后将无法从快捷菜单使用该编辑器打开项目，可随时重新添加。",
      variant: "danger",
      confirmLabel: "删除",
    });
    if (!confirmed) return;
    if (editingId === editor.id) {
      setEditingId(null);
    }
    removeEditor(editor.id);
  }

  function handleSetDefault(editor: EditorConfig) {
    setDefaultEditor(editor.id);
    showToast("success", `已将「${editor.name}」设为默认编辑器`);
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between pb-3 border-b border-gray-200">
        <h4 className="text-sm font-semibold text-gray-900">编辑器配置</h4>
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
          <div className="text-xs text-blue-900 dark:text-blue-200 space-y-1">
            <p className="font-medium">配置说明</p>
            <p>• Windows：选择编辑器的 .exe 可执行文件</p>
            <p>• macOS：选择应用程序（.app）或其包内可执行文件</p>
            <p>
              • 点击 <Star size={12} className="inline text-amber-500 -mt-0.5" /> 可将任意编辑器设为默认，点击编辑图标可随时修改名称或路径
            </p>
          </div>
        </div>
      </div>

      {/* 编辑器列表 */}
      <div className="space-y-2">
        {editors.length === 0 ? (
          <div className="text-center py-6 text-gray-500 border-2 border-dashed border-gray-200 rounded-xl bg-gray-50">
            <div className="text-sm font-medium">暂无配置的编辑器</div>
            <div className="text-xs mt-1">点击下方按钮添加</div>
          </div>
        ) : (
          editors.map((editor) => {
            const isDefault = defaultEditor?.id === editor.id;
            const isEditing = editingId === editor.id;

            if (isEditing) {
              return (
                <div
                  key={editor.id}
                  className="p-3.5 bg-gray-50 border border-blue-400 rounded-lg space-y-3"
                >
                  <div>
                    <label className="block text-xs font-medium text-gray-900 mb-1">
                      编辑器名称
                    </label>
                    <input
                      type="text"
                      value={editDraft.name}
                      onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                      className="w-full px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-sm text-gray-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-900 mb-1">
                      可执行文件路径
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={editDraft.path}
                        onChange={(e) => setEditDraft({ ...editDraft, path: e.target.value })}
                        className="flex-1 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-xs font-mono text-gray-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                      />
                      <button
                        onClick={handleBrowseEditPath}
                        className="px-2.5 py-1.5 bg-white border border-gray-200 text-gray-700 rounded-lg text-xs hover:bg-gray-100 transition-colors flex items-center gap-1"
                      >
                        <FolderOpen size={13} />
                        浏览
                      </button>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleSaveEdit}
                      className="flex-1 py-1.5 bg-blue-500 text-white rounded-lg text-xs font-medium hover:bg-blue-600 transition-colors flex items-center justify-center gap-1"
                    >
                      <Check size={13} />
                      保存修改
                    </button>
                    <button
                      onClick={() => {
                        setEditingId(null);
                        setEditDraft({ name: "", path: "" });
                      }}
                      className="px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded-lg text-xs hover:bg-gray-100 transition-colors"
                    >
                      取消
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={editor.id}
                className={`flex items-center justify-between gap-2 p-3 border rounded-lg transition-colors bg-white ${
                  isDefault
                    ? "border-blue-400 dark:border-blue-500"
                    : "border-gray-200 hover:border-blue-400"
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-gray-900 text-sm truncate">
                      {editor.name}
                    </span>
                    {isDefault && (
                      <span className="px-2 py-0.5 bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-300 text-xs rounded-full font-medium flex-shrink-0">
                        默认
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500 font-mono truncate mt-0.5" title={editor.path}>
                    {editor.path}
                  </div>
                </div>

                <div className="flex items-center gap-1 flex-shrink-0">
                  {!isDefault && (
                    <Tip label="设为默认编辑器" hint="书架和详情页快捷打开将优先使用此编辑器">
                      <button
                        onClick={() => handleSetDefault(editor)}
                        className="p-1.5 text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950 rounded-md transition-colors"
                      >
                        <Star size={14} />
                      </button>
                    </Tip>
                  )}
                  <Tip label="编辑名称或路径">
                    <button
                      onClick={() => handleStartEdit(editor)}
                      className="p-1.5 text-gray-500 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950 rounded-md transition-colors"
                    >
                      <Pencil size={14} />
                    </button>
                  </Tip>
                  <Tip label="删除编辑器">
                    <button
                      onClick={() => handleRemoveEditor(editor)}
                      className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950 rounded-md transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </Tip>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 添加编辑器表单 */}
      {showAddForm ? (
        <div className="p-4 bg-gray-50 border border-gray-200 rounded-lg space-y-3">
          <div>
            <label className="block text-xs font-medium text-gray-900 mb-1.5">
              编辑器名称
            </label>
            <input
              type="text"
              value={newEditor.name}
              onChange={(e) => setNewEditor({ ...newEditor, name: e.target.value })}
              placeholder="例如：VS Code、IntelliJ IDEA、Cursor"
              className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-900 mb-1.5">
              可执行文件路径
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newEditor.path}
                onChange={(e) => setNewEditor({ ...newEditor, path: e.target.value })}
                placeholder="选择或输入编辑器可执行文件路径"
                className="flex-1 px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm font-mono text-gray-900 placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              />
              <button
                onClick={handleBrowseNewPath}
                className="px-3 py-2 bg-white border border-gray-200 text-gray-900 rounded-lg text-sm hover:bg-gray-100 transition-colors flex items-center gap-1.5"
              >
                <FolderOpen size={14} />
                浏览
              </button>
            </div>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              onClick={handleAddEditor}
              className="flex-1 py-2 bg-blue-500 text-white rounded-lg text-sm font-medium hover:bg-blue-600 transition-colors flex items-center justify-center gap-1.5"
            >
              <Check size={14} />
              确认添加
            </button>
            <button
              onClick={() => {
                setShowAddForm(false);
                setNewEditor({ name: "", path: "" });
              }}
              className="px-4 py-2 bg-white border border-gray-200 text-gray-900 rounded-lg text-sm font-medium hover:bg-gray-100 transition-colors flex items-center gap-1.5"
            >
              <X size={14} />
              取消
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => {
            setShowAddForm(true);
            setEditingId(null);
          }}
          className="w-full py-2.5 border-2 border-dashed border-gray-200 hover:border-blue-500 text-gray-500 hover:text-blue-500 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2"
        >
          <Plus size={16} />
          添加编辑器
        </button>
      )}
    </div>
  );
}
