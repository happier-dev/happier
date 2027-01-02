import { describe, expect, it, vi } from 'vitest';
import type {
    SessionDraftAddressV2,
    SessionDraftDocumentV2,
    SessionDraftRecordV2,
    SessionDraftStoredContentEnvelopeV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createSessionDraftPrivatePayloadV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createDeferred } from '@/dev/testkit';
import {
    createSessionDraftRepository,
    type SessionDraftRepositoryCipher,
    type SessionDraftRepositoryTransport,
} from './sessionDraftRepository';

const scope = { serverId: 'server-a', accountId: 'account-a' } as const;
const sessionId = 'session-immediate-composer';
const sessionAddress: Extract<SessionDraftAddressV2, { kind: 'session' }> = { kind: 'session', sessionId };

function createMemoryStorage() {
    const values = new Map<string, string>();
    return {
        values,
        getString: (key: string) => values.get(key),
        getAllKeys: () => [...values.keys()],
        set: (key: string, value: string) => values.set(key, value),
        delete: (key: string) => values.delete(key),
    };
}

function plainCipher(): SessionDraftRepositoryCipher {
    return {
        seal: async (address, document) => ({
            t: 'plain',
            v: createSessionDraftPrivatePayloadV2(address, document),
        }),
        open: async (_address, content) => {
            if (content.t !== 'plain') return null;
            return content.v.document;
        },
    };
}

const attachment = (instanceId: string) => ({
    v: 1 as const,
    instanceId,
    attachment: { pluginId: 'acme.media', localId: 'image' },
    key: instanceId,
    value: {},
    presentation: { label: instanceId, typeLabel: 'Image' },
});

const mention = (label: string, start = 0) => {
    const tokenText = `[${label}](happier-ref:session:${label.toLowerCase()})`;
    return {
        kind: 'happier.session' as const,
        ref: `session:${label.toLowerCase()}`,
        label,
        tokenText,
        start,
        end: start + tokenText.length,
    };
};

