import {
    readAgentSessionRuntimeRetryAttempt,
    resolveRecoverableTurnFailureRetryDecision,
    type RecoverableTurnFailureRetryDecision,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { isClaudeNativeAssistantApiError, readClaudeSignInFailure } from '../../../auth/services/runtime/failure.js';
import { isClaudePrimaryNativeActivity } from '../../nativeActivity.js';
import type { SDKMessage } from '../../../sdk/types.js';

type ClaudeRuntimeAuthRetryDecision =
    | Extract<RecoverableTurnFailureRetryDecision, { action: 'await_provider_retry' }>
    | Readonly<{ action: 'surface' }>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string') return null;
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
}

function readPositiveInteger(value: unknown): number | null {
    const parsed = readFiniteNumber(value);
    if (parsed === null || parsed <= 0) return null;
    return Math.trunc(parsed);
}

function readNonNegativeInteger(value: unknown): number | null {
    const parsed = readFiniteNumber(value);
    if (parsed === null || parsed < 0) return null;
    return Math.trunc(parsed);
}

function readProviderWillRetry(record: Readonly<Record<string, unknown>>): boolean {
    if (record.type === 'system' && record.subtype === 'api_retry') return true;
    if (record.willRetry === true || record.will_retry === true) return true;
    const attempt = readPositiveInteger(readProviderRetryAttempt(record));
    const maxRetries = readPositiveInteger(record.max_retries ?? record.maxRetries ?? record.maxRetryAttempts);
    return attempt !== null && maxRetries !== null && attempt < maxRetries;
}

function readProviderRetryAttempt(record: Readonly<Record<string, unknown>>): number | null {
    return readFiniteNumber(record.attempt ?? record.retryAttempt ?? record.retry_attempt);
}

export function readClaudeAgentSdkRuntimeRetry(message: unknown): Readonly<{
    attempt: number | null;
    retryAfterMs: number | null;
    reason: 'rate_limited' | 'server_error' | 'unknown';
}> | null {
    if (!isRecord(message) || !readProviderWillRetry(message)) return null;
    if (!(message.type === 'system' && (message.subtype === 'api_error' || message.subtype === 'api_retry'))
        && !isClaudeNativeAssistantApiError(message)) return null;
    const attempt = readAgentSessionRuntimeRetryAttempt(readProviderRetryAttempt(message));
    const status = readFiniteNumber(message.error_status ?? message.apiErrorStatus);
    return {
        attempt: attempt ?? null,
        retryAfterMs: readFailureRetryAfterMs(message),
        reason: status === 429 ? 'rate_limited'
            : status !== null && status >= 500 && status <= 599 ? 'server_error' : 'unknown',
    };
}

const personalCredentialRefusal = {
    // Claude reports the same source when settings override a key from the process environment.
    personal_environment: 'Claude refused your API key. Check ANTHROPIC_API_KEY in your environment and any override in Claude settings.',
    personal_settings: 'Claude refused your API key. Check ANTHROPIC_API_KEY in Claude settings or the environment Claude inherits.',
    personal_environment_token: 'Claude refused your API key. Check ANTHROPIC_AUTH_TOKEN in your environment and any override in Claude settings.',
    personal_settings_token: 'Claude refused your bearer token. Check ANTHROPIC_AUTH_TOKEN in Claude settings.',
    personal_settings_helper: 'Claude refused your API key. Check apiKeyHelper in Claude settings.',
} as const;

/** A rejected Provider credential or personal credential cannot recover through Claude's backoff. */
export function readClaudeAgentSdkRetryAuthFailure(
    message: SDKMessage, credential: 'bound_provider' | 'connected_anthropic' | keyof typeof personalCredentialRefusal | null,
) {
    if (!credential || message.type !== 'system' || message.subtype !== 'api_retry'
        || !isClaudePrimaryNativeActivity(message)) return undefined;
    const failure = readClaudeSignInFailure(message, true);
    if (failure?.failureCause.httpStatus !== 401) return undefined;
    if (credential === 'bound_provider') return failure;
    const messageText = credential === 'connected_anthropic'
        ? 'Claude refused the API key for your connected Anthropic account.'
        : personalCredentialRefusal[credential];
    return {
        ...failure,
        source: credential === 'connected_anthropic' ? failure.source : 'agent_session_error' as const,
        sanitizedPreview: messageText,
        failureCause: {
            ...failure.failureCause,
            ...(credential === 'connected_anthropic' ? {} : { phase: 'turn' as const }),
            providerErrorMessage: messageText,
        },
    };
}

function readFailureRetryAfterMs(record: Readonly<Record<string, unknown>>): number | null {
    return readNonNegativeInteger(
        record.retry_delay_ms
            ?? record.retryDelayMs
            ?? record.retry_after_ms
            ?? record.retryAfterMs,
    );
}

export function resolveClaudeAgentSdkRuntimeAuthRetryDecision(message: unknown): ClaudeRuntimeAuthRetryDecision {
    if (!isRecord(message) || !readProviderWillRetry(message)) return { action: 'surface' };
    const decision = resolveRecoverableTurnFailureRetryDecision({
        attemptCount: 0,
        maxRetries: 0,
        providerWillRetry: true,
        failureRetryAfterMs: readFailureRetryAfterMs(message),
        failedTurnHadMeaningfulActivity: false,
        promptMode: 'off',
        originalPrompt: '',
        continuationPrompt: '',
    });
    return decision.action === 'await_provider_retry' ? decision : { action: 'surface' };
}
