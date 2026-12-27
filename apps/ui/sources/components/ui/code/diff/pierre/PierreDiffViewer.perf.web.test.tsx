// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installCodeDiffCommonModuleMocks } from '../codeDiffTestHelpers';
import { storage } from '@/sync/domains/state/storageStore';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const diffWordsWithSpaceSpy = vi.hoisted(() => vi.fn());
const registerPierreFindHighlightsSpy = vi.hoisted(() => vi.fn((..._args: unknown[]) => vi.fn()));
const bindPierreIntelligenceDisposeSpy = vi.hoisted(() => vi.fn());
const bindPierreIntelligenceSpy = vi.hoisted(() => vi.fn((..._args: unknown[]) => ({
    onClick: () => false,
    dispose: bindPierreIntelligenceDisposeSpy,
})));
const localizePierreSeparatorTextSpy = vi.hoisted(() => vi.fn());

let latestFileDiffProps: any = null;

vi.mock('diff', async (importOriginal) => {
    const actual = await importOriginal<typeof import('diff')>();
    return {
        ...actual,
        diffWordsWithSpace: (...args: Parameters<typeof actual.diffWordsWithSpace>) => {
            diffWordsWithSpaceSpy(...args);
            return actual.diffWordsWithSpace(...args);
        },
    };
});

vi.mock('./pierreFindHighlights.web', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./pierreFindHighlights.web')>();
    return {
        ...actual,
        registerPierreFindHighlights: (...args: Parameters<typeof actual.registerPierreFindHighlights>) => {
            registerPierreFindHighlightsSpy(...args);
            return actual.registerPierreFindHighlights(...args);
        },
    };
});

vi.mock('./pierreIntelligence.web', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./pierreIntelligence.web')>();
    return {
        ...actual,
        bindPierreIntelligence: (...args: Parameters<typeof actual.bindPierreIntelligence>) => {
            return bindPierreIntelligenceSpy(...args);
        },
    };
});

vi.mock('./pierreSeparatorText.web', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./pierreSeparatorText.web')>();
    return {
        ...actual,
        localizePierreSeparatorText: (...args: Parameters<typeof actual.localizePierreSeparatorText>) => {
            localizePierreSeparatorTextSpy(...args);
            return actual.localizePierreSeparatorText(...args);
        },
    };
});

vi.mock('./pierreWorkerPool.web', () => ({
    getPierreDiffWorkerPool: () => ({
        isInitialized: () => true,
        getDiffResultCache: () => ({}),
        subscribeToStatChanges: () => () => {},
    }),
    getPierreDiffWorkerPoolFailed: () => false,
    subscribePierreDiffWorkerPool: () => () => {},
}));

vi.mock('@pierre/diffs/react', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        WorkerPoolContext: { Provider: ({ children }: any) => children },
        Virtualizer: ({ children, ...props }: any) => React.createElement('Virtualizer', props, children),
        FileDiff: (props: any) => {
            latestFileDiffProps = props;
            return React.createElement('FileDiff', props);
        },
    };
});

installCodeDiffCommonModuleMocks();

storage.setState({
    settings: {
        ...storage.getState().settings,
        filesDiffPresentationStyle: 'unified',
    },
});

const { PierreDiffViewer } = await import('./PierreDiffViewer.web');
const { PierreScrollRootVirtualizerProvider, usePierreScrollRootVirtualizer } = await import('./PierreScrollRootVirtualizerProvider.web');

