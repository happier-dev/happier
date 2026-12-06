import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installCodeDiffCommonModuleMocks } from './codeDiffTestHelpers';
import type { DiffFileEntry } from '@/components/ui/code/model/diff/diffViewModel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const diffViewerRendersByPath = new Map<string, number>();
let legendListProps: any = null;

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        renderItems: true,
        onCommit: (props) => {
            legendListProps = props;
        },
    }).module;
});

installCodeDiffCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 1200, height: 800 }),
            Dimensions: { get: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }) },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
}));

vi.mock('@/components/ui/code/diff/pierre/PierreScrollRootVirtualizerProvider', () => ({
    PierreScrollRootVirtualizerProvider: (props: any) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/ui/code/diff/DiffViewer', () => ({
    DiffViewer: React.memo((props: any) => {
        const path = String(props.filePath ?? '');
        diffViewerRendersByPath.set(path, (diffViewerRendersByPath.get(path) ?? 0) + 1);
        return React.createElement('DiffViewer', props);
    }),
}));

vi.mock('@/components/ui/code/diff/useInlineDiffVirtualizationThresholds', () => ({
    useInlineDiffVirtualizationThresholds: () => ({ lineThreshold: 50_000, byteThreshold: 100_000 }),
}));

const { DiffFilesListView } = await import('./DiffFilesListView');

function makeFiles(count: number): DiffFileEntry[] {
    return Array.from({ length: count }, (_, index) => ({
        key: `file-${index}`,
        filePath: `src/file-${index}.ts`,
        added: 2,
        removed: 1,
        kind: null,
        unifiedDiff: `@@ -1,1 +1,2 @@\n-old ${index}\n+new ${index}\n+extra ${index}\n`,
        oldText: null,
        newText: null,
    }));
}

beforeEach(() => {
    diffViewerRendersByPath.clear();
    legendListProps = null;
});

describe('DiffFilesListView performance', () => {
    it('does not invalidate listExtraData or re-render expanded DiffViewers when focusing/blurring a file row', async () => {
        const files = makeFiles(50);
        const expanded = new Set(['file-0', 'file-1', 'file-2']);
        const onToggleExpanded = vi.fn();

        const screen = await renderScreen(
            <DiffFilesListView
                files={files}
                expandedKeys={expanded}
                onToggleExpanded={onToggleExpanded}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList={true}
            />,
        );
        try {
            const initialExtraData = legendListProps?.extraData;
            expect(initialExtraData).toBeTruthy();
            expect(diffViewerRendersByPath.size).toBe(3);

            diffViewerRendersByPath.clear();

            // Focus row 10: listExtraData must remain referentially identical and 0 expanded DiffViewers may re-render.
            const pressables = screen.findAll(
                (node) => node.props?.accessibilityRole === 'button' && typeof node.props?.onFocus === 'function' && typeof node.props?.onBlur === 'function',
            );
            expect(pressables.length).toBeGreaterThanOrEqual(11);
            await act(async () => {
                pressables[10]!.props.onFocus();
            });

            expect(legendListProps?.extraData).toBe(initialExtraData);
            expect(diffViewerRendersByPath.size).toBe(0);

            await act(async () => {
                pressables[10]!.props.onBlur();
            });
            expect(legendListProps?.extraData).toBe(initialExtraData);
            expect(diffViewerRendersByPath.size).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('re-invokes renderInlineUnifiedDiff 0 times for already-expanded files when toggling a different file open in non-virtualized mode', async () => {
        const files = makeFiles(20);
        const onToggleExpanded = vi.fn();
        const initialExpanded = new Set(['file-0', 'file-1', 'file-2']);
        const inlineCallsByKey: string[] = [];
        const renderInlineUnifiedDiff = vi.fn(({ file }: { file: DiffFileEntry }) => {
            inlineCallsByKey.push(file.key);
            return React.createElement('InlineDiff', { key: file.key });
        });

        const screen = await renderScreen(
            <DiffFilesListView
                files={files}
                expandedKeys={initialExpanded}
                onToggleExpanded={onToggleExpanded}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList={false}
                renderInlineUnifiedDiff={renderInlineUnifiedDiff}
            />,
        );
        try {
            expect(inlineCallsByKey).toEqual(['file-0', 'file-1', 'file-2']);
            inlineCallsByKey.length = 0;

            // Expand file-10 while keeping file-0, file-1, file-2 expanded.
            const nextExpanded = new Set(['file-0', 'file-1', 'file-2', 'file-10']);
            await screen.update(
                <DiffFilesListView
                    files={files}
                    expandedKeys={nextExpanded}
                    onToggleExpanded={onToggleExpanded}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    virtualizeFileList={false}
                    renderInlineUnifiedDiff={renderInlineUnifiedDiff}
                />,
            );

            // Only the newly expanded file-10 should render its inline diff body; 0 re-renders for files 0, 1, 2.
            expect(inlineCallsByKey).toEqual(['file-10']);
        } finally {
            await screen.unmount();
        }
    });
});
