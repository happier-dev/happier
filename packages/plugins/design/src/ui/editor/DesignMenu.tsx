import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { DesignIcon, type DesignIconName } from './designIcons.js';
import { say } from '../designText.js';

/** The gap a fixed menu keeps from its trigger, the inspector rail and the window edge. */
const GAP = 8;

/**
 * A trigger button and the floating menu it opens: the Design chrome's one custom popover (no native `<select>`).
 * The menu is fixed to its trigger's edge, so a clipping toolbar (the Studio band) never cuts it; `side: 'above'` opens it
 * over its trigger inside the trigger's own box, for a transformed floating bar (the canvas tool pill) where a fixed
 * menu would be placed against the bar instead of the window. `side: 'beside'` opens an inspector editor to the left of
 * the rail, level with its row, so the rows it edits stay visible; with no room there (a phone) it opens below. A fixed
 * menu that would run off the bottom of the window opens above its trigger, or slides up when it is beside something.
 * `side: 'right'` opens it to the right of its own trigger when there is room, so a large trigger (a part of a design)
 * stays visible. Escape, a press outside and a scroll close it; focus returns to the trigger on Escape. Up and Down move
 * between a menu's rows.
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
  openOnMount = false,
  canStayOpen = true,
  onOpen,
  onClose,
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
  /** Below the trigger (fixed to the window), above it inside a floating bar, beside the inspector rail, or at its right. */
  side?: 'below' | 'above' | 'beside' | 'right';
  role?: 'menu' | 'dialog';
  disabled?: boolean;
  /** The press that mounted the trigger was already the press on it, so the menu opens with its first row focused. */
  openOnMount?: boolean;
  /** A surrounding panel can dismiss the menu while its trigger stays available. */
  canStayOpen?: boolean;
  onOpen?(): void;
  onClose?(): void;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState<CSSProperties | null>(null);
  if (!canStayOpen && open) setOpen(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(null);
    onClose?.();
  };
  // The open fixed menu's planned top, its trigger's top and whether it sits beside the trigger or the rail.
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
      if (role === 'menu' && height > bottom - GAP) {
        next.maxHeight = bottom - GAP;
        next.overflowY = 'auto';
      }
    }
    // A menu wider than the room beside its trigger (a narrow Board widget) slides back inside the window.
    const left = typeof open.left === 'number' ? open.left : typeof open.right === 'number' ? root.clientWidth - open.right - width : GAP;
    if (left < GAP) Object.assign(next, { left: GAP, right: 'auto' });
    else if (left + width > root.clientWidth - GAP) Object.assign(next, { left: 'auto', right: GAP });
    if (Object.keys(next).length) setOpen((style) => (style ? { ...style, ...next } : style));
  }, [open, role]);
  /** Escape closes the menu alone: pressed inside it, nothing around the menu (a sheet, a panel) sees the key. */
  const escape = (event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>) => {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    button.current?.focus();
    close();
  };
  useEffect(() => {
    if (!open) return;
    const document = anchor.current?.ownerDocument;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        anchor.current?.contains(event.target)
      )
        return;
      close();
    };
    const keydown = (event: KeyboardEvent) => {
      const step = role === 'menu' && event.key === 'ArrowDown' ? 1 : role === 'menu' && event.key === 'ArrowUp' ? -1 : 0;
      if (step && menu.current && !(event.target instanceof HTMLInputElement)) {
        const rows = [...menu.current.querySelectorAll<HTMLElement>('button:not(:disabled)')];
        const at = rows.findIndex((row) => row === event.target);
        event.preventDefault();
        rows[(at < 0 && step < 0 ? rows.length - 1 : at + step + rows.length) % rows.length]?.focus();
        return;
      }
      escape(event);
    };
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return;
      close();
    };
    document?.addEventListener('pointerdown', dismiss, true);
    document?.addEventListener('keydown', keydown);
    document?.addEventListener('scroll', scrolled, true);
    return () => {
      document?.removeEventListener('pointerdown', dismiss, true);
      document?.removeEventListener('keydown', keydown);
      document?.removeEventListener('scroll', scrolled, true);
    };
  }, [open]);
  const show = () => {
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
    if (side === 'right' && width - edge.right >= 300 + 2 * GAP) {
      placed.current = { top: edge.top, trigger: edge.top, beside: true };
      setOpen({ position: 'fixed', top: edge.top, left: edge.right + GAP, right: 'auto' });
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
  };
  useLayoutEffect(() => {
    if (openOnMount) show();
  }, []);
  const opened = open !== null;
  useEffect(() => {
    if (opened && openOnMount) menu.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [opened]);
  return (
    <span className="dce-crumbw" ref={anchor} onKeyDown={escape}>
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-label={triggerLabel ?? label}
        aria-haspopup={role}
        aria-expanded={open !== null}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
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
          {children(() => { button.current?.focus(); close(); })}
        </div>
      ) : null}
    </span>
  );
}

/** The head of an editor that floats beside the rail: what it edits, and the way out. */
export function DesignMenuHead({ title, onClose }: { title: string; onClose(): void }) {
  return (
    <div className="dce-menuhead">
      <b>{title}</b>
      <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={onClose}><DesignIcon name="x" size={14} /></button>
    </div>
  );
}

export type DesignOverflowItem = Readonly<{ icon: DesignIconName; text: string; detail?: string; onPress: () => void; className?: string }>;

/** The "…" overflow of a card or a Details foot: one row per rare action, a second line when it needs one. */
export function DesignOverflowMenu({ items }: { items: readonly (DesignOverflowItem | null)[] }) {
  const shown = items.filter((item) => item !== null);
  if (!shown.length) return null;
  return (
    <DesignMenu label={say('plugins.design.ui.more', 'More')} align="end" triggerClassName="dce-ib" trigger={<DesignIcon name="more" />}>
      {(close) => shown.map((item) => (
        <button key={item.text} type="button" role="menuitem" className={`dce-mi2${item.className ? ` ${item.className}` : ''}`}
          onClick={() => { close(); item.onPress(); }}>
          <DesignIcon name={item.icon} size={14} />
          {item.detail ? <span className="t dce-mit"><b>{item.text}</b><em>{item.detail}</em></span> : <span className="t">{item.text}</span>}
        </button>
      ))}
    </DesignMenu>
  );
}
