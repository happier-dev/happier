import { readClaudeAssistantModelId } from '@happier-dev/plugin-sdk/agents';

import type { ClaudeTokenUsage } from './types.js';

const contextTokenFields = [
    'input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens',
] as const satisfies ReadonlyArray<keyof ClaudeTokenUsage>;

type ContextTokenUsage = Partial<Pick<ClaudeTokenUsage, (typeof contextTokenFields)[number]>>;

type ContextReading = Readonly<{ usedTokens: number; modelId: string | null }>;

export type ClaudeResultContextEvidence = Readonly<{
    stream: ContextReading | null;
    assistant: ContextReading | null;
    compacted: boolean;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>> : null;
}

function readContextTokenUsage(value: unknown): ContextTokenUsage {
    const record = asRecord(value);
    const usage: Partial<Record<(typeof contextTokenFields)[number], number>> = {};
    for (const field of contextTokenFields) {
        const count = record?.[field];
        if (typeof count === 'number' && Number.isFinite(count) && count >= 0) usage[field] = count;
    }
    return usage;
}

function countContextTokens(usage: ContextTokenUsage): number | null {
    const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    const total = input + (usage.output_tokens ?? 0);
    return input > 0 && Number.isFinite(total) ? total : null;
}

export function readClaudeContextTokens(value: unknown): number | null {
    return countContextTokens(readContextTokenUsage(value));
}

/** Collects only evidence from the active root query, in native stream order. */
export function createClaudeCompletedContextUsage() {
    let pending: { usage: ContextTokenUsage; modelId: string | null } | null = null;
    let stream: ContextReading | null = null;
    let assistant: ContextReading | null = null;
    let sawStream = false;
    let compacted = false;

    function clear(): void {
        pending = null;
        stream = null;
        assistant = null;
        sawStream = false;
    }

    return {
        observeStream(rawEvent: unknown): string | null {
            const event = asRecord(rawEvent);
            if (event?.type === 'message_start') {
                const message = asRecord(event.message);
                const modelId = readClaudeAssistantModelId({ type: 'assistant', message });
                sawStream = true;
                pending = {
                    usage: readContextTokenUsage(message?.usage),
                    modelId,
                };
                return modelId;
            } else if (event?.type === 'message_delta' && pending) {
                Object.assign(pending.usage, readContextTokenUsage(event.usage));
            } else if (event?.type === 'message_stop' && pending) {
                const usedTokens = countContextTokens(pending.usage);
                if (usedTokens !== null) stream = { usedTokens, modelId: pending.modelId };
                pending = null;
            }
            return null;
        },
        observeAssistant(usage: ClaudeTokenUsage, modelId: string | null): void {
            if (sawStream) return;
            const usedTokens = countContextTokens(usage);
            if (usedTokens !== null) assistant = { usedTokens, modelId };
        },
        resetForCompaction(): void {
            clear();
            compacted = true;
        },
        finish(): ClaudeResultContextEvidence {
            const evidence = { stream, assistant: sawStream ? null : assistant, compacted };
            clear();
            compacted = false;
            return evidence;
        },
    };
}
