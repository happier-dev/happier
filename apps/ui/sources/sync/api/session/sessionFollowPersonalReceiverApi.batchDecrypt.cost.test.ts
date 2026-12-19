import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { SessionMessageV1Schema, type SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readOpenedSessionFollowOriginalV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { sealSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import { SessionFollowObserveAccountSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { openSessionStoredContent, type SessionStoredContentContext } from '@happier-dev/sync-client';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { deriveContentPublicKey } from '@/sync/encryption/encryption';
import { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { readScopedAccountEncryption, resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { createFakeCryptoWorker } from '@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import { resetNativeCryptoWorkerCapabilityCacheForTests } from '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerRouting';
import { resetNativeCryptoWorkerQueueLifecycleForTests } from '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerQueue';
import type {
    CryptoWorkerBatchRequest,
    NativeCryptoWorker,
    NativeCryptoWorkerAesGcmJsonItem,
    NativeCryptoWorkerBatchResult,
} from '@/sync/encryption/nativeCryptoWorker/types';
import {
    createDataKeyAccountEncryptionCurrentnessFixture,
    createLegacyAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
    createPlainSessionByIdResponseFixture,
    createSessionAccessFixture,
    createSessionDataKeyFixture,
    createSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred, standardCleanup } from '@/dev/testkit';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const sessionBatchBoundary = createSessionReadBatchFetchBoundary(homes.request);
installHomeGovernanceBoundaries({ ...homes, request: sessionBatchBoundary });
installDisconnectedServerSocketBoundary();

const { getStorage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { readSessionFollowRuleInputs } = await import('./sessionFollowRulesApi');
const { visitSessionFollowPersonalReceiverOriginals } = await import('./sessionFollowPersonalReceiverApi');

const initial = getStorage().getState();
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

type E2eeAccountMode = 'dataKey' | 'legacy';

type RecordedAesBatch = Readonly<{
    itemCount: number;
    payloads: readonly string[];
    signal: AbortSignal | undefined;
}>;

type AesBatchHook = (
    request: CryptoWorkerBatchRequest<NativeCryptoWorkerAesGcmJsonItem>,
    inner: NativeCryptoWorker,
) => Promise<NativeCryptoWorkerBatchResult<unknown | null>> | null;

function createRecordingCryptoWorker() {
    const inner = createFakeCryptoWorker();
    const aesBatches: RecordedAesBatch[] = [];
    let secretboxCalls = 0;
    let aesHook: AesBatchHook | null = null;
    const worker: NativeCryptoWorker = {
        probe: () => inner.probe(),
        decryptDataKeyEnvelopeV1: (request) => inner.decryptDataKeyEnvelopeV1(request),
        decryptSecretboxJson: (request) => {
            secretboxCalls += 1;
            return inner.decryptSecretboxJson(request);
        },
        decryptAesGcmJson: async (request) => {
            aesBatches.push({
                itemCount: request.items.length,
                payloads: request.items.map((item) => item.encryptedPayloadBase64),
                signal: request.signal,
            });
            if (aesHook) {
                const intercepted = aesHook(request, inner);
                if (intercepted) return await intercepted;
            }
            return await inner.decryptAesGcmJson(request);
        },
    };
    return {
        worker,
        aesBatches,
        getSecretboxCalls: () => secretboxCalls,
        setAesHook: (hook: AesBatchHook | null) => {
            aesHook = hook;
        },
    };
}

beforeEach(async () => {
    await homes.reset();
    resetNativeCryptoWorkerCapabilityCacheForTests();
    resetNativeCryptoWorkerQueueLifecycleForTests();
    installHomeGovernanceBoundaries({ ...homes, request: sessionBatchBoundary });
});

afterEach(async () => {
    vi.restoreAllMocks();
    await standardCleanup();
    await restored?.dispose();
    restored = undefined;
    resetNativeCryptoWorkerCapabilityCacheForTests();
    resetNativeCryptoWorkerQueueLifecycleForTests();
    getStorage().setState(initial, true);
});

async function encryptPayload(cipher: AES256Encryption, payload: unknown): Promise<string> {
    const [encrypted] = await cipher.encrypt([payload]);
    if (!encrypted) throw new Error('Expected encrypted payload');
    return encodeBase64(encrypted, 'base64');
}

function makeAgentMessagePayload(seq: number, kind: 'message' | 'reasoning') {
    return {
        role: 'agent',
        content: {
            type: 'acp',
            agentId: 'codex',
            data: {
                type: kind,
                message: `Committed follow payload ${seq}`,
            },
        },
    };
}

async function computeUnbatchedExpectedOccurrences(params: Readonly<{
    sourceSessionId: string;
    serverId: string;
    ownerAccountId: string;
    rows: readonly SessionMessageV1[];
    context: SessionStoredContentContext;
}>) {
    const expected: Array<Readonly<{
        sourceSessionId: string;
        production: 'source';
        original: unknown;
        evidence: unknown;
        originalCreatedAt: number;
    }>> = [];
    for (const row of params.rows) {
        const opened = await openSessionStoredContent(params.context, row.content);
        if (opened.status !== 'ready') break;
        const read = readOpenedSessionFollowOriginalV1({
            sourceSessionId: params.sourceSessionId,
            serverId: params.serverId,
            ownerAccountId: params.ownerAccountId,
            origin: null,
            row,
            opened: opened.value,
        });
        if (read.status === 'unavailable') break;
        if (read.status === 'occurrence' && !('sourceRequests' in read.occurrence) && !('sourceTurn' in read.occurrence)) {
            expected.push({
                sourceSessionId: params.sourceSessionId,
                production: 'source',
                original: read.occurrence,
                evidence: read.occurrence.evidence,
                originalCreatedAt: row.createdAt,
            });
        }
    }
    return expected;
}

async function prepareEncryptedSource(params: Readonly<{
    accountMode: E2eeAccountMode;
    messageCount: number;
    inceptionCreatedAt?: number;
    buildRows?: (cipher: AES256Encryption) => Promise<SessionMessageV1[]>;
}>) {
    let credentials: AuthCredentials;
    let recipientPublicKey: Uint8Array;
    let currentnessBody: unknown;
    let ruleMaterial:
        | Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>
        | Readonly<{ type: 'legacy'; secret: Uint8Array }>;

    if (params.accountMode === 'dataKey') {
        const keys = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(37));
        credentials = {
            token: createAccountTokenForTests('alice', { currentAccount: true }),
            encryption: {
                publicKey: encodeBase64(keys.publicKey, 'base64'),
                machineKey: encodeBase64(keys.secretKey, 'base64'),
            },
        };
        recipientPublicKey = keys.publicKey;
        currentnessBody = createDataKeyAccountEncryptionCurrentnessFixture({
            publicKey: keys.publicKey,
            machineKey: keys.secretKey,
        });
        ruleMaterial = { type: 'dataKey', machineKey: keys.secretKey };
    } else {
        const masterSecret = new Uint8Array(32).fill(41);
        credentials = {
            token: createAccountTokenForTests('alice', { currentAccount: true }),
            secret: encodeBase64(masterSecret, 'base64url'),
        };
        recipientPublicKey = await deriveContentPublicKey(masterSecret);
        currentnessBody = createLegacyAccountEncryptionCurrentnessFixture({ secret: masterSecret });
        ruleMaterial = { type: 'legacy', secret: masterSecret };
    }

    const serverUrl = `https://follow-personal-e2ee-${params.accountMode}.test`;
    const serverId = await homes.addHome({
        name: `Receiver E2EE (${params.accountMode})`,
        serverUrl,
        accountId: 'alice',
        credentials,
        accountEncryptionMode: 'e2ee',
        currentAccount: true,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: currentnessBody });

    const dataKey = createSessionDataKeyFixture(11);
    const cipher = new AES256Encryption(dataKey);
    const source = createSessionFixture({
        id: `foreign-e2ee-${params.accountMode}`,
        serverId,
        ownerAccountId: 'bob',
        seq: params.messageCount,
        encryptionMode: 'e2ee',
        access: createSessionAccessFixture('view'),
    });

    const ruleDefinition = {
        v: 1 as const,
        enabled: true,
        policy: { preset: 'everything' as const },
        filter: normalizeSessionListFilterV1({
            show: ['sessions'],
            homeServerIds: [serverId],
            scope: 'all_accessible',
            startedBy: [],
        }),
    };
    const sealedRuleContent = sealSessionFollowRuleContentV1({
        ruleId: 'personal-rule',
        receiver: { kind: 'account' },
        definition: ruleDefinition,
        mode: 'e2ee',
        material: ruleMaterial,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        randomBytes: nacl.randomBytes,
    });
    const rule = {
        ruleId: 'personal-rule',
        receiver: { kind: 'account' as const },
        version: 0,
        inception: { createdAt: params.inceptionCreatedAt ?? 1 },
        content: sealedRuleContent,
    };

    homes.answer(serverId, '/v2/sessions/query', {
        body: {
            sessions: [],
            hasNext: false,
            nextCursor: null,
            attentionHasNext: false,
            attentionNextCursor: null,
        },
    });
    homes.answer(serverId, '/v2/sessions', {
        body: { sessions: [], hasNext: false, nextCursor: null },
    });
    homes.answer(serverId, '/v2/account/session-follow-rules', {
        body: { rules: [rule] },
    });
    homes.answer(serverId, '/v2/account/session-follow-preferences', {
        body: { assigned: false, direct: false, team: false, group: false },
    });

    const sealedMetadata = await encryptPayload(cipher, { path: '/repo', host: 'bob-host' });
    const sealedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey,
        recipientPublicKey,
        randomBytes: nacl.randomBytes,
    }), 'base64');
    const byIdResponse = V2SessionByIdResponseSchema.parse({
        session: {
            id: source.id,
            seq: source.seq,
            createdAt: source.createdAt,
            updatedAt: source.updatedAt,
            active: source.active,
            activeAt: source.activeAt,
            encryptionMode: 'e2ee',
            metadataLayoutVersion: 0,
            metadata: sealedMetadata,
            metadataVersion: source.metadataVersion,
            agentState: null,
            agentStateVersion: source.agentStateVersion,
            dataEncryptionKey: sealedDataKey,
            responsibleAccountId: null,
            responsibleAccount: null,
            effectiveAccess: {
                v: 1,
                level: 'view',
                capabilities: source.access!.capabilities,
                sources: [],
            },
        },
    });
    homes.answer(serverId, `/v2/sessions/${source.id}`, {
        body: { session: { ...byIdResponse.session, ownerAccountId: 'bob' } },
    });

    const rows = params.buildRows
        ? await params.buildRows(cipher)
        : await Promise.all(Array.from({ length: params.messageCount }, async (_, index) => {
            const seq = index + 1;
            const kind = seq >= params.messageCount - 2 ? 'message' : 'reasoning';
            return SessionMessageV1Schema.parse({
                id: `enc-msg-${seq}`,
                localId: `enc-local-${seq}`,
                seq,
                createdAt: seq + 10,
                messageRole: 'agent',
                content: { t: 'encrypted', c: await encryptPayload(cipher, makeAgentMessagePayload(seq, kind)) },
            });
        }));

    let messagePageRequests = 0;
    let admissionPostRequests = 0;
    homes.answer(serverId, `/v1/sessions/${source.id}/messages`, {
        select: (_input, request) => {
            messagePageRequests += 1;
            const url = new URL(request.url);
            const afterSeq = Number(url.searchParams.get('afterSeq'));
            const limit = Number(url.searchParams.get('limit'));
            const messages = rows.filter(row => row.seq > afterSeq).slice(0, limit);
            const throughSeq = messages.at(-1)?.seq ?? afterSeq;
            return {
                body: {
                    messages,
                    hasMore: throughSeq < source.seq,
                    nextAfterSeq: throughSeq < source.seq ? throughSeq : null,
                },
            };
        },
    });
    homes.answer(serverId, `POST /v2/sessions/${source.id}/follows/occurrence-routes`, {
        select: input => {
            admissionPostRequests += 1;
            const occurrence = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse(input);
            return {
                body: {
                    ok: true,
                    v: 1,
                    sourceSessionId: source.id,
                    originals: occurrence.originals.map(original => ({
                        originalCreatedAt: 'sourceMessage' in original
                            ? rows[original.sourceMessage.seq - 1]?.createdAt ?? 10
                            : 10,
                    })),
                    receiverEvaluation: { ownerAccountId: 'bob', production: 'source' },
                },
            };
        },
    });

    restored = await restoreServerAccountForTest({
        serverUrl,
        accountId: 'alice',
        credentials,
        request: sessionBatchBoundary,
    });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));

    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account lifetime');
    const snapshot = await readSessionFollowRuleInputs(serverId);
    if (snapshot.status !== 'ready') throw new Error(snapshot.reason);

    const scopedEncryption = readScopedAccountEncryption(serverId)
        ?? await resolveScopedAccountEncryption({ serverId, serverUrl, credentials });
    if (!scopedEncryption) throw new Error('Expected loaded scoped Encryption');

    const recorder = createRecordingCryptoWorker();
    scopedEncryption.configureNativeCryptoWorker({
        worker: recorder.worker,
        routing: { mode: 'require', minBatchSize: 1, minPayloadBytes: 0 },
    });

    return {
        serverId,
        source,
        snapshot,
        lifetime,
        cipher,
        rows,
        sealedMetadata,
        scopedEncryption,
        recorder,
        getMessagePageRequests: () => messagePageRequests,
        getAdmissionPostRequests: () => admissionPostRequests,
    };
}

