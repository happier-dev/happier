import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { createScopedRecoveryHistoryReader } from '@/sync/encryption/readScopedRecoveryHistory';
import { openOwnSessionOwnerMetadata } from '@/sync/encryption/openOwnSessionOwnerMetadata';
import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { prepareSessionMetadataTuplePatchV1 } from '@happier-dev/cli-common/sessionMetadata';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openSessionOwnerDisplayEnvelopeV1, projectSessionDisplayV1, SessionDisplayProjectionV1Schema, validateSessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { SESSION_READ_BATCH_OWNER_METADATA_PROJECTION, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { storage } from '@/sync/domains/state/storage';
import { createDeferred, renderHook } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { fetchAndApplySessions } from './sessionSnapshot';
import { createSessionDisplayCrypto } from '@/sync/encryption/sessionDisplayCrypto';
import { Encryption } from '@/sync/encryption/encryption';
import { createFakeCryptoWorker } from '@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { projectUiSessionAwareness } from '@/sync/domains/session/awareness/sessionAwareness';
import { buildSessionFromListRenderable, createSessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { SESSION_LIST_DOCUMENT_ADMISSION } from '@/sync/domains/session/sessionDocumentAdmission';
import { createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import {
    resolveDisplayIdentityForSessionFromState, resolveDisplayMachineIdForSessionFromState,
    resolveDisplayMachineTargetForSessionFromState, resolveMachineTargetForSessionFromState,
    resolveMachineTerminalTargetForSessionFromState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';

import { useOrderedBotNames, useOrderedBots } from '@/components/sessions/bots/botsSummary';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';

const initialState = storage.getState();
afterEach(() => storage.setState(initialState, true));

it.each([[2, 1], [32, 17], [200, 370]])('publishes a hydrated query page once for %i Sessions and %i Machines', async (sessionCount, machineCount) => {
    const deliverConcurrentPage = machineCount === 370;
    const serverId = `query-display-publication-${sessionCount}`;
    const secret = new Uint8Array(32).fill(63);
    const dataKey = new Uint8Array(32).fill(64);
    const credentials = { token: 'query-display-publication', secret: encodeBase64(secret) };
    const encryption = await Encryption.create(secret);
    const encoder = await Encryption.create(secret);
    encoder.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    const sessionIds = Array.from({ length: sessionCount }, (_, index) => `session-${index}`);
    await encoder.initializeSessions(new Map([[sessionIds[0]!, dataKey]]), { serverId });
    const sessionEncryption = encoder.getSessionEncryption(sessionIds[0]!)!;
    const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', credentials), sessionMode: 'e2ee', accountMode: 'plain', credentials, sessionEncryption });
    const dataEncryptionKey = encodeBase64(await encoder.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: 'viewer-template' }));
    const sessions = await Promise.all(sessionIds.map(async (id, index) => {
        const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: `Summary ${index}`, updatedAt: 2 } });
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
            workspace: { name: `Session ${index}`, path: '/workspace', host: `machine-${index % machineCount}` } });
        const plain = deliverConcurrentPage && index > 0;
        const displayCrypto = plain ? createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', credentials), sessionMode: 'plain', accountMode: 'plain', credentials }) : crypto;
        const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        return createCompactSessionListRowFixture({
            ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 2 }),
            viewer, encryptionMode: plain ? 'plain' : 'e2ee', dataEncryptionKey: plain ? null : dataEncryptionKey,
            metadata: plain ? JSON.stringify(sharedMetadata) : await sessionEncryption.encryptRaw(sharedMetadata),
            displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 2, metadataLayoutVersion: 1,
                shared: await displayCrypto.encodeSharedDisplay(display.shared), owner: displayCrypto.encodeOwnerDisplay(display.owner!) }),
        });
    }));
    const keyReadStarted = createDeferred<void>();
    const releaseKeys = createDeferred<void>();
    const worker = createFakeCryptoWorker();
    let heldFirstKeyRead = false;
    encryption.configureNativeCryptoWorker({
        worker: { ...worker, decryptDataKeyEnvelopeV1: async request => {
            if (!heldFirstKeyRead) {
                heldFirstKeyRead = true;
                keyReadStarted.resolve();
                await releaseKeys.promise;
            }
            return worker.decryptDataKeyEnvelopeV1(request);
        } },
        routing: { mode: 'auto', minBatchSize: 1, minPayloadBytes: 0 },
        scope: { accountId: 'query-display-publication', serverId, generation: 1 },
    });
    const machines = Array.from({ length: machineCount }, (_, index) => createMachineFixture({ id: `machine-${index}` }));
    const readRows = () => storage.getState().sessionListRowsByServerId[serverId];
    const readMachines = () => storage.getState().machineListByServerId[serverId];
    const sessionDataKeys = new Map<string, Uint8Array>();
    const detailReads: string[] = [];
    const queryRows = deliverConcurrentPage
        ? sessions.map((row, index) => index === 0 ? row : { ...row, displayProjectionV1: undefined })
        : sessions;
    const refresh = () => fetchAndApplySessions({
        serverId, credentials, encryption,
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        sessionDataKeys, contentDemand: 'list-projection',
        source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active', scope: 'all_accessible', attention: 'any', includeInactive: true,
            audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } } },
        request: async path => {
            if (path === '/v2/sessions/query') {
                return Response.json(SessionListQueryResponseV1Schema.parse({
                    sessions: queryRows, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            detailReads.push(path);
            return Response.json({ error: 'unavailable' }, { status: 503 });
        },
        getCurrentSessionListRenderable: sessionId => readRows()?.[sessionId],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'query', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions() {}, log: { log() {} },
    });
    let commits = 0;
    const mounted = await renderHook(() => {
        const rows = React.useSyncExternalStore(storage.subscribe, readRows);
        const inventory = React.useSyncExternalStore(storage.subscribe, readMachines);
        React.useLayoutEffect(() => { commits++; });
        return { rows, inventory };
    });
    const publications: ReturnType<typeof readRows>[] = [];
    const stop = storage.subscribe((next, previous) => {
        const rows = next.sessionListRowsByServerId[serverId];
        if (rows !== previous.sessionListRowsByServerId[serverId]) publications.push(rows);
    });
    let hydration: ReturnType<typeof refresh> | undefined;
    try {
        const beforeHydration = commits;
        await act(async () => { storage.getState().applyMachines(machines, true, { sourceServerId: serverId }); });
        await act(async () => {
            hydration = refresh();
            await Promise.race([keyReadStarted.promise, hydration.then(() => {
                throw new Error('Expected the first query page to open the Session display keys');
            })]);
        });
        expect.soft(commits - beforeHydration).toBe(1);
        expect.soft(publications).toHaveLength(0);

        if (deliverConcurrentPage) {
            // A separate cold ordinary read can deliver current inline displays while the query key is in flight.
            await act(async () => {
                await fetchAndApplySessions({
                    serverId, credentials, encryption, sessionDataKeys, contentDemand: 'list-projection',
                    accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
                    request: async () => Response.json(V2SessionListResponseSchema.parse({
                        sessions: sessions.slice(1), nextCursor: null, hasNext: false,
                    })),
                    getCurrentSessionListRenderable: id => readRows()?.[id],
                    applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
                    applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
                    applySessions() {}, log: { log() {} },
                });
            });
            expect(sessions.slice(1).map(row => readRows()?.[row.id]?.metadata?.name))
                .toEqual(sessions.slice(1).map((_, index) => `Session ${index + 1}`));
            expect(readRows()?.[sessions[0]!.id]).toBeUndefined();
        }
        const beforeQueryPublication = commits;
        publications.length = 0;
        await act(async () => {
            releaseKeys.resolve();
            await hydration;
        });
        const hydrated = mounted.getCurrent();
        expect(hydrated.inventory?.map(machine => machine.id)).toEqual(machines.map(machine => machine.id));
        expect(sessions.map(({ id }) => [id, hydrated.rows?.[id]?.metadata?.name]))
            .toEqual(sessions.map((row, index) => [row.id, `Session ${index}`]));
        expect.soft(detailReads).toEqual([]);
        expect.soft(commits - beforeQueryPublication).toBe(1);
        expect.soft(publications).toHaveLength(1);
        expect.soft(publications.at(-1)).toBe(hydrated.rows);

        const beforeReplay = commits;
        publications.length = 0;
        await act(async () => { await refresh(); });
        expect.soft(commits - beforeReplay).toBe(0);
        expect.soft(publications).toHaveLength(0);
        expect(mounted.getCurrent().rows).toBe(hydrated.rows);
    } finally {
        releaseKeys.resolve();
        await hydration?.catch(() => {});
        stop();
        await mounted.unmount();
        encryption.retireAccountMaterial();
        encoder.retireAccountMaterial();
    }
});

it.each([1, 10, 50])('publishes %i background Session documents in one hydration and skips equal replay', async count => {
    const serverId = `background-hydration-${count}`;
    const records = Array.from({ length: count }, (_, index) => createPlainSessionCurrentProjectionRecordFixture({
        id: `background-${index}`, metadata: { name: `Background ${index}`, path: '/workspace', host: 'machine' },
    }));
    const byId = new Map(records.map(record => [record.id, record]));
    const readRows = () => storage.getState().sessionListRowsByServerId[serverId];
    const readSessions = () => storage.getState().sessions;
    const refresh = () => fetchAndApplySessions({
        serverId, credentials: { token: 'background-hydration' }, encryption: null,
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), sessionDataKeys: new Map(),
        publishHydrationWhenComplete: true,
        sessionListBackgroundHydrationMaxRows: count,
        sessionListBackgroundHydrationConcurrencyLimit: 1,
        sessionListBackgroundHydrationYieldEveryRows: 4,
        sessionListBackgroundHydrationYieldDelayMs: 16,
        sessionListBackgroundHydrationApplyBatchSize: 4,
        sessionListBackgroundHydrationApplyFlushDelayMs: 64,
        request: async (path, init) => {
            if (path === '/v2/sessions/read-batch') {
                const ids = (JSON.parse(String(init.body)) as { sessionIds: string[] }).sessionIds;
                return Response.json({ results: ids.map(id => ({
                    sessionId: id, detail: { status: 200, body: { session: byId.get(id) } },
                })) });
            }
            return Response.json(V2SessionListResponseSchema.parse({
                sessions: records.map(createCompactSessionListRowFixture), nextCursor: null, hasNext: false,
            }));
        },
        getExistingSession: id => readSessions()[id],
        getCurrentSessionListRenderable: id => readRows()?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: storage.getState().applySessions,
        log: { log() {} },
    });
    let commits = 0;
    const mounted = await renderHook(() => {
        const sessions = React.useSyncExternalStore(storage.subscribe, readSessions);
        React.useLayoutEffect(() => { commits++; }, [sessions]);
        return records.filter(record => sessions[record.id]).map(record => sessions[record.id]);
    });
    const publications: string[][] = [];
    const stop = storage.subscribe((next, previous) => {
        if (next.sessions === previous.sessions) return;
        const changed = records.filter(record => next.sessions[record.id] !== previous.sessions[record.id]);
        if (changed.length) publications.push(changed.map(record => record.id));
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const initialCommit = commits;
        await act(async () => { await refresh(); });
        expect(mounted.getCurrent()).toEqual([]);
        for (let index = 0; index < Math.ceil(count / 4) + 5; index++) {
            // Let each real scheduler yield and apply deadline pass in its own React turn.
            await act(async () => { await vi.advanceTimersByTimeAsync(16); });
        }
        const ids = records.map(record => record.id);
        expect(mounted.getCurrent().map(session => session.id)).toEqual(ids);
        expect(ids.map(id => readRows()[id]?.metadata?.name))
            .toEqual(records.map((_, index) => `Background ${index}`));
        expect.soft(publications.map(batch => batch.length), `store publications while applying ${count} background rows`)
            .toEqual([count]);
        expect(publications.flat()).toEqual(ids);
        expect.soft(commits - initialCommit, `mounted commits while applying ${count} background rows`).toBe(1);

        const settledRows = readRows();
        const settledSessions = readSessions();
        const beforeReplay = commits;
        publications.length = 0;
        await act(async () => { await refresh(); });
        await act(async () => { await vi.runAllTimersAsync(); });
        expect(publications).toHaveLength(0);
        expect(commits).toBe(beforeReplay);
        expect(readRows()).toBe(settledRows);
        expect(readSessions()).toBe(settledSessions);
    } finally {
        vi.useRealTimers();
        stop();
        await mounted.unmount();
    }
});

