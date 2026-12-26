import type { SDKMessage } from './types.js';

export type ClaudeSdkPromptTransportOutcome =
    | Readonly<{ kind: 'accepted' }>
    | Readonly<{ kind: 'rejected_before_effect'; error: Error; code?: 'input_stopped_before_read'; retryable?: false }>
    | Readonly<{ kind: 'effect_may_have_occurred'; error: Error }>;

function readResultUserMessageUuids(message: SDKMessage): readonly string[] {
    return message.type !== 'result' || message.isSynthetic === true || message.parent_tool_use_id != null
        ? [] : readUserMessageUuids(message);
}

function readUserMessageUuids(message: SDKMessage): readonly string[] {
    if (Array.isArray(message.user_message_uuids)) {
        return message.user_message_uuids.filter((uuid): uuid is string => typeof uuid === 'string' && uuid.length > 0);
    }
    return typeof message.user_message_uuid === 'string' && message.user_message_uuid.length > 0
        ? [message.user_message_uuid]
        : [];
}

function readOriginKind(message: SDKMessage): unknown {
    const origin = message.origin;
    return origin && typeof origin === 'object' && 'kind' in origin ? origin.kind : undefined;
}

/** Claude emits empty acknowledgements for background task notifications, including at resume. */
export function isClaudeEmptyTaskNotificationResult(message: SDKMessage): boolean {
    return message.type === 'result' && message.subtype === 'success' && message.is_error === false
        && message.num_turns === 0 && message.result === ''
        && readOriginKind(message) === 'task-notification'
        && readResultUserMessageUuids(message).length === 0;
}

/** The messages of a person whose turn Claude has reached when it writes this row. */
export function readClaudeStartedUserMessageUuids(message: SDKMessage): readonly string[] {
    if (message.isSynthetic === true || message.parent_tool_use_id != null) return [];
    if (message.type === 'command_lifecycle') {
        return message.state === 'started' && typeof message.command_uuid === 'string' ? [message.command_uuid] : [];
    }
    if (message.type === 'user') return typeof message.uuid === 'string' ? [message.uuid] : [];
    return readUserMessageUuids(message);
}

/** Native receipt settlement and ordered result attribution share the submitted UUIDs. */
export function createClaudePromptSettlementTracker() {
    const pendingAcknowledgements = new Map<string, (outcome: ClaudeSdkPromptTransportOutcome) => void>();
    const submitted = new Map<string, boolean>();
    let latestSubmittedUuid: string | null = null;

    function clearResults(): void {
        submitted.clear();
        latestSubmittedUuid = null;
    }

    function forgetSubmission(uuid: string): void {
        submitted.delete(uuid);
        if (latestSubmittedUuid === uuid) {
            latestSubmittedUuid = null;
            for (const submittedUuid of submitted.keys()) latestSubmittedUuid = submittedUuid;
        }
    }

    function settleSubmission(uuid: string, outcome: ClaudeSdkPromptTransportOutcome): void {
        const resolve = pendingAcknowledgements.get(uuid);
        if (!resolve) return;
        pendingAcknowledgements.delete(uuid);
        if (outcome.kind === 'rejected_before_effect') forgetSubmission(uuid);
        resolve(outcome);
    }

    return {
        hasPendingAcknowledgement(uuid: string): boolean {
            return pendingAcknowledgements.has(uuid);
        },
        registerSubmission(uuid: string, resolve: (outcome: ClaudeSdkPromptTransportOutcome) => void): void {
            pendingAcknowledgements.set(uuid, resolve);
            submitted.set(uuid, false);
            latestSubmittedUuid = uuid;
        },
        settleSubmission,
        settlePending(error: Error): void {
            for (const uuid of pendingAcknowledgements.keys()) {
                settleSubmission(uuid, { kind: 'effect_may_have_occurred', error });
            }
        },
        observeMessage(message: SDKMessage): void {
            if (message.isSynthetic === true || message.parent_tool_use_id != null) return;
            // Native replayed user rows can arrive only after generation. The exact
            // started receipt admits the command before UserPromptSubmit and HTTP.
            if (message.type === 'command_lifecycle' && message.state === 'started'
                && typeof message.command_uuid === 'string') {
                settleSubmission(message.command_uuid, { kind: 'accepted' });
            } else if (message.type === 'command_lifecycle' && message.state === 'cancelled'
                && typeof message.command_uuid === 'string') {
                // Only a message Claude never read is still waiting for its acknowledgement here.
                settleSubmission(message.command_uuid, {
                    kind: 'rejected_before_effect',
                    error: new Error('Claude was stopped before it read this message.'),
                    code: 'input_stopped_before_read',
                    // The person stopped it, so only the person sends it again.
                    retryable: false,
                });
            } else if (message.type === 'user' && typeof message.uuid === 'string') {
                settleSubmission(message.uuid, { kind: 'accepted' });
            } else {
                for (const uuid of readResultUserMessageUuids(message)) settleSubmission(uuid, { kind: 'accepted' });
            }
        },
        // Consume in runtime order: raw receipt ingress can read ahead of an earlier result.
        settleForegroundResult(message: SDKMessage): 'complete' | 'queued' | 'foreign' {
            const count = message.queued_turn_count;
            const hasQueuedTurns = typeof count === 'number' && Number.isSafeInteger(count) && count > 0;
            const uuids = readResultUserMessageUuids(message);
            if (uuids.length === 0) {
                // A background or peer result can report an empty queue before Claude starts a submitted prompt.
                const origin = readOriginKind(message);
                if (submitted.size > 0 && (origin === 'task-notification' || origin === 'peer')) return 'foreign';
                if (!hasQueuedTurns) clearResults();
                return hasQueuedTurns ? 'queued' : 'complete';
            }
            if (submitted.size === 0) return hasQueuedTurns ? 'queued' : 'complete';
            for (const uuid of uuids) {
                if (submitted.has(uuid)) submitted.set(uuid, true);
            }
            // Native result UUID lists are capped. Preserve empty-queue closeout for
            // omitted older IDs only after the latest submitted input has an answer.
            if (!hasQueuedTurns && latestSubmittedUuid !== null && submitted.get(latestSubmittedUuid) === true) {
                clearResults();
                return 'complete';
            }
            for (const answered of submitted.values()) {
                if (!answered) return 'queued';
            }
            clearResults();
            return 'complete';
        },
    };
}
