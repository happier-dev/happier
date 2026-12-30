import * as React from 'react';
import { View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { ComposerKeyboardProvider } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { StarAskCorner } from '@/components/sessions/shell/view/StarAskCorner';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { TranscriptListShell } from './TranscriptListShell';
import { resolveTranscriptListShellEdgeSlots } from './transcriptListShellEdgeSlots';
import { resolveConversationTranscriptListShellFrame, resolveMainTranscriptListShellFrame } from './transcriptListShellCapabilities';

let capturedLegendListProps: any = null;
let assignedLegendRef: any = null;
let legendContentNode: unknown = null;
let legendScrollOffset = 0;
// The mounted list's at-end facts and their listeners (Legend's own state store is the platform boundary).
const legendEndState = { isAtEnd: true, isNearEnd: true, isWithinMaintainScrollAtEndThreshold: true };
const legendEndListeners = new Set<() => void>();

vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@legendapp/list/react-native')>()),
    LegendList: React.forwardRef((props: any, ref: any) => {
        capturedLegendListProps = props;
        const instance = {
            getState: () => ({
                contentLength: 0,
                ...legendEndState,
                scroll: legendScrollOffset,
                scrollLength: 0,
                listen: (_key: string, listener: () => void) => {
                    legendEndListeners.add(listener);
                    return () => legendEndListeners.delete(listener);
                },
            }),
            scrollToEnd: vi.fn(() => Promise.resolve()),
            scrollToIndex: vi.fn(() => Promise.resolve()),
            scrollToOffset: vi.fn(() => Promise.resolve()),
            getNativeScrollRef: () => ({ getInnerViewRef: () => legendContentNode }),
        };
        if (typeof ref === 'function') ref(instance);
        else if (ref && typeof ref === 'object') ref.current = instance;
        assignedLegendRef = instance;
        return React.createElement(
            'LegendList',
            props,
            props.ListHeaderComponent ?? null,
            props.ListFooterComponent ?? null,
        );
    }),
}));

