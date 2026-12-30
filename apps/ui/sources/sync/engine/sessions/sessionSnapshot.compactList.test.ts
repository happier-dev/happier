import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, expect, it, vi } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { buildSessionListCacheEntriesFromRenderables } from '@/sync/domains/state/warmCacheAdapters';
import { createSessionFixture } from '@/dev/testkit';
import { V2SessionListResponseSchema, V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { buildSessionListRenderableFromSession, SESSION_LIST_DOCUMENT_ADMISSION } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildRenderableFromRowAndCache, fetchAndApplySessions } from './sessionSnapshot';
import { fetchAndApplySessionById } from './sessionById';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { readSessionByIdHttp } from './sessionByIdHttp';
import { flushActivityUpdates } from '@/sync/engine/socket/socket';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';

const initialState = storage.getState();
afterEach(() => { vi.restoreAllMocks(); storage.setState(initialState, true); });

it('keeps display hydration presence unknown until the Home sends activity', async () => {
    const serverId = 'presence-home';
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'display-presence', active: true });
    const readRow = () => storage.getState().sessionListRowsByServerId[serverId]?.[session.id];
    const applySessions: ReturnType<typeof storage.getState>['applySessions'] = values => storage.getState().applySessions(values);
    const opened = await fetchAndApplySessionById({
        serverId, sessionId: session.id, credentials: { token: 'fixture-token' },
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: { decryptEncryptionKey: async () => null, initializeSessions: async () => {}, getSessionEncryption: () => null },
        sessionDataKeys: new Map(), contentDemand: 'list-display', includeTurnsProjection: false,
        request: async () => Response.json({ session }),
        applySessions,
        applySessionListRows: entries => storage.getState().applyServerScopedSessionListRows(
            serverId, entries.map(entry => entry.row), { source: 'rowOnly', mode: 'append' },
        ),
        log: { log() {} },
    });
    expect(opened.ok).toBe(true);
    expect(readRow()?.active).toBe(true);
    expect(readRow()?.presence).toBeUndefined();
    expect(storage.getState().sessions[session.id]).toBeUndefined();

    flushActivityUpdates({
        sourceServerId: serverId, applySessions,
        updates: new Map([[session.id, { type: 'activity', id: session.id, active: true, activeAt: session.activeAt + 1 }]]),
    });
    await vi.waitFor(() => expect(readRow()?.presence).toBe('online'));
});

it('shares the ongoing compact-list Session parts with an exact reader using the Home’s access projection', async () => {
    const serverId = 'compact-batch-sharing-home';
    const credentials = { token: 'compact-batch-sharing-account' };
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
        features: createRootLayoutFeaturesResponse({ features: { sharing: { session: { enabled: true } } } }) } });
    const row = createPlainSessionCurrentProjectionRecordFixture({ id: 'compact-batch-shared' });
    const sibling = createPlainSessionCurrentProjectionRecordFixture({ id: 'compact-batch-sibling' });
    const rows = new Map([row, sibling].map(value => [value.id, value]));
    let batchStarted!: () => void;
    let releaseBatch!: () => void;
    const started = new Promise<void>(resolve => { batchStarted = resolve; });
    const gate = new Promise<void>(resolve => { releaseBatch = resolve; });
    const requests: { sessionIds: string[]; accessProjectionVersion?: number }[] = [];
    const request = async (path: string, init?: RequestInit) => {
        if (path !== '/v2/sessions/read-batch') {
            return Response.json({ sessions: [...rows.values()].map(createCompactSessionListRowFixture),
                nextCursor: null, hasNext: false });
        }
        const input = JSON.parse(String(init?.body));
        requests.push(input);
        batchStarted();
        await gate;
        return Response.json({ results: input.sessionIds.map((sessionId: string) => ({
            sessionId, detail: { status: 200, body: { session: rows.get(sessionId) } },
        })) });
    };
    const readTransport = { serverId, key: serverId, async read<T>(path: string, init: RequestInit | undefined,
        _options: unknown, consume: (response: Response) => Promise<T>) { return consume(await request(path, init)); } };
    const list = fetchAndApplySessions({ serverId, credentials, accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: null, sessionDataKeys: new Map(), requiredHydrationSessionIds: [...rows.keys()], request, readTransport,
        applySessions: () => {}, log: { log() {} } });
    await started;
    const exact = readSessionByIdHttp({ sessionId: row.id, serverId, token: credentials.token, request, readTransport,
        accessProjectionVersion: 1 });
    releaseBatch();
    const [listResult, exactResult] = await Promise.all([list, exact]);
    expect(exactResult.ok).toBe(true);
    expect(requests).toEqual([expect.objectContaining({ sessionIds: [row.id, sibling.id], accessProjectionVersion: 1 })]);
    expect(listResult.prefetchedFullSessionReads?.get(row.id)?.accessProjectionVersion).toBe(1);
});

