import type { AgentTranscriptFileFollowInput } from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonlFollowPolicyInputV1 } from '@/api/session/fileBackedTranscripts/jsonl';

import { PluginContextServiceError } from '../errors';

const MIN_POLL_INTERVAL_MS = 25;
const MAX_POLL_INTERVAL_MS = 60_000;

export function normalizePluginFileFollowPolicy(
    input: AgentTranscriptFileFollowInput['policy'],
    base: JsonlFollowPolicyInputV1 | undefined,
): JsonlFollowPolicyInputV1 {
    const normalized = { ...(base ?? {}) };
    if (input?.pollIntervalMs !== undefined) {
        const pollIntervalMs = normalizeBoundedPollInterval(input.pollIntervalMs, 'pollIntervalMs');
        normalized.activeBurstPollIntervalMs = pollIntervalMs;
        normalized.activeFallbackPollIntervalMs = pollIntervalMs;
        normalized.idleFallbackPollIntervalMs = pollIntervalMs;
    }
    if (input?.missingFileRetryIntervalMs !== undefined) {
        normalized.missingFileRetryIntervalMs = normalizeBoundedPollInterval(
            input.missingFileRetryIntervalMs,
            'missingFileRetryIntervalMs',
        );
    }
    if (input?.maxDrainRowsPerTick !== undefined) {
        normalized.maxDrainRowsPerTick = normalizePositiveInteger(input.maxDrainRowsPerTick, 'maxDrainRowsPerTick');
    }
    if (input?.maxDrainBytesPerTick !== undefined) {
        normalized.maxDrainBytesPerTick = normalizePositiveInteger(input.maxDrainBytesPerTick, 'maxDrainBytesPerTick');
    }
    return normalized;
}
function normalizeBoundedPollInterval(value: number, fieldName: string): number {
    const normalized = normalizePositiveInteger(value, fieldName);
    if (normalized < MIN_POLL_INTERVAL_MS || normalized > MAX_POLL_INTERVAL_MS) {
        throw new PluginContextServiceError(
            'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_POLICY_INVALID',
            `ctx.transcripts.fileFollow.follow policy.${fieldName} must be between ${MIN_POLL_INTERVAL_MS} and ${MAX_POLL_INTERVAL_MS}`,
        );
    }
    return normalized;
}

export function normalizePositiveInteger(value: number, fieldName: string): number {
    if (!Number.isFinite(value) || value <= 0) {
        throw new PluginContextServiceError(
            'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_POLICY_INVALID',
            `ctx.transcripts.fileFollow.follow policy.${fieldName} must be a positive integer`,
        );
    }
    return Math.trunc(value);
}
