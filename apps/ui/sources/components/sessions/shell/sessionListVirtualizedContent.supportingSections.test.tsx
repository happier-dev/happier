import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE } from './sessionListVirtualizedNodes';
import type { VirtualizedListRenderItemInfo } from '@/components/ui/lists/virtualized/virtualizedListTypes';

// Genuine third-party render boundary; none of these list tests renders Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

const probe = vi.hoisted(() => ({ cellCommits: 0 }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

// Legend's getRenderedItem caches on item key, index, item data and extraData.
// Count the retained shell content inside the backend's focus-pinning div.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const ReactModule = await import('react');
    type LegendProps = Readonly<{
        data: readonly unknown[];
        extraData: unknown;
        keyExtractor: (item: unknown, index: number) => string;
        renderItem: (info: VirtualizedListRenderItemInfo<unknown>) => React.ReactNode;
    }>;
    function Cell({ item, index, itemKey, extraData, renderItem }: Readonly<{
        item: unknown; index: number; itemKey: string; extraData: unknown; renderItem: LegendProps['renderItem'];
    }>) {
        return ReactModule.useMemo(() => {
            const wrapper = renderItem({ item, index });
            if (!ReactModule.isValidElement<{ children: React.ReactNode }>(wrapper) || wrapper.type !== 'div') {
                throw new Error('Expected the web LegendList backend focus wrapper');
            }
            return ReactModule.cloneElement(wrapper, {}, ReactModule.createElement(
                ReactModule.Profiler,
                { id: 'cell', onRender: () => { probe.cellCommits += 1; } },
                wrapper.props.children,
            ));
        }, [itemKey, index, item, extraData]);
    }
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        LegendList: ReactModule.forwardRef<unknown, LegendProps>((props) => ReactModule.createElement(
            ReactModule.Fragment, null,
            props.data.map((item, index) => {
                const itemKey = props.keyExtractor(item, index);
                return ReactModule.createElement(Cell, { key: itemKey, itemKey, item, index,
                    extraData: props.extraData, renderItem: props.renderItem });
            }),
        )),
    };
});

// Keep the large shell import outside the test's time budget.
const { SessionListVirtualizedContent } = await import('./sessionListVirtualizedContent');
const nodes = [SESSION_LIST_SUPPORTING_SECTIONS_NODE];
const renderItem = () => null;

describe('SessionListVirtualizedContent supporting-sections cell', () => {
    afterEach(() => {
        standardCleanup();
        probe.cellCommits = 0;
    });

    it('does not redraw the retained supporting cell when only unrelated list callbacks change identity', async () => {
        // A fresh scroll handler re-renders the list without changing the supporting cell's inputs.
        const build = () => (
            <SessionListVirtualizedContent
                nodes={nodes}
                rowHeight={48}
                safeAreaBottom={0}
                showReminders={false}
                showDrafts={false}
                renderItem={renderItem}
                rowExtraData={null}
                onStopScrollEventPropagationOnWeb={() => {}}
            />
        );
        const screen = await renderScreen(build());
        const afterMount = probe.cellCommits;
        expect(afterMount).toBe(1);
        await screen.update(build());
        await screen.update(build());
        expect(probe.cellCommits).toBe(afterMount);
        await screen.unmount();
    });
});