it.each([
    { mode: 'e2ee', keyTransition: 'same-key', audience: 'shared' },
    { mode: 'e2ee', keyTransition: 'changed-key', audience: 'shared' },
    { mode: 'plain', keyTransition: 'same-key', audience: 'shared' },
    { mode: 'e2ee', keyTransition: 'same-key', audience: 'legacy-owner' },
] as const)('keeps $mode $audience Bot display custody across an exact offscreen read and compact refresh with $keyTransition', async ({ mode, keyTransition, audience }) => {
    const serverId = 'shared-bot-home';
    const id = 'shared-bot';
    const secret = new Uint8Array(32).fill(81);
    const key = new Uint8Array(32).fill(82);
    const credentials = mode === 'plain' ? { token: 'shared-bot-viewer' } : { token: 'shared-bot-viewer', secret: encodeBase64(secret) };
    const accountCurrentness = mode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
        : createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const encryption = await Encryption.create(secret);
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    if (mode === 'e2ee') await encryption.initializeSessions(new Map([[id, key]]), { serverId });
    const cipher = encryption.getSessionEncryption(id)!;
    const { ownerMetadata: _ownerMetadata, ...recipientBase } = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 7 });
    const metadata = { ...(audience === 'legacy-owner' ? { path: '/shared-bot', host: 'home' } : { v: 1 }),
        bot: { kind: 'bot' }, botFace: { seed: 'shared-bot-face' } };
    const level = audience === 'legacy-owner' ? 'owner' : 'view';
    let full = V2SessionRecordSchema.parse({ ...recipientBase,
        encryptionMode: mode,
        metadataLayoutVersion: audience === 'legacy-owner' ? 0 : 1,
        metadata: mode === 'plain' ? JSON.stringify(metadata) : await cipher.encryptRaw(metadata),
        dataEncryptionKey: mode === 'plain' ? null : encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
        share: audience === 'legacy-owner' ? null : { accessLevel: 'view', canApprovePermissions: false },
        effectiveAccess: { v: 1, level, sources: [], capabilities: createSessionAccessFixture(level).capabilities } });
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    const applySessions = (rows: Parameters<ReturnType<typeof storage.getState>['applySessions']>[0]) => storage.getState().applySessions(rows);
    let documentReads = 0;
    const refresh = (openDisplay: boolean) => fetchAndApplySessions({ serverId, credentials, accountCurrentness, encryption,
        sessionDataKeys: new Map(), contentDemand: openDisplay ? 'list-projection' : undefined,
        sessionListBackgroundHydrationMaxRows: 0,
        request: async path => path === '/v2/sessions/read-batch'
            ? (documentReads++, Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: full } } }] }))
            : Response.json({ sessions: [createCompactSessionListRowFixture(full)] }),
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions, log: { log() {} },
    });
    await refresh(true);
    expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[id]?.metadata?.botFace?.seed).toBe('shared-bot-face');
    expect(storage.getState().sessions[id]).toBeUndefined();
    if (keyTransition === 'changed-key') full = { ...full,
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(new Uint8Array(32).fill(83), { suite: 'legacy', purpose: 'session' })) };
    const exact = await fetchAndApplySessionById({ serverId, sessionId: id, credentials, encryption,
        fetchAccountCurrentness: async () => accountCurrentness,
        contentDemand: 'list-projection', includeTurnsProjection: false, sessionDataKeys: new Map(),
        prefetched: { detail: { status: 200, body: { session: full } } },
        request: async () => { throw new Error('Unexpected exact transport'); }, getCurrentSessionListRenderable: readRow,
        applySessionListRows: entries => storage.getState().applyServerScopedSessionListRows(serverId, entries.map(entry => entry.row), { source: 'rowOnly', mode: 'append' }),
        applySessions, log: { log() {} },
    });
    expect(exact.ok).toBe(true);
    documentReads = 0;
    await refresh(false);
    if (keyTransition === 'same-key') {
        expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[id]?.metadata?.botFace?.seed).toBe('shared-bot-face');
        expect(readRow(id)?.metadataVersion).toBe(7);
        expect(documentReads).toBe(0);
    } else {
        expect(readRow(id)?.metadata).toBeNull();
        expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[id]).toBeUndefined();
    }
    expect(storage.getState().sessions[id]).toBeUndefined();
});

