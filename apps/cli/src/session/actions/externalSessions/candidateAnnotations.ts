import { readExternalHistoryImportV1FromMetadata, readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { ExternalSessionCandidateV1, ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';

import {
    resolveExternalSessionTagLookupCandidates,
    resolveNativeConversationIdentityTags,
    resolveNativeConversationRootSource,
} from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { metadataProvesHostedExternalSessionIdentity } from '@/api/session/external/linking/hostedExternalSessionIdentity';
import type { StoredCredentials } from '@/persistence';
import {
    lookupSessionsByTags,
    type RawSessionListRow,
} from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
import { isRetryableHomeOperationError } from '@/api/client/retryHomeOperation';
import type { IndexedExternalSessionCandidate } from '@/session/external/providerOps';
import { resolveExternalSessionCandidateIdentityKey } from './candidateQuery';

type CandidateAnnotation = Readonly<{
    linkedSessionId: string;
    imported?: true;
    materializedThrough?: number;
    hasHostedTranscript: boolean;
}>;

type CandidateAnnotationResult = Readonly<{
    candidates: readonly ExternalSessionCandidateV1[];
    /**
     * Indexed annotation was unavailable or cancelled before completion.
     * Positive annotations remain authoritative; omission is not a negative fact.
     */
    annotationsIncomplete: boolean;
}>;

function hasHostedTranscript(row: RawSessionListRow): boolean {
    return row.currentStorageState === 'hosted' || row.currentStorageState === 'snapshot_complete';
}

type CandidateAnnotationSourceKeyOwner = Readonly<{
    sourceKey: string;
    resolveSourceKey(source: ExternalSessionsSource): string | null;
    resolvePersistedSourceKeys?(
        source: ExternalSessionsSource,
    ): readonly [string, ...string[]] | null;
}>;

function throwIfAnnotationCancelled(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    const error = new Error('External-session candidate annotation was cancelled');
    error.name = 'AbortError';
    throw error;
}

function readMaterializedThrough(row: RawSessionListRow): number | undefined {
    const raw = (row as Readonly<Record<string, unknown>>).materializedThroughSourceAt;
    const value = typeof raw === 'bigint' ? Number(raw) : raw;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}

function identityMatches(params: Readonly<{
    expectedAgentId: ExternalSessionsAgentId;
    expectedMachineId: string;
    expectedSourceKey: string | undefined;
    sourceKeyOwner: CandidateAnnotationSourceKeyOwner;
    agentId: string;
    machineId: string;
    source: ExternalSessionsSource;
    hasLinkData: boolean;
}>): boolean {
    if (params.expectedSourceKey === undefined || params.machineId !== params.expectedMachineId
        || !areSameAgentRoutingIdentity(params.agentId, params.expectedAgentId)) return false;
    const storedSourceKey = params.sourceKeyOwner.resolveSourceKey(params.source);
    // Released links could store the admitted source. Matching the candidate key
    // including linkData still identifies the exact native conversation.
    return storedSourceKey === params.expectedSourceKey
        || (params.hasLinkData && storedSourceKey === params.sourceKeyOwner.sourceKey);
}

function annotateFromRow(params: Readonly<{
    row: RawSessionListRow;
    metadata: Readonly<Record<string, unknown>>;
    sourceKeys: ReadonlyMap<string, string>;
    expectedAgentId: ExternalSessionsAgentId;
    expectedMachineId: string;
    sourceKeyOwner: CandidateAnnotationSourceKeyOwner;
    annotations: Map<string, CandidateAnnotation>;
}>): void {
    const materializedThrough = readMaterializedThrough(params.row);
    const imported = readExternalHistoryImportV1FromMetadata(params.metadata);
    const importedMachineId = typeof params.metadata.machineId === 'string'
        ? params.metadata.machineId.trim()
        : '';
    const importedKey = imported ? resolveExternalSessionCandidateIdentityKey(imported) : undefined;
    if (
        imported
        && importedKey !== undefined
        && importedMachineId
        && identityMatches({
            expectedAgentId: params.expectedAgentId,
            expectedMachineId: params.expectedMachineId,
            expectedSourceKey: params.sourceKeys.get(importedKey),
            sourceKeyOwner: params.sourceKeyOwner,
            agentId: imported.agentId,
            machineId: importedMachineId,
            source: imported.source,
            hasLinkData: imported.linkData !== undefined,
        })
    ) {
        params.annotations.set(importedKey, {
            linkedSessionId: params.row.id,
            imported: true,
            hasHostedTranscript: hasHostedTranscript(params.row),
            ...(materializedThrough === undefined ? {} : { materializedThrough }),
        });
        return;
    }

    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(params.metadata);
    if (!linked) return;
    const candidateKey = resolveExternalSessionCandidateIdentityKey(linked);
    if (
        !identityMatches({
            expectedAgentId: params.expectedAgentId,
            expectedMachineId: params.expectedMachineId,
            expectedSourceKey: params.sourceKeys.get(candidateKey),
            sourceKeyOwner: params.sourceKeyOwner,
            agentId: linked.agentId,
            machineId: linked.machineId,
            source: linked.source,
            hasLinkData: linked.linkData !== undefined,
        })
    ) {
        return;
    }
    if (params.annotations.get(candidateKey)?.imported) return;
    params.annotations.set(candidateKey, {
        linkedSessionId: params.row.id,
        hasHostedTranscript: hasHostedTranscript(params.row),
        ...(materializedThrough === undefined ? {} : { materializedThrough }),
    });
}

export type CandidateAnnotationGroup = Readonly<{
    agentId: ExternalSessionsAgentId;
    source: ExternalSessionsSource;
    candidates: readonly IndexedExternalSessionCandidate[];
    sourceKeyOwner: CandidateAnnotationSourceKeyOwner;
}>;

type AnnotationGroupState = Readonly<{
    group: CandidateAnnotationGroup;
    sourceKeys: Map<string, string>;
    annotations: Map<string, CandidateAnnotation>;
}>;

type CandidateMatch = { candidateKey: string; group: AnnotationGroupState };
type HostedRootMatch = CandidateMatch & { remoteSessionId: string; source: ExternalSessionsSource };

type AnnotationDependencies = Readonly<{
    decryptMetadata: typeof tryDecryptSessionOwnerMetadataView;
    getAccountEncryptionCurrentness?: typeof readAccountEncryptionCurrentnessForRead;
    lookupByTags?: typeof lookupSessionsByTags;
}>;

const annotationDependencies: AnnotationDependencies = {
    decryptMetadata: tryDecryptSessionOwnerMetadataView,
};

const candidateIdentityKey = (candidate: ExternalSessionCandidateV1) =>
    candidate.candidateKey ?? resolveExternalSessionCandidateIdentityKey(candidate);

/** Read one served page through the owner tag index, bounded by its wire budget. */
export async function annotateExternalSessionCandidateGroups(
    params: Readonly<{
        credentials: StoredCredentials;
        machineId: string;
        groups: readonly CandidateAnnotationGroup[];
        accountEncryptionCurrentness?: Awaited<ReturnType<typeof readAccountEncryptionCurrentnessForRead>>;
        signal?: AbortSignal;
    }>,
    dependencies: AnnotationDependencies = annotationDependencies,
): Promise<Readonly<{
    annotations: readonly ReadonlyMap<string, CandidateAnnotation>[];
    annotationsIncomplete: boolean;
    unresolvedMatchedRows: boolean;
}>> {
    const groups: AnnotationGroupState[] = params.groups.map(group => ({
        group, sourceKeys: new Map(), annotations: new Map(),
    }));
    const annotations = groups.map(group => group.annotations);
    let unresolvedMatchedRows = false;
    const hostedAnnotations: { match: CandidateMatch; annotation: CandidateAnnotation }[] = [];
    const result = (annotationsIncomplete: boolean) => {
        // A proven root owner takes precedence even if its selector was returned on a later page.
        for (const { match, annotation } of hostedAnnotations) {
            match.group.annotations.set(match.candidateKey, annotation);
        }
        return { annotations, annotationsIncomplete, unresolvedMatchedRows };
    };
    if (!groups.some(({ group }) => group.candidates.length > 0)) return result(false);

    let incompleteSourceKeys = false;
    const matches = new Map<string, CandidateMatch | null>();
    const hostedRoots = new Map<string, HostedRootMatch[]>();
    for (const state of groups) {
        const { agentId, source, sourceKeyOwner, candidates } = state.group;
        const root = resolveNativeConversationRootSource(source);
        const rootKey = root === source ? sourceKeyOwner.sourceKey : sourceKeyOwner.resolveSourceKey(root);
        const releasedSourceKeys = sourceKeyOwner.resolvePersistedSourceKeys?.(source) ?? [sourceKeyOwner.sourceKey] as const;
        for (const candidate of candidates) {
            const candidateKey = candidateIdentityKey(candidate);
            const candidateSource = candidate.resolvedSource ?? source;
            const sourceKey = candidate.resolvedSource
                ? sourceKeyOwner.resolveSourceKey(candidate.resolvedSource)
                : sourceKeyOwner.sourceKey;
            if (sourceKey === null) {
                incompleteSourceKeys = true;
                continue;
            }
            state.sourceKeys.set(candidateKey, sourceKey);
            const identity = {
                machineId: params.machineId,
                agentId,
                remoteSessionId: candidate.remoteSessionId,
            };
            for (const lookup of resolveExternalSessionTagLookupCandidates({
                ...identity,
                source: candidateSource,
                releasedPersistedSource: source,
                sourceKey,
                releasedSourceKeys,
            })) {
                // A former config-wide tag may cover several native projects.
                // Read the row, but require exact owner metadata for that alias.
                if (lookup.kind === 'released-source-key' && sourceKey !== sourceKeyOwner.sourceKey) {
                    if (!matches.has(lookup.tag)) matches.set(lookup.tag, null);
                } else if (!matches.get(lookup.tag)) {
                    matches.set(lookup.tag, { candidateKey, group: state });
                }
            }
            if (rootKey !== null && rootKey !== sourceKey) {
                const { root: tag } = resolveNativeConversationIdentityTags(identity, rootKey, sourceKey);
                if (!matches.has(tag)) matches.set(tag, null);
                const match = { candidateKey, group: state, remoteSessionId: candidate.remoteSessionId, source: candidateSource };
                const existing = hostedRoots.get(tag);
                if (existing) existing.push(match);
                else hostedRoots.set(tag, [match]);
            }
        }
    }
    try {
        throwIfAnnotationCancelled(params.signal);
        const tags = [...matches.keys()];
        if (tags.length === 0) return result(incompleteSourceKeys);
        const lookupByTags = dependencies.lookupByTags ?? lookupSessionsByTags;
        const lookupPage = (offset: number) => lookupByTags({
            token: params.credentials.token,
            tags: tags.slice(offset, offset + SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2),
            matchExternalIdentity: true,
            ...(params.signal === undefined ? {} : { signal: params.signal }),
        }).catch((error: unknown) => {
            if (isRetryableHomeOperationError(error)) return { state: 'unavailable' } as const;
            throw error;
        });
        const pageOffsets: number[] = [];
        for (let offset = 0; offset < tags.length; offset += SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2) {
            pageOffsets.push(offset);
        }
        type LookupPageResult = Awaited<ReturnType<typeof lookupPage>>;
        const pageResults: Array<LookupPageResult | undefined> = new Array(pageOffsets.length);
        const maxConcurrency = Math.min(4, pageOffsets.length);
        let nextPageIndex = 0;
        let stopDispatching = false;
        const worker = async (): Promise<void> => {
            while (!stopDispatching && !params.signal?.aborted) {
                const pageIndex = nextPageIndex++;
                if (pageIndex >= pageOffsets.length) return;
                const lookup = await lookupPage(pageOffsets[pageIndex]!);
                pageResults[pageIndex] = lookup;
                if (lookup.state === 'unavailable') {
                    stopDispatching = true;
                    return;
                }
            }
        };
        if (maxConcurrency === 1) {
            throwIfAnnotationCancelled(params.signal);
            pageResults[0] = await lookupPage(pageOffsets[0]!);
        } else {
            await Promise.all(Array.from({ length: maxConcurrency }, () => worker()));
        }
        let currentness: Awaited<ReturnType<typeof readAccountEncryptionCurrentnessForRead>> | undefined = params.accountEncryptionCurrentness;
        let anyPageUnavailable = false;
        for (const lookup of pageResults) {
            if (!lookup || lookup.state === 'unavailable') {
                anyPageUnavailable = true;
                continue;
            }
            if (lookup.sessions.length === 0) continue;
            currentness ??= await (dependencies.getAccountEncryptionCurrentness ?? readAccountEncryptionCurrentnessForRead)({
                token: params.credentials.token,
                credentials: params.credentials,
                ...(params.signal === undefined ? {} : { signal: params.signal }),
            });
            for (const [index, row] of lookup.sessions.entries()) {
                const tag = lookup.externalIdentities?.[index]?.externalIdentityTag;
                const metadata = dependencies.decryptMetadata({
                    credentials: params.credentials, rawSession: row, accountEncryptionMode: currentness.mode,
                });
                if (!metadata) {
                    if (!tag || !matches.get(tag)) unresolvedMatchedRows = true;
                    continue;
                }
                for (const match of (tag ? hostedRoots.get(tag) : undefined) ?? []) {
                    if (!metadataProvesHostedExternalSessionIdentity({
                        metadata,
                        currentStorageState: row.currentStorageState,
                        currentStorageStateWasOmitted: !Object.hasOwn(row, 'currentStorageState'),
                        expected: { machineId: params.machineId, agentId: match.group.group.agentId,
                            remoteSessionId: match.remoteSessionId, source: match.source },
                    })) continue;
                    const materializedThrough = readMaterializedThrough(row);
                    hostedAnnotations.push({ match, annotation: {
                        linkedSessionId: row.id,
                        hasHostedTranscript: hasHostedTranscript(row),
                        ...(materializedThrough === undefined ? {} : { materializedThrough }),
                    } });
                }
                for (const { group, sourceKeys, annotations } of groups) {
                    annotateFromRow({
                        row, metadata, sourceKeys, annotations,
                        expectedAgentId: group.agentId,
                        expectedMachineId: params.machineId,
                        sourceKeyOwner: group.sourceKeyOwner,
                    });
                }
            }
            // The indexed identity also covers native resume Sessions that have
            // no link or import annotation in owner metadata.
            for (const [index, identity] of (lookup.externalIdentities ?? []).entries()) {
                const match = identity.externalIdentityTag === null ? undefined : matches.get(identity.externalIdentityTag);
                if (!match || match.group.annotations.has(match.candidateKey)) continue;
                const row = lookup.sessions[index]!;
                const materializedThrough = readMaterializedThrough(row);
                match.group.annotations.set(match.candidateKey, {
                    linkedSessionId: identity.sessionId,
                    hasHostedTranscript: hasHostedTranscript(row),
                    ...(materializedThrough === undefined ? {} : { materializedThrough }),
                });
            }
        }
        throwIfAnnotationCancelled(params.signal);
        return result(incompleteSourceKeys || anyPageUnavailable);
    } catch (error) {
        if (!(error instanceof AccountEncryptionCurrentnessUnavailableError) && !params.signal?.aborted) throw error;
        // Keep positive annotations if optional enrichment stops before completion.
        return result(true);
    }
}

export async function annotateExternalSessionCandidates(
    params: CandidateAnnotationGroup & Readonly<{
        credentials: StoredCredentials;
        machineId: string;
        accountEncryptionCurrentness?: Awaited<ReturnType<typeof readAccountEncryptionCurrentnessForRead>>;
        signal?: AbortSignal;
    }>,
    dependencies: AnnotationDependencies = annotationDependencies,
): Promise<CandidateAnnotationResult> {
    const { annotations: [annotations], annotationsIncomplete } = await annotateExternalSessionCandidateGroups({
        credentials: params.credentials, machineId: params.machineId, groups: [params],
        ...(params.accountEncryptionCurrentness ? { accountEncryptionCurrentness: params.accountEncryptionCurrentness } : {}),
        signal: params.signal,
    }, dependencies);
    return {
        candidates: params.candidates.map((candidate) => {
            const { resolvedSource: _resolvedSource, ...publicCandidate } = candidate;
            const annotation = annotations?.get(candidateIdentityKey(candidate));
            if (!annotation) return publicCandidate;
            const { hasHostedTranscript: _hasHostedTranscript, ...display } = annotation;
            return { ...publicCandidate, ...display };
        }),
        annotationsIncomplete,
    };
}
