// @vitest-environment jsdom

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import type { CapturingLegendListMockState } from '@/dev/testkit/mocks/legendList';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const syncTuningState = vi.hoisted(() => ({
    transcriptEstimatedItemSizePx: 120,
    transcriptBackwardPrefetchThresholdPx: 800,
    transcriptBackwardPrefetchThresholdItems: 12,
    transcriptOlderLoadCooldownMs: 2500,
    transcriptOlderLoadSpinnerDelayMs: 0,
}));

const legendListCapture = vi.hoisted(() => ({
    state: null as CapturingLegendListMockState | null,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        getSyncTuning: () => syncTuningState,
    },
}));

vi.mock('@/sync/store/hooks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
    return {
        ...actual,
        useSessionCatchingUpNewer: () => false,
    };
});

vi.mock('@/components/sessions/transcript/MessageView', () => ({
    MessageView: (props: Record<string, unknown>) => React.createElement('MessageView', props),
    MessageViewWithSessionCommon: (props: Record<string, unknown>) => React.createElement('MessageViewWithSessionCommon', props),
}));

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const original = await importOriginal<typeof import('@legendapp/list/react-native')>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    const mock = createCapturingLegendListMock({ original });
    legendListCapture.state = mock.state;
    return mock.module;
});

// Compile the real transcript graph during collection, after installing its boundaries.
const { ChainTranscriptList: ChainContent } = await import('./ChainTranscriptList');

function createChainTestRoot(Content: typeof import('./ChainTranscriptList')['ChainTranscriptList']) {
    return function ChainTestRoot(props: React.ComponentProps<typeof Content>) {
        const [source] = React.useState(() => createTestSessionTranscriptSource({
            sessionId: props.sessionId, serverId: props.serverId, messages: props.messages,
            metadata: props.metadata, interaction: props.interaction,
            loadSidechain: async () => 'not_ready',
            history: { loadOlder: props.loadOlder ?? (async () => ({ loaded: 0, hasMore: false, status: 'not_ready' })) },
        }));
        return wrapWithSessionTranscriptSource(React.createElement(Content, props), source);
    };
}

describe('ChainTranscriptList explicit jump takeover', () => {
    afterEach(standardCleanup);

    it('lands on a native target added by the final older page', async () => {
        const { Platform } = await import('react-native');
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const ChainTranscriptList = createChainTestRoot(ChainContent);
        const olderLoad = createDeferred<{ loaded: number; hasMore: boolean; status: 'loaded' }>();
        const capture = legendListCapture.state;
        if (!capture) throw new Error('LegendList mock did not initialize');
        capture.refHandle.scrollToIndex.mockClear();
        const message = (id: string, createdAt: number) => ({
            kind: 'agent-text' as const, id, localId: null, createdAt, text: id, isThinking: false,
        });
        const newest = message('newest', 3);
        const target = message('target', 2);
        const oldest = message('oldest', 1);
        const props = {
            sessionId: 'sidechain-final-page',
            datasetKey: 'sidechain:sidechain-final-page:1',
            metadata: null,
            interaction: { canSendMessages: true, canApprovePermissions: true },
            jumpToMessageId: target.id,
            loadOlder: vi.fn(() => olderLoad.promise),
        };
        try {
            const screen = await renderScreen(<ChainTranscriptList {...props} messages={[newest]} />);
            try {
                expect(props.loadOlder).toHaveBeenCalledTimes(1);
                await screen.update(<ChainTranscriptList {...props} messages={[oldest, target, newest]} />);
                olderLoad.resolve({ loaded: 2, hasMore: false, status: 'loaded' });
                await vi.waitFor(() => {
                    expect(capture.refHandle.scrollToIndex).toHaveBeenCalledWith(
                        expect.objectContaining({ animated: true, index: 1 }),
                    );
                });
                expect(props.loadOlder).toHaveBeenCalledTimes(1);
            } finally {
                await screen.unmount();
            }
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it('acquires renderer takeover before older loading and aborts the request on unmount', async () => {
        const { Platform } = await import('react-native');
        const ChainTranscriptList = createChainTestRoot(ChainContent);
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        const olderLoad = createDeferred<{
            loaded: number;
            hasMore: boolean;
            status: 'loaded';
        }>();
        const loadOlder = vi.fn(() => olderLoad.promise);
        const capture = legendListCapture.state;
        if (!capture) throw new Error('LegendList mock did not initialize');
        capture.refHandle.cancelScroll.mockClear();
        capture.refHandle.scrollToIndex.mockClear();

        try {
            const screen = await renderScreen(<ChainTranscriptList
                sessionId="sidechain-jump-takeover"
                datasetKey="sidechain:sidechain-jump-takeover:1"
                metadata={null}
                messages={[
                    { kind: 'agent-text', id: 'loaded-message', localId: null, createdAt: 1, text: 'loaded', isThinking: false },
                ]}
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                jumpToMessageId="missing-target"
                loadOlder={loadOlder}
            />);

            expect(capture.refHandle.cancelScroll).toHaveBeenCalledTimes(1);
            expect(loadOlder).toHaveBeenCalledTimes(1);
            expect(capture.refHandle.cancelScroll.mock.invocationCallOrder[0])
                .toBeLessThan(loadOlder.mock.invocationCallOrder[0]);

            screen.unmount();
            olderLoad.resolve({ loaded: 1, hasMore: true, status: 'loaded' });
            await Promise.resolve();
            await Promise.resolve();
            expect(capture.refHandle.scrollToIndex.mock.calls.filter(
                ([params]) => params?.animated === true,
            )).toHaveLength(0);
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });
});
