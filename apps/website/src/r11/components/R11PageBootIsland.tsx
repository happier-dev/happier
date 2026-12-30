import { useEffect } from 'react';
import { onTheme, theme } from '../engines/runtime';

export type R11PageBootName =
    | 'home'
    | 'features'
    | 'plans'
    | 'store'
    | 'changelog'
    | 'open'
    | 'supporters'
    | 'contributors'
    | 'badges'
    | 'enterprise'
    | 'status'
    | 'integrations'
    | 'use-cases';

const BOOT_LOADERS: Record<Exclude<R11PageBootName, 'features'>, () => Promise<unknown>> = {
    home: () => import('../pages/homeBoot.js'),
    plans: () => import('../pages/plans.js'),
    store: () => import('../pages/store.js'),
    changelog: () => import('../pages/changelog.js'),
    open: () => import('../pages/open.js'),
    supporters: () => import('../pages/supporters.js'),
    contributors: () => import('../pages/contributors.js'),
    badges: () => import('../pages/badges.js'),
    enterprise: () => import('../pages/enterprise.js'),
    status: () => import('../pages/status.js'),
    integrations: () => import('../pages/integrations.js'),
    'use-cases': () => import('../pages/use-cases.js'),
};

export function R11PageBootIsland({ page }: { page: R11PageBootName }) {
    useEffect(() => {
        if (page !== 'features') {
            void BOOT_LOADERS[page]().catch((err) => {
                console.error(`r11-page-boot(${page}) failed:`, err);
            });
            return;
        }

        const spy = document.querySelector('[data-spy]');
        if (spy) void import('../scenes/features-hub/spy.js').then((m) => m.mount(spy));

        let disposed = false;
        let stopTheme = () => {};
        void Promise.all([
            import('../engines/doticon.js'),
            import('../engines/icon-morph.js'),
        ]).then(([{ paintDotIcon, DOT_ICONS }, { armR11IconMorphs }]) => {
            if (disposed) return;
            const paint = (currentTheme: ReturnType<typeof theme>) => {
                document.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                    const key = cv.dataset.dotIcon;
                    if (!key || !DOT_ICONS[key]) return;
                    paintDotIcon(cv, DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme: currentTheme });
                });
            };
            paint(theme());
            stopTheme = onTheme(paint);
            armR11IconMorphs(document);
        }).catch((err) => {
            console.error(`r11-page-boot(${page}) failed:`, err);
        });
        return () => {
            disposed = true;
            stopTheme();
        };
    }, [page]);

    return null;
}
