import {
    cleanUpResolvedLanguages,
    cleanUpResolvedThemes,
    disposeHighlighter,
    preloadHighlighter,
    type SupportedLanguages,
} from '@pierre/diffs';
import { WorkerPoolManager } from '@pierre/diffs/worker';

import { ensureHappierPierreThemesRegistered, HAPPIER_PIERRE_THEME_IDS, type HappierPierreThemeIds } from './pierreThemeRegistry.web';
import { createPierreDiffWorker } from './pierreWorkerFactory.web';
import type { PierreDiffPresentationStyle } from './resolvePierreWorkerPoolConfig';
import { resolvePierreWorkerPoolConfig } from './resolvePierreWorkerPoolConfig';

const PRELOAD_LANGS: SupportedLanguages[] = [
    'typescript',
    'javascript',
    'tsx',
    'jsx',
    'json',
    'markdown',
];

const poolByStyle: Record<PierreDiffPresentationStyle, WorkerPoolManager | null | undefined> = {
    unified: undefined,
    split: undefined,
};

const poolThemeKeyByStyle: Record<PierreDiffPresentationStyle, string | undefined> = {
    unified: undefined,
    split: undefined,
};

const poolListenersByStyle: Record<PierreDiffPresentationStyle, Set<() => void>> = {
    unified: new Set(),
    split: new Set(),
};

const activeConsumersByStyle: Record<PierreDiffPresentationStyle, number> = {
    unified: 0,
    split: 0,
};

const teardownScheduledByStyle: Record<PierreDiffPresentationStyle, boolean> = {
    unified: false,
    split: false,
};

let pendingMainThreadHighlighterDisposal: Promise<void> | null = null;
let lastMainThreadThemeIds: HappierPierreThemeIds = HAPPIER_PIERRE_THEME_IDS;

function hasAnyActivePierrePoolOrConsumer(): boolean {
    return activeConsumersByStyle.unified > 0
        || activeConsumersByStyle.split > 0
        || poolByStyle.unified != null
        || poolByStyle.split != null;
}

/**
 * WorkerPoolManager initializes @pierre/diffs' main-thread shared_highlighter solely for plain-text
 * placeholder ASTs (`forcePlainText: true`) and theme CSS vars, while syntax highlighting executes
 * off-thread inside the Web Workers with `shiki-wasm`. Priming the main-thread singleton with
 * `shiki-js` prevents @pierre/diffs from instantiating Oniguruma WASM (~16.48 MB HEAPU8) on the
 * main thread while keeping `shiki-wasm` inside the idle-terminated Web Workers.
 */
function primeMainThreadPlainTextHighlighter(themeIds: HappierPierreThemeIds): void {
    lastMainThreadThemeIds = themeIds;
    void preloadHighlighter({
        themes: [themeIds.light, themeIds.dark],
        langs: ['text'],
        preferredHighlighter: 'shiki-js',
    }).catch(() => {});
}

function disposeIdleMainThreadHighlighterIfUnused(): void {
    if (hasAnyActivePierrePoolOrConsumer()) return;
    // Clear resolved theme/language caches synchronously before the async disposeHighlighter()
    // microtask so an immediate remount awaits fresh resolution instead of racing the dying instance.
    cleanUpResolvedLanguages();
    cleanUpResolvedThemes();
    const disposal = disposeHighlighter()
        .catch(() => {})
        .finally(() => {
            if (pendingMainThreadHighlighterDisposal === disposal) {
                pendingMainThreadHighlighterDisposal = null;
            }
            if (hasAnyActivePierrePoolOrConsumer()) {
                primeMainThreadPlainTextHighlighter(lastMainThreadThemeIds);
            }
        });
    pendingMainThreadHighlighterDisposal = disposal;
}

function scheduleIdleWorkerPoolTeardown(style: PierreDiffPresentationStyle): void {
    if (teardownScheduledByStyle[style]) return;
    teardownScheduledByStyle[style] = true;
    queueMicrotask(() => {
        teardownScheduledByStyle[style] = false;
        if (activeConsumersByStyle[style] > 0) return;
        const idlePool = poolByStyle[style];
        if (!idlePool) return;
        poolByStyle[style] = undefined;
        poolThemeKeyByStyle[style] = undefined;
        idlePool.terminate();
        disposeIdleMainThreadHighlighterIfUnused();
    });
}

export function retainPierreDiffWorkerPool(style: PierreDiffPresentationStyle): () => void {
    activeConsumersByStyle[style] += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeConsumersByStyle[style] = Math.max(0, activeConsumersByStyle[style] - 1);
        if (activeConsumersByStyle[style] === 0) {
            scheduleIdleWorkerPoolTeardown(style);
        }
    };
}

