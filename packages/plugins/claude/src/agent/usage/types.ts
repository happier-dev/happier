import type {
    AgentSessionRuntimeEvent,
    SessionContextUsageSnapshotV1,
    UsageObservationCost,
    UsageObservationTokens,
} from '@happier-dev/plugin-sdk/agents/runtime';

export type ClaudeTokenUsage = Readonly<{
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens_details?: Readonly<{ thinking_tokens?: number }>;
    cache_creation?: Readonly<{
        ephemeral_1h_input_tokens?: number;
        ephemeral_5m_input_tokens?: number;
    }>;
}>;

export type ClaudeUsageModelSource = 'claude-native' | 'provider';

export type ClaudeUsageObservation = {
    provider: 'claude';
    source: 'claude-assistant-usage' | 'claude-sdk-result';
    scope: 'turn_delta' | 'session_final';
    key: 'claude-session';
    nativeRecordId?: string;
    inferenceId?: string;
    nativeSessionId?: string;
    /** Explicit foreground request ownership, absent for replay and unbound sidechains. */
    turnId?: string;
    observedAtMs?: number;
    promptCache?: Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' }>['promptCache'];
    modelId: string | null;
    tokens: UsageObservationTokens;
    /** The part of `tokens.cacheWrite` kept for an hour. */
    longCacheWriteTokens?: number;
    cost: UsageObservationCost | null;
    contextUsedTokens: number | null;
    contextWindowTokens: number | null;
    contextSnapshot?: SessionContextUsageSnapshotV1;
};

export type ClaudeRuntimeUsageObservation = ClaudeUsageObservation | Readonly<{
    source: 'claude-statusline-context';
    contextSnapshot: SessionContextUsageSnapshotV1;
}>;

export type ClaudeUsageObservationSubscription<
    TObservation extends ClaudeRuntimeUsageObservation = ClaudeUsageObservation,
> = (
    listener: (observation: TObservation) => void,
) => () => void;
