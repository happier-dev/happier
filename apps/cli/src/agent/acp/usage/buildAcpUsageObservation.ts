import {
    extractUsageObservationFromTokenCountMessage,
    type UsageObservation,
} from '@/usage/usageObservation';

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

/** ACP amount is a reported monetary fact; retain its currency and remaining cost metadata. */
function normalizeAcpUsageUpdateCost(raw: unknown): unknown {
    const record = asRecord(raw);
    if (!record) return raw;
    const amount =
        (typeof record.reportedUsd === 'number' && Number.isFinite(record.reportedUsd) && record.reportedUsd >= 0
            ? record.reportedUsd
            : null)
        ?? (typeof record.reported_usd === 'number' && Number.isFinite(record.reported_usd) && record.reported_usd >= 0
            ? record.reported_usd
            : null)
        ?? (typeof record.amount === 'number' && Number.isFinite(record.amount) && record.amount >= 0
            ? record.amount
            : null)
        ?? (typeof record.total === 'number' && Number.isFinite(record.total) && record.total >= 0
            ? record.total
            : null);
    if (amount == null) return raw;

    const { amount: _amount, reportedUsd: _reportedUsd, reported_usd: _reportedUsdSnake, total: _total, ...rest } = record;
    return {
        ...rest,
        reportedUsd: amount,
        total: amount,
        costSource: 'provider_reported',
    };
}

/** The usage source of an ACP `usage_update`: the Agent's own report closing a reply's usage. */
export const ACP_USAGE_UPDATE_SOURCE = 'acp-usage-update';

/**
 * Normalize ACP usage without inventing inference identity. Cumulative updates
 * keep their stream key; keyless deltas defer to the publishing event's identity.
 * `readExecutedModelId` answers the model the provider's own records say ran; it
 * is read only when the usage report names none, since a provider may answer from
 * its own records on disk.
 */
export function buildAcpUsageUpdateObservation(params: Readonly<{
    provider: string;
    update: unknown;
    readExecutedModelId?: () => string | null;
}>): UsageObservation | null {
    const record = asRecord(params.update);
    if (!record) return null;
    return extractUsageObservationFromTokenCountMessage({
        provider: params.provider,
        defaultSource: ACP_USAGE_UPDATE_SOURCE,
        defaultScope: 'session_cumulative',
        body: {
            ...record,
            ...(record.cost !== undefined ? { cost: normalizeAcpUsageUpdateCost(record.cost) } : {}),
            key: record.key ?? (record.scope === 'turn_delta' ? null : ACP_USAGE_UPDATE_SOURCE),
            modelId: record.modelId ?? record.model ?? params.readExecutedModelId?.() ?? undefined,
            source: ACP_USAGE_UPDATE_SOURCE,
        },
    });
}

/** Embedded session-update usage describes one turn, unlike ACP's default cumulative usage_update. */
export function buildAcpSessionUpdateUsageObservation(params: Readonly<{
    provider: string;
    usage: unknown;
}>): UsageObservation | null {
    const record = asRecord(params.usage);
    if (!record) return null;
    return extractUsageObservationFromTokenCountMessage({
        provider: params.provider,
        defaultSource: 'acp-session-update-usage',
        defaultScope: 'turn_delta',
        body: {
            ...record,
            key: 'acp-session-update-usage',
            source: 'acp-session-update-usage',
            scope: 'turn_delta',
        },
    });
}

/** Read direct or metadata-envelope prompt usage after any provider-owned counter projection. */
export async function buildAcpPromptUsageObservation(params: Readonly<{
    provider: string;
    promptResponse: unknown;
    /** The model the provider's own records say ran, read only when neither the response nor its usage names one. */
    readExecutedModelId?: () => string | null;
    projectUsage?: (input: Readonly<{
        usage: unknown;
        promptResponse: unknown;
    }>) => unknown;
}>): Promise<UsageObservation | null> {
    const promptResponse = asRecord(params.promptResponse);
    if (!promptResponse) return null;
    const metadata = asRecord(promptResponse._meta);
    const usage = asRecord(promptResponse.usage) ?? asRecord(metadata?.usage);
    const projectedUsage = params.projectUsage
        ? asRecord(await params.projectUsage({ usage, promptResponse }))
        : usage;
    if (!projectedUsage) return null;
    return extractUsageObservationFromTokenCountMessage({
        provider: params.provider,
        defaultSource: 'acp-prompt-usage',
        defaultScope: 'turn_delta',
        body: {
            ...projectedUsage,
            key: 'acp-prompt-usage',
            modelId: promptResponse.modelId ?? promptResponse.model ?? projectedUsage.modelId ?? projectedUsage.model
                ?? params.readExecutedModelId?.() ?? undefined,
            source: 'acp-prompt-usage',
            scope: 'turn_delta',
        },
    });
}
