import retained from '../../../../../../packages/protocol/fixtures/0.2-retained-session-layout0.json';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createDataKeyAccountEncryptionCurrentnessFixture, createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture,
    createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook } from '@/dev/testkit';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { SecretBoxEncryption } from '@/sync/encryption/encryptor';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { openSessionOwnerDisplayEnvelopeV1, openSessionSharedDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1, sealSessionOwnerDisplayEnvelopeV1,
    projectSessionDisplayV1} from '@happier-dev/protocol/sessions';
import { projectLegacySessionAccessCapabilitiesV1} from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
const { readSessionSnapshotsForAuthority, ensureSessionDisplayProjectionsForRead } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority');
const { serverFetch } = await import('@/sync/http/client');
const { loadSyncTuning } = await import('@/sync/runtime/syncTuning');
const initialState = storage.getState();
let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => { await homes?.dispose(); homes = undefined; storage.setState(initialState, true); });

it('acquires the 204 cold restored tab titles as one display demand without publishing full Sessions', async () => {
    const { sync } = await import('@/sync/syncEngine');
    const { resolveCompactAppDestinations, resolveDestinationRefFromHref, useDestinationInstanceTitles } =
        await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { isSessionListRowVisible, retainVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const records = Array.from({ length: 204 }, (_, index) => createPlainSessionCurrentProjectionRecordFixture({
        id: `restored-title-${index}`, active: false, metadataVersion: 7,
        metadata: { name: `Restored ${index}`, path: `/restored/${index}`, host: 'owner-host' },
    }));
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    for (const record of records) persisted.replaceSession(record.id, record);
    let listRestored = false;
    const transport = createSessionReadBatchHttpBoundary(request => {
        // Detail can name inactive Sessions that the ordinary page has not loaded.
        // The active route never includes those inactive records.
        if (request.path === '/v2/sessions/active' || (request.path === '/v2/sessions' && !listRestored)) {
            return createEmptyAccountBootstrapHttpResponse(request.path) ?? undefined;
        }
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://restored-title-demand.test',
        accountId: 'restored-title-demand', currentAccount: true }], route: request => transport.handle(request) });
    await homes.restoreActiveConnection();
    await sync.refreshSessions({ awaitSessionListHydration: true });
    const serverId = homes.homes.owner!.id;
    const warmRows = Array.from({ length: 27 }, (_, index) => createSessionListRenderableSessionFixture({
        id: `warm-title-${index}`, metadata: { name: `Warm ${index}`, path: `/warm/${index}`, host: 'owner-host' },
    }));
    storage.getState().applyServerScopedSessionListRows(serverId, warmRows, { source: 'rowOnly', mode: 'append' });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const entries = [...records, ...warmRows].map(record => {
        const ref = resolveDestinationRefFromHref(catalog, `/session/${record.id}?serverId=${encodeURIComponent(serverId)}`);
        if (!ref) throw new Error('Expected the registered Session destination');
        return { key: record.id, ref };
    });
    expect(records.every(record => !storage.getState().sessionListRowsByServerId[serverId]?.[record.id])).toBe(true);
    let fullPublications = 0;
    let rowPublications = 0;
    const unsubscribe = storage.subscribe((state, previous) => {
        if (state.sessions !== previous.sessions) fullPublications++;
        if (state.sessionListRowsByServerId !== previous.sessionListRowsByServerId) rowPublications++;
    });
    const batches = () => homes!.httpRequests.filter(request => request.path === '/v2/sessions/read-batch');
    const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
    try {
        expect(isSessionListRowVisible(records[0]!.id, serverId)).toBe(true);
        await vi.waitFor(() => expect(hook.getCurrent().get(records[203]!.id)).toBe('Restored 203'), { timeout: 20_000 });
        for (const [index, record] of records.entries()) expect(hook.getCurrent().get(record.id)).toBe(`Restored ${index}`);
        expect(hook.getCurrent().get('warm-title-26')).toBe('Warm 26');
        expect(fullPublications).toBe(0);
        expect(rowPublications).toBe(1);
        expect(persisted.writes).toEqual([]);
        expect(Object.keys(storage.getState().sessions)).toEqual([]);
        expect(batches()).toHaveLength(1);
        expect(batches()[0]!.body).toMatchObject({ sessionIds: records.map(record => record.id), includeTurns: false, includeMessages: false });
        const settledRows = storage.getState().sessionListRowsByServerId[serverId];
        await hook.rerender();
        expect(batches()).toHaveLength(1);
        expect(storage.getState().sessionListRowsByServerId[serverId]).toBe(settledRows);
        expect(rowPublications).toBe(1);
        listRestored = true;
        await sync.refreshSessions({ awaitSessionListHydration: true });
        expect(fullPublications).toBe(0);
        expect(Object.keys(storage.getState().sessions)).toEqual([]);
        expect(batches()).toHaveLength(1);
        const beforeRenameRows = storage.getState().sessionListRowsByServerId[serverId];
        const beforeRenamePublications = rowPublications;
        persisted.replaceSession(records[0]!.id, createPlainSessionCurrentProjectionRecordFixture({
            id: records[0]!.id, active: false, metadataVersion: 8,
            metadata: { name: 'Renamed restored title', path: '/restored/0', host: 'owner-host' },
        }));
        await sync.hydrateSessionListRows([{ serverId, sessionId: records[0]!.id }], { contentDemand: 'list-display' });
        await vi.waitFor(() => expect(hook.getCurrent().get(records[0]!.id)).toBe('Renamed restored title'));
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[records[1]!.id]).toBe(beforeRenameRows?.[records[1]!.id]);
        expect(fullPublications).toBe(0);
        expect(rowPublications - beforeRenamePublications).toBe(1);
        expect(batches()).toHaveLength(2);
        expect(batches()[1]!.body).toMatchObject({ sessionIds: [records[0]!.id] });
        const fullDemand = [{ serverId, sessionId: records[0]!.id }];
        const releaseFull = retainVisibleSessionListSurfaces(fullDemand);
        try {
            await sync.hydrateSessionListRows(fullDemand, { contentDemand: 'session' });
            expect(Object.keys(storage.getState().sessions)).toEqual([records[0]!.id]);
            expect(storage.getState().sessions[records[0]!.id]).toMatchObject({ id: records[0]!.id, serverId });
        } finally { releaseFull(); }
        expect(isSessionListRowVisible(records[0]!.id, serverId)).toBe(true);
    } finally { unsubscribe(); await hook.unmount(); }
    expect(isSessionListRowVisible(records[0]!.id, serverId)).toBe(false);
});

