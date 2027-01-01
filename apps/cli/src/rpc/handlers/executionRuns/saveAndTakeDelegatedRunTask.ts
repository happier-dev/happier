import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { AsyncLock } from '@happier-dev/agent-session-host/asyncLock';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { sameTodoAttempt } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { savedWorkRunNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import {
  createActionExecuteFailureError,
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  INTERNAL_TASK_CREATE_ACTION_ID_V1,
  INTERNAL_TASK_READ_ACTION_ID_V1,
  INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import {
  InternalTaskCreateOutputSchema, InternalTaskReadOutputSchema, InternalTaskTransitionOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';

import type { ExecutionRunState, SavedDelegatedRunTask, SettleDelegatedRunTask } from '@/agent/runtime/bridges/executionRun/executionRunTypes';

import type { ExecutionRunRpcHandlerContext } from './registerExecutionRunRpcHandlers';

function refuse(errorCode: string, details?: unknown): never {
  throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, details });
}

function taskActionOutput(output: ActionExecuteResult): unknown {
  if (!output.ok) throw createActionExecuteFailureError(output);
  const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(output.result);
  if (approval.success) refuse('approval_required', approval.data);
  return output.result;
}

/** Every save also writes the shared Task index and may raise the version of the job's earlier Tasks. */
const taskWrites = new AsyncLock();

type DelegatedRunTaskInput = Readonly<{
  resolveExecutor: ExecutionRunRpcHandlerContext['resolveOwnAccountActionExecutor'];
  context: Omit<ActionExecutorContext, 'causalPermissionAuthority'> & {
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  };
  runId: string;
  sessionId: string;
  taskId?: string;
  title?: string;
  leadSessionTitle?: string;
  instructions?: string;
}>;

type TaskExecutor = NonNullable<Awaited<ReturnType<NonNullable<DelegatedRunTaskInput['resolveExecutor']>>>>;
type TaskRead = Extract<ReturnType<typeof InternalTaskReadOutputSchema.parse>, { status: 'applied' }>;

async function takeTask(
  executor: TaskExecutor,
  taskId: string,
  attempt: { sessionId: string; runId: string },
  current: TaskRead,
  actionContext: ActionExecutorContext,
  replaceAttempt?: TaskRead['todo']['attemptBinding'],
) {
  const { runId } = attempt;
  if (current.todo.version === undefined) refuse('task_version_unavailable');
  const taken = InternalTaskTransitionOutputSchema.parse(taskActionOutput(await executor.execute(
    INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
    { taskId, scope: current.scope, expectedVersion: current.todo.version,
      state: 'started', claim: { kind: 'take', attemptBinding: attempt, takeKey: runId,
        ...(replaceAttempt === undefined ? {} : { replaceAttempt }) } },
    actionContext,
  )));
  if (taken.status !== 'applied') refuse('reason' in taken ? taken.reason : 'task_take_unavailable');
  if (!taken.claimOwnedByCall) refuse('task_claim_lost');
  return taken;
}

export function saveAndTakeDelegatedRunTask(input: DelegatedRunTaskInput): Promise<SavedDelegatedRunTask> {
  return taskWrites.inLock(() => saveAndTake(input));
}

async function saveAndTake(input: DelegatedRunTaskInput): Promise<SavedDelegatedRunTask> {
  const { context, runId, sessionId } = input;
  const executor = await input.resolveExecutor?.(context.signal);
  if (!executor) refuse('requester_account_context_unavailable');

  const attempt = { sessionId, runId };
  let taskId = input.taskId;
  const workName = savedWorkRunNameV1(runId);
  if (taskId === undefined) {
    const title = input.title?.trim() || input.instructions?.trim();
    if (!title) refuse('invalid_input');

    const saved = InternalTaskCreateOutputSchema.parse(taskActionOutput(await executor.execute(
      INTERNAL_TASK_CREATE_ACTION_ID_V1,
      { plan: {
        source: { kind: 'session_work', id: workName },
        sessionId,
        title: input.leadSessionTitle,
        tasks: [{ id: workName, title, details: input.instructions }],
      } },
      { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_CREATE_ACTION_ID_V1]) },
    )));
    if (saved.status !== 'plan_applied') refuse('reason' in saved ? saved.reason : 'task_save_unavailable');
    taskId = saved.tasks.find(({ planTaskId }) => planTaskId === workName)?.taskId;
    if (taskId === undefined) refuse('task_save_unavailable');
  }

  const existing = InternalTaskReadOutputSchema.parse(taskActionOutput(await executor.execute(
    INTERNAL_TASK_READ_ACTION_ID_V1,
    { taskId },
    { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_READ_ACTION_ID_V1]) },
  )));
  if (existing.status !== 'applied') refuse('reason' in existing ? existing.reason : 'task_save_unavailable');
  if (input.taskId !== undefined && existing.todo.savedLeadSessionId !== sessionId) refuse('task_claim_lost');
  const previousAttempt = existing.todo.attemptBinding;
  await takeTask(executor, taskId, attempt, existing, { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_TRANSITION_ACTION_ID_V1]) },
    previousAttempt?.sessionId === sessionId && previousAttempt.runId === undefined ? previousAttempt : undefined);

  const { actionCaller, actionRequestAttributionV1, surface, authority, approvalProfileId,
    approvalProfileTeamOrGroupDerived, causalPermissionAuthority } = context;
  const settle = createSettlement(taskId, attempt, context);
  return {
    settleSavedTask: outcome => taskWrites.inLock(() => settle(executor, outcome)),
    ...(actionCaller?.kind === 'session' && actionCaller.sessionId === sessionId && actionRequestAttributionV1
      && (surface === 'agent' || surface === 'mcp') ? {
        savedTaskAdmission: { taskId, actionCaller, actionRequestAttributionV1, surface, authority, approvalProfileId,
          approvalProfileTeamOrGroupDerived, causalPermissionAuthority },
      } : {}),
  };
}

