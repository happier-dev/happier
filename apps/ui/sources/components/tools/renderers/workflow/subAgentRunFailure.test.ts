import type { ToolCall } from '@happier-dev/session-core/messages';
import { expect, it } from 'vitest';

import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';

import { presentRunFailure } from './subAgentRunFailure';

it('gives the same reason on the card of a failed Run as the Run itself', () => {
    const code = 'agent_cli_missing';
    const reason = 'The program chosen for Codex is missing or cannot be run on this computer.';
    const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorReason: 'profile_program_path_missing' };
    const tool = {
        name: 'SubAgentRun', state: 'error' as const, input: { runId: 'run_1' }, createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        result: {
            status: 'failed', runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', backendId: 'codex',
            error: { code, message: reason, runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code, source: 'dependency_failure', occurredAt: 1, agentId: 'codex',
                failureCause: { code, phase: 'client_start', failureReason: 'unknown', actionCause: failureCause, providerErrorCode: code, providerErrorMessage: reason },
            } },
        },
    } satisfies ToolCall;
    expect(presentRunFailure(tool)).toBe(reason);
    expect(resolveToolActionFailure(tool)).toMatchObject({ code, summary: null });
});
