import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol';
import { executionRunKindForIntent, readExecutionRunBackgroundTaskIdV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunStartResponseAnswerSchema, ExecutionRunStopResponseSchema, type ExecutionRunError, type ExecutionRunGetResponse, type ExecutionRunStatus, type ExecutionRunStopResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { parseActionExecuteFailure, readActionErrorCodeV1, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';

import { parseBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectSessionModelRefToExecutionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { LlmTaskRunnerChoiceV1, LlmTaskRunnerConfigV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { type LlmTaskRunnerUnavailableAgentV1, type LlmTaskIdV1, LLM_TASK_DECLARATIONS_V1, LlmTaskRunnerResolutionWireV1AnswerSchema, needsLlmTaskRunnerCandidatesV1, resolveLlmTaskRunnerV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { readTeamCredentialSessionUseRequirementV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { presentExecutionRunStartupUnavailable, presentExecutionRunTeamCredentialFailure, presentRunTeamCredentialRejection, readExecutionRunTeamCredentialRejection } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { readMachineActivity, subscribeMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { getTeamCredentialResourceCatalogSnapshot } from '@/sync/store/teams/teamsSnapshots';

const executeAction = createFrontDoorActionExecute();

type LlmTaskRunStopResult = ActionExecuteFailure | ExecutionRunStopResponse;

/** Dispatch failures resolve as refusals. Null means Start settled without acknowledging a Run to stop. */
export type LlmTaskRunStop = () => Promise<LlmTaskRunStopResult | null>;

export type LlmTaskRunResult =
    | { ok: true; terminal: ExecutionRunGetResponse }
    | { ok: false; error: string; errorCode?: string; failureCause?: ActionExecuteFailure['failureCause']; runId?: string; outcome?: 'pending' | 'unknown'; reason?: 'no_ready_agent' | 'no_matching_model'; unavailableAgents?: readonly LlmTaskRunnerUnavailableAgentV1[];
        /** The typed refusal before Start or the settled Run's own typed error. */
        runError?: ExecutionRunError; stopRefused?: true };

export type LlmTaskHostV1 = Readonly<{
    requester?: Pick<ActionExecutorContext, 'expectedAccountId' | 'surface' | 'authority' | 'actionCaller' | 'callerPermissionMode' | 'causalPermissionAuthority'>;
}> & (
    /** `machineId`: the Session's machine, where Auto resolves the runner; `agentTargetKey`: the Session's own Agent, which wins Auto's cost ties. */
    | Readonly<{ kind: 'session'; sessionId: string; serverId?: string; machineId?: string | null; agentTargetKey?: string | null }>
    | Readonly<{ kind: 'workspace'; projectContext?: ProjectSessionDefaultsContextSelectionV1;
        workspace: Pick<WorkspaceAddressV1, 'serverId' | 'machineId' | 'rootPath'>
        & Partial<Pick<WorkspaceAddressV1, 'workspaceId'>> }>);

function readObject(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readActionError(
    value: ActionExecuteFailure,
): Extract<LlmTaskRunResult, { ok: false }> {
    const details = readObject(value.details);
    const runner = LlmTaskRunnerResolutionWireV1AnswerSchema.safeParse(details?.llmTaskRunner).data;
    const refusal = readExecutionRunTeamCredentialRejection(value.errorCode, details?.reason);
    return {
        ok: false,
        error: refusal ? presentRunTeamCredentialRejection(refusal.reason)
            : presentExecutionRunStartupUnavailable(value.errorCode) ?? value.error,
        ...(typeof value.errorCode === 'string' ? { errorCode: value.errorCode } : {}),
        ...(refusal ? { runError: { code: refusal.code, details: { reason: refusal.reason } } } : {}),
        ...(value.failureCause === undefined ? {} : { failureCause: value.failureCause }),
        ...(runner?.ok === false ? { reason: runner.reason, unavailableAgents: runner.unavailableAgents } : {}),
    };
}

function llmTaskActionContext(host: LlmTaskHostV1): ActionExecutorContext {
    return {
        actionCaller: host.requester?.actionCaller ?? { kind: 'host' },
        ...(host.kind === 'workspace' ? {
            defaultSessionId: null,
            serverId: host.workspace.serverId,
            executionRunTargetMachineId: host.workspace.machineId,
        } : {
            defaultSessionId: host.sessionId,
            ...(host.serverId === undefined ? {} : { serverId: host.serverId }),
        }),
        surface: host.requester?.surface ?? 'ui',
        ...(host.requester ? {
            expectedAccountId: host.requester.expectedAccountId,
            authority: host.requester.authority,
            callerPermissionMode: host.requester.callerPermissionMode,
            causalPermissionAuthority: host.requester.causalPermissionAuthority,
        } : {}),
    };
}

function waitObservationFailure(code: string, runId: string): LlmTaskRunResult {
    if (code === 'timeout') {
        return { ok: false, error: 'Task is still running', errorCode: code, runId, outcome: 'pending' };
    }
    if (code === 'cancelled') {
        return { ok: false, error: 'Task observation was cancelled', errorCode: code, runId, outcome: 'unknown' };
    }
    return { ok: false, error: 'Task could not be observed', errorCode: code, runId, outcome: 'unknown' };
}

function readStandaloneRunnerTeamCredentialRefusal(host: LlmTaskHostV1, choice: LlmTaskRunnerChoiceV1 | null) {
    const model = choice && 'modelSelection' in choice ? choice.modelSelection : null;
    if (host.kind !== 'workspace' || host.projectContext?.sourceRef || !model || !('source' in model) || model.source !== 'team_resource' || model.teamId === null) return null;
    const scope = readCurrentServerCredentialAccountScopeLifetime(host.workspace.serverId)?.scope;
    const { expectedAccountId } = llmTaskActionContext(host);
    if (!scope || (expectedAccountId && scope.accountId !== expectedAccountId)) return null;
    // Only the exact current catalog revision can explain a saved choice. Home still decides admission.
    const catalog = getTeamCredentialResourceCatalogSnapshot(scope, { serverId: scope.serverId, teamId: model.teamId });
    if (!catalog?.selectionCurrent || catalog.stale) return null;
    const resource = catalog.data?.find(row => row.id === model.resourceId && row.resourceRevision === model.expectedResourceRevision);
    return resource?.sessionUsePolicy ? readTeamCredentialSessionUseRequirementV1({
        policy: resource.sessionUsePolicy, teamId: resource.teamId, primaryTeamId: null,
    }) : null;
}

/**
 * Auto and no-tools choices resolve on the executing Machine. Explicit choices
 * that allow tools use the same resolver without a Machine read.
 */
export async function resolveWorkspaceLlmTaskRunner(host: LlmTaskHostV1, choice: LlmTaskRunnerChoiceV1 | null, task: LlmTaskIdV1):
    Promise<Readonly<{ ok: true; runner: LlmTaskRunnerConfigV1; title?: string }> | Extract<LlmTaskRunResult, { ok: false }>> {
    const refusal = readStandaloneRunnerTeamCredentialRefusal(host, choice);
    if (refusal) {
        const code = 'session_team_credential_binding_rejected';
        return { ok: false, errorCode: code, runError: { code, details: { reason: refusal } },
            error: presentRunTeamCredentialRejection(refusal) };
    }
    if (!needsLlmTaskRunnerCandidatesV1(task, choice)) {
        const explicit = resolveLlmTaskRunnerV1({ task, choice, candidates: [] });
        if (explicit.ok) return { ok: true, runner: explicit.runner };
    }
    const machineId = host.kind === 'workspace' ? host.workspace.machineId : host.machineId;
    if (!machineId) return { ok: false, error: 'The machine for this task is unknown', errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE' };
    const result = await executeAction('agents.models.list', {
        purpose: 'llm_task_runner', task, machineId, ...(choice ? { choice } : {}),
        ...(host.kind === 'session' && host.agentTargetKey ? { sessionAgentTargetKey: host.agentTargetKey } : {}),
    }, llmTaskActionContext(host));
    if (!result.ok) return readActionError(result);
    const resolution = LlmTaskRunnerResolutionWireV1AnswerSchema.safeParse(readObject(result.result)?.llmTaskRunner);
    if (!resolution.success) return { ok: false, error: 'Task failed' };
    if (!resolution.data.ok) {
        return { ok: false, errorCode: resolution.data.errorCode, reason: resolution.data.reason,
            unavailableAgents: resolution.data.unavailableAgents, error: resolution.data.reason === 'no_ready_agent'
            ? 'No Agent on this machine is ready. Sign in to an Agent or choose one in Settings.'
            : 'No ready Agent offers a model for this task. Choose one in Settings.' };
    }
    return { ok: true, runner: resolution.data.runner,
        ...(resolution.data.title === undefined ? {} : { title: resolution.data.title }) };
}

export async function runLlmTaskInWorkspace(params: Readonly<{
    host: LlmTaskHostV1;
    /** Generic tasks may supply a runner choice. Named tasks use daemon admission. */
    choice?: LlmTaskRunnerChoiceV1 | null;
    task: LlmTaskIdV1;
    instructions?: string;
    resolvedRunner?: LlmTaskRunnerConfigV1;
    workspaceWrites?: RoleWorkspaceWritesV1;
    continueObservationAfterTimeout?: boolean;
    /** Contextual title carried onto the underlying execution.run.start operation when surfaced in Activity/Inbox. */
    operationTitle?: string;
    /** Publish Stop before dispatch, so a request can wait for the Run acknowledgement. */
    onStopReady?: (stop: LlmTaskRunStop) => void;
    onStarted?: (runId: string, stop: () => Promise<LlmTaskRunStopResult>) => void;
    signal?: AbortSignal;
    intent: 'task' | 'scm_commit_message';
    intentInput: Record<string, unknown>;
}>): Promise<LlmTaskRunResult> {
    if (params.signal?.aborted) return { ok: false, error: 'Task cancelled', errorCode: 'cancelled' };
    const task = readExecutionRunBackgroundTaskIdV1(params);
    const daemonSelectsRunner = task !== undefined && task !== 'memory_hints';
    const resolved = daemonSelectsRunner ? null : params.resolvedRunner
        ? { ok: true as const, runner: params.resolvedRunner }
        : await resolveWorkspaceLlmTaskRunner(params.host, params.choice ?? null, params.task);
    if (resolved && !resolved.ok) return resolved;
    if (params.signal?.aborted) return { ok: false, error: 'Task cancelled', errorCode: 'cancelled' };
    const runner = resolved?.runner;

    const serverId = params.host.kind === 'workspace' ? params.host.workspace.serverId : params.host.serverId;
    const registerOperationTitle = (runId: string | undefined) => {
        if (params.operationTitle && serverId && runId) {
            actionOperationStore.setOperationDisplayTitle({ serverId, operationId: runId }, params.operationTitle);
        }
    };
    const accepted: { runId?: string; stop?: Promise<LlmTaskRunStopResult> } = {};
    const requestStop = (runId: string) => {
        accepted.stop ??= stopLlmTaskRun({ host: params.host, runId })
            .then(result => result.ok ? ExecutionRunStopResponseSchema.parse(result.result) : result)
            .catch((error: unknown): ActionExecuteFailure => {
                const failure = parseActionExecuteFailure(error);
                if (failure) return failure;
                const errorCode = readActionErrorCodeV1(error) ??
                    (error instanceof Error && error.message === 'action_home_not_found' ? error.message : 'action_failed');
                return { ok: false, error: errorCode, errorCode };
            })
            .then(result => {
                if (!result.ok) delete accepted.stop;
                return result;
            });
        return accepted.stop;
    };
    let acknowledge: ((runId: string | null) => void) | undefined;
    if (params.onStopReady) {
        const acknowledgement = new Promise<string | null>(resolve => { acknowledge = resolve; });
        params.onStopReady(async () => {
            const runId = accepted.runId ?? await acknowledgement;
            return runId === null ? null : requestStop(runId);
        });
    }
    let abortedStop: Promise<LlmTaskRunStopResult> | undefined;
    const stopOnAbort = () => {
        if (accepted.runId) abortedStop = requestStop(accepted.runId);
    };
    const context: ActionExecutorContext = { ...llmTaskActionContext(params.host),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.onStarted || params.onStopReady || params.signal || params.operationTitle ? { onExecutionRunStarted: (runId: string) => {
            accepted.runId = runId;
            acknowledge?.(runId);
            registerOperationTitle(runId);
            params.onStarted?.(runId, () => requestStop(runId));
            if (params.signal?.aborted) stopOnAbort();
        } } : {}),
    };
    const sessionId = params.host.kind === 'session' ? params.host.sessionId : null;
    params.signal?.addEventListener('abort', stopOnAbort, { once: true });
    try {
        const startResult = await executeAction(
            'execution.run.start',
            {
                sessionId,
                ...(params.host.kind === 'workspace' ? { cwd: params.host.workspace.rootPath } : {}),
                ...(params.host.kind === 'workspace' && params.host.projectContext ? { projectContext: params.host.projectContext } : {}),
                kind: executionRunKindForIntent(params.intent),
                intent: params.intent,
                ...(params.instructions === undefined ? {} : { instructions: params.instructions }),
                ...(runner ? {
                    backendTarget: readBackendTargetRefV2(parseBackendTargetKeyV2(runner.modelSelection.agentTargetKey)),
                    ...projectSessionModelRefToExecutionModelSelection(runner.modelSelection),
                    ...(runner.connectedServices !== undefined ? { connectedServices: runner.connectedServices } : {}),
                    ...(runner.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: runner.sessionConfigOptionOverrides } : {}),
                } : {}),
                permissionMode: runner?.permissionMode ?? LLM_TASK_DECLARATIONS_V1[params.task].permissionModes[0],
                ...(params.workspaceWrites ? { workspaceWrites: params.workspaceWrites } : {}),
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                intentInput: params.intentInput,
                waitForCompletion: true,
            },
            context,
        );
        let result = readLlmTaskStartResult(startResult);
        registerOperationTitle(result.ok ? result.terminal.run.runId : result.runId);
        if (params.continueObservationAfterTimeout && params.host.kind === 'workspace'
            && !result.ok && result.outcome === 'pending' && result.runId !== undefined) {
            result = await observePendingWorkspaceRun(params.host, result.runId, params.signal);
        }
        const stop = abortedStop ?? accepted.stop;
        if (!stop) return result;

        const stopped = await stop;
        if (stopped.ok) {
            if (stopped.outcome === 'already_finished') return result;
            return { ok: false, error: 'Task cancelled', errorCode: 'cancelled', runId: accepted.runId };
        }
        if (result.ok || (result.runId !== undefined && result.outcome === undefined)) return result;
        return { ...readActionError(stopped), runId: accepted.runId, outcome: 'unknown', stopRefused: true };
    } finally {
        acknowledge?.(null);
        params.signal?.removeEventListener('abort', stopOnAbort);
    }
}

function readLlmTaskStartResult(startResult: ActionExecuteResult): LlmTaskRunResult {
    if (!startResult.ok) return readActionError(startResult);

    const started = ExecutionRunStartResponseAnswerSchema.safeParse(startResult.result);
    if (!started.success) {
        return { ok: false, error: 'Task failed' };
    }
    if (!started.data.wait) return waitObservationFailure('execution_run_failed', started.data.runId);

    const wait = started.data.wait;
    if (!wait.ok) return waitObservationFailure(wait.code, started.data.runId);
    if (wait.status === 'running') return waitObservationFailure('timeout', started.data.runId);
    // The wait schema already validates status. Its transport still has to
    // return the run that was requested before we consume that run's result.
    if (wait.result.run.runId !== started.data.runId) {
        return { ok: false, error: 'Task failed', runId: started.data.runId, outcome: 'unknown' };
    }

    return readLlmTaskRunResult(wait.result, started.data.runId);
}

/** Observes the accepted Run on its original target; never starts a replacement. */
export async function readLlmTaskRun(params: Readonly<{
    host: LlmTaskHostV1;
    runId: string;
    expectedStatus?: ExecutionRunStatus;
    signal?: AbortSignal;
}>): Promise<LlmTaskRunResult> {
    const context = { ...llmTaskActionContext(params.host), ...(params.signal ? { signal: params.signal } : {}) };
    const sessionId = params.host.kind === 'session' ? params.host.sessionId : null;

    const terminalResult = await executeAction(
        'execution.run.get',
        { sessionId, runId: params.runId, includeStructured: true },
        context,
    );
    if (!terminalResult.ok) return { ...readActionError(terminalResult), runId: params.runId, outcome: 'unknown' };

    const terminal = ExecutionRunGetResponseAnswerSchema.safeParse(terminalResult.result);
    if (
        !terminal.success
        || terminal.data.run.runId !== params.runId
        || (params.expectedStatus !== undefined && terminal.data.run.status !== params.expectedStatus)
    ) {
        return { ok: false, error: 'Task failed', runId: params.runId, outcome: 'unknown' };
    }
    return readLlmTaskRunResult(terminal.data, params.runId);
}

function observePendingWorkspaceRun(
    host: Extract<LlmTaskHostV1, { kind: 'workspace' }>,
    runId: string,
    signal?: AbortSignal,
): Promise<LlmTaskRunResult> {
    if (signal?.aborted) return Promise.resolve(waitObservationFailure('cancelled', runId));

    const state = readRegisteredStorageState();
    const machine = state && resolveServerScopedMachine(state, host.workspace.serverId, host.workspace.machineId);
    return new Promise((resolve, reject) => {
        let active = true;
        let reading = false;
        let changed = false;
        const dispose = () => {
            active = false;
            unsubscribe();
            unsubscribeMachine?.();
            signal?.removeEventListener('abort', abort);
        };
        const abort = () => {
            dispose();
            resolve(waitObservationFailure('cancelled', runId));
        };
        const read = async () => {
            if (reading) {
                changed = true;
                return;
            }
            reading = true;
            try {
                do {
                    changed = false;
                    const result = await readLlmTaskRun({ host, runId, ...(signal ? { signal } : {}) });
                    if (!active) return;
                    if (result.ok || result.outcome !== 'pending') {
                        dispose();
                        resolve(result);
                        return;
                    }
                } while (changed);
            } catch (error) {
                if (!active) return;
                dispose();
                reject(error);
            } finally {
                reading = false;
            }
        };
        const unsubscribe = subscribeExecutionRunActivity(host.workspace, ({ runId: observedRunId }) => {
            if (observedRunId === null || observedRunId === runId) void read();
        });
        const unsubscribeMachine = machine ? subscribeMachineActivity(machine, () => {
            if (!readMachineActivity(machine).active) void read();
        }) : undefined;
        signal?.addEventListener('abort', abort, { once: true });
        // Subscribe first so the reconciliation read cannot miss a concurrent settlement.
        void read();
    });
}

function readLlmTaskRunResult(terminal: ExecutionRunGetResponse, runId: string): LlmTaskRunResult {
    if (terminal.run.status === 'running') return waitObservationFailure('timeout', runId);
    if (terminal.run.status !== 'succeeded') {
        const runError = terminal.run.error;
        const failureCause = runError?.failureCause ?? runError?.providerError?.failureCause;
        return {
            ok: false,
            error: (runError && presentExecutionRunTeamCredentialFailure(runError))
                ?? presentExecutionRunStartupUnavailable(runError?.code) ?? runError?.message ?? 'Task failed',
            ...(runError?.code ? { errorCode: runError.code, runError } : {}),
            ...(failureCause ? { failureCause } : {}),
            runId,
        };
    }

    return { ok: true, terminal };
}

export async function stopLlmTaskRun(params: Readonly<{ host: LlmTaskHostV1; runId: string }>) {
    return executeAction('execution.run.stop', {
        sessionId: params.host.kind === 'session' ? params.host.sessionId : null,
        runId: params.runId,
    }, llmTaskActionContext(params.host));
}
