import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { randomUUID } from '@/platform/randomUUID';
import type { StrictSessionSpawnNewInput } from '@/sync/ops/actions/sessionSpawnNewAction';
import type { InternalTaskStartAdmissionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { SessionSpawnNewHomeActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionStartProvenanceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { buildSpawnedFirstTurnLocalId } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';

export type NewSessionLaunchAttemptStatus =
    | 'idle'
    | 'spawning'
    | 'created'
    | 'uploading_attachments'
    | 'sending_first_turn'
    | 'complete'
    | 'failed_retryable'
    | 'failed_fatal';

export type NewSessionLaunchAttemptFailurePhase =
    | 'spawning'
    | 'created'
    | 'uploading_attachments'
    | 'sending_first_turn';

export type NewSessionLaunchAttemptPhaseError = Readonly<{
    message: string;
    retryable: boolean;
}>;

export type NewSessionLaunchAttempt = Readonly<{
    attemptId: string;
    spawnNonce: string;
    scopeKey: string;
    createdSessionId: string | null;
    firstTurnLocalId: string;
    attachmentMessageLocalId: string;
    /**
     * Configuration timestamp captured once for this attempt. The daemon rejects
     * a reused Action request id whose input differs, so every submission of
     * the same attempt must carry this exact value.
     */
    configurationUpdatedAtMs: number;
    /**
     * The start this attempt sent. What the App reads from a computer changes once that computer wakes, so a Retry
     * sends this again instead of reading a new one under the same request id.
     */
    submittedStart?: StrictSessionSpawnNewInput;
    submittedHomeStart?: SessionSpawnNewHomeActionInputV2 & Pick<StrictSessionSpawnNewInput, 'reviewHandover'>;
    submittedTaskStart?: Readonly<{ admission: InternalTaskStartAdmissionV1; provenance?: SessionStartProvenanceV1['base'] }>;
    status: NewSessionLaunchAttemptStatus;
    prompt: Readonly<{
        prompt: string;
        displayText: string;
        meta: unknown;
    }>;
    phaseErrors: Partial<Record<NewSessionLaunchAttemptFailurePhase, NewSessionLaunchAttemptPhaseError>>;
}>;

export function readNewSessionLaunchAttemptDestination(attempt: NewSessionLaunchAttempt | null) {
    const sessionId = attempt?.createdSessionId;
    const serverId = attempt?.submittedStart?.executionTarget.serverId;
    if (!sessionId || !serverId) return null;
    return { serverId, sessionId, href: buildScopedSessionRouteHref({ serverId, sessionId }) };
}

type CreateNewSessionLaunchAttemptParams = Readonly<{
    prompt: string;
    displayText: string;
    scopeKey: string;
    configurationUpdatedAtMs: number;
    meta?: unknown;
    attemptId?: string | null;
    spawnNonce?: string | null;
    createId?: (prefix: string) => string;
}>;

function defaultCreateId(prefix: string): string {
    const legacyPrefixByName: Record<string, string> = {
        attempt: 'new-session-attempt',
        spawn: 'new-session-spawn',
        'first-turn': 'new-session-first-turn',
        'attachment-message': 'new-session-attachment',
    };
    return `${legacyPrefixByName[prefix] ?? prefix}-${randomUUID()}`;
}

export function createNewSessionLaunchAttempt(params: CreateNewSessionLaunchAttemptParams): NewSessionLaunchAttempt {
    const createId = params.createId ?? defaultCreateId;
    const attemptId = typeof params.attemptId === 'string' && params.attemptId.trim().length > 0
        ? params.attemptId.trim()
        : createId('attempt');
    const spawnNonce = typeof params.spawnNonce === 'string' && params.spawnNonce.trim().length > 0
        ? params.spawnNonce.trim()
        : createId('spawn');
    return {
        attemptId,
        spawnNonce,
        scopeKey: params.scopeKey,
        firstTurnLocalId: buildSpawnedFirstTurnLocalId(spawnNonce) ?? createId('first-turn'),
        attachmentMessageLocalId: createId('attachment-message'),
        configurationUpdatedAtMs: params.configurationUpdatedAtMs,
        createdSessionId: null,
        status: 'idle',
        prompt: {
            prompt: params.prompt,
            displayText: params.displayText,
            meta: params.meta ?? null,
        },
        phaseErrors: {},
    };
}

export function adoptNewSessionLaunchAttemptCustody(
    attempt: NewSessionLaunchAttempt,
    params: Readonly<{
        userAttemptId: string;
        spawnNonce: string;
        createdSessionId?: string | null;
        firstTurnLocalId?: string | null;
        attachmentMessageLocalId?: string | null;
    }>,
): NewSessionLaunchAttempt {
    return {
        ...attempt,
        attemptId: params.userAttemptId,
        spawnNonce: params.spawnNonce,
        createdSessionId: params.createdSessionId ?? attempt.createdSessionId,
        firstTurnLocalId:
            params.firstTurnLocalId
            ?? buildSpawnedFirstTurnLocalId(params.spawnNonce)
            ?? attempt.firstTurnLocalId,
        attachmentMessageLocalId:
            params.attachmentMessageLocalId
            ?? attempt.attachmentMessageLocalId,
    };
}

export function markNewSessionLaunchAttemptCreated(
    attempt: NewSessionLaunchAttempt,
    params: Readonly<{ createdSessionId: string }>,
): NewSessionLaunchAttempt {
    return {
        ...attempt,
        createdSessionId: params.createdSessionId,
        status: 'created',
    };
}

export function markNewSessionLaunchAttemptSpawning(
    attempt: NewSessionLaunchAttempt,
    submittedStart?: StrictSessionSpawnNewInput,
    submittedTaskStart?: NewSessionLaunchAttempt['submittedTaskStart'],
): NewSessionLaunchAttempt {
    return {
        ...attempt,
        ...(submittedStart ? { submittedStart, submittedTaskStart } : {}),
        status: 'spawning',
    };
}

export function markNewSessionLaunchAttemptSendingFirstTurn(
    attempt: NewSessionLaunchAttempt,
): NewSessionLaunchAttempt {
    return {
        ...attempt,
        status: 'sending_first_turn',
    };
}

export function markNewSessionLaunchAttemptComplete(
    attempt: NewSessionLaunchAttempt,
): NewSessionLaunchAttempt {
    return {
        ...attempt,
        status: 'complete',
    };
}

export function markNewSessionLaunchAttemptFailed(
    attempt: NewSessionLaunchAttempt,
    params: Readonly<{
        phase: NewSessionLaunchAttemptFailurePhase;
        error: unknown;
        retryable: boolean;
    }>,
): NewSessionLaunchAttempt {
    const message = params.error instanceof Error ? params.error.message : String(params.error);
    return {
        ...attempt,
        status: params.retryable ? 'failed_retryable' : 'failed_fatal',
        phaseErrors: {
            ...attempt.phaseErrors,
            [params.phase]: {
                message,
                retryable: params.retryable,
            },
        },
    };
}

export function shouldSpawnForNewSessionLaunchAttempt(attempt: NewSessionLaunchAttempt): boolean {
    return !attempt.createdSessionId;
}

export function isNewSessionLaunchAttemptPendingBeforeSession(
    attempt: NewSessionLaunchAttempt | null | undefined,
): attempt is NewSessionLaunchAttempt {
    return !!attempt
        && attempt.createdSessionId === null
        && (attempt.status === 'idle' || attempt.status === 'spawning');
}

export function isNewSessionLaunchAttemptInScope(
    attempt: NewSessionLaunchAttempt | null,
    scopeKey: string,
): attempt is NewSessionLaunchAttempt {
    return !!attempt
        && attempt.scopeKey === scopeKey;
}
