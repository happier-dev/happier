/**
 * Browser runtime bridge for ported R10/R11 vanilla canvas & motion engines.
 *
 * Bridges `isDark()`, `reduced()`, and `onTheme(cb)` directly to `apps/website`'s
 * canonical theme state (`<html class="dark|light" data-theme="dark|light">`),
 * with zero SSR crashes when imported in Node.
 */

export function isDark(): boolean {
    if (typeof document === 'undefined') return true;
    const root = document.documentElement;
    if (root.dataset.theme === 'light' || root.classList.contains('light')) return false;
    if (root.dataset.theme === 'dark' || root.classList.contains('dark')) return true;
    return true;
}

export function theme(): 'dark' | 'light' {
    return isDark() ? 'dark' : 'light';
}

export function reduced(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Calls back with the new theme name on every change; engines pass it straight into their `{ theme }` options. */
export function onTheme(callback: (next: 'dark' | 'light') => void): () => void {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
        return () => {};
    }
    const root = document.documentElement;
    let last = theme();
    const observer = new MutationObserver(() => {
        const next = theme();
        if (next !== last) {
            last = next;
            callback(next);
        }
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
}
