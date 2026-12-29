import { useEffect } from 'react';
import { onTheme, theme } from '../engines/runtime';
import { armCopy } from '../engines/lab-shim.js';

const SCENES: Record<string, () => Promise<{ mount: (host: Element) => unknown }>> = {
    line: () => import('../scenes/agent-class/line.js'),
    bag: () => import('../scenes/agent-class/bag.js'),
    forward: () => import('../scenes/agent-class/forward.js'),
    pocket: () => import('../scenes/agent-class/pocket.js'),
    'vs-gate': () => import('../scenes/vs/gate.js'),
    'vs-corridor': () => import('../scenes/vs/corridor.js'),
    'vs-landline': () => import('../scenes/vs/landline.js'),
    'vs-jacket': () => import('../scenes/vs/jacket.js'),
    'download-puddles': () => import('../scenes/download/puddles.js'),
};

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

        // The live scenes of /agents and its guides (scenes/agent-class) of the comparison pages (scenes/vs) and of /download; everything they show is already in the page.
        root.querySelectorAll<HTMLElement>('[data-scene]').forEach((host) => void SCENES[host.dataset.scene!]?.().then((m) => m.mount(host)));

        // A use case's #journey: the shared walkthrough (editorialRenderer walkHTML), armed by the step rail's owner.
        const cleanups: Array<() => void> = [];
        if (root.querySelector('[data-walk]')) {
            void import('../engines/step-rail.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-walk]').forEach((el) => cleanups.push(m.armWalk(el)));
            });
        }

        // The work loop (engines/work-loop.js) in a use case's figure, e.g. /use-cases/software-factory
        if (root.querySelector('[data-wl]')) {
            void import('../engines/work-loop.js').then((m) => {
                root.querySelectorAll<HTMLElement>('[data-wl]').forEach((el) => m.mountWorkLoop(el));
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
