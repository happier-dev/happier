import { describe, expect, it, vi } from 'vitest';
import {
    type AccountEncryptionCurrentnessResponse,
    createPlainSessionOwnerMetadataEnvelopeV1,
    resolveExternalSessionsSourceKey,
    SessionOwnerMetadataV1Schema,
} from '@happier-dev/protocol';

import {
    resolveExternalSessionTagLookupCandidates,
} from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { annotateExternalSessionCandidateGroups, annotateExternalSessionCandidates } from './candidateAnnotations';
import { resolveExternalSessionCandidateIdentityKey } from './candidateQuery';

const fetchSessionsPageMock = vi.hoisted(() => vi.fn());
const lookupSessionsByTagsMock = vi.hoisted(() => vi.fn());

vi.mock('@/session/transport/http/sessionsHttp', () => ({
    fetchSessionsPage: fetchSessionsPageMock,
    lookupSessionsByTags: lookupSessionsByTagsMock,
}));

const indexedTagRouteUnavailable = async () => ({ state: 'unavailable' } as const);

/**
 * The tag a candidate would own once linked, derived through the same canonical
 * owner `link.ensure` uses. A lookup built from any other identity input returns
 * nothing from the fixtures below, so these tests fail on a wrong derivation.
 */
function canonicalCandidateLookupTag(params: Readonly<{
    machineId: string;
    agentId: Parameters<typeof resolveExternalSessionTagLookupCandidates>[0]['agentId'];
    remoteSessionId: string;
    source: Parameters<typeof resolveExternalSessionTagLookupCandidates>[0]['source'];
    sourceKey: string;
}>): string {
    return resolveExternalSessionTagLookupCandidates({
        machineId: params.machineId,
        agentId: params.agentId,
        remoteSessionId: params.remoteSessionId,
        source: params.source,
        releasedPersistedSource: params.source,
        sourceKey: params.sourceKey,
        releasedSourceKeys: [params.sourceKey],
    })[0].tag;
}

const plainAccountEncryptionCurrentness = createAccountEncryptionCurrentnessFixture({
    mode: 'plain',
    version: 1,
    updatedAt: 1,
}) satisfies AccountEncryptionCurrentnessResponse;

const getPlainAccountEncryptionCurrentness = async () => plainAccountEncryptionCurrentness;

