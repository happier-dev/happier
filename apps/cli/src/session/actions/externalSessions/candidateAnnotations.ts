import { readExternalHistoryImportV1FromMetadata, readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';
import type { ExternalSessionCandidateV1, ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';

import { resolveExternalSessionTagLookupCandidates } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import type { StoredCredentials } from '@/persistence';
import {
    lookupSessionsByTags,
    type RawSessionListRow,
} from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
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
    expectedSourceKey: string;
    resolveSourceKey(source: ExternalSessionsSource): string | null;
    agentId: string;
    machineId: string;
    source: ExternalSessionsSource;
}>): boolean {
    return params.agentId === params.expectedAgentId
        && params.machineId === params.expectedMachineId
        && params.resolveSourceKey(params.source) === params.expectedSourceKey;
}

function annotateFromRow(params: Readonly<{
    row: RawSessionListRow;
    metadata: Readonly<Record<string, unknown>>;
    candidateKeys: ReadonlySet<string>;
    expectedAgentId: ExternalSessionsAgentId;
    expectedMachineId: string;
    expectedSourceKey: string;
    resolveSourceKey(source: ExternalSessionsSource): string | null;
    annotations: Map<string, CandidateAnnotation>;
}>): void {
    const materializedThrough = readMaterializedThrough(params.row);
    const imported = readExternalHistoryImportV1FromMetadata(params.metadata);
    const importedMachineId = typeof params.metadata.machineId === 'string'
        ? params.metadata.machineId.trim()
        : '';
    if (
        imported
        && importedMachineId
        && params.candidateKeys.has(resolveExternalSessionCandidateIdentityKey(imported))
        && identityMatches({
            expectedAgentId: params.expectedAgentId,
            expectedMachineId: params.expectedMachineId,
            expectedSourceKey: params.expectedSourceKey,
            resolveSourceKey: params.resolveSourceKey,
            agentId: imported.agentId,
            machineId: importedMachineId,
            source: imported.source,
        })
    ) {
        params.annotations.set(resolveExternalSessionCandidateIdentityKey(imported), {
            linkedSessionId: params.row.id,
            imported: true,
            hasHostedTranscript: hasHostedTranscript(params.row),
            ...(materializedThrough === undefined ? {} : { materializedThrough }),
        });
        return;
    }

    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(params.metadata);
    if (
        !linked
        || !params.candidateKeys.has(resolveExternalSessionCandidateIdentityKey(linked))
        || !identityMatches({
            expectedAgentId: params.expectedAgentId,
            expectedMachineId: params.expectedMachineId,
            expectedSourceKey: params.expectedSourceKey,
            resolveSourceKey: params.resolveSourceKey,
            agentId: linked.agentId,
            machineId: linked.machineId,
            source: linked.source,
        })
    ) {
        return;
    }
    const candidateKey = resolveExternalSessionCandidateIdentityKey(linked);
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
    candidates: readonly ExternalSessionCandidateV1[];
    sourceKeyOwner: CandidateAnnotationSourceKeyOwner;
}>;

type AnnotationGroupState = Readonly<{
    group: CandidateAnnotationGroup;
    candidateKeys: ReadonlySet<string>;
    annotations: Map<string, CandidateAnnotation>;
}>;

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

/**
 * The account-unique identity tags every served candidate would own if a
 * Happier Session already is that conversation (linked, imported or hosted),
 * derived through the same owner the link path uses so a browse annotation and
 * a `link.ensure` can never disagree about identity. Maps tag → candidate key.
 */
function resolveCandidateAnnotationLookupTags(params: Readonly<{
    machineId: string;
    agentId: ExternalSessionsAgentId;
    source: ExternalSessionsSource;
    sourceKeyOwner: CandidateAnnotationSourceKeyOwner;
    candidates: readonly ExternalSessionCandidateV1[];
}>): ReadonlyMap<string, string> {
    const releasedSourceKeys = params.sourceKeyOwner.resolvePersistedSourceKeys?.(params.source)
        ?? [params.sourceKeyOwner.sourceKey] as const;
    const tags = new Map<string, string>();
    for (const candidate of params.candidates) {
        const candidateKey = candidate.candidateKey ?? resolveExternalSessionCandidateIdentityKey(candidate);
        for (const lookupCandidate of resolveExternalSessionTagLookupCandidates({
            machineId: params.machineId,
            agentId: params.agentId,
            remoteSessionId: candidate.remoteSessionId,
            source: params.source,
            releasedPersistedSource: params.source,
            sourceKey: params.sourceKeyOwner.sourceKey,
            releasedSourceKeys,
        })) {
            if (!tags.has(lookupCandidate.tag)) tags.set(lookupCandidate.tag, candidateKey);
        }
    }
    return tags;
}