it('keeps the last opened Session when background hydration fails without sending diagnostics to the error toast', async () => {
    const serverId = 'background-failure-home';
    let row = { id: 'background-failure', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'plain' as const, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 0,
        metadata: JSON.stringify({ path: '/background-failure', host: 'home', name: 'Last opened Session' }),
        agentState: null, dataEncryptionKey: null, share: null };
    const errorToast = vi.spyOn(console, 'error').mockImplementation(() => {});
    const diagnostics = vi.spyOn(console, 'info').mockImplementation(() => {});
    const failure = new Error('Background scheduling failed');
    const refresh = (background: boolean, fail = false) => fetchAndApplySessions({
        serverId, credentials: { token: 'background-failure-account' },
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), encryption: null, sessionDataKeys: new Map(),
        requiredHydrationSessionIds: background ? [] : [row.id], awaitSessionListHydration: !background,
        sessionListEagerHydrationCount: 1,
        // Scheduling is an OS boundary; keep snapshot parsing, hydration and publication real.
        sessionListBackgroundHydrationYield: async () => { if (fail) throw failure; },
        request: async path => path === '/v2/sessions/read-batch'
            ? Response.json({ results: [{ sessionId: row.id, detail: { status: 200, body: { session: row } } }] })
            : Response.json({ sessions: [createCompactSessionListRowFixture(row)] }),
        getExistingSession: id => storage.getState().sessions[id],
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    await refresh(false);
    const retained = storage.getState().sessions[row.id];
    expect(retained?.metadata?.name).toBe('Last opened Session');
    row = { ...row, seq: 2, updatedAt: 2, metadataVersion: 2,
        metadata: JSON.stringify({ path: '/background-failure', host: 'home', name: 'Refreshed Session' }) };
    await refresh(true, true);
    await vi.waitFor(() => expect(errorToast.mock.calls.length + diagnostics.mock.calls.length).toBeGreaterThan(0));
    expect(errorToast).not.toHaveBeenCalled();
    expect(diagnostics).toHaveBeenCalledWith(expect.stringContaining('sessionsSnapshot'), failure);
    expect(storage.getState().sessions[row.id]?.metadata).toBe(retained?.metadata);
    expect(storage.getState().sessions[row.id]?.metadataVersion).toBe(1);
    // The existing explicit refresh can still recover and publish the new document.
    await refresh(false);
    expect(storage.getState().sessions[row.id]?.metadata?.name).toBe('Refreshed Session');
});

it.each(['e2ee', 'plain'] as const)('preserves an opened Agent-state document when newer metadata opens but %s Agent-state cannot open', async encryptionMode => {
    const errorToast = vi.spyOn(console, 'error').mockImplementation(() => {});
    const diagnostics = vi.spyOn(console, 'info').mockImplementation(() => {});
    const serverId = 'partial-state-home';
    const id = 'partial-state';
    const secret = new Uint8Array(32).fill(51);
    const key = new Uint8Array(32).fill(52);
    const credentials = { token: 'partial-state-account', secret: encodeBase64(secret) };
    const accountCurrentness = encryptionMode === 'plain'
        ? createPlainAccountEncryptionCurrentnessFixture()
        : createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const encryption = await Encryption.create(secret);
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    if (encryptionMode === 'e2ee') await encryption.initializeSessions(new Map([[id, key]]), { serverId });
    const reader = encryption.getSessionEncryption(id)!;
    const oldState = { requests: { retained: { tool: 'Bash', arguments: { command: 'git status' }, createdAt: 1 } } };
    const full = { id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 1,
        metadata: encryptionMode === 'plain' ? JSON.stringify({ path: '/partial-state', host: 'home', name: 'Original metadata' })
            : await reader.encryptRaw({ path: '/partial-state', host: 'home', name: 'Original metadata' }),
        agentState: encryptionMode === 'plain' ? JSON.stringify(oldState) : await reader.encryptRaw(oldState),
        dataEncryptionKey: encryptionMode === 'plain' ? null : encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
        share: null, pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0 };
    const getExistingSession = (sessionId: string) => storage.getState().sessions[sessionId];
    const getCurrentSessionListRenderable = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    const initial = await fetchAndApplySessionById({ serverId, sessionId: id, credentials, accountCurrentness, encryption,
        sessionDataKeys: new Map(), includeTurnsProjection: false, prefetched: { detail: { status: 200, body: { session: full } } },
        request: async () => { throw new Error('Unexpected exact transport'); }, getExistingSession,
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(initial.ok).toBe(true);
    const retainedState = getExistingSession(id)!.agentState;
    const wrongCipher = await encryption.openEncryption(new Uint8Array(32).fill(53));
    const fresh = { ...full, metadataVersion: 2, agentStateVersion: 2,
        metadata: encryptionMode === 'plain' ? JSON.stringify({ path: '/partial-state', host: 'home', name: 'Fresh metadata' })
            : await reader.encryptRaw({ path: '/partial-state', host: 'home', name: 'Fresh metadata' }),
        agentState: encryptionMode === 'plain' ? '{' : encodeBase64((await wrongCipher.encrypt([{}]))[0]!) };
    await fetchAndApplySessions({ serverId, credentials, accountCurrentness, encryption, sessionDataKeys: new Map(),
        requiredHydrationSessionIds: [id], awaitSessionListHydration: true,
        request: async path => path === '/v2/sessions/read-batch'
            ? Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: fresh } } }] })
            : Response.json({ sessions: [createCompactSessionListRowFixture(fresh)] }),
        getExistingSession, getCurrentSessionListRenderable,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(getExistingSession(id)?.metadata?.name).toBe('Fresh metadata');
    expect(getExistingSession(id)?.agentState).toBe(retainedState);
    expect(getExistingSession(id)?.agentStateVersion).toBe(1);
    expect(getCurrentSessionListRenderable(id)?.hasPendingPermissionRequests).toBe(true);
    expect(errorToast).not.toHaveBeenCalled();
    expect(diagnostics).toHaveBeenCalledWith(expect.stringContaining('sessionsSnapshot'));
});

