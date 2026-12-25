import { PROMPT_CACHE_DURATIONS } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
    ClaudeTokenUsage,
    ClaudeUsageModelSource,
    ClaudeUsageObservation,
} from './types.js';

export const CLAUDE_ASSISTANT_USAGE_SOURCE = 'claude-assistant-usage';

/**
 * How Claude counts, for live and imported records alike. Cache tokens stand beside the input, and
 * `output_tokens` is the billed total that already includes thinking
 * (https://platform.claude.com/docs/en/build-with-claude/thinking/pricing).
 */
const CLAUDE_USAGE_ACCOUNTING = { inputIncludesCache: false, outputIncludesReasoning: true } as const;

/** The shared declaration, with the hour-long part of this record's cache writes when it reports one. */
export function readClaudeUsageAccounting({ longCacheWriteTokens }: Pick<ClaudeUsageObservation, 'longCacheWriteTokens'>) {
    return { ...CLAUDE_USAGE_ACCOUNTING, ...(longCacheWriteTokens ? { longCacheWriteTokens } : {}) };
}

function asFiniteNonNegativeNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function buildClaudeAssistantUsageObservation(params: Readonly<{
    modelId?: string | null;
    modelSource?: ClaudeUsageModelSource;
    nativeRecordId?: string | null;
    inferenceId?: string | null;
    nativeSessionId?: string | null;
    turnId?: string | null;
    observedAtMs?: number;
    requestStartedAtMs?: number;
    usage: ClaudeTokenUsage;
}>): ClaudeUsageObservation | null {
    const inputTokens = asFiniteNonNegativeNumber(params.usage.input_tokens);
    const outputTokens = asFiniteNonNegativeNumber(params.usage.output_tokens);
    const cacheCreationTokens = asFiniteNonNegativeNumber(params.usage.cache_creation_input_tokens);
    const cacheReadTokens = asFiniteNonNegativeNumber(params.usage.cache_read_input_tokens);

    const longCacheWriteTokens = asFiniteNonNegativeNumber(params.usage.cache_creation?.ephemeral_1h_input_tokens);

    const anyPresent =
        inputTokens != null ||
        outputTokens != null ||
        cacheCreationTokens != null ||
        cacheReadTokens != null;
    if (!anyPresent) {
        return null;
    }

    const total = inputTokens === null || outputTokens === null
        || cacheCreationTokens === null || cacheReadTokens === null
        ? null : inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens;
    // An error notice from Claude itself is no request. Some copied replies are set to 0 too, with only their details left;
    // such a copy must not take the place of the reply's own record.
    if (total === 0) return null;
    const tokens: ClaudeUsageObservation['tokens'] = {
        total,
        input: inputTokens,
        output: outputTokens,
        // Older Claude Code versions don't report the thinking part. It is unknown then, never zero.
        reasoning: asFiniteNonNegativeNumber(params.usage.output_tokens_details?.thinking_tokens),
        cacheWrite: cacheCreationTokens,
        cacheRead: cacheReadTokens,
    };

    return {
        provider: 'claude',
        source: CLAUDE_ASSISTANT_USAGE_SOURCE,
        scope: 'turn_delta',
        key: 'claude-session',
        ...(params.nativeRecordId ? { nativeRecordId: params.nativeRecordId } : {}),
        ...(params.inferenceId ? { inferenceId: params.inferenceId } : {}),
        ...(params.nativeSessionId ? { nativeSessionId: params.nativeSessionId } : {}),
        ...(params.turnId ? { turnId: params.turnId } : {}),
        ...(params.observedAtMs === undefined ? {} : { observedAtMs: params.observedAtMs }),
        ...(params.requestStartedAtMs === undefined ? {} : { promptCache: {
            lastUseAtMs: params.requestStartedAtMs,
            ...(longCacheWriteTokens
                ? { ttlMs: PROMPT_CACHE_DURATIONS.anthropic.longTtlMs } : {}),
        } }),
        ...(longCacheWriteTokens ? { longCacheWriteTokens } : {}),
        modelId: typeof params.modelId === 'string' && params.modelId.trim().length > 0 ? params.modelId.trim() : null,
        tokens,
        // Claude reports no amount. The Home prices these tokens when they are read.
        cost: null,
        contextUsedTokens: null,
        contextWindowTokens: null,
    };
}
