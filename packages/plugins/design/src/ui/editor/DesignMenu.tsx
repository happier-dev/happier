import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/** The gap a fixed menu keeps from its trigger, the inspector rail and the window edge. */
const GAP = 8;

/**
 * A trigger button and the floating menu it opens: the Design chrome's one custom popover (no native `<select>`).
 * The menu is fixed to its trigger's edge, so a clipping toolbar (the Studio band) never cuts it; `side: 'above'` opens it
 * over its trigger inside the trigger's own box, for a transformed floating bar (the canvas tool pill) where a fixed
 * menu would be placed against the bar instead of the window. `side: 'beside'` opens an inspector editor to the left of
 * the rail, level with its row, so the rows it edits stay visible; with no room there (a phone) it opens below. A fixed
 * menu that would run off the bottom of the window opens above its trigger, or slides up when beside the rail.
 * Escape, a press outside and a scroll close it; focus returns to the trigger on Escape.
 */
export function DesignMenu({
  label,
  triggerLabel,
  trigger,
  triggerClassName,
  menuClassName = '',
  align = 'start',
  side = 'below',
  role = 'menu',
  disabled,
  onOpen,
  children,
}: {
  label: string;
  /** The trigger's accessible name when it differs from the menu's (a value picker names its current value). */
  triggerLabel?: string;
  trigger: ReactNode;
  triggerClassName: string;
  menuClassName?: string;
  /** Which trigger edge the menu lines up with. */
  align?: 'start' | 'end';
  /** Below the trigger (fixed to the window), above it inside a floating bar, or beside the inspector rail. */
  side?: 'below' | 'above' | 'beside';
  role?: 'menu' | 'dialog';
  disabled?: boolean;
  onOpen?(): void;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState<CSSProperties | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // The open fixed menu's planned top, its trigger's top and whether it sits beside the rail.
  const placed = useRef<{ top: number; trigger: number; beside: boolean } | null>(null);
  useLayoutEffect(() => {
    const from = placed.current;
    if (!open || !from || !menu.current) return;
    placed.current = null;
    const { height, width } = menu.current.getBoundingClientRect();
    const root = menu.current.ownerDocument.documentElement;
    const bottom = root.clientHeight - GAP;
    const next: CSSProperties = {};
    if (from.top + height > bottom) {
      const above = from.trigger - 4 - height;
      next.top = !from.beside && above >= GAP ? above : Math.max(GAP, bottom - height);
    }
    // A menu wider than the room beside its trigger (a narrow Board widget) slides back inside the window.
    const left = typeof open.left === 'number' ? open.left : typeof open.right === 'number' ? root.clientWidth - open.right - width : GAP;
    if (left < GAP) Object.assign(next, { left: GAP, right: 'auto' });
    else if (left + width > root.clientWidth - GAP) Object.assign(next, { left: 'auto', right: GAP });
    if (Object.keys(next).length) setOpen((style) => (style ? { ...style, ...next } : style));
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const document = anchor.current?.ownerDocument;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        anchor.current?.contains(event.target)
      )
        return;
      setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(null);
      button.current?.focus();
    };
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return;
      setOpen(null);
    };
    document?.addEventListener('pointerdown', dismiss, true);
    document?.addEventListener('keydown', escape);
    document?.addEventListener('scroll', scrolled, true);
    return () => {
      document?.removeEventListener('pointerdown', dismiss, true);
      document?.removeEventListener('keydown', escape);
      document?.removeEventListener('scroll', scrolled, true);
    };
  }, [open]);
  return (
    <span className="dce-crumbw" ref={anchor}>
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-label={triggerLabel ?? label}
        aria-haspopup={role}
        aria-expanded={open !== null}
        disabled={disabled}
        onClick={() => {
          if (open) return setOpen(null);
          const edge = button.current!.getBoundingClientRect();
          const width = button.current!.ownerDocument.documentElement.clientWidth;
          onOpen?.();
          if (side === 'above') {
            setOpen({ position: 'absolute', top: 'auto', bottom: 'calc(100% + 10px)',
              ...(align === 'end' ? { left: 'auto', right: 0 } : { left: 0, right: 'auto' }) });
            return;
          }
          if (button.current!.closest('dialog')) {
            setOpen({ position: 'absolute', top: 'calc(100% + 4px)',
              ...(align === 'end' ? { left: 'auto', right: 0 } : { left: 0, right: 'auto' }) });
            return;
          }
          const rail = side === 'beside' ? button.current!.closest('.dce-rail')?.getBoundingClientRect() : undefined;
          // Beside needs room for a menu on the rail's left; the widest inspector editor is under 300px.
          if (rail && rail.left >= 300 + 2 * GAP) {
            placed.current = { top: edge.top, trigger: edge.top, beside: true };
            setOpen({ position: 'fixed', top: edge.top, left: 'auto', right: width - rail.left + GAP });
            return;
          }
          placed.current = { top: edge.bottom + 4, trigger: edge.top, beside: false };
          setOpen(align === 'end'
            ? { position: 'fixed', top: edge.bottom + 4, left: 'auto', right: Math.max(GAP, width - edge.right), maxWidth: width - 2 * GAP }
            : { position: 'fixed', top: edge.bottom + 4, left: Math.max(GAP, edge.left), right: 'auto', maxWidth: width - 2 * GAP });
        }}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={menu}
          className={`dce-flt dce-lmenu ${menuClassName}`}
          role={role}
          aria-label={label}
          style={open}
        >
          {children(() => { setOpen(null); button.current?.focus(); })}
        </div>
      ) : null}
    </span>
  );
}