it('reads no idle Session bodies in a 3,391-Session Home and backfills a newly displayed row on demand', async () => {
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const { retainVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { sync } = await import('@/sync/syncEngine');
    // Account A's observed inventory size, with constructed upgraded rows
    // missing display sidecars and no mounted list or Session surface.
    const records = Array.from({ length: 3_391 }, (_, index) => createPlainSessionCurrentProjectionRecordFixture({
        id: `idle-display-${index}`, active: true, metadataVersion: 7,
        metadata: { name: `Session ${index}`, path: `/project/${index}`, host: 'owner-host' },
    }));
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    for (const record of records) persisted.replaceSession(record.id, record);
    const transport = createSessionReadBatchHttpBoundary(async request => {
        if (request.path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
        if (request.path === '/v2/sessions') {
            const response = persisted.handle(request.url)!;
            const { sessions } = await response.json();
            const page = sessions.slice(0, Number(request.url.searchParams.get('limit')) || 50);
            return Response.json({ sessions: page, hasNext: true, nextCursor: 'next-page' });
        }
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://idle-display-census.test',
        accountId: 'idle-display-census', currentAccount: true }], route: request => transport.handle(request) });
    await homes.restoreActiveConnection();
    await sync.refreshSessions({ awaitSessionListHydration: true });
    const batches = () => homes!.httpRequests.filter(request => request.path === '/v2/sessions/read-batch');
    expect.soft(batches().length).toBe(0);
    expect.soft(persisted.writes).toEqual([]);
    await sync.refreshSessions({ awaitSessionListHydration: true });
    expect(batches().length).toBe(0);
    expect(persisted.writes).toEqual([]);
    const address = { serverId: homes.homes.owner!.id, sessionId: records[0]!.id };
    const release = retainVisibleSessionListSurfaces([address]);
    try {
        await sync.hydrateSessionListRows([address]);
        await vi.waitFor(() => expect(persisted.writes).toEqual([address.sessionId]));
        for (const request of batches()) expect(request.body).toMatchObject({ sessionIds: [address.sessionId] });
        expect(storage.getState().sessionListRowsByServerId[address.serverId]?.[address.sessionId]?.metadata?.name).toBe('Session 0');
        const response = persisted.handle(new URL(`/v2/sessions/${address.sessionId}`, homes.homes.owner!.serverUrl));
        if (!response) throw new Error('Expected persisted display sidecar');
        expect((await response.json()).session.displayProjectionV1).toMatchObject({ sourceMetadataVersion: 8 });
    } finally { release(); }
    const demandedReads = batches().length;
    await sync.refreshSessions({ awaitSessionListHydration: true });
    expect(batches().length).toBe(demandedReads);
    expect(persisted.writes).toEqual([address.sessionId]);
});

