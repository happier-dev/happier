import '@/testkit/async/mockNodeTimers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildSessionFollowReceiverChangeEntityIdV1 } from '@happier-dev/protocol/sessions/follow/changes';
import { buildPromptLibraryPhysicalKeyV1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1, readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import * as persistence from '@/persistence';
import type { Machine } from '@/api/types';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionFollowOccurrenceDispatcher } from '@/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher.testkit';
import { ApiMachineClient } from './apiMachine';
import { readPendingQueueV2ActivationCandidateFromServer } from './session/pendingQueueV2Transport';
import { subscribePluginAccountAvailabilityChanges } from '@/plugins/runtime/context/pluginAccountSettingsChangeBroker';

const { mockIo, axiosGet, axiosPost } = vi.hoisted(() => ({ mockIo: vi.fn(), axiosGet: vi.fn(), axiosPost: vi.fn() }));
// Network transports and on-disk credentials are system boundaries; catalog owners remain real.
vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('axios', async importOriginal => ({ default: { get: axiosGet, post: axiosPost, defaults: {},
    interceptors: (await importOriginal<typeof import('axios')>()).default.interceptors,
    getUri: (await importOriginal<typeof import('axios')>()).default.getUri, isAxiosError: vi.fn(() => false) }, isAxiosError: vi.fn(() => false) }));
vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readAccountChangesCursor: vi.fn(async () => 0),
}));

afterEach(() => {
    vi.restoreAllMocks();
    // restoreAllMocks leaves vi.fn implementations alone, so one case's cursor would reach the next.
    vi.mocked(persistence.readAccountChangesCursor).mockReset();
});

