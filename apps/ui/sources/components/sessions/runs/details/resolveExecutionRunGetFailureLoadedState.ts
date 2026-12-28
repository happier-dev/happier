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
    daemonProcessLine?: string | null;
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

export async function resolveExecutionRunGetFailureLoadedState(params: Readonly<{
    result: unknown;
    readTranscriptFallback: () => ExecutionRunTranscriptFallback | null;
    loadDaemonFallback: (transcript: ExecutionRunTranscriptFallback) => Promise<ExecutionRunDaemonFallback | null>;
}>): Promise<ExecutionRunDetailsLoadedFallbackState | null> {
    const { errorCode, error } = readExecutionRunGetErrorLike(params.result);
    const hostAbsent = isSessionRunHostAbsentFailure(errorCode)
        || (errorCode === undefined && /rpc method not available/i.test(error ?? ''));
    if (!hostAbsent && errorCode !== 'execution_run_not_found') return null;

    let transcript = params.readTranscriptFallback();
    if (hostAbsent && transcript) {
        const daemonFallback = await params.loadDaemonFallback(transcript).catch(() => null);
        transcript = params.readTranscriptFallback();
        if (daemonFallback) {
            return {
                status: 'loaded',
                run: daemonFallback.run,
                latestToolResult: transcript?.latestToolResult,
                source: 'daemon_fallback',
                daemonProcessLine: daemonFallback.daemonProcessLine,
            };
        }
    }

    if (!transcript) return null;
    return {
        status: 'loaded',
        run: transcript.run,
        latestToolResult: transcript.latestToolResult,
        source: 'transcript_fallback',
    };
}