it('reuses a cold list’s 90 snapshots without repairing display sidecars for offscreen results', async () => {
    const { readSessionBatchForAuthority } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const records = Array.from({ length: 90 }, (_, index) => createPlainSessionCurrentProjectionRecordFixture({
        id: `query-result-${index}`, metadataVersion: 7,
        metadata: { name: `Query result ${index}`, path: `/query/${index}`, host: 'owner-host' },
    }));
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    for (const record of records) persisted.replaceSession(record.id, record);
    const transport = createSessionReadBatchHttpBoundary(request => {
        if (request.path === '/v2/sessions') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
        if (request.path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://offscreen-query.test',
        accountId: 'offscreen-query', currentAccount: true }], route: request => transport.handle(request) });
    await homes.restoreActiveConnection();
    const serverId = homes.homes.owner!.id;
    const ids = records.map(record => record.id);
    await runWithServerRequestAuthorityForServerAccountScope({ serverId, activeRequest: serverFetch }, async authority => {
        const credentials = authority.context.credentials;
        if (!credentials) throw new Error('Expected the captured owner Account credentials');
        const parts = await readSessionBatchForAuthority({ authority, sessionIds: ids, accessProjectionVersion: 1,
            includeSnapshot: true, includeTurns: false, includeMessages: false, assertCurrent: () => {} });
        expect(parts.size).toBe(90);
        const prefetched = new Map([...parts].map(([id, part]) => {
            if (part.detail?.status !== 200) throw new Error(`Expected an admitted Session snapshot for ${id}`);
            return [id, { detail: part.detail, accessProjectionVersion: 1 }] as const;
        }));
        expect(await ensureSessionDisplayProjectionsForRead({ serverId, credentials, request: authority.request,
            prefetched, isCurrent: () => true })).toEqual({ status: 'satisfied' });
    });
    expect(persisted.writes).toHaveLength(0);
    expect(homes.httpRequests.filter(request => request.path === '/v2/sessions/read-batch').map(request => request.body))
        .toEqual([expect.objectContaining({ sessionIds: ids })]);
});