/** Read one served page through the owner tag index, bounded by its wire budget. */
export async function annotateExternalSessionCandidateGroups(
    params: Readonly<{
        credentials: StoredCredentials;
        machineId: string;
        groups: readonly CandidateAnnotationGroup[];
        signal?: AbortSignal;
    }>,
    dependencies: AnnotationDependencies = annotationDependencies,
): Promise<Readonly<{
    annotations: readonly ReadonlyMap<string, CandidateAnnotation>[];
    annotationsIncomplete: boolean;
    unresolvedMatchedRows: boolean;
}>> {
    const groups: AnnotationGroupState[] = params.groups.map(group => ({
        group, candidateKeys: new Set(group.candidates.map(candidateIdentityKey)), annotations: new Map(),
    }));
    const annotations = groups.map(group => group.annotations);
    let unresolvedMatchedRows = false;
    const result = (annotationsIncomplete: boolean) => ({ annotations, annotationsIncomplete, unresolvedMatchedRows });
    if (!groups.some(group => group.candidateKeys.size > 0)) return result(false);

    const matches = new Map<string, { candidateKey: string; group: AnnotationGroupState }>();
    for (const group of groups) {
        for (const [tag, candidateKey] of resolveCandidateAnnotationLookupTags({ ...group.group, machineId: params.machineId })) {
            if (!matches.has(tag)) matches.set(tag, { candidateKey, group });
        }
    }
    try {
        throwIfAnnotationCancelled(params.signal);
        const tags = [...matches.keys()];
        if (tags.length === 0) return result(false);
        const lookupByTags = dependencies.lookupByTags ?? lookupSessionsByTags;
        const lookupPage = (offset: number) => lookupByTags({
            token: params.credentials.token,
            tags: tags.slice(offset, offset + SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2),
            matchExternalIdentity: true,
            ...(params.signal === undefined ? {} : { signal: params.signal }),
        });
        let currentness: Awaited<ReturnType<typeof readAccountEncryptionCurrentnessForRead>> | undefined;
        for (let offset = 0; offset < tags.length; offset += SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2) {
            throwIfAnnotationCancelled(params.signal);
            const lookup = await lookupPage(offset);
            if (lookup.state === 'unavailable') return result(true);
            if (lookup.sessions.length === 0) continue;
            currentness ??= await (dependencies.getAccountEncryptionCurrentness ?? readAccountEncryptionCurrentnessForRead)({
                token: params.credentials.token,
                credentials: params.credentials,
                ...(params.signal === undefined ? {} : { signal: params.signal }),
            });
            for (const [index, row] of lookup.sessions.entries()) {
                const metadata = dependencies.decryptMetadata({
                    credentials: params.credentials, rawSession: row, accountEncryptionMode: currentness.mode,
                });
                if (!metadata) {
                    const tag = lookup.externalIdentities?.[index]?.externalIdentityTag;
                    if (!tag || !matches.has(tag)) unresolvedMatchedRows = true;
                    continue;
                }
                for (const { group, candidateKeys, annotations } of groups) {
                    annotateFromRow({
                        row, metadata, candidateKeys, annotations,
                        expectedAgentId: group.agentId,
                        expectedMachineId: params.machineId,
                        expectedSourceKey: group.sourceKeyOwner.sourceKey,
                        resolveSourceKey: group.sourceKeyOwner.resolveSourceKey,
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
        return result(false);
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
        signal?: AbortSignal;
    }>,
    dependencies: AnnotationDependencies = annotationDependencies,
): Promise<CandidateAnnotationResult> {
    const { annotations: [annotations], annotationsIncomplete } = await annotateExternalSessionCandidateGroups({
        credentials: params.credentials, machineId: params.machineId, groups: [params], signal: params.signal,
    }, dependencies);
    if (!annotations?.size) {
        return { candidates: params.candidates, annotationsIncomplete };
    }
    return {
        candidates: params.candidates.map((candidate) => {
            const annotation = annotations.get(candidateIdentityKey(candidate));
            if (!annotation) return candidate;
            const { hasHostedTranscript: _hasHostedTranscript, ...display } = annotation;
            return { ...candidate, ...display };
        }),
        annotationsIncomplete,
    };
}