it('keeps the transcript title used by @ mentions when demanded metadata hydration advances', async () => {
    const id = 'docs-title-reviewer';
    const serverId = 'docs-title-home';
    let record = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 1,
        metadata: { path: '/tmp/mr-live-1103-1m6a68c6', host: 'review-machine' } });
    const readRow = () => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    const refresh = () => fetchAndApplySessions({ serverId, credentials: { token: 'docs-title' }, encryption: null,
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), sessionDataKeys: new Map(),
        contentDemand: 'list-projection', requiredHydrationSessionIds: 'all', awaitSessionListHydration: true,
        sessionListBackgroundHydrationMaxRows: 0,
        request: async path => path === '/v2/sessions/read-batch'
            ? Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: record } } }] })
            : Response.json({ sessions: [createCompactSessionListRowFixture(record)] }),
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'rowOnly', mode: 'append' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions() {}, log: { log() {} },
    });
    await refresh();
    const row = readRow()!;
    const title = 'DOCS-JOURNEY3D smoke: review the bakery plan';
    const titled = buildSessionListRenderableFromSession(buildSessionFromListRenderable(row, { serverId }), row, [{
        kind: 'user-text', id: 'first-prompt', seq: 1, localId: null, createdAt: 1, text: title,
    }]);
    storage.getState().applyServerScopedSessionListRows(serverId, [titled], { source: 'rowOnly', mode: 'append' });
    expect(readComposerSessionSuggestionDisplay({ sessionId: id, serverId })?.title).toBe(title);
    record = { ...record, metadataVersion: record.metadataVersion + 1 };
    await refresh();
    expect(readComposerSessionSuggestionDisplay({ sessionId: id, serverId })?.title).toBe(title);
});

it.each(['display', 'full'] as const)('refuses old Account material under a fresh different fingerprint through the %s reader', async source => {
    const id = `rotated-account-${source}`;
    const serverId = 'rotated-account-display-home';
    const oldSecret = new Uint8Array(32).fill(71);
    const newSecret = new Uint8Array(32).fill(72);
    const credentials = { token: 'rotated-account-token', secret: encodeBase64(oldSecret) };
    const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: newSecret } }).contentPublicKeyFingerprint);
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
        workspace: { name: 'Old private owner', path: '/old-private-owner', host: 'old-host' } });
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Current shared title', updatedAt: 3 } });
    const record = { ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }),
        metadata: JSON.stringify(sharedMetadata), ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: oldSecret }, ownerMetadata, randomBytes: size => new Uint8Array(size).fill(73) }) };
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials), sessionMode: 'plain', accountMode: 'e2ee', credentials });
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
        shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) });
    let fullReads = 0;
    const readRow = () => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    await fetchAndApplySessions({ serverId, credentials, encryption: null,
        accountCurrentness: { mode: 'e2ee', version: 2, signingKeyFingerprint: 'current-signing', contentKeyFingerprint: fingerprint,
            updatedAt: 2, recipientEnvelopeReadiness: { status: 'available' } },
        sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
        request: async path => {
            if (path === '/v2/sessions/read-batch') {
                fullReads++;
                return Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: record } } }] });
            }
            return Response.json({ sessions: [{ ...createCompactSessionListRowFixture(record),
                ...(source === 'display' ? { displayProjectionV1: projection } : {}) }] });
        },
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect.soft(fullReads).toBe(1);
    expect.soft(readRow()?.metadata?.name).not.toBe('Old private owner');
    expect.soft(readRow()?.metadata?.path).not.toBe('/old-private-owner');
    expect.soft(readRow()?.metadataUnavailable).toBe(true);
    expect(readRow()?.[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion).toBeUndefined();
});

it('keeps current and retained Sessions listed during a recovery history failure and reopens the retained row on reload', async () => {
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const accountId = 'rotated-session-owner';
    const serverId = 'rotated-session-list';
    const previousSecret = new Uint8Array(32).fill(81);
    const currentSecret = new Uint8Array(32).fill(82);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const credentials = { token: 'rotated-session-owner-token', rotatedContent: {
        contentRoot: encodeBase64(deriveAccountContentRootV2(currentSecret)), recoveryLocator: rotated.recoveryLocator,
    } };
    let historyAvailable = false;
    let historyReads = 0;
    const encryption = Encryption.createForRotatedAccount({
        contentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
        readContentRoot: async () => deriveAccountContentRootV2(currentSecret),
        readHistory: createScopedRecoveryHistoryReader({
            transport: { key: serverId, async read(path, _init, _options, consume) {
                expect(path).toBe(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
                historyReads += 1;
                return consume(historyAvailable ? Response.json(rotated.historyResponse) : new Response(null, { status: 503 }));
            } },
            homeId, accountId, signingKeyFingerprint: rotated.currentness.signingKeyFingerprint,
            rotatedContentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
            isCurrent: () => true,
        }),
    });
    try {
        const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Public summary', updatedAt: 3 } });
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        const rows = await Promise.all([
            { id: 'current', name: 'Current name', path: '/current/path', secret: currentSecret },
            { id: 'formerly-plain', name: 'Retained name', path: '/retained/path', secret: previousSecret },
        ].map(async ({ id, name, path, secret }) => {
            const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name, path, host: 'private-host' } });
            const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) };
            const record = {
                ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }),
                metadata: JSON.stringify(sharedMetadata),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy, material, ownerMetadata, randomBytes: size => new Uint8Array(size).fill(83),
                }),
            };
            const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
            const crypto = createSessionDisplayCrypto({
                accountOwnerContent: { material, writePolicy }, sessionMode: 'plain', accountMode: 'e2ee', credentials,
            });
            const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
                shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) });
            return { record, ownerMetadata, projection };
        }));
        const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
        const reload = () => fetchAndApplySessions({ serverId, credentials, encryption, accountCurrentness: rotated.currentness,
            sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
            request: async (path, init) => {
                if (path === '/v2/sessions/read-batch') {
                    const { sessionIds } = JSON.parse(String(init.body)) as { sessionIds: string[] };
                    return Response.json({ results: rows.filter(({ record }) => sessionIds.includes(record.id))
                        .map(({ record }) => ({ sessionId: record.id, detail: { status: 200, body: { session: record } } })) });
                }
                return Response.json({ sessions: rows.map(({ record, projection }) => ({
                    ...createCompactSessionListRowFixture(record), displayProjectionV1: projection,
                })) });
            },
            getCurrentSessionListRenderable: readRow,
            applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows,
                { source: 'ordinary', mode: 'replace' }),
            applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
            applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
        });
        const retained = rows[1]!;
        const detail = () => openOwnSessionOwnerMetadata({ envelope: retained.record.ownerMetadata, credentials, encryption });

        await reload();
        expect(readRow('current')?.metadata).toMatchObject({ name: 'Current name', path: '/current/path' });
        expect(readRow('formerly-plain')).toMatchObject({ id: 'formerly-plain', metadataUnavailable: true });
        expect(readRow('formerly-plain')?.metadata?.name).not.toBe('Retained name');
        expect(readRow('formerly-plain')?.metadata?.path).not.toBe('/retained/path');
        expect(historyReads).toBe(1);
        await expect(detail()).rejects.toBeInstanceOf(AccountEncryptionMaterialUnavailableError);

        historyAvailable = true;
        await reload();
        expect(readRow('current')?.metadata).toMatchObject({ name: 'Current name', path: '/current/path' });
        expect(readRow('formerly-plain')?.metadata).toMatchObject({ name: 'Retained name', path: '/retained/path', host: 'private-host' });
        expect(readRow('formerly-plain')?.metadataUnavailable).not.toBe(true);
        await expect(detail()).resolves.toMatchObject(retained.ownerMetadata);
    } finally { encryption.retireAccountMaterial(); }
});