async function preparePlainSource(params: Readonly<{
    rows: SessionMessageV1[];
}>) {
    const serverUrl = 'https://follow-personal-plain-batch.test';
    const serverId = await homes.addHome({
        name: 'Receiver Plain',
        serverUrl,
        accountId: 'alice',
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });
    const source = createSessionFixture({
        id: 'foreign-plain-source',
        serverId,
        ownerAccountId: 'bob',
        seq: params.rows.length,
        encryptionMode: 'plain',
        access: createSessionAccessFixture('view'),
    });
    const rule = {
        ruleId: 'personal-rule',
        receiver: { kind: 'account' as const },
        version: 0,
        inception: { createdAt: 1 },
        content: {
            t: 'plain' as const,
            v: {
                v: 1 as const,
                enabled: true,
                policy: { preset: 'everything' as const },
                filter: normalizeSessionListFilterV1({
                    show: ['sessions'],
                    homeServerIds: [serverId],
                    scope: 'all_accessible',
                    startedBy: [],
                }),
            },
        },
    };

    homes.answer(serverId, '/v2/sessions/query', {
        body: {
            sessions: [],
            hasNext: false,
            nextCursor: null,
            attentionHasNext: false,
            attentionNextCursor: null,
        },
    });
    homes.answer(serverId, '/v2/sessions', {
        body: { sessions: [], hasNext: false, nextCursor: null },
    });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [rule] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', {
        body: { assigned: false, direct: false, team: false, group: false },
    });
    const byIdResponse = createPlainSessionByIdResponseFixture(source);
    homes.answer(serverId, `/v2/sessions/${source.id}`, {
        body: { session: { ...byIdResponse.session, ownerAccountId: 'bob' } },
    });

    let messagePageRequests = 0;
    let admissionPostRequests = 0;
    homes.answer(serverId, `/v1/sessions/${source.id}/messages`, {
        select: (_input, request) => {
            messagePageRequests += 1;
            const url = new URL(request.url);
            const afterSeq = Number(url.searchParams.get('afterSeq'));
            const limit = Number(url.searchParams.get('limit'));
            const messages = params.rows.filter(row => row.seq > afterSeq).slice(0, limit);
            const throughSeq = messages.at(-1)?.seq ?? afterSeq;
            return {
                body: {
                    messages,
                    hasMore: throughSeq < source.seq,
                    nextAfterSeq: throughSeq < source.seq ? throughSeq : null,
                },
            };
        },
    });
    homes.answer(serverId, `POST /v2/sessions/${source.id}/follows/occurrence-routes`, {
        select: input => {
            admissionPostRequests += 1;
            const occurrence = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse(input);
            return {
                body: {
                    ok: true,
                    v: 1,
                    sourceSessionId: source.id,
                    originals: occurrence.originals.map(original => ({
                        originalCreatedAt: 'sourceMessage' in original
                            ? params.rows[original.sourceMessage.seq - 1]?.createdAt ?? 10
                            : 10,
                    })),
                    receiverEvaluation: { ownerAccountId: 'bob', production: 'source' },
                },
            };
        },
    });

    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }) };
    restored = await restoreServerAccountForTest({
        serverUrl,
        accountId: 'alice',
        credentials,
        request: sessionBatchBoundary,
    });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));

    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account lifetime');
    const snapshot = await readSessionFollowRuleInputs(serverId);
    if (snapshot.status !== 'ready') throw new Error(snapshot.reason);

    return {
        serverId,
        source,
        snapshot,
        lifetime,
        rows: params.rows,
        getMessagePageRequests: () => messagePageRequests,
        getAdmissionPostRequests: () => admissionPostRequests,
    };
}

