import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, account, accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, profileResponseGate, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

describe('sync AccountChange catch-up projection · Home lifetimes', () => {
    it('keeps the applied Account lifetime and in-flight reads through same-Home auth refreshes', async () => {
        await restoreTestAccount({ mountAuth: true });
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { getCurrentAuth } = await import('@/auth/context/currentAuth');
        const { serverFetch } = await import('./http/client');
        const { profileParse } = await import('./domains/profiles/profile');
        const { storage } = await import('./domains/state/storage');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const auth = getCurrentAuth();
        if (!lifetime || !auth) throw new Error('Restoration must establish the mounted Account');
        const requestIssued = createDeferred<void>();
        const releaseProfile = createDeferred<void>();
        profileResponseGate.mockImplementationOnce(async () => {
            requestIssued.resolve();
            await releaseProfile.promise;
        });
        const pendingProfile = serverFetch('/v1/account/profile', { method: 'GET' }, { retry: 'none' })
            .then(async response => profileParse(await response.json()));
        // Keep rejected transport promises observed while the held HTTP boundary is released.
        void pendingProfile.catch(() => undefined);
        try {
            await requestIssued.promise;
            await act(async () => {
                await auth.refreshFromActiveServer();
                await auth.refreshFromActiveServer();
                storage.getState().activateProfileScope({ ...lifetime.scope });
            });
            expect(captureActiveServerAccountScopeLifetime()).toBe(lifetime);
            expect(lifetime.isCurrent()).toBe(true);
            releaseProfile.resolve();
            await expect(pendingProfile).resolves.toMatchObject({ id: ACCOUNT_ID });
            expect(storage.getState().isDataReady).toBe(true);
        } finally {
            releaseProfile.resolve();
            await pendingProfile.catch(() => undefined);
        }
    });

    it('keeps mounted Account-mode disclosure through Settings and Connected Service changes', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { getAccountEncryptionModeCacheRevision } = await import('./api/account/apiAccountEncryptionMode');
        const { usePluginSurfaceAccountEncryptionMode } = await import('@/components/plugins/surfaces/pluginSurfaceContext');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !harness.credentials) throw new Error('Restoration must establish the Account');
        const credentials = harness.credentials;
        const disclosures: Array<ReturnType<typeof usePluginSurfaceAccountEncryptionMode>> = [];
        const hook = await renderHook(() => {
            const mode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: lifetime, credentials });
            disclosures.push(mode);
            return mode;
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' }));
            disclosures.length = 0;
            const revision = getAccountEncryptionModeCacheRevision();
            changesResponse.mockResolvedValueOnce({
                changes: [
                    { cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: { connectedServices: true } },
                    { cursor: 2, kind: 'account', entityId: 'self', changedAt: 2, hint: { settingsVersion: 1 } },
                ],
                nextCursor: '2',
            });
            await act(async () => {
                await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({ status: 'ok' });
            });
            expect(disclosures.every(disclosure => disclosure.status === 'ready' && disclosure.mode === 'plain')).toBe(true);
            expect(getAccountEncryptionModeCacheRevision()).toBe(revision);
            expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' });
            expect(harness.changesCursor).toBe('2');
            // A migration changes both Settings and mode. Its extra hint must
            // not be mistaken for an ordinary Settings write.
            disclosures.length = 0;
            changesResponse.mockResolvedValueOnce({
                changes: [{ cursor: 3, kind: 'account', entityId: 'self', changedAt: 3,
                    hint: { settingsVersion: 2, accountEncryptionTransitionId: 'transition-1' } }],
                nextCursor: '3',
            });
            await act(async () => {
                await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({ status: 'ok' });
            });
            expect(disclosures).toContainEqual({ status: 'loading' });
            expect(getAccountEncryptionModeCacheRevision()).toBeGreaterThan(revision);
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' }));
        } finally {
            await hook.unmount();
        }
    });

    it('publishes a fetched AccountChange and its kind to the Home whose cursor was read when focus changes in flight', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim();

        let releaseChanges!: () => void;
        const changesReleased = new Promise<void>((resolve) => {
            releaseChanges = resolve;
        });
        let markChangesStarted!: () => void;
        const changesStarted = new Promise<void>((resolve) => {
            markChangesStarted = resolve;
        });
        changesResponse.mockImplementationOnce(async () => {
            markChangesStarted();
            await changesReleased;
            return {
                status: 'ok' as const,
                changes: [{
                    cursor: 1,
                    kind: 'account' as const,
                    entityId: 'self',
                    changedAt: 1,
                    hint: null,
                }],
                nextCursor: '1',
            };
        });

        const observedWakes: Array<{
            serverId: string;
            entityIds?: readonly string[];
            sessionListQueryAffects?: boolean | 'structural';
        }> = [];
        const dispose = subscribeHomeAccountChange((event) => observedWakes.push(event));
        const catchUp = harness.resumeViaChanges({ accountId: ACCOUNT_ID });
        try {
            await changesStarted;
            const focusedServer = await upsertAndActivateServer({
                serverUrl: 'http://localhost:53289',
                scope: 'tab',
            });
            expect(focusedServer.id).not.toBe(sourceServerId);
            releaseChanges();

            await expect(catchUp).resolves.toMatchObject({ status: 'ok' });
            expect(observedWakes).toMatchObject([{
                serverId: sourceServerId,
                entityIds: ['self'],
                changeKinds: ['account'],
                // An unqualified self change can alter credential/Account currentness.
                sessionListQueryAffects: true,
            }]);
        } finally {
            releaseChanges();
            dispose();
            harness.disconnectServer();
        }
    });

    it('keeps an AccountChange refresh on the applied Home while another Home is staged', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const appliedSnapshot = getActiveServerSnapshot();
        const appliedServerId = String(appliedSnapshot.serverId ?? '').trim();
        changesResponse.mockResolvedValueOnce({
            status: 'ok' as const,
            changes: [{
                cursor: 1,
                kind: 'account' as const,
                entityId: 'self',
                changedAt: 1,
                hint: null,
            }],
            nextCursor: '1',
        });

        await upsertAndActivateServer({
            serverUrl: 'http://localhost:53289',
            scope: 'device',
        });
        const stagedSnapshot = getActiveServerSnapshot();
        expect(stagedSnapshot.serverId).not.toBe(appliedServerId);
        // Selecting a Home cannot grant its Account an applied runtime lifetime.
        expect(getActiveServerAccountScope()).toEqual({ serverId: appliedServerId, accountId: ACCOUNT_ID });

        const observedWakes: Array<{ serverId: string }> = [];
        const dispose = subscribeHomeAccountChange((event) => observedWakes.push(event));
        await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({
            status: 'ok',
        });

        expect(changesResponse).toHaveBeenCalledOnce();
        expect(observedWakes).toEqual([expect.objectContaining({ serverId: appliedServerId })]);
        dispose();
        harness.disconnectServer();
    });

    it.each([{ mode: 'plain', retained: false }, { mode: 'plain', retained: true }, { mode: 'e2ee', retained: true }] as const)(
        'refreshes a visible Home title from an omitted metadata push ($mode, retained Session: $retained)', async ({ mode, retained }) => {
        const sessionId = 'renamed-home-row';
        const { Encryption } = await import('./encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
        const { createSessionDisplayCrypto } = await import('./encryption/sessionDisplayCrypto');
        const secret = new Uint8Array(32).fill(61);
        const key = new Uint8Array(32).fill(71);
        const credentials = mode === 'e2ee' ? { token: ACCOUNT_TOKEN, secret: encodeBase64(secret) } : { token: ACCOUNT_TOKEN };
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        const author = await Encryption.create(secret);
        await author.initializeSessions(new Map([[sessionId, key]]));
        const cipher = author.getSessionEncryption(sessionId)!;
        const dataEncryptionKey = encodeBase64(await author.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }));
        const displayCrypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(mode, credentials), sessionMode: mode, accountMode: mode, credentials, sessionEncryption: cipher });
        const buildRow = async (version: number, title: string) => {
            const plain = createPlainSessionWithDisplayRecordFixture({ id: sessionId, metadataVersion: version,
                metadata: { path: '/rename', host: 'home', summary: { text: title, updatedAt: version } } });
            if (mode === 'plain') return plain;
            if (plain.ownerMetadata?.t !== 'plain' || plain.displayProjectionV1?.shared.t !== 'plain'
                || plain.displayProjectionV1.owner?.t !== 'plain') throw new Error('Expected plain fixture envelopes');
            return SessionCurrentProjectionRecordV1Schema.parse({ ...plain, encryptionMode: mode,
                metadata: await cipher.encryptRaw(JSON.parse(plain.metadata!)),
                agentState: plain.agentState ? await cipher.encryptRaw(JSON.parse(plain.agentState)) : null,
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
                    ownerMetadata: plain.ownerMetadata.v, randomBytes: length => new Uint8Array(length).fill(73) }),
                dataEncryptionKey,
                displayProjectionV1: { ...plain.displayProjectionV1,
                    shared: await displayCrypto.encodeSharedDisplay(plain.displayProjectionV1.shared.v.display),
                    owner: displayCrypto.encodeOwnerDisplay(plain.displayProjectionV1.owner.v.display) },
            });
        };
        let row = await buildRow(1, 'Before rename');
        const requests: string[] = [];
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${sessionId}`
            ? jsonResponse({ session: row, observationCursor: row.metadataVersion === 1 ? 0 : 9 }) : Response.json({}, { status: 404 }));
        await restoreTestAccount({ credentials, accountMode: mode, physicalRequest: (url) => {
            const path = new URL(url).pathname;
            requests.push(path);
            return mode === 'e2ee' && path === '/v1/account/encryption/currentness' ? Promise.resolve(jsonResponse(currentness)) : undefined;
        } });
        const runtime = syncRuntime;
        if (!runtime || !account) throw new Error('Expected restored Account');
        const { storage } = await import('./domains/state/storage');
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const { getSessionName } = await import('@/utils/sessions/sessionUtils');
        const serverId = account.serverId;
        await (runtime as unknown as {
            refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void>;
        }).refreshSessionListRowProjection(serverId, sessionId);
        const homeRow = () => storage.getState().sessionListRowsByServerId[serverId]![sessionId]!;
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        if (retained) {
            const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
            const releaseViewer = registerSessionRealtimeTranscriptConsumer(sessionId, serverId);
            try {
                await runtime.ensureSessionVisibleForMessageRoute(sessionId, { serverId,
                    hydrateMessages: false, includeTurnsProjection: false });
                expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(1);
            } finally { releaseViewer(); }
        }
        expect(getSessionName(homeRow())).toBe('Before rename');
        const release = retainVisibleSessionListSurfaces([{ serverId, sessionId }]);
        const { useSessionListRowRenderablesForItems } = await import('./store/hooks');
        const items = [{ type: 'session' as const, serverId, sessionId }];
        const hook = await renderHook(() => useSessionListRowRenderablesForItems(items));
        const renderedRow = () => [...hook.getCurrent().values()][0]!;
        expect(getSessionName(renderedRow())).toBe('Before rename');
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { sessionRuntimeObservations } = await import('./domains/session/sessionRuntimeObservation');
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => wakes.push(event));
        const wakeRuntime = runtime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const durableCursor = wakeRuntime.changesCursor;
        try {
            requests.length = 0;
            row = await buildRow(2, 'After rename');
            const socket = sockets.findLast(candidate => candidate.listenersAny().length > 0)!;
            await act(async () => {
                for (const listener of socket.listenersAny()) listener('update', { id: 'rename-hint', seq: 9, createdAt: 9,
                    body: { t: 'update-session', id: sessionId, metadataLayoutVersion: 1,
                        metadataDocument: 'omitted', metadataVersion: 2 } });
                await waitForHomeGovernance(() => expect(sessionRuntimeObservations.read({ serverId, sessionId })?.serverObservationCursor).toBe(9));
                await wakeRuntime.handleUpdate({ ...accountChangeWake('covered-rename'), body: { t: 'account-change',
                    changeKinds: ['session'], entityIds: [sessionId], sessionSystemRecords: [] } });
                await waitForHomeGovernance(() => expect(getSessionName(homeRow())).toBe('After rename'));
            });
            expect(wakes).toEqual([]);
            expect(wakeRuntime.changesCursor).toBe(durableCursor);
            await waitForHomeGovernance(() => expect(getSessionName(renderedRow())).toBe('After rename'));
            expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(retained ? 1 : undefined);
            expect(requests.filter(path => path === '/v2/sessions/read-batch')).toHaveLength(1);
            expect(requests).not.toContain('/v2/changes');
            expect(requests).not.toContain('/v2/sessions');
        } finally { unsubscribe(); release(); await hook.unmount(); }
    });
});