it.each([
    ['quick', '503'], ['ordinary', '503'], ['quick', 'disconnected'], ['ordinary', 'disconnected'],
    ['quick', 'scope-unavailable'], ['ordinary', 'warm-503'],
] as const)('publishes readable Sessions on the %s page when predecessor key history is %s', async (page, outage) => {
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const accountId = 'session-key-history-account';
    const serverId = `session-key-history-${page}`;
    const previousSecret = new Uint8Array(32).fill(91);
    const currentSecret = new Uint8Array(32).fill(92);
    const contentRoot = deriveAccountContentRootV2(currentSecret);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const credentials = { token: 'session-key-history-token', rotatedContent: {
        contentRoot: encodeBase64(contentRoot), recoveryLocator: rotated.recoveryLocator,
    } };
    const warm = outage === 'warm-503';
    let historyAvailable = warm;
    const requests: string[] = [];
    const scopeError = outage === 'scope-unavailable' ? new ServerScopedTransportUnavailableError() : undefined;
    const createEncryption = () => Encryption.createForRotatedAccount({
        contentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
        readContentRoot: async () => contentRoot.slice(),
        readHistory: createScopedRecoveryHistoryReader({
            transport: { key: serverId, async read(path, _init, _options, consume) {
                expect(path).toBe(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
                requests.push(path);
                if (scopeError) throw scopeError;
                if (!historyAvailable && outage === 'disconnected') throw new TypeError('Failed to fetch');
                return consume(historyAvailable ? Response.json(rotated.historyResponse) : new Response(null, { status: 503 }));
            } },
            homeId, accountId, signingKeyFingerprint: rotated.currentness.signingKeyFingerprint,
            rotatedContentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
            isCurrent: () => true,
        }),
    });
    let encryption = createEncryption();
    const worker = createFakeCryptoWorker();
    const openings = vi.spyOn(worker, 'decryptDataKeyEnvelopeV1');
    encryption.configureNativeCryptoWorker({
        worker, routing: { mode: 'auto', minBatchSize: 1, minPayloadBytes: 0 },
        scope: { accountId, serverId, generation: 1 },
    });
    const encoder = await Encryption.create(previousSecret);
    const ownKey = new Uint8Array(32).fill(93);
    const sharedKey = new Uint8Array(32).fill(94);
    const olderKey = new Uint8Array(32).fill(95);
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const material = { type: 'contentRoot' as const, contentRoot };
    const envelope = (contents: Parameters<typeof sealEncryptedDataKeyEnvelopeV1>[0]) =>
        encodeBase64(sealEncryptedDataKeyEnvelopeV1(contents));
    const ownEnvelope = envelope({ purpose: 'session', suite: 'self', contentRoot, dataKey: ownKey, randomBytes: tweetnacl.randomBytes });
    const sharedEnvelope = envelope({ purpose: 'session', suite: 'other', dataKey: sharedKey, randomBytes: tweetnacl.randomBytes,
        recipientPublicKey: decodeBase64(rotated.historyResponse.binding.xWingDraft11Pk, 'base64url'), kem: xWingDraft11Kem });
    const olderEnvelope = envelope({ purpose: 'session', suite: 'legacy', dataKey: olderKey, randomBytes: tweetnacl.randomBytes,
        recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(decodeBase64(rotated.legacyContentKey, 'base64url')).publicKey });
    const fixtures = [
        { id: 'own', title: 'Current own title', key: ownKey, envelope: ownEnvelope },
        { id: 'shared', title: 'Current shared title', key: sharedKey, envelope: sharedEnvelope },
        { id: 'duplicate', title: 'Same key, different title', key: ownKey, envelope: ownEnvelope },
        { id: 'older', title: 'Earlier title', key: olderKey, envelope: olderEnvelope },
        ...(warm ? [
            { id: 'hidden', title: 'Carrier', key: olderKey, envelope: olderEnvelope },
            { id: 'deleted', title: 'Deleted', key: olderKey, envelope: olderEnvelope },
            { id: 'unseen', title: 'Unseen', key: olderKey, envelope: olderEnvelope },
        ] : []),
    ];
    await encoder.initializeSessions(new Map(fixtures.map(row => [row.id, row.key])), { serverId });
    const records = await Promise.all(fixtures.map(async row => {
        const { id, title } = row;
        const isOwner = id === 'own' || id === 'duplicate' || warm;
        const rowMaterial = warm && !['own', 'shared', 'duplicate'].includes(id)
            ? { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(previousSecret) }
            : material;
        const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: title, updatedAt: 3 } });
        const ownerMetadata = isOwner ? SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: id, path: '/workspace', host: 'host' },
            ...(id === 'hidden' ? { system: { systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true } } } : {}) }) : undefined;
        const sessionEncryption = encoder.getSessionEncryption(id)!;
        const crypto = createSessionDisplayCrypto({ sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption,
            accountOwnerContent: { material: rowMaterial, writePolicy } });
        const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const { ownerMetadata: _owner, ...base } = createPlainSessionCurrentProjectionRecordFixture({
            id, metadataVersion: 3, active: false,
        });
        return { ...base, encryptionMode: 'e2ee' as const, dataEncryptionKey: row.envelope,
            viewer: isOwner ? createSessionOwnerViewerFixture(createSessionFixture({ id })) : createSessionViewerFixture(),
            metadata: await sessionEncryption.encryptRaw(sharedMetadata), agentState: null,
            ...(ownerMetadata ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy, material: rowMaterial, ownerMetadata, randomBytes: tweetnacl.randomBytes,
            }) } : {
                effectiveAccess: { v: 1 as const, level: 'view' as const, sources: [],
                    capabilities: createSessionAccessFixture('view').capabilities },
                share: { accessLevel: 'view' as const, canApprovePermissions: false },
            }),
            displayProjectionV1: SessionDisplayProjectionV1Schema.parse({
                v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1, shared: await crypto.encodeSharedDisplay(display.shared),
                ...(display.owner ? { owner: crypto.encodeOwnerDisplay(display.owner) } : {}),
            }),
        };
    }));
    const rows = records.map(createCompactSessionListRowFixture);
    let ordinaryRows = warm ? rows.filter(row => row.id !== 'unseen') : rows;
    const queryWire = SessionListQueryResponseV1Schema.parse({
        sessions: rows, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    });
    const sessionDataKeys = new Map<string, Uint8Array>();
    const sessionDataKeyEnvelopes = new Map<string, string>();
    const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    const reload = () => fetchAndApplySessions({
        serverId, credentials, encryption, accountCurrentness: rotated.currentness, sessionDataKeys, sessionDataKeyEnvelopes,
        ...(page === 'quick' ? {
            contentDemand: 'list-display', requiredHydrationSessionIds: 'all', awaitSessionListHydration: true,
            source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active', scope: 'all_accessible',
                attention: 'any', includeInactive: true, audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } } },
        } : {}),
        sessionListEagerHydrationCount: 0, sessionListBackgroundHydrationMaxRows: 0,
        request: async (path, init) => {
            const pathname = new URL(path, 'https://session-key-history.test').pathname;
            requests.push(pathname);
            if (pathname === '/v2/sessions') return Response.json(V2SessionListResponseSchema.parse({ sessions: ordinaryRows }));
            if (pathname === '/v2/sessions/query') return Response.json(queryWire);
            if (pathname === '/v2/sessions/read-batch') {
                const { sessionIds } = JSON.parse(String(init.body)) as { sessionIds: string[] };
                return Response.json(SessionReadBatchResponseV1Schema.parse({
                    results: records.filter(record => sessionIds.includes(record.id))
                        .map(session => ({ sessionId: session.id, detail: { status: 200, body: { session: warm && !historyAvailable
                            ? { ...session, metadataVersion: 4, displayProjectionV1: undefined } : session } } })),
                }));
            }
            throw new Error('Unexpected Session page request ' + path);
        },
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows,
            { source: page === 'quick' ? 'query' : 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    const envelopeIds = new Map([[ownEnvelope, 'own'], [sharedEnvelope, 'shared'], [olderEnvelope, 'older']]);
    const openedEnvelopes = () => openings.mock.calls.flatMap(([request]) =>
        request.items.map(item => envelopeIds.get(item.envelopeBase64) ?? 'unexpected')).sort();
    const release = retainVisibleSessionListSurfaces(warm ? [] : fixtures.map(({ id }) => ({ serverId, sessionId: id })));
    try {
        if (warm) {
            await reload();
            expect(isUserFacingSession(readRow('older')!)).toBe(true);
            expect(readRow('hidden')?.metadata?.hiddenSystemSession).toBe(true);
            expect(isUserFacingSession(readRow('deleted')!)).toBe(true);

            encryption.retireAccountMaterial();
            encryption = createEncryption();
            sessionDataKeys.clear();
            sessionDataKeyEnvelopes.clear();
            historyAvailable = false;
            ordinaryRows = rows.filter(row => row.id !== 'deleted')
                .map(row => ({ ...row, metadataVersion: 4, displayProjectionV1: undefined }));
            const requestOffset = requests.length;
            await reload();

            const listed = storage.getState().sessionListIndexByServerId[serverId]
                ?.flatMap(item => item.type === 'session' ? [item.sessionId] : []);
            expect(listed).toContain('older');
            expect(listed).not.toContain('deleted');
            expect(listed).not.toContain('hidden');
            expect(listed).not.toContain('unseen');
            expect(readRow('older')?.metadata?.name).toBe('older');
            expect(readRow('hidden')?.metadata?.hiddenSystemSession).toBe(true);
            expect(requests.slice(requestOffset).filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
            return;
        }
        if (scopeError) {
            await expect(reload()).rejects.toBe(scopeError);
            expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
            return;
        }
        await expect(reload()).resolves.toMatchObject({ sessionIds: expect.arrayContaining(fixtures.map(({ id }) => id)) });
        for (const { id, title } of fixtures.slice(0, 3)) {
            expect(readRow(id)?.metadata?.summaryText).toBe(title);
            expect(readRow(id)?.encryptedContentAvailability).toBe('ready');
        }
        expect(readRow('older')).toBeDefined();
        expect(readRow('older')?.encryptedContentAvailability).not.toBe('ready');
        expect(readRow('older')?.metadata?.summaryText).toBeUndefined();
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
        expect(requests.filter(path => path === '/v2/sessions/read-batch')).toHaveLength(page === 'ordinary' ? 1 : 0);
        expect(openedEnvelopes()).toEqual(['own', 'shared']);

        historyAvailable = true;
        await reload();
        for (const { id, title } of fixtures) {
            expect(readRow(id)?.metadata?.summaryText).toBe(title);
            expect(readRow(id)?.encryptedContentAvailability).toBe('ready');
        }
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(2);
        expect(openedEnvelopes()).toEqual(['older', 'own', 'shared']);
    } finally {
        release();
        encryption.retireAccountMaterial();
        encoder.retireAccountMaterial();
    }
});


it.each([['display', 'legacy'], ['document', 'legacy'], ['display', 'dataKey'], ['document', 'dataKey']] as const)(
    'proves Account material once for a list of E2EE owner %s rows using %s credentials', async (source, credentialsType) => {
        const serverId = `owner-material-once-${source}-${credentialsType}-home`;
        const secret = new Uint8Array(32).fill(source === 'display' ? 74 : 79);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(secret).publicKey;
        const material = credentialsType === 'legacy' ? { type: 'legacy' as const, secret } : { type: 'dataKey' as const, machineKey: secret };
        const credentials = credentialsType === 'legacy' ? { token: 'owner-material-once-token', secret: encodeBase64(secret) }
            : { token: 'owner-material-once-token', encryption: { machineKey: encodeBase64(secret), publicKey: encodeBase64(publicKey) } };
        const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
                ...(credentialsType === 'dataKey' ? { dataKeyPublicKey: publicKey } : {}) }).contentPublicKeyFingerprint);
        const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials), sessionMode: 'plain', accountMode: 'e2ee', credentials });
        const rows = await Promise.all(['a', 'b', 'c', 'd'].map(async suffix => {
            const id = `owner-material-${suffix}`;
            const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: `Private ${suffix}`, path: `/private/${suffix}`, host: 'host' },
                runtime: { agentRuntimeCapabilitiesV1: { backend: { session: { media: { acceptsImageInput: { supported: false } } } } } },
            });
            const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Shared', updatedAt: 3 } });
            const record = { ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }), metadata: JSON.stringify(sharedMetadata),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, ownerMetadata, randomBytes: size => new Uint8Array(size).fill(75) }) };
            const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
            const compact = createCompactSessionListRowFixture(record);
            const row = source === 'display' ? { ...compact, displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ v: 1,
                sourceMetadataVersion: 3, metadataLayoutVersion: 1,
                shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) }) } : compact;
            return { id, row, record };
        }));
        let documentReads = 0;
        const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
        const derivations = vi.spyOn(tweetnacl.box.keyPair, 'fromSecretKey');
        await fetchAndApplySessions({ serverId, credentials, encryption: null,
            accountCurrentness: { mode: 'e2ee', version: 2, signingKeyFingerprint: 'current-signing', contentKeyFingerprint: fingerprint,
                updatedAt: 2, recipientEnvelopeReadiness: { status: 'available' } },
            sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
            request: async path => {
                if (path === '/v2/sessions/read-batch') {
                    documentReads++;
                    return Response.json({ results: rows.map(({ id, record }) => ({
                        sessionId: id, detail: { status: 200, body: { session: record } },
                    })) });
                }
                return Response.json({ sessions: rows.map(({ row }) => row) });
            },
            getCurrentSessionListRenderable: readRow,
            applySessionListRenderables: list => storage.getState().applyServerScopedSessionListRows(serverId, list, { source: 'ordinary', mode: 'replace' }),
            applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
            applySessions: list => storage.getState().applySessions(list), log: { log() {} },
        });
        const opened = rows.map(({ id }) => readRow(id)?.metadata?.name);
        const proofs = derivations.mock.calls.length;
        derivations.mockRestore();
        expect(opened).toEqual(['Private a', 'Private b', 'Private c', 'Private d']);
        expect(rows.map(({ id }) => readRow(id)?.imageInputAvailability)).toEqual(rows.map(() => ({
            available: false, reason: 'image_input_unsupported',
        })));
        expect(documentReads).toBe(source === 'document' ? 1 : 0);
        expect(proofs).toBe(1);
    },
);