it('writes only the 50 owed legacy tuples in a mixed E2EE recovery batch and writes nothing on replay', async () => {
    const accountId = 'display-recovery';
    const secret = new Uint8Array(32).fill(23);
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    const rows = Array.from({ length: 100 }, (_, index) => {
        const id = `recovery-${index}`;
        return { id, metadata: { name: `Recovered ${index}`, path: `/recovery/${index}`, host: 'recovery-host' } };
    });
    const ciphertexts = await new SecretBoxEncryption(secret).encrypt(rows.map(row => row.metadata));
    for (const [index, row] of rows.entries()) {
        const { ownerMetadata: _ownerMetadata, ...base } = createPlainSessionCurrentProjectionRecordFixture({
            id: row.id, metadataVersion: 7, agentStateVersion: 4,
        });
        persisted.replaceSession(row.id, SessionCurrentProjectionRecordV1Schema.parse({
            ...base, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
            metadata: encodeBase64(ciphertexts[index]!, 'base64'),
        }));
    }
    const transport = createSessionReadBatchHttpBoundary(request => persisted.handle(request.url, {
        method: request.method, headers: request.headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }) ?? undefined);
    homes = await serveAccountHomes({
        homes: [{
            key: 'owner', serverUrl: 'https://display-recovery.test', accountId, currentAccount: true, accountMode: 'e2ee',
            credentials: { token: createServedHomeAccountToken(accountId, true), secret: encodeBase64(secret, 'base64url') },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        }],
        route: request => transport.handle(request),
    });
    const home = homes.homes.owner!;
    const acquire = (selected: typeof rows) => runWithServerRequestAuthorityForServerAccountScope({
        serverId: home.id, activeRequest: serverFetch,
    }, authority => readSessionSnapshotsForAuthority({
        authority, sessionIds: selected.map(row => row.id), includeTurns: false, awaitDisplayProjectionMaintenance: true,
    }));
    const patches = () => homes!.httpRequests.filter(request => request.method === 'PATCH');
    const readPersisted = async (id: string) => {
        const response = persisted.handle(new URL(`/v2/sessions/${id}`, home.serverUrl));
        if (!response) throw new Error('Expected the persisted recovery tuple');
        return SessionCurrentProjectionRecordV1Schema.parse((await response.json()).session);
    };
    const settled = rows.slice(0, 50);
    const owed = rows.slice(50);
    await acquire(settled);
    expect(patches()).toHaveLength(50);
    const before = await Promise.all(rows.map(row => readPersisted(row.id)));
    const opened = await acquire(rows);
    expect(patches().slice(50).map(request => request.path).sort())
        .toEqual(owed.map(row => `/v2/sessions/${row.id}`).sort());
    expect(patches().slice(50).every(request => (request.body as { mode?: unknown }).mode === 'owner_migration')).toBe(true);
    const after = await Promise.all(rows.map(row => readPersisted(row.id)));
    for (const [index, row] of rows.entries()) {
        expect(opened.get(row.id)).toMatchObject({ ok: true, snapshot: {
            displayProjectionMaintenance: { status: 'satisfied' }, session: { ownerMetadataView: row.metadata },
        } });
        if (index < settled.length) {
            expect(after[index]).toEqual(before[index]);
        } else {
            expect(before[index]).toMatchObject({ metadataVersion: 7, metadataLayoutVersion: 0 });
            expect(after[index]).toMatchObject({
                metadataVersion: 8, metadataLayoutVersion: 1,
                displayProjectionV1: { sourceMetadataVersion: 8 },
            });
        }
    }
    const replay = await acquire(rows);
    for (const row of rows) {
        expect(replay.get(row.id)).toMatchObject({ ok: true, snapshot: {
            displayProjectionMaintenance: { status: 'satisfied' }, session: { ownerMetadataView: row.metadata },
        } });
    }
    expect(patches()).toHaveLength(100);
    expect(await Promise.all(rows.map(row => readPersisted(row.id)))).toEqual(after);
});

