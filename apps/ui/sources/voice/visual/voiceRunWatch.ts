import { EXECUTION_RUN_WAIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { type ExecutionRunGetResponse, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { VoiceVisualRunWatchResult } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';

import type { VoiceVisualFeatureRegistration } from './registerVoiceVisualFeature';

type RunWatch = Extract<VoiceVisualFeatureRegistration, { available: true }>['runWatch'];

/** The Run a person or Voice watches. A Run without a Session belongs to the workspace on its Machine. */
export type WatchedRun = Readonly<{
    scope: ServerAccountScope;
    sessionId: string | null;
    workspace?: Readonly<{ machineId: string; cwd?: string }>;
    runId: string;
    title?: string;
}>;

/** One Run has one watch, whether its button or a spoken request started it. */
export function voiceRunWatchKey({ scope, sessionId, workspace, runId }: WatchedRun): string {
    const owner = sessionId === null ? [workspace?.machineId, workspace?.cwd] : [sessionId];
    return JSON.stringify([scope.serverId, scope.accountId, ...owner, runId]);
}

const execute = createFrontDoorActionExecute();

function presentUser(scope: ServerAccountScope, signal?: AbortSignal) {
    return { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
        ...(signal ? { signal } : {}) } as const;
}

/** The address Sync reports this Session's notices under. */
function watchedSessionAddress(scope: ServerAccountScope, sessionId: string): SessionAddress {
    return { serverId: storage.getState().sessions[sessionId]?.serverId ?? scope.serverId, sessionId };
}

export function startRunWatch(watch: RunWatch, run: WatchedRun): void {
    watch.start(voiceRunWatchKey(run), operation => waitForWatchedRun(run, operation), {
        runId: run.runId,
        runTitle: run.title?.trim() || undefined,
        ...(run.sessionId === null ? {} : { address: watchedSessionAddress(run.scope, run.sessionId) }),
    });
}

/** Voice names a Session by its id, so it is looked up first; a code says why there is nothing to watch. */
export async function startNamedSessionWatch(watch: RunWatch, scope: ServerAccountScope, sessionId: string, signal?: AbortSignal): Promise<string | null> {
    const found = await execute('session.status.get', { sessionId }, presentUser(scope, signal));
    if (!found.ok) return found.errorCode;
    if (signal?.aborted) return 'cancelled';
    watch.start(JSON.stringify([scope.serverId, scope.accountId, sessionId]), operation => waitForWatchedSession(scope, sessionId, operation),
        { address: watchedSessionAddress(scope, sessionId) });
    return null;
}

function waitForPushedSessionSettlement(sessionId: string, latestTurnId: string | null, signal: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
        let settled = false;
        let unsubscribe = () => {};
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            unsubscribe();
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        };
        const check = () => {
            const session = storage.getState().sessions[sessionId];
            if (session && (!session.active || (session.latestTurnId ?? null) !== latestTurnId)) finish(true);
        };
        const onAbort = () => finish(false);
        unsubscribe = storage.subscribe(check, { sessions: [sessionId] });
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
        else check();
    });
}

/** The idle wait decides when the Session has finished. A pending helper answer settles from the pushed Session projection. */
async function waitForWatchedSession(scope: ServerAccountScope, sessionId: string, signal: AbortSignal): Promise<VoiceVisualRunWatchResult> {
    let sawThisRequest = false;
    for (;;) {
        const waited = await execute('session.wait.idle', { sessionId, timeoutSeconds: 3600 }, presentUser(scope, signal));
        if (!waited.ok) return { status: 'unavailable', code: waited.errorCode, cause: waited };
        const ended = await execute('session.status.get', { sessionId }, presentUser(scope, signal));
        if (!ended.ok) return { status: 'unavailable', code: ended.errorCode, cause: ended };
        const observed = SessionStatusResultSchema.safeParse(ended.result);
        if (!observed.success) return { status: 'unavailable', code: 'session_status_result_invalid' };
        const { session } = observed.data;
        const helpersOut = session.latestTurnHelpersOut;
        if (!session.active || (helpersOut !== 'this_request' && !(sawThisRequest && helpersOut === 'other_requests'))) {
            const turn = session.latestTurnStatus;
            return { status: 'finished', runStatus: turn === 'failed' || turn === 'cancelled' ? turn : 'succeeded' };
        }
        if (helpersOut === 'this_request') sawThisRequest = true;
        const settled = await waitForPushedSessionSettlement(sessionId, session.latestTurnId ?? null, signal);
        if (!settled) return { status: 'unavailable', code: 'cancelled' };
    }
}

/** Voice names a Run by its id, so it is looked up first; a code says why there is nothing to watch. */
export async function startNamedRunWatch(
    watch: RunWatch, run: WatchedRun, signal?: AbortSignal,
): Promise<string | null> {
    const found = await execute('execution.run.get', { sessionId: run.sessionId, runId: run.runId }, presentUser(run.scope, signal));
    if (!found.ok) return found.errorCode;
    if (signal?.aborted) return 'cancelled';
    const { run: admitted } = found.result as ExecutionRunGetResponse;
    startRunWatch(watch, { ...run, title: resolveExecutionRunTitle(admitted) });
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
