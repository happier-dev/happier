const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled])';

export function keepDialogFocus(dialog: HTMLElement, initialFocus: string) {
    const opener = document.activeElement;
    dialog.querySelector<HTMLElement>(initialFocus)?.focus();

    const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Tab') return;
        const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
            .filter((item) => item.tabIndex >= 0 && !item.closest('[inert], [hidden], [aria-hidden="true"]'));
        const first = items[0];
        const last = items.at(-1);
        const active = document.activeElement;
        const outside = !dialog.contains(active);
        const next = event.shiftKey
            ? (outside || active === first ? last : undefined)
            : (outside || active === last ? first : undefined);
        if (!next) return;
        event.preventDefault();
        next.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
        document.removeEventListener('keydown', onKey);
        const active = document.activeElement;
        if (opener instanceof HTMLElement && (active === document.body || dialog.contains(active))) {
            opener.focus();
        }
    };
}