describe('ApiMachineClient Account changes fallbacks', () => {
    it('refreshes demanded current rows without walking retained Settings history on a live Settings and row hint', async () => {
        const previous = getActiveAccountSettingsSnapshot();
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'current-catalog-account' })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
            promptLibraryCatalog: { status: 'loading' }, mcpServerCatalog: { status: 'loading' } });
        const machine: Machine = { id: 'current-catalog-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        const requests: string[] = [];
        let pending = true;
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            requests.push(path);
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'current-catalog-account' } };
            if (path === '/v2/changes') return { status: 200, data: { changes: pending
                ? [{ cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: { settingsVersion: 8 } },
                    { cursor: 2, kind: 'account', entityId: buildPromptLibraryPhysicalKeyV1('coding'), changedAt: 1, hint: null },
                    { cursor: 3, kind: 'account', entityId: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, changedAt: 1, hint: null }] : [], nextCursor: 3 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: {
                status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 2,
                    content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
            } };
            if (path === '/v1/account/entity-rows/mcp') return { status: 200, data: { status: 'present', revision: 2,
                content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 8, content: { t: 'plain', v: {} } } };
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
            if (historyResponse) return historyResponse;
            throw new Error(`Unexpected current catalog request: ${path}`);
        });
        const client = new ApiMachineClient(credentials.token, machine, undefined, { installedCredentials: credentials });
        client.onConnectedServicesProjection(async () => {});
        try {
            const catchUp = () => (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
                .syncChangesOnConnect({ reason: 'live' });
            await catchUp();
            expect(getActiveAccountSettingsSnapshot()?.mcpServerCatalog).toMatchObject({ status: 'ready', authority: 'active', revision: 2 });
            expect(readPromptLibraryCatalogRecordV1({ catalog: getActiveAccountSettingsSnapshot()?.promptLibraryCatalog ?? { status: 'loading' }, key: 'coding' }))
                .toMatchObject({ status: 'ready', authority: 'active', revision: 2 });
            expect(requests.filter(path => path.startsWith('/v2/account/settings/history'))).toEqual([]);
            expect([...new Set(requests.filter(path => path.startsWith('/v1/account/entity-rows/')))].sort())
                .toEqual(['/v1/account/entity-rows/mcp', '/v1/account/entity-rows/prompt-library']);
            pending = false;
            requests.length = 0;
            await catchUp();
            expect(requests.filter(path => path.startsWith('/v1/account/entity-rows/'))).toEqual([]);
        } finally {
            await client.shutdown(); clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it('reconciles reconnect recovery once per transport while the changes retry owner retries only the feed', async () => {
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'retry-account' })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        const previous = getActiveAccountSettingsSnapshot();
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const machine: Machine = { id: 'retry-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        const requests: string[] = [];
        let failingFeedReads = 2;
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            requests.push(path);
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'retry-account' } };
            if (path === '/v2/changes') {
                if (failingFeedReads > 0) { failingFeedReads -= 1; return { status: 500, data: { error: 'internal' } }; }
                return { status: 200, data: { changes: [], nextCursor: 0 } };
            }
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
            return { status: 404, data: { error: 'not_found' } };
        });
        let machineSnapshots = 0;
        // The authenticated ApiClient is the injected Machine snapshot boundary.
        const client = new ApiMachineClient(credentials.token, machine, undefined,
            { installedCredentials: credentials, loadMachine: async () => { machineSnapshots += 1; return machine; } });
        await client.getMachineRoleRpcHandlerManager().invokeLocal(RPC_METHODS.CAPABILITIES_DESCRIBE, {});
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const reconciliations: string[] = [];
        const availability = vi.fn();
        const unsubscribeAvailability = subscribePluginAccountAvailabilityChanges(availability);
        client.onConnectedServicesProjection(async notification => { reconciliations.push(notification.source); });
        const internals = client as unknown as {
            startChangesSyncWithRetry(options: { reason: 'reconnect' }): void;
            connectedServicesProjectionRetry: { waitForIdle(): Promise<void>; hasPendingWork(): boolean };
            activeTransportGeneration: number;
        };
        const settle = async () => {
            // Advance the retry owner's real backoff boundary until it is idle. An
            // attempt also reads files, so give the real event loop its turn.
            while (internals.connectedServicesProjectionRetry.hasPendingWork()) {
                await vi.advanceTimersByTimeAsync(30_000);
                await new Promise<void>(resolve => setImmediate(resolve));
            }
        };
        try {
            internals.startChangesSyncWithRetry({ reason: 'reconnect' });
            await settle();
            // Two failed feed reads and one success: the feed is retried, recovery is not.
            expect(requests.filter(path => path === '/v2/changes')).toHaveLength(3);
            expect(reconciliations).toEqual(['reconnect']);
            // Connecting reads the Machine itself; a failed feed read adds no snapshot.
            expect(machineSnapshots).toBe(0);
            expect(availability).toHaveBeenCalledExactlyOnceWith(resolveAccountSettingsScopeKey(credentials), []);

            // A new transport is the next natural boundary: its reconnect reconciles again,
            // including when it merges into retry work still pending for the old transport.
            failingFeedReads = 1;
            internals.startChangesSyncWithRetry({ reason: 'reconnect' });
            await vi.advanceTimersByTimeAsync(0);
            internals.activeTransportGeneration += 1;
            internals.startChangesSyncWithRetry({ reason: 'reconnect' });
            await settle();
            expect(reconciliations).toEqual(['reconnect', 'reconnect', 'reconnect']);
            expect(internals.connectedServicesProjectionRetry.hasPendingWork()).toBe(false);
        } finally {
            unsubscribeAvailability();
            await client.shutdown();
            vi.useRealTimers();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it.each(['disabled', 'not-found'] as const)('refreshes demanded prompt and MCP catalogs when changes is %s', async (fallback) => {
        const previous = getActiveAccountSettingsSnapshot();
        const previousFlag = process.env.HAPPY_ENABLE_V2_CHANGES;
        process.env.HAPPY_ENABLE_V2_CHANGES = fallback === 'disabled' ? 'false' : 'true';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'fallback-account' })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
            promptLibraryCatalog: { status: 'loading' }, mcpServerCatalog: { status: 'loading' } });
        const machine: Machine = { id: 'fallback-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'fallback-account' } };
            if (path === '/v2/changes') return { status: 404, data: {} };
            if (path === `/v1/machines/${machine.id}`) return { status: 200, data: { machine } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: {
                status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 2,
                    content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
            } };
            if (path === '/v1/account/entity-rows/mcp') return { status: 200, data: { status: 'present', revision: 2,
                content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            const historyResponse = emptyAccountSettingsHistoryCaptureResponse(path);
            if (historyResponse) return historyResponse;
            throw new Error(`Unexpected fallback catalog request: ${path}`);
        });
        const client = new ApiMachineClient(credentials.token, machine, undefined, { installedCredentials: credentials });
        client.onConnectedServicesProjection(async () => {});
        try {
            await (client as unknown as { syncChangesOnConnect(options: { reason: 'reconnect' }): Promise<void> })
                .syncChangesOnConnect({ reason: 'reconnect' });
            const snapshot = getActiveAccountSettingsSnapshot();
            expect(readPromptLibraryCatalogRecordV1({ catalog: snapshot?.promptLibraryCatalog ?? { status: 'loading' }, key: 'coding' }))
                .toMatchObject({ status: 'ready', authority: 'active', revision: 2 });
            expect(snapshot?.mcpServerCatalog).toMatchObject({ status: 'ready', authority: 'active', revision: 2 });
        } finally {
            await client.shutdown();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
            if (previousFlag === undefined) delete process.env.HAPPY_ENABLE_V2_CHANGES;
            else process.env.HAPPY_ENABLE_V2_CHANGES = previousFlag;
        }
    });

    it('replays exact receiver changes before acknowledging the Account page', async () => {
        const previous = getActiveAccountSettingsSnapshot();
        const accountId = 'receiver-replay-account';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        const acknowledge = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const machine: Machine = { id: 'receiver-replay-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        const receiver = 'updated-receiver';
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
            if (path === '/v2/changes') return { status: 200, data: { nextCursor: 2, changes: [
                { cursor: 1, kind: 'account', entityId: buildSessionFollowReceiverChangeEntityIdV1(receiver), changedAt: 1 },
                { cursor: 2, kind: 'account', entityId: 'other-account-change', changedAt: 2 },
            ] } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
            return { status: 404, data: { error: 'not_found' } };
        });
        const client = new ApiMachineClient(credentials.token, machine, undefined, { loadMachine: async () => machine });
        const seen: unknown[] = [];
        let unavailable = true;
        client.onConnectedServicesProjection(async () => {});
        client.onSessionFollowRulesChanged(change => {
            if (!change?.receiverSessionIds) return;
            seen.push(change);
            if (unavailable) throw new Error('recipient_temporarily_unavailable');
        });
        const sync = () => (client as unknown as { syncChangesOnConnect(options: { reason: 'reconnect' }): Promise<void> })
            .syncChangesOnConnect({ reason: 'reconnect' });
        try {
            await expect(sync()).rejects.toThrow('recipient_temporarily_unavailable');
            expect(acknowledge).not.toHaveBeenCalled();
            unavailable = false;
            await sync();
            expect(seen).toEqual(Array(2).fill({ full: true, workflowRunIds: [], discussionIds: [],
                continuityReset: true, receiverSessionIds: [receiver], replayedReceivers: true }));
            expect(acknowledge).toHaveBeenCalledOnce();
            expect(acknowledge).toHaveBeenCalledWith(accountId, 2);
        } finally {
            await client.shutdown();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it('keeps an unreadable Pending request undelivered and consumes the next additive Session change', async () => {
        const previous = getActiveAccountSettingsSnapshot();
        const accountId = 'pending-newer-home-account';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        const checkpoint = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        axiosGet.mockImplementation(async (url: string) => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === '/v1/account/profile') return { status: 200, data: { id: accountId } };
            if (pathname === '/v2/changes') return { status: 200, data: {
                nextCursor: 2,
                changes: [
                    { cursor: 1, kind: 'session', entityId: 'refused-session', changedAt: 1,
                        hint: { pendingActivationHint: { requestId: 'refused', pendingVersion: 1, afterCursor: 1 } } },
                    { cursor: 2, kind: 'session', entityId: 'accepted-session', changedAt: 1,
                        hint: { pendingActivationHint: { requestId: 'accepted', pendingVersion: 1, afterCursor: 2, zzNewField: true } } },
                ],
            } };
            if (pathname === '/v2/sessions/refused-session/pending' || pathname === '/v2/sessions/accepted-session/pending') {
                const localId = searchParams.get('activationRequestId');
                return { status: 200, data: { pending: [{ localId, messageRole: 'user',
                    requestedAction: { v: 1, kind: localId === 'refused' ? 'future_restriction' : 'send_now' },
                    deliveryStatus: { status: 'queued' },
                }] } };
            }
            return { status: 404, data: { error: 'not_found' } };
        });
        const machine: Machine = { id: 'pending-newer-home-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        const client = new ApiMachineClient(credentials.token, machine);
        const activated: string[] = [];
        client.onPendingSessionActivationHint(async hint => {
            const candidate = await readPendingQueueV2ActivationCandidateFromServer({ token: credentials.token,
                sessionId: hint.sessionId, requestId: hint.requestId });
            if (candidate.status === 'eligible') activated.push(hint.sessionId);
        });
        try {
            await (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
                .syncChangesOnConnect({ reason: 'live' });
            expect(activated).toEqual(['accepted-session']);
            expect(checkpoint).toHaveBeenCalledWith(accountId, 2);
        } finally {
            await client.shutdown();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it('retries an unconsumed Pending receipt and skips it when the same Session moves again', async () => {
        const previous = getActiveAccountSettingsSnapshot();
        const accountId = 'pending-receipt-account';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        let cursor = 0;
        vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => cursor);
        const acknowledge = vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_, next) => { cursor = next; });
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const machine: Machine = { id: 'pending-receipt-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        let nextCursor = 3;
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
            if (path === '/v2/changes') return { status: 200, data: { nextCursor, changes: [
                { cursor: nextCursor, kind: 'session', entityId: 'activation-session', changedAt: 1,
                    hint: { metadataVersion: nextCursor, pendingActivationHint: { requestId: 'request', pendingVersion: 7, afterCursor: 2 } } },
            ] } };
            return { status: 404, data: { error: 'not_found' } };
        });
        const client = new ApiMachineClient(credentials.token, machine);
        const activate = vi.fn().mockRejectedValueOnce(new Error('Pending activation unavailable')).mockResolvedValue(undefined);
        client.onPendingSessionActivationHint(activate);
        const sync = () => (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
            .syncChangesOnConnect({ reason: 'live' });
        try {
            await expect(sync()).rejects.toThrow('Pending activation unavailable');
            expect(acknowledge).not.toHaveBeenCalled();
            await sync();
            expect(activate).toHaveBeenLastCalledWith({
                sessionId: 'activation-session', requestId: 'request', pendingVersion: 7, source: 'changes',
            });
            expect(cursor).toBe(3);
            nextCursor = 4;
            await sync();
            expect(activate).toHaveBeenCalledTimes(2);
            expect(cursor).toBe(4);
        } finally {
            await client.shutdown();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it('skips exact Follow reads for contiguous Workflow progress and ACKs while recovering gaps and reconnects', async () => {
        const previous = getActiveAccountSettingsSnapshot();
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'wf-follow-account' })).toString('base64url')}.signature`, encryption: null };
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        clearActiveAccountSettingsSnapshot();
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const machine: Machine = { id: 'wf-follow-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        let changes: Array<{ cursor: number; kind: string; entityId: string; changedAt: number; hint?: unknown }> = [];
        let cursor = 0;
        let checkpoint = 0;
        vi.mocked(persistence.readAccountChangesCursor).mockImplementation(async () => checkpoint);
        vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_, next) => { checkpoint = next; });
        let followedOnReconnect: string | null = null;
        const routeReads: unknown[] = [];
        axiosPost.mockImplementation(async (url: string, body: unknown) => {
            if (new URL(url).pathname === '/v2/follows/sources/run-occurrence-routes') routeReads.push(body);
            return { status: 409, data: { ok: false, v: 1, error: 'source_unavailable' } };
        });
        axiosGet.mockImplementation(async (url: string) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'wf-follow-account' } };
            if (path === '/v2/changes') return { status: 200, data: { changes, nextCursor: cursor } };
            if (path === '/v2/account/session-follows') return { status: 200, data: { follows: followedOnReconnect === null ? [] : [{
                source: { kind: 'workflow_run', runId: followedOnReconnect }, following: true, persistent: true,
                policy: { preset: 'quiet' },
            }] } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
            return { status: 404, data: { error: 'not_found' } };
        });
        const client = new ApiMachineClient(credentials.token, machine, undefined, { loadMachine: async () => machine });
        const lifetime = new AbortController();
        const dispatcher = createSessionFollowOccurrenceDispatcher({
            accountId: 'wf-follow-account', credentials, serverId: 'home', serverHttpBaseUrl: 'http://workflow-follow.test',
            machineId: machine.id, installationId: 'installation', signal: lifetime.signal,
            isCurrent: async () => true, subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
            isPersonalCurrent: () => true, dispatchPersonal: async () => {},
        });
        client.onConnectedServicesProjection(async () => {});
        client.onSessionFollowRulesChanged(async change => {
            if (change && (change.full || change.workflowRunIds.length || change.discussionIds?.length)) {
                await dispatcher.dispatchAccountSourceRange(change.full ? { configurationChanged: true } : {
                    workflowRunIds: change.workflowRunIds, discussionIds: change.discussionIds,
                });
            }
        });
        const exactRead = (runId: string) => ({ v: 1, source: { kind: 'workflow_run', runId } });
        const ackChange = (nextCursor: number, runId: string, previousCursor: number) => ({
            cursor: nextCursor, kind: 'account', entityId: `workflow-run:${runId}`, changedAt: nextCursor,
            hint: { workflowRun: {
                summary: { sourceArtifactId: null, automationId: null }, attentionChanged: false,
                previousCursor, originDeliveryAckOnly: true,
            } },
        });
        const sync = client as unknown as { syncChangesOnConnect(options: { reason: 'reconnect' | 'live' }): Promise<void> };
        try {
            await sync.syncChangesOnConnect({ reason: 'reconnect' });
            routeReads.length = 0;

            // Contiguous live progress is already covered by the existing Follow cursor proof.
            changes = [
                { cursor: 1, kind: 'account', entityId: 'workflow-run:run-progress-1', changedAt: 1,
                    hint: { workflowRun: { summary: null, attentionChanged: false, previousCursor: null } } },
                { cursor: 2, kind: 'account', entityId: 'workflow-run:run-progress-2', changedAt: 2,
                    hint: { workflowRun: { summary: null, attentionChanged: false, previousCursor: 0 } } },
            ];
            cursor = 2;
            await sync.syncChangesOnConnect({ reason: 'live' });
            expect(routeReads).toEqual([]);

            cursor = 3;
            changes = [ackChange(cursor, 'run-ack-contiguous', 2)];
            await sync.syncChangesOnConnect({ reason: 'live' });
            expect(routeReads).toEqual([]);

            // A coalesced write can hide an unseen Follow occurrence.
            changes = [
                { cursor: 5, kind: 'account', entityId: 'workflow-run:run-coalesced', changedAt: 5,
                    hint: { workflowRun: { summary: null, attentionChanged: false, previousCursor: 4 } } },
            ];
            cursor = 5;
            await sync.syncChangesOnConnect({ reason: 'live' });
            expect(routeReads).toEqual([exactRead('run-coalesced')]);
            routeReads.length = 0;

            cursor = 7;
            changes = [ackChange(cursor, 'run-ack-gap', 6)];
            await sync.syncChangesOnConnect({ reason: 'live' });
            expect(routeReads).toEqual([exactRead('run-ack-gap')]);
            routeReads.length = 0;

            // Attention, ordinary summaries, and unknown writes still reach Follow.
            changes = [
                { cursor: 8, kind: 'account', entityId: 'workflow-run:run-attention', changedAt: 8,
                    hint: { workflowRun: { summary: null, attentionChanged: true, previousCursor: 7 } } },
                { cursor: 9, kind: 'account', entityId: 'workflow-run:run-terminal', changedAt: 9,
                    hint: { workflowRun: { summary: { sourceArtifactId: null, automationId: null }, attentionChanged: false, previousCursor: 7 } } },
                { cursor: 10, kind: 'account', entityId: 'workflow-run:run-unhinted', changedAt: 10 },
            ];
            cursor = 10;
            await sync.syncChangesOnConnect({ reason: 'live' });
            expect(routeReads).toEqual(['run-attention', 'run-terminal', 'run-unhinted'].map(exactRead));
            routeReads.length = 0;

            followedOnReconnect = 'run-ack-reconnect';
            cursor = 11;
            changes = [ackChange(cursor, followedOnReconnect, 10)];
            await sync.syncChangesOnConnect({ reason: 'reconnect' });
            expect(routeReads).toEqual([exactRead('run-ack-reconnect')]);
        } finally {
            lifetime.abort();
            dispatcher.dispose();
            axiosPost.mockReset();
            await client.shutdown();
            clearActiveAccountSettingsSnapshot();
            if (previous) setActiveAccountSettingsSnapshot(previous);
        }
    });

    it('does not start Account-wide reconciliation for an enrolled Restricted Machine on connect, reconnect or live wakes', async () => {
        // Captured hosted-enrollment claim shape; the Home still verifies the bearer.
        const claims = { sub: 'managed-custodian', sid: 'managed-sign-in',
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
            restrictedMachine: { v: 1, homeId: 'managed-home', machineId: 'managed-machine',
                installationId: 'managed-installation', managedEnrollment: { managedId: 'managed-guest', requestId: 'scheduled-run' } } };
        const token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
        const machine: Machine = { id: 'managed-machine', encryptionMode: 'plain', metadata: null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
        bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());
        const requests: string[] = [];
        axiosGet.mockImplementation(async (url: string) => {
            requests.push(new URL(url).pathname);
            return { status: 403, data: { error: 'present_user_required' } };
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const client = new ApiMachineClient(token, machine);
        client.onConnectedServicesProjection(async () => {});
        const feed = client as unknown as {
            startChangesSyncWithRetry(input: { reason: 'connect' | 'reconnect' | 'live' }): void;
        };
        try {
            expect(await client.resolveAuthenticatedAccountId()).toBeNull();
            const boundary = (client as unknown as { machineRpcAdmissionBoundary: { resolveCustodianAccountId(signal?: AbortSignal): Promise<string | null> } }).machineRpcAdmissionBoundary;
            expect(await boundary.resolveCustodianAccountId()).toBe('managed-custodian');
            expect(requests).toEqual([]);
            for (const reason of ['connect', 'reconnect', 'live'] as const) {
                feed.startChangesSyncWithRetry({ reason });
                await vi.advanceTimersByTimeAsync(0);
                // Restricted guests consume admitted work, never the custodian's Account catalogs/feed.
                expect(requests).toEqual([]);
            }
        } finally {
            await client.shutdown();
            vi.useRealTimers();
        }
    });
});
