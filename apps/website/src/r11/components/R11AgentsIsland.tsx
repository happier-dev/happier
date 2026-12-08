import { useEffect } from 'react';
import { useTheme } from '../../islands/themeStore';

/**
 * Lightweight client island for /agents and /agents/<slug>:
 * paints dotted brand marks, dot icons, warm dot-art plates, icon morphs,
 * copyable CLI buttons, and the /agents directory filter pills.
 */
export function R11AgentsIsland() {
    const { theme } = useTheme();

    useEffect(() => {
        const root = document.querySelector<HTMLElement>('[data-r11-agents]');
        if (!root) return;

        // Wire filter pills on /agents directory
        const pills = [...root.querySelectorAll<HTMLButtonElement>('[data-agent-filter]')];
        const cards = [...root.querySelectorAll<HTMLElement>('[data-agent-card]')];
        const onFilter = (btn: HTMLButtonElement) => {
            const key = btn.dataset.agentFilter || 'all';
            pills.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
            cards.forEach((c) => {
                const tags = (c.dataset.agentTags || '').split(' ');
                c.hidden = key !== 'all' && !tags.includes(key);
            });
        };
        pills.forEach((btn) => btn.addEventListener('click', () => onFilter(btn)));

        // Wire copy buttons
        root.querySelectorAll<HTMLButtonElement>('button[data-copy]').forEach((btn) => {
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
                });
            });
        });

        // A use case's #journey: the shared walkthrough (editorialRenderer walkHTML), armed by the step rail's owner.
        const cleanups: Array<() => void> = [];
        if (root.querySelector('[data-walk]')) {
            void import('../engines/step-rail.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-walk]').forEach((el) => cleanups.push(m.armWalk(el)));
            });
        }

        // The compute map (engines/compute-topology.js) where a page embeds it, e.g. /enterprise#compute
        if (root.querySelector('[data-ctp]')) {
            void import('../engines/compute-topology.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-ctp]').forEach((el) => m.mountComputeTopology(el));
            });
        }

        // Tab rails (editorialRenderer tabsBlockHTML), e.g. /enterprise#workspace: the feature pages' own owner arms them.
        if (root.querySelector('[data-tabs]')) {
            void import('../editorialHydrate').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-tabs]').forEach(m.armTabs);
            });
        }

        // The Teams page's shared-session demo (data/teams.js togetherHTML) where /enterprise#together embeds it
        if (root.querySelector('[data-ttg]')) {
            void import('../data/enterprise.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-ttg]').forEach((el) => m.default.mountTogether(el.parentElement ?? el));
            });
        }

        // Paint marks, dot icons, plates, and arm icon morphs
        void Promise.all([
            import('../engines/doticon.js'),
            import('../engines/marks-r11.js'),
            import('../engines/plate-art.js'),
            import('../engines/icon-morph.js'),
        ]).then(async ([dotMod, marksMod, plateMod, morphMod]) => {
            const t = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
            root.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                const key = cv.dataset.dotIcon;
                if (!key || !dotMod.DOT_ICONS[key]) return;
                dotMod.paintDotIcon(cv, dotMod.DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme: t });
            });
            marksMod.paintMarks(root, t);
            await plateMod.castReady;
            root.querySelectorAll<HTMLElement>('.ed-plate[data-palette]').forEach((h) => plateMod.paintPlate(h));
            morphMod.armR11IconMorphs(root);
        });

        return () => {
            cleanups.forEach((fn) => fn());
        };
    }, []);

    useEffect(() => {
        const root = document.querySelector<HTMLElement>('[data-r11-agents]');
        if (!root) return;
        void Promise.all([
            import('../engines/doticon.js'),
            import('../engines/marks-r11.js'),
            import('../engines/plate-art.js'),
        ]).then(([dotMod, marksMod, plateMod]) => {
            root.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                const key = cv.dataset.dotIcon;
                if (!key || !dotMod.DOT_ICONS[key]) return;
                dotMod.paintDotIcon(cv, dotMod.DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme });
            });
            marksMod.paintMarks(root, theme);
            root.querySelectorAll<HTMLElement>('.ed-plate[data-palette]').forEach((h) => plateMod.paintPlate(h));
        });
    }, [theme]);

    return null;
}
