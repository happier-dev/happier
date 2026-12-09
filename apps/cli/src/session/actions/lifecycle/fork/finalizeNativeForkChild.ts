import { isAuthenticationError } from '@/api/client/httpStatusError';
import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';

import {
    archiveSessionBestEffort,
    cleanupForkChildBestEffort,
    fetchForkChildSessionOrThrow,
} from './forkChildSessionRecovery';
import type { ForkLifecycleCredentials, ForkLifecycleMetadata, ForkStopSession } from './forkLifecycleTypes';
import { resolveEstablishedForkLineageCutoff } from './resolveEstablishedForkLineageCutoff';

export async function persistNativeForkChildLineage(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    sessionId: string;
    parentSessionId: string;
    cutoffSeqInclusive: number;
    strategy: 'provider_native' | 'acp_fork_latest';
    requestId?: string | null;
    metadataOverlay: ForkLifecycleMetadata;
    agentHint: { agentId: string; backendMode?: string; agentSessionId?: string };
    signal?: AbortSignal;
}>): Promise<void> {
    const requestId = params.requestId?.trim() || null;
    const rawSession = await fetchForkChildSessionOrThrow({
        token: params.credentials.token,
        sessionId: params.sessionId,
    });
    await updateSessionMetadataWithRetry({
        token: params.credentials.token,
        credentials: params.credentials,
        ...(params.signal ? { currentness: { signal: params.signal } } : {}),
        sessionId: params.sessionId,
        rawSession,
        updater: (metadata) => ({
            ...metadata,
            ...params.metadataOverlay,
            forkV1: {
                ...(typeof metadata.forkV1 === 'object' && metadata.forkV1 !== null
                    && 'parentSessionId' in metadata.forkV1
                    && metadata.forkV1.parentSessionId === params.parentSessionId ? metadata.forkV1 : {}),
                v: 1,
                parentSessionId: params.parentSessionId,
                parentCutoffSeqInclusive: resolveEstablishedForkLineageCutoff({
                    metadata,
                    parentSessionId: params.parentSessionId,
                    requestId,
                    fallbackCutoffSeqInclusive: params.cutoffSeqInclusive,
                }),
                createdAtMs: Date.now(),
                strategy: params.strategy,
                ...(requestId ? { requestId } : {}),
                agentHint: params.agentHint,
            },
        }),
    });
}

export async function recoverFailedNativeForkChild(params: Readonly<{
    credentials: ForkLifecycleCredentials;
    sessionId: string;
    fallbackStopSession: ForkStopSession;
    expectedTrackedRunner?: ExactTrackedRunnerStopWitness;
    error: unknown;
}>): Promise<void> {
    await cleanupForkChildBestEffort({
        credentials: params.credentials,
        fallbackStopSession: params.fallbackStopSession,
        sessionId: params.sessionId,
        ...(params.expectedTrackedRunner ? { expectedTrackedRunner: params.expectedTrackedRunner } : {}),
    });
    if (isAuthenticationError(params.error)) throw params.error;
    try {
        await archiveSessionBestEffort(params.credentials.token, params.sessionId);
    } catch {
        // Recovery must preserve the initiating failure.
    }
}