it.each(['e2ee', 'plain'] as const)('opens a released encrypted Session on a %s Account', async accountMode => {
    const id = 'released-owner-backfill';
    const sealed = accountMode === 'plain';
    const accountId = 'retained-owner';
    const vector = retained.vectors.find(row => row.variant === 'dataKey');
    if (!vector) throw new Error('Expected the immutable 0.2 data-key vector');
    const { nativeAgentEnvironmentV1, dataKeyMetadata } = retained.nativeAgentEnvironment;
    const publicKey = new Uint8Array(Buffer.from(retained.recipientPublicKeyHex, 'hex'));
    const machineKey = new Uint8Array(Buffer.from(retained.recipientSecretKeyHex, 'hex'));
    const { ownerMetadata: _ownerMetadata, ...base } = createPlainSessionCurrentProjectionRecordFixture({
        id, metadataVersion: 11, agentStateVersion: 8,
    });
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    persisted.replaceSession(id, SessionCurrentProjectionRecordV1Schema.parse({
        ...base, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
        metadata: dataKeyMetadata, agentState: vector.agentState, dataEncryptionKey: vector.dataEncryptionKey,
    }));
    const transport = createSessionReadBatchHttpBoundary(request =>
        sealed && request.path === `/v2/sessions/${id}` && request.method === 'PATCH'
            ? Response.json({ error: 'invalid-params' }, { status: 400 })
            : persisted.handle(request.url, {
        method: request.method, headers: request.headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }) ?? undefined);
    homes = await serveAccountHomes({ homes: [{
        key: 'owner', serverUrl: 'https://released-owner-backfill.test', accountId, currentAccount: true, accountMode,
        credentials: { token: createServedHomeAccountToken(accountId, true), encryption: {
            publicKey: encodeBase64(publicKey, 'base64'), machineKey: encodeBase64(machineKey, 'base64'),
        }, ...(sealed ? { custody: 'historical' as const } : {}) },
        encryptionCurrentness: sealed ? undefined : () => createDataKeyAccountEncryptionCurrentnessFixture({ publicKey, machineKey }),
    }], route: request => transport.handle(request) });
    const home = homes.homes.owner!;
    // A readable key at the scoped boundary must never decide the Account's write mode.
    const retainedReader = sealed ? await Encryption.createFromContentKeyPair({ publicKey, machineKey }) : null;
    const open = () => runWithServerRequestAuthorityForServerAccountScope({ serverId: home.id, activeRequest: serverFetch },
        authority => readSessionSnapshotsForAuthority({
            authority: retainedReader ? { ...authority, context: { ...authority.context, encryption: retainedReader } } : authority,
            sessionIds: [id], includeTurns: true, awaitDisplayProjectionMaintenance: true,
        }));
    const patches = () => homes!.httpRequests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'PATCH');

    const opened = await open();
    expect(opened.get(id)).toMatchObject({ ok: true, snapshot: { session: {
        metadataLayoutVersion: 0, agentState: retained.agentState,
    } } });
    if (sealed) {
        expect((await open()).get(id)).toMatchObject({ ok: true, snapshot: { session: {
            metadataLayoutVersion: 0, agentState: retained.agentState,
        } } });
        expect.soft(patches()).toHaveLength(0);

        const writesBeforeRename = homes.httpRequests.filter(request => request.method === 'PATCH').length;
        onTestFinished(await installRealActionExecutorModuleLoader());
        const { executeSessionLifecycleAction } = await import('@/components/sessions/actions/sessionActionExecution');
        const result = await executeSessionLifecycleAction('session.title.set', id, { serverId: home.id }, 'New private title');
        expect.soft(result).toMatchObject({ success: false, code: 'encrypted_session_read_only', effectAttempted: false });
        expect.soft(result.message).toMatch(/encrypted.*read.only.*new session/i);
        expect(homes.httpRequests.filter(request => request.method === 'PATCH')).toHaveLength(writesBeforeRename);
        return;
    }
    expect(patches()).toEqual([expect.objectContaining({ body: expect.objectContaining({
        mode: 'owner_migration', source: {
            metadataLayoutVersion: 0, metadata: { version: 11, ciphertext: dataKeyMetadata },
            ownerMetadata: null, agentState: { version: 8, ciphertext: vector.agentState },
        },
    }) })]);
    const reopened = await open();
    expect(reopened.get(id)).toMatchObject({ ok: true, snapshot: { session: {
        metadataLayoutVersion: 1, metadataVersion: 12, agentState: retained.agentState,
        ownerMetadataView: { nativeAgentEnvironmentV1 },
    } } });
    const snapshot = reopened.get(id);
    if (!snapshot?.ok) throw new Error('Expected the reopened layout-one Session');
    expect(snapshot.snapshot.session.metadata).not.toHaveProperty('nativeAgentEnvironmentV1');
    expect(persisted.writes).toEqual([id]);
    expect(patches()).toHaveLength(1);
});