it('does not let an older failed display open lock a newer admitted display', async () => {
    const serverId = 'display-failure-home';
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: 'display-failure-account', secret: encodeBase64(secret) };
    const accountCurrentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const ownerEnvelope = (materialSecret: Uint8Array, name: string) => sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret: materialSecret },
        ownerMetadata: { v: 1, workspace: { name, path: '/display-failure', host: 'localhost' } },
        randomBytes: length => new Uint8Array(length).fill(3),
    });
    const old = { ...createPlainSessionCurrentProjectionRecordFixture({ id: 'display-failure', metadataVersion: 1,
        metadata: { path: '/display-failure', name: 'Old owner', host: 'localhost' } }),
        metadata: JSON.stringify({ v: 1, summary: { text: 'Old shared title', updatedAt: 1 } }),
        ownerMetadata: ownerEnvelope(new Uint8Array(32).fill(18), 'Unreadable old owner') };
    const fresh = { ...old, metadataVersion: 2,
        metadata: JSON.stringify({ v: 1, summary: { text: 'Fresh shared title', updatedAt: 2 } }),
        ownerMetadata: ownerEnvelope(secret, 'Fresh owner') };
    const encryption = await Encryption.create(secret);
    let batchStarted!: () => void;
    let releaseBatch!: () => void;
    const started = new Promise<void>(resolve => { batchStarted = resolve; });
    const gate = new Promise<void>(resolve => { releaseBatch = resolve; });
    const getCurrentSessionListRenderable = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    const refreshing = fetchAndApplySessions({ serverId, credentials, accountCurrentness, encryption,
        contentDemand: 'list-projection', sessionDataKeys: new Map(),
        request: async path => {
            if (path !== '/v2/sessions/read-batch') return Response.json({ sessions: [createCompactSessionListRowFixture(old)] });
            batchStarted(); await gate;
            return Response.json({ results: [{ sessionId: old.id, detail: { status: 200, body: { session: old } } }] });
        },
        getCurrentSessionListRenderable,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    await started;
    const opened = await fetchAndApplySessionById({ serverId, sessionId: fresh.id, credentials, accountCurrentness,
        encryption, sessionDataKeys: new Map(), includeTurnsProjection: false,
        prefetched: { detail: { status: 200, body: { session: fresh } } },
        request: async () => { throw new Error('Unexpected exact transport'); },
        getCurrentSessionListRenderable, getExistingSession: id => storage.getState().sessions[id],
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(opened.ok).toBe(true);
    expect(getCurrentSessionListRenderable(old.id)?.metadata?.name).toBe('Fresh owner');
    releaseBatch(); await refreshing;
    expect(getCurrentSessionListRenderable(old.id)).toMatchObject({ metadataVersion: 2,
        metadata: { name: 'Fresh owner' }, encryptedContentAvailability: 'ready' });
    expect(getCurrentSessionListRenderable(old.id)?.metadataUnavailable).not.toBe(true);
    expect(storage.getState().sessions[old.id]?.metadataVersion).toBe(2);
});

it('does not publish display documents opened after their encryption generation retires', async () => {
    const serverId = 'display-generation-home';
    const secret = new Uint8Array(32).fill(31);
    const encryption = await Encryption.create(secret);
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    const key = new Uint8Array(32).fill(41);
    const cipher = await encryption.openEncryption(key);
    const [metadata] = await cipher.encrypt([{ path: '/retired-display', host: 'home', name: 'Retired document' }]);
    const full = { id: 'retired-display', seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 0,
        metadata: encodeBase64(metadata!), agentState: null, dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })), share: null };
    let releaseOpen!: () => void;
    let openingStarted!: () => void;
    const openGate = new Promise<void>(resolve => { releaseOpen = resolve; });
    const started = new Promise<void>(resolve => { openingStarted = resolve; });
    const initialize = encryption.initializeSessions.bind(encryption);
    vi.spyOn(encryption, 'initializeSessions').mockImplementation(async (...args) => {
        const scope = await initialize(...args);
        const reader = encryption.getSessionEncryption(full.id)!;
        const open = reader.decryptMetadata.bind(reader);
        // Delay the genuine cryptographic boundary while its owning generation changes.
        vi.spyOn(reader, 'decryptMetadata').mockImplementation(async (...openArgs) => {
            openingStarted(); await openGate; return open(...openArgs);
        });
        return scope;
    });
    const { metadata: _metadata, agentState: _agentState, ...scalars } = full;
    const refreshing = fetchAndApplySessions({ serverId, credentials: { token: 'display-account', secret: encodeBase64(secret) },
        contentDemand: 'list-projection', encryption, sessionDataKeys: new Map(), request: async path => path === '/v2/sessions/read-batch'
            ? Response.json({ results: [{ sessionId: full.id, detail: { status: 200, body: { session: full } } }] })
            : Response.json({ sessions: [{ ...scalars, documents: 'omitted', metadataAudience: 'owner', agentStateDocument: 'omitted' }] }),
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    await started;
    encryption.removeSessionEncryption(full.id);
    releaseOpen();
    await refreshing;
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[full.id]?.metadata).toBeNull();
    expect(storage.getState().sessions[full.id]).toBeUndefined();
});