it('renders a cold current owner display without reading or publishing full Session documents', async () => {
    const serverId = 'cold-display-home';
    const id = 'cold-display';
    const recovery = SessionUsageLimitRecoveryV1Schema.parse({ v: 1, status: 'waiting',
        issueFingerprint: 'usage-limit:unknown-agent:unknown-turn:1000:no-reset', armedAtMs: 1_000,
        resetAtMs: null, nextCheckAtMs: null, attemptCount: 1, maxAttempts: 3, lastProbeError: null,
        selectedAuth: { kind: 'group', serviceId: 'openai-codex', groupId: 'private-group', profileId: null } });
    const record = { ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3, active: true, activeAt: 1_000,
        metadata: { name: 'Private title', path: '/private/repo', host: 'private-host', projectId: 'project', workspaceId: 'workspace' } }),
        metadataLayoutVersion: 1,
        latestTurnStatus: 'failed' as const,
        lastRuntimeIssue: { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const,
            source: 'usage_limit' as const, code: 'usage_limit', occurredAt: 1_000 } };
    const display = projectSessionDisplayV1({
        sharedMetadata: SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Shared title', updatedAt: 3 },
            agentPresentation: { agentId: 'codex' } }),
        ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1,
            workspace: { name: 'Private title', path: '/private/repo', host: 'private-host', projectId: 'project', workspaceId: 'workspace' },
            work: { sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 3, primaryItemId: 'task',
                items: [{ id: 'task', kind: 'task', origin: 'happier', title: 'Current task', status: 'active', updatedAt: 3 }] } },
            runtime: { sessionUsageLimitRecoveryV1: recovery },
        }),
    });
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
        shared: { t: 'plain', v: { v: 1, audience: 'shared', purpose: 'session_shared_display', display: display.shared } },
        owner: { t: 'plain', v: { v: 1, audience: 'owner', purpose: 'session_owner_display', display: display.owner } },
    });
    expect(validateSessionDisplayProjectionV1({ projection, metadataVersion: 3,
        metadataLayoutVersion: record.metadataLayoutVersion, sessionMode: 'plain', accountMode: 'plain' }).ok).toBe(true);
    const wire = { sessions: [{ ...createCompactSessionListRowFixture(record), displayProjectionV1: projection }] };
    expect(V2SessionListResponseSchema.parse(wire).sessions[0]?.displayProjectionV1).toEqual(projection);
    let fullReads = 0;
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    await fetchAndApplySessions({ serverId,
        credentials: { token: 'cold-display-account', secret: '' }, accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        encryption: null, sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
        request: async path => {
            if (path === '/v2/sessions/read-batch') {
                fullReads++;
                return Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: record } } }] });
            }
            return Response.json(wire);
        },
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect(fullReads).toBe(0);
    expect(readRow(id)).toMatchObject({ metadataVersion: 3, metadata: { name: 'Private title', path: '/private/repo', host: 'private-host',
        projectId: 'project', workspaceId: 'workspace', flavor: 'codex' },
        workDisplay: { v: 1, primaryItem: { id: 'task', title: 'Current task', status: 'active' } } });
    expect(storage.getState().sessions[id]).toBeUndefined();
    const row = readRow(id)!;
    expect(row.metadata?.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', authSelectionKind: 'group' });
    expect(row.metadata?.sessionUsageLimitRecoveryV1).not.toHaveProperty('selectedAuth');
    const presentationSource = createSessionListPresentationSource(row);
    for (const input of [row, buildSessionFromListRenderable(row)]) {
        expect(projectUiSessionAwareness(input, 1_001, { presentationSource }).operational.primary).toBe('usage_limited');
    }
});

