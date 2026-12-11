import type { UsageData } from './schemas';

const TURN_AGGREGATE_USAGE_KEYS = new Set<string>(['acp-prompt-usage']);
const CONTEXT_USAGE_SCOPE_FIELD = 'context_usage_scope';
const CONTEXT_USAGE_SCOPE_TURN_AGGREGATE = 'turn_aggregate';

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function isTurnAggregateTokenCountRecord(record: Record<string, unknown>): boolean {
    const key = typeof record.key === 'string' ? record.key.trim() : '';
    return TURN_AGGREGATE_USAGE_KEYS.has(key);
}

/**
 * Whether a normalized usage payload represents a cumulative turn-aggregate total (such as ACP
 * `PromptResponse.usage` / `acp-prompt-usage`) rather than single-call active context occupancy.
 */
export function isTurnAggregateUsageData(usage: UsageData): boolean {
    const record = asRecord(usage);
    return record?.[CONTEXT_USAGE_SCOPE_FIELD] === CONTEXT_USAGE_SCOPE_TURN_AGGREGATE;
}

function readNonNegativeInteger(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

function readTokenCountNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
    for (const key of keys) {
        const value = readNonNegativeInteger(record[key]);
        if (value !== null) return value;
    }
    return null;
}

function readContextWindowTokens(record: Record<string, unknown>): number | null {
    return readTokenCountNumber(record, [
        'context_window_tokens',
        'contextWindowTokens',
        'contextWindow',
        'context_window',
        'size',
    ]);
}

function readContextUsedTokens(record: Record<string, unknown>): number | null {
    return readTokenCountNumber(record, [
        'context_used_tokens',
        'contextUsedTokens',
        'used',
    ]);
}

function buildUsageDataFromTokenRecord(record: Record<string, unknown>): UsageData | null {
    const input =
        readTokenCountNumber(record, ['input', 'input_tokens', 'prompt_tokens']) ??
        readTokenCountNumber(record, ['used']);
    const output = readTokenCountNumber(record, ['output', 'output_tokens', 'completion_tokens']);
    const cacheRead = readTokenCountNumber(record, ['cache_read', 'cache_read_input_tokens', 'cached_read']);
    const cacheCreation = readTokenCountNumber(record, ['cache_creation', 'cache_creation_input_tokens', 'cache_write', 'cached_write']);

    const hasAnyValue = input !== null || output !== null || cacheRead !== null || cacheCreation !== null;
    if (!hasAnyValue) return null;

    return {
        input_tokens: input ?? 0,
        output_tokens: output ?? 0,
        ...(cacheRead !== null ? { cache_read_input_tokens: cacheRead } : {}),
        ...(cacheCreation !== null ? { cache_creation_input_tokens: cacheCreation } : {}),
    };
}

export function buildUsageDataFromTokenCountMessage(raw: unknown): UsageData | null {
    const record = asRecord(raw);
    if (!record) return null;

    const nestedTokens = asRecord(record.tokens);
    const usage = nestedTokens
        ? (buildUsageDataFromTokenRecord(nestedTokens) ?? buildUsageDataFromTokenRecord(record))
        : buildUsageDataFromTokenRecord(record);
    if (!usage) return null;

    const contextUsedTokens = readContextUsedTokens(record) ?? (nestedTokens ? readContextUsedTokens(nestedTokens) : null);
    const contextWindowTokens = readContextWindowTokens(record) ?? (nestedTokens ? readContextWindowTokens(nestedTokens) : null);
    const isTurnAggregate = contextUsedTokens === null && isTurnAggregateTokenCountRecord(record);

    return {
        ...usage,
        ...(contextUsedTokens !== null ? { context_used_tokens: contextUsedTokens } : {}),
        ...(contextWindowTokens !== null ? { context_window_tokens: contextWindowTokens } : {}),
        ...(isTurnAggregate ? { [CONTEXT_USAGE_SCOPE_FIELD]: CONTEXT_USAGE_SCOPE_TURN_AGGREGATE } : {}),
    };
}
