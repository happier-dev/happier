import type {
    AgentExternalSessionsContribution,
    AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
    AgentExternalSessionSource,
} from '@happier-dev/plugin-sdk/sessions/external';
import { AGENT_OWNED_SESSION_METADATA_KEYS_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { PluginAgentExternalSessionLinkDataSchema } from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsSource, PluginAgentExternalSessionLinkData } from '@happier-dev/protocol';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { getLegacyProviderSessionIdMetadataKeys } from '@happier-dev/agents/session/state/bindings/providerSessionId';

import {
    type BoundedAgentExternalSessionsContribution,
    type BoundedAgentLocalHistoryContribution,
    EXTERNAL_SESSIONS_INVOCATION_POLICY,
} from '@/session/external/agentExternalSessionsInvocation';
import {
    ExternalSessionProviderFailureError,
    type ExternalSessionExecutionSurface,
    type ExternalSessionLocalHistoryOperations,
} from '@/session/external/providerOps';

function invocation<ByteBudget extends number | undefined>(
    maxSerializedBytes: ByteBudget,
    signal?: AbortSignal,
    admissionDeadlineAtMs?: number,
): Readonly<{
    signal: AbortSignal;
    deadlineAtMs?: number;
    maxSerializedBytes: ByteBudget;
}> {
    return {
        signal: signal ?? new AbortController().signal,
        ...(admissionDeadlineAtMs === undefined ? {} : { deadlineAtMs: admissionDeadlineAtMs }),
        maxSerializedBytes,
    };
}

function unwrap<T>(
    operation: keyof AgentExternalSessionsContribution,
    result: AgentExternalSessionsResult<T>,
): T {
    if (result.ok) return result.value;
    throw new ExternalSessionProviderFailureError({
        code: result.code,
        message: result.message ?? `Agent External Sessions ${operation} failed (${result.code})`,
        operation,
        retryable: result.retryable,
    });
}

function invalidInput(operation: keyof AgentExternalSessionsContribution): ExternalSessionProviderFailureError {
    return new ExternalSessionProviderFailureError({
        code: 'invalid_request',
        message: `Agent External Sessions ${operation} received a source or link identity that is not strict JSON`,
        operation,
        retryable: false,
    });
}

function toAgentSource(
    source: ExternalSessionsSource,
    operation: keyof AgentExternalSessionsContribution,
): AgentExternalSessionSource {
    const parsed = AgentRuntimeJsonValueV1Schema.safeParse(source);
    if (
        !parsed.success
        || parsed.data === null
        || typeof parsed.data !== 'object'
        || Array.isArray(parsed.data)
    ) {
        throw invalidInput(operation);
    }
    const kind = Reflect.get(parsed.data, 'kind');
    if (typeof kind !== 'string' || kind.length === 0) {
        throw invalidInput(operation);
    }
    // The strict-JSON schema snapshots every nested value before this
    // build-time legacy source union crosses into the runtime-extensible SDK.
    return Object.freeze({ ...parsed.data, kind }) as AgentExternalSessionSource;
}

function toLegacySource(source: AgentExternalSessionSource): ExternalSessionsSource {
    // The bounded contribution has already parsed and snapshotted this source.
    // Runtime plugin kinds cannot be enumerated by the build-time legacy union.
    return source as ExternalSessionsSource;
}

function readLinkData(
    metadata: Readonly<Record<string, unknown>> | undefined,
    operation: keyof AgentExternalSessionsContribution,
): PluginAgentExternalSessionLinkData | undefined {
    if (!metadata) return undefined;
    const resolution = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
    if (!resolution.ok && resolution.error !== 'linked_session_not_found') {
        throw invalidInput(operation);
    }
    const linked = resolution.ok ? resolution.linkedSession : null;
    const value = linked?.linkData ?? metadata.linkData;
    if (value === undefined) return undefined;
    const parsed = PluginAgentExternalSessionLinkDataSchema.safeParse(value);
    if (!parsed.success) throw invalidInput(operation);
    return parsed.data;
}

