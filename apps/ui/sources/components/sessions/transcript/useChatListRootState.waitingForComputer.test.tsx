import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    clearMachineRequestReachabilityForTest,
} from '@/sync/domains/machines/reachability/machineReachability';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import type { ChatTranscriptListItem } from './chatListTypes';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { useChatListRootState } = await import('./useChatListRootState');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
const { PluginContextualResourceStoreProvider } = await import('@/components/plugins/surfaces/PluginContextualResourceStoreProvider');
const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');

function PendingTail(props: Readonly<{ session: Session; serverId: string }>) {
    const { internalProps } = useChatListRootState({ session: props.session, sessionSurfaceKey: props.session.id });
    const items: readonly ChatTranscriptListItem[] = internalProps.items;
    return items.map((item) => item.kind === 'pending-queue' ? (
        <PendingMessagesTranscriptBlock key={item.id} sessionId={props.session.id} serverId={props.serverId}
            pendingMessages={item.pendingMessages} pendingQueueContexts={item.pendingQueueContexts}
            discardedMessages={item.discardedMessages} />
    ) : null);
}

describe('a message sent while the Session\'s computer is away', () => {
    afterEach(() => {
        standardCleanup();
        clearMachineRequestReachabilityForTest();
    });

    it('reads Queued until the computer is back', async () => {
        const account = await restoreServerAccountForTest({
            serverUrl: 'https://chatlist-waiting-computer.test', accountId: 'waiting-owner',
        });
        const serverId = account.home.id;
        const now = Date.now();
        const machine = createMachineFixture({ id: 'machine-away', active: true, activeAt: now, presenceProtocolVersion: 1, seq: 1 });
        const session = createSessionFixture({
            id: 'session-waiting', serverId, active: true, thinking: false,
            metadata: { ...createSessionFixture().metadata!, machineId: machine.id },
        });
        const delivering: PendingMessage = { id: 'sent', localId: 'sent-local', createdAt: now, updatedAt: now,
            text: 'Look at this', rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'server_delivering' };
        const setOnline = (active: boolean, seq: number) => act(async () => {
            storage.getState().applyMachines([{ ...machine, active, activeAt: now + seq, seq }], false, { sourceServerId: serverId });
        });

        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        storage.getState().applySessions([session]);
        storage.getState().applyMessages(session.id, [{
            id: 'user', seq: 1, localId: 'sent-local', createdAt: now, role: 'user', isSidechain: false,
            content: { type: 'text', text: 'Look at this' },
        }]);
        storage.getState().applyPendingMessages(session.id, [delivering]);

        const screen = await renderScreen(
            <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId} navigation="none">
                <PluginContextualResourceStoreProvider>
                    <PendingTail session={session} serverId={serverId} />
                </PluginContextualResourceStoreProvider>
            </AppSessionTranscriptSourceProvider>,
        );
        try {
            const mark = () => screen.findByTestId('pendingMessages.pendingAffordance:sent')?.props.accessibilityLabel ?? null;
            expect(mark()).toBeNull();

            await setOnline(false, 2);
            expect(mark()).toContain('Queued');
            expect(screen.findByTestId('pendingMessages.edit:sent')).toBeNull();
            expect(screen.findByTestId('pendingMessages.remove:sent')).toBeNull();

            await setOnline(true, 3);
            expect(mark()).toBeNull();
        } finally {
            await screen.unmount();
            await account.dispose();
        }
    });
});

describe('foreground turn in the transcript', () => {
    it('tracks a published turn from running to settled before the heartbeat reports thinking', async () => {
        const account = await restoreServerAccountForTest({
            serverUrl: 'https://chatlist-active-turn.test', accountId: 'active-turn-owner',
        });
        const serverId = account.home.id;
        const now = Date.now();
        const session = createSessionFixture({ id: 'foreground-turn', serverId, active: true,
            presence: 'online', thinking: false, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now });
        storage.getState().applySessions([session]);
        const hook = await renderHook(
            () => useChatListRootState({ session, sessionSurfaceKey: session.id }).internalProps.sessionWorking,
            { wrapper: ({ children }) => (
                <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId} navigation="none">
                    <PluginContextualResourceStoreProvider>{children}</PluginContextualResourceStoreProvider>
                </AppSessionTranscriptSourceProvider>
            ) },
        );
        try {
            expect(hook.getCurrent()).toBe(true);
            await act(async () => {
                storage.getState().applySessions([{ ...session, seq: session.seq + 1, updatedAt: now + 1,
                    latestTurnStatus: 'completed', latestTurnStatusObservedAt: now + 1 }]);
            });
            expect(hook.getCurrent()).toBe(false);
        } finally {
            await hook.unmount();
            standardCleanup();
            await account.dispose();
        }
    });
});
