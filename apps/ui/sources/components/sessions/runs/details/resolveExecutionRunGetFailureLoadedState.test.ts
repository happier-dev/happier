import { describe, expect, it } from 'vitest';

import type { ExecutionRunDaemonFallback, ExecutionRunTranscriptFallback } from './resolveDaemonExecutionRunFallback';
import { resolveExecutionRunGetFailureLoadedState } from './resolveExecutionRunGetFailureLoadedState';

describe('resolveExecutionRunGetFailureLoadedState', () => {
    const transcriptFallback = {
        run: {
            runId: 'run_1',
            callId: 'toolu_1',
            sidechainId: 'toolu_1',
            intent: 'review' as const,
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' } as const,
            permissionMode: 'read-only',
            retentionPolicy: 'ephemeral',
            runClass: 'bounded' as const,
            ioMode: 'streaming' as const,
            status: 'succeeded' as const,
            startedAtMs: 1,
        },
        latestToolResult: { ok: true },
    } as const satisfies ExecutionRunTranscriptFallback;
    const readTranscriptFallback = () => transcriptFallback;
    const loadDaemonFallback = async () => null;

    it('keeps transcript fallback when execution.run.get is unavailable and daemon fallback is missing', async () => {
        await expect(resolveExecutionRunGetFailureLoadedState({
            result: {
                error: 'RPC method not available',
                errorCode: 'RPC_METHOD_NOT_AVAILABLE',
            },
            readTranscriptFallback,
            loadDaemonFallback,
        })).resolves.toEqual({
            status: 'loaded',
            run: transcriptFallback.run,
            latestToolResult: transcriptFallback.latestToolResult,
            source: 'transcript_fallback',
        });
    });

    it.each(['RPC_METHOD_NOT_AVAILABLE', 'execution_run_target_unavailable'])(
        'retains the latest transcript output alongside daemon state when the Run host returns %s', async (errorCode) => {
        const daemonFallback = {
            run: {
                ...transcriptFallback.run,
                status: 'running' as const,
            },
            daemonProcessLine: 'PID 123',
        } as const satisfies ExecutionRunDaemonFallback;
        const latestToolResult = { completed: true };
        let currentTranscript: ExecutionRunTranscriptFallback = transcriptFallback;

        await expect(resolveExecutionRunGetFailureLoadedState({
            result: {
                errorCode,
            },
            readTranscriptFallback: () => currentTranscript,
            loadDaemonFallback: async () => {
                currentTranscript = { ...transcriptFallback, latestToolResult };
                return daemonFallback;
            },
        })).resolves.toEqual({
            status: 'loaded',
            run: daemonFallback.run,
            latestToolResult,
            source: 'daemon_fallback',
            daemonProcessLine: daemonFallback.daemonProcessLine,
        });
    });

    it('uses transcript fallback for not-found runs', async () => {
        await expect(resolveExecutionRunGetFailureLoadedState({
            result: {
                error: 'Not found',
                errorCode: 'execution_run_not_found',
            },
            readTranscriptFallback,
            loadDaemonFallback,
        })).resolves.toEqual({
            status: 'loaded',
            run: transcriptFallback.run,
            latestToolResult: transcriptFallback.latestToolResult,
            source: 'transcript_fallback',
        });
    });

    it('opens retained transcript evidence when the Run host is unavailable', async () => {
        await expect(resolveExecutionRunGetFailureLoadedState({
            result: { error: 'RPC target unavailable', errorCode: 'target_unavailable' },
            readTranscriptFallback,
            loadDaemonFallback,
        })).resolves.toMatchObject({ status: 'loaded', run: transcriptFallback.run, source: 'transcript_fallback' });
        await expect(resolveExecutionRunGetFailureLoadedState({
            result: { error: 'Forbidden', errorCode: 'forbidden' },
            readTranscriptFallback,
            loadDaemonFallback,
        })).resolves.toBeNull();
    });
});