it.each(['default', 'read-only', 'plain-layout-0'] as const)('retains full Session content with %s tuple-maintenance demand', async demand => {
    const id = `full-${demand}`;
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    const metadata = { name: 'Private full Session', path: '/full/private', host: 'owner-host' };
    const { ownerMetadata, ...base } = createPlainSessionCurrentProjectionRecordFixture({
        id, metadataVersion: 7, agentStateVersion: 4, metadata,
    });
    persisted.replaceSession(id, SessionCurrentProjectionRecordV1Schema.parse({
        ...base,
        ...(demand === 'plain-layout-0'
            ? { metadataLayoutVersion: 0, metadata: JSON.stringify(metadata) }
            : { ownerMetadata }),
        agentState: JSON.stringify({ requests: {}, completedRequests: {} }),
    }));
    const transport = createSessionReadBatchHttpBoundary(request => persisted.handle(request.url, {
        method: request.method, headers: request.headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }) ?? undefined);
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: `https://display-${demand}.test`,
        accountId: `display-${demand}`, currentAccount: true }], route: request => transport.handle(request) });
    const result = await runWithServerRequestAuthorityForServerAccountScope({ serverId: homes.homes.owner!.id, activeRequest: serverFetch },
        authority => readSessionSnapshotsForAuthority({ authority, sessionIds: [id], includeTurns: false,
            awaitDisplayProjectionMaintenance: true,
            ...(demand === 'read-only' ? { includeMetadataTupleMutationSnapshot: false as const } : {}),
        }));
    const opened = result.get(id);
    expect(opened).toMatchObject({ ok: true, snapshot: { session: {
        ownerMetadataView: { name: 'Private full Session', path: '/full/private', host: 'owner-host' },
        agentState: { requests: {}, completedRequests: {} },
    } } });
    if (!opened?.ok) throw new Error('Expected admitted full Session');
    expect(opened.snapshot.displayProjectionMaintenance).toEqual(demand === 'read-only' ? undefined : { status: 'satisfied' });
    expect(persisted.writes).toEqual(demand === 'read-only' ? [] : [id]);
    if (demand === 'plain-layout-0') {
        expect(homes.requests.find(request => request.method === 'PATCH')?.body).toMatchObject({
            mode: 'owner_migration', source: { metadataLayoutVersion: 0 },
        });
    }
    expect(homes.requests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'PATCH'))
        .toHaveLength(demand === 'read-only' ? 0 : 1);
    expect(homes.requests.filter(request => request.path === '/v2/sessions/read-batch')).toHaveLength(1);
    expect(homes.requests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'GET')).toHaveLength(0);
});

it('returns the readable full Session before a held maintenance PATCH and completes maintenance after the reader releases its authority', async () => {
    const id = 'retained-first-open';
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    persisted.replaceSession(id, SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionCurrentProjectionRecordFixture({
        id, metadataVersion: 7, metadata: { name: 'Retained title', path: '/retained', host: 'host' },
    })));
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let patchStarted = false;
    const transport = createSessionReadBatchHttpBoundary(async request => {
        if (request.method === 'PATCH') { patchStarted = true; await held; }
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://display-first-open.test',
        accountId: 'display-first-open', currentAccount: true }], route: request => transport.handle(request) });
    let returned = false;
    const read = runWithServerRequestAuthorityForServerAccountScope({ serverId: homes.homes.owner!.id, activeRequest: serverFetch },
        authority => readSessionSnapshotsForAuthority({ authority, sessionIds: [id], includeTurns: false }))
        .then(result => { returned = true; return result; });
    try {
        await vi.waitFor(() => expect(patchStarted).toBe(true));
        await vi.waitFor(() => expect(returned).toBe(true));
        expect((await read).get(id)).toMatchObject({ ok: true, snapshot: { session: { ownerMetadataView: { name: 'Retained title' } } } });
        expect(persisted.writes).toEqual([]);
    } finally {
        release();
        await read;
        await vi.waitFor(() => expect(persisted.writes).toContain(id));
    }
});

