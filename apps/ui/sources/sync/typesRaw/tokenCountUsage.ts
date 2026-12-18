import type { UsageData } from './schemas';

const TURN_AGGREGATE_USAGE_KEYS: ReadonlySet<string> = new Set([
    'acp-prompt-usage',
    'acp-session-update-usage',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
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

function buildUsageDataFromTokenRecord(
    record: Record<string, unknown>,
    options?: Readonly<{ allowTotalOnly?: boolean }>,
): UsageData | null {
    const input =
        readTokenCountNumber(record, ['input', 'input_tokens', 'prompt_tokens']) ??
        readTokenCountNumber(record, ['used']);
    const output = readTokenCountNumber(record, ['output', 'output_tokens', 'completion_tokens']);
    const cacheRead = readTokenCountNumber(record, ['cache_read', 'cache_read_input_tokens', 'cached_read']);
    const cacheCreation = readTokenCountNumber(record, ['cache_creation', 'cache_creation_input_tokens', 'cache_write', 'cached_write']);
    const total = readTokenCountNumber(record, ['total', 'totalTokens', 'total_tokens']);

    const hasAnyValue = input !== null || output !== null || cacheRead !== null || cacheCreation !== null;
    if (!hasAnyValue) {
        // Genuine total-only telemetry (ACP session usage reports carrying just a
        // session total): preserve it as context usage instead of dropping the
        // record, without attributing the total to an unreported input/output
        // field. Synthetic zeros (window-only updates that never reported usage)
        // and turn-aggregate totals (sums across turns, not occupancy) must not
        // become context occupancy.
        return options?.allowTotalOnly === true && total !== null && total > 0
            ? {
                input_tokens: 0,
                output_tokens: 0,
                context_used_tokens: total,
            }
            : null;
    }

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

    const key = typeof record.key === 'string' ? record.key.trim() : '';
    const isTurnAggregate = TURN_AGGREGATE_USAGE_KEYS.has(key);
    const allowTotalOnly = !isTurnAggregate;

    const nestedTokens = asRecord(record.tokens);
    let usage = nestedTokens
        ? (buildUsageDataFromTokenRecord(nestedTokens, { allowTotalOnly }) ?? buildUsageDataFromTokenRecord(record, { allowTotalOnly }))
        : buildUsageDataFromTokenRecord(record, { allowTotalOnly });

    const contextUsedTokens = readContextUsedTokens(record) ?? (nestedTokens ? readContextUsedTokens(nestedTokens) : null);
    const contextWindowTokens = readContextWindowTokens(record) ?? (nestedTokens ? readContextWindowTokens(nestedTokens) : null);

    if (!usage) {
        // Window-only update (size reported, no usage): keep the window telemetry
        // without claiming any occupancy, so known context size is retained.
        if (contextWindowTokens === null) return null;
        usage = { input_tokens: 0, output_tokens: 0 };
    }

    return {
        ...usage,
        ...(contextUsedTokens !== null ? { context_used_tokens: contextUsedTokens } : {}),
        ...(contextWindowTokens !== null ? { context_window_tokens: contextWindowTokens } : {}),
        ...(isTurnAggregate ? { context_usage_scope: 'turn_aggregate' } : {}),
    };
}
