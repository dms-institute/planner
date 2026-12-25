import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Anchor = Pick<DOMRect, "left" | "bottom">;

/** A small box under a button. Sits on the body, so nothing clips it. */
export function Popover({
  at,
  label,
  onClose,
  children,
}: {
  at: Anchor;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const e = box.current!;
    const top = Math.max(8, Math.min(at.bottom + 4, window.innerHeight - e.offsetHeight - 8));
    e.style.top = `${top}px`;
    e.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - e.offsetWidth - 8))}px`;
  });
  useEffect(() => {
    box.current!.querySelector<HTMLElement>("input, button:not(:disabled)")?.focus();
    const gone = new AbortController();
    const { signal } = gone;
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!box.current?.contains(e.target as Node)) close.current();
      },
      { signal, capture: true },
    );
    window.addEventListener("resize", () => close.current(), { signal });
    return () => gone.abort();
  }, []);

  return createPortal(
    <div
      ref={box}
      className="roadmap-popover"
      role="dialog"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        const from = e.target as HTMLElement;
        if (!step || from.tagName !== "BUTTON") return;
        e.preventDefault();
        const all = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        all[(all.indexOf(from) + step + all.length) % all.length]?.focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export type MenuItem =
  | "line"
  | { heading: string }
  | {
      label: string;
      run: () => void;
      /** On or off. The menu stays open after a change. */
      checked?: boolean;
      /** The current one of several. */
      current?: boolean;
      detail?: string;
      disabled?: boolean;
      danger?: boolean;
    };

export function RoadmapMenu({
  at,
  label,
  items,
  onClose,
}: {
  at: Anchor;
  label: string;
  items: MenuItem[];
  onClose: () => void;
}) {
  return (
    <Popover at={at} label={label} onClose={onClose}>
      <div className="roadmap-menu">
        {items.map((item, i) =>
          item === "line" ? (
            <hr key={i} />
          ) : "heading" in item ? (
            <h4 key={i}>{item.heading}</h4>
          ) : (
            <button
              key={i}
              type="button"
              disabled={item.disabled}
              className={item.danger ? "danger" : undefined}
              aria-pressed={item.checked}
              aria-current={item.current || undefined}
              onClick={() => {
                if (item.checked === undefined) onClose();
                item.run();
              }}
            >
              <span className="roadmap-menu-mark" aria-hidden>
                {item.checked || item.current ? "✓" : ""}
              </span>
              <span>{item.label}</span>
              {item.detail && <small>{item.detail}</small>}
            </button>
          ),
        )}
      </div>
    </Popover>
  );
}
