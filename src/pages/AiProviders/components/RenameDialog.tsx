import { useEffect } from "react";

interface RenameDialogProps {
  value: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function RenameDialog({ value, onChange, onCancel, onConfirm }: RenameDialogProps) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 bg-black/30 flex items-center justify-center z-[60]"
      onClick={onCancel}
    >
      <div
        className="bg-white rounded-lg p-4 w-80 space-y-3 shadow-xl border border-gray-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-sm font-semibold">重命名会话</div>
        <input
          autoFocus
          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              onConfirm();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <div className="flex justify-end gap-2">
          <button className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg" onClick={onCancel}>取消</button>
          <button className="px-3 py-1.5 text-xs bg-blue-500 hover:bg-blue-600 text-white rounded-lg" onClick={onConfirm}>保存</button>
        </div>
      </div>
    </div>
  );
}
