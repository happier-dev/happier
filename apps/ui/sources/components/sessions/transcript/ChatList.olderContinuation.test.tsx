import * as React from 'react';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
    createChatListHarnessWebScroller,
    withChatListHarnessWebScrollerDom,
} from '@/dev/testkit/harness/chatListHarness';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storage';
import '@/sync/syncEngine';
import { sync } from '@/sync/sync';
import {
    activateSessionMessagesWindow,
    createInactiveSessionMessagesWindowState,
    type SessionMessagesWindowState,
} from '@/sync/runtime/sessionMessagesWindowState';
import { ChatList } from './ChatList';
import { AppSessionTranscriptSourceProvider } from './source/appSessionTranscriptSource';

// Replace only the native recycler; Vitest's canonical asset alias supplies the
// packaged inventory. ChatList, target-window projection, pager, Sync and storage remain real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        renderItems: false,
        refHandle: {
            getScrollableNode: vi.fn(() => Platform.OS === 'web'
                ? document.querySelector<HTMLElement>('[data-testid="older-history-web-scroller"]')
                : null),
        },
    }).module;
});

describe('ChatList older continuation scope', () => {
    afterEach(() => {
        standardCleanup();
    });

    it.each([
        { overflow: 8, showsContinuation: true },
        { overflow: 16, showsContinuation: true },
        { overflow: 17, showsContinuation: false },
    ])('offers older history for $overflow pixels of web overflow when the edge cannot load', async ({ overflow, showsContinuation }) => {
        const originalPlatform = Platform.OS;
        const initialStorage = storage.getState();
        const session = createSessionFixture({ id: 'web-older-continuation', metadata: null });
        const clientHeight = 600;
        const scroller = createChatListHarnessWebScroller({
            clientHeight, scrollHeight: clientHeight + overflow, scrollTop: 0, testId: 'older-history-web-scroller',
        });
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        storage.getState().applySessions([session]);
        storage.getState().applyMessagesLoaded(session.id);
        try {
            await withChatListHarnessWebScrollerDom(scroller, async () => {
                const screen = await renderScreen(
                    <AppSessionTranscriptSourceProvider sessionId={session.id}>
                        <ChatList session={session} sessionSurfaceKey={sessionAddressKey({ serverId: 'test-server', sessionId: session.id })} />
                    </AppSessionTranscriptSourceProvider>,
                );
                try {
                    const action = screen.findByTestId('transcript.olderLoad.continue.action');
                    expect(action !== null).toBe(showsContinuation);
                } finally {
                    await screen.unmount();
                }
            });
        } finally {
            storage.setState(initialStorage, true);
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it('does not offer the main older cursor while a non-scrollable target window is active', async () => {
        const initialStorage = storage.getState();
        const session = createSessionFixture({ id: 'underfilled-target-window', metadata: null });
        // Seed the existing window lifecycle, not a substitute getter or projection.
        const windowOwner = sync as unknown as {
            setSessionTargetWindowState: (sessionId: string, state: SessionMessagesWindowState) => void;
        };
        const initialWindow = sync.getSessionTargetWindowState(session.id);
        storage.getState().applySessions([session]);
        storage.getState().applyMessagesLoaded(session.id);
        const screen = await renderScreen(
            <AppSessionTranscriptSourceProvider sessionId={session.id}>
                <ChatList session={session} sessionSurfaceKey={sessionAddressKey({ serverId: 'test-server', sessionId: session.id })} />
            </AppSessionTranscriptSourceProvider>,
        );
        try {
            // Positive control: bounded, empty main history has the explicit recovery action.
            expect(screen.findByTestId('transcript.olderLoad.continue.action')).not.toBeNull();
            await act(async () => {
                windowOwner.setSessionTargetWindowState(session.id, activateSessionMessagesWindow(
                    createInactiveSessionMessagesWindowState(),
                    {
                        windowId: `${session.id}:main:seq:100`,
                        targetSeq: 100,
                        windowMinSeq: 100,
                        windowMaxSeq: 100,
                        olderCursor: 100,
                        newerCursor: 100,
                        hasMoreOlder: false,
                        hasMoreNewer: false,
                        activatedAtMs: Date.now(),
                    },
                ));
            });
            expect(sync.getSessionTargetWindowState(session.id).isWindowMode).toBe(true);
            expect(screen.findByTestId('transcript.olderLoad.continue.action')).toBeNull();
            await act(async () => {
                windowOwner.setSessionTargetWindowState(session.id, createInactiveSessionMessagesWindowState());
            });
            expect(screen.findByTestId('transcript.olderLoad.continue.action')).not.toBeNull();
        } finally {
            await screen.unmount();
            windowOwner.setSessionTargetWindowState(session.id, initialWindow);
            storage.setState(initialStorage, true);
        }
    });
});
