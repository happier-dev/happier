import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { applyObservedProgressToExternalSessionAttentionV1, buildExternalSessionAttentionV1, buildExternalSessionFollowPolicyV1, buildLinkedExternalSessionMetadataV1, readExternalSessionAttentionV1, readExternalSessionFollowPolicyV1, readNonAuthoritativeLinkedExternalSessionV1FromMetadata, resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { updateLinkedExternalSessionFollowMetadataV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import type { ExternalSessionFollowIssueV1, ExternalSessionFollowPolicy, ExternalSessionFollowStatusV1, ExternalSessionObservedProgress } from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { ExternalSessionFollowMetadataMismatchError } from './externalSessionFollowMetadataMismatchError';

export { deriveExternalSessionObservedProgress } from '@happier-dev/protocol/sessions/external/linked-metadata';

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readCurrentFollowPolicy(metadata: Metadata): ExternalSessionFollowPolicy {
    const externalSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    return readExternalSessionFollowPolicyV1(externalSession?.followPolicyV1)?.policy ?? 'attached_only';
}

export function updateMetadataWithExternalSessionFollowPolicy(
    metadata: Metadata,
    params: Readonly<{
        policy: ExternalSessionFollowPolicy;
        updatedAtMs: number;
        expectedLinkGeneration: string;
    }>,
): Metadata {
    const resolved = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
    if (
        !resolved.ok
        && resolved.error === 'linked_session_reconciliation_required'
    ) {
        throw new Error('linked_session_reconciliation_required');
    }
    if (!resolved.ok) {
        throw new Error('linked_session_identity_mismatch');
    }
    const currentExternalSession = resolved.linkedSession;
    if (String(currentExternalSession.linkedAtMs) !== params.expectedLinkGeneration) {
        throw new Error('linked_session_identity_mismatch');
    }

    const currentPolicy = readCurrentFollowPolicy(metadata);
    const currentFollowPolicy = asRecord(currentExternalSession.followPolicyV1);
    const currentUpdatedAtMs = typeof currentFollowPolicy?.updatedAtMs === 'number'
        && Number.isFinite(currentFollowPolicy.updatedAtMs)
        ? Math.trunc(currentFollowPolicy.updatedAtMs)
        : null;
    const nextUpdatedAtMs = Math.max(0, Math.trunc(params.updatedAtMs));

    if (currentPolicy === params.policy && currentUpdatedAtMs === nextUpdatedAtMs) {
        return metadata;
    }

    return updateLinkedExternalSessionFollowMetadataV1(metadata, {
        followPolicyV1: buildExternalSessionFollowPolicyV1({
            policy: params.policy,
            updatedAtMs: nextUpdatedAtMs,
        }),
    }) as Metadata;
}

export function updateMetadataWithExternalSessionFollowStatus(
    metadata: Metadata,
    params: Readonly<{
        followStatusV1: ExternalSessionFollowStatusV1;
        lastFollowIssueV1?: ExternalSessionFollowIssueV1;
        expectedLinkGeneration: string;
        sessionId?: string;
    }>,
): Metadata {
    const resolved = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
    if (!resolved.ok || String(resolved.linkedSession.linkedAtMs) !== params.expectedLinkGeneration) {
        const expected = Number(params.expectedLinkGeneration);
        throw new ExternalSessionFollowMetadataMismatchError(
            resolved.ok
                ? 'external_session_follow_generation_mismatch'
                : 'external_session_follow_linked_metadata_mismatch',
            {
                ...(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
                expectedLinkGeneration: Number.isFinite(expected) && expected >= 0
                    && String(expected) === params.expectedLinkGeneration ? expected : null,
                actualLinkGeneration: resolved.ok ? resolved.linkedSession.linkedAtMs ?? null : null,
            },
        );
    }
    const priorStatus = resolved.linkedSession.followStatusV1;
    const status = priorStatus
        && priorStatus.status === params.followStatusV1.status
        && priorStatus.reason === params.followStatusV1.reason
        ? { ...params.followStatusV1, updatedAtMs: priorStatus.updatedAtMs }
        : params.followStatusV1;
    const priorIssue = resolved.linkedSession.lastFollowIssueV1;
    const issue = params.lastFollowIssueV1 && priorIssue
        && priorIssue.code === params.lastFollowIssueV1.code
        && priorIssue.retryable === params.lastFollowIssueV1.retryable
        ? { ...params.lastFollowIssueV1, observedAtMs: priorIssue.observedAtMs }
        : params.lastFollowIssueV1;
    return updateLinkedExternalSessionFollowMetadataV1(metadata, {
        followStatusV1: status,
        ...(issue === undefined
            ? {}
            : { lastFollowIssueV1: issue }),
    }) as Metadata;
}

export function updateMetadataWithExternalSessionObservedProgress(
    metadata: Metadata,
    params: Readonly<{
        observedProgress?: ExternalSessionObservedProgress | null;
        lastKnownActivityAtMs?: number | null;
        /** The link a follower read. The Session's own runner reports its own answer, whatever the link says now. */
        expectedLinkGeneration?: string;
    }>,
): Metadata {
    let currentExternalSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    if (!currentExternalSession && params.expectedLinkGeneration === undefined) {
        // Nobody has opened this Session yet, so its own runner writes the link that opening it would.
        const recorded = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
        currentExternalSession = recorded && { ...recorded, linkedAtMs: params.lastKnownActivityAtMs ?? Date.now() };
    }
    if (!currentExternalSession) {
        return metadata;
    }
    if (params.expectedLinkGeneration !== undefined
        && String(currentExternalSession.linkedAtMs) !== params.expectedLinkGeneration) {
        throw new Error('linked_session_identity_mismatch');
    }

    const currentAttention = readExternalSessionAttentionV1(
        (metadata as { externalSessionAttentionV1?: unknown } | null | undefined)?.externalSessionAttentionV1,
    );
    const nextAttention = applyObservedProgressToExternalSessionAttentionV1(
        currentAttention,
        params.observedProgress ?? null,
    );
    const nextLastKnownActivityAtMs = typeof params.lastKnownActivityAtMs === 'number'
        && Number.isFinite(params.lastKnownActivityAtMs)
        && params.lastKnownActivityAtMs >= 0
        ? Math.trunc(params.lastKnownActivityAtMs)
        : null;
    const currentLastKnownActivityAtMs = typeof currentExternalSession.lastKnownActivityAtMs === 'number'
        && Number.isFinite(currentExternalSession.lastKnownActivityAtMs)
        ? Math.trunc(currentExternalSession.lastKnownActivityAtMs)
        : null;

    const shouldUpdateAttention = nextAttention !== currentAttention;
    const shouldUpdateLastKnownActivityAtMs = nextLastKnownActivityAtMs !== null
        && nextLastKnownActivityAtMs !== currentLastKnownActivityAtMs;

    if (!shouldUpdateAttention && !shouldUpdateLastKnownActivityAtMs) {
        return metadata;
    }

    const nextMetadata = buildLinkedExternalSessionMetadataV1(metadata, {
            ...currentExternalSession,
            ...(shouldUpdateLastKnownActivityAtMs ? { lastKnownActivityAtMs: nextLastKnownActivityAtMs } : {}),
        }) as Metadata;
    Object.assign(nextMetadata, {
        ...(shouldUpdateAttention && nextAttention
            ? { externalSessionAttentionV1: buildExternalSessionAttentionV1(nextAttention) }
            : {}),
    });

    return nextMetadata;
}

export async function updateSessionMetadataWithExternalSessionFollowPolicy(params: Readonly<{
    token: string;
    credentials: StoredCredentials;
    sessionId: string;
    rawSession: Readonly<{
        metadata: string;
        metadataVersion: number;
        encryptionMode?: unknown;
        dataEncryptionKey?: unknown;
    }>;
    policy: ExternalSessionFollowPolicy;
    updatedAtMs: number;
    expectedLinkGeneration: string;
}>): Promise<void> {
    await updateSessionMetadataWithRetry({
        token: params.token,
        credentials: params.credentials,
        sessionId: params.sessionId,
        rawSession: params.rawSession,
        updater: (currentMetadata) => updateMetadataWithExternalSessionFollowPolicy(currentMetadata as Metadata, {
            policy: params.policy,
            updatedAtMs: params.updatedAtMs,
            expectedLinkGeneration: params.expectedLinkGeneration,
        }),
    });
}

export async function updateSessionMetadataWithExternalSessionFollowStatus(params: Readonly<{
    token: string;
    credentials: StoredCredentials;
    sessionId: string;
    rawSession: Readonly<{
        metadata: string;
        metadataVersion: number;
        encryptionMode?: unknown;
        dataEncryptionKey?: unknown;
    }>;
    followStatusV1: ExternalSessionFollowStatusV1;
    lastFollowIssueV1?: ExternalSessionFollowIssueV1;
    expectedLinkGeneration: string;
}>): Promise<void> {
    await updateSessionMetadataWithRetry({
        token: params.token,
        credentials: params.credentials,
        sessionId: params.sessionId,
        rawSession: params.rawSession,
        updater: (currentMetadata) => updateMetadataWithExternalSessionFollowStatus(currentMetadata as Metadata, {
            sessionId: params.sessionId,
            followStatusV1: params.followStatusV1,
            expectedLinkGeneration: params.expectedLinkGeneration,
            ...(params.lastFollowIssueV1 === undefined
                ? {}
                : { lastFollowIssueV1: params.lastFollowIssueV1 }),
        }),
    });
}

export async function writeExternalSessionFollowStatus(params: Readonly<{
    sessionId: string;
    followStatusV1: ExternalSessionFollowStatusV1;
    lastFollowIssueV1?: ExternalSessionFollowIssueV1;
    expectedLinkGeneration?: string;
    admittedSession?: Readonly<{
        credentials: StoredCredentials;
        rawSession: Parameters<typeof updateSessionMetadataWithExternalSessionFollowStatus>[0]['rawSession'];
    }>;
}>): Promise<void> {
    if (
        typeof params.expectedLinkGeneration !== 'string'
        || params.expectedLinkGeneration.length === 0
    ) {
        throw new Error('linked_session_identity_mismatch');
    }
    const credentials = params.admittedSession?.credentials ?? await readStoredCredentials();
    if (!credentials) {
        throw new Error('Authentication is unavailable while writing external-session follow status.');
    }
    const rawSession = params.admittedSession?.rawSession ?? await fetchSessionById({
        reason: 'waitForMetadataUpdate',
        token: credentials.token,
        sessionId: params.sessionId,
    });
    if (!rawSession) {
        throw new Error('External session was not found while writing follow status.');
    }

    await updateSessionMetadataWithExternalSessionFollowStatus({
        token: credentials.token,
        credentials,
        sessionId: params.sessionId,
        rawSession,
        followStatusV1: params.followStatusV1,
        expectedLinkGeneration: params.expectedLinkGeneration,
        ...(params.lastFollowIssueV1 === undefined
            ? {}
            : { lastFollowIssueV1: params.lastFollowIssueV1 }),
    });
}

export async function updateSessionMetadataWithObservedExternalSessionProgress(params: Readonly<{
    token: string;
    credentials: StoredCredentials;
    sessionId: string;
    rawSession: Readonly<{
        metadata: string;
        metadataVersion: number;
        encryptionMode?: unknown;
        dataEncryptionKey?: unknown;
    }>;
    observedProgress?: ExternalSessionObservedProgress | null;
    lastKnownActivityAtMs?: number | null;
    expectedLinkGeneration: string;
}>): Promise<void> {
    await updateSessionMetadataWithRetry({
        token: params.token,
        credentials: params.credentials,
        sessionId: params.sessionId,
        rawSession: params.rawSession,
        updater: (currentMetadata) => updateMetadataWithExternalSessionObservedProgress(currentMetadata as Metadata, {
            observedProgress: params.observedProgress ?? null,
            lastKnownActivityAtMs: params.lastKnownActivityAtMs ?? null,
            expectedLinkGeneration: params.expectedLinkGeneration,
        }),
    });
}
