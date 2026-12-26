import { cloneElement, isValidElement, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TipProps {
  /** 悬浮提示主文案 */
  label: string;
  /** 可选第二行补充说明（例如副作用或快捷键） */
  hint?: string;
  /** 首选弹出方向，靠近视口边缘时会自动翻转 */
  side?: "top" | "bottom";
  children: React.ReactElement<Record<string, unknown>>;
}

/**
 * 轻量即时悬浮提示（Portal 到 document.body，不受父容器 overflow:hidden/auto 裁剪）。
 * 解决 Tauri WebView 下原生 title 延迟长、在滚动区或弹窗里偶发不弹出的问题。
 */
export function Tip({ label, hint, side = "top", children }: TipProps) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ x: number; y: number; placement: "top" | "bottom" } | null>(null);
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function show(target: HTMLElement) {
    anchorRef.current = target;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = anchorRef.current;
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      const placement: "top" | "bottom" =
        side === "top" && r.top < 56
          ? "bottom"
          : side === "bottom" && window.innerHeight - r.bottom < 56
            ? "top"
            : side;
      const x = Math.max(132, Math.min(r.left + r.width / 2, window.innerWidth - 132));
      const y = placement === "top" ? r.top - 6 : r.bottom + 6;
      setCoords({ x, y, placement });
      setVisible(true);
    }, 140);
  }

  function hide() {
    clearTimer();
    setVisible(false);
  }

  useEffect(() => {
    return () => clearTimer();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const close = () => setVisible(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [visible]);

  if (!isValidElement(children)) return children;

  const origEnter = children.props.onMouseEnter as ((e: React.MouseEvent<HTMLElement>) => void) | undefined;
  const origLeave = children.props.onMouseLeave as ((e: React.MouseEvent<HTMLElement>) => void) | undefined;
  const origClick = children.props.onClick as ((e: React.MouseEvent<HTMLElement>) => void) | undefined;
  const origFocus = children.props.onFocus as ((e: React.FocusEvent<HTMLElement>) => void) | undefined;
  const origBlur = children.props.onBlur as ((e: React.FocusEvent<HTMLElement>) => void) | undefined;

  const trigger = cloneElement(children, {
    "aria-label": (children.props["aria-label"] as string | undefined) || label,
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      show(e.currentTarget);
      origEnter?.(e);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      hide();
      origLeave?.(e);
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      hide();
      origClick?.(e);
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      show(e.currentTarget);
      origFocus?.(e);
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      hide();
      origBlur?.(e);
    },
  });

  return (
    <>
      {trigger}
      {visible &&
        coords &&
        createPortal(
          <div
            role="tooltip"
            style={{
              left: coords.x,
              top: coords.y,
              transform:
                coords.placement === "top"
                  ? "translate(-50%, -100%)"
                  : "translate(-50%, 0)",
            }}
            className="fixed z-[95] pointer-events-none max-w-[260px] px-2.5 py-1.5 rounded-lg bg-gray-900 dark:bg-gray-800 text-white border border-gray-700/80 shadow-xl text-xs leading-snug"
          >
            <div className="font-medium whitespace-nowrap">{label}</div>
            {hint && (
              <div className="text-[11px] text-gray-300 mt-0.5 leading-normal">
                {hint}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