export function subscribePierreDiffWorkerPool(style: PierreDiffPresentationStyle, listener: () => void): () => void {
    poolListenersByStyle[style].add(listener);
    const release = retainPierreDiffWorkerPool(style);
    return () => {
        poolListenersByStyle[style].delete(listener);
        release();
    };
}

export function getPierreDiffWorkerPoolFailed(style: PierreDiffPresentationStyle): boolean {
    return poolByStyle[style] === null;
}

function failWorkerPool(style: PierreDiffPresentationStyle, error: unknown): void {
    if (getPierreDiffWorkerPoolFailed(style)) return;
    const failedPool = poolByStyle[style];
    poolByStyle[style] = null;
    poolThemeKeyByStyle[style] = undefined;
    failedPool?.terminate();
    disposeIdleMainThreadHighlighterIfUnused();
    console.debug(`[pierre] ${style} worker pool failed; using Happier renderer`, error);
    for (const listener of poolListenersByStyle[style]) listener();
}

function resolveWorkerPoolThemeIds(themeIds: HappierPierreThemeIds | undefined): HappierPierreThemeIds {
    return themeIds ?? HAPPIER_PIERRE_THEME_IDS;
}

function buildWorkerPoolThemeKey(themeIds: HappierPierreThemeIds): string {
    return `${themeIds.light}::${themeIds.dark}`;
}

export function getPierreDiffWorkerPool(params?: Readonly<{ style?: PierreDiffPresentationStyle; themeIds?: HappierPierreThemeIds }>): WorkerPoolManager | null {
    if (typeof window === 'undefined') return null;
    if (typeof requestAnimationFrame !== 'function') return null;
    const style: PierreDiffPresentationStyle = params?.style ?? 'split';
    const themeIds = resolveWorkerPoolThemeIds(params?.themeIds);
    const themeKey = buildWorkerPoolThemeKey(themeIds);
    const config = resolvePierreWorkerPoolConfig(style);
    const existingPool = poolByStyle[style];
    if (existingPool !== undefined) {
        if (existingPool && poolThemeKeyByStyle[style] !== themeKey) {
            poolThemeKeyByStyle[style] = themeKey;
            // Viewers ask for the pool while rendering, and re-theming redraws every mounted diff, whose
            // post-render callbacks set React state: apply it once that render has finished.
            queueMicrotask(() => {
                if (poolThemeKeyByStyle[style] !== themeKey || poolByStyle[style] !== existingPool) return;
                void existingPool.setRenderOptions({
                    theme: {
                        light: themeIds.light,
                        dark: themeIds.dark,
                    },
                    lineDiffType: config.defaultLineDiffType,
                }).catch(() => {
                    if (poolThemeKeyByStyle[style] === themeKey) {
                        poolThemeKeyByStyle[style] = undefined;
                    }
                });
            });
        }
        return existingPool ?? null;
    }

    ensureHappierPierreThemesRegistered();

    try {
        // Fail-closed: ensure we can construct a module worker before booting the pool.
        // WorkerPoolManager initializes asynchronously; without this preflight, failures can surface
        // as unhandled rejections in some environments.
        const probe = createPierreDiffWorker();
        probe.terminate();

        primeMainThreadPlainTextHighlighter(themeIds);

        const created = new WorkerPoolManager(
            {
                workerFactory: createPierreDiffWorker,
                // Worker errors/termination own failure. A busy renderer is not a failed worker.
                // The package patch makes zero opt out of its arbitrary initialization deadline.
                workerInitializationTimeout: 0,
                poolSize: config.poolSize,
                totalASTLRUCacheSize: config.totalASTLRUCacheSize,
                onWorkerError: (event) => {
                    event.preventDefault();
                    if (poolByStyle[style] !== created) return;
                    failWorkerPool(style, event);
                },
            },
            {
                theme: {
                    light: themeIds.light,
                    dark: themeIds.dark,
                },
                langs: PRELOAD_LANGS,
                lineDiffType: config.defaultLineDiffType,
                preferredHighlighter: 'shiki-wasm',
            },
        );

        poolByStyle[style] = created;
        poolThemeKeyByStyle[style] = themeKey;
        void created.initialize().then(() => {
            if (poolByStyle[style] !== created) return;
            for (const listener of poolListenersByStyle[style]) listener();
        }).catch((error: unknown) => {
            if (poolByStyle[style] !== created) return;
            failWorkerPool(style, error);
        });
        return created;
    } catch (error) {
        failWorkerPool(style, error);
        return null;
    }
}
