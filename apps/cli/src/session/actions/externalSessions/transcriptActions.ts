import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalSessionCloudReadScope } from './externalSessionCloudReadScope';
import { requireRequesterLinkedExternalSession } from './externalSessionCloudReadScope';
import { ExternalSessionTranscriptPageRequestSchema, ExternalSessionTranscriptReadAfterRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { ExternalSessionRefreshReadDiagnosticsV1Schema, ExternalSessionTranscriptRefreshReadAfterRequestV1Schema, ExternalSessionTranscriptRefreshReadAfterResponseV1Schema, externalSessionTranscriptRefreshBindingsEqualV1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { ExternalSessionTranscriptPageResponse, ExternalSessionTranscriptReadAfterResponse, ExternalSessionTranscriptRefreshReadAfterResponseV1 } from '@happier-dev/protocol';

import { validateExternalMachineSource } from '@/api/session/external/security/validateExternalMachineSource';
import { collectTransientSessionMediaReadFiles } from '@/session/media/referencedPaths';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { readStoredCredentials } from '@/persistence';

import type { ExternalSessionActionContext } from './externalSessionActionContext';
import {
    resolveExternalSessionSurfaceOps,
    resolveOccurrenceBoundExternalSessionFollowSurface,
} from './providerOpsResolution';
import {
    externalSessionsError,
    internalErrorResponse,
    mapExternalSessionProviderFailureToExternalSessionsError,
    logExternalSessionSourceDiscontinuity,
    logExternalSessionUnsupportedTranscriptRecord,
    logExternalSessionTranscriptPageFailure,
} from './responseErrors';
import { resolveExternalSessionTranscriptRefreshCurrentness } from '@/api/session/external/secureRefresh/resolveExternalSessionTranscriptRefreshBinding';
import type { ExternalSessionTranscriptReadAfter } from '@/session/external/providerOps';

function logReadAfterDiscontinuity(result: ExternalSessionTranscriptReadAfter, cursor: string): void {
    if (result.outcome === 'read_failed' && result.diagnostics?.length) {
        logExternalSessionSourceDiscontinuity(result.diagnostics);
    }
    if (result.outcome === 'advanced') {
        if (result.nextCursor === cursor) {
            logExternalSessionSourceDiscontinuity([{ code: 'external_sessions_frontier_anchor' }]);
        } else if (result.diagnostics?.some(diagnostic => diagnostic.severity === 'required')) {
            logExternalSessionSourceDiscontinuity(result.diagnostics);
        } else {
            logExternalSessionUnsupportedTranscriptRecord(result.diagnostics);
        }
    } else if (result.outcome === 'source_replaced' || result.outcome === 'gap_or_cursor_expired') {
        logExternalSessionSourceDiscontinuity([{ code: result.outcome === 'source_replaced'
            ? 'external_sessions_source_identity_changed' : 'external_sessions_frontier_anchor' }]);
    }
}

export async function executeExternalSessionTranscriptPageAction(
    raw: unknown,
    context?: Pick<ExternalSessionActionContext, 'transientMediaReadAllowance'> & Readonly<{
        cloudRead?: ExternalSessionCloudReadScope;
        admittedMachineId?: string;
        signal?: AbortSignal;
        deadlineAtMs?: number;
        recordedByAgent?: Parameters<typeof validateExternalMachineSource>[0]['recordedByAgent'];
    }>,
): Promise<ExternalSessionTranscriptPageResponse> {
    const parsed = ExternalSessionTranscriptPageRequestSchema.safeParse(raw);
    if (!parsed.success) {
        logExternalSessionTranscriptPageFailure('external_sessions_transcript_request_invalid');
        return externalSessionsError('invalid_request') satisfies ExternalSessionTranscriptPageResponse;
    }
    const { retainedSessionId } = parsed.data;
    if (retainedSessionId !== undefined && (context?.cloudRead || context?.admittedMachineId !== parsed.data.machineId)) {
        return externalSessionsError('invalid_request', 'machine_mismatch');
    }
    let validatedSource: Awaited<ReturnType<typeof validateExternalMachineSource>>;
    try {
        const credentials = retainedSessionId === undefined ? null : await readStoredCredentials().catch(() => null);
        if (retainedSessionId !== undefined && !credentials) return externalSessionsError('agent_unavailable', 'not_authenticated');
        validatedSource = await validateExternalMachineSource({
            agentId: parsed.data.agentId,
            source: parsed.data.source,
            env: process.env,
            ...(context?.recordedByAgent ? { recordedByAgent: context.recordedByAgent } : {}),
            ...(context?.cloudRead ? { cloudRead: context.cloudRead } : {}),
            ...(retainedSessionId !== undefined && credentials ? { retainedNative: {
                sessionId: retainedSessionId,
                machineId: parsed.data.machineId,
                remoteSessionId: parsed.data.remoteSessionId,
                credentials,
                requireLinked: true,
                signal: context?.signal,
                deadlineAtMs: context?.deadlineAtMs,
            } } : {}),
        });
        if (validatedSource.ok && context?.cloudRead) {
            await requireRequesterLinkedExternalSession(context.cloudRead, parsed.data, validatedSource);
        }
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionTranscriptPageResponse;
        logExternalSessionTranscriptPageFailure('external_sessions_transcript_source_validation');
        return internalErrorResponse(
            'external_session_transcript_page.validate_source',
            error,
            'external_session_transcript_page_failed',
        ) satisfies ExternalSessionTranscriptPageResponse;
    }
    if (!validatedSource.ok) {
        logExternalSessionTranscriptPageFailure('external_sessions_transcript_source_validation');
        return externalSessionsError(validatedSource.errorCode ?? 'invalid_request', validatedSource.error) satisfies ExternalSessionTranscriptPageResponse;
    }
    const { agentId, remoteSessionId, direction, cursor } = parsed.data;
    const source = validatedSource.source;
    const maxBytes = parsed.data.maxBytes
        ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxSerializedBytes;
    const maxItems = parsed.data.maxItems
        ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxItems;

    try {
        const providerOps = validatedSource.providerOps;
        if (!providerOps.pageTranscript) {
            logExternalSessionTranscriptPageFailure('external_sessions_transcript_page_unsupported');
            return externalSessionsError('agent_unavailable', 'transcript_page_not_supported') satisfies ExternalSessionTranscriptPageResponse;
        }
        const res = await providerOps.pageTranscript({
            source,
            remoteSessionId,
            ...(parsed.data.sourceItemId === undefined ? {} : { sourceItemId: parsed.data.sourceItemId }),
            direction,
            cursor,
            maxBytes,
            maxItems,
            ...(context?.signal ? { signal: context.signal } : {}),
            ...(context?.deadlineAtMs === undefined ? {} : { deadlineAtMs: context.deadlineAtMs }),
        });
        if (res.truncated) logExternalSessionSourceDiscontinuity(res.diagnostics);
        else logExternalSessionUnsupportedTranscriptRecord(res.diagnostics);
        const transientMediaReadFiles = collectTransientSessionMediaReadFiles(res.items, {
            allowedRoots: validatedSource.transcriptMediaReadRoots,
        });
        context?.transientMediaReadAllowance?.grantReadFiles(transientMediaReadFiles);
        return {
            ok: true,
            items: res.items,
            nextCursor: res.nextCursor,
            tailCursor: res.tailCursor,
            hasMore: res.hasMore,
            truncated: res.truncated,
            ...(res.diagnostics
                ? { diagnostics: res.diagnostics.map((diagnostic) => ({
                    ...diagnostic,
                    positions: [...diagnostic.positions],
                })) }
                : {}),
            transientMediaReadFiles,
        } satisfies ExternalSessionTranscriptPageResponse;
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionTranscriptPageResponse;
        logExternalSessionTranscriptPageFailure('external_sessions_transcript_read_failed');
        return internalErrorResponse(
            'external_session_transcript_page',
            error,
            'external_session_transcript_page_failed',
        ) satisfies ExternalSessionTranscriptPageResponse;
    }
}

export async function executeExternalSessionTranscriptReadAfterAction(
    raw: unknown,
    context?: Pick<
        ExternalSessionActionContext,
        'deviceLocalSecretStorage' | 'transientMediaReadAllowance'
    > & Readonly<{
        cloudRead?: ExternalSessionCloudReadScope;
        signal?: AbortSignal;
        deadlineAtMs?: number;
        recordedByAgent?: Parameters<typeof validateExternalMachineSource>[0]['recordedByAgent'] }>,
): Promise<ExternalSessionTranscriptReadAfterResponse | ExternalSessionTranscriptRefreshReadAfterResponseV1> {
    const refreshRequest = ExternalSessionTranscriptRefreshReadAfterRequestV1Schema.safeParse(raw);
    if (refreshRequest.success) {
        const request = refreshRequest.data;
        const current = await resolveExternalSessionTranscriptRefreshCurrentness({
            sessionId: request.binding.sessionId,
            cursor: request.cursor,
            ...(context?.deviceLocalSecretStorage
                ? {
                    deviceLocalSecretStorage:
                        context.deviceLocalSecretStorage,
                }
                : {}),
        }).catch(() => null);
        if (!current) {
            return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                v: 1,
                binding: request.binding,
                result: { outcome: 'source_unavailable' },
            });
        }
        if (!externalSessionTranscriptRefreshBindingsEqualV1(request.binding, current.binding)) {
            // A wake can race the viewer applying its previous read. A stale
            // cursor commitment allows bounded recovery through the same link.
            const sameSource = externalSessionTranscriptRefreshBindingsEqualV1(request.binding, {
                ...current.binding,
                cursorIdentity: request.binding.cursorIdentity,
            });
            return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                v: 1,
                binding: request.binding,
                result: { outcome: sameSource ? 'gap_or_cursor_expired' : 'source_replaced' },
            });
        }
        // Bounded reads retain the admitted source and response binding.
        const linked = current.linked;
        try {
            const resolvedSurface = await resolveOccurrenceBoundExternalSessionFollowSurface(
                linked.agentId,
                linked.linkGeneration,
                linked.recordedNativeSource,
            );
            const providerOps = resolvedSurface.providerOps;
            if (
                resolvedSurface.occurrenceId !== current.occurrenceId
                || !pluginSourceCustodyV1Equal(
                    resolvedSurface.sourceCustody,
                    request.binding.sourceCustody,
                )
            ) {
                return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                    v: 1,
                    binding: request.binding,
                    result: { outcome: 'source_replaced' },
                });
            }
            if (!providerOps.readAfterTranscript) {
                return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                    v: 1,
                    binding: request.binding,
                    result: { outcome: 'source_unavailable' },
                });
            }
            const res = await providerOps.readAfterTranscript({
                secureRefreshCursor: true,
                source: linked.source,
                remoteSessionId: linked.remoteSessionId,
                cursor: request.cursor,
                signal: context?.signal,
                deadlineAtMs: context?.deadlineAtMs,
                maxBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
                maxItems: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems,
            });
            logReadAfterDiscontinuity(res, request.cursor);
            if (res.outcome === 'advanced' && res.nextCursor === request.cursor) {
                return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                    v: 1,
                    binding: request.binding,
                    result: { outcome: 'gap_or_cursor_expired' },
                });
            }
            return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                v: 1,
                binding: request.binding,
                result: res.outcome === 'advanced'
                    ? {
                        ...res,
                    hasMore: res.hasMore,
                        ...(res.diagnostics ? { diagnostics: res.diagnostics } : {}),
                    }
                    : res,
            });
        } catch (error) {
            const failure = mapExternalSessionProviderFailureToExternalSessionsError(error);
            return ExternalSessionTranscriptRefreshReadAfterResponseV1Schema.parse({
                v: 1,
                binding: request.binding,
                result: {
                    outcome: 'read_failed',
                    ...(failure ? { cause: { errorCode: failure.errorCode, retryable: failure.retryable } } : {}),
                },
            });
        }
    }
    const parsed = ExternalSessionTranscriptReadAfterRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionTranscriptReadAfterResponse;
    let validatedSource: Awaited<ReturnType<typeof validateExternalMachineSource>>;
    try {
        validatedSource = await validateExternalMachineSource({
            agentId: parsed.data.agentId,
            source: parsed.data.source,
            env: process.env,
            ...(context?.recordedByAgent ? { recordedByAgent: context.recordedByAgent } : {}),
            ...(context?.cloudRead ? { cloudRead: context.cloudRead } : {}),
        });
        if (validatedSource.ok && context?.cloudRead) {
            await requireRequesterLinkedExternalSession(context.cloudRead, parsed.data, validatedSource);
        }
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionTranscriptReadAfterResponse;
        return internalErrorResponse(
            'external_session_transcript_read_after.validate_source',
            error,
            'external_session_transcript_read_after_failed',
        ) satisfies ExternalSessionTranscriptReadAfterResponse;
    }
    if (!validatedSource.ok) {
        return externalSessionsError(validatedSource.errorCode ?? 'invalid_request', validatedSource.error) satisfies ExternalSessionTranscriptReadAfterResponse;
    }
    const { agentId, remoteSessionId, cursor } = parsed.data;
    const source = validatedSource.source;

    const maxBytes = parsed.data.maxBytes
        ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes;
    const maxItems = parsed.data.maxItems
        ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems;

    try {
        const providerOps = validatedSource.providerOps;
        if (!providerOps.readAfterTranscript) {
            return externalSessionsError('agent_unavailable', 'transcript_read_after_not_supported') satisfies ExternalSessionTranscriptReadAfterResponse;
        }
        const res = await providerOps.readAfterTranscript({
            source,
            remoteSessionId,
            cursor,
            maxBytes,
            maxItems,
            signal: context?.signal,
            deadlineAtMs: context?.deadlineAtMs,
        });
        logReadAfterDiscontinuity(res, cursor);
        if (res.outcome === 'source_unavailable') {
            return externalSessionsError('agent_unavailable', 'transcript_source_unavailable') satisfies ExternalSessionTranscriptReadAfterResponse;
        }
        if (res.outcome === 'read_failed') {
            return {
                ...externalSessionsError('agent_error', 'transcript_read_failed'),
                ...(res.diagnostics ? {
                    diagnostics: ExternalSessionRefreshReadDiagnosticsV1Schema.parse(res.diagnostics),
                } : {}),
            } satisfies ExternalSessionTranscriptReadAfterResponse;
        }
        if (res.outcome === 'advanced') {
          if (res.nextCursor === cursor) {
            // The same stalled-advanced decision the secure refresh path
            // applies server-side: a read that makes no cursor progress is a
            // gap, not an applicable empty page.
            return {
              ok: true,
              items: [],
              nextCursor: null,
              truncated: true,
              transientMediaReadFiles: [],
            } satisfies ExternalSessionTranscriptReadAfterResponse;
          }
          const transientMediaReadFiles = collectTransientSessionMediaReadFiles(res.items, {
            allowedRoots: validatedSource.transcriptMediaReadRoots,
          });
          context?.transientMediaReadAllowance?.grantReadFiles(transientMediaReadFiles);
          return {
            ok: true,
            items: [...res.items],
            nextCursor: res.nextCursor,
            truncated: false,
            // Additive rich continuation facts on the released lossy shape
            // (open/drop for released readers); the current UI applies the
            // shared Protocol read-after decision to them.
            hasMore: res.hasMore,
            ...(res.diagnostics
              ? {
                  diagnostics: res.diagnostics.map((diagnostic) => ({
                    ...diagnostic,
                    positions: [...diagnostic.positions],
                  })),
                }
              : {}),
            transientMediaReadFiles,
          } satisfies ExternalSessionTranscriptReadAfterResponse;
        }
        if (res.outcome === 'already_current') {
          return {
            ok: true,
            items: [],
            nextCursor: cursor,
            truncated: false,
            transientMediaReadFiles: [],
          } satisfies ExternalSessionTranscriptReadAfterResponse;
        }
        return {
            ok: true,
            items: [],
            nextCursor: null,
            truncated: true,
            transientMediaReadFiles: [],
        } satisfies ExternalSessionTranscriptReadAfterResponse;
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionTranscriptReadAfterResponse;
        return internalErrorResponse(
            'external_session_transcript_read_after',
            error,
            'external_session_transcript_read_after_failed',
        ) satisfies ExternalSessionTranscriptReadAfterResponse;
    }
}
