import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { AccountErasureReviewV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const listCaptures = vi.hoisted(() => ({
    keyExtractors: [] as unknown[],
    renderItems: [] as unknown[],
    headers: [] as unknown[],
    footers: [] as unknown[],
    styles: [] as unknown[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'ios',
            select: (options: any) => options?.ios ?? options?.native ?? options?.default,
        },
    });
});

vi.mock('react-native-gesture-handler', () => ({
    ScrollView: React.forwardRef((props: any, ref: any) => {
        React.useEffect(() => {
            if (typeof ref === 'function') ref({ tag: 'scroll-node' });
            else if (ref && 'current' in ref) ref.current = { tag: 'scroll-node' };
            return () => {
                if (typeof ref === 'function') ref(null);
            };
        }, [ref]);
        return React.createElement('GestureScrollView', props, props.children);
    }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/components/ui/lists/virtualized', () => ({
    VirtualizedList: (props: any) => {
        listCaptures.keyExtractors.push(props.keyExtractor);
        listCaptures.renderItems.push(props.renderItem);
        listCaptures.headers.push(props.ListHeaderComponent);
        listCaptures.footers.push(props.ListFooterComponent);
        listCaptures.styles.push(props.style);
        return React.createElement('VirtualizedListMock', { testID: props.testID });
    },
}));

vi.mock('@/components/ui/lists/virtualized/VirtualizedList', () => ({
    VirtualizedList: (props: any) => {
        listCaptures.keyExtractors.push(props.keyExtractor);
        listCaptures.renderItems.push(props.renderItem);
        listCaptures.headers.push(props.ListHeaderComponent);
        listCaptures.footers.push(props.ListFooterComponent);
        listCaptures.styles.push(props.style);
        return React.createElement('VirtualizedListMock', { testID: props.testID });
    },
}));

import { RecentCaptureGridView } from '@/components/screenCapture/recent/RecentCaptureGrid';
import { SelectionBarVerbStrip } from '@/components/ui/selection/SelectionBarVerbStrip';
import { ApprovalReviewFacts } from '@/components/approvals/ApprovalReviewFacts';

describe('W79 Mobile P15 — VirtualizedList prop stability, SelectionBarVerbStrip & Approvals Zod memoization', () => {
    afterEach(() => {
        listCaptures.keyExtractors.length = 0;
        listCaptures.renderItems.length = 0;
        listCaptures.headers.length = 0;
        listCaptures.footers.length = 0;
        listCaptures.styles.length = 0;
        vi.restoreAllMocks();
    });

    it('RecentCaptureGridView keeps VirtualizedList keyExtractor and style identity stable across rerenders', async () => {
        const entries = [
            { path: '/tmp/a.png', name: 'a.png', modifiedAtMs: 1000, sizeBytes: 100, thumbnailUri: 'file:///a.png' },
            { path: '/tmp/b.png', name: 'b.png', modifiedAtMs: 2000, sizeBytes: 200, thumbnailUri: 'file:///b.png' },
        ];
        const folders = [{ path: '/tmp', label: 'Desktop' }];
        const onChoose = vi.fn();
        const readThumbnail = vi.fn(async () => null);

        const screen = await renderScreen(
            <RecentCaptureGridView
                entries={entries as any}
                folders={folders as any}
                maxHeight={320}
                readThumbnail={readThumbnail as any}
                onChoose={onChoose}
            />,
        );
        for (let i = 0; i < 3; i += 1) {
            await screen.update(
                <RecentCaptureGridView
                    entries={entries as any}
                    folders={folders as any}
                    maxHeight={320}
                    readThumbnail={readThumbnail as any}
                    onChoose={onChoose}
                />,
            );
        }

        expect(listCaptures.keyExtractors.length).toBe(4);
        expect(new Set(listCaptures.keyExtractors).size).toBe(1);
        expect(new Set(listCaptures.styles).size).toBe(1);
    });

    it('SelectionBarVerbStrip does not allocate throwaway Maps or recreate ref/scroll/layout callbacks on rerender', async () => {
        const scrollerRef = { current: null as any };
        let nullDetachCount = 0;
        const wrappedRef = new Proxy(scrollerRef, {
            set(target, prop, value) {
                if (prop === 'current' && value === null) nullDetachCount += 1;
                (target as any)[prop] = value;
                return true;
            },
        });
        const onScroll = vi.fn();
        const onLayout = vi.fn();
        const children = [
            React.createElement('VerbBtn', { key: 'archive' }),
            React.createElement('VerbBtn', { key: 'delete' }),
        ];

        const screen = await renderScreen(
            <SelectionBarVerbStrip scrollerRef={wrappedRef} scrolling={false} onScroll={onScroll} onLayout={onLayout}>
                {children}
            </SelectionBarVerbStrip>,
        );

        const scrollHandlers = new Set<unknown>();
        scrollHandlers.add(screen.findByType('GestureScrollView').props.onScroll);
        const firstVerbOnLayout = screen.findAllByType('VerbBtn')[0].props.onLayout;

        const noopScreen = await renderScreen(React.createElement('Noop'));
        const OrigMap = globalThis.Map;
        let mapAllocs = 0;
        const TrackedMap = function (this: any, ...args: any[]) {
            mapAllocs += 1;
            return new OrigMap(...args);
        } as unknown as MapConstructor;
        (TrackedMap as any).prototype = OrigMap.prototype;
        globalThis.Map = TrackedMap;

        let baselineAllocs = 0;
        try {
            for (let i = 0; i < 4; i += 1) {
                await noopScreen.update(React.createElement('Noop', { key: 'same', tick: i }));
            }
            baselineAllocs = mapAllocs;
            mapAllocs = 0;
            for (let i = 0; i < 4; i += 1) {
                await screen.update(
                    <SelectionBarVerbStrip scrollerRef={wrappedRef} scrolling={false} onScroll={onScroll} onLayout={onLayout}>
                        {children}
                    </SelectionBarVerbStrip>,
                );
                scrollHandlers.add(screen.findByType('GestureScrollView').props.onScroll);
            }
        } finally {
            globalThis.Map = OrigMap;
        }

        expect(mapAllocs - baselineAllocs).toBe(0);
        expect(nullDetachCount).toBe(0);
        expect(scrollHandlers.size).toBe(1);
        expect(screen.findAllByType('VerbBtn')[0].props.onLayout).toBe(firstVerbOnLayout);
    });

    it('ApprovalReviewFacts memoizes AccountErasureReviewV1Schema safeParse across rerenders', async () => {
        const safeParseSpy = vi.spyOn(AccountErasureReviewV1Schema, 'safeParse');

        const actionArgs = {};
        const preview = {
            accountErasure: {
                v: 1,
                storeCancellations: [],
            },
        };

        const screen = await renderScreen(
            <ApprovalReviewFacts
                actionId={ACCOUNT_DELETE_ACTION_ID_V1}
                actionArgs={actionArgs}
                preview={preview}
                serverId="srv-1"
                testID="approval-facts"
            />,
        );
        const afterMount = safeParseSpy.mock.calls.length;
        expect(afterMount).toBeGreaterThanOrEqual(1);

        for (let i = 0; i < 4; i += 1) {
            await screen.update(
                <ApprovalReviewFacts
                    actionId={ACCOUNT_DELETE_ACTION_ID_V1}
                    actionArgs={actionArgs}
                    preview={preview}
                    serverId="srv-1"
                    testID="approval-facts"
                />,
            );
        }
        expect(safeParseSpy.mock.calls.length).toBe(afterMount);
    });
});
