import { useEffect } from 'react';
import { useTheme } from '../../islands/themeStore';

export type R11PageBootName =
    | 'home'
    | 'why'
    | 'features'
    | 'plans'
    | 'store'
    | 'changelog'
    | 'open'
    | 'supporters'
    | 'contributors'
    | 'badges'
    | 'enterprise';

const BOOT_LOADERS: Record<R11PageBootName, () => Promise<unknown>> = {
    home: async () => {
        await import('../pages/headline.js');
        await import('../pages/home.js');
        await import('../engines/thread.js');
    },
    why: () => import('../pages/why.js'),
    features: async () => {
        const [{ paintDotIcon, DOT_ICONS }, { armR11IconMorphs }] = await Promise.all([
            import('../engines/doticon.js'),
            import('../engines/icon-morph.js'),
        ]);
        const t = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
        document.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
            const key = cv.dataset.dotIcon;
            if (!key || !DOT_ICONS[key]) return;
            paintDotIcon(cv, DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme: t });
        });
        armR11IconMorphs(document);
    },
    plans: () => import('../pages/plans.js'),
    store: () => import('../pages/store.js'),
    changelog: () => import('../pages/changelog.js'),
    open: () => import('../pages/open.js'),
    supporters: () => import('../pages/supporters.js'),
    contributors: () => import('../pages/contributors.js'),
    badges: () => import('../pages/badges.js'),
    enterprise: () => import('../pages/enterprise.js'),
};

export function R11PageBootIsland({ page }: { page: R11PageBootName }) {
    const { theme } = useTheme();

    useEffect(() => {
        const load = BOOT_LOADERS[page];
        if (!load) return;
        void load().catch((err) => {
            console.error(`r11-page-boot(${page}) failed:`, err);
        });
    }, [page]);

    useEffect(() => {
        if (page !== 'features') return;
        void import('../engines/doticon.js').then(({ paintDotIcon, DOT_ICONS }) => {
            document.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                const key = cv.dataset.dotIcon;
                if (!key || !DOT_ICONS[key]) return;
                paintDotIcon(cv, DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme });
            });
        });
    }, [page, theme]);

    return null;
}