export function restoreSavedTaskSettlement(
  run: ExecutionRunState,
  host: Pick<ExecutionRunRpcHandlerContext, 'sessionId' | 'runtimeAccountId' | 'readHomeServerIdentityId' | 'serverId'
    | 'resolveOwnAccountActionExecutor'>,
): SettleDelegatedRunTask | undefined {
  const admission = run.savedTaskAdmission;
  if (!admission || run.sessionId === null || run.sessionId !== host.sessionId) return;
  const requester = admission.actionRequestAttributionV1.requester;
  if (!requester || requester.accountId !== host.runtimeAccountId
    || requester.serverId !== (host.readHomeServerIdentityId?.() ?? host.serverId)) return;

  const { taskId, ...context } = admission;
  const settle = createSettlement(taskId, { sessionId: run.sessionId, runId: run.runId }, {
    ...context, defaultSessionId: run.sessionId, runtimeAccountId: requester.accountId,
    serverId: host.serverId, serverIdentityId: requester.serverId,
  });
  return outcome => taskWrites.inLock(async () => {
    const executor = await host.resolveOwnAccountActionExecutor?.();
    if (!executor) refuse('requester_account_context_unavailable');
    await settle(executor, outcome);
  });
}

function createSettlement(
  taskId: string,
  attempt: { sessionId: string; runId: string },
  context: ActionExecutorContext,
): (executor: TaskExecutor, ...outcome: Parameters<SettleDelegatedRunTask>) => Promise<void> {
  const { runId } = attempt;
  let released = false;
  let returnedFromVersion: number | undefined;
  return async (executor, outcome) => {
    const answer = outcome === 'failed' ? undefined : outcome;
    const effect = answer === undefined ? 'release' : 'return';
    const settledContext = { ...context, runtimeRunId: runId, signal: undefined };
    const current = InternalTaskReadOutputSchema.parse(taskActionOutput(await executor.execute(
      INTERNAL_TASK_READ_ACTION_ID_V1,
      { taskId },
      { ...settledContext, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_READ_ACTION_ID_V1, effect]) },
    )));
    if (current.status === 'refused' && (current.reason === 'task_not_found' || current.reason === 'task_deleted')) return;
    if (current.status !== 'applied') refuse('reason' in current ? current.reason : 'task_save_unavailable');
    if (answer === undefined && !sameTodoAttempt(current.todo.attemptBinding, attempt)) return;

    // A continuation can reuse a take we released while this Run was still live.
    // The Task owner adjudicates the take and receives any later return as a replay.
    let expectedVersion = returnedFromVersion ?? current.todo.version;
    if (answer !== undefined && released && current.todo.state === 'unstarted' && !current.todo.attemptBinding) {
      const taken = await takeTask(executor, taskId, attempt, current, { ...settledContext,
        actionRequestId: JSON.stringify([runId, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, 'retake']) });
      released = false;
      expectedVersion = taken.todo.version;
    }

    const result = await executor.execute(
      INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
      { taskId, scope: current.scope, expectedVersion,
        ...(answer === undefined
          ? { state: 'unstarted', claim: { kind: 'release', attemptBinding: attempt,
            ...(outcome === 'failed' ? { attemptFailed: true } : {}) } }
          : { state: 'ready_for_review', claim: { kind: 'result', ...answer } }) },
      { ...settledContext, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, effect]) },
    );
    if (!result.ok && result.errorCode === 'task_claim_lost') return;
    const settled = InternalTaskTransitionOutputSchema.parse(taskActionOutput(result));
    if (settled.status === 'refused' && settled.reason === 'task_not_found') return;
    if (settled.status !== 'applied') refuse('reason' in settled ? settled.reason : 'task_claim_lost');
    if (answer === undefined) released = true;
    else returnedFromVersion = expectedVersion;
  };
}