it.each([
    { sessionMode: 'plain' as const, accountMode: 'plain' as const },
    { sessionMode: 'plain' as const, accountMode: 'e2ee' as const },
    { sessionMode: 'e2ee' as const, accountMode: 'plain' as const },
    { sessionMode: 'e2ee' as const, accountMode: 'e2ee' as const },
])('opens cold display with independent Session=$sessionMode and Account=$accountMode modes', async ({ sessionMode, accountMode }) => {
    const serverId = 'independent-display-home';
    const id = 'independent-display';
    const secret = new Uint8Array(32).fill(41);
    const key = new Uint8Array(32).fill(42);
    const credentials = sessionMode === 'plain' && accountMode === 'plain'
        ? { token: 'independent-display-account' }
        : { token: 'independent-display-account', secret: encodeBase64(secret) };
    const encoder = await Encryption.create(secret);
    encoder.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    await encoder.initializeSessions(new Map([[id, key]]), { serverId });
    const cipher = encoder.getSessionEncryption(id)!;
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Shared encrypted title', updatedAt: 3 } });
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Independent private title', path: '/independent', host: 'host', machineId: 'owner-machine' } });
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, credentials), sessionMode, accountMode, credentials, sessionEncryption: cipher });
    const accountCurrentness = accountMode === 'e2ee' ? createLegacyAccountEncryptionCurrentnessFixture({ secret }) : createPlainAccountEncryptionCurrentnessFixture();
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
        shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!) });
    expect(validateSessionDisplayProjectionV1({ projection, metadataVersion: 3,
        metadataLayoutVersion: 1, sessionMode, accountMode }).ok).toBe(true);
    expect((await crypto.openSharedDisplay(projection.shared)).ok).toBe(true);
    expect(crypto.openOwnerDisplay(projection.owner, accountCurrentness).ok).toBe(true);
    const sharedPayload = projection.shared.t === 'plain' ? projection.shared.v : await cipher.decryptRaw(projection.shared.c);
    const ownerPayload = projection.owner?.t === 'plain' ? projection.owner.v : projection.owner?.t === 'encrypted'
        ? openAccountScopedBlobCiphertext({ kind: 'session_owner_display', ciphertext: projection.owner.c,
            material: { type: 'legacy', secret } })?.value : undefined;
    expect.soft(sharedPayload).not.toHaveProperty('sessionId');
    expect.soft(ownerPayload).not.toHaveProperty('sessionId');
    const base = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3,
        metadata: { name: 'Independent private title', path: '/independent', host: 'host' } });
    const record = { ...base, encryptionMode: sessionMode,
        metadata: sessionMode === 'plain' ? JSON.stringify(sharedMetadata) : await cipher.encryptRaw(sharedMetadata),
        ownerMetadata: accountMode === 'plain' ? base.ownerMetadata : sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret }, ownerMetadata, randomBytes: size => new Uint8Array(size).fill(43) }),
        dataEncryptionKey: sessionMode === 'plain' ? null : encodeBase64(await encoder.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
    };
    const encryption = sessionMode === 'plain' ? null : await Encryption.create(secret);
    encryption?.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    let fullReads = 0;
    let scalarRevision = 1;
    let offeredRecord = record;
    let offeredProjection: typeof projection | undefined = projection;
    let firstProjection: typeof projection | undefined;
    const inventorySize = sessionMode === 'e2ee' && accountMode === 'e2ee' ? 1_000 : 1;
    const sessionDataKeys = new Map<string, Uint8Array>();
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    const acquire = (explicitDisplayRead = true) => fetchAndApplySessions({ serverId, credentials, encryption,
        accountCurrentness,
        sessionDataKeys, contentDemand: explicitDisplayRead ? 'list-projection' : undefined, sessionListBackgroundHydrationMaxRows: 0,
        request: async path => {
            if (path === '/v2/sessions/read-batch') {
                fullReads++;
                return Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: offeredRecord } } }] });
            }
            return Response.json({ sessions: Array.from({ length: inventorySize }, (_, index) => ({
                ...createCompactSessionListRowFixture({ ...offeredRecord, id: index === 0 ? id : `${id}-${index}` }),
                seq: scalarRevision, updatedAt: scalarRevision, displayProjectionV1: index === 0 && firstProjection
                    ? firstProjection : offeredProjection,
            })) });
        },
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    const coldKeyOpens = vi.spyOn(Encryption.prototype, 'decryptEncryptionKeys');
    try {
        await acquire(false);
        expect(coldKeyOpens.mock.calls.flatMap(([values]) => values).length).toBe(0);
        expect(fullReads).toBe(0);
        if (sessionMode === 'e2ee') {
            expect(readRow(id)?.metadata?.name).toBe('Independent private title');
            const scope = { serverId, sessionId: id };
            const state = storage.getState();
            // The compact owner display proves the Machine but cannot lend a path to the
            // complete display target, even when the Project has an unbound root path.
            const stateWithUnboundProject = { ...state, getProjectForSession: () => ({ key: { rootPath: '/project' } }) };
            const identity = resolveDisplayIdentityForSessionFromState({ state: stateWithUnboundProject, ...scope });
            const target = resolveDisplayMachineTargetForSessionFromState({ state: stateWithUnboundProject, ...scope });
            expect(identity).toEqual({ machineId: 'owner-machine', basePath: target?.basePath ?? '' });
            expect(target).toBeNull();
            expect(resolveMachineTerminalTargetForSessionFromState({ state: stateWithUnboundProject, ...scope })).toBeNull();
            expect(resolveDisplayMachineIdForSessionFromState({
                state: storage.getState(), serverId: 'other-display-home', sessionId: id,
            })).toBe('');
            expect(resolveMachineTargetForSessionFromState(storage.getState(), scope)).toBeNull();
            expect(readRow(id)?.metadata?.path ?? '').toBe('');
            expect(readRow(id)?.[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion).toBeUndefined();
            const coldRow = readRow(id);
            const releaseOtherHome = retainVisibleSessionListSurfaces([{ serverId: 'other-display-home', sessionId: id }]);
            const ownerOpens = vi.spyOn(tweetnacl.secretbox, 'open');
            try {
                await acquire(false);
                if (accountMode === 'e2ee') {
                    expect(ownerOpens).toHaveBeenCalledTimes(0);
                    firstProjection = { ...projection,
                        owner: crypto.encodeOwnerDisplay({ ...display.owner!, name: 'Updated private title' }) };
                    await acquire(false);
                    expect(ownerOpens).toHaveBeenCalledTimes(1);
                    expect(readRow(id)?.metadata?.name).toBe('Updated private title');
                    firstProjection = undefined;
                    await acquire(false);
                } else {
                    expect(readRow(id)).toBe(coldRow);
                }
            } finally {
                ownerOpens.mockRestore();
                releaseOtherHome();
            }
            expect(readRow(id)?.metadata?.name).toBe('Independent private title');
            expect(coldKeyOpens.mock.calls.flatMap(([values]) => values).length).toBe(0);
        }
        const releaseVisible = retainVisibleSessionListSurfaces([{ serverId, sessionId: id }]);
        try { await acquire(false); } finally { releaseVisible(); }
        expect(coldKeyOpens.mock.calls.flatMap(([values]) => values).length).toBe(sessionMode === 'e2ee' ? 1 : 0);
    } finally { coldKeyOpens.mockRestore(); }
    expect(fullReads).toBe(0);
    expect(readRow(id)).toMatchObject({ metadataVersion: 3, metadata: { name: 'Independent private title', path: '/independent' } });
    const displayInput = { state: storage.getState(), serverId, sessionId: id };
    const displayedIdentity = { machineId: 'owner-machine', basePath: '/independent' };
    expect(resolveDisplayIdentityForSessionFromState(displayInput)).toEqual(displayedIdentity);
    expect(resolveDisplayMachineTargetForSessionFromState(displayInput)).toEqual(displayedIdentity);
    expect(storage.getState().sessions[id]).toBeUndefined();
    const current = readRow(id);
    const cipherReader = encryption?.getSessionEncryption(id);
    const sharedOpens = cipherReader ? vi.spyOn(cipherReader, 'decryptRaw') : null;
    const keyOpens = encryption ? vi.spyOn(encryption, 'decryptEncryptionKeys') : null;
    try {
        await acquire(false);
        expect(readRow(id)).toBe(current);
        scalarRevision = 2;
        await acquire(false);
        expect(readRow(id)).toMatchObject({ seq: 2, updatedAt: 2,
            metadataVersion: 3, metadata: { name: 'Independent private title', path: '/independent' } });
        expect(fullReads).toBe(0);
        expect(sharedOpens?.mock.calls.length ?? 0).toBe(0);
        expect(keyOpens?.mock.calls.flatMap(([values]) => values).length ?? 0).toBe(0);
        expect(storage.getState().sessions[id]).toBeUndefined();
        // An explicit inventory is a real display consumer for every returned row.
        await acquire();
        expect(keyOpens?.mock.calls.flatMap(([values]) => values).length ?? 0)
            .toBe(sessionMode === 'e2ee' ? inventorySize - 1 : 0);
    } finally { sharedOpens?.mockRestore(); keyOpens?.mockRestore(); }

    if (sessionMode === 'e2ee') {
        // Retaining the row/cipher after leaving is not demand for a replacement key.
        const nextKey = new Uint8Array(32).fill(44);
        await encoder.initializeSessions(new Map([[id, nextKey]]), { serverId });
        const nextCipher = encoder.getSessionEncryption(id)!;
        const nextCrypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, credentials), sessionMode, accountMode, credentials, sessionEncryption: nextCipher });
        offeredRecord = { ...record, metadataVersion: 4,
            metadata: await nextCipher.encryptRaw(SessionSharedMetadataV1Schema.parse({ ...sharedMetadata,
                summary: { text: 'Changed shared display', updatedAt: 4 } })),
            dataEncryptionKey: encodeBase64(await encoder.encryptEncryptionKey(nextKey, { suite: 'legacy', purpose: 'session' })) };
        const rotatedProjection = { ...projection, sourceMetadataVersion: 4,
            shared: await nextCrypto.encodeSharedDisplay({ ...display.shared, summaryText: 'Changed shared display' }) };
        offeredProjection = rotatedProjection;
        const rotatedKeyOpens = vi.spyOn(encryption!, 'decryptEncryptionKeys');
        try {
            await acquire(false);
            expect(rotatedKeyOpens.mock.calls.flatMap(([values]) => values).length).toBe(0);
            expect(readRow(id)?.metadata?.name).toBe('Independent private title');
            expect(readRow(id)?.metadata?.path ?? '').toBe('');
            expect(readRow(id)?.[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion).toBeUndefined();
            const releaseVisible = retainVisibleSessionListSurfaces([{ serverId, sessionId: id }]);
            try { await acquire(false); } finally { releaseVisible(); }
            expect(rotatedKeyOpens.mock.calls.flatMap(([values]) => values).length).toBe(1);
            expect(readRow(id)?.metadata?.summaryText).toBe('Changed shared display');
            expect(readRow(id)?.metadata?.path).toBe('/independent');
            expect(fullReads).toBe(0);
        } finally { rotatedKeyOpens.mockRestore(); }

        // Reobserve the same Session without demand, first with a fresh owner display and
        // then at a newer revision whose compact response has no display to open.
        offeredRecord = { ...offeredRecord, metadataVersion: 5 };
        offeredProjection = { ...rotatedProjection, sourceMetadataVersion: 5 };
        await acquire(false);
        const scope = { serverId, sessionId: id };
        expect(resolveDisplayIdentityForSessionFromState({ state: storage.getState(), ...scope }))
            .toEqual({ machineId: 'owner-machine', basePath: '' });
        offeredRecord = { ...offeredRecord, metadataVersion: 6 };
        offeredProjection = undefined;
        await acquire(false);
        expect(readRow(id)?.[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataVersion).toBe(6);
        expect(resolveDisplayMachineIdForSessionFromState({ state: storage.getState(), ...scope })).toBe('');
        expect(fullReads).toBe(0);
    }
});

it.each(['missing', 'unreadable'] as const)('falls back to full owner documents when the required owner display is %s', async kind => {
    const id = `owner-display-${kind}`;
    const serverId = 'owner-display-fallback-home';
    const secret = new Uint8Array(32).fill(51);
    const credentials = { token: 'owner-display-account', secret: encodeBase64(secret) };
    const accountMode = kind === 'unreadable' ? 'e2ee' as const : 'plain' as const;
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
        workspace: { name: 'Full owner title', path: '/full-owner', host: 'host' } });
    const record = { ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3,
        metadata: { name: 'Full owner title', path: '/full-owner', host: 'host' } }),
        ...(accountMode === 'e2ee' ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy' as const, secret }, ownerMetadata, randomBytes: size => new Uint8Array(size).fill(53) }) } : {}) };
    const display = projectSessionDisplayV1({ sharedMetadata: SessionSharedMetadataV1Schema.parse({ v: 1,
        summary: { text: 'Shared-only title', updatedAt: 3 } }), ownerMetadata });
    const encoder = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, kind === 'unreadable' ? { ...credentials, secret: encodeBase64(new Uint8Array(32).fill(52)) } : credentials), sessionMode: 'plain', accountMode,
        credentials: kind === 'unreadable' ? { ...credentials, secret: encodeBase64(new Uint8Array(32).fill(52)) } : credentials });
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
        shared: await encoder.encodeSharedDisplay(display.shared),
        ...(kind === 'unreadable' ? { owner: encoder.encodeOwnerDisplay(display.owner!) } : {}) });
    const wire = { sessions: [{ ...createCompactSessionListRowFixture(record), displayProjectionV1: projection }] };
    expect(V2SessionListResponseSchema.safeParse(wire).success).toBe(true);
    let fullReads = 0;
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    await fetchAndApplySessions({ serverId, credentials, encryption: null,
        accountCurrentness: accountMode === 'e2ee' ? createLegacyAccountEncryptionCurrentnessFixture({ secret }) : createPlainAccountEncryptionCurrentnessFixture(),
        sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
        request: async path => path === '/v2/sessions/read-batch'
            ? (fullReads++, Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: record } } }] }))
            : Response.json(wire),
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect(fullReads).toBe(1);
    expect(readRow(id)?.metadata).toMatchObject({ name: 'Full owner title', path: '/full-owner' });
    expect(storage.getState().sessions[id]).toBeUndefined();
});

function createHistoricalDisplayFixture(options: Readonly<{
    source?: 'query' | 'ordinary';
    failBatch?: boolean;
    onBatchRead?: () => void;
}> = {}) {
    const source = options.source ?? 'query';
    const serverId = `historical-display-${source}-home`;
    const regular = createPlainSessionCurrentProjectionRecordFixture({ id: 'historical', metadataVersion: 3,
        metadata: { name: 'Historical title', host: 'home', path: '/historical' } });
    const hidden = createPlainSessionCurrentProjectionRecordFixture({ id: 'hidden', metadataVersion: 3,
        metadata: { name: 'Private carrier', host: 'home', path: '/carrier',
            systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true } } });
    const inline = createPlainSessionCurrentProjectionRecordFixture({ id: 'inline', metadataVersion: 3,
        metadata: { name: 'Inline title', host: 'home', path: '/inline' } });
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: 'historical-viewer-template' }));
    const withoutDisplay = (record: typeof regular) => {
        const { displayProjectionV1: _displayProjection, ...summary } = createCompactSessionListRowFixture(record);
        return { ...summary, viewer };
    };
    const wire = SessionListQueryResponseV1Schema.parse({
        sessions: [withoutDisplay(regular), withoutDisplay(hidden), { ...createCompactSessionListRowFixture(inline), viewer }],
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    });
    const openedBatches: { ids: string[]; projection: string | null; accept: string | null }[] = [];
    const readRows = () => storage.getState().sessionListRowsByServerId[serverId] ?? {};
    const refresh = (signal?: AbortSignal) => fetchAndApplySessions({
        serverId, credentials: { token: 'historical-display-query' }, encryption: null, sessionDataKeys: new Map(),
        signal,
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), sessionListBackgroundHydrationMaxRows: 0,
        source: source === 'query' ? { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active', scope: 'my_work', attention: 'any',
            includeInactive: true, audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } } } : undefined,
        request: async (path, init) => {
            if (path === '/v2/sessions/query') return Response.json(wire);
            const url = new URL(path, 'https://historical-display-query.test');
            if (source === 'ordinary') {
                if (url.pathname === '/v2/sessions/active') return Response.json({ sessions: [] });
                if (url.pathname === '/v2/sessions') {
                    return Response.json(V2SessionListResponseSchema.parse({ sessions: wire.sessions }));
                }
            }
            if (url.pathname !== '/v2/sessions/read-batch' || options.failBatch) {
                return Response.json({ error: 'unavailable' }, { status: 503 });
            }
            const ids: string[] = JSON.parse(String(init.body)).sessionIds;
            openedBatches.push({ ids, projection: url.searchParams.get('projection'), accept: new Headers(init.headers).get('accept') });
            options.onBatchRead?.();
            return Response.json({ results: [regular, hidden].filter(record => ids.includes(record.id)).map(session => ({
                sessionId: session.id, detail: { status: 200, body: { session } },
            })) });
        },
        getCurrentSessionListRenderable: id => readRows()[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source, mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });

    return { serverId, regular, hidden, inline, openedBatches, readRows, refresh };
}