it.each(['success', 'refused', 'unopenable-owner', 'read-only-principal'] as const)('backfills only through the captured full tuple and retains readable data after %s', async disposition => {
    const id = 'retained-owner-without-display';
    let source = SessionCurrentProjectionRecordV1Schema.parse({ ...createPlainSessionCurrentProjectionRecordFixture({ id,
        metadataVersion: 7, metadata: { name: 'Retained private title', path: '/retained/private', host: 'retained-host' } }),
        agentState: JSON.stringify({ requests: {}, completedRequests: {} }), agentStateVersion: 4 });
    if (disposition === 'unopenable-owner') {
        const projected = projectSessionDisplayV1({ sharedMetadata: SessionSharedMetadataV1Schema.parse(JSON.parse(source.metadata)) });
        const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'plain', display: projected.shared });
        if (!shared.ok) throw new Error('Expected actual shared display leaf');
        const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee',
            material: { type: 'legacy', secret: new Uint8Array(32).fill(19) },
            display: { v: 1, name: 'Old encrypted owner title' }, randomBytes: getRandomBytes });
        if (!owner.ok) throw new Error('Expected actual old owner display leaf');
        source = SessionCurrentProjectionRecordV1Schema.parse({ ...source, displayProjectionV1: {
            v: 1, sourceMetadataVersion: source.metadataVersion, metadataLayoutVersion: 1,
            shared: shared.envelope, owner: owner.envelope,
        } });
    }
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    persisted.replaceSession(id, source);
    const transport = createSessionReadBatchHttpBoundary(request => request.path === `/v2/sessions/${id}`
        && request.method === 'PATCH' && disposition === 'refused'
        ? Response.json({ error: 'Forbidden' }, { status: 403 })
        : persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined);
    const terminalToken = `header.${Buffer.from(JSON.stringify({ sub: 'display-backfill-owner',
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' }, tokenEpoch: 0 })).toString('base64url')}.signature`;
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://display-backfill-owner.test',
        accountId: 'display-backfill-owner', currentAccount: true,
        ...(disposition === 'read-only-principal' ? { credentials: { token: terminalToken } } : {}) }],
        route: request => transport.handle(request) });
    const home = homes.homes.owner!;
    const result = await runWithServerRequestAuthorityForServerAccountScope({ serverId: home.id, activeRequest: serverFetch }, authority =>
        readSessionSnapshotsForAuthority({ authority, sessionIds: [id], includeTurns: false, awaitDisplayProjectionMaintenance: true }));
    expect(result.get(id)).toMatchObject({ ok: true, snapshot: { session: { ownerMetadataView: {
        name: 'Retained private title', path: '/retained/private' } } } });
    expect(storage.getState().sessions[id]).toBeUndefined();
    const opened = result.get(id);
    if (!opened?.ok) throw new Error('Expected readable full snapshot');
    expect(opened.snapshot.displayProjectionMaintenance).toEqual(disposition === 'read-only-principal' ? undefined
        : disposition === 'refused' ? { status: 'deferred', cause: expect.objectContaining({ code: 'forbidden' }) }
        : { status: 'satisfied' });
    expect(homes.requests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'PATCH'))
        .toHaveLength(disposition === 'read-only-principal' ? 0 : 1);
    const response = persisted.handle(new URL(`/v2/sessions/${id}`, home.serverUrl));
    if (!response) throw new Error('Expected persisted owner tuple');
    const committed = SessionCurrentProjectionRecordV1Schema.parse((await response.json()).session);
    expect(committed.metadata).toBe(source.metadata);
    expect(committed.ownerMetadata).toEqual(source.ownerMetadata);
    expect(committed.agentState).toBe(source.agentState);
    expect(homes.requests.filter(request => request.path === '/v2/sessions/read-batch')).toHaveLength(1);
    expect(homes.requests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'GET')).toHaveLength(0);
    if (disposition === 'refused' || disposition === 'read-only-principal') {
        expect(committed).toEqual(source);
        return;
    }
    expect(persisted.writes).toEqual([id]);
    if (disposition === 'unopenable-owner') {
        expect(committed.displayProjectionV1?.shared).toEqual(source.displayProjectionV1?.shared);
    }
    expect(committed.displayProjectionV1).toMatchObject({ sourceMetadataVersion: committed.metadataVersion, metadataLayoutVersion: 1 });
    await expect(openSessionSharedDisplayEnvelopeV1({ sessionMode: 'plain', envelope: committed.displayProjectionV1?.shared }))
        .resolves.toMatchObject({ ok: true });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'plain', envelope: committed.displayProjectionV1?.owner }))
        .toMatchObject({ ok: true, display: { name: 'Retained private title', path: '/retained/private' } });
    const repeated = await runWithServerRequestAuthorityForServerAccountScope({ serverId: home.id, activeRequest: serverFetch }, authority =>
        readSessionSnapshotsForAuthority({ authority, sessionIds: [id], includeTurns: false, awaitDisplayProjectionMaintenance: true }));
    expect(repeated.get(id)?.ok).toBe(true);
    expect(persisted.writes).toEqual([id]);
    expect(homes.requests.filter(request => request.path === `/v2/sessions/${id}` && request.method === 'PATCH')).toHaveLength(1);
});