beforeEach(() => {
    diffWordsWithSpaceSpy.mockClear();
    registerPierreFindHighlightsSpy.mockClear();
    bindPierreIntelligenceSpy.mockClear();
    bindPierreIntelligenceDisposeSpy.mockClear();
    localizePierreSeparatorTextSpy.mockClear();
    latestFileDiffProps = null;
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('PierreDiffViewer (web) performance & lifecycle', () => {
    it('does not run main-thread diffWordsWithSpace for mode="text" when Pierre handles rendering', async () => {
        const oldText = Array.from({ length: 200 }, (_, i) => `const value_${i} = "old_string_${i}";`).join('\n') + '\n';
        const newText = Array.from({ length: 200 }, (_, i) => `const value_${i} = "new_string_${i}";`).join('\n') + '\n';

        const screen = await renderScreen(
            <PierreDiffViewer
                mode="text"
                filePath="src/large.ts"
                oldText={oldText}
                newText={newText}
                onPressLine={() => {}}
                virtualized={false}
            />,
        );
        try {
            // Pierre computes intra-line word diffs in its worker; main-thread codeLines metadata must not run diffWordsWithSpace.
            expect(diffWordsWithSpaceSpy).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
        }
    });

    it('skips querySelectorAll DOM scans in paintReviewedLines when neither reviewedLineIds nor agentPresence is active, and decouples comment/review toggles from find/intelligence teardown', async () => {
        const unifiedDiff = [
            'diff --git a/src/sample.ts b/src/sample.ts',
            '--- a/src/sample.ts',
            '+++ b/src/sample.ts',
            '@@ -1,3 +1,3 @@',
            ' const a = 1;',
            '-const b = 2;',
            '+const b = 3;',
            ' const c = 4;',
        ].join('\n');

        const intelligence = {
            onPointerToken: vi.fn(),
            onActivateToken: vi.fn(() => true),
        };
        const findRanges = new Map<string, readonly Readonly<{ start: number; end: number; current: boolean }>[]>();
        const onPressLine = vi.fn();

        const screen = await renderScreen(
            <PierreDiffViewer
                mode="unified"
                filePath="src/sample.ts"
                unifiedDiff={unifiedDiff}
                onPressLine={onPressLine}
                intelligence={intelligence}
                findRangesByLineId={findRanges}
                virtualized={false}
            />,
        );
        try {
            const fakeHost = document.createElement('div');
            const querySpy = vi.spyOn(fakeHost, 'querySelectorAll');

            await act(async () => {
                latestFileDiffProps.options.onPostRender(fakeHost, { revealLine: () => false });
            });

            // Without reviewedLineIds or agentPresence, paintReviewedLines must not query the diff DOM.
            const reviewedDomQueries = querySpy.mock.calls.filter(([selector]) => selector.includes('[data-line], [data-column-number]'));
            expect(reviewedDomQueries).toHaveLength(0);

            expect(bindPierreIntelligenceSpy).toHaveBeenCalledTimes(1);
            expect(registerPierreFindHighlightsSpy).toHaveBeenCalledTimes(1);
            expect(localizePierreSeparatorTextSpy).toHaveBeenCalledTimes(1);

            bindPierreIntelligenceSpy.mockClear();
            bindPierreIntelligenceDisposeSpy.mockClear();
            registerPierreFindHighlightsSpy.mockClear();
            localizePierreSeparatorTextSpy.mockClear();

            // Toggling reviewedLineIds or opening an inline comment (renderAfterLine) must NOT tear down & rebind intelligence or find highlights.
            await screen.update(
                <PierreDiffViewer
                    mode="unified"
                    filePath="src/sample.ts"
                    unifiedDiff={unifiedDiff}
                    onPressLine={onPressLine}
                    intelligence={intelligence}
                    findRangesByLineId={findRanges}
                    reviewedLineIds={new Set(['a:6'])}
                    renderAfterLine={(line) => (line.id === 'a:6' ? React.createElement('div', null, 'comment') : null)}
                    virtualized={false}
                />,
            );

            expect(bindPierreIntelligenceDisposeSpy).toHaveBeenCalledTimes(0);
            expect(bindPierreIntelligenceSpy).toHaveBeenCalledTimes(0);
            expect(registerPierreFindHighlightsSpy).toHaveBeenCalledTimes(0);
            expect(localizePierreSeparatorTextSpy).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
        }
    });

    it('cancels pending scroll-root probe RAF when PierreScrollRootVirtualizerProvider unmounts', async () => {
        const scheduledIds: number[] = [];
        const cancelledIds: number[] = [];
        vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
        vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
        vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => {
            const id = scheduledIds.length + 1;
            scheduledIds.push(id);
            return id;
        });
        vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
            if (id != null) cancelledIds.push(id);
        });

        const fakeVirtualizer = {
            setup: vi.fn(),
            cleanUp: vi.fn(),
            connect: vi.fn(),
            disconnect: vi.fn(),
        } as any;

        function DemandChild() {
            usePierreScrollRootVirtualizer(() => fakeVirtualizer);
            return null;
        }

        const screen = await renderScreen(
            <PierreScrollRootVirtualizerProvider getScrollRoot={() => null}>
                <DemandChild />
            </PierreScrollRootVirtualizerProvider>,
        );

        try {
            expect(scheduledIds.length).toBeGreaterThan(0);

            await screen.unmount();
            expect(cancelledIds).toContain(scheduledIds.at(-1));
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