it('opens missing layout-one display data through the owner projection without prefetching full Sessions', async () => {
    const { regular, hidden, openedBatches, readRows, refresh } = createHistoricalDisplayFixture();
    const result = await refresh();
    const visibleTitles = () => result.sessionIds.map(id => readRows()[id]!)
        .filter(isUserFacingSession).map(row => row.metadata?.name);
    expect(visibleTitles()).toEqual(['Historical title', 'Inline title']);
    expect(readRows()[regular.id]?.viewer).toBeDefined();
    expect(readRows()[hidden.id]?.metadata?.hiddenSystemSession).toBe(true);
    expect(storage.getState().sessions[regular.id]).toBeUndefined();
    expect(openedBatches).toEqual([{
        ids: [regular.id, hidden.id],
        projection: SESSION_READ_BATCH_OWNER_METADATA_PROJECTION,
        accept: SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE,
    }]);

    expect(result.prefetchedFullSessionReads!.has(regular.id)).toBe(false);
    expect(result.prefetchedFullSessionReads!.has(hidden.id)).toBe(false);

    await refresh();
    expect(visibleTitles()).toEqual(['Historical title', 'Inline title']);
    expect(openedBatches).toHaveLength(1);
});

it('lists inactive historical owner Sessions through the ordinary Home index without exposing a hidden carrier', async () => {
    const { serverId, regular, hidden, inline, openedBatches, readRows, refresh } = createHistoricalDisplayFixture({ source: 'ordinary' });
    const result = await refresh();
    const state = storage.getState();

    expect(state.ordinarySessionListMembershipByServerId[serverId]).toEqual([regular.id, hidden.id, inline.id]);
    expect(state.sessionListIndexByServerId[serverId]?.flatMap(item => item.type === 'session' ? [item.sessionId] : []).sort())
        .toEqual([regular.id, inline.id].sort());
    expect(readRows()[regular.id]?.metadata?.name).toBe('Historical title');
    expect(readRows()[hidden.id]?.metadata?.hiddenSystemSession).toBe(true);
    expect(state.sessions[regular.id]).toBeUndefined();
    expect(result.prefetchedFullSessionReads!.size).toBe(0);
    expect(openedBatches).toEqual([{
        ids: [regular.id, hidden.id],
        projection: SESSION_READ_BATCH_OWNER_METADATA_PROJECTION,
        accept: SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE,
    }]);
});

it('publishes the inline historical-page sibling when the owner batch is unavailable', async () => {
    const { regular, inline, readRows, refresh } = createHistoricalDisplayFixture({ failBatch: true });

    const result = await refresh();

    expect(result.sessionIds).toContain(inline.id);
    expect(readRows()[inline.id]?.metadata?.name).toBe('Inline title');
    expect(isUserFacingSession(readRows()[inline.id]!)).toBe(true);
    expect(readRows()[regular.id]?.metadata?.name).toBeUndefined();
    expect(isUserFacingSession(readRows()[regular.id]!)).toBe(false);
    expect(result.prefetchedFullSessionReads!.has(regular.id)).toBe(false);
});

it('propagates cancellation of an in-flight historical owner batch', async () => {
    const controller = new AbortController();
    const { openedBatches, refresh } = createHistoricalDisplayFixture({ onBatchRead: () => controller.abort() });

    await expect(refresh(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(openedBatches[0]?.projection).toBe(SESSION_READ_BATCH_OWNER_METADATA_PROJECTION);
});

it('opens historical encrypted owner names without hydrating Session keys and keeps the mismatched Account locked', async () => {
    const serverId = 'historical-display-encrypted-home';
    const secret = new Uint8Array(32).fill(81);
    const otherAccountSecret = new Uint8Array(32).fill(82);
    const dataKey = new Uint8Array(32).fill(83);
    const ownerId = 'historical-owner';
    const mismatchedId = 'historical-mismatched';
    const encoder = await Encryption.create(secret);
    const encryption = await Encryption.create(secret);
    await encoder.initializeSessions(new Map([[ownerId, dataKey], [mismatchedId, dataKey]]), { serverId });
    const dataEncryptionKey = encodeBase64(await encoder.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
    const entries = [[ownerId, secret, 'Encrypted owner title'],
        [mismatchedId, otherAccountSecret, 'Other Account title']] as const;
    const records = await Promise.all(entries.map(async ([id, ownerSecret, name]) => ({
        ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }),
        encryptionMode: 'e2ee' as const,
        metadata: await encoder.getSessionEncryption(id)!.encryptRaw(SessionSharedMetadataV1Schema.parse({ v: 1 })),
        dataEncryptionKey,
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: ownerSecret },
            ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name, host: 'home', path: '/private' } }),
            randomBytes: size => new Uint8Array(size).fill(84),
        }),
    })));
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: 'historical-encrypted-viewer' }));
    const wire = SessionListQueryResponseV1Schema.parse({
        sessions: records.map(record => ({ ...createCompactSessionListRowFixture(record), viewer })),
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    });
    const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    const sessionDataKeys = new Map<string, Uint8Array>();
    const result = await fetchAndApplySessions({
        serverId, credentials: { token: 'historical-encrypted-display-query', secret: encodeBase64(secret) },
        encryption, sessionDataKeys, accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        sessionListBackgroundHydrationMaxRows: 0,
        source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active', scope: 'my_work', attention: 'any', includeInactive: true,
            audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } } },
        request: async (path, init) => {
            if (path === '/v2/sessions/query') return Response.json(wire);
            const url = new URL(path, 'https://historical-encrypted-display-query.test');
            if (url.pathname !== '/v2/sessions/read-batch') return Response.json({ error: 'unavailable' }, { status: 503 });
            const ids: string[] = JSON.parse(String(init.body)).sessionIds;
            return Response.json({ results: records.filter(record => ids.includes(record.id)).map(session => ({
                sessionId: session.id, detail: { status: 200, body: { session } },
            })) });
        },
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'query', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });

    expect(readRow(ownerId)?.metadata?.name).toBe('Encrypted owner title');
    expect(isUserFacingSession(readRow(ownerId)!)).toBe(true);
    expect(readRow(mismatchedId)?.metadataUnavailable).toBe(true);
    expect(readRow(mismatchedId)?.metadata?.name).toBeUndefined();
    expect(isUserFacingSession(readRow(mismatchedId)!)).toBe(false);
    expect(sessionDataKeys.size).toBe(0);
    expect(encryption.getSessionEncryption(ownerId)).toBeNull();
    expect(encryption.getSessionEncryption(mismatchedId)).toBeNull();
    expect(result.prefetchedFullSessionReads!.size).toBe(0);
});

it('opens a shared audience display without requiring or carrying an owner leaf', async () => {
    const id = 'shared-display';
    const serverId = 'shared-display-home';
    const { ownerMetadata: _ownerMetadata, ...base } = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 });
    const record = { ...base, agentState: null,
        share: { accessLevel: 'view' as const, canApprovePermissions: false },
        effectiveAccess: { v: 1 as const, level: 'view' as const, sources: [], capabilities: createSessionAccessFixture('view').capabilities } };
    const display = projectSessionDisplayV1({ sharedMetadata: SessionSharedMetadataV1Schema.parse({ v: 1,
        summary: { text: 'Shared recipient title', updatedAt: 3 } }) });
    const crypto = createSessionDisplayCrypto({ sessionMode: 'plain', credentials: { token: 'shared-display', secret: '' } });
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
        shared: await crypto.encodeSharedDisplay(display.shared) });
    const wire = { sessions: [{ ...createCompactSessionListRowFixture(record), displayProjectionV1: projection }] };
    expect(V2SessionListResponseSchema.safeParse(wire).success).toBe(true);
    let fullReads = 0;
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    await fetchAndApplySessions({ serverId, credentials: { token: 'shared-display', secret: '' }, encryption: null,
        sessionDataKeys: new Map(), contentDemand: 'list-projection', sessionListBackgroundHydrationMaxRows: 0,
        request: async path => path === '/v2/sessions/read-batch'
            ? (fullReads++, Response.json({ results: [] })) : Response.json(wire),
        getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    expect(fullReads).toBe(0);
    expect(readRow(id)?.metadata).toMatchObject({ summaryText: 'Shared recipient title' });
    expect(resolveDisplayMachineIdForSessionFromState({
        state: storage.getState(), serverId, sessionId: id,
    })).toBe('');
    expect(readRow(id)?.metadata?.name).toBeUndefined();
    expect(readRow(id)?.metadata?.path).toBe('');
    expect(storage.getState().sessions[id]).toBeUndefined();
});

it('reads a new shared Action caption after display metadata advances while Agent state stays current', async () => {
    const id = 'display-action-caption';
    const serverId = 'display-action-home';
    const credentials = { token: 'display-action-account', secret: '' };
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
        workspace: { name: 'Action owner', path: '/action', host: 'host' } });
    const initial = createPlainSessionCurrentProjectionRecordFixture({ id, active: true, metadataVersion: 1, agentStateVersion: 1,
        metadata: { name: 'Action owner', path: '/action', host: 'host' } });
    const requestId = 'action:display';
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, actionConfirmationsV1: { v: 1,
        requests: { [requestId]: { tool: 'Happier Action confirmation', kind: 'user_action', source: 'happier_action',
            arguments: { actionId: 'session.activity.get', preview: { sessionId: id }, sessionId: id, turnId: 'turn-1' },
            createdAt: 2, turnId: 'turn-1', responseTarget: { kind: 'happier_action_confirmation_v1', requestId,
                actionId: 'session.activity.get', inputDigestV1: `sha256:${'0'.repeat(64)}`,
                runtimeAccountId: 'runtime-account', sessionId: id, turnId: 'turn-1' } } }, completedRequests: {} } });
    const changed = { ...initial, metadataVersion: 2, metadata: JSON.stringify(sharedMetadata),
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1 };
    const semantic = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', credentials), sessionMode: 'plain', accountMode: 'plain', credentials });
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 2, metadataLayoutVersion: 1,
        shared: await crypto.encodeSharedDisplay(semantic.shared), owner: crypto.encodeOwnerDisplay(semantic.owner!) });
    let advanced = false;
    let fullReads = 0;
    const readRow = (sessionId: string) => storage.getState().sessionListRowsByServerId[serverId]?.[sessionId];
    const acquire = (fullDemand: boolean) => fetchAndApplySessions({ serverId, credentials, encryption: null,
        accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), sessionDataKeys: new Map(),
        contentDemand: fullDemand ? 'session' : 'list-projection', requiredHydrationSessionIds: fullDemand ? [id] : [],
        awaitSessionListHydration: true, sessionListBackgroundHydrationMaxRows: 0,
        request: async path => {
            const record = advanced ? changed : initial;
            if (path === '/v2/sessions/read-batch') {
                fullReads++;
                return Response.json({ results: [{ sessionId: id, detail: { status: 200, body: { session: record } } }] });
            }
            return Response.json({ sessions: [{ ...createCompactSessionListRowFixture(record),
                ...(advanced ? { displayProjectionV1: projection } : {}) }] });
        },
        getExistingSession: sessionId => storage.getState().sessions[sessionId], getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });
    await acquire(true);
    expect(readRow(id)?.currentRequestRef).toBeNull();
    expect(readRow(id)?.[SESSION_LIST_DOCUMENT_ADMISSION]?.openedAgentStateVersion).toBe(1);
    advanced = true;
    fullReads = 0;
    await acquire(false);
    expect(fullReads).toBe(1);
    expect(readRow(id)?.currentRequestRef).toMatchObject({ requestId });
    expect(storage.getState().sessions[id]?.metadataVersion).toBe(1);
});

