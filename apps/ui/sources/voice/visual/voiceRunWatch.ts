import { EXECUTION_RUN_WAIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { VoiceVisualRunWatchResult } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';

import type { VoiceVisualFeatureRegistration } from './registerVoiceVisualFeature';

/** The Run a person or Voice watches. A Run without a Session belongs to the workspace on its Machine. */
export type WatchedRun = Readonly<{
    scope: ServerAccountScope;
    sessionId: string | null;
    workspace?: Readonly<{ machineId: string; cwd?: string }>;
    runId: string;
}>;

/** One Run has one watch, whether its button or a spoken request started it. */
export function voiceRunWatchKey({ scope, sessionId, workspace, runId }: WatchedRun): string {
    const owner = sessionId === null ? [workspace?.machineId, workspace?.cwd] : [sessionId];
    return JSON.stringify([scope.serverId, scope.accountId, ...owner, runId]);
}

const execute = createFrontDoorActionExecute();

/** Voice names a Run by its id, so it is looked up first; a code says why there is nothing to watch. */
export async function startNamedRunWatch(
    watch: Extract<VoiceVisualFeatureRegistration, { available: true }>['runWatch'], run: WatchedRun, signal?: AbortSignal,
): Promise<string | null> {
    const found = await execute('execution.run.get', { sessionId: run.sessionId, runId: run.runId }, {
        surface: 'ui', authority: 'present_user', serverId: run.scope.serverId, expectedAccountId: run.scope.accountId,
        ...(signal ? { signal } : {}),
    });
    if (!found.ok) return found.errorCode;
    if (signal?.aborted) return 'cancelled';
    watch.start(voiceRunWatchKey(run), operation => waitForWatchedRun(run, operation));
    return null;
}

export async function waitForWatchedRun({ scope, sessionId, workspace, runId }: WatchedRun, signal: AbortSignal): Promise<VoiceVisualRunWatchResult> {
    const actionId = EXECUTION_RUN_WAIT_ACTION_ID_V1;
    const requestId = randomUUID();
    let result = await execute(actionId, { sessionId, runId }, {
        ...(sessionId === null && workspace ? { executionRunTargetMachineId: workspace.machineId,
            externalActionTarget: { kind: 'machine' as const, machineId: workspace.machineId } } : {}),
        signal, actionRequestId: requestId, surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' },
        serverId: scope.serverId, expectedAccountId: scope.accountId,
    });
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind === 'approval_pending' && !signal.aborted) {
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        let modalId: string | undefined;
        try {
            modalId = showApprovalReview({ artifactId: outcome.artifactId, serverId: scope.serverId, onDismissed: () => {} });
            result = await waitForDeferredActionResult({ result, actionId, requestId, signal,
                lifetime: account.accountLifetime,
                fetchArtifact: (artifactId, signal) => account.fetchArtifact(artifactId, { signal, prepareRecipientKeys: false }),
            });
        } finally {
            if (modalId) Modal.hide(modalId);
            account.dispose();
        }
    }
    if (!result.ok) return { status: 'unavailable', code: result.errorCode, cause: result };
    const observed = ExecutionRunWaitResultSchema.safeParse(result.result);
    if (!observed.success) return { status: 'unavailable', code: 'execution_run_wait_result_invalid' };
    if (!observed.data.ok) return { status: 'unavailable', code: observed.data.code, cause: observed.data };
    return isExecutionRunTerminalStatus(observed.data.status)
        ? { status: 'finished', runStatus: observed.data.status }
        : { status: 'unavailable', code: 'disposition' in observed.data ? observed.data.disposition : 'execution_run_wait_result_invalid', cause: observed.data };
}