describe('TranscriptListShell', () => {
    beforeEach(() => {
        capturedLegendListProps = null;
        assignedLegendRef = null;
        legendContentNode = null;
        legendScrollOffset = 0;
        Object.assign(legendEndState, { isAtEnd: true, isNearEnd: true, isWithinMaintainScrollAtEndThreshold: true });
        legendEndListeners.clear();
    });

    it('shares the physical transcript window and native content geometry with nested collections', async () => {
        const { useOptionalPluginUiScrollActivityTracker } = await import('@happier-dev/plugin-ui/advanced');
        type Tracker = NonNullable<ReturnType<typeof useOptionalPluginUiScrollActivityTracker>>;
        const observed: { tracker: Tracker | null } = { tracker: null };
        function NestedCollection() {
            observed.tracker = useOptionalPluginUiScrollActivityTracker();
            return null;
        }
        const screen = await renderScreen(<TranscriptListShell<{ id: string }>
            data={[{ id: 'theme-result' }]} dataKey="nested-theme-collection"
            keyExtractor={item => item.id} renderItem={() => null}
            webDomObservation={createWebDomScrollObservation()}
            frame={resolveConversationTranscriptListShellFrame({ platformOS: 'ios' })}
            header={<NestedCollection />}
        />);
        expect(observed.tracker).not.toBeNull();
        const tracker = observed.tracker!;
        let publications = 0;
        const release = tracker.subscribe(() => { publications += 1; });
        await act(async () => {});
        expect(publications).toBe(0);
        const contentNode = { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, -100, 390, 5000) };
        legendContentNode = contentNode;
        legendScrollOffset = 1200;
        await act(async () => {
            const host = screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')[0]!;
            host.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 300 } } });
            capturedLegendListProps.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 1200 }, layoutMeasurement: { width: 390, height: 300 }, contentSize: { width: 390, height: 5000 } } });
        });
        expect(tracker.getVisibleWindow?.()).toEqual({ top: 1200, bottom: 1500 });
        const afterMovement = publications;
        await act(async () => {
            capturedLegendListProps.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 1200 }, layoutMeasurement: { width: 390, height: 300 }, contentSize: { width: 390, height: 5000 } } });
        });
        expect(publications).toBe(afterMovement);
        await act(async () => {
            legendScrollOffset = 1800;
            capturedLegendListProps.onLoad({});
        });
        expect(tracker.getVisibleWindow?.()).toEqual({ top: 1800, bottom: 2100 });
        expect(await tracker.measureSpan({ measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 150, 390, 400) }))
            .toEqual({ top: 250, height: 400 });
        release();
        await screen.unmount();
    });

    it('gives a conversation frame the transcript jump-to-bottom once the reader leaves the end', async () => {
        const screen = await renderScreen(
            <TranscriptListShell<{ id: string }>
                data={[{ id: 'row-1' }]}
                dataKey="discussion-test"
                webDomObservation={createWebDomScrollObservation()}
                keyExtractor={(item: { id: string }) => item.id}
                renderItem={({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id })}
                frame={resolveConversationTranscriptListShellFrame({ platformOS: 'ios' })}
            />,
        );
        expect(screen.findByTestId('transcript-jump-to-bottom')).toBeNull();
        Object.assign(legendEndState, { isAtEnd: false, isNearEnd: false, isWithinMaintainScrollAtEndThreshold: false });
        await act(async () => { for (const listener of [...legendEndListeners]) listener(); });
        expect(screen.findByTestId('transcript-jump-to-bottom')).not.toBeNull();
        await screen.pressByTestIdAsync('transcript-jump-to-bottom');
        expect(assignedLegendRef.scrollToEnd).toHaveBeenCalled();
    });

    it('keeps the main transcript jump reachable above the measured Star card and restores it when the card closes', async () => {
        const jump = vi.fn();
        function SessionTranscript({ showStar }: Readonly<{ showStar: boolean }>) {
            const zero = useSharedValue(0);
            const listBottomInset = useSharedValue(144);
            const liftSuppressed = useSharedValue(false);
            return (
                <ComposerKeyboardProvider layout={{
                    availablePanelHeight: zero,
                    bottomInset: zero,
                    composerHeight: zero,
                    isKeyboardLiftSuppressed: liftSuppressed,
                    keyboardHeightForInset: zero,
                    keyboardHeightLive: zero,
                    keyboardProgress: zero,
                    listBottomInset,
                    setComposerMeasuredHeight: () => {},
                }}>
                    <TranscriptListShell<{ id: string }>
                        data={[{ id: 'existing-turn' }]}
                        dataKey="session-with-star"
                        webDomObservation={createWebDomScrollObservation()}
                        keyExtractor={item => item.id}
                        renderItem={() => null}
                        frame={resolveMainTranscriptListShellFrame({ platformOS: 'ios' })}
                        jumpToBottom={{ count: 1, onPress: jump }}
                    />
                    {showStar ? <StarAskCorner><View /></StarAskCorner> : null}
                </ComposerKeyboardProvider>
            );
        }

        const screen = await renderScreen(<SessionTranscript showStar={false} />);
        const jumpBottom = () => Number(flattenTestStyle(screen.findHostByTestId('transcript-jump-to-bottom-keyboard-offset')?.props.style).bottom);
        const restBottom = jumpBottom();
        await screen.update(<SessionTranscript showStar />);
        const card = screen.findHostByTestId('star-ask-corner');
        expect(card).not.toBeNull();
        const cardBottom = Number(flattenTestStyle(card?.props.style).bottom);
        const cardHeight = 86;
        await act(async () => {
            card?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 366, height: cardHeight } } });
        });
        expect(jumpBottom()).toBeGreaterThan(cardBottom + cardHeight);
        await screen.pressByTestIdAsync('transcript-jump-to-bottom');
        expect(jump).toHaveBeenCalledTimes(1);

        await screen.update(<SessionTranscript showStar={false} />);
        expect(jumpBottom()).toBe(restBottom);
    });

    it('renders the Legend renderer with frame facts, slots, and overlays', async () => {
        const listRef = { current: null as any };
        const keyExtractor = vi.fn((item: { id: string }) => item.id);
        const renderItem = vi.fn(({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id }));

        const screen = await renderScreen(
            <TranscriptListShell<{ id: string }>
                ref={listRef}
                data={[{ id: 'newest' }, { id: 'oldest' }]}
                dataKey="session-test"
                webDomObservation={createWebDomScrollObservation()}
                extraData={5}
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                frame={resolveMainTranscriptListShellFrame({
                    nativeID: 'ChatList.s1.r1',
                    platformOS: 'ios',
                })}
                header={React.createElement('HeaderSlot')}
                footer={React.createElement('FooterSlot')}
                olderLoadOverlay={React.createElement('OlderOverlay')}
                catchUpOverlay={React.createElement('CatchUpOverlay')}
            />,
        );

        expect(assignedLegendRef).toBeTruthy();
        expect(listRef.current).toBeTruthy();
        expect(capturedLegendListProps).toMatchObject({
            // Native shell data is newest-first; Legend receives it chronologically.
            data: [{ id: 'oldest' }, { id: 'newest' }],
            extraData: 5,
            initialScrollAtEnd: true,
            keyboardDismissMode: 'none',
            keyboardShouldPersistTaps: 'handled',
            scrollEventThrottle: 16,
        });
        expect(screen.findByType('HeaderSlot' as any)).toBeTruthy();
        expect(screen.findByType('FooterSlot' as any)).toBeTruthy();
        expect(screen.findByType('OlderOverlay' as any)).toBeTruthy();
        expect(screen.findByType('CatchUpOverlay' as any)).toBeTruthy();
    });

    it.each(['ios', 'android', 'web'])('keeps a conversation oldest first with its edges on %s', async (platformOS) => {
        const rows = [{ id: 'first' }, { id: 'second' }, { id: 'last' }];
        const frame = resolveConversationTranscriptListShellFrame({ platformOS });
        const slots = resolveTranscriptListShellEdgeSlots({ frame, visualTopNode: 'load-older', visualBottomNode: 'composer-space' });
        await renderScreen(
            <TranscriptListShell<{ id: string }>
                data={rows}
                dataKey="conversation-order"
                webDomObservation={createWebDomScrollObservation()}
                keyExtractor={item => item.id}
                renderItem={() => null}
                frame={frame}
                header={React.createElement('Edge', { id: slots.listHeaderNode })}
                footer={React.createElement('Edge', { id: slots.listFooterNode })}
            />,
        );
        expect(capturedLegendListProps).toMatchObject({ data: rows, initialScrollAtEnd: true });
        expect(slots).toEqual({ listHeaderNode: 'load-older', listFooterNode: 'composer-space' });
    });

    it('owns the layout commit observer wrapper while preserving the host callback once per commit', async () => {
        const onCommitLayoutEffect = vi.fn();
        let commits = 0;
        const render = (revision: number) => (
            <React.Profiler id="shell" onRender={() => { commits += 1; }}>
                <TranscriptListShell<{ id: string }>
                    data={[{ id: 'row-1' }]}
                    dataKey="session-test"
                    webDomObservation={createWebDomScrollObservation()}
                    extraData={revision}
                    keyExtractor={(item: { id: string }) => item.id}
                    renderItem={({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id })}
                    frame={resolveMainTranscriptListShellFrame({ platformOS: 'ios' })}
                    onCommitLayoutEffect={onCommitLayoutEffect}
                />
            </React.Profiler>
        );

        const screen = await renderScreen(render(1));
        expect(commits).toBeGreaterThan(0);
        expect(onCommitLayoutEffect).toHaveBeenCalledTimes(commits);
        const mountCommits = commits;

        await screen.update(render(2));
        expect(commits).toBeGreaterThan(mountCommits);
        expect(onCommitLayoutEffect).toHaveBeenCalledTimes(commits);
    });
});
