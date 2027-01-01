import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { encodeBase64StoredJsonContentEnvelope, decodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { CompactAppDestination } from '../destinations/compactAppDestinationCatalog';
import type { SharedWorkspaceTabs } from './workspaceSyncedTabs';

// Only HTTP, Socket.IO and OS credential custody are replaced. The hook,
// authenticated Home/Sync owner, Account observation and KV transport stay real.
const homes = await createConcurrentCacheNetworkHarness('workspace-tab-observation');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { useWorkspaceState } = await import('./useWorkspaceState');
const { useWorkspaceTabSync } = await import('./useWorkspaceTabSync');
const { ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS } = await import('@/sync/engine/pending/pendingSettings');
const { dispatchKvBatchUpdate } = await import('@/sync/engine/socket/kvUpdateDispatcher');

const initialTab = { id: 'placeholder', target: { kind: 'newTab', params: {} }, pinned: false, preview: true };
const noDestinations: readonly CompactAppDestination[] = [];
const workflows: readonly CompactAppDestination[] = [{ id: 'workflows', kind: 'builtin', title: 'Workflows',
    icon: 'tree-structure', order: 40, placement: { kind: 'rail', region: 'app' }, activation: 'navigate',
    availability: 'available', routePath: '/workflows' }];
const sharedRecord = (id: string): SharedWorkspaceTabs => ({ v: 1,
    tabsById: { [id]: { id, target: { kind: 'settings', params: { pageId: id } }, pinned: false } }, order: [id], pairs: [] });

function Probe({ catalog }: Readonly<{ catalog: readonly CompactAppDestination[] }>) {
    const local = useWorkspaceState({ initialTab, windowId: 'observation-window' });
    const owner = useWorkspaceTabSync({ local, enabled: true, catalog });
    return React.createElement('WorkspaceOwner', { owner });
}

describe('workspace tab sync observed Account request', () => {
    beforeEach(async () => { await homes.reset(); await homes.startFocused(); });
    afterEach(async () => { vi.useRealTimers(); await standardCleanup(); await homes.cleanup(); });
    afterAll(async () => { await homes.dispose(); });

    it.each(['socket gap', 'verified candidate swap'] as const)(
        'withdraws Synced during a %s until the shared tab record has been observed again',
        async (handover) => {
        const credentials = { token: homes.homeA.token };
        const gapRead = createDeferred<void>();
        let behind = false;
        let reads = 0;
        homes.setResponder(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            if (!keys.includes('workspace:tabs:v1')) return null;
            reads++;
            if (behind) {
                await gapRead.promise;
            }
            return Response.json({ values: [{
                key: 'workspace:tabs:v1',
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: sharedRecord(behind ? 'peer' : 'remote') }),
                version: behind ? 2 : 1,
            }] });
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><Probe catalog={noDestinations} /></InjectedAuthProvider>);
        const owner = () => screen.root.findByType('WorkspaceOwner').props.owner as ReturnType<typeof useWorkspaceTabSync>;
        try {
            await vi.waitFor(() => expect(owner().tabSyncStatus).toBe('synced'));
            const socket = homes.socket(homes.homeA);
            behind = true;
            if (handover === 'socket gap') {
                await act(async () => { socket.trigger('disconnect', 'transport close'); });
                expect(owner().tabSyncStatus).toBe('pending');
                expect(owner().sharedTabs?.order).toEqual(['remote']);
                await act(async () => { socket.trigger('connect'); });
            } else {
                const silent = createDeferred<never>();
                const emit = socket.socket.emitWithAck.bind(socket.socket);
                vi.spyOn(socket.socket, 'emitWithAck').mockImplementation((event, ...args) =>
                    event === 'ping' ? silent.promise : emit(event, ...args));
                const reconnected = vi.fn();
                const stop = apiSocket.onReconnected(reconnected);
                const statuses: string[] = [];
                const stopStatuses = apiSocket.onStatusChange(status => { statuses.push(status); });
                try {
                    await act(async () => { apiSocket.connect({ verifyExisting: true }); });
                    await vi.waitFor(() => expect(reconnected).toHaveBeenCalledTimes(1));
                    expect(statuses.every(status => status === 'connected')).toBe(true);
                } finally {
                    stop();
                    stopStatuses();
                }
            }
            await vi.waitFor(() => {
                expect(reads).toBe(2);
                expect(owner().tabSyncStatus).toBe('pending');
            });
            expect(owner().sharedTabs?.order).toEqual(['remote']);

            await act(async () => { gapRead.resolve(); });
            await vi.waitFor(() => expect(owner().tabSyncStatus).toBe('synced'));
            expect(owner().sharedTabs?.order).toEqual(['peer']);
            expect(reads).toBe(2);
        } finally {
            gapRead.resolve();
            await screen.unmount();
        }
    });

    it.each([false, true])('settles a pushed tab deletion after a successful absence read (newer push: %s)', async (newerPush) => {
        const credentials = { token: homes.homeA.token };
        const key = 'workspace:tabs:v1';
        const deletionRead = createDeferred<void>();
        const laterRead = createDeferred<void>();
        let reads = 0;
        homes.setResponder(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            if (!keys.includes(key)) return null;
            const read = ++reads;
            if (read === 2) {
                await deletionRead.promise;
                return Response.json({ values: [] });
            }
            if (read === 3) await laterRead.promise;
            return Response.json({ values: [{ key, version: read,
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: sharedRecord(read === 1 ? 'remote' : 'peer') }),
            }] });
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><Probe catalog={noDestinations} /></InjectedAuthProvider>);
        const owner = () => screen.root.findByType('WorkspaceOwner').props.owner as ReturnType<typeof useWorkspaceTabSync>;
        const push = (version: number) => dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key, version, value: null }] },
            credentials, shouldContinue: () => true });
        try {
            await vi.waitFor(() => expect(owner().tabSyncStatus).toBe('synced'));
            await act(async () => { await push(2); });
            await vi.waitFor(() => expect(reads).toBe(2));
            expect(owner().tabSyncStatus).toBe('pending');

            if (newerPush) await act(async () => { await push(3); });
            await act(async () => { deletionRead.resolve(); });
            if (newerPush) {
                await vi.waitFor(() => expect(reads).toBe(3));
                expect(owner().tabSyncStatus).toBe('pending');
                await act(async () => { laterRead.resolve(); });
            }
            await vi.waitFor(() => expect(owner().tabSyncStatus).toBe('synced'));
            if (newerPush) expect(owner().sharedTabs?.order).toEqual(['peer']);
            expect(reads).toBe(newerPush ? 3 : 2);
        } finally {
            await screen.unmount();
            deletionRead.resolve();
            laterRead.resolve();
        }
    });

    it('borrows the warm Home observation for mount and KV refreshes, re-projects on policy, and keeps sealing fresh', async () => {
        const credentials = { token: homes.homeA.token };
        const observation = apiSocket.getAccountEncryptionObservationBinding(credentials);
        if (!observation) throw new Error('Expected the production authenticated Home observation');
        await vi.waitFor(() => expect(observation.peek()?.mode).toBe('plain'));
        let stored = sharedRecord('remote');
        let version = 1;
        const writes: SharedWorkspaceTabs[] = [];
        const keyPath = '/v1/kv/bulk';
        const isWorkspaceRead = (init?: RequestInit) => (JSON.parse(String(init?.body)) as { keys: string[] }).keys.includes('workspace:tabs:v1');
        const workspaceReads = () => homes.requests(keyPath).filter(request => isWorkspaceRead(request.init));
        homes.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === keyPath && isWorkspaceRead(init)) return Response.json({ values: [{ key: 'workspace:tabs:v1',
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: stored }), version }] });
            if (path === '/v1/kv' && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as { mutations: { key: string; value: string; version: number }[] };
                const mutation = body.mutations[0];
                expect(mutation.key).toBe('workspace:tabs:v1');
                expect(mutation.version).toBe(version);
                const envelope = decodeBase64StoredJsonContentEnvelope(mutation.value);
                if (envelope?.t !== 'plain') throw new Error('Expected the plain Account envelope');
                stored = envelope.v as SharedWorkspaceTabs;
                writes.push(stored);
                return Response.json({ success: true, results: [{ key: mutation.key, version: ++version }] });
            }
            return null;
        });
        const trustReads = () => homes.requests('/v1/account/encryption/currentness').length
            + homes.requests('/v1/account/encryption').length;
        const before = trustReads();
        const render = (catalog: readonly CompactAppDestination[]) => <InjectedAuthProvider credentials={credentials}>
            <Probe catalog={catalog} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(render(noDestinations));
        const owner = () => screen.root.findByType('WorkspaceOwner').props.owner as ReturnType<typeof useWorkspaceTabSync>;
        await vi.waitFor(() => expect(owner().sharedTabs?.order).toEqual(['remote']));
        expect(workspaceReads()).toHaveLength(1);
        expect(trustReads() - before).toBe(0);
        expect(writes).toEqual([]);

        // A catalog policy change re-projects the observed record; the shared record is not read again.
        await screen.update(render(workflows));
        await vi.waitFor(() => expect(owner().tabSyncStatus).toBe('synced'));
        expect(workspaceReads()).toHaveLength(1);
        expect(trustReads() - before).toBe(0);

        stored = sharedRecord('peer'); version++;
        await act(async () => { await dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version }] },
            credentials, shouldContinue: () => true }); });
        await vi.waitFor(() => expect(owner().sharedTabs?.order).toEqual(['peer']));
        expect(workspaceReads()).toHaveLength(2);
        expect(trustReads() - before).toBe(0);

        vi.useFakeTimers();
        act(() => owner().dispatch({ type: 'setPinned', tabId: 'peer', pinned: true }));
        await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS); });
        expect(writes).toHaveLength(1);
        expect(writes[0].tabsById.peer.pinned).toBe(true);
        expect(trustReads() - before).toBe(1);
        vi.useRealTimers();

        // Retiring the captured Home must not borrow a successor observation or
        // keep refreshing its old KV subscription after the runtime changes.
        await act(async () => { await homes.profiles.setActiveServerId(homes.homeB.id, { scope: 'device' }); });
        const retiredReads = workspaceReads().length;
        await act(async () => { await dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: ++version }] },
            credentials, shouldContinue: () => true }); });
        expect(workspaceReads()).toHaveLength(retiredReads);
        expect(owner().sharedTabs).toBeNull();
        await screen.unmount();
    });
});
