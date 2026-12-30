import { describe, expect, it } from 'vitest';
import { LlmTaskRunnerConfigV1Schema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExecutionRunStartRequestSchema, type ExecutionRunStartRequest } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runReplaySummaryForDialog } from './runReplaySummaryForDialog';

describe('Replay summary settings to Run Action', () => {
    it.each([
        { target: { kind: 'builtInAgent', agentId: 'claude' }, modelId: 'default' },
        { target: { kind: 'configuredAcpBackend', backendId: 'review-bot' }, modelId: 'custom/model' },
    ])('summarizes a stopped predecessor using the selected $target.kind model', async ({ target, modelId }) => {
        const runner = LlmTaskRunnerConfigV1Schema.parse({ v: 1, backendTarget: target, modelId, permissionMode: 'no_tools' });
        const requests: ExecutionRunStartRequest[] = [];
        // The answering Run host is the external process boundary. Schema, Action admission,
        // text-prompt orchestration and Replay prompt construction all remain real.
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            executionRunCheckProtocolV2: async () => ({ ok: true }),
            executionRunStart: async (sessionId, input) => {
                if (sessionId === 'sess_parent') {
                    return { ok: false, errorCode: 'held_by_person', error: 'held_by_person' };
                }
                requests.push(ExecutionRunStartRequestSchema.parse(input));
                return { runId: 'summary-run', callId: 'summary-call', sidechainId: 'summary-call' };
            },
            executionRunWait: async () => ExecutionRunWaitResultSchema.parse({ ok: true, status: 'succeeded', result: {
                run: { ...requests.at(-1), runId: 'summary-run', callId: 'summary-call', sidechainId: 'summary-call',
                    backendTarget: target,
                    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
                latestToolResult: ' SUMMARY_OK ',
            } }),
        });
        expect(await runReplaySummaryForDialog({ parentSessionId: 'sess_parent', sessionId: null, choice: runner,
            dialog: [{ role: 'User', createdAt: 1, text: 'hello' }, { role: 'Assistant', createdAt: 2, text: 'world' }],
            deps: { executeStart: (input, context) => executor.execute('execution.run.start', input, context),
                // The machine's Agent catalog; an explicit choice must not depend on it.
                readCandidates: async () => ({ candidates: [], unavailableAgents: [] }) },
        })).toBe('SUMMARY_OK');
        expect(requests).toHaveLength(1);
        const request = requests[0]!;
        expect(request.modelSelection).toEqual(runner.modelSelection);
        expect(buildBackendTargetKeyV2(request.backendTarget)).toBe(runner.modelSelection.agentTargetKey);
        expect(request.modelId).toBeUndefined();
        // The person's own limit reaches the Run as they set it.
        expect(request).toMatchObject({ intent: 'task', intentInput: { taskId: 'session_replay_summary' }, permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded' });
        expect(request.instructions).toContain('User: hello');
        expect(request.instructions).toContain('Assistant: world');
        expect(request.instructions).toContain('Previous session id: sess_parent');
    });
});
