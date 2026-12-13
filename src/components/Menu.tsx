import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const ITEMS = '[role="menuitem"], [role="menuitemradio"]';

/**
 * Açık bir menünün klavye ve dışarı tıklama davranışı: ilk öğeye odaklanır, oklar öğeler
 * arasında gezer, Esc ve Tab kapatır, menü dışına tıklamak kapatır. `view` değişince (ör. alt
 * menüye geçince) ilk öğeye yeniden odaklanır.
 */
export function useMenuBehavior(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  close: (viaEscape: boolean) => void,
  view?: string,
) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])];
    items()[0]?.focus();
    const onPointer = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) closeRef.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        closeRef.current(e.key === "Escape");
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const list = items();
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
      }
    };
    const onBlur = () => closeRef.current(false);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [open, root, view]);
}

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Öncesine ayırıcı çizgi konur. */
  separated?: boolean;
}

/** Sağ tık menüsü: imlecin olduğu yerde açılır, pencereden taşmaz. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // Esc ile kapanınca odak menüyü açan yere (ör. klavyeyle gezilen haritaya) döner.
  const opener = useRef(document.activeElement as HTMLElement | null);
  useMenuBehavior(root, true, (viaEscape) => {
    onClose();
    if (viaEscape) opener.current?.focus();
  });

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(x, innerWidth - width - 4)), top: Math.max(4, Math.min(y, innerHeight - height - 4)) });
  }, [x, y]);

  return (
    <div className="more-menu context-menu" role="menu" ref={root} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item) => (
        <div key={item.label} className="context-item">
          {item.separated && <div className="more-sep" role="separator" />}
          <button
            role="menuitem"
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Açık menü ya da pencere varken genel kısayollar çalışmaz. */
export function overlayOpen(): boolean {
  return !!document.querySelector('[role="menu"], [role="dialog"]');
}