it('opens demanded legacy owner content without fabricating a transferable Session key', async () => {
    const serverId = 'legacy-owner-demand-home';
    const id = 'legacy-owner-demand';
    const secret = new Uint8Array(32).fill(61);
    const credentials = { token: 'legacy-owner-demand', secret: encodeBase64(secret) };
    const encryption = await Encryption.create(secret);
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    await encryption.initializeSessions(new Map([[id, null]]), { serverId });
    const cipher = encryption.getSessionEncryption(id)!;
    const full = V2SessionRecordSchema.parse({ id, seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'e2ee', metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 0,
        metadata: await cipher.encryptRaw({ path: '/legacy-owner', host: 'home', name: 'Legacy owner' }),
        agentState: null, dataEncryptionKey: null, share: null });
    const sessionDataKeys = new Map<string, Uint8Array>();
    const keyOpens = vi.spyOn(encryption, 'decryptEncryptionKeys');
    await fetchAndApplySessions({ serverId, credentials, encryption, sessionDataKeys,
        accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        requiredHydrationSessionIds: [id], awaitSessionListHydration: true,
        request: async path => path === '/v2/sessions/read-batch'
            ? Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: full } } }] })
            : Response.json({ sessions: [createCompactSessionListRowFixture(full)] }),
        getExistingSession: sessionId => storage.getState().sessions[sessionId],
        getCurrentSessionListRenderable: sessionId => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect(storage.getState().sessions[id]?.metadata).toMatchObject({ name: 'Legacy owner', path: '/legacy-owner' });
    expect(storage.getState().sessions[id]?.encryptedContentAvailability).toBe('ready');
    expect(sessionDataKeys.has(id)).toBe(false);
    expect(keyOpens.mock.calls.length).toBe(0);
});

it('reuses documents opened by the authoritative full reader on the next compact refresh', async () => {
    const serverId = 'exact-open-home';
    const credentials = { token: 'exact-open-account' };
    const accountCurrentness = createPlainAccountEncryptionCurrentnessFixture();
    const full = { id: 'exact-open', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'plain' as const, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 0,
        metadata: JSON.stringify({ path: '/exact', host: 'home', name: 'Exact reader label' }),
        agentState: null, dataEncryptionKey: null, share: null };
    const getExistingSession = (id: string) => storage.getState().sessions[id];
    const result = await fetchAndApplySessionById({ serverId, sessionId: full.id, credentials, accountCurrentness,
        encryption: await Encryption.create(new Uint8Array(32).fill(7)), sessionDataKeys: new Map(), includeTurnsProjection: false,
        prefetched: { detail: { status: 200, body: { session: full } } }, request: async () => { throw new Error('Unexpected transport'); },
        getExistingSession, applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(result.ok).toBe(true);
    // A full Session retained from before this reader issued custody has identical ordinary
    // fields. Reopening it must still install the witness through the real store comparator.
    const { [SESSION_LIST_DOCUMENT_ADMISSION]: _oldAdmission, ...retainedSession } = storage.getState().sessions[full.id]!;
    storage.setState({ sessions: { ...storage.getState().sessions, [full.id]: retainedSession } });
    await fetchAndApplySessionById({ serverId, sessionId: full.id, credentials, accountCurrentness,
        encryption: await Encryption.create(new Uint8Array(32).fill(7)), sessionDataKeys: new Map(), includeTurnsProjection: false,
        prefetched: { detail: { status: 200, body: { session: full } } }, request: async () => { throw new Error('Unexpected transport'); },
        getExistingSession, applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    const { metadata: _metadata, agentState: _agentState, ...scalars } = full;
    let bodyReads = 0;
    await fetchAndApplySessions({ serverId, credentials, accountCurrentness, encryption: null, sessionDataKeys: new Map(),
        requiredHydrationSessionIds: [full.id], awaitSessionListHydration: true,
        request: async path => path === '/v2/sessions/read-batch' ? (bodyReads++, Response.json({ results: [{ sessionId: full.id,
            detail: { status: 200, body: { session: full } } }] }))
            : Response.json({ sessions: [{ ...scalars, documents: 'omitted', metadataAudience: 'owner', agentStateDocument: 'omitted' }] }),
        getExistingSession, getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} } });
    expect(bodyReads).toBe(0);
    expect(storage.getState().sessions[full.id]?.metadata?.name).toBe('Exact reader label');
});

it('batches missing ordinary display documents even when no full Session hydration is demanded', async () => {
    const serverId = 'cold-ordinary-home';
    const full = { id: 'cold-ordinary', seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'plain' as const, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 0,
        metadata: JSON.stringify({ path: '/cold', host: 'home', name: 'Cold ordinary label',
            agentRuntimeCapabilitiesV1: { backend: { session: { media: { acceptsImageInput: { supported: false } } } } },
        }),
        agentState: null, dataEncryptionKey: null, share: null };
    const { metadata: _metadata, agentState: _agentState, ...scalars } = full;
    const body = V2SessionListResponseSchema.parse({ sessions: [{ ...scalars, documents: 'omitted',
        metadataAudience: 'owner', agentStateDocument: 'omitted' }] });
    let bodyReads = 0;
    // A missing display document is not demand: this fixture represents a displayed label.
    const release = retainVisibleSessionListSurfaces([{ serverId, sessionId: full.id }], 'list-display');
    try {
        await fetchAndApplySessions({ serverId, credentials: { token: 'cold-ordinary-account' },
            accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), encryption: null, sessionDataKeys: new Map(),
            request: async (path) => path === '/v2/sessions/read-batch' ? (bodyReads++, Response.json({ results: [{ sessionId: full.id,
                detail: { status: 200, body: { session: full } } }] })) : Response.json(body),
            sessionListBackgroundHydrationMaxRows: 0,
            getExistingSession: () => null,
            getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
            applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
            applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
            applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
        });
        expect(bodyReads).toBe(1);
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[full.id]?.metadata?.name).toBe('Cold ordinary label');
        expect(storage.getState().sessionListRowsByServerId[serverId]?.[full.id]?.imageInputAvailability)
            .toEqual({ available: false, reason: 'image_input_unsupported' });
        expect(storage.getState().sessions[full.id]).toBeUndefined();
    } finally { release(); }
});