function uuid(index: number): string {
    return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function makeRemoteDocument(input: Readonly<{
    text?: string;
    attachments?: ReturnType<typeof attachment>[];
    mentions?: ReturnType<typeof mention>[];
    textMutationId?: string;
}>): SessionDraftDocumentV2 {
    return {
        v: 1,
        target: {
            kind: 'session',
            routing: {
                recipient: { mutationId: uuid(4), value: null },
                agentContinuation: { mutationId: uuid(5), value: null },
                executionRunDelivery: { mutationId: uuid(6), value: null },
            },
        },
        composer: {
            text: { mutationId: input.textMutationId ?? uuid(1), value: input.text ?? '' },
            attachments: { mutationId: uuid(2), value: input.attachments ?? [] },
            mentions: { mutationId: uuid(3), value: input.mentions ?? [] },
        },
        extensions: {},
    };
}

function makeRemoteRecord(document: SessionDraftDocumentV2, revision = 3): SessionDraftRecordV2 {
    const content: SessionDraftStoredContentEnvelopeV2 = {
        t: 'plain',
        v: createSessionDraftPrivatePayloadV2(sessionAddress, document),
    };
    return {
        address: sessionAddress,
        revision,
        createdAt: 1000,
        updatedAt: 2000,
        content,
    };
}

describe('sessionDraftRepository initial unhydrated user-edit protection (Piece 2)', () => {
    it('adopts the remote draft cleanly when the person has not edited before initial read settles', async () => {
        const remoteDoc = makeRemoteDocument({
            text: 'from phone',
            attachments: [attachment('remote-att')],
            mentions: [mention('Remote')],
        });
        const remoteRecord = makeRemoteRecord(remoteDoc, 3);
        const readDeferred = createDeferred<{ status: 'present'; record: SessionDraftRecordV2 }>();
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(() => readDeferred.promise),
            mutate: vi.fn(async () => {
                throw new Error('unexpected mutate');
            }),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        const readPromise = repository.materializeExact(scope, sessionAddress, undefined, 'held');
        readDeferred.resolve({ status: 'present', record: remoteRecord });
        await readPromise;

        const composer = repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer;
        expect(composer?.text.value).toBe('from phone');
        expect(composer?.attachments.value).toEqual([attachment('remote-att')]);
        expect(composer?.mentions.value).toEqual([mention('Remote')]);
        expect(repository.getSessionDraftSnapshot(scope, sessionAddress)?.conflict).toBeNull();
    });

    it('never replaces text or injects remote attachments/mentions when the person typed before initial read settled', async () => {
        const remoteDoc = makeRemoteDocument({
            text: 'stale remote text',
            attachments: [attachment('remote-att')],
            mentions: [mention('Remote')],
        });
        const remoteRecord = makeRemoteRecord(remoteDoc, 3);
        const readDeferred = createDeferred<{ status: 'present'; record: SessionDraftRecordV2 }>();
        const mutatedDocuments: SessionDraftDocumentV2[] = [];
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(() => readDeferred.promise),
            mutate: vi.fn(async ({ expectedRevision, content }) => {
                expect(expectedRevision).toBe(3);
                if (content && content.t === 'plain') mutatedDocuments.push(content.v.document);
                return {
                    status: 'updated' as const,
                    record: {
                        address: sessionAddress,
                        revision: 4,
                        createdAt: 1000,
                        updatedAt: 3000,
                        content,
                    },
                };
            }),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        const readPromise = repository.materializeExact(scope, sessionAddress, undefined, 'held');
        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { text: 'my fresh note' },
            materializationIntent: 'userEdit',
        });

        readDeferred.resolve({ status: 'present', record: remoteRecord });
        await readPromise;

        const snapshot = repository.getSessionDraftSnapshot(scope, sessionAddress);
        const composer = repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer;
        expect(composer?.text.value).toBe('my fresh note');
        expect(composer?.attachments.value).toEqual([]);
        expect(composer?.mentions.value).toEqual([]);
        expect(snapshot?.conflict).toBeNull();
        expect(snapshot?.status).toBe('clean');
        expect(mutatedDocuments).toHaveLength(1);
        const savedDoc = mutatedDocuments[0];
        expect(savedDoc && 'composer' in savedDoc ? savedDoc.composer.text.value : undefined).toBe('my fresh note');
        expect(savedDoc && 'composer' in savedDoc ? savedDoc.composer.attachments.value : undefined).toEqual([]);
    });

    it('keeps an explicitly cleared box empty when the person typed and backspaced before initial read settled', async () => {
        const remoteDoc = makeRemoteDocument({
            text: 'stale remote text',
            attachments: [attachment('remote-att')],
        });
        const remoteRecord = makeRemoteRecord(remoteDoc, 5);
        const readDeferred = createDeferred<{ status: 'present'; record: SessionDraftRecordV2 }>();
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(() => readDeferred.promise),
            mutate: vi.fn(async ({ content }) => ({
                status: 'updated' as const,
                record: {
                    address: sessionAddress,
                    revision: 6,
                    createdAt: 1000,
                    updatedAt: 3000,
                    content,
                },
            })),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        const readPromise = repository.materializeExact(scope, sessionAddress, undefined, 'held');
        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { text: 'x' },
            materializationIntent: 'userEdit',
        });
        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { text: '' },
            materializationIntent: 'userEdit',
        });

        readDeferred.resolve({ status: 'present', record: remoteRecord });
        await readPromise;

        const composer = repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer;
        expect(composer?.text.value ?? '').toBe('');
        expect(composer?.attachments.value ?? []).toEqual([]);
        expect(repository.getSessionDraftSnapshot(scope, sessionAddress)?.conflict ?? null).toBeNull();
    });

    it('keeps local attachments untouched without injecting remote text or remote attachments', async () => {
        const remoteDoc = makeRemoteDocument({
            text: 'stale remote text',
            attachments: [attachment('remote-att')],
        });
        const remoteRecord = makeRemoteRecord(remoteDoc, 2);
        const readDeferred = createDeferred<{ status: 'present'; record: SessionDraftRecordV2 }>();
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(() => readDeferred.promise),
            mutate: vi.fn(async ({ content }) => ({
                status: 'updated' as const,
                record: {
                    address: sessionAddress,
                    revision: 3,
                    createdAt: 1000,
                    updatedAt: 3000,
                    content,
                },
            })),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        const readPromise = repository.materializeExact(scope, sessionAddress, undefined, 'held');
        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { attachments: [attachment('local-att')] },
            materializationIntent: 'userEdit',
        });

        readDeferred.resolve({ status: 'present', record: remoteRecord });
        await readPromise;

        const composer = repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer;
        expect(composer?.text.value).toBe('');
        expect(composer?.attachments.value).toEqual([attachment('local-att')]);
        expect(repository.getSessionDraftSnapshot(scope, sessionAddress)?.conflict).toBeNull();
    });

    it('preserves local typing when flush mutate hits remote conflict before initial read settles', async () => {
        const remoteDoc = makeRemoteDocument({
            text: 'stale remote text',
            attachments: [attachment('remote-att')],
        });
        const remoteRecord = makeRemoteRecord(remoteDoc, 4);
        const readDeferred = createDeferred<{ status: 'present'; record: SessionDraftRecordV2 }>();
        let mutateCalls = 0;
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(() => readDeferred.promise),
            mutate: vi.fn(async ({ expectedRevision, content }) => {
                mutateCalls += 1;
                if (expectedRevision === 'absent') {
                    return { status: 'conflict' as const, current: remoteRecord };
                }
                expect(expectedRevision).toBe(4);
                return {
                    status: 'updated' as const,
                    record: {
                        address: sessionAddress,
                        revision: 5,
                        createdAt: 1000,
                        updatedAt: 4000,
                        content,
                    },
                };
            }),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        const readPromise = repository.materializeExact(scope, sessionAddress, undefined, 'held');
        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { text: 'fast send' },
            materializationIntent: 'userEdit',
        });
        const flushResult = await repository.flushSessionDraft({ scope, address: sessionAddress });
        readDeferred.resolve({ status: 'present', record: remoteRecord });
        await readPromise;
        expect(flushResult.status).toBe('clean');
        expect(mutateCalls).toBe(2);
        const composer = repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer;
        expect(composer?.text.value).toBe('fast send');
        expect(composer?.attachments.value).toEqual([]);
        expect(repository.getSessionDraftSnapshot(scope, sessionAddress)?.conflict).toBeNull();
    });

    it('keeps ordinary multi-device conflict detection once initial read has settled', async () => {
        const initialDoc = makeRemoteDocument({ text: 'v1' });
        const laterRemoteDoc = makeRemoteDocument({
            text: 'v2 from phone',
            textMutationId: uuid(10),
        });
        let remoteRecord = makeRemoteRecord(initialDoc, 1);
        const transport: SessionDraftRepositoryTransport = {
            list: vi.fn(async () => ({ items: [] })),
            read: vi.fn(async () => ({ status: 'present' as const, record: remoteRecord })),
            mutate: vi.fn(async () => ({ status: 'conflict' as const, current: makeRemoteRecord(laterRemoteDoc, 2) })),
        };
        const repository = createSessionDraftRepository({
            storage: createMemoryStorage(),
            scope,
            transport,
            cipher: plainCipher(),
            syncEnabled: true,
        });

        await repository.materializeExact(scope, sessionAddress, undefined, 'held');
        expect(repository.getSessionComposerDraftSnapshot(scope, sessionAddress)?.composer.text.value).toBe('v1');

        repository.writeExistingSessionDraft({
            scope,
            sessionId,
            patch: { text: 'v2 from laptop' },
            materializationIntent: 'userEdit',
        });
        remoteRecord = makeRemoteRecord(laterRemoteDoc, 2);
        const flushResult = await repository.flushSessionDraft({ scope, address: sessionAddress });
        expect(flushResult.status).toBe('conflict');
        expect(repository.getSessionDraftSnapshot(scope, sessionAddress)?.conflict?.fields[0]?.fieldId).toBe('composer.text');
    });
});
