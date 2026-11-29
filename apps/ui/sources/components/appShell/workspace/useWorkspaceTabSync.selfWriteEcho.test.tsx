import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { decodeBase64StoredJsonContentEnvelope, encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { CompactAppDestination } from '../destinations/compactAppDestinationCatalog';
import type { SharedWorkspaceTabs } from './workspaceSyncedTabs';

const homes = await createConcurrentCacheNetworkHarness('workspace-tab-self-echo');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { useWorkspaceState } = await import('./useWorkspaceState');
const { useWorkspaceTabSync } = await import('./useWorkspaceTabSync');
const { ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS } = await import('@/sync/engine/pending/pendingSettings');
const { dispatchKvBatchUpdate, dispatchKvFeedChanges } = await import('@/sync/engine/socket/kvUpdateDispatcher');

const initialTab = { id: 'placeholder', target: { kind: 'newTab', params: {} }, pinned: false, preview: true };
const noDestinations: readonly CompactAppDestination[] = [];
const sharedRecord = (id: string): SharedWorkspaceTabs => ({
    v: 1,
    tabsById: { [id]: { id, target: { kind: 'settings', params: { pageId: id } }, pinned: false } },
    order: [id],
    pairs: [],
});

function Probe({ onOwner }: Readonly<{ onOwner: (owner: ReturnType<typeof useWorkspaceTabSync>) => void }>) {
    const local = useWorkspaceState({ initialTab, windowId: 'self-echo-window' });
    const owner = useWorkspaceTabSync({ local, enabled: true, catalog: noDestinations });
    onOwner(owner);
    return null;
}

describe('workspace tab sync self-write echo suppression (B1 Root 1)', () => {
    beforeEach(async () => { await homes.reset(); await homes.startFocused(); });
    afterEach(async () => { vi.useRealTimers(); await standardCleanup(); await homes.cleanup(); });
    afterAll(async () => { await homes.dispose(); });

    it('suppresses self-write echo (both after HTTP 200 and before HTTP 200), still fetches remote version > committedVersion and null-version catch-up, and resets on account switch', async () => {
        const credentials = { token: homes.homeA.token };
        const observation = apiSocket.getAccountEncryptionObservationBinding(credentials);
        if (!observation) throw new Error('Expected live Home observation');
        await vi.waitFor(() => expect(observation.peek()?.mode).toBe('plain'));

        let stored = sharedRecord('initial');
        let version = 1;
        let holdNextWrite: ReturnType<typeof createDeferred<void>> | null = null;
        let writeStarted: ReturnType<typeof createDeferred<void>> | null = null;
        const isWorkspaceRead = (init?: RequestInit) => (JSON.parse(String(init?.body)) as { keys: string[] }).keys.includes('workspace:tabs:v1');
        const workspaceReads = () => homes.requests('/v1/kv/bulk').filter(request => isWorkspaceRead(request.init));

        homes.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/kv/bulk' && isWorkspaceRead(init)) {
                return Response.json({
                    values: [{ key: 'workspace:tabs:v1', value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: stored }), version }],
                });
            }
            if (path === '/v1/kv' && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as { mutations: { key: string; value: string; version: number }[] };
                const mutation = body.mutations[0]!;
                const envelope = decodeBase64StoredJsonContentEnvelope(mutation.value);
                if (envelope?.t !== 'plain') throw new Error('Expected plain envelope');
                stored = envelope.v as SharedWorkspaceTabs;
                writeStarted?.resolve();
                if (holdNextWrite) await holdNextWrite.promise;
                return Response.json({ success: true, results: [{ key: mutation.key, version: ++version }] });
            }
            return null;
        });

        let latestOwner: ReturnType<typeof useWorkspaceTabSync> | null = null;
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={credentials}><Probe onOwner={value => { latestOwner = value; }} /></InjectedAuthProvider>,
        );
        const owner = () => {
            if (!latestOwner) throw new Error('Expected workspace tab sync owner');
            return latestOwner;
        };
        await vi.waitFor(() => expect(owner().sharedTabs?.order).toEqual(['initial']));
        expect(workspaceReads()).toHaveLength(1);

        // 1. Self-write where WS echo arrives AFTER HTTP 200 (version === committedVersion = 2): 0 re-reads!
        vi.useFakeTimers();
        act(() => owner().dispatch({ type: 'setPinned', tabId: 'initial', pinned: true }));
        await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS); });
        expect(version).toBe(2);
        const readsAfterWrite1 = workspaceReads().length;
        await act(async () => {
            await dispatchKvBatchUpdate({
                kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 2 }] },
                credentials, cursor: 10, shouldContinue: () => true,
                applyTodoSocketUpdates: async () => {}, invalidateTodosSync: () => {}, log: { log: () => {} },
            });
            await vi.advanceTimersByTimeAsync(50);
        });
        expect(workspaceReads()).toHaveLength(readsAfterWrite1);

        // 2. Self-write where WS echo arrives BEFORE HTTP 200 settles (live race observed at t=2840ms < t=2876ms!): 0 re-reads!
        holdNextWrite = createDeferred<void>();
        writeStarted = createDeferred<void>();
        act(() => owner().dispatch({ type: 'setPinned', tabId: 'initial', pinned: false }));
        await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS); });
        await writeStarted.promise;
        // Echo with upcoming version 3 arrives while POST /v1/kv is still awaiting HTTP 200!
        await act(async () => {
            await dispatchKvBatchUpdate({
                kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 3 }] },
                credentials, cursor: 11, shouldContinue: () => true,
                applyTodoSocketUpdates: async () => {}, invalidateTodosSync: () => {}, log: { log: () => {} },
            });
        });
        holdNextWrite.resolve();
        holdNextWrite = null;
        writeStarted = null;
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
        expect(version).toBe(3);
        expect(workspaceReads()).toHaveLength(readsAfterWrite1);

        // 3. Remote device write (version 4 > committedVersion 3) MUST still re-fetch!
        vi.useRealTimers();
        stored = sharedRecord('remote-device');
        version = 4;
        await act(async () => {
            await dispatchKvBatchUpdate({
                kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 4 }] },
                credentials, cursor: 12, shouldContinue: () => true,
                applyTodoSocketUpdates: async () => {}, invalidateTodosSync: () => {}, log: { log: () => {} },
            });
        });
        await vi.waitFor(() => expect(owner().sharedTabs?.order).toEqual(['remote-device']));
        expect(workspaceReads()).toHaveLength(readsAfterWrite1 + 1);

        // 4. Versionless catch-up notification (version: null) MUST still re-fetch!
        stored = sharedRecord('catchup-device');
        version = 5;
        await act(async () => {
            dispatchKvFeedChanges({ credentials, keys: ['workspace:tabs:v1'], cursor: 13 });
        });
        await vi.waitFor(() => expect(owner().sharedTabs?.order).toEqual(['catchup-device']));
        expect(workspaceReads()).toHaveLength(readsAfterWrite1 + 2);

        // 5. Account / Home switch retires prior controller & resets version state cleanly.
        await act(async () => { await homes.profiles.setActiveServerId(homes.homeB.id, { scope: 'device' }); });
        const readsBeforeRetiredPush = workspaceReads().length;
        await act(async () => {
            await dispatchKvBatchUpdate({
                kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 99 }] },
                credentials, cursor: 14, shouldContinue: () => true,
                applyTodoSocketUpdates: async () => {}, invalidateTodosSync: () => {}, log: { log: () => {} },
            });
        });
        expect(workspaceReads()).toHaveLength(readsBeforeRetiredPush);
        await screen.unmount();
    });
});
