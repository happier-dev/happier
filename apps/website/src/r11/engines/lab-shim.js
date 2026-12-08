import { isDark, reduced, onTheme } from './runtime.ts';

export { isDark, reduced, onTheme };

// Nav and Footer are owned canonically by <R11Layout /> in apps/website.
export function mountNav() {}
export function mountFooter() {}

export function armReveals(root = document) {
    if (typeof window === 'undefined') return;
    const els = [...root.querySelectorAll('[data-reveal]')];
    if (!els.length) return;
    if (reduced() || typeof IntersectionObserver === 'undefined') {
        els.forEach((el) => el.classList.add('in'));
        return;
    }
    const io = new IntersectionObserver(
        (entries) => {
            for (const e of entries) {
                if (e.isIntersecting) {
                    e.target.classList.add('in');
                    io.unobserve(e.target);
                }
            }
        },
        { rootMargin: '0px 0px -8% 0px', threshold: 0.01 },
    );
    els.forEach((el) => io.observe(el));
}

export function armCopy(root = document) {
    if (typeof window === 'undefined') return;
    root.querySelectorAll('[data-copy]').forEach((btn) => {
        if (btn.dataset.copyWired) return;
        btn.dataset.copyWired = '1';
        btn.addEventListener('click', () => {
            const text = btn.dataset.copy || '';
            void navigator.clipboard?.writeText(text).then(() => {
                btn.toggleAttribute('data-done', true);
                const lbl = btn.querySelector('.label');
                if (lbl) lbl.textContent = 'Copied';
                window.setTimeout(() => {
                    btn.toggleAttribute('data-done', false);
                    if (lbl) lbl.textContent = 'Copy';
                }, 1800);
            }, () => {
                // The clipboard can refuse a write when permission or user activation is missing.
            });
        });
    });
}

export function scramble(el, target) {
    if (!el) return;
    el.textContent = target;
}
