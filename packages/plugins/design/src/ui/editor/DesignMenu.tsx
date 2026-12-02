import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/**
 * A trigger button and the floating menu it opens: the Design chrome's one custom popover (no native `<select>`).
 * The menu is fixed to its trigger's edge, so a clipping toolbar (the Studio band) never cuts it; `side: 'above'` opens it
 * over its trigger inside the trigger's own box, for a transformed floating bar (the canvas tool pill) where a fixed
 * menu would be placed against the bar instead of the window. Escape, a press outside and a scroll close it; focus
 * returns to the trigger on Escape.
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
  /** Below the trigger (fixed to the window), or above it inside a floating bar. */
  side?: 'below' | 'above';
  role?: 'menu' | 'dialog';
  disabled?: boolean;
  onOpen?(): void;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState<CSSProperties | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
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
          setOpen(align === 'end'
            ? { position: 'fixed', top: edge.bottom + 4, left: 'auto', right: Math.max(8, width - edge.right) }
            : { position: 'fixed', top: edge.bottom + 4, left: Math.max(8, edge.left), right: 'auto' });
        }}
      >
        {trigger}
      </button>
      {open ? (
        <div
          className={`dce-flt dce-lmenu ${menuClassName}`}
          role={role}
          aria-label={label}
          style={open}
        >
          {children(() => setOpen(null))}
        </div>
      ) : null}
    </span>
  );
}
