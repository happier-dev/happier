import { redactBugReportSensitiveText, trimBugReportTextToMaxBytes } from '@happier-dev/protocol';

import { readClaudeTaskLifecycleEnvelope } from '../taskNotifications/claudeTaskLifecycleEnvelope';

export function readClaudeSdkResultFailureCode(message: unknown): 'error_during_execution' | 'error_max_turns' | null {
    if (!message || typeof message !== 'object') return null;
    const result = message as Readonly<Record<string, unknown>>;
    if (result.type !== 'result') return null;
    if (result.subtype === 'error_max_turns' || result.subtype === 'error_during_execution') return result.subtype;

    // Claude can put a failed tool-call retry in a result with subtype "success".
    return result.is_error === true ? 'error_during_execution' : null;
}

export function readClaudeSdkResultText(message: unknown): string | null {
    if (!message || typeof message !== 'object') return null;
    const result = message as Readonly<Record<string, unknown>>;
    if (result.type !== 'result') return null;
    return typeof result.result === 'string' && result.result.trim() ? result.result : null;
}

function collectClaudeSdkResultErrorText(value: unknown, output: string[]): void {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed) output.push(trimmed);
        return;
    }
    if (value instanceof Error) {
        collectClaudeSdkResultErrorText(value.message, output);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectClaudeSdkResultErrorText(item, output);
        return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of ['message', 'error', 'detail', 'details', 'description', 'code', 'type']) {
        collectClaudeSdkResultErrorText(record[key], output);
    }
}

export function readClaudeSdkResultFailure(message: unknown): Error | null {
    const failureCode = readClaudeSdkResultFailureCode(message);
    if (!failureCode) return null;
    const result = message as Readonly<Record<string, unknown>>;
    const errorParts: string[] = [];
    collectClaudeSdkResultErrorText(result.errors, errorParts);
    const resultText = readClaudeSdkResultText(message);
    if (resultText) errorParts.push(resultText);
    const detail = trimBugReportTextToMaxBytes(
        redactBugReportSensitiveText(errorParts.join('; ')),
        1_024,
    ).trim();
    return new Error(detail ? `${failureCode}: ${detail}` : failureCode);
}

/** Claude SDK 0.3.243 / Claude Code 2.1.243 result contract, including error results. */
export function hasClaudeQueuedUserTurns(message: unknown): boolean {
    if (!message || typeof message !== 'object') return false;
    const result = message as Readonly<Record<string, unknown>>;
    return result.type === 'result'
        && typeof result.queued_turn_count === 'number'
        && Number.isSafeInteger(result.queued_turn_count)
        && result.queued_turn_count > 0;
}

/** Native result attribution identifies sends answered by this turn, including folded input. */
export function readClaudeResultUserMessageUuids(message: unknown): readonly string[] {
    if (!message || typeof message !== 'object') return [];
    const result = message as Readonly<Record<string, unknown>>;
    if (result.type !== 'result' || result.isSynthetic === true || result.parent_tool_use_id != null) return [];
    if (Array.isArray(result.user_message_uuids)) {
        return result.user_message_uuids.filter((uuid): uuid is string => typeof uuid === 'string' && uuid.length > 0);
    }
    return typeof result.user_message_uuid === 'string' && result.user_message_uuid.length > 0
        ? [result.user_message_uuid]
        : [];
}

/** Claude Code 2.1.346 can finish a task reaction before starting a queued host prompt. */
export function isClaudeTaskNotificationResult(message: unknown): boolean {
    return message != null && typeof message === 'object' && 'type' in message && message.type === 'result'
        && readClaudeTaskLifecycleEnvelope(message)?.subtype === 'task_notification';
}
