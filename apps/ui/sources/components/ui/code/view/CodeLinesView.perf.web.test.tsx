// @vitest-environment jsdom
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { codeViewListRef, installCodeViewCommonModuleMocks } from './codeViewTestHelpers';
import { buildCodeLinesFromFile } from '../model/buildCodeLinesFromFile';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const rowRefAttachments = new Map<string, number>();

installCodeViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: React.forwardRef(({ children, nativeID, ...props }: any, ref: any) => {
                // Simulate React DOM ref attach/detach behavior so ref callback churn is observable.
                React.useLayoutEffect(() => {
                    if (typeof ref === 'function' && typeof nativeID === 'string') {
                        rowRefAttachments.set(nativeID, (rowRefAttachments.get(nativeID) ?? 0) + 1);
                        ref({ nativeID });
                        return () => {
                            ref(null);
                        };
                    }
                    return undefined;
                }, [ref, nativeID]);
                return React.createElement('View', { nativeID, ...props }, children);
            }),
            Platform: {
                OS: 'web',
                select: (options: any) => options?.web ?? options?.default ?? options?.ios ?? options?.android,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                dark: false,
                colors: {
                    surface: { base: '#fff', inset: '#fff' },
                    text: { primary: '#111', secondary: '#666' },
                    syntax: {
                        default: '#111',
                        keyword: '#123456',
                        string: '#0a3069',
                        comment: '#666',
                        number: '#0550ae',
                        function: '#8250df',
                    },
                },
            },
        });
    },
});

vi.mock('shiki/core', () => ({
    createBundledHighlighter: () => async () => ({
        loadLanguage: async () => {},
        codeToTokens: (code: string) => ({
            fg: '#000',
            tokens: code.split('\n').map((text) => [{ content: text, color: '#f00' }]),
        }),
    }),
}));
vi.mock('@/components/ui/code/highlighting/shiki/generatedShikiGrammarAssets', () => ({ SHIKI_LANGUAGE_ASSETS: {} }));

const { CodeLinesView } = await import('./CodeLinesView.web');

beforeEach(() => {
    Object.values(codeViewListRef).forEach((mock) => mock.mockReset());
    rowRefAttachments.clear();
});

describe('CodeLinesView (web) render & ref stability', () => {
    it('keeps VirtualizedList renderItem, keyExtractor, and onScroll referentially stable across unrelated parent re-renders', async () => {
        const lines = buildCodeLinesFromFile({
            text: Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join('\n'),
        });
        const onScroll = vi.fn();

        const screen = await renderScreen(
            <CodeLinesView lines={lines} virtualized onScroll={onScroll} />,
        );
        try {
            const firstList = screen.tree.root.findByType('LegendList');
            const firstRenderItem = firstList.props.renderItem;
            const firstKeyExtractor = firstList.props.keyExtractor;
            const firstOnScroll = firstList.props.onScroll;

            // Unrelated parent re-render with identical props.
            await screen.update(
                <CodeLinesView lines={lines} virtualized onScroll={onScroll} />,
            );

            const secondList = screen.tree.root.findByType('LegendList');
            expect(secondList.props.renderItem).toBe(firstRenderItem);
            expect(secondList.props.keyExtractor).toBe(firstKeyExtractor);
            expect(secondList.props.onScroll).toBe(firstOnScroll);
        } finally {
            await screen.unmount();
        }
    });

    it('does not detach and re-attach row refs across 200 unchanged rows when selecting a single line', async () => {
        const lines = buildCodeLinesFromFile({
            text: Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join('\n'),
        });

        const screen = await renderScreen(
            <CodeLinesView lines={lines} virtualized={false} selectedLineIds={new Set()} />,
        );
        try {
            expect(rowRefAttachments.size).toBe(200);
            rowRefAttachments.clear();

            // Select only line 0: all 199 other rows must NOT detach & re-attach their DOM refs.
            await screen.update(
                <CodeLinesView lines={lines} virtualized={false} selectedLineIds={new Set([lines[0]!.id])} />,
            );

            expect(rowRefAttachments.size).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
