import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';

import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { act, createDeferred, renderHook } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, deliverServerSocketUpdate, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();

const { Encryption } = await import('@/sync/encryption/encryption');
const { sync } = await import('@/sync/sync');
const { storage } = await import('@/sync/domains/state/storage');
const { SESSION_LIST_DOCUMENT_ADMISSION } = await import('@/sync/domains/session/sessionDocumentAdmission');
const { setRouteAnchorSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { useHydrateSessionForRoute } = await import('./useHydrateSessionForRoute');
afterEach(async () => { await homes.reset(); });

describe('Opening a newly started Session', () => {
    it.each([
        ['plain', 'read-first'], ['plain', 'push-first'], ['plain', 'newer-clock'], ['plain', 'newer-document'],
        ['plain', 'metadata-hints'], ['e2ee', 'metadata-hints'],
        ['e2ee', 'read-first'], ['e2ee', 'push-first'], ['e2ee', 'newer-clock'], ['e2ee', 'newer-document'],
    ] as const)('opens from the Home when %s and %s', async (mode, order) => {
        const accountId = 'starting-account';
        const serverUrl = 'https://starting-session.test';
        const serverIdentityId = 'srv_starting_session';
        const id = `just-started-${mode}-${order}`;
        const secret = new Uint8Array(32).fill(71);
        const key = new Uint8Array(32).fill(72);
        const credentials = { token: createAccountTokenForTests(accountId),
            ...(mode === 'e2ee' ? { secret: encodeBase64(secret) } : {}) };
        const localHomeId = await homes.addHome({ name: 'Starting Session Home', serverUrl,
            serverIdentityId, accountId, accountEncryptionMode: mode, credentials });
        const emptyPages = { sessions: [], nextCursor: null, hasNext: false };
        homes.answer(localHomeId, '/v2/sessions', { body: emptyPages });
        homes.answer(localHomeId, '/v2/sessions/active', { body: emptyPages });
        const metadataHints = order === 'metadata-hints';
        const row = createPlainSessionCurrentProjectionRecordFixture({
            id, seq: 1, createdAt: 1, updatedAt: 2, active: true, activeAt: 2,
            metadataVersion: metadataHints ? 6 : 1, agentStateVersion: metadataHints ? 2 : 1, metadata: { path: '/repo', host: 'home' },
        });
        const plain = { ...row, displayProjectionV1: createCompactSessionListRowFixture(row).displayProjectionV1 };
        let first = plain;
        if (mode === 'e2ee') {
            const writer = await Encryption.create(secret);
            writer.configureNativeCryptoWorker({ routing: { mode: 'off' } });
            homes.answer(localHomeId, '/v1/account/encryption/currentness', { body: {
                ...createPlainAccountEncryptionCurrentnessFixture(), mode,
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(deriveAccountSigningPublicKey(secret)),
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(writer.contentDataKey),
                recipientEnvelopeReadiness: { status: 'available' },
            } });
            await writer.initializeSessions(new Map([[id, key]]), { serverId: serverIdentityId });
            if (plain.ownerMetadata?.t !== 'plain') throw new Error('Expected plaintext owner fixture');
            const sessionEncryption = writer.getSessionEncryption(id)!;
            const display = projectSessionDisplayV1({ sharedMetadata: JSON.parse(plain.metadata!), ownerMetadata: plain.ownerMetadata.v });
            const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: mode, display: display.shared,
                encryptPayload: payload => sessionEncryption.encryptRaw(payload) });
            const owner = sealSessionOwnerDisplayEnvelopeV1({
                accountMode: mode, display: display.owner!,
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                material: { type: 'legacy', secret }, randomBytes: length => new Uint8Array(length).fill(74),
            });
            if (!shared.ok || !owner.ok) throw new Error('Expected Session display fixtures');
            first = {
                ...plain, encryptionMode: mode,
                displayProjectionV1: { v: 1, metadataLayoutVersion: 1, sourceMetadataVersion: plain.metadataVersion,
                    shared: shared.envelope, owner: owner.envelope },
                metadata: await writer.getSessionEncryption(id)!.encryptRaw(JSON.parse(plain.metadata!)),
                dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                    material: { type: 'legacy', secret }, ownerMetadata: plain.ownerMetadata.v,
                    randomBytes: length => new Uint8Array(length).fill(73),
                }),
            };
        }
        if (!first.displayProjectionV1) throw new Error('Expected a current display projection');
        const hasListRow = order === 'newer-clock';
        if (hasListRow) homes.answer(localHomeId, '/v2/sessions', { body: { ...emptyPages,
            sessions: [createCompactSessionListRowFixture(first)], observationCursor: 1,
        } });
        const newerDocument = order === 'newer-document';
        const pushed = newerDocument
            ? { ...first, updatedAt: 3, activeAt: 3, metadataVersion: 2,
                displayProjectionV1: { ...first.displayProjectionV1, sourceMetadataVersion: 2 } }
            : hasListRow ? { ...first, updatedAt: 3, activeAt: 3 } : first;
        const previouslyRead = { ...first, updatedAt: 1, metadataVersion: 5,
            displayProjectionV1: { ...first.displayProjectionV1, sourceMetadataVersion: 5 } };
        const latest = metadataHints
            ? { ...first, updatedAt: 16, metadataVersion: 16,
                displayProjectionV1: { ...first.displayProjectionV1, sourceMetadataVersion: 16 } }
            : pushed;
        const release = createDeferred<void>();
        const releaseNewerDocument = createDeferred<void>();
        let opening = false;
        let detailReads = 0;
        homes.answer(localHomeId, `GET /v2/sessions/${id}`, { select: () => {
            if (metadataHints && !opening) return { body: { session: previouslyRead, observationCursor: 1 } };
            detailReads++;
            if (detailReads === 1) {
                return { body: { session: first, observationCursor: 1 }, respondAfter: release.promise };
            }
            return { body: { session: latest, observationCursor: 16 },
                ...(newerDocument || metadataHints ? { respondAfter: releaseNewerDocument.promise } : {}) };
        } });
        homes.answer(localHomeId, `/v1/sessions/${id}/turns`, {
            body: { v: 1, sessionId: id, updatedAt: latest.updatedAt, turns: [] },
        });
        homes.answer(localHomeId, `GET /v1/sessions/${id}/messages`, {
            body: { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null },
        });
        const sockets: Socket[] = [];
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
            request: createSessionReadBatchFetchBoundary(homes.request), configureSocket: socket => {
                configureConnectedServerSocketBoundary(socket);
                sockets.push(socket);
            } });
        const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
        const route = () => useHydrateSessionForRoute(id, 'new-session-route', {
            serverId, includeTurnsProjection: true,
        });
        let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof route>>>> | undefined;
        try {
            await settleInitialHomeReadsForTest();
            const readAccountSocket = () => sockets.findLast(socket => socket.connected && socket.listenersAny().length > 0);
            await vi.waitFor(() => expect(readAccountSocket()).toBeDefined());
            if (hasListRow) {
                await vi.waitFor(() => expect(storage.getState().sessionListRowsByServerId[serverId]?.[id]).toBeDefined());
                expect(storage.getState().sessions[id]).toBeUndefined();
            }
            if (metadataHints) {
                await expect(sync.ensureSessionVisibleForMessageRoute(id, {
                    serverId, hydrateMessages: false, includeTurnsProjection: false,
                })).resolves.toMatchObject({ kind: 'available', sessionId: id });
                expect(storage.getState().sessions[id]?.metadataVersion).toBe(5);
            }
            opening = true;
            setRouteAnchorSessionId(id, serverId);
            hook = await renderHook(route);
            await vi.waitFor(() => expect(detailReads).toBe(1));
            // Observe the same pending read's result as the mounted route. An equal
            // tuple can appear on screen even when the owner misclassifies its reply.
            const routeRead = sync.ensureSessionVisibleForMessageRoute(id, {
                serverId, includeTurnsProjection: true, hydrateMessages: false,
            });
            const push = () => deliverServerSocketUpdate(readAccountSocket()!, {
                id: `birth-${id}`, seq: 2, createdAt: pushed.updatedAt,
                body: { ...pushed, t: 'new-session', ...(order === 'read-first' ? { activeAt: 3 } : {}) },
            });
            const pushMetadataHint = (version: number) => deliverServerSocketUpdate(readAccountSocket()!, {
                id: `metadata-${version}-${id}`, seq: version, createdAt: version,
                body: { t: 'update-session', id, metadataDocument: 'omitted', metadataLayoutVersion: 1, metadataVersion: version },
            });
            if (metadataHints) {
                for (let version = 7; version <= 16; version++) {
                    await act(async () => pushMetadataHint(version));
                    await vi.waitFor(() => {
                        const session = storage.getState().sessions[id];
                        expect(session?.[SESSION_LIST_DOCUMENT_ADMISSION]?.observedMetadataVersion).toBe(version);
                    });
                }
                expect(detailReads).toBe(1);
            } else if (order !== 'read-first') {
                await act(async () => push());
                await vi.waitFor(() => expect(storage.getState().sessions[id]).toMatchObject({
                    serverId, active: true, metadataVersion: pushed.metadataVersion, updatedAt: pushed.updatedAt,
                }));
                expect(storage.getState().sessions[id]?.ownerMetadataView).toBeUndefined();
                expect(detailReads).toBe(1);
            }
            await act(async () => {
                release.resolve();
                const result = await routeRead;
                if (metadataHints) {
                    expect(storage.getState().sessions[id]).toMatchObject({
                        metadataVersion: 6, agentStateVersion: 2, ownerMetadataView: { path: '/repo' },
                    });
                    expect(storage.getState().sessions[id]?.[SESSION_LIST_DOCUMENT_ADMISSION]).toMatchObject({
                        openedMetadataVersion: 6, openedAgentStateVersion: 2, observedMetadataVersion: 16,
                    });
                }
                if (!newerDocument) expect(result).toMatchObject({ kind: 'available', sessionId: id, serverId });
                else expect(result.kind).not.toBe('available');
            });
            if (newerDocument) {
                await vi.waitFor(() => expect(detailReads).toBe(2));
                expect(storage.getState().sessions[id]?.ownerMetadataView).toBeUndefined();
                await act(async () => releaseNewerDocument.resolve());
            }
            await vi.waitFor(() => expect(hook!.getCurrent()).toMatchObject({ kind: 'available', sessionId: id, serverId }));
            if (metadataHints) {
                expect(detailReads).toBe(1);
                // The accepted foreground Session now drives Sync's existing deferred reconciliation.
                await act(async () => sync.onSessionVisible(id));
                await vi.waitFor(() => expect(detailReads).toBe(2));
                expect(hook!.getCurrent().kind).toBe('available');
                await act(async () => releaseNewerDocument.resolve());
            }
            if (order === 'read-first') {
                expect(detailReads).toBe(1);
                await act(async () => push());
                await vi.waitFor(() => expect(storage.getState().sessions[id]?.activeAt).toBe(3));
                expect(hook.getCurrent().kind).toBe('available');
            }
            await vi.waitFor(() => expect(storage.getState().sessions[id]).toMatchObject({
                metadataVersion: latest.metadataVersion, ownerMetadataView: { path: '/repo' },
            }));
            if (order !== 'read-first') expect(detailReads).toBe(newerDocument || metadataHints ? 2 : 1);
            else expect(detailReads).toBeLessThanOrEqual(2);
        } finally {
            release.resolve();
            releaseNewerDocument.resolve();
            await hook?.unmount();
            setRouteAnchorSessionId(null);
            await connection.dispose();
        }
    });
});