describe('visitSessionFollowPersonalReceiverOriginals batch decrypt & loaded crypto worker contract', () => {
    it.each<E2eeAccountMode>(['dataKey', 'legacy'])(
        'batches 32 E2EE rows into 1 loaded crypto worker dispatch with byte-for-byte parity (%s account mode)',
        async (accountMode) => {
            const messageCount = 32;
            const fixture = await prepareEncryptedSource({ accountMode, messageCount });
            const decryptMessagesSpy = vi.spyOn(SessionEncryption.prototype, 'decryptMessages');
            const decryptRawSpy = vi.spyOn(SessionEncryption.prototype, 'decryptRaw');

            const visited: Array<Readonly<{
                sourceSessionId: string;
                production: 'source' | 'recovery';
                original: unknown;
                evidence: unknown;
                originalCreatedAt: number | undefined;
            }>> = [];
            await visitSessionFollowPersonalReceiverOriginals({
                lifetime: fixture.lifetime,
                snapshot: fixture.snapshot,
                sourceSessionIds: [fixture.source.id],
                onOccurrence: async value => {
                    visited.push({
                        sourceSessionId: value.sourceSessionId,
                        production: value.production,
                        original: value.original,
                        evidence: value.evidence,
                        originalCreatedAt: value.originalCreatedAt,
                    });
                    return true;
                },
            });

            const messageWorkerBatches = fixture.recorder.aesBatches.filter(
                (batch) => !batch.payloads.includes(fixture.sealedMetadata),
            );
            expect(messageWorkerBatches).toHaveLength(1);
            expect(messageWorkerBatches[0]?.itemCount).toBe(messageCount);
            expect(fixture.recorder.getSecretboxCalls()).toBe(0);
            expect(decryptRawSpy).toHaveBeenCalledTimes(0);
            expect(decryptMessagesSpy).toHaveBeenCalledTimes(1);
            expect(decryptMessagesSpy.mock.calls[0]?.[0]).toHaveLength(messageCount);

            const expected = await computeUnbatchedExpectedOccurrences({
                sourceSessionId: fixture.source.id,
                serverId: fixture.serverId,
                ownerAccountId: 'bob',
                rows: fixture.rows,
                context: {
                    mode: 'e2ee',
                    encryption: {
                        encryptRaw: async () => { throw new Error('unused'); },
                        decryptRaw: async (ciphertext) => (await fixture.cipher.decrypt([decodeBase64(ciphertext, 'base64')]))[0] ?? null,
                    },
                },
            });
            expect(JSON.stringify(visited)).toBe(JSON.stringify(expected));
            expect(visited).toHaveLength(3);
        },
    );

    it('preserves canonical plain Follow envelope parity and refuses mode_mismatch and malformed envelopes mid-page', async () => {
        const makePlainRow = (seq: number) => SessionMessageV1Schema.parse({
            id: `plain-msg-${seq}`,
            localId: `plain-local-${seq}`,
            seq,
            createdAt: seq + 10,
            messageRole: 'agent',
            content: { t: 'plain', v: makeAgentMessagePayload(seq, 'message') },
        });
        const rowsWithModeMismatch: SessionMessageV1[] = [
            makePlainRow(1),
            makePlainRow(2),
            makePlainRow(3),
            SessionMessageV1Schema.parse({
                id: 'bad-enc-4',
                localId: 'bad-enc-local-4',
                seq: 4,
                createdAt: 14,
                messageRole: 'agent',
                content: { t: 'encrypted', c: 'Zm9yZWlnbi1jaXBoZXJ0ZXh0' },
            }),
            makePlainRow(5),
        ];
        const fixture = await preparePlainSource({ rows: rowsWithModeMismatch });
        const decryptMessagesSpy = vi.spyOn(SessionEncryption.prototype, 'decryptMessages');
        const decryptRawSpy = vi.spyOn(SessionEncryption.prototype, 'decryptRaw');

        const visited: Array<Readonly<{
            sourceSessionId: string;
            production: 'source' | 'recovery';
            original: unknown;
            evidence: unknown;
            originalCreatedAt: number | undefined;
        }>> = [];
        await visitSessionFollowPersonalReceiverOriginals({
            lifetime: fixture.lifetime,
            snapshot: fixture.snapshot,
            sourceSessionIds: [fixture.source.id],
            onOccurrence: async value => {
                visited.push({
                    sourceSessionId: value.sourceSessionId,
                    production: value.production,
                    original: value.original,
                    evidence: value.evidence,
                    originalCreatedAt: value.originalCreatedAt,
                });
                return true;
            },
        });

        const expected = await computeUnbatchedExpectedOccurrences({
            sourceSessionId: fixture.source.id,
            serverId: fixture.serverId,
            ownerAccountId: 'bob',
            rows: rowsWithModeMismatch,
            context: { mode: 'plain' },
        });
        expect(JSON.stringify(visited)).toBe(JSON.stringify(expected));
        expect(visited).toHaveLength(3);
        expect(decryptMessagesSpy).toHaveBeenCalledTimes(0);
        expect(decryptRawSpy).toHaveBeenCalledTimes(0);

        // Also refuse a malformed plain payload mid-page without admitting later rows.
        const malformedRow = SessionMessageV1Schema.parse({
            id: 'malformed-plain-2',
            localId: 'malformed-plain-local-2',
            seq: 2,
            createdAt: 12,
            messageRole: 'agent',
            content: { t: 'plain', v: { malformed: true } },
        });
        const rowsWithMalformed = [makePlainRow(1), malformedRow, makePlainRow(3)];
        homes.answer(fixture.serverId, `/v1/sessions/${fixture.source.id}/messages`, {
            body: { messages: rowsWithMalformed, hasMore: false, nextAfterSeq: null },
        });
        const malformedVisited: number[] = [];
        await visitSessionFollowPersonalReceiverOriginals({
            lifetime: fixture.lifetime,
            snapshot: fixture.snapshot,
            sourceSessionIds: [fixture.source.id],
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) malformedVisited.push(value.original.sourceMessage.seq);
                return true;
            },
        });
        expect(malformedVisited).toEqual([1]);

        // Wire-level malformed plain envelope (missing required `v`) is rejected at the page schema boundary.
        homes.answer(fixture.serverId, `/v1/sessions/${fixture.source.id}/messages`, {
            body: {
                messages: [
                    makePlainRow(1),
                    {
                        id: 'malformed-wire-plain-2',
                        localId: 'malformed-wire-plain-local-2',
                        seq: 2,
                        createdAt: 12,
                        messageRole: 'agent',
                        content: { t: 'plain' },
                    },
                ],
                hasMore: false,
                nextAfterSeq: null,
            },
        });
        const malformedWireVisited: number[] = [];
        await expect(visitSessionFollowPersonalReceiverOriginals({
            lifetime: fixture.lifetime,
            snapshot: fixture.snapshot,
            sourceSessionIds: [fixture.source.id],
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) malformedWireVisited.push(value.original.sourceMessage.seq);
                return true;
            },
        })).rejects.toThrow(/Invalid Session batch response/);
        expect(malformedWireVisited).toEqual([]);

        // Pre-flight abort in plain mode performs zero additional message reads or admissions.
        const pageReadsBeforeAbort = fixture.getMessagePageRequests();
        const admissionsBeforeAbort = fixture.getAdmissionPostRequests();
        const plainAborted = new AbortController();
        plainAborted.abort();
        const abortedVisited: number[] = [];
        await expect(visitSessionFollowPersonalReceiverOriginals({
            lifetime: fixture.lifetime,
            snapshot: fixture.snapshot,
            sourceSessionIds: [fixture.source.id],
            signal: plainAborted.signal,
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) abortedVisited.push(value.original.sourceMessage.seq);
                return true;
            },
        })).rejects.toThrow();
        expect(abortedVisited).toEqual([]);
        expect(fixture.getMessagePageRequests()).toBe(pageReadsBeforeAbort);
        expect(fixture.getAdmissionPostRequests()).toBe(admissionsBeforeAbort);
    });

    it('stops E2EE batching at a mode_mismatch row and admits only the valid encrypted prefix via one worker batch', async () => {
        const fixture = await prepareEncryptedSource({
            accountMode: 'dataKey',
            messageCount: 6,
            buildRows: async cipher => {
                const makeEncrypted = async (seq: number) => SessionMessageV1Schema.parse({
                    id: `prefix-msg-${seq}`,
                    localId: `prefix-local-${seq}`,
                    seq,
                    createdAt: seq + 10,
                    messageRole: 'agent',
                    content: { t: 'encrypted', c: await encryptPayload(cipher, makeAgentMessagePayload(seq, 'message')) },
                });
                return [
                    await makeEncrypted(1),
                    await makeEncrypted(2),
                    await makeEncrypted(3),
                    SessionMessageV1Schema.parse({
                        id: 'bad-plain-4',
                        localId: 'bad-plain-local-4',
                        seq: 4,
                        createdAt: 14,
                        messageRole: 'agent',
                        content: { t: 'plain', v: makeAgentMessagePayload(4, 'message') },
                    }),
                    await makeEncrypted(5),
                    await makeEncrypted(6),
                ];
            },
        });

        const decryptRawSpy = vi.spyOn(SessionEncryption.prototype, 'decryptRaw');
        const visited: number[] = [];
        await visitSessionFollowPersonalReceiverOriginals({
            lifetime: fixture.lifetime,
            snapshot: fixture.snapshot,
            sourceSessionIds: [fixture.source.id],
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) visited.push(value.original.sourceMessage.seq);
                return true;
            },
        });

        const messageWorkerBatches = fixture.recorder.aesBatches.filter(
            (batch) => !batch.payloads.includes(fixture.sealedMetadata),
        );
        expect(visited).toEqual([1, 2, 3]);
        expect(decryptRawSpy).toHaveBeenCalledTimes(0);
        expect(messageWorkerBatches).toHaveLength(1);
        expect(messageWorkerBatches[0]?.itemCount).toBe(3);
    });

    it('retains readable prefix on foreign-key ciphertext and refuses stale results after mid-flight session key rotation', async () => {
        const foreignFixture = await prepareEncryptedSource({
            accountMode: 'dataKey',
            messageCount: 5,
            buildRows: async cipher => {
                const makeEncrypted = async (seq: number) => SessionMessageV1Schema.parse({
                    id: `corrupt-msg-${seq}`,
                    localId: `corrupt-local-${seq}`,
                    seq,
                    createdAt: seq + 10,
                    messageRole: 'agent',
                    content: { t: 'encrypted', c: await encryptPayload(cipher, makeAgentMessagePayload(seq, 'message')) },
                });
                const wrongCipher = new AES256Encryption(createSessionDataKeyFixture(99));
                return [
                    await makeEncrypted(1),
                    await makeEncrypted(2),
                    SessionMessageV1Schema.parse({
                        id: 'corrupt-msg-3',
                        localId: 'corrupt-local-3',
                        seq: 3,
                        createdAt: 13,
                        messageRole: 'agent',
                        content: {
                            t: 'encrypted',
                            c: await encryptPayload(wrongCipher, { role: 'agent', content: { type: 'text', text: 'wrong key' } }),
                        },
                    }),
                    await makeEncrypted(4),
                    await makeEncrypted(5),
                ];
            },
        });

        const visitedPrefix: number[] = [];
        await visitSessionFollowPersonalReceiverOriginals({
            lifetime: foreignFixture.lifetime,
            snapshot: foreignFixture.snapshot,
            sourceSessionIds: [foreignFixture.source.id],
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) visitedPrefix.push(value.original.sourceMessage.seq);
                return true;
            },
        });
        expect(visitedPrefix).toEqual([1, 2]);

        // Mid-flight Session key rotation: pause the worker on a message batch, rotate
        // the Session key, then deliver precomputed plaintext from the stale worker call.
        await restored?.dispose();
        restored = undefined;
        await homes.reset();
        resetNativeCryptoWorkerCapabilityCacheForTests();
        resetNativeCryptoWorkerQueueLifecycleForTests();
        installHomeGovernanceBoundaries({ ...homes, request: sessionBatchBoundary });

        const rotationFixture = await prepareEncryptedSource({ accountMode: 'legacy', messageCount: 6 });
        const enteredWorker = createDeferred<void>();
        const releaseWorker = createDeferred<void>();
        rotationFixture.recorder.setAesHook((request, inner) => {
            if (request.items.some((item) => item.encryptedPayloadBase64 === rotationFixture.sealedMetadata)) {
                return null;
            }
            return (async () => {
                const precomputed = await inner.decryptAesGcmJson({ ...request, signal: undefined });
                enteredWorker.resolve();
                await releaseWorker.promise;
                return precomputed;
            })();
        });

        const visitedRotated: number[] = [];
        const runPromise = visitSessionFollowPersonalReceiverOriginals({
            lifetime: rotationFixture.lifetime,
            snapshot: rotationFixture.snapshot,
            sourceSessionIds: [rotationFixture.source.id],
            onOccurrence: async value => {
                if ('sourceMessage' in value.original) visitedRotated.push(value.original.sourceMessage.seq);
                return true;
            },
        });

        await enteredWorker.promise;
        await rotationFixture.scopedEncryption.initializeSessions(
            new Map([[rotationFixture.source.id, createSessionDataKeyFixture(77)]]),
        );
        releaseWorker.resolve();
        await runPromise;

        expect(visitedRotated).toEqual([]);
        expect(rotationFixture.getAdmissionPostRequests()).toBe(0);
    });

    it.each<E2eeAccountMode>(['dataKey', 'legacy'])(
        'enforces pre-flight and mid-flight AbortSignal cancellation in the loaded crypto worker with zero leaked state (%s account mode)',
        async (accountMode) => {
            const messageCount = 8;
            const fixture = await prepareEncryptedSource({ accountMode, messageCount });

            // 1) Pre-flight abort: zero worker calls, zero HTTP message reads, zero admissions.
            const preAborted = new AbortController();
            preAborted.abort();
            const preVisited: number[] = [];
            await expect(visitSessionFollowPersonalReceiverOriginals({
                lifetime: fixture.lifetime,
                snapshot: fixture.snapshot,
                sourceSessionIds: [fixture.source.id],
                signal: preAborted.signal,
                onOccurrence: async value => {
                    if ('sourceMessage' in value.original) preVisited.push(value.original.sourceMessage.seq);
                    return true;
                },
            })).rejects.toThrow();
            expect(preVisited).toEqual([]);
            expect(fixture.recorder.aesBatches).toHaveLength(0);
            expect(fixture.getMessagePageRequests()).toBe(0);
            expect(fixture.getAdmissionPostRequests()).toBe(0);

            // 2) Mid-flight abort while the loaded crypto worker is decrypting the message batch.
            const midController = new AbortController();
            const enteredWorker = createDeferred<void>();
            const releaseWorker = createDeferred<void>();
            let workerSignal: AbortSignal | undefined;

            fixture.recorder.setAesHook((request, inner) => {
                if (request.items.some((item) => item.encryptedPayloadBase64 === fixture.sealedMetadata)) {
                    return null;
                }
                return (async () => {
                    workerSignal = request.signal;
                    const precomputed = await inner.decryptAesGcmJson({ ...request, signal: undefined });
                    enteredWorker.resolve();
                    await releaseWorker.promise;
                    return precomputed;
                })();
            });

            const midVisited: number[] = [];
            const midRun = visitSessionFollowPersonalReceiverOriginals({
                lifetime: fixture.lifetime,
                snapshot: fixture.snapshot,
                sourceSessionIds: [fixture.source.id],
                signal: midController.signal,
                onOccurrence: async value => {
                    if ('sourceMessage' in value.original) midVisited.push(value.original.sourceMessage.seq);
                    return true;
                },
            });

            await enteredWorker.promise;
            const signalBeforeAbort = workerSignal?.aborted;
            midController.abort();
            const signalAfterAbort = workerSignal?.aborted;
            releaseWorker.resolve();
            await expect(midRun).rejects.toThrow();

            expect(workerSignal).toBeDefined();
            expect(signalBeforeAbort).toBe(false);
            expect(signalAfterAbort).toBe(true);
            expect(midVisited).toEqual([]);
            expect(fixture.getAdmissionPostRequests()).toBe(0);

            // 3) Prove zero leaked cache entries: a subsequent non-aborted run must still
            // decrypt the full 8-message batch through the loaded crypto worker.
            fixture.recorder.setAesHook(null);
            fixture.recorder.aesBatches.length = 0;
            const retryVisited: number[] = [];
            await visitSessionFollowPersonalReceiverOriginals({
                lifetime: fixture.lifetime,
                snapshot: fixture.snapshot,
                sourceSessionIds: [fixture.source.id],
                onOccurrence: async value => {
                    if ('sourceMessage' in value.original) retryVisited.push(value.original.sourceMessage.seq);
                    return true;
                },
            });
            const retryMessageBatches = fixture.recorder.aesBatches.filter(
                (batch) => !batch.payloads.includes(fixture.sealedMetadata),
            );
            expect(retryMessageBatches).toHaveLength(1);
            expect(retryMessageBatches[0]?.itemCount).toBe(messageCount);
            expect(retryVisited).toEqual([6, 7, 8]);
        },
    );
});