/**
 * An Agent's `linkData` is an arbitrary vendor bag. Its keys collide with
 * host-owned identity and custody fields that both the owner-metadata
 * allow-list (`tag`, `path`, `host`, `machineId`, `flavor`, lifecycle, runtime,
 * connected services) and `LinkedExternalSessionV1` (`agentId`, `machineId`,
 * `remoteSessionId`, `source`, `linkedAtMs`) accept, so spreading the bag into
 * either carrier would let a contribution re-write host state with values no
 * schema can reject.
 *
 * The bag therefore travels verbatim on exactly one carrier —
 * `externalSessionV1.linkData`, which every read path already uses — while
 * session metadata receives only the Agent-owned native-session facts the
 * protocol enumerates, minus the resume identity the host writes itself from
 * the admitted remote session id. The runtime descriptor is deliberately
 * absent too: the host re-applies the validated descriptor it resolved.
 */
const AGENT_CONTRIBUTABLE_SESSION_METADATA_KEYS = Object.freeze(
    AGENT_OWNED_SESSION_METADATA_KEYS_V1.filter((key) =>
        !getLegacyProviderSessionIdMetadataKeys().includes(key)),
);

function projectAgentOwnedLinkDataFacts(
    linkData: PluginAgentExternalSessionLinkData,
): Record<string, unknown> {
    const projected: Record<string, unknown> = {};
    for (const key of AGENT_CONTRIBUTABLE_SESSION_METADATA_KEYS) {
        if (Object.hasOwn(linkData, key)) projected[key] = linkData[key];
    }
    return projected;
}

function createLocalHistoryExecutionSurface(
    history: BoundedAgentLocalHistoryContribution,
): ExternalSessionLocalHistoryOperations {
    const source = (request: Readonly<{ source: ExternalSessionsSource; maxSerializedBytes?: number; signal?: AbortSignal; deadlineAtMs?: number }>) =>
        ({ source: toAgentSource(request.source, 'localHistory'),
            ...invocation(request.maxSerializedBytes ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxSerializedBytes, request.signal, request.deadlineAtMs) });
    return {
        storage: history.storage,
        async describeLogs(request) {
            return unwrap('localHistory', await history.describeLogs({
                ...source(request), candidates: request.candidates,
                ...(request.includeCompanions === false ? { includeCompanions: false as const } : {}),
            }));
        },
        ...(history.resolveRoots && {
            async resolveRoots(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['resolveRoots']>>[0]) {
                return unwrap('localHistory', await history.resolveRoots!(source(request)));
            },
        }),
        ...(history.findCandidates && {
            async findCandidates(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['findCandidates']>>[0]) {
                return unwrap('localHistory', await history.findCandidates!({
                    ...source(request), paths: request.paths,
                }));
            },
        }),
        ...(history.retention && {
            retention: {
                async read(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['retention']>['read']>[0]) {
                    return unwrap('localHistory', await history.retention!.read(source(request)));
                },
                async write(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['retention']>['write']>[0]) {
                    return unwrap('localHistory', await history.retention!.write({
                        ...source(request), days: request.days,
                        ...(request.expectedCurrentDays === undefined ? {} : { expectedCurrentDays: request.expectedCurrentDays }),
                    }));
                },
            },
        }),
        ...(history.keep && {
            async keep(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['keep']>>[0]) {
                return unwrap('localHistory', await history.keep!({
                    ...request, ...source(request),
                }));
            },
        }),
        ...(history.remove && {
            async remove(request: Parameters<NonNullable<ExternalSessionLocalHistoryOperations['remove']>>[0]) {
                return unwrap('localHistory', await history.remove!({
                    ...request, ...source(request),
                }));
            },
        }),
    };
}