it.each([
    { displayDemand: 'owner-only', listDemand: undefined },
    { displayDemand: 'owner and shared', listDemand: 'list-projection' },
] as const)('keeps the authenticated ordinary display ($displayDemand) when full owner documents are unavailable', async ({ listDemand }) => {
    const serverId = 'home-ordinary-owner-display';
    const sessionId = 'ordinary-owner-session';
    const secret = new Uint8Array(32).fill(91);
    const sessionKey = new Uint8Array(32).fill(92);
    const credentials = { token: 'home-ordinary-owner-account', secret: encodeBase64(secret) };
    const encryption = await Encryption.create(secret);
    const encoder = await Encryption.create(secret);
    await encoder.initializeSessions(new Map([[sessionId, sessionKey]]), { serverId });
    const sessionEncryption = encoder.getSessionEncryption(sessionId)!;
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1 });
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Retained Session', path: '/owned', host: 'desk' } });
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const displayCrypto = createSessionDisplayCrypto({
        accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
        sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption,
    });
    const record = {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadataVersion: 4 }),
        encryptionMode: 'e2ee' as const,
        metadata: await sessionEncryption.encryptRaw(sharedMetadata),
        // The released owner read requires a well-formed envelope. This historical
        // write used Account material that the current signed client does not hold.
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: new Uint8Array(32).fill(93) },
            ownerMetadata,
            randomBytes: size => new Uint8Array(size).fill(94),
        }),
        dataEncryptionKey: encodeBase64(await encoder.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' })),
        displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 4, metadataLayoutVersion: 1,
            shared: await displayCrypto.encodeSharedDisplay(display.shared), owner: displayCrypto.encodeOwnerDisplay(display.owner!) }),
    };
    let fullReads = 0;
    let compactDisplayAlreadyOpened = false;
    let response: typeof record | Omit<typeof record, 'displayProjectionV1'> = record;
    const sessionDataKeys = new Map<string, Uint8Array>();
    const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    const acquire = (full: boolean) => fetchAndApplySessions({
        serverId, credentials, encryption, sessionDataKeys,
        accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        contentDemand: full ? 'session' : listDemand,
        sessionListEagerHydrationCount: 0, sessionListBackgroundHydrationMaxRows: 0,
        requiredHydrationSessionIds: full ? [sessionId] : [], awaitSessionListHydration: true,
        request: async path => {
            if (new URL(path, 'https://ordinary-owner.test').pathname === '/v2/sessions/read-batch') {
                fullReads++;
                return Response.json(SessionReadBatchResponseV1Schema.parse({
                    results: [{ sessionId, detail: { status: 200, body: { session: response } } }],
                }));
            }
            const compact = createCompactSessionListRowFixture(response);
            return Response.json({ sessions: [compactDisplayAlreadyOpened && listDemand === undefined
                ? { ...compact, displayProjectionV1: undefined } : compact] });
        },
        getExistingSession: id => storage.getState().sessions[id], getCurrentSessionListRenderable: readRow,
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
    });

    await acquire(false);
    expect(fullReads).toBe(0);
    const compactRow = readRow(sessionId)!;
    expect(compactRow.metadata?.name).toBe('Retained Session');
    expect(compactRow[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion)
        .toBe(listDemand === undefined ? undefined : record.metadataVersion);
    compactDisplayAlreadyOpened = true;

    await acquire(true);
    expect(fullReads).toBe(1);
    const locked = storage.getState().sessions[sessionId];
    expect(locked).toMatchObject({ metadata: null, ownerMetadataView: null, agentState: null,
        encryptedContentAvailability: 'encrypted_content_unavailable' });
    const row = readRow(sessionId)!;
    expect(row.metadata?.name).toBe('Retained Session');
    expect(row.metadataVersion).toBe(record.metadataVersion);
    expect(row[SESSION_LIST_DOCUMENT_ADMISSION]?.openedMetadataVersion)
        .toBe(listDemand === undefined ? undefined : record.metadataVersion);
    expect(isUserFacingSession(row)).toBe(true);
    expect(buildSessionFromListRenderable(row, { baseSession: locked, serverId })).toMatchObject({
        ownerMetadataView: null, encryptedContentAvailability: 'encrypted_content_unavailable',
    });

    const { displayProjectionV1: _oldDisplay, ...newer } = record;
    response = { ...newer, metadataVersion: record.metadataVersion + 1 };
    await acquire(true);
    expect(fullReads).toBe(2);
    const newerRow = readRow(sessionId)!;
    expect(newerRow.metadata).toBeNull();
    expect(isUserFacingSession(newerRow)).toBe(false);
});


it.each([
    { mode: 'plain', role: 'owner', demand: 'cold' },
    { mode: 'e2ee', role: 'owner', demand: 'cold' },
    { mode: 'plain', role: 'view', demand: 'cold' },
    { mode: 'e2ee', role: 'view', demand: 'cold' },
    { mode: 'e2ee', role: 'owner', demand: 'visible' },
    { mode: 'e2ee', role: 'view', demand: 'visible' },
    { mode: 'e2ee', role: 'owner', demand: 'cold', plainAccount: true },
    { mode: 'e2ee', role: 'owner', demand: 'cold', markedOnly: true },
    { mode: 'e2ee', role: 'owner', demand: 'cold', demoted: true },
] as const)('derives the roster from Session content for %j', async (scenario) => {
    const { mode, role, demand } = scenario;
    const accountMode = 'plainAccount' in scenario ? 'plain' : mode;
    const markedOnly = 'markedOnly' in scenario;
    const demoted = 'demoted' in scenario;
    const previousServerId = getActiveServerSnapshot().serverId;
    const home = await upsertAndActivateServer({ serverUrl: 'https://cold-bots-' + mode + '-' + role + '.test' });
    const serverId = home.id;
    const secret = new Uint8Array(32).fill(67);
    const viewerSecret = role === 'view' ? new Uint8Array(32).fill(91) : secret;
    const credentials = { token: 'cold-bots-account', secret: accountMode === 'e2ee' ? encodeBase64(viewerSecret) : '' };
    const botIds = ['bot-crab', 'bot-cat'] as const;
    const ids = [...Array.from({ length: 200 }, (_, index) => 'ordinary-' + index), ...botIds];
    const keys = new Map(ids.map((id, index) => [id, new Uint8Array(32).fill(index + 1)]));
    const encoder = await Encryption.create(secret);
    const encryption = accountMode === 'e2ee' ? await Encryption.create(viewerSecret) : null;
    encoder.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    encryption?.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    if (mode === 'e2ee') await encoder.initializeSessions(keys, { serverId });
    const accountCurrentness = accountMode === 'e2ee'
        ? createLegacyAccountEncryptionCurrentnessFixture({ secret: viewerSecret })
        : createPlainAccountEncryptionCurrentnessFixture();
    const accountOwnerContent = createPredecessorSessionOwnerWriteContentFixture(accountMode, credentials);
    const faces = { 'bot-crab': { body: 'crab' }, 'bot-cat': { body: 'cat' } } as const;
    const sessions = await Promise.all(ids.map(async id => {
        const face = id === 'bot-crab' || id === 'bot-cat' ? faces[id] : undefined;
        const shared = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Shared ' + id, updatedAt: 3 },
            ...(face && !markedOnly ? { bot: { kind: 'bot' }, botFace: face } : {}) });
        const owner = SessionOwnerMetadataV1Schema.parse({
            v: 1,
            workspace: { name: 'Owner ' + id, path: '/repo', host: 'host' },
            ...(shared.bot ? { work: { bot: shared.bot } } : {}),
        });
        const recipient = face !== undefined && role === 'view';
        const base = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3, active: false });
        const access = recipient ? { v: 1 as const, level: 'view' as const, sources: [],
            capabilities: createSessionAccessFixture('view').capabilities } : undefined;
        const row = createCompactSessionListRowFixture({ ...base, ...(access ? {
            effectiveAccess: access, share: { accessLevel: 'view', canApprovePermissions: false },
        } : {}) });
        const displayInput = { sharedMetadata: shared, accountMode, ...(recipient ? {} : { ownerMetadata: owner }) };
        const display = projectSessionDisplayV1(displayInput);
        const ownerDisplay = face && markedOnly && display.owner ? { ...display.owner, isBot: true as const } : display.owner;
        const sessionEncryption = encoder.getSessionEncryption(id);
        const crypto = createSessionDisplayCrypto({ accountOwnerContent, sessionMode: mode, accountMode,
            credentials, sessionEncryption });
        let projection = SessionDisplayProjectionV1Schema.parse({
            v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
            shared: await crypto.encodeSharedDisplay(display.shared),
            ...(ownerDisplay ? { owner: crypto.encodeOwnerDisplay(ownerDisplay) } : {}),
        });
        if (face && demoted) {
            if (!sessionEncryption || !accountOwnerContent.material) throw new Error('Expected the owning keys');
            const ownerMetadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({
                ownerMetadata: owner, ...accountOwnerContent, material: accountOwnerContent.material, randomBytes: tweetnacl.randomBytes,
            });
            const metadata = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: owner });
            const patch = await prepareSessionMetadataTuplePatchV1({
                current: { mode: 'owner', metadataLayoutVersion: 1, metadataVersion: 3,
                    value: { metadata, sharedMetadata: shared, ownerMetadata: owner, agentState: null },
                    sharedMetadataCiphertext: await sessionEncryption.encryptRaw(shared),
                    displayProjectionV1: projection, ownerMetadataEnvelope, agentStateVersion: 0, agentStateCiphertext: null },
                mutation: { kind: 'metadata', update: ({ bot: _bot, ...retained }) => retained },
                crypto: { ...crypto, readOwnerDisplayAccountMode: () => accountMode,
                    encryptPayload: payload => sessionEncryption.encryptRaw(payload), encodeOwnerMetadata: () => ownerMetadataEnvelope },
            });
            if (patch?.mode !== 'owner' || !patch.displayProjectionV1) throw new Error('Expected a new owner tuple');
            expect(patch.displayProjectionV1.owner).not.toEqual(projection.owner);
            const openedOwner = openSessionOwnerDisplayEnvelopeV1({
                accountMode, envelope: patch.displayProjectionV1.owner, material: accountOwnerContent.material,
            });
            if (!openedOwner.ok) throw new Error('Expected the demoted owner display');
            expect(openedOwner.display.name).toBe('Owner ' + id);
            expect(openedOwner.display).not.toHaveProperty('isBot');
            projection = patch.displayProjectionV1;
        }
        const recipientPublicKey = (encryption ?? encoder).contentDataKey;
        return { ...row, encryptionMode: mode, metadataVersion: projection.sourceMetadataVersion,
            dataEncryptionKey: mode === 'e2ee' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: 'legacy', purpose: 'session', dataKey: keys.get(id)!, recipientPublicKey, randomBytes: tweetnacl.randomBytes,
            })) : null,
            displayProjectionV1: projection,
        };
    }));
    const wire = V2SessionListResponseSchema.parse({ sessions });
    for (const row of wire.sessions.filter(session => session.id === 'bot-crab' || session.id === 'bot-cat')) {
        const ownerEnvelope = row.displayProjectionV1?.owner;
        if (role === 'view') expect(ownerEnvelope).toBeUndefined();
        else if (accountMode === 'plain') {
            expect(ownerEnvelope?.t).toBe('plain');
            if (ownerEnvelope?.t === 'plain') expect(ownerEnvelope.v.display).not.toHaveProperty('isBot');
        } else {
            expect(ownerEnvelope?.t).toBe('encrypted');
            const opened = openSessionOwnerDisplayEnvelopeV1({ accountMode, envelope: ownerEnvelope, material: accountOwnerContent.material });
            if (!opened.ok) throw new Error(opened.reason);
            expect(opened.display.isBot).toBe(demoted ? undefined : true);
        }
    }
    const keyOpens = encryption ? vi.spyOn(encryption, 'decryptEncryptionKeys') : undefined;
    const roster = await renderHook(() => {
        const bots = useOrderedBots();
        return { bots, names: useOrderedBotNames(bots) };
    });
    const releaseVisibility = demand === 'visible'
        ? retainVisibleSessionListSurfaces(botIds.map(sessionId => ({ serverId, sessionId })))
        : undefined;
    let listReads = 0;
    try {
        await act(async () => {
            await fetchAndApplySessions({ serverId, credentials, encryption, accountCurrentness,
                sessionDataKeys: new Map(), sessionListEagerHydrationCount: 0, sessionListBackgroundHydrationMaxRows: 0,
                request: async path => {
                    if (new URL(path, 'https://cold-bots.test').pathname === '/v2/sessions') {
                        listReads++;
                        return Response.json(wire);
                    }
                    throw new Error('The compact list should supply the display: ' + path);
                },
                getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
                applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
                applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
                applySessions() {}, log: { log() {} },
            });
        });
        expect(listReads).toBe(1);
        expect(Object.keys(storage.getState().sessionListRowsByServerId[serverId] ?? {})).toHaveLength(ids.length);
        const { bots, names } = roster.getCurrent();
        const shouldShowBots = !markedOnly && !demoted && (mode === 'plain' || accountMode === 'e2ee');
        expect.soft(bots.map((bot, index) => [bot.sessionId, names[index], bot.face.face?.body]).sort()).toEqual(shouldShowBots ? [
            ['bot-cat', 'Shared bot-cat', 'cat'],
            ['bot-crab', 'Shared bot-crab', 'crab'],
        ] : []);
        const botKeyEnvelopes = mode === 'e2ee' && accountMode === 'e2ee' && !demoted
            ? wire.sessions.filter(row => row.id === 'bot-crab' || row.id === 'bot-cat').map(row => row.dataEncryptionKey).sort()
            : [];
        expect(keyOpens?.mock.calls.flatMap(([envelopes]) => envelopes).sort() ?? []).toEqual(botKeyEnvelopes);
    } finally {
        releaseVisibility?.();
        keyOpens?.mockRestore();
        await roster.unmount();
        if (previousServerId) await setActiveServerId(previousServerId);
        await removeServerProfile(serverId);
    }
});

