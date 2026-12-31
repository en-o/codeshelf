import { useEffect, useId, useState } from "react";
import { FolderInput } from "lucide-react";
import { Button } from "@/components/ui";

interface VaultBatchMoveDialogProps {
  count: number;
  groups: string[];
  onClose: () => void;
  onMove: (targetGroup: string) => Promise<void>;
}

export function VaultBatchMoveDialog({ count, groups, onClose, onMove }: VaultBatchMoveDialogProps) {
  const inputId = useId();
  const [target, setTarget] = useState("");
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!moving && event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [moving, onClose]);

  return (
    <div className="modal-overlay" onClick={() => !moving && onClose()}>
      <form
        className="modal-content max-w-sm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${inputId}-title`}
        onClick={(event) => event.stopPropagation()}
        onSubmit={async (event) => {
          event.preventDefault();
          if (moving || !target.trim()) return;
          setMoving(true);
          try {
            await onMove(target.trim());
          } finally {
            setMoving(false);
          }
        }}
      >
        <div className="modal-header">
          <h3 id={`${inputId}-title`} className="modal-title flex items-center gap-2 text-base font-semibold">
            <FolderInput size={17} className="text-blue-500" /> 移动 {count} 条记录
          </h3>
        </div>
        <div className="modal-body">
          <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">目标分组</label>
          <input
            id={inputId}
            autoFocus
            list={`${inputId}-groups`}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder="选择已有分组或输入新分组名"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-gray-700"
            disabled={moving}
          />
          <datalist id={`${inputId}-groups`}>
            {groups.map((group) => <option key={group} value={group} />)}
          </datalist>
        </div>
        <div className="modal-footer">
          <Button type="button" size="sm" variant="secondary" disabled={moving} onClick={onClose}>取消</Button>
          <Button type="submit" size="sm" disabled={moving || !target.trim()}>
            {moving ? "移动中…" : "确认移动"}
          </Button>
        </div>
      </form>
    </div>
  );
}