export function createAgentExternalSessionsExecutionSurface(
    contribution: BoundedAgentExternalSessionsContribution,
    externalSessionTakeoverAdmitted: boolean = false,
    recordedNativeSource?: true,
): ExternalSessionExecutionSurface {
    const sourceAdmission = recordedNativeSource ? { recordedNativeSource } : {};
    const resolveNativeImportSource = contribution.resolveNativeImportSource;
    const surface: ExternalSessionExecutionSurface = {
        ...(resolveNativeImportSource && {
            async resolveNativeImportSource(request: Parameters<NonNullable<ExternalSessionExecutionSurface['resolveNativeImportSource']>>[0]) {
                return unwrap('resolveNativeImportSource', await resolveNativeImportSource({
                    source: toAgentSource(request.source, 'resolveNativeImportSource'),
                    remoteSessionId: request.remoteSessionId,
                    linkData: request.linkData ?? {},
                    ...invocation(undefined, request.signal, request.deadlineAtMs),
                }));
            },
        }),
        ...(contribution.localHistory && {
            localHistory: createLocalHistoryExecutionSurface(contribution.localHistory),
        }),
        ...(externalSessionTakeoverAdmitted
            ? { externalSessionTakeoverAdmitted: true as const }
            : {}),
        ...(contribution.supportsTranscriptMedia ? {
            async materializeTranscriptMedia(request: Parameters<NonNullable<ExternalSessionExecutionSurface['materializeTranscriptMedia']>>[0]) {
                unwrap('materializeTranscriptMedia', await contribution.materializeTranscriptMedia!({
                    source: toAgentSource(request.source, 'materializeTranscriptMedia'),
                    remoteSessionId: request.remoteSessionId, itemId: request.itemId,
                    sourceMessageId: request.sourceMessageId, toolCallId: request.toolCallId, cursor: request.cursor,
                    ...invocation(EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes, request.signal, request.deadlineAtMs),
                }));
            },
        } : {}),
        async validateSource(request) {
            const result = unwrap('resolveSource', await contribution.resolveSource({
                ...sourceAdmission,
                source: toAgentSource(request.source, 'resolveSource'),
                includeAccountingSource: false,
                ...(request.localHistory ? { localHistory: true as const } : {}),
                ...invocation(
                    undefined,
                    request.signal,
                ),
            }));
            return {
                ok: true,
                source: toLegacySource(result.source),
                ...(result.transcriptMediaReadRoots === undefined
                    ? {}
                    : { transcriptMediaReadRoots: result.transcriptMediaReadRoots }),
            };
        },
        async listCandidates(request) {
            const result = unwrap('listCandidates', await contribution.listCandidates({
                source: toAgentSource(request.source, 'listCandidates'),
                maxItems: request.limit,
                ...invocation(
                    request.maxBytes ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxSerializedBytes,
                    request.signal,
                    request.deadlineAtMs,
                ),
                ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
                ...(request.scanDeadlineAtMs === undefined ? {} : { scanDeadlineAtMs: request.scanDeadlineAtMs }),
                ...(request.searchTerm === undefined ? {} : { searchTerm: request.searchTerm }),
                ...(request.searchMode === undefined ? {} : { searchMode: request.searchMode }),
                ...(request.searchTarget === undefined ? {} : { searchTarget: request.searchTarget }),
                ...(request.includeThreads === undefined ? {} : { includeThreads: request.includeThreads }),
                ...(request.includeTitles === undefined ? {} : { includeTitles: request.includeTitles }),
                ...(request.logFacts === undefined ? {} : { logFacts: request.logFacts }),
                ...(request.readCandidateIndexState === undefined
                    ? {}
                    : { readCandidateIndexState: request.readCandidateIndexState }),
            }));
            return {
                candidates: result.candidates,
                nextCursor: result.nextCursor,
                ...(result.searchIncomplete === undefined
                    ? {}
                    : { searchIncomplete: result.searchIncomplete }),
                ...(result.contentCoverage === undefined ? {} : { contentCoverage: result.contentCoverage }),
            };
        },
        ...(contribution.supportsCandidateHydration ? {
            async hydrateCandidates(request: Parameters<NonNullable<ExternalSessionExecutionSurface['hydrateCandidates']>>[0]) {
                const result = unwrap('hydrateCandidates', await contribution.hydrateCandidates({
                    source: toAgentSource(request.source, 'hydrateCandidates'),
                    candidates: request.candidates,
                    localHistory: request.localHistory,
                    ...invocation(
                        request.maxBytes ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxSerializedBytes,
                        request.signal,
                        request.deadlineAtMs,
                    ),
                }));
                return result.candidates;
            },
        } : {}),
        async resolveLinkIdentity(request) {
            const linkData = readLinkData(request.metadata, 'resolveLinkIdentity');
            const result = unwrap('resolveLinkIdentity', await contribution.resolveLinkIdentity({
                ...sourceAdmission,
                source: toAgentSource(request.source, 'resolveLinkIdentity'),
                remoteSessionId: request.remoteSessionId,
                ...invocation(
                    undefined,
                    request.signal,
                ),
                ...(linkData === undefined ? {} : { linkData }),
            }));
            const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata({
                runtimeDescriptorV1: result.linkData.runtimeDescriptorV1,
            });
            return {
                source: toLegacySource(result.source),
                remoteSessionId: result.remoteSessionId,
                runtimeDescriptor,
                vendorMetadata: projectAgentOwnedLinkDataFacts(result.linkData),
                externalSessionMetadata: { linkData: result.linkData },
                ...(result.transcriptMediaReadRoots === undefined
                    ? {}
                    : { transcriptMediaReadRoots: result.transcriptMediaReadRoots }),
            };
        },
        async canonicalizeLinkedSession(request) {
            const result = unwrap('resolveLinkedIdentity', await contribution.resolveLinkedIdentity({
                ...sourceAdmission,
                source: toAgentSource(request.source, 'resolveLinkedIdentity'),
                remoteSessionId: request.remoteSessionId,
                linkData: readLinkData(request.metadata, 'resolveLinkedIdentity') ?? {},
                ...invocation(
                    undefined,
                    request.signal,
                ),
            }));
            const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata({
                runtimeDescriptorV1: result.linkData.runtimeDescriptorV1,
            });
            return {
                source: toLegacySource(result.source),
                remoteSessionId: result.remoteSessionId,
                runtimeDescriptor,
                vendorMetadata: projectAgentOwnedLinkDataFacts(result.linkData),
                externalSessionMetadata: { linkData: result.linkData },
                ...(result.transcriptMediaReadRoots === undefined
                    ? {}
                    : { transcriptMediaReadRoots: result.transcriptMediaReadRoots }),
            };
        },
        async pageTranscript(request) {
            const result = unwrap('pageTranscript', await contribution.pageTranscript({
                ...sourceAdmission,
                ...(request.projection ? { projection: request.projection } : {}),
                source: toAgentSource(request.source, 'pageTranscript'),
                remoteSessionId: request.remoteSessionId,
                ...(request.sourceItemId === undefined ? {} : { sourceItemId: request.sourceItemId }),
                direction: request.direction,
                maxItems: request.maxItems ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxItems,
                ...invocation(
                    request.maxBytes,
                    request.signal,
                    request.deadlineAtMs,
                ),
                ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
            }));
            return {
                items: [...result.items],
                nextCursor: result.nextCursor,
                tailCursor: result.tailCursor ?? null,
                hasMore: result.hasMore === true,
                truncated: result.truncated === true,
                ...(result.diagnostics === undefined ? {} : { diagnostics: result.diagnostics }),
            };
        },
        async readAfterTranscript(request) {
            const result = unwrap('readAfterTranscript', await contribution.readAfterTranscript({
                ...sourceAdmission,
                ...(request.secureRefreshCursor === true ? { secureRefreshCursor: true as const } : {}),
                ...(request.projection ? { projection: request.projection } : {}),
                source: toAgentSource(request.source, 'readAfterTranscript'),
                remoteSessionId: request.remoteSessionId,
                cursor: request.cursor,
                maxItems: request.maxItems ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems,
                ...invocation(
                    request.maxBytes,
                    request.signal,
                    request.deadlineAtMs,
                ),
            }));
            return result.outcome === 'advanced'
                ? {
                    ...result,
                    items: [...result.items],
                    ...(result.diagnostics
                        ? {
                            diagnostics: result.diagnostics.map((diagnostic) => ({
                                ...diagnostic,
                                positions: [...diagnostic.positions],
                            })),
                        }
                        : {}),
                }
                : result;
        },
    };
    return Object.freeze(surface);
}