it('measures the wire cost of adding an optional marker to the Account-sealed owner leaf', () => {
    const payload = { v: 1, audience: 'owner', purpose: 'session_owner_display', display: { v: 1, name: 'Private' } };
    const seal = (value: unknown) => sealAccountScopedBlobCiphertext({ kind: 'session_owner_display', payload: value,
        material: { type: 'legacy', secret: new Uint8Array(32).fill(67) },
        randomBytes: tweetnacl.randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    });
    const ordinary = seal(payload);
    const bot = seal({ ...payload, display: { ...payload.display, isBot: true } });
    expect(decodeBase64(bot).length - decodeBase64(ordinary).length).toBe(13);
});

it('opens a cold shared inline Bot without reading exact snapshots or recovery history until visible', async () => {
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const accountId = 'shared-session-recipient';
    const previousSecret = new Uint8Array(32).fill(81);
    const currentSecret = new Uint8Array(32).fill(82);
    const contentRoot = deriveAccountContentRootV2(currentSecret);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const credentials = { token: 'shared-session-recipient-token', rotatedContent: {
        contentRoot: encodeBase64(contentRoot), recoveryLocator: rotated.recoveryLocator,
    } };
    const previousServerId = getActiveServerSnapshot().serverId;
    const { id: serverId } = await upsertAndActivateServer({ serverUrl: 'https://shared-inline-display.test' });
    const requests: string[] = [];
    const encryption = Encryption.createForRotatedAccount({
        contentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
        readContentRoot: async () => contentRoot.slice(),
        readHistory: createScopedRecoveryHistoryReader({
            transport: { key: serverId, async read(path, init, _options, consume) {
                requests.push((init?.method ?? 'GET') + ' ' + path);
                return consume(Response.json(rotated.historyResponse));
            } },
            homeId, accountId, signingKeyFingerprint: rotated.currentness.signingKeyFingerprint,
            rotatedContentKeyFingerprint: rotated.currentness.rotatedContentKeyFingerprint,
            isCurrent: () => true,
        }),
    });
    const encoder = await Encryption.create(new Uint8Array(32).fill(83));
    const priorRecipient = tweetnacl.box.keyPair.fromSecretKey(decodeBase64(rotated.legacyContentKey, 'base64url')).publicKey;
    const currentRecipient = decodeBase64(rotated.historyResponse.binding.xWingDraft11Pk, 'base64url');
    const botIds = ['bot-inline', 'bot-without-inline', 'bot-older-key'];
    const ids = [...botIds, ...Array.from({ length: 197 }, (_, index) => 'ordinary-' + index)];
    const keys = new Map(ids.map((id, index) => [id, new Uint8Array(32).fill(index + 1)]));
    await encoder.initializeSessions(keys, { serverId });
    const access = { v: 1 as const, level: 'view' as const, sources: [],
        capabilities: createSessionAccessFixture('view').capabilities };
    const records = await Promise.all(ids.map(async id => {
        const shared = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: id, updatedAt: 3 },
            ...(botIds.includes(id) ? { bot: { kind: 'bot' } } : {}) });
        const sessionEncryption = encoder.getSessionEncryption(id)!;
        const crypto = createSessionDisplayCrypto({ sessionMode: 'e2ee', credentials, sessionEncryption });
        const { ownerMetadata: _owner, ...base } = createPlainSessionCurrentProjectionRecordFixture({
            id, metadataVersion: 3, active: false,
        });
        const key = { purpose: 'session' as const, dataKey: keys.get(id)!, randomBytes: tweetnacl.randomBytes };
        return { ...base, effectiveAccess: access, share: { accessLevel: 'view' as const, canApprovePermissions: false },
            encryptionMode: 'e2ee' as const, metadata: await sessionEncryption.encryptRaw(shared), agentState: null,
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1(id === 'bot-older-key'
                ? { ...key, suite: 'legacy', recipientPublicKey: priorRecipient }
                : { ...key, suite: 'other', recipientPublicKey: currentRecipient, kem: xWingDraft11Kem })),
            ...(id === 'bot-without-inline' ? {} : { displayProjectionV1: SessionDisplayProjectionV1Schema.parse({
                v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
                shared: await crypto.encodeSharedDisplay(projectSessionDisplayV1({ sharedMetadata: shared }).shared),
            }) }),
        };
    }));
    const wire = V2SessionListResponseSchema.parse({ sessions: records.map(createCompactSessionListRowFixture) });
    const roster = await renderHook(() => useOrderedBots().map(bot => bot.sessionId).sort());
    const sessionDataKeys = new Map<string, Uint8Array>();
    const reload = () => fetchAndApplySessions({
        serverId, credentials, encryption, accountCurrentness: rotated.currentness, sessionDataKeys,
        sessionListEagerHydrationCount: 0, sessionListBackgroundHydrationMaxRows: 0,
        request: async (path, init) => {
            const pathname = new URL(path, 'https://shared-inline-display.test').pathname;
            requests.push((init?.method ?? 'GET') + ' ' + pathname);
            if (pathname === '/v2/sessions') return Response.json(wire);
            if (pathname === '/v2/sessions/read-batch') {
                const { sessionIds } = JSON.parse(String(init?.body)) as { sessionIds: string[] };
                return Response.json(SessionReadBatchResponseV1Schema.parse({
                    results: records.filter(record => sessionIds.includes(record.id))
                        .map(session => ({ sessionId: session.id, detail: { status: 200, body: { session } } })),
                }));
            }
            throw new Error('Unexpected shared Session request ' + path);
        },
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[serverId]?.[id],
        applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
        applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
        applySessions() {}, log: { log() {} },
    });
    try {
        await act(async () => { await reload(); });
        expect.soft(requests).toEqual(['GET /v2/sessions']);
        expect.soft(roster.getCurrent()).toEqual(['bot-inline']);
        requests.length = 0;
        const visible = retainVisibleSessionListSurfaces(botIds.slice(1).map(sessionId => ({ serverId, sessionId })));
        try {
            await act(async () => { await reload(); });
            expect(roster.getCurrent()).toEqual(botIds.slice().sort());
            expect(requests).toContain('POST /v2/sessions/read-batch');
            expect(requests).toContain('POST ' + ACCOUNT_RECOVERY_HISTORY_PATH_V1);
        } finally {
            visible();
        }
    } finally {
        await roster.unmount();
        if (previousServerId) await setActiveServerId(previousServerId);
        await removeServerProfile(serverId);
    }
});
