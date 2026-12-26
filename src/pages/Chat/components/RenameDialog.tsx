import { useEffect, useRef, useState } from "react";

interface RenameDialogProps {
  open: boolean;
  initialValue: string;
  title?: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

export function RenameDialog({
  open,
  initialValue,
  title = "重命名会话",
  onCancel,
  onConfirm,
}: RenameDialogProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [open, initialValue]);

  if (!open) return null;

  function handleConfirm() {
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  }

  return (
    <div
      className="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="bg-white rounded-xl border border-gray-200 shadow-xl p-4 w-80 space-y-3">
        <div className="text-sm font-semibold text-gray-900">{title}</div>
        <input
          ref={inputRef}
          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:border-blue-500"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              handleConfirm();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <div className="flex justify-end gap-2">
          <button
            className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-50 dark:hover:bg-slate-700"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            className="px-3 py-1.5 text-xs bg-blue-500 text-white rounded-lg hover:bg-blue-600 disabled:opacity-50"
            disabled={!value.trim()}
            onClick={handleConfirm}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
