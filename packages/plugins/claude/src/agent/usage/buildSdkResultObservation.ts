import type { SessionContextUsageSnapshotV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { isClaude1mModelId } from '../contextWindow.js';
import { readClaudeContextTokens, type ClaudeResultContextEvidence } from './completedContextUsage.js';
import type { ClaudeUsageModelSource, ClaudeUsageObservation } from './types.js';

export const CLAUDE_SDK_RESULT_USAGE_SOURCE = 'claude-sdk-result';

function asFiniteNonNegativeNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function resolveClaudeSdkResultMainModelId(params: Readonly<{
    observedMainModelId?: string | null;
    modelUsage: unknown;
}>): string | null {
    if (params.observedMainModelId) return params.observedMainModelId;
    const modelUsage = asRecord(params.modelUsage);
    const modelIds = modelUsage ? Object.keys(modelUsage).map(modelId => modelId.trim()).filter(Boolean) : [];
    return modelIds.length === 1 ? modelIds[0]! : null;
}

export function isClaudeSdkUsageResult(value: unknown): boolean {
    const result = asRecord(value);
    if (result?.type !== 'result') return false;
    return result.subtype === 'success'
        || result.subtype === 'error_max_turns'
        || result.subtype === 'error_during_execution'
        || result.subtype === 'error_max_budget_usd'
        || result.subtype === 'error_max_structured_output_retries';
}

function readPositiveContextWindow(entry: unknown): number | null {
    const tokens = asFiniteNonNegativeNumber(asRecord(entry)?.contextWindow);
    return tokens !== null && tokens > 0 ? tokens : null;
}

export function readExactClaudeSdkResultContextWindow(modelUsage: unknown, modelId: string): number | null {
    return readPositiveContextWindow(asRecord(modelUsage)?.[modelId]);
}

function readContextWindowTokensFromModelUsage(params: Readonly<{
    modelUsage: unknown;
    modelId: string | null;
}>): number | null {
    const modelUsage = asRecord(params.modelUsage);
    const { modelId } = params;
    if (!modelUsage || modelId === null) return null;

    // The result can use a suffixed key for a main assistant reported by its base ID.
    // Keep that evidence on the completed turn, where it cannot change the base model's retained window.
    const usageModelId = !Object.hasOwn(modelUsage, modelId) && !isClaude1mModelId(modelId)
        ? `${modelId}[1m]`
        : modelId;
    return readExactClaudeSdkResultContextWindow(modelUsage, usageModelId);
}

function readLastMessageIterationContextTokens(usage: Record<string, unknown>): number | null {
    const iterations = usage.iterations;
    if (!Array.isArray(iterations)) return null;
    for (let index = iterations.length - 1; index >= 0; index -= 1) {
        const iteration = asRecord(iterations[index]);
        if (iteration?.type !== 'message') continue;
        return readClaudeContextTokens(iteration);
    }
    return null;
}

export function buildClaudeTurnContextSnapshot(params: Readonly<{
    modelId: string | null;
    usedTokens: number;
    windowTokens: number | null;
    observedAtMs: number;
    totalProcessedTokens?: number;
}>): SessionContextUsageSnapshotV1 {
    return {
        v: 1,
        modelId: params.modelId,
        usedTokens: params.usedTokens,
        windowTokens: params.windowTokens,
        totalProcessedTokens: params.totalProcessedTokens ?? null,
        baselineTokens: null,
        isAutoCompactEnabled: null,
        categories: null,
        observedAtMs: params.observedAtMs,
        source: 'provider_turn',
    };
}

export function buildClaudeSdkResultContextSnapshot(params: Readonly<{
    modelId: string | null;
    result: unknown;
    observedAtMs?: number;
    totalProcessedTokens?: number;
    contextEvidence?: ClaudeResultContextEvidence | null;
}>): SessionContextUsageSnapshotV1 | null {
    const result = asRecord(params.result);
    if (!result || !isClaudeSdkUsageResult(result) || params.contextEvidence === null) return null;

    const stream = params.contextEvidence?.stream;
    const usage = asRecord(result.usage);
    const iterations = !stream && !params.contextEvidence?.compacted && usage
        ? readLastMessageIterationContextTokens(usage)
        : null;
    const reading = stream ?? (iterations !== null
        ? { usedTokens: iterations, modelId: params.modelId }
        : params.contextEvidence?.assistant);
    if (!reading) return null;

    const modelId = reading.modelId ?? params.modelId;
    return buildClaudeTurnContextSnapshot({
        modelId,
        usedTokens: reading.usedTokens,
        windowTokens: readContextWindowTokensFromModelUsage({ modelUsage: result.modelUsage, modelId }),
        observedAtMs: params.observedAtMs ?? Date.now(),
        ...(params.totalProcessedTokens === undefined ? {} : { totalProcessedTokens: params.totalProcessedTokens }),
    });
}

export function buildClaudeSdkResultUsageObservation(params: Readonly<{
    modelId: string | null;
    modelSource?: ClaudeUsageModelSource;
    result: unknown;
    observedAtMs?: number;
    contextEvidence?: ClaudeResultContextEvidence | null;
}>): ClaudeUsageObservation | null {
    const result = asRecord(params.result);
    if (!result || !isClaudeSdkUsageResult(result)) return null;
    // Streaming result.usage describes the latest main-loop turn. Only modelUsage
    // witnesses whole-call counters, including subagents and resumed usage.
    const modelUsage = asRecord(result.modelUsage);
    const modelIds = modelUsage ? Object.keys(modelUsage) : [];
    if (!modelUsage || modelIds.length === 0) return null;
    const tokens = {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null, total: 0,
    } satisfies ClaudeUsageObservation['tokens'];
    for (const modelId of modelIds) {
        const entry = asRecord(modelUsage[modelId]);
        if (!entry || modelId.trim().length === 0) return null;
        const input = asFiniteNonNegativeNumber(entry.inputTokens);
        const output = asFiniteNonNegativeNumber(entry.outputTokens);
        const cacheRead = asFiniteNonNegativeNumber(entry.cacheReadInputTokens);
        const cacheWrite = asFiniteNonNegativeNumber(entry.cacheCreationInputTokens);
        if (input === null || output === null || cacheRead === null || cacheWrite === null) return null;
        tokens.input += input;
        tokens.output += output;
        tokens.cacheRead += cacheRead;
        tokens.cacheWrite += cacheWrite;
    }
    tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    if (!Object.values(tokens).every(value => value === null || Number.isFinite(value))) return null;
    const modelId = modelIds.length === 1 ? modelIds[0]! : null;
    const total = tokens.total;
    // The Claude SDK result does not establish what a provider-bound gateway charged.
    // Do not project its cost field as the selected Provider's reported billing amount.
    const reportedCost = params.modelSource === 'provider'
        ? null
        : asFiniteNonNegativeNumber(result.total_cost_usd);
    const contextSnapshot = buildClaudeSdkResultContextSnapshot({ ...params, totalProcessedTokens: total });
    const contextWindowTokens = contextSnapshot?.windowTokens ?? readContextWindowTokensFromModelUsage({
        modelUsage: result.modelUsage,
        modelId: params.modelId,
    });
    const cost = reportedCost != null
        ? {
            reportedUsd: reportedCost,
            estimatedUsd: null,
            billingContext: 'unknown' as const,
            // Claude computes this amount from its local API price table, not an invoice.
            costSource: 'provider_reported_api_equivalent' as const,
            currency: 'USD',
        }
        : null;
    return {
        provider: 'claude',
        source: CLAUDE_SDK_RESULT_USAGE_SOURCE,
        scope: 'session_final',
        key: 'claude-session',
        ...(typeof result.uuid === 'string' && result.uuid.length > 0 ? { nativeRecordId: result.uuid } : {}),
        ...(typeof result.session_id === 'string' && result.session_id.length > 0 ? { nativeSessionId: result.session_id }
            : typeof result.sessionId === 'string' && result.sessionId.length > 0 ? { nativeSessionId: result.sessionId } : {}),
        ...(params.observedAtMs === undefined ? {} : { observedAtMs: params.observedAtMs }),
        modelId,
        tokens,
        cost,
        contextUsedTokens: contextSnapshot?.usedTokens ?? null,
        contextWindowTokens,
        ...(contextSnapshot ? { contextSnapshot } : {}),
    };
}