it.each(['recipient', 'owner-refused'] as const)('keeps actual %s full-read owner display maintenance distinct', async disposition => {
    const id = 'shared-recipient-without-owner-display';
    const ownerRecord = createPlainSessionCurrentProjectionRecordFixture({ id,
        metadataVersion: 7, agentStateVersion: 4,
        metadata: { path: '/private/not-shared', host: 'owner-host', summary: { text: 'Shared summary', updatedAt: 1 } } });
    const { ownerMetadata: _ownerMetadata, ...record } = ownerRecord;
    const source = disposition === 'owner-refused' ? ownerRecord : SessionCurrentProjectionRecordV1Schema.parse({ ...record,
        share: { accessLevel: 'edit', canApprovePermissions: false },
        effectiveAccess: { v: 1, level: 'edit',
            sources: [{ kind: 'team', teamId: 'shared-team', requiredByTeamPolicy: false }],
            capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'edit' }) } });
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    persisted.replaceSession(id, source);
    const transport = createSessionReadBatchHttpBoundary(request => {
        if (disposition === 'owner-refused' && request.method === 'PATCH' && request.path === `/v2/sessions/${id}`) {
            return Response.json({ error: 'Forbidden' }, { status: 403 });
        }
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'recipient', serverUrl: 'https://display-backfill-recipient.test',
        accountId: 'display-backfill-recipient', currentAccount: true }], route: request => transport.handle(request) });
    const home = homes.homes.recipient!;
    await runWithServerRequestAuthorityForServerAccountScope({ serverId: home.id, activeRequest: serverFetch }, async authority => {
        const full = (await readSessionSnapshotsForAuthority({ authority, sessionIds: [id], includeTurns: false, awaitDisplayProjectionMaintenance: true })).get(id);
        expect(full).toMatchObject(disposition === 'recipient' ? { ok: true, snapshot: { session: {
            access: { level: 'edit' }, ownerMetadataView: null, metadata: { summary: { text: 'Shared summary' } },
        } } } : { ok: true, snapshot: { displayProjectionMaintenance: { status: 'deferred', cause: { code: 'forbidden' } }, session: {
            access: { level: 'owner' }, ownerMetadataView: { path: '/private/not-shared' },
        } } });
        const credentials = authority.context.credentials;
        if (!credentials) throw new Error('Expected the captured recipient Account credentials');
        expect(await ensureSessionDisplayProjectionsForRead({ serverId: home.id, credentials,
            request: authority.request, sessionIds: [id], isCurrent: () => true })).toEqual(disposition === 'recipient'
            ? { status: 'satisfied' } : { status: 'deferred', cause: expect.objectContaining({ code: 'forbidden' }) });
    });
    expect(persisted.writes).toEqual([]);
    expect(storage.getState().sessions[id]).toBeUndefined();
});

it.each(['complete', 'cancel'] as const)('keeps declared maintenance PATCH work within the existing resume concurrency budget on %s', async disposition => {
    const limit = loadSyncTuning().resumeConcurrencyLimit;
    const ids = Array.from({ length: limit + 1 }, (_, index) => `budgeted-owner-${index}`);
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    for (const id of ids) persisted.replaceSession(id, SessionCurrentProjectionRecordV1Schema.parse(
        createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 7,
            metadata: { name: id, path: '/retained/private', host: 'retained-host' } })));
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let active = 0;
    let maximum = 0;
    const declaredPatches: string[] = [];
    const controller = new AbortController();
    const transport = createSessionReadBatchHttpBoundary(async request => {
        // The loaded Sync singleton runs its own list maintenance over these
        // served Sessions under its own budget; measure only the declared caller.
        if (request.method === 'PATCH' && request.signal === controller.signal) {
            declaredPatches.push(request.path);
            active++;
            maximum = Math.max(maximum, active);
            try { await held; }
            finally { active--; }
        }
        return persisted.handle(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
    });
    homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://display-backfill-budget.test',
        accountId: 'display-backfill-budget', currentAccount: true }], route: request => transport.handle(request) });
    const read = runWithServerRequestAuthorityForServerAccountScope({ serverId: homes.homes.owner!.id, activeRequest: serverFetch },
        authority => readSessionSnapshotsForAuthority({ authority, sessionIds: ids, includeTurns: false,
            awaitDisplayProjectionMaintenance: true,
            processingConcurrencyLimit: limit, signal: controller.signal }));
    try {
        await vi.waitFor(() => expect(active).toBeGreaterThanOrEqual(limit));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(maximum).toBeLessThanOrEqual(limit);
        if (disposition === 'cancel') controller.abort(new Error('maintenance caller cancelled'));
    } finally {
        release();
        if (controller.signal.aborted) await expect(read).rejects.toThrow('maintenance caller cancelled');
        else {
            const results = await read;
            expect([...results.values()].every(result => result.ok)).toBe(true);
        }
    }
    expect(declaredPatches).toHaveLength(disposition === 'cancel' ? limit : ids.length);
});
