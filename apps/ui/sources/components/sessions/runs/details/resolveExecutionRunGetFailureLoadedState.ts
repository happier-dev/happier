import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isSessionRunHostAbsentFailure } from '@/sync/ops/sessionExecutionRuns';

import type {
    ExecutionRunDaemonFallback,
    ExecutionRunTranscriptFallback,
} from '@/components/sessions/runs/details/resolveDaemonExecutionRunFallback';

export type ExecutionRunDetailsLoadedFallbackState = Readonly<{
    status: 'loaded';
    run: ExecutionRunPublicState;
    latestToolResult?: unknown;
    source: 'transcript_fallback' | 'daemon_fallback';
}>;

type ExecutionRunGetErrorLike = Readonly<{
    error?: string;
    errorCode?: string;
}>;

function readExecutionRunGetErrorLike(input: unknown): ExecutionRunGetErrorLike {
    if (!input || typeof input !== 'object') return {};
    return {
        ...(typeof (input as { error?: unknown }).error === 'string'
            ? { error: String((input as { error: string }).error) }
            : {}),
        ...(typeof (input as { errorCode?: unknown }).errorCode === 'string'
            ? { errorCode: String((input as { errorCode: string }).errorCode) }
            : {}),
    };
}

export function resolveExecutionRunGetFailureLoadedState(params: Readonly<{
    result: unknown;
    transcriptFallback?: ExecutionRunTranscriptFallback | null;
    daemonFallback?: ExecutionRunDaemonFallback | null;
}>): ExecutionRunDetailsLoadedFallbackState | null {
    const { errorCode, error } = readExecutionRunGetErrorLike(params.result);
    if (isSessionRunHostAbsentFailure(errorCode) || (errorCode === undefined && /rpc method not available/i.test(error ?? ''))) {
        if (params.daemonFallback) {
            return {
                status: 'loaded',
                run: params.daemonFallback.run,
                latestToolResult: params.transcriptFallback?.latestToolResult,
                source: 'daemon_fallback',
            };
        }
        if (params.transcriptFallback) {
            return {
                status: 'loaded',
                run: params.transcriptFallback.run,
                latestToolResult: params.transcriptFallback.latestToolResult,
                source: 'transcript_fallback',
            };
        }
        return null;
    }

    if (errorCode === 'execution_run_not_found' && params.transcriptFallback) {
        return {
            status: 'loaded',
            run: params.transcriptFallback.run,
            latestToolResult: params.transcriptFallback.latestToolResult,
            source: 'transcript_fallback',
        };
    }

    return null;
}
