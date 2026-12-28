import { useEffect } from 'react';
import { onTheme, theme } from '../engines/runtime';
import { armCopy } from '../engines/lab-shim.js';

/**
 * Lightweight client island for /agents and /agents/<slug>:
 * paints dotted brand marks, dot icons, warm dot-art plates, icon morphs,
 * copyable CLI buttons, and the /agents directory filter pills.
 */
export function R11AgentsIsland() {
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

        armCopy(root);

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

        // The work loop (engines/work-loop.js) in a use case's figure, e.g. /use-cases/software-factory
        if (root.querySelector('[data-wl]')) {
            void import('../engines/work-loop.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-wl]').forEach((el) => m.mountWorkLoop(el));
            });
        }

        // Tab rails (editorialRenderer tabsBlockHTML), e.g. /enterprise#workspace: the feature pages' own owner arms them.
        if (root.querySelector('[data-tabs]')) {
            void import('../editorialHydrate').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-tabs]').forEach(m.armTabs);
            });
        }

        // The Teams page's shared-session demo (scenes/teams/session-demo.js) where /enterprise#together embeds it
        if (root.querySelector('[data-ttg]')) {
            void import('../data/enterprise.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-ttg]').forEach((el) => m.default.mountTogether(el.parentElement ?? el));
            });
        }

        // Icons can paint while the plate renderer loads its palettes.
        let disposed = false;
        void Promise.all([
            import('../engines/doticon.js'),
            import('../engines/marks-r11.js'),
            import('../engines/plate-art.js'),
            import('../engines/icon-morph.js'),
        ]).then(async ([dotMod, marksMod, plateMod, morphMod]) => {
            if (disposed) return;
            let paintPlates: (() => void) | undefined;
            const paint = (currentTheme: ReturnType<typeof theme>) => {
                root.querySelectorAll<HTMLCanvasElement>('canvas[data-dot-icon]').forEach((cv) => {
                    const key = cv.dataset.dotIcon;
                    if (!key || !dotMod.DOT_ICONS[key]) return;
                    dotMod.paintDotIcon(cv, dotMod.DOT_ICONS[key], { size: Number(cv.dataset.size || 24), theme: currentTheme });
                });
                marksMod.paintMarks(root, currentTheme);
                paintPlates?.();
            };
            paint(theme());
            cleanups.push(onTheme(paint));
            await plateMod.castReady;
            if (disposed) return;
            paintPlates = () => {
                root.querySelectorAll<HTMLElement>('.ed-plate[data-palette]').forEach((host) => plateMod.paintPlate(host));
            };
            paintPlates();
            morphMod.armR11IconMorphs(root);
        });

        return () => {
            disposed = true;
            cleanups.forEach((fn) => fn());
        };
    }, []);

    return null;
}