it('preserves a known encrypted Session across a plain list observation', async () => {
    const serverId = 'retained-mode-home';
    const credentials = { token: 'retained-mode-account' };
    const previous = buildSessionListRenderableFromSession(createSessionFixture({
        id: 'retained-mode-session', serverId, encryptionMode: 'e2ee',
    }));
    storage.getState().applyServerScopedSessionListRows(serverId, [previous], { source: 'rowOnly', mode: 'replace' });
    const row = createPlainSessionCurrentProjectionRecordFixture({ id: previous.id });
    const request = vi.fn(async () => Response.json({
        sessions: [createCompactSessionListRowFixture(row)], hasNext: false,
    }));
    const openKeys = vi.fn(async (values: readonly string[]) => values.map(() => null));
    await fetchAndApplySessions({
        serverId, credentials, accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        contentDemand: 'list-projection', request,
        encryption: { decryptEncryptionKeys: openKeys, initializeSessions: async () => {}, removeSessionEncryption: () => {}, getSessionEncryption: () => null },
        sessionDataKeys: new Map(),
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessions: () => {}, log: { log() {} },
    });
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[row.id]?.encryptionMode).toBe('e2ee');
    expect(request).toHaveBeenCalledTimes(1);
    expect(openKeys).not.toHaveBeenCalled();
});

it('withdraws retained owner display at the real store when a compact row changes key', () => {
    const serverId = 'compact-audience-home';
    const previous = buildSessionListRenderableFromSession({ ...createSessionFixture({ id: 'audience-row',
        metadata: { path: '/owner-private', host: 'private-host', name: 'Owner private title' }, metadataVersion: 1,
        metadataLayoutVersion: 0, agentStateVersion: 1 }),
        [SESSION_LIST_DOCUMENT_ADMISSION]: { scope: 'scope', encryptionMode: 'e2ee', metadataLayoutVersion: 0,
            dataEncryptionKey: 'owner-key', metadataAudience: 'owner' } });
    storage.getState().applyServerScopedSessionListRows(serverId, [previous], { source: 'rowOnly', mode: 'replace' });
    const row = { id: previous.id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0, metadataVersion: 1, agentStateVersion: 1,
        dataEncryptionKey: null, documents: 'omitted' as const, metadataAudience: 'owner' as const,
        agentStateDocument: 'omitted' as const, share: null };
    const admittedRow = V2SessionListResponseSchema.parse({ sessions: [row] }).sessions[0]!;
    const next = buildRenderableFromRowAndCache(admittedRow, { token: 'same-account' }, undefined, undefined, null, previous,
        { owner: 'scope', shared: 'scope' });
    storage.getState().applyServerScopedSessionListRows(serverId, [next], { source: 'rowOnly', mode: 'replace' });
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[previous.id]?.metadata).toBeNull();
});

it('does not admit an unscoped persisted display as current content or full-document readiness', async () => {
    const serverId = 'persisted-compact-home';
    const row = { id: 'persisted-display', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        archivedAt: null, encryptionMode: 'plain' as const, metadataLayoutVersion: 0, metadataVersion: 1,
        agentStateVersion: 10, dataEncryptionKey: null, share: null, documents: 'omitted', metadataAudience: 'owner',
        agentStateDocument: 'omitted', pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 };
    const cache = { sessionId: row.id, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, archivedAt: null,
        metadataVersion: 1, agentStateVersion: 1, metadataLayoutVersion: 0, encryptionMode: 'plain' as const,
        encryptedContentAvailability: 'ready' as const, path: '/persisted', name: 'Persisted name',
        dataEncryptionKey: null, metadataAudience: 'owner' as const };
    let reads = 0;
    await fetchAndApplySessions({ serverId, credentials: { token: 'persisted-account' },
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), encryption: null, sessionDataKeys: new Map(),
        contentDemand: 'list-projection', activeSessionIds: [row.id], cachedSessionListEntries: { [row.id]: cache },
        request: async (path) => { if (path === '/v2/sessions/read-batch') reads += 1;
            return path === '/v2/sessions/read-batch' ? Response.json({ results: [{ sessionId: row.id,
                detail: { status: 503, body: { error: 'unavailable' } } }] })
                : Response.json({ sessions: [row], nextCursor: null, hasNext: false }); },
        getExistingSession: () => null,
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect(reads).toBe(1);
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[row.id]?.metadata).toBeNull();
    expect(storage.getState().sessions[row.id]).toBeUndefined();
});