describe('annotateExternalSessionCandidates', () => {
    it.each(['legacy link', 'hosted Session'] as const)('annotates Claude projects when the config-root tag belongs to a %s', async rootKind => {
        const source = { kind: 'claudeConfig', configDir: '/fixture/claude' } as const;
        const project = { ...source, projectId: 'native-project' };
        const otherProject = { ...source, projectId: 'other-project' };
        const machineId = 'machine-1';
        const agentId = 'claude';
        const remoteSessionId = 'same-native-id';
        const tag = canonicalCandidateLookupTag({
            machineId, agentId, remoteSessionId, source: project,
            sourceKey: resolveExternalSessionsSourceKey(project),
        });
        const row = {
            ...createSessionRecordFixture({ id: 'existing-import' }),
            encryptionMode: 'plain' as const,
            metadataLayoutVersion: 1 as const,
            metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
                v: 1,
                workspace: { machineId },
                history: {
                    externalHistoryImportV1: {
                        v: 1, agentId, remoteSessionId, source: project,
                        linkData: { projectId: project.projectId }, importedAtMs: 90,
                    },
                },
            })),
        };
        const configTag = canonicalCandidateLookupTag({
            machineId, agentId, remoteSessionId, source,
            sourceKey: resolveExternalSessionsSourceKey(source),
        });
        const lookupByTags = vi.fn(async ({ tags }: { tags: readonly string[] }) => ({
            state: 'available' as const, tags,
            sessions: [...(tags.includes(configTag) ? [root] : []), ...(tags.includes(tag) ? [row] : [])],
            externalIdentities: [
                ...(tags.includes(configTag) ? [{ sessionId: root.id, externalIdentityTag: configTag, tagMatched: true }] : []),
                ...(tags.includes(tag) ? [{ sessionId: row.id, externalIdentityTag: tag, tagMatched: true }] : []),
            ],
        }));
        const hosted = rootKind === 'hosted Session';
        const root = createSessionRecordFixture({
            id: 'config-root', encryptionMode: 'plain', currentStorageState: 'hosted',
            metadata: JSON.stringify(hosted
                ? { machineId, flavor: agentId, claudeSessionId: remoteSessionId }
                : { machineId, externalSessionV1: { v: 1, agentId, machineId, remoteSessionId, source } }),
        });
        const candidates = [project, otherProject].map(resolvedSource => ({
            remoteSessionId, updatedAtMs: 1, linkData: { projectId: resolvedSource.projectId }, resolvedSource,
        }));
        const result = await annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            machineId, agentId, source, candidates,
            sourceKeyOwner: { sourceKey: resolveExternalSessionsSourceKey(source), resolveSourceKey: resolveExternalSessionsSourceKey },
        }, { decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness, lookupByTags });

        expect(result).toEqual({ annotationsIncomplete: false, candidates: [
            { remoteSessionId, updatedAtMs: 1, linkData: { projectId: project.projectId },
                ...(hosted ? { linkedSessionId: root.id } : { linkedSessionId: row.id, imported: true }) },
            { remoteSessionId, updatedAtMs: 1, linkData: { projectId: otherProject.projectId },
                ...(hosted ? { linkedSessionId: root.id } : {}) },
        ] });
        expect(lookupByTags).toHaveBeenCalledTimes(1);
    });

    it('marks unreadable matched rows as unresolved for Local History protection', async () => {
        const source = { kind: 'codexHome', home: 'user' } as const;
        const request = {
            credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array([1]) } },
            machineId: 'machine-1', agentId: 'codex' as const, source,
            candidates: [{ remoteSessionId: 'possible-sole-transcript', updatedAtMs: 1 }],
            sourceKeyOwner: { sourceKey: resolveExternalSessionsSourceKey(source)!, resolveSourceKey: resolveExternalSessionsSourceKey },
        };
        const dependencies = {
            decryptMetadata: () => null,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: async ({ tags }: { tags: readonly string[] }) => ({
                state: 'available' as const, tags, sessions: [createSessionRecordFixture({ id: 'unreadable' })],
            }),
        };
        expect(await annotateExternalSessionCandidateGroups({ ...request, groups: [request] }, dependencies)).toMatchObject({
            annotations: [new Map()], annotationsIncomplete: false, unresolvedMatchedRows: true,
        });
        expect(await annotateExternalSessionCandidates(request, dependencies)).toEqual({
            candidates: request.candidates, annotationsIncomplete: false,
        });
    });

    it('batches a mixed-source page and keeps identical native ids isolated by source', async () => {
        const sources = [{ kind: 'codexHome', home: 'user' }, { kind: 'claudeConfig', configDir: '/tmp/claude' }] as const;
        const groups = sources.map((source, index) => ({
            agentId: index === 0 ? 'codex' as const : 'claude' as const,
            source,
            candidates: [{ remoteSessionId: 'same-native-id', updatedAtMs: 1 }],
            sourceKeyOwner: { sourceKey: resolveExternalSessionsSourceKey(source)!, resolveSourceKey: resolveExternalSessionsSourceKey },
        }));
        const tags = groups.map(group => canonicalCandidateLookupTag({
            ...group, machineId: 'machine-1', remoteSessionId: 'same-native-id', sourceKey: group.sourceKeyOwner.sourceKey,
        }));
        const lookupByTags = vi.fn(async (request: { tags: readonly string[] }) => ({
            state: 'available' as const,
            tags: request.tags,
            sessions: tags.map((_, index) => ({ ...createSessionRecordFixture({ id: `linked-${index}` }), currentStorageState: 'hosted' as const })),
            externalIdentities: tags.map((externalIdentityTag, index) => ({ externalIdentityTag, sessionId: `linked-${index}`, tagMatched: false })),
        }));
        let releaseCurrentness!: () => void;
        const currentnessPending = new Promise<void>(resolve => { releaseCurrentness = resolve; });
        const pending = annotateExternalSessionCandidateGroups({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1', groups,
        }, { decryptMetadata: () => null, getAccountEncryptionCurrentness: async () => {
            await currentnessPending;
            return plainAccountEncryptionCurrentness;
        }, lookupByTags });
        const dispatchedBeforeCurrentness = lookupByTags.mock.calls.map(([request]) => request.tags);
        releaseCurrentness();
        const result = await pending;
        expect(dispatchedBeforeCurrentness).toEqual([tags]);
        expect(lookupByTags.mock.calls.map(([request]) => request.tags)).toEqual([tags]);
        expect(result.annotations.map(group => [...group.values()])).toEqual([
            [{ linkedSessionId: 'linked-0', hasHostedTranscript: true }],
            [{ linkedSessionId: 'linked-1', hasHostedTranscript: true }],
        ]);
    });
    it('reads layout-v1 owner metadata when annotating linked and imported candidates', async () => {
        const secret = new Uint8Array(32).fill(7);
        const createOwnerMetadataEnvelope = (
            ownerMetadata: Parameters<typeof SessionOwnerMetadataV1Schema.parse>[0],
        ) => createPlainSessionOwnerMetadataEnvelopeV1(
            SessionOwnerMetadataV1Schema.parse(ownerMetadata),
        );
        fetchSessionsPageMock.mockReset();
        lookupSessionsByTagsMock.mockReset();
        const sourceKey = resolveExternalSessionsSourceKey({
            kind: 'codexHome',
            home: 'user',
        })!;
        const tagFor = (remoteSessionId: string) => canonicalCandidateLookupTag({
            machineId: 'machine-1',
            agentId: 'codex',
            remoteSessionId,
            source: { kind: 'codexHome', home: 'user' },
            sourceKey,
        });
        const rowsByTag = new Map<string, unknown>([
            [tagFor('remote-linked'), {
                    id: 'linked-session',
                    encryptionMode: 'plain',
                    metadataLayoutVersion: 1,
                    metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: createOwnerMetadataEnvelope({
                        v: 1,
                        workspace: { machineId: 'machine-1' },
                        nativeSession: {
                            externalSessionV1: {
                                v: 1,
                                agentId: 'codex',
                                machineId: 'machine-1',
                                remoteSessionId: 'remote-linked',
                                source: { kind: 'codexHome', home: 'user' },
                            },
                        },
                    }),
                    materializedThroughSourceAt: 100,
            }],
            [tagFor('remote-imported'), {
                    id: 'imported-session',
                    encryptionMode: 'plain',
                    metadataLayoutVersion: 1,
                    metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: createOwnerMetadataEnvelope({
                        v: 1,
                        workspace: { machineId: 'machine-1' },
                        history: {
                            externalHistoryImportV1: {
                                v: 1,
                                agentId: 'codex',
                                remoteSessionId: 'remote-imported',
                                importedAtMs: 90,
                                source: { kind: 'codexHome', home: 'user' },
                            },
                        },
                    }),
                    materializedThroughSourceAt: 80,
            }],
        ]);
        lookupSessionsByTagsMock.mockImplementation(async ({ tags }: { tags: readonly string[] }) => ({
            state: 'available' as const,
            tags,
            sessions: tags.flatMap((tag) => (rowsByTag.has(tag) ? [rowsByTag.get(tag)] : [])),
        }));

        const result = await annotateExternalSessionCandidates({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret },
            },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: [
                { remoteSessionId: 'remote-linked', updatedAtMs: 2 },
                { remoteSessionId: 'remote-imported', updatedAtMs: 1 },
            ],
            sourceKeyOwner: {
                sourceKey: resolveExternalSessionsSourceKey({
                    kind: 'codexHome',
                    home: 'user',
                })!,
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
        }, {
            decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: lookupSessionsByTagsMock,
        });

        expect(fetchSessionsPageMock).not.toHaveBeenCalled();
        expect(result).toEqual({
            annotationsIncomplete: false,
            candidates: [
                expect.objectContaining({
                    remoteSessionId: 'remote-linked',
                    linkedSessionId: 'linked-session',
                    materializedThrough: 100,
                }),
                expect.objectContaining({
                    remoteSessionId: 'remote-imported',
                    linkedSessionId: 'imported-session',
                    imported: true,
                    materializedThrough: 80,
                }),
            ],
        });
    });

    it('looks up the served page in one batch and never scans Session pages', async () => {
        fetchSessionsPageMock.mockReset();
        lookupSessionsByTagsMock.mockReset();
        lookupSessionsByTagsMock.mockImplementation(async ({ tags }: { tags: readonly string[] }) => ({
            state: 'available' as const,
            tags,
            sessions: [],
        }));

        const result = await annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: Array.from({ length: 5 }, (_unused, index) => ({
                remoteSessionId: `remote-${index}`,
                updatedAtMs: index,
            })),
            sourceKeyOwner: {
                sourceKey: 'codexHome:user:::',
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
        }, {
            decryptMetadata: () => null,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: lookupSessionsByTagsMock,
        });

        const requestedTags = lookupSessionsByTagsMock.mock.calls
            .map((call) => (call[0] as { tags: readonly string[] }).tags);
        expect(requestedTags.map((tags) => tags.length)).toEqual([5]);
        expect(requestedTags.flat()).toEqual(Array.from({ length: 5 }, (_unused, index) => (
            canonicalCandidateLookupTag({
                machineId: 'machine-1',
                agentId: 'codex',
                remoteSessionId: `remote-${index}`,
                source: { kind: 'codexHome', home: 'user' },
                sourceKey: 'codexHome:user:::',
            })
        )));
        expect(fetchSessionsPageMock).not.toHaveBeenCalled();
        expect(result.annotationsIncomplete).toBe(false);
    });

    it('stops the indexed lookup and retains found candidates as incomplete when cancelled mid-page', async () => {
        fetchSessionsPageMock.mockReset();
        lookupSessionsByTagsMock.mockReset();
        const abortController = new AbortController();
        lookupSessionsByTagsMock.mockImplementation(async ({ tags }: { tags: readonly string[] }) => {
            abortController.abort();
            return { state: 'available' as const, tags, sessions: [{
                id: 'already-linked',
                encryptionMode: 'plain',
                metadataLayoutVersion: 1,
                metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
                    v: 1,
                    workspace: { machineId: 'machine-1' },
                    nativeSession: { externalSessionV1: {
                        v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'remote-0',
                        source: { kind: 'codexHome', home: 'user' },
                    } },
                })),
            }] };
        });

        await expect(annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: Array.from({ length: 8 }, (_unused, index) => ({
                remoteSessionId: `remote-${index}`,
                updatedAtMs: index,
            })),
            sourceKeyOwner: {
                sourceKey: 'codexHome:user:::',
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
            signal: abortController.signal,
        }, {
            decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: lookupSessionsByTagsMock,
        })).resolves.toMatchObject({
            candidates: Array.from({ length: 8 }, (_unused, index) => ({
                remoteSessionId: `remote-${index}`,
                updatedAtMs: index,
                ...(index === 0 ? { linkedSessionId: 'already-linked' } : {}),
            })),
            annotationsIncomplete: true,
        });

        expect(lookupSessionsByTagsMock).toHaveBeenCalledTimes(1);
    });

    it('does not scan Account documents when the indexed annotation operation is unavailable', async () => {
        fetchSessionsPageMock.mockReset();
        lookupSessionsByTagsMock.mockReset();
        lookupSessionsByTagsMock.mockImplementation(indexedTagRouteUnavailable);
        const abortController = new AbortController();
        fetchSessionsPageMock.mockImplementation(async ({ cursor }: { cursor?: string }) => {
            abortController.abort();
            return { sessions: [], hasNext: true, nextCursor: cursor ? `${cursor}-next` : 'next' };
        });

        await expect(annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
            sourceKeyOwner: {
                sourceKey: 'codexHome:user:::',
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
            signal: abortController.signal,
        }, {
            decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: lookupSessionsByTagsMock,
        })).resolves.toMatchObject({
            candidates: [{ remoteSessionId: 'remote-1', updatedAtMs: 1 }],
            annotationsIncomplete: true,
        });

        expect(fetchSessionsPageMock).not.toHaveBeenCalled();
    });

    it('projects live links, released conversion tombstones, and publication time from canonical session owners', async () => {
        const fetchPage = vi.fn()
            .mockResolvedValueOnce({
                sessions: [{
                    id: 'linked-session',
                    metadata: {
                        machineId: 'machine-1',
                        externalSessionV1: {
                            v: 1,
                            agentId: 'codex',
                            machineId: 'machine-1',
                            remoteSessionId: 'remote-linked',
                            source: { kind: 'codexHome', home: 'user' },
                        },
                    },
                    materializedThroughSourceAt: 100,
                }, {
                    id: 'imported-session',
                    metadata: {
                        machineId: 'machine-1',
                        externalHistoryImportV1: {
                            v: 1,
                            providerId: 'codex',
                            remoteSessionId: 'remote-imported',
                            importedAtMs: 90,
                            source: { kind: 'codexHome', home: 'user' },
                        },
                    },
                    materializedThroughSourceAt: 80,
                }],
                hasNext: false,
                nextCursor: null,
            })
            .mockResolvedValueOnce({ sessions: [], hasNext: false, nextCursor: null });

        const result = await annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: [
                { remoteSessionId: 'remote-linked', updatedAtMs: 2 },
                { remoteSessionId: 'remote-imported', updatedAtMs: 1 },
            ],
            sourceKeyOwner: {
                sourceKey: 'codexHome:user:::',
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
        }, {
            decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: async ({ tags }) => ({ state: 'available', tags, sessions: (await fetchPage()).sessions.map(
                (row: Readonly<{ id: string; metadata: Record<string, unknown>; materializedThroughSourceAt?: number }>) =>
                    createSessionRecordFixture({ ...row, encryptionMode: 'plain', metadata: JSON.stringify(row.metadata) }),
            ) }),
        });

        expect(result).toEqual({
            annotationsIncomplete: false,
            candidates: [
                expect.objectContaining({
                    remoteSessionId: 'remote-linked',
                    linkedSessionId: 'linked-session',
                    materializedThrough: 100,
                }),
                expect.objectContaining({
                    remoteSessionId: 'remote-imported',
                    linkedSessionId: 'imported-session',
                    imported: true,
                    materializedThrough: 80,
                }),
            ],
        });
    });


    it('annotates only the project-qualified candidate when native ids collide', async () => {
        const fetchPage = vi.fn()
            .mockResolvedValueOnce({
                sessions: [{
                    id: 'linked-project-b',
                    metadata: {
                        machineId: 'machine-1',
                        externalSessionV1: {
                            v: 1,
                            agentId: 'claude',
                            machineId: 'machine-1',
                            remoteSessionId: 'duplicate-native-id',
                            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                            linkData: { projectId: 'project-b' },
                        },
                    },
                }],
                hasNext: false,
                nextCursor: null,
            })
            .mockResolvedValueOnce({ sessions: [], hasNext: false, nextCursor: null });

        const result = await annotateExternalSessionCandidates({
            credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array([1]) } },
            machineId: 'machine-1',
            agentId: 'claude',
            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
            candidates: [
                {
                    remoteSessionId: 'duplicate-native-id',
                    candidateKey: resolveExternalSessionCandidateIdentityKey({
                        remoteSessionId: 'duplicate-native-id',
                        linkData: { projectId: 'project-a' },
                    }),
                    updatedAtMs: 2,
                    linkData: { projectId: 'project-a' },
                },
                {
                    remoteSessionId: 'duplicate-native-id',
                    candidateKey: resolveExternalSessionCandidateIdentityKey({
                        remoteSessionId: 'duplicate-native-id',
                        linkData: { projectId: 'project-b' },
                    }),
                    updatedAtMs: 1,
                    linkData: { projectId: 'project-b' },
                },
            ],
            sourceKeyOwner: {
                sourceKey: resolveExternalSessionsSourceKey({
                    kind: 'claudeConfig',
                    configDir: '/tmp/claude',
                })!,
                resolveSourceKey: resolveExternalSessionsSourceKey,
            },
        }, {
            decryptMetadata: tryDecryptSessionOwnerMetadataView,
            getAccountEncryptionCurrentness: getPlainAccountEncryptionCurrentness,
            lookupByTags: async ({ tags }) => ({ state: 'available', tags, sessions: (await fetchPage()).sessions.map(
                (row: Readonly<{ id: string; metadata: Record<string, unknown>; materializedThroughSourceAt?: number }>) =>
                    createSessionRecordFixture({ ...row, encryptionMode: 'plain', metadata: JSON.stringify(row.metadata) }),
            ) }),
        });

        expect(result).toEqual({
            annotationsIncomplete: false,
            candidates: [
                expect.not.objectContaining({ linkedSessionId: expect.anything() }),
                expect.objectContaining({
                    candidateKey: resolveExternalSessionCandidateIdentityKey({
                        remoteSessionId: 'duplicate-native-id',
                        linkData: { projectId: 'project-b' },
                    }),
                    linkedSessionId: 'linked-project-b',
                }),
            ],
        });
    });
});