it('reuses 1000 admitted warm displays and batches only changed document demand without replacing full documents', async () => {
    const serverId = 'compact-home';
    const rows = Array.from({ length: 1000 }, (_, index) => ({
        id: `compact-${index}`, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        archivedAt: null, encryptionMode: 'plain' as const, metadataLayoutVersion: 0,
        metadata: JSON.stringify({ path: `/compact/${index}`, host: 'home', name: `Session ${index}` }),
        metadataVersion: 1, agentState: null as string | null, agentStateVersion: 0, dataEncryptionKey: null,
        share: null, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
    }));
    const batches: string[][] = [];
    const refresh = (listProjection = false) => fetchAndApplySessions({
        serverId, credentials: { token: 'compact-account' }, accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: null, sessionDataKeys: new Map(), sessionListPageSize: 200, sessionListMaxPages: 5,
        requiredHydrationSessionIds: listProjection ? undefined : rows.map(row => row.id), awaitSessionListHydration: true,
        ...(listProjection ? { contentDemand: 'list-projection' as const } : {}),
        request: async (path, init) => {
            if (path === '/v2/sessions/read-batch') {
                const input = JSON.parse(String(init.body));
                expect(input).toMatchObject({ includeSnapshot: true, includeTurns: false, includeMessages: false });
                batches.push(input.sessionIds);
                return Response.json({ results: input.sessionIds.map((sessionId: string) => ({ sessionId,
                    detail: { status: 200, body: { session: rows.find(row => row.id === sessionId) } } })) });
            }
            const offset = Number(new URL(path, 'https://home.invalid').searchParams.get('cursor') ?? 0);
            return Response.json({ sessions: rows.slice(offset, offset + 200).map(({ metadata, agentState, ...row }) => ({
                ...row, documents: 'omitted', metadataAudience: 'owner', agentStateDocument: 'omitted',
            })), nextCursor: offset + 200 < rows.length ? String(offset + 200) : null, hasNext: offset + 200 < rows.length });
        },
        getExistingSession: id => storage.getState().sessions[id],
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        cachedSessionListEntries: buildSessionListCacheEntriesFromRenderables(storage.getState().sessionListRowsByServerId[serverId] ?? {}),
        applySessionListRenderables: values => storage.getState().applyServerScopedSessionListRows(serverId, values, { source: 'rowOnly', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: values => storage.getState().applySessions(values), log: { log() {} },
    });
    await refresh();
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(1000);
    const opened = storage.getState().sessions['compact-0']!;
    expect(opened.metadata?.name).toBe('Session 0');
    batches.length = 0;
    await refresh();
    expect(batches).toEqual([]);
    expect(storage.getState().sessions['compact-0']?.metadata).toBe(opened.metadata);
    rows[0] = { ...rows[0]!, metadataVersion: 2, metadata: JSON.stringify({ path: '/compact/0', host: 'home', name: 'Renamed session' }) };
    await refresh();
    expect(batches).toEqual([['compact-0']]);
    expect(storage.getState().sessions['compact-0']?.metadata?.name).toBe('Renamed session');
    expect(storage.getState().sessions['compact-1']?.metadataVersion).toBe(1);
    batches.length = 0;
    rows[1] = { ...rows[1]!, agentStateVersion: 2 };
    await refresh(true);
    expect(batches).toEqual([]);
    expect(storage.getState().sessions['compact-1']?.agentStateVersion).toBe(0);
    expect(storage.getState().sessionListRowsByServerId[serverId]?.['compact-1']?.agentStateVersion).toBe(0);
    rows[1] = { ...rows[1]!, agentStateVersion: 3, pendingPermissionRequestCount: 1,
        agentState: JSON.stringify({ requests: { approve: { tool: 'Bash', kind: 'permission',
            arguments: { command: 'git status' }, createdAt: 2 } } }) };
    rows[2] = { ...rows[2]!, agentStateVersion: 1, pendingPermissionRequestCount: 1 };
    await refresh(true);
    expect(batches).toEqual([['compact-1', 'compact-2']]);
    expect(storage.getState().sessionListRowsByServerId[serverId]?.['compact-1']?.currentRequestRef).not.toBeNull();
    expect(storage.getState().sessionListRowsByServerId[serverId]?.['compact-2']?.hasPendingPermissionRequests).toBe(true);
    expect(storage.getState().sessions['compact-1']?.agentStateVersion).toBe(0);
    batches.length = 0;
    await refresh(true);
    expect(batches).toEqual([]);
});

it('flushes held hydrated Sessions and stale renderable patches and rejects awaited hydration when a sibling row fails', async () => {
    const serverId = 'catch-flush-awaited-home';
    const loadedRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-awaited-loaded', updatedAt: 100 });
    const staleRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-awaited-stale', updatedAt: 100 });
    const failingRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-awaited-failing', updatedAt: 100 });
    const byId = new Map([loadedRow, staleRow, failingRow].map((row) => [row.id, row]));

    const renderablesById = new Map<string, ReturnType<typeof buildSessionListRenderableFromSession>>();
    const patchedSessionIds: string[] = [];
    const logLines: string[] = [];
    let readBatchReturned = false;
    const failure = new Error('synthetic_hydration_failure');

    await expect(fetchAndApplySessions({
        serverId,
        credentials: { token: 'catch-flush-awaited-account' },
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: null,
        sessionDataKeys: new Map(),
        contentDemand: 'list-projection',
        requireListOwnerMetadata: true,
        awaitSessionListHydration: true,
        requiredHydrationSessionIds: [loadedRow.id, staleRow.id, failingRow.id],
        sessionListBackgroundHydrationConcurrencyLimit: 1,
        request: async (path, init) => {
            if (path === '/v2/sessions/read-batch') {
                const ids = (JSON.parse(String(init?.body)) as { sessionIds: string[] }).sessionIds;
                readBatchReturned = true;
                return Response.json({
                    results: ids.map((id) => ({ sessionId: id, detail: { status: 200, body: { session: byId.get(id) } } })),
                });
            }
            return Response.json(V2SessionListResponseSchema.parse({
                sessions: [loadedRow, staleRow, failingRow].map(createCompactSessionListRowFixture),
                nextCursor: null,
                hasNext: false,
            }));
        },
        applySessionListRenderables: (values) => {
            for (const row of values) renderablesById.set(row.id, row);
        },
        getCurrentSessionListRenderable: (sessionId) => {
            const existing = renderablesById.get(sessionId);
            if (!readBatchReturned) return existing;
            if (sessionId === staleRow.id && existing) return { ...existing, updatedAt: 200, metadata: null, metadataVersion: 0 };
            if (sessionId === failingRow.id) throw failure;
            return existing;
        },
        applySessions: () => {},
        applySessionListRenderablePatches: (patches) => {
            for (const patch of patches) patchedSessionIds.push(patch.sessionId);
        },
        log: { log(message: string) { logLines.push(String(message)); } },
    })).rejects.toThrow('synthetic_hydration_failure');

    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    expect(patchedSessionIds).toContain(loadedRow.id);
    expect(patchedSessionIds).toContain(staleRow.id);
    expect(logLines.join('\n')).not.toContain('ReferenceError');
});

it('flushes held background hydrated Sessions and stale patches when publishHydrationWhenComplete is active and a sibling fails', async () => {
    const serverId = 'catch-flush-bg-home';
    const loadedRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-bg-loaded', updatedAt: 100 });
    const staleRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-bg-stale', updatedAt: 100 });
    const failingRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'catch-bg-failing', updatedAt: 100 });
    const byId = new Map([loadedRow, staleRow, failingRow].map((row) => [row.id, row]));

    const renderablesById = new Map<string, ReturnType<typeof buildSessionListRenderableFromSession>>();
    const appliedSessionIds: string[] = [];
    const patchedSessionIds: string[] = [];
    const logLines: string[] = [];
    let readBatchReturned = false;
    const failure = new Error('synthetic_bg_hydration_failure');

    await fetchAndApplySessions({
        serverId,
        credentials: { token: 'catch-flush-bg-account' },
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: null,
        sessionDataKeys: new Map(),
        publishHydrationWhenComplete: true,
        sessionListBackgroundHydrationMaxRows: 3,
        sessionListBackgroundHydrationConcurrencyLimit: 1,
        sessionListBackgroundHydrationApplyBatchSize: 4,
        request: async (path, init) => {
            if (path === '/v2/sessions/read-batch') {
                const ids = (JSON.parse(String(init?.body)) as { sessionIds: string[] }).sessionIds;
                readBatchReturned = true;
                return Response.json({
                    results: ids.map((id) => ({ sessionId: id, detail: { status: 200, body: { session: byId.get(id) } } })),
                });
            }
            return Response.json(V2SessionListResponseSchema.parse({
                sessions: [loadedRow, staleRow, failingRow].map(createCompactSessionListRowFixture),
                nextCursor: null,
                hasNext: false,
            }));
        },
        applySessionListRenderables: (values) => {
            for (const row of values) renderablesById.set(row.id, row);
        },
        getCurrentSessionListRenderable: (sessionId) => {
            const existing = renderablesById.get(sessionId);
            if (!readBatchReturned) return existing;
            if (sessionId === staleRow.id && existing) return { ...existing, updatedAt: 200, metadata: null, metadataVersion: 0 };
            if (sessionId === failingRow.id) throw failure;
            return existing;
        },
        applySessions: (values) => {
            for (const session of values) appliedSessionIds.push(session.id);
        },
        applySessionListRenderablePatches: (patches) => {
            for (const patch of patches) patchedSessionIds.push(patch.sessionId);
        },
        log: { log(message: string) { logLines.push(String(message)); } },
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(appliedSessionIds).toContain(loadedRow.id);
    expect(patchedSessionIds).toContain(staleRow.id);
    expect(logLines.join('\n')).not.toContain('ReferenceError');
});
